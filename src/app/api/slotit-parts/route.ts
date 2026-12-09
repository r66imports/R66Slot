import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { hasAdminSession } from '@/lib/product-privacy'
import { getMergedItems } from '@/lib/supplier-catalogue'
import { sellingPrice } from '@/lib/retail-discount'
import mapData from '@/lib/slotit-car-parts.json'
import {
  carsForSku, carsUsingPart, isSlotItCar, parseCarSku, partGroupsFor, PART_GROUPS,
  type SlotItCarRow,
} from '@/lib/slotit-parts-match'
import { blobRead } from '@/lib/blob-storage'
import { getFitment, type FitAnswer, type FitHow, type Fitment } from '@/lib/slotit-fitment'
import { clientQuoteZAR } from '@/lib/preorder-pricing'
import {
  candidateSkus, normCode, resolveCodes, SLOTIT_DIAGRAM_KEYS,
  type SlotItDiagramIndex, type StoredSlotItCar,
} from '@/lib/slotit-diagrams-parse'

/**
 * GET /api/slotit-parts?sku=CA15A&brand=Slot.it
 *
 * Slot.it matching parts for a product page.
 *  - A car SKU → the parts the Slot.it catalogue lists for that car, grouped,
 *    plus slot.it's BODY / CHASSIS parts diagrams (pins resolved to our SKUs).
 *  - A part SKU → the catalogue cars it fits, with any of those cars we sell.
 *
 * Public (outside /api/admin, so no middleware gate). Anonymous callers get only
 * what the storefront already shows: title, selling price, qty, photo, and a link
 * when the product is active. Never wholesale, never compareAtPrice (Average Cost
 * on Slot), never the estimate. A signed-in admin also gets status, catalogue
 * presence and the estimated retail, for the Product Edit panel.
 */
export const dynamic = 'force-dynamic'

const CARS = (mapData as { cars: SlotItCarRow[] }).cars
const upper = (s: string) => (s || '').trim().toUpperCase()
const isSlotItBrand = (brand: string) => (brand || '').trim().toLowerCase().replace(/[\s.]/g, '') === 'slotit'

interface ProductRow {
  id: string
  sku: string
  title: string
  price: string | number | null
  discount_pct: string | number | null
  quantity: number | null
  image_url: string | null
  images: string[] | null
  status: string | null
}

function firstImage(p: ProductRow): string {
  return (p.image_url || (Array.isArray(p.images) ? p.images.find(Boolean) : '') || '').trim()
}

/**
 * The slot.it parts diagram for a car SKU (imported by
 * /api/admin/slotit-diagrams/import). Exact livery first — CA15A → CA15A. When
 * slot.it has no page for that livery, another livery of the same car is shown
 * and flagged, since the chassis is shared but body parts can differ.
 */
async function loadDiagram(sku: string): Promise<{ car: StoredSlotItCar; otherLivery: boolean } | null> {
  const parsed = parseCarSku(sku)
  if (!parsed) return null
  const index = await blobRead<SlotItDiagramIndex>(SLOTIT_DIAGRAM_KEYS.index, { updatedAt: '', cars: {} })
  // Index keys are zero-padded (CA02H) — compare number + livery, never the raw string.
  const exact = Object.keys(index.cars).find((c) => {
    const m = c.toUpperCase().match(/^CA(\d+)([A-Z]?)$/)
    return m && Number(m[1]) === parsed.num && m[2] === parsed.variant.toUpperCase()
  }) ?? ''
  const sameCar = Object.keys(index.cars)
    .filter((c) => {
      const m = c.match(/^CA(\d+)/)
      return m && Number(m[1]) === parsed.num
    })
    .sort((a, b) => (index.cars[b].pins - index.cars[a].pins) || a.localeCompare(b))
  const code = index.cars[exact] ? exact : sameCar[0]
  if (!code) return null
  const car = await blobRead<StoredSlotItCar | null>(SLOTIT_DIAGRAM_KEYS.car(code), null)
  return car ? { car, otherLivery: code !== exact } : null
}

/** Every Slot.it catalogue SKU keyed by its punctuation-free form. */
async function slotItSkusByNorm(): Promise<Map<string, string>> {
  const rows = await blobRead<{ sku?: string; brand?: string }[]>('data/supplier-catalogue.json', [])
  const out = new Map<string, string>()
  for (const r of Array.isArray(rows) ? rows : []) {
    const s = upper(r?.sku || '')
    if (s && isSlotItBrand(r.brand || '') && !out.has(normCode(s))) out.set(normCode(s), s)
  }
  return out
}

