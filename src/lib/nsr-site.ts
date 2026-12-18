import { mapCategory } from '@/lib/sideways-boutique'

/**
 * nsrslot.com (WooCommerce, Italian) — read-only lookups for the NSR catalogue
 * image + category scan. Public Store API, no login: we only take the photo and
 * the category. Prices are NEVER read from here (supplier prices come from a
 * signed-in supplier site only — user rule).
 */

export const NSR_SYNC_KEY = 'data/nsr-site-sync.json'
export const NSR_BASE = 'https://nsrslot.com'
const API = `${NSR_BASE}/wp-json/wc/store/v1`
const UA = 'Mozilla/5.0 (compatible; R66SlotCatalogue/1.0)'

export class NsrBlockedError extends Error {}

export interface NsrHit {
  siteSku: string
  name: string
  imageUrl: string
  url: string
  /** Italian category path, root first: ["RICAMBI", "Trasmissioni e ruote", "PIGNONI"]. */
  path: string[]
}

export interface NsrChange {
  sku: string
  imageUrl: string
  category: string
  supplierCategory: string
}

export interface NsrReport {
  startedAt: string
  finishedAt: string | null
  status: 'running' | 'done' | 'stopped'
  message: string
  total: number
  checked: number
  updated: NsrChange[]
  /** On the site, no photo there. */
  noImage: string[]
  /** Found, but the Italian category did not map to one of our Item Categories. */
  unsorted: { sku: string; supplierCategory: string }[]
  /** Row already had a category; kept it. */
  keptCategory: number
  notFound: string[]
  /** Rows a FINISHED scan staged for review; 0 once applied or discarded. */
  staged?: number
  appliedAt?: string | null
}

/** Our "NSR-0052AW" → the site's "0052AW". */
export const siteCode = (sku: string) => String(sku || '').trim().toUpperCase().replace(/^NSR[-\s]?/, '')

const decode = (s: string) =>
  String(s || '')
    .replace(/&#8211;|&#8212;/g, '-')
    .replace(/&#215;/g, 'x')
    .replace(/&amp;/g, '&')
    .replace(/&#0?39;|&#8217;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#\d+;/g, '')
    .trim()

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, cache: 'no-store' })
  if (res.status === 429 || res.status === 403 || res.status === 503) throw new NsrBlockedError(`nsrslot.com answered ${res.status}`)
  if (!res.ok) throw new Error(`nsrslot.com answered ${res.status}`)
  return res.json()
}

// Category tree, fetched once per run: id → { name, parent }.
type Cat = { id: number; name: string; parent: number }
let catTree: Map<number, Cat> | null = null

async function categories(): Promise<Map<number, Cat>> {
  if (catTree) return catTree
  const all: Cat[] = []
  for (let page = 1; page <= 5; page++) {
    const batch: any[] = await getJson(`${API}/products/categories?per_page=100&page=${page}`)
    all.push(...batch.map((c) => ({ id: c.id, name: decode(c.name), parent: c.parent || 0 })))
    if (batch.length < 100) break
  }
  catTree = new Map(all.map((c) => [c.id, c]))
  return catTree
}

export function resetNsrCache() {
  catTree = null
  parents.clear()
}

function pathOf(ids: number[], tree: Map<number, Cat>): string[] {
  // Deepest category wins — "PNEUMATICI POSTERIORI" over "RICAMBI".
  let best: string[] = []
  for (const id of ids) {
    const p: string[] = []
    let c = tree.get(id)
    while (c) {
      p.unshift(c.name)
      c = c.parent ? tree.get(c.parent) : undefined
    }
    if (p.length > best.length) best = p
  }
  return best
}

const parents = new Map<number, any>()

async function parentOf(id: number) {
  if (!parents.has(id)) parents.set(id, await getJson(`${API}/products/${id}`))
  return parents.get(id)
}

const skuList = (s: string) =>
  String(s || '')
    .toUpperCase()
    .split(/[\/,\s]+/)
    .filter(Boolean)

/**
 * Find one of our NSR SKUs on nsrslot.com. Exact SKU first (covers variations,
 * which carry their own photo); then a text search accepted only if the code is
 * one of the SKUs the product lists ("1424/1425/1426/1478"). Never a near match.
 */
