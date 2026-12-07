import { blobRead } from '@/lib/blob-storage'
import { db } from '@/lib/db'
import {
  calcEstRetailZAR,
  itemAccount,
  compareSku,
  DEFAULT_COSTING_ACCOUNTS,
  isLocalSupplierCurrency,
} from '@/lib/preorder-pricing'
import { getRates, rateFor } from '@/lib/exchange-rates'
import { loadEstimateContext, estimateFor } from '@/lib/preorder-estimate'
import type {
  CostingAccount,
  SupplierCatalogueItem,
  SupplierPreOrder,
  SupplierPreOrderStatus,
} from '@/types/supplier-preorder'
import type { SupplierContact } from '@/app/api/admin/supplier-contacts/route'

/**
 * What a client can put on a Supplier Pre Order.
 *
 * Two sources, merged on SKU:
 *
 *   products            — everything in Inventory with a brand. This is what
 *                         makes "pick a brand, get its SKUs" work without
 *                         anyone maintaining a second list by hand.
 *   supplier-catalogue  — the wholesale sheet. Adds SKUs we have never stocked
 *                         and, where present, the supplier's wholesale price.
 *
 * The catalogue wins on overlap: a wholesale price entered or imported there is
 * more current than anything Inventory can tell us.
 *
 * Listing a product here does NOT make the request inventory. Nothing in this
 * file writes; a pre-order never reserves or deducts (Rule 59).
 */

export interface MergedItem {
  id: string
  supplierId: string
  supplierName: string
  brand: string
  sku: string
  description: string
  estRetailZAR: number
  /**
   * What the SKU sells for on the site today (products.price). 0 when we have
   * never carried it — a catalogue-only line has no shelf price, and neither
   * does a product that was never priced. Never a cost: on R66Slot
   * compareAtPrice is Average Cost and never leaves the admin.
   */
  retailZAR: number
  /**
   * catalogue — priced through the costing calculator from a wholesale price
   * product   — no wholesale known, falling back to what we already sell it for
   * unpriced  — neither; the client sees "On request" and admin prices it
   */
  priceSource: 'catalogue' | 'product' | 'unpriced'
  /** Admin-only; never sent to a client. */
  wholesalePrice: number
  currency: string
  inInventory: boolean
  /** Product photo when we carry the SKU; '' for a catalogue-only line. */
  imageUrl: string
  /** Inventory on hand. A request never touches it (Rule 59) — it is shown so
   *  both sides can see the item is already on the shelf before ordering it. */
  qtyAvailable: number
}

export interface BrandRow {
  brand: string
  supplierId: string
  supplierName: string
  /** Distinct SKUs a client can ORDER under this brand — never a stock qty. */
  count: number
}

interface ProductRow {
  sku: string
  title: string
  brand: string
  supplier: string | null
  price: string | number | null
  pre_order_price: string | number | null
  /** Real landed Rand cost, written only by the Worksheet — see Rule 63. */
  cost_per_item?: string | number | null
  image_url: string | null
  images: string[] | null
  quantity: number | null
}

/** First usable photo: the primary image, else the first of the gallery. */
const firstImage = (p: { image_url: string | null; images: string[] | null }) => {
  const primary = (p.image_url || '').trim()
  if (primary) return primary
  const gallery = Array.isArray(p.images) ? p.images : []
  return (gallery.find((i) => typeof i === 'string' && i.trim()) || '').trim()
}

const upper = (s: string) => (s || '').trim().toUpperCase()

/**
 * Item Categories hold both forms of a word — Interior and Interiors, White Kit
 * and White Kits — and titles vary the same way, so words are matched on the
 * singular, which finds both. SKUs and brands are never singularised.
 */
const singular = (word: string) =>
  word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word

async function loadContext() {
  const [catalogue, suppliers, savedAccounts, rateData] = await Promise.all([
    blobRead<SupplierCatalogueItem[]>('data/supplier-catalogue.json', []),
    blobRead<SupplierContact[]>('data/supplier-contacts.json', []),
    blobRead<CostingAccount[]>('data/costing-accounts.json', []),
    getRates(),
  ])
  const accounts = savedAccounts.length > 0 ? savedAccounts : DEFAULT_COSTING_ACCOUNTS

  const supplierById = new Map(suppliers.map((s) => [s.id, s]))
  // Brand → supplier, so a product carrying only a brand still reaches a
  // currency and a costing account (Rule 61).
  const supplierByBrand = new Map<string, SupplierContact>()
  for (const s of suppliers) {
    for (const b of s.brands || []) supplierByBrand.set(b.toLowerCase(), s)
  }
  const supplierByName = new Map(suppliers.map((s) => [s.name.toLowerCase(), s]))

  return { catalogue, suppliers, accounts, rateData, supplierById, supplierByBrand, supplierByName }
}

