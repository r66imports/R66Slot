import { NextResponse } from 'next/server'
import { blobRead } from '@/lib/blob-storage'
import { normalizeSku, skuKey, splitLineDescription } from '@/lib/line-sku'

const ACTIVE_STATUSES = new Set(['draft', 'sent', 'accepted', 'pending', 'active', 'processing'])

function skuFromDescription(description: string): string {
  // "SKU – Title" via the shared reader; a description with no SKU prefix reserves nothing.
  const s = splitLineDescription(description)
  return s.hasSeparator ? s.sku : ''
}

export async function GET() {
  const docs = await blobRead<any[]>('data/order-documents.json', [])
  const reserved: Record<string, number> = {}

  for (const doc of docs) {
    if (doc.type !== 'salesorder') continue
    if (!ACTIVE_STATUSES.has((doc.status || '').toLowerCase())) continue
    for (const item of doc.lineItems || []) {
      // SKU is embedded in description as "SKU – Title"; item.sku may also be set directly
      const sku = skuKey(normalizeSku(item.sku) || skuFromDescription(item.description || ''))
      if (!sku) continue
      reserved[sku] = (reserved[sku] || 0) + (Number(item.qty) || 0)
    }
  }

  return NextResponse.json(reserved)
}
