import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import jwt from 'jsonwebtoken'
import { buildAccountEntries } from '@/lib/account-orders'

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production'

export async function GET(_request: NextRequest) {
  try {
    const cookieStore = await cookies()
    const token = cookieStore.get('customer_token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const decoded = jwt.verify(token, JWT_SECRET) as any

    const entries = await buildAccountEntries(decoded.id, String(decoded.email || ''))
    return NextResponse.json(entries)
  } catch {
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  }
}
