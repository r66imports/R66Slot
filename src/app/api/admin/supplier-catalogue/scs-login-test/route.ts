import { NextResponse } from 'next/server'

/**
 * GET /api/admin/supplier-catalogue/scs-login-test
 *
 * One-off probe: can the server sign in to slotcarsupply.com with the account in
 * Railway (SCS_USERNAME / SCS_PASSWORD), and does a signed-in account see a
 * different price from the public site? Reads only — writes nothing to the
 * catalogue, and never returns the credentials.
 *
 * Optional ?handle=<product handle> to test a different product; defaults to KK01B.
 */
export const dynamic = 'force-dynamic'

const BASE = 'https://www.slotcarsupply.com'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'
const KK01B = 'slot-it-kk01b-axle-assembly-starter-kit-inline-28t-15-8-x-8-2-wheels'

class Jar {
  private cookies = new Map<string, string>()
  take(res: Response) {
    const list: string[] =
      typeof (res.headers as any).getSetCookie === 'function'
        ? (res.headers as any).getSetCookie()
        : (res.headers.get('set-cookie') || '').split(/,(?=\s*[A-Za-z0-9_\-]+=)/)
    for (const c of list) {
      const [pair] = c.split(';')
      const eq = pair.indexOf('=')
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
  }
  names() {
    return [...this.cookies.keys()]
  }
}

/** Fetch following redirects by hand so every hop's cookies are kept. */
async function go(jar: Jar, url: string, init: RequestInit = {}, hops: string[] = []) {
  let current = url
  let opts: RequestInit = init
  for (let i = 0; i < 8; i++) {
    const res = await fetch(current, {
      ...opts,
      redirect: 'manual',
      cache: 'no-store',
      headers: { 'User-Agent': UA, Cookie: jar.header(), ...(opts.headers || {}) },
    })
    jar.take(res)
    hops.push(`${res.status} ${new URL(current).pathname}`)
    const loc = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).toString()
      opts = { method: 'GET' }
      continue
    }
    return { res, finalUrl: current, hops }
  }
  throw new Error('Too many redirects')
}

const money = (cents: unknown) => (typeof cents === 'number' ? Math.round(cents) / 100 : null)

async function productView(jar: Jar, handle: string) {
  const { res } = await go(jar, `${BASE}/products/${handle}.js`)
  if (!res.ok) return { status: res.status }
  const d: any = await res.json()
  const page = await go(jar, `${BASE}/products/${handle}`)
  const html = page.res.ok ? await page.res.text() : ''
  return {
    status: res.status,
    title: d.title,
    price: money(d.price),
    compareAtPrice: money(d.compare_at_price),
    variants: (d.variants || []).map((v: any) => ({
      sku: v.sku,
      price: money(v.price),
      compareAtPrice: money(v.compare_at_price),
    })),
    pricesOnPage: [...new Set(html.match(/\$\s?\d[\d,]*\.\d{2}/g) || [])].slice(0, 15),
  }
}

export async function GET(request: Request) {
  const username = process.env.SCS_USERNAME
  const password = process.env.SCS_PASSWORD
  if (!username || !password) {
    return NextResponse.json({ ok: false, error: 'SCS_USERNAME / SCS_PASSWORD not set in Railway' }, { status: 500 })
  }
  const handle = new URL(request.url).searchParams.get('handle') || KK01B

  try {
    // Logged-out view first, for comparison.
    const publicView = await productView(new Jar(), handle)

    const jar = new Jar()
    await go(jar, `${BASE}/account/login`)
    const body = new URLSearchParams({
      form_type: 'customer_login',
      utf8: '✓',
      'customer[email]': username,
      'customer[password]': password,
    })
    const login = await go(jar, `${BASE}/account/login`, {
      method: 'POST',
      body: body.toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    const loginHtml = login.res.ok ? await login.res.text() : ''
    const captcha =
      /\/challenge/.test(login.finalUrl) || /h-captcha|hcaptcha|recaptcha|g-recaptcha/i.test(loginHtml)
    const loginError = (loginHtml.match(/class="[^"]*errors[^"]*"[^>]*>([\s\S]{0,300}?)<\/(?:div|ul)>/i)?.[1] || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()

    const account = await go(jar, `${BASE}/account`)
    const loggedIn = account.res.ok && !/\/account\/login/.test(account.finalUrl)

    const signedInView = loggedIn ? await productView(jar, handle) : null

    return NextResponse.json({
      ok: true,
      loggedIn,
      captcha,
      loginError: loginError || null,
      loginHops: login.hops,
      accountPage: account.finalUrl.replace(BASE, ''),
      cookieNames: jar.names(),
      publicView,
      signedInView,
      priceDiffers:
        signedInView && 'price' in signedInView && 'price' in publicView
          ? signedInView.price !== publicView.price
          : null,
    })
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || 'Probe failed' }, { status: 500 })
  }
}
