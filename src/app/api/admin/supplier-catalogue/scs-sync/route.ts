import { NextResponse } from 'next/server'
import { blobRead, blobWrite } from '@/lib/blob-storage'
import { POST as upsertCatalogue } from '@/app/api/admin/supplier-catalogue/route'
import {
  login,
  lookupSku,
  ScsBlockedError,
  ScsLoggedOutError,
  SCS_SYNC_KEY,
  type ScsChange,
  type ScsReport,
  type ScsSession,
} from '@/lib/slotcar-supply'
import type { SupplierCatalogueItem } from '@/types/supplier-preorder'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * "Update from Slotcar Supply" — refresh the Slotcars Supply catalogue rows from
 * slotcarsupply.com, SIGNED IN as R66 (SCS_USERNAME / SCS_PASSWORD on Railway).
 *
 *   GET                          → running job + last report
 *   POST { action: 'test', sku } → sign in, read one SKU, write nothing
 *   POST { action: 'start' }     → background scan over every existing row — STAGES, writes nothing
 *   POST { action: 'stop' }      → stop after the current SKU (a stopped scan stages nothing)
 *   POST { action: 'apply' }     → write the staged changes of the last FINISHED scan
 *   POST { action: 'discard' }   → throw the staged changes away
 *
 * Full scans only, reviewed (user rule, 2 Dec 2026): a scan never writes the
 * catalogue. Only a scan that checks every row stages its changes; the admin
 * reviews the report and presses Apply. The Auto Scanner runs this same scan.
 *
 * Writes ONLY existing catalogue rows of this supplier: wholesalePrice (= YOUR
 * PRICE), msrp, and — once per row, ever — the description from the product
 * title (descriptionFrom: 'scs' marks it done). Never adds rows, never touches Inventory or stock. If sign-in
 * fails, or the site stops showing prices, the run stops — no price is ever taken
 * from the logged-out site (user rule, 2 Dec 2026).
 */

const CATALOGUE_KEY = 'data/supplier-catalogue.json'
const IS_SCS = /slot\s*cars?\s*supply/i
const BATCH = 50
const GAP_MS = 5000
const BLOCK_WAIT_MS = 90_000

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// On globalThis so the Auto Scanner (loaded from instrumentation) sees the same job.
const job: { running: boolean; stopRequested: boolean; progress: string } = ((globalThis as any).__r66ScsJob ??= {
  running: false,
  stopRequested: false,
  progress: '',
})

type StagedRow = Partial<SupplierCatalogueItem> & { descriptionWas?: string }
const STAGED_KEY = SCS_SYNC_KEY.replace(/\.json$/, '-staged.json')
interface Staged {
  finishedAt: string | null
  rows: StagedRow[]
}

function creds() {
  const username = process.env.SCS_USERNAME
  const password = process.env.SCS_PASSWORD
  return username && password ? { username, password } : null
}

async function saveRows(rows: StagedRow[]) {
  if (rows.length === 0) return
  const res = await upsertCatalogue(
    new Request('http://local/api/admin/supplier-catalogue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: rows }),
    })
  )
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || 'Catalogue save failed')
}

/** Lookup with two waits if the site rate-limits us. */
async function lookupPatiently(session: ScsSession, sku: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await lookupSku(session, sku)
    } catch (e) {
      if (e instanceof ScsBlockedError && attempt < 2) {
        job.progress = `${job.progress.split(' — ')[0]} — site busy, waiting 90s`
        await sleep(BLOCK_WAIT_MS)
        continue
      }
      throw e
    }
  }
}

