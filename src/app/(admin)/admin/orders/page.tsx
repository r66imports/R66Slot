'use client'

import { useState, useEffect, useCallback, useRef, Suspense } from 'react'
import { shippingLabel } from '@/lib/shipping-options'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import type { Backorder } from '@/types/backorder'
import { useColumnResize } from '@/hooks/use-column-resize'
import StockAdjustModal from '@/components/admin/StockAdjustModal'
import { useAnchoredMenu } from '@/hooks/use-anchored-menu'
import {
  settledAmount, balanceDue as calcBalanceDue, overpaymentFor,
  depositAsSettled, paymentWarnings, documentTotal,
} from '@/lib/payment-math'
import { tagPaymentsFromQuote, mergeQuoteRefs, quoteDepositNote } from '@/lib/quote-merge'
import { useAdminAuth } from '@/lib/admin-auth-context'
import { lineSku, normalizeSku, sameSku, skuFromLineDescription } from '@/lib/line-sku'

// ─── Service types ────────────────────────────────────────────────────────────
const SERVICE_TYPES = [
  { id: 'setup',      label: 'Services - Setup' },
  { id: 'tyretruing', label: 'Services - Tyre Truing' },
  { id: 'braids',     label: 'Services - Braids' },
  { id: 'wiring',     label: 'Services - Wiring' },
  { id: 'fitting',    label: 'Services - Fitting of Parts' },
  { id: 'painting',   label: 'Services - Painting' },
]

// ─── Types ────────────────────────────────────────────────────────────────────

// Shipping methods hard-coded in the invoice dropdown. A method that is not one
// of these (and not a network courier) came from the client's own preference,
// so it gets rendered as an extra option or the select would show blank.
const STATIC_SHIPPING_METHODS = [
  'Pudo Locker-to-Locker', 'Pudo Door-to-Door', 'Collection', 'Other',
]

interface ClientContact {
  id: string
  firstName: string
  lastName: string
  email: string
  phone: string
  companyName: string
  companyAddress: string
  preferredShipping?: string
  courierGuyBranch?: string
}

type DocType = 'quote' | 'salesorder' | 'invoice'
type Tab = 'backorders' | 'quotes' | 'salesorders' | 'invoices'

interface LineItem {
  id: string
  description: string
  /** Product code, set when a product is picked; cleared when the description is retyped. */
  sku?: string
  qty: number
  unitPrice: number
  discountPct?: number
  _retailPrice?: number
  _costPrice?: number
  _preOrderPrice?: number
  _stockQty?: number
  _backorder?: boolean
  _backorderSent?: boolean
  _service?: boolean
  _serviceType?: string
  _serviceCost?: number
  _staffMember?: string
}

interface OrderDocument {
  id: string
  type: DocType
  docNumber: string
  date: string
  clientName: string
  clientEmail: string
  clientPhone: string
  clientAddress: string
  lineItems: LineItem[]
  notes: string
  terms: string
  status: 'draft' | 'sent' | 'accepted' | 'rejected' | 'complete' | 'paid' | 'archived'
  pushedToSage: boolean
  createdAt: string
  updatedAt: string
}

interface OrderTemplate {
  companyName: string
  companyAddress: string
  companyVAT: string
  companyPhone: string
  companyEmail: string
  logoUrl: string
  logoSize: number
  imageBlock: string[]
  imageBlockHeight: number
  bankName: string
  bankAccount: string
  bankBranch: string
  bankType: string
  quoteTerms: string
  salesOrderTerms: string
  invoiceTerms: string
  footerText: string
}

interface BankAccount {
  id: string
  companyName?: string
  bankName: string
  accountName: string
  accountNumber: string
  branchCode: string
  accountType?: string
  address: string
}

// Resolve which bank details to show on a document — selected account wins over template fallback
function resolveBank(selectedBankAccount: BankAccount | undefined, template: OrderTemplate) {
  if (selectedBankAccount) {
    return {
      bankName: selectedBankAccount.bankName,
      bankAccount: selectedBankAccount.accountNumber,
      bankBranch: selectedBankAccount.branchCode,
      bankType: selectedBankAccount.accountType || 'Current',
      bankAccountName: selectedBankAccount.accountName,
    }
  }
  return {
    bankName: template.bankName,
    bankAccount: template.bankAccount,
    bankBranch: template.bankBranch,
    bankType: template.bankType,
    bankAccountName: '',
  }
}

// Normalised view data — works for both backorder + standalone source
interface DocViewData {
  docType: DocType
  docNumber: string
  date: string
  clientName: string
  clientEmail: string
  clientPhone: string
  clientAddress: string
  lineItems: LineItem[]
  notes: string
  terms: string
  status: string
  discountPct: number
  shippingCost: number
  shippingMethod: string
  trackingNumber: string
  depositPaid: number
  preOrderDeposit?: boolean
  depositPct?: number
  paymentMethod: string
  paymentMethod2: string
  paymentMethod1Amount: number
  paymentMethod2Amount: number
  creditApplied: number
  amountPaid: number
  overpaymentCredit: number
  showCreditOnInvoice: boolean
  bankAccountId?: string
  /** Payment history, itemised under Amount Paid when more than one payment was taken. */
  payments?: DocPaymentEntry[]
  /** Set only for a Quote / SO / Invoice (not a backorder) — drives the Stock strip. */
  fromDocument?: boolean
  stockDeducted?: boolean
}

export interface DocPaymentEntry {
  date?: string
  amountPaid?: number
  creditApplied?: number
  paymentMethod?: string
  notes?: string
}

// ─── Constants ────────────────────────────────────────────────────────────────

const DEFAULT_TEMPLATE: OrderTemplate = {
  companyName: 'R66 Slot',
  companyAddress: '',
  companyVAT: '',
  companyPhone: '',
  companyEmail: '',
  logoUrl: '',
  logoSize: 64,
  imageBlock: ['', '', '', '', '', ''],
  imageBlockHeight: 80,
  bankName: '',
  bankAccount: '',
  bankBranch: '',
  bankType: 'Current',
  quoteTerms: 'This quote is valid for 30 days from the date of issue.',
  salesOrderTerms: 'Payment is required before the order can be processed.',
  invoiceTerms: 'Payment due within 30 days of invoice date.',
  footerText: '',
}

const DOC_STATUS_COLORS: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600',
  sent: 'bg-blue-100 text-blue-700',
  accepted: 'bg-green-100 text-green-700',
  rejected: 'bg-red-100 text-red-700',
  complete: 'bg-green-100 text-green-700',
  paid: 'bg-green-600 text-white',
  archived: 'bg-gray-200 text-gray-500',
}
const BO_STATUS_COLORS: Record<string, string> = {
  active: 'bg-blue-100 text-blue-700',
  complete: 'bg-green-100 text-green-700',
  cancelled: 'bg-red-100 text-red-700',
}

const TAB_CFG = {
  quotes: {
    docType: 'quote' as DocType,
    label: 'Quotes', singularLabel: 'Quote',
    icon: '📄', createLabel: 'Create Quote', prefix: 'Q',
    boPhase: (b: Backorder) => b.phaseQuote && b.quoteNumber,
    boDocNum: (b: Backorder) => b.quoteNumber ?? '',
    boDate: (b: Backorder) => b.phaseQuoteDate,
    termsKey: 'quoteTerms' as keyof OrderTemplate,
  },
  salesorders: {
    docType: 'salesorder' as DocType,
    label: 'Sales Orders', singularLabel: 'Sales Order',
    icon: '🧾', createLabel: 'Create Sales Order', prefix: 'SO',
    boPhase: (b: Backorder) => b.phaseSalesOrder && b.salesOrderNumber,
    boDocNum: (b: Backorder) => b.salesOrderNumber ?? '',
    boDate: (b: Backorder) => b.phaseSalesOrderDate,
    termsKey: 'salesOrderTerms' as keyof OrderTemplate,
  },
  invoices: {
    docType: 'invoice' as DocType,
    label: 'Invoices', singularLabel: 'Invoice',
    icon: '💰', createLabel: 'Create Invoice', prefix: 'INV',
    boPhase: (b: Backorder) => b.phaseInvoice && b.invoiceNumber,
    boDocNum: (b: Backorder) => b.invoiceNumber ?? '',
    boDate: (b: Backorder) => b.phaseInvoiceDate,
    termsKey: 'invoiceTerms' as keyof OrderTemplate,
  },
} as const

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtDate(iso: string) {
  return new Date(iso)
    .toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' })
    .toUpperCase()
}
/**
 * Individual payments to itemise beneath the Amount Paid row.
 *
 * Only returned when more than one payment was taken — a single payment tells the customer
 * nothing the Amount Paid row does not already say. Per Rule 45(3) every output path
 * (React preview, View/Print HTML, Email, PDF) must render this same list.
 */
function itemisedPayments(data: { payments?: DocPaymentEntry[] }): { label: string; amount: number }[] {
  const paid = (data.payments || []).filter((p) => (p.amountPaid || 0) > 0.005)
  if (paid.length < 2) return []
  return paid.map((p) => ({
    label: [
      p.date ? fmtDate(p.date) : '',
      p.paymentMethod || '',
    ].filter(Boolean).join(' · '),
    amount: p.amountPaid || 0,
  }))
}

/**
 * The Amount Paid row's label. With a single payment there are no itemised lines above it,
 * so the row names the method itself — "Amount Paid (Card)". With two or more, each
 * itemised line already carries its method. Every output path uses this (Rule 45).
 */
function amountPaidLabel(data: { payments?: DocPaymentEntry[]; paymentMethod?: string; paymentMethod2?: string }): string {
  const history = data.payments || []
  const paid = history.filter((p) => (p.amountPaid || 0) > 0.005)
  let method = ''
  if (paid.length === 1) method = String(paid[0].paymentMethod || '').trim()
  // Legacy docs with no payment history: the flat field, but only when a single method was used.
  else if (history.length === 0 && !String(data.paymentMethod2 || '').trim()) method = String(data.paymentMethod || '').trim()
  return method ? `Amount Paid (${method})` : 'Amount Paid'
}

