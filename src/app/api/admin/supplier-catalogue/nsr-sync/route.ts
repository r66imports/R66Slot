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
 *   POST { action: 'start' }     → background run, 50 per batch, 5s apart
 *   POST { action: 'stop' }      → stop after the current SKU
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

const job = { running: false, stopRequested: false, progress: '' }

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
  }
  const finish = async (status: NsrReport['status'], message: string) => {
    Object.assign(report, { status, message, finishedAt: new Date().toISOString() })
    await blobWrite(NSR_SYNC_KEY, report)
  }

  for (let start = 0; start < rows.length; start += BATCH) {
    const batch = rows.slice(start, start + BATCH)
    const pending: Partial<SupplierCatalogueItem>[] = []
    for (const row of batch) {
      if (job.stopRequested) {
        await saveRows(pending)
        return finish('stopped', `Stopped by admin after ${report.checked} of ${report.total}`)
      }
      job.progress = `Batch ${start / BATCH + 1} of ${Math.ceil(rows.length / BATCH)} — ${report.checked} of ${report.total} checked`
      let hit
      try {
        hit = await lookupPatiently(row.sku)
      } catch (e: any) {
        await saveRows(pending)
        const why = e instanceof NsrBlockedError ? 'nsrslot.com is blocking requests' : e?.message || 'Lookup failed'
        return finish('stopped', `${why} — stopped after ${report.checked} of ${report.total}. Everything up to there is saved.`)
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
        pending.push({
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
    await saveRows(pending)
    report.message = `Checked ${report.checked} of ${report.total}`
    await blobWrite(NSR_SYNC_KEY, report)
  }
  return finish(
    'done',
    `Done — ${report.updated.length} found, ${report.notFound.length} not on nsrslot.com, ${report.unsorted.length} need a category`
  )
}

export async function GET() {
  const report = await blobRead<NsrReport | null>(NSR_SYNC_KEY, null)
  return NextResponse.json({ job, report })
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
