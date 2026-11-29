import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { db } from '@/lib/db'
import { logStockChange } from '@/lib/stock-log'
import { verifyAdminSession } from '@/lib/admin-session'
import { findLiveStaffUser } from '@/lib/admin-users'
import { canStockAdjust, STOCK_ADJUST_PERMISSIONS } from '@/lib/admin-permissions'

export const dynamic = 'force-dynamic'

// Stock Adjustment — the one screen-driven way to correct a product's QTY by hand.
//
//   count     a shelf count: SETS the qty. Logged as `stocktake`, which the Stock Audit
//             deliberately leaves out of intake — nothing arrived, the book was corrected.
//   writeoff  damaged / lost: SUBTRACTS. Also `stocktake` — a loss is not a sale, so it
//             must not read as Sold, and a negative intake row would be a reversing row.
//   received  found / received: ADDS. Logged as `manual`, which IS intake. Positive only.
//
// Negative stock is allowed and never clamped (a negative is the evidence of an
// oversell). This replaces nothing: /api/admin/stock-adjust is a separate, older tool.

type Reason = 'count' | 'writeoff' | 'received'
const REASON_LABEL: Record<Reason, string> = {
  count: 'Stocktake',
  writeoff: 'Write-off (damaged/lost)',
  received: 'Received / found',
}

// Who is asking, and which adjustment types they may use. Admin has all three; a staff
// user has the ones ticked under Settings → User Accounts → Stock Adjustments.
async function actor(): Promise<{ username: string; allowed: Reason[] } | null> {
  try {
    const v = verifyAdminSession((await cookies()).get('admin-session')?.value)
    if (!v) return null
    const all = STOCK_ADJUST_PERMISSIONS.map(p => p.reason) as Reason[]
    if (v.username === 'Admin') return { username: 'Admin', allowed: all }
    const u = await findLiveStaffUser(v.username, v.issuedAt)
    if (!u) return null
    return { username: u.username, allowed: all.filter(r => canStockAdjust('staff', u.permissions || [], r)) }
  } catch { return null }
}

// GET ?sku=X — every product record carrying that SKU (duplicates included), so the
// form adjusts the exact record rather than every row sharing the code.
export async function GET(request: NextRequest) {
  const sku = request.nextUrl.searchParams.get('sku')?.trim()
  if (!sku) return NextResponse.json({ error: 'sku required' }, { status: 400 })
  const who = await actor()
  const r = await db.query(
    `SELECT id, sku, title, COALESCE(quantity, 0) AS quantity
       FROM products WHERE LOWER(TRIM(sku)) = LOWER($1) ORDER BY id`,
    [sku]
  )
  return NextResponse.json({
    products: r.rows.map(p => ({ id: String(p.id), sku: p.sku, title: p.title, quantity: Number(p.quantity) })),
    allowed: who?.allowed ?? [],
  })
}

// POST { productId, reason, qty, note? }
//   reason=count    → qty is the shelf count (0 or more)
//   reason=writeoff → qty is units lost (1 or more)
//   reason=received → qty is units received (1 or more)
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const productId = String(body.productId ?? '').trim()
    const reason = body.reason as Reason
    const qty = Number(body.qty)
    const note = String(body.note ?? '').trim().slice(0, 300)
    const docRef = String(body.docRef ?? '').trim().slice(0, 40)

    if (!productId) return NextResponse.json({ error: 'productId required' }, { status: 400 })
    if (!(reason in REASON_LABEL)) return NextResponse.json({ error: 'reason must be count, writeoff or received' }, { status: 400 })
    if (!Number.isInteger(qty)) return NextResponse.json({ error: 'qty must be a whole number' }, { status: 400 })
    if (reason === 'count' && qty < 0) return NextResponse.json({ error: 'A shelf count cannot be negative' }, { status: 400 })
    if (reason !== 'count' && qty < 1) return NextResponse.json({ error: 'Enter 1 or more units' }, { status: 400 })

    const who = await actor()
    if (!who) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!who.allowed.includes(reason)) {
      return NextResponse.json({ error: `Your account may not make a ${REASON_LABEL[reason]} adjustment — ask Admin to tick it under User Accounts` }, { status: 403 })
    }

    const setExpr =
      reason === 'count' ? '$2::int'
      : reason === 'writeoff' ? 'COALESCE(products.quantity, 0) - $2::int'
      : 'COALESCE(products.quantity, 0) + $2::int'

    // prev is a plain snapshot read, deliberately WITHOUT "FOR UPDATE": a locking read
    // follows the row to its newest version and would hand back the post-write qty.
    const result = await db.query(
      `WITH prev AS (SELECT COALESCE(quantity, 0) AS q FROM products WHERE id = $1)
       UPDATE products SET quantity = ${setExpr}, updated_at = NOW()
        WHERE id = $1
       RETURNING sku, title, COALESCE(quantity, 0) AS quantity, (SELECT q FROM prev) AS prev_quantity`,
      [productId, qty]
    )
    if (result.rowCount === 0) return NextResponse.json({ error: 'Product not found' }, { status: 404 })

    const row = result.rows[0]
    const qtyBefore = Number(row.prev_quantity)
    const qtyAfter = Number(row.quantity)
    const user = who.username
    const date = new Date().toISOString().slice(0, 10)

    if (qtyAfter !== qtyBefore && row.sku) {
      await logStockChange({
        sku: String(row.sku).trim(),
        changeQty: qtyAfter - qtyBefore,
        qtyBefore,
        qtyAfter,
        source: reason === 'received' ? 'manual' : 'stocktake',
        reference: `${REASON_LABEL[reason]} ${date}${docRef ? ` · ${docRef}` : ''}`.slice(0, 60),
        notes: [note, user ? `by ${user}` : ''].filter(Boolean).join(' — ') || undefined,
      })
    }

    return NextResponse.json({ ok: true, sku: row.sku, title: row.title, qtyBefore, qtyAfter })
  } catch (err: any) {
    console.error('[stock-adjustment]', err)
    return NextResponse.json({ error: err?.message || 'Adjustment failed' }, { status: 500 })
  }
}
