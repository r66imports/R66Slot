import type { CostingAccount, CostingAccountId, SupplierPreOrderLine } from '@/types/supplier-preorder'

/**
 * The one implementation of the Supplier Pre Order estimate. The client sheet,
 * the admin review page and the quote all call through here so the three can
 * never drift apart.
 *
 * The formula mirrors the Worksheet (admin/worksheet/page.tsx, calcFinalLanded /
 * calcEntityFinalLanded / calcFinalRetail) so an estimate made months before the
 * shipment lands on the same number the Worksheet produces when it arrives:
 *
 *   landed = wholesale × exRate × (1 + (shipping% + customs% + handling%)/100)
 *   landed = landed × landedMultiplier        // R66 = 1.15, JDM = 1
 *   retail = landed × (1 + markup%) × (1 + vat%)
 */

/**
 * Seeded to match the Business Calculator (components/admin/costing-modal.tsx).
 * That calculator carries shipping and customs as a single 45% figure; it is
 * split here into its 25% shipping / 20% customs parts so the two can be tuned
 * separately, but 25 + 20 must keep summing to whatever the calculator uses or
 * the two will quote different prices for the same item.
 */
export const DEFAULT_COSTING_ACCOUNTS: CostingAccount[] = [
  {
    id: 'JDM',
    name: 'JDM Garage PTY LTD',
    shippingPct: 25,
    customsPct: 20,
    handlingPct: 0,
    markupPct: 30,
    /**
     * Zero. A pre-order estimate is quoted WITHOUT VAT on R66Slot (user,
     * 22 Sept 2026), matching the Pre-Order Dashboard's own VAT default and the
     * Worksheet, whose vatPct has always defaulted to 0. Kept as a field so it
     * can be raised on the Costing Accounts panel without a deploy.
     *
     * NOTE: these accounts are stored in data/costing-accounts.json and the
     * stored copy WINS over this default, so changing it here alone does
     * nothing to a live site -- the blob must be PATCHed too.
     */
    vatPct: 0,
    landedMultiplier: 1,
  },
  {
    id: 'R66',
    name: 'Route 66 Imports PTY LTD',
    shippingPct: 25,
    customsPct: 20,
    handlingPct: 0,
    markupPct: 30,
    /**
     * Zero here, but LIVE R66 RUNS AT 15 (user, 27 Sept 2026). Spares are
     * quoted inclusive of VAT so the estimate matches the admin Spare Parts
     * Calculator, which is fixed at 45% + 30% + 15% — 13.90 EUR at R18.5874
     * reads R560.07 in both. This reverses the 22 Sept "no VAT" decision for
     * SPARES ONLY: Revo Spares/BRM is the sole supplier on R66, and JDM (every
     * other supplier) stays at 0.
     *
     * NOTE: these accounts are stored in data/costing-accounts.json and the
     * stored copy WINS over this default, so changing it here alone does
     * nothing to a live site -- the blob must be PUT too. The live blob was
     * set to 15 on 27 Sept; this seed is left at 0 so a fresh install starts
     * ex-VAT rather than silently charging it.
     */
    vatPct: 0,
    /**
     * 1, not 1.15. The Worksheet's calcEntityFinalLanded adds 15% on landed for
     * R66 as an internal inter-company figure, but the Business Calculator's
     * Spare Parts mode — which is what a client is quoted against — does not.
     * The client estimate follows the calculator, so both accounts price the
     * same item identically. Kept as a field so it can be raised on the Costing
     * Accounts panel without a deploy.
     */
    landedMultiplier: 1,
  },
]

export function accountById(accounts: CostingAccount[], id: CostingAccountId | undefined): CostingAccount {
  return (
    accounts.find((a) => a.id === id) ||
    accounts.find((a) => a.id === 'JDM') ||
    DEFAULT_COSTING_ACCOUNTS[0]
  )
}

