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

/**
 * GET /api/slotit-parts?sku=CA15A&brand=Slot.it
 *
 * Slot.it matching parts for a product page.
 *  - A car SKU → the parts the Slot.it catalogue lists for that car, grouped.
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

export async function GET(req: NextRequest) {
  const sku = upper(req.nextUrl.searchParams.get('sku') || '')
  const brand = (req.nextUrl.searchParams.get('brand') || '').trim()
  const empty = { kind: 'none' as const, cars: [], groups: [], fits: [] }
  if (!sku) return NextResponse.json(empty)

  const isCar = isSlotItCar(sku, brand)
  const carRows = isCar ? carsForSku(CARS, sku) : []
  const fitRows = !isCar && isSlotItBrand(brand) ? carsUsingPart(CARS, sku) : []
  if (carRows.length === 0 && fitRows.length === 0) return NextResponse.json(empty)

  const admin = await hasAdminSession()

  try {
    if (carRows.length > 0) {
      // One merged parts list across the rows (CA04/05 style codes, or an
      // ambiguous livery that matched two rows) — a part listed twice shows once.
      const groups = PART_GROUPS.map((g) => ({
        key: g.key,
        label: g.label,
        skus: [...new Set(carRows.flatMap((c) => partGroupsFor(c).find((x) => x.key === g.key)?.skus || []))],
      })).filter((g) => g.skus.length > 0)

      const allSkus = [...new Set(groups.flatMap((g) => g.skus))]
      const [prodRes, merged] = await Promise.all([
        db.query(
          `SELECT id, sku, title, price, discount_pct, quantity, image_url, images, status
             FROM products
            WHERE UPPER(TRIM(sku)) = ANY($1) AND status != 'archived'`,
          [allSkus]
        ),
        getMergedItems({ skus: allSkus, limit: 1000 }),
      ])
      const bySku = new Map<string, ProductRow>()
      for (const p of prodRes.rows as ProductRow[]) {
        const k = upper(p.sku)
        // Prefer the active record when a SKU exists twice.
        if (!bySku.has(k) || p.status === 'active') bySku.set(k, p)
      }
      const cat = new Map(merged.map((m) => [m.sku, m]))

      const item = (code: string) => {
        const p = bySku.get(code)
        const m = cat.get(code)
        const visible = !!p && (admin || p.status === 'active')
        const qty = visible ? Math.max(0, Number(p!.quantity) || 0) : 0
        const base = {
          sku: code,
          title: (visible ? p!.title : '') || m?.description || '',
          productId: visible ? p!.id : null,
          price: visible ? sellingPrice({ price: Number(p!.price) || 0, discountPct: Number(p!.discount_pct) || 0 }) : 0,
          qty,
          imageUrl: (visible ? firstImage(p!) : '') || m?.imageUrl || '',
          inStock: qty > 0,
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
        cars: carRows.map((c) => ({ model: c.model, carCode: c.carCode, note: c.note || '', pages: c.cataloguePages })),
        groups: groups.map((g) => ({ key: g.key, label: g.label, items: g.skus.map(item) })),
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
