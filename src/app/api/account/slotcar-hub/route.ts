import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import jwt from 'jsonwebtoken'
import { blobRead, blobAppendArrayItem, blobReplaceArrayItem } from '@/lib/blob-storage'
import { CONSIGNMENT_KEY, DOCS_KEY, type ConsignmentOrder, invoicesFromSO, lineKey, orderDiscount } from '@/lib/consignment'
import { HUB_REQUESTS_KEY, type HubRequest, type HubItem, buildHubs, planTransfer, normEmail } from '@/lib/slotcar-hub'
import { PATCH as patchDocument } from '@/app/api/admin/orders/documents/[id]/route'
import { db } from '@/lib/db'

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production'

async function currentEmail(): Promise<string | null> {
  const token = (await cookies()).get('customer_token')?.value
  if (!token) return null
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as any
    return normEmail(decoded.email) || null
  } catch { return null }
}

async function resellerEmails(): Promise<Set<string>> {
  const contacts: any[] = await blobRead('data/contacts.json', [])
  return new Set((Array.isArray(contacts) ? contacts : []).filter(c => c?.isReseller === true).map(c => normEmail(c.email)).filter(Boolean))
}

/** Brand + image per SKU from Inventory, so the hub can be grouped like Admin → Products. */
async function productInfo(skus: string[]): Promise<Map<string, { brand: string; image: string }>> {
  const out = new Map<string, { brand: string; image: string }>()
  if (!skus.length) return out
  try {
    const r = await db.query(
      `SELECT UPPER(TRIM(sku)) AS sku, brand, image_url FROM products WHERE UPPER(TRIM(sku)) = ANY($1::text[])`,
      [skus],
    )
    for (const row of r.rows) if (!out.has(row.sku) || (!out.get(row.sku)!.brand && row.brand)) {
      out.set(row.sku, { brand: String(row.brand || '').trim(), image: row.image_url || '' })
    }
  } catch (e: any) { console.error('[account/slotcar-hub productInfo]', e?.message) }
  return out
}

