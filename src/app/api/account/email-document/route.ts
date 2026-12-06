import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import jwt from 'jsonwebtoken'
import { buildAccountEntries } from '@/lib/account-orders'
import { buildStatementHtml } from '@/lib/account-documents'
import { loadMailConfig, sendMail } from '@/lib/mailer'

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production'

/**
 * Emails the client their own account statement. The recipient comes from the session
 * token, never from the request body — a client can only ever mail themselves.
 */
export async function POST(request: NextRequest) {
  const token = (await cookies()).get('customer_token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  let decoded: any
  try {
    decoded = jwt.verify(token, JWT_SECRET)
  } catch {
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  }

  const email = String(decoded.email || '').trim()
  if (!email) return NextResponse.json({ error: 'No email address on your account' }, { status: 400 })

  const body = await request.json().catch(() => ({}))
  if (body?.kind !== 'statement') return NextResponse.json({ error: 'Unknown document type' }, { status: 400 })

  const entries = await buildAccountEntries(decoded.id, email)
  if (!entries.some(e => e.type === 'invoice')) {
    return NextResponse.json({ error: 'You have no invoices to send' }, { status: 400 })
  }

  // 503, not 502 — the CDN swaps a 502 body for its own page and the client never sees why.
  const cfg = await loadMailConfig()
  if (!cfg.ready) {
    return NextResponse.json({ error: 'Email is not available right now — please use Download instead' }, { status: 503 })
  }

  const result = await sendMail({ to: email, subject: 'Your R66 Slot Account Statement', html: buildStatementHtml(entries) })
  if (!result.ok) {
    console.error(`[account/email-document] statement to ${email} failed: ${result.error}`)
    return NextResponse.json({ error: 'Could not send the email — please try again later' }, { status: 503 })
  }

  return NextResponse.json({ ok: true, email, emailedStatement: true })
}
