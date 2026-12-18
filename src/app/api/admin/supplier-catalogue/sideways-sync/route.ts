import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { blobRead, blobWrite } from '@/lib/blob-storage'
import { POST as upsertCatalogue } from '@/app/api/admin/supplier-catalogue/route'
import {
  classify,
  cleanSku,
  scanCatalogue,
  SIDEWAYS_SUPPLIER_ID,
  SIDEWAYS_SUPPLIER_NAME,
  SYNC_KEY,
  type ScannedItem,
  type SyncState,
} from '@/lib/sideways-boutique'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Sideways (Slotcar Boutique) catalogue sync.
 *
 *   GET                       → status of the running / last scan, items and flags
 *   POST { action: 'scan' }   → start a scan in the background (login + walk the category)
 *   POST { action: 'map', supplierCategory, category } → remember "Pneus → Tyres", re-classify
 *   POST { action: 'apply' }  → upsert every SKU-bearing row into the Supplier Catalogue
 *
 * A scan never writes to the catalogue; only 'apply' does, and only catalogue rows —
 * never Inventory, never stock. Flags (unmatched / category missing) feed the Site
 * Build Task List from the blob below.
 */

const EMPTY: SyncState = { scannedAt: null, appliedAt: null, overrides: {}, raw: [], items: [], log: null }

// One scan at a time per server; Railway runs a single instance.
// On globalThis so the Auto Scanner (loaded from instrumentation) sees the same job.
const job: { running: boolean; progress: string; error: string; startedAt: string } = ((globalThis as any).__r66SidewaysJob ??= {
  running: false,
  progress: '',
  error: '',
  startedAt: '',
})

async function liveCategories(): Promise<string[]> {
  const saved = await blobRead<any>('data/product-options.json', {})
  const r = await db.query<{ val: string }>(
    `SELECT DISTINCT jsonb_array_elements_text(item_categories) AS val
       FROM products WHERE item_categories IS NOT NULL AND item_categories != '[]'::jsonb`
  )
  return [...new Set([...r.rows.map((x) => x.val), ...(saved.categories || [])].filter(Boolean))]
}

async function inventoryCategories(): Promise<Record<string, string>> {
  const r = await db.query<{ sku: string; cat: string }>(
    `SELECT UPPER(TRIM(sku)) AS sku, item_categories->>0 AS cat
       FROM products
      WHERE sku IS NOT NULL AND item_categories IS NOT NULL AND item_categories != '[]'::jsonb`
  )
  return Object.fromEntries(r.rows.filter((x) => x.cat).map((x) => [x.sku, x.cat]))
}

async function reclassify(state: SyncState): Promise<SyncState> {
  const [cats, inv] = await Promise.all([liveCategories(), inventoryCategories()])
  return { ...state, items: classify(state.raw, cats, state.overrides, inv) }
}

function summary(items: ScannedItem[]) {
  const by = (f: string) => items.filter((i) => i.flag === f).length
  return {
    total: items.length,
    mapped: items.filter((i) => !i.flag).length,
    unmatched: by('unmatched'),
    missingCategory: by('missing-category'),
    noSku: by('no-sku'),
    noPrice: by('no-price'),
  }
}

