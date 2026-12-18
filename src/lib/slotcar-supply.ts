/**
 * Slotcar Supply (slotcarsupply.com, Shopify) — read R66's own prices while
 * SIGNED IN to R66's account.
 *
 * The rule (user, 2 Dec 2026): a supplier price is read ONLY from that
 * supplier's site, logged in. Logged out, Slotcar Supply shows no prices, and
 * no public feed or other site may stand in for it. So:
 *   - login() must succeed or nothing is read;
 *   - a page that shows no "YOUR PRICE" is treated as logged out, never guessed.
 *
 * What the signed-in site shows, e.g. KK01B:  "MSRP: $19.99   YOUR PRICE: $11.99"
 *   YOUR PRICE → catalogue wholesalePrice (R66's dealer price, discount already in)
 *   MSRP       → catalogue msrp
 */

export const SCS_BASE = 'https://www.slotcarsupply.com'
export const SCS_SYNC_KEY = 'data/scs-sync.json'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'

export class ScsBlockedError extends Error {}
export class ScsLoggedOutError extends Error {}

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
}

export interface ScsSession {
  jar: Jar
}

async function go(jar: Jar, url: string, init: RequestInit = {}) {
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
    if (res.status === 429 || res.status === 403) throw new ScsBlockedError(`Slotcar Supply refused the request (${res.status})`)
    const loc = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).toString()
      opts = { method: 'GET' }
      continue
    }
    return { res, finalUrl: current }
  }
  throw new Error('Too many redirects')
}

/** Sign in. Throws unless the account page opens afterwards. */
export async function login(username: string, password: string): Promise<ScsSession> {
  const jar = new Jar()
  await go(jar, `${SCS_BASE}/account/login`)
  const body = new URLSearchParams({
    form_type: 'customer_login',
    utf8: '✓',
    'customer[email]': username,
    'customer[password]': password,
  })
  await go(jar, `${SCS_BASE}/account/login`, {
    method: 'POST',
    body: body.toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  })
  const account = await go(jar, `${SCS_BASE}/account`)
  if (!account.res.ok || /\/account\/login/.test(account.finalUrl)) {
    throw new ScsLoggedOutError('Could not sign in to Slotcar Supply — check SCS_USERNAME / SCS_PASSWORD on Railway')
  }
  return { jar }
}

const norm = (s: string) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')

/**
 * "Slot.it KK01B - Axle Assembly…" → KK01B: the first code-like word (has a digit).
 * A chassis-family word is not a code: "Slot.it EVO6 C760051 - …" → C760051
 * (user, 10 Dec 2026 — the EVO6 conversion chassis were "not found" every run).
 */
const NOT_A_CODE = /^EVO\d+$/i
export function codeFromTitle(title: string): string {
  return (title.match(/[A-Za-z0-9][A-Za-z0-9\-./]*/g) || []).find((t) => /\d/.test(t) && !NOT_A_CODE.test(t)) || ''
}

const decode = (s: string) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')

const toText = (html: string) =>
  decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()

