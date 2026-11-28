import { NextResponse } from 'next/server'
import { blobRead } from '@/lib/blob-storage'
import { splitLineDescription } from '@/lib/line-sku'

function parseSku(description: string): string {
  // Shared reader (src/lib/line-sku.ts) — strips quotes, keeps hyphens inside SKUs.
  const s = splitLineDescription(description)
  return s.hasSeparator ? s.sku : ''
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const sku = searchParams.get('sku')?.trim()
  if (!sku) return NextResponse.json({ error: 'sku required' }, { status: 400 })

  const skuLower = sku.toLowerCase()

  // ── Sales: from invoices ──────────────────────────────────────────────────
  type LineItem = { description: string; qty: number; unitPrice: number }
  type OrderDoc = { id: string; docNumber: string; date: string; clientName: string; type: string; status: string; lineItems: LineItem[] }

  const docs = await blobRead<OrderDoc[]>('data/order-documents.json', [])
  // Include ALL invoices — active and archived — for complete sales history (Rule 32)
  const invoices = docs.filter((d) => d.type === 'invoice')

  type SaleRow = { docNumber: string; date: string; clientName: string; qty: number; unitPrice: number; lineTotal: number }
  const salesRows: SaleRow[] = []
  let totalQtySold = 0
  let totalRevenue = 0

  for (const inv of invoices) {
    for (const li of (inv.lineItems || [])) {
      if (parseSku(li.description).toLowerCase() === skuLower) {
        const qty = Number(li.qty) || 0
        const price = Number(li.unitPrice) || 0
        const lineTotal = qty * price
        totalQtySold += qty
        totalRevenue += lineTotal
        salesRows.push({
          docNumber: inv.docNumber,
          date: inv.date,
          clientName: inv.clientName,
          qty,
          unitPrice: price,
          lineTotal,
        })
      }
    }
  }
  salesRows.sort((a, b) => {
    const na = parseInt(a.docNumber.replace(/\D/g, '') || '0', 10)
    const nb = parseInt(b.docNumber.replace(/\D/g, '') || '0', 10)
    return na - nb
  })

  // ── Purchases: from backorders ────────────────────────────────────────────
  type BackorderItem = { sku: string; qty: number; description?: string; brand?: string }
  type Backorder = { id: string; orderNumber?: string; clientName?: string; createdAt?: string; status?: string; items: BackorderItem[] }

  const backorders = await blobRead<Backorder[]>('data/backorders.json', [])

  type PurchaseRow = { orderNumber: string; date: string; clientName: string; qty: number }
  const purchaseRows: PurchaseRow[] = []
  let totalQtyOrdered = 0

  for (const bo of backorders) {
    for (const item of (bo.items || [])) {
      if ((item.sku || '').toLowerCase() === skuLower) {
        const qty = Number(item.qty) || 0
        totalQtyOrdered += qty
        purchaseRows.push({
          orderNumber: bo.orderNumber || bo.id,
          date: bo.createdAt || '',
          clientName: bo.clientName || '',
          qty,
        })
      }
    }
  }
  purchaseRows.sort((a, b) => a.date.localeCompare(b.date))

  return NextResponse.json({
    sku,
    sales: {
      totalQtySold,
      totalRevenue,
      invoiceCount: salesRows.length,
      lastSold: salesRows[0]?.date || null,
      rows: salesRows.slice(0, 20),
    },
    purchases: {
      totalQtyOrdered,
      orderCount: purchaseRows.length,
      rows: purchaseRows.slice(0, 20),
    },
  })
}
