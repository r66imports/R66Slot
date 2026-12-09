import { NextResponse } from 'next/server'
import { blobRead, blobRemoveArrayItem, blobReplaceArrayItem } from '@/lib/blob-storage'
import type { Backorder } from '@/types/backorder'
import type { SupplierOrderLine } from '@/types/supplier-order'

const BACKORDERS_KEY = 'data/backorders.json'
const SUPPLIER_ORDERS_KEY = 'data/supplier-orders.json'
const DOCS_KEY = 'data/order-documents.json'

// Only the supplier-order stamp fields matter here — kept local so this route does not
// import from another route file.
interface StampedDoc {
  id: string
  supplierOrderSent?: boolean
  supplierOrderRef?: string
  supplierOrderName?: string
  supplierOrderSupplier?: string
  updatedAt?: string
}

// DELETE — remove a whole supplier order.
// Preferred form: the page sends the explicit backorder ids making up the group it is showing,
// so exactly the lines on screen go and nothing added since the page loaded gets caught.
// A deployed page may still send ?ref=&supplier= instead, so that form keeps working: the
// group is supplierName + supplierOrderRef, and legacy lines carry no ref at all.
// When the order carries a ref, any quote stamped with it is un-stamped so it can be sent again.
//
// Rows are removed one at a time through the atomic helpers rather than rewriting the whole
// array — a send running at the same time would otherwise be wiped out by the write-back.
export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const body = await request.json().catch(() => ({}))
    const ids: string[] = Array.isArray(body.ids) ? body.ids.filter((i: unknown) => typeof i === 'string') : []
    const ref: string = (typeof body.ref === 'string' ? body.ref : searchParams.get('ref') || '').trim()
    const supplier = (searchParams.get('supplier') || '').trim()

    if (ids.length === 0 && !ref && !supplier) {
      return NextResponse.json({ error: 'No order lines supplied' }, { status: 400 })
    }

    const idSet = new Set(ids)
    const inGroup = (b: Backorder) => {
      if (idSet.size > 0) return idSet.has(b.id)
      if (b.status !== 'active') return false
      if (ref) return b.supplierOrderRef === ref
      // Default (unnamed) order for a supplier — lines with no ref at all
      if (b.supplierOrderRef) return false
      return (b.supplierName || 'Unassigned') === supplier
    }

    // Supplier orders live in their own store; legacy rows still sit in backorders, so both
    // are swept. A group can straddle the two while old rows are being cleared out.
    const orderLines = await blobRead<SupplierOrderLine[]>(SUPPLIER_ORDERS_KEY, [])
    const solTargets = orderLines.filter((l) => {
      if (idSet.size > 0) return idSet.has(l.id)
      if (l.status !== 'active') return false
      if (ref) return l.supplierOrderRef === ref
      return l.supplierName === supplier
    })

    const backorders = await blobRead<Backorder[]>(BACKORDERS_KEY, [])
    const targets = backorders.filter(inGroup)

    if (targets.length === 0 && solTargets.length === 0) {
      return NextResponse.json({ error: 'Supplier order not found' }, { status: 404 })
    }

    for (const l of solTargets) {
      await blobRemoveArrayItem(SUPPLIER_ORDERS_KEY, l.id)
    }
    for (const b of targets) {
      await blobRemoveArrayItem(BACKORDERS_KEY, b.id)
    }

    // Un-stamp the source quote(s) so the lines can be re-sent
    let unstamped = 0
    if (ref) {
      const docs = await blobRead<StampedDoc[]>(DOCS_KEY, [])
      for (const d of docs) {
        if (d.supplierOrderRef !== ref) continue
        await blobReplaceArrayItem(DOCS_KEY, d.id, {
          ...d,
          supplierOrderSent: false,
          supplierOrderRef: undefined,
          supplierOrderName: undefined,
          supplierOrderSupplier: undefined,
          // Per-line "sent" marks go too, so those SKUs can be sent again.
          ...(Array.isArray((d as any).lineItems)
            ? { lineItems: (d as any).lineItems.map(({ _soSent, ...li }: any) => li) }
            : {}),
          updatedAt: new Date().toISOString(),
        })
        unstamped++
      }
    }

    return NextResponse.json({ success: true, deleted: targets.length + solTargets.length, unstamped })
  } catch (error) {
    console.error('Error deleting supplier order:', error)
    return NextResponse.json({ error: 'Failed to delete supplier order' }, { status: 500 })
  }
}

// PATCH — merge one supplier order into another of the same supplier.
// Body: { ids: string[], fromRef?: string, intoRef: string, intoName: string }
// `ids` are the lines of the order being merged (exactly what the page shows).
// They are re-stamped with the target's ref + name, in whichever store they sit
// (supplier-orders or legacy backorders). Quotes stamped with fromRef follow the
// lines to intoRef so they stay linked. Nothing else about a line changes.
export async function PATCH(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const ids: string[] = Array.isArray(body.ids) ? body.ids.filter((i: unknown) => typeof i === 'string') : []
    const fromRef = typeof body.fromRef === 'string' ? body.fromRef.trim() : ''
    const intoRef = typeof body.intoRef === 'string' ? body.intoRef.trim() : ''
    const intoName = typeof body.intoName === 'string' ? body.intoName.trim() : ''
    if (ids.length === 0) return NextResponse.json({ error: 'No order lines supplied' }, { status: 400 })
    if (!intoRef) return NextResponse.json({ error: 'No target order' }, { status: 400 })
    if (fromRef && fromRef === intoRef) return NextResponse.json({ error: 'Cannot merge an order into itself' }, { status: 400 })

    const idSet = new Set(ids)
    const now = new Date().toISOString()
    let moved = 0

    const orderLines = await blobRead<SupplierOrderLine[]>(SUPPLIER_ORDERS_KEY, [])
    for (const l of orderLines) {
      if (!idSet.has(l.id)) continue
      await blobReplaceArrayItem(SUPPLIER_ORDERS_KEY, l.id, { ...l, supplierOrderRef: intoRef, supplierOrderName: intoName || l.supplierOrderName, updatedAt: now })
      moved++
    }
    const backorders = await blobRead<Backorder[]>(BACKORDERS_KEY, [])
    for (const b of backorders) {
      if (!idSet.has(b.id)) continue
      await blobReplaceArrayItem(BACKORDERS_KEY, b.id, { ...b, supplierOrderRef: intoRef, supplierOrderName: intoName || (b as any).supplierOrderName, updatedAt: now })
      moved++
    }
    if (moved === 0) return NextResponse.json({ error: 'Supplier order not found' }, { status: 404 })

    let restamped = 0
    if (fromRef) {
      const docs = await blobRead<StampedDoc[]>(DOCS_KEY, [])
      for (const d of docs) {
        if (d.supplierOrderRef !== fromRef) continue
        await blobReplaceArrayItem(DOCS_KEY, d.id, { ...d, supplierOrderRef: intoRef, supplierOrderName: intoName || d.supplierOrderName, updatedAt: now })
        restamped++
      }
    }
    return NextResponse.json({ success: true, moved, restamped })
  } catch (error) {
    console.error('Error merging supplier order:', error)
    return NextResponse.json({ error: 'Failed to merge supplier order' }, { status: 500 })
  }
}