type Ctx = Awaited<ReturnType<typeof loadContext>>

function resolveSupplier(ctx: Ctx, brand: string, supplierId?: string, supplierName?: string) {
  return (
    (supplierId ? ctx.supplierById.get(supplierId) : undefined) ||
    ctx.supplierByBrand.get((brand || '').toLowerCase()) ||
    (supplierName ? ctx.supplierByName.get(supplierName.toLowerCase()) : undefined)
  )
}

/** Brands a client may choose from — Inventory and the wholesale sheet combined. */
/**
 * A cheap fingerprint of the orderable sheet: row count plus the latest
 * updatedAt. It changes on any import, edit or delete, which is all the client
 * page needs to know that what it is showing is no longer current. One blob
 * read, so it is safe to poll.
 */
export async function getCatalogueVersion(): Promise<string> {
  const catalogue = await blobRead<SupplierCatalogueItem[]>('data/supplier-catalogue.json', [])
  const active = catalogue.filter((i) => i.active !== false)
  let latest = ''
  for (const i of active) {
    const t = i.updatedAt || i.createdAt || ''
    if (t > latest) latest = t
  }
  return `${active.length}:${latest}`
}

/**
 * Distinct SKUs orderable under each brand — Inventory and the wholesale
 * catalogue merged and de-duplicated, which is the same set getMergedItems
 * returns. Pure, so it can be tested without a database.
 *
 * It is a SKU count, never a stock quantity: qty on hand reaches the client as
 * the per-row "In Stock" column. Counting product rows alone told a client that
 * Revo Spares — 319 orderable parts we have never stocked — was empty, which is
 * backwards for a sheet whose whole purpose is taking pre-orders on things we
 * do not carry (27 Sept 2026).
 */
export function tallyOrderableSkus(
  products: { sku: string; brand: string }[],
  catalogue: { sku: string; brand: string; active?: boolean }[]
): { brand: string; count: number }[] {
  const byBrand = new Map<string, { brand: string; skus: Set<string> }>()
  const bucket = (brand: string | undefined) => {
    const name = (brand || '').trim()
    if (!name) return null
    const key = name.toLowerCase()
    let b = byBrand.get(key)
    if (!b) {
      b = { brand: name, skus: new Set<string>() }
      byBrand.set(key, b)
    }
    return b
  }

  const brandBySku = new Map<string, string>()
  for (const r of products) {
    const sku = upper(r.sku)
    if (!sku) continue
    brandBySku.set(sku, (r.brand || '').trim())
    bucket(r.brand)?.skus.add(sku)
  }

  // Inventory is the authority on which brand a stocked SKU belongs to, so a
  // catalogue row for a SKU we carry counts under the PRODUCT's brand, exactly
  // as getMergedItems lists it — otherwise a chip would promise a SKU that the
  // brand's own list does not contain. A catalogue-only SKU uses its own brand.
  for (const item of catalogue) {
    if (item.active === false || !item.sku) continue
    const sku = upper(item.sku)
    bucket(brandBySku.get(sku) || item.brand)?.skus.add(sku)
  }

  return [...byBrand.values()].map(({ brand, skus }) => ({ brand, count: skus.size }))
}

export async function getBrandIndex(): Promise<BrandRow[]> {
  const ctx = await loadContext()

  const rows = await db.query(
    `SELECT sku, brand
       FROM products
      WHERE status != 'archived' AND brand IS NOT NULL AND TRIM(brand) <> ''`
  )

  return tallyOrderableSkus(rows.rows as { sku: string; brand: string }[], ctx.catalogue)
    .map(({ brand, count }) => {
      const supplier = resolveSupplier(ctx, brand)
      return {
        brand,
        supplierId: supplier?.id || '',
        supplierName: supplier?.name || '',
        count,
      }
    })
    .sort((a, b) => a.brand.localeCompare(b.brand))
}

