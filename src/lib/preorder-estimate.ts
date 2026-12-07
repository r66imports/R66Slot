import { blobRead } from '@/lib/blob-storage'
import { getRates, rateFor } from '@/lib/exchange-rates'
import { calcEstRetailZAR, DEFAULT_COSTING_ACCOUNTS, itemAccount } from '@/lib/preorder-pricing'
import { db } from '@/lib/db'
import type { CostingAccount } from '@/types/supplier-preorder'
import type { SupplierContact } from '@/app/api/admin/supplier-contacts/route'
import type { PricelistEntry } from '@/app/api/admin/inventory-pricelists/route'

/**
 * The one place a Book Now / pre-order estimate is worked out.
 *
 * Site Rule 63: an estimate is never a stored number. It is derived on every
 * read from the supplier's wholesale price in the supplier's own currency times
 * the live exchange rate, and it moves as the rate moves. Inventory, the
 * Pre-Order Dashboard, the booking widget and the client Supplier Pre Order
 * sheet all price through here so they cannot disagree with each other.
 *
 * Two deliberate rules, both the user's call:
 *
 *  - The rate always wins. A hand-typed Book Now price is ignored wherever a
 *    wholesale price exists, because a typed figure stops floating the moment it
 *    is saved and is stale by the next rate change.
 *
 *  - It floats ALWAYS, landed or not. This estimate answers "what would the
 *    next shipment cost", so an arrival does not settle it. The historical
 *    figure is kept separately on the product as worksheet_est_retail, written
 *    by the Worksheet and frozen at that sheet's rate, so nothing is lost by
 *    letting this one keep moving. `source: 'landed'` now only means "landed
 *    and we have no wholesale price to float on".
 */

export type EstimateSource =
  /** wholesale x live rate x costing account — floats */
  | 'live'
  /** landed cost exists, so the price is settled and no longer moves */
  | 'landed'
  /** no wholesale price known; the stored figure is all we have */
  | 'stored'

export interface PreOrderEstimate {
  sku: string
  /** ZAR. The number to show. */
  estimateZAR: number
  source: EstimateSource
  /** True while the figure still moves with the rate. */
  floating: boolean
  /** Supplier-currency inputs, for showing the working. Admin-only. */
  wholesalePrice: number
  currency: string
  exRate: number
  accountId: string
}

export interface EstimateContext {
  byKey: Map<string, { wholesalePrice: number; currency: string; supplierId: string }>
  suppliers: SupplierContact[]
  supplierById: Map<string, SupplierContact>
  accounts: CostingAccount[]
  /** Item Categories per SKU (Inventory + Supplier Catalogue) — picks the costing account. */
  categoryBySku: Map<string, string[]>
  rates: Record<string, number>
  rateFetchedAt: string
}

const upper = (s: string) => (s || '').trim().toUpperCase()

/**
 * Load everything the estimates need once, so a list of 4 000 products costs
 * one set of reads rather than one per row.
 */
export async function loadEstimateContext(): Promise<EstimateContext> {
  const [pricelists, suppliers, savedAccounts, rateData, categoryBySku] = await Promise.all([
    blobRead<PricelistEntry[]>('data/inventory-pricelists.json', []),
    blobRead<SupplierContact[]>('data/supplier-contacts.json', []),
    blobRead<CostingAccount[]>('data/costing-accounts.json', []),
    getRates(),
    loadCategoryBySku(),
  ])

  const supplierById = new Map(suppliers.map((s) => [s.id, s]))

  // Keyed by SKU. Where a SKU appears under several suppliers, prefer the entry
  // that actually carries a price and a currency — an empty duplicate must not
  // shadow a usable one.
  const byKey = new Map<string, { wholesalePrice: number; currency: string; supplierId: string }>()
  for (const e of pricelists) {
    const sku = upper(e.sku)
    if (!sku) continue
    const price = Number(e.wholesalePrice) || 0
    const currency = (
      e.currency || supplierById.get(e.supplierId)?.preferredCurrency || ''
    ).toUpperCase()
    const existing = byKey.get(sku)
    const better = !existing || (existing.wholesalePrice <= 0 && price > 0) || (!existing.currency && !!currency)
    if (better) byKey.set(sku, { wholesalePrice: price, currency, supplierId: e.supplierId })
  }

  return {
    byKey,
    suppliers,
    supplierById,
    accounts: savedAccounts.length > 0 ? savedAccounts : DEFAULT_COSTING_ACCOUNTS,
    categoryBySku,
    rates: rateData.rates,
    rateFetchedAt: rateData.fetchedAt,
  }
}

