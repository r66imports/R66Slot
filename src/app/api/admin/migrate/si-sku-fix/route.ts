import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { blobRead, blobWrite } from '@/lib/blob-storage'

/**
 * Merge Slotcar Supply "SI" SKUs into the plain Slot.it code (user, 7 Dec 2026):
 * "SI" is Slotcar Supply's prefix for Slot.it, so SICA60B-EDD = CA60B,
 * SICA14F-EDD = CA14F, SIPT1209 = PT1209.
 *
 * GET  — preview, writes nothing.
 * POST — run. Renames the SKU TEXT everywhere it lives so history stays attached:
 *   products, order documents (line sku + leading "SKU – " of the description),
 *   stock_audit_log (sku only — no quantity is touched; a rename would otherwise
 *   orphan the ledger), worksheets, price lists, SKU entity map, backorders,
 *   pre-order list, supplier pre-orders, consignment orders, pre-order dashboard,
 *   supplier catalogue.
 * Never posts a stock movement: documents are rewritten in the blob, not re-saved.
 *
 * A plain-code product that already exists is merged only when it has no order
 * lines and no stock log rows (its photos move across, then it is deleted);
 * otherwise that SKU is skipped and reported.
 */

const SLOTIT_FAMILY = /^(CA|CH|CS|PA|PI|PS|PT|GS|GA|GI|GO|GM|W|SP|KK|MN|MX|TL|SCP|CN)\d/
function plainOf(sku: string): string | null {
  const s = String(sku || '').trim().toUpperCase()
  const m = s.match(/^SI([A-Z]{1,3}\d[A-Z0-9]*)(?:-EDD)?$/)
  if (!m || !SLOTIT_FAMILY.test(m[1])) return null
  return m[1]
}

const BLOBS = [
  'data/order-documents.json',
  'data/worksheets.json',
  'data/inventory-pricelists.json',
  'data/backorders.json',
  'data/preorder-list.json',
  'data/supplier-preorders.json',
  'data/consignment-orders.json',
  'data/preorder-dashboard.json',
]

/** Rename every `sku` field (and a description that starts "SKU – ") anywhere in a blob. */
function rewrite(node: any, map: Map<string, string>, hits: string[], where: string): any {
  if (Array.isArray(node)) return node.map((n) => rewrite(n, map, hits, where))
  if (!node || typeof node !== 'object') return node
  const out: any = {}
  for (const [k, v] of Object.entries(node)) out[k] = rewrite(v, map, hits, where)
  const sku = typeof out.sku === 'string' ? out.sku.trim().toUpperCase() : ''
  const to = sku ? map.get(sku) : undefined
  // Older document lines carry no sku field — the SKU is only the leading
  // "SKU – Title" token of the description (Line-item SKU rule).
  if (!sku && typeof out.description === 'string' && ('qty' in out || 'unitPrice' in out)) {
    const m = out.description.match(/^\s*(\S+)(\s+[–—-]\s)/)
    const dTo = m ? map.get(m[1].toUpperCase()) : undefined
    if (m && dTo) {
      hits.push(`${where}: ${m[1]} → ${dTo} (description)`)
      out.description = dTo + out.description.slice(out.description.indexOf(m[1]) + m[1].length)
    }
  }
  if (to) {
    hits.push(`${where}: ${out.sku} → ${to}`)
    out.sku = to
    for (const f of ['description', 'title']) {
      if (typeof out[f] === 'string' && out[f].toUpperCase().startsWith(sku + ' ')) out[f] = to + out[f].slice(sku.length)
    }
  }
  return out
}

