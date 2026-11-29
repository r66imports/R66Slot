import { NextResponse } from 'next/server'
import { hasAdminSession, stripPrivateFields, stripPrivateColumns } from '@/lib/product-privacy'
import { db } from '@/lib/db'
import { blobRead } from '@/lib/blob-storage'
import { estimateFor, loadEstimateContext } from '@/lib/preorder-estimate'
import { logStockChange } from '@/lib/stock-log'
import { normalizeSku } from '@/lib/line-sku'
import { normalizeNsrSku } from '@/lib/nsr-sku'

export interface Product {
  id: string
  title: string
  description: string
  price: number
  compareAtPrice: number | null
  costPerItem: number | null
  preOrderPrice: number | null
  /**
   * Estimate Retail Price from Worksheet — written only by a Worksheet import
   * and frozen at the exchange rate on that sheet, so unlike the pre-order
   * estimate it never floats.
   */
  worksheetEstRetail?: number | null
  worksheetExRate?: number | null
  worksheetCurrency?: string | null
  worksheetPricedAt?: string | null
  auctionReservePrice?: number | null
  /** Retail discount % — display-only on the Specials slider; price stays full retail. */
  discountPct?: number | null
  sku: string
  barcode: string
  brand: string
  productType: string
  carClass: string
  carType: string
  partType: string
  scale: string
  supplier: string
  collections: string[]
  tags: string[]
  quantity: number
  trackQuantity: boolean
  weight: number | null
  weightUnit: string
  boxSize: string
  dimensions: { length: number | null; width: number | null; height: number | null }
  eta: string
  status: 'draft' | 'active' | 'archived'
  imageUrl: string
  images: string[]
  pageId: string
  pageIds: string[]
  pageUrl: string
  carBrands: string[]
  sidewaysBrands: string[]
  revoParts: string[]
  sidewaysParts: string[]
  sidewaysCarTypes: string[]
  sidewaysCarClasses: string[]
  customOrgs: Record<string, { brands: string[]; carClasses: string[]; parts: string[]; carTypes: string[] }>
  isPreOrder: boolean
  seo: { metaTitle: string; metaDescription: string; metaKeywords: string; ogImage?: string }
  sageItemCode: string | null
  sageLastSynced: string | null
  unit: string
  units: string[]
  categoryBrands: string[]
  itemCategories: string[]
  salesAccount: string[]
  purchaseAccount: string[]
  categoryIds: string[]
  createdAt: string
  updatedAt: string
}

function rowToProduct(row: any): Product {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    price: parseFloat(row.price),
    compareAtPrice: row.compare_at_price ? parseFloat(row.compare_at_price) : null,
    costPerItem: row.cost_per_item ? parseFloat(row.cost_per_item) : null,
    preOrderPrice: row.pre_order_price ? parseFloat(row.pre_order_price) : null,
    worksheetEstRetail: row.worksheet_est_retail ? parseFloat(row.worksheet_est_retail) : null,
    worksheetExRate: row.worksheet_ex_rate ? parseFloat(row.worksheet_ex_rate) : null,
    worksheetCurrency: row.worksheet_currency || null,
    worksheetPricedAt: row.worksheet_priced_at || null,
    discountPct: row.discount_pct ? parseFloat(row.discount_pct) : null,
    sku: row.sku,
    barcode: row.barcode,
    brand: row.brand,
    productType: row.product_type,
    carClass: row.car_class,
    carType: row.car_type,
    partType: row.part_type,
    scale: row.scale,
    supplier: row.supplier,
    collections: row.collections || [],
    tags: row.tags || [],
    quantity: row.quantity,
    trackQuantity: row.track_quantity,
    weight: row.weight ? parseFloat(row.weight) : null,
    weightUnit: row.weight_unit,
    boxSize: row.box_size,
    dimensions: row.dimensions || { length: null, width: null, height: null },
    eta: row.eta,
    status: row.status,
    imageUrl: row.image_url,
    images: row.images || [],
    pageId: row.page_id,
    pageIds: Array.isArray(row.page_ids) ? row.page_ids : (row.page_id ? [row.page_id] : []),
    pageUrl: row.page_url,
    carBrands: Array.isArray(row.car_brands) ? row.car_brands : [],
    sidewaysBrands: Array.isArray(row.sideways_brands) ? row.sideways_brands : [],
    revoParts: Array.isArray(row.revo_parts) ? row.revo_parts : [],
    sidewaysParts: Array.isArray(row.sideways_parts) ? row.sideways_parts : [],
    sidewaysCarTypes: Array.isArray(row.sideways_car_type) ? row.sideways_car_type : [],
    sidewaysCarClasses: Array.isArray(row.sideways_car_classes) ? row.sideways_car_classes : [],
    customOrgs: (typeof row.custom_orgs === 'object' && row.custom_orgs !== null) ? row.custom_orgs : {},
    isPreOrder: row.is_pre_order || false,
    seo: row.seo || { metaTitle: '', metaDescription: '', metaKeywords: '' },
    sageItemCode: row.sage_item_code,
    sageLastSynced: row.sage_last_synced,
    unit: row.unit || 'Each',
    units: Array.isArray(row.units) ? row.units : [],
    categoryBrands: Array.isArray(row.category_brands) ? row.category_brands : [],
    itemCategories: Array.isArray(row.item_categories) ? row.item_categories : [],
    salesAccount: (() => { try { const v = JSON.parse(row.sales_account || '[]'); return Array.isArray(v) ? v : [] } catch { return row.sales_account ? [row.sales_account] : [] } })(),
    purchaseAccount: (() => { try { const v = JSON.parse(row.purchase_account || '[]'); return Array.isArray(v) ? v : [] } catch { return row.purchase_account ? [row.purchase_account] : [] } })(),
    categoryIds: Array.isArray(row.category_ids) ? row.category_ids : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}


