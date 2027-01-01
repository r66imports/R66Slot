/**
 * The customer-facing Quote / Sales Order / Invoice document — ONE renderer.
 *
 * Lifted verbatim out of admin/orders so the admin View/Print/Email and the client
 * account page (view, download, email) all produce the same document. Change the
 * document here and every path follows. Pure string building — safe on server and client.
 */

import { PRICE_NOTE, hasPriceNote } from '@/lib/price-note'
import { docDepositBreakdown } from '@/lib/payment-math'

export type DocType = 'quote' | 'salesorder' | 'invoice'

export interface DocLineItem {
  description: string
  qty: number
  unitPrice: number
  discountPct?: number
  /** Pre-Order Dashboard ETA for this car — set only on the client's copy (account documents route). */
  eta?: string
}

export interface DocPaymentEntry {
  date?: string
  amountPaid?: number
  creditApplied?: number
  paymentMethod?: string
  notes?: string
}

export interface DocViewData {
  docType: DocType
  docNumber: string
  date: string
  clientName: string
  clientEmail: string
  clientPhone: string
  clientAddress: string
  lineItems: DocLineItem[]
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
  creditApplied: number
  amountPaid: number
  payments?: DocPaymentEntry[]
}

export interface OrderTemplate {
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

export interface BankAccount {
  id: string
  companyName?: string
  bankName: string
  accountName: string
  accountNumber: string
  branchCode: string
  accountType?: string
  address?: string
}

export interface DocHtmlOptions {
  /** Absolute origin (https://www.r66slot.co.za) — needed when the HTML leaves the site, e.g. email. */
  baseUrl?: string
}


export const DEFAULT_TEMPLATE: OrderTemplate = {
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

// Resolve which bank details to show on a document — selected account wins over template fallback
export function resolveBank(selectedBankAccount: BankAccount | undefined, template: OrderTemplate) {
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

export function fmtDate(iso: string) {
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
export function itemisedPayments(data: { payments?: DocPaymentEntry[] }): { label: string; amount: number }[] {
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
export function amountPaidLabel(data: { payments?: DocPaymentEntry[]; paymentMethod?: string; paymentMethod2?: string }): string {
  const history = data.payments || []
  const paid = history.filter((p) => (p.amountPaid || 0) > 0.005)
  let method = ''
  if (paid.length === 1) method = String(paid[0].paymentMethod || '').trim()
  // Legacy docs with no payment history: the flat field, but only when a single method was used.
  else if (history.length === 0 && !String(data.paymentMethod2 || '').trim()) method = String(data.paymentMethod || '').trim()
  return method ? `Amount Paid (${method})` : 'Amount Paid'
}

export function fmtDateLong(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' })
}
export function fmtPrice(n: number) {
  return `R ${n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`
}
export function lineAmt(li: DocLineItem) {
  return li.qty * li.unitPrice * (1 - (li.discountPct || 0) / 100)
}
// Extract SKU and description from a line item description string.
// Handles em-dash: "SKU – Title" and space-hyphen-space: "SKU - Title"
// Does NOT split on hyphens within SKU codes like "SC-5068" or "SWAX/54.5"
export function splitSkuTitle(description: string): { sku: string; title: string } {
  if (!description) return { sku: '', title: '' }
  // Em-dash separator (new format)
  const emIdx = description.indexOf('–')
  if (emIdx > -1) return { sku: description.slice(0, emIdx).trim(), title: description.slice(emIdx + 1).trim() }
  // Space-hyphen-space separator (old format), only the FIRST occurrence
  const hyphenMatch = description.match(/^(.+?)\s+-\s+(.+)$/)
  if (hyphenMatch) return { sku: hyphenMatch[1].trim(), title: hyphenMatch[2].trim() }
  return { sku: '', title: description }
}

// Rewrite any Cloudflare R2 public URLs to go through the local proxy route
export function normalizeMediaUrl(url: string): string {
  if (!url) return url
  const m = url.match(/https?:\/\/[^/]*r2\.dev\/(.+)/) || url.match(/https?:\/\/[^/]*r2\.cloudflarestorage\.com\/[^/]+\/(.+)/)
  if (m) return `/api/media/${m[1]}`
  return url
}

export function generateDocHTML(data: DocViewData, template: OrderTemplate, selectedBankAccount?: BankAccount, opts: DocHtmlOptions = {}): string {
  const abs = (u: string) => (opts.baseUrl && u.startsWith('/') ? opts.baseUrl.replace(/\/$/, '') + u : u)
  const docTitle = (data as any).preOrderDeposit ? 'PRE ORDER DEPOSIT' : data.docType === 'quote' ? 'QUOTE' : data.docType === 'salesorder' ? 'SALES ORDER' : 'INVOICE'
  const subtotal = data.lineItems.reduce((s, l) => s + lineAmt(l), 0)
  const discountAmt = subtotal * (data.discountPct || 0) / 100
  const shippingHTML = data.shippingCost || 0
  const total = subtotal - discountAmt + shippingHTML
  const depositHTML = data.preOrderDeposit && data.depositPct ? Math.round(total * data.depositPct / 100 * 100) / 100 : (data.depositPaid || 0)
  const creditAppliedHTML = data.creditApplied || 0
  const amountPaidHTML = data.amountPaid || 0
  // depositHTML is often already folded into amountPaidHTML once recorded as a payment — take whichever is larger so it isn't counted twice
  const { depositStillDue: depositStillDueHTML, balance: remainingHTML } = docDepositBreakdown({ docType: data.docType, total, deposit: depositHTML, amountPaid: amountPaidHTML, creditApplied: creditAppliedHTML })
  const activeImages = (template.imageBlock ?? []).filter(Boolean).map(u => abs(normalizeMediaUrl(u)))
  const logoUrlHTML = abs(normalizeMediaUrl(template.logoUrl || ''))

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
    const etaText = String(li.eta || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))
    const etaTag = etaText ? `<div style="margin-top:2px;font-size:10px;font-weight:600;color:#1d4ed8">ETA: ${etaText}</div>` : ''
    const descCell = (liSku ? `<span style="font-family:monospace;color:#4f46e5">${liSku}</span> – ${liTitle}` : liTitle) + etaTag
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
      <div style="display:flex;justify-content:space-between;padding:8px 12px;margin-top:4px;background:#dc2626;color:white;border-radius:8px;font-weight:700"><span>${data.docType === 'quote' ? 'Deposit Due' : 'Deposit Paid'}</span><span>${data.docType === 'quote' ? '' : '-'}${fmtPrice(depositHTML)}</span></div>
      ` : ''}
      ${creditAppliedHTML > 0 ? `<div style="display:flex;justify-content:space-between;padding:6px 0;margin-top:4px;border-top:1px solid #d1fae5"><span style="color:#16a34a;font-weight:600">Credit Applied</span><span style="color:#16a34a;font-weight:600">-${fmtPrice(creditAppliedHTML)}</span></div>` : ''}
      ${itemisedPayments(data).map(p => `<div style="display:flex;justify-content:space-between;padding:2px 0;margin-top:2px;font-size:11px;color:#60a5fa"><span style="padding-left:12px">${p.label}</span><span>-${fmtPrice(p.amount)}</span></div>`).join('')}
      ${amountPaidHTML > 0 ? `<div style="display:flex;justify-content:space-between;padding:6px 0;margin-top:4px;border-top:1px solid #dbeafe"><span style="color:#2563eb;font-weight:600">${amountPaidLabel(data)}</span><span style="color:#2563eb;font-weight:600">-${fmtPrice(amountPaidHTML)}</span></div>` : ''}
      ${depositStillDueHTML > 0.005 ? `<div style="display:flex;justify-content:space-between;padding:6px 0;margin-top:4px;border-top:1px solid #fee2e2"><span style="color:#dc2626;font-weight:700">Deposit Still Due</span><span style="color:#dc2626;font-weight:700">${fmtPrice(depositStillDueHTML)}</span></div>` : ''}
      ${remainingHTML > 0.005 ? `<div style="display:flex;justify-content:space-between;padding:8px 12px;margin-top:4px;background:#ea580c;color:white;border-radius:8px;font-weight:700"><span>${data.docType === 'quote' ? 'BALANCE ON ARRIVAL' : 'BALANCE DUE'}</span><span>${fmtPrice(remainingHTML)}</span></div>` : ''}
    </div>
  </div>
  ${(data.shippingMethod || data.trackingNumber) ? `<div style="margin-bottom:12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">${data.shippingMethod ? `<span style="font-size:11px;font-weight:700;color:#9ca3af;text-transform:uppercase">Shipping:</span><span style="font-size:12px;font-weight:600;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;padding:2px 10px;border-radius:99px">${data.shippingMethod}</span>` : ''}${data.trackingNumber ? `<span style="font-size:11px;font-weight:700;color:#9ca3af;text-transform:uppercase;margin-left:8px">Tracking:</span><span style="font-size:12px;font-weight:600;background:#f3f4f6;color:#374151;font-family:monospace;padding:2px 10px;border-radius:99px">${data.trackingNumber}</span>` : ''}</div>` : ''}
  ${data.notes ? `<div style="margin-bottom:16px;padding:12px;background:#f9fafb;border-radius:8px"><div style="font-size:11px;font-weight:700;color:#9ca3af;text-transform:uppercase;margin-bottom:4px">Notes</div><div style="font-size:12px;color:#4b5563;white-space:pre-line">${data.notes}</div></div>` : ''}
  ${bankHTML}
  ${data.terms ? `<div style="margin-bottom:16px"><div style="font-size:11px;font-weight:700;color:#9ca3af;text-transform:uppercase;margin-bottom:4px">Terms &amp; Conditions</div><div style="font-size:12px;color:#6b7280;white-space:pre-line">${data.terms}</div></div>` : ''}
  ${hasPriceNote(data.docType) ? `<div style="margin-bottom:16px;font-size:12px;font-style:italic;color:#4b5563">${PRICE_NOTE}</div>` : ''}
  ${template.footerText ? `<div style="padding-top:16px;border-top:1px solid #e5e7eb;text-align:center;font-size:12px;color:#9ca3af">${template.footerText}</div>` : ''}
  </body></html>`
}
