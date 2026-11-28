import { NextResponse } from 'next/server'
import { hasAdminSession, stripPrivateFields } from '@/lib/product-privacy'
import { db } from '@/lib/db'
import { isRuleActive } from '@/lib/site-rules'
import type { Product } from '../route'
import { logStockChange } from '@/lib/stock-log'
import { normalizeSku } from '@/lib/line-sku'

function rowToProduct(row: any): Product {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    price: parseFloat(row.price),
    compareAtPrice: row.compare_at_price ? parseFloat(row.compare_at_price) : null,
    costPerItem: row.cost_per_item ? parseFloat(row.cost_per_item) : null,
    preOrderPrice: row.pre_order_price ? parseFloat(row.pre_order_price) : null,
    auctionReservePrice: row.auction_reserve_price ? parseFloat(row.auction_reserve_price) : null,
    discountPct: row.discount_pct ? parseFloat(row.discount_pct) : null,
    // Written only by a Worksheet import, and frozen at the rate on that sheet.
    worksheetEstRetail: row.worksheet_est_retail ? parseFloat(row.worksheet_est_retail) : null,
    worksheetExRate: row.worksheet_ex_rate ? parseFloat(row.worksheet_ex_rate) : null,
    worksheetCurrency: row.worksheet_currency || null,
    worksheetPricedAt: row.worksheet_priced_at || null,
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
    sidewaysParts: Array.isArray(row.sideways_parts) ? row.sideways_parts : [],
    sidewaysCarTypes: Array.isArray(row.sideways_car_type) ? row.sideways_car_type : [],
    sidewaysCarClasses: Array.isArray(row.sideways_car_classes) ? row.sideways_car_classes : [],
    customOrgs: (typeof row.custom_orgs === 'object' && row.custom_orgs !== null) ? row.custom_orgs : {},
    revoParts: Array.isArray(row.revo_parts) ? row.revo_parts : [],
    isPreOrder: row.is_pre_order || false,
    seo: row.seo || { metaTitle: '', metaDescription: '', metaKeywords: '' },
    sageItemCode: row.sage_item_code,
    sageLastSynced: row.sage_last_synced,
    units: Array.isArray(row.units) ? row.units : [],
    unit: row.unit || 'Each',
    categoryBrands: Array.isArray(row.category_brands) ? row.category_brands : [],
    itemCategories: Array.isArray(row.item_categories) ? row.item_categories : [],
    salesAccount: (() => { try { const v = JSON.parse(row.sales_account || '[]'); return Array.isArray(v) ? v : [] } catch { return row.sales_account ? [row.sales_account] : [] } })(),
    purchaseAccount: (() => { try { const v = JSON.parse(row.purchase_account || '[]'); return Array.isArray(v) ? v : [] } catch { return row.purchase_account ? [row.purchase_account] : [] } })(),
    createdAt: row.created_at,
    categoryIds: Array.isArray(row.category_ids) ? row.category_ids : [],
    updatedAt: row.updated_at,
  }
}

// GET /api/admin/products/[id]
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const result = await db.query(`SELECT * FROM products WHERE id = $1`, [id])
    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    const product = rowToProduct(result.rows[0])
    return NextResponse.json(await hasAdminSession() ? product : stripPrivateFields(product))
  } catch (err) {
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}

