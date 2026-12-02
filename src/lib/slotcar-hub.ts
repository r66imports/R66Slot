/**
 * Slotcar Hub — R66Slot (Rule 71).
 *
 * Every reseller holding consignment stock is a HUB: the stock we send to their location.
 * A hub's stock is what is still on that reseller's open consignment Sales Orders (Rule 69),
 * less what they have already reported sold and not yet been invoiced for.
 *
 * Every reseller sees what is at every hub — qty per item only, never prices or money.
 * A reseller can ask another hub for stock. When the holder ACCEPTS, the qty comes off the
 * holder's Sales Order and goes onto the requester's newest consignment Sales Order at the same
 * price. Shelf stock is not touched — the goods were already out on consignment. Whoever holds
 * the stock owes for it: their sales go SO → new invoice as always, so the money follows the car.
 */

import { skuFromDescription } from '@/lib/profit'
import { type ConsignmentOrder, isOpenConsignmentSO, lineKey, pendingByLine } from '@/lib/consignment'

export const HUB_REQUESTS_KEY = 'data/slotcar-hub-requests.json'

export interface HubRequest {
  id: string
  sku: string
  description: string
  qty: number
  note?: string
  /** The hub that holds the stock — they accept or decline. */
  holderEmail: string
  holderName: string
  /** The reseller asking. */
  requesterEmail: string
  requesterName: string
  status: 'pending' | 'accepted' | 'declined' | 'cancelled'
  createdAt: string
  decidedAt?: string
  /** On accept: which Sales Orders the qty moved off and onto. */
  fromSoNumbers?: string[]
  toSoNumber?: string
}

export interface HubSource { soId: string; soNumber: string; lineId: string; available: number }
export interface HubItem { sku: string; description: string; qty: number; sources: HubSource[] }
export interface Hub { email: string; name: string; soNumbers: string[]; items: HubItem[]; totalQty: number }

export const normEmail = (e: unknown) => String(e || '').trim().toLowerCase()
const skuOf = (desc: string) => (skuFromDescription(desc) || desc).trim().toUpperCase()

/** Open consignment SOs, newest first. */
export function openConsignmentSOs(docs: any[]): any[] {
  return docs.filter(isOpenConsignmentSO)
    .sort((a, b) => String(b.date || b.createdAt).localeCompare(String(a.date || a.createdAt)))
}