async function plan() {
  const prods = (await db.query(`SELECT id, sku, title, images, image_url FROM products WHERE UPPER(sku) LIKE 'SI%'`)).rows
  const map = new Map<string, string>()
  const products: { id: string; from: string; to: string; merge?: { id: string; images: unknown; image_url: string } | null; skip?: string }[] = []
  for (const p of prods) {
    const to = plainOf(p.sku)
    if (!to) continue
    map.set(String(p.sku).trim().toUpperCase(), to)
    const clash = (await db.query(`SELECT id, images, image_url FROM products WHERE UPPER(TRIM(sku)) = $1 AND id <> $2`, [to, p.id])).rows[0]
    if (!clash) { products.push({ id: p.id, from: p.sku, to }); continue }
    const logRows = Number((await db.query(`SELECT COUNT(*) AS n FROM stock_audit_log WHERE UPPER(sku) = $1`, [to]).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n)
    const docs = await blobRead<any[]>('data/order-documents.json', [])
    const used = docs.some((d) => (d.lineItems || []).some((li: any) => String(li.sku || '').trim().toUpperCase() === to))
    if (logRows > 0 || used) products.push({ id: p.id, from: p.sku, to, skip: `${to} already exists with ${used ? 'order lines' : ''}${used && logRows ? ' and ' : ''}${logRows ? 'stock log rows' : ''}` })
    else products.push({ id: p.id, from: p.sku, to, merge: clash })
  }
  for (const p of products) if (p.skip) map.delete(p.from.trim().toUpperCase())
  // Catalogue / blob-only SI SKUs (no product) are renamed too.
  const cat = await blobRead<any[]>('data/supplier-catalogue.json', [])
  for (const r of cat) { const to = plainOf(r.sku); if (to && !products.some((p) => p.skip && p.from.toUpperCase() === String(r.sku).toUpperCase())) map.set(String(r.sku).trim().toUpperCase(), to) }
  return { products, map }
}

export async function GET() {
  try {
    const { products, map } = await plan()
    const logs = (await db.query(`SELECT sku, COUNT(*) AS n FROM stock_audit_log WHERE UPPER(sku) = ANY($1) GROUP BY sku`, [[...map.keys()]]).catch(() => ({ rows: [] }))).rows
    const blobs: Record<string, string[]> = {}
    for (const key of BLOBS) { const hits: string[] = []; rewrite(await blobRead<any>(key, []), map, hits, key); if (hits.length) blobs[key] = hits }
    return NextResponse.json({ renames: Object.fromEntries(map), products, stockLogRows: logs, blobs })
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}

export async function POST() {
  const changes: string[] = []
  const errors: string[] = []
  try {
    const { products, map } = await plan()
    if (map.size === 0) return NextResponse.json({ changes: ['nothing to merge'], errors })

    // 1. Products
    for (const p of products) {
      if (p.skip) { changes.push(`products: SKIPPED ${p.from} — ${p.skip}`); continue }
      try {
        if (p.merge) {
          const cur = (await db.query(`SELECT images, image_url FROM products WHERE id = $1`, [p.id])).rows[0]
          const hasPhotos = (Array.isArray(cur?.images) && cur.images.length > 0) || String(cur?.image_url || '').trim()
          if (!hasPhotos) await db.query(`UPDATE products SET images = $1, image_url = $2 WHERE id = $3`, [JSON.stringify(p.merge.images || []), p.merge.image_url || '', p.id])
          await db.query(`DELETE FROM products WHERE id = $1`, [p.merge.id])
          changes.push(`products: DELETED empty duplicate ${p.to} (${p.merge.id})${hasPhotos ? '' : ', photos moved'}`)
        }
        await db.query(`UPDATE products SET sku = $1, updated_at = NOW() WHERE id = $2`, [p.to, p.id])
        changes.push(`products: RENAMED ${p.from} → ${p.to} (${p.id})`)
      } catch (e: any) { errors.push(`products ${p.from}: ${e.message}`) }
    }

    // 2. Stock log — SKU text only, so the ledger follows the product.
    for (const [from, to] of map) {
      try {
        const r = await db.query(`UPDATE stock_audit_log SET sku = $1 WHERE UPPER(sku) = $2`, [to, from])
        if (r.rowCount) changes.push(`stock_audit_log: ${from} → ${to} (${r.rowCount} rows)`)
      } catch (e: any) { errors.push(`stock_audit_log ${from}: ${e.message}`) }
    }

    // 3. Blobs
    for (const key of BLOBS) {
      try {
        const hits: string[] = []
        const data = await blobRead<any>(key, [])
        const next = rewrite(data, map, hits, key)
        if (hits.length) { await blobWrite(key, next); changes.push(...hits) }
      } catch (e: any) { errors.push(`${key}: ${e.message}`) }
    }

    // 4. SKU entity map (keyed by SKU)
    try {
      const em = await blobRead<Record<string, string>>('data/sku-entity-map.json', {})
      let changed = false
      const next: Record<string, string> = {}
      for (const [sku, ent] of Object.entries(em)) {
        const to = map.get(sku.trim().toUpperCase())
        if (to) { if (!next[to] && !em[to]) next[to] = ent; changed = true; changes.push(`sku-entity-map: ${sku} → ${to}`) } else next[sku] = ent
      }
      if (changed) await blobWrite('data/sku-entity-map.json', next)
    } catch (e: any) { errors.push(`sku-entity-map: ${e.message}`) }

    // 5. Supplier catalogue — drop the SI row when the plain row exists for that supplier, else rename.
    try {
      const cat = await blobRead<any[]>('data/supplier-catalogue.json', [])
      let changed = false
      const have = new Set(cat.map((r) => `${r.supplierId}|${String(r.sku).trim().toUpperCase()}`))
      const next = cat.filter((r) => {
        const to = map.get(String(r.sku).trim().toUpperCase())
        if (!to) return true
        changed = true
        if (have.has(`${r.supplierId}|${to}`)) { changes.push(`supplier-catalogue: REMOVED ${r.sku} (${to} already listed)`); return false }
        changes.push(`supplier-catalogue: ${r.sku} → ${to}`)
        r.sku = to
        return true
      })
      if (changed) await blobWrite('data/supplier-catalogue.json', next)
    } catch (e: any) { errors.push(`supplier-catalogue: ${e.message}`) }

    return NextResponse.json({ changes, errors })
  } catch (e: any) {
    return NextResponse.json({ error: e.message, changes, errors }, { status: 500 })
  }
}