// GET /api/admin/products
// By default excludes archived products. Pass ?includeArchived=true to get only archived.
// Pass ?fields=sku,cost_per_item for a lightweight response (used by Orders P&L)
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const brand = searchParams.get('brand')
    const includeArchived = searchParams.get('includeArchived') === 'true'
    const fields = searchParams.get('fields')

    // Vary on Cookie: the body now differs for anonymous vs signed-in callers, and without
    // this a cached anonymous copy could be served back to an admin with costs missing.
    const cache = { headers: { 'Cache-Control': 'private, max-age=60, stale-while-revalidate=30', 'Vary': 'Cookie' } }

    // Anonymous callers (the storefront) never see landed cost or accounting mappings.
    const isAdmin = await hasAdminSession()

    /**
     * Rule 63 — the Book Now / pre-order price is an estimate, so it is derived
     * from the supplier's wholesale price times the live rate rather than served
     * from the stored column, and it moves as the rate moves. `preOrderPrice`
     * keeps the stored figure so nothing that relied on it breaks;
     * `preOrderPriceLive` is the number to display.
     *
     * The working (wholesale, currency, rate) is admin-only — a client is shown
     * the estimate, never what we pay. Estimates failing must not take the
     * product list down, so a failure serves the stored figures unchanged.
     */
    const shape = async (rows: any[]) => {
      const mapped = isAdmin
        ? rows.map(rowToProduct)
        : rows.map(r => stripPrivateFields(rowToProduct(r)))
      try {
        const ctx = await loadEstimateContext()
        return mapped.map((p: any) => {
          const est = estimateFor(ctx, p)
          return {
            ...p,
            preOrderPriceLive: est.estimateZAR,
            preOrderPriceSource: est.source,
            preOrderPriceFloating: est.floating,
            ...(isAdmin
              ? {
                  wholesalePrice: est.wholesalePrice || null,
                  wholesaleCurrency: est.currency || null,
                  wholesaleExRate: est.exRate || null,
                  costingAccount: est.accountId,
                }
              : {}),
          }
        })
      } catch (err) {
        console.error('Live pre-order estimates unavailable:', err)
        return mapped
      }
    }

    // Summary mode — returns brand/supplier group counts only (for brand grid)
    if (searchParams.get('summary') === '1') {
      const result = await db.query(`SELECT brand, supplier, COUNT(*) as count FROM products WHERE status != 'archived' GROUP BY brand, supplier ORDER BY brand ASC`)
      return NextResponse.json(result.rows.map(r => ({ brand: r.brand || '', supplier: r.supplier || '', count: parseInt(r.count) })), cache)
    }

    // Inventory mode — lean response for the inventory page
    if (searchParams.get('inventory') === '1') {
      const result = await db.query(
        `SELECT id, sku, title, brand, category_brands, price, quantity, status, image_url FROM products WHERE status != 'archived' ORDER BY sku ASC`
      )
      return NextResponse.json(result.rows.map((r: any) => ({
        id: r.id, sku: r.sku || '', title: r.title || '',
        brand: r.brand || '',
        categoryBrands: Array.isArray(r.category_brands) ? r.category_brands : [],
        price: parseFloat(r.price) || 0,
        quantity: r.quantity ?? 0,
        status: r.status || 'draft',
        imageUrl: r.image_url || '',
      })))
    }

    // Lightweight mode — only return requested columns (avoids SELECT * on large tables)
    if (fields) {
      const allowed = new Set(['sku', 'cost_per_item', 'id', 'title', 'price', 'quantity', 'status', 'brand'])
      const cols = fields.split(',').map(f => f.trim()).filter(f => allowed.has(f))
      if (cols.length > 0) {
        const result = await db.query(`SELECT ${cols.join(', ')} FROM products WHERE status != 'archived' ORDER BY sku ASC`)
        return NextResponse.json(isAdmin ? result.rows : result.rows.map(stripPrivateColumns), cache)
      }
    }

    let result
    if (includeArchived) {
      result = await db.query(`SELECT * FROM products WHERE status = 'archived' ORDER BY sku ASC`)
      return NextResponse.json(await shape(result.rows))
    } else if (brand) {
      result = await db.query(`SELECT * FROM products WHERE LOWER(brand) = LOWER($1) AND status != 'archived' ORDER BY sku ASC`, [brand])
      return NextResponse.json(await shape(result.rows), cache)
    } else {
      result = await db.query(`SELECT * FROM products WHERE status != 'archived' ORDER BY sku ASC`)
      return NextResponse.json(await shape(result.rows), cache)
    }
  } catch (error) {
    console.error('Error fetching products:', error)
    return NextResponse.json([], { status: 200 })
  }
}

