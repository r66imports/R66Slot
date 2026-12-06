import { NextRequest, NextResponse } from 'next/server'
import { clientQuoteZAR } from '@/lib/preorder-pricing'
import { getMergedItems } from '@/lib/supplier-catalogue'
import { fitmentFor, FIT_SOURCE } from '@/lib/slotit-fitment'

/**
 * GET /api/slotit-fitment?sku=CA60B
 *
 * Slot.it fitment for a product / item page (see src/lib/slotit-fitment.ts):
 *  - a car SKU → every part that fits its car type, grouped
 *  - a part SKU → every Slot.it car type it fits, grouped by Class
 *
 * Public. Each listed SKU carries only what the storefront already shows:
 * description, photo, the client quote price (clientQuoteZAR) and stock.
 * Never wholesale, MSRP or compareAtPrice (Average Cost on Slot).
 *
 * Answers are cached per SKU for 5 minutes in this server's memory.
 */
export const dynamic = 'force-dynamic'

const TTL = 5 * 60 * 1000
const cache = new Map<string, { at: number; body: unknown }>()

export async function GET(req: NextRequest) {
  const sku = (req.nextUrl.searchParams.get('sku') || '').trim().toUpperCase()
  if (!sku) return NextResponse.json({ kind: 'unknown' })
  const hit = cache.get(sku)
  if (hit && Date.now() - hit.at < TTL) return NextResponse.json(hit.body)

  const fit = fitmentFor(sku)
  let items: Record<string, { description: string; imageUrl: string; priceZAR: number; qty: number }> = {}
  if (fit.kind === 'car') {
    const skus = [...new Set([...fit.groups.flatMap((g) => g.skus), ...fit.universal])]
    const merged = await getMergedItems({ skus, limit: 1000 }).catch(() => [])
    items = Object.fromEntries(
      merged.map((m) => [
        m.sku,
        {
          description: m.description,
          imageUrl: m.imageUrl,
          priceZAR: clientQuoteZAR({ qtyAvailable: m.qtyAvailable, retailZAR: m.retailZAR, estRetailZAR: m.estRetailZAR }).amount,
          qty: Math.max(0, m.qtyAvailable || 0),
        },
      ])
    )
  }
  const body = { ...fit, items, source: FIT_SOURCE }
  cache.set(sku, { at: Date.now(), body })
  while (cache.size > 500) cache.delete(cache.keys().next().value as string)
  return NextResponse.json(body)
}
