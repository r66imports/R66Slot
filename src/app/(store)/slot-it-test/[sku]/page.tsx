import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { blobRead } from '@/lib/blob-storage'
import { db } from '@/lib/db'
import { clientQuoteZAR } from '@/lib/preorder-pricing'
import { getMergedItems } from '@/lib/supplier-catalogue'
import { PRICE_DISCLAIMER, type SupplierCatalogueItem } from '@/types/supplier-preorder'
import SlotItMatchingParts from '@/components/slotit/SlotItMatchingParts'
import SlotItFitment from '@/components/slotit/SlotItFitment'

/**
 * Item page for a Slot.it SKU that has no storefront product page — the
 * catalogue-only livery cars and spare parts on /slot-it-test. Laid out like
 * the product page (CA60B) and carries the same Slot.it matching parts and
 * parts diagrams.
 *
 * An SKU that IS an active Inventory product redirects to its real product
 * page, so there is only ever one page per SKU.
 *
 * Client-safe only: the one Rand price a client is quoted (clientQuoteZAR) —
 * never wholesale, MSRP or compareAtPrice (Average Cost on Slot).
 */
export const dynamic = 'force-dynamic'

const isSlotIt = (brand: string) => (brand || '').trim().toLowerCase().replace(/[\s.]/g, '') === 'slotit'
const fmtR = (n: number) => 'R' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')

interface Props {
  params: Promise<{ sku: string }>
}

async function load(rawSku: string) {
  const sku = decodeURIComponent(rawSku).trim().toUpperCase()
  if (!sku) return null
  const items = await getMergedItems({ skus: [sku], limit: 5 })
  const item = items.find((i) => i.sku === sku && isSlotIt(i.brand))
  return item || null
}

export async function generateMetadata({ params }: Props) {
  const { sku } = await params
  const item = await load(sku).catch(() => null)
  return {
    title: item ? `${item.sku} ${item.description} - Slot.it - Route 66` : 'Slot.it - Route 66',
    description: item?.description || 'Slot.it at Route 66',
    robots: { index: false, follow: false },
  }
}

export default async function SlotItItemPage({ params }: Props) {
  const { sku: rawSku } = await params
  const item = await load(rawSku)
  if (!item) notFound()

  const active = await db
    .query(`SELECT id FROM products WHERE status = 'active' AND UPPER(TRIM(sku)) = $1 LIMIT 1`, [item.sku])
    .catch(() => ({ rows: [] as { id: string }[] }))
  const productId = (active.rows[0] as { id: string } | undefined)?.id
  if (productId) redirect(`/product/${productId}`)

  const catalogue = await blobRead<SupplierCatalogueItem[]>('data/supplier-catalogue.json', [])
  const row = catalogue.find((c) => (c.sku || '').trim().toUpperCase() === item.sku)
  const category = row?.category?.trim() || ''

  const quote = clientQuoteZAR({
    qtyAvailable: item.qtyAvailable,
    retailZAR: item.retailZAR,
    estRetailZAR: item.estRetailZAR,
  })
  const qty = Math.max(0, item.qtyAvailable || 0)
  const title = item.description || item.sku

  return (
    <div className="container mx-auto px-4 py-8 max-w-6xl">
      <div className="bg-amber-100 text-amber-900 text-center text-sm py-2 px-4 rounded mb-6">
        Test page — built live from the Supplier Catalogue.
      </div>

      {/* Breadcrumb */}
      <nav className="mb-6 text-sm text-gray-500 flex items-center gap-1.5 flex-wrap">
        <Link href="/" className="hover:text-red-600">Home</Link>
        <span>/</span>
        <Link href="/slot-it-test" className="hover:text-red-600">Slot.it</Link>
        {category && (
          <>
            <span>/</span>
            <span className="text-gray-400">{category}</span>
          </>
        )}
        <span>/</span>
        <span className="text-gray-800 font-medium">{item.sku}</span>
      </nav>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
        {/* Left: image */}
        <div>
          <div className="rounded-xl overflow-hidden bg-gray-50 border border-gray-100 mb-3 flex items-center justify-center" style={{ minHeight: '480px' }}>
            {item.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={item.imageUrl} alt={`${item.sku} ${title}`} className="w-full object-contain" style={{ maxHeight: '960px' }} />
            ) : (
              <span className="text-gray-300 text-8xl">🏎️</span>
            )}
          </div>
          <p className="text-xs text-gray-400 font-mono mt-3">{item.sku}</p>
        </div>

        {/* Right: info */}
        <div className="flex flex-col gap-4">
          <p className="text-sm font-bold uppercase tracking-widest text-gray-500">Slot.it</p>
          <h1 className="text-2xl md:text-3xl font-bold text-gray-900 leading-tight">{title}</h1>
          <p className="text-sm text-gray-500">
            SKU: <span className="font-mono font-semibold text-gray-700">{item.sku}</span>
          </p>

          <div>
            <span className="text-3xl font-bold text-gray-900">
              {quote.amount > 0 ? fmtR(quote.amount) : 'On request'}
            </span>
            {quote.amount > 0 && quote.basis === 'estimate' && (
              <span className="ml-3 text-sm font-medium text-blue-700 bg-blue-50 rounded px-2 py-0.5">Estimated price</span>
            )}
          </div>

          {qty > 0 ? (
            <p className="text-sm font-medium text-green-600">{qty} in stock</p>
          ) : (
            <p className="text-sm font-medium text-blue-700">Not on the shelf — we order it in for you.</p>
          )}

          <Link
            href="/account/supplier-preorders"
            className="w-full text-center font-bold py-3 px-6 rounded-lg text-base bg-red-600 text-white hover:bg-red-700 transition-colors"
          >
            Order this item
          </Link>
          <p className="text-xs text-gray-500">
            Ordering opens Supplier Pre Orders in your account (sign in or register). Search {item.sku} there to add it.
          </p>

          <div className="flex flex-wrap gap-2 pt-1">
            {category && <span className="px-3 py-1 bg-black text-white text-xs font-bold rounded-full">{category}</span>}
            <span className="px-3 py-1 bg-gray-100 text-gray-700 text-xs font-semibold rounded-full">Scale 1:32</span>
          </div>

          {quote.basis === 'estimate' && quote.amount > 0 && (
            <p className="text-xs text-gray-500 border-t border-gray-100 pt-4">{PRICE_DISCLAIMER}</p>
          )}
        </div>
      </div>

      {/* Car type ↔ parts, by Class (full 2024 catalogue + slot.it diagrams). */}
      <SlotItFitment sku={item.sku} />

      {/* Same Slot.it matching parts + diagrams as the product page. */}
      <SlotItMatchingParts sku={item.sku} brand="Slot.it" mode="store" />

      <div className="text-center mt-10">
        <Link href="/slot-it-test" className="text-gray-600 hover:text-gray-900 font-medium">← Back to all Slot.it</Link>
      </div>
    </div>
  )
}
