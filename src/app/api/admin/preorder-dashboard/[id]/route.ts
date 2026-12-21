import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { blobRead, blobWrite } from '@/lib/blob-storage'
import { uploadBase64Image, invalidateCache, syncImageToProduct } from '@/lib/preorder-helpers'
import type { PreOrderDashboardItem } from '@/lib/preorder-helpers'
import { syncQuoteDescriptions } from '@/lib/preorder-quote-description'
import { priceCard } from '@/lib/preorder-dashboard-price.server'

const KEY = 'data/preorder-dashboard.json'

// ── Targeted helpers — operate on a single item without touching the full array ──

async function getItemById(id: string): Promise<PreOrderDashboardItem | null> {
  const result = await db.query(
    `SELECT elem
     FROM json_store, jsonb_array_elements(value::jsonb) elem
     WHERE key = $1 AND elem->>'id' = $2`,
    [KEY, id]
  )
  return result.rows.length ? result.rows[0].elem : null
}

async function patchItemById(id: string, updated: PreOrderDashboardItem): Promise<void> {
  await db.query(
    `UPDATE json_store
     SET value = (
       SELECT jsonb_agg(
         CASE WHEN elem->>'id' = $2::text THEN $3::jsonb ELSE elem END
       )
       FROM jsonb_array_elements(value::jsonb) elem
     ), updated_at = NOW()
     WHERE key = $1`,
    [KEY, id, JSON.stringify(updated)]
  )
  invalidateCache()
}