/** Landed cost per unit in ZAR, before markup and VAT. */
export function calcLandedZAR(wholesale: number, exRate: number, account: CostingAccount): number {
  const w = Number(wholesale) || 0
  const r = Number(exRate) || 0
  if (w <= 0 || r <= 0) return 0
  const pct = (account.shippingPct || 0) + (account.customsPct || 0) + (account.handlingPct || 0)
  const base = w * r * (1 + pct / 100)
  return base * (account.landedMultiplier || 1)
}

/**
 * A supplier who bills us in Rands is local: nothing was shipped in and nothing
 * was cleared through customs, so the import percentages in calcEstRetailZAR
 * would invent a cost we never paid. Local retail is a price we set, not one we
 * derive — the estimate comes from Inventory instead (Rule 65).
 */
export function isLocalSupplierCurrency(code: string): boolean {
  return (code || '').trim().toUpperCase() === 'ZAR'
}

/**
 * The ONE price a client is quoted for a row, and which of the two columns it
 * came from (user, 27 Sept 2026).
 *
 * Stock on hand is sold at the shelf price we already set; only what we do NOT
 * have is quoted as an estimate that floats with the exchange rate (Rule 63).
 * The client sheet always shows the shelf Retail when one exists (user,
 * 25 Nov 2026); Est. Retail appears only on rows quoted as an estimate, and
 * the quote itself still follows the basis below.
 *
 * A shelf price of 0 is not a price: an in-stock SKU nobody has priced falls
 * back to the estimate rather than reading as free.
 *
 * This supersedes the Revo-Spares-only Retail clearing, which is now removed.
 */
export function clientQuoteZAR(row: {
  qtyAvailable?: number
  retailZAR?: number
  estRetailZAR?: number
}): { amount: number; basis: 'retail' | 'estimate' } {
  const qty = Number(row.qtyAvailable) || 0
  const retail = Number(row.retailZAR) || 0
  if (qty > 0 && retail > 0) return { amount: retail, basis: 'retail' }
  return { amount: Number(row.estRetailZAR) || 0, basis: 'estimate' }
}

/**
 * NSR is costed by price band, not by its account's VAT (user, 10 Nov 2026):
 * a line whose net wholesale is 30 EUR or more is costed with NO VAT; anything
 * under 30 EUR carries 15%. The band is read off the supplier's own net price,
 * so it holds whatever the exchange rate does.
 */
export const NSR_NO_VAT_FROM_EUR = 30
export const NSR_LOW_BAND_VAT_PCT = 15

export function isNsrSupplier(supplierName?: string | null): boolean {
  return /\bnsr\b/i.test(supplierName || '')
}

/** The VAT % a line is costed at — the account's, unless the supplier has its own band. */
export function vatPctFor(wholesale: number, account: CostingAccount, supplierName?: string | null): number {
  if (isNsrSupplier(supplierName)) {
    return (Number(wholesale) || 0) >= NSR_NO_VAT_FROM_EUR ? 0 : NSR_LOW_BAND_VAT_PCT
  }
  return account.vatPct || 0
}

/**
 * Estimated retail per unit in ZAR, incl. markup and VAT. Pass the supplier
 * name wherever it is known — NSR's VAT depends on it (vatPctFor).
 */
export function calcEstRetailZAR(
  wholesale: number,
  exRate: number,
  account: CostingAccount,
  supplierName?: string | null
): number {
  const landed = calcLandedZAR(wholesale, exRate, account)
  if (landed <= 0) return 0
  return (
    landed * (1 + (account.markupPct || 0) / 100) * (1 + vatPctFor(wholesale, account, supplierName) / 100)
  )
}

