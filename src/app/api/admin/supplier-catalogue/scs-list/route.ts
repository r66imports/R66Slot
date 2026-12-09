import { NextResponse } from 'next/server'
import {
  codeFromTitle,
  descriptionFromTitle,
  login,
  ScsBlockedError,
  ScsLoggedOutError,
  SCS_BASE,
  type ScsSession,
} from '@/lib/slotcar-supply'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * POST /api/admin/supplier-catalogue/scs-list
 *   { path: '/collections/slot-it', page: 1, pages: 3 }
 *
 * Reads Slotcar Supply listing pages SIGNED IN (SCS_USERNAME / SCS_PASSWORD) and
 * returns every product card: code, title, description, YOUR PRICE (= our
 * wholesale), MSRP, photo, sold out. Used to build the Slot.it catalogue in
 * depth — the price sync only refreshes rows we already have and never finds
 * new ones (user, 8 Dec 2026).
 *
 * WRITES NOTHING. Prices come only from the signed-in site; a page that shows no
 * YOUR PRICE is reported as logged out and its prices are not returned.
 * Only /collections/… and /search… paths on slotcarsupply.com are allowed.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'

const decode = (s: string) =>
  s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
const toText = (html: string) =>
  decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ').trim()
const money = (s: string | undefined) => {
  const n = Number(String(s || '').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0
}

interface ScsCard {
  code: string
  title: string
  description: string
  handle: string
  yourPrice: number
  msrp: number
  imageUrl: string
  soldOut: boolean
}

async function getPage(session: ScsSession, url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Cookie: session.jar.header() },
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  })
  if (res.status === 429 || res.status === 403) throw new ScsBlockedError(`Slotcar Supply refused the request (${res.status})`)
  return res.ok ? res.text() : ''
}

/**
 * The card's product photo as a Shopify CDN URL, like the catalogue's existing
 * rows (cdn.shopify.com/s/files/1/0687/2163/9745/products/PA01-48.jpg). The
 * theme serves photos from its own /cdn/shop/… path; that maps 1:1 onto the CDN.
 */
const SCS_CDN = 'https://cdn.shopify.com/s/files/1/0687/2163/9745'
function shopImage(raw: string, linkAt: number): string {
  // The photo closest to this card's own product link — the window around a
  // card can reach into its neighbour, whose photo must not be taken.
  const re = /(?:src|srcset|data-src|data-srcset)="([^"]*?\/(?:cdn\/shop|s\/files\/1\/0687\/2163\/9745)\/(?:products|files)\/[^"\s?]+\.(?:jpe?g|png|webp))/gi
  let best = ''
  let bestDist = Infinity
  for (const m of raw.matchAll(re)) {
    const d = Math.abs((m.index || 0) - linkAt)
    if (d < bestDist) { bestDist = d; best = m[1] }
  }
  const path = best.match(/\/(products|files)\/([^\/?#\s]+)$/)
  return path ? `${SCS_CDN}/${path[1]}/${path[2]}` : ''
}

/** Every product card on a listing page, anchored on its /products/<handle> link. */
function readCards(html: string): ScsCard[] {
  const links = [...html.matchAll(/href="(?:\/collections\/[^"\/]+)?\/products\/([^"?#]+)[^"]*"/g)]
  const seen = new Set<string>()
  const starts: { handle: string; at: number }[] = []
  for (const m of links) {
    if (seen.has(m[1])) continue
    seen.add(m[1])
    starts.push({ handle: m[1], at: m.index || 0 })
  }
  const cards: ScsCard[] = []
  for (let i = 0; i < starts.length; i++) {
    const end = i + 1 < starts.length ? starts[i + 1].at : Math.min(html.length, starts[i].at + 6000)
    const from = Math.max(0, starts[i].at - 1500)
    const raw = html.slice(from, end)
    const text = toText(raw)
    const title =
      (text.match(/Slot\.?\s?it\s+[A-Za-z0-9][^$]*?(?=\s+(?:MSRP|Regular price|Sale price|YOUR PRICE|Vendor|Sold out|\$))/i) || [])[0]?.trim() || ''
    if (!title) continue
    // The card prints the title twice — keep one copy.
    const code = codeFromTitle(title.replace(/^Slot\.?\s?it\s+/i, '')).toUpperCase()
    if (!code) continue
    const img = shopImage(raw, starts[i].at - from)
    cards.push({
      code,
      title: title.replace(new RegExp(`\\s+Slot\\.?\\s?it\\s+${code.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}\\b.*$`, 'i'), ''),
      description: descriptionFromTitle(title, code),
      handle: starts[i].handle,
      yourPrice: money((text.match(/YOUR\s*PRICE:?\s*\$?\s*([\d,]+\.\d{2})/i) || [])[1]),
      msrp: money((text.match(/MSRP:?\s*(?:Regular price\s*)?\$?\s*([\d,]+\.\d{2})/i) || [])[1]),
      imageUrl: img,
      soldOut: /sold\s*out/i.test(text),
    })
  }
  // One card per code (a product linked twice on the page).
  return [...new Map(cards.map((c) => [c.code, c])).values()]
}

export async function POST(request: Request) {
  const username = process.env.SCS_USERNAME
  const password = process.env.SCS_PASSWORD
  if (!username || !password) return NextResponse.json({ error: 'Set SCS_USERNAME and SCS_PASSWORD on Railway first' }, { status: 400 })

  try {
    const body = await request.json().catch(() => ({}))
    const path = String(body.path || '/collections/slot-it').trim()
    if (!/^\/(collections\/[A-Za-z0-9_\-]+|search)(\?|$)/.test(path)) {
      return NextResponse.json({ error: 'path must be /collections/<handle> or /search' }, { status: 400 })
    }
    const first = Math.max(1, Math.floor(Number(body.page) || 1))
    const count = Math.min(5, Math.max(1, Math.floor(Number(body.pages) || 1)))

    const session = await login(username, password)
    const out: { page: number; cards: ScsCard[]; signedInPrices: boolean }[] = []
    let lastPage = 0
    let collections: string[] = []
    for (let p = first; p < first + count; p++) {
      const url = `${SCS_BASE}${path}${path.includes('?') ? '&' : '?'}page=${p}`
      const html = await getPage(session, url)
      const signedInPrices = /your\s*price/i.test(toText(html))
      const cards = readCards(html).map((c) => (signedInPrices ? c : { ...c, yourPrice: 0, msrp: 0 }))
      out.push({ page: p, cards, signedInPrices })
      for (const m of html.matchAll(/[?&]page=(\d+)/g)) lastPage = Math.max(lastPage, Number(m[1]))
      if (p === first) collections = [...new Set([...html.matchAll(/href="\/collections\/([A-Za-z0-9_\-]+)"/g)].map((m) => m[1]))]
      if (cards.length === 0) break
      await new Promise((r) => setTimeout(r, 1200))
    }
    return NextResponse.json({ ok: true, path, lastPage, pages: out, collections })
  } catch (e: any) {
    const status = e instanceof ScsLoggedOutError ? 401 : e instanceof ScsBlockedError ? 429 : 500
    return NextResponse.json({ error: e?.message || 'Failed' }, { status })
  }
}
