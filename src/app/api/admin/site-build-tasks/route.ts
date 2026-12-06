import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { blobRead, blobWrite } from '@/lib/blob-storage'
import { GET as getStockAudit } from '@/app/api/admin/orders/stock-audit/route'
import snapshot from '@/lib/site-build-audit-2026-11-28.json'
import { SYNC_KEY as SIDEWAYS_SYNC_KEY, FLAG_TEXT, type SyncState } from '@/lib/sideways-boutique'

/**
 * Site Build Task List — the worksheet / Excel stock audit of 28 Nov 2026 turned into a
 * fix-it list. Every task re-checks live data on each load, so a row ticks itself the
 * moment the underlying problem is gone. Manual ticks ("checked — correct as is") and
 * shelf counts recorded from the page live in the blob below.
 *
 * The snapshot holds what the audit found: expected = 22 Mar 2026 Excel export qty
 * + worksheet lines since + sales since + reservations. It is a point-in-time file
 * and is never rewritten; progress is measured against it.
 */

const KEY = 'data/site-build-tasks.json'
const AUDIT_AT = '2026-11-28T17:00:00Z'

type Mark = { checked?: boolean; note?: string; counted?: number; at: string }
type Marks = Record<string, Mark>

type SnapRow = {
  sku: string; title: string
  kind: 'short' | 'over' | 'between' | 'unticked' | 'missing'
  excel: number | null; wsSent: number | null; wsUnticked: number | null
  soldAfter: number | null; reserved: number | null
  expected: number | null; expectedIfUnticked: number | null
  liveAtAudit: number | null; gap: number | null; worksheets: string
}

export type TaskRow = {
  key: string
  label: string
  detail?: string
  liveQty?: number | null
  expected?: number | null
  gap?: number | null
  productId?: string | null
  link?: string
  linkLabel?: string
  countable?: boolean
  auto: boolean            // condition cleared in live data
  autoReason?: string
  manual?: Mark
  done: boolean
}

export type TaskGroup = {
  id: string
  step: number
  title: string
  why: string
  how: string[]
  rows: TaskRow[]
}