/**
 * WHICH ACCOUNT COSTS AN ITEM (user rule, 7 Dec 2026 — "cut down on large VAT costings"):
 *   - Livery Cars and White Kits → JDM Garage (no VAT), always.
 *   - Anything retailing over R1 000 → JDM Garage (no VAT).
 *   - Everything else (spares, small items, R1 000 or less) → Route 66 Imports (15% VAT).
 * The R1 000 test is on the VAT-inclusive Route 66 Imports price. Chosen per ITEM,
 * never per supplier — the supplier's defaultAccount no longer decides it.
 * NSR keeps its own VAT band inside vatPctFor (Rule 68).
 */
export const JDM_ABOVE_ZAR = 1000
const NO_VAT_CATEGORY = /^(livery\s*cars?|white\s*kits?)$/i

/** True when any of the item's categories is Livery Cars / White Kits (either spelling). */
export function isNoVatCategory(categories: string | string[] | null | undefined): boolean {
  const list = Array.isArray(categories) ? categories : categories ? [categories] : []
  return list.some((c) => NO_VAT_CATEGORY.test(String(c || '').trim()))
}

export function itemAccount(
  accounts: CostingAccount[],
  wholesale: number,
  exRate: number,
  categories: string | string[] | null | undefined,
  supplierName?: string | null
): CostingAccount {
  const jdm = accountById(accounts, 'JDM')
  if (isNoVatCategory(categories)) return jdm
  const r66 = accounts.find((a) => a.id === 'R66')
  if (!r66) return jdm
  return calcEstRetailZAR(wholesale, exRate, r66, supplierName) > JDM_ABOVE_ZAR ? jdm : r66
}

/**
 * Per-unit estimate for a saved line. A line the Worksheet has already finalised
 * keeps its locked price — the live rate must not move a price we have committed
 * to. Everything else re-prices against the current rate on every read.
 */
export function lineEstRetailZAR(
  line: Pick<SupplierPreOrderLine, 'wholesalePrice' | 'estRetailZAR' | 'priceLocked' | 'currency'>,
  exRate: number,
  account: CostingAccount,
  supplierName?: string | null
): number {
  if (line.priceLocked) return Number(line.estRetailZAR) || 0
  // A local supplier's line was priced from Inventory and never went through
  // the calculator (Rule 65); recomputing it would re-add shipping and customs
  // that were never paid, and quietly undo the stored figure on every read.
  const calculated = isLocalSupplierCurrency(line.currency)
    ? 0
    : calcEstRetailZAR(line.wholesalePrice, exRate, account, supplierName)
  // No wholesale price means the line was priced from what we already sell the
  // item for, not through the calculator. Recomputing would return 0 and blank
  // the price out on every read, so the stored figure stands.
  return calculated > 0 ? calculated : Number(line.estRetailZAR) || 0
}

/** Order total in ZAR across active lines only — rejected lines do not count. */
export function preOrderTotalZAR(
  lines: SupplierPreOrderLine[],
  exRate: number,
  account: CostingAccount,
  supplierName?: string | null
): number {
  return lines
    .filter((l) => l.status !== 'rejected')
    .reduce((sum, l) => sum + (Number(l.qty) || 0) * lineEstRetailZAR(l, exRate, account, supplierName), 0)
}

/** House format: R1 000.00 — space thousands separator, always two decimals. */
export function formatZAR(n: number): string {
  const v = Number(n) || 0
  return `R${v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`
}

/**
 * Natural sort for SKUs so RS10 comes before RS100 and after RS9, which a plain
 * string sort gets wrong on exactly the catalogues clients browse most.
 */
export function compareSku(a: string, b: string): number {
  const chunk = (s: string) => (s || '').toUpperCase().match(/\d+|\D+/g) || []
  const ca = chunk(a)
  const cb = chunk(b)
  for (let i = 0; i < Math.max(ca.length, cb.length); i++) {
    const x = ca[i]
    const y = cb[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d/.test(x)
    const ny = /^\d/.test(y)
    if (nx && ny) {
      const d = parseInt(x, 10) - parseInt(y, 10)
      if (d !== 0) return d
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}
