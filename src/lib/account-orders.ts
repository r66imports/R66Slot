import { blobRead } from '@/lib/blob-storage'
import { db } from '@/lib/db'
import { DEPOSIT_SHORTFALL_TOLERANCE } from '@/lib/payment-math'
import { lineSku, sameSku, skuKey } from '@/lib/line-sku'
import { shippingProgressMap, SENT_TO_PACKING_LIST, type ShippingProgress } from '@/lib/shipping-progress'

export interface AccountItem {
  sku: string
  description: string
  qty: number
  price: number
  /** Brand, looked up by SKU — lets the client search their orders by brand. */
  brand?: string
  /** ETA posted on the Pre-Order Dashboard for this car (document lines only). */
  eta?: string
}

export interface AccountEntry {
  id: string
  ref: string
  type: 'order' | 'preorder' | 'booking' | 'quote' | 'salesorder' | 'invoice'
  date: string
  status: string
  total: number
  amountPaid?: number
  creditApplied?: number
  discountPct?: number
  shippingCost?: number
  /** Quotes / Sales Orders flagged Pre Order Deposit — a deposit is required before ordering. */
  preOrderDeposit?: boolean
  /** Deposit required on a Pre Order Deposit document, from its CURRENT total (as the document PDF shows it). */
  depositRequired?: number
  /** Still owed against depositRequired when part-paid — only above R100 (DEPOSIT_SHORTFALL_TOLERANCE). */
  depositOwed?: number
  /** ETA(s) posted on the Pre-Order Dashboard for items linked to this document. */
  eta?: string
  items: AccountItem[]
  /** Invoices / Sales Orders on the admin Packing List — Ready to Ship / Shipped etc. (shipping-progress.ts). */
  shipping?: ShippingProgress
}

/** Pre-Order Dashboard items whose customer row links to this document. */
export function dashboardItemsForDoc(doc: any, dashboardItems: any[]): any[] {
  return (Array.isArray(dashboardItems) ? dashboardItems : []).filter((item: any) => (item.customers || []).some((c: any) =>
    (c.linkedDocId && c.linkedDocId === doc.id) || (c.linkedDocNumber && c.linkedDocNumber === doc.docNumber)))
}

/** ETA for one document line — its linked dashboard item, matched by SKU (line-sku reader). '' when none. */
export function lineEtaFrom(li: any, linkedItems: any[]): string {
  const sku = lineSku(li)
  const hit = sku ? linkedItems.find((item: any) => sameSku(item.sku, sku)) : undefined
  return hit ? String(hit.eta || '').trim() : ''
}

/**
 * Fill in each item's brand by SKU: the Pre-Order Dashboard card first, then the product.
 * A failed product lookup only means fewer brands to search on — never a failed page.
 */
async function addBrands(entries: AccountEntry[], dashboardItems: any[]): Promise<void> {
  const brands = new Map<string, string>()
  for (const card of dashboardItems) {
    const key = skuKey(card.sku)
    const brand = String(card.brand || '').trim()
    if (key && brand) brands.set(key, brand)
  }
  const items = entries.flatMap(e => e.items)
  const missing = Array.from(new Set(items.map(i => skuKey(lineSku(i))).filter(k => k && !brands.has(k))))
  if (missing.length > 0) {
    try {
      const res = await db.query(
        `SELECT UPPER(TRIM(sku)) AS sku, brand FROM products WHERE UPPER(TRIM(sku)) = ANY($1::text[]) AND COALESCE(TRIM(brand), '') <> ''`,
        [missing]
      )
      for (const row of res.rows) brands.set(skuKey(row.sku), String(row.brand).trim())
    } catch (e) {
      console.error('[account-orders] brand lookup failed', e)
    }
  }
  for (const item of items) item.brand = brands.get(skuKey(lineSku(item))) || ''
}

/**
 * A client's full history (shop orders, pre-orders, bookings, quotes, SOs, invoices), newest first.
 * Shared by /api/account/orders and the emailed statement so both always show the same records.
 */