/** Catalogue category per Slot.it car SKU (Livery Cars / White Kits), filled by liveriesOfType. */
const liveryCategory = new Map<string, string>()

/**
 * Every car SKU of one car type we can supply: Slot.it rows in the Supplier
 * Catalogue plus active Slot.it cars in Inventory. Liveries first, white kits
 * last, each in SKU order.
 */
async function liveriesOfType(fitment: Fitment, type: string): Promise<string[]> {
  const [rows, prods] = await Promise.all([
    blobRead<{ sku?: string; brand?: string; category?: string; active?: boolean }[]>('data/supplier-catalogue.json', []),
    db.query(
      `SELECT sku FROM products
        WHERE status = 'active'
          AND (LOWER(REPLACE(REPLACE(TRIM(brand), '.', ''), ' ', '')) = 'slotit' OR UPPER(TRIM(sku)) LIKE 'SICA%')
          AND UPPER(TRIM(sku)) ~ '^(SI)?CA[0-9]'`
    ).catch(() => ({ rows: [] as { sku: string }[] })),
  ])
  const out = new Set<string>()
  for (const r of Array.isArray(rows) ? rows : []) {
    const s = upper(r?.sku || '')
    if (!s || r.active === false || !isSlotItBrand(r.brand || '')) continue
    if (fitment.carTypeForSku(s)?.key !== type) continue
    out.add(s)
    if (r.category) liveryCategory.set(s, r.category.trim())
  }
  for (const p of prods.rows as { sku: string }[]) {
    const s = upper(p.sku)
    if (fitment.carTypeForSku(s)?.key === type) out.add(s)
  }
  const kit = (s: string) => (/Z$/.test(s) || /white/i.test(liveryCategory.get(s) || '') ? 1 : 0)
  return [...out].sort((a, b) => kit(a) - kit(b) || a.localeCompare(b, undefined, { numeric: true }))
}

/**
 * Storefront answers are cached per SKU for 5 minutes in this server's memory:
 * the lookup loads the whole supplier catalogue, and the answer barely changes
 * minute to minute. Stock/price in the section can therefore lag up to 5 min —
 * the product's own Add to Cart reads stock directly and is unaffected. Admin
 * calls are never cached or served from cache, so Product Edit is always live.
 */
const CACHE_TTL_MS = 5 * 60 * 1000
const CACHE_MAX = 500
const cache = new Map<string, { at: number; body: unknown }>()

export async function GET(req: NextRequest) {
  const key = `${upper(req.nextUrl.searchParams.get('sku') || '')}|${(req.nextUrl.searchParams.get('brand') || '').trim().toLowerCase()}`
  const admin = await hasAdminSession()
  if (!admin) {
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      return NextResponse.json(hit.body, { headers: { 'X-Slotit-Cache': 'hit' } })
    }
  }
  const res = await build(req, admin)
  if (!admin && res.status === 200) {
    const body = await res.clone().json()
    cache.delete(key)
    cache.set(key, { at: Date.now(), body })
    // Map keeps insertion order — drop the oldest past the cap.
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string)
  }
  return res
}