// PUT /api/admin/products/[id]
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const body = await request.json()
    const now = new Date().toISOString()

    // The SKU is read up front; the BEFORE quantity deliberately is not. Reading it here
    // opens a window where two saves a second apart both log the same "before" value and
    // break the ledger chain. It comes out of the write itself instead.
    let skuForLog: string | null = null
    if (body.quantity != null) {
      const pre = await db.query(`SELECT sku FROM products WHERE id=$1`, [id])
      skuForLog = pre.rows[0]?.sku ?? null
    }

    const pageIds: string[] = Array.isArray(body.pageIds) ? body.pageIds : (body.pageId ? [body.pageId] : [])

    await db.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS pre_order_price NUMERIC`).catch(() => {})
    await db.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS auction_reserve_price NUMERIC`).catch(() => {})
    await db.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS discount_pct NUMERIC`).catch(() => {})
    // Estimate Retail Price from Worksheet — the estimate a Worksheet import
    // produced, kept with the exchange rate it was worked out at so the figure
    // can always be explained. Never derived on read: unlike the Pre-Order
    // Dashboard estimate this one is a historical fact about a sheet.
    await db.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS worksheet_est_retail NUMERIC`).catch(() => {})
    await db.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS worksheet_ex_rate NUMERIC`).catch(() => {})
    await db.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS worksheet_currency TEXT`).catch(() => {})
    await db.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS worksheet_priced_at TIMESTAMPTZ`).catch(() => {})

    const result = await db.query(`
      UPDATE products SET
        title = COALESCE($2, title),
        description = COALESCE($3, description),
        price = COALESCE($4, price),
        compare_at_price = COALESCE($5, compare_at_price),
        cost_per_item = COALESCE($6, cost_per_item),
        pre_order_price = COALESCE($47, pre_order_price),
        sku = COALESCE($7, sku),
        barcode = COALESCE($8, barcode),
        brand = COALESCE($9, brand),
        product_type = COALESCE($10, product_type),
        car_class = COALESCE($11, car_class),
        car_type = COALESCE($12, car_type),
        part_type = COALESCE($13, part_type),
        scale = COALESCE($14, scale),
        supplier = COALESCE($15, supplier),
        collections = COALESCE($16, collections),
        tags = COALESCE($17, tags),
        quantity = COALESCE($18, quantity),
        track_quantity = COALESCE($19, track_quantity),
        weight = $20,
        weight_unit = COALESCE($21, weight_unit),
        box_size = COALESCE($22, box_size),
        dimensions = COALESCE($23, dimensions),
        eta = COALESCE($24, eta),
        status = COALESCE($25, status),
        image_url = COALESCE($26, image_url),
        images = COALESCE($27, images),
        page_id = COALESCE($28, page_id),
        page_ids = COALESCE($29, page_ids),
        page_url = COALESCE($30, page_url),
        car_brands = COALESCE($31, car_brands),
        revo_parts = COALESCE($32, revo_parts),
        is_pre_order = COALESCE($33, is_pre_order),
        seo = COALESCE($34, seo),
        units = COALESCE($35, units),
        category_brands = COALESCE($37, category_brands),
        item_categories = COALESCE($38, item_categories),
        sales_account = COALESCE($39, sales_account),
        purchase_account = COALESCE($40, purchase_account),
        sideways_brands = COALESCE($41, sideways_brands),
        sideways_parts = COALESCE($42, sideways_parts),
        sideways_car_type = COALESCE($43, sideways_car_type),
        sideways_car_classes = COALESCE($44, sideways_car_classes),
        custom_orgs = COALESCE($45, custom_orgs),
        category_ids = COALESCE($46, category_ids),
        auction_reserve_price = COALESCE($48, auction_reserve_price),
        discount_pct = COALESCE($49, discount_pct),
        worksheet_est_retail = COALESCE($50, worksheet_est_retail),
        worksheet_ex_rate = COALESCE($51, worksheet_ex_rate),
        worksheet_currency = COALESCE($52, worksheet_currency),
        worksheet_priced_at = COALESCE($53, worksheet_priced_at),
        updated_at = $36
      -- prev is a plain snapshot read, deliberately WITHOUT "FOR UPDATE". Row locking
      -- follows the row's update chain to the newest version, so a locking read of the
      -- row this same statement is updating hands back the value AFTER the write. That
      -- would make prev_quantity equal the new quantity and the "did it change?" test
      -- below always false, silently unlogging every movement through this route — it
      -- cost R66Emporium six days of ledger in Sept 2026. Unlocked, it reads the
      -- statement snapshot: the value before the update, which is the whole point.
      FROM (SELECT COALESCE(quantity, 0) AS q FROM products WHERE id = $1) AS prev
      WHERE products.id = $1
      RETURNING products.*, prev.q AS prev_quantity
    `, [
      id,
      body.title ?? null,
      body.description ?? null,
      body.price != null ? body.price : null,
      body.compareAtPrice != null ? body.compareAtPrice : null,
      body.costPerItem != null ? body.costPerItem : null,
      typeof body.sku === 'string' ? normalizeSku(body.sku) : (body.sku ?? null), // strips spreadsheet quotes
      body.barcode ?? null,
      body.brand ?? null,
      body.productType ?? null,
      body.carClass ?? null,
      body.carType ?? null,
      body.partType ?? null,
      body.scale ?? null,
      body.supplier ?? null,
      body.collections != null ? JSON.stringify(body.collections) : null,
      body.tags != null ? JSON.stringify(body.tags) : null,
      body.quantity != null ? body.quantity : null,
      body.trackQuantity != null ? body.trackQuantity : null,
      body.weight != null ? body.weight : null,
      body.weightUnit ?? null,
      body.boxSize ?? null,
      body.dimensions != null ? JSON.stringify(body.dimensions) : null,
      body.eta ?? null,
      body.status ?? null,
      body.imageUrl ?? null,
      Array.isArray(body.images) ? JSON.stringify(body.images) : null,
      pageIds[0] ?? null,
      pageIds.length ? JSON.stringify(pageIds) : null,
      body.pageUrl ?? null,
      Array.isArray(body.carBrands) ? JSON.stringify(body.carBrands) : null,
      Array.isArray(body.revoParts) ? JSON.stringify(body.revoParts) : null,
      body.isPreOrder != null ? body.isPreOrder : null,
      body.seo != null ? JSON.stringify(body.seo) : null,
      Array.isArray(body.units) ? JSON.stringify(body.units) : null,
      now,
      Array.isArray(body.categoryBrands) ? JSON.stringify(body.categoryBrands) : null,
      Array.isArray(body.itemCategories) ? JSON.stringify(body.itemCategories) : null,
      body.salesAccount != null ? JSON.stringify(Array.isArray(body.salesAccount) ? body.salesAccount : []) : null,
      body.purchaseAccount != null ? JSON.stringify(Array.isArray(body.purchaseAccount) ? body.purchaseAccount : []) : null,
      Array.isArray(body.sidewaysBrands) ? JSON.stringify(body.sidewaysBrands) : null,
      Array.isArray(body.sidewaysParts) ? JSON.stringify(body.sidewaysParts) : null,
      Array.isArray(body.sidewaysCarTypes) ? JSON.stringify(body.sidewaysCarTypes) : null,
      Array.isArray(body.sidewaysCarClasses) ? JSON.stringify(body.sidewaysCarClasses) : null,
      (typeof body.customOrgs === 'object' && body.customOrgs !== null) ? JSON.stringify(body.customOrgs) : null,
      Array.isArray(body.categoryIds) ? JSON.stringify(body.categoryIds) : null,
      body.preOrderPrice != null ? body.preOrderPrice : null,
      body.auctionReservePrice != null ? body.auctionReservePrice : null,
      body.discountPct != null ? Math.max(0, Math.min(100, Number(body.discountPct) || 0)) : null,
      body.worksheetEstRetail != null ? body.worksheetEstRetail : null,
      body.worksheetExRate != null ? body.worksheetExRate : null,
      body.worksheetCurrency ?? null,
      // Normally stamped server-side. A backfill from an already-saved sheet
      // passes that sheet's own date instead, because "when was this priced" is
      // a question about the sheet, not about when the backfill ran.
      body.worksheetEstRetail != null ? (body.worksheetPricedAt || now) : null,
    ])

    if (result.rowCount === 0) {
      return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    }

    // Every admin screen that can move stock writes through this one route, so a flat
    // "Admin" reference could not say WHICH one did it — a Product Edit autosave reverting
    // a Worksheet import would be indistinguishable from a deliberate Inventory correction.
    // Callers name themselves in X-Stock-Origin; anything that does not reads as "Admin".
    if (body.quantity != null && skuForLog && result.rows[0].prev_quantity != null) {
      const qtyBefore: number = Number(result.rows[0].prev_quantity)
      const qtyAfter: number = result.rows[0].quantity ?? body.quantity
      if (qtyAfter !== qtyBefore) {
        const origin = (request.headers.get('x-stock-origin') || '').trim().slice(0, 60) || 'Admin'
        // A shelf count reconciles the book to reality — nothing arrived and nothing sold,
        // so the audit must not read it as intake. Counting 3 onto a SKU whose worksheet
        // booked 24 would otherwise overwrite the 24 and report 21 units oversold.
        const source = /^stocktake/i.test(origin) ? 'stocktake' : 'inventory_save'
        await logStockChange({ sku: skuForLog, changeQty: qtyAfter - qtyBefore, qtyBefore, qtyAfter, source, reference: origin })
      }
    }

    // Rule 30: the pre-order flag is owned by the product, not derived from stock.
    // Editing quantity no longer sets or clears it — a sold-out product reads Sold Out.

    return NextResponse.json(rowToProduct(result.rows[0]))
  } catch (error: any) {
    console.error('Error updating product:', error)
    return NextResponse.json({ error: `Failed to update: ${error.message}` }, { status: 500 })
  }
}

// PATCH /api/admin/products/[id] — partial update (e.g. status-only for archive/unarchive)
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const body = await request.json()
    const num = (v: any) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
    // key in body -> [column, serializer]
    const allowed: Record<string, [string, (v: any) => any]> = {
      status: ['status', (v) => v],
      brand: ['brand', (v) => v],
      supplier: ['supplier', (v) => v],
      categoryBrands: ['category_brands', (v) => JSON.stringify(Array.isArray(v) ? v : [])],
      // Worksheet Save writes its costings here, not through PUT: PUT's weight column is not
      // COALESCE'd, so a partial PUT nulls the package weight. Never quantity — Save moves no stock.
      price: ['price', num],
      compareAtPrice: ['compare_at_price', num],
      costPerItem: ['cost_per_item', num],
      preOrderPrice: ['pre_order_price', num],
      worksheetEstRetail: ['worksheet_est_retail', num],
      worksheetExRate: ['worksheet_ex_rate', num],
      worksheetCurrency: ['worksheet_currency', (v) => v ?? null],
      worksheetPricedAt: ['worksheet_priced_at', (v) => v ?? null],
    }
    const updates: string[] = []
    const values: any[] = []
    for (const [key, [column, serialize]] of Object.entries(allowed)) {
      if (key in body) {
        updates.push(`${column} = $${values.length + 1}`)
        values.push(serialize(body[key]))
      }
    }
    if (updates.length === 0) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 })
    }
    updates.push(`updated_at = $${values.length + 1}`)
    values.push(new Date().toISOString())
    values.push(id)
    const result = await db.query(
      `UPDATE products SET ${updates.join(', ')} WHERE id = $${values.length} RETURNING id, status, brand, supplier, category_brands`,
      values
    )
    if (result.rowCount === 0) {
      return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    }
    return NextResponse.json(result.rows[0])
  } catch (error: any) {
    console.error('Error patching product:', error)
    return NextResponse.json({ error: `Failed to update: ${error.message}` }, { status: 500 })
  }
}

// DELETE /api/admin/products/[id]
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    // RETURNING so the stock leaving with the record can be logged. Without this a
    // delete is the one way stock can vanish with no ledger row at all.
    const result = await db.query(
      `DELETE FROM products WHERE id = $1 RETURNING sku, COALESCE(quantity, 0) AS quantity`,
      [id]
    )
    if (result.rowCount === 0) {
      return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    }
    const gone = result.rows[0]
    const qty = Number(gone.quantity) || 0
    if (gone.sku && qty !== 0) {
      await logStockChange({
        sku: String(gone.sku).trim(), changeQty: -qty, qtyBefore: qty, qtyAfter: 0,
        source: 'product_delete', reference: `Product ${id} deleted`,
      })
    }
    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('Error deleting product:', error)
    return NextResponse.json({ error: `Failed to delete: ${error.message}` }, { status: 500 })
  }
}
