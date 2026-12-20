// Single source of truth for payment arithmetic on Quotes, Sales Orders and Invoices.
//
// ─── THE TRAP THIS FILE EXISTS TO CLOSE ──────────────────────────────────────
//
// `depositPaid` carries TWO DIFFERENT MEANINGS depending on `depositMode`:
//
//   depositMode === true   depositPaid is the deposit DUE, auto-computed from depositPct.
//                          It is money the customer still OWES. Nothing has been received.
//
//   depositMode !== true   depositPaid is a deposit that WAS received — legacy documents
//                          written before payments[] became the payment history.
//
// Counting the deposit-mode value as "already settled" collapses the balance due to the
// balance-on-delivery, so every payment above that figure gets booked as an overpayment
// credit the customer never made. Four payment paths each hand-rolled this arithmetic and
// all four got it wrong, minting R6 886.36 of phantom credit across 12 clients before it
// was caught (QR6671, QR66113, QR66120, QR660029-36, INV0019, INV0251).
//
// DO NOT hand-roll `Math.max(amountPaid, depositPaid)` at a call site. Every payment path —
// Record Payment modal, inline payment panel, payment removal, list badges, and any future
// entry point — must go through the functions below so the meaning of depositPaid is
// resolved in exactly one place.
//
// Related site rules: Rule 47 (credit balances), Rule 49/44 (Record Payment is the only
// payment entry point), Rule 50/45 (totals block consistency).

export interface PaymentLineItem {
  qty: number
  unitPrice: number
  discountPct?: number
}

export interface PaymentDoc {
  lineItems?: PaymentLineItem[]
  discountPct?: number
  shippingCost?: number
  amountPaid?: number
  creditApplied?: number
  depositPaid?: number
  depositMode?: boolean
  preOrderDeposit?: boolean
  depositPct?: number
  docNumber?: string
}

/** Values that override what is currently stored on the document — used when a call site is
 *  projecting the result of a payment it has not written yet. */
export interface SettlementOverrides {
  amountPaid?: number
  creditApplied?: number
}

/** Rounding tolerance for money comparisons — half a cent. */
export const MONEY_EPSILON = 0.005

export function lineAmount(li: PaymentLineItem): number {
  return li.qty * li.unitPrice * (1 - (li.discountPct || 0) / 100)
}

/** Total = Subtotal − Discount + Shipping (Rule 5). */
export function documentTotal(doc: PaymentDoc | null | undefined): number {
  if (!doc) return 0
  const sub = (doc.lineItems || []).reduce((s, li) => s + lineAmount(li), 0)
  const disc = sub * (doc.discountPct || 0) / 100
  return sub - disc + (doc.shippingCost || 0)
}

/**
 * How much of `depositPaid` may be treated as money already received.
 *
 * In deposit mode: none of it. The figure is the deposit DUE — the customer still owes it.
 * Otherwise: all of it, on the legacy reading where depositPaid recorded a real deposit.
 */
export function depositAsSettled(doc: PaymentDoc | null | undefined): number {
  if (!doc) return 0
  return doc.depositMode ? 0 : (doc.depositPaid || 0)
}

/**
 * The deposit DUE on a % based Pre Order Deposit, worked out from the document's CURRENT total.
 * The stored depositPaid is only a snapshot taken at save time, so a line added afterwards
 * (Pre-Order Dashboard → Add to Existing appends server-side) left it showing the deposit on the
 * first cars only. Without a % the stored figure is used, and only in deposit mode, where it is
 * the deposit DUE. (Ported from R66Emporium, 12 Dec 2026.)
 */
export function depositDue(doc: PaymentDoc | null | undefined): number {
  if (!doc) return 0
  const pct = Number(doc.depositPct || 0)
  if ((doc.depositMode || doc.preOrderDeposit) && pct > 0) {
    return Math.round(documentTotal(doc) * pct / 100 * 100) / 100
  }
  return doc.depositMode ? (doc.depositPaid || 0) : 0
}

/**
 * Shortfalls up to this many Rand on a part-paid deposit are ignored — the user only chases
 * amounts above R100. Overpaying the deposit is fine. (Same rule as R66Emporium.)
 */
export const DEPOSIT_SHORTFALL_TOLERANCE = 100

