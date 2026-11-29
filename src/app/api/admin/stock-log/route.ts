import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

// GET /api/admin/stock-log[?sku=X] — read-only view of stock_audit_log for the Stock
// Audit "Adjustment History" tab. Writes go through logStockChange only.
export async function GET(request: NextRequest) {
  try {
    const sku = request.nextUrl.searchParams.get('sku')?.trim().toUpperCase()
    const result = sku
      ? await db.query(`SELECT * FROM stock_audit_log WHERE UPPER(sku) = $1 ORDER BY created_at DESC, id DESC LIMIT 500`, [sku])
      : await db.query(`SELECT * FROM stock_audit_log ORDER BY created_at DESC, id DESC LIMIT 1000`)
    return NextResponse.json(result.rows)
  } catch (err: any) {
    // No table yet means nothing has been logged — an empty history, not an error.
    console.error('[stock-log]', err?.message)
    return NextResponse.json([])
  }
}