/**
 * Items for the given brands, or — when `search` is set with no brands — the
 * matches across every brand, so a client who knows the SKU need not guess
 * which brand it belongs to first.
 *
 * Search is word by word: each word must land on the SKU, description, brand or
 * a saved Item Category, in any order. A Sideways tyre is titled "Pro Speed Hard
 * 18.5x10.5" and is only a tyre by its category, so "tyres" with the brand chosen
 * and "sideways tyres" with none both have to find it.
 */
export async function getMergedItems(opts: {
  brands?: string[]
  search?: string
  /** Exact SKUs — used when pricing submitted lines rather than browsing. */
  skus?: string[]
  limit?: number
}): Promise<MergedItem[]> {
  const brands = (opts.brands || []).map((b) => b.trim().toLowerCase()).filter(Boolean)
  const words = (opts.search || '').toLowerCase().split(/\s+/).filter(Boolean)
  const skus = (opts.skus || []).map(upper).filter(Boolean)
  const limit = Math.min(opts.limit || 500, 1000)
  if (brands.length === 0 && words.length === 0 && skus.length === 0) return []

  const ctx = await loadContext()

  const where: string[] = [`status != 'archived'`]
  const params: any[] = []
  // A SKU lookup must not require a brand — an Inventory row with a blank brand
  // still has to price when a client asks for it by SKU.
  if (skus.length > 0) {
    params.push(skus)
    where.push(`UPPER(TRIM(sku)) = ANY($${params.length})`)
  } else {
    where.push(`brand IS NOT NULL`, `TRIM(brand) <> ''`)
  }
  if (brands.length > 0) {
    params.push(brands)
    where.push(`LOWER(TRIM(brand)) = ANY($${params.length})`)
  }
  for (const word of words) {
    params.push(`%${word}%`, `%${singular(word)}%`)
    const exact = params.length - 1
    const stem = params.length
    where.push(
      `(LOWER(sku) LIKE $${exact} OR LOWER(brand) LIKE $${exact}
        OR LOWER(title) LIKE $${stem} OR LOWER(item_categories::text) LIKE $${stem})`
    )
  }
  params.push(limit)

  const [rows, estCtx] = await Promise.all([
    db.query(
      `SELECT sku, title, brand, supplier, price, pre_order_price, cost_per_item,
              image_url, images, quantity
         FROM products
        WHERE ${where.join(' AND ')}
        ORDER BY sku ASC
        LIMIT $${params.length}`,
      params
    ),
    // Rule 63: an estimate is worked out from the supplier's wholesale price and
    // the live rate, never stored. The sheet used to fall back to what we sell
    // the item for, which made Est. Retail read identical to Retail on every
    // stocked SKU — the estimate has to go through the costing calculator
    // wherever a wholesale price exists.
    loadEstimateContext(),
  ])

  const bySku = new Map<string, MergedItem>()

  for (const p of rows.rows as ProductRow[]) {
    const sku = upper(p.sku)
    if (!sku || bySku.has(sku)) continue
    const brand = (p.brand || '').trim()
    const supplier = resolveSupplier(ctx, brand, undefined, p.supplier || undefined)
    // pre_order_price is set precisely for items bought ahead, so it beats the
    // shelf price when both exist.
    const fallback = Number(p.pre_order_price) || Number(p.price) || 0
    // The same estimator the Pre-Order Dashboard and the booking widget use, so
    // a client cannot be shown one number here and another there. 'live' means
    // it was calculated off a wholesale price and floats with the rate;
    // anything else means no wholesale is known and we are back to the fallback.
    const est = estimateFor(estCtx, {
      sku: p.sku,
      preOrderPrice: p.pre_order_price,
      costPerItem: p.cost_per_item,
      supplier: p.supplier,
    })
    const priced = est.source === 'live' ? Math.round(est.estimateZAR * 100) / 100 : fallback
    bySku.set(sku, {
      id: `p:${sku}`,
      supplierId: supplier?.id || '',
      supplierName: supplier?.name || (p.supplier || ''),
      brand,
      sku,
      description: (p.title || '').trim(),
      estRetailZAR: Math.round(priced * 100) / 100,
      retailZAR: Math.round((Number(p.price) || 0) * 100) / 100,
      priceSource:
        est.source === 'live' ? 'catalogue' : priced > 0 ? 'product' : 'unpriced',
      // Admin-only — the client route never sends either field on.
      wholesalePrice: est.wholesalePrice || 0,
      currency: (est.currency || supplier?.preferredCurrency || 'EUR').toUpperCase(),
      inInventory: true,
      imageUrl: firstImage(p),
      qtyAvailable: Number(p.quantity) || 0,
    })
  }

  // Inventory is the authority on WHICH BRAND a SKU belongs to; the catalogue is
  // only a price sheet. Its brand can be stale or plain wrong — an import that
  // typed every Revo line as "Revo" put 36 spares (screws, gears, bearings, body
  // plates) into the Revo car list, because a catalogue row was listed under its
  // own brand no matter what the product said. So where we stock the SKU, the
  // product's brand decides both whether the row belongs in this brand's list and
  // what brand it shows as. A catalogue-only SKU still uses the row's own brand.
  const catalogueSkus = [
    ...new Set(ctx.catalogue.filter((i) => i.active !== false && i.sku).map((i) => upper(i.sku))),
  ]
  const brandBySku = new Map<string, string>()
  if (catalogueSkus.length > 0) {
    const stocked = await db.query(
      `SELECT UPPER(TRIM(sku)) AS sku, brand
         FROM products
        WHERE status != 'archived' AND brand IS NOT NULL AND TRIM(brand) <> ''
          AND UPPER(TRIM(sku)) = ANY($1)`,
      [catalogueSkus]
    )
    for (const row of stocked.rows as { sku: string; brand: string }[]) {
      brandBySku.set(row.sku, row.brand.trim())
    }
  }

  // Catalogue on top — adds unstocked SKUs and overrides price where we know
  // what the supplier charges.
  for (const item of ctx.catalogue) {
    if (item.active === false || !item.sku) continue
    const sku = upper(item.sku)
    const itemBrand = brandBySku.get(sku) || (item.brand || '').trim()
    if (skus.length > 0) {
      if (!skus.includes(sku)) continue
    } else {
      const brandMatch = brands.length === 0 || brands.includes(itemBrand.toLowerCase())
      // A product the search already found keeps its catalogue row: categories
      // live on the product, and the catalogue still wins on price (Rule 61).
      const code = `${sku} ${itemBrand}`.toLowerCase()
      // A catalogue-only line has no product to carry categories, so the row's own
      // Item Category (set by the Sideways sync) is searched with the description.
      const description = `${item.description || ''} ${item.category || ''}`.toLowerCase()
      const searchMatch =
        bySku.has(sku) ||
        words.every((w) => code.includes(w) || description.includes(singular(w)))
      if (!brandMatch || !searchMatch) continue
    }

    const supplier = resolveSupplier(ctx, item.brand, item.supplierId, item.supplierName)
    const currency = (item.currency || supplier?.preferredCurrency || 'EUR').toUpperCase()
    const rate = rateFor(ctx.rateData.rates, currency)
    // Account per item: Livery Cars / White Kits / over R1 000 → JDM, else R66 (itemAccount).
    const account = itemAccount(
      ctx.accounts, item.wholesalePrice, rate,
      [item.category || '', ...(estCtx.categoryBySku.get(sku) || [])],
      supplier?.name || item.supplierName
    )
    // Local suppliers skip the calculator and keep the retail we already sell
    // at; a local SKU we have never stocked reads "On request" (Rule 65).
    const calculated = isLocalSupplierCurrency(currency)
      ? 0
      : calcEstRetailZAR(item.wholesalePrice, rate, account, supplier?.name || item.supplierName)

    const existing = bySku.get(sku)
    bySku.set(sku, {
      id: item.id,
      supplierId: supplier?.id || item.supplierId || '',
      supplierName: supplier?.name || item.supplierName || '',
      brand: itemBrand || existing?.brand || '',
      sku,
      description: (item.description || existing?.description || '').trim(),
      estRetailZAR:
        calculated > 0
          ? Math.round(calculated * 100) / 100
          : existing?.estRetailZAR || 0,
      // The catalogue is a wholesale sheet — it knows nothing about our shelf
      // price, so whatever Inventory knew stands.
      retailZAR: existing?.retailZAR || 0,
      priceSource:
        calculated > 0 ? 'catalogue' : existing && existing.estRetailZAR > 0 ? 'product' : 'unpriced',
      wholesalePrice: item.wholesalePrice || existing?.wholesalePrice || 0,
      currency,
      inInventory: existing?.inInventory || false,
      // Inventory's photo wins; the catalogue's own image only fills a line we
      // have never carried. Stock is always Inventory's.
      imageUrl: existing?.imageUrl || (item.imageUrl || '').trim(),
      qtyAvailable: existing?.qtyAvailable || 0,
    })
  }

  return [...bySku.values()]
    .sort((a, b) => a.brand.localeCompare(b.brand) || compareSku(a.sku, b.sku))
    .slice(0, limit)
}