// POST /api/admin/products — create single product
export async function POST(request: Request) {
  try {
    let body: any
    try { body = await request.json() } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    if (!body.title?.trim()) {
      return NextResponse.json({ error: 'Product title is required' }, { status: 400 })
    }
    // NSR SKUs are always NSR-<code>. An NSR3041 that already exists as NSR-3041 is refused
    // rather than created as a second product for the same part (27 Nov 2026).
    if (typeof body.sku === 'string' && body.sku.trim()) {
      const fixed = normalizeNsrSku(normalizeSku(body.sku))
      if (fixed !== normalizeSku(body.sku)) {
        const dup = await db.query(`SELECT id FROM products WHERE LOWER(sku) = LOWER($1) LIMIT 1`, [fixed])
        if (dup.rows.length > 0) {
          return NextResponse.json({ error: `${body.sku} is NSR SKU ${fixed}, which already exists — use that product.`, existingId: dup.rows[0].id, sku: fixed }, { status: 409 })
        }
        body.sku = fixed
      }
    }

    const id = `prod-${Date.now()}`
    const now = new Date().toISOString()
    const pageIds: string[] = Array.isArray(body.pageIds) ? body.pageIds : (body.pageId ? [body.pageId] : [])
    const primaryPageId = pageIds[0] || ''
    const carBrands: string[] = Array.isArray(body.carBrands) ? body.carBrands : []
    const revoParts: string[] = Array.isArray(body.revoParts) ? body.revoParts : []
    const categoryBrands: string[] = Array.isArray(body.categoryBrands) ? body.categoryBrands : []
    const itemCategories: string[] = Array.isArray(body.itemCategories) ? body.itemCategories : []

    await db.query(`
      INSERT INTO products (
        id, title, description, price, compare_at_price, cost_per_item, pre_order_price,
        sku, barcode, brand, product_type, car_class, car_type, part_type,
        scale, supplier, collections, tags, quantity, track_quantity,
        weight, weight_unit, box_size, dimensions, eta, status,
        image_url, images, page_id, page_ids, page_url, car_brands, revo_parts, is_pre_order,
        seo, created_at, updated_at,
        sales_account, purchase_account, category_brands, item_categories, sideways_brands, sideways_parts, sideways_car_classes, custom_orgs, category_ids
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
        $17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,
        $35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46
      )
    `, [
      id, body.title, body.description || '',
      body.price || 0, body.compareAtPrice || null, body.costPerItem || null, body.preOrderPrice || null,
      normalizeSku(body.sku), body.barcode || '', body.brand || '', body.productType || '', // SKU: spreadsheet quotes stripped
      body.carClass || '', body.carType || '', body.partType || '', body.scale || '',
      body.supplier || '',
      JSON.stringify(body.collections || []), JSON.stringify(body.tags || []),
      body.quantity || 0, body.trackQuantity !== false,
      body.weight || null, body.weightUnit || 'kg', body.boxSize || '',
      JSON.stringify(body.dimensions || {}), body.eta || '', body.status || 'draft',
      body.imageUrl || body.mediaFiles?.[0] || '', JSON.stringify(body.mediaFiles || []),
      primaryPageId, JSON.stringify(pageIds), body.pageUrl || '',
      JSON.stringify(carBrands), JSON.stringify(revoParts), body.isPreOrder || false,
      JSON.stringify(body.seo || {}), now, now,
      JSON.stringify(Array.isArray(body.salesAccount) ? body.salesAccount : []),
      JSON.stringify(Array.isArray(body.purchaseAccount) ? body.purchaseAccount : []),
      JSON.stringify(categoryBrands), JSON.stringify(itemCategories),
      JSON.stringify(Array.isArray(body.sidewaysBrands) ? body.sidewaysBrands : []),
      JSON.stringify(Array.isArray(body.sidewaysParts) ? body.sidewaysParts : []),
      JSON.stringify(Array.isArray(body.sidewaysCarClasses) ? body.sidewaysCarClasses : []),
      JSON.stringify(typeof body.customOrgs === 'object' && body.customOrgs !== null ? body.customOrgs : {}),
      JSON.stringify(Array.isArray(body.categoryIds) ? body.categoryIds : []),
    ])

    const result = await db.query(`SELECT * FROM products WHERE id = $1`, [id])
    // Opening stock on a create IS intake — this is how a new SKU off a Worksheet
    // Update Qty's push gets its birth certificate. Without it the SKU reads Unaudited
    // forever and Stock Audit falls back to working the figure backwards out of sales.
    {
      const created = result.rows[0]
      const openingQty = Number(created?.quantity) || 0
      if (created?.sku && openingQty !== 0) {
        const origin = (request.headers.get('x-stock-origin') || '').trim().slice(0, 60) || 'Admin'
        await logStockChange({
          sku: String(created.sku).trim(),
          changeQty: openingQty, qtyBefore: 0, qtyAfter: openingQty,
          source: 'product_create', reference: origin,
        })
      }
    }

    return NextResponse.json(rowToProduct(result.rows[0]), { status: 201 })
  } catch (error: any) {
    console.error('Error creating product:', error)
    return NextResponse.json({ error: `Failed to create product: ${error.message}` }, { status: 500 })
  }
}

