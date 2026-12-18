import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { blobRead, blobWrite } from '@/lib/blob-storage'
import { POST as upsertCatalogue } from '@/app/api/admin/supplier-catalogue/route'
import { isNsrSupplier } from '@/lib/preorder-pricing'
import {
  lookupNsr,
  mapNsrCategory,
  resetNsrCache,
  siteCode,
  NsrBlockedError,
  NSR_SYNC_KEY,
  type NsrReport,
} from '@/lib/nsr-site'
import type { SupplierCatalogueItem } from '@/types/supplier-preorder'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * "Images & categories from nsrslot.com" — for every NSR row already on the
 * Supplier Catalogue, look the code up on nsrslot.com (our NSR- prefix stripped)
 * and take the photo and the Italian category, sorted into our Item Categories.
 *
 *   GET                          → running job + last report
 *   POST { action: 'test', sku } → one lookup, writes nothing
 *   POST { action: 'start' }     → background scan, 50 per batch, 5s apart — STAGES, writes nothing
 *   POST { action: 'stop' }      → stop after the current SKU (a stopped scan stages nothing)
 *   POST { action: 'apply' }     → write the staged rows of the last FINISHED scan
 *   POST { action: 'discard' }   → throw the staged rows away
 *
 * Full scans only, reviewed (user rule, 2 Dec 2026): only a scan that checks
 * every row stages its results; the admin reviews and presses Apply.
 *
 * Writes ONLY existing NSR catalogue rows: imageUrl, supplierCategory, sourceUrl,
 * and category when the row has none. Never prices, never adds rows, never
 * Inventory or stock.
 */

const CATALOGUE_KEY = 'data/supplier-catalogue.json'
const BATCH = 50
const GAP_MS = 5000
const BLOCK_WAIT_MS = 90_000

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// On globalThis so the Auto Scanner (loaded from instrumentation) sees the same job.
const job: { running: boolean; stopRequested: boolean; progress: string } = ((globalThis as any).__r66NsrJob ??= {
  running: false,
  stopRequested: false,
  progress: '',
})

const STAGED_KEY = NSR_SYNC_KEY.replace(/\.json$/, '-staged.json')
interface Staged {
  finishedAt: string | null
  rows: Partial<SupplierCatalogueItem>[]
}

async function liveCategories(): Promise<string[]> {
  const saved = await blobRead<any>('data/product-options.json', {})
  const r = await db.query<{ val: string }>(
    `SELECT DISTINCT jsonb_array_elements_text(item_categories) AS val
       FROM products WHERE item_categories IS NOT NULL AND item_categories != '[]'::jsonb`
  )
  return [...new Set([...r.rows.map((x) => x.val), ...(saved.categories || [])].filter(Boolean))]
}

async function saveRows(rows: Partial<SupplierCatalogueItem>[]) {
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

async function lookupPatiently(sku: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await lookupNsr(sku)
    } catch (e) {
      if (e instanceof NsrBlockedError && attempt < 2) {
        job.progress = `${job.progress.split(' — ')[0]} — site busy, waiting 90s`
        await sleep(BLOCK_WAIT_MS)
        continue
      }
      throw e
    }
  }
}