/**
 * The estimate for one product.
 *
 * `storedPreOrderPrice` is only reached when there is no wholesale price to
 * work from — it is a fallback, never an override.
 */
export function estimateFor(
  ctx: EstimateContext,
  product: {
    sku?: string | null
    preOrderPrice?: number | string | null
    costPerItem?: number | string | null
    supplier?: string | null
    /** The item's Item Categories when the caller has them; otherwise looked up by SKU. */
    categories?: string[] | string | null
  }
): PreOrderEstimate {
  const sku = upper(product.sku || '')
  const stored = Number(product.preOrderPrice) || 0
  const landedCost = Number(product.costPerItem) || 0
  const entry = ctx.byKey.get(sku)

  const supplier =
    (entry ? ctx.supplierById.get(entry.supplierId) : undefined) ||
    ctx.suppliers.find((s) => s.name?.toLowerCase() === (product.supplier || '').toLowerCase())
  const currency = entry?.currency || (supplier?.preferredCurrency || '').toUpperCase()
  const rate = rateFor(ctx.rates, currency)
  const wholesale = entry?.wholesalePrice || 0
  // Account per ITEM, not per supplier: Livery Cars / White Kits / over R1 000 → JDM (itemAccount).
  const own = Array.isArray(product.categories) ? product.categories.filter(Boolean) : product.categories ? [product.categories] : []
  const account = itemAccount(ctx.accounts, wholesale, rate, own.length ? own : ctx.categoryBySku.get(sku), supplier?.name || product.supplier)

  const base = {
    sku,
    wholesalePrice: wholesale,
    currency,
    exRate: rate,
    accountId: account.id,
  }

  // The rate always wins, landed or not. A SKU that has arrived still costs what
  // today's rate says it costs to buy again, and that is the number a client is
  // quoted for the NEXT shipment. The settled historical figure is not lost: the
  // Worksheet writes it to worksheet_est_retail, which never floats, so there is
  // no longer any reason to freeze this one.
  const live = calcEstRetailZAR(wholesale, rate, account, supplier?.name || product.supplier)
  if (live > 0) {
    return {
      ...base,
      estimateZAR: Math.round(live * 100) / 100,
      source: 'live',
      floating: true,
    }
  }

  // Only when there is nothing to float on. A landed SKU with no wholesale price
  // on file keeps the settled figure, because the alternative is showing nothing.
  if (landedCost > 0) {
    return { ...base, estimateZAR: stored, source: 'landed', floating: false }
  }

  // No wholesale price, or no rate for its currency. Fall back rather than
  // showing nothing, but say so — a 'stored' figure does not float, and that is
  // a gap in the data, not the intended behaviour.
  return { ...base, estimateZAR: stored, source: 'stored', floating: false }
}

/** Estimates for many products in one pass. */
export async function estimateMany<
  T extends { sku?: string | null; preOrderPrice?: number | string | null; costPerItem?: number | string | null; supplier?: string | null },
>(products: T[]): Promise<{ estimates: Map<string, PreOrderEstimate>; ctx: EstimateContext }> {
  const ctx = await loadEstimateContext()
  const estimates = new Map<string, PreOrderEstimate>()
  for (const p of products) {
    const sku = upper(p.sku || '')
    if (!sku || estimates.has(sku)) continue
    estimates.set(sku, estimateFor(ctx, p))
  }
  return { estimates, ctx }
}

/**
 * Item Categories per SKU, for choosing the costing account (itemAccount): the
 * product's own item_categories plus the Supplier Catalogue row's category (which
 * covers catalogue-only SKUs). One read of each, so 4 000 SKUs stay cheap.
 */
export async function loadCategoryBySku(): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  const add = (sku: string, cats: unknown) => {
    const k = upper(sku)
    if (!k) return
    const list = (Array.isArray(cats) ? cats : cats ? [cats] : []).map((c) => String(c || '').trim()).filter(Boolean)
    if (list.length) out.set(k, [...new Set([...(out.get(k) || []), ...list])])
  }
  const [catalogue, rows] = await Promise.all([
    blobRead<{ sku: string; category?: string }[]>('data/supplier-catalogue.json', []),
    db
      .query(`SELECT sku, item_categories FROM products WHERE status != 'archived'`)
      .then((r) => r.rows as { sku: string; item_categories: unknown }[])
      .catch(() => [] as { sku: string; item_categories: unknown }[]),
  ])
  for (const r of rows) add(r.sku, r.item_categories)
  for (const c of Array.isArray(catalogue) ? catalogue : []) add(c.sku, c.category)
  return out
}