/**
 * What is still owed against the REQUESTED deposit on a Pre Order Deposit document that has had
 * money recorded. The deposit due comes from `depositDue` (current total × %); what has been
 * paid is `settledAmount`, so a legacy depositPaid already received counts. 0 when nothing is
 * paid yet (the full deposit shows instead), when the deposit is met or overpaid, or when the
 * gap is R100 or less.
 */
export function depositShortfall(doc: PaymentDoc | null | undefined): number {
  if (!doc || !doc.preOrderDeposit) return 0
  // Everything received counts, including a legacy (non-deposit-mode) depositPaid, which
  // is money already in — settledAmount folds it in without counting it twice.
  const paid = settledAmount(doc)
  if (paid <= 0) return 0
  const short = Math.round((depositDue(doc) - paid) * 100) / 100
  return short > DEPOSIT_SHORTFALL_TOLERANCE ? short : 0
}

/**
 * Totals-block figures for a printed / emailed document (all four output paths).
 *
 * On a Quote / Pre Order Deposit that has a deposit and a part payment, the block reads:
 *   TOTAL → Deposit to Pay → Amount Paid → Deposit Still Due → Balance on Arrival
 * where Deposit Still Due = deposit − (paid + credit), and Balance on Arrival = total − deposit
 * (the part that is only due when the stock lands). Once the deposit is met, Still Due is 0 and
 * the balance is total − everything received. Invoices / SOs keep the old single balance.
 * Unlike depositShortfall (Orders list flag) there is no R100 tolerance: the document shows
 * exactly what is owed. (Ported from R66Emporium 670a52a3, 20 Dec 2026.)
 */
export function docDepositBreakdown(args: {
  docType: string
  total: number
  deposit: number
  amountPaid: number
  creditApplied: number
}): { depositStillDue: number; balance: number } {
  const { docType, total, deposit } = args
  const paid = args.amountPaid || 0
  const credit = args.creditApplied || 0
  const r2 = (n: number) => Math.round(n * 100) / 100
  if (docType === 'quote' && deposit > 0) {
    const received = paid + credit
    const depositStillDue = received > 0.005 ? Math.max(0, r2(deposit - received)) : 0
    return { depositStillDue, balance: r2(total - Math.max(deposit, received)) }
  }
  // deposit is often already folded into amountPaid once recorded as a payment — take whichever
  // is larger so it isn't counted twice
  return { depositStillDue: 0, balance: total - Math.max(deposit, paid) - credit }
}

/**
 * Money considered settled against the document.
 *
 * A legacy deposit is usually folded into amountPaid once recorded as a payment, so the two
 * are combined with Math.max rather than added — otherwise the deposit counts twice.
 */
export function settledAmount(
  doc: PaymentDoc | null | undefined,
  overrides: SettlementOverrides = {},
): number {
  if (!doc) return 0
  const paid = overrides.amountPaid ?? (doc.amountPaid || 0)
  const credit = overrides.creditApplied ?? (doc.creditApplied || 0)
  return Math.max(paid, depositAsSettled(doc)) + credit
}

/** Outstanding balance, never negative. */
export function balanceDue(
  doc: PaymentDoc | null | undefined,
  overrides: SettlementOverrides = {},
): number {
  return Math.max(0, documentTotal(doc) - settledAmount(doc, overrides))
}

/**
 * Settlement once an incoming payment is applied on top of what the document already holds.
 *
 * Note this is CUMULATIVE, not marginal — the incoming amount is added to amountPaid and the
 * Math.max against the deposit is applied to the result. Comparing a payment against the
 * pre-payment balance instead silently sums a legacy deposit twice: the deposit counts as
 * settled, and then the payment that actually delivered it counts again on top. That is what
 * turned R2 395.00 on INV0019 into a R1 335.75 credit. Rules 50/45 are explicit that a
 * deposit folded into amountPaid combines with Math.max, never addition.
 */
export function settledAfterPayment(
  doc: PaymentDoc | null | undefined,
  incoming: { amountReceived?: number; creditApplied?: number } = {},
): number {
  if (!doc) return 0
  const paid = (doc.amountPaid || 0) + (incoming.amountReceived || 0)
  const credit = (doc.creditApplied || 0) + (incoming.creditApplied || 0)
  return Math.max(paid, depositAsSettled(doc)) + credit
}

