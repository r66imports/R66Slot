/**
 * Supplier Pre Orders — client-requested items gathered against a supplier.
 *
 * These are REQUESTS, not stock. Nothing here creates a product, touches
 * products.quantity or reserves inventory. A line only becomes real stock once
 * it has been merged into a Supplier Order, shipped, and landed through the
 * Worksheet like any other import.
 */

/** Which of the two importing entities prices the line. */
export type CostingAccountId = 'JDM' | 'R66'

/**
 * Costing profile per entity. Mirrors the Worksheet's own inputs so an estimate
 * made here lands on the same number the Worksheet produces later.
 *
 * `landedMultiplier` is the Worksheet's calcEntityFinalLanded rule: Route 66
 * Imports (spare parts) carries 1.15 on landed, JDM Garage carries 1.
 */
export interface CostingAccount {
  id: CostingAccountId
  name: string
  shippingPct: number
  customsPct: number
  handlingPct: number
  markupPct: number
  vatPct: number
  landedMultiplier: number
}

/**
 * One orderable line on a supplier's sheet. Independent of Inventory — a SKU
 * can live here without ever having been a product, which is the whole point:
 * clients request things we have never carried.
 */
export interface SupplierCatalogueItem {
  id: string
  supplierId: string
  supplierName: string
  brand: string
  sku: string
  description: string
  /** In the supplier's own currency, never ZAR. Admin-only — never sent to a client. */
  wholesalePrice: number
  /** Supplier's MSRP in the same currency, as their signed-in site shows it. Admin-only. */
  msrp?: number
  currency: string
  /** Photo for a catalogue-only line (e.g. the supplier's product image). Inventory's photo wins when we carry the SKU. */
  imageUrl?: string
  /** Our Item Category (product-options list). Set by the Sideways sync; blank = not decided. */
  category?: string
  /** The supplier's own category path, leaf last — often French ("Pneus"). */
  supplierCategory?: string
  /** The item's page on the supplier's site. */
  sourceUrl?: string
  /**
   * 'scs' = the description was taken once from Slotcar Supply's product title.
   * The Slotcar Supply update never rewrites it again, and a price-list re-import
   * keeps it, so a hand edit made after it sticks.
   */
  descriptionFrom?: 'scs'
  source: 'manual' | 'import' | 'inventory' | 'sync'
  active: boolean
  createdAt: string
  updatedAt: string
}

/** What a client sees. Deliberately has no wholesalePrice or percentages. */
export interface ClientCatalogueItem {
  id: string
  supplierId: string
  supplierName: string
  brand: string
  sku: string
  description: string
  estRetailZAR: number
}

export type SupplierPreOrderStatus =
  | 'submitted'
  | 'reviewed'
  | 'quoted'
  | 'ordered'
  | 'deposit-paid'
  | 'paid'
  | 'archived'

export interface SupplierPreOrderLine {
  id: string
  /** Empty for a SKU the client typed in that is not on the sheet yet. */
  catalogueItemId?: string
  brand: string
  sku: string
  description: string
  qty: number
  /** Admin-only. 0 on a client-entered SKU until someone prices it. */
  wholesalePrice: number
  currency: string
  /** ZAR estimate at the moment of submission. Display history, not a promise. */
  estRetailZAR: number
  exRateAtSubmit: number
  /**
   * Set once the Worksheet Final covers this SKU. From then on estRetailZAR is
   * the real landed price and must not be recalculated against the live rate.
   */
  priceLocked: boolean
  status: 'active' | 'rejected'
  /** True when the client typed the SKU rather than picking it. */
  isNewSku: boolean
}

export interface SupplierPreOrderFulfilledLine {
  sku: string
  description: string
  qty: number
  unitPrice: number
  docId: string
  docNumber: string
  docType: 'invoice' | 'salesorder'
  at: string
  /** The request line as it was, so Return to pre order puts it back exactly. */
  line?: SupplierPreOrderLine
}

export interface SupplierPreOrder {
  id: string
  ref: string
  customerId: string
  clientName: string
  clientEmail: string
  clientPhone: string
  supplierId: string
  supplierName: string
  /** Supplier's currency at submit time. Admin may override on review. */
  currency: string
  /** Admin picks this on review; seeded from the supplier's default. */
  account: CostingAccountId
  status: SupplierPreOrderStatus
  lines: SupplierPreOrderLine[]
  notes: string
  /** Set when the pre-order is pushed into a Supplier Order. */
  supplierOrderRef?: string
  /** Set when merged into an existing, non-client supplier order. */
  mergedIntoRef?: string
  quoteId?: string
  quoteNumber?: string
  /**
   * Lines that were in stock and went straight onto an invoice or sales order.
   * They leave `lines` — only the shortfall stays on the request for the
   * supplier — and are kept here as the record of where they went.
   */
  fulfilled?: SupplierPreOrderFulfilledLine[]
  createdAt: string
  updatedAt: string
  submittedAt?: string
  /**
   * Archive is history: the request was created, dealt with, and is kept as a
   * record of what was sent to the supplier. It is not a deletion and can still
   * be binned.
   */
  archivedAt?: string
  /**
   * In the Bin. Set instead of removing the row, so a delete can be undone.
   * A binned request is hidden from the client immediately, as though it were
   * gone, and stays here until an admin empties the Bin — nothing expires it on
   * a timer.
   */
  deletedAt?: string
  /** Where Restore puts it back to. */
  statusBeforeDelete?: SupplierPreOrderStatus
}

/** Shown to clients wherever an estimate appears. */
export const PRICE_DISCLAIMER =
  'Estimated retail prices fluctuate with the rate of exchange and are confirmed only once the shipment has landed.'
