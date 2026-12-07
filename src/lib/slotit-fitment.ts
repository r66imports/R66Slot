import { blobRead } from '@/lib/blob-storage'
import { buildFitment, type FitCatalogueRow, type FitHow, type FitmentData, type FitType } from '@/lib/slotit-fitment-rules'

/**
 * Slot.it fitment: which Slot.it car TYPES each part fits, grouped by Class.
 *
 * The car type is the key (Nissan Skyline GT-R R32, Mazda 767B…), never the
 * livery: CA60A and CA60B are both the Mazda 767B. Every car type has parts and
 * every part lists the car types it fits — or "all Slot.it cars", or why it is
 * not fitted to a car (controllers, track, packaging).
 *
 * LIVE: built from the Slot.it rows of the Supplier Catalogue by the rules in
 * slotit-fitment-rules.ts, and rebuilt every 10 minutes — a Slot.it SKU added to
 * the catalogue shows against its cars without anyone running anything.
 *
 * Server-only — read through /api/slotit-parts.
 */

export type { FitHow } from '@/lib/slotit-fitment-rules'

export const FIT_HOW_LABEL: Record<FitHow, string> = {
  specific: 'Made for this car',
  'on the car': 'Fitted to this car (slot.it parts diagram)',
  fits: 'Fits this car',
  'tuning option': 'Tuning options & upgrades',
  'same size': 'Same-size wheels',
  'other compound': 'Same tyre, other compounds',
}
export const FIT_HOW_ORDER: FitHow[] = ['specific', 'on the car', 'fits', 'tuning option', 'same size', 'other compound']

export type FitAnswer =
  | { kind: 'car'; type: string; class: string; versions: string[]; groups: { how: FitHow; label: string; skus: string[] }[]; universal: string[] }
  | { kind: 'part'; byClass: { class: string; cars: { type: string; how: FitHow; source: string }[] }[]; sources: string[] }
  | { kind: 'all'; source: string }
  | { kind: 'none'; reason: string }
  | { kind: 'unknown' }

const norm = (s: string) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const isSlotIt = (brand?: string) => (brand || '').trim().toLowerCase().replace(/[\s.]/g, '') === 'slotit'

/** One built fitment with its lookups. */
export class Fitment {
  readonly classes: string[]
  readonly builtAt: string
  private readonly D: FitmentData
  private readonly partByNorm: Map<string, FitmentData['parts'][string] & { sku: string }>
  private readonly typeByKey: Map<string, FitType>
  private readonly typeByNum = new Map<number, FitType>()

  constructor(D: FitmentData) {
    this.D = D
    this.classes = D.classes
    this.builtAt = D.builtAt
    this.partByNorm = new Map(Object.entries(D.parts).map(([sku, p]) => [norm(sku), { sku, ...p }]))
    this.typeByKey = new Map(D.types.map((t) => [t.key, t]))
    for (const t of D.types) for (const n of t.nums) if (!this.typeByNum.has(n)) this.typeByNum.set(n, t)
  }

  /** The car type a car SKU belongs to (null for a part or an unknown car). */
  carTypeForSku(sku: string): FitType | null {
    const m = norm(sku).match(/^(?:SI)?CA(\d{1,3})(?![0-9])/)
    if (!m) return null
    // A white kit (CA60Z) is a complete car, just unpainted (user, 7 Dec 2026) — a
    // car of its type, not a part. A body kit (CS60…) has no mechanics and stays a part.
    return this.typeByNum.get(Number(m[1])) || null
  }

  /** For the grid filter: the type keys a SKU fits, 'ALL', or [] (not fitted / unknown). */
  fitsForSku(sku: string): string[] | 'ALL' {
    const car = this.carTypeForSku(sku)
    if (car) return [car.key]
    const p = this.partByNorm.get(norm(sku))
    if (!p) return []
    if (p.c?.length) return [...new Set(p.c.map((x) => x[0]))]
    return p.a ? 'ALL' : []
  }

  typesByClass(): { class: string; types: string[] }[] {
    return this.D.classes
      .map((c) => ({ class: c, types: this.D.types.filter((t) => t.class === c).map((t) => t.key) }))
      .filter((g) => g.types.length > 0)
  }

  fitmentFor(sku: string): FitAnswer {
    const car = this.carTypeForSku(sku)
    if (car) {
      const by = new Map<FitHow, string[]>()
      const universal: string[] = []
      for (const [s, p] of Object.entries(this.D.parts)) {
        const hit = p.c?.find((x) => x[0] === car.key)
        if (hit) {
          if (this.carTypeForSku(s)) continue // other liveries of the car are not parts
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
    const p = this.partByNorm.get(norm(sku))
    if (!p) return { kind: 'unknown' }
    if (p.c?.length) {
      const byClass = this.D.classes
        .map((c) => ({
          class: c,
          cars: p.c!.filter((x) => this.typeByKey.get(x[0])?.class === c).map(([type, how, source]) => ({ type, how, source }))
            .sort((a, b) => a.type.localeCompare(b.type)),
        }))
        .filter((g) => g.cars.length > 0)
      return { kind: 'part', byClass, sources: [...new Set(p.c.map((x) => x[2]))] }
    }
    if (p.a) return { kind: 'all', source: p.a }
    return { kind: 'none', reason: p.n || '' }
  }
}

/**
 * The current fitment, rebuilt from the Supplier Catalogue at most every 10
 * minutes. If the catalogue can't be read (or comes back with no Slot.it rows)
 * the last good build is kept.
 */
const TTL_MS = 10 * 60 * 1000
let current: { at: number; fit: Fitment } | null = null
let inflight: Promise<Fitment> | null = null

export async function getFitment(): Promise<Fitment> {
  if (current && Date.now() - current.at < TTL_MS) return current.fit
  if (!inflight) {
    inflight = (async () => {
      try {
        const rows = await blobRead<(FitCatalogueRow & { brand?: string })[]>('data/supplier-catalogue.json', [])
        const slotit = (Array.isArray(rows) ? rows : []).filter((r) => r && r.sku && isSlotIt(r.brand))
        if (slotit.length === 0 && current) return current.fit
        const fit = new Fitment(buildFitment(slotit))
        current = { at: Date.now(), fit }
        return fit
      } catch (err) {
        if (current) return current.fit
        throw err
      } finally {
        inflight = null
      }
    })()
  }
  return inflight
}