async function run() {
  resetNsrCache()
  const all = await blobRead<SupplierCatalogueItem[]>(CATALOGUE_KEY, [])
  const rows = all.filter((r) => isNsrSupplier(r.supplierName || '') && siteCode(r.sku))
  const cats = await liveCategories()
  const report: NsrReport = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    status: 'running',
    message: 'Starting',
    total: rows.length,
    checked: 0,
    updated: [],
    noImage: [],
    unsorted: [],
    keptCategory: 0,
    notFound: [],
    staged: 0,
    appliedAt: null,
  }
  const finish = async (status: NsrReport['status'], message: string) => {
    Object.assign(report, { status, message, finishedAt: new Date().toISOString() })
    await blobWrite(NSR_SYNC_KEY, report)
  }
  // A new scan supersedes the last one's staged rows, so a stopped scan can't Apply old ones.
  await blobWrite(STAGED_KEY, { finishedAt: null, rows: [] } satisfies Staged)

  const staged: Partial<SupplierCatalogueItem>[] = []
  for (let start = 0; start < rows.length; start += BATCH) {
    const batch = rows.slice(start, start + BATCH)
    for (const row of batch) {
      if (job.stopRequested) {
        return finish('stopped', `Stopped by admin after ${report.checked} of ${report.total} — not a full scan, nothing staged or changed`)
      }
      job.progress = `Batch ${start / BATCH + 1} of ${Math.ceil(rows.length / BATCH)} — ${report.checked} of ${report.total} checked`
      let hit
      try {
        hit = await lookupPatiently(row.sku)
      } catch (e: any) {
        const why = e instanceof NsrBlockedError ? 'nsrslot.com is blocking requests' : e?.message || 'Lookup failed'
        return finish('stopped', `${why} — stopped after ${report.checked} of ${report.total}. Not a full scan, nothing staged or changed.`)
      }
      report.checked++

      if (!hit) report.notFound.push(row.sku)
      else {
        const m = mapNsrCategory(hit, row.description, cats)
        const hasCat = !!(row.category || '').trim()
        if (!hit.imageUrl) report.noImage.push(row.sku)
        if (!m.category && !hasCat) report.unsorted.push({ sku: row.sku, supplierCategory: m.supplierCategory || '—' })
        if (hasCat) report.keptCategory++
        const category = hasCat ? row.category! : m.category
        staged.push({
          supplierId: row.supplierId,
          sku: row.sku,
          ...(hit.imageUrl ? { imageUrl: hit.imageUrl } : {}),
          category,
          supplierCategory: m.supplierCategory,
          sourceUrl: hit.url,
        })
        report.updated.push({ sku: row.sku, imageUrl: hit.imageUrl, category, supplierCategory: m.supplierCategory })
      }
      await sleep(GAP_MS)
    }
    report.message = `Checked ${report.checked} of ${report.total}`
    await blobWrite(NSR_SYNC_KEY, report)
  }
  // Full scan finished — stage it for review. Nothing is written until Apply.
  await blobWrite(STAGED_KEY, { finishedAt: new Date().toISOString(), rows: staged } satisfies Staged)
  report.staged = staged.length
  return finish(
    'done',
    `Full scan finished — waiting for your review: ${report.updated.length} found, ${report.notFound.length} not on nsrslot.com, ${report.unsorted.length} need a category. Nothing applied yet.`
  )
}

export async function GET() {
  const [report, staged] = await Promise.all([
    blobRead<NsrReport | null>(NSR_SYNC_KEY, null),
    blobRead<Staged>(STAGED_KEY, { finishedAt: null, rows: [] }),
  ])
  return NextResponse.json({ job, report, staged: staged.rows.length })
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const action = String(body.action || '')

    if (action === 'test') {
      const sku = String(body.sku || 'NSR-3041').trim()
      const hit = await lookupNsr(sku)
      const mapped = hit ? mapNsrCategory(hit, '', await liveCategories()) : null
      return NextResponse.json({ ok: true, searched: siteCode(sku), hit, mapped })
    }

    if (action === 'apply' || action === 'discard') {
      if (job.running) return NextResponse.json({ error: 'A scan is running — wait for it to finish' }, { status: 409 })
      const staged = await blobRead<Staged>(STAGED_KEY, { finishedAt: null, rows: [] })
      if (staged.rows.length === 0) return NextResponse.json({ error: 'Nothing is waiting for review' }, { status: 400 })
      if (action === 'apply') {
        for (let i = 0; i < staged.rows.length; i += BATCH) await saveRows(staged.rows.slice(i, i + BATCH))
      }
      await blobWrite(STAGED_KEY, { finishedAt: null, rows: [] } satisfies Staged)
      const report = await blobRead<NsrReport | null>(NSR_SYNC_KEY, null)
      if (report) {
        const when = new Date().toISOString()
        await blobWrite(NSR_SYNC_KEY, {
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

    if (action === 'start') {
      if (job.running) return NextResponse.json({ error: 'A scan is already running', job }, { status: 409 })
      Object.assign(job, { running: true, stopRequested: false, progress: 'Starting' })
      void (async () => {
        try {
          await run()
        } catch (e: any) {
          await blobWrite(NSR_SYNC_KEY, {
            ...((await blobRead<NsrReport | null>(NSR_SYNC_KEY, null)) || {}),
            status: 'stopped',
            message: e?.message || 'Scan failed',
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
    const status = e instanceof NsrBlockedError ? 429 : 500
    return NextResponse.json({ error: e?.message || 'Failed' }, { status })
  }
}
