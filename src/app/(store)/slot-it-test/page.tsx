import { blobRead } from '@/lib/blob-storage'
import { db } from '@/lib/db'
import { clientQuoteZAR } from '@/lib/preorder-pricing'
import { getMergedItems } from '@/lib/supplier-catalogue'
import { getFitment } from '@/lib/slotit-fitment'
import { PRICE_DISCLAIMER, type SupplierCatalogueItem } from '@/types/supplier-preorder'
import SlotItTest, { type SlotItCard } from '@/components/pages/SlotItTest'

/**
 * Test brand page for Slot.it, built straight from the Supplier Catalogue
 * (Slotcars Supply rows) merged with Inventory — the same source clients
 * order from on Supplier Pre Orders.
 *
 * Client-safe only: wholesale, MSRP and the costing percentages never leave
 * the server. Each card gets the one Rand price a client would be quoted
 * (clientQuoteZAR: shelf price when in stock, otherwise the estimate).
 *
 * Hidden test page — noindex, not linked from the menu.
 */
export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Slot.it - Test Page - Route 66',
  description: 'Slot.it cars, chassis and parts at Route 66',
  robots: { index: false, follow: false },
}

export default async function SlotItTestPage() {
  const [items, catalogue, fitment] = await Promise.all([
    getMergedItems({ brands: ['Slot.it'], limit: 1000 }),
    blobRead<SupplierCatalogueItem[]>('data/supplier-catalogue.json', []),
    getFitment(),
  ])

  const categoryBySku = new Map<string, string>()
  for (const row of catalogue) {
    if (row.sku && row.category) categoryBySku.set(row.sku.trim().toUpperCase(), row.category.trim())
  }

  // Product page links: only ACTIVE Inventory products have a public page.
  // Anything else (draft, catalogue-only) goes to Supplier Pre Orders.
  const productIdBySku = new Map<string, string>()
  if (items.length > 0) {
    const res = await db
      .query(
        `SELECT id, UPPER(TRIM(sku)) AS sku FROM products
          WHERE status = 'active' AND UPPER(TRIM(sku)) = ANY($1)`,
        [items.map((i) => i.sku)]
      )
      .catch(() => ({ rows: [] as { id: string; sku: string }[] }))
    for (const r of res.rows as { id: string; sku: string }[]) {
      if (!productIdBySku.has(r.sku)) productIdBySku.set(r.sku, r.id)
    }
  }

  const cards: SlotItCard[] = items.map((i) => {
    const quote = clientQuoteZAR({
      qtyAvailable: i.qtyAvailable,
      retailZAR: i.retailZAR,
      estRetailZAR: i.estRetailZAR,
    })
    return {
      sku: i.sku,
      description: i.description,
      category: categoryBySku.get(i.sku) || 'Other',
      imageUrl: i.imageUrl,
      priceZAR: quote.amount,
      priceBasis: quote.basis,
      qtyAvailable: Math.max(0, i.qtyAvailable || 0),
      productId: productIdBySku.get(i.sku) || null,
      fits: fitment.fitsForSku(i.sku),
    }
  })

  return <SlotItTest items={cards} disclaimer={PRICE_DISCLAIMER} carTypes={fitment.typesByClass()} />
}
