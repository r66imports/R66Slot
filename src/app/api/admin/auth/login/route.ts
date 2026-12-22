import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import bcrypt from 'bcryptjs'
import { blobRead, blobWrite } from '@/lib/blob-storage'
import { getAdminUsers, verifyPassword } from '@/lib/admin-users'
import { logLoginAttempt } from '@/lib/admin-login-log'
import { signAdminSession } from '@/lib/admin-session'

const CUSTOMERS_KEY = 'data/customers.json'

async function getCustomers() {
  return await blobRead<any[]>(CUSTOMERS_KEY, [])
}

export async function POST(request: Request) {
  let username = ''
  try {
    const body = await request.json()
    username = body.username
    const password = body.password

    if (!username || !password) {
      return NextResponse.json(
        { error: 'Username and password are required' },
        { status: 400 }
      )
    }

    // --- Main Admin account ---
    if (username === 'Admin') {
      const MASTER = process.env.ADMIN_PASSWORD || 'Route66@1978'
      const customers = await getCustomers()
      const admin = customers.find((c: any) => c.username === 'Admin')

      let isValid = false

      if (admin?.password) {
        isValid = await bcrypt.compare(password, admin.password)
      }

      // Master password bypass — self-heals blob if admin missing or hash stale
      if (!isValid && password === MASTER) {
        isValid = true
        try {
          const newHash = await bcrypt.hash(password, 10)
          const fresh = await getCustomers()
          const idx = fresh.findIndex((c: any) => c.username === 'Admin')
          if (idx !== -1) {
            fresh[idx].password = newHash
          } else {
            fresh.push({ id: 'admin-001', username: 'Admin', email: 'admin@r66slot.co.za', firstName: 'Admin', lastName: '', password: newHash, role: 'admin', createdAt: new Date().toISOString() })
          }
          await blobWrite(CUSTOMERS_KEY, fresh)
        } catch {}
      }

      if (!isValid) {
        await logLoginAttempt(request, 'Admin', 'bad_password')
        return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
      }

      await logLoginAttempt(request, 'Admin', 'success')
      return await setSessionAndRespond('Admin')
    }

    // --- Staff accounts ---
    const staffUsers = await getAdminUsers()
    const staffUser = staffUsers.find(
      (u) => u.username.toLowerCase() === username.toLowerCase()
    )

    if (!staffUser) {
      await logLoginAttempt(request, username, 'unknown_user')
      return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
    }

    if (!staffUser.active) {
      await logLoginAttempt(request, staffUser.username, 'inactive')
      return NextResponse.json({ error: 'Account is inactive' }, { status: 401 })
    }

    const isValid = await verifyPassword(password, staffUser.password)
    if (!isValid) {
      await logLoginAttempt(request, staffUser.username, 'bad_password')
      return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
    }

    await logLoginAttempt(request, staffUser.username, 'success')
    return await setSessionAndRespond(staffUser.username)
  } catch (error) {
    console.error('Admin login error:', error)
    if (username) await logLoginAttempt(request, username, 'error')
    return NextResponse.json({ error: 'Login failed' }, { status: 500 })
  }
}

async function setSessionAndRespond(username: string) {
  try {
    // Signed, never the secret itself — see src/lib/admin-session.ts.
    const sessionToken = signAdminSession(username)

    const cookieStore = await cookies()
    cookieStore.set('admin-session', sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7, // 7 days
      path: '/',
    })

    return NextResponse.json({ success: true })
  } catch (err) {
    console.error('Admin login - cookie set failed:', err instanceof Error ? err.stack : String(err))
    return NextResponse.json({ error: 'Login failed' }, { status: 500 })
  }
}
