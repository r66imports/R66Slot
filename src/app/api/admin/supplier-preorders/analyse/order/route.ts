import { NextResponse } from 'next/server'
import { blobRead, blobWrite, blobAppendArrayItems } from '@/lib/blob-storage'
import type { SupplierPreOrder, SupplierPreOrderStatus } from '@/types/supplier-preorder'
import type { SupplierOrderLine } from '@/types/supplier-order'
import { readMoqs, moqFor } from '@/lib/supplier-moq'
import { getRates, rateFor } from '@/lib/exchange-rates'

const PREORDERS_KEY = 'data/supplier-preorders.json'
const SUPPLIER_ORDERS_KEY = 'data/supplier-orders.json'

/** Still being gathered — the only statuses a send may move to 'ordered'. */
const GATHERING: SupplierPreOrderStatus[] = ['submitted', 'reviewed', 'quoted']

/**
 * Stock Purchase Analyser → Supplier Order.
 *
 * Writes the analysed order (client demand + best sellers + top-ups, as the
 * admin edited it) onto ONE supplier order ref, new (SPO-ORD####) or an
 * existing open order for the same supplier. Lines carry the WHOLESALE price
 * in the supplier's currency, never a ZAR figure (Rule 62).
 *
 * Copies lines only — no product, no stock, no reservation (Rule 59). Stock
 * arrives the ordinary way, through the Worksheet.
 *
 * Optionally marks the client pre orders the order covered as 'ordered' with
 * the ref, exactly as the page's own send does, so Qty Ordered and the
 * client's view stay true.
 *
 * Body: {
 *   supplierId, supplierName,
 *   mode: 'new' | 'existing', supplierOrderRef?, supplierOrderName?,
 *   lines: [{ sku, description, brand?, qty, price, notes? }],
 *   preOrderIds?: string[], markOrdered?: boolean
 * }
 */
