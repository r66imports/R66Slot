/**
 * Slot.it matching parts — which spares fit which Slot.it car.
 *
 * The map (slotit-car-parts.json) is read straight off the Slot.it Spare Parts
 * catalogue: the "Cars spare parts" tables (pp 66-69) give each car its chassis,
 * spare parts, transparent parts, cockpits, white kit and body kit; the wheel
 * insert pages (pp 54-58) name the car each insert is for. Nothing in it is
 * inferred — a blank cell in the catalogue is an empty list here.
 *
 * Pure functions only (no DB, no JSON import) so `npm run test:slotit` can run
 * them under plain node. The data is passed in.
 */

// Labels are the site's own Item Categories (user, 7 Dec 2026) — the category these
// parts are filed under in the Supplier Catalogue. Never invent a label here.
export const PART_GROUPS = [
  { key: 'chassis', label: 'Chassis' },
  { key: 'spareParts', label: 'Body Parts' },
  { key: 'bodyKit', label: 'Body Kits' },
  { key: 'transparent', label: 'Body Parts' },
  { key: 'cockpitPolycarbonate', label: 'Body Parts' },
  { key: 'cockpitPlastic', label: 'Body Parts' },
  { key: 'wheelInserts', label: 'Wheels' },
  { key: 'whiteKit', label: 'White Kits' },
] as const

export type PartGroupKey = (typeof PART_GROUPS)[number]['key']

export interface SlotItCarRow {
  model: string
  /** As printed in the catalogue — CA15, CA04/05, CA49a-b, CA49d. */
  carCode: string
  match: { nums: number[]; variantFrom?: string; variantTo?: string }
  parts: Record<PartGroupKey, string[]>
  cataloguePages: string
  note?: string
}

const upper = (s: string) => (s || '').trim().toUpperCase()

/**
 * The Slot.it car number in a product SKU: CA15A, SICA15A, CA60B-EDD,
 * SICA14F-EDD, CA49C-EDD. Optional "SI" prefix, then CA + digits + an optional
 * livery letter. Anything else (a part, another brand's code) → null.
 */
export function parseCarSku(sku: string): { num: number; variant: string } | null {
  const m = upper(sku).match(/^(?:SI)?CA(\d{1,3})([A-Z]?)(?![0-9])/)
  if (!m) return null
  return { num: Number(m[1]), variant: m[2].toLowerCase() }
}

/** A car SKU only counts on a Slot.it product — CA12 means nothing for other brands. */
export function isSlotItCar(sku: string, brand: string): boolean {
  if (!parseCarSku(sku)) return false
  const b = (brand || '').trim().toLowerCase().replace(/[\s.]/g, '')
  return b === 'slotit' || upper(sku).startsWith('SICA')
}

/**
 * The catalogue rows for a car SKU. Where the catalogue splits one car number by
 * livery (CA49a-b vs CA49d and later) the livery letter picks the row; a letter
 * that falls between the ranges, or no letter at all, returns every row for that
 * number so nothing is hidden on a guess.
 */
export function carsForSku(cars: SlotItCarRow[], sku: string): SlotItCarRow[] {
  const parsed = parseCarSku(sku)
  if (!parsed) return []
  const sameNum = cars.filter((c) => c.match.nums.includes(parsed.num))
  if (!parsed.variant) return sameNum
  const exact = sameNum.filter((c) => {
    const { variantFrom, variantTo } = c.match
    if (!variantFrom && !variantTo) return true
    if (variantFrom && parsed.variant < variantFrom) return false
    if (variantTo && parsed.variant > variantTo) return false
    return true
  })
  return exact.length > 0 ? exact : sameNum
}

/** Every catalogue car a part code is listed for — "fits these cars" on a part page. */
export function carsUsingPart(cars: SlotItCarRow[], sku: string): { car: SlotItCarRow; group: PartGroupKey }[] {
  const code = upper(sku)
  if (!code) return []
  const out: { car: SlotItCarRow; group: PartGroupKey }[] = []
  for (const car of cars) {
    for (const g of PART_GROUPS) {
      if (car.parts[g.key].some((p) => upper(p) === code)) {
        out.push({ car, group: g.key })
        break
      }
    }
  }
  return out
}

/** One car's parts as ordered groups of upper-cased SKUs (empty groups dropped). */
export function partGroupsFor(car: SlotItCarRow): { key: PartGroupKey; label: string; skus: string[] }[] {
  return PART_GROUPS.map((g) => ({
    key: g.key,
    label: g.label,
    skus: [...new Set(car.parts[g.key].map(upper).filter(Boolean))],
  })).filter((g) => g.skus.length > 0)
}