/** Items by exact SKU, keyed for pricing submitted lines server-side. */
export async function findBySkus(skus: string[]): Promise<Map<string, MergedItem>> {
  const wanted = [...new Set(skus.map(upper).filter(Boolean))]
  if (wanted.length === 0) return new Map()
  const items = await getMergedItems({ skus: wanted, limit: 1000 })
  return new Map(items.map((i) => [i.sku, i]))
}

/** Photo and on-hand qty per SKU, for rendering lines that were stored without them. */
export interface SkuInfo {
  imageUrl: string
  qtyAvailable: number
  /** products.price — what it sells for on the site today; 0 if never priced. */
  retailZAR: number
  /** Qty already placed with the supplier — see getOnOrderQtyBySku. */
  qtyOnOrder: number
  title: string
  /** A product row exists — only then can In Stock be corrected or the SKU invoiced. */
  inInventory: boolean
}

/**
 * A request only counts as ordered once it has actually been placed with the
 * supplier. Everything before that — submitted, reviewed, quoted — is still
 * being gathered and may never be bought, so counting it would tell both sides
 * stock is coming when nothing has been ordered.
 */
const ON_ORDER_STATUSES = new Set<SupplierPreOrderStatus>(['ordered', 'deposit-paid', 'paid'])

/**
 * Qty on order with the supplier, keyed by SKU.
 *
 * Unscoped (admin) this is the total across every client. Pass a customer and
 * it narrows to that client's own lines: a client is shown what THEY have on
 * order, never another client's demand.
 *
 * Like everything else here this is a read — an on-order qty is not stock and
 * never touches products.quantity (Rule 59).
 */