/** Every hub: one per reseller (by email) holding an open consignment SO. Oldest SO's stock first. */
export function buildHubs(docs: any[], orders: ConsignmentOrder[], resellerEmails: Set<string>): Hub[] {
  const byEmail = new Map<string, any[]>()
  for (const so of openConsignmentSOs(docs)) {
    const email = normEmail(so.clientEmail)
    if (!email || !resellerEmails.has(email)) continue
    if (!byEmail.has(email)) byEmail.set(email, [])
    byEmail.get(email)!.push(so)
  }
  const hubs: Hub[] = []
  for (const [email, sos] of byEmail) {
    const items = new Map<string, HubItem>()
    // Oldest first, so a transfer drains the oldest SO before the newest.
    for (const so of [...sos].reverse()) {
      const pending = pendingByLine(orders, so.id)
      ;(so.lineItems || []).forEach((li: any, i: number) => {
        if (li._service) return
        const key = lineKey(li, i)
        const available = Math.max(0, (Number(li.qty) || 0) - (pending.get(key) || 0))
        if (available <= 0) return
        const sku = skuOf(li.description || '')
        if (!sku) return
        const it: HubItem = items.get(sku) || { sku, description: li.description || sku, qty: 0, sources: [] }
        it.qty += available
        it.sources.push({ soId: so.id, soNumber: so.docNumber, lineId: key, available })
        items.set(sku, it)
      })
    }
    const list = Array.from(items.values()).sort((a, b) => a.description.localeCompare(b.description))
    hubs.push({
      email,
      name: String(sos[0].clientName || email).replace(/\s+/g, ' ').trim(),
      soNumbers: sos.map(s => s.docNumber),
      items: list,
      totalQty: list.reduce((s, i) => s + i.qty, 0),
    })
  }
  return hubs.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Work out a transfer: which holder SO lines give how many, and what the requester's SO
 * looks like after. Returns the new lineItems for every SO touched, or an error. Pure — the
 * caller writes the SOs.
 */
export function planTransfer(docs: any[], orders: ConsignmentOrder[], req: HubRequest, resellerEmails: Set<string>):
  { error: string } | { changes: { so: any; lineItems: any[] }[]; fromSoNumbers: string[]; toSo: any } {
  const hubs = buildHubs(docs, orders, resellerEmails)
  const holder = hubs.find(h => h.email === normEmail(req.holderEmail))
  const item = holder?.items.find(i => i.sku === req.sku)
  const have = item?.qty || 0
  if (!item || have < req.qty) return { error: `${req.holderName} now has only ${have} of ${req.description} — nothing has been moved` }

  const toSo = openConsignmentSOs(docs).find(so => normEmail(so.clientEmail) === normEmail(req.requesterEmail))
  if (!toSo) return { error: `${req.requesterName} has no open consignment order to receive the stock` }

  const byId = new Map(docs.map(d => [d.id, d]))
  const newLines = new Map<string, any[]>()
  const linesOf = (so: any) => newLines.get(so.id) || (so.lineItems || []).map((l: any) => ({ ...l }))
  const taken: any[] = []
  let left = req.qty
  for (const src of item.sources) {
    if (left <= 0) break
    const so = byId.get(src.soId)
    const lines = linesOf(so)
    const idx = lines.findIndex((l: any, i: number) => lineKey(l, i) === src.lineId)
    if (idx < 0) continue
    const take = Math.min(left, src.available)
    const li = lines[idx]
    taken.push({ ...li, qty: take })
    li.qty = (Number(li.qty) || 0) - take
    newLines.set(so.id, lines)
    left -= take
  }
  if (left > 0) return { error: `${req.holderName}'s order changed — nothing has been moved, try again` }
  // Stock may only move between SOs that hold it the same way. An SO that took its stock off the
  // shelf hands that deduction to its invoice; one that did not lets its invoice deduct. Moving
  // between the two would deduct twice (or never) when the moved units are invoiced.
  const holdsStock = (so: any) => so.stockDeducted === true || so.stockHeldExternally === true
  const mismatched = Array.from(newLines.keys()).map(id => byId.get(id)).find(so => holdsStock(so) !== holdsStock(toSo))
  if (mismatched) return { error: `${mismatched.docNumber} and ${toSo.docNumber} hold their stock differently — ask us to move this one, nothing has been moved` }
  const fromSoNumbers = Array.from(new Set(item.sources.filter(s => newLines.has(s.soId)).map(s => s.soNumber)))
  // Drop emptied lines (the qty left on a line already covers any sold-not-invoiced report).
  for (const [id, lines] of newLines) newLines.set(id, lines.filter((l: any) => (Number(l.qty) || 0) > 0 || l._service))

  // Onto the requester's newest SO — added to the same item at the same price, else a new line.
  const toLines = linesOf(toSo)
  const stamp = Date.now()
  taken.forEach((t, n) => {
    const same = toLines.find((l: any) => !l._service && l.description === t.description && Number(l.unitPrice) === Number(t.unitPrice))
    if (same) same.qty = (Number(same.qty) || 0) + t.qty
    else toLines.push({ ...t, id: `li_${stamp}_hub${n}_${Math.random().toString(36).slice(2, 6)}` })
  })
  newLines.set(toSo.id, toLines)

  return {
    changes: Array.from(newLines.entries()).map(([id, lineItems]) => ({ so: byId.get(id), lineItems })),
    fromSoNumbers,
    toSo,
  }
}