async function run(username: string, password: string) {
  const all = await blobRead<SupplierCatalogueItem[]>(CATALOGUE_KEY, [])
  const rows = all.filter((r) => IS_SCS.test(r.supplierName || '') && r.sku)
  const report: ScsReport = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    status: 'running',
    message: 'Signing in',
    total: rows.length,
    checked: 0,
    changes: [],
    descriptions: [],
    unchanged: 0,
    notFound: [],
    noPrice: [],
    staged: 0,
    appliedAt: null,
  }
  const finish = async (status: ScsReport['status'], message: string) => {
    Object.assign(report, { status, message, finishedAt: new Date().toISOString() })
    await blobWrite(SCS_SYNC_KEY, report)
  }
  // A new scan supersedes the last one's staged rows. Without this, a scan that stops or
  // fails leaves the PREVIOUS scan's rows behind and Apply writes those old prices.
  await blobWrite(STAGED_KEY, { finishedAt: null, rows: [] } satisfies Staged)

  let session: ScsSession
  try {
    session = await login(username, password)
  } catch (e: any) {
    return finish('stopped', e?.message || 'Sign-in failed — nothing was changed')
  }

  const staged: StagedRow[] = []

  for (let start = 0; start < rows.length; start += BATCH) {
    const batch = rows.slice(start, start + BATCH)
    for (const row of batch) {
      if (job.stopRequested) {
        return finish('stopped', `Stopped by admin after ${report.checked} of ${report.total} — not a full scan, nothing staged or changed`)
      }
      job.progress = `Batch ${start / BATCH + 1} of ${Math.ceil(rows.length / BATCH)} — ${report.checked} of ${report.total} checked`
      let found
      try {
        found = await lookupPatiently(session, row.sku)
        // Results but no prices = the session dropped. Sign in again once.
        if (found.hit && !found.hit.yourPrice && found.noPricesOnPage) {
          session = await login(username, password)
          found = await lookupPatiently(session, row.sku)
          if (found.hit && !found.hit.yourPrice && found.noPricesOnPage) {
            throw new ScsLoggedOutError('Slotcar Supply stopped showing prices (signed out)')
          }
        }
      } catch (e: any) {
        const why = e instanceof ScsBlockedError ? 'Slotcar Supply is blocking requests' : e?.message || 'Lookup failed'
        return finish('stopped', `${why} — stopped after ${report.checked} of ${report.total}. Not a full scan, nothing staged or changed.`)
      }
      report.checked++

      if (!found.hit) report.notFound.push(row.sku)
      else {
        const update: Partial<SupplierCatalogueItem> & { descriptionWas?: string } = {}

        // Description: once per row, ever. A row already taken from Slotcar Supply
        // (or hand-edited after that) is never rewritten.
        const newDescription = found.hit.description
        if (row.descriptionFrom !== 'scs' && newDescription) {
          update.description = newDescription
          update.descriptionFrom = 'scs'
          // A hand edit made while this hour-long run is going wins (checked on save).
          update.descriptionWas = row.description || ''
          if (newDescription !== (row.description || '').trim()) {
            report.descriptions!.push({ sku: row.sku, oldDescription: row.description || '', newDescription })
          }
        }

        if (!found.hit.yourPrice) report.noPrice.push(row.sku)
        else {
          const newWholesale = found.hit.yourPrice
          const newMsrp = found.hit.msrp || Number(row.msrp) || 0
          const oldWholesale = Number(row.wholesalePrice) || 0
          const oldMsrp = Number(row.msrp) || 0
          if (newWholesale !== oldWholesale || newMsrp !== oldMsrp) {
            const change: ScsChange = { sku: row.sku, oldWholesale, newWholesale, oldMsrp, newMsrp }
            report.changes.push(change)
            update.wholesalePrice = newWholesale
            update.msrp = newMsrp
          } else if (!update.description) report.unchanged++
        }

        if (Object.keys(update).length > 0) staged.push({ supplierId: row.supplierId, sku: row.sku, ...update })
      }
      await sleep(GAP_MS)
    }
    report.message = `Checked ${report.checked} of ${report.total}`
    await blobWrite(SCS_SYNC_KEY, report)
  }
  // Full scan finished — stage it for review. Nothing is written until Apply.
  await blobWrite(STAGED_KEY, { finishedAt: new Date().toISOString(), rows: staged } satisfies Staged)
  report.staged = staged.length
  return finish(
    'done',
    staged.length === 0
      ? `Full scan finished — nothing to change (${report.unchanged} already right)`
      : `Full scan finished — waiting for your review: ${report.changes.length} price changes, ${report.descriptions!.length} descriptions. Nothing applied yet.`
  )
}

export async function GET() {
  const [report, staged] = await Promise.all([
    blobRead<ScsReport | null>(SCS_SYNC_KEY, null),
    blobRead<Staged>(STAGED_KEY, { finishedAt: null, rows: [] }),
  ])
  return NextResponse.json({ job, configured: !!creds(), report, staged: staged.rows.length })
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const action = String(body.action || '')
    const c = creds()
    if (action === 'apply' || action === 'discard') {
      if (job.running) return NextResponse.json({ error: 'A scan is running — wait for it to finish' }, { status: 409 })
      const staged = await blobRead<Staged>(STAGED_KEY, { finishedAt: null, rows: [] })
      if (staged.rows.length === 0) return NextResponse.json({ error: 'Nothing is waiting for review' }, { status: 400 })
      if (action === 'apply') {
        for (let i = 0; i < staged.rows.length; i += BATCH) await saveRows(staged.rows.slice(i, i + BATCH))
      }
      await blobWrite(STAGED_KEY, { finishedAt: null, rows: [] } satisfies Staged)
      const report = await blobRead<ScsReport | null>(SCS_SYNC_KEY, null)
      if (report) {
        const when = new Date().toISOString()
        await blobWrite(SCS_SYNC_KEY, {
          ...report,
          staged: 0,
          appliedAt: action === 'apply' ? when : report.appliedAt ?? null,
          message:
            action === 'apply'
              ? `Applied ${staged.rows.length} rows from the full scan of ${new Date(report.finishedAt || when).toLocaleString('en-ZA')}`
              : `Discarded the full scan of ${new Date(report.finishedAt || when).toLocaleString('en-ZA')} — nothing changed`,
        })
      }
      return NextResponse.json({ ok: true, applied: action === 'apply' ? staged.rows.length : 0 })
    }

    if (!c && action !== 'stop') {
      return NextResponse.json({ error: 'Set SCS_USERNAME and SCS_PASSWORD on Railway first' }, { status: 400 })
    }

    if (action === 'test') {
      const sku = String(body.sku || 'KK01B').trim()
      const session = await login(c!.username, c!.password)
      const result = await lookupSku(session, sku)
      return NextResponse.json({ ok: true, signedIn: true, result })
    }

    if (action === 'start') {
      if (job.running) return NextResponse.json({ error: 'An update is already running', job }, { status: 409 })
      Object.assign(job, { running: true, stopRequested: false, progress: 'Signing in' })
      void (async () => {
        try {
          await run(c!.username, c!.password)
        } catch (e: any) {
          await blobWrite(SCS_SYNC_KEY, {
            ...((await blobRead<ScsReport | null>(SCS_SYNC_KEY, null)) || {}),
            status: 'stopped',
            message: e?.message || 'Update failed',
            finishedAt: new Date().toISOString(),
          })
        } finally {
          Object.assign(job, { running: false, stopRequested: false, progress: '' })
        }
      })()
      return NextResponse.json({ started: true }, { status: 202 })
    }

    if (action === 'stop') {
      job.stopRequested = true
      return NextResponse.json({ ok: true })
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (e: any) {
    const status = e instanceof ScsLoggedOutError ? 401 : e instanceof ScsBlockedError ? 429 : 500
    return NextResponse.json({ error: e?.message || 'Failed' }, { status })
  }
}