export async function GET() {
  try {
    const marks = await blobRead<Marks>(KEY, {})
    const snap = snapshot as SnapRow[]

    // ── Live products ──
    const prodRes = await db.query(
      `SELECT id, sku, title, COALESCE(quantity, 0) AS quantity FROM products WHERE sku IS NOT NULL AND sku <> ''`
    )
    const prodBySku: Record<string, { id: string; title: string; qty: number }[]> = {}
    for (const r of prodRes.rows) {
      const k = String(r.sku).trim().toUpperCase()
      ;(prodBySku[k] ||= []).push({ id: String(r.id), title: r.title, qty: Number(r.quantity) || 0 })
    }
    const prod = (sku: string) => prodBySku[sku.toUpperCase()]?.[0]

    // ── Stock movements written by hand since the audit (count / correction / worksheet push) ──
    const touched: Record<string, { at: string; ref: string; after: number | null }> = {}
    try {
      const logRes = await db.query(
        `SELECT UPPER(sku) AS sku, MAX(created_at) AS at,
                (ARRAY_AGG(reference ORDER BY created_at DESC))[1] AS ref,
                (ARRAY_AGG(qty_after ORDER BY created_at DESC))[1] AS after
           FROM stock_audit_log
          WHERE created_at > $1 AND source IN ('stocktake', 'inventory_save', 'manual', 'product_create')
          GROUP BY UPPER(sku)`,
        [AUDIT_AT]
      )
      for (const r of logRes.rows) touched[r.sku] = { at: new Date(r.at).toISOString(), ref: r.ref || '', after: r.after }
    } catch { /* no log table yet */ }

    const fmt = (iso: string) => iso.slice(0, 10)
    const finish = (row: Omit<TaskRow, 'done' | 'manual'>): TaskRow => {
      const manual = marks[row.key]
      return { ...row, manual, done: row.auto || !!manual?.checked || manual?.counted != null }
    }

    // A stock row is cleared by a counted / corrected quantity after the audit date
    const stockRow = (key: string, s: SnapRow): TaskRow => {
      const p = prod(s.sku)
      const t = touched[s.sku.toUpperCase()]
      const counted = marks[key]?.counted
      return finish({
        key,
        label: s.sku,
        detail: [s.title, s.worksheets ? `Worksheets: ${s.worksheets}` : '', s.excel != null ? `22 Mar Excel: ${s.excel}` : ''].filter(Boolean).join(' · '),
        liveQty: p ? p.qty : null,
        expected: s.expected,
        gap: s.gap,
        productId: p?.id ?? null,
        link: p ? `/admin/products/${p.id}` : undefined,
        linkLabel: 'Open product',
        countable: !!p,
        auto: !!t,
        autoReason: t
          ? `Qty set to ${t.after ?? '?'} on ${fmt(t.at)} (${t.ref || 'stock log'})`
          : counted != null ? `Shelf count ${counted} recorded` : undefined,
      })
    }

    const groups: TaskGroup[] = []

    // ── Step 1 · Negative stock (live) ──
    const negRows: TaskRow[] = []
    const negSkus = new Set<string>()
    for (const [sku, list] of Object.entries(prodBySku)) {
      for (const p of list) if (p.qty < 0) { negSkus.add(sku); negRows.push(finish({
        key: `neg:${sku}`, label: sku, detail: p.title, liveQty: p.qty, expected: null, gap: null,
        productId: p.id, link: `/admin/products/${p.id}`, linkLabel: 'Open product', countable: true, auto: false,
      })) }
    }
    // Rows that were negative at audit time and are now fixed stay visible, ticked
    for (const s of snap) {
      if (s.liveAtAudit != null && s.liveAtAudit < 0 && !negSkus.has(s.sku.toUpperCase())) {
        const p = prod(s.sku)
        negRows.push(finish({
          key: `neg:${s.sku.toUpperCase()}`, label: s.sku, detail: s.title, liveQty: p?.qty ?? null,
          productId: p?.id ?? null, link: p ? `/admin/products/${p.id}` : undefined, linkLabel: 'Open product',
          auto: true, autoReason: `No longer negative (now ${p?.qty ?? 'removed'})`,
        }))
      }
    }
    groups.push({
      id: 'negative', step: 1, title: 'Negative stock — sold with nothing booked in',
      why: 'These SKUs show a quantity below zero. Something was invoiced or sold before the stock was ever loaded, so the book cannot be right.',
      how: [
        'Go to the shelf and count the SKU.',
        'Type the count into "Record count" on this row and press Save. It writes the qty as a Stocktake so the audit reads it correctly.',
        'If the stock really never arrived, find the invoice that sold it (Stock Audit → SKU) and back-order it instead.',
        'Ticks itself as soon as the qty is 0 or more.',
      ],
      rows: negRows.map(r => (r.liveQty != null && r.liveQty >= 0 ? { ...r, auto: true, done: true, autoReason: r.autoReason || 'Qty is no longer negative' } : r)),
    })

    // ── Step 2 · Duplicate SKUs (live) ──
    const dupRows: TaskRow[] = Object.entries(prodBySku).filter(([, l]) => l.length > 1).map(([sku, l]) => finish({
      key: `dup:${sku}`, label: sku, detail: `${l.length} products share this SKU — qty ${l.map(p => p.qty).join(' + ')}`,
      liveQty: l.reduce((t, p) => t + p.qty, 0), link: `/admin/products/${l[1].id}`, linkLabel: 'Open 2nd copy', auto: false,
    }))
    groups.push({
      id: 'duplicates', step: 2, title: 'Duplicate products — one SKU, two records',
      why: 'Two products with the same SKU split the stock and the sales between them, so neither one can ever balance.',
      how: [
        'Open both copies. Keep the one with the photos, page and sales history.',
        'Add the other copy\'s qty onto the keeper, then archive or delete the extra copy.',
        'Ticks itself when only one product carries the SKU.',
      ],
      rows: dupRows,
    })

    // ── Step 3 · Short (needs a shelf count) ──
    groups.push({
      id: 'short', step: 3, title: 'Short — Inventory holds fewer than the imports say',
      why: 'Expected = 22 Mar Excel export + worksheet lines since + sales since + reservations. Inventory is lower, so either units walked, a sale was missed, or the import qty was wrong (e.g. Revo supplier stock-list qty loaded as ours).',
      how: [
        'Count the shelf. Never type the expected figure in without counting — paperwork that mints stock is worse than the gap.',
        'Enter the count in "Record count" and Save (logged as a Stocktake).',
        'If the shelf agrees with Inventory as it stands, press "Correct as is" and note why (e.g. "Revo list qty was supplier stock").',
        'Ticks itself when a count or qty correction is logged after 28 Nov 2026.',
      ],
      rows: snap.filter(s => s.kind === 'short').sort((a, b) => (a.gap ?? 0) - (b.gap ?? 0)).map(s => stockRow(`short:${s.sku}`, s)),
    })

    // ── Step 4 · Over (stock came in unrecorded) ──
    groups.push({
      id: 'over', step: 4, title: 'Over — Inventory holds more than the imports say',
      why: 'More units are on the book than any worksheet or Excel import accounts for. Usually stock was typed in by hand, or a supplier invoice never got a worksheet.',
      how: [
        'Count the shelf first.',
        'If the units are really there: find the supplier invoice and put it on a worksheet so the cost is recorded — but do NOT press Update Qty\'s for units already in Inventory (it ADDS).',
        'If they are not there: Record the count.',
        'Ticks itself when a count or correction is logged, or press "Correct as is" once the paperwork is on a worksheet.',
      ],
      rows: snap.filter(s => s.kind === 'over').sort((a, b) => (b.gap ?? 0) - (a.gap ?? 0)).map(s => stockRow(`over:${s.sku}`, s)),
    })

    // ── Step 5 · Unticked worksheet lines — did they land? ──
    let sheets: any[] = []
    try { sheets = await blobRead<any[]>('data/worksheets.json', []) } catch { /* none */ }
    const sheetRows: TaskRow[] = sheets
      .filter(s => (s.items || []).some((i: any) => !i.sentToInventory && Number(i.qty) > 0) || marks[`sheet:${s.id}`])
      .map(s => {
        const open = (s.items || []).filter((i: any) => !i.sentToInventory && Number(i.qty) > 0)
        const units = open.reduce((t: number, i: any) => t + (Number(i.qty) || 0), 0)
        const cleared = open.length === 0 || !!s.archived
        return finish({
          key: `sheet:${s.id}`,
          label: `${s.date} — ${s.name}${s.supplierInvNumber ? ` (inv ${s.supplierInvNumber})` : ''}`,
          detail: open.length ? `${open.length} unticked lines, ${units} units: ${open.slice(0, 12).map((i: any) => `${i.sku}×${i.qty}`).join(', ')}${open.length > 12 ? ' …' : ''}` : 'All lines sent',
          link: `/admin/worksheet?id=${encodeURIComponent(s.id)}`, linkLabel: 'Open worksheet',
          auto: cleared, autoReason: cleared ? (s.archived ? 'Sheet archived' : 'Every line sent to Inventory') : undefined,
        })
      })
    groups.push({
      id: 'sheets', step: 5, title: 'Worksheets with lines never sent to Inventory',
      why: 'These lines were never pushed with Update Qty\'s. Some stock was loaded by Excel instead (the 14 Mar Sideways sheet matches the 22 Mar export), some may never have arrived — the 11 May Sideways DE2225 sheet has 55 of 56 lines unticked.',
      how: [
        'Open the sheet and check each unticked line against the shelf / the Step 3–4 rows for that SKU.',
        'Stock already in Inventory (loaded by Excel or by hand): do NOT press Update Qty\'s — it ADDS and would double the qty. Archive the sheet.',
        'Stock that landed and is NOT in Inventory: select the lines and press Update Qty\'s.',
        'Never arrived: delete the line or move it to a back order.',
        'Ticks itself when every line is sent or the sheet is archived.',
      ],
      rows: sheetRows,
    })

    // ── Step 6 · Would balance if the unticked lines landed ──
    groups.push({
      id: 'unticked', step: 6, title: 'Balances only if the unticked worksheet lines landed',
      why: 'Inventory matches exactly when the unticked lines are counted as arrived. Likely fine — the stock came in, the tick was just never set.',
      how: [
        'Spot-check the shelf. If it agrees, press "Correct as is".',
        'Then tick/archive the worksheet in Step 5 — do NOT press Update Qty\'s (the units are already in).',
      ],
      rows: snap.filter(s => s.kind === 'unticked').map(s => stockRow(`unticked:${s.sku}`, s)),
    })

    // ── Step 7 · Between ──
    groups.push({
      id: 'between', step: 7, title: 'Part-landed — between the two expected figures',
      why: 'Inventory sits between "ticked lines only" and "all lines landed". Part of an unticked worksheet line probably arrived.',
      how: ['Count the shelf and Record the count.', 'Fix the worksheet line in Step 5 to the qty that really arrived.'],
      rows: snap.filter(s => s.kind === 'between').map(s => stockRow(`between:${s.sku}`, s)),
    })

    // ── Step 8 · Live Stock Audit: unsynced and oversold ──
    let auditRows: any[] = []
    try { auditRows = (await (await getStockAudit(new Request('http://local/api/admin/orders/stock-audit'))).json()).rows || [] } catch { /* audit unavailable */ }
    const live: TaskRow[] = []
    const liveKeys = new Set<string>()
    for (const r of auditRows) {
      if (r.status !== 'unsynced' && r.status !== 'oversold') continue
      const sku = String(r.sku).toUpperCase()
      const p = prod(sku)
      const key = `audit:${r.status}:${sku}`
      liveKeys.add(key)
      live.push(finish({
        key, label: sku,
        detail: r.status === 'unsynced'
          ? `Unsynced documents (stock never deducted): ${(r.unsyncedDocs || []).join(', ')}`
          : `Oversold — ${r.totalSoldQty} sold against ${r.impliedStarting} booked in`,
        liveQty: p?.qty ?? r.currentQty,
        link: r.status === 'unsynced' && r.unsyncedDocs?.[0] ? `/admin/orders?tab=invoices&open=${encodeURIComponent(r.unsyncedDocs[0])}` : '/admin/stock-audit',
        linkLabel: r.status === 'unsynced' ? 'Open document' : 'Open Stock Audit',
        productId: p?.id ?? null, countable: !!p, auto: false,
      }))
    }
    for (const k of Object.keys(marks)) if (k.startsWith('audit:') && !liveKeys.has(k)) {
      live.push(finish({ key: k, label: k.split(':')[2], detail: 'Cleared in Stock Audit', auto: true, autoReason: 'Stock Audit no longer flags this SKU' }))
    }
    groups.push({
      id: 'audit', step: 8, title: 'Stock Audit flags — unsynced and oversold',
      why: 'Live from Stock Audit. Unsynced = an invoice never deducted its stock. Oversold = more sold than ever came in.',
      how: [
        'Unsynced: open the document and re-save it so the stock deducts (check the qty first).',
        'Oversold: count the shelf and Record the count, or find the missing intake (worksheet / supplier invoice).',
        'Rows drop off Stock Audit by themselves once fixed — they tick here at the same time.',
      ],
      rows: live,
    })

    // ── Step 9 · In the Excel export but gone from Inventory ──
    groups.push({
      id: 'missing', step: 9, title: 'In the 22 Mar Excel export — no longer in Inventory',
      why: 'These SKUs were loaded by Excel in March and are not in Inventory today. Most were probably deleted or renamed on purpose (e.g. Revo RS-XXX → RSXXX), but a rename orphans its history.',
      how: [
        'Search the SKU in Products and Product Archive.',
        'Renamed or deleted on purpose: press "Correct as is" and note the new SKU.',
        'Should still exist: re-create the product.',
        'Ticks itself if a product with this SKU appears in Inventory again.',
      ],
      rows: snap.filter(s => s.kind === 'missing').map(s => {
        const p = prod(s.sku)
        return finish({
          key: `missing:${s.sku}`, label: s.sku, detail: `22 Mar Excel qty ${s.excel ?? 0}`,
          link: '/admin/products/archive', linkLabel: 'Check Product Archive',
          auto: !!p, autoReason: p ? 'Product exists in Inventory' : undefined,
        })
      }),
    })

    // ── Step 10 · Process fixes ──
    let imports: any[] = []
    try { imports = await blobRead<any[]>('data/invoice-imports.json', []) } catch { /* none */ }
    const byInv: Record<string, any[]> = {}
    for (const i of imports) if (i.invoiceNumber) (byInv[String(i.invoiceNumber)] ||= []).push(i)
    const procRows: TaskRow[] = Object.entries(byInv).filter(([, l]) => l.length > 1).map(([inv, l]) => {
      const sheet = sheets.find(s => s.id === l[0].wsId)
      return finish({
        key: `invdup:${inv}`, label: `Invoice ${inv} imported ${l.length}×`,
        detail: `${l[0].supplierName} → ${sheet ? `${sheet.date} ${sheet.name}` : 'worksheet missing'}. Check the sheet qtys were not pushed more than once (Update Qty's ADDS).`,
        link: sheet ? `/admin/worksheet?id=${encodeURIComponent(sheet.id)}` : '/admin/invoice-import', linkLabel: 'Open worksheet', auto: false,
      })
    })
    procRows.push(finish({
      key: 'proc:excel-import-log', label: 'Excel bulk import leaves no stock history',
      detail: 'Products → Import overwrites the qty and writes nothing to the stock log, so an Excel import can never be audited later. Developer change: make it add + log like Update Qty\'s.',
      auto: false,
    }))
    procRows.push(finish({
      key: 'proc:stocktake', label: 'Full shelf stocktake recorded',
      detail: 'Steps 3, 4 and 7 can only be closed honestly with a count. Tick when the whole shelf has been counted.',
      auto: false,
    }))
    // ── Sideways catalogue sync — SKUs the category mapping could not place ──
    // Re-read on every load: once the category exists (or a mapping is chosen on the
    // Supplier Catalogue page and the scan re-classified), the row clears itself.
    try {
      const sync = await blobRead<SyncState | null>(SIDEWAYS_SYNC_KEY, null)
      if (sync?.scannedAt) {
        const flagged = sync.items.filter((i) => i.flag === 'unmatched' || i.flag === 'missing-category' || i.flag === 'no-sku')
        const clean = new Set(sync.items.filter((i) => !i.flag).map((i) => i.sku))
        groups.push({
          id: 'sideways-categories', step: 10,
          title: 'Sideways catalogue — items with no category',
          why: `The Slotcar Boutique scan of ${fmt(sync.scannedAt)} could not put these SKUs in one of our Item Categories, or the category it wanted does not exist yet.`,
          how: [
            'Create the missing category (Products → Item Categories) or pick a mapping for the supplier category on Supplier Catalogue → Sideways sync.',
            'Press Re-check there; the row ticks itself once the SKU maps.',
          ],
          rows: flagged.map((i) => finish({
            key: `sideways:${i.sku || i.url}`,
            label: i.sku || '(no SKU)',
            detail: [
              i.description,
              `Supplier category: ${i.supplierPath.join(' › ') || '—'}`,
              i.flag ? FLAG_TEXT[i.flag as keyof typeof FLAG_TEXT] : '',
              i.suggested ? `Wanted: ${i.suggested}` : '',
            ].filter(Boolean).join(' · '),
            link: i.url || undefined,
            linkLabel: 'Supplier page',
            auto: !!i.sku && clean.has(i.sku),
          })),
        })
      }
    } catch { /* no scan yet */ }

    groups.push({
      id: 'process', step: 11, title: 'Process — stop new gaps opening',
      why: 'Things that let the gaps above happen in the first place.',
      how: ['Work each row, then tick it with a note.'],
      rows: procRows,
    })

    return NextResponse.json({ auditAt: AUDIT_AT, groups })
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}

// POST { key, checked?, note?, counted? } — a manual tick, note or recorded shelf count.
// { key, clear: true } removes the mark.
export async function POST(req: Request) {
  try {
    const body = await req.json()
    const key = String(body?.key || '').slice(0, 200)
    if (!key) return NextResponse.json({ error: 'key required' }, { status: 400 })
    const marks = await blobRead<Marks>(KEY, {})
    if (body.clear) delete marks[key]
    else {
      const prev = marks[key] || { at: '' }
      marks[key] = {
        ...prev,
        ...(body.checked !== undefined ? { checked: !!body.checked } : {}),
        ...(body.note !== undefined ? { note: String(body.note).slice(0, 500) } : {}),
        ...(body.counted !== undefined && Number.isFinite(Number(body.counted)) ? { counted: Math.trunc(Number(body.counted)) } : {}),
        at: new Date().toISOString(),
      }
    }
    await blobWrite(KEY, marks)
    return NextResponse.json({ ok: true, mark: marks[key] ?? null })
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
