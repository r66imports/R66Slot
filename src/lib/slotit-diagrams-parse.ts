/**
 * Parse a slot.it car page (WordPress post HTML) into its parts diagrams.
 *
 * Each slot.it car page has BODY SPARES and CHASSIS SPARES tabs: a photo of the
 * car with pins ("Ultimate Hotspot"), each pin popping up a photo of a part. The
 * pin's position is a percentage of the photo; the part codes are in the popup
 * photo's filename (PA44_chassis.jpg, MX16-PI09_chassis.jpg) or, on some pages,
 * the popup is just the code as text.
 *
 * Pure — no fetch, no DB — so `npm run test:slotit` can run it under node.
 * Codes are kept as raw hyphen-split tokens: "PA01-48-GI28-bz" may be PA01-48 +
 * GI28-BZ or PA01 + … and only our real SKUs can tell, so resolveCodes() does
 * that join at request time against Inventory + the supplier catalogue.
 */

export interface SlotItPin {
  top: number
  left: number
  /** slot.it URL of the popup photo; '' when the popup is text only. */
  sourceImage: string
  /** Popup label as shown — the filename stem or the text. */
  label: string
  /** Upper-cased hyphen tokens of the label, in order. */
  tokens: string[]
}

export interface SlotItDiagram {
  kind: 'body' | 'chassis' | 'other'
  sourceImage: string
  pins: SlotItPin[]
}

export interface SlotItCarPage {
  /** CA15D — upper-cased car + livery code. */
  code: string
  model: string
  subtitle: string
  sourceUrl: string
  albumPdf: string
  diagrams: SlotItDiagram[]
}