export async function POST(request: Request) {
  try {
    const body = await request.json()
    const supplierId = String(body.supplierId || '').trim()
    const supplierName = String(body.supplierName || '').trim()
    const mode = body.mode === 'existing' ? 'existing' : 'new'
    if (!supplierName) return NextResponse.json({ error: 'Supplier missing' }, { status: 400 })

    const lines = (Array.isArray(body.lines) ? body.lines : [])
      .map((l: any) => ({
        sku: String(l?.sku || '').trim(),
        description: String(l?.description || '').trim(),
        brand: String(l?.brand || '').trim(),
        qty: Math.floor(Number(l?.qty) || 0),
        price: Math.round((Number(l?.price) || 0) * 100) / 100,
        currency: String(l?.currency || body.currency || '').trim().toUpperCase(),
        notes: String(l?.notes || '').trim(),
      }))
      .filter((l: any) => l.sku && l.qty > 0)
    if (lines.length === 0) {
      return NextResponse.json({ error: 'Nothing to order — every Order Qty is 0' }, { status: 400 })
    }

    // The MOQ is also the ceiling — an order may not go over it (user, 28 Nov 2026).
    const moq = moqFor(await readMoqs(), supplierId, supplierName)
    if (moq && moq.amount > 0) {
      if (moq.basis === 'units') {
        const units = lines.reduce((n: number, l: any) => n + l.qty, 0)
        if (units > moq.amount) {
          return NextResponse.json(
            { error: `${units} ${moq.unitLabel || 'units'} is over the ${supplierName} MOQ of ${moq.amount}. Reduce the order to fit.` },
            { status: 400 }
          )
        }
      } else {
        const { rates } = await getRates()
        const to = rateFor(rates, moq.currency)
        const value = lines.reduce((n: number, l: any) => {
          const from = rateFor(rates, l.currency || moq.currency)
          return n + (from && to ? (l.qty * l.price * from) / to : l.qty * l.price)
        }, 0)
        if (value > moq.amount + 0.01) {
          return NextResponse.json(
            {
              error: `Order ${moq.currency} ${value.toFixed(2)} is over the ${supplierName} MOQ of ${moq.currency} ${moq.amount.toFixed(2)} by ${(value - moq.amount).toFixed(2)}. Use Fit to MOQ.`,
            },
            { status: 400 }
          )
        }
      }
    }

    const existingLines = await blobRead<SupplierOrderLine[]>(SUPPLIER_ORDERS_KEY, [])
    let ref = String(body.supplierOrderRef || '').trim()
    let orderName = String(body.supplierOrderName || '').trim()

    if (mode === 'existing') {
      if (!ref) return NextResponse.json({ error: 'Pick an order to add to' }, { status: 400 })
      const target = existingLines.find((l) => l.supplierOrderRef === ref && l.status === 'active')
      if (!target) return NextResponse.json({ error: `Order ${ref} no longer exists` }, { status: 404 })
      // One supplier per order — never send a supplier somebody else's items.
      const sameSupplier = supplierId
        ? target.supplierId === supplierId || target.supplierName === supplierName
        : target.supplierName === supplierName
      if (!sameSupplier) {
        return NextResponse.json(
          { error: `${ref} is a ${target.supplierName} order, not ${supplierName}.` },
          { status: 400 }
        )
      }
      orderName = target.supplierOrderName || orderName || supplierName
    } else {
      const highest = existingLines.reduce((max, l) => {
        const m = /^SPO-ORD(\d+)$/i.exec(l.supplierOrderRef || '')
        const n = m ? parseInt(m[1], 10) : 0
        return n > max ? n : max
      }, 0)
      ref = `SPO-ORD${String(highest + 1).padStart(4, '0')}`
      orderName = orderName || `${supplierName} — stock order ${new Date().toISOString().slice(0, 10)}`
    }

    const now = new Date().toISOString()
    const created: SupplierOrderLine[] = lines.map((l: any, i: number) => ({
      id: `sol_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 8)}`,
      supplierId: supplierId || undefined,
      supplierName,
      supplierOrderRef: ref,
      supplierOrderName: orderName,
      sku: l.sku,
      description: l.description || l.sku,
      brand: l.brand || undefined,
      qty: l.qty,
      price: l.price,
      currency: l.currency || undefined,
      notes: l.notes || undefined,
      source: 'stock-analyser',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }))
    await blobAppendArrayItems(SUPPLIER_ORDERS_KEY, created)

    // Mark the covered client pre orders as ordered — same as the page's send.
    let marked: string[] = []
    const preOrderIds: string[] = Array.isArray(body.preOrderIds) ? body.preOrderIds.filter(Boolean) : []
    if (body.markOrdered && preOrderIds.length > 0) {
      const fresh = await blobRead<SupplierPreOrder[]>(PREORDERS_KEY, [])
      const eligible = (o: SupplierPreOrder) =>
        preOrderIds.includes(o.id) &&
        !o.deletedAt &&
        GATHERING.includes(o.status) &&
        (!supplierId || o.supplierId === supplierId)
      marked = fresh.filter(eligible).map((o) => o.ref)
      if (marked.length > 0) {
        await blobWrite(
          PREORDERS_KEY,
          fresh.map((o) =>
            eligible(o)
              ? {
                  ...o,
                  status: 'ordered' as const,
                  supplierOrderRef: ref,
                  mergedIntoRef: mode === 'existing' ? ref : o.mergedIntoRef,
                  updatedAt: now,
                }
              : o
          )
        )
      }
    }

    return NextResponse.json({
      success: true,
      supplierOrderRef: ref,
      supplierOrderName: orderName,
      linesAdded: created.length,
      preOrdersMarked: marked,
    })
  } catch (error: any) {
    console.error('Error creating supplier order from analyser:', error)
    return NextResponse.json({ error: error?.message || 'Failed to create order' }, { status: 500 })
  }
}