const patchDoc = (id: string, body: unknown) =>
  patchDocument(
    new Request(`http://internal/api/admin/orders/documents/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  )

/**
 * Strip a request to what a reseller may see: no other reseller's email, and only their OWN
 * Sales Order numbers — a reseller never sees another reseller's Sales Orders.
 */
function view(r: HubRequest, me: string) {
  const incoming = normEmail(r.holderEmail) === me
  return {
    id: r.id, sku: r.sku, description: r.description, qty: r.qty, note: r.note || '',
    holderName: r.holderName, requesterName: r.requesterName, status: r.status,
    createdAt: r.createdAt, decidedAt: r.decidedAt,
    mySoNumbers: incoming ? (r.fromSoNumbers || []) : (r.toSoNumber ? [r.toSoNumber] : []),
    incoming,
  }
}

/**
 * GET — every hub with qty per item (Rule 71: qty and price, never sales or money owed), plus the
 * requests this reseller sent and received.
 */
export async function GET(_req: NextRequest) {
  const me = await currentEmail()
  if (!me) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  try {
    const resellers = await resellerEmails()
    if (!resellers.has(me)) return NextResponse.json({ isReseller: false, hubs: [], requests: [] })
    const [docs, orders, requests] = await Promise.all([
      blobRead<any[]>(DOCS_KEY, []),
      blobRead<ConsignmentOrder[]>(CONSIGNMENT_KEY, []),
      blobRead<HubRequest[]>(HUB_REQUESTS_KEY, []),
    ])
    const hubs = buildHubs(docs, orders, resellers)
    const info = await productInfo(Array.from(new Set(hubs.flatMap(h => h.items.map(i => i.sku)))))
    // Price as per the hub's Sales Order: the line's retail price less the order's discount
    // (first invoice sets it, else the SO's own — same as the Consignment Checklist).
    const byId = new Map(docs.map(d => [d.id, d]))
    const discBySo = new Map<string, number>()
    const soDisc = (so: any) => {
      if (!discBySo.has(so.id)) discBySo.set(so.id, orderDiscount(so, invoicesFromSO(so, docs)).pct)
      return discBySo.get(so.id)!
    }
    const priceOf = (i: HubItem) => {
      const src = i.sources[0]
      const so = src && byId.get(src.soId)
      const li = so && (so.lineItems || []).find((l: any, n: number) => lineKey(l, n) === src.lineId)
      if (!li) return { retail: 0, price: 0, discountPct: 0 }
      const retail = Number(li.unitPrice) || 0
      const pct = soDisc(so)
      const lineDisc = Number(li.discountPct) || 0
      const price = retail * (1 - lineDisc / 100) * (1 - pct / 100)
      return { retail, price: Math.round(price * 100) / 100, discountPct: Math.round((1 - price / (retail || 1)) * 1000) / 10 }
    }
    const pendingOut = new Map<string, number>()
    for (const r of requests) if (r.status === 'pending') {
      const k = `${normEmail(r.holderEmail)}|${r.sku}`
      pendingOut.set(k, (pendingOut.get(k) || 0) + r.qty)
    }
    return NextResponse.json({
      isReseller: true,
      me,
      hasHub: hubs.some(h => h.email === me),
      hubs: hubs.map(h => ({
        id: h.email === me ? 'me' : Buffer.from(h.email).toString('base64url'),
        name: h.name,
        mine: h.email === me,
        totalQty: h.totalQty,
        items: h.items.map(i => ({
          sku: i.sku, description: i.description, qty: i.qty,
          brand: info.get(i.sku)?.brand || 'Other', image: info.get(i.sku)?.image || '',
          requested: pendingOut.get(`${h.email}|${i.sku}`) || 0,
          ...priceOf(i),
        })),
      })),
      requests: requests
        .filter(r => normEmail(r.holderEmail) === me || normEmail(r.requesterEmail) === me)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(r => view(r, me)),
    })
  } catch (e: any) {
    console.error('[account/slotcar-hub GET]', e?.message)
    return NextResponse.json({ error: 'Could not load the hub' }, { status: 500 })
  }
}

/**
 * POST
 *  { action: 'request', hubId, sku, qty, note? } — ask another hub for stock.
 *  { action: 'accept' | 'decline', id }           — the holder answers. Accept moves the qty
 *                                                  SO → SO (shelf stock untouched).
 *  { action: 'cancel', id }                       — the requester withdraws a pending ask.
 */
export async function POST(req: NextRequest) {
  const me = await currentEmail()
  if (!me) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  try {
    const resellers = await resellerEmails()
    if (!resellers.has(me)) return NextResponse.json({ error: 'The Slotcar Hub is for resellers only' }, { status: 403 })
    const body = await req.json()
    const [docs, orders] = await Promise.all([
      blobRead<any[]>(DOCS_KEY, []),
      blobRead<ConsignmentOrder[]>(CONSIGNMENT_KEY, []),
    ])
    const hubs = buildHubs(docs, orders, resellers)

    if (body.action === 'request') {
      const mine = hubs.find(h => h.email === me)
      if (!mine) return NextResponse.json({ error: 'You need consignment stock of your own before you can request from another hub' }, { status: 409 })
      let holderEmail = ''
      try { holderEmail = Buffer.from(String(body.hubId || ''), 'base64url').toString() } catch { /* bad id */ }
      const holder = hubs.find(h => h.email === holderEmail && h.email !== me)
      if (!holder) return NextResponse.json({ error: 'That hub was not found' }, { status: 404 })
      const item = holder.items.find(i => i.sku === String(body.sku || '').toUpperCase())
      const qty = Math.floor(Number(body.qty) || 0)
      if (!item) return NextResponse.json({ error: `${holder.name} no longer has that item` }, { status: 409 })
      if (qty <= 0) return NextResponse.json({ error: 'Ask for at least 1' }, { status: 400 })
      if (qty > item.qty) return NextResponse.json({ error: `${holder.name} has only ${item.qty} of ${item.description}` }, { status: 422 })
      const r: HubRequest = {
        id: `hub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        sku: item.sku, description: item.description, qty,
        note: typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 500) : undefined,
        holderEmail: holder.email, holderName: holder.name,
        requesterEmail: me, requesterName: mine.name,
        status: 'pending', createdAt: new Date().toISOString(),
      }
      await blobAppendArrayItem(HUB_REQUESTS_KEY, r)
      return NextResponse.json(view(r, me))
    }

    const requests = await blobRead<HubRequest[]>(HUB_REQUESTS_KEY, [])
    const r = requests.find(x => x.id === body.id)
    if (!r) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
    if (r.status !== 'pending') return NextResponse.json({ error: `Already ${r.status}` }, { status: 409 })
    const now = new Date().toISOString()

    if (body.action === 'cancel') {
      if (normEmail(r.requesterEmail) !== me) return NextResponse.json({ error: 'Not your request' }, { status: 403 })
      const updated = { ...r, status: 'cancelled', decidedAt: now } as HubRequest
      await blobReplaceArrayItem(HUB_REQUESTS_KEY, r.id, updated)
      return NextResponse.json(view(updated, me))
    }

    if (normEmail(r.holderEmail) !== me) return NextResponse.json({ error: 'Only the hub holding the stock can answer' }, { status: 403 })

    if (body.action === 'decline') {
      const updated = { ...r, status: 'declined', decidedAt: now } as HubRequest
      await blobReplaceArrayItem(HUB_REQUESTS_KEY, r.id, updated)
      return NextResponse.json(view(updated, me))
    }

    if (body.action !== 'accept') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    if (!resellers.has(normEmail(r.requesterEmail))) return NextResponse.json({ error: `${r.requesterName} is no longer a reseller` }, { status: 409 })

    const plan = planTransfer(docs, orders, r, resellers)
    if ('error' in plan) return NextResponse.json({ error: plan.error }, { status: 409 })

    // Write every SO touched; the stock stays out on consignment, so no shelf movement.
    const written: { so: any }[] = []
    for (const c of plan.changes) {
      const res = await patchDoc(c.so.id, { lineItems: c.lineItems, skipStockAdjust: true })
      if (!res.ok) {
        const e = await res.json().catch(() => ({}))
        const failedBack: string[] = []
        for (const w of written) {
          const back = await patchDoc(w.so.id, { lineItems: w.so.lineItems, skipStockAdjust: true })
          if (!back.ok) failedBack.push(w.so.docNumber)
        }
        return NextResponse.json({
          error: `${e?.error || `${c.so.docNumber} could not be updated`} — ${failedBack.length ? `AND ${failedBack.join(', ')} could not be put back, tell us` : 'nothing has been moved'}`,
        }, { status: 500 })
      }
      written.push(c)
    }

    const updated: HubRequest = {
      ...r, status: 'accepted', decidedAt: now,
      fromSoNumbers: plan.fromSoNumbers, toSoNumber: plan.toSo.docNumber,
    }
    await blobReplaceArrayItem(HUB_REQUESTS_KEY, r.id, updated)
    return NextResponse.json(view(updated, me))
  } catch (e: any) {
    console.error('[account/slotcar-hub POST]', e?.message)
    return NextResponse.json({ error: 'Could not complete that' }, { status: 500 })
  }
}