// PATCH /api/admin/products — deduplicate products by SKU
export async function PATCH() {
  try {

    // Find all SKUs that have more than one row
    const dupeSkus = await db.query(`
      SELECT sku FROM products
      WHERE sku IS NOT NULL AND sku <> ''
      GROUP BY sku HAVING COUNT(*) > 1
    `)

    if (dupeSkus.rows.length === 0) {
      return NextResponse.json({ message: 'No duplicates found', cleaned: 0 })
    }

    let cleaned = 0
    for (const { sku } of dupeSkus.rows) {
      // Fetch all rows for this SKU, best first:
      // prefer rows that have an image_url, then most recently updated
      const rows = await db.query(`
        SELECT * FROM products WHERE sku = $1
        ORDER BY
          CASE WHEN image_url IS NOT NULL AND image_url <> '' THEN 0 ELSE 1 END ASC,
          updated_at DESC
      `, [sku])

      if (rows.rows.length < 2) continue

      const keep = rows.rows[0]
      const extras = rows.rows.slice(1)

      // Merge any non-empty fields from extras into the keeper (only if keeper field is empty)
      let mergedTitle = keep.title || ''
      let mergedDesc = keep.description || ''
      let mergedImageUrl = keep.image_url || ''
      let mergedImages = Array.isArray(keep.images) ? keep.images : []
      let mergedPrice = parseFloat(keep.price) || 0
      let mergedBrand = keep.brand || ''
      let mergedProductType = keep.product_type || ''
      let mergedCarClass = keep.car_class || ''
      let mergedCarType = keep.car_type || ''
      let mergedPartType = keep.part_type || ''
      let mergedScale = keep.scale || ''
      let mergedSupplier = keep.supplier || ''
      let mergedQuantity = keep.quantity ?? 0
      let mergedEta = keep.eta || ''
      let mergedStatus = keep.status || 'draft'

      for (const extra of extras) {
        if (!mergedTitle && extra.title) mergedTitle = extra.title
        if (!mergedDesc && extra.description) mergedDesc = extra.description
        if (!mergedImageUrl && extra.image_url) mergedImageUrl = extra.image_url
        if (!mergedImages.length && Array.isArray(extra.images) && extra.images.length) mergedImages = extra.images
        if (!mergedPrice && extra.price) mergedPrice = parseFloat(extra.price) || 0
        if (!mergedBrand && extra.brand) mergedBrand = extra.brand
        if (!mergedProductType && extra.product_type) mergedProductType = extra.product_type
        if (!mergedCarClass && extra.car_class) mergedCarClass = extra.car_class
        if (!mergedCarType && extra.car_type) mergedCarType = extra.car_type
        if (!mergedPartType && extra.part_type) mergedPartType = extra.part_type
        if (!mergedScale && extra.scale) mergedScale = extra.scale
        if (!mergedSupplier && extra.supplier) mergedSupplier = extra.supplier
        if (!mergedQuantity && extra.quantity) mergedQuantity = extra.quantity
        if (!mergedEta && extra.eta) mergedEta = extra.eta
        if (!mergedStatus && extra.status) mergedStatus = extra.status
      }

      // Update the keeper row with merged data
      await db.query(`
        UPDATE products SET
          title        = $1,
          description  = $2,
          image_url    = $3,
          images       = $4::jsonb,
          price        = $5,
          brand        = $6,
          product_type = $7,
          car_class    = $8,
          car_type     = $9,
          part_type    = $10,
          scale        = $11,
          supplier     = $12,
          quantity     = $13,
          eta          = $14,
          status       = $15,
          updated_at   = $16
        WHERE id = $17
      `, [
        mergedTitle, mergedDesc, mergedImageUrl,
        JSON.stringify(mergedImages),
        mergedPrice, mergedBrand, mergedProductType,
        mergedCarClass, mergedCarType, mergedPartType,
        mergedScale, mergedSupplier, mergedQuantity,
        mergedEta, mergedStatus,
        new Date().toISOString(),
        keep.id,
      ])

      // Delete the duplicate rows
      const extraIds = extras.map((r: any) => r.id)
      await db.query(`DELETE FROM products WHERE id = ANY($1::text[])`, [extraIds])
      cleaned += extraIds.length
    }

    return NextResponse.json({
      message: `Deduplication complete. Removed ${cleaned} duplicate row(s).`,
      cleaned,
      skusProcessed: dupeSkus.rows.length,
    })
  } catch (error: any) {
    console.error('Dedup error:', error)
    return NextResponse.json({ error: `Deduplication failed: ${error.message}` }, { status: 500 })
  }
}