export async function lookupNsr(ourSku: string): Promise<NsrHit | null> {
  const code = siteCode(ourSku)
  if (!code) return null
  const tree = await categories()

  let p: any = (await getJson(`${API}/products?sku=${encodeURIComponent(code)}&per_page=5`)).find(
    (x: any) => String(x.sku || '').toUpperCase() === code
  )
  if (!p) {
    const found: any[] = await getJson(`${API}/products?search=${encodeURIComponent(code)}&per_page=20`)
    p = found.find((x) => skuList(x.sku).includes(code))
  }
  if (!p) return null

  let catIds: number[] = (p.categories || []).map((c: any) => c.id)
  let url = p.permalink || ''
  let image = p.images?.[0]?.src || ''
  if (p.parent) {
    const parent = await parentOf(p.parent)
    if (catIds.length === 0) catIds = (parent.categories || []).map((c: any) => c.id)
    if (!image) image = parent.images?.[0]?.src || ''
    url = url || parent.permalink || ''
  }

  return { siteSku: String(p.sku || code), name: decode(p.name), imageUrl: image, url, path: pathOf(catIds, tree) }
}

// ─────────────────────────────── Category mapping ───────────────────────────────

/**
 * NSR's Italian categories → our Item Categories (first that exists wins).
 * A `null` entry is a mixed bag ("Braccetti | Sospensioni | Viti"): the product
 * title decides, and `fallback` is used only if the title says nothing.
 */
const IT_RULES: { re: RegExp; cats: string[] | null; fallback?: string[] }[] = [
  { re: /supporto motore/i, cats: ['Motor Mounts', 'Motor Supports'] },
  { re: /body kit|white kit/i, cats: ['Body Kits', 'White Kits', 'Body Kit', 'White Kit'] },
  { re: /abitacol/i, cats: ['Interiors', 'Interior Parts', 'Interior'] },
  { re: /alettoni|specchietti/i, cats: ['Wings', 'Body Parts'] },
  { re: /finestrini|fari/i, cats: ['Clear Parts'] },
  { re: /pn?eu?matici|penumatici|gomme/i, cats: ['Tyres'] },
  { re: /cerchi|inserti/i, cats: ['Wheels'] },
  { re: /pignoni/i, cats: ['Pinions'] },
  { re: /ingranaggi|corone/i, cats: ['Gears', 'Gear'] },
  { re: /assali|boccole|distanziali/i, cats: null, fallback: ['Axles', 'Axle'] },
  { re: /motori|brushless/i, cats: null, fallback: ['Motors'] },
  { re: /telaio/i, cats: ['Chassis'] },
  { re: /magneti/i, cats: ['Magnets'] },
  { re: /stopper/i, cats: ['Stoppers'] },
  { re: /guide pick up|cavi|spazzole/i, cats: null, fallback: ['Guides'] },
  { re: /braccetti|sospensioni|viti/i, cats: null, fallback: ['Suspension'] },
  { re: /attrezzi|contenitori|strumenti/i, cats: ['Tools'] },
  { re: /merchandising|manutenzione|gadget|spugne/i, cats: null, fallback: ['Accessories'] },
  { re: /meccanica 2mm|meccanica|trasmissioni|body e accessori/i, cats: null },
]

