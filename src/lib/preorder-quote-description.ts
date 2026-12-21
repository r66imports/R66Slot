// Pre-Order Dashboard → Quote description sync.
//
// A card's Send-to writes each client's Quote line as "SKU – Description" (the card's
// Item Description). Editing the description on the card afterwards left every Quote
// already made from it with the old text. Saving the card now rewrites those lines.
//
// Scope — deliberately narrow:
//   • Only Quotes (plain, Pre Order Deposit and Factory Order Deposit). Sales Orders and
//     Invoices are left as issued.
//   • Only Quotes LINKED from this card (customers[].linkedDocId / linkedDocNumber).
//   • Archived Quotes are never touched.
//   • Only lines whose SKU is the card's SKU (old or new, if the SKU was edited too). Qty,
//     price and every other line stay as they are.
//
// Same file on R66Slot and R66Emporium. Skill: /preorder-quote-description.

import { blobRead, blobReplaceArrayItem } from '@/lib/blob-storage'
import { normalizeSku, sameSku, lineSku } from '@/lib/line-sku'

const DOCS_KEY = 'data/order-documents.json'

export interface QuoteDescriptionSyncResult {
  docNumber: string
  lines: number
}

export async function syncQuoteDescriptions(opts: {
  oldSku: string
  newSku: string
  description: string
  customers: Array<{ linkedDocId?: string; linkedDocNumber?: string }>
}): Promise<QuoteDescriptionSyncResult[]> {
  const newSku = normalizeSku(opts.newSku)
  const oldSku = normalizeSku(opts.oldSku) || newSku
  const title = String(opts.description ?? '').trim()
  if (!newSku || !title) return []

  const ids = new Set<string>()
  const nums = new Set<string>()
  for (const c of opts.customers || []) {
    if (c?.linkedDocId) ids.add(c.linkedDocId)
    if (c?.linkedDocNumber) nums.add(c.linkedDocNumber)
  }
  if (ids.size === 0 && nums.size === 0) return []

  const docs = await blobRead<any[]>(DOCS_KEY, [])
  const wanted = `${newSku} – ${title}`
  const out: QuoteDescriptionSyncResult[] = []

  for (const doc of docs) {
    if (!doc || doc.type !== 'quote' || doc.status === 'archived') continue
    if (!ids.has(doc.id) && !nums.has(doc.docNumber)) continue
    let changed = 0
    const lineItems = (doc.lineItems || []).map((li: any) => {
      const s = lineSku(li)
      if (!sameSku(s, oldSku) && !sameSku(s, newSku)) return li
      if (li.description === wanted && (!li.sku || li.sku === newSku)) return li
      changed++
      return { ...li, description: wanted, ...(li.sku ? { sku: newSku } : {}) }
    })
    if (!changed) continue
    await blobReplaceArrayItem(DOCS_KEY, doc.id, { ...doc, lineItems, updatedAt: new Date().toISOString() })
    out.push({ docNumber: doc.docNumber, lines: changed })
  }
  return out
}
