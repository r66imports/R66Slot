/**
 * Sideways catalogue sync — Slotcar Boutique (France), supplier sc-4.
 *
 * Logs in to the trade account (Railway env SIDEWAYS_BOUTIQUE_EMAIL /
 * SIDEWAYS_BOUTIQUE_PASSWORD), walks the Sideways category and every
 * sub-category under it, and reads per item: SKU (PrestaShop "reference"),
 * description, image, wholesale price (EUR, excl. tax) and the supplier's own
 * category path — which is often French ("Pneus", "Jantes", "Moteurs").
 *
 * The supplier category is then mapped onto OUR Item Categories (the live
 * list in product-options). Anything that cannot be mapped, or maps to a
 * category we do not have yet, is flagged — those flags feed the Site Build
 * Task List.
 *
 * Nothing here writes to Inventory or stock. Results land in the Supplier
 * Catalogue only, and only after the scan is reviewed and applied.
 */

export const SYNC_KEY = 'data/sideways-sync.json'
export const SIDEWAYS_SUPPLIER_ID = 'sc-4'
export const SIDEWAYS_SUPPLIER_NAME = 'Sideways'
export const DEFAULT_BASE = 'https://www.slotcar-boutique.com'
export const DEFAULT_CATEGORY_PATH = '/gb/18-sideways-racer-'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const PAUSE_MS = 350

export interface ScannedItem {
  sku: string
  description: string
  wholesalePrice: number
  currency: 'EUR'
  imageUrl: string
  url: string
  /** Supplier's category path, leaf last, e.g. ["Sideways Racer", "Pièces", "Pneus"]. */
  supplierPath: string[]
  /** The same path as the supplier wrote it (French), on classified rows. */
  supplierPathFr?: string[]
  /** Our Item Category, when one could be decided. */
  category: string
  /** Why a human needs to look. Empty when the row is clean. */
  flag: '' | 'unmatched' | 'missing-category' | 'no-sku' | 'no-price'
  /** For missing-category: what the mapping wanted. */
  suggested?: string
}

export interface ScanLog {
  pagesFetched: number
  categoriesWalked: string[]
  warnings: string[]
}

// ─────────────────────────────── HTTP with a cookie jar ───────────────────────────────

class Session {
  private jar = new Map<string, string>()
  constructor(public base: string) {}

  private cookieHeader() {
    return [...this.jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  private store(res: Response) {
    const h: any = res.headers
    const list: string[] =
      typeof h.getSetCookie === 'function' ? h.getSetCookie() : (h.get('set-cookie') || '').split(/,(?=\s*[^;,=\s]+=)/)
    for (const c of list) {
      const m = /^\s*([^=;\s]+)=([^;]*)/.exec(c)
      if (!m) continue
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(c) || m[2] === 'deleted') this.jar.delete(m[1])
      else this.jar.set(m[1], m[2])
    }
  }

  /**
   * Fetch, following redirects by hand so every hop's cookies are kept.
   * The shop serves a "One moment…" page that sets a cookie in JavaScript and
   * reloads — exactly what a browser does on first visit. We set the same
   * cookie and ask again.
   */
  async fetch(url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
    let target = new URL(url, this.base).toString()
    let method = init.method || 'GET'
    let body = init.body
    for (let hop = 0; hop < 8; hop++) {
      await sleep(PAUSE_MS)
      const res = await fetch(target, {
        method,
        body,
        redirect: 'manual',
        headers: {
          'User-Agent': UA,
          'Accept-Language': 'en-GB,en;q=0.9,fr;q=0.8',
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          ...(init.headers || {}),
          Cookie: this.cookieHeader(),
        },
      })
      this.store(res)
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        target = new URL(res.headers.get('location')!, target).toString()
        method = 'GET'
        body = undefined
        continue
      }
      const text = await res.text()
      const gate = /document\.cookie\s*=\s*"([^=";]+)=([^";]+)/.exec(text)
      // A stale gate cookie gets re-issued with a new value — take it, but only once per value.
      if (gate && text.length < 4000 && this.jar.get(gate[1]) !== gate[2]) {
        this.jar.set(gate[1], gate[2])
        // Follow the page's own reload target, as the browser would.
        const next = /location\.replace\(\s*"([^"]+)"/.exec(text)?.[1]?.replace(/\\\//g, '/')
        if (next) target = new URL(next, target).toString()
        continue
      }
      return { status: res.status, url: target, text }
    }
    throw new Error(`Too many redirects fetching ${url}`)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ─────────────────────────────── HTML helpers ───────────────────────────────

const decode = (s: string) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))

