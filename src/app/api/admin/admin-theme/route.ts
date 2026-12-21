import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { verifyAdminSession } from '@/lib/admin-session'
import { blobRead, blobWrite } from '@/lib/blob-storage'

/**
 * System default admin theme — the main Admin's theme pick and Admin's settings
 * for it (edited items, font sizes, background), as Admin's browser stores them.
 * Every other admin account falls back to these for anything it has not set
 * itself (see AdminSkin.tsx). Only the main Admin may change them.
 */
const KEY = 'data/admin-theme-default.json'

type Stored = { values: Record<string, string>; updatedAt?: string }

export async function GET() {
  try {
    const d = await blobRead<Stored>(KEY, { values: {} })
    return NextResponse.json({ values: d?.values && typeof d.values === 'object' ? d.values : {} })
  } catch {
    return NextResponse.json({ values: {} })
  }
}

export async function PUT(request: Request) {
  const token = (await cookies()).get('admin-session')?.value
  if (verifyAdminSession(token)?.username !== 'Admin') {
    return NextResponse.json({ error: 'Only the main Admin sets the system default theme' }, { status: 403 })
  }
  const body = await request.json().catch(() => null)
  const raw = body?.values
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return NextResponse.json({ error: 'values must be an object' }, { status: 400 })
  }
  const values: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') values[k] = v
  await blobWrite(KEY, { values, updatedAt: new Date().toISOString() } satisfies Stored)
  return NextResponse.json({ ok: true, keys: Object.keys(values).length })
}
