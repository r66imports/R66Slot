import { blobRead, blobReplaceArrayItem } from '@/lib/blob-storage'
import { lineSku, skuKey } from '@/lib/line-sku'
import type { SupplierOrderLine } from '@/types/supplier-order'

const SUPPLIER_ORDERS_KEY = 'data/supplier-orders.json'
const DOCS_KEY = 'data/order-documents.json'

const norm = (s: unknown) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')

/**
 * A client line on a supplier order is done once that client has been
 * INVOICED for the SKU — the goods arrived and were billed. Left active it
 * still counts as "on order" and invites a second order for the same thing.
 *
 * Match: same client (email, else name), same SKU, invoice dated on or after
 * the supplier-order line. Invoice qty is shared out oldest line first; a line
 * clears only when fully covered. Any invoice status counts, archived included.
 * Lines with no client (our own stock orders) are never touched.
 *
 * Marks matched lines status 'complete' with a note naming the invoice(s).
 * Returns the lines it cleared.
 */
export async function clearInvoicedSupplierOrderLines(): Promise<SupplierOrderLine[]> {
  const lines = await blobRead<SupplierOrderLine[]>(SUPPLIER_ORDERS_KEY, [])
  const active = lines.filter(
    (l) => l.status === 'active' && l.sku && (l.clientEmail || l.clientName)
  )
  if (active.length === 0) return []
  const docs = await blobRead<any[]>(DOCS_KEY, [])
  const invoices = docs.filter((d) => d?.type === 'invoice')

  // Remaining invoiced qty per invoice + SKU, shared across lines as they consume it.
  const left = new Map<string, number>()
  const keyOf = (docId: string, sku: string) => `${docId}|${sku}`
  for (const d of invoices) {
    for (const li of d.lineItems || []) {
      const k = skuKey(lineSku(li))
      if (!k) continue
      const kk = keyOf(d.id, k)
      left.set(kk, (left.get(kk) || 0) + (Number(li.qty) || 0))
    }
  }

  const sameClient = (l: SupplierOrderLine, d: any) => {
    const le = norm(l.clientEmail)
    const de = norm(d.clientEmail)
    if (le && de) return le === de
    return !!norm(l.clientName) && norm(l.clientName) === norm(d.clientName)
  }

  const cleared: SupplierOrderLine[] = []
  const now = new Date().toISOString()
  const ordered = [...active].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  for (const l of ordered) {
    const sku = skuKey(l.sku)
    const since = l.createdAt.slice(0, 10)
    const cands = invoices
      .filter((d) => String(d.date || d.createdAt || '').slice(0, 10) >= since && sameClient(l, d))
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    const have = cands.reduce((n, d) => n + (left.get(keyOf(d.id, sku)) || 0), 0)
    if (have < l.qty) continue

    let need = l.qty
    const used: string[] = []
    for (const d of cands) {
      if (need <= 0) break
      const kk = keyOf(d.id, sku)
      const take = Math.min(left.get(kk) || 0, need)
      if (take <= 0) continue
      left.set(kk, (left.get(kk) || 0) - take)
      need -= take
      used.push(d.docNumber)
    }
    const next: SupplierOrderLine = {
      ...l,
      status: 'complete',
      notes: [l.notes, `Auto-cleared — invoiced on ${used.join(', ')}`].filter(Boolean).join(' · '),
      updatedAt: now,
    }
    await blobReplaceArrayItem(SUPPLIER_ORDERS_KEY, l.id, next)
    cleared.push(next)
  }
  return cleared
}