const strip = (s: string) => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag)
  return m ? decode(m[2] ?? m[3] ?? '') : ''
}

/** "12,50 €" · "€12.50" · "1 234,56" → number (NaN if none). */
export function parseEuro(raw: unknown): number {
  if (typeof raw === 'number') return raw
  let s = String(raw ?? '').replace(/[^\d.,]/g, '')
  if (!s) return NaN
  if (s.includes(',') && s.includes('.')) {
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')
  } else if (s.includes(',')) s = s.replace(',', '.')
  return Number(s)
}

/** A product code never has a space; the shop's slashes and dashes are kept (SW320/A, PS1H/LP-NG). */
export const cleanSku = (s: string) => String(s || '').replace(/\s+/g, '').toUpperCase()

// ─────────────────────────────── Login ───────────────────────────────

/** What a page actually was, for an error message the admin can send back. */
function describe(p: { status: number; url: string; text: string }) {
  const title = strip(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(p.text)?.[1] || '') || '(no title)'
  const forms = (p.text.match(/<form[^>]*>/gi) || []).map((f) => attr(f, 'action') || attr(f, 'id') || 'form').slice(0, 4)
  const gate = /document\.cookie/.test(p.text) && p.text.length < 4000 ? ' · still on the "One moment" page' : ''
  return `HTTP ${p.status} · ${p.url.replace(/^https?:\/\/[^/]+/, '')} · "${title.slice(0, 60)}" · ${p.text.length} bytes · forms: ${forms.join(', ') || 'none'}${gate}`
}

const LOGIN_PATHS = [
  '/gb/login?back=my-account',
  '/gb/index.php?controller=authentication&back=my-account',
  '/gb/connexion?back=my-account',
  '/index.php?controller=authentication&back=my-account',
  '/fr/connexion?back=my-account',
]