// PUT /api/admin/products — bulk CSV import
export async function PUT(request: Request) {
  try {
    const body = await request.json()
    if (!Array.isArray(body.products)) {
      return NextResponse.json({ error: 'Expected { products: [] }' }, { status: 400 })
    }

    // Strip thousands-separator commas before parsing (e.g. "1,450.00" → 1450)
    const parseNum = (v: any) => parseFloat(String(v || '').replace(/,/g, '')) || 0
    const parseNumOrNull = (v: any) => { const n = parseFloat(String(v || '').replace(/,/g, '')); return isNaN(n) || n === 0 ? null : n }
    const parseQty = (v: any) => parseInt(String(v || '').replace(/,/g, '')) || 0

    // Load categories once for name→id resolution
    const allCategories = await blobRead<{ id: string; name: string }[]>('data/product-categories.json', [])
    const resolveCategoryIds = (categoriesStr: string): string[] => {
      if (!categoriesStr) return []
      return categoriesStr.split(';').map(s => s.trim()).filter(Boolean).map(name => {
        const match = allCategories.find(c => c.name.toLowerCase() === name.toLowerCase())
        return match?.id || ''
      }).filter(Boolean)
    }

    let imported = 0
    let updated = 0
    for (const p of body.products) {
      const now = new Date().toISOString()
      // NSR3041 → NSR-3041, so the existing NSR product is updated instead of a duplicate made.
      const sku = normalizeNsrSku((p.sku || '').trim())
      p.sku = sku

      // If SKU provided, check for an existing product — update instead of inserting duplicate
      if (sku) {
        const existing = await db.query('SELECT id, quantity, cost_per_item FROM products WHERE sku = $1 LIMIT 1', [sku])
        if (existing.rows.length > 0) {
          const existingId = existing.rows[0].id

          // ── Average cost calculation (Task 3) ──────────────────────────────
          const existingQty = parseInt(existing.rows[0].quantity) || 0
          const existingCost = parseFloat(existing.rows[0].cost_per_item) || 0
          const importQty = parseQty(p.quantity)
          const importCost = parseNum(p.costPerItem)
          let avgCostValue: number | null = null
          if (p.compareAtPrice && parseNum(p.compareAtPrice) > 0) {
            // Explicit Average Cost column from CSV takes priority
            avgCostValue = parseNum(p.compareAtPrice)
          } else if (importQty > 0 && importCost > 0 && existingCost > 0) {
            // Weighted average: (old_qty × old_cost + new_qty × new_cost) / total_qty
            avgCostValue = parseFloat(
              ((existingQty * existingCost + importQty * importCost) / (existingQty + importQty)).toFixed(2)
            )
          } else if (importQty > 0 && importCost > 0) {
            // First restock — initialise avg cost to import cost
            avgCostValue = importCost
          }

          // ── salesAccount / purchaseAccount as JSON arrays ─────────────────
          const salesArr = Array.isArray(p.salesAccount) ? p.salesAccount : (p.salesAccount ? [p.salesAccount] : [])
          const purchaseArr = Array.isArray(p.purchaseAccount) ? p.purchaseAccount : (p.purchaseAccount ? [p.purchaseAccount] : [])
          const resolvedCatIds = resolveCategoryIds(p.categories || '')

          await db.query(`
            UPDATE products SET
              title            = CASE WHEN $1 <> '' THEN $1 ELSE title END,
              description      = CASE WHEN $2 <> '' THEN $2 ELSE description END,
              price            = CASE WHEN $3::numeric > 0 THEN $3::numeric ELSE price END,
              brand            = CASE WHEN $4 <> '' THEN $4 ELSE brand END,
              product_type     = CASE WHEN $5 <> '' THEN $5 ELSE product_type END,
              car_class        = CASE WHEN $6 <> '' THEN $6 ELSE car_class END,
              car_type         = CASE WHEN $7 <> '' THEN $7 ELSE car_type END,
              part_type        = CASE WHEN $8 <> '' THEN $8 ELSE part_type END,
              scale            = CASE WHEN $9 <> '' THEN $9 ELSE scale END,
              supplier         = CASE WHEN $10 <> '' THEN $10 ELSE supplier END,
              quantity         = CASE WHEN $11::integer > 0 THEN $11::integer ELSE quantity END,
              eta              = CASE WHEN $12 <> '' THEN $12 ELSE eta END,
              status           = CASE WHEN $13 <> '' THEN $13 ELSE status END,
              unit             = CASE WHEN $16 <> '' THEN $16 ELSE unit END,
              sales_account    = CASE WHEN $17 <> '[]' THEN $17 ELSE sales_account END,
              purchase_account = CASE WHEN $18 <> '[]' THEN $18 ELSE purchase_account END,
              item_categories  = CASE WHEN $19::jsonb <> '[]'::jsonb THEN $19::jsonb ELSE item_categories END,
              category_brands  = CASE WHEN $20::jsonb <> '[]'::jsonb THEN $20::jsonb ELSE category_brands END,
              cost_per_item    = CASE WHEN $21::numeric > 0 THEN $21::numeric ELSE cost_per_item END,
              compare_at_price = COALESCE($22::numeric, compare_at_price),
              barcode          = CASE WHEN $23 <> '' THEN $23 WHEN barcode IS NULL OR barcode = '' THEN $24 ELSE barcode END,
              pre_order_price  = CASE WHEN $25::numeric > 0 THEN $25::numeric ELSE pre_order_price END,
              category_ids     = CASE WHEN $26::jsonb <> '[]'::jsonb THEN $26::jsonb ELSE category_ids END,
              updated_at       = $14
            WHERE id = $15
          `, [
            p.title || p.name || '',
            p.description || '',
            parseNum(p.price),
            p.brand || '',
            p.productType || '',
            p.carClass || '',
            p.carType || '',
            p.partType || '',
            p.scale || '',
            p.supplier || '',
            parseQty(p.quantity),
            p.eta || '',
            p.status || '',
            now,
            existingId,
            p.unit || '',
            JSON.stringify(salesArr),
            JSON.stringify(purchaseArr),
            JSON.stringify(Array.isArray(p.itemCategories) ? p.itemCategories : (p.itemCategories ? [p.itemCategories] : [])),
            JSON.stringify(Array.isArray(p.categoryBrands) ? p.categoryBrands : (p.categoryBrands ? [p.categoryBrands] : [])),
            importCost || null,
            avgCostValue,
            p.barcode || '',
            sku,
            p.preOrderPrice ? parseNum(p.preOrderPrice) : null,
            JSON.stringify(resolvedCatIds),
          ])
          updated++
          continue
        }
      }

      // No matching SKU found — insert as new product
      const id = `prod-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      const insertCatIds = resolveCategoryIds(p.categories || '')
      await db.query(`
        INSERT INTO products (
          id, title, description, price, compare_at_price, cost_per_item, pre_order_price,
          sku, barcode, brand, product_type, car_class, car_type, part_type,
          scale, supplier, collections, tags, quantity, track_quantity,
          weight, weight_unit, box_size, dimensions, eta, status,
          image_url, images, page_id, page_ids, page_url, seo,
          unit, sales_account, purchase_account,
          item_categories, category_brands, category_ids,
          created_at, updated_at,
          worksheet_est_retail, worksheet_ex_rate, worksheet_currency, worksheet_priced_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
          $17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,
          $33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44
        )
      `, [
        id, p.title || p.name || '', p.description || '',
        parseNum(p.price),
        parseNumOrNull(p.compareAtPrice),
        parseNumOrNull(p.costPerItem),
        p.preOrderPrice ? parseNum(p.preOrderPrice) : null,
        sku, p.barcode || sku, p.brand || '', p.productType || '',
        p.carClass || '', p.carType || '', p.partType || '', p.scale || '',
        p.supplier || '',
        JSON.stringify(Array.isArray(p.collections) ? p.collections : []),
        JSON.stringify(Array.isArray(p.tags) ? p.tags : []),
        parseQty(p.quantity), p.trackQuantity !== false,
        p.weight ? parseFloat(p.weight) : null, p.weightUnit || 'kg',
        p.boxSize || '', JSON.stringify(p.dimensions || {}),
        p.eta || '', p.status || 'active',
        p.imageUrl || '', JSON.stringify(Array.isArray(p.images) ? p.images : []),
        p.pageId || '', JSON.stringify(Array.isArray(p.pageIds) ? p.pageIds : (p.pageId ? [p.pageId] : [])), p.pageUrl || '',
        JSON.stringify(p.seo || {}),
        p.unit || 'Each',
        JSON.stringify(Array.isArray(p.salesAccount) ? p.salesAccount : (p.salesAccount ? [p.salesAccount] : [])),
        JSON.stringify(Array.isArray(p.purchaseAccount) ? p.purchaseAccount : (p.purchaseAccount ? [p.purchaseAccount] : [])),
        JSON.stringify(Array.isArray(p.itemCategories) ? p.itemCategories : (p.itemCategories ? [p.itemCategories] : [])),
        JSON.stringify(Array.isArray(p.categoryBrands) ? p.categoryBrands : (p.categoryBrands ? [p.categoryBrands] : [])),
        JSON.stringify(insertCatIds),
        now, now,
        // A Worksheet creating a brand-new SKU carries its estimate in on the
        // same call, so the figure and the rate behind it are never lost.
        parseNumOrNull(p.worksheetEstRetail),
        parseNumOrNull(p.worksheetExRate),
        p.worksheetCurrency || null,
        p.worksheetEstRetail != null ? now : null,
      ])
      imported++
    }

    return NextResponse.json({ imported, updated })
  } catch (error) {
    console.error('Error importing products:', error)
    return NextResponse.json({ error: 'Failed to import' }, { status: 500 })
  }
}