/** Italian + English part words in a product title. Specific before general. */
const IT_TITLE: { re: RegExp; cats: string[] }[] = [
  { re: /supporto motore|motor (mount|support)/i, cats: ['Motor Mounts', 'Motor Supports'] },
  { re: /white kit|body kit|kit bianco/i, cats: ['Body Kits', 'White Kits', 'Body Kit', 'White Kit'] },
  { re: /pneumatic|gomme|tyres?|tires?|\bslick\b|\bzero grip\b|supergrip|ultragrip/i, cats: ['Tyres'] },
  { re: /cerchi|cerchio|\brims?\b|wheels?|inserti|inserts?/i, cats: ['Wheels'] },
  { re: /pignon|pinions?/i, cats: ['Pinions'] },
  { re: /ingranagg|corona|crown|\bgears?\b|spur/i, cats: ['Gears', 'Gear'] },
  { re: /assal|\baxles?\b/i, cats: ['Axles', 'Axle'] },
  { re: /boccol|bushings?/i, cats: ['Bushings', 'Bushing'] },
  { re: /cuscinett|bearings?/i, cats: ['Bearings'] },
  { re: /distanzial|spacers?/i, cats: ['Spacers'] },
  { re: /telaio|chassis/i, cats: ['Chassis'] },
  // "SHARK 21,5K", "KING 25K" — two digits then K, so "917K" (a Porsche) is not a motor.
  { re: /motore|motors?|\bshark\b|\bking\b|\bboxer\b|\b\d{2}([.,]\d)?k\b|\brpm\b/i, cats: ['Motors'] },
  { re: /trecciol|\bbraids?\b/i, cats: ['Braid'] },
  { re: /\bguida\b|\bguides?\b|pick ?up/i, cats: ['Guides'] },
  { re: /\bcavi\b|cables?|\bwires?\b|spazzole|brushes/i, cats: ['Electrical'] },
  { re: /\bviti\b|dadi|screws?|\bnuts?\b/i, cats: ['Nuts & Screws', 'Screws'] },
  { re: /sospension|suspension|braccett|\bsprings?\b|molle/i, cats: ['Suspension'] },
  { re: /magnet/i, cats: ['Magnets'] },
  { re: /zavorr|piombi|weights?/i, cats: ['Weights'] },
  { re: /abitacol|cockpit|interior|pilota|driver/i, cats: ['Interiors', 'Interior Parts', 'Interior'] },
  { re: /finestrin|vetri|\bfari\b|lexan|clear|windows?|lights?\b/i, cats: ['Clear Parts'] },
  { re: /aletton|spoiler|\bwings?\b/i, cats: ['Wings'] },
  { re: /specchiett|mirrors?/i, cats: ['Body Parts'] },
  { re: /decal|adesiv|sticker/i, cats: ['Decals'] },
  { re: /olio|grasso|\boil\b|grease|lubri/i, cats: ['Oil & Lubricants', 'Lubricants', 'Grease'] },
  { re: /colla|glue/i, cats: ['Glues'] },
  { re: /attrezz|chiave|tools?|wrench|setup|dima/i, cats: ['Tools'] },
  { re: /carrozzeria|\bbody\b|bodies/i, cats: ['Body Parts', 'Bodies', 'Body'] },
]

const CAR_ROOTS = /^(slot cars|limited edition|reparto corse)$/i

export interface NsrMapResult {
  category: string
  supplierCategory: string
}

export function mapNsrCategory(hit: Pick<NsrHit, 'path' | 'name'>, ourTitle: string, liveCategories: string[]): NsrMapResult {
  const live = new Map(liveCategories.map((c) => [c.toLowerCase(), c]))
  const pick = (cats: string[] | null | undefined) => (cats || []).map((c) => live.get(c.toLowerCase())).find(Boolean) || ''
  const supplierCategory = hit.path.join(' › ')
  const titles = [hit.name, ourTitle].filter(Boolean)
  const byTitle = () => {
    for (const t of titles) for (const r of IT_TITLE) if (r.re.test(t)) return pick(r.cats)
    return ''
  }
  const done = (category: string) => ({ category, supplierCategory })

  // A complete car (SLOT CARS / Limited edition / Reparto Corse) — unless the title
  // says it is a kit or a part sold under the car's page.
  if (hit.path.length && CAR_ROOTS.test(hit.path[0])) {
    if (/white kit|body kit|kit bianco/i.test(titles.join(' '))) return done(pick(['Body Kits', 'White Kits', 'Body Kit', 'White Kit']))
    if (/\bchassis\b|telaio/i.test(titles.join(' '))) return done(pick(['Chassis']))
    return done(pick(['Livery Cars', 'Livery Car', 'Slotcar']))
  }

  // Leaf first, then up the tree.
  for (let i = hit.path.length - 1; i >= 0; i--) {
    const rule = IT_RULES.find((r) => r.re.test(hit.path[i]))
    if (!rule) continue
    if (rule.cats) {
      const c = pick(rule.cats)
      if (c) return done(c)
      continue
    }
    const t = byTitle()
    if (t) return done(t)
    const f = pick(rule.fallback)
    if (f) return done(f)
  }

  // No usable category on the site: the title, then the shared French/English rules.
  const t = byTitle()
  if (t) return done(t)
  const m = mapCategory({ supplierPath: ['', ...hit.path], description: hit.name || ourTitle, sku: '' }, liveCategories)
  return done(m.flag ? '' : m.category)
}