const money = (s: string | undefined) => {
  const n = Number(String(s || '').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0
}

/**
 * Product title → catalogue description.
 * "Slot.it PT1171G25 - G25 Compound Slick Tires - pack of 4 Slot.it PT1171G25 - G25 …"
 *   → "G25 Compound Slick Tires - pack of 4"
 * The card prints the title twice; keep one copy, then drop "Slot.it <SKU> -".
 * Returns '' when the title does not carry this SKU, so nothing wrong is written.
 */
export function descriptionFromTitle(title: string, sku: string): string {
  const t = (title || '').replace(/\s+/g, ' ').trim()
  const esc = sku.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
  const m = t.match(new RegExp(`^(?:Slot\\.?\\s?it\\s+)?${esc}\\s*[-–—:]*\\s*(.*)$`, 'i'))
  if (!m) return ''
  // Cut at the repeat (full or truncated): the next "Slot.it <SKU>" or bare SKU.
  const rest = m[1]
  const again = rest.search(new RegExp(`(?:Slot\\.?\\s?it\\s+)?(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])`, 'i'))
  return (again >= 0 ? rest.slice(0, again) : rest).replace(/[\s\-–—:…]+$/, '').trim()
}

export interface ScsHit {
  title: string
  handle: string
  yourPrice: number
  msrp: number
  /** Cleaned title for the catalogue; '' when the card's title line could not be read. */
  description: string
}

export interface ScsLookup {
  sku: string
  hit: ScsHit | null
  /** Products on the results page whose code was not this SKU. */
  others: string[]
  /** Text around the first card — kept so a layout change can be diagnosed. */
  snippet: string
  /** True when the page showed no YOUR PRICE anywhere: we are logged out. */
  noPricesOnPage: boolean
}

/**
 * How Slotcar Supply may spell one of our codes (user, 9 Dec 2026 — these rows
 * were "not found" on every run). Ours first, then theirs:
 *   GA1525-PL → GA1525PL, MN11H-2 → MN11H2      (no punctuation)
 *   GO23-AL → GO23A, GO23-BZ → GO23B            (A = aluminium, B = bronze centre)
 *   W16508215MA → W16508215M                     (magnesium wheels)
 *   PA41 → PA41P                                 (wheel inserts, checked by hand)
 * Only these exact spellings count as the same item — never a near code.
 */
const SCS_ALIASES: Record<string, string> = { PA41: 'PA41P' }
export function scsCodeVariants(sku: string): string[] {
  const s = (sku || '').trim().toUpperCase()
  const out = [s, norm(s)]
  const go = s.match(/^(GO\d+)-(AL|BZ)$/)
  if (go) out.push(go[1] + (go[2] === 'AL' ? 'A' : 'B'))
  if (/^W\d+MA$/.test(s)) out.push(s.slice(0, -1))
  if (SCS_ALIASES[s]) out.push(SCS_ALIASES[s])
  return [...new Set(out.filter(Boolean))]
}

/**
 * Search the signed-in site for one SKU and read its card: title, MSRP and
 * YOUR PRICE. Only a code that is this SKU — or one of its Slotcar Supply
 * spellings (scsCodeVariants) — counts.
 */
export async function lookupSku(session: ScsSession, sku: string): Promise<ScsLookup> {
  let last = null as ScsLookup | null
  const wanted = new Set(scsCodeVariants(sku).map(norm))
  // Ours first; another spelling is only searched when ours finds nothing.
  for (const q of scsCodeVariants(sku)) {
    const r = await searchOne(session, sku, q, wanted)
    if (r.hit) return r
    // Products shown without YOUR PRICE = logged out: stop. A search that found
    // nothing also shows no price — that only means try the next spelling.
    if (r.noPricesOnPage && r.others.length > 0) return r
    const prev: ScsLookup | null = last
    last = prev ? { ...prev, others: [...new Set([...prev.others, ...r.others])] } : r
  }
  return last || { sku, hit: null, others: [], snippet: '', noPricesOnPage: false }
}

async function searchOne(session: ScsSession, sku: string, query: string, wanted: Set<string>): Promise<ScsLookup> {
  const url = `${SCS_BASE}/search?q=${encodeURIComponent(query)}&type=product&options%5Bprefix%5D=last`
  const { res } = await go(session.jar, url)
  const html = res.ok ? await res.text() : ''

  // Each product card is anchored on its /products/<handle> link; a card's text
  // runs until the next product's link.
  const links = [...html.matchAll(/href="(?:\/collections\/[^"\/]+)?\/products\/([^"?#]+)[^"]*"/g)]
  const seen = new Set<string>()
  const cards: { handle: string; start: number }[] = []
  for (const m of links) {
    if (seen.has(m[1])) continue
    seen.add(m[1])
    cards.push({ handle: m[1], start: m.index || 0 })
  }

  const noPricesOnPage = !/your\s*price/i.test(toText(html))
  const others: string[] = []
  let snippet = ''
  for (let i = 0; i < cards.length; i++) {
    const end = i + 1 < cards.length ? cards[i + 1].start : Math.min(html.length, cards[i].start + 6000)
    const text = toText(html.slice(Math.max(0, cards[i].start - 1500), end))
    if (!snippet) snippet = text.slice(0, 600)
    // Title: the "Brand CODE - …" line inside this card.
    const cardTitle =
      (text.match(/Slot\.?\s?it\s+[A-Za-z0-9][^$]*?(?=\s+(?:MSRP|Regular price|Sale price|YOUR PRICE|Vendor|\$))/i) || [])[0]?.trim() || ''
    const title = cardTitle || decode(cards[i].handle.replace(/-/g, ' '))
    const code = codeFromTitle(title)
    if (!wanted.has(norm(code))) {
      if (code) others.push(code)
      continue
    }
    const yourPrice = money((text.match(/YOUR\s*PRICE:?\s*\$?\s*([\d,]+\.\d{2})/i) || [])[1])
    const msrp = money((text.match(/MSRP:?\s*(?:Regular price\s*)?\$?\s*([\d,]+\.\d{2})/i) || [])[1])
    // Never a description off the lower-case URL handle — only the real title line.
    const description = cardTitle ? descriptionFromTitle(cardTitle, code) : ''
    return { sku, hit: { title, handle: cards[i].handle, yourPrice, msrp, description }, others, snippet: text.slice(0, 600), noPricesOnPage }
  }
  return { sku, hit: null, others, snippet, noPricesOnPage }
}

export interface ScsChange {
  sku: string
  oldWholesale: number
  newWholesale: number
  oldMsrp: number
  newMsrp: number
}

export interface ScsDescriptionChange {
  sku: string
  oldDescription: string
  newDescription: string
}

export interface ScsReport {
  startedAt: string
  finishedAt: string | null
  status: 'running' | 'done' | 'stopped'
  message: string
  total: number
  checked: number
  changes: ScsChange[]
  /** Descriptions taken from Slotcar Supply this run (once per row, ever). */
  descriptions?: ScsDescriptionChange[]
  unchanged: number
  notFound: string[]
  noPrice: string[]
  /** Rows a FINISHED scan staged for review; 0 once applied or discarded. */
  staged?: number
  appliedAt?: string | null
}
