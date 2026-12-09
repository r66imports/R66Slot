import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import jwt from 'jsonwebtoken'
import { blobRead } from '@/lib/blob-storage'
import { loadMailConfig, sendMail } from '@/lib/mailer'
import { dashboardItemsForDoc, lineEtaFrom } from '@/lib/account-orders'
import {
  DEFAULT_TEMPLATE, generateDocHTML,
  type BankAccount, type DocViewData, type OrderTemplate,
} from '@/lib/order-document-html'

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production'
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.r66slot.co.za'

/** Document types a client may open from their account. */
const CLIENT_VIEWABLE = new Set(['quote', 'salesorder', 'invoice'])
const LABEL: Record<string, string> = { quote: 'Quote', salesorder: 'Sales Order', invoice: 'Invoice' }

type Session = { id?: string; email: string }

async function session(): Promise<Session | null> {
  const token = (await cookies()).get('customer_token')?.value
  if (!token) return null
  try {
    const d = jwt.verify(token, JWT_SECRET) as any
    return { id: d.id, email: String(d.email || '').trim() }
  } catch {
    return null
  }
}

/**
 * The client's own document, rendered with the SAME generator admin prints with, so the
 * copy the client sees, downloads and emails is the one admin sent. Ownership uses the
 * same match as /api/account/orders — a client can never open someone else's document.
 */
async function loadOwnDocument(id: string, s: Session, baseUrl?: string) {
  const [documents, rawTemplate, bankAccounts, dashboardItems] = await Promise.all([
    blobRead<any[]>('data/order-documents.json', []),
    blobRead<Partial<OrderTemplate> | null>('data/order-template.json', null),
    blobRead<BankAccount[]>('data/bank-accounts.json', []),
    blobRead<any[]>('data/preorder-dashboard.json', []),
  ])
  const email = s.email.toLowerCase()
  const d = documents.find((x) => x.id === id)
  if (!d || !CLIENT_VIEWABLE.has(d.type)) return null
  const mine =
    (s.id && d.customerId === s.id) ||
    (!!email && [d.email, d.customerEmail, d.clientEmail, d.customer?.email]
      .some((e) => typeof e === 'string' && e.toLowerCase() === email))
  if (!mine) return null

  const template: OrderTemplate = {
    ...DEFAULT_TEMPLATE,
    ...(rawTemplate ?? {}),
    imageBlock: rawTemplate?.imageBlock ?? DEFAULT_TEMPLATE.imageBlock,
    imageBlockHeight: rawTemplate?.imageBlockHeight ?? 80,
  }
  const bank = d.bankAccountId ? bankAccounts.find((b) => b.id === d.bankAccountId) : undefined
  // Client copy only: each car carries its Pre-Order Dashboard ETA (quotes — not on archived docs)
  const linkedItems = d.type === 'quote' && d.status !== 'archived' ? dashboardItemsForDoc(d, dashboardItems) : []

  // Same field mapping as admin's docToViewData.
  const data: DocViewData & { sourceQuoteNumber?: string } = {
    docType: d.type, docNumber: d.docNumber || '', date: d.date || d.createdAt || new Date().toISOString(),
    clientName: d.clientName || '', clientEmail: d.clientEmail || '',
    clientPhone: d.clientPhone || '', clientAddress: d.clientAddress || '',
    lineItems: (d.lineItems || []).map((li: any) => ({
      description: li.description || '',
      qty: Number(li.qty || 0),
      unitPrice: Number(li.unitPrice ?? li.price ?? 0),
      discountPct: Number(li.discountPct || 0),
      eta: linkedItems.length ? lineEtaFrom(li, linkedItems) : '',
    })),
    notes: d.notes || '', terms: d.terms || '', status: d.status || 'draft',
    discountPct: d.discountPct || 0,
    shippingCost: d.shippingCost || 0,
    shippingMethod: d.shippingMethod || '',
    trackingNumber: d.trackingNumber || '',
    depositPaid: d.depositPaid || 0,
    preOrderDeposit: d.preOrderDeposit || false,
    depositPct: d.depositPct || 0,
    paymentMethod: d.paymentMethod || '',
    paymentMethod2: d.paymentMethod2 || '',
    creditApplied: d.creditApplied || 0,
    amountPaid: d.amountPaid || 0,
    payments: d.payments || [],
    sourceQuoteNumber: d.sourceQuoteNumber,
  }

  return {
    docNumber: data.docNumber,
    docType: d.type as string,
    label: LABEL[d.type] || 'Document',
    companyName: template.companyName || 'R66 Slot',
    html: generateDocHTML(data, template, bank, { baseUrl }),
  }
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await session()
  if (!s) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const { id } = await params
  const doc = await loadOwnDocument(id, s)
  if (!doc) return NextResponse.json({ error: 'Document not found' }, { status: 404 })
  return NextResponse.json(doc)
}

/** Emails the document to the address on the session — never to an address from the body. */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await session()
  if (!s) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  if (!s.email) return NextResponse.json({ error: 'No email address on your account' }, { status: 400 })
  const { id } = await params
  const doc = await loadOwnDocument(id, s, SITE_URL)
  if (!doc) return NextResponse.json({ error: 'Document not found' }, { status: 404 })

  // 503, not 502 — the CDN swaps a 502 body for its own page and the client never sees why.
  const cfg = await loadMailConfig()
  if (!cfg.ready) {
    return NextResponse.json({ error: 'Email is not available right now — please use Download instead' }, { status: 503 })
  }
  const sent = await sendMail({
    to: s.email,
    subject: `${doc.label} ${doc.docNumber} – ${doc.companyName}`,
    html: doc.html,
  })
  if (!sent.ok) {
    console.error(`[account/documents] email ${doc.docNumber} to ${s.email} failed: ${sent.error}`)
    return NextResponse.json({ error: 'Could not send the email — please try again later' }, { status: 503 })
  }
  return NextResponse.json({ ok: true, email: s.email, emailedDocument: doc.docNumber })
}