async function deleteItemById(id: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE json_store
     SET value = (
       SELECT jsonb_agg(elem)
       FROM jsonb_array_elements(value::jsonb) elem
       WHERE elem->>'id' != $2::text
     ), updated_at = NOW()
     WHERE key = $1`,
    [KEY, id]
  )
  invalidateCache()
  return (result.rowCount ?? 0) > 0
}

// ── Fallback helpers (for GET list and POST) ──────────────────────────────────

async function getItems(): Promise<PreOrderDashboardItem[]> {
  return await blobRead<PreOrderDashboardItem[]>(KEY, [])
}

async function saveItems(items: PreOrderDashboardItem[]): Promise<void> {
  invalidateCache()
  await blobWrite(KEY, items)
}

// ── Routes ────────────────────────────────────────────────────────────────────

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const item = await getItemById(id)
    if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    // Rule 63 — the card opens on today's figure, not the one stored when it
    // was last saved.
    const p = await priceCard(item)
    return NextResponse.json({
      ...item,
      estimatedRetailPrice: p.estimatedRetailPrice,
      priceSource: p.priceSource,
      priceFloating: p.priceFloating,
    })
  } catch (error) {
    console.error('Error fetching preorder dashboard item:', error)
    return NextResponse.json({ error: 'Failed to fetch item' }, { status: 500 })
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const body = await request.json()

    // Only upload base64 — skip if already a URL (biggest latency killer)
    if ('imageUrl' in body && body.imageUrl?.startsWith('data:')) {
      body.imageUrl = await uploadBase64Image(body.imageUrl)
    }
    if ('seoImageUrl' in body && body.seoImageUrl?.startsWith('data:')) {
      body.seoImageUrl = await uploadBase64Image(body.seoImageUrl)
    }

    // Read ONLY this item — not the full array
    const current = await getItemById(id)
    if (!current) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const allowedFields = [
      'sku', 'description', 'retailPrice', 'estimatedRetailPrice',
      'wholesalePrice', 'wholesaleCurrency', 'supplierSRP', 'supplierDiscount',
      // Costing calculator — drop any of these and they save, then silently
      // vanish on reload, leaving the card back on the defaults.
      'shipPct', 'customsPct', 'markupPct', 'vatPct', 'priceManual',
      'eta', 'cutoffDate', 'orderPlaced', 'published',
      'supplier', 'brand', 'unit', 'imageUrl', 'customers',
      'minOrderQty', 'extraQty', 'resellerMoq', 'resellerOnly',
      'seoTitle', 'seoDescription', 'seoImageUrl', 'shipmentStatus', 'linkedWsId',
      'showRetail',
      'onSalesPage',
      // Home Page sliders — drop either and the button re-reads "Send" after a reload
      'sentToLatestArrivals', 'sentToLandingSoon',
      'notes',
    ]
    // A card saved from a page that was loaded before its Quote was converted carries the
    // OLD link in its customers array, and writing it back put the entry straight back onto
    // a Quote that no longer exists — undoing the relink every time the card was saved.
    // The stored link wins whenever the incoming one names a document that is archived or
    // gone while the server already holds a live one. Deliberately clearing a link, or
    // moving a card to another live document, still goes through.
    if (Array.isArray(body.customers)) {
      const docs = await blobRead<any[]>('data/order-documents.json', [])
      const byId: Record<string, any> = {}, byNum: Record<string, any> = {}
      for (const d of docs) { byId[d.id] = d; byNum[d.docNumber] = d }
      const lookup = (c: any) => (c?.linkedDocId && byId[c.linkedDocId]) || (c?.linkedDocNumber && byNum[c.linkedDocNumber]) || null
      const stored: Record<string, any> = {}
      for (const c of ((current as any).customers || [])) stored[c.id] = c
      body.customers = body.customers.map((c: any) => {
        const prev = stored[c.id]
        if (!prev?.linkedDocNumber) return c
        const sameLink = c.linkedDocId === prev.linkedDocId && c.linkedDocNumber === prev.linkedDocNumber
        if (sameLink) return c
        // A save carrying no link at all comes from a card that never saw it — a second tab,
        // or a card loaded before Send-to linked the Quote. Nothing on the dashboard clears a
        // link on purpose, so while the stored one names a live document it stays. (How an
        // R66Emporium entry lost its Quote link, 12 Sept 2026.)
        if (!c.linkedDocNumber && !c.linkedDocId) {
          const held = lookup(prev)
          return held && held.status !== 'archived'
            ? { ...c, linkedDocId: prev.linkedDocId, linkedDocNumber: prev.linkedDocNumber }
            : c
        }
        const incoming = lookup(c), held = lookup(prev)
        if (held && held.status !== 'archived' && (!incoming || incoming.status === 'archived')) {
          console.warn('[preorder] stale link ignored on save', { sku: (current as any).sku, customer: c.name, tried: c.linkedDocNumber, kept: prev.linkedDocNumber })
          return { ...c, linkedDocId: prev.linkedDocId, linkedDocNumber: prev.linkedDocNumber }
        }
        return c
      })
    }

    const updated: PreOrderDashboardItem = { ...current, updatedAt: new Date().toISOString() }
    for (const field of allowedFields) {
      if (field in body) (updated as any)[field] = body[field]
    }
    // POST already trims; an edited SKU did not. A leading space matched no product, so the
    // image never reached the product and Send-to copied the space onto the Quote line.
    if (typeof (updated as any).sku === 'string') (updated as any).sku = (updated as any).sku.trim()

    // Auto-unpublish only when Supplier Order is set and fully booked
    if (!('published' in body) && updated.published) {
      const supplierOrder = (updated as any).minOrderQty ?? 0
      if (supplierOrder > 0) {
        const customers = (updated as any).customers ?? []
        const totalReserved = customers.reduce((s: number, c: any) => s + (c.qty || 0), 0)
        if (totalReserved >= supplierOrder) {
          (updated as any).published = false
          ;(updated as any).soldOutAt = new Date().toISOString()
        }
      }
    }

    // Write ONLY this item back — single SQL statement, no full array rewrite
    await patchItemById(id, updated)

    // Sync imageUrl → matching product's media when image was changed
    const newImageUrl = (updated as any).imageUrl as string | undefined
    const sku = (updated as any).sku as string | undefined
    if ('imageUrl' in body && newImageUrl && sku) {
      await syncImageToProduct(sku, newImageUrl)
    }

    // Edited Item Description (or SKU) → rewrite the lines on the Quotes already made from
    // this card, so the client's Quote / Pre Order Deposit shows the corrected text.
    let quotesUpdated: Awaited<ReturnType<typeof syncQuoteDescriptions>> = []
    const descChanged = 'description' in body && (updated as any).description !== (current as any).description
    const skuChanged = 'sku' in body && (updated as any).sku !== ((current as any).sku || '').trim()
    if (descChanged || skuChanged) {
      quotesUpdated = await syncQuoteDescriptions({
        oldSku: (current as any).sku || '',
        newSku: (updated as any).sku || '',
        description: (updated as any).description || '',
        customers: (updated as any).customers || [],
      }).catch((e) => {
        console.error('[preorder-dashboard] quote description sync failed:', e)
        return []
      })
    }

    return NextResponse.json({ ...updated, quotesUpdated })
  } catch (error) {
    console.error('Error updating preorder dashboard item:', error)
    return NextResponse.json({ error: 'Failed to update item' }, { status: 500 })
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const ok = await deleteItemById(id)
    if (!ok) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('Error deleting preorder dashboard item:', error)
    return NextResponse.json({ error: 'Failed to delete item' }, { status: 500 })
  }
}