export async function GET() {
  const state = await blobRead<SyncState>(SYNC_KEY, EMPTY)
  return NextResponse.json({
    job,
    configured: !!(process.env.SIDEWAYS_BOUTIQUE_EMAIL && process.env.SIDEWAYS_BOUTIQUE_PASSWORD),
    scannedAt: state.scannedAt,
    appliedAt: state.appliedAt,
    overrides: state.overrides,
    summary: summary(state.items),
    items: state.items,
    log: state.log,
  })
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const action = String(body.action || '')

    if (action === 'scan') {
      const email = process.env.SIDEWAYS_BOUTIQUE_EMAIL
      const password = process.env.SIDEWAYS_BOUTIQUE_PASSWORD
      if (!email || !password) {
        return NextResponse.json(
          { error: 'Set SIDEWAYS_BOUTIQUE_EMAIL and SIDEWAYS_BOUTIQUE_PASSWORD on Railway first' },
          { status: 400 }
        )
      }
      if (job.running) return NextResponse.json({ error: 'A scan is already running', job }, { status: 409 })

      Object.assign(job, { running: true, progress: 'Starting', error: '', startedAt: new Date().toISOString() })
      // Background — a full walk takes minutes; the page polls GET.
      void (async () => {
        try {
          const { items, log } = await scanCatalogue({
            email,
            password,
            base: process.env.SIDEWAYS_BOUTIQUE_URL || undefined,
            categoryPath: process.env.SIDEWAYS_BOUTIQUE_CATEGORY || undefined,
            onProgress: (m) => (job.progress = m),
          })
          const prev = await blobRead<SyncState>(SYNC_KEY, EMPTY)
          const next = await reclassify({ ...prev, raw: items, log, scannedAt: new Date().toISOString() })
          await blobWrite(SYNC_KEY, next)
          job.progress = `Done — ${items.length} items`
        } catch (e: any) {
          job.error = e?.message || 'Scan failed'
          job.progress = ''
        } finally {
          job.running = false
        }
      })()
      return NextResponse.json({ started: true, job }, { status: 202 })
    }

    // The file the browser script downloads — same rows a server scan would produce.
    if (action === 'upload') {
      const incoming: any[] = Array.isArray(body.items) ? body.items : []
      if (incoming.length === 0) return NextResponse.json({ error: 'That file has no items' }, { status: 400 })
      const raw = incoming.slice(0, 5000).map((i) => ({
        sku: cleanSku(i.sku),
        description: String(i.description || '').trim().slice(0, 300),
        wholesalePrice: Number(i.wholesalePrice) > 0 ? Math.round(Number(i.wholesalePrice) * 100) / 100 : 0,
        currency: 'EUR' as const,
        imageUrl: /^https:\/\//.test(String(i.imageUrl || '')) ? String(i.imageUrl) : '',
        url: /^https:\/\/www\.slotcar-boutique\.com\//.test(String(i.url || '')) ? String(i.url) : '',
        supplierPath: (Array.isArray(i.supplierPath) ? i.supplierPath : []).map((x: any) => String(x).trim().slice(0, 120)).filter(Boolean),
      }))
      const prev = await blobRead<SyncState>(SYNC_KEY, EMPTY)
      const log = {
        pagesFetched: 0,
        categoriesWalked: [...new Set(raw.map((r) => r.supplierPath.join(' › ')))],
        warnings: Array.isArray(body.log) ? body.log.map(String).slice(0, 50) : [],
      }
      const next = await reclassify({ ...prev, raw, log, scannedAt: new Date().toISOString() })
      await blobWrite(SYNC_KEY, next)
      return NextResponse.json({ ok: true, summary: summary(next.items) })
    }

    if (action === 'map') {
      const from = String(body.supplierCategory || '').trim()
      const to = String(body.category || '').trim()
      if (!from) return NextResponse.json({ error: 'supplierCategory required' }, { status: 400 })
      const state = await blobRead<SyncState>(SYNC_KEY, EMPTY)
      const overrides = { ...state.overrides }
      if (to) overrides[from] = to
      else delete overrides[from]
      const next = await reclassify({ ...state, overrides })
      await blobWrite(SYNC_KEY, next)
      return NextResponse.json({ ok: true, summary: summary(next.items) })
    }

    if (action === 'reclassify') {
      const next = await reclassify(await blobRead<SyncState>(SYNC_KEY, EMPTY))
      await blobWrite(SYNC_KEY, next)
      return NextResponse.json({ ok: true, summary: summary(next.items) })
    }

    if (action === 'apply') {
      const state = await reclassify(await blobRead<SyncState>(SYNC_KEY, EMPTY))
      const rows = state.items
        .filter((i) => i.sku)
        .map((i) => ({
          supplierId: SIDEWAYS_SUPPLIER_ID,
          supplierName: SIDEWAYS_SUPPLIER_NAME,
          brand: 'Sideways',
          sku: i.sku,
          description: i.description,
          // A row the shop showed no price for keeps whatever price it had.
          ...(i.wholesalePrice > 0 ? { wholesalePrice: i.wholesalePrice } : {}),
          currency: 'EUR',
          ...(i.imageUrl ? { imageUrl: i.imageUrl } : {}),
          // Flagged rows keep a blank category until a human decides.
          category: i.category,
          supplierCategory: i.supplierPath.join(' › '),
          sourceUrl: i.url,
          source: 'sync',
          active: true,
        }))
      if (rows.length === 0) return NextResponse.json({ error: 'Nothing scanned yet — run a scan first' }, { status: 400 })

      const res = await upsertCatalogue(
        new Request('http://local/api/admin/supplier-catalogue', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: rows }),
        })
      )
      const out = await res.json()
      if (!res.ok) return NextResponse.json(out, { status: res.status })
      await blobWrite(SYNC_KEY, { ...state, appliedAt: new Date().toISOString() })
      return NextResponse.json({ ok: true, added: out.added, updated: out.updated, summary: summary(state.items) })
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Failed' }, { status: 500 })
  }
}