const decode = (s: string) =>
  s
    .replace(/&#0?39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#8211;/g, '–')
    .replace(/&#8221;|&#8243;/g, '"')
    .replace(/&amp;/g, '&')

const safeDecode = (s: string) => {
  try { return decodeURIComponent(s) } catch { return s }
}

const strip = (s: string) => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()

/** "PA01-48-W15808205P-PT1228C1_chassis-1.jpg" → "PA01-48-W15808205P-PT1228C1" */
export function labelFromFilename(url: string): string {
  let f = safeDecode((url.split('/').pop() || '').split('?')[0])
  f = f.replace(/\.(jpe?g|png|gif|webp)$/i, '')
  f = f.replace(/-e\d{6,}$/i, '') // WordPress edited-image suffix
  f = f.replace(/-\d+x\d+$/i, '') // resized copy
  f = f.replace(/-\d$/, '') // duplicate upload: CH110-1
  f = f.replace(/_ok$/i, '')
  f = f.replace(/[_-](body|chassis)(-\d)?$/i, '')
  f = f.replace(/-\d$/, '')
  return f
}

export function tokensFromLabel(label: string): string[] {
  return label
    .split(/[-\s/,+]+/)
    .map((t) => t.trim().toUpperCase())
    .filter(Boolean)
}

/** CA15D from "CA15d", "CA49C-NISSAN…", "CA34c_PORSCHE…". */
export function carCodeFrom(text: string): string {
  const m = text.match(/\bCA(\d{2,3})([a-z]{0,2})(?![a-z0-9])/i)
  return m ? `CA${m[1]}${m[2]}`.toUpperCase() : ''
}

export function parseSlotItCarPage(html: string, title: string, sourceUrl: string): SlotItCarPage | null {
  const body = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '')
  const containers = body.split(/<div class='ult_hotspot_container/).slice(1)
  if (containers.length === 0) return null

  const seen = new Set<string>()
  const diagrams: SlotItDiagram[] = []
  for (const chunk of containers) {
    const img = chunk.match(/class='ult_hotspot_image' src=['"]?([^'"\s>]+)/)
    if (!img) continue
    const sourceImage = img[1]
    // The page renders each tab twice (tabs + mobile accordion) — keep one.
    if (seen.has(sourceImage)) continue
    seen.add(sourceImage)

    const pins: SlotItPin[] = []
    // Pins with and without the pulse animation: "ult-hotspot-item ult-pulse " / "ult-hotspot-item ".
    const items = chunk.split(/<div class='ult-hotspot-item[ ']/).slice(1)
    for (const it of items) {
      const top = it.match(/top:\s*calc\(([\d.]+)%/)
      const left = it.match(/left:\s*calc\(([\d.]+)%/)
      const tip = it.match(/hotspot-tooltip-content'>([\s\S]*?)<\/span>/)
      if (!top || !left || !tip) continue
      const content = decode(tip[1])
      const src = content.match(/src=['"]([^'"]+)['"]/)
      const sourceImage2 = src ? src[1] : ''
      const label = sourceImage2 ? labelFromFilename(sourceImage2) : strip(content)
      if (!label) continue
      pins.push({
        top: Math.round(Number(top[1]) * 100) / 100,
        left: Math.round(Number(left[1]) * 100) / 100,
        sourceImage: sourceImage2,
        label,
        tokens: tokensFromLabel(label),
      })
    }
    const name = (sourceImage.split('/').pop() || '').toUpperCase()
    const kind: SlotItDiagram['kind'] = /BODY/.test(name) ? 'body' : /CHASSIS/.test(name) ? 'chassis' : 'other'
    diagrams.push({ kind, sourceImage, pins })
  }
  if (diagrams.length === 0) return null

  // Car code: the page's own CAxx line, else the diagram filename.
  const text = strip(body.slice(0, 4000))
  const code = carCodeFrom(text) || carCodeFrom(diagrams[0].sourceImage.split('/').pop() || '')
  if (!code) return null

  const titleParts = decode(title).split(/<br\s*\/?>/i).map((s) => strip(s)).filter(Boolean)
  // The download button stores its link URL-encoded (url:https%3A%2F%2F…|target…).
  const plain = decode(body).replace(/https?%3A%2F%2F[^|"'\s\]]+/gi, (m) => safeDecode(m))
  const pdf = plain.match(/https?:\/\/www\.slot\.it\/wp-content\/uploads\/[^"'|\s\]]+album[^"'|\s\]]*\.pdf/i)

  return {
    code,
    model: titleParts[0] || code,
    subtitle: titleParts.slice(1).join(' '),
    sourceUrl,
    albumPdf: pdf ? pdf[0] : '',
    diagrams,
  }
}

/**
 * Join a pin's tokens into real SKUs. Longest run of up to 3 tokens that is a
 * known SKU wins ("CS24T2-60-3D", "GA1524-PL"); a lone token that looks like a
 * part code is kept even when unknown, so a part we have never stocked still
 * shows; leftovers like "48" or "BZ" that join nothing are dropped.
 */
export function resolveCodes(tokens: string[], known: Set<string>): string[] {
  // Punctuation never separates two parts: pin CS02P2 is our CS02P/2, MX16M our
  // MX16-M (user, 9 Dec 2026). An exact match still wins.
  const byNorm = new Map<string, string>()
  for (const k of known) if (!byNorm.has(normCode(k))) byNorm.set(normCode(k), k)
  const find = (c: string) => (known.has(c) ? c : byNorm.get(normCode(c)) || '')
  const out: string[] = []
  let i = 0
  while (i < tokens.length) {
    let hit = ''
    let span = 0
    for (let n = Math.min(3, tokens.length - i); n >= 1; n--) {
      const cand = find(tokens.slice(i, i + n).join('-'))
      if (cand) { hit = cand; span = n; break }
    }
    if (hit) { out.push(hit); i += span; continue }
    if (isCodeToken(tokens[i]) && !/^CA\d/.test(tokens[i])) {
      // Unknown code: slot.it suffixes stay on it — PA01-51 (axle length),
      // GI28-BZ (bronze crown), CS03T-60D (chassis hardness), CS24T2-60-3D.
      let code = tokens[i]
      let j = i + 1
      while (j < tokens.length && isSuffixToken(tokens[j])) code += `-${tokens[j++]}`
      out.push(bodyKitRevision(code, known) || code)
      i = j
      continue
    }
    i++
  }
  return [...new Set(out)]
}

/**
 * slot.it's diagrams name a body kit CSnnB; Slotcar Supply sells some only as a
 * numbered revision — CS28B → CS28B1 (user, 8 Dec 2026). When the plain code is
 * not one we know but its revision is, the pin shows the revision.
 */
const BODY_KIT = /^CS\d+[A-Z]?B$/
const BODY_KIT_REVS = ['1', '2', '3']
function bodyKitRevision(code: string, known: Set<string>): string {
  if (!BODY_KIT.test(code) || known.has(code)) return ''
  return BODY_KIT_REVS.map((r) => code + r).find((c) => known.has(c)) || ''
}

/** A code with its punctuation removed — CS02P/2, CS02P-2 and CS02P2 are one part. */
export const normCode = (s: string) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')

const isCodeToken = (t: string) => /^[A-Z]{1,4}\d+[A-Z0-9]*$/.test(t)
const isSuffixToken = (t: string) => !isCodeToken(t) && /^(\d{1,3}[A-Z]?|[A-Z]{1,2}|\d[A-Z])$/.test(t)

/** Every SKU a set of tokens could resolve to — what to look up before resolveCodes. */
export function candidateSkus(tokens: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    for (let n = 1; n <= 3 && i + n <= tokens.length; n++) out.push(tokens.slice(i, i + n).join('-'))
    if (BODY_KIT.test(tokens[i])) out.push(...BODY_KIT_REVS.map((r) => tokens[i] + r))
  }
  return out
}

/** What the importer stores per car: the parsed page with photos moved to our storage. */
export interface StoredSlotItCar extends Omit<SlotItCarPage, 'diagrams'> {
  importedAt: string
  /** The album PDF's spec card (src/lib/slotit-album-specs.ts); null = no card read. */
  specs?: import('@/lib/slotit-album-specs').SlotItSpecs | null
  /** When the album was last read, so a backfill skips cars already done. */
  specsReadAt?: string
  diagrams: (Omit<SlotItDiagram, 'pins'> & {
    /** Our copy (/api/media/slotit/…); sourceImage stays for reference. */
    image: string
    pins: (SlotItPin & { image: string })[]
  })[]
}

export const SLOTIT_DIAGRAM_KEYS = {
  index: 'data/slotit-diagrams/index.json',
  images: 'data/slotit-diagrams/images.json',
  car: (code: string) => `data/slotit-diagrams/car/${code.toUpperCase()}.json`,
}

export interface SlotItDiagramIndex {
  updatedAt: string
  cars: Record<string, { model: string; subtitle: string; sourceUrl: string; pins: number }>
}