async function build(req: NextRequest, admin: boolean) {
  const sku = upper(req.nextUrl.searchParams.get('sku') || '')
  const brand = (req.nextUrl.searchParams.get('brand') || '').trim()
  const empty = { kind: 'none' as const, cars: [], groups: [], fits: [] }
  if (!sku) return NextResponse.json(empty)

  const isCar = isSlotItCar(sku, brand)
  const carRows = isCar ? carsForSku(CARS, sku) : []
  const fitRows = !isCar && isSlotItBrand(brand) ? carsUsingPart(CARS, sku) : []
  // Car type <-> parts by Class, built live from the Supplier Catalogue (src/lib/slotit-fitment.ts).
  // Slot.it only — a CA/CH code means nothing on another brand.
  const fitment: Fitment | null = isSlotItBrand(brand) || sku.startsWith('SICA')
    ? await getFitment().catch(() => null)
    : null
  const fit: FitAnswer = fitment ? fitment.fitmentFor(sku) : { kind: 'unknown' }

  try {
    const found = isCar ? await loadDiagram(sku) : null
    if (carRows.length === 0 && !found && fitRows.length === 0 && fit.kind === 'unknown') return NextResponse.json(empty)

    if (carRows.length > 0 || found || fit.kind === 'car') {
      // One merged parts list across the rows (CA04/05 style codes, or an
      // ambiguous livery that matched two rows) — a part listed twice shows once.
      const groups: { key: string; label: string; skus: string[] }[] = PART_GROUPS.map((g) => ({
        key: g.key as string,
        label: g.label as string,
        skus: [...new Set(carRows.flatMap((c) => partGroupsFor(c).find((x) => x.key === g.key)?.skus || []))],
      })).filter((g) => g.skus.length > 0)

      // Diagram pin codes are hyphen tokens; look up every join they could make.
      const pinTokens = found ? found.car.diagrams.flatMap((d) => d.pins.map((p) => p.tokens)) : []
      const fitSkus = fit.kind === 'car' ? [...fit.groups.flatMap((g) => g.skus), ...fit.universal] : []
      // Every livery of this car type we can supply — the Supplier Catalogue's Slot.it
      // cars (Livery Cars + White Kits from Slotcar Supply) and any in Inventory.
      const liverySkus = fit.kind === 'car' && fitment ? await liveriesOfType(fitment, fit.type) : []
      // A pin spelt without the catalogue's punctuation (CS02P2 → CS02P/2) is looked up by its catalogue code too.
      const pinCands = pinTokens.flatMap(candidateSkus)
      const byNorm = pinCands.length ? await slotItSkusByNorm() : new Map<string, string>()
      const pinAlso = pinCands.map((c) => byNorm.get(normCode(c))).filter((c): c is string => !!c)
      const lookup = [...new Set([...groups.flatMap((g) => g.skus), ...pinCands, ...pinAlso, ...fitSkus, ...liverySkus])]
      const [prodRes, merged] = await Promise.all([
        db.query(
          `SELECT id, sku, title, price, discount_pct, quantity, image_url, images, status
             FROM products
            WHERE UPPER(TRIM(sku)) = ANY($1) AND status != 'archived'`,
          [lookup]
        ),
        getMergedItems({ skus: lookup, limit: 1000 }),
      ])
      const bySku = new Map<string, ProductRow>()
      for (const p of prodRes.rows as ProductRow[]) {
        const k = upper(p.sku)
        // Prefer the active record when a SKU exists twice.
        if (!bySku.has(k) || p.status === 'active') bySku.set(k, p)
      }
      const cat = new Map(merged.map((m) => [m.sku, m]))
      const known = new Set([...bySku.keys(), ...cat.keys()])

      const diagrams = found
        ? found.car.diagrams.map((d) => ({
            kind: d.kind,
            image: d.image,
            pins: d.pins.map((p) => ({
              top: p.top,
              left: p.left,
              image: p.image,
              label: p.label,
              skus: resolveCodes(p.tokens, known),
            })),
          }))
        : []

      // Parts on the diagram that the catalogue table does not list get their own group.
      const listed = new Set(groups.flatMap((g) => g.skus))
      const extra = [...new Set(diagrams.flatMap((d) => d.pins.flatMap((p) => p.skus)))].filter((s) => !listed.has(s))
      if (extra.length > 0) {
        groups.push({ key: 'diagram', label: carRows.length ? 'Also on the slot.it diagram' : 'Parts on the slot.it diagram', skus: extra })
      }

      // Everything else the full catalogue says fits this car type (Rule: every car
      // has parts). A part already listed above is not repeated.
      if (fit.kind === 'car') {
        const shown = new Set(groups.flatMap((g) => g.skus))
        const FIT_GROUPS: { hows: FitHow[]; key: string; label: string }[] = [
          { hows: ['specific', 'on the car'], key: 'fit-more', label: 'More parts for this car' },
          { hows: ['fits'], key: 'fit-fits', label: 'Fits this car' },
          { hows: ['tuning option'], key: 'fit-tuning', label: 'Tuning options & upgrades' },
          { hows: ['same size'], key: 'fit-wheels', label: 'Same-size wheels' },
          { hows: ['other compound'], key: 'fit-tyres', label: 'Same tyre, other compounds' },
        ]
        for (const fg of FIT_GROUPS) {
          const skus = fit.groups.filter((g) => fg.hows.includes(g.how)).flatMap((g) => g.skus).filter((s) => !shown.has(s))
          if (skus.length) { groups.push({ key: fg.key, label: fg.label, skus }); skus.forEach((s) => shown.add(s)) }
        }
        const all = fit.universal.filter((s) => !shown.has(s))
        if (all.length) groups.push({ key: 'fit-all', label: 'Fits every Slot.it car — screws, braid, magnets, tools…', skus: all })
      }

      const item = (code: string) => {
        const p = bySku.get(code)
        const m = cat.get(code)
        const visible = !!p && (admin || p.status === 'active')
        const qty = visible ? Math.max(0, Number(p!.quantity) || 0) : 0
        // Catalogue-only: the one Rand price a client is quoted (what the
        // /slot-it-test item page already shows) — never wholesale or MSRP.
        const quote = !visible && m && m.priceSource !== 'unpriced'
          ? clientQuoteZAR({ qtyAvailable: m.qtyAvailable, retailZAR: m.retailZAR, estRetailZAR: m.estRetailZAR })
          : { amount: 0, basis: 'estimate' as const }
        const base = {
          sku: code,
          title: (visible ? p!.title : '') || m?.description || '',
          productId: visible ? p!.id : null,
          price: visible ? sellingPrice({ price: Number(p!.price) || 0, discountPct: Number(p!.discount_pct) || 0 }) : 0,
          qty,
          imageUrl: (visible ? firstImage(p!) : '') || m?.imageUrl || '',
          inStock: qty > 0,
          /** In the Supplier Catalogue, so it can go on a Supplier Pre Order. */
          orderable: !visible && !!m,
          quote: Math.round(quote.amount * 100) / 100,
          quoteBasis: quote.basis,
        }
        if (!admin) return base
        return {
          ...base,
          status: p?.status || null,
          // Inventory-only rows carry a "p:" id; anything else came from a catalogue row.
          inCatalogue: !!m && !m.id.startsWith('p:'),
          estRetailZAR: m?.estRetailZAR || 0,
        }
      }

      return NextResponse.json({
        kind: 'car',
        carType: fit.kind === 'car' ? { type: fit.type, class: fit.class } : null,
        cars: carRows.map((c) => ({ model: c.model, carCode: c.carCode, note: c.note || '', pages: c.cataloguePages })),
        groups: groups.map((g) => ({ key: g.key, label: g.label, items: g.skus.map(item) })),
        liveries: liverySkus.map(item).map((it, i) => ({ ...it, category: liveryCategory.get(liverySkus[i]) || '' })),
        diagram: found
          ? {
              code: found.car.code,
              model: found.car.model,
              subtitle: found.car.subtitle,
              sourceUrl: found.car.sourceUrl,
              albumPdf: found.car.albumPdf,
              otherLivery: found.otherLivery,
              specs: found.car.specs || null,
              diagrams,
            }
          : null,
        fits: [],
      })
    }

    // A part: which catalogue cars it fits, and which of those cars we sell.
    const nums = [...new Set(fitRows.flatMap((f) => f.car.match.nums))]
    const carProducts = await db.query(
      `SELECT id, sku, title, price, discount_pct, quantity, image_url, images, status
         FROM products
        WHERE status != 'archived'
          AND (LOWER(REPLACE(REPLACE(TRIM(brand), '.', ''), ' ', '')) = 'slotit' OR UPPER(TRIM(sku)) LIKE 'SICA%')
          AND UPPER(TRIM(sku)) ~ '^(SI)?CA[0-9]'`
    )
    const productsByRow = new Map<SlotItCarRow, { id: string; sku: string; title: string; qty: number; imageUrl: string }[]>()
    for (const p of carProducts.rows as ProductRow[]) {
      if (!admin && p.status !== 'active') continue
      const parsed = parseCarSku(p.sku)
      if (!parsed || !nums.includes(parsed.num)) continue
      for (const row of carsForSku(fitRows.map((f) => f.car), p.sku)) {
        const list = productsByRow.get(row) || []
        list.push({
          id: p.id,
          sku: p.sku,
          title: p.title,
          qty: Math.max(0, Number(p.quantity) || 0),
          imageUrl: firstImage(p),
        })
        productsByRow.set(row, list)
      }
    }

    return NextResponse.json({
      kind: 'part',
      cars: [],
      groups: [],
      // Every Slot.it car TYPE it fits, by Class (full 2024 catalogue + slot.it diagrams).
      fitClasses: fit.kind === 'part' ? fit.byClass : [],
      fitSources: fit.kind === 'part' ? fit.sources : [],
      fitAll: fit.kind === 'all' ? fit.source : null,
      notCarPart: fit.kind === 'none' ? fit.reason : null,
      fits: fitRows.map((f) => ({
        model: f.car.model,
        carCode: f.car.carCode,
        as: PART_GROUPS.find((g) => g.key === f.group)?.label || '',
        products: (productsByRow.get(f.car) || []).sort((a, b) => b.qty - a.qty || a.sku.localeCompare(b.sku)),
      })),
    })
  } catch (err: any) {
    console.error('[slotit-parts]', err)
    return NextResponse.json({ ...empty, error: 'Could not load matching parts' }, { status: 500 })
  }
}