async function login(s: Session, email: string, password: string) {
  let page: { status: number; url: string; text: string } | null = null
  let form: string | undefined
  const tried: string[] = []
  for (const path of LOGIN_PATHS) {
    page = await s.fetch(path)
    const forms = page.text.match(/<form[\s\S]*?<\/form>/gi) || []
    form = forms.find((f) => /name\s*=\s*["']password["']|type\s*=\s*["']password["']/i.test(f))
    if (form) break
    tried.push(describe(page))
  }
  if (!form || !page) throw new Error(`Could not find the login form on slotcar-boutique.com. Got: ${tried.slice(0, 2).join(' | ')}`)

  const fields = new URLSearchParams()
  for (const tag of form.match(/<input[^>]*>/gi) || []) {
    const name = attr(tag, 'name')
    if (!name) continue
    const type = attr(tag, 'type').toLowerCase()
    if (type === 'checkbox' || type === 'radio') continue
    fields.set(name, attr(tag, 'value'))
  }
  const inputs = form.match(/<input[^>]*>/gi) || []
  const pwName = attr(inputs.find((t) => /type\s*=\s*["']password["']/i.test(t)) || '', 'name') || 'password'
  const emailName =
    attr(inputs.find((t) => /type\s*=\s*["']email["']|name\s*=\s*["']email["']/i.test(t)) || '', 'name') || 'email'
  fields.set(emailName, email)
  fields.set(pwName, password)
  // 1.7 uses submitLogin, 1.6 SubmitLogin — the form's own button name wins.
  const btn = /<button[^>]*name\s*=\s*["']([^"']+)["'][^>]*>/i.exec(form)?.[1]
  fields.set(btn || 'submitLogin', '1')
  if (!fields.has('back')) fields.set('back', 'my-account')

  const action = attr(form.match(/<form[^>]*>/i)![0], 'action') || page.url
  await s.fetch(action, { method: 'POST', body: fields.toString(), headers: { Referer: page.url } })

  const acct = await s.fetch('/gb/index.php?controller=my-account')
  const loggedIn = /mylogout|logout|déconnexion|sign out/i.test(acct.text) && !/controller=authentication/.test(acct.url)
  if (!loggedIn)
    throw new Error(`Login to slotcar-boutique.com failed — check SIDEWAYS_BOUTIQUE_EMAIL / PASSWORD on Railway. Got: ${describe(acct)}`)
}

// ─────────────────────────────── Catalogue walk ───────────────────────────────

interface Listed {
  id: string
  name: string
  url: string
  reference: string
  price: number
  imageUrl: string
  defaultCategory: string
}

/** Sub-category links inside a category page (PrestaShop 1.7 #subcategories block). */
function subcategoryLinks(html: string, base: string): { name: string; url: string }[] {
  const block = /id=["']subcategories["'][\s\S]*?(<\/section>|<\/div>\s*<\/div>\s*<\/div>)/i.exec(html)?.[0] || ''
  const out = new Map<string, string>()
  for (const a of block.match(/<a\b[^>]*href=["'][^"']+["'][^>]*>[\s\S]*?<\/a>/gi) || []) {
    const href = attr(a, 'href')
    if (!/\/\d+-[^/?#]+\/?$/.test(href.split('?')[0])) continue
    const name = strip(a) || attr(a, 'title')
    if (!name) continue
    const url = new URL(href, base).toString().split('?')[0]
    if (!out.has(url)) out.set(url, name)
  }
  return [...out.entries()].map(([url, name]) => ({ url, name }))
}

/** One page of a category — PrestaShop's JSON listing first, the HTML grid if that is switched off. */
async function listPage(s: Session, catUrl: string, page: number): Promise<{ items: Listed[]; pages: number; html?: string }> {
  const sep = catUrl.includes('?') ? '&' : '?'
  const res = await s.fetch(`${catUrl}${sep}page=${page}&resultsPerPage=60&from-xhr`, {
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest' },
  })
  try {
    const j = JSON.parse(res.text)
    const items: Listed[] = (j.products || []).map((p: any) => ({
      id: String(p.id_product ?? p.id ?? ''),
      name: decode(String(p.name || '')),
      url: String(p.url || p.link || ''),
      reference: String(p.reference || ''),
      price: Number.isFinite(Number(p.price_tax_exc)) ? Number(p.price_tax_exc) : parseEuro(p.price_amount ?? p.price),
      imageUrl:
        p.cover?.bySize?.large_default?.url || p.cover?.large?.url || p.cover?.medium?.url || p.cover?.small?.url || '',
      defaultCategory: decode(String(p.category_name || '')),
    }))
    return { items, pages: Number(j.pagination?.pages_count) || 1 }
  } catch {
    // HTML grid.
    const html = res.text
    const items: Listed[] = []
    for (const art of html.match(/<article[^>]*product-miniature[\s\S]*?<\/article>/gi) || []) {
      const open = art.match(/<article[^>]*>/i)![0]
      const link = /<h\d[^>]*product-title[\s\S]*?<a[^>]*>[\s\S]*?<\/a>/i.exec(art)?.[0] || ''
      const img = /<img[^>]*>/i.exec(art)?.[0] || ''
      items.push({
        id: attr(open, 'data-id-product'),
        name: strip(link),
        url: attr(link.match(/<a[^>]*>/i)?.[0] || '', 'href'),
        reference: '',
        price: parseEuro(strip(/class=["'][^"']*\bprice\b[^"']*["'][^>]*>([\s\S]*?)</i.exec(art)?.[1] || '')),
        imageUrl: attr(img, 'data-full-size-image-url') || attr(img, 'data-src') || attr(img, 'src'),
        defaultCategory: '',
      })
    }
    const pageNums = [...html.matchAll(/[?&]page=(\d+)/g)].map((m) => Number(m[1]))
    return { items, pages: Math.max(1, ...pageNums), html }
  }
}

/** Reference (SKU) and, if needed, ex-tax price from the product page. */
async function productDetail(s: Session, url: string): Promise<{ reference: string; price: number; path: string[] }> {
  const { text } = await s.fetch(url)
  const reference =
    attr(/<[^>]*itemprop=["']sku["'][^>]*>/i.exec(text)?.[0] || '', 'content') ||
    strip(/itemprop=["']sku["'][^>]*>([^<]*)</i.exec(text)?.[1] || '') ||
    strip(/product-reference[\s\S]*?<span[^>]*>([^<]*)</i.exec(text)?.[1] || '') ||
    (/"sku"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? '')
  const ld = /"price"\s*:\s*"?([\d.,]+)/.exec(text)?.[1]
  const crumbs = (/<(nav|ol)[^>]*breadcrumb[\s\S]*?<\/(nav|ol)>/i.exec(text)?.[0] || '')
    .match(/<li[\s\S]*?<\/li>/gi)
    ?.map(strip)
    .filter(Boolean) || []
  // Breadcrumb is Home › … › Product — keep only the categories in between.
  return { reference, price: parseEuro(ld), path: crumbs.slice(1, -1) }
}

export async function scanCatalogue(opts: {
  email: string
  password: string
  base?: string
  categoryPath?: string
  onProgress?: (msg: string) => void
}): Promise<{ items: Omit<ScannedItem, 'category' | 'flag'>[]; log: ScanLog }> {
  const base = (opts.base || DEFAULT_BASE).replace(/\/$/, '')
  const s = new Session(base)
  const log: ScanLog = { pagesFetched: 0, categoriesWalked: [], warnings: [] }
  const say = opts.onProgress || (() => {})

  say('Logging in')
  await login(s, opts.email, opts.password)

  // product id → best (deepest) category path it was seen under
  const seen = new Map<string, { listed: Listed; path: string[] }>()
  const visited = new Set<string>()

  const walk = async (url: string, path: string[], depth: number) => {
    const key = url.split('?')[0]
    if (visited.has(key) || depth > 4) return
    visited.add(key)
    log.categoriesWalked.push(path.join(' › '))
    say(`Reading ${path.join(' › ')}`)

    let pages = 1
    let firstHtml: string | undefined
    for (let p = 1; p <= pages && p <= 60; p++) {
      const r = await listPage(s, url, p)
      log.pagesFetched++
      pages = r.pages
      if (p === 1) firstHtml = r.html
      for (const it of r.items) {
        const id = it.id || it.url
        if (!id) continue
        const prev = seen.get(id)
        if (!prev || path.length > prev.path.length) seen.set(id, { listed: { ...prev?.listed, ...it }, path })
      }
      if (r.items.length === 0) break
    }

    // Sub-categories live in the HTML page, not the JSON listing.
    const html = firstHtml ?? (await s.fetch(url)).text
    for (const sub of subcategoryLinks(html, base)) await walk(sub.url, [...path, sub.name], depth + 1)
  }

  const rootUrl = new URL(opts.categoryPath || DEFAULT_CATEGORY_PATH, base).toString()
  const rootHtml = (await s.fetch(rootUrl)).text
  const rootName = strip(/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(rootHtml)?.[1] || '') || 'Sideways Racer'
  await walk(rootUrl, [rootName], 0)

  const items: Omit<ScannedItem, 'category' | 'flag'>[] = []
  let n = 0
  for (const { listed, path } of seen.values()) {
    n++
    let reference = listed.reference
    let price = listed.price
    let supplierPath = path
    if (!reference || !Number.isFinite(price) || price <= 0) {
      if (n % 20 === 0) say(`Product pages ${n}/${seen.size}`)
      try {
        const d = await productDetail(s, listed.url)
        reference ||= d.reference
        if (!Number.isFinite(price) || price <= 0) price = d.price
        if (d.path.length > supplierPath.length) supplierPath = d.path
      } catch (e: any) {
        log.warnings.push(`${listed.name}: ${e?.message || 'product page failed'}`)
      }
    }
    if (supplierPath.length === 1 && listed.defaultCategory && listed.defaultCategory !== supplierPath[0]) {
      supplierPath = [...supplierPath, listed.defaultCategory]
    }
    items.push({
      sku: cleanSku(reference),
      description: listed.name,
      wholesalePrice: Number.isFinite(price) ? Math.round(price * 100) / 100 : 0,
      currency: 'EUR',
      imageUrl: listed.imageUrl,
      url: listed.url,
      supplierPath,
    })
  }
  say(`Found ${items.length} items`)
  return { items, log }
}

// ─────────────────────────────── Category mapping ───────────────────────────────

/**
 * Supplier words (French + English) → our Item Category. Order matters: the more
 * specific rule comes first ("support moteur" before "moteur", "kit blanc"
 * before "carrosserie"). Each rule lists acceptable names in preference order;
 * the first that exists in the live Item Categories list wins.
 */
const RULES: { re: RegExp; cats: string[]; titleOnly?: boolean }[] = [
  // Their "Cable" category also holds chassis, axles and screws — so cable is read off the title only.
  // Ahead of cable: SWCA/03 "Cable Ultra Flex Brass Eyelet" is eyelets (user, 2 Dec 2026).
  { re: /œillet|oeillet|eyelets?|eylets?/i, cats: ['Eyelets'] },
  // Cables are Electrical (user, 2 Dec 2026).
  { re: /câble|\bcable\b|wire|électrique|electrical/i, cats: ['Electrical'], titleOnly: true },
  { re: /toutes les|\ball (gt3|group|grand)/i, cats: ['Livery Cars', 'Slotcar'] },
  { re: /entretien|maintenance|huile|graisse|lubri|\boil\b|grease|fluid|nettoyant|cleaning/i, cats: ['Oil & Lubricants', 'Lubricants', 'Grease'] },
  { re: /enjoliveur|wheel inserts?|rims? inserts?|\binserts?\b/i, cats: ['Wheels'] },
  { re: /tournevis|screwdriver|pied à coulisse|caliper/i, cats: ['Tools'] },
  { re: /boîte|boite|car box|rangement|storage|plan de travail|workbench|balance de précision|precision scale/i, cats: ['Accessories'] },
  { re: /support[s]? moteur|motor (mount|support)|motor pod/i, cats: ['Motor Mounts', 'Motor Supports'] },
  { re: /kit blanc|wh?i?te (body )?kit|blanc à peindre/i, cats: ['White Kits', 'White Kit', 'Body Kits'] },
  { re: /pneu|tyre|tire|gomme|pro ?speed|new grip|\bshore\b|\b\d{2}(\.\d)?x\d{1,2}(\.\d)?\b/i, cats: ['Tyres'] },
  { re: /jante|wheel|roue/i, cats: ['Wheels'] },
  { re: /\baxes?\b|axle|essieu/i, cats: ['Axles', 'Axle'] },
  { re: /roulement|bearing/i, cats: ['Bearings'] },
  { re: /palier|bushing|bague/i, cats: ['Bushings', 'Bushing', 'Bearings'] },
  { re: /couronne|crown|spur|\bgears?\b|engrenage/i, cats: ['Gears', 'Gear'] },
  { re: /pignon|pinion/i, cats: ['Pinions'] },
  // \bmotors?\b — "Motorsport" in a car title is not a motor (SW88).
  { re: /moteur|\bmotors?\b|\brpm\b|tr\/min/i, cats: ['Motors'] },
  { re: /tresse|braid/i, cats: ['Braid'] },
  { re: /guide/i, cats: ['Guides'] },
  { re: /\bvis\b|écrou|ecrou|screw|\bnuts?\b/i, cats: ['Nuts & Screws', 'Screws'] },
  { re: /entretoise|spacer|cale/i, cats: ['Spacers'] },
  { re: /aimant|magnet/i, cats: ['Magnets'] },
  { re: /butée|stopper/i, cats: ['Stoppers'] },
  { re: /châssis|chassis|berceau|cradle|(soft|medium|hard) flex|flex (blue|black|red|white)/i, cats: ['Chassis'] },
  { re: /intérieur|interieur|interior|cockpit|habitacle|pilote|driver/i, cats: ['Interiors', 'Interior Parts', 'Interior'] },
  { re: /transparent|vitrage|vitres|clear|lexan|phares|lights?\b|windows?\b/i, cats: ['Clear Parts'] },
  { re: /aileron|spoiler|\bwings?\b|a[eu]ro ?foil/i, cats: ['Wings'] },
  { re: /décal|decal|autocollant|sticker/i, cats: ['Decals'] },
  { re: /colle|glue/i, cats: ['Glues'] },
  { re: /outil|tool|clé|wrench|pince|set ?up plate|setup board|marbre/i, cats: ['Tools'] },
  { re: /pièces? détaillées|detailed parts|plastic parts|pièces plastique|small parts|mirrors?/i, cats: ['Body Parts'] },
  { re: /carrosserie|\bbody\b|bodies|caisse|coque/i, cats: ['Bodies', 'Body', 'Body Parts'] },
  // Title only: the translated path says "Parts" on every spare.
  { re: /\bparts\b|plastic part|rétro|retro|essuie|échappement|echappement/i, cats: ['Body Parts'], titleOnly: true },
  { re: /figurine|\bfigures?\b|grid girl/i, cats: ['Figurine'] },
  { re: /œillet|oeillet|eyelets?|eylets?/i, cats: ['Eyelets'] },
  { re: /diorama|décor/i, cats: ['Diorama'] },
  { re: /contrôleur|controleur|controller|poignée/i, cats: ['Controllers', 'Controller'] },
  { re: /voitures?\b|\bcars?\b|modèles?|models?|rtr|prêt à rouler/i, cats: ['Livery Cars', 'Slotcar'] },
  { re: /accessoire|accessor/i, cats: ['Accessories'] },
]

/** A race car title with no part word in it: "BMW M1 Group 5 Le Mans 1981". */
const CAR_HINT = /\b(19[5-9]\d|20[0-3]\d)\b|group ?[245]|gr\.? ?[245]\b|\bgt[1-3]?\b|le mans|imsa|drm|daytona|nürburgring|nurburgring|sebring|spa\b|tribute|livery/i

export interface MapResult {
  category: string
  flag: ScannedItem['flag']
  suggested?: string
}

/**
 * Slotcar Boutique's category names are French. Every one seen in the 2 Dec 2026
 * scan is here; longer phrases first so "Kit Carrosserie" is not read as
 * "Kit" + "Body". A word not listed stays as it is — add it here when a new
 * category turns up (see the sideways-french-categories skill).
 */
const FR_EN: [RegExp, string][] = [
  [/toutes les groupes? 5/gi, 'All Group 5'],
  [/toutes les/gi, 'All'],
  [/pièces part 2/gi, 'Parts (2)'],
  [/kit carrosserie/gi, 'Body Kit'],
  [/kit blanc/gi, 'White Kit'],
  [/carrosserie/gi, 'Body'],
  [/voiture (gt3|grand-am)/gi, '$1 Cars'],
  [/boite pour voiture|boîte pour voiture/gi, 'Car Boxes'],
  [/voitures?/gi, 'Cars'],
  [/groupe 5/gi, 'Group 5'],
  [/balance de précision/gi, 'Precision Scales'],
  [/marbre aluminium/gi, 'Aluminium Setup Board'],
  [/pied à coulisse/gi, 'Calipers'],
  [/plan de travail/gi, 'Workbench'],
  [/rangement/gi, 'Storage'],
  [/tournevis/gi, 'Screwdrivers'],
  [/accessoires?/gi, 'Accessories'],
  [/décoration/gi, 'Decoration'],
  [/décalques?/gi, 'Decals'],
  // Not "Light-up Signs": "Light" would send the neon signs to Clear Parts.
  [/enseigne lumineuse/gi, 'Neon Signs'],
  [/pompe à essence/gi, 'Fuel Pumps'],
  [/produits?/gi, 'Products'],
  [/entretien/gi, 'Maintenance'],
  [/divers/gi, 'Miscellaneous'],
  [/pièces/gi, 'Parts'],
  [/aimants?/gi, 'Magnets'],
  [/\baxes?\b/gi, 'Axles'],
  [/câbles?|\bcable\b/gi, 'Cable'],
  [/couronnes?/gi, 'Crown Gears'],
  [/enjoliveurs?/gi, 'Wheel Inserts'],
  [/\bguides?\b/gi, 'Guides'],
  [/aluminium jante air system/gi, 'Aluminium Rims (Air System)'],
  [/aluminium jante pleine/gi, 'Aluminium Rims (Solid)'],
  [/magnesium jante air system/gi, 'Magnesium Rims (Air System)'],
  [/magnesium jante pleine/gi, 'Magnesium Rims (Solid)'],
  [/plastique jante/gi, 'Plastic Rims'],
  [/jantes?/gi, 'Rims'],
  [/lumières?/gi, 'Lights'],
  [/set of wheel\b/gi, 'Wheel Sets'],
  [/support moteur/gi, 'Motor Mounts'],
  [/moteurs?/gi, 'Motors'],
  [/paliers?/gi, 'Bushings'],
  [/pignons?/gi, 'Pinions'],
  [/pneu arrière \(rear\)/gi, 'Rear Tyres'],
  [/pneu avant \(front\)/gi, 'Front Tyres'],
  [/pneus?/gi, 'Tyres'],
  [/gamme/gi, 'Range'],
  [/réparation/gi, 'Repair Parts'],
  [/\bstoppers?\b/gi, 'Stoppers'],
  [/tresses?/gi, 'Braid'],
  [/œillets?|oeillets?/gi, 'Eyelets'],
  [/\bvis\b/gi, 'Screws'],
]

export function translateCategory(fr: string): string {
  let s = fr
  for (const [re, en] of FR_EN) s = s.replace(re, en)
  // "SIDEWAYS - RACER" / "Sideways Parts" → drop the brand echo, keep the meaning.
  s = s.replace(/^\s*sideways\s*-?\s*/i, '').trim()
  return s || fr.trim()
}

export function mapCategory(
  item: { supplierPath: string[]; supplierPathFr?: string[]; description: string; sku: string },
  liveCategories: string[],
  overrides: Record<string, string> = {},
  inventoryCategory?: string
): MapResult {
  const live = new Map(liveCategories.map((c) => [c.toLowerCase(), c]))
  const pick = (cats: string[]) => cats.map((c) => live.get(c.toLowerCase())).find(Boolean)
  const fr = item.supplierPathFr || item.supplierPath

  // A mapping the admin chose on the panel dropdown, keyed on the English name (or the
  // French). It fills in items the rules could NOT place — it never overrides a rule:
  // "Cable → Electrical" once sent 65 chassis/axles/screws (misfiled by the supplier
  // under Cable) to Electrical.
  const override = (): MapResult | null => {
    for (let i = item.supplierPath.length - 1; i >= 0; i--) {
      const o = overrides[item.supplierPath[i]] || overrides[fr[i]]
      if (o) return live.has(o.toLowerCase()) ? { category: live.get(o.toLowerCase())!, flag: '' } : { category: '', flag: 'missing-category', suggested: o }
    }
    return null
  }

  // 2. Supplier category (French and English together), leaf first, then the product title.
  const levels = item.supplierPath.map((en, i) => `${en} | ${fr[i] || ''}`)
  const sources: { text: string; title: boolean }[] = [
    ...levels.slice(1).reverse().map((text) => ({ text, title: false })),
    { text: item.description, title: true },
  ]
  for (const { text, title } of sources) {
    for (const rule of RULES) {
      if (rule.titleOnly && !title) continue
      if (!rule.re.test(text)) continue
      const hit = pick(rule.cats)
      return hit ? { category: hit, flag: '' } : { category: '', flag: 'missing-category', suggested: rule.cats[0] }
    }
  }

  // 3. The admin's dropdown mapping for this supplier category.
  const o = override()
  if (o) return o

  // 4. What Inventory already says about this SKU.
  if (inventoryCategory && live.has(inventoryCategory.toLowerCase())) return { category: live.get(inventoryCategory.toLowerCase())!, flag: '' }

  // 4. A plain race-car title.
  if (CAR_HINT.test(item.description)) {
    const hit = pick(['Livery Cars', 'Slotcar'])
    if (hit) return { category: hit, flag: '' }
  }

  return { category: '', flag: 'unmatched' }
}

export function classify(
  items: Omit<ScannedItem, 'category' | 'flag'>[],
  liveCategories: string[],
  overrides: Record<string, string>,
  inventoryCats: Record<string, string>
): ScannedItem[] {
  return items.map((raw) => {
    // raw.supplierPath is the supplier's French; the classified row shows English.
    const it = { ...raw, supplierPathFr: raw.supplierPath, supplierPath: raw.supplierPath.map(translateCategory) }
    if (!it.sku) return { ...it, category: '', flag: 'no-sku' as const }
    const m = mapCategory(it, liveCategories, overrides, inventoryCats[it.sku])
    if (!m.flag && !(it.wholesalePrice > 0)) return { ...it, ...m, flag: 'no-price' as const }
    return { ...it, ...m }
  })
}

export const FLAG_TEXT: Record<Exclude<ScannedItem['flag'], ''>, string> = {
  unmatched: 'Could not work out the category',
  'missing-category': 'Category does not exist on the site yet',
  'no-sku': 'Supplier shows no SKU',
  'no-price': 'No wholesale price read',
}

export interface SyncState {
  scannedAt: string | null
  appliedAt: string | null
  /** Supplier category name → our Item Category, chosen by an admin. */
  overrides: Record<string, string>
  raw: Omit<ScannedItem, 'category' | 'flag'>[]
  items: ScannedItem[]
  log: ScanLog | null
}