export async function buildAccountEntries(customerId: string | undefined, email: string): Promise<AccountEntry[]> {
  const customerEmail = email.toLowerCase()
  const decoded = { id: customerId }
  const [preorders, checkoutOrders, backorders, documents, dashboardItems, shipmentLog, shipmentOptions] = await Promise.all([
    blobRead<any[]>('data/preorder-list.json', []),
    blobRead<any[]>('data/checkout-orders.json', []),
    blobRead<any[]>('data/backorders.json', []),
    blobRead<any[]>('data/order-documents.json', []),
    blobRead<any[]>('data/preorder-dashboard.json', []),
    blobRead<any[]>('data/shipment-log.json', []),
    blobRead<any>('data/shipment-options.json', {}),
  ])
  const shippingByInvoice = shippingProgressMap(shipmentLog, shipmentOptions || {})

  // Blank id / email never match — otherwise a token missing one would match every record missing it.
  const matchesCustomer = (o: any) =>
    (!!decoded.id && o.customerId === decoded.id) ||
    (!!customerEmail && (
      o.email?.toLowerCase() === customerEmail ||
      o.customerEmail?.toLowerCase() === customerEmail ||
      o.clientEmail?.toLowerCase() === customerEmail ||
      o.customer?.email?.toLowerCase() === customerEmail))

  const entries: any[] = [
    // Checkout orders
    ...checkoutOrders.filter(matchesCustomer).map((o: any) => ({
      id: o.id,
      ref: o.orderNumber || o.id?.slice(-8).toUpperCase(),
      type: 'order',
      date: o.createdAt || new Date().toISOString(),
      status: o.status || 'pending',
      total: Number(o.total || o.subtotal || 0),
      items: (o.items || []).map((i: any) => ({
        sku: i.sku || '',
        description: i.title || i.description || '',
        qty: i.quantity || 1,
        price: Number(i.price || 0),
      })),
    })),

    // Old preorder-list
    ...preorders.filter(matchesCustomer).map((o: any) => ({
      id: o.id,
      ref: o.orderNumber || o.id?.slice(-8).toUpperCase(),
      type: 'preorder',
      date: o.createdAt || new Date().toISOString(),
      status: o.status || 'pending',
      total: Number(o.totalAmount || o.total || (parseFloat(o.price || '0') * (o.quantity || 1))),
      items: [{
        sku: o.sku || '',
        description: o.itemDescription || o.description || '',
        qty: o.quantity || 1,
        price: Number(o.price || 0),
      }],
    })),

    // Book-now backorders
    ...backorders.filter((b: any) => b.source === 'book-now' && matchesCustomer(b)).map((b: any) => ({
      id: b.id,
      ref: b.id?.slice(-8).toUpperCase(),
      type: 'booking',
      date: b.createdAt || new Date().toISOString(),
      status: b.status || 'pending',
      total: Number(b.price || 0) * Number(b.qty || 1),
      items: [{
        sku: b.sku || '',
        description: b.description || '',
        qty: b.qty || 1,
        price: Number(b.price || 0),
      }],
    })),

    // Admin documents (quotes, sales orders, invoices)
    ...documents.filter(matchesCustomer).map((d: any) => {
      const sub = (d.lineItems || []).reduce((s: number, i: any) => s + (Number(i.unitPrice || i.price || 0) * Number(i.qty || 1)), 0)
      const disc = d.discountPct ? sub * (d.discountPct / 100) : 0
      const ship = Number(d.shippingCost || 0)
      const total = sub - disc + ship
      const depositRequired = !d.preOrderDeposit ? 0
        : Number(d.depositPct || 0) > 0 ? Math.round(total * Number(d.depositPct) / 100 * 100) / 100
        : Number(d.depositPaid || 0)
      const paid = Number(d.amountPaid || 0)
      const short = Math.round((depositRequired - paid) * 100) / 100
      // ETA as posted on the Pre-Order Dashboard for every dashboard item linked to this document
      const linkedItems = dashboardItemsForDoc(d, dashboardItems)
      const etas = Array.from(new Set(linkedItems.map((item: any) => String(item.eta || '').trim()).filter(Boolean)))
      const lineEta = (li: any) => lineEtaFrom(li, linkedItems)
      return {
        id: d.id,
        ref: d.docNumber || d.id?.slice(-8).toUpperCase(),
        type: d.type, // 'quote' | 'salesorder' | 'invoice'
        date: d.createdAt || new Date().toISOString(),
        status: d.status || 'draft',
        amountPaid: Number(d.amountPaid || 0),
        creditApplied: Number(d.creditApplied || 0),
        total,
        discountPct: Number(d.discountPct || 0),
        shippingCost: Number(d.shippingCost || 0),
        preOrderDeposit: !!d.preOrderDeposit,
        depositRequired,
        depositOwed: d.preOrderDeposit && paid > 0 && short > DEPOSIT_SHORTFALL_TOLERANCE ? short : 0,
        eta: etas.join(', '),
        ...((d.type === 'invoice' || d.type === 'salesorder') && d.docNumber && shippingByInvoice.has(String(d.docNumber).trim())
          ? { shipping: shippingByInvoice.get(String(d.docNumber).trim()) }
          : (d.type === 'invoice' || d.type === 'salesorder') && d.sentToPackingList ? { shipping: SENT_TO_PACKING_LIST } : {}),
        items: (d.lineItems || []).map((i: any) => ({
          sku: i.sku || '',
          description: i.description || '',
          qty: Number(i.qty || 1),
          price: Number(i.unitPrice || i.price || 0),
          eta: lineEta(i),
        })),
      }
    }),
  ]

  await addBrands(entries, dashboardItems)

  entries.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
  return entries
}
