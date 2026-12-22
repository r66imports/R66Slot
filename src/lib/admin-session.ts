/**
 * Admin session cookie — minted by /api/admin/auth/login, verified by the
 * /api/admin gate in middleware.ts and every route that needs the username.
 *
 * Format:  <base64url(username)>.<issuedAt ms>.<hex HMAC-SHA256 of the first two parts>
 *
 * The HMAC key is SESSION_SECRET and it never leaves the server. The cookie used to
 * be base64("<username>:<issuedAt>:<SESSION_SECRET>"), which put the secret in every
 * cookie: any staff user or Accountant could decode their own cookie and mint an
 * Admin one. Those old cookies are now refused, so everyone logs in once.
 * Rotating SESSION_SECRET still revokes every admin login.
 *
 * Node runtime only (node:crypto); middleware.ts already runs on Node.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

// Same window the login route sets on the cookie.
export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export type AdminSession = { username: string; issuedAt: number }

function sessionKey(): string | null {
  const s = process.env.SESSION_SECRET
  if (s) return s
  // Never sign with a guessable key on a live site.
  return process.env.NODE_ENV === 'production' ? null : 'dev-secret'
}

function sign(payload: string, key: string): string {
  return createHmac('sha256', key).update(payload).digest('hex')
}

/** Mint the admin-session cookie value. Throws on a live site with no SESSION_SECRET. */
export function signAdminSession(username: string, issuedAt: number = Date.now()): string {
  const key = sessionKey()
  if (!key) throw new Error('SESSION_SECRET is not set')
  const payload = `${Buffer.from(username, 'utf8').toString('base64url')}.${issuedAt}`
  return `${payload}.${sign(payload, key)}`
}

export function verifyAdminSession(token: string | undefined | null): AdminSession | null {
  if (!token) return null
  const key = sessionKey()
  if (!key) return null

  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [userPart, issuedPart, mac] = parts

  const expected = sign(`${userPart}.${issuedPart}`, key)
  const a = Buffer.from(mac, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null

  const issuedAt = Number(issuedPart)
  if (!/^\d+$/.test(issuedPart) || !Number.isFinite(issuedAt)) return null
  if (Date.now() - issuedAt > SESSION_MAX_AGE_MS) return null

  let username: string
  try {
    username = Buffer.from(userPart, 'base64url').toString('utf8')
  } catch {
    return null
  }
  if (!username) return null

  return { username, issuedAt }
}