export async function getOnOrderQtyBySku(scope?: {
  customerId?: string
  email?: string
}): Promise<Record<string, number>> {
  const orders = await blobRead<SupplierPreOrder[]>('data/supplier-preorders.json', [])
  const email = (scope?.email || '').toLowerCase()
  const mine = (o: SupplierPreOrder) =>
    !scope?.customerId && !email
      ? true
      : (!!scope?.customerId && o.customerId === scope.customerId) ||
        (!!email && (o.clientEmail || '').toLowerCase() === email)

  const out: Record<string, number> = {}
  for (const o of Array.isArray(orders) ? orders : []) {
    if (o.deletedAt || !ON_ORDER_STATUSES.has(o.status) || !mine(o)) continue
    for (const line of o.lines || []) {
      if (line.status === 'rejected') continue
      const sku = upper(line.sku)
      if (!sku) continue
      out[sku] = (out[sku] || 0) + (Number(line.qty) || 0)
    }
  }
  return out
}

export async function getSkuInfo(skus: string[]): Promise<Record<string, SkuInfo>> {
  const wanted = [...new Set(skus.map(upper).filter(Boolean))]
  if (wanted.length === 0) return {}

  const [rows, onOrder] = await Promise.all([
    db.query(
      `SELECT sku, title, image_url, images, quantity, price
         FROM products
        WHERE UPPER(TRIM(sku)) = ANY($1)
        -- Same pick as resolveStockRow in order-helpers, so the In Stock shown
        -- is the row a correction or an invoice actually moves.
        ORDER BY (status = 'active') DESC, updated_at DESC NULLS LAST, id`,
      [wanted]
    ),
    getOnOrderQtyBySku(),
  ])

  const out: Record<string, SkuInfo> = {}
  for (const p of rows.rows as ProductRow[]) {
    const sku = upper(p.sku)
    if (!sku || out[sku]) continue
    out[sku] = {
      imageUrl: firstImage(p),
      qtyAvailable: Number(p.quantity) || 0,
      retailZAR: Math.round((Number(p.price) || 0) * 100) / 100,
      qtyOnOrder: onOrder[sku] || 0,
      title: (p.title || '').trim(),
      inInventory: true,
    }
  }
  // A SKU we have never stocked has no product row, but it can still be on
  // order — the request is exactly how such a SKU reaches us.
  for (const sku of wanted) {
    if (!out[sku] && onOrder[sku]) {
      out[sku] = { imageUrl: '', qtyAvailable: 0, retailZAR: 0, qtyOnOrder: onOrder[sku], title: '', inInventory: false }
    }
  }
  return out
}
