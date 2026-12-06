import data from '@/lib/slotit-fitment.json'

/**
 * Slot.it fitment: which Slot.it car TYPES each part fits, grouped by Class.
 *
 * The car type is the key (Nissan Skyline GT-R R32, Mazda 767B…), never the
 * livery: CA60A and CA60B are both the Mazda 767B. Every car type has parts and
 * every part lists the car types it fits — or "all Slot.it cars", or why it is
 * not fitted to a car (controllers, track, packaging).
 *
 * Built by scripts/slotit-fitment/build-fitment.js from the Slot.it Spare Parts
 * catalogue 2024 (all 129 pages — the source the user gave) plus slot.it's own
 * car-page parts diagrams. Every link carries its source; nothing is guessed.
 * Rebuild the JSON with that script; never hand-edit a link here.
 *
 * Server-only (the JSON is ~0.5 MB) — read through /api/slotit-fitment.
 */

export type FitHow = 'specific' | 'on the car' | 'fits' | 'tuning option' | 'same size' | 'other compound'

interface FitType { key: string; class: string; nums: number[]; versions: string[] }
interface FitPart { c?: [string, FitHow, string][]; a?: string; n?: string }
const D = data as unknown as { source: string; builtAt: string; classes: string[]; types: FitType[]; parts: Record<string, FitPart> }

export const FIT_CLASSES = D.classes
export const FIT_SOURCE = D.source
export const FIT_HOW_LABEL: Record<FitHow, string> = {
  specific: 'Made for this car',
  'on the car': 'Fitted to this car (slot.it parts diagram)',
  fits: 'Fits this car',
  'tuning option': 'Tuning options & upgrades',
  'same size': 'Same-size wheels',
  'other compound': 'Same tyre, other compounds',
}
export const FIT_HOW_ORDER: FitHow[] = ['specific', 'on the car', 'fits', 'tuning option', 'same size', 'other compound']

const norm = (s: string) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const partByNorm = new Map(Object.entries(D.parts).map(([sku, p]) => [norm(sku), { sku, ...p }]))
const typeByKey = new Map(D.types.map((t) => [t.key, t]))
const typeByNum = new Map<number, FitType>()
for (const t of D.types) for (const n of t.nums) if (!typeByNum.has(n)) typeByNum.set(n, t)

/** CA60B, SICA60B-EDD, CA49C-EDD → the car number. */
function carNum(sku: string): number | null {
  const m = norm(sku).match(/^(?:SI)?CA(\d{1,3})(?![0-9])/)
  return m ? Number(m[1]) : null
}

/** The car type a car SKU belongs to (null for a part or an unknown car). */
export function carTypeForSku(sku: string): FitType | null {
  const n = carNum(sku)
  if (n == null) return null
  // A white kit (CA60Z) is a part of car 60, not a car.
  if (/^(?:SI)?CA\d{1,3}Z/.test(norm(sku))) return null
  return typeByNum.get(n) || null
}

/** For the grid filter: the type keys a SKU fits, 'ALL', or [] (not fitted / unknown). */
export function fitsForSku(sku: string): string[] | 'ALL' {
  const car = carTypeForSku(sku)
  if (car) return [car.key]
  const p = partByNorm.get(norm(sku))
  if (!p) return []
  if (p.c?.length) return [...new Set(p.c.map((x) => x[0]))]
  return p.a ? 'ALL' : []
}

export function fitTypesByClass(): { class: string; types: string[] }[] {
  return D.classes
    .map((c) => ({ class: c, types: D.types.filter((t) => t.class === c).map((t) => t.key) }))
    .filter((g) => g.types.length > 0)
}

export type FitAnswer =
  | { kind: 'car'; type: string; class: string; versions: string[]; groups: { how: FitHow; label: string; skus: string[] }[]; universal: string[] }
  | { kind: 'part'; byClass: { class: string; cars: { type: string; how: FitHow; source: string }[] }[]; sources: string[] }
  | { kind: 'all'; source: string }
  | { kind: 'none'; reason: string }
  | { kind: 'unknown' }

export function fitmentFor(sku: string): FitAnswer {
  const car = carTypeForSku(sku)
  if (car) {
    const by = new Map<FitHow, string[]>()
    const universal: string[] = []
    for (const [s, p] of Object.entries(D.parts)) {
      const hit = p.c?.find((x) => x[0] === car.key)
      if (hit) {
        if (carTypeForSku(s)) continue // other liveries of the car are not parts
        by.set(hit[1], [...(by.get(hit[1]) || []), s])
      } else if (!p.c?.length && p.a) universal.push(s)
    }
    return {
      kind: 'car',
      type: car.key,
      class: car.class,
      versions: car.versions,
      groups: FIT_HOW_ORDER.filter((h) => by.has(h)).map((h) => ({ how: h, label: FIT_HOW_LABEL[h], skus: by.get(h)! })),
      universal,
    }
  }
  const p = partByNorm.get(norm(sku))
  if (!p) return { kind: 'unknown' }
  if (p.c?.length) {
    const byClass = D.classes
      .map((c) => ({
        class: c,
        cars: p.c!.filter((x) => typeByKey.get(x[0])?.class === c).map(([type, how, source]) => ({ type, how, source }))
          .sort((a, b) => a.type.localeCompare(b.type)),
      }))
      .filter((g) => g.cars.length > 0)
    return { kind: 'part', byClass, sources: [...new Set(p.c.map((x) => x[2]))] }
  }
  if (p.a) return { kind: 'all', source: p.a }
  return { kind: 'none', reason: p.n || '' }
}