/** The credit a payment of `amountReceived` would create. Zero unless the customer genuinely
 *  paid more than the document total. */
export function overpaymentFor(
  doc: PaymentDoc | null | undefined,
  amountReceived: number,
  creditApplied = 0,
): number {
  return Math.max(0, settledAfterPayment(doc, { amountReceived, creditApplied }) - documentTotal(doc))
}

export function isFullySettled(
  doc: PaymentDoc | null | undefined,
  overrides: SettlementOverrides = {},
): boolean {
  return settledAmount(doc, overrides) >= documentTotal(doc) - MONEY_EPSILON
}

/**
 * What a pre-order customer's linked document says about payment — read from the money
 * recorded on it, never from a hand-ticked box. "Invoice Paid" once an invoice is settled;
 * "Deposit Paid" once any payment is recorded against the Quote (or an Invoice still owing);
 * otherwise nothing. A deposit-mode figure is only the deposit DUE, so it does not count.
 *
 * Rule 44 — this is money, so it reads `amountPaid`, not `status`. A fully settled invoice
 * still sitting on Accepted is money received awaiting its bank check, and it reads as paid
 * here; `status === 'paid'` only adds documents Mark as Paid has already verified. Nothing in
 * this function writes status, so the Admin-only Mark as Paid gate is untouched.
 *
 * The test is `type === 'invoice'`, never the document number: Slot numbers invoices INV0026
 * where Emporium uses R66INV, so any prefix check ported between the sites falls through and
 * calls every Slot invoice a quote.
 */
export function preorderPaymentLabel(
  doc: (PaymentDoc & { type?: string; status?: string }) | null | undefined,
): 'Invoice Paid' | 'Deposit Paid' | null {
  if (!doc) return null
  if (doc.type === 'invoice' && documentTotal(doc) > MONEY_EPSILON && (doc.status === 'paid' || isFullySettled(doc))) {
    return 'Invoice Paid'
  }
  // A deposit that WAS paid stops counting once lines are added and the new deposit is not
  // met (user, 12 Dec 2026). The badge returns when the shortfall is R100 or less.
  if (depositShortfall(doc) > 0) return null
  return settledAmount(doc) > MONEY_EPSILON ? 'Deposit Paid' : null
}

// ─── Entry-error guards ──────────────────────────────────────────────────────
// Two payments of R66 110.00 and R66 137.00 were once recorded against quotes QR66110 and
// QR66137 — the amount was the document's own number, pasted or autofilled into the amount
// box. Each silently became a five-figure customer credit. These flag it before saving.

/** True when the amount entered is the digits of the document number (e.g. R66 110.00 typed
 *  against QR66110) — almost always a paste or autofill mistake, not a real payment. */
export function amountLooksLikeDocNumber(doc: PaymentDoc | null | undefined, amountReceived: number): boolean {
  const digits = (doc?.docNumber || '').replace(/\D/g, '')
  if (digits.length < 3) return false
  return Math.abs(amountReceived - Number(digits)) < 0.005
}

export type PaymentWarning =
  | { kind: 'doc_number'; message: string }
  | { kind: 'far_over'; message: string }

/**
 * Non-blocking warnings for an amount about to be recorded. The caller shows these and
 * requires explicit confirmation before writing a credit.
 */
export function paymentWarnings(
  doc: PaymentDoc | null | undefined,
  amountReceived: number,
  overrides: SettlementOverrides = {},
): PaymentWarning[] {
  const out: PaymentWarning[] = []
  if (amountReceived <= 0) return out

  if (amountLooksLikeDocNumber(doc, amountReceived)) {
    out.push({
      kind: 'doc_number',
      message: `The amount matches this document's number (${doc?.docNumber}). Check it was not pasted into the amount box.`,
    })
  }

  const total = documentTotal(doc)
  const due = balanceDue(doc, overrides)
  if (total > 0 && amountReceived > total * 2) {
    out.push({
      kind: 'far_over',
      message: `This is more than double the document total. Only R${due.toFixed(2)} is outstanding.`,
    })
  }
  return out
}