function fmtDateLong(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' })
}
function fmtPrice(n: number) {
  return `R ${n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`
}
function lineAmt(li: LineItem) {
  return li.qty * li.unitPrice * (1 - (li.discountPct || 0) / 100)
}
function docTotal(doc: OrderDocument) {
  const sub = doc.lineItems.reduce((s, li) => s + lineAmt(li), 0)
  const disc = sub * ((doc as any).discountPct || 0) / 100
  const ship = (doc as any).shippingCost || 0
  return sub - disc + ship
}
function docBalanceDue(doc: OrderDocument) {
  // Arithmetic lives in @/lib/payment-math so the meaning of depositPaid is resolved in one
  // place — in deposit mode it is the deposit DUE, not money received.
  return calcBalanceDue(doc as any)
}
// Payment methods actually recorded against a doc. The payments[] history is the source of
// truth (Rule 44) — the flat paymentMethod/paymentMethod2 fields are only a fallback for
// legacy docs written before payments[] existed.
function docPaymentMethods(doc: any): string[] {
  const fromHistory = Array.from(new Set(
    ((doc?.payments as any[]) || [])
      .filter((p) => (p?.amountPaid || 0) > 0 || (p?.creditApplied || 0) > 0)
      .map((p) => String(p?.paymentMethod || '').trim())
      .filter(Boolean)
  ))
  if (fromHistory.length) return fromHistory
  return [doc?.paymentMethod, doc?.paymentMethod2].map((m) => String(m || '').trim()).filter(Boolean)
}
// Extract SKU and description from a line item description string.
// Handles em-dash: "SKU – Title" and space-hyphen-space: "SKU - Title"
// Does NOT split on hyphens within SKU codes like "SC-5068" or "SWAX/54.5"
function splitSkuTitle(description: string): { sku: string; title: string } {
  if (!description) return { sku: '', title: '' }
  // Em-dash separator (new format)
  const emIdx = description.indexOf('–')
  if (emIdx > -1) return { sku: description.slice(0, emIdx).trim(), title: description.slice(emIdx + 1).trim() }
  // Space-hyphen-space separator (old format), only the FIRST occurrence
  const hyphenMatch = description.match(/^(.+?)\s+-\s+(.+)$/)
  if (hyphenMatch) return { sku: hyphenMatch[1].trim(), title: hyphenMatch[2].trim() }
  return { sku: '', title: description }
}
function newLine(): LineItem {
  return { id: `li_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, description: '', qty: 1, unitPrice: 0 }
}

// ─── Image Upload Helper ───────────────────────────────────────────────────────

function ImageUpload({
  value,
  onChange,
  placeholder = 'Upload or paste URL',
  size = 'md',
}: {
  value: string
  onChange: (url: string) => void
  placeholder?: string
  size?: 'sm' | 'md'
}) {
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch('/api/admin/media/upload', { method: 'POST', body: fd })
      if (res.ok) {
        const { url } = await res.json()
        onChange(url)
      }
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <div className="flex items-center gap-2">
      {value && (
        <img src={value} alt="" className={`object-contain border rounded ${size === 'sm' ? 'h-8 w-8' : 'h-12 w-12'}`} />
      )}
      <div className="flex-1 flex items-center gap-1.5">
        <input
          className="flex-1 border rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-200"
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          className="px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-600 whitespace-nowrap disabled:opacity-50"
        >
          {uploading ? '...' : '↑ Upload'}
        </button>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleFile} />
      </div>
    </div>
  )
}

// Rewrite any Cloudflare R2 public URLs to go through the local proxy route
function normalizeMediaUrl(url: string): string {
  if (!url) return url
  const m = url.match(/https?:\/\/[^/]*r2\.dev\/(.+)/) || url.match(/https?:\/\/[^/]*r2\.cloudflarestorage\.com\/[^/]+\/(.+)/)
  if (m) return `/api/media/${m[1]}`
  return url
}

// ─── Document View (rendered document body, shared by View & Print) ───────────

function DocumentBody({
  data,
  template,
  selectedBankAccount,
}: {
  data: DocViewData
  template: OrderTemplate
  selectedBankAccount?: BankAccount
}) {
  const subtotal = data.lineItems.reduce((s, l) => s + lineAmt(l), 0)
  const discountAmt = subtotal * (data.discountPct || 0) / 100
  const shipping = data.shippingCost || 0
  const total = subtotal - discountAmt + shipping
  // Recompute fresh from the live total whenever this is a % based Pre Order Deposit — the stored
  // depositPaid dollar figure can go stale if line items changed since it was last saved (e.g. via
  // appending a quote into an existing doc), so it's a fallback only for non-% flat deposits.
  const deposit = data.preOrderDeposit && data.depositPct ? Math.round(total * data.depositPct / 100 * 100) / 100 : (data.depositPaid || 0)
  const docTitle = (data as any).preOrderDeposit ? 'PRE ORDER DEPOSIT' : data.docType === 'quote' ? 'QUOTE' : data.docType === 'salesorder' ? 'SALES ORDER' : 'INVOICE'
  const activeImages = (template.imageBlock ?? []).filter(Boolean).map(normalizeMediaUrl)
  const logoUrl = normalizeMediaUrl(template.logoUrl || '')

  return (
    <div className="bg-white text-gray-900 text-sm" style={{ fontFamily: 'Arial, sans-serif' }}>
      {/* Header: Logo + company info left, Doc title/number/date right */}
      <div className="flex items-start justify-between mb-4">
        <div>
          {logoUrl && (
            <img src={logoUrl} alt="Logo" style={{ height: `${template.logoSize ?? 64}px` }} className="w-auto object-contain mb-1" />
          )}
          <div className="text-xs text-gray-700 font-semibold">{template.companyName || ''}</div>
          {template.companyAddress && <div className="text-xs text-gray-500 whitespace-pre-line">{template.companyAddress}</div>}
          {template.companyVAT && <div className="text-xs text-gray-500">VAT: {template.companyVAT}</div>}
          {template.companyPhone && <div className="text-xs text-gray-500">Tel: {template.companyPhone}</div>}
          {template.companyEmail && <div className="text-xs text-gray-500">{template.companyEmail}</div>}
        </div>
        <div className="text-right">
          <div className="text-2xl font-bold text-gray-800 tracking-widest">{docTitle}</div>
          <div className="text-base font-semibold mt-1">{data.docNumber}</div>
          {(data as any).sourceQuoteNumber && (
            <div className="text-xs text-gray-400 mt-0.5">Quote Ref: {(data as any).sourceQuoteNumber}</div>
          )}
          <div className="text-xs text-gray-500 mt-0.5">{fmtDateLong(data.date)}</div>
          <div className={`mt-2 inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold capitalize
            ${DOC_STATUS_COLORS[data.status] ?? BO_STATUS_COLORS[data.status] ?? 'bg-gray-100 text-gray-600'}`}>
            {data.status}
          </div>
        </div>
      </div>

      {/* Image block */}
      {activeImages.length > 0 && (
        <div className="flex gap-2 mb-4">
          {activeImages.map((url, i) => (
            <div key={i} className="flex-1 overflow-hidden rounded border border-gray-100 bg-white flex items-center justify-center" style={{ height: template.imageBlockHeight || 80 }}>
              <img src={url} alt="" className="max-w-full max-h-full object-contain" />
            </div>
          ))}
        </div>
      )}

      {/* Bill To */}
      <div className="mb-5 pt-4 border-t border-gray-200">
        <div className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">Bill To</div>
        <div className="font-semibold text-gray-800">{data.clientName}</div>
        {data.clientEmail && <div className="text-xs text-gray-600">{data.clientEmail}</div>}
        {data.clientPhone && <div className="text-xs text-gray-600">{data.clientPhone}</div>}
        {data.clientAddress && <div className="text-xs text-gray-600 whitespace-pre-line">{data.clientAddress}</div>}
      </div>

      {/* Line items */}
      <table className="w-full border-collapse mb-4 text-sm">
        <thead>
          <tr className="bg-gray-800 text-white">
            <th className="text-left px-3 py-2 font-medium">#</th>
            <th className="text-left px-3 py-2 font-medium">SKU</th>
            <th className="text-left px-3 py-2 font-medium">Description</th>
            <th className="text-right px-3 py-2 font-medium w-14">Qty</th>
            <th className="text-right px-3 py-2 font-medium w-28">Unit Price</th>
            <th className="text-right px-3 py-2 font-medium w-28">Total</th>
          </tr>
        </thead>
        <tbody>
          {data.lineItems.map((li, i) => {
            const { sku: liSku, title: liTitle } = splitSkuTitle(li.description || '')
            return (
            <tr key={li.id} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
              <td className="px-3 py-2 text-gray-500 text-xs">{i + 1}</td>
              <td className="px-3 py-2 font-mono text-xs text-indigo-600 whitespace-nowrap">{liSku || '—'}</td>
              <td className="px-3 py-2">{liTitle}</td>
              <td className="px-3 py-2 text-right">{li.qty}</td>
              <td className="px-3 py-2 text-right">{fmtPrice(li.unitPrice)}</td>
              <td className="px-3 py-2 text-right font-medium">{fmtPrice(lineAmt(li))}</td>
            </tr>
            )
          })}
        </tbody>
      </table>

      {/* Totals */}
      <div className="flex justify-end mb-5">
        <div className="w-64">
          {((data.discountPct || 0) > 0 || shipping > 0) && (<>
            <div className="flex justify-between py-1 border-b border-gray-100 text-sm">
              <span className="text-gray-500">Subtotal</span>
              <span className="font-medium">{fmtPrice(subtotal)}</span>
            </div>
            {(data.discountPct || 0) > 0 && (
              <div className="flex justify-between py-1 border-b border-gray-100 text-sm">
                <span className="text-gray-500">Discount ({data.discountPct}%)</span>
                <span className="font-medium text-red-500">-{fmtPrice(discountAmt)}</span>
              </div>
            )}
            {shipping > 0 && (
              <div className="flex justify-between py-1 border-b border-gray-100 text-sm">
                <span className="text-gray-500">Shipping</span>
                <span className="font-medium">{fmtPrice(shipping)}</span>
              </div>
            )}
          </>)}
          {/* Pre Order Deposit docs use this same layout — TOTAL, then the deposit row, then
              the balance bar. The deposit never sits below the balance. */}
          <div className="flex justify-between py-2 mt-1 bg-gray-800 text-white px-3 rounded-lg text-sm font-bold">
            <span>TOTAL</span>
            <span>{fmtPrice(total)}</span>
          </div>
          {deposit > 0 && (
            <div className="flex justify-between py-2 bg-red-600 text-white px-3 rounded-lg text-sm font-bold mt-1">
              <span>{data.docType === 'quote' ? 'Deposit to Pay' : 'Deposit Paid'}</span>
              <span>{data.docType === 'quote' ? '' : '-'}{fmtPrice(deposit)}</span>
            </div>
          )}
          {(data.creditApplied || 0) > 0 && (
            <div className="flex justify-between py-1 border-b border-green-100 text-sm mt-1">
              <span className="text-green-600 font-medium">Credit Applied</span>
              <span className="font-medium text-green-600">-{fmtPrice(data.creditApplied)}</span>
            </div>
          )}
          {(data.overpaymentCredit || 0) > 0 && data.showCreditOnInvoice && (
            <div className="flex justify-between py-1 border-b border-amber-100 text-sm mt-1">
              <span className="text-amber-600 font-medium">Overpayment Credit <span className="text-xs font-normal">(carried to your account)</span></span>
              <span className="font-medium text-amber-600">{fmtPrice(data.overpaymentCredit)}</span>
            </div>
          )}
          {itemisedPayments(data).map((p, i) => (
            <div key={i} className="flex justify-between py-0.5 text-xs mt-1 text-blue-500">
              <span className="pl-3">{p.label}</span>
              <span>-{fmtPrice(p.amount)}</span>
            </div>
          ))}
          {(data.amountPaid || 0) > 0 && (
            <div className="flex justify-between py-1 border-b border-blue-100 text-sm mt-1">
              <span className="text-blue-600 font-medium">{amountPaidLabel(data)}</span>
              <span className="font-medium text-blue-600">-{fmtPrice(data.amountPaid)}</span>
            </div>
          )}
          {(() => {
            // deposit is often already folded into amountPaid once recorded as a payment — take whichever is larger so it isn't counted twice
            const remaining = total - Math.max(deposit, data.amountPaid || 0) - (data.creditApplied || 0)
            return remaining > 0.005 ? (
              <div className="flex justify-between py-2 bg-orange-600 text-white px-3 rounded-lg text-sm font-bold mt-1">
                <span>{data.docType === 'quote' ? 'BALANCE ON ARRIVAL' : 'BALANCE DUE'}</span>
                <span>{fmtPrice(remaining)}</span>
              </div>
            ) : null
          })()}
        </div>
      </div>

      {/* Shipping info */}
      {(data.shippingMethod || data.trackingNumber) && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {data.shippingMethod && (
            <>
              <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">Shipping:</span>
              <span className="text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-full">{data.shippingMethod}</span>
            </>
          )}
          {data.trackingNumber && (
            <>
              <span className="text-xs font-bold text-gray-400 uppercase tracking-wider ml-2">Tracking:</span>
              <span className="text-xs font-semibold bg-gray-100 text-gray-700 px-2 py-0.5 rounded-full font-mono">{data.trackingNumber}</span>
            </>
          )}
        </div>
      )}

      {/* Notes */}
      {data.notes && (
        <div className="mb-4 p-3 bg-gray-50 rounded-lg border border-gray-100">
          <div className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">Notes</div>
          <div className="text-xs text-gray-600 whitespace-pre-line">{data.notes}</div>
        </div>
      )}

      {/* Banking (show for invoices always, others if banking details exist) */}
      {(() => {
        const bank = resolveBank(selectedBankAccount, template)
        if (!bank.bankName) return null
        return (
          <div className="mb-4 p-3 bg-blue-50 rounded-lg border border-blue-100">
            <div className="text-xs font-bold text-blue-700 uppercase tracking-wider mb-1">Banking Details</div>
            <div className="grid grid-cols-2 gap-x-6 text-xs text-gray-700">
              <div><span className="text-gray-500">Bank: </span>{bank.bankName}</div>
              <div><span className="text-gray-500">Account: </span>{bank.bankAccount}{bank.bankAccountName ? ` (${bank.bankAccountName})` : ''}</div>
              <div><span className="text-gray-500">Branch Code: </span>{bank.bankBranch}</div>
              <div><span className="text-gray-500">Type: </span>{bank.bankType}</div>
            </div>
          </div>
        )
      })()}

      {/* Terms */}
      {data.terms && (
        <div className="mb-4">
          <div className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">Terms &amp; Conditions</div>
          <div className="text-xs text-gray-500 whitespace-pre-line">{data.terms}</div>
        </div>
      )}

      {/* Footer */}
      {template.footerText && (
        <div className="pt-4 border-t border-gray-200 text-center text-xs text-gray-400">
          {template.footerText}
        </div>
      )}
    </div>
  )
}

// ─── View Document Modal ───────────────────────────────────────────────────────

function ViewDocumentModal({
  data,
  template,
  bankAccounts,
  onClose,
}: {
  data: DocViewData
  template: OrderTemplate
  bankAccounts: BankAccount[]
  onClose: () => void
}) {
  const docTypeLabel = (data as any).preOrderDeposit ? 'Pre Order Deposit' : data.docType === 'salesorder' ? 'Sales Order' : data.docType.charAt(0).toUpperCase() + data.docType.slice(1)
  const selectedBankAccount = data.bankAccountId ? bankAccounts.find(b => b.id === data.bankAccountId) : undefined

  const handlePrint = () => doPrint(data, template, selectedBankAccount)
  const handleEmail = () => doEmail(data, template, selectedBankAccount)
  const handlePrintAndEmail = () => { doPrint(data, template, selectedBankAccount); setTimeout(() => doEmail(data, template, selectedBankAccount), 600) }

  // Stock strip (packing): one row per stock line with its live QTY and an Adjust link.
  // Kept out of DocumentBody, which is the print/email layout.
  const isQuote = data.docType === 'quote'
  const stockLines = data.fromDocument
    ? data.lineItems
        .filter((li) => !li._service)
        .map((li) => ({ sku: lineSku(li) || '', qty: Number(li.qty) || 0, title: li.description }))
        .filter((l) => l.sku)
    : []
  const [stockQty, setStockQty] = useState<Record<string, number | null>>({})
  const [adjustLine, setAdjustLine] = useState<{ sku: string; pickedQty?: number } | null>(null)
  const skuKey = stockLines.map((l) => l.sku).join('|')
  useEffect(() => {
    let live = true
    const skus = Array.from(new Set(skuKey.split('|').filter(Boolean)))
    Promise.all(skus.map((sku) =>
      fetch(`/api/admin/stock-adjustment?sku=${encodeURIComponent(sku)}`, { cache: 'no-store' })
        .then((r) => r.ok ? r.json() : { products: [] })
        .then((d) => {
          const list: { quantity: number }[] = d.products || []
          // Duplicate records share the SKU; the strip shows their total, the pop-up splits them.
          return [sku, list.length ? list.reduce((a, p) => a + (Number(p.quantity) || 0), 0) : null] as const
        })
        .catch(() => [sku, null] as const)
    )).then((pairs) => { if (live) setStockQty(Object.fromEntries(pairs)) })
    return () => { live = false }
  }, [skuKey])

  return (<>
    <div className={`fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 ${adjustLine ? 'pl-[480px]' : ''}`}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b">
          <div>
            <h2 className="text-lg font-bold">{data.docNumber}</h2>
            <p className="text-xs text-gray-400 mt-0.5">{docTypeLabel} • {data.clientName}</p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={handlePrint} className="flex items-center gap-1.5 px-3 py-2 text-sm border border-gray-400 rounded-lg text-gray-700 hover:bg-gray-100 hover:border-gray-600 shadow-sm font-medium transition-colors" title="Print">
              <IconPrint /> Print
            </button>
            <button onClick={handlePrintAndEmail} className="flex items-center gap-1.5 px-3 py-2 text-sm border border-blue-400 rounded-lg text-blue-700 hover:bg-blue-50 hover:border-blue-600 shadow-sm font-medium transition-colors" title="Print & Email">
              <IconPrint /><IconEmail /> Print &amp; Email
            </button>
            <button onClick={handleEmail} className="flex items-center gap-1.5 px-3 py-2 text-sm border border-gray-400 rounded-lg text-gray-700 hover:bg-gray-100 hover:border-gray-600 shadow-sm font-medium transition-colors" title="Email">
              <IconEmail /> Email
            </button>
            <button onClick={() => doDownload(data, template, selectedBankAccount)} className="flex items-center gap-1.5 px-3 py-2 text-sm border border-gray-400 rounded-lg text-gray-700 hover:bg-gray-100 hover:border-gray-600 shadow-sm font-medium transition-colors" title="Download">
              <IconDownload /> Download
            </button>
            <button onClick={onClose} className="ml-1 text-gray-500 hover:text-gray-800 text-xl leading-none font-bold">✕</button>
          </div>
        </div>
        {stockLines.length > 0 && (
          <div className="px-6 py-3 border-b bg-gray-50 max-h-48 overflow-y-auto">
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-xs font-bold text-gray-700 uppercase tracking-wide">Stock</p>
              <p className="text-[11px] text-gray-400">
                {isQuote ? 'Quotes do not move stock' : data.stockDeducted ? 'In stock = after this document' : 'This document has not taken stock off yet'}
              </p>
            </div>
            <table className="w-full text-xs">
              <tbody>
                {stockLines.map((l, i) => {
                  const q = stockQty[l.sku]
                  return (
                    <tr key={i} className="border-t border-gray-200 first:border-t-0">
                      <td className="py-1 pr-2 font-mono font-semibold text-indigo-700 whitespace-nowrap">{l.sku}</td>
                      <td className="py-1 pr-2 text-gray-600 truncate max-w-[260px]">{l.title}</td>
                      <td className="py-1 pr-2 text-right text-gray-500 whitespace-nowrap">Qty {l.qty}</td>
                      <td className={`py-1 pr-2 text-right whitespace-nowrap font-semibold ${q != null && q < 0 ? 'text-red-600' : 'text-gray-800'}`}>
                        {q === undefined ? '…' : q === null ? 'not in Inventory' : `In stock ${q}`}
                      </td>
                      <td className="py-1 text-right">
                        {q !== null && (
                          <button
                            type="button"
                            onClick={() => setAdjustLine({ sku: l.sku, pickedQty: isQuote ? undefined : data.stockDeducted ? 0 : l.qty })}
                            className="text-indigo-600 hover:underline font-medium"
                          >
                            Adjust
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="overflow-y-auto flex-1 p-6">
          <DocumentBody data={data} template={template} selectedBankAccount={selectedBankAccount} />
        </div>
      </div>
    </div>
    {adjustLine && (
      <StockAdjustModal
        sku={adjustLine.sku}
        docRef={data.docNumber || undefined}
        pickedQty={adjustLine.pickedQty}
        docked
        onClose={() => setAdjustLine(null)}
        onDone={(r) => setStockQty((m) => {
          const k = Object.keys(m).find((x) => sameSku(x, r.sku))
          return k ? { ...m, [k]: (m[k] ?? 0) + (r.qtyAfter - r.qtyBefore) } : m
        })}
      />
    )}
  </>)
}

// ─── Template Preview Modal ────────────────────────────────────────────────────

function TemplatePreviewModal({
  template,
  onClose,
}: {
  template: OrderTemplate
  onClose: () => void
}) {
  const sampleData: DocViewData = {
    docType: 'invoice',
    docNumber: 'INV0001',
    date: new Date().toISOString().slice(0, 10),
    clientName: 'Sample Client',
    clientEmail: 'client@example.com',
    clientPhone: '+27 82 000 0000',
    clientAddress: '1 Sample Street\nCape Town, 8001',
    lineItems: [
      { id: '1', description: 'NSR Formula 22 – Red Bull #1', qty: 2, unitPrice: 850 },
      { id: '2', description: 'Slot.it Motor SICN21 27k', qty: 1, unitPrice: 320 },
    ],
    notes: 'Thank you for your order.',
    terms: template.invoiceTerms,
    status: 'sent',
    discountPct: 0,
    shippingCost: 0,
    shippingMethod: '',
    trackingNumber: '',
    depositPaid: 0,
    paymentMethod: '',
    paymentMethod2: '',
    paymentMethod1Amount: 0,
    paymentMethod2Amount: 0,
    creditApplied: 0,
    amountPaid: 0,
    overpaymentCredit: 0,
    showCreditOnInvoice: false,
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b">
          <div>
            <h2 className="text-lg font-bold">Template Preview</h2>
            <p className="text-xs text-gray-400 mt-0.5">Using sample data to show how your documents will look</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
        </div>
        <div className="overflow-y-auto flex-1 p-6">
          <DocumentBody data={sampleData} template={template} />
        </div>
      </div>
    </div>
  )
}

// ─── Template Modal ────────────────────────────────────────────────────────────

function TemplateModal({
  template,
  onSave,
  onClose,
}: {
  template: OrderTemplate
  onSave: (t: OrderTemplate) => void
  onClose: () => void
}) {
  const [form, setForm] = useState<OrderTemplate>({
    ...template,
    imageBlock: (() => { const ib = Array.isArray(template.imageBlock) ? template.imageBlock : []; return [...ib, '', '', '', '', '', ''].slice(0, 6) })(),
  })
  const [saving, setSaving] = useState(false)
  const [showPreview, setShowPreview] = useState(false)

  const set = (k: keyof OrderTemplate, v: string | number) => setForm((f) => ({ ...f, [k]: v }))
  const setImg = (i: number, url: string) =>
    setForm((f) => {
      const block = [...f.imageBlock]
      block[i] = url
      return { ...f, imageBlock: block }
    })

  const handleSave = async () => {
    setSaving(true)
    try {
      const res = await fetch('/api/admin/orders/template', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      if (res.ok) { onSave(form); onClose() }
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
          <div className="flex items-center justify-between px-6 py-4 border-b">
            <div>
              <h2 className="text-lg font-bold">Document Template</h2>
              <p className="text-xs text-gray-400 mt-0.5">Company details &amp; terms used on all documents</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowPreview(true)}
                className="px-3 py-1.5 text-xs border border-blue-300 text-blue-600 rounded-lg hover:bg-blue-50 font-medium"
              >
                👁️ Preview
              </button>
              <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
            </div>
          </div>

          <div className="overflow-y-auto flex-1 p-6 space-y-6">

            {/* Logo */}
            <section>
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">Logo</h3>
              <ImageUpload value={form.logoUrl} onChange={(url) => set('logoUrl', url)} placeholder="Paste logo URL or upload" size="md" />
              {form.logoUrl && (
                <div className="flex items-center gap-3 mt-3 bg-gray-50 rounded-lg px-3 py-2">
                  <label className="text-xs text-gray-500 whitespace-nowrap">Logo Size</label>
                  <input
                    type="range" min={20} max={200} step={4}
                    value={form.logoSize ?? 64}
                    onChange={e => set('logoSize', Number(e.target.value))}
                    className="flex-1 h-1.5 accent-indigo-600"
                  />
                  <div className="flex items-center gap-1">
                    <button onClick={() => set('logoSize', Math.max(20, (form.logoSize ?? 64) - 4))} className="w-6 h-6 rounded border border-gray-300 text-xs hover:bg-gray-100 flex items-center justify-center">−</button>
                    <span className="text-xs font-mono text-gray-700 w-14 text-center">{form.logoSize ?? 64}px</span>
                    <button onClick={() => set('logoSize', Math.min(200, (form.logoSize ?? 64) + 4))} className="w-6 h-6 rounded border border-gray-300 text-xs hover:bg-gray-100 flex items-center justify-center">+</button>
                  </div>
                </div>
              )}
            </section>

            {/* Image Block */}
            <section>
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1">Image Block</h3>
              <p className="text-xs text-gray-400 mb-3">6 images displayed below the logo on documents</p>
              {/* Height control */}
              <div className="flex items-center gap-3 mb-3 bg-gray-50 rounded-lg px-3 py-2">
                <label className="text-xs text-gray-500 whitespace-nowrap">Image Height</label>
                <input
                  type="range" min={10} max={200} step={5}
                  value={form.imageBlockHeight ?? 80}
                  onChange={(e) => setForm(f => ({ ...f, imageBlockHeight: Number(e.target.value) }))}
                  className="flex-1 accent-blue-600"
                />
                <span className="text-xs font-mono text-gray-700 w-12 text-right">{form.imageBlockHeight ?? 80}px</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {form.imageBlock.map((url, i) => (
                  <div key={i}>
                    <label className="text-xs text-gray-400 mb-1 block">Image {i + 1}</label>
                    <ImageUpload value={url} onChange={(u) => setImg(i, u)} placeholder="Upload or paste URL" size="sm" />
                  </div>
                ))}
              </div>
            </section>

            {/* Company */}
            <section>
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">Company Details</h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Company Name</label>
                  <input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.companyName} onChange={(e) => set('companyName', e.target.value)} />
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">VAT Number</label>
                  <input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.companyVAT} onChange={(e) => set('companyVAT', e.target.value)} />
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Phone</label>
                  <input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.companyPhone} onChange={(e) => set('companyPhone', e.target.value)} />
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Email</label>
                  <input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.companyEmail} onChange={(e) => set('companyEmail', e.target.value)} />
                </div>
                <div className="col-span-2">
                  <label className="text-xs text-gray-500 mb-1 block">Address</label>
                  <textarea className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200 resize-none" rows={2} value={form.companyAddress} onChange={(e) => set('companyAddress', e.target.value)} />
                </div>
              </div>
            </section>

            {/* Banking */}
            <section>
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">Banking Details</h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Bank Name</label>
                  <input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.bankName} onChange={(e) => set('bankName', e.target.value)} />
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Account Type</label>
                  <select className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.bankType} onChange={(e) => set('bankType', e.target.value)}>
                    <option>Current</option>
                    <option>Savings</option>
                    <option>Transmission</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Account Number</label>
                  <input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.bankAccount} onChange={(e) => set('bankAccount', e.target.value)} />
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Branch Code</label>
                  <input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.bankBranch} onChange={(e) => set('bankBranch', e.target.value)} />
                </div>
              </div>
            </section>

            {/* Terms */}
            <section>
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">Terms &amp; Conditions</h3>
              <div className="space-y-3">
                {(
                  [
                    ['quoteTerms', 'Quote Terms'],
                    ['salesOrderTerms', 'Sales Order Terms'],
                    ['invoiceTerms', 'Invoice Terms'],
                    ['footerText', 'Footer Text'],
                  ] as [keyof OrderTemplate, string][]
                ).map(([k, lbl]) => (
                  <div key={k}>
                    <label className="text-xs text-gray-500 mb-1 block">{lbl}</label>
                    <textarea
                      className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200 resize-none"
                      rows={2}
                      value={form[k] as string}
                      onChange={(e) => set(k, e.target.value)}
                    />
                  </div>
                ))}
              </div>
            </section>
          </div>

          <div className="flex justify-end gap-3 px-6 py-4 border-t">
            <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800">Cancel</button>
            <button
              onClick={handleSave}
              disabled={saving}
              className="px-5 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 font-medium"
            >
              {saving ? 'Saving...' : 'Save Template'}
            </button>
          </div>
        </div>
      </div>

      {showPreview && (
        <TemplatePreviewModal template={form} onClose={() => setShowPreview(false)} />
      )}
    </>
  )
}

// ─── Client Autofill Dropdown ─────────────────────────────────────────────────

function ClientAutofill({
  clients,
  onSelect,
}: {
  clients: ClientContact[]
  onSelect: (c: ClientContact) => void
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)

  function openList() {
    setOpen(true)
  }

  const filtered = query.trim()
    ? clients.filter((c) => {
        const q = query.toLowerCase()
        return (
          `${c.firstName} ${c.lastName}`.toLowerCase().includes(q) ||
          c.email.toLowerCase().includes(q) ||
          c.phone.includes(q) ||
          c.companyName.toLowerCase().includes(q)
        )
      })
    : clients

  useEffect(() => {
    function h(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  const handleSelect = (c: ClientContact) => {
    setQuery(`${c.firstName} ${c.lastName}`)
    setOpen(false)
    onSelect(c)
  }

  const listOpen = open && filtered.length > 0
  const { anchorRef, menuRef, menuStyle } = useAnchoredMenu<HTMLDivElement, HTMLUListElement>(listOpen, { maxHeight: DROPDOWN_MAX_H })

  return (
    <div ref={wrapperRef} className="relative">
      <div ref={anchorRef} className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none text-sm">🔍</span>
        <input
          value={query}
          onChange={(e) => { setQuery(e.target.value); openList() }}
          onFocus={openList}
          placeholder="Search saved clients to autofill…"
          className="w-full border-2 border-blue-200 focus:border-blue-400 rounded-lg pl-9 pr-3 py-2 text-sm focus:outline-none bg-blue-50 focus:bg-white transition-colors"
          autoComplete="off"
        />
      </div>
      {listOpen && (
        <ul ref={menuRef} style={menuStyle} className="z-50 bg-white rounded-xl border border-gray-200 shadow-xl overflow-y-auto overscroll-contain">
          {filtered.map((c) => (
            <li
              key={c.id}
              onMouseDown={() => handleSelect(c)}
              className="flex items-start gap-3 px-4 py-2.5 cursor-pointer hover:bg-blue-50 transition-colors"
            >
              <div className="w-7 h-7 rounded-full bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center text-white text-xs font-bold flex-shrink-0 mt-0.5">
                {c.firstName.charAt(0)}{c.lastName.charAt(0)}
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-gray-900 text-sm">{c.firstName} {c.lastName}</p>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5">
                  {c.email && <span className="text-xs text-gray-500">{c.email}</span>}
                  {c.phone && <span className="text-xs text-gray-500">{c.phone}</span>}
                  {c.companyName && <span className="text-xs text-emerald-600 font-medium">{c.companyName}</span>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ─── SKU Line Input ────────────────────────────────────────────────────────────

// Tallest a line-item / autofill dropdown may grow before it scrolls internally
const DROPDOWN_MAX_H = 192

function SkuLineInput({ value, onChange, products, onSelectProduct, isQuote = false }: {
  value: string
  onChange: (v: string) => void
  products: Array<{ id: string; sku: string; title: string; price: number; costPerItem: number; preOrderPrice: number; quantity: number; isPreOrder?: boolean }>
  onSelectProduct: (sku: string, title: string, price: number, costPerItem: number, preOrderPrice: number, stockQty: number) => void
  isQuote?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [blockMsg, setBlockMsg] = useState<{ text: string; type: 'oos' | 'preorder' } | null>(null)
  const [searchQ, setSearchQ] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const q = searchQ.toLowerCase()
  const filtered = q.length >= 1
    ? products.filter((p) =>
        p.sku.toLowerCase().includes(q) || p.title.toLowerCase().includes(q)
      ).slice(0, 20)
    : []

  function openDropdown() {
    setOpen(true)
  }

  function handleSelect(p: { sku: string; title: string; price: number; costPerItem: number; preOrderPrice: number; quantity: number; isPreOrder?: boolean }) {
    // Always allow admin to add any item — OOS/pre-order badges are informational only
    onSelectProduct(p.sku, p.title, p.price, p.costPerItem, p.preOrderPrice, p.quantity)
    setSearchQ('')
    setOpen(false)
  }

  function handleCustomItem() {
    if (!searchQ.trim()) return
    onSelectProduct('', searchQ.trim(), 0, 0, 0, 0)
    setSearchQ('')
    setOpen(false)
  }

  const showDropdown = open && (
    isQuote ? (filtered.length > 0 || searchQ.length >= 1) : (filtered.length > 0 && !blockMsg)
  )

  // Both floaters hang off the same input: the suggestion list and the blocked-item warning.
  const { menuRef: listRef, menuStyle: listStyle } = useAnchoredMenu<HTMLInputElement, HTMLDivElement>(
    showDropdown, { anchor: inputRef, gap: 2, maxHeight: DROPDOWN_MAX_H, minWidth: 320 },
  )
  const { menuRef: warnRef, menuStyle: warnStyle } = useAnchoredMenu<HTMLInputElement, HTMLDivElement>(
    !!blockMsg, { anchor: inputRef, gap: 2, align: 'left', minHeight: 0 },
  )

  return (
    <div className="relative">
      <input
        ref={inputRef}
        className="w-full px-2 py-1.5 text-sm rounded focus:outline-none focus:bg-blue-50"
        placeholder="SKU or description"
        value={value}
        onChange={(e) => { onChange(e.target.value); setSearchQ(e.target.value); openDropdown(); setBlockMsg(null) }}
        onFocus={() => {
          // Shared reader — splits on the "SKU – Title" em-dash, never a hyphen inside the SKU
          const skuPart = skuFromLineDescription(value)
          setSearchQ(skuPart)
          openDropdown()
        }}
        onBlur={() => setTimeout(() => { setOpen(false); setSearchQ('') }, 150)}
      />
      {blockMsg && (
        <div ref={warnRef} style={{ ...warnStyle, zIndex: 9999 }} className={`text-white text-xs font-medium px-3 py-2 rounded-lg shadow-lg whitespace-nowrap flex items-center gap-2 ${blockMsg.type === 'preorder' ? 'bg-amber-600' : 'bg-red-600'}`}>
          ⚠ {blockMsg.text}
          {blockMsg.type === 'preorder' && (
            <Link href="/admin/backorders" className="underline font-semibold hover:text-amber-200 ml-1">Open Back Orders →</Link>
          )}
        </div>
      )}
      {showDropdown && (
        <div
          ref={listRef}
          style={{ ...listStyle, zIndex: 9999 }}
          className="bg-white border border-gray-200 rounded-lg shadow-lg overflow-y-auto overscroll-contain"
        >
          {filtered.map((p) => {
            const oos = p.quantity <= 0
            const isPre = p.isPreOrder
            return (
              <button
                key={p.id}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSelect(p)}
                className={`w-full text-left px-3 py-2 text-sm border-b border-gray-50 last:border-0 ${
                  isPre ? 'hover:bg-amber-50' : oos ? 'hover:bg-red-50' : 'hover:bg-blue-50'
                }`}
              >
                <span className="font-mono text-xs text-indigo-500 mr-2">{p.sku}</span>
                <span className="text-gray-800">{p.title}</span>
                {isPre
                  ? <span className="float-right text-xs font-semibold px-1.5 py-0.5 rounded text-amber-600 bg-amber-50">NEXT SHIPMENT</span>
                  : oos
                    ? <span className="float-right text-xs font-semibold text-red-500 bg-red-50 px-1.5 py-0.5 rounded">OUT OF STOCK</span>
                    : <span className="float-right text-gray-400 text-xs">R {p.price.toFixed(2)}</span>
                }
              </button>
            )
          })}
          {isQuote && searchQ.trim().length >= 1 && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleCustomItem}
              className="w-full text-left px-3 py-2 text-sm hover:bg-green-50 border-t border-gray-100 text-green-700 font-medium flex items-center gap-2"
            >
              <span className="text-green-500 text-base leading-none">+</span>
              <span>Add &ldquo;{searchQ.trim()}&rdquo; as custom item</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Create Document Modal ─────────────────────────────────────────────────────

function CreateDocumentModal({
  docType,
  template,
  clients,
  prefilledClient,
  prefilledItems,
  editDoc,
  shippingEnabled = true,
  stockDeductionEnabled = true,
  onCreated,
  onClose,
  onRecordInlinePayment,
  onDocumentUpdated,
}: {
  docType: DocType
  template: OrderTemplate
  clients: ClientContact[]
  prefilledClient?: { name: string; email: string; phone: string; address: string }
  prefilledItems?: LineItem[]
  editDoc?: OrderDocument
  shippingEnabled?: boolean
  stockDeductionEnabled?: boolean
  onCreated: (doc: OrderDocument) => void
  onClose: () => void
  onRecordInlinePayment?: (amountPaid: number, paymentMethod: string, notes: string) => Promise<void>
  onDocumentUpdated?: (doc: OrderDocument) => void
}) {
  type InlineMethod = 'EFT' | 'Cash' | 'Card'
  const cfg = TAB_CFG[docType === 'quote' ? 'quotes' : docType === 'salesorder' ? 'salesorders' : 'invoices']
  const isQuote = docType === 'quote'
  // Stock Adjustment pop-up opened from a line (packing). pickedQty = this line's units
  // that are NOT yet off the book (document has not deducted), added back to a shelf
  // count taken after picking. A deducted SO/INV already took them off — nothing to add.
  const [adjustLine, setAdjustLine] = useState<{ sku: string; pickedQty?: number } | null>(null)
  const docDeducted = !!(editDoc as any)?.stockDeducted

  const [form, setForm] = useState({
    docNumber: editDoc?.docNumber || '',
    date: editDoc?.date || new Date().toISOString().slice(0, 10),
    clientName: editDoc?.clientName || prefilledClient?.name || '',
    clientEmail: editDoc?.clientEmail || prefilledClient?.email || '',
    clientPhone: editDoc?.clientPhone || prefilledClient?.phone || '',
    clientAddress: editDoc?.clientAddress || prefilledClient?.address || '',
    notes: editDoc?.notes || '',
    terms: editDoc?.terms || template[cfg.termsKey] as string,
    status: (editDoc?.status || 'draft') as 'draft' | 'sent' | 'accepted' | 'rejected' | 'complete',
    // Rule 44 — payment method/amounts are NOT captured on this form. They are owned by
    // Record Payment only. Keeping them here made every "Update Invoice" write back the
    // stale value the modal opened with, wiping a method recorded while the modal was open.
  })
  // The status the modal opened with. A doc that is already Paid or Archived holds a status
  // this form's Status list cannot show, so the select renders blank — writing an untouched
  // Status back would silently downgrade it. An untouched Status is therefore never written.
  const openedStatus = useRef(editDoc?.status)
  const [lineItems, setLineItems] = useState<LineItem[]>(
    editDoc?.lineItems?.length ? editDoc.lineItems : prefilledItems?.length ? prefilledItems : [newLine()]
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // preOrderPrice here is Estimate Retail Price from Worksheet, NOT the floating
  // Pre-Order Dashboard estimate. An invoice is a real sale, so it prices off the
  // settled figure a Worksheet produced, which does not move under it.
  const [modalProducts, setModalProducts] = useState<Array<{ id: string; sku: string; title: string; price: number; costPerItem: number; preOrderPrice: number; quantity: number }>>([])
  const [enforceStockLimit, setEnforceStockLimit] = useState(false)
  const [priceMode, setPriceMode] = useState<'retail' | 'cost' | 'preorder'>('retail')
  // Hide Profits — hides cost badges + profit figures on every invoice until switched off.
  // Remembered per browser so it sticks across invoices and reloads.
  const [hideProfits, setHideProfits] = useState(false)
  useEffect(() => {
    try { setHideProfits(localStorage.getItem('orders-hide-profits') === '1') } catch {}
  }, [])
  const toggleHideProfits = () => {
    setHideProfits((v) => {
      const next = !v
      try { localStorage.setItem('orders-hide-profits', next ? '1' : '0') } catch {}
      return next
    })
  }
  const [fullScreen, setFullScreen] = useState(false)

  // Inline payment recording
  const [localPayments, setLocalPayments] = useState<any[]>((editDoc as any)?.payments || [])
  const [inlineMethod, setInlineMethod] = useState<InlineMethod>('EFT')
  const [inlineAmt, setInlineAmt] = useState('')
  const [inlineNotes, setInlineNotes] = useState('')
  const [inlineSaving, setInlineSaving] = useState(false)

  const handleInlineRecord = async () => {
    const amount = parseFloat(inlineAmt)
    if (!amount || amount <= 0 || !onRecordInlinePayment) return
    setInlineSaving(true)
    const entry = { date: new Date().toISOString(), amountPaid: amount, creditApplied: 0, paymentMethod: inlineMethod, notes: inlineNotes }
    setLocalPayments(prev => [...prev, entry])
    setInlineAmt('')
    setInlineNotes('')
    try {
      await onRecordInlinePayment(amount, inlineMethod, inlineNotes)
    } catch {
      setLocalPayments(prev => prev.slice(0, -1))
    }
    setInlineSaving(false)
  }

  const handleRemovePayment = async (index: number, p: any) => {
    if (!editDoc || !(editDoc as any).id) return
    const newPayments = localPayments.filter((_, i) => i !== index)
    const newAmountPaid = Math.max(0, ((editDoc as any).amountPaid || 0) - (p.amountPaid || 0))
    const newCreditApplied = Math.max(0, ((editDoc as any).creditApplied || 0) - (p.creditApplied || 0))
    const sub = (editDoc.lineItems || []).reduce((s: number, li: any) => s + lineAmt(li), 0)
    const disc = sub * ((editDoc as any).discountPct || 0) / 100
    const invTotal = sub - disc + ((editDoc as any).shippingCost || 0)
    const depositPaid = depositAsSettled(editDoc as any)
    const newOverpaymentCredit = Math.max(0, newAmountPaid + newCreditApplied - Math.max(0, invTotal - depositPaid))
    const nowUnpaid = newAmountPaid + newCreditApplied + depositPaid < invTotal - 0.005
    const patchBody: Record<string, any> = { payments: newPayments, amountPaid: newAmountPaid, creditApplied: newCreditApplied, overpaymentCredit: newOverpaymentCredit }
    if ((editDoc as any).status === 'paid' && nowUnpaid) patchBody.status = 'accepted'
    const patchRes = await fetch(`/api/admin/orders/documents/${(editDoc as any).id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patchBody),
    })
    if (!patchRes.ok) return
    const updated = await patchRes.json()
    setLocalPayments(newPayments)
    // Reverse credit effects in blob
    const prevOverpayment = (editDoc as any).overpaymentCredit || 0
    const overpayRemoved = Math.max(0, prevOverpayment - newOverpaymentCredit)
    const creditRestored = Math.max(0, p.creditApplied || 0)
    if (overpayRemoved > 0.005 || creditRestored > 0.005) {
      fetch('/api/admin/customer-credits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'record_payment', clientName: (editDoc as any).clientName, invoiceNumber: (editDoc as any).docNumber, amountPaid: 0, creditApplied: overpayRemoved, overpayment: creditRestored }),
      }).catch(() => {})
    }
    onDocumentUpdated?.(updated)
  }

  useEffect(() => {
    fetch('/api/admin/site-rules')
      .then((r) => r.ok ? r.json() : [])
      .then((rules: any[]) => {
        const stockRule = rules.find((r) => r.id === 'enforce_stock_limit')
        setEnforceStockLimit(stockRule?.active === true)
        const priceRule = rules.find((r) => r.id === 'invoice_price_type')
        if (priceRule?.active && priceRule.value) {
          setPriceMode(priceRule.value as 'retail' | 'cost' | 'preorder')
        }
      })
      .catch(() => {})
  }, [])

  const changePriceMode = (mode: 'retail' | 'cost' | 'preorder') => {
    setPriceMode(mode)
    setLineItems((prev) => prev.map((li) => {
      if (mode === 'retail' && li._retailPrice) return { ...li, unitPrice: li._retailPrice }
      if (mode === 'cost' && li._costPrice) return { ...li, unitPrice: li._costPrice }
      if (mode === 'preorder') return { ...li, unitPrice: li._preOrderPrice && li._preOrderPrice > 0 ? li._preOrderPrice : (li._retailPrice || li.unitPrice) }
      return li
    }))
  }

  useEffect(() => {
    fetch('/api/admin/products')
      .then((r) => r.ok ? r.json() : [])
      .then((data: any[]) => setModalProducts(
        data.filter((p) => p.sku || p.title).map((p) => ({ id: p.id, sku: p.sku || '', title: p.title || '', price: Number(p.price) || 0, costPerItem: Number(p.cost_per_item ?? p.costPerItem) || 0, preOrderPrice: Number(p.worksheet_est_retail ?? p.worksheetEstRetail) || 0, quantity: Number(p.quantity) || 0, isPreOrder: Boolean(p.is_pre_order ?? p.isPreOrder) }))
      ))
      .catch(() => {})
  }, [])

  useEffect(() => {
    fetch('/api/admin/shipping-network')
      .then((r) => r.ok ? r.json() : [])
      .then((data: any[]) => setNetworkCouriers(data.filter((c) => c.isActive !== false).map((c) => ({ id: c.id, name: c.name }))))
      .catch(() => {})
  }, [])

  // Enrich existing line items with stock/price data once products load
  // (needed for edit mode — _stockQty is only set on fresh product selection otherwise)
  useEffect(() => {
    if (modalProducts.length === 0) return
    setLineItems((prev) => prev.map((li) => {
      // Line's own sku, else "SKU – title" via the shared reader (src/lib/line-sku.ts): never
      // splits on a hyphen inside the SKU (SC-5068, RS-XXX) and ignores quote marks.
      const sku = lineSku(li)
      if (!sku) return li
      const prod = modalProducts.find((p) => sameSku(p.sku, sku))
      if (!prod) return li
      // These three are REFERENCE prices behind the chips, not money: unitPrice is
      // what the client is actually charged and is never touched here. They used to
      // be written once and then kept forever, so a line opened before a SKU had a
      // Worksheet estimate showed no Pre Order chip for the life of the document.
      // Always re-read them from the product instead.
      return {
        ...li,
        _stockQty: prod.quantity,
        _retailPrice: prod.price || li._retailPrice,
        _costPrice: prod.costPerItem || li._costPrice,
        _preOrderPrice: prod.preOrderPrice > 0 ? prod.preOrderPrice : undefined,
      }
    }))
  }, [modalProducts])

  useEffect(() => {
    fetch('/api/admin/bank-accounts')
      .then(r => r.ok ? r.json() : [])
      .then((accounts: BankAccount[]) => {
        setBankAccounts(accounts)
        // Auto-select the R66Slot default bank account for new documents
        if (!selectedBankAccountId && accounts.length > 0) {
          const preferred = accounts.find(a =>
            a.companyName?.toLowerCase().includes('slot') ||
            a.accountName?.toLowerCase().includes('slot') ||
            a.companyName?.toLowerCase().includes('r66')
          ) || accounts[0]
          setSelectedBankAccountId(preferred.id)
        }
      })
      .catch(() => {})
  }, [])

  // Seed credit state when editing an existing invoice that already has creditApplied
  useEffect(() => {
    if (!editDoc || isQuote) return
    const existingCredit = (editDoc as any).creditApplied || 0
    const clientKey = (editDoc as any).clientName?.trim()?.toLowerCase()?.replace(/\s+/g, '_')
    if (!clientKey) return
    fetch(`/api/admin/customer-credits/${clientKey}`)
      .then(r => r.ok ? r.json() : { balance: 0 })
      .then(data => {
        const balance = data.balance ?? 0
        setAvailableCredit(balance + existingCredit)
        if (existingCredit > 0) {
          setUseCredit(true)
          setCreditInput(String(existingCredit))
        }
      })
      .catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Auto-generate next quote number (QR660001 format) for new quotes only
  useEffect(() => {
    if (editDoc || docType !== 'quote') return
    fetch('/api/admin/orders/renumber-quotes')
      .then((r) => r.ok ? r.json() : null)
      .then((data) => { if (data?.next) setForm((f) => ({ ...f, docNumber: data.next })) })
      .catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Auto-generate next invoice number (INV000001 format) for new invoices only
  useEffect(() => {
    if (editDoc || docType !== 'invoice') return
    fetch('/api/admin/orders/documents?type=invoice')
      .then((r) => r.ok ? r.json() : [])
      .then((docs: any[]) => {
        const nums = docs
          .map((d: any) => { const m = /^INV(\d+)$/.exec(d.docNumber || ''); return m ? parseInt(m[1], 10) : 0 })
          .filter((n) => n > 0)
        const next = Math.max(25, ...(nums.length ? nums : [0])) + 1
        setForm((f) => ({ ...f, docNumber: `INV${String(next).padStart(4, '0')}` }))
      })
      .catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Auto-generate next SO number (SO001 format) for new sales orders only
  useEffect(() => {
    if (editDoc || docType !== 'salesorder') return
    fetch('/api/admin/orders/documents?type=salesorder')
      .then((r) => r.ok ? r.json() : [])
      .then((docs: any[]) => {
        const nums = docs
          .map((d: any) => { const m = /^SO(\d+)$/.exec(d.docNumber || ''); return m ? parseInt(m[1], 10) : 0 })
          .filter((n) => n > 0)
        const next = (nums.length ? Math.max(...nums) : 0) + 1
        setForm((f) => ({ ...f, docNumber: `SO${String(next).padStart(3, '0')}` }))
      })
      .catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const setField = (k: string, v: string | number) => setForm((f) => ({ ...f, [k]: v }))

  const fetchClientCredit = (name: string) => {
    if (!name.trim() || isQuote) return
    const key = name.trim().toLowerCase().replace(/\s+/g, '_')
    fetch(`/api/admin/customer-credits/${key}`)
      .then(r => r.ok ? r.json() : { balance: 0 })
      .then(data => setAvailableCredit(data.balance ?? 0))
      .catch(() => {})
  }
  const addLine = () => setLineItems((p) => [...p, newLine()])
  const removeLine = (id: string) => setLineItems((p) => p.filter((l) => l.id !== id))
  const updateLine = (id: string, k: keyof LineItem, v: string | number | boolean) =>
    setLineItems((p) => p.map((l) => (l.id === id ? { ...l, [k]: v } : l)))

  const [discountPct, setDiscountPct] = useState<number>((editDoc as any)?.depositMode ? ((editDoc as any)?.depositPct || 0) : ((editDoc as any)?.discountPct || 0))
  const [shippingCost, setShippingCost] = useState<number>((editDoc as any)?.shippingCost || 0)
  const [shippingMethod, setShippingMethod] = useState<string>((editDoc as any)?.shippingMethod || '')
  const [clientShippingPref, setClientShippingPref] = useState<string>('')
  const [networkCouriers, setNetworkCouriers] = useState<{ id: string; name: string }[]>([])
  const [trackingNumber, setTrackingNumber] = useState<string>((editDoc as any)?.trackingNumber || '')
  const [depositPaid, setDepositPaid] = useState<number>((editDoc as any)?.depositPaid || 0)
  const [nonDepositPct] = useState<number>(
    isQuote && !(editDoc as any)?.depositMode && (editDoc as any)?.depositPct > 0
      ? ((editDoc as any)?.depositPct as number) : 0
  )
  const nonDepositPctRef = useRef(nonDepositPct)
  useEffect(() => { nonDepositPctRef.current = nonDepositPct }, [nonDepositPct])
  const [depositMode, setDepositMode] = useState<boolean>((editDoc as any)?.depositMode || !!(editDoc as any)?.preOrderDeposit || false)
  const [preOrderDeposit, setPreOrderDeposit] = useState<boolean>((editDoc as any)?.preOrderDeposit || false)
  const [consignment, setConsignment] = useState<boolean>((editDoc as any)?.consignment === true)
  // ── Add to Supplier Order (Quotes only) ──────────────────────────────────
  // Ticking this pushes every line on the quote to /admin/suppliers as backorder lines,
  // either onto an existing supplier order (shared supplierOrderRef) or a brand new one.
  const [addToSupplierOrder, setAddToSupplierOrder] = useState<boolean>(!!(editDoc as any)?.supplierOrderSent)
  const [soSent, setSoSent] = useState<boolean>(!!(editDoc as any)?.supplierOrderSent)
  const [soSuppliers, setSoSuppliers] = useState<{ id: string; name: string }[]>([])
  const [soOpenOrders, setSoOpenOrders] = useState<{ ref: string; name: string; supplierName: string; lines: number }[]>([])
  const [soSupplierId, setSoSupplierId] = useState<string>('')
  const [soTargetRef, setSoTargetRef] = useState<string>('new')
  const [soNewName, setSoNewName] = useState<string>('')
  const [soLoading, setSoLoading] = useState(false)
  const [soLoadError, setSoLoadError] = useState('')
  const [soReloadKey, setSoReloadKey] = useState(0)
  const soSupplierName = soSuppliers.find((s) => s.id === soSupplierId)?.name || ''
  const soExistingForSupplier = soOpenOrders.filter((o) => o.supplierName === soSupplierName)

  // Load suppliers + the currently open supplier orders the first time the tick box is used
  useEffect(() => {
    if (!isQuote || !addToSupplierOrder || soSuppliers.length > 0) return
    // Suppliers live in two stores: the Supplier Network cards and the Supplier Contacts book.
    // Contacts is the populated master list, so both are merged and de-duped by name.
    // Never swallow a failure here — an empty dropdown with no explanation reads as
    // "I am not allowed to pick a supplier", which is not what an auth or network
    // failure actually means.
    const loadList = async (url: string): Promise<any[]> => {
      const r = await fetch(url, { credentials: 'same-origin' })
      if (r.status === 401 || r.status === 403) throw new Error('Your session no longer has access to the supplier list — sign out and back in.')
      if (!r.ok) throw new Error(`${url} returned ${r.status}`)
      const data = await r.json().catch(() => null)
      if (!Array.isArray(data)) throw new Error(`${url} did not return a supplier list`)
      return data
    }
    setSoLoading(true)
    setSoLoadError('')
    // allSettled, not all — Supplier Network is often empty or unreachable, and that
    // must never take the populated Supplier Contacts list down with it.
    Promise.allSettled([loadList('/api/admin/supplier-contacts'), loadList('/api/admin/supplier-network')])
      .then((settled) => {
        const rows = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
        const byName = new Map<string, { id: string; name: string }>()
        for (const s of rows) {
          const name = (s?.name || '').trim()
          if (!name || s.isActive === false) continue
          const key = name.toLowerCase()
          if (!byName.has(key)) byName.set(key, { id: s.id, name })
        }
        const merged = Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name))
        setSoSuppliers(merged)
        if (merged.length > 0) return
        // Nothing to pick from — say why rather than showing an empty dropdown.
        const failure = settled.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
        setSoLoadError(
          failure?.reason?.message ||
            'No suppliers found. Add one under Suppliers or Supplier Network first.'
        )
      })
      .finally(() => setSoLoading(false))
    fetch('/api/admin/supplier-orders')
      .then((r) => r.ok ? r.json() : [])
      .then((sol: any[]) => {
        const open = new Map<string, { ref: string; name: string; supplierName: string; lines: number }>()
        sol.filter((l) => l.status === 'active' && l.supplierOrderRef && l.supplierName).forEach((l) => {
          const existing = open.get(l.supplierOrderRef)
          if (existing) existing.lines += 1
          else open.set(l.supplierOrderRef, { ref: l.supplierOrderRef, name: l.supplierOrderName || l.supplierName, supplierName: l.supplierName, lines: 1 })
        })
        setSoOpenOrders(Array.from(open.values()))
      })
      .catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addToSupplierOrder, soReloadKey])

  // Reset the target order and seed a default name whenever the supplier changes
  useEffect(() => {
    if (!soSupplierName) return
    setSoTargetRef('new')
    setSoNewName(`${soSupplierName} – ${new Date().toLocaleDateString('en-ZA')}`)
  }, [soSupplierName])
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([])
  const [selectedBankAccountId, setSelectedBankAccountId] = useState<string>((editDoc as any)?.bankAccountId || '')
  const [showBankManager, setShowBankManager] = useState(false)
  const [newBank, setNewBank] = useState({ bankName: '', accountName: '', accountNumber: '', branchCode: '', address: '' })
  const [savingBank, setSavingBank] = useState(false)
  const [availableCredit, setAvailableCredit] = useState(0)
  const [useCredit, setUseCredit] = useState(false)
  const [creditInput, setCreditInput] = useState('')
  const subtotal = lineItems.reduce((s, l) => s + lineAmt(l), 0)
  const discountAmt = depositMode ? 0 : subtotal * discountPct / 100
  const total = subtotal - discountAmt + shippingCost
  // Profit per line after discount: line total (after its Disc %) less its share of the
  // Order Disc %, minus qty × landed cost. Same basis as Accounting → Profit — a cost under
  // SUSPECT_COST_RATIO (15%) of the price is unreliable and excluded, never guessed.
  // Editor only — never on emailed or downloaded invoices.
  const orderDiscRate = subtotal > 0 ? discountAmt / subtotal : 0
  const lineProfitInfo = (li: LineItem): { profit: number } | 'none' | 'suspect' | null => {
    if (li._service || !(li.description || '').trim()) return null
    if (!li._costPrice) return 'none'
    if (li.unitPrice > 0 && li._costPrice / li.unitPrice < 0.15) return 'suspect'
    return { profit: lineAmt(li) * (1 - orderDiscRate) - li.qty * li._costPrice }
  }
  const profitInfos = lineItems.map(lineProfitInfo)
  const totalProfit = profitInfos.reduce<number>((s, p) => s + (p && typeof p === 'object' ? p.profit : 0), 0)
  const costedRevenue = lineItems.reduce((s, l, i) => { const p = profitInfos[i]; return s + (p && typeof p === 'object' ? lineAmt(l) * (1 - orderDiscRate) : 0) }, 0)
  const totalMargin = costedRevenue > 0 ? (totalProfit / costedRevenue) * 100 : 0
  const excludedCount = profitInfos.filter((p) => p === 'none' || p === 'suspect').length
  // Auto-adjust fixed deposit when items change (quotes only)
  useEffect(() => {
    if (isQuote && !depositMode && nonDepositPctRef.current > 0 && total > 0) {
      setDepositPaid(Math.round(total * nonDepositPctRef.current / 100 * 100) / 100)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total])
  const depositAmount = depositMode ? Math.round(total * discountPct / 100 * 100) / 100 : depositPaid
  const creditAppliedAmt = (isQuote ? false : useCredit)
    ? Math.min(availableCredit, parseFloat(creditInput) || availableCredit)
    : 0
  const balanceDue = total - depositAmount - creditAppliedAmt

  const handleSave = async () => {
    if (!form.clientName.trim()) { setError('Client name is required'); return }
    if (!form.docNumber.trim()) { setError('Document number is required'); return }
    const sendingToSO = isQuote && addToSupplierOrder && !soSent
    if (sendingToSO && !soSupplierName) { setError('Select a supplier for the supplier order'); return }
    if (sendingToSO && lineItems.length === 0) { setError('Add at least one line item before sending to a supplier order'); return }
    setSaving(true)
    setError('')
    try {
      // A Card/Cash amount typed into Record Payment but never "+ Record"-ed is still a
      // payment — log it before saving rather than lose it silently.
      if (editDoc && onRecordInlinePayment && parseFloat(inlineAmt) > 0) await handleInlineRecord()
      // Resolve the target supplier order up-front so its ref can be stamped on the document
      const targetSO = sendingToSO
        ? (soTargetRef === 'new'
            ? { ref: `so_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, name: soNewName.trim() || `${soSupplierName} – ${new Date().toLocaleDateString('en-ZA')}` }
            : { ref: soTargetRef, name: soExistingForSupplier.find((o) => o.ref === soTargetRef)?.name || soSupplierName })
        : null
      const toSendBO = isQuote ? lineItems.filter(li => li._backorder && !li._backorderSent) : []
      const savedLineItems = isQuote
        ? lineItems.map(li => (li._backorder && !li._backorderSent) ? { ...li, _backorderSent: true } : li)
        : lineItems
      const url = editDoc
        ? `/api/admin/orders/documents/${editDoc.id}`
        : '/api/admin/orders/documents'
      const method = editDoc ? 'PATCH' : 'POST'
      const { status: formStatus, ...formFields } = form
      const statusField = !editDoc || formStatus !== openedStatus.current ? { status: formStatus } : {}
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...formFields, ...statusField, type: docType, lineItems: savedLineItems, discountPct: depositMode ? 0 : discountPct, depositMode, depositPct: depositMode ? discountPct : nonDepositPct, depositPaid: depositAmount, bankAccountId: selectedBankAccountId, shippingCost, shippingMethod, trackingNumber, creditApplied: creditAppliedAmt, preOrderDeposit, ...(docType === 'salesorder' ? { consignment } : {}), ...(targetSO ? { supplierOrderSent: true, supplierOrderRef: targetSO.ref, supplierOrderName: targetSO.name, supplierOrderSupplier: soSupplierName } : {}) }),
      })
      if (res.ok) {
        const savedDoc = await res.json()
        // Push every quote line onto the chosen supplier order. Uses cost price where the line
        // carries one — supplier orders are purchasing documents, not retail.
        if (targetSO) {
          // One call, one write — every line lands on the chosen supplier order together.
          const soRes = await fetch('/api/admin/supplier-orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              supplierId: soSupplierId,
              supplierName: soSupplierName,
              supplierOrderRef: targetSO.ref,
              supplierOrderName: targetSO.name,
              clientName: form.clientName,
              clientEmail: form.clientEmail,
              clientPhone: form.clientPhone,
              quoteNumber: form.docNumber,
              source: 'quote-supplier-order',
              // Priced server-side at the supplier's wholesale, in the supplier's
              // currency — never the quote's Rand cost/selling price.
              priceFrom: 'wholesale',
              lines: lineItems.map(li => {
                const { sku } = splitSkuTitle(li.description || '')
                return {
                  sku: sku || '',
                  description: li.description,
                  qty: li.qty,
                }
              }),
            }),
          }).catch(() => null)
          if (!soRes || !soRes.ok) {
            // Roll the marker back so the quote can be re-sent once the failure is resolved
            fetch(`/api/admin/orders/documents/${savedDoc.id}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ supplierOrderSent: false }),
            }).catch(() => {})
            setError('Document saved, but sending to the supplier order failed — try again')
            return
          }
          setSoSent(true)
        }
        if (toSendBO.length > 0) {
          Promise.allSettled(toSendBO.map(li => {
            const { sku } = splitSkuTitle(li.description || '')
            return fetch('/api/admin/backorders', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clientName: form.clientName, clientEmail: form.clientEmail, clientPhone: form.clientPhone, sku: sku || '', description: li.description, qty: li.qty, price: li.unitPrice, source: 'quote' }),
            })
          }))
        }
        // Record credit delta in the credit store (delta vs. what was previously applied)
        const prevCredit = editDoc ? ((editDoc as any).creditApplied || 0) : 0
        const creditDelta = creditAppliedAmt - prevCredit
        if (creditDelta !== 0) {
          fetch('/api/admin/customer-credits', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'record_payment', clientName: form.clientName, invoiceNumber: savedDoc.docNumber, amountPaid: 0, creditApplied: creditDelta > 0 ? creditDelta : 0, overpayment: creditDelta < 0 ? -creditDelta : 0 }),
          }).catch(() => {})
        }
        onCreated(savedDoc)
        onClose()
      } else {
        const body = await res.json().catch(() => null)
        setError(body?.error ? `Error: ${body.error}` : `Failed to save (${res.status}) — please try again`)
      }
    } catch { setError('Network error — please try again') }
    finally { setSaving(false) }
  }

  return (<>
    <div className={`fixed inset-0 z-50 flex items-center justify-center bg-black/40 ${fullScreen ? '' : 'p-4'} ${adjustLine ? 'pl-[480px]' : ''}`}>
      {/* Default size matches the Costing Calculator modal (max-w-4xl / max-h-90vh) */}
      <div className={`bg-white flex flex-col relative ${fullScreen ? 'w-full h-full' : 'rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh]'}`}>
        <div className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0">
          <h2 className="text-lg font-bold">
            {editDoc
              ? `Edit ${preOrderDeposit && docType === 'quote' ? 'Pre Order Deposit' : cfg.singularLabel}`
              : `Create ${preOrderDeposit && docType === 'quote' ? 'Pre Order Deposit' : cfg.singularLabel}`}
          </h2>
          <div className="flex items-center gap-2">
            <button onClick={() => setFullScreen(f => !f)} className="text-gray-400 hover:text-gray-600 transition-colors" title={fullScreen ? 'Restore' : 'Full screen'}>
              {fullScreen
                ? <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5M15 15l5.25 5.25" /></svg>
                : <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" /></svg>
              }
            </button>
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
          </div>
        </div>
        <div className="overflow-y-auto flex-1 p-6 space-y-5">
          {prefilledClient && (
            <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 text-blue-700 px-4 py-2.5 rounded-lg text-sm">
              <svg className="w-4 h-4 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" /></svg>
              <span>Compiled from <strong>{prefilledItems?.length} back order{prefilledItems?.length !== 1 ? 's' : ''}</strong> for <strong>{prefilledClient.name}</strong> — review and add a document number to save.</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-semibold text-gray-500 mb-1 block">{preOrderDeposit && docType === 'quote' ? 'Pre Order Deposit' : cfg.singularLabel} Number *</label>
              {docType === 'quote' ? (
                <div className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-gray-50 text-gray-700 font-mono select-none">
                  {form.docNumber || 'Auto-generating…'}
                </div>
              ) : (
                <input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" placeholder={`e.g. ${cfg.prefix}-001`} value={form.docNumber} onChange={(e) => setField('docNumber', e.target.value)} />
              )}
            </div>
            <div>
              <label className="text-xs font-semibold text-gray-500 mb-1 block">Date</label>
              <input type="date" className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.date} onChange={(e) => setField('date', e.target.value)} />
            </div>
          </div>

          {docType === 'quote' && (
            <label className={`flex items-center gap-3 cursor-pointer select-none px-4 py-3 rounded-xl border-2 transition-colors ${preOrderDeposit ? 'border-amber-400 bg-amber-50' : 'border-gray-200 hover:border-amber-300'}`}>
              <input
                type="checkbox"
                checked={preOrderDeposit}
                onChange={(e) => {
                  setPreOrderDeposit(e.target.checked)
                  setDepositMode(e.target.checked)
                }}
                className="w-4 h-4 rounded accent-amber-600"
              />
              <div>
                <span className="text-sm font-semibold text-amber-700">Pre Order Deposit</span>
                <span className="text-xs text-gray-500 ml-2">Renames this Quote to &quot;Pre Order Deposit&quot; and switches Discount → Deposit %</span>
              </div>
            </label>
          )}

          {/* Rule 69 — Consignment stock, Sales Orders only. Ticked SOs show on the client's
              Consignment Checklist (Account → Consignment Checklist), where they tick off what they sold. */}
          {docType === 'salesorder' && (
            <label className={`flex items-center gap-3 cursor-pointer select-none px-4 py-3 rounded-xl border-2 transition-colors ${consignment ? 'border-teal-400 bg-teal-50' : 'border-gray-200 hover:border-teal-300'}`}>
              <input
                type="checkbox"
                checked={consignment}
                onChange={(e) => setConsignment(e.target.checked)}
                className="w-4 h-4 rounded accent-teal-600"
              />
              <div>
                <span className="text-sm font-semibold text-teal-700">Consignment stock</span>
                <span className="text-xs text-gray-500 ml-2">Shows this Sales Order on the client&apos;s Consignment Checklist so they can tick off what they sold</span>
              </div>
            </label>
          )}

          {/* Add to Supplier Order — Quotes only. Sends every line to /admin/suppliers. */}
          {docType === 'quote' && (
            <div className={`rounded-xl border-2 transition-colors ${addToSupplierOrder ? 'border-indigo-400 bg-indigo-50' : 'border-gray-200 hover:border-indigo-300'}`}>
              <label className="flex items-center gap-3 cursor-pointer select-none px-4 py-3">
                <input
                  type="checkbox"
                  checked={addToSupplierOrder}
                  disabled={soSent}
                  onChange={(e) => setAddToSupplierOrder(e.target.checked)}
                  className={`w-4 h-4 rounded accent-indigo-600 ${soSent ? 'cursor-not-allowed opacity-70' : ''}`}
                />
                <div>
                  <span className="text-sm font-semibold text-indigo-700">Add to Supplier Order</span>
                  {soSent
                    ? <span className="text-xs text-green-600 font-semibold ml-2">✓ Sent to Supplier Orders</span>
                    : <span className="text-xs text-gray-500 ml-2">Sends every line on this Quote to Supplier Orders on save</span>}
                </div>
              </label>

              {addToSupplierOrder && !soSent && (
                <div className="px-4 pb-4 space-y-3 border-t border-indigo-200 pt-3">
                  <div>
                    <label className="text-xs font-semibold text-gray-500 mb-1 block">Supplier *</label>
                    <select
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-200"
                      value={soSupplierId}
                      onChange={(e) => setSoSupplierId(e.target.value)}
                      disabled={soLoading}
                    >
                      <option value="">{soLoading ? 'Loading suppliers…' : '— Select supplier —'}</option>
                      {soSuppliers.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                    {soLoadError && (
                      <div className="flex items-center gap-2 mt-1.5 text-xs text-red-600">
                        <span>{soLoadError}</span>
                        <button
                          type="button"
                          onClick={() => { setSoSuppliers([]); setSoReloadKey((k) => k + 1) }}
                          className="underline font-semibold hover:text-red-800"
                        >
                          Retry
                        </button>
                      </div>
                    )}
                  </div>

                  {soSupplierName && (
                    <div className="space-y-2">
                      <label className={`flex items-center gap-3 cursor-pointer select-none px-3 py-2 rounded-lg border ${soTargetRef === 'new' ? 'border-indigo-400 bg-white' : 'border-gray-200'}`}>
                        <input
                          type="radio"
                          name="so-target"
                          checked={soTargetRef === 'new'}
                          onChange={() => setSoTargetRef('new')}
                          className="w-4 h-4 accent-indigo-600"
                        />
                        <span className="text-sm font-medium text-gray-700">Create New Supplier Order</span>
                      </label>
                      {soTargetRef === 'new' && (
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200"
                          placeholder="Supplier order name"
                          value={soNewName}
                          onChange={(e) => setSoNewName(e.target.value)}
                        />
                      )}

                      <label className={`flex items-center gap-3 select-none px-3 py-2 rounded-lg border ${soTargetRef !== 'new' ? 'border-indigo-400 bg-white' : 'border-gray-200'} ${soExistingForSupplier.length === 0 ? 'opacity-50' : 'cursor-pointer'}`}>
                        <input
                          type="radio"
                          name="so-target"
                          disabled={soExistingForSupplier.length === 0}
                          checked={soTargetRef !== 'new'}
                          onChange={() => setSoTargetRef(soExistingForSupplier[0]?.ref || 'new')}
                          className="w-4 h-4 accent-indigo-600"
                        />
                        <span className="text-sm font-medium text-gray-700">
                          Add to Existing Supplier Order
                          {soExistingForSupplier.length === 0 && <span className="text-xs text-gray-400 ml-2">none open for {soSupplierName}</span>}
                        </span>
                      </label>
                      {soTargetRef !== 'new' && soExistingForSupplier.length > 0 && (
                        <select
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-200"
                          value={soTargetRef}
                          onChange={(e) => setSoTargetRef(e.target.value)}
                        >
                          {soExistingForSupplier.map((o) => (
                            <option key={o.ref} value={o.ref}>{o.name} · {o.lines} line{o.lines !== 1 ? 's' : ''}</option>
                          ))}
                        </select>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <section>
            <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">Client Details</h3>
            {clients.length > 0 && (
              <div className="mb-3">
                <ClientAutofill
                  clients={clients}
                  onSelect={(c) => {
                    const name = `${c.firstName} ${c.lastName}`.trim()
                    setField('clientName', name)
                    setField('clientEmail', c.email)
                    setField('clientPhone', c.phone)
                    setField('clientAddress', c.companyAddress || '')
                    // The customer's own shipping choice (Rule 54) - prefill it,
                    // but never overwrite a method already chosen on this doc
                    const pref = shippingLabel(c.preferredShipping, c.courierGuyBranch)
                    setClientShippingPref(pref)
                    if (pref && !shippingMethod) setShippingMethod(pref)
                    fetchClientCredit(name)
                  }}
                />
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div><label className="text-xs text-gray-500 mb-1 block">Name *</label><input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.clientName} onChange={(e) => setField('clientName', e.target.value)} /></div>
              <div><label className="text-xs text-gray-500 mb-1 block">Email</label><input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.clientEmail} onChange={(e) => setField('clientEmail', e.target.value)} /></div>
              <div><label className="text-xs text-gray-500 mb-1 block">Phone</label><input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.clientPhone} onChange={(e) => setField('clientPhone', e.target.value)} /></div>
              <div><label className="text-xs text-gray-500 mb-1 block">Address</label><input className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.clientAddress} onChange={(e) => setField('clientAddress', e.target.value)} /></div>
            </div>
          </section>

          <section>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Line Items</h3>
              <div className="flex items-center gap-3">
                {/* Price mode selector */}
                <div className="flex items-center bg-gray-100 rounded-lg p-0.5 gap-0.5">
                  {([
                    { key: 'retail', label: 'Retail' },
                    { key: 'cost', label: 'Cost' },
                    { key: 'preorder', label: 'Pre Order' },
                  ] as const).map(({ key, label }) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => changePriceMode(key)}
                      className={`px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                        priceMode === key
                          ? 'bg-white text-indigo-700 shadow-sm'
                          : 'text-gray-500 hover:text-gray-700'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setDepositMode(m => !m)}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-all border ${
                    depositMode
                      ? 'bg-amber-100 text-amber-700 border-amber-300'
                      : 'bg-gray-100 text-gray-500 border-transparent hover:text-gray-700'
                  }`}
                >
                  Deposit
                </button>
                <button
                  type="button"
                  onClick={toggleHideProfits}
                  title="Hide cost and profit figures on every invoice until switched off"
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors ${hideProfits ? 'bg-gray-800 text-white border-gray-800' : 'bg-white text-gray-500 border-gray-300 hover:border-gray-500'}`}
                >
                  {hideProfits ? '👁 Show Profits' : '🙈 Hide Profits'}
                </button>
                <button onClick={addLine} className="text-xs text-blue-600 hover:text-blue-800 font-semibold">+ Add Line</button>
                <button onClick={() => setLineItems(p => [...p, { ...newLine(), _service: true, _serviceType: 'setup', _serviceCost: 0, _staffMember: '', description: 'Services - Setup' }])} className="text-xs text-orange-600 hover:text-orange-800 font-semibold">⚙ Add Service</button>
              </div>
            </div>
            <div className="border rounded-xl overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 border-b text-xs text-gray-500 uppercase tracking-wider">
                    {isQuote && <th className="px-2 py-2 w-8" title="Send to Backorders">BO</th>}
                    <th className="text-left px-3 py-2 w-24">SKU</th>
                    <th className="text-left px-3 py-2">Description</th>
                    <th className="text-right px-3 py-2 w-16">Qty</th>
                    <th className="text-right px-3 py-2 w-28">Unit Price</th>
                    <th className="text-right px-3 py-2 w-16">Disc %</th>
                    <th className="text-right px-3 py-2 w-28">Total</th>
                    <th className="w-8"></th>
                  </tr>
                </thead>
                <tbody>
                  {lineItems.map((li) => {
                    const { sku: liSku } = splitSkuTitle(li.description || '')
                    const boHighlight = isQuote && (li._backorder || li._backorderSent)
                    return (
                    <tr key={li.id} className={`border-b last:border-0 ${li._service ? 'bg-orange-50' : boHighlight ? 'bg-amber-50' : 'hover:bg-gray-50'}`}>
                      {isQuote && (
                        <td className="px-2 py-2 text-center align-top pt-3">
                          {!li._service && (
                            <input
                              type="checkbox"
                              checked={!!(li._backorder || li._backorderSent)}
                              disabled={!!li._backorderSent}
                              title={li._backorderSent ? 'Sent to Backorders' : 'Queue for Backorders'}
                              onChange={(e) => updateLine(li.id, '_backorder', e.target.checked)}
                              className={`w-4 h-4 rounded ${li._backorderSent ? 'accent-green-600 cursor-not-allowed opacity-70' : 'accent-amber-500 cursor-pointer'}`}
                            />
                          )}
                          {li._backorderSent && <div className="text-[9px] text-green-600 font-semibold mt-0.5 leading-none">Sent</div>}
                        </td>
                      )}
                      {li._service ? (
                        <>
                          <td className="px-2 py-1.5 align-top pt-2">
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-semibold bg-orange-200 text-orange-800">SVC</span>
                          </td>
                          <td className="px-2 py-1.5">
                            <div className="flex flex-col gap-1">
                              <select
                                value={li._serviceType || 'setup'}
                                onChange={e => {
                                  const st = SERVICE_TYPES.find(s => s.id === e.target.value)
                                  updateLine(li.id, '_serviceType', e.target.value)
                                  updateLine(li.id, 'description', st?.label || e.target.value)
                                }}
                                className="w-full border border-orange-200 rounded px-2 py-1 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-orange-400"
                              >
                                {SERVICE_TYPES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                              </select>
                              <input
                                type="text"
                                placeholder="Staff member"
                                value={li._staffMember || ''}
                                onChange={e => updateLine(li.id, '_staffMember', e.target.value)}
                                className="w-full border border-orange-200 rounded px-2 py-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-orange-400"
                              />
                            </div>
                          </td>
                          <td className="px-2 py-1 align-top">
                            <input type="number" min={1} className="w-full px-2 py-1.5 text-sm text-right rounded border border-orange-200 focus:outline-none focus:bg-orange-50" value={li.qty} onChange={(e) => updateLine(li.id, 'qty', Math.max(1, Number(e.target.value)))} />
                          </td>
                          <td className="px-2 py-1 align-top">
                            <input type="number" min={0} step={0.01} className="w-full px-2 py-1.5 text-sm text-right rounded border border-orange-200 focus:outline-none focus:bg-orange-50" value={li.unitPrice} onChange={(e) => updateLine(li.id, 'unitPrice', Number(e.target.value))} />
                          </td>
                          <td className="px-2 py-1 align-top"><span className="text-gray-300 text-xs block text-right pt-2">—</span></td>
                          <td className="px-3 py-2 text-right text-orange-600 font-medium whitespace-nowrap align-top pt-3">{fmtPrice(lineAmt(li))}</td>
                        </>
                      ) : (
                        <>
                          <td className="px-2 py-2 font-mono text-xs text-indigo-600 whitespace-nowrap align-top pt-3">{liSku || <span className="text-gray-300">—</span>}</td>
                          <td className="px-2 py-1">
                            <SkuLineInput value={li.description} onChange={(v) => { updateLine(li.id, 'description', v); updateLine(li.id, 'sku', '') }} products={modalProducts} isQuote={isQuote} onSelectProduct={(sku, title, price, costPerItem, preOrderPrice, stockQty) => { updateLine(li.id, 'description', sku ? `${sku} – ${title}` : title); updateLine(li.id, 'sku', normalizeSku(sku)); const autoPrice = priceMode === 'cost' ? (costPerItem || price) : priceMode === 'preorder' ? (preOrderPrice > 0 ? preOrderPrice : price) : price; updateLine(li.id, 'unitPrice', autoPrice); if (preOrderPrice > 0) updateLine(li.id, '_preOrderPrice', preOrderPrice); updateLine(li.id, '_retailPrice', price); updateLine(li.id, '_costPrice', costPerItem); if (sku) updateLine(li.id, '_stockQty', stockQty) }} />
                            {(li._retailPrice || li._costPrice || li._preOrderPrice) && (
                              <div className="flex gap-1 mt-1 flex-wrap">
                                {li._retailPrice ? <button type="button" onClick={() => updateLine(li.id, 'unitPrice', li._retailPrice!)} className={`text-xs px-1.5 py-0.5 rounded font-medium border transition-colors ${li.unitPrice === li._retailPrice ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-500 border-gray-300 hover:border-indigo-400'}`}>Retail R{li._retailPrice.toFixed(2)}</button> : null}
                                {li._preOrderPrice ? <button type="button" onClick={() => updateLine(li.id, 'unitPrice', li._preOrderPrice!)} className={`text-xs px-1.5 py-0.5 rounded font-medium border transition-colors ${li.unitPrice === li._preOrderPrice ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-gray-500 border-gray-300 hover:border-amber-400'}`}>Pre Order R{li._preOrderPrice.toFixed(2)}</button> : null}
                                {li._costPrice && !hideProfits ? <button type="button" onClick={() => updateLine(li.id, 'unitPrice', li._costPrice!)} className={`text-xs px-1.5 py-0.5 rounded font-medium border transition-colors ${li.unitPrice === li._costPrice ? 'bg-gray-700 text-white border-gray-700' : 'bg-white text-gray-500 border-gray-300 hover:border-gray-500'}`}>Cost R{li._costPrice.toFixed(2)}</button> : null}
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-1">
                            <input
                              type="number"
                              min={1}
                              max={!isQuote && enforceStockLimit && li._stockQty !== undefined ? li._stockQty : undefined}
                              className={`w-full px-2 py-1.5 text-sm text-right rounded focus:outline-none focus:bg-blue-50 ${!isQuote && enforceStockLimit && li._stockQty !== undefined && li.qty >= li._stockQty ? 'text-red-600 bg-red-50' : ''}`}
                              value={li.qty}
                              onChange={(e) => {
                                const v = Number(e.target.value)
                                const max = !isQuote && enforceStockLimit && li._stockQty !== undefined ? li._stockQty : Infinity
                                updateLine(li.id, 'qty', Math.min(v, max))
                              }}
                            />
                            {li._stockQty !== undefined && (
                              <div className="flex items-center justify-end gap-1.5 mt-0.5 text-xs whitespace-nowrap">
                                <span
                                  className={li._stockQty < 0 || (!isQuote && enforceStockLimit && li.qty >= li._stockQty) ? 'text-red-500 font-medium' : 'text-gray-500'}
                                  title={!isQuote && docDeducted ? 'Stock on hand after this document' : 'Stock on hand'}
                                >
                                  In stock {li._stockQty}
                                </span>
                                {lineSku(li) && (
                                  <button
                                    type="button"
                                    onClick={() => setAdjustLine({ sku: lineSku(li)!, pickedQty: isQuote ? undefined : !docDeducted ? (Number(li.qty) || 0) : 0 })}
                                    className="text-indigo-600 hover:underline font-medium"
                                    title="Stock Adjustment"
                                  >
                                    Adjust
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-1"><input type="number" min={0} step={0.01} className="w-full px-2 py-1.5 text-sm text-right rounded focus:outline-none focus:bg-blue-50" value={li.unitPrice} onChange={(e) => updateLine(li.id, 'unitPrice', Number(e.target.value))} /></td>
                          <td className="px-2 py-1">
                            <input type="number" min={0} max={100} step={0.5} placeholder="0"
                              className={`w-full px-2 py-1.5 text-sm text-right rounded focus:outline-none focus:bg-red-50 ${(li.discountPct || 0) > 0 ? 'border border-red-300 text-red-600 font-semibold' : 'focus:border-red-300'}`}
                              value={(li.discountPct || 0) > 0 ? li.discountPct : ''}
                              onChange={(e) => updateLine(li.id, 'discountPct', Math.max(0, Math.min(100, Number(e.target.value))))}
                            />
                          </td>
                          <td className="px-3 py-2 text-right text-gray-600 whitespace-nowrap">
                            {(li.discountPct || 0) > 0 ? (
                              <span className="text-red-600 font-medium">{fmtPrice(lineAmt(li))}</span>
                            ) : fmtPrice(lineAmt(li))}
                            {!hideProfits && (() => {
                              const p = lineProfitInfo(li)
                              if (p === null) return null
                              if (p === 'none') return <div className="text-[11px] text-gray-400 mt-0.5" title="No landed cost on this product">no cost</div>
                              if (p === 'suspect') return <div className="text-[11px] text-amber-600 mt-0.5" title="Cost is under 15% of the price — unreliable, excluded from profit">cost suspect</div>
                              return (
                                <div className={`text-[11px] font-semibold mt-0.5 ${p.profit >= 0 ? 'text-emerald-600' : 'text-red-600'}`} title="Profit after discount — internal only, not on client invoices">
                                  Profit {p.profit < 0 ? '−' : ''}{fmtPrice(Math.abs(p.profit))}
                                </div>
                              )
                            })()}
                          </td>
                        </>
                      )}
                      <td className="px-2 py-2 text-center align-top pt-3">{lineItems.length > 1 && <button onClick={() => removeLine(li.id)} className="text-gray-300 hover:text-red-500 leading-none">✕</button>}</td>
                    </tr>
                  )})}
                </tbody>
                <tfoot className="text-sm">
                  <tr className="border-t bg-gray-50">
                    <td colSpan={5} className="px-3 py-2 text-right text-gray-500">Subtotal</td>
                    <td className="px-3 py-2 text-right font-medium">{fmtPrice(subtotal)}</td><td />
                  </tr>
                  {/* Rule 5 — Shipping & Discounts: only shown when rule is active */}
                  {shippingEnabled ? (<>
                    <tr className="bg-gray-50">
                      <td colSpan={4} className="px-3 py-1.5 text-right text-xs">
                        <span className={depositMode ? 'text-amber-700 font-semibold' : 'text-gray-500'}>
                          {depositMode ? 'Deposit %' : 'Order Disc %'}
                        </span>
                      </td>
                      <td className="px-2 py-1">
                        <input type="number" min={0} max={100} step={0.5}
                          className="w-full px-2 py-1 text-sm text-right rounded border border-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-300"
                          value={discountPct}
                          onChange={(e) => setDiscountPct(Math.max(0, Math.min(100, Number(e.target.value))))}
                        />
                      </td>
                      <td className="px-3 py-1.5 text-right font-medium">
                        {depositMode
                          ? (discountPct > 0 ? <span className="text-gray-400 text-xs">{fmtPrice(total)} full order</span> : '—')
                          : (discountPct > 0 ? <span className="text-red-500">-{fmtPrice(discountAmt)}</span> : '—')
                        }
                      </td>
                      <td />
                    </tr>
                    <tr className="bg-gray-50">
                      <td colSpan={3} className="px-3 py-1.5 text-right text-gray-500 text-xs">Shipping</td>
                      <td className="px-2 py-1">
                        <select
                          className="w-full px-2 py-1 text-sm rounded border border-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-300 bg-white"
                          value={shippingMethod}
                          onChange={(e) => setShippingMethod(e.target.value)}
                        >
                          <option value="">— None —</option>
                          {/* The client's own choice (Rule 54) is not a menu entry —
                              it only appears here once it is actually on this doc */}
                          {shippingMethod && !STATIC_SHIPPING_METHODS.includes(shippingMethod) && !networkCouriers.some(c => c.name === shippingMethod) && (
                            <option value={shippingMethod}>{shippingMethod}</option>
                          )}
                          <option value="Pudo Locker-to-Locker">Pudo Locker-to-Locker</option>
                          <option value="Pudo Door-to-Door">Pudo Door-to-Door</option>
                          {networkCouriers.map((c) => (
                            <option key={c.id} value={c.name}>{c.name}</option>
                          ))}
                          <option value="Collection">Collection (Self-Collect)</option>
                          <option value="Other">Other</option>
                        </select>
                      </td>
                      <td className="px-2 py-1">
                        <input type="number" min={0} step={0.01}
                          className="w-full px-2 py-1 text-sm text-right rounded border border-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-300"
                          placeholder="0.00"
                          value={shippingCost || ''}
                          onChange={(e) => setShippingCost(Math.max(0, Number(e.target.value)))}
                        />
                      </td>
                      <td className="px-3 py-1.5 text-right text-gray-700 font-medium">
                        {shippingCost > 0 ? fmtPrice(shippingCost) : '—'}
                      </td>
                      <td />
                    </tr>
                    {clientShippingPref && shippingMethod !== clientShippingPref && (
                      <tr className="bg-blue-50/60">
                        <td colSpan={2} className="px-3 py-1.5 text-right text-blue-500 text-xs">Client prefers</td>
                        <td colSpan={3} className="px-2 py-1.5">
                          <span className="text-xs font-semibold text-blue-800">🚚 {clientShippingPref}</span>
                          <button
                            type="button"
                            onClick={() => setShippingMethod(clientShippingPref)}
                            className="ml-2 text-[10px] font-semibold px-2 py-0.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700"
                          >Use</button>
                        </td>
                        <td />
                      </tr>
                    )}
                    {shippingMethod && shippingMethod !== 'Collection' && (
                      <tr className="bg-gray-50">
                        <td colSpan={2} className="px-3 py-1.5 text-right text-gray-400 text-xs">Tracking #</td>
                        <td colSpan={3} className="px-2 py-1">
                          <input
                            type="text"
                            placeholder="Enter tracking number"
                            className="w-full px-2 py-1 text-sm rounded border border-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-300"
                            value={trackingNumber}
                            onChange={(e) => setTrackingNumber(e.target.value)}
                          />
                        </td>
                        <td className="px-3 py-1.5 text-right text-xs text-gray-400">
                          {trackingNumber ? '✓' : ''}
                        </td>
                        <td />
                      </tr>
                    )}
                  </>) : (
                    <tr className="bg-amber-50">
                      <td colSpan={7} className="px-3 py-2 text-xs text-amber-700 font-medium text-center">
                        Rule 5 inactive — Shipping &amp; Discounts are disabled. Enable in Site Rules to add these fields.
                      </td>
                    </tr>
                  )}
                  {/* Rule 3 — Stock Deduction: show warning when inactive */}
                  {!stockDeductionEnabled && (docType === 'invoice' || docType === 'salesorder') && (
                    <tr className="bg-orange-50">
                      <td colSpan={7} className="px-3 py-2 text-xs text-orange-700 font-medium text-center">
                        Rule 3 inactive — Stock will NOT be deducted when this document is saved.
                      </td>
                    </tr>
                  )}
                  <tr className="border-t bg-blue-50">
                    <td colSpan={5} className="px-3 py-2.5 text-right font-bold text-blue-800">
                      {depositMode && discountPct > 0 ? `Deposit Due (${discountPct}%)` : 'Total'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-bold text-blue-800">
                      {fmtPrice(depositMode && discountPct > 0 ? depositAmount : total)}
                    </td>
                    <td />
                  </tr>
                  {/* Credit allocation — invoices only */}
                  {!isQuote && availableCredit > 0 && (
                    <tr className="bg-green-50">
                      <td colSpan={4} className="px-3 py-1.5 text-right text-xs">
                        <label className="flex items-center justify-end gap-1.5 cursor-pointer text-green-700 font-semibold">
                          <input type="checkbox" checked={useCredit} onChange={e => { setUseCredit(e.target.checked); setCreditInput('') }} className="accent-green-600 w-3.5 h-3.5" />
                          Apply Credit (R{availableCredit.toFixed(2)})
                        </label>
                      </td>
                      <td className="px-2 py-1">
                        {useCredit && (
                          <input type="number" min={0} max={availableCredit} step={0.01}
                            className="w-full px-2 py-1 text-sm text-right rounded border border-green-300 focus:outline-none focus:ring-1 focus:ring-green-400"
                            value={creditInput}
                            placeholder={availableCredit.toFixed(2)}
                            onChange={e => setCreditInput(e.target.value)}
                          />
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right text-green-600 font-medium">
                        {creditAppliedAmt > 0 ? `-${fmtPrice(creditAppliedAmt)}` : '—'}
                      </td>
                      <td />
                    </tr>
                  )}
                  {/* Rule 45(2): Deposit Paid is read-only, sourced from Record Payment. The
                      editable input this replaces let a document be marked settled with no
                      payment record, no date, no method and no ledger entry, hiding a real
                      balance due. The row only appears for documents that already carry a
                      legacy value. */}
                  {!depositMode && depositPaid > 0 && (
                    <tr className="bg-gray-50">
                      <td colSpan={4} className="px-3 py-1.5 text-right text-gray-500 text-xs">
                        Deposit Paid
                        <span className="ml-1.5 text-xs text-gray-400 font-normal">legacy — record deposits via Record Payment</span>
                      </td>
                      <td className="px-2 py-1 text-right text-sm text-gray-500 tabular-nums">{fmtPrice(depositPaid)}</td>
                      <td className="px-3 py-1.5 text-right text-green-600 font-medium">-{fmtPrice(depositPaid)}</td>
                      <td />
                    </tr>
                  )}
                  <tr className="bg-gray-50">
                    <td colSpan={4} className="px-3 py-1.5 text-right text-gray-500 text-xs">{depositMode ? 'Deposit Account' : 'Bank Details'}</td>
                    <td colSpan={2} className="px-2 py-1">
                      <div className="flex gap-1">
                        <select
                          value={selectedBankAccountId}
                          onChange={e => setSelectedBankAccountId(e.target.value)}
                          className="flex-1 px-2 py-1 text-sm rounded border border-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-300 bg-white"
                        >
                          <option value="">— Template Default —</option>
                          {bankAccounts.map(ba => (
                            <option key={ba.id} value={ba.id}>
                              {ba.companyName ? `${ba.companyName} — ` : ''}{ba.bankName} ({ba.accountNumber})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => setShowBankManager(true)}
                          className="px-2 py-1 text-xs bg-blue-50 text-blue-600 border border-blue-200 rounded hover:bg-blue-100 whitespace-nowrap font-semibold"
                        >
                          Add +
                        </button>
                      </div>
                    </td>
                    <td />
                  </tr>
                  {depositAmount > 0 && (
                    <tr className="border-t bg-orange-50">
                      <td colSpan={5} className="px-3 py-2.5 text-right font-bold text-orange-700">
                        {depositMode ? 'Balance on Delivery' : 'Balance Due'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold text-orange-700">{fmtPrice(balanceDue)}</td><td />
                    </tr>
                  )}
                  {/* Internal only — the email/PDF/print renderers never read this */}
                  {!hideProfits && costedRevenue > 0 && (
                    <tr className={`border-t ${totalProfit >= 0 ? 'bg-emerald-50' : 'bg-red-50'}`}>
                      <td colSpan={5} className={`px-3 py-2 text-right text-xs font-semibold ${totalProfit >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                        Profit after discount
                        <span className="ml-1.5 font-normal opacity-70">
                          {totalMargin.toFixed(1)}% margin
                          {excludedCount > 0 ? ` · ${excludedCount} line${excludedCount > 1 ? 's' : ''} with no/suspect cost excluded` : ''}
                          {' · '}internal — not on client invoice
                        </span>
                      </td>
                      <td className={`px-3 py-2 text-right font-bold ${totalProfit >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                        {totalProfit < 0 ? '−' : ''}{fmtPrice(Math.abs(totalProfit))}
                      </td><td />
                    </tr>
                  )}
                </tfoot>
              </table>
            </div>
          </section>

          {/* ── Inline Payment Section — show when editing any existing doc ── */}
          {editDoc && (
            <section>
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">Payments</h3>

              {localPayments.length > 0 && (
                <div className="divide-y divide-gray-100 border border-gray-100 rounded-xl overflow-hidden mb-3">
                  {localPayments.map((p: any, i: number) => (
                    <div key={i} className="flex items-center justify-between px-3 py-2 bg-white text-sm">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="text-gray-400">{p.date ? new Date(p.date).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</span>
                        <span className="font-semibold text-gray-600 px-1.5 py-0.5 bg-gray-100 rounded">{p.paymentMethod || 'EFT'}</span>
                        {p.notes ? <span className="text-gray-400">· {p.notes}</span> : null}
                      </div>
                      <div className="flex items-center gap-3">
                        {(p.amountPaid || 0) > 0 && <span className="text-green-700 font-semibold">{fmtPrice(p.amountPaid)}</span>}
                        {(p.creditApplied || 0) > 0 && <span className="text-blue-600 text-xs">+Credit {fmtPrice(p.creditApplied)}</span>}
                        <button
                          type="button"
                          onClick={() => handleRemovePayment(i, p)}
                          className="text-red-400 hover:text-red-600 text-base leading-none ml-1 transition-colors"
                          title="Remove this payment"
                        >×</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {onRecordInlinePayment && (
                <div className="bg-gray-50 rounded-xl border border-gray-200 p-3">
                  <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Record Payment</div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="flex gap-1">
                      {(['EFT', 'Cash', 'Card'] as const).map(m => (
                        <button key={m} type="button" onClick={() => setInlineMethod(m)}
                          className={`px-2.5 py-1.5 text-xs rounded-lg font-semibold border transition-colors ${inlineMethod === m ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200 hover:border-blue-300'}`}
                        >{m}</button>
                      ))}
                    </div>
                    <input
                      type="number" min={0} step="0.01"
                      value={inlineAmt}
                      onChange={e => setInlineAmt(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && handleInlineRecord()}
                      placeholder="Amount (R)"
                      className="w-28 border border-gray-200 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200"
                    />
                    <input
                      type="text"
                      value={inlineNotes}
                      onChange={e => setInlineNotes(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && handleInlineRecord()}
                      placeholder="Reference (optional)"
                      className="flex-1 min-w-[120px] border border-gray-200 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200"
                    />
                    <button
                      type="button"
                      onClick={handleInlineRecord}
                      disabled={inlineSaving || !inlineAmt || parseFloat(inlineAmt) <= 0}
                      className="px-3 py-1.5 text-sm bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-40 font-semibold whitespace-nowrap"
                    >{inlineSaving ? '…' : '+ Record'}</button>
                  </div>
                </div>
              )}
            </section>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div><label className="text-xs font-semibold text-gray-500 mb-1 block">Notes</label><textarea className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200 resize-none" rows={3} value={form.notes} onChange={(e) => setField('notes', e.target.value)} /></div>
            <div><label className="text-xs font-semibold text-gray-500 mb-1 block">Terms &amp; Conditions</label><textarea className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200 resize-none" rows={3} value={form.terms} onChange={(e) => setField('terms', e.target.value)} /></div>
          </div>

          <div className="flex gap-4">
            <div className="w-44">
              <label className="text-xs font-semibold text-gray-500 mb-1 block">Status</label>
              <select className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={form.status} onChange={(e) => setField('status', e.target.value)}>
                <option value="draft">Draft</option>
                <option value="sent">Sent</option>
                <option value="accepted">Accepted</option>
                <option value="rejected">Rejected</option>
                <option value="complete">Complete</option>
              </select>
            </div>
          </div>
        </div>
        <div className="px-6 py-4 border-t space-y-3">
          {error && <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-2 rounded-lg text-sm">{error}</div>}
          <div className="flex justify-end gap-3">
            <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800">Cancel</button>
            <button onClick={handleSave} disabled={saving} className="px-5 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 font-medium">
              {saving ? 'Saving...' : editDoc
                ? `Update ${preOrderDeposit && docType === 'quote' ? 'Pre Order Deposit' : cfg.singularLabel}`
                : `Save ${preOrderDeposit && docType === 'quote' ? 'Pre Order Deposit' : cfg.singularLabel}`}
            </button>
          </div>
        </div>

        {/* Bank Account Manager Overlay */}
        {showBankManager && (
          <div className="absolute inset-0 z-10 bg-black/50 flex items-center justify-center rounded-2xl p-4">
            <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-6 max-h-[80vh] flex flex-col">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-bold">Bank Accounts</h3>
                <button onClick={() => { setShowBankManager(false); setNewBank({ bankName: '', accountName: '', accountNumber: '', branchCode: '', address: '' }) }} className="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
              </div>
              {/* Existing accounts — click to select */}
              <div className="flex-1 overflow-y-auto space-y-2 mb-4 min-h-0">
                {bankAccounts.length === 0 && (
                  <p className="text-sm text-gray-400 text-center py-4">No bank accounts saved yet.</p>
                )}
                {bankAccounts.map(ba => {
                  const isSelected = selectedBankAccountId === ba.id
                  return (
                    <div
                      key={ba.id}
                      onClick={() => { setSelectedBankAccountId(ba.id); setShowBankManager(false) }}
                      className={`flex items-start justify-between rounded-lg p-3 cursor-pointer transition-colors ${isSelected ? 'border-2 border-blue-500 bg-blue-50' : 'border border-gray-200 bg-gray-50 hover:border-blue-300 hover:bg-blue-50/40'}`}
                    >
                      <div className="text-sm flex-1">
                        {isSelected && <span className="text-xs font-bold text-blue-600 mb-0.5 block">✓ Selected</span>}
                        {(ba as any).companyName && <p className="font-bold text-primary text-xs mb-0.5">{(ba as any).companyName}</p>}
                        <p className="font-semibold text-gray-800">{ba.bankName}</p>
                        <p className="text-gray-600">{ba.accountName} · {ba.accountNumber}</p>
                        {ba.branchCode && <p className="text-gray-400 text-xs">Branch: {ba.branchCode}</p>}
                        {ba.address && <p className="text-gray-400 text-xs">{ba.address}</p>}
                      </div>
                      <button
                        onClick={async (e) => {
                          e.stopPropagation()
                          await fetch(`/api/admin/bank-accounts?id=${ba.id}`, { method: 'DELETE' })
                          setBankAccounts(prev => prev.filter(a => a.id !== ba.id))
                          if (selectedBankAccountId === ba.id) setSelectedBankAccountId('')
                        }}
                        className="ml-3 text-gray-300 hover:text-red-500 flex-shrink-0 text-lg leading-none"
                        title="Delete"
                      >✕</button>
                    </div>
                  )
                })}
              </div>
              {/* Add new account form */}
              <div className="border-t pt-4 space-y-2">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Add New Account</p>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-xs text-gray-500 mb-0.5 block">Bank Name *</label>
                    <input className="w-full border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={newBank.bankName} onChange={e => setNewBank(b => ({ ...b, bankName: e.target.value }))} placeholder="e.g. FNB" />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 mb-0.5 block">Account Name *</label>
                    <input className="w-full border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={newBank.accountName} onChange={e => setNewBank(b => ({ ...b, accountName: e.target.value }))} placeholder="e.g. R66 Imports" />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 mb-0.5 block">Account Number</label>
                    <input className="w-full border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={newBank.accountNumber} onChange={e => setNewBank(b => ({ ...b, accountNumber: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 mb-0.5 block">Branch Code</label>
                    <input className="w-full border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={newBank.branchCode} onChange={e => setNewBank(b => ({ ...b, branchCode: e.target.value }))} />
                  </div>
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-0.5 block">Branch / Address</label>
                  <input className="w-full border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value={newBank.address} onChange={e => setNewBank(b => ({ ...b, address: e.target.value }))} placeholder="e.g. Sandton Branch" />
                </div>
                <div className="flex justify-end pt-1">
                  <button
                    disabled={savingBank || !newBank.bankName.trim() || !newBank.accountName.trim()}
                    onClick={async () => {
                      setSavingBank(true)
                      const res = await fetch('/api/admin/bank-accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newBank) })
                      const saved = await res.json()
                      setBankAccounts(prev => [...prev, saved])
                      setSelectedBankAccountId(saved.id)
                      setNewBank({ bankName: '', accountName: '', accountNumber: '', branchCode: '', address: '' })
                      setSavingBank(false)
                    }}
                    className="px-4 py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 font-medium"
                  >
                    {savingBank ? 'Saving...' : 'Save Account'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
    {adjustLine && (
      <StockAdjustModal
        sku={adjustLine.sku}
        docRef={form.docNumber || undefined}
        pickedQty={adjustLine.pickedQty}
        docked
        onClose={() => setAdjustLine(null)}
        onDone={(r) => setLineItems((prev) => prev.map((l) => { const s = lineSku(l); return s && sameSku(s, r.sku) ? { ...l, _stockQty: r.qtyAfter } : l }))}
      />
    )}
    </>
  )
}

// ─── Document Print / Email Utilities ─────────────────────────────────────────

function generateDocHTML(data: DocViewData, template: OrderTemplate, selectedBankAccount?: BankAccount): string {
  const docTitle = (data as any).preOrderDeposit ? 'PRE ORDER DEPOSIT' : data.docType === 'quote' ? 'QUOTE' : data.docType === 'salesorder' ? 'SALES ORDER' : 'INVOICE'
  const subtotal = data.lineItems.reduce((s, l) => s + lineAmt(l), 0)
  const discountAmt = subtotal * (data.discountPct || 0) / 100
  const shippingHTML = data.shippingCost || 0
  const total = subtotal - discountAmt + shippingHTML
  const depositHTML = data.preOrderDeposit && data.depositPct ? Math.round(total * data.depositPct / 100 * 100) / 100 : (data.depositPaid || 0)
  const creditAppliedHTML = data.creditApplied || 0
  const amountPaidHTML = data.amountPaid || 0
  // depositHTML is often already folded into amountPaidHTML once recorded as a payment — take whichever is larger so it isn't counted twice
  const remainingHTML = total - Math.max(depositHTML, amountPaidHTML) - creditAppliedHTML
  const activeImages = (template.imageBlock ?? []).filter(Boolean).map(normalizeMediaUrl)
  const logoUrlHTML = normalizeMediaUrl(template.logoUrl || '')

  const imgH = template.imageBlockHeight || 80
  const imagesHTML = activeImages.length > 0
    ? `<div style="display:flex;gap:8px;margin-bottom:16px">${activeImages.map(url =>
        `<div style="flex:1;height:${imgH}px;overflow:hidden;border-radius:4px;border:1px solid #f3f4f6;background:#fff;display:flex;align-items:center;justify-content:center"><img src="${url}" style="max-width:100%;max-height:100%;object-fit:contain"/></div>`
      ).join('')}</div>`
    : ''

  const TD = 'padding:5px 8px;font-size:11px;border-bottom:1px solid #e5e7eb;vertical-align:top;line-height:1.3'
  const TH = 'padding:5px 8px;font-size:11px;font-weight:600;color:#6b7280;background:transparent;border-bottom:2px solid #e5e7eb;text-align:left'
  const hasDiscounts = data.lineItems.some(li => (li.discountPct || 0) > 0)
  const rowsHTML = data.lineItems.map((li, i) => {
    const { sku: liSku, title: liTitle } = splitSkuTitle(li.description || '')
    const bg = i % 2 === 0 ? '#ffffff' : '#f9fafb'
    const totalColor = (li.discountPct || 0) > 0 ? ';color:#dc2626' : ''
    const descCell = liSku ? `<span style="font-family:monospace;color:#4f46e5">${liSku}</span> – ${liTitle}` : liTitle
    const discTd = hasDiscounts
      ? `<td style="${TD};text-align:right;width:48px${(li.discountPct||0)>0?';color:#dc2626':';color:#9ca3af'}">${(li.discountPct||0)>0?li.discountPct+'%':'0%'}</td>`
      : ''
    return `<tr style="background:${bg}">
      <td style="${TD}">${descCell}</td>
      <td style="${TD};text-align:right;width:36px">${li.qty}</td>
      <td style="${TD};text-align:right;width:95px">${fmtPrice(li.unitPrice)}</td>
      ${discTd}
      <td style="${TD};text-align:right;font-weight:700;width:100px;white-space:nowrap${totalColor}">${fmtPrice(lineAmt(li))}</td>
    </tr>`
  }).join('')

  const bank = resolveBank(selectedBankAccount, template)
  const bankHTML = bank.bankName
    ? `<div style="margin-bottom:16px;padding:12px;background:#eff6ff;border-radius:8px;border:1px solid #dbeafe">
        <div style="font-size:11px;font-weight:700;color:#1d4ed8;text-transform:uppercase;margin-bottom:6px">Banking Details</div>
        <table style="width:100%"><tr>
          <td style="font-size:12px">Bank: <strong>${bank.bankName}</strong></td>
          <td style="font-size:12px">Account: <strong>${bank.bankAccount}</strong>${bank.bankAccountName ? ` <span style="color:#6b7280">(${bank.bankAccountName})</span>` : ''}</td>
        </tr><tr>
          <td style="font-size:12px">Branch: <strong>${bank.bankBranch}</strong></td>
          <td style="font-size:12px">Type: <strong>${bank.bankType}</strong></td>
        </tr></table>
      </div>`
    : ''

  return `<!DOCTYPE html><html><head><title>${data.docNumber}</title>
  <style>
    *{box-sizing:border-box}
    body{font-family:Arial,sans-serif;margin:14px 18px;color:#111;font-size:13px}
    @media print{body{margin:8px 12px}}
  </style>
  </head><body>
  <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:16px">
    <div>
      ${logoUrlHTML ? `<img src="${logoUrlHTML}" style="height:${template.logoSize ?? 64}px;width:auto;object-fit:contain;display:block;margin-bottom:4px"/>` : ''}
      ${template.companyName ? `<div style="font-size:12px;font-weight:600;color:#374151">${template.companyName}</div>` : ''}
      ${template.companyAddress ? `<div style="font-size:11px;color:#6b7280;white-space:pre-line">${template.companyAddress}</div>` : ''}
      ${template.companyVAT ? `<div style="font-size:11px;color:#6b7280">VAT: ${template.companyVAT}</div>` : ''}
      ${template.companyPhone ? `<div style="font-size:11px;color:#6b7280">Tel: ${template.companyPhone}</div>` : ''}
      ${template.companyEmail ? `<div style="font-size:11px;color:#6b7280">${template.companyEmail}</div>` : ''}
    </div>
    <div style="text-align:right">
      <div style="font-size:24px;font-weight:700;letter-spacing:0.1em;color:#1f2937">${docTitle}</div>
      <div style="font-size:16px;font-weight:600;margin-top:4px">${data.docNumber}</div>
      ${(data as any).sourceQuoteNumber ? `<div style="font-size:11px;color:#9ca3af;margin-top:2px">Quote Ref: ${(data as any).sourceQuoteNumber}</div>` : ''}
      <div style="font-size:12px;color:#6b7280;margin-top:2px">${fmtDateLong(data.date)}</div>
    </div>
  </div>
  ${imagesHTML}
  <div style="margin-bottom:20px;padding-top:16px;border-top:1px solid #e5e7eb">
    <div style="font-size:11px;font-weight:700;color:#9ca3af;text-transform:uppercase;margin-bottom:4px">Bill To</div>
    <div style="font-weight:600">${data.clientName}</div>
    ${data.clientEmail ? `<div style="font-size:12px;color:#4b5563">${data.clientEmail}</div>` : ''}
    ${data.clientPhone ? `<div style="font-size:12px;color:#4b5563">${data.clientPhone}</div>` : ''}
    ${data.clientAddress ? `<div style="font-size:12px;color:#4b5563;white-space:pre-line">${data.clientAddress}</div>` : ''}
  </div>
  <table style="width:100%;border-collapse:collapse;margin-bottom:16px;table-layout:fixed">
    <thead><tr>
      <th style="${TH}">Description</th>
      <th style="${TH};text-align:right;width:36px">Qty</th>
      <th style="${TH};text-align:right;width:100px">Unit Price</th>
      ${hasDiscounts ? `<th style="${TH};text-align:right;width:52px">Disc %</th>` : ''}
      <th style="${TH};text-align:right;width:100px">Total</th>
    </tr></thead>
    <tbody>${rowsHTML}</tbody>
  </table>
  <div style="display:flex;justify-content:flex-end;margin-bottom:20px">
    <div style="width:260px">
      ${((data.discountPct || 0) > 0 || shippingHTML > 0) ? `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid #f3f4f6"><span style="color:#6b7280">Subtotal</span><span style="font-weight:500">${fmtPrice(subtotal)}</span></div>` : ''}
      ${(data.discountPct || 0) > 0 ? `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid #f3f4f6"><span style="color:#ef4444">Discount (${data.discountPct}%)</span><span style="font-weight:500;color:#ef4444">-${fmtPrice(discountAmt)}</span></div>` : ''}
      ${shippingHTML > 0 ? `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid #f3f4f6"><span style="color:#6b7280">Shipping${data.shippingMethod ? ` (${data.shippingMethod})` : ''}</span><span style="font-weight:500">${fmtPrice(shippingHTML)}</span></div>` : ''}
      <!-- Pre Order Deposit docs use this same layout — TOTAL, then the deposit row, then the
           balance bar. The deposit never sits below the balance. -->
      <div style="display:flex;justify-content:space-between;padding:8px 12px;margin-top:4px;background:#1f2937;color:white;border-radius:8px;font-weight:700"><span>TOTAL</span><span>${fmtPrice(total)}</span></div>
      ${depositHTML > 0 ? `
      <div style="display:flex;justify-content:space-between;padding:8px 12px;margin-top:4px;background:#dc2626;color:white;border-radius:8px;font-weight:700"><span>${data.docType === 'quote' ? 'Deposit to Pay' : 'Deposit Paid'}</span><span>${data.docType === 'quote' ? '' : '-'}${fmtPrice(depositHTML)}</span></div>
      ` : ''}
      ${creditAppliedHTML > 0 ? `<div style="display:flex;justify-content:space-between;padding:6px 0;margin-top:4px;border-top:1px solid #d1fae5"><span style="color:#16a34a;font-weight:600">Credit Applied</span><span style="color:#16a34a;font-weight:600">-${fmtPrice(creditAppliedHTML)}</span></div>` : ''}
      ${itemisedPayments(data).map(p => `<div style="display:flex;justify-content:space-between;padding:2px 0;margin-top:2px;font-size:11px;color:#60a5fa"><span style="padding-left:12px">${p.label}</span><span>-${fmtPrice(p.amount)}</span></div>`).join('')}
      ${amountPaidHTML > 0 ? `<div style="display:flex;justify-content:space-between;padding:6px 0;margin-top:4px;border-top:1px solid #dbeafe"><span style="color:#2563eb;font-weight:600">${amountPaidLabel(data)}</span><span style="color:#2563eb;font-weight:600">-${fmtPrice(amountPaidHTML)}</span></div>` : ''}
      ${remainingHTML > 0.005 ? `<div style="display:flex;justify-content:space-between;padding:8px 12px;margin-top:4px;background:#ea580c;color:white;border-radius:8px;font-weight:700"><span>${data.docType === 'quote' ? 'BALANCE ON ARRIVAL' : 'BALANCE DUE'}</span><span>${fmtPrice(remainingHTML)}</span></div>` : ''}
    </div>
  </div>
  ${(data.shippingMethod || data.trackingNumber) ? `<div style="margin-bottom:12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">${data.shippingMethod ? `<span style="font-size:11px;font-weight:700;color:#9ca3af;text-transform:uppercase">Shipping:</span><span style="font-size:12px;font-weight:600;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;padding:2px 10px;border-radius:99px">${data.shippingMethod}</span>` : ''}${data.trackingNumber ? `<span style="font-size:11px;font-weight:700;color:#9ca3af;text-transform:uppercase;margin-left:8px">Tracking:</span><span style="font-size:12px;font-weight:600;background:#f3f4f6;color:#374151;font-family:monospace;padding:2px 10px;border-radius:99px">${data.trackingNumber}</span>` : ''}</div>` : ''}
  ${data.notes ? `<div style="margin-bottom:16px;padding:12px;background:#f9fafb;border-radius:8px"><div style="font-size:11px;font-weight:700;color:#9ca3af;text-transform:uppercase;margin-bottom:4px">Notes</div><div style="font-size:12px;color:#4b5563;white-space:pre-line">${data.notes}</div></div>` : ''}
  ${bankHTML}
  ${data.terms ? `<div style="margin-bottom:16px"><div style="font-size:11px;font-weight:700;color:#9ca3af;text-transform:uppercase;margin-bottom:4px">Terms &amp; Conditions</div><div style="font-size:12px;color:#6b7280;white-space:pre-line">${data.terms}</div></div>` : ''}
  ${template.footerText ? `<div style="padding-top:16px;border-top:1px solid #e5e7eb;text-align:center;font-size:12px;color:#9ca3af">${template.footerText}</div>` : ''}
  </body></html>`
}

function doPrint(data: DocViewData, template: OrderTemplate, selectedBankAccount?: BankAccount) {
  const html = generateDocHTML(data, template, selectedBankAccount)
  document.getElementById('r66-print-overlay')?.remove()
  const overlay = document.createElement('div')
  overlay.id = 'r66-print-overlay'
  overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;flex-direction:column'
  const bar = document.createElement('div')
  bar.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px 14px;background:#1f2937;flex-shrink:0'
  const closeBtn = document.createElement('button')
  closeBtn.textContent = '✕ Close'
  closeBtn.style.cssText = 'padding:5px 12px;background:#374151;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:13px'
  closeBtn.onclick = () => overlay.remove()
  const printBtn = document.createElement('button')
  printBtn.textContent = '🖨 Print'
  printBtn.style.cssText = 'padding:5px 12px;background:#2563eb;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:13px'
  const lbl = document.createElement('span')
  lbl.textContent = data.docNumber
  lbl.style.cssText = 'color:#9ca3af;font-size:13px'
  bar.appendChild(closeBtn); bar.appendChild(printBtn); bar.appendChild(lbl)
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'flex:1;border:none;background:#fff'
  iframe.setAttribute('srcdoc', html)
  printBtn.onclick = () => iframe.contentWindow?.print()
  overlay.appendChild(bar); overlay.appendChild(iframe)
  document.body.appendChild(overlay)
}

async function doEmail(data: DocViewData, template: OrderTemplate, selectedBankAccount?: BankAccount) {
  const docLabel = data.docType === 'quote' ? 'Quote' : data.docType === 'salesorder' ? 'Sales Order' : 'Invoice'
  const subtotal = data.lineItems.reduce((s, l) => s + lineAmt(l), 0)
  const discountAmt = subtotal * (data.discountPct || 0) / 100
  const shippingEmail = data.shippingCost || 0
  const total = subtotal - discountAmt + shippingEmail
  // Recompute fresh from the live total for % based Pre Order Deposits — see note in DocumentBody
  const liveDepositEmail = data.preOrderDeposit && data.depositPct ? Math.round(total * data.depositPct / 100 * 100) / 100 : (data.depositPaid || 0)
  const subject = `${docLabel} ${data.docNumber} – ${template.companyName || 'R66 Slot'}`
  const lines = data.lineItems.map((li, i) =>
    `  ${i + 1}. ${li.description}  ×${li.qty}  @  ${fmtPrice(li.unitPrice)}${(li.discountPct || 0) > 0 ? `  -${li.discountPct}%` : ''}  =  ${fmtPrice(lineAmt(li))}`
  ).join('\n')
  const emailBank = resolveBank(selectedBankAccount, template)
  const banking = emailBank.bankName
    ? `\nBANKING DETAILS\nBank: ${emailBank.bankName}  |  Account: ${emailBank.bankAccount}${emailBank.bankAccountName ? ` (${emailBank.bankAccountName})` : ''}\nBranch: ${emailBank.bankBranch}  |  Type: ${emailBank.bankType}\n`
    : ''
  const body = [
    `Dear ${data.clientName},`,
    '',
    `Please see your ${docLabel} details below.`,
    '',
    `${docLabel.toUpperCase()}: ${data.docNumber}`,
    `Date: ${fmtDateLong(data.date)}`,
    '',
    `ITEMS`,
    '─'.repeat(52),
    lines,
    '─'.repeat(52),
    ...((data.discountPct || 0) > 0 || shippingEmail > 0 ? [`Subtotal:  ${fmtPrice(subtotal)}`] : []),
    ...((data.discountPct || 0) > 0 ? [`Discount (${data.discountPct}%):  -${fmtPrice(discountAmt)}`] : []),
    ...(shippingEmail > 0 ? [`Shipping${data.shippingMethod ? ` (${data.shippingMethod})` : ''}:  ${fmtPrice(shippingEmail)}`] : []),
    // Pre Order Deposit docs use this same order — TOTAL, deposit, then balance.
    `TOTAL:  ${fmtPrice(total)}`,
    ...(liveDepositEmail > 0 ? [`${data.docType === 'quote' ? 'Deposit to Pay' : 'Deposit Paid'}:  ${data.docType === 'quote' ? '' : '-'}${fmtPrice(liveDepositEmail)}`] : []),
    ...((data.creditApplied || 0) > 0 ? [`Credit Applied:  -${fmtPrice(data.creditApplied)}`] : []),
    ...itemisedPayments(data).map(p => `   ${p.label}:  -${fmtPrice(p.amount)}`),
    ...((data.amountPaid || 0) > 0 ? [`${amountPaidLabel(data)}:  -${fmtPrice(data.amountPaid)}`] : []),
    ...((total - Math.max(liveDepositEmail, data.amountPaid || 0) - (data.creditApplied || 0)) > 0.005 ? [`${data.docType === 'quote' ? 'BALANCE ON ARRIVAL' : 'BALANCE DUE'}:  ${fmtPrice(total - Math.max(liveDepositEmail, data.amountPaid || 0) - (data.creditApplied || 0))}`] : []),
    ...(data.shippingMethod ? [`Shipping via:  ${data.shippingMethod}`] : []),
    ...(data.trackingNumber ? [`Tracking #:  ${data.trackingNumber}`] : []),
    banking,
    data.terms ? `\nTERMS & CONDITIONS\n${data.terms}` : '',
    '',
    `Kind regards,`,
    template.companyName || 'R66 Slot',
    template.companyPhone ? `Tel: ${template.companyPhone}` : '',
    template.companyEmail || '',
  ].filter((l) => l !== undefined).join('\n')

  const mailtoUrl = `mailto:${data.clientEmail || ''}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
  try {
    const html = generateDocHTML(data, template, selectedBankAccount)
    const res = await fetch('/api/admin/send-document', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: data.clientEmail, subject, html, documentType: docLabel }),
    })
    const result = await res.json()
    if (result.success) {
      alert(`✓ ${docLabel} emailed to ${data.clientEmail}`)
    } else if (result.mailto) {
      // SMTP not configured on server — open local mail client as fallback
      window.location.href = mailtoUrl
    } else {
      alert(`Failed to send email: ${result.error || 'Unknown error'}`)
    }
  } catch {
    window.location.href = mailtoUrl
  }
}

async function doDownload(data: DocViewData, template: OrderTemplate, selectedBankAccount?: BankAccount, asBlob = false): Promise<Blob | void> {
  const { jsPDF } = await import('jspdf')
  const { default: autoTable } = await import('jspdf-autotable')

  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 18

  let y = 18

  const docTitle = (data as any).preOrderDeposit ? 'PRE ORDER DEPOSIT' : data.docType === 'quote' ? 'QUOTE' : data.docType === 'salesorder' ? 'SALES ORDER' : 'INVOICE'
  const subtotal = data.lineItems.reduce((s, l) => s + lineAmt(l), 0)
  const discountAmt = subtotal * (data.discountPct || 0) / 100
  const shippingPDF = data.shippingCost || 0
  const total = subtotal - discountAmt + shippingPDF

  // ── Logo (top left) ──────────────────────────────────────────────────────────
  const pdfLogoUrl = normalizeMediaUrl(template.logoUrl || '')
  if (pdfLogoUrl) {
    try {
      const res = await fetch(pdfLogoUrl)
      const blob = await res.blob()
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.readAsDataURL(blob)
      })
      const ext = (pdfLogoUrl.split('.').pop() ?? 'png').toUpperCase()
      const fmt = ext === 'JPG' ? 'JPEG' : ['PNG', 'JPEG', 'WEBP'].includes(ext) ? ext : 'PNG'
      const logoH = Math.round((template.logoSize ?? 64) / 3.78)
      doc.addImage(dataUrl, fmt as 'PNG', margin, y, 0, logoH)
    } catch { /* logo optional */ }
  }

  // ── Company info below logo (left) ────────────────────────────────────────────
  const logoHeightMm = Math.round((template.logoSize ?? 64) / 3.78)
  let logoTextY = y + logoHeightMm + 2
  if (template.companyName) {
    doc.setFontSize(8.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(55)
    doc.text(template.companyName, margin, logoTextY); logoTextY += 4.5
  }
  doc.setFontSize(7.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(100)
  if (template.companyAddress) {
    const lines = doc.splitTextToSize(template.companyAddress, 80)
    doc.text(lines, margin, logoTextY); logoTextY += lines.length * 3.8
  }
  if (template.companyVAT) { doc.text(`VAT: ${template.companyVAT}`, margin, logoTextY); logoTextY += 3.8 }
  if (template.companyPhone) { doc.text(`Tel: ${template.companyPhone}`, margin, logoTextY); logoTextY += 3.8 }
  if (template.companyEmail) { doc.text(template.companyEmail, margin, logoTextY); logoTextY += 3.8 }

  // ── Doc title block (top right) ──────────────────────────────────────────────
  doc.setFontSize(20)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(31, 41, 55)
  doc.text(docTitle, pageW - margin, y + 6, { align: 'right' })

  doc.setFontSize(11)
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(50)
  doc.text(data.docNumber, pageW - margin, y + 13, { align: 'right' })

  doc.setFontSize(9)
  doc.setTextColor(120)
  if ((data as any).sourceQuoteNumber) {
    doc.text(`Quote Ref: ${(data as any).sourceQuoteNumber}`, pageW - margin, y + 19, { align: 'right' })
    doc.text(fmtDateLong(data.date), pageW - margin, y + 24, { align: 'right' })
    y = Math.max(y + 34, logoTextY + 2)
  } else {
    doc.text(fmtDateLong(data.date), pageW - margin, y + 19, { align: 'right' })
    y = Math.max(y + 30, logoTextY + 2)
  }

  // ── Brand image block (matches modal preview) ─────────────────────────────
  const activeImages = (template.imageBlock ?? []).filter(Boolean).map(normalizeMediaUrl)
  if (activeImages.length > 0) {
    const gap = 4
    const imgW = (pageW - margin * 2 - gap * (activeImages.length - 1)) / activeImages.length
    const imgH = Math.round(((template.imageBlockHeight || 80) / 96) * 25.4) // px → mm (96dpi)
    let ix = margin
    for (const url of activeImages) {
      try {
        const res = await fetch(url)
        const blob = await res.blob()
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result as string)
          reader.onerror = reject
          reader.readAsDataURL(blob)
        })
        const ext = (url.split('.').pop() ?? 'png').toUpperCase().split('?')[0]
        const fmt = ext === 'JPG' ? 'JPEG' : ['PNG', 'JPEG', 'WEBP'].includes(ext) ? ext : 'PNG'
        doc.addImage(dataUrl, fmt as 'PNG', ix, y, imgW, imgH, undefined, 'FAST')
      } catch { /* skip failed image */ }
      ix += imgW + gap
    }
    y += imgH + 8
  }

  // ── Divider ──────────────────────────────────────────────────────────────────
  doc.setDrawColor(220)
  doc.setLineWidth(0.3)
  doc.line(margin, y, pageW - margin, y)
  y += 6

  // ── Bill To ──────────────────────────────────────────────────────────────────
  doc.setFontSize(7)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(160)
  doc.text('BILL TO', margin, y)
  y += 4

  doc.setFontSize(10)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(30)
  doc.text(data.clientName, margin, y)

  doc.setFontSize(8.5)
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(80)

  let toY = y + 5
  if (data.clientEmail) { doc.text(data.clientEmail, margin, toY); toY += 4.5 }
  if (data.clientPhone) { doc.text(data.clientPhone, margin, toY); toY += 4.5 }
  if (data.clientAddress) {
    const lines = doc.splitTextToSize(data.clientAddress, pageW - margin * 2)
    doc.text(lines, margin, toY); toY += lines.length * 4.5
  }

  y = toY + 8

  // ── Line items table ─────────────────────────────────────────────────────────
  const creditAppliedPDF = data.creditApplied || 0
  const amountPaidPDF = data.amountPaid || 0
  const depositPDF = data.preOrderDeposit && data.depositPct ? Math.round(total * data.depositPct / 100 * 100) / 100 : (data.depositPaid || 0)
  // depositPDF is often already folded into amountPaidPDF once recorded as a payment — take whichever is larger so it isn't counted twice
  const remainingPDF = total - Math.max(depositPDF, amountPaidPDF) - creditAppliedPDF

  const hasDiscountsPDF = data.lineItems.some(li => (li.discountPct || 0) > 0)
  const numCols = hasDiscountsPDF ? 5 : 4
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mkFoot = (label: string, value: string): any[] => [
    { content: label, colSpan: numCols - 1, styles: { halign: 'right' } },
    { content: value, styles: { halign: 'right' } },
  ]

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const footRows: any[][] = []
  let subtotalIdx = -1, discountIdx = -1, shippingIdx = -1
  if ((data.discountPct || 0) > 0 || shippingPDF > 0) { footRows.push(mkFoot('Subtotal', fmtPrice(subtotal))); subtotalIdx = footRows.length - 1 }
  if ((data.discountPct || 0) > 0) { footRows.push(mkFoot(`Discount (${data.discountPct}%)`, `-${fmtPrice(discountAmt)}`)); discountIdx = footRows.length - 1 }
  if (shippingPDF > 0) { footRows.push(mkFoot(`Shipping${data.shippingMethod ? ` (${data.shippingMethod})` : ''}`, fmtPrice(shippingPDF))); shippingIdx = footRows.length - 1 }

  // Pre Order Deposit docs use this same layout — TOTAL, then the deposit row, then the balance
  // bar. The deposit never sits below the balance.
  let totalIdx = -1, depositNoteIdx = -1, creditIdx = -1, amountPaidIdx = -1, balanceDueIdx = -1
  footRows.push(mkFoot('TOTAL', fmtPrice(total))); totalIdx = footRows.length - 1
  if (depositPDF > 0) { footRows.push(mkFoot(data.docType === 'quote' ? 'Deposit to Pay' : 'Deposit Paid', `${data.docType === 'quote' ? '' : '-'}${fmtPrice(depositPDF)}`)); depositNoteIdx = footRows.length - 1 }
  if (creditAppliedPDF > 0) { footRows.push(mkFoot('Credit Applied', `-${fmtPrice(creditAppliedPDF)}`)); creditIdx = footRows.length - 1 }
  const paymentRowIdx: number[] = []
  for (const p of itemisedPayments(data)) {
    footRows.push(mkFoot(`    ${p.label}`, `-${fmtPrice(p.amount)}`))
    paymentRowIdx.push(footRows.length - 1)
  }
  if (amountPaidPDF > 0) { footRows.push(mkFoot(amountPaidLabel(data), `-${fmtPrice(amountPaidPDF)}`)); amountPaidIdx = footRows.length - 1 }
  if (remainingPDF > 0.005) { footRows.push(mkFoot(data.docType === 'quote' ? 'BALANCE ON ARRIVAL' : 'BALANCE DUE', fmtPrice(remainingPDF))); balanceDueIdx = footRows.length - 1 }

  const pdfHead = hasDiscountsPDF
    ? [['Description', 'Qty', 'Unit Price', 'Disc %', 'Total']]
    : [['Description', 'Qty', 'Unit Price', 'Total']]
  const pdfBody = data.lineItems.map(li => {
    const { sku: liSku, title: liTitle } = splitSkuTitle(li.description || '')
    const desc = liSku ? `${liSku} – ${liTitle}` : liTitle
    return hasDiscountsPDF
      ? [desc, li.qty, fmtPrice(li.unitPrice), (li.discountPct || 0) > 0 ? `${li.discountPct}%` : '0%', fmtPrice(lineAmt(li))]
      : [desc, li.qty, fmtPrice(li.unitPrice), fmtPrice(lineAmt(li))]
  })
  const pdfColStyles: Record<number, { halign?: 'left' | 'right'; cellWidth?: number }> = {
    0: { halign: 'left' },
    1: { cellWidth: 10, halign: 'right' },
    2: { cellWidth: hasDiscountsPDF ? 28 : 30, halign: 'right' },
    3: { cellWidth: hasDiscountsPDF ? 14 : 30, halign: 'right' },
  }
  if (hasDiscountsPDF) pdfColStyles[4] = { cellWidth: 28, halign: 'right' }

  autoTable(doc, {
    startY: y,
    head: pdfHead,
    body: pdfBody,
    foot: footRows,
    headStyles: { fillColor: [31, 41, 55], fontSize: 7, fontStyle: 'bold', textColor: 255, cellPadding: 2.5 },
    bodyStyles: { fontSize: 7.5, textColor: [40, 40, 40], cellPadding: 2 },
    footStyles: { fontSize: 7.5, textColor: [80, 80, 80], fillColor: [255, 255, 255], cellPadding: 2 },
    alternateRowStyles: { fillColor: [249, 250, 251] },
    columnStyles: pdfColStyles,
    margin: { left: margin, right: margin },
    didParseCell(hookData) {
      if (hookData.section !== 'foot') return
      if (hookData.row.index === subtotalIdx) {
        hookData.cell.styles.textColor = [107, 114, 128]
      }
      if (hookData.row.index === discountIdx) {
        hookData.cell.styles.textColor = [239, 68, 68]
      }
      if (hookData.row.index === shippingIdx) {
        hookData.cell.styles.textColor = [107, 114, 128]
      }
      if (hookData.row.index === totalIdx) {
        hookData.cell.styles.fillColor = [31, 41, 55]
        hookData.cell.styles.textColor = [255, 255, 255]
        hookData.cell.styles.fontStyle = 'bold'
      }
      if (depositNoteIdx >= 0 && hookData.row.index === depositNoteIdx) {
        hookData.cell.styles.fillColor = [220, 38, 38]
        hookData.cell.styles.textColor = [255, 255, 255]
        hookData.cell.styles.fontStyle = 'bold'
      }
      if (creditIdx >= 0 && hookData.row.index === creditIdx) {
        hookData.cell.styles.textColor = [22, 163, 74]
        hookData.cell.styles.fontStyle = 'bold'
      }
      // Individual payments sit under Amount Paid as lighter, non-bold detail lines.
      if (paymentRowIdx.includes(hookData.row.index)) {
        hookData.cell.styles.textColor = [96, 165, 250]
        hookData.cell.styles.fontSize = 8
      }
      if (amountPaidIdx >= 0 && hookData.row.index === amountPaidIdx) {
        hookData.cell.styles.textColor = [37, 99, 235]
        hookData.cell.styles.fontStyle = 'bold'
      }
      if (balanceDueIdx >= 0 && hookData.row.index === balanceDueIdx) {
        hookData.cell.styles.fillColor = [234, 88, 12]
        hookData.cell.styles.textColor = [255, 255, 255]
        hookData.cell.styles.fontStyle = 'bold'
      }
    },
  })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  y = (doc as any).lastAutoTable.finalY + 8

  // ── Notes ────────────────────────────────────────────────────────────────────
  if (data.notes) {
    doc.setFontSize(7)
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(150)
    doc.text('NOTES', margin, y)
    y += 4
    doc.setFontSize(8.5)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(70)
    const noteLines = doc.splitTextToSize(data.notes, pageW - margin * 2)
    doc.text(noteLines, margin, y)
    y += noteLines.length * 4.5 + 6
  }

  // ── Shipping info ────────────────────────────────────────────────────────────
  if (data.shippingMethod || data.trackingNumber) {
    doc.setFontSize(8.5)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(70)
    const parts: string[] = []
    if (data.shippingMethod) parts.push(`Shipping: ${data.shippingMethod}`)
    if (data.trackingNumber) parts.push(`Tracking #: ${data.trackingNumber}`)
    doc.text(parts.join('   |   '), margin, y); y += 6
  }


  // ── Banking ──────────────────────────────────────────────────────────────────
  const pdfBank = resolveBank(selectedBankAccount, template)
  if (pdfBank.bankName) {
    doc.setFontSize(7)
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(29, 78, 216)
    doc.text('BANKING DETAILS', margin, y)
    y += 4
    doc.setFontSize(8.5)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(50)
    const acctLine = pdfBank.bankAccountName ? `${pdfBank.bankAccount} (${pdfBank.bankAccountName})` : pdfBank.bankAccount
    doc.text(`Bank: ${pdfBank.bankName}   |   Account: ${acctLine}`, margin, y); y += 4.5
    doc.text(`Branch Code: ${pdfBank.bankBranch}   |   Account Type: ${pdfBank.bankType}`, margin, y); y += 8
  }

  // ── Terms ────────────────────────────────────────────────────────────────────
  if (data.terms) {
    doc.setFontSize(7)
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(150)
    doc.text('TERMS & CONDITIONS', margin, y)
    y += 4
    doc.setFontSize(8)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(120)
    const termLines = doc.splitTextToSize(data.terms, pageW - margin * 2)
    doc.text(termLines, margin, y)
  }

  // ── Footer ───────────────────────────────────────────────────────────────────
  if (template.footerText) {
    doc.setFontSize(7.5)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(160)
    doc.text(template.footerText, pageW / 2, pageH - 10, { align: 'center' })
  }

  if (asBlob) return doc.output('blob')
  doc.save(`${data.docNumber}.pdf`)
}

// Send to WhatsApp — the same PDF as Download, sent automatically from the
// business WhatsApp number to the client's phone on the document, with a
// thank-you note. Server: /api/admin/orders/whatsapp (WhatsApp Cloud API).
async function doWhatsApp(data: DocViewData, template: OrderTemplate, selectedBankAccount?: BankAccount) {
  if (!data.clientPhone || data.clientPhone.replace(/[^0-9]/g, '').length < 9) {
    alert('This client has no phone number on the document — add one in Edit first.')
    return
  }
  const docLabel = (data as any).preOrderDeposit ? 'Pre Order Deposit' : data.docType === 'quote' ? 'Quote' : data.docType === 'salesorder' ? 'Sales Order' : 'Invoice'
  const firstName = (data.clientName || '').trim().split(/\s+/)[0] || 'there'
  const docRef = `${docLabel} ${data.docNumber}`
  const message = `Hi ${firstName}, thank you for your order! Please find your ${docRef} attached. Let us know if you have any questions.

Route 66 Slot`
  const blob = await doDownload(data, template, selectedBankAccount, true)
  if (!blob) return
  const fd = new FormData()
  fd.append('file', blob, `${data.docNumber}.pdf`)
  fd.append('fileName', `${data.docNumber}.pdf`)
  fd.append('to', data.clientPhone)
  fd.append('message', message)
  fd.append('firstName', firstName)
  fd.append('docRef', docRef)
  try {
    const res = await fetch('/api/admin/orders/whatsapp', { method: 'POST', body: fd })
    const result = await res.json().catch(() => ({}))
    if (result.success) { alert(`✓ ${docRef} sent on WhatsApp to ${data.clientPhone}`); return }
    if (!result.notConfigured) { alert(`WhatsApp not sent: ${result.error || res.statusText}`); return }
  } catch (e: any) {
    alert(`WhatsApp not sent: ${e?.message || 'network error'}`)
    return
  }
  // Business API not set up yet — basic send: share sheet with the PDF, or
  // download the PDF and open WhatsApp on the client's number with the note.
  const fileName = `${data.docNumber}.pdf`
  const file = new File([blob], fileName, { type: 'application/pdf' })
  const nav = navigator as any
  if (nav.canShare && nav.canShare({ files: [file] })) {
    try {
      await nav.share({ files: [file], text: message, title: docRef })
      return
    } catch (e: any) {
      if (e?.name === 'AbortError') return
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = fileName
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
  let num = data.clientPhone.replace(/[^0-9]/g, '')
  if (num.startsWith('00')) num = num.slice(2)
  if (num.startsWith('0')) num = '27' + num.slice(1)
  window.open(`https://wa.me/${num}?text=${encodeURIComponent(message)}`, '_blank')
}

function IconWhatsApp() {
  return <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><path d="M17.47 14.38c-.3-.15-1.75-.86-2.02-.96-.27-.1-.47-.15-.67.15-.2.3-.77.96-.94 1.16-.17.2-.35.22-.64.07-.3-.15-1.25-.46-2.38-1.47-.88-.79-1.47-1.76-1.64-2.05-.17-.3-.02-.46.13-.6.13-.14.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.03-.52-.07-.15-.67-1.61-.92-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.87 1.21 3.07c.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.22 1.36.19 1.87.12.57-.09 1.75-.72 2-1.41.25-.69.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35zM12.04 21.5h-.01a9.45 9.45 0 01-4.82-1.32l-.35-.21-3.58.94.96-3.49-.23-.36a9.43 9.43 0 01-1.45-5.03c0-5.22 4.25-9.47 9.48-9.47 2.53 0 4.91.99 6.7 2.78a9.4 9.4 0 012.77 6.7c0 5.22-4.25 9.46-9.47 9.46zm8.06-17.53A11.32 11.32 0 0012.04.63C5.76.63.65 5.74.65 12.02c0 2.01.52 3.97 1.52 5.69L.55 23.6l6.04-1.58a11.36 11.36 0 005.44 1.39h.01c6.28 0 11.39-5.11 11.39-11.39 0-3.04-1.18-5.9-3.33-8.05z"/></svg>
}

// ─── Shared icon button style ──────────────────────────────────────────────────
const ICON_BTN = 'p-1.5 border border-gray-400 rounded-lg bg-white text-gray-700 hover:bg-gray-100 hover:border-gray-600 shadow-sm transition-colors'

// ─── SVG Icons ────────────────────────────────────────────────────────────────

function IconView() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M16 8s-3-5.5-8-5.5S0 8 0 8s3 5.5 8 5.5S16 8 16 8zM1.173 8a13.133 13.133 0 0 1 1.66-2.043C4.12 4.668 5.88 3.5 8 3.5c2.12 0 3.879 1.168 5.168 2.457A13.133 13.133 0 0 1 14.828 8c-.058.087-.122.183-.195.288-.335.48-.83 1.12-1.465 1.755C11.879 11.332 10.119 12.5 8 12.5c-2.12 0-3.879-1.168-5.168-2.457A13.134 13.134 0 0 1 1.172 8z"/>
      <path d="M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM4.5 8a3.5 3.5 0 1 1 7 0 3.5 3.5 0 0 1-7 0z"/>
    </svg>
  )
}
function IconPrint() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M2.5 8a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1z"/>
      <path d="M5 1a2 2 0 0 0-2 2v2H2a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h1v1a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-1h1a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-1V3a2 2 0 0 0-2-2H5zM4 3a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2H4V3zm1 5a2 2 0 0 0-2 2v1H2a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-1v-1a2 2 0 0 0-2-2H5zm7 2v3a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1z"/>
    </svg>
  )
}
function IconEmail() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M0 4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2V4Zm2-1a1 1 0 0 0-1 1v.217l7 4.2 7-4.2V4a1 1 0 0 0-1-1H2Zm13 2.383-4.708 2.825L15 11.105V5.383Zm-.034 6.876-5.64-3.471L8 9.583l-1.326-.795-5.64 3.47A1 1 0 0 0 2 13h12a1 1 0 0 0 .966-.741ZM1 11.105l4.708-2.897L1 5.383v5.722Z"/>
    </svg>
  )
}
function IconDownload() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="black" aria-hidden>
      <path d="M.5 9.9a.5.5 0 0 1 .5.5v2.5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-2.5a.5.5 0 0 1 1 0v2.5a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2v-2.5a.5.5 0 0 1 .5-.5z"/>
      <path d="M7.646 11.854a.5.5 0 0 0 .708 0l3-3a.5.5 0 0 0-.708-.708L8.5 10.293V1.5a.5.5 0 0 0-1 0v8.793L5.354 8.146a.5.5 0 1 0-.708.708l3 3z"/>
    </svg>
  )
}
function IconTrash() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M5.5 5.5A.5.5 0 0 1 6 6v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5Zm2.5 0a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5Zm3 .5a.5.5 0 0 0-1 0v6a.5.5 0 0 0 1 0V6Z"/>
      <path d="M14.5 3a1 1 0 0 1-1 1H13v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4h-.5a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1H6a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1h3.5a1 1 0 0 1 1 1v1ZM4.118 4 4 4.059V13a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V4.059L11.882 4H4.118ZM2.5 3h11V2h-11v1Z"/>
    </svg>
  )
}

// ─── Push to Sage Button ───────────────────────────────────────────────────────

function PushToSageBtn() {
  return (
    <div className="relative group inline-block">
      <button disabled className="p-1.5 border border-gray-300 rounded-lg bg-white text-gray-300 cursor-not-allowed shadow-sm opacity-60">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
          <path d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0zm.5 4.5v3.793l2.146 2.147a.5.5 0 0 1-.708.707L7.5 8.707V4.5a.5.5 0 0 1 1 0z"/>
        </svg>
      </button>
      <span className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 hidden group-hover:block text-xs bg-gray-800 text-white rounded px-2 py-1 whitespace-nowrap z-20">
        Push to Sage — coming soon
      </span>
    </div>
  )
}

// ─── Payment Modal ─────────────────────────────────────────────────────────────

type PaymentFormState = {
  amountReceived: string; creditApplied: string; useCredit: boolean
  showCreditOnInvoice: boolean; paymentMethod: string; notes: string
  // Explicit acknowledgement before a payment is allowed to create customer credit.
  confirmCredit: boolean
}

function PaymentModal({
  doc, clientCreditBalance, paymentForm, setPaymentForm, onSave, onClose,
}: {
  doc: OrderDocument
  clientCreditBalance: number
  paymentForm: PaymentFormState
  setPaymentForm: React.Dispatch<React.SetStateAction<PaymentFormState>>
  onSave: (r: { amountPaid: number; creditApplied: number; overpaymentCredit: number; showCreditOnInvoice: boolean; paymentMethod: string; notes: string }) => void
  onClose: () => void
}) {
  const [saving, setSaving] = useState(false)
  const subtotal = (doc.lineItems || []).reduce((s, li) => s + lineAmt(li), 0)
  const discountAmt = subtotal * ((doc as any).discountPct || 0) / 100
  const invoiceTotal = subtotal - discountAmt + ((doc as any).shippingCost || 0)
  const existingSettled = settledAmount(doc as any)
  const creditApplied = paymentForm.useCredit
    ? Math.min(clientCreditBalance, parseFloat(paymentForm.creditApplied) || clientCreditBalance)
    : 0
  const balanceDue = Math.max(0, invoiceTotal - existingSettled - creditApplied)
  const amountReceived = parseFloat(paymentForm.amountReceived) || 0
  // Cumulative, so a legacy deposit folded into amountPaid is never counted twice.
  const overpayment = overpaymentFor(doc as any, amountReceived, creditApplied)
  const shortfall = Math.max(0, balanceDue - amountReceived)
  const warnings = paymentWarnings(doc as any, amountReceived)
  // A payment may only mint customer credit once it has been explicitly acknowledged.
  const creditNeedsConfirm = overpayment > 0.005
  const blocked = (creditNeedsConfirm && !paymentForm.confirmCredit) || (warnings.length > 0 && !paymentForm.confirmCredit)
  const set = (k: keyof PaymentFormState, v: string | boolean) => setPaymentForm(f => ({ ...f, [k]: v }))

  const handleSave = async () => {
    setSaving(true)
    try { await onSave({ amountPaid: amountReceived, creditApplied, overpaymentCredit: overpayment, showCreditOnInvoice: paymentForm.showCreditOnInvoice, paymentMethod: paymentForm.paymentMethod, notes: paymentForm.notes }) }
    finally { setSaving(false) }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b">
          <div>
            <h2 className="text-lg font-bold">Record Payment</h2>
            <p className="text-xs text-gray-400 mt-0.5">{doc.docNumber} · {doc.clientName}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 text-xl font-bold leading-none">✕</button>
        </div>
        <div className="overflow-y-auto flex-1 px-6 py-4 space-y-4">
          <div className="flex justify-between py-2 border-b border-gray-100 text-sm">
            <span className="text-gray-500">{doc.type === 'invoice' ? 'Invoice Total' : doc.type === 'salesorder' ? 'Sales Order Total' : 'Quote Total'}</span>
            <span className="font-semibold">{fmtPrice(invoiceTotal)}</span>
          </div>
          {clientCreditBalance > 0 && (
            <div className="p-3 bg-green-50 rounded-lg border border-green-200">
              <label className="flex items-center gap-2 text-sm font-medium text-green-700 cursor-pointer">
                <input type="checkbox" checked={paymentForm.useCredit} onChange={e => set('useCredit', e.target.checked)} className="w-4 h-4 accent-green-600" />
                Apply existing credit (R{clientCreditBalance.toFixed(2)})
              </label>
              {paymentForm.useCredit && (
                <div className="mt-2">
                  <label className="text-xs text-green-600 block mb-1">Credit amount to apply</label>
                  <input type="number" min={0} max={clientCreditBalance} step="0.01" value={paymentForm.creditApplied} placeholder={clientCreditBalance.toFixed(2)} onChange={e => set('creditApplied', e.target.value)} className="w-full border border-green-200 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-green-400" />
                </div>
              )}
            </div>
          )}
          <div>
            <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide block mb-1">Amount Received (R)</label>
            <input type="number" min={0} step="0.01" autoComplete="off" value={paymentForm.amountReceived} onChange={e => set('amountReceived', e.target.value)} placeholder="0.00" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400" />
          </div>
          <div className="bg-gray-50 rounded-lg p-3 text-sm space-y-1.5">
            <div className="flex justify-between"><span className="text-gray-500">{doc.type === 'invoice' ? 'Invoice Total' : doc.type === 'salesorder' ? 'Sales Order Total' : 'Quote Total'}</span><span className="font-medium">{fmtPrice(invoiceTotal)}</span></div>
            {existingSettled > 0.005 && <div className="flex justify-between text-green-600"><span>Already Paid</span><span>-{fmtPrice(existingSettled)}</span></div>}
            {creditApplied > 0 && <div className="flex justify-between text-green-600"><span>Credit Applied (this payment)</span><span>-{fmtPrice(creditApplied)}</span></div>}
            <div className="flex justify-between border-t border-gray-200 pt-1.5"><span className="text-gray-500">Balance Due</span><span className="font-semibold">{fmtPrice(balanceDue)}</span></div>
            <div className="flex justify-between"><span className="text-gray-500">Amount Received</span><span className="font-medium">{fmtPrice(amountReceived)}</span></div>
          </div>
          {warnings.length > 0 && (
            <div className="p-3 bg-red-50 rounded-lg border-2 border-red-300 text-sm text-red-700">
              <p className="font-bold mb-1">⚠ Check this amount</p>
              <ul className="list-disc pl-4 space-y-0.5 text-xs">
                {warnings.map(w => <li key={w.kind}>{w.message}</li>)}
              </ul>
            </div>
          )}
          {overpayment > 0.005 && (
            <div className="p-3 bg-amber-50 rounded-lg border border-amber-200 text-sm text-amber-700">
              <p>R{overpayment.toFixed(2)} will be added to <strong>{doc.clientName}</strong>&apos;s credit balance.</p>
              <label className="flex items-center gap-2 mt-2 cursor-pointer text-xs">
                <input type="checkbox" checked={paymentForm.showCreditOnInvoice} onChange={e => set('showCreditOnInvoice', e.target.checked)} className="w-4 h-4 accent-amber-600" />
                Show credit detail on invoice to customer
              </label>
            </div>
          )}
          {/* Credit is real money owed back to a customer — never mint it silently. */}
          {(creditNeedsConfirm || warnings.length > 0) && (
            <label className="flex items-start gap-2 p-3 bg-gray-50 rounded-lg border border-gray-300 cursor-pointer text-sm">
              <input type="checkbox" checked={paymentForm.confirmCredit} onChange={e => set('confirmCredit', e.target.checked)} className="w-4 h-4 mt-0.5 accent-blue-600" />
              <span className="font-medium text-gray-700">
                {creditNeedsConfirm
                  ? <>I confirm <strong>{doc.clientName}</strong> really paid R{amountReceived.toFixed(2)} and that R{overpayment.toFixed(2)} should become credit on their account.</>
                  : <>I confirm R{amountReceived.toFixed(2)} is the correct amount received.</>}
              </span>
            </label>
          )}
          {shortfall > 0.005 && amountReceived > 0 && (
            <div className="p-3 bg-red-50 rounded-lg border border-red-200 text-sm text-red-600">
              R{shortfall.toFixed(2)} still outstanding — invoice will remain open.
            </div>
          )}
          <div>
            <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide block mb-1">Payment Method</label>
            <select value={paymentForm.paymentMethod} onChange={e => set('paymentMethod', e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400">
              <option>EFT</option><option>Card</option><option>Cash</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide block mb-1">Notes (optional)</label>
            <input type="text" value={paymentForm.notes} onChange={e => set('notes', e.target.value)} placeholder="e.g. EFT ref 123456" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400" />
          </div>
        </div>
        <div className="px-6 py-4 border-t flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 text-sm border border-gray-300 rounded-lg text-gray-600 hover:bg-gray-50">Cancel</button>
          <button onClick={handleSave} disabled={saving || blocked} title={blocked ? 'Tick the confirmation above to continue' : undefined} className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed font-semibold">{saving ? 'Saving…' : 'Save Payment'}</button>
        </div>
      </div>
    </div>
  )
}

// ─── Send Quote to Invoice Modal ────────────────────────────────────────────────

function SendToInvoiceModal({
  quote, openInvoices, onCreateNew, onAppend, onClose, busy,
}: {
  quote: OrderDocument
  openInvoices: OrderDocument[]
  onCreateNew: () => void
  onAppend: (target: OrderDocument) => void
  onClose: () => void
  busy: boolean
}) {
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b">
          <div>
            <h2 className="text-lg font-bold">Send to Invoice</h2>
            <p className="text-xs text-gray-400 mt-0.5">{quote.docNumber} · {quote.clientName}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 text-xl font-bold leading-none">✕</button>
        </div>
        <div className="overflow-y-auto flex-1 px-6 py-4 space-y-4">
          <button
            onClick={onCreateNew}
            disabled={busy}
            className="w-full text-left px-4 py-3 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 transition-colors disabled:opacity-60"
          >
            <p className="text-sm font-semibold text-indigo-700">+ Create New Invoice</p>
            <p className="text-xs text-indigo-500 mt-0.5">Convert this quote into a brand-new invoice</p>
          </button>

          {openInvoices.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Or add to an existing open invoice</p>
              <div className="space-y-2">
                {openInvoices.map((inv) => (
                  <button
                    key={inv.id}
                    onClick={() => onAppend(inv)}
                    disabled={busy}
                    className="w-full text-left px-4 py-3 rounded-lg border border-gray-200 hover:bg-gray-50 transition-colors disabled:opacity-60"
                  >
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-semibold text-gray-800">{inv.docNumber}</p>
                      <p className="text-sm font-semibold text-gray-800">{fmtPrice(docTotal(inv))}</p>
                    </div>
                    <div className="flex items-center justify-between mt-0.5">
                      <p className="text-xs text-gray-400">{fmtDate(inv.date || inv.createdAt)} · {inv.status}</p>
                      {docBalanceDue(inv) > 0.005 && <p className="text-xs text-red-500">Due {fmtPrice(docBalanceDue(inv))}</p>}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="px-6 py-4 border-t flex justify-end">
          <button onClick={onClose} className="px-4 py-2 text-sm border border-gray-300 rounded-lg text-gray-600 hover:bg-gray-50">Cancel</button>
        </div>
      </div>
    </div>
  )
}

// ─── Send Items (partial) from Sales Order to Invoice ─────────────────────────
// Pick individual SKUs off a Sales Order, choose how many of each, and send just those to a
// new or open invoice. What is sent comes off the Sales Order; the rest stays on it.

// Also used for Quotes ("Send Items to Invoice…" on a Quote). A Quote holds no stock, but it can
// hold a deposit: the deposit is split by the value of the lines — the share for the lines that
// go travels to the invoice, the rest stays on the Quote against the lines still on it.
function SendSOItemsModal({
  so, openInvoices, onSend, onClose, busy, docLabel = 'Sales Order', depositOnDoc = 0,
}: {
  so: OrderDocument
  openInvoices: OrderDocument[]
  onSend: (picks: Record<string, number>, target: OrderDocument | null, depositMove: number) => void
  onClose: () => void
  busy: boolean
  docLabel?: 'Sales Order' | 'Quote'
  /** Money already received on the document (amountPaid + creditApplied). Quotes only. */
  depositOnDoc?: number
}) {
  const lines = (so.lineItems || []).filter((li) => (li.qty || 0) > 0)
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [qtys, setQtys] = useState<Record<string, number>>(() => Object.fromEntries(lines.map((li) => [li.id, li.qty])))
  const [targetId, setTargetId] = useState<string>('new')
  const [depositOverride, setDepositOverride] = useState<string | null>(null)
  const picks: Record<string, number> = {}
  for (const li of lines) {
    const q = Math.floor(qtys[li.id] || 0)
    if (checked[li.id] && q > 0) picks[li.id] = Math.min(q, li.qty)
  }
  const pickCount = Object.keys(picks).length
  const pickTotal = lines.reduce((s, li) => s + (picks[li.id] ? lineAmt({ ...li, qty: picks[li.id] }) : 0), 0)
  const allChecked = lines.length > 0 && lines.every((li) => checked[li.id])
  const docSubtotal = lines.reduce((s, li) => s + lineAmt(li), 0)
  const sendingEverything = lines.length > 0 && lines.every((li) => picks[li.id] === li.qty)
  const autoDeposit = depositOnDoc <= 0.005 ? 0
    : sendingEverything ? depositOnDoc
    : docSubtotal > 0 ? Math.round(depositOnDoc * pickTotal / docSubtotal * 100) / 100 : 0
  const parsedOverride = depositOverride === null ? NaN : Number(depositOverride)
  const depositMove = depositOnDoc <= 0.005 ? 0
    : sendingEverything ? depositOnDoc
    : Number.isFinite(parsedOverride) ? Math.max(0, Math.min(depositOnDoc, Math.round(parsedOverride * 100) / 100))
    : autoDeposit
  const shortName = docLabel === 'Quote' ? 'Quote' : 'SO'
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b">
          <div>
            <h2 className="text-lg font-bold">Send Items to Invoice</h2>
            <p className="text-xs text-gray-400 mt-0.5">{so.docNumber} · {so.clientName} — ticked items move to the invoice, the rest stay on the {docLabel}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 text-xl font-bold leading-none">✕</button>
        </div>
        <div className="overflow-y-auto flex-1 px-6 py-4 space-y-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-gray-500 uppercase border-b">
                <th className="py-2 w-8 text-left">
                  <input type="checkbox" checked={allChecked} onChange={(e) => setChecked(Object.fromEntries(lines.map((li) => [li.id, e.target.checked])))} />
                </th>
                <th className="py-2 text-left">SKU / Description</th>
                <th className="py-2 text-center w-20">On {shortName}</th>
                <th className="py-2 text-center w-24">Send</th>
                <th className="py-2 text-right w-28">Total</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((li) => {
                const on = !!checked[li.id]
                const q = qtys[li.id] ?? li.qty
                return (
                  <tr key={li.id} className={`border-b border-gray-100 ${on ? 'bg-indigo-50/50' : ''}`}>
                    <td className="py-2">
                      <input type="checkbox" checked={on} onChange={(e) => setChecked((p) => ({ ...p, [li.id]: e.target.checked }))} />
                    </td>
                    <td className="py-2 pr-2 text-gray-800 cursor-pointer" onClick={() => setChecked((p) => ({ ...p, [li.id]: !on }))}>{li.description}</td>
                    <td className="py-2 text-center text-gray-500">{li.qty}</td>
                    <td className="py-2 text-center">
                      <input
                        type="number" min={1} max={li.qty} step={1} value={q}
                        disabled={!on}
                        onChange={(e) => {
                          const v = Math.max(0, Math.min(li.qty, Math.floor(Number(e.target.value) || 0)))
                          setQtys((p) => ({ ...p, [li.id]: v }))
                        }}
                        className="w-16 px-2 py-1 border border-gray-300 rounded text-center disabled:bg-gray-50 disabled:text-gray-300"
                      />
                    </td>
                    <td className="py-2 text-right text-gray-700">{on && picks[li.id] ? fmtPrice(lineAmt({ ...li, qty: picks[li.id] })) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>

          {depositOnDoc > 0.005 && (
            <div className="rounded-lg border border-yellow-300 bg-yellow-50 px-4 py-3 space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="font-semibold text-yellow-800">Deposit paid on {so.docNumber}</span>
                <span className="font-semibold text-yellow-800">{fmtPrice(depositOnDoc)}</span>
              </div>
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-gray-700">Goes to the invoice with these items</span>
                <span className="flex items-center gap-2">
                  {depositOverride !== null && Math.abs(depositMove - autoDeposit) > 0.005 && (
                    <button type="button" onClick={() => setDepositOverride(null)} className="text-xs text-indigo-600 hover:underline">auto {fmtPrice(autoDeposit)}</button>
                  )}
                  <span className="text-gray-500">R</span>
                  <input
                    type="number" min={0} max={depositOnDoc} step={0.01}
                    value={depositOverride ?? autoDeposit.toFixed(2)}
                    disabled={pickCount === 0 || sendingEverything}
                    title={sendingEverything ? 'Every item is going, so the whole deposit goes with them' : undefined}
                    onChange={(e) => setDepositOverride(e.target.value)}
                    className="w-28 px-2 py-1 border border-gray-300 rounded text-right disabled:bg-gray-50 disabled:text-gray-300"
                  />
                </span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-gray-700">Stays on {so.docNumber} for the remaining items</span>
                <span className="text-gray-800">{fmtPrice(Math.max(0, depositOnDoc - depositMove))}</span>
              </div>
              <p className="text-xs text-gray-500">Split by the value of the items: {fmtPrice(pickTotal)} of {fmtPrice(docSubtotal)}. Edit the amount to allocate it differently.</p>
            </div>
          )}

          <div>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Send to</p>
            <div className="space-y-2">
              <label className={`flex items-center gap-3 px-4 py-2.5 rounded-lg border cursor-pointer ${targetId === 'new' ? 'border-indigo-400 bg-indigo-50' : 'border-gray-200'}`}>
                <input type="radio" checked={targetId === 'new'} onChange={() => setTargetId('new')} />
                <span className="text-sm font-semibold text-indigo-700">+ Create New Invoice</span>
              </label>
              {openInvoices.map((inv) => (
                <label key={inv.id} className={`flex items-center gap-3 px-4 py-2.5 rounded-lg border cursor-pointer ${targetId === inv.id ? 'border-indigo-400 bg-indigo-50' : 'border-gray-200'}`}>
                  <input type="radio" checked={targetId === inv.id} onChange={() => setTargetId(inv.id)} />
                  <span className="text-sm font-semibold text-gray-800">{inv.docNumber}</span>
                  <span className="text-xs text-gray-400">{fmtDate(inv.date || inv.createdAt)} · {inv.status}</span>
                  <span className="ml-auto text-sm text-gray-700">{fmtPrice(docTotal(inv))}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
        <div className="px-6 py-4 border-t flex items-center justify-between gap-3">
          <span className="text-sm text-gray-500">{pickCount} line(s) · {fmtPrice(pickTotal)}</span>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-4 py-2 text-sm border border-gray-300 rounded-lg text-gray-600 hover:bg-gray-50">Cancel</button>
            <button
              onClick={() => onSend(picks, targetId === 'new' ? null : (openInvoices.find((i) => i.id === targetId) || null), depositMove)}
              disabled={busy || pickCount === 0}
              className="px-4 py-2 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50"
            >
              {busy ? 'Sending…' : 'Send to Invoice'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Actions Dropdown ──────────────────────────────────────────────────────────

type ActionItem =
  | { label: string; icon?: React.ReactNode; onClick: () => void; className?: string; disabled?: boolean }
  | 'separator'

function ActionsDropdown({ items }: { items: ActionItem[] }) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const { menuRef, menuStyle } = useAnchoredMenu<HTMLButtonElement, HTMLDivElement>(open, { anchor: btnRef, align: 'right' })
  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !btnRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open, menuRef])
  function handleToggle() {
    setOpen((v) => !v)
  }
  return (
    <div className="relative inline-block" onClick={(e) => e.stopPropagation()}>
      <button ref={btnRef} onClick={handleToggle} className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-gray-300 rounded-lg bg-white text-gray-700 hover:bg-gray-50 shadow-sm whitespace-nowrap">
        Actions <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
      </button>
      {open && (
        <div ref={menuRef} style={menuStyle} className="z-[200] bg-white border border-gray-200 rounded-xl shadow-xl py-1 min-w-[170px] overflow-y-auto overscroll-contain">
          {items.map((item, i) =>
            item === 'separator' ? (
              <div key={i} className="border-t border-gray-100 my-1" />
            ) : (
              <button key={i} onClick={() => { item.onClick(); setOpen(false) }} disabled={item.disabled}
                className={`w-full text-left flex items-center gap-2.5 px-4 py-2 text-sm hover:bg-gray-50 disabled:opacity-40 ${item.className || 'text-gray-700'}`}>
                {item.icon && <span className="flex-shrink-0 w-4">{item.icon}</span>}
                {item.label}
              </button>
            )
          )}
        </div>
      )}
    </div>
  )
}

// ─── Confirm Delete Modal ────────────────────────────────────────────────────

function ConfirmDeleteModal({ label, onConfirm, onClose }: { label: string; onConfirm: () => void | Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="fixed inset-0 bg-black/40 z-[300] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl max-w-sm w-full p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <div className="flex-shrink-0 w-10 h-10 rounded-full bg-red-100 flex items-center justify-center text-red-600">
            <IconTrash />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-gray-900">Delete this document?</h3>
            <p className="text-sm text-gray-500 mt-1 break-words">{label}</p>
            <p className="text-xs text-gray-400 mt-1">This action cannot be undone.</p>
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-6">
          <button onClick={onClose} className="px-4 py-2 text-sm border border-gray-300 rounded-lg text-gray-600 hover:bg-gray-50">Cancel</button>
          <button
            disabled={busy}
            onClick={async () => { setBusy(true); await onConfirm(); setBusy(false); onClose() }}
            className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50"
          >
            {busy ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Main Page ─────────────────────────────────────────────────────────────────

function OrdersPageInner() {
  // Mark as Paid is the main Admin's signature: it means the bank account has been checked
  // and the funds are really there, which is what makes the document safe to archive. Nobody
  // else gets to make that call, so the item is hidden from staff. role is 'admin' only for
  // the single built-in Admin account — every account created in User Accounts is 'staff' by
  // type, so there is no second admin to leak through. The API enforces the same rule; this
  // only keeps staff from being offered something the server would refuse.
  const { role } = useAdminAuth()
  const isMainAdmin = role === 'admin'
  const searchParams = useSearchParams()
  const [backorders, setBackorders] = useState<Backorder[]>([])
  const [documents, setDocuments] = useState<OrderDocument[]>([])
  const [template, setTemplate] = useState<OrderTemplate>(DEFAULT_TEMPLATE)
  const [clients, setClients] = useState<ClientContact[]>([])
  const [loading, setLoading] = useState(true)
  const initialTab = (['backorders', 'quotes', 'salesorders', 'invoices'] as Tab[]).find(t => t === searchParams.get('tab')) ?? 'backorders'
  const [tab, setTab] = useState<Tab>(initialTab)
  const [docSortBy, setDocSortBy] = useState<string>('date')
  const [docSortDir, setDocSortDir] = useState<'asc' | 'desc'>('desc')
  const { widths: docColW, setWidth: setDocWidth } = useColumnResize('orders-docs', {
    docNumber: 100, date: 90, client: 150, description: 160, total: 90, status: 90, paymentType: 110, source: 90,
  })
  const docTableRef = useRef<HTMLDivElement>(null)
  const DOC_COLS = ['docNumber', 'date', 'client', 'description', 'total', 'status', 'paymentType', 'source'] as const
  const DOC_COL_DEFAULTS: Record<string, number> = { docNumber: 100, date: 90, client: 150, description: 160, total: 90, status: 90, paymentType: 110, source: 90 }
  // Actions column width. Starts at 84px; Fit measures the real Actions button and
  // header, so a bigger font (Theme settings) never cuts the button off.
  const [docActionsW, setDocActionsW] = useState(84)
  const measureDocActionsW = () => {
    let w = 84
    docTableRef.current?.querySelectorAll<HTMLElement>('[data-doc-actions]').forEach((cell) => {
      const inner = cell.firstElementChild as HTMLElement | null
      if (!inner) return
      const cs = getComputedStyle(cell)
      w = Math.max(w, Math.ceil(inner.scrollWidth + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 4))
    })
    return w
  }
  const getDocContainerW = () => docTableRef.current?.offsetWidth ?? 1200
  const cappedDocWidth = (col: string, w: number) => {
    const other = DOC_COLS.filter(c => c !== col).reduce((s, c) => s + (docColW[c] ?? DOC_COL_DEFAULTS[c]), 0) + docActionsW
    return Math.min(Math.max(40, w), Math.max(40, getDocContainerW() - other))
  }
  const autoFitDocCols = () => {
    const actionsW = measureDocActionsW()
    setDocActionsW(actionsW)
    const available = getDocContainerW() - actionsW
    const total = DOC_COLS.reduce((s, c) => s + DOC_COL_DEFAULTS[c], 0)
    DOC_COLS.forEach(c => setDocWidth(c, Math.max(40, Math.floor(available * (DOC_COL_DEFAULTS[c] / total)))))
  }
  const [showTemplate, setShowTemplate] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [showPL, setShowPL] = useState(true)
  const [compileDocType, setCompileDocType] = useState<DocType>('quote')
  const [compileClient, setCompileClient] = useState<{ name: string; email: string; phone: string; address: string; items: LineItem[] } | null>(null)
  // Groups the user has explicitly opened — starts empty (all collapsed). Never reset on focus reload.
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  const [viewData, setViewData] = useState<DocViewData | null>(null)
  const [allBankAccounts, setAllBankAccounts] = useState<BankAccount[]>([])
  const [editDocState, setEditDocState] = useState<OrderDocument | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<{ label: string; onConfirm: () => void | Promise<void> } | null>(null)
  const [checkedBoIds, setCheckedBoIds] = useState<Set<string>>(new Set())
  const [pendingCompile, setPendingCompile] = useState<{ ids: string[]; docType: DocType } | null>(null)
  const [syncingInventory, setSyncingInventory] = useState(false)
  const [syncResult, setSyncResult] = useState<string | null>(null)
  const [renumberingSODocs, setRenumberingSODocs] = useState(false)
  const [renumberSOResult, setRenumberSOResult] = useState<string | null>(null)
  const [renumberingQuotes, setRenumberingQuotes] = useState(false)
  const [renumberQuotesResult, setRenumberQuotesResult] = useState<string | null>(null)
  const [shippingEnabled, setShippingEnabled] = useState(true)
  const [stockDeductionEnabled, setStockDeductionEnabled] = useState(true)
  const [showArchive, setShowArchive] = useState(false)
  const [showBin, setShowBin] = useState(false)
  const [binDocs, setBinDocs] = useState<any[]>([])
  const [binLoading, setBinLoading] = useState(false)
  const [clientSearch, setClientSearch] = useState('')
  const [clientViewSearch, setClientViewSearch] = useState('')
  const [docPageSize, setDocPageSize] = useState(50)
  const [docPage, setDocPage] = useState(1)
  const [packingListResult, setPackingListResult] = useState<string | null>(null)
  const [driveUploading, setDriveUploading] = useState<string | null>(null) // doc.id being uploaded
  const [soToInvoiceResult, setSoToInvoiceResult] = useState<string | null>(null)
  const [stickyError, setStickyError] = useState<string | null>(null)
  useEffect(() => {
    if (soToInvoiceResult && soToInvoiceResult.startsWith('Error')) setStickyError(soToInvoiceResult)
  }, [soToInvoiceResult])
  const [inventoryMsg, setInventoryMsg] = useState<string | null>(null)
  const [paymentModal, setPaymentModal] = useState<OrderDocument | null>(null)
  const [clientCreditBalance, setClientCreditBalance] = useState(0)
  const [creditBalances, setCreditBalances] = useState<Record<string, number>>({})
  const [paymentForm, setPaymentForm] = useState<PaymentFormState>({ amountReceived: '', creditApplied: '', useCredit: false, showCreditOnInvoice: false, paymentMethod: 'EFT', notes: '', confirmCredit: false })
  const [sendToInvoiceQuote, setSendToInvoiceQuote] = useState<OrderDocument | null>(null)
  const [appendingToInvoice, setAppendingToInvoice] = useState(false)
  const [sendSOItems, setSendSOItems] = useState<OrderDocument | null>(null)
  const [sendingSOItems, setSendingSOItems] = useState(false)
  const [sendQuoteItems, setSendQuoteItems] = useState<OrderDocument | null>(null)

  // Partial Sales Order → Invoice. Stock: on a Sales Order that already deducted (stockDeducted
  // true), shrinking its lines makes the server hand those units back, and the invoice then
  // takes them again with the normal Rule 1 check — net zero, and both moves are logged. On an
  // un-deducted SO the SO patch skips stock entirely and the invoice deducts as normal. If the
  // invoice step fails, the SO is put back exactly as it was.
  const handleSendSOItemsToInvoice = async (listSO: OrderDocument, picks: Record<string, number>, target: OrderDocument | null) => {
    setSendingSOItems(true)
    const flash = (msg: string, ms = 8000) => { setSoToInvoiceResult(msg); setTimeout(() => setSoToInvoiceResult(null), ms) }
    try {
      const allRaw: any[] = await fetch('/api/admin/orders/documents').then((r) => r.ok ? r.json() : []).catch(() => [])
      const all = Array.isArray(allRaw) ? allRaw : []
      const so: OrderDocument = all.find((d: any) => d.id === listSO.id) || listSO
      const origLines: LineItem[] = so.lineItems || []
      const moved: LineItem[] = []
      const remaining: LineItem[] = []
      for (const li of origLines) {
        const want = picks[li.id] || 0
        const send = Math.min(want, li.qty || 0)
        if (want > (li.qty || 0)) { flash(`Error: ${so.docNumber} now has only ${li.qty} of "${li.description}" — nothing has been changed.`); return }
        if (send > 0) moved.push({ ...li, id: `li_${Date.now()}_${moved.length}_${Math.random().toString(36).slice(2, 6)}`, qty: send })
        if ((li.qty || 0) - send > 0) remaining.push({ ...li, qty: (li.qty || 0) - send })
      }
      if (moved.length === 0) { flash(`Error: none of the picked lines are on ${so.docNumber} any more — nothing has been changed.`); return }
      // An archived/rejected SO is inert on the server — shrinking it would NOT hand its stock
      // back, so the invoice would take the same units a second time.
      if (['archived', 'rejected'].includes(so.status)) { flash(`Error: ${so.docNumber} is ${so.status} — restore it to active before invoicing it. Nothing has been changed.`); return }
      // Everything is leaving the SO: its money, discount and shipping go with it (Rules 28 + 45),
      // or a deposit taken on it is billed again on the invoice.
      const sendingAll = remaining.length === 0
      const soAny = so as any
      const soNote = [`Items from ${so.docNumber}`, sendingAll ? soAny.notes : ''].filter(Boolean).join('\n')

      // Rule 1 exception — an SO that already reserved its stock hands that reservation to the
      // invoice: the SO keeps its deduction (skipStockAdjust) and the invoice takes it over
      // (stockAlreadyReserved + stockTransferred) instead of releasing it and selling again.
      // Releasing first meant any SO on stock that has not landed (shelf 0, SO at -1) failed
      // the invoice's shortfall check and rolled back. Only when the receiving invoice itself
      // carries a deduction — a legacy un-deducted invoice would deduct its whole list again.
      const freshTargetPre: any = target ? (all.find((d: any) => d.id === target.id) || target) : null
      const transferStock = !!(so as any).stockDeducted && (!freshTargetPre || freshTargetPre.stockDeducted !== false)
      const soSkipStock = !(so as any).stockDeducted || transferStock
      const patchSO = (items: LineItem[]) => fetch(`/api/admin/orders/documents/${so.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lineItems: items, ...(soSkipStock ? { skipStockAdjust: true } : {}) }),
      })

      // 1 — take the items off the Sales Order (frees their stock on a deducted SO).
      const soRes = await patchSO(remaining)
      if (!soRes.ok) { const e = await soRes.json().catch(() => ({})); flash(`Error: ${e.error || soRes.status} — nothing has been changed.`); return }
      const updatedSO = await soRes.json()
      setDocuments((prev) => prev.map((d) => d.id === updatedSO.id ? updatedSO : d))

      // 2 — put them on the invoice.
      let invRes: Response
      let invNumber: string
      let freshTarget: any = null
      if (target) {
        freshTarget = all.find((d: any) => d.id === target.id) || target
        invNumber = freshTarget.docNumber
        const patchBody: Record<string, any> = { appendLineItems: moved, ...(transferStock ? { stockAlreadyReserved: true, skipStockAdjust: true } : {}) }
        const pct = freshTarget.depositPct || 0
        if (freshTarget.preOrderDeposit && pct > 0) {
          const merged = [...(freshTarget.lineItems || []), ...moved]
          const sub = merged.reduce((s: number, li: LineItem) => s + lineAmt(li), 0)
          const tot = sub - sub * (freshTarget.discountPct || 0) / 100 + (freshTarget.shippingCost || 0)
          patchBody.depositPaid = Math.round(tot * pct / 100 * 100) / 100
        }
        patchBody.notes = [freshTarget.notes, soNote].filter(Boolean).join('\n')
        if (sendingAll && ((soAny.amountPaid || 0) > 0.005 || (soAny.creditApplied || 0) > 0.005)) {
          patchBody.amountPaid = (freshTarget.amountPaid || 0) + (soAny.amountPaid || 0)
          patchBody.creditApplied = (freshTarget.creditApplied || 0) + (soAny.creditApplied || 0)
          patchBody.payments = [...(freshTarget.payments || []), ...(soAny.payments || [])]
        }
        if (sendingAll && soAny.sourceQuoteNumber) patchBody.sourceQuoteNumber = mergeQuoteRefs(freshTarget.sourceQuoteNumber, soAny.sourceQuoteNumber)
        patchBody.sourceSalesOrderNumber = mergeQuoteRefs(freshTarget.sourceSalesOrderNumber, so.docNumber)
        // Invoice with no bank chosen picks up the Sales Order's; one already set is never overwritten.
        if (!freshTarget.bankAccountId && soAny.bankAccountId) patchBody.bankAccountId = soAny.bankAccountId
        invRes = await fetch(`/api/admin/orders/documents/${target.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patchBody) })
      } else {
        const nums = all
          .filter((d: any) => d.type === 'invoice')
          .map((d: any) => { const m = /^INV(\d+)$/.exec(d.docNumber || ''); return m ? parseInt(m[1], 10) : 0 })
          .filter((n: number) => n > 0)
        invNumber = `INV${String((nums.length > 0 ? Math.max(...nums) : 25) + 1).padStart(4, '0')}`
        invRes = await fetch('/api/admin/orders/documents', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'invoice',
            docNumber: invNumber,
            date: new Date().toISOString().split('T')[0],
            clientName: so.clientName || 'Unknown',
            clientEmail: so.clientEmail || '',
            clientPhone: so.clientPhone || '',
            clientAddress: so.clientAddress || '',
            lineItems: moved,
            notes: soNote,
            terms: so.terms || '',
            status: 'draft',
            depositMode: false,
            ...(transferStock ? { stockAlreadyReserved: true, stockTransferred: true } : {}),
            sourceQuoteNumber: soAny.sourceQuoteNumber || '',
            sourceSalesOrderNumber: so.docNumber || '',
            bankAccountId: soAny.bankAccountId || '',
            ...(sendingAll ? {
              discountPct: soAny.discountPct || 0,
              shippingMethod: soAny.shippingMethod || '',
              shippingCost: soAny.shippingCost || 0,
              trackingNumber: soAny.trackingNumber || '',
              amountPaid: soAny.amountPaid || 0,
              creditApplied: soAny.creditApplied || 0,
              overpaymentCredit: soAny.overpaymentCredit || 0,
              showCreditOnInvoice: soAny.showCreditOnInvoice || false,
              payments: soAny.payments || [],
            } : {}),
          }),
        })
      }

      const invOk = invRes.ok
      const inv = invOk ? await invRes.json().catch(() => null) : null
      const expected = (freshTarget?.lineItems?.length || 0) + moved.length
      if (!invOk || !inv?.id || (inv.lineItems || []).length < expected) {
        const e = invOk ? {} : await invRes.json().catch(() => ({}))
        // Put the Sales Order back exactly as it was.
        const back = await patchSO(origLines)
        if (back.ok) { const b = await back.json(); setDocuments((prev) => prev.map((d) => d.id === b.id ? b : d)) }
        flash(back.ok
          ? `Error: ${(e as any).error || `${invNumber} did not accept the items`} — ${so.docNumber} has been restored, nothing lost.`
          : `Error: ${(e as any).error || invRes.status} — AND ${so.docNumber} could not be restored. Check ${so.docNumber} lines.`, 15000)
        return
      }
      setDocuments((prev) => target ? prev.map((d) => d.id === inv.id ? inv : d) : [inv, ...prev])

      // 3 — record the Invoice on the Sales Order ("INV:" under its doc #); everything sent: file the empty Sales Order.
      const linkedInvoiceNumber = mergeQuoteRefs(soAny.linkedInvoiceNumber, invNumber)
      const ar = await fetch(`/api/admin/orders/documents/${so.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ linkedInvoiceNumber, ...(remaining.length === 0 ? { status: 'archived' } : {}) }) })
      if (ar.ok) setDocuments((prev) => prev.map((d) => d.id === so.id ? { ...d, linkedInvoiceNumber, ...(remaining.length === 0 ? { status: 'archived' as const } : {}) } : d))
      const units = moved.reduce((s, li) => s + li.qty, 0)
      flash(`✓ ${units} unit(s) from ${so.docNumber} → ${invNumber}${remaining.length === 0 ? ` (${so.docNumber} empty, archived)` : ''}`, 6000)
      setSendSOItems(null)
    } catch (e: any) {
      flash(`Error: ${e?.message || 'unknown'}`)
    } finally {
      setSendingSOItems(false)
    }
  }

  // Partial Quote → Invoice. Ticked lines (and qtys) leave the Quote for a new or open invoice;
  // the rest stay on the Quote, which stays open. A Quote holds no stock, so the invoice
  // deducts as normal (Rule 1 shortfall check applies). Money already paid on the Quote is
  // split: depositMove (auto = deposit × value sent ÷ Quote subtotal, editable in the modal)
  // goes to the invoice with the items, the remainder stays on the Quote against what is left.
  // amountPaid, creditApplied and every payments[] entry are scaled by the same ratio, so both
  // payment histories still add up to their Amount Paid. Sending every line in full takes the
  // ordinary Send to Invoice path instead (whole deposit, Quote archived, all cards relinked).
  // The Quote is changed first; if the invoice step fails it is put back exactly as it was.
  const handleSendQuoteItemsToInvoice = async (listQuote: OrderDocument, picks: Record<string, number>, target: OrderDocument | null, depositMove: number) => {
    setSendingSOItems(true)
    const flash = (msg: string, ms = 8000) => { setSoToInvoiceResult(msg); setTimeout(() => setSoToInvoiceResult(null), ms) }
    const round2 = (n: number) => Math.round(n * 100) / 100
    try {
      const allRaw: any[] = await fetch('/api/admin/orders/documents').then((r) => r.ok ? r.json() : []).catch(() => [])
      const all = Array.isArray(allRaw) ? allRaw : []
      const quote: OrderDocument = all.find((d: any) => d.id === listQuote.id) || listQuote
      const qa = quote as any
      if (['archived', 'rejected'].includes(quote.status)) { flash(`Error: ${quote.docNumber} is ${quote.status} — nothing has been changed.`); return }
      const origLines: LineItem[] = quote.lineItems || []
      const moved: LineItem[] = []
      const remaining: LineItem[] = []
      for (const li of origLines) {
        const want = picks[li.id] || 0
        if (want > (li.qty || 0)) { flash(`Error: ${quote.docNumber} now has only ${li.qty} of "${li.description}" — nothing has been changed.`); return }
        if (want > 0) moved.push({ ...li, id: `li_${Date.now()}_${moved.length}_${Math.random().toString(36).slice(2, 6)}`, qty: want })
        if ((li.qty || 0) - want > 0) remaining.push({ ...li, qty: (li.qty || 0) - want })
      }
      if (moved.length === 0) { flash(`Error: none of the picked lines are on ${quote.docNumber} any more — nothing has been changed.`); return }

      // Everything is going: the existing full conversion already carries the whole deposit,
      // shipping and discount, archives the Quote and relinks every dashboard card (Rule 60).
      if (remaining.length === 0) {
        if (target) await handleAppendQuoteToInvoice(quote, target)
        else await handleConvertQuote(quote, 'invoice')
        setSendQuoteItems(null)
        return
      }

      // ── Split the money ──
      const paid = qa.amountPaid || 0
      const credit = qa.creditApplied || 0
      const deposit = paid + credit
      const move = deposit > 0.005 ? Math.max(0, Math.min(deposit, round2(depositMove || 0))) : 0
      const ratio = deposit > 0.005 ? move / deposit : 0
      const movedPaid = round2(paid * ratio)
      const movedCredit = round2(credit * ratio)
      const pays: DocPaymentEntry[] = Array.isArray(qa.payments) ? qa.payments : []
      const movedPays: DocPaymentEntry[] = pays.map((p) => ({ ...p, amountPaid: round2((p.amountPaid || 0) * ratio), creditApplied: round2((p.creditApplied || 0) * ratio) }))
      // Rounding: push the odd cent onto the biggest entry so the moved history sums to the
      // moved total — but only where the history already matched the total to begin with.
      for (const key of ['amountPaid', 'creditApplied'] as const) {
        const want = key === 'amountPaid' ? movedPaid : movedCredit
        const orig = key === 'amountPaid' ? paid : credit
        const origSum = pays.reduce((s, p) => s + (p[key] || 0), 0)
        if (movedPays.length === 0 || Math.abs(origSum - orig) > 0.01) continue
        const diff = round2(want - movedPays.reduce((s, p) => s + (p[key] || 0), 0))
        if (Math.abs(diff) < 0.005) continue
        let big = 0
        movedPays.forEach((p, i) => { if ((p[key] || 0) > (movedPays[big][key] || 0)) big = i })
        movedPays[big] = { ...movedPays[big], [key]: round2((movedPays[big][key] || 0) + diff) }
      }
      const keptPays = pays
        .map((p, i) => ({ ...p, amountPaid: round2((p.amountPaid || 0) - (movedPays[i].amountPaid || 0)), creditApplied: round2((p.creditApplied || 0) - (movedPays[i].creditApplied || 0)) }))
        .filter((p, i) => ((pays[i].amountPaid || 0) <= 0.005 && (pays[i].creditApplied || 0) <= 0.005) || (p.amountPaid || 0) > 0.005 || (p.creditApplied || 0) > 0.005)
      const invPays = tagPaymentsFromQuote(movedPays.filter((p) => (p.amountPaid || 0) > 0.005 || (p.creditApplied || 0) > 0.005), quote.docNumber)
      const depositNote = move > 0.005 ? quoteDepositNote({ docNumber: quote.docNumber, amountPaid: movedPaid, creditApplied: movedCredit }) : null
      const invNote = [`Items from ${quote.docNumber}`, depositNote].filter(Boolean).join('\n')

      // ── 1 — take the items (and their share of the deposit) off the Quote ──
      const quotePatch: Record<string, any> = { lineItems: remaining }
      const quoteRestore: Record<string, any> = { lineItems: origLines }
      if (move > 0.005) {
        Object.assign(quotePatch, { amountPaid: round2(paid - movedPaid), creditApplied: round2(credit - movedCredit), payments: keptPays })
        Object.assign(quoteRestore, { amountPaid: paid, creditApplied: credit, payments: pays })
      }
      // A deposit-mode Quote's depositPaid is the deposit DUE — keep it in step with what is left.
      const qPct = qa.depositPct || 0
      if ((qa.depositMode || qa.preOrderDeposit) && qPct > 0) {
        quotePatch.depositPaid = round2(documentTotal({ ...qa, lineItems: remaining }) * qPct / 100)
        quoteRestore.depositPaid = qa.depositPaid || 0
      }
      const patchQuote = (body: Record<string, any>) => fetch(`/api/admin/orders/documents/${quote.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const qRes = await patchQuote(quotePatch)
      if (!qRes.ok) { const e = await qRes.json().catch(() => ({})); flash(`Error: ${e.error || qRes.status} — nothing has been changed.`); return }
      const updatedQuote = await qRes.json()
      setDocuments((prev) => prev.map((d) => d.id === updatedQuote.id ? updatedQuote : d))

      // ── 2 — put them on the invoice ──
      let invRes: Response
      let invNumber: string
      let freshTarget: any = null
      if (target) {
        freshTarget = all.find((d: any) => d.id === target.id) || target
        invNumber = freshTarget.docNumber
        const patchBody: Record<string, any> = { appendLineItems: moved }
        const pct = freshTarget.depositPct || 0
        if (freshTarget.preOrderDeposit && pct > 0) {
          patchBody.depositPaid = round2(documentTotal({ ...freshTarget, lineItems: [...(freshTarget.lineItems || []), ...moved] }) * pct / 100)
        }
        patchBody.notes = [freshTarget.notes, invNote].filter(Boolean).join('\n')
        if (move > 0.005) {
          patchBody.amountPaid = round2((freshTarget.amountPaid || 0) + movedPaid)
          patchBody.creditApplied = round2((freshTarget.creditApplied || 0) + movedCredit)
          patchBody.payments = [...(freshTarget.payments || []), ...invPays]
        }
        patchBody.sourceQuoteNumber = mergeQuoteRefs(freshTarget.sourceQuoteNumber, quote.docNumber)
        if (!freshTarget.bankAccountId && qa.bankAccountId) patchBody.bankAccountId = qa.bankAccountId
        invRes = await fetch(`/api/admin/orders/documents/${target.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patchBody) })
      } else {
        const nums = all
          .filter((d: any) => d.type === 'invoice')
          .map((d: any) => { const m = /^INV(\d+)$/.exec(d.docNumber || ''); return m ? parseInt(m[1], 10) : 0 })
          .filter((n: number) => n > 0)
        invNumber = `INV${String((nums.length > 0 ? Math.max(...nums) : 25) + 1).padStart(4, '0')}`
        invRes = await fetch('/api/admin/orders/documents', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'invoice',
            docNumber: invNumber,
            date: new Date().toISOString().split('T')[0],
            clientName: quote.clientName || 'Unknown',
            clientEmail: quote.clientEmail || '',
            clientPhone: quote.clientPhone || '',
            clientAddress: quote.clientAddress || '',
            lineItems: moved,
            notes: invNote,
            terms: quote.terms || '',
            status: 'draft',
            depositMode: false,
            // The Quote's discount % applies to these lines too; shipping stays on the Quote
            // with the rest of the order.
            discountPct: qa.discountPct || 0,
            sourceQuoteNumber: quote.docNumber,
            bankAccountId: qa.bankAccountId || '',
            amountPaid: movedPaid,
            creditApplied: movedCredit,
            payments: invPays,
          }),
        })
      }

      const invOk = invRes.ok
      const inv = invOk ? await invRes.json().catch(() => null) : null
      const expected = (freshTarget?.lineItems?.length || 0) + moved.length
      if (!invOk || !inv?.id || (inv.lineItems || []).length < expected) {
        const e = invOk ? {} : await invRes.json().catch(() => ({}))
        const back = await patchQuote(quoteRestore)
        if (back.ok) { const b = await back.json(); setDocuments((prev) => prev.map((d) => d.id === b.id ? b : d)) }
        flash(back.ok
          ? `Error: ${(e as any).error || `${invNumber} did not accept the items`} — ${quote.docNumber} has been restored, nothing lost.`
          : `Error: ${(e as any).error || invRes.status} — AND ${quote.docNumber} could not be restored. Check ${quote.docNumber} lines and payments.`, 15000)
        return
      }
      setDocuments((prev) => target ? prev.map((d) => d.id === inv.id ? inv : d) : [inv, ...prev])

      // ── 3 — record the Invoice on the Quote ("INV:" under its doc #) ──
      const linkedInvoiceNumber = mergeQuoteRefs(qa.linkedInvoiceNumber, invNumber)
      const ar = await patchQuote({ linkedInvoiceNumber })
      if (ar.ok) setDocuments((prev) => prev.map((d) => d.id === quote.id ? { ...d, linkedInvoiceNumber } as any : d))

      // Rule 60 — Pre-Order Dashboard cards follow only the SKUs that left the Quote in full;
      // the Quote is still open, so cards for what remains keep its number.
      const goneSkus = Array.from(new Set(origLines
        .filter((li) => (picks[li.id] || 0) >= (li.qty || 0))
        .map((li) => splitSkuTitle(li.description).sku)
        .filter(Boolean)))
      if (goneSkus.length > 0) {
        const relink = { fromDocId: quote.id, fromDocNumber: quote.docNumber, toDocId: inv.id, toDocNumber: invNumber, skus: goneSkus }
        await fetch('/api/admin/preorder-dashboard/relink', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(relink) }).catch(() => {})
        try { localStorage.setItem('preorder-doc-relinked', JSON.stringify({ ...relink, t: Date.now() })) } catch {}
      }

      const units = moved.reduce((s, li) => s + li.qty, 0)
      flash(`✓ ${units} unit(s) from ${quote.docNumber} → ${invNumber}${move > 0.005 ? ` with ${fmtPrice(move)} deposit (${fmtPrice(round2(deposit - move))} stays on ${quote.docNumber})` : ''}`, 8000)
      setSendQuoteItems(null)
    } catch (e: any) {
      flash(`Error: ${e?.message || 'unknown'}`)
    } finally {
      setSendingSOItems(false)
    }
  }

  const handleAppendQuoteToInvoice = async (quote: OrderDocument, target: OrderDocument) => {
    setAppendingToInvoice(true)
    try {
      const newItems = quote.lineItems.map((li, i) => ({ ...li, id: `li_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}` }))
      // Re-read the invoice. The copy in the page's list may be minutes old, and writing a
      // whole array built from it silently drops anything added since — the lines are
      // appended server-side so nothing can land between the read and the write.
      const freshList: any[] = await fetch('/api/admin/orders/documents').then((r) => r.json()).catch(() => [])
      const fresh: any = (Array.isArray(freshList) ? freshList : []).find((d: any) => d.id === target.id) || target
      const mergedItems = [...(fresh.lineItems || []), ...newItems]
      const patchBody: Record<string, any> = { appendLineItems: newItems }
      // Merging line items changes the subtotal — recompute the stored deposit so it doesn't go
      // stale relative to the new total (View/Print/Email/PDF read this field directly).
      const targetDepositPct = fresh.depositPct || 0
      if (fresh.preOrderDeposit && targetDepositPct > 0) {
        const newSubtotal = mergedItems.reduce((s, li) => s + lineAmt(li), 0)
        const newDiscAmt = newSubtotal * (fresh.discountPct || 0) / 100
        const newTotal = newSubtotal - newDiscAmt + (fresh.shippingCost || 0)
        patchBody.depositPaid = Math.round(newTotal * targetDepositPct / 100 * 100) / 100
      }
      // Payments taken on the quote must survive the merge, or money the customer has already
      // paid vanishes and they are billed for it again. amountPaid and creditApplied add up;
      // the two payment histories concatenate so every line still shows on the invoice.
      const quotePaid = (quote as any).amountPaid || 0
      const quoteCredit = (quote as any).creditApplied || 0
      if (quotePaid > 0.005 || quoteCredit > 0.005) {
        patchBody.amountPaid = (fresh.amountPaid || 0) + quotePaid
        patchBody.creditApplied = (fresh.creditApplied || 0) + quoteCredit
        // Stamped with the Quote they came off, or the invoice shows unexplained deposits
        // once several Quotes have been consolidated onto it.
        patchBody.payments = [...(fresh.payments || []), ...tagPaymentsFromQuote((quote as any).payments, quote.docNumber)]
        // Same Notes line the Pre-Order Dashboard writes, so the customer sees which Quote
        // each deposit came from whichever page did the merge.
        patchBody.notes = [fresh.notes, quoteDepositNote(quote as any)].filter(Boolean).join('\n')
      }
      // Rule 28 — the audit trail must name EVERY source Quote, not just the one that
      // created the invoice, so "Quote Ref:" grows with each merge.
      patchBody.sourceQuoteNumber = mergeQuoteRefs(fresh.sourceQuoteNumber, quote.docNumber)
      // Invoice with no bank chosen picks up the Quote's; one already set is never overwritten.
      if (!(fresh as any).bankAccountId && (quote as any).bankAccountId) patchBody.bankAccountId = (quote as any).bankAccountId
      const res = await fetch(`/api/admin/orders/documents/${target.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patchBody),
      })
      if (!res.ok) {
        const e = await res.json().catch(() => ({}))
        setSoToInvoiceResult(`Error: ${e.error || res.status} — nothing has been changed.`)
        setTimeout(() => setSoToInvoiceResult(null), 8000)
        setAppendingToInvoice(false)
        return
      }
      {
        const updated = await res.json()
        // A 200 does not prove the goods landed. An append that arrives empty is a valid
        // no-op the server reports as success — and archiving the Quote and re-linking its
        // dashboard cards on the strength of that is what strands the items: the deposits
        // merge, the Quote disappears, every card reads as invoiced, and nothing ever
        // deducts the stock. Verify against what was actually saved before going further.
        if ((updated?.lineItems || []).length < (fresh.lineItems || []).length + newItems.length) {
          setSoToInvoiceResult(`Error: ${target.docNumber} did not accept the ${newItems.length} line item(s) from ${quote.docNumber} — ${quote.docNumber} has NOT been archived and no card re-linked, so nothing is lost. Please try again.`)
          setTimeout(() => setSoToInvoiceResult(null), 12000)
          setDocuments((prev) => prev.map((d) => d.id === updated.id ? updated : d))
          setAppendingToInvoice(false)
          return
        }
        setDocuments((prev) => prev.map((d) => d.id === updated.id ? updated : d))
        const archiveRes = await fetch(`/api/admin/orders/documents/${quote.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'archived' }),
        })
        if (archiveRes.ok) setDocuments((prev) => prev.map((d) => d.id === quote.id ? { ...d, status: 'archived' } : d))
        // Rule 60 — the Quote has been absorbed, so every Pre-Order Dashboard entry it
        // covers follows it to the Invoice. Without this the cards keep naming a Quote that
        // has been archived, and the items look unsent.
        await fetch('/api/admin/preorder-dashboard/relink', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fromDocId: quote.id, fromDocNumber: quote.docNumber, toDocId: target.id, toDocNumber: target.docNumber }),
        }).catch(() => {})
        // Tell any Pre-Order Dashboard open in another tab, so its cards flip to the
        // Invoice there and then instead of sitting on a Quote that no longer exists.
        try {
          localStorage.setItem('preorder-doc-relinked', JSON.stringify({ fromDocId: quote.id, fromDocNumber: quote.docNumber, toDocId: target.id, toDocNumber: target.docNumber, t: Date.now() }))
        } catch {}
        setSoToInvoiceResult(`✓ ${quote.docNumber} → added to ${target.docNumber}`)
      }
      setTimeout(() => setSoToInvoiceResult(null), 5000)
    } catch (e: any) {
      setSoToInvoiceResult(`Error: ${e?.message || 'unknown'}`)
      setTimeout(() => setSoToInvoiceResult(null), 5000)
    } finally {
      setAppendingToInvoice(false)
      setSendToInvoiceQuote(null)
    }
  }

  const handleConvertQuote = async (listDoc: OrderDocument, toType: 'salesorder' | 'invoice') => {
    try {
      // Re-read the Quote — the list copy may predate a payment or a line added since, and a
      // conversion built from it would drop them. A Quote with no lines is never converted:
      // archiving it behind an empty document keeps the deposit and loses the goods.
      const quotesRaw = await fetch('/api/admin/orders/documents?type=quote').then((r) => r.ok ? r.json() : [])
      const doc: OrderDocument = (Array.isArray(quotesRaw) ? quotesRaw : []).find((d: any) => d.id === listDoc.id) || listDoc
      const quoteLines = doc.lineItems || []
      if (quoteLines.length === 0) {
        setSoToInvoiceResult(`Error: ${doc.docNumber} has no line items — nothing has been changed.`)
        setTimeout(() => setSoToInvoiceResult(null), 8000)
        return
      }
      let newDocNumber: string
      if (toType === 'salesorder') {
        const existingRaw = await fetch('/api/admin/orders/documents?type=salesorder').then((r) => r.ok ? r.json() : [])
        const existing: any[] = Array.isArray(existingRaw) ? existingRaw : []
        const nums = existing
          .map((d: any) => { const m = /^SO(\d+)$/.exec(d.docNumber || ''); return m ? parseInt(m[1], 10) : 0 })
          .filter((n: number) => n > 0)
        const next = (nums.length > 0 ? Math.max(...nums) : 0) + 1
        newDocNumber = `SO${String(next).padStart(3, '0')}`
      } else {
        const existingRaw = await fetch('/api/admin/orders/documents?type=invoice').then((r) => r.ok ? r.json() : [])
        const existing: any[] = Array.isArray(existingRaw) ? existingRaw : []
        const nums = existing
          .map((d: any) => { const m = /^INV(\d+)$/.exec(d.docNumber || ''); return m ? parseInt(m[1], 10) : 0 })
          .filter((n: number) => n > 0)
        const next = (nums.length > 0 ? Math.max(...nums) : 25) + 1
        newDocNumber = `INV${String(next).padStart(4, '0')}`
      }

      const res = await fetch('/api/admin/orders/documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: toType,
          docNumber: newDocNumber,
          date: new Date().toISOString().split('T')[0],
          clientName: doc.clientName || 'Unknown',
          clientEmail: doc.clientEmail || '',
          clientPhone: doc.clientPhone || '',
          clientAddress: doc.clientAddress || '',
          lineItems: quoteLines,
          // Same Notes line the Pre-Order Dashboard writes: what was paid, and on which Quote.
          notes: [doc.notes, quoteDepositNote(doc as any)].filter(Boolean).join('\n'),
          terms: doc.terms || '',
          status: 'draft',
          // Deposit mode is a Quotes-only presentation — the converted document bills in full.
          depositMode: false,
          discountPct: (doc as any).discountPct || 0,
          shippingMethod: (doc as any).shippingMethod || '',
          shippingCost: (doc as any).shippingCost || 0,
          trackingNumber: (doc as any).trackingNumber || '',
          sourceQuoteNumber: doc.docNumber,
          // The bank account chosen on the Quote travels with it — the client was told to pay there.
          bankAccountId: (doc as any).bankAccountId || '',
          // Rule 45(1): payments already taken on the quote carry onto the new document, or the
          // customer gets re-billed for money they have paid.
          amountPaid: (doc as any).amountPaid || 0,
          creditApplied: (doc as any).creditApplied || 0,
          overpaymentCredit: (doc as any).overpaymentCredit || 0,
          showCreditOnInvoice: (doc as any).showCreditOnInvoice || false,
          payments: tagPaymentsFromQuote((doc as any).payments, doc.docNumber),
          // A deposit-mode quote's depositPaid is the deposit DUE, not money received, and the
          // new document is never in deposit mode — copying it would make it read as settled.
          depositPaid: (doc as any).depositMode ? 0 : ((doc as any).depositPaid || 0),
        }),
      })
      if (res.ok) {
        const newDoc = await res.json()
        setDocuments((prev) => [newDoc, ...prev])
        // Confirm the goods landed before archiving the Quote behind them.
        if (!newDoc?.id || (newDoc.lineItems || []).length < quoteLines.length) {
          setSoToInvoiceResult(`Error: ${newDocNumber} did not accept all ${quoteLines.length} line item(s) from ${doc.docNumber} — the Quote has NOT been archived. Please check ${newDocNumber}.`)
          setTimeout(() => setSoToInvoiceResult(null), 12000)
          return
        }
        // Archive the source quote
        const archiveRes = await fetch(`/api/admin/orders/documents/${doc.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'archived' }),
        })
        if (archiveRes.ok) {
          setDocuments((prev) => prev.map((d) => d.id === doc.id ? { ...d, status: 'archived' } : d))
        }
        // Rule 60 — every Pre-Order Dashboard card the Quote covered follows it to the new
        // document, exactly as a conversion made from the dashboard does.
        const relink = { fromDocId: doc.id, fromDocNumber: doc.docNumber, toDocId: newDoc.id, toDocNumber: newDoc.docNumber }
        await fetch('/api/admin/preorder-dashboard/relink', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(relink),
        }).catch(() => {})
        try {
          localStorage.setItem('preorder-doc-relinked', JSON.stringify({ ...relink, t: Date.now() }))
        } catch {}
        setSoToInvoiceResult(`✓ ${doc.docNumber} → ${newDocNumber} (quote archived)`)
        setTimeout(() => setSoToInvoiceResult(null), 5000)
      } else {
        const errData = await res.json().catch(() => ({}))
        setSoToInvoiceResult(`Error: ${errData.error || res.status}`)
        // Long enough to read a stock shortfall — at 5s it vanished before anyone saw why.
        setTimeout(() => setSoToInvoiceResult(null), 12000)
      }
    } catch (e: any) {
      setSoToInvoiceResult(`Error: ${e?.message || 'unknown'}`)
      setTimeout(() => setSoToInvoiceResult(null), 5000)
    }
  }

  // Full Sales Order → Invoice. Runs the same path as Send Items with every line ticked, so the
  // SO hands its stock to the invoice and is archived. The old version left the SO open still
  // holding its stock while the invoice took the same units again — every such sale counted twice.
  const handleSendSOToInvoice = async (doc: OrderDocument) => {
    const picks = Object.fromEntries((doc.lineItems || []).filter((li) => (li.qty || 0) > 0).map((li) => [li.id, li.qty]))
    await handleSendSOItemsToInvoice(doc, picks, null)
  }

  const handleSendToPackingList = async (doc: OrderDocument) => {
    try {
      const res = await fetch('/api/admin/shipment-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoiceNumber: doc.docNumber,
          name: doc.clientName,
        }),
      })
      if (res.ok) {
        // Mark the document as sent so it can't be sent again
        await fetch(`/api/admin/orders/documents/${doc.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sentToPackingList: true }),
        })
        setDocuments((prev) => prev.map((d) => d.id === doc.id ? { ...d, sentToPackingList: true } as any : d))
        setPackingListResult(`✓ ${doc.docNumber} sent to Packing List`)
        setTimeout(() => setPackingListResult(null), 4000)
        window.open('/admin/shipments', '_blank')
      } else {
        setPackingListResult('Error sending to Packing List')
        setTimeout(() => setPackingListResult(null), 3000)
      }
    } catch {
      setPackingListResult('Error sending to Packing List')
      setTimeout(() => setPackingListResult(null), 3000)
    }
  }

  const handleDriveUpload = async (doc: OrderDocument) => {
    const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID
    if (!clientId) {
      alert('Google Drive not configured. Ask your admin to set NEXT_PUBLIC_GOOGLE_CLIENT_ID.')
      return
    }

    setDriveUploading(doc.id)
    try {
      // Load Google Identity Services on demand
      await new Promise<void>((resolve) => {
        if ((window as any).google?.accounts?.oauth2) { resolve(); return }
        const s = document.createElement('script')
        s.src = 'https://accounts.google.com/gsi/client'
        s.async = true; s.defer = true; s.onload = () => resolve()
        document.head.appendChild(s)
      })

      const accessToken = await new Promise<string | null>((resolve) => {
        const tc = (window as any).google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: 'https://www.googleapis.com/auth/drive.file',
          callback: (r: any) => resolve(r.error ? null : r.access_token),
        })
        tc.requestAccessToken({ prompt: '' })
      })

      if (!accessToken) { setDriveUploading(null); return }

      // Generate PDF using jsPDF
      const { jsPDF } = await import('jspdf')
      const autoTable = (await import('jspdf-autotable')).default
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })

      const sub = doc.lineItems.reduce((s, li) => s + lineAmt(li), 0)
      const discAmt = sub * ((doc as any).discountPct || 0) / 100
      const ship = (doc as any).shippingCost || 0
      const total = sub - discAmt + ship
      const fmtR = (n: number) => `R ${n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`

      // Header
      pdf.setFontSize(22); pdf.setFont('helvetica', 'bold')
      pdf.text('INVOICE', 200, 20, { align: 'right' })
      pdf.setFontSize(10); pdf.setFont('helvetica', 'normal')
      pdf.text(template.companyName || 'Route 66', 14, 20)
      pdf.setFontSize(9); pdf.setTextColor(100)
      if (template.companyAddress) pdf.text(template.companyAddress, 14, 26)
      if (template.companyEmail) pdf.text(template.companyEmail, 14, 31)
      pdf.setTextColor(0)

      // Invoice meta
      pdf.setFontSize(9)
      pdf.text(`Invoice: ${doc.docNumber}`, 200, 28, { align: 'right' })
      pdf.text(`Date: ${new Date(doc.createdAt).toLocaleDateString('en-ZA')}`, 200, 34, { align: 'right' })
      if ((doc as any).amountPaid > 0) {
        pdf.setTextColor(22, 163, 74)
        pdf.text(`Status: PAID`, 200, 40, { align: 'right' })
        pdf.setTextColor(0)
      }

      // Bill to
      pdf.setFontSize(8); pdf.setFont('helvetica', 'bold')
      pdf.text('BILL TO', 14, 46)
      pdf.setFont('helvetica', 'normal')
      pdf.text(doc.clientName, 14, 52)
      if ((doc as any).clientEmail) pdf.text((doc as any).clientEmail, 14, 57)

      // Line items
      autoTable(pdf, {
        startY: 65,
        head: [['SKU', 'Description', 'Qty', 'Unit Price', 'Disc %', 'Total']],
        body: doc.lineItems.map((li: any) => [
          li.sku || '—',
          li.description || '—',
          li.qty,
          fmtR(li.unitPrice),
          (li.discountPct || 0) > 0 ? `${li.discountPct}%` : '',
          fmtR(lineAmt(li)),
        ]),
        headStyles: { fillColor: [17, 24, 39], textColor: 255, fontSize: 8, fontStyle: 'bold' },
        bodyStyles: { fontSize: 8 },
        columnStyles: { 2: { halign: 'center' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } },
        margin: { left: 14, right: 14 },
      })

      const finalY = (pdf as any).lastAutoTable.finalY + 6
      pdf.setFontSize(9)
      const lines: [string, number][] = [
        [`Subtotal: ${fmtR(sub)}`, finalY],
        ...(discAmt > 0 ? [`Discount (${(doc as any).discountPct}%): -${fmtR(discAmt)}`, finalY + 5] as any : []),
        ...(ship > 0 ? [`Shipping: ${fmtR(ship)}`, finalY + (discAmt > 0 ? 10 : 5)] as any : []),
      ]
      lines.forEach(([text, y]) => pdf.text(text, 200, y as number, { align: 'right' }))
      const totY = finalY + (discAmt > 0 ? 15 : 5) + (ship > 0 ? 5 : 0)
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11)
      pdf.text(`TOTAL: ${fmtR(total)}`, 200, totY, { align: 'right' })
      if ((doc as any).amountPaid > 0) {
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9); pdf.setTextColor(22, 163, 74)
        pdf.text(`Paid: ${fmtR((doc as any).amountPaid)}`, 200, totY + 6, { align: 'right' })
        pdf.setTextColor(0)
      }

      const pdfBlob = pdf.output('blob')
      const filename = `${doc.docNumber} - ${doc.clientName}.pdf`
      const existingFileId = (doc as any).driveFileId

      // Upload to Drive
      let fileId: string | null = null
      if (existingFileId) {
        // Overwrite existing file
        const r = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=media`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/pdf' },
          body: pdfBlob,
        })
        if (r.ok) fileId = existingFileId
      } else {
        // Create new file
        const meta = await fetch('https://www.googleapis.com/drive/v3/files', {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: filename, mimeType: 'application/pdf' }),
        })
        if (meta.ok) {
          const { id } = await meta.json()
          const upload = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/pdf' },
            body: pdfBlob,
          })
          if (upload.ok) fileId = id
        }
      }

      if (fileId) {
        await fetch(`/api/admin/orders/documents/${doc.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ driveFileId: fileId }),
        })
        setDocuments(prev => prev.map(d => d.id === doc.id ? { ...d, driveFileId: fileId } as any : d))
      } else {
        alert('Upload failed. Check your Google Drive permissions.')
      }
    } catch (e: any) {
      alert(`Drive upload error: ${e.message}`)
    } finally {
      setDriveUploading(null)
    }
  }

  const handleRecordPayment = async (doc: OrderDocument) => {
    const key = doc.clientName.toLowerCase().replace(/\s+/g, '_')
    const res = await fetch(`/api/admin/customer-credits/${key}`)
    const data = res.ok ? await res.json() : { balance: 0 }
    // Blob is the ledger — trust it directly. The old Math.max(blob, computed) logic
    // caused phantom credits to resurrect after admin cleared them.
    const balance = data.balance ?? 0

    setClientCreditBalance(balance)
    setPaymentForm({ amountReceived: '', creditApplied: '', useCredit: false, showCreditOnInvoice: false, paymentMethod: 'EFT', notes: '', confirmCredit: false })
    setPaymentModal(doc)
  }

  const handleSavePayment = async (result: {
    amountPaid: number; creditApplied: number; overpaymentCredit: number
    showCreditOnInvoice: boolean; paymentMethod: string; notes: string
  }) => {
    if (!paymentModal) return
    await fetch('/api/admin/customer-credits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'record_payment',
        clientName: paymentModal.clientName,
        invoiceNumber: paymentModal.docNumber,
        amountPaid: result.amountPaid,
        creditApplied: result.creditApplied,
        overpayment: result.overpaymentCredit,
        notes: result.notes,
      }),
    })
    const subtotal = paymentModal.lineItems.reduce((s, li) => s + lineAmt(li), 0)
    const discountAmt = subtotal * ((paymentModal as any).discountPct || 0) / 100
    const invoiceTotal = subtotal - discountAmt + ((paymentModal as any).shippingCost || 0)
    // Accumulate onto any previously recorded payments/credits — multiple part-payments must add up, not overwrite
    const newAmountPaid = ((paymentModal as any).amountPaid || 0) + result.amountPaid
    const newCreditApplied = ((paymentModal as any).creditApplied || 0) + result.creditApplied
    const newOverpaymentCredit = ((paymentModal as any).overpaymentCredit || 0) + result.overpaymentCredit
    const payments = [
      ...((paymentModal as any).payments || []),
      { date: new Date().toISOString(), amountPaid: result.amountPaid, creditApplied: result.creditApplied, paymentMethod: result.paymentMethod, notes: result.notes },
    ]
    const patchRes = await fetch(`/api/admin/orders/documents/${paymentModal.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amountPaid: newAmountPaid,
        creditApplied: newCreditApplied,
        overpaymentCredit: newOverpaymentCredit,
        showCreditOnInvoice: result.showCreditOnInvoice,
        paymentMethod: result.paymentMethod,
        notes: result.notes || (paymentModal as any).notes || '',
        payments,
        // Status is NOT written here, for the same reason the inline panel does not write it:
        // recording money and declaring a document Paid are two separate decisions. Paid is
        // set in exactly one place — Actions → Mark as Paid. Balance Due and the green
        // "Paid R…" figure come from amountPaid (Rule 44), so they update either way.
        ...((paymentModal as any).status === 'complete' ? { autoArchiveAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString() } : {}),
      }),
    })
    if (patchRes.ok) {
      const updated = await patchRes.json()
      setDocuments((prev) => prev.map((d) => d.id === updated.id ? updated : d))
    }
    // Refresh credit badge for this client
    const key = paymentModal.clientName.toLowerCase().replace(/\s+/g, '_')
    fetch(`/api/admin/customer-credits/${key}`)
      .then(r => r.ok ? r.json() : { balance: 0 })
      .then(rec => setCreditBalances(prev => ({ ...prev, [key]: rec.balance ?? 0 })))
      .catch(() => {})
    setPaymentModal(null)
  }

  const handleInlinePayment = async (amountPaid: number, paymentMethod: string, notes: string) => {
    if (!editDocState) return
    const doc = editDocState
    const subtotal = (doc.lineItems || []).reduce((s, li) => s + lineAmt(li), 0)
    const discountAmt = subtotal * ((doc as any).discountPct || 0) / 100
    const invoiceTotal = subtotal - discountAmt + ((doc as any).shippingCost || 0)
    const prevAmountPaid = (doc as any).amountPaid || 0
    const prevCredit = (doc as any).creditApplied || 0
    const prevDeposit = depositAsSettled(doc as any)
    const newAmountPaid = prevAmountPaid + amountPaid
    const effectivePaid = Math.max(newAmountPaid, prevDeposit)
    const newOverpayment = Math.max(0, effectivePaid + prevCredit - invoiceTotal)
    const payments = [
      ...((doc as any).payments || []),
      { date: new Date().toISOString(), amountPaid, creditApplied: 0, paymentMethod, notes },
    ]
    await fetch('/api/admin/customer-credits', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'record_payment', clientName: doc.clientName, invoiceNumber: doc.docNumber, amountPaid, creditApplied: 0, overpayment: newOverpayment, notes }),
    }).catch(() => {})
    const patchRes = await fetch(`/api/admin/orders/documents/${doc.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      // Status is NOT written here. Recording the money and declaring the document Paid are
      // two separate decisions: an EFT is logged the moment it is seen, but it is only Paid
      // once it has cleared. This panel used to flip a fully-settled document to 'paid' by
      // itself, and because the method defaults to EFT that happened silently on the method
      // nobody had to click. Paid now comes from one place only — Actions → Mark as Paid —
      // so EFT, Cash and Card all leave the status exactly as the admin set it. The balance
      // still updates: the green "Paid R…" figure and the red "Due R…" badge are computed
      // from amountPaid (Rule 44), never from status.
      body: JSON.stringify({ amountPaid: newAmountPaid, overpaymentCredit: newOverpayment, paymentMethod, payments }),
    })
    if (patchRes.ok) {
      const updated = await patchRes.json()
      setDocuments(prev => prev.map(d => d.id === updated.id ? updated : d))
      setEditDocState(updated)
    }
    const key = doc.clientName.toLowerCase().replace(/\s+/g, '_')
    fetch(`/api/admin/customer-credits/${key}`)
      .then(r => r.ok ? r.json() : { balance: 0 })
      .then(rec => setCreditBalances(prev => ({ ...prev, [key]: rec.balance ?? 0 })))
      .catch(() => {})
  }

  const handleSyncInventory = async () => {
    setSyncingInventory(true)
    setSyncResult(null)
    try {
      const res = await fetch('/api/admin/orders/documents/sync-inventory', { method: 'POST' })
      const data = await res.json()
      setSyncResult(data.message || 'Done')
      setTimeout(() => setSyncResult(null), 5000)
      load({ force: true })
    } catch {
      setSyncResult('Sync failed — please try again')
      setTimeout(() => setSyncResult(null), 4000)
    } finally {
      setSyncingInventory(false)
    }
  }

  const [plProducts, setPlProducts] = useState<Array<{ sku: string; costPerItem: number }>>([])

  const lastLoadRef = useRef<number>(0)

  const CACHE_KEY = 'r66slot-orders-bootstrap-v1'
  const CACHE_TTL = 5 * 60 * 1000 // 5 minutes

  function applyBootstrapData(data: any) {
    const { documents: docs, template: t, clients: clList, backorders: bos, rules } = data
    setBackorders(bos ?? [])
    setDocuments(docs ?? [])
    setTemplate({ ...DEFAULT_TEMPLATE, ...(t ?? {}), imageBlock: t?.imageBlock ?? ['', '', '', '', '', ''], imageBlockHeight: t?.imageBlockHeight ?? 80 })
    setClients(clList ?? [])
    setShippingEnabled(rules?.shippingEnabled ?? true)
    setStockDeductionEnabled(rules?.stockDeductionEnabled ?? true)
    return data
  }

  const load = useCallback(async (opts?: { force?: boolean }) => {
    // Rate-limit focus-triggered reloads to once every 30 seconds
    const now = Date.now()
    if (!opts?.force && now - lastLoadRef.current < 30_000) return
    lastLoadRef.current = now

    // Show cached data immediately so page renders without waiting for network
    let hasCachedData = false
    if (!opts?.force) {
      try {
        const raw = localStorage.getItem(CACHE_KEY)
        if (raw) {
          const { data, ts } = JSON.parse(raw)
          if (now - ts < CACHE_TTL) {
            applyBootstrapData(data)
            setLoading(false)
            hasCachedData = true
          }
        }
      } catch {}
    }

    if (!hasCachedData) setLoading(true)
    try {
      // Single request — server reads all 5 blobs in parallel, returns bundled JSON
      const res = await fetch('/api/admin/orders/bootstrap')
      if (!res.ok) throw new Error('bootstrap failed')
      const data = await res.json()

      // Persist to localStorage for instant next load
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ data, ts: now })) } catch {}

      const { documents: docs, template: t, clients: clList, backorders: bos, rules } = data

      setBackorders(bos ?? [])
      setDocuments(docs ?? [])
      setTemplate({ ...DEFAULT_TEMPLATE, ...(t ?? {}), imageBlock: t?.imageBlock ?? ['', '', '', '', '', ''], imageBlockHeight: t?.imageBlockHeight ?? 80 })
      setClients(clList ?? [])
      setShippingEnabled(rules?.shippingEnabled ?? true)
      setStockDeductionEnabled(rules?.stockDeductionEnabled ?? true)

      // Auto-archive invoices whose 12-hour post-payment timer has expired
      const toAutoArchive = (docs ?? []).filter((d: any) => d.autoArchiveAt && new Date(d.autoArchiveAt).getTime() <= now && d.status !== 'archived')
      if (toAutoArchive.length > 0) {
        Promise.all(toAutoArchive.map((d: any) =>
          fetch(`/api/admin/orders/documents/${d.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'archived' }) })
        )).then(() => {
          const ids = new Set(toAutoArchive.map((d: any) => d.id))
          setDocuments(prev => prev.map(d => ids.has(d.id) ? { ...d, status: 'archived' } : d))
        }).catch(() => {})
      }

      // Shipment-log packing-list badge sync — fire-and-forget
      fetch('/api/admin/shipment-log').then(async (plRes) => {
        if (!plRes.ok) return
        const plEntries: { invoiceNumber: string }[] = await plRes.json()
        const plNums = new Set(plEntries.map((e) => e.invoiceNumber?.trim()).filter(Boolean))
        const unflagged = (docs ?? []).filter((d: any) => d.type === 'invoice' && plNums.has(d.docNumber) && !d.sentToPackingList)
        for (const d of unflagged) {
          fetch(`/api/admin/orders/documents/${d.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sentToPackingList: true }),
          }).catch(() => {})
        }
        if (unflagged.length > 0) {
          setDocuments((prev: any[]) => prev.map((d) =>
            unflagged.some((u: any) => u.id === d.id) ? { ...d, sentToPackingList: true } : d
          ))
        }
      }).catch(() => {})

      // Contacts + products — deferred, don't block render
      Promise.all([
        fetch('/api/admin/contacts').then(r => r.ok ? r.json() : []),
        fetch('/api/admin/products?fields=sku,cost_per_item').then(r => r.ok ? r.json() : []),
      ]).then(([ctList, prods]) => {
        const base: ClientContact[] = clList ?? []
        const emailSet = new Set(base.map((c: any) => c.email?.toLowerCase()).filter(Boolean))
        const merged = [...base]
        for (const ct of ctList) {
          if (!ct.firstName && !ct.lastName) continue
          if (ct.email && emailSet.has(ct.email.toLowerCase())) {
            // Already present from clients.json - carry the shipping preference
            // across, or the client's own choice never reaches the invoice
            if (ct.preferredShipping) {
              const existing = merged.find((c: any) => c.email?.toLowerCase() === ct.email.toLowerCase())
              if (existing) {
                existing.preferredShipping = ct.preferredShipping
                existing.courierGuyBranch = ct.courierGuyBranch || ''
              }
            }
            continue
          }
          merged.push({ id: ct.id, firstName: ct.firstName || '', lastName: ct.lastName || '', email: ct.email || '', phone: ct.phone || '', companyName: ct.companyName || '', companyAddress: ct.companyAddress || '', preferredShipping: ct.preferredShipping || '', courierGuyBranch: ct.courierGuyBranch || '' })
          if (ct.email) emailSet.add(ct.email.toLowerCase())
        }
        merged.sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`))
        setClients(merged)
        if (Array.isArray(prods)) {
          setPlProducts(prods.filter((p: any) => p.sku).map((p: any) => ({ sku: p.sku || '', costPerItem: Number(p.cost_per_item ?? p.costPerItem) || 0 })))
        }
      }).catch(() => {})

      // Credit balances — deferred
      fetch('/api/admin/customer-credits')
        .then(r => r.ok ? r.json() : {})
        .then((store: Record<string, { balance: number }>) => {
          const map: Record<string, number> = {}
          for (const [key, rec] of Object.entries(store)) { if (rec.balance > 0) map[key] = rec.balance }
          setCreditBalances(map)
        }).catch(() => {})
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    fetch('/api/admin/bank-accounts')
      .then(r => r.ok ? r.json() : [])
      .then(setAllBankAccounts)
      .catch(() => {})
  }, [])

  // Auto-open a specific document when ?open=R66INV23 is in the URL
  const autoOpenedRef = useRef(false)
  useEffect(() => {
    if (loading || autoOpenedRef.current) return
    const openNum = searchParams.get('open')
    if (!openNum) return
    const doc = documents.find(d => d.docNumber === openNum)
    if (doc) {
      autoOpenedRef.current = true
      setEditDocState(doc)
    }
  }, [loading, documents, searchParams])

  // Pick up compile intent from backorders page (sessionStorage handoff)
  useEffect(() => {
    if (loading) return
    const raw = sessionStorage.getItem('r66slot-pending-compile')
    if (!raw) return
    try {
      const data = JSON.parse(raw)
      sessionStorage.removeItem('r66slot-pending-compile')
      setCompileDocType(data.docType)
      setCompileClient(data.client)
      if (data.backorderIds?.length > 0) {
        setPendingCompile({ ids: data.backorderIds, docType: data.docType })
      }
      setTab('backorders')
      setShowCreate(true)
    } catch {}
  }, [loading])

  const cfg = tab !== 'backorders' ? TAB_CFG[tab] : TAB_CFG.quotes // fallback, not used when tab=backorders

  const clientViewSearchQ = clientViewSearch.toLowerCase().trim()
  const clientViewGroups: { clientName: string; docs: OrderDocument[] }[] = (() => {
    if (!clientViewSearchQ) return []
    const matched = documents.filter(d => d.status !== 'archived' && (
      d.clientName?.toLowerCase().includes(clientViewSearchQ)
      || d.lineItems.some((li) => splitSkuTitle(li.description || '').sku.toLowerCase().includes(clientViewSearchQ))
    ))
    const byClient: Record<string, OrderDocument[]> = {}
    for (const doc of matched) {
      const key = doc.clientName || 'Unknown'
      if (!byClient[key]) byClient[key] = []
      byClient[key].push(doc)
    }
    return Object.entries(byClient)
      .map(([clientName, docs]) => ({
        clientName,
        docs: docs.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
      }))
      .sort((a, b) => a.clientName.localeCompare(b.clientName))
  })()

  const boRows = tab !== 'backorders' ? backorders.filter(cfg.boPhase) : []
  const searchLower = clientSearch.trim().toLowerCase()
  const docRows = tab !== 'backorders'
    ? documents
        .filter((d) => d.type === cfg.docType && (showArchive ? d.status === 'archived' : d.status !== 'archived'))
        .filter((d) => !searchLower
          || d.clientName?.toLowerCase().includes(searchLower)
          || d.clientEmail?.toLowerCase().includes(searchLower)
          || d.docNumber?.toLowerCase().includes(searchLower)
          || d.lineItems.some((li) => splitSkuTitle(li.description || '').sku.toLowerCase().includes(searchLower)))
        .sort((a, b) => {
          let av: string | number = ''
          let bv: string | number = ''
          if      (docSortBy === 'docNumber') { av = a.docNumber || ''; bv = b.docNumber || '' }
          else if (docSortBy === 'date')      { av = a.date || ''; bv = b.date || '' }
          else if (docSortBy === 'client')    { av = a.clientName || ''; bv = b.clientName || '' }
          else if (docSortBy === 'total')     {
            av = a.lineItems.reduce((s, li) => s + lineAmt(li), 0)
            bv = b.lineItems.reduce((s, li) => s + lineAmt(li), 0)
          }
          else if (docSortBy === 'status')    { av = a.status || ''; bv = b.status || '' }
          const cmp = typeof av === 'number' && typeof bv === 'number'
            ? av - bv
            : String(av).localeCompare(String(bv))
          return docSortDir === 'asc' ? cmp : -cmp
        })
    : []
  // Reset to page 1 when tab, search or archive view changes
  useEffect(() => { setDocPage(1) }, [tab, clientSearch, showArchive, docSortBy, docSortDir])

  const docPageCount = Math.max(1, Math.ceil(docRows.length / docPageSize))
  const safeDocPage = Math.min(docPage, docPageCount)
  const pagedDocRows = docRows.slice((safeDocPage - 1) * docPageSize, safeDocPage * docPageSize)
  const totalCount = boRows.length + docRows.length

  const grandTotal =
    boRows.reduce((s, b) => s + b.price * b.qty, 0) +
    docRows.reduce((s, d) => {
      const sub = d.lineItems.reduce((ls, li) => ls + lineAmt(li), 0)
      const disc = sub * ((d as any).discountPct || 0) / 100
      const ship = (d as any).shippingCost || 0
      return s + sub - disc + ship
    }, 0)

  // Deposit roll-up. Sums exactly the two per-row figures so the header always reconciles
  // against the rows below it: the green "Paid" amount (a recorded payment) and the amber
  // "Deposit" amount still to be paid. The conditions below mirror the row rendering — keep
  // them in step if that changes. docRows has already dropped archived docs, and the header
  // only renders when !showArchive, so this covers the Active side only.
  const depositTotals = docRows.reduce(
    (acc, d) => {
      const sub = d.lineItems.reduce((ls, li) => ls + lineAmt(li), 0)
      const disc = sub * ((d as any).discountPct || 0) / 100
      const dTotal = sub - disc + ((d as any).shippingCost || 0)
      const paid = (d as any).amountPaid || 0
      const bal = Math.max(0, dTotal - paid - ((d as any).creditApplied || 0))
      const partiallyPaid = d.type === 'invoice' && paid > 0 && bal > 0.005 && d.status !== 'paid'
      if (paid > 0 && !partiallyPaid && d.status !== 'paid') {
        acc.paid += paid
      } else if (paid === 0 && (d as any).preOrderDeposit && ((d as any).depositPaid || 0) > 0.005) {
        acc.due += (d as any).depositPaid
      }
      return acc
    },
    { paid: 0, due: 0 }
  )

  // Group all active backorders by client — use email (lowercase) as key for reliable deduplication
  const backordersByClient: Record<string, { displayName: string; email: string; phone: string; items: Backorder[] }> = {}
  for (const b of backorders) {
    if (b.status === 'cancelled') continue
    const key = b.clientEmail?.toLowerCase().trim() || b.clientId || b.clientName || 'Unknown Client'
    if (!backordersByClient[key]) {
      backordersByClient[key] = { displayName: b.clientName || key, email: b.clientEmail || '', phone: b.clientPhone || '', items: [] }
    } else if (b.clientName && !backordersByClient[key].displayName) {
      backordersByClient[key].displayName = b.clientName
    }
    backordersByClient[key].items.push(b)
  }

  const tabCounts = {
    backorders: backorders.filter((b) => b.status !== 'cancelled').length,
    quotes: backorders.filter(TAB_CFG.quotes.boPhase).length + documents.filter((d) => d.type === 'quote').length,
    salesorders: backorders.filter(TAB_CFG.salesorders.boPhase).length + documents.filter((d) => d.type === 'salesorder').length,
    invoices: backorders.filter(TAB_CFG.invoices.boPhase).length + documents.filter((d) => d.type === 'invoice').length,
  }

  // ── Profit & Loss (Invoices only) ──────────────────────────────────────────
  const invoiceDocs = documents.filter((d) => d.type === 'invoice')
  const paidInvoices = invoiceDocs.filter((d) => d.status === 'paid' || d.status === 'complete')
  const docRevenue = (doc: OrderDocument) => {
    const sub = doc.lineItems.reduce((s, li) => s + lineAmt(li), 0)
    const disc = sub * ((doc as any).discountPct || 0) / 100
    const ship = (doc as any).shippingCost || 0
    const dep = (doc as any).depositPaid || 0
    return sub - disc + ship - dep
  }
  const plRevenue = paidInvoices.reduce((s, d) => s + docRevenue(d), 0)
  const plOutstanding = invoiceDocs
    .filter((d) => d.status === 'draft' || d.status === 'sent')
    .reduce((s, d) => s + docRevenue(d), 0)
  const plCogs = paidInvoices.reduce((s, doc) =>
    s + doc.lineItems.reduce((ls, li) => {
      const sku = lineSku(li)
      const prod = plProducts.find((p) => sameSku(p.sku, sku))
      return ls + li.qty * (prod?.costPerItem || 0)
    }, 0)
  , 0)
  const plGrossProfit = plRevenue - plCogs
  const plMargin = plRevenue > 0 ? (plGrossProfit / plRevenue) * 100 : 0
  const plTotalRevenue = invoiceDocs.reduce((s, d) => s + docRevenue(d), 0)

  const handleCompile = (groupKey: string, docType: DocType) => {
    const group = backordersByClient[groupKey]
    if (!group) return
    const groupChecked = group.items.filter((b) => checkedBoIds.has(b.id))
    const sourceItems = groupChecked.length > 0 ? groupChecked : group.items
    setPendingCompile({ ids: sourceItems.map((b) => b.id), docType })
    setCompileDocType(docType)
    setCompileClient({
      name: group.displayName,
      email: group.email,
      phone: group.phone,
      address: group.items[0]?.companyAddress || '',
      items: sourceItems.map((b) => ({
        id: `li_${b.id}`,
        description: `${b.sku ? b.sku + ' – ' : ''}${b.description}`,
        qty: b.qty,
        unitPrice: b.price,
      })),
    })
    setShowCreate(true)
  }

  const toggleGroup = (key: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  // Build DocViewData from a backorder row (current tab context)
  const boToViewData = useCallback((b: Backorder): DocViewData => {
    const c = TAB_CFG[tab === 'backorders' ? 'quotes' : tab]
    return {
      docType: c.docType,
      docNumber: c.boDocNum(b),
      date: c.boDate(b) ?? b.createdAt,
      clientName: b.clientName,
      clientEmail: b.clientEmail ?? '',
      clientPhone: b.clientPhone ?? '',
      clientAddress: '',
      lineItems: [{ id: b.id, description: `${b.sku ? b.sku + ' – ' : ''}${b.description}`, qty: b.qty, unitPrice: b.price }],
      notes: b.notes ?? '',
      terms: template[c.termsKey] as string,
      status: b.status,
      discountPct: 0,
      shippingCost: 0,
      shippingMethod: '',
      trackingNumber: '',
      depositPaid: 0,
      paymentMethod: '',
      paymentMethod2: '',
      paymentMethod1Amount: 0,
      paymentMethod2Amount: 0,
      creditApplied: 0,
      amountPaid: 0,
      overpaymentCredit: 0,
      showCreditOnInvoice: false,
    }
  }, [tab, template])

  // Build DocViewData from a standalone document
  const docToViewData = (doc: OrderDocument): DocViewData => ({
    fromDocument: true, stockDeducted: !!(doc as any).stockDeducted,
    docType: doc.type, docNumber: doc.docNumber, date: doc.date,
    clientName: doc.clientName, clientEmail: doc.clientEmail,
    clientPhone: doc.clientPhone, clientAddress: doc.clientAddress,
    lineItems: doc.lineItems, notes: doc.notes, terms: doc.terms, status: doc.status,
    discountPct: (doc as any).discountPct || 0,
    shippingCost: (doc as any).shippingCost || 0,
    shippingMethod: (doc as any).shippingMethod || '',
    trackingNumber: (doc as any).trackingNumber || '',
    depositPaid: (doc as any).depositPaid || 0,
    preOrderDeposit: (doc as any).preOrderDeposit || false,
    depositPct: (doc as any).depositPct || 0,
    paymentMethod: (doc as any).paymentMethod || '',
    paymentMethod2: (doc as any).paymentMethod2 || '',
    paymentMethod1Amount: (doc as any).paymentMethod1Amount || 0,
    paymentMethod2Amount: (doc as any).paymentMethod2Amount || 0,
    creditApplied: (doc as any).creditApplied || 0,
    amountPaid: (doc as any).amountPaid || 0,
    overpaymentCredit: (doc as any).overpaymentCredit || 0,
    showCreditOnInvoice: (doc as any).showCreditOnInvoice ?? false,
    bankAccountId: (doc as any).bankAccountId || '',
    // Carried so View, Print, Email and Download can itemise each payment taken.
    payments: (doc as any).payments || [],
  })

  const viewBackorder = (b: Backorder) => setViewData(boToViewData(b))
  const viewDocument = (doc: OrderDocument) => setViewData(docToViewData(doc))

  // Delete a standalone document
  const deleteDocument = async (id: string) => {
    const docToDelete = documents.find((d) => d.id === id)
    const res = await fetch(`/api/admin/orders/documents/${id}`, { method: 'DELETE' })
    if (res.ok) {
      setDocuments((prev) => prev.filter((d) => d.id !== id))
      setDeleteConfirm(null)
      if (docToDelete && (docToDelete.type === 'invoice' || docToDelete.type === 'salesorder')) {
        setInventoryMsg(`↩ Stock restored for ${docToDelete.docNumber}`)
        setTimeout(() => setInventoryMsg(null), 4000)
      }
    }
  }

  const loadBin = async () => {
    setBinLoading(true)
    try {
      const res = await fetch('/api/admin/orders/bin')
      setBinDocs(res.ok ? await res.json() : [])
    } finally {
      setBinLoading(false)
    }
  }

  const restoreFromBin = async (id: string) => {
    const res = await fetch(`/api/admin/orders/bin/${id}`, { method: 'POST' })
    if (res.ok) {
      const restored = await res.json()
      setBinDocs((prev) => prev.filter((d) => d.id !== id))
      setDocuments((prev) => [restored, ...prev])
    }
  }

  const permanentlyDeleteFromBin = async (id: string) => {
    const res = await fetch(`/api/admin/orders/bin/${id}`, { method: 'DELETE' })
    if (res.ok) setBinDocs((prev) => prev.filter((d) => d.id !== id))
  }

  const emptyBin = async () => {
    const res = await fetch('/api/admin/orders/bin', { method: 'DELETE' })
    if (res.ok) setBinDocs([])
    setDeleteConfirm(null)
  }

  const TABS: { key: Tab; label: string; icon: string }[] = [
    { key: 'backorders', label: 'Back Orders', icon: '🔄' },
    { key: 'quotes', label: 'Quotes', icon: '📄' },
    { key: 'salesorders', label: 'Sales Orders', icon: '🧾' },
    { key: 'invoices', label: 'Invoices', icon: '💰' },
  ]

  return (
    <div>
      {/* A refused send (stock shortfall, server error) used to show only as small red text by
          the page heading for a few seconds — invisible from a scrolled list or behind a modal,
          so it read as "nothing happens". Errors now pin here, above every modal, until closed. */}
      {stickyError && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[90] w-[min(92vw,640px)] rounded-xl border border-red-300 bg-red-50 shadow-2xl px-4 py-3 flex items-start gap-3">
          <span className="text-red-600 text-lg leading-none mt-0.5">⚠</span>
          <p className="flex-1 text-sm font-medium text-red-800 whitespace-pre-line">{stickyError}</p>
          <button onClick={() => setStickyError(null)} className="text-red-400 hover:text-red-700 text-lg font-bold leading-none" aria-label="Close">✕</button>
        </div>
      )}
      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <h1 className="text-3xl font-bold">Orders</h1>
          <p className="text-gray-500 mt-1">Quotes, Sales Orders &amp; Invoices</p>
        </div>
        <div className="flex items-center gap-3 mt-1">
          {syncResult && (
            <span className="text-xs font-medium text-green-700 bg-green-50 border border-green-200 px-3 py-1.5 rounded-lg">
              ✓ {syncResult}
            </span>
          )}
          {packingListResult && (
            <span className={`text-xs font-medium px-3 py-1.5 rounded-lg border ${packingListResult.startsWith('✓') ? 'text-blue-700 bg-blue-50 border-blue-200' : 'text-red-700 bg-red-50 border-red-200'}`}>
              {packingListResult}
            </span>
          )}
          {soToInvoiceResult && (
            <span className={`text-xs font-medium px-3 py-1.5 rounded-lg border ${soToInvoiceResult.startsWith('✓') ? 'text-green-700 bg-green-50 border-green-200' : 'text-red-700 bg-red-50 border-red-200'}`}>
              {soToInvoiceResult}
            </span>
          )}
          {inventoryMsg && (
            <span className="text-xs font-medium px-3 py-1.5 rounded-lg border text-amber-700 bg-amber-50 border-amber-200">
              {inventoryMsg}
            </span>
          )}
          <button
            onClick={handleSyncInventory}
            disabled={syncingInventory}
            title="Apply stock deductions for all invoices and sales orders not yet synced"
            className="flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-white border border-gray-300 rounded-xl text-gray-700 hover:bg-gray-50 shadow-sm disabled:opacity-50"
          >
            <svg className={`w-4 h-4 ${syncingInventory ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            {syncingInventory ? 'Syncing…' : 'Sync Inventory'}
          </button>
        </div>
      </div>

      {/* Client View Search */}
      <div className="relative mb-4">
        <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
        </svg>
        <input
          type="text"
          placeholder="Search client name or SKU to view all their orders…"
          value={clientViewSearch}
          onChange={e => setClientViewSearch(e.target.value)}
          className="w-full pl-10 pr-8 py-2.5 text-sm border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white shadow-sm"
        />
        {clientViewSearch && (
          <button onClick={() => setClientViewSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-lg leading-none">✕</button>
        )}
      </div>

      {/* Client View — shown when clientViewSearch is active */}
      {clientViewSearchQ && (
        <div className="space-y-4 mb-6">
          {clientViewGroups.length === 0 ? (
            <div className="text-center py-12 bg-white border border-gray-200 rounded-xl text-gray-400">
              <p className="text-base font-semibold">No orders found for &ldquo;{clientViewSearch}&rdquo;</p>
            </div>
          ) : clientViewGroups.map(({ clientName, docs }) => {
            const totalItems = docs.reduce((s, d) => s + d.lineItems.length, 0)
            const clientTotal = docs.reduce((s, d) => s + d.lineItems.reduce((ss, li) => ss + lineAmt(li), 0), 0)
            const typeBadge = (type: string) => {
              if (type === 'quote') return <span className="text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 font-semibold">Quote</span>
              if (type === 'salesorder') return <span className="text-xs px-2 py-0.5 rounded-full bg-purple-100 text-purple-700 font-semibold">SO</span>
              return <span className="text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-semibold">Invoice</span>
            }
            const statusBadge = (status: string) => {
              const cls =
                status === 'paid' ? 'bg-green-100 text-green-700' :
                status === 'sent' ? 'bg-blue-100 text-blue-700' :
                status === 'cancelled' ? 'bg-red-100 text-red-700' :
                'bg-gray-100 text-gray-500'
              return <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${cls}`}>{status}</span>
            }
            return (
              <div key={clientName} className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                <div className="flex items-center justify-between px-5 py-3 bg-gray-50 border-b border-gray-200">
                  <div className="flex items-center gap-3">
                    <span className="font-bold text-gray-900">{clientName}</span>
                    <span className="text-xs text-gray-400">{docs.length} doc{docs.length !== 1 ? 's' : ''} · {totalItems} item{totalItems !== 1 ? 's' : ''}</span>
                  </div>
                  <span className="text-sm font-bold text-gray-700">{fmtPrice(clientTotal)}</span>
                </div>
                <div className="divide-y divide-gray-100">
                  {docs.map(doc => {
                    const docTotal = doc.lineItems.reduce((s, li) => s + lineAmt(li), 0)
                    return (
                      <div key={doc.id} className="px-5 py-3">
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            {typeBadge(doc.type)}
                            <span className="font-semibold text-sm text-gray-800">{doc.docNumber}</span>
                            <span className="text-xs text-gray-400">
                              {new Date(doc.date).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })}
                            </span>
                            {statusBadge(doc.status)}
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <span className="text-sm font-bold text-gray-800">{fmtPrice(docTotal)}</span>
                            <button
                              onClick={() => viewDocument(doc)}
                              className="text-xs px-2.5 py-1 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 border border-blue-200 font-medium"
                            >View</button>
                          </div>
                        </div>
                        <table className="w-full text-xs border-collapse">
                          <tbody>
                            {doc.lineItems.map((li, i) => {
                              const { sku: liSku, title: liTitle } = splitSkuTitle(li.description || '')
                              return (
                                <tr key={i} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                                  <td className="py-1 pr-3 text-gray-700 rounded-l">
                                    {liSku && <span className="font-mono text-indigo-600 mr-1.5">{liSku}</span>}
                                    {liTitle}
                                  </td>
                                  <td className="py-1 pr-3 text-right text-gray-400 w-10 whitespace-nowrap">×{li.qty}</td>
                                  <td className="py-1 pr-3 text-right text-gray-500 w-24 whitespace-nowrap">{fmtPrice(li.unitPrice)}</td>
                                  <td className="py-1 text-right font-semibold text-gray-800 w-24 whitespace-nowrap rounded-r">{fmtPrice(lineAmt(li))}</td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Tabs + Actions */}
      <div className="flex items-end justify-between border-b border-gray-200 mb-6">
        <div className="flex">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => { setTab(t.key); setShowArchive(false); setShowBin(false) }}
              className={`flex items-center gap-2 px-5 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
                tab === t.key ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-800'
              }`}
            >
              <span>{t.icon}</span>
              {t.label}
              <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${tab === t.key ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-500'}`}>
                {tabCounts[t.key]}
              </span>
            </button>
          ))}
        </div>
        <div className="flex gap-2 pb-2">
          <button onClick={() => setShowTemplate(true)} className="px-4 py-2 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 font-medium">Edit Template</button>
          {tab === 'backorders' ? (
            <Link href="/admin/backorders" className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium">Create Backorder</Link>
          ) : (
            <button onClick={() => { setCompileClient(null); setShowCreate(true) }} className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium">{cfg.createLabel}</button>
          )}
        </div>
      </div>

      {/* Client search — shown for all tabs */}
      <div className="mb-4">
        <div className="relative max-w-xs">
          <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z" />
          </svg>
          <input
            type="text"
            value={clientSearch}
            onChange={(e) => setClientSearch(e.target.value)}
            placeholder="Search client, doc # or SKU…"
            className="w-full pl-9 pr-8 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
          />
          {clientSearch && (
            <button onClick={() => setClientSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-xs">✕</button>
          )}
        </div>
      </div>

      {/* ── Back Orders Tab ── */}
      {tab === 'backorders' && loading && (
        <div className="flex items-center justify-center py-24 text-gray-400">
          <svg className="animate-spin h-8 w-8 mr-3" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"/>
          </svg>
          Loading back orders…
        </div>
      )}
      {tab === 'backorders' && !loading && (
        <div className="space-y-4">
          {Object.keys(backordersByClient).length === 0 ? (
            <div className="text-center py-16">
              <div className="text-5xl mb-4">🔄</div>
              <p className="text-lg font-semibold text-gray-600">No active back orders</p>
              <p className="text-sm text-gray-400 mt-1">Add backorders from the Back Orders page.</p>
            </div>
          ) : (
            Object.entries(backordersByClient)
              .filter(([, g]) => !searchLower
                || g.displayName.toLowerCase().includes(searchLower)
                || g.email?.toLowerCase().includes(searchLower)
                || g.items.some((b) => (b.sku || '').toLowerCase().includes(searchLower)))
              .sort(([, a], [, b]) => a.displayName.localeCompare(b.displayName))
              .map(([key, group]) => {
                const { displayName, email, items } = group
                const total = items.reduce((s, b) => s + b.price * b.qty, 0)
                const isOpen = openGroups.has(key)
                const groupCheckedCount = items.filter((b) => checkedBoIds.has(b.id)).length
                return (
                  <div key={key} className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                    {/* Client header — click anywhere to toggle */}
                    <div
                      className="flex items-center justify-between px-5 py-3 bg-gray-50 border-b border-gray-200 cursor-pointer select-none hover:bg-gray-100 transition-colors"
                      onClick={() => toggleGroup(key)}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {/* Chevron */}
                        <svg
                          className={`w-4 h-4 text-gray-400 flex-shrink-0 transition-transform duration-200 ${isOpen ? 'rotate-0' : '-rotate-90'}`}
                          fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                        </svg>
                        <span className="font-semibold text-gray-900">{displayName}</span>
                        <span className="text-xs text-gray-500">{items.length} item{items.length !== 1 ? 's' : ''} · {fmtPrice(total)}</span>
                        {email && <span className="text-xs text-gray-400 hidden sm:inline">{email}</span>}
                      </div>
                      <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                        {groupCheckedCount > 0 && (
                          <span className="text-xs text-indigo-600 font-semibold bg-indigo-50 border border-indigo-200 px-2 py-1 rounded-lg">
                            {groupCheckedCount} selected
                          </span>
                        )}
                        <span className="text-xs text-gray-400">→</span>
                        <button
                          onClick={() => handleCompile(key, 'quote')}
                          className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                            groupCheckedCount > 0
                              ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                              : 'bg-white border-gray-300 hover:bg-blue-50 hover:border-blue-400 hover:text-blue-700'
                          }`}
                        >
                          Quote{groupCheckedCount > 0 ? ` (${groupCheckedCount})` : ''}
                        </button>
                        <button
                          onClick={() => handleCompile(key, 'salesorder')}
                          className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                            groupCheckedCount > 0
                              ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                              : 'bg-white border-gray-300 hover:bg-blue-50 hover:border-blue-400 hover:text-blue-700'
                          }`}
                        >
                          Sales Order{groupCheckedCount > 0 ? ` (${groupCheckedCount})` : ''}
                        </button>
                        <button
                          onClick={() => handleCompile(key, 'invoice')}
                          className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                            groupCheckedCount > 0
                              ? 'bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-700'
                              : 'bg-white border-gray-300 hover:bg-blue-50 hover:border-blue-400 hover:text-blue-700'
                          }`}
                        >
                          Invoice{groupCheckedCount > 0 ? ` (${groupCheckedCount})` : ''}
                        </button>
                      </div>
                    </div>
                    {/* Line items — only when open */}
                    {isOpen && (
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-xs uppercase tracking-wider text-gray-400 border-b border-gray-100">
                            <th className="text-left px-5 py-2">SKU</th>
                            <th className="text-left px-5 py-2">Description</th>
                            <th className="text-left px-5 py-2">Brand</th>
                            <th className="text-center px-5 py-2">Qty</th>
                            <th className="text-right px-5 py-2">Price</th>
                            <th className="text-right px-5 py-2">Total</th>
                            <th className="text-center px-2 py-2 w-8" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                title={groupCheckedCount === items.length ? 'Deselect all' : 'Select all'}
                                checked={groupCheckedCount === items.length && items.length > 0}
                                onChange={() => {
                                  setCheckedBoIds((prev) => {
                                    const next = new Set(prev)
                                    if (groupCheckedCount === items.length) {
                                      items.forEach((b) => next.delete(b.id))
                                    } else {
                                      items.forEach((b) => next.add(b.id))
                                    }
                                    return next
                                  })
                                }}
                                className="w-4 h-4 rounded accent-indigo-600 cursor-pointer"
                              />
                            </th>
                            <th className="text-center px-5 py-2">Status</th>
                            <th className="w-8"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {items.map((b) => (
                            <tr key={b.id} className="border-b border-gray-50 hover:bg-gray-50/50">
                              <td className="px-5 py-2.5 font-mono text-xs text-blue-700 font-semibold">{b.sku || '—'}</td>
                              <td className="px-5 py-2.5 text-gray-700 break-words">{b.description}</td>
                              <td className="px-5 py-2.5 text-gray-500 text-xs">{b.brand || '—'}</td>
                              <td className="px-5 py-2.5 text-center text-gray-700">{b.qty}</td>
                              <td className="px-5 py-2.5 text-right text-gray-700">{fmtPrice(b.price)}</td>
                              <td className="px-5 py-2.5 text-right font-semibold">{fmtPrice(b.price * b.qty)}</td>
                              <td className="px-2 py-2.5 text-center" onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={checkedBoIds.has(b.id)}
                                  onChange={() => setCheckedBoIds((prev) => {
                                    const next = new Set(prev)
                                    if (next.has(b.id)) next.delete(b.id); else next.add(b.id)
                                    return next
                                  })}
                                  className="w-4 h-4 rounded accent-indigo-600 cursor-pointer"
                                />
                              </td>
                              <td className="px-5 py-2.5 text-center">
                                <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold capitalize ${BO_STATUS_COLORS[b.status] ?? 'bg-gray-100 text-gray-600'}`}>{b.status}</span>
                              </td>
                              <td className="px-2 py-2.5 text-center" onClick={(e) => e.stopPropagation()}>
                                {deleteConfirm === `bo-${b.id}` ? (
                                  <div className="flex items-center gap-1">
                                    <button
                                      onClick={async () => {
                                        const res = await fetch(`/api/admin/backorders/${b.id}`, { method: 'DELETE' })
                                        if (res.ok) {
                                          setBackorders((prev) => prev.filter((x) => x.id !== b.id))
                                          setCheckedBoIds((prev) => { const next = new Set(prev); next.delete(b.id); return next })
                                        }
                                        setDeleteConfirm(null)
                                      }}
                                      className="text-xs px-2 py-1 bg-red-600 text-white rounded-lg hover:bg-red-700"
                                    >Yes</button>
                                    <button onClick={() => setDeleteConfirm(null)} className="text-xs px-2 py-1 text-gray-400 hover:text-gray-600">No</button>
                                  </div>
                                ) : (
                                  <button
                                    onClick={() => setDeleteConfirm(`bo-${b.id}`)}
                                    className="text-gray-300 hover:text-red-500 transition-colors"
                                    title="Delete item"
                                  >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )
              })
          )}
        </div>
      )}

      {/* Content */}
      {tab === 'invoices' && showBin ? (
        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
            <p className="text-sm text-gray-500">{binDocs.length} Deleted Invoice{binDocs.length !== 1 ? 's' : ''}</p>
            {binDocs.length > 0 && (
              <button
                onClick={() => deleteConfirm === 'empty-bin' ? emptyBin() : setDeleteConfirm('empty-bin')}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-300 bg-red-50 text-red-700 hover:bg-red-100 transition-colors"
              >
                <IconTrash />
                {deleteConfirm === 'empty-bin' ? 'Confirm Empty Bin' : 'Empty Bin'}
              </button>
            )}
          </div>
          {binLoading ? (
            <div className="text-center py-16 text-gray-400">Loading...</div>
          ) : binDocs.length === 0 ? (
            <div className="text-center py-16">
              <div className="text-5xl mb-4">🗑️</div>
              <p className="text-lg font-semibold text-gray-600">Bin is empty</p>
              <p className="text-sm text-gray-400 mt-1">Deleted invoices appear here until permanently removed.</p>
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200 text-xs uppercase tracking-wider text-gray-500">
                  <th className="text-left py-3 px-4">Doc #</th>
                  <th className="text-left py-3 px-4">Date</th>
                  <th className="text-left py-3 px-4">Client</th>
                  <th className="text-left py-3 px-4">Description</th>
                  <th className="text-right py-3 px-4">Total</th>
                  <th className="text-left py-3 px-4">Deleted</th>
                  <th className="text-center py-3 px-4">Actions</th>
                </tr>
              </thead>
              <tbody>
                {binDocs.map((doc: any) => {
                  const sub = (doc.lineItems || []).reduce((s: number, li: any) => s + lineAmt(li), 0)
                  const disc = sub * (doc.discountPct || 0) / 100
                  const ship = doc.shippingCost || 0
                  const docTotal = sub - disc + ship
                  const firstDesc = doc.lineItems?.[0]?.description || '—'
                  return (
                    <tr key={`bin-${doc.id}`} className="border-b border-gray-100 hover:bg-gray-50 transition-colors">
                      <td className="py-3 px-4 font-mono font-semibold text-blue-700 text-xs">{doc.docNumber}</td>
                      <td className="py-3 px-4 text-xs text-gray-500">{fmtDate(doc.date)}</td>
                      <td className="py-3 px-4 text-xs font-medium">{doc.clientName}</td>
                      <td className="py-3 px-4 text-xs text-gray-600 break-words">{firstDesc}</td>
                      <td className="py-3 px-4 text-xs text-right font-semibold">{fmtPrice(docTotal)}</td>
                      <td className="py-3 px-4 text-xs text-gray-500">{doc.deletedAt ? fmtDate(doc.deletedAt.slice(0, 10)) : '—'}</td>
                      <td className="py-3 px-4 text-center">
                        <div className="flex items-center justify-center gap-2">
                          <button
                            onClick={() => restoreFromBin(doc.id)}
                            className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-green-300 bg-green-50 text-green-700 hover:bg-green-100 transition-colors"
                          >
                            ↩ Restore
                          </button>
                          {deleteConfirm === doc.id ? (
                            <button
                              onClick={() => permanentlyDeleteFromBin(doc.id)}
                              className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-300 bg-red-600 text-white hover:bg-red-700 transition-colors"
                            >
                              Confirm
                            </button>
                          ) : (
                            <button
                              onClick={() => setDeleteConfirm(doc.id)}
                              className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-gray-300 text-gray-500 hover:bg-gray-50 hover:text-red-600 transition-colors"
                            >
                              Delete Permanently
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : tab !== 'backorders' && loading ? (
        <div className="text-center py-16 text-gray-400">Loading...</div>
      ) : tab !== 'backorders' && totalCount === 0 && !clientSearch ? (
        <div className="text-center py-16">
          <div className="text-5xl mb-4">{cfg.icon}</div>
          <p className="text-lg font-semibold text-gray-600">No {cfg.label} yet</p>
          <p className="text-sm text-gray-400 mt-1 mb-5">
            {tab === 'quotes' && 'Create a quote, or tick the Quote phase + add a number in a Back Order.'}
            {tab === 'salesorders' && 'Create a sales order, or tick the Sales Order phase + add a number in a Back Order.'}
            {tab === 'invoices' && 'Create an invoice, or tick the Invoice phase + add a number in a Back Order.'}
          </p>
          <button onClick={() => setShowCreate(true)} className="px-5 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700">{cfg.createLabel}</button>
        </div>
      ) : (
        <>
          {/* ── P&L Summary Cards (Invoices tab only) ── */}
          {tab === 'invoices' && (
            <div className="mb-5">
              <div className="flex items-center gap-2 mb-2">
                <button
                  onClick={() => setShowPL((v) => !v)}
                  className="flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 border border-gray-300 rounded-lg text-gray-500 hover:bg-gray-50 hover:text-gray-700 transition-colors"
                >
                  <svg className={`w-3 h-3 transition-transform ${showPL ? '' : '-rotate-90'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                  {showPL ? 'Hide' : 'Show'} P&amp;L
                </button>
              </div>
            {showPL && (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <div className="bg-white border border-gray-200 rounded-xl p-4">
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Total Invoiced</p>
                  <p className="text-lg font-bold text-gray-800">{fmtPrice(plTotalRevenue)}</p>
                  <p className="text-xs text-gray-400 mt-0.5">{invoiceDocs.length} invoice{invoiceDocs.length !== 1 ? 's' : ''}</p>
                </div>
                <div className="bg-white border border-gray-200 rounded-xl p-4">
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Collected</p>
                  <p className="text-lg font-bold text-green-700">{fmtPrice(plRevenue)}</p>
                  <p className="text-xs text-gray-400 mt-0.5">{paidInvoices.length} paid / complete</p>
                </div>
                <div className="bg-white border border-gray-200 rounded-xl p-4">
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Outstanding</p>
                  <p className="text-lg font-bold text-orange-600">{fmtPrice(plOutstanding)}</p>
                  <p className="text-xs text-gray-400 mt-0.5">Draft &amp; sent invoices</p>
                </div>
                <div className="bg-white border border-gray-200 rounded-xl p-4">
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Cost of Goods</p>
                  <p className="text-lg font-bold text-gray-700">{fmtPrice(plCogs)}</p>
                  <p className="text-xs text-gray-400 mt-0.5">From paid invoices</p>
                </div>
                <div className={`border rounded-xl p-4 ${plGrossProfit >= 0 ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Gross Profit</p>
                  <p className={`text-lg font-bold ${plGrossProfit >= 0 ? 'text-green-700' : 'text-red-600'}`}>{fmtPrice(plGrossProfit)}</p>
                  <p className="text-xs text-gray-400 mt-0.5">{plGrossProfit >= 0 ? 'Profit' : 'Loss'}</p>
                </div>
                <div className={`border rounded-xl p-4 ${plMargin >= 0 ? 'bg-blue-50 border-blue-200' : 'bg-red-50 border-red-200'}`}>
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Margin</p>
                  <p className={`text-lg font-bold ${plMargin >= 0 ? 'text-blue-700' : 'text-red-600'}`}>{plMargin.toFixed(1)}%</p>
                  <p className="text-xs text-gray-400 mt-0.5">Gross margin</p>
                </div>
              </div>
            )}
            </div>
          )}

          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-3">
              <p className="text-sm text-gray-500">{totalCount} {showArchive ? 'Archived' : ''} {cfg.label}</p>
              {tab === 'quotes' && !showArchive && (
                <button
                  onClick={async () => {
                    setRenumberingQuotes(true)
                    setRenumberQuotesResult(null)
                    try {
                      const res = await fetch('/api/admin/orders/renumber-quotes', { method: 'POST' })
                      const data = await res.json()
                      if (res.ok) {
                        setRenumberQuotesResult(`✓ Renumbered ${data.renumbered} Quotes`)
                        await load({ force: true })
                      } else {
                        setRenumberQuotesResult(`Error: ${data.error}`)
                      }
                    } finally {
                      setRenumberingQuotes(false)
                      setTimeout(() => setRenumberQuotesResult(null), 3000)
                    }
                  }}
                  disabled={renumberingQuotes}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-purple-300 bg-purple-50 text-purple-700 hover:bg-purple-100 transition-colors disabled:opacity-50"
                >
                  {renumberingQuotes ? '⏳ Renumbering…' : renumberQuotesResult || '↻ Renumber Quotes'}
                </button>
              )}
              {tab === 'salesorders' && !showArchive && (
                <button
                  onClick={async () => {
                    setRenumberingSODocs(true)
                    setRenumberSOResult(null)
                    try {
                      const res = await fetch('/api/admin/orders/renumber-so', { method: 'POST' })
                      const data = await res.json()
                      if (res.ok) {
                        setRenumberSOResult(`✓ Renumbered ${data.renumbered} Sales Orders`)
                        await load({ force: true })
                      } else {
                        setRenumberSOResult(`Error: ${data.error}`)
                      }
                    } finally {
                      setRenumberingSODocs(false)
                      setTimeout(() => setRenumberSOResult(null), 3000)
                    }
                  }}
                  disabled={renumberingSODocs}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-purple-300 bg-purple-50 text-purple-700 hover:bg-purple-100 transition-colors disabled:opacity-50"
                >
                  {renumberingSODocs ? '⏳ Renumbering…' : renumberSOResult || '↻ Renumber SO'}
                </button>
              )}
              <button
                onClick={() => { setShowArchive((v) => !v); setShowBin(false) }}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                  showArchive
                    ? 'bg-amber-50 border-amber-300 text-amber-700 hover:bg-amber-100'
                    : 'bg-white border-gray-300 text-gray-500 hover:bg-gray-50 hover:text-gray-700'
                }`}
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8l1 12a2 2 0 002 2h8a2 2 0 002-2l1-12" />
                </svg>
                {showArchive ? 'Back to Active' : 'View Archive'}
              </button>
              {tab === 'invoices' && (
                <button
                  onClick={() => {
                    const next = !showBin
                    setShowBin(next)
                    setShowArchive(false)
                    if (next) loadBin()
                  }}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                    showBin
                      ? 'bg-red-50 border-red-300 text-red-700 hover:bg-red-100'
                      : 'bg-white border-gray-300 text-gray-500 hover:bg-gray-50 hover:text-gray-700'
                  }`}
                >
                  <IconTrash />
                  {showBin ? 'Back to Active' : 'Bin'}
                  {binDocs.length > 0 && (
                    <span className={`px-1.5 py-0.5 rounded-full text-xs font-semibold ${showBin ? 'bg-red-100 text-red-700' : 'bg-gray-100 text-gray-500'}`}>{binDocs.length}</span>
                  )}
                </button>
              )}
            </div>
            {!showArchive && (
              <div className="flex items-center gap-4 text-sm font-semibold">
                {(depositTotals.paid > 0.005 || depositTotals.due > 0.005) && (
                  <>
                    <span className="text-green-600">Deposits Paid: {fmtPrice(depositTotals.paid)}</span>
                    <span className="text-amber-600">Deposits Due: {fmtPrice(depositTotals.due)}</span>
                  </>
                )}
                <span className="text-gray-700">Total (excl. VAT): {fmtPrice(grandTotal)}</span>
              </div>
            )}
          </div>

          <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
            <div ref={docTableRef} className="overflow-hidden">
              <table className="w-full text-sm table-fixed">
                <colgroup>
                  <col style={{ width: docColW.docNumber }} />
                  <col style={{ width: docColW.date }} />
                  <col style={{ width: docColW.client }} />
                  <col style={{ width: docColW.description }} />
                  <col style={{ width: docColW.total }} />
                  <col style={{ width: docColW.status }} />
                  <col style={{ width: docColW.paymentType }} />
                  <col style={{ width: docColW.source }} />
                  <col style={{ width: docActionsW }} />
                </colgroup>
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200 text-xs uppercase tracking-wider">
                    {(() => {
                      const RHandle = ({ col }: { col: string }) => (
                        <div
                          onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); const startX = e.clientX; const startW = (e.currentTarget as HTMLElement).closest('th')?.offsetWidth ?? 100; const onMove = (ev: MouseEvent) => setDocWidth(col, cappedDocWidth(col, startW + ev.clientX - startX)); const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }; document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp) }}
                          onClick={e => e.stopPropagation()}
                          className="absolute right-0 top-1 bottom-1 w-px bg-gray-300 cursor-col-resize hover:w-[3px] hover:bg-blue-400 select-none z-10 transition-all"
                        />
                      )
                      const SortTh = ({ col, label, align = 'left' }: { col: string; label: string; align?: 'left'|'right'|'center' }) => {
                        const active = docSortBy === col
                        return (
                          <th style={{ position: 'relative' }} className={`py-3 px-4 cursor-pointer select-none group whitespace-nowrap text-${align} ${active ? 'text-gray-900 font-semibold' : 'text-gray-500 hover:text-gray-700'}`}
                            onClick={() => { if (active) setDocSortDir(d => d === 'asc' ? 'desc' : 'asc'); else { setDocSortBy(col); setDocSortDir('asc') } }}>
                            <span className="inline-flex items-center gap-1">{label}
                              <span className={`transition-opacity ${active ? 'opacity-100' : 'opacity-0 group-hover:opacity-40'}`}>{active && docSortDir === 'desc' ? '↑' : '↓'}</span>
                            </span>
                            <RHandle col={col} />
                          </th>
                        )
                      }
                      const PlainTh = ({ col, label, align = 'center' }: { col: string; label: string; align?: string }) => (
                        <th style={{ position: 'relative' }} className={`py-3 px-4 text-${align} text-gray-500`}>
                          {label}<RHandle col={col} />
                        </th>
                      )
                      return (
                        <>
                          <SortTh col="docNumber" label="Doc #" />
                          <SortTh col="date" label="Date" />
                          <SortTh col="client" label="Client" />
                          <PlainTh col="description" label="Description" align="left" />
                          <SortTh col="total" label="Total" align="right" />
                          <SortTh col="status" label="Status" align="center" />
                          <PlainTh col="paymentType" label="Payment Type" />
                          <PlainTh col="source" label="Source" />
                          <th data-doc-actions className="text-right py-3 px-4 text-gray-500">
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                            <span>Actions</span>
                            <button onClick={autoFitDocCols} title="Auto-fit columns to page" className="text-xs px-1.5 py-0.5 rounded border border-gray-300 text-gray-400 hover:border-blue-400 hover:text-blue-500 font-medium leading-none">Fit</button>
                            </span>
                          </th>
                        </>
                      )
                    })()}
                  </tr>
                </thead>
                <tbody>
                  {/* Backorder-derived rows */}
                  {boRows.map((b) => (
                    <tr key={`bo-${b.id}`} className="border-b border-gray-100 hover:bg-gray-50 transition-colors">
                      <td className="py-3 px-4 font-mono font-semibold text-blue-700">{cfg.boDocNum(b)}</td>
                      <td className="py-3 px-4 text-gray-500">{fmtDate(cfg.boDate(b) ?? b.createdAt)}</td>
                      <td className="py-3 px-4 font-medium">{b.clientName}</td>
                      <td className="py-3 px-4 text-gray-600 break-words text-xs font-bold">{b.description}</td>
                      <td className="py-3 px-4 text-right font-semibold">{fmtPrice(b.price * b.qty)}</td>
                      <td className="py-3 px-4 text-center">
                        <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold capitalize ${BO_STATUS_COLORS[b.status] ?? 'bg-gray-100 text-gray-600'}`}>{b.status}</span>
                      </td>
                      <td className="py-3 px-4 text-center"></td>
                      <td className="py-3 px-4 text-center">
                        <span className="text-xs font-bold bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">Back Order</span>
                      </td>
                      <td className="py-3 px-4 text-center">
                        <ActionsDropdown items={[
                          { label: 'View', icon: <IconView />, onClick: () => viewBackorder(b) },
                          { label: 'Print', icon: <IconPrint />, onClick: () => doPrint(boToViewData(b), template) },
                          { label: 'Email', icon: <IconEmail />, onClick: () => doEmail(boToViewData(b), template) },
                          { label: 'Download', icon: <IconDownload />, onClick: () => doDownload(boToViewData(b), template) },
                          'separator' as const,
                          { label: 'Push to Sage', onClick: () => {}, disabled: true, className: 'text-gray-400' },
                          'separator' as const,
                          {
                            label: 'Delete',
                            icon: <IconTrash />,
                            className: 'text-red-500',
                            onClick: () => setConfirmDelete({
                              label: `${cfg.boDocNum(b)} — ${b.clientName}`,
                              onConfirm: async () => {
                                const res = await fetch(`/api/admin/backorders/${b.id}`, { method: 'DELETE' })
                                if (res.ok) setBackorders((prev) => prev.filter((x) => x.id !== b.id))
                              },
                            }),
                          },
                        ]} />
                      </td>
                    </tr>
                  ))}

                  {/* Standalone document rows */}
                  {pagedDocRows.map((doc) => {
                    const sub = doc.lineItems.reduce((s, li) => s + lineAmt(li), 0)
                    const disc = sub * ((doc as any).discountPct || 0) / 100
                    const ship = (doc as any).shippingCost || 0
                    const docTotal = sub - disc + ship
                    const amtPaid = (doc as any).amountPaid || 0
                    const docCredit = (doc as any).creditApplied || 0
                    const docBalance = Math.max(0, docTotal - amtPaid - docCredit)
                    const isPartiallyPaid = doc.type === 'invoice' && (amtPaid > 0 || docCredit > 0.005) && docBalance > 0.005 && doc.status !== 'paid' && doc.status !== 'archived'
                    const hasOutstanding = doc.type === 'invoice' && docBalance > 0.005 && doc.status !== 'paid' && doc.status !== 'archived'
                    const payMethods = docPaymentMethods(doc)
                    const firstDesc = doc.lineItems?.[0]?.description || '—'
                    return (
                      <tr key={`doc-${doc.id}`} onDoubleClick={() => setEditDocState(doc)} className={`border-b border-gray-100 transition-colors cursor-pointer ${(doc as any).redFlag ? 'bg-red-50 hover:bg-red-100' : (doc as any).depositReceived ? 'bg-yellow-50 hover:bg-yellow-100' : (doc as any).shippingAdded ? 'bg-blue-50 hover:bg-blue-100' : isPartiallyPaid ? 'bg-red-950/10 hover:bg-red-950/15' : doc.status === 'paid' ? 'bg-green-50 hover:bg-green-100' : (doc.type === 'quote' && doc.status === 'sent') ? 'bg-green-50 hover:bg-green-100' : 'hover:bg-gray-50'}`}>
                        <td className="py-3 px-4 text-xs">
                          <div className="font-mono font-bold text-blue-700">{doc.docNumber}</div>
                          {(doc as any).consignment && doc.type === 'salesorder' && (
                            <div className="inline-block mt-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-teal-100 text-teal-700">Consignment</div>
                          )}
                          {(doc as any).sourceQuoteNumber && (
                            <div className="text-xs font-bold text-gray-400 mt-0.5">Q: {(doc as any).sourceQuoteNumber}</div>
                          )}
                          {(doc as any).sourceSalesOrderNumber && (
                            <div className="text-xs font-bold text-gray-400 mt-0.5">SO: {(doc as any).sourceSalesOrderNumber}</div>
                          )}
                          {(doc as any).linkedInvoiceNumber && (doc.type === 'salesorder' || doc.type === 'quote') && (
                            <div className="text-xs font-bold text-gray-400 mt-0.5">INV: {(doc as any).linkedInvoiceNumber}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-xs font-bold text-gray-500">{fmtDate(doc.date)}</td>
                        <td className="py-3 px-4 text-xs font-bold">{doc.clientName}</td>
                        <td className="py-3 px-4 text-xs font-bold text-gray-600 break-words">{firstDesc}</td>
                        <td className="py-3 px-4 text-xs text-right">
                          <div className="font-bold">{fmtPrice(docTotal)}</div>
                          {docCredit > 0.005 && doc.status !== 'archived' && <div className="text-xs font-bold text-green-600 mt-0.5" title="Customer credit applied to this invoice">Credit -{fmtPrice(docCredit)}</div>}
                          {isPartiallyPaid && <div className="text-xs text-red-600 font-bold mt-0.5">Due {fmtPrice(docBalance)}</div>}
                          {amtPaid > 0 && !isPartiallyPaid && doc.status !== 'paid' && doc.status !== 'archived' && <div className="text-xs font-bold text-green-600 mt-0.5">Paid {fmtPrice(amtPaid)}</div>}
                          {/* Pre Order Deposit quotes: show the deposit due/received even before a formal Record Payment */}
                          {(doc as any).preOrderDeposit && amtPaid === 0 && ((doc as any).depositPaid || 0) > 0.005 && doc.status !== 'archived' && (
                            <div className="text-xs text-amber-600 font-bold mt-0.5">Deposit {fmtPrice((doc as any).depositPaid)}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <div className="flex flex-col items-center gap-1">
                            <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold capitalize ${DOC_STATUS_COLORS[doc.status] ?? 'bg-gray-100 text-gray-600'}`}>{doc.status}</span>
                            {(doc as any).sentToPackingList && (
                              <span title="Sent to Packing List">
                                <svg className="w-5 h-5 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10" /></svg>
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-center">
                          {payMethods.length > 0 ? (
                            <div className="flex flex-col items-center gap-0.5">
                              {payMethods.map((m, i) => (
                                <span key={m} title={`Payment method: ${m}`} className={`text-xs font-bold px-2 py-0.5 rounded-full bg-gray-100 ${i === 0 ? 'text-gray-700' : 'text-gray-500'}`}>{m}</span>
                              ))}
                            </div>
                          ) : null}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <div className="flex flex-col items-center gap-1">
                            <span className="text-xs font-bold bg-blue-50 text-blue-500 px-2 py-0.5 rounded-full">Standalone</span>
                            {(doc as any).preOrderDeposit && (
                              <span className="text-xs font-bold bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">Pre Order Deposit</span>
                            )}
                            {isPartiallyPaid && (
                              <span className="text-xs font-bold bg-red-100 text-red-700 px-2 py-0.5 rounded-full">
                                Partial · Due {fmtPrice(docBalance)}
                              </span>
                            )}
                            {doc.type === 'invoice' && docCredit > 0.005 && (
                              <span className="text-xs font-bold bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full" title="Customer credit applied to this invoice">
                                Credit Applied {fmtPrice(docCredit)}
                              </span>
                            )}
                            {doc.type === 'invoice' && (() => {
                              const key = doc.clientName.toLowerCase().replace(/\s+/g, '_')
                              const bal = creditBalances[key]
                              return bal && bal > 0 ? (
                                <span className="text-xs font-bold bg-green-100 text-green-700 px-2 py-0.5 rounded-full" title={`Credit balance: R${bal.toFixed(2)}`}>
                                  Credit R{bal.toFixed(2)}
                                </span>
                              ) : null
                            })()}
                          </div>
                        </td>
                        <td data-doc-actions className="py-3 px-4 text-center">
                          <ActionsDropdown items={[
                            {
                              label: isPartiallyPaid ? `Record Payment (Due ${fmtPrice(docBalance)})` : 'Record Payment',
                              icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" /></svg>,
                              className: isPartiallyPaid ? 'text-red-600 font-semibold' : (amtPaid > 0 || doc.status === 'paid' ? 'text-green-600 font-semibold' : 'text-blue-600'),
                              onClick: () => handleRecordPayment(doc),
                            },
                            ...(isMainAdmin && doc.status !== 'paid' && doc.status !== 'archived' ? [{
                              label: 'Mark as Paid',
                              icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
                              className: 'text-green-600',
                              onClick: async () => {
                                const res = await fetch(`/api/admin/orders/documents/${doc.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'paid' }) })
                                if (res.ok) setDocuments((prev) => prev.map((d) => d.id === doc.id ? { ...d, status: 'paid' } : d))
                              },
                            }] : []),
                            {
                              label: (doc as any).depositReceived ? '✓ Deposit Received' : 'Deposit Paid',
                              icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
                              className: (doc as any).depositReceived ? 'text-yellow-600 font-semibold' : 'text-yellow-600',
                              onClick: async () => {
                                const newVal = !(doc as any).depositReceived
                                const res = await fetch(`/api/admin/orders/documents/${doc.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ depositReceived: newVal }) })
                                if (res.ok) setDocuments(prev => prev.map(d => d.id === doc.id ? { ...d, depositReceived: newVal } as any : d))
                              },
                            },
                            {
                              label: 'Edit',
                              icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>,
                              onClick: () => setEditDocState(doc),
                            },
                            { label: 'View', icon: <IconView />, onClick: () => viewDocument(doc) },
                            { label: 'Print', icon: <IconPrint />, onClick: () => { const ba = (doc as any).bankAccountId ? allBankAccounts.find((b: BankAccount) => b.id === (doc as any).bankAccountId) : undefined; doPrint(docToViewData(doc), template, ba) } },
                            { label: 'Email', icon: <IconEmail />, onClick: () => { const ba = (doc as any).bankAccountId ? allBankAccounts.find((b: BankAccount) => b.id === (doc as any).bankAccountId) : undefined; doEmail(docToViewData(doc), template, ba) } },
                            { label: 'Download', icon: <IconDownload />, onClick: () => { const ba = (doc as any).bankAccountId ? allBankAccounts.find((b: BankAccount) => b.id === (doc as any).bankAccountId) : undefined; doDownload(docToViewData(doc), template, ba) } },
                            { label: 'Send to WhatsApp', icon: <IconWhatsApp />, className: 'text-green-600', onClick: () => { const ba = (doc as any).bankAccountId ? allBankAccounts.find((b: BankAccount) => b.id === (doc as any).bankAccountId) : undefined; doWhatsApp(docToViewData(doc), template, ba) } },
                            ...(doc.type === 'quote' ? [
                              {
                                label: doc.status === 'sent' ? '✓ Quote Sent' : 'Quote Sent',
                                icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>,
                                className: doc.status === 'sent' ? 'text-green-600 font-semibold' : 'text-gray-700',
                                onClick: async () => {
                                  const newStatus = doc.status === 'sent' ? 'draft' : 'sent'
                                  const res = await fetch(`/api/admin/orders/documents/${doc.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: newStatus }) })
                                  if (res.ok) setDocuments(prev => prev.map(d => d.id === doc.id ? { ...d, status: newStatus } : d))
                                },
                              },
                              {
                                label: 'Send to Sales Order',
                                icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>,
                                className: 'text-blue-600',
                                onClick: () => handleConvertQuote(doc, 'salesorder'),
                              },
                              {
                                label: 'Send to Invoice',
                                icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>,
                                className: 'text-indigo-600',
                                onClick: () => setSendToInvoiceQuote(doc),
                              },
                              {
                                label: 'Send Items to Invoice…',
                                icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h10M4 18h6m8-3v6m-3-3h6" /></svg>,
                                className: 'text-indigo-600',
                                disabled: doc.status === 'archived' || doc.status === 'rejected',
                                onClick: () => setSendQuoteItems(doc),
                              },
                            ] : []),
                            ...(doc.type === 'salesorder' ? [{
                              label: 'Send to Invoice',
                              icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>,
                              className: 'text-indigo-600',
                              onClick: () => handleSendSOToInvoice(doc),
                            }, {
                              label: 'Send Items to Invoice…',
                              icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h10M4 18h6m8-3v6m-3-3h6" /></svg>,
                              className: 'text-indigo-600',
                              disabled: doc.status === 'archived',
                              onClick: () => setSendSOItems(doc),
                            }, {
                              label: (doc as any).sentToPackingList ? '✓ Sent to Packing List' : 'Send to Packing List',
                              icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8l1 12h12L19 8" /></svg>,
                              className: (doc as any).sentToPackingList ? 'text-gray-400' : 'text-blue-600',
                              disabled: !!(doc as any).sentToPackingList,
                              onClick: () => { if (!(doc as any).sentToPackingList) handleSendToPackingList(doc) },
                            }] : []),
                            ...(doc.type === 'invoice' ? [{
                              label: (doc as any).sentToPackingList ? '✓ Sent to Packing List' : 'Send to Packing List',
                              icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8l1 12h12L19 8" /></svg>,
                              className: (doc as any).sentToPackingList ? 'text-gray-400' : 'text-blue-600',
                              disabled: !!(doc as any).sentToPackingList,
                              onClick: () => { if (!(doc as any).sentToPackingList) handleSendToPackingList(doc) },
                            }, {
                              label: (doc as any).shippingAdded ? '✓ Shipping Added' : 'Add Shipping',
                              icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8l1 12h12L19 8M9 12h6m-6 4h6" /><rect x="9" y="11" width="6" height="5" rx="0.5" strokeWidth={0} fill="none" /></svg>,
                              className: (doc as any).shippingAdded ? 'text-blue-600 font-semibold' : 'text-blue-600',
                              onClick: async () => {
                                const newVal = !(doc as any).shippingAdded
                                const res = await fetch(`/api/admin/orders/documents/${doc.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shippingAdded: newVal }) })
                                if (res.ok) setDocuments(prev => prev.map(d => d.id === doc.id ? { ...d, shippingAdded: newVal } as any : d))
                              },
                            }] : []),
                            ...(doc.type === 'invoice' ? [{
                              label: driveUploading === doc.id ? 'Uploading…' : (doc as any).driveFileId ? '✓ Saved to Drive' : 'Download to Drive',
                              icon: <svg className="w-4 h-4" viewBox="0 0 87.3 78" fill="currentColor"><path d="M6.6 66.85l3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8H0c0 1.55.4 3.1 1.2 4.5zm40.15-14.85H27.45L13.7 76.8c1.35.8 2.9 1.2 4.5 1.2h50.6c1.6 0 3.15-.45 4.5-1.2L59.55 52zm20.35 0l13.75 23.8c1.35-.8 2.5-1.9 3.3-3.3l3.85-6.65c.8-1.4 1.2-2.95 1.2-4.5zm-5.6-9.45L43.65 14.2 25.8 44.85c1.3.15 2.6.25 3.85.25h33zm-27.85 0H20c-5.5 0-10.4-3-13.05-7.5L0 26.45C0 24.9.4 23.35 1.2 21.9l18.65-32.3C21.2 8.05 23.3 6.85 25.65 6.85c2.35 0 4.5 1.2 5.8 3.15l12.2 21.2zm26.3 0L47.45 14.5c.8-1.4 2.35-2.1 3.9-1.95C54.7 12.9 57.45 11 57.45 8s-2.75-4.9-5.85-4.9l-8 .05L25.8 34.55h33.8c1.25 0 2.55-.1 3.85-.25z" /></svg>,
                              className: (doc as any).driveFileId ? 'text-green-600 font-semibold' : 'text-gray-700',
                              disabled: driveUploading === doc.id,
                              onClick: () => handleDriveUpload(doc),
                            }] : []),
                            'separator' as const,
                            {
                              label: hasOutstanding ? 'Archive (pay first)' : 'Send to Archive',
                              icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8l1 12h12L19 8" /></svg>,
                              className: hasOutstanding ? 'text-gray-300' : 'text-gray-500',
                              disabled: hasOutstanding,
                              onClick: async () => {
                                if (!window.confirm(`Archive ${doc.docNumber} for ${doc.clientName}?\n\nThis moves it out of the active list.`)) return
                                const res = await fetch(`/api/admin/orders/documents/${doc.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'archived' }) })
                                if (res.ok) {
                                  const updated = await res.json()
                                  setDocuments((prev) => prev.map((d) => d.id === doc.id ? updated : d))
                                }
                              },
                            },
                            { label: 'Push to Sage', onClick: () => {}, disabled: true, className: 'text-gray-400' },
                            'separator' as const,
                            {
                              label: (doc as any).redFlag ? '🚩 Remove Flag' : '🚩 Red Flag',
                              className: (doc as any).redFlag ? 'text-red-600 font-semibold' : 'text-red-500',
                              onClick: async () => {
                                const newFlag = !(doc as any).redFlag
                                const res = await fetch(`/api/admin/orders/documents/${doc.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redFlag: newFlag }) })
                                if (res.ok) setDocuments(prev => prev.map(d => d.id === doc.id ? { ...d, redFlag: newFlag } as any : d))
                              },
                            },
                            {
                              label: 'Delete',
                              icon: <IconTrash />,
                              className: 'text-red-500',
                              onClick: () => setConfirmDelete({
                                label: `${doc.docNumber} — ${doc.clientName}`,
                                onConfirm: () => deleteDocument(doc.id),
                              }),
                            },
                          ]} />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {tab !== 'backorders' && docPageCount > 1 && (
              <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100 bg-white rounded-b-xl">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500">Rows per page:</span>
                  {[25, 50, 75, 100].map(n => (
                    <button
                      key={n}
                      onClick={() => { setDocPageSize(n); setDocPage(1) }}
                      className={`px-2.5 py-1 text-xs rounded-lg font-semibold border transition-colors ${docPageSize === n ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}
                    >{n}</button>
                  ))}
                  <span className="text-xs text-gray-400 ml-2">{docRows.length} total</span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setDocPage(p => Math.max(1, p - 1))}
                    disabled={safeDocPage === 1}
                    className="px-2.5 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40"
                  >‹ Prev</button>
                  {Array.from({ length: docPageCount }, (_, i) => i + 1)
                    .filter(p => p === 1 || p === docPageCount || Math.abs(p - safeDocPage) <= 2)
                    .reduce<(number | 'ellipsis')[]>((acc, p, i, arr) => {
                      if (i > 0 && p - (arr[i - 1] as number) > 1) acc.push('ellipsis')
                      acc.push(p)
                      return acc
                    }, [])
                    .map((p, i) => p === 'ellipsis'
                      ? <span key={`e${i}`} className="px-1 text-xs text-gray-400">…</span>
                      : <button key={p} onClick={() => setDocPage(p as number)}
                          className={`w-8 h-7 text-xs rounded-lg border font-semibold transition-colors ${safeDocPage === p ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}
                        >{p}</button>
                    )}
                  <button
                    onClick={() => setDocPage(p => Math.min(docPageCount, p + 1))}
                    disabled={safeDocPage === docPageCount}
                    className="px-2.5 py-1 text-xs rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40"
                  >Next ›</button>
                </div>
              </div>
            )}

            {/* Page size selector when only 1 page */}
            {tab !== 'backorders' && docPageCount === 1 && docRows.length > 0 && (
              <div className="flex items-center gap-2 px-4 py-2 border-t border-gray-100 bg-white rounded-b-xl">
                <span className="text-xs text-gray-500">Rows per page:</span>
                {[25, 50, 75, 100].map(n => (
                  <button
                    key={n}
                    onClick={() => { setDocPageSize(n); setDocPage(1) }}
                    className={`px-2.5 py-1 text-xs rounded-lg font-semibold border transition-colors ${docPageSize === n ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}
                  >{n}</button>
                ))}
                <span className="text-xs text-gray-400 ml-2">{docRows.length} total</span>
              </div>
            )}
          </div>
        </>
      )}

      {/* Modals */}
      {showTemplate && (
        <TemplateModal template={template} onSave={setTemplate} onClose={() => setShowTemplate(false)} />
      )}
      {showCreate && (
        <CreateDocumentModal
          docType={compileClient ? compileDocType : cfg.docType}
          template={template}
          clients={clients}
          prefilledClient={compileClient ?? undefined}
          prefilledItems={compileClient?.items}
          shippingEnabled={shippingEnabled}
          stockDeductionEnabled={stockDeductionEnabled}
          onCreated={async (doc) => {
            setDocuments((prev) => [doc, ...prev])
            setCompileClient(null)
            if (pendingCompile) {
              const { ids, docType: ct } = pendingCompile
              const phaseUpdate: Record<string, unknown> = {}
              if (ct === 'quote') { phaseUpdate.phaseQuote = true; phaseUpdate.quoteNumber = doc.docNumber }
              else if (ct === 'salesorder') { phaseUpdate.phaseSalesOrder = true; phaseUpdate.salesOrderNumber = doc.docNumber }
              else if (ct === 'invoice') { phaseUpdate.phaseInvoice = true; phaseUpdate.invoiceNumber = doc.docNumber }
              const patched = await Promise.all(
                ids.map((id) =>
                  fetch(`/api/admin/backorders/${id}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(phaseUpdate),
                  }).then((r) => r.ok ? r.json() : null)
                )
              )
              if (ct === 'invoice') {
                const done = new Set(ids)
                setBackorders((prev) => prev.filter((b) => !done.has(b.id)))
                setCheckedBoIds((prev) => { const next = new Set(prev); done.forEach((id) => next.delete(id)); return next })
              } else {
                const updMap = new Map(patched.filter(Boolean).map((b: any) => [b.id, b]))
                setBackorders((prev) => prev.map((b) => updMap.has(b.id) ? updMap.get(b.id) as Backorder : b))
              }
              setPendingCompile(null)
            }
          }}
          onClose={() => { setShowCreate(false); setCompileClient(null) }}
        />
      )}
      {viewData && (
        <ViewDocumentModal data={viewData} template={template} bankAccounts={allBankAccounts} onClose={() => setViewData(null)} />
      )}
      {editDocState && (
        <CreateDocumentModal
          docType={editDocState.type}
          template={template}
          clients={clients}
          editDoc={editDocState}
          shippingEnabled={shippingEnabled}
          stockDeductionEnabled={stockDeductionEnabled}
          onCreated={(updated) => {
            setDocuments((prev) => prev.map((d) => d.id === updated.id ? updated : d))
            setEditDocState(null)
          }}
          onClose={() => setEditDocState(null)}
          onRecordInlinePayment={handleInlinePayment}
          onDocumentUpdated={(updated) => {
            setDocuments((prev) => prev.map((d) => d.id === updated.id ? updated : d))
            const key = updated.clientName.toLowerCase().replace(/\s+/g, '_')
            fetch(`/api/admin/customer-credits/${key}`)
              .then(r => r.ok ? r.json() : { balance: 0 })
              .then(rec => setCreditBalances(prev => ({ ...prev, [key]: rec.balance ?? 0 })))
              .catch(() => {})
          }}
        />
      )}
      {paymentModal && (
        <PaymentModal
          doc={paymentModal}
          clientCreditBalance={clientCreditBalance}
          paymentForm={paymentForm}
          setPaymentForm={setPaymentForm}
          onSave={handleSavePayment}
          onClose={() => setPaymentModal(null)}
        />
      )}
      {sendToInvoiceQuote && (
        <SendToInvoiceModal
          quote={sendToInvoiceQuote}
          openInvoices={documents.filter((d) =>
            d.type === 'invoice'
            && !['paid', 'archived'].includes(d.status)
            && d.clientName.trim().toLowerCase() === sendToInvoiceQuote.clientName.trim().toLowerCase()
          )}
          onCreateNew={() => { handleConvertQuote(sendToInvoiceQuote, 'invoice'); setSendToInvoiceQuote(null) }}
          onAppend={(target) => handleAppendQuoteToInvoice(sendToInvoiceQuote, target)}
          onClose={() => setSendToInvoiceQuote(null)}
          busy={appendingToInvoice}
        />
      )}
      {sendSOItems && (
        <SendSOItemsModal
          so={sendSOItems}
          openInvoices={documents.filter((d) =>
            d.type === 'invoice'
            && !['paid', 'archived'].includes(d.status)
            && d.clientName.trim().toLowerCase() === sendSOItems.clientName.trim().toLowerCase()
          )}
          onSend={(picks, target) => handleSendSOItemsToInvoice(sendSOItems, picks, target)}
          onClose={() => setSendSOItems(null)}
          busy={sendingSOItems}
        />
      )}
      {sendQuoteItems && (
        <SendSOItemsModal
          so={sendQuoteItems}
          docLabel="Quote"
          depositOnDoc={((sendQuoteItems as any).amountPaid || 0) + ((sendQuoteItems as any).creditApplied || 0)}
          openInvoices={documents.filter((d) =>
            d.type === 'invoice'
            && !['paid', 'archived'].includes(d.status)
            && d.clientName.trim().toLowerCase() === sendQuoteItems.clientName.trim().toLowerCase()
          )}
          onSend={(picks, target, depositMove) => handleSendQuoteItemsToInvoice(sendQuoteItems, picks, target, depositMove)}
          onClose={() => setSendQuoteItems(null)}
          busy={sendingSOItems}
        />
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          label={confirmDelete.label}
          onConfirm={confirmDelete.onConfirm}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </div>
  )
}

export default function OrdersPage() { return <Suspense><OrdersPageInner /></Suspense> }
