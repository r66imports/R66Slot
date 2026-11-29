import { NextResponse } from 'next/server'
import { blobRead, blobWrite } from '@/lib/blob-storage'
import { getRates, rateFor } from '@/lib/exchange-rates'
import { findBySkus, getSkuInfo } from '@/lib/supplier-catalogue'
import { db } from '@/lib/db'
import type { SupplierPreOrder, SupplierPreOrderStatus } from '@/types/supplier-preorder'
import type { SupplierContact } from '@/app/api/admin/supplier-contacts/route'

/**
 * Stock Purchase Analyser — builds a suggested supplier order from client
 * Supplier Pre Orders and checks it against each supplier's MOQ.
 *
 * READ ONLY. Nothing here writes a pre-order, a product or a stock figure
 * (Rule 59). The only write is the MOQ table itself (PUT).
 */

const PREORDERS_KEY = 'data/supplier-preorders.json'
const MOQ_KEY = 'data/supplier-moq.json'

/** value = wholesale cost must reach `amount` in `currency`; units = total qty must reach `amount`. */
type MoqRule = {
  supplierId: string
  supplierName: string
  basis: 'value' | 'units'
  amount: number
  currency: string
  /** What a unit is, for the units basis — e.g. "livery cars". */
  unitLabel?: string
}

const DEFAULT_MOQS: MoqRule[] = [
  { supplierId: 'sc-1', supplierName: 'NSR', basis: 'value', amount: 500, currency: 'EUR' },
  { supplierId: 'sc-1789771657724', supplierName: 'Revo Spares/BRM', basis: 'value', amount: 500, currency: 'EUR' },
  { supplierId: 'sc-4', supplierName: 'Sideways', basis: 'value', amount: 1000, currency: 'EUR' },
  { supplierId: 'sc-2', supplierName: 'Revo Slot', basis: 'units', amount: 24, currency: '', unitLabel: 'livery cars' },
]

/** Still being gathered — not yet placed with the supplier, so still to be bought. */
const TO_BUY: SupplierPreOrderStatus[] = ['submitted', 'reviewed', 'quoted']

const up = (s: string) => (s || '').trim().toUpperCase()
const r2 = (n: number) => Math.round(n * 100) / 100

async function readMoqs(): Promise<MoqRule[]> {
  const saved = await blobRead<MoqRule[] | null>(MOQ_KEY, null)
  return Array.isArray(saved) ? saved : DEFAULT_MOQS
}

// GET — MOQ table and the supplier list to pick from.
export async function GET() {
  const [moqs, contacts] = await Promise.all([
    readMoqs(),
    blobRead<SupplierContact[]>('data/supplier-contacts.json', []),
  ])
  return NextResponse.json({
    moqs,
    suppliers: (contacts || []).map((c: any) => ({
      id: c.id,
      name: c.name || c.companyName || c.id,
      currency: (c.preferredCurrency || 'EUR').toUpperCase(),
    })),
  })
}

// PUT — replace the MOQ table. Body: { moqs: MoqRule[] }
export async function PUT(request: Request) {
  try {
    const body = await request.json()
    const list: MoqRule[] = (Array.isArray(body.moqs) ? body.moqs : [])
      .map((m: any) => ({
        supplierId: String(m.supplierId || '').trim(),
        supplierName: String(m.supplierName || '').trim(),
        basis: m.basis === 'units' ? 'units' : 'value',
        amount: Math.max(0, Number(m.amount) || 0),
        currency: m.basis === 'units' ? '' : up(m.currency || 'EUR'),
        unitLabel: m.basis === 'units' ? String(m.unitLabel || 'units').trim() : undefined,
      }))
      .filter((m: MoqRule) => m.supplierId && m.amount > 0)
    await blobWrite(MOQ_KEY, list)
    return NextResponse.json({ ok: true, moqs: list })
  } catch (error) {
    console.error('Error saving supplier MOQs:', error)
    return NextResponse.json({ error: 'Could not save MOQs' }, { status: 500 })
  }
}

/**
 * POST — analyse. Body: { ids?: string[] }
 *   no ids  → every open request not yet placed with a supplier (submitted/reviewed/quoted)
 *   ids     → exactly those requests (archived and binned ones are skipped)
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const ids: string[] = Array.isArray(body.ids) ? body.ids.filter(Boolean) : []
    const mode: 'all' | 'selected' = ids.length > 0 ? 'selected' : 'all'

    const [all, moqs, rateData] = await Promise.all([
      blobRead<SupplierPreOrder[]>(PREORDERS_KEY, []),
      readMoqs(),
      getRates(),
    ])
    const live = (Array.isArray(all) ? all : []).filter((o) => !o.deletedAt)

    const picked =
      mode === 'all'
        ? live.filter((o) => TO_BUY.includes(o.status))
        : live.filter((o) => ids.includes(o.id) && o.status !== 'archived')

    // How often each SKU has ever been asked for (all live requests, archived
    // included) — what clients come back for ranks first among top-ups.
    const askedCount: Record<string, number> = {}
    for (const o of live) {
      for (const l of o.lines || []) {
        if (l.status === 'rejected') continue
        const k = up(l.sku)
        if (k) askedCount[k] = (askedCount[k] || 0) + 1
      }
    }

    // Group demand by supplier, then by SKU.
    type Demand = {
      sku: string
      brand: string
      description: string
      requested: number
      wholesale: number
      currency: string
      isNewSku: boolean
      clients: { ref: string; clientName: string; qty: number }[]
    }
    type Group = {
      supplierId: string
      supplierName: string
      currency: string
      orders: { id: string; ref: string; clientName: string; status: string; lines: number }[]
      demand: Map<string, Demand>
    }
    const groups = new Map<string, Group>()
    for (const o of picked) {
      const key = o.supplierId || `name:${(o.supplierName || '').toLowerCase()}`
      let g = groups.get(key)
      if (!g) {
        g = {
          supplierId: o.supplierId || '',
          supplierName: o.supplierName || 'Unknown supplier',
          currency: up(o.currency || 'EUR'),
          orders: [],
          demand: new Map(),
        }
        groups.set(key, g)
      }
      const kept = (o.lines || []).filter((l) => l.status !== 'rejected' && (Number(l.qty) || 0) > 0)
      g.orders.push({ id: o.id, ref: o.ref, clientName: o.clientName, status: o.status, lines: kept.length })
      for (const l of kept) {
        const k = up(l.sku)
        if (!k) continue
        const qty = Number(l.qty) || 0
        const d = g.demand.get(k)
        if (d) {
          d.requested += qty
          if (!d.wholesale && l.wholesalePrice) {
            d.wholesale = Number(l.wholesalePrice) || 0
            d.currency = up(l.currency || o.currency)
          }
          d.clients.push({ ref: o.ref, clientName: o.clientName, qty })
        } else {
          g.demand.set(k, {
            sku: k,
            brand: l.brand || '',
            description: l.description || '',
            requested: qty,
            wholesale: Number(l.wholesalePrice) || 0,
            currency: up(l.currency || o.currency || 'EUR'),
            isNewSku: !!l.isNewSku,
            clients: [{ ref: o.ref, clientName: o.clientName, qty }],
          })
        }
      }
    }

    // Top-up candidates: sold-out SKUs we carry for each supplier.
    const groupList = [...groups.values()]
    const supplierNames = [...new Set(groupList.map((g) => g.supplierName.toLowerCase()))]
    const soldOut: Record<string, string[]> = {}
    if (supplierNames.length > 0) {
      const res = await db.query(
        `SELECT UPPER(TRIM(sku)) AS sku, LOWER(TRIM(supplier)) AS supplier
           FROM products
          WHERE status = 'active' AND sku IS NOT NULL AND TRIM(sku) <> ''
            AND COALESCE(quantity, 0) <= 0
            AND LOWER(TRIM(supplier)) = ANY($1)`,
        [supplierNames]
      )
      for (const row of res.rows as { sku: string; supplier: string }[]) {
        ;(soldOut[row.supplier] ||= []).push(row.sku)
      }
    }

    const demandSkus = groupList.flatMap((g) => [...g.demand.keys()])
    const candidateSkus = Object.values(soldOut).flat()
    const [skuInfo, merged] = await Promise.all([
      getSkuInfo(demandSkus),
      findBySkus([...demandSkus, ...candidateSkus]),
    ])

    const suppliers = groupList
      .map((g) => {
        const rule =
          moqs.find((m) => g.supplierId && m.supplierId === g.supplierId) ||
          moqs.find((m) => m.supplierName.toLowerCase() === g.supplierName.toLowerCase()) ||
          null

        const lines = [...g.demand.values()].map((d) => {
          const inf = skuInfo[d.sku]
          const m = merged.get(d.sku)
          const wholesale = d.wholesale || m?.wholesalePrice || 0
          const currency = d.wholesale ? d.currency : up(m?.currency || d.currency)
          const inStock = Math.max(0, inf?.qtyAvailable || 0)
          return {
            sku: d.sku,
            brand: d.brand || m?.brand || '',
            description: d.description || m?.description || inf?.title || '',
            imageUrl: inf?.imageUrl || m?.imageUrl || '',
            requested: d.requested,
            inStock,
            onOrder: inf?.qtyOnOrder || 0,
            need: Math.max(0, d.requested - inStock),
            wholesale: r2(wholesale),
            currency,
            isNewSku: d.isNewSku,
            clients: d.clients,
          }
        })

        const demandSet = new Set(lines.map((l) => l.sku))
        const candidates = (soldOut[g.supplierName.toLowerCase()] || [])
          .filter((sku) => !demandSet.has(sku))
          .map((sku) => merged.get(sku))
          .filter((m): m is NonNullable<typeof m> => !!m && m.wholesalePrice > 0)
          .map((m) => ({
            sku: m.sku,
            brand: m.brand,
            description: m.description,
            imageUrl: m.imageUrl,
            wholesale: r2(m.wholesalePrice),
            currency: up(m.currency),
            retailZAR: m.retailZAR,
            timesRequested: askedCount[m.sku] || 0,
          }))
          .sort(
            (a, b) =>
              b.timesRequested - a.timesRequested ||
              b.retailZAR - a.retailZAR ||
              a.sku.localeCompare(b.sku)
          )
          .slice(0, 150)

        return {
          supplierId: g.supplierId,
          supplierName: g.supplierName,
          currency: g.currency,
          moq: rule,
          orders: g.orders,
          lines: lines.sort((a, b) => a.sku.localeCompare(b.sku)),
          candidates,
        }
      })
      .sort((a, b) => a.supplierName.localeCompare(b.supplierName))

    // Rates as ZAR per unit, so the page can convert any currency into the MOQ's.
    const codes = new Set<string>(['EUR', 'USD', 'GBP', 'ZAR'])
    for (const s of suppliers) {
      codes.add(s.currency)
      if (s.moq?.currency) codes.add(s.moq.currency)
      for (const l of s.lines) codes.add(l.currency)
      for (const c of s.candidates) codes.add(c.currency)
    }
    const rates: Record<string, number> = {}
    for (const c of codes) if (c) rates[c] = rateFor(rateData.rates, c)

    return NextResponse.json({
      mode,
      requestCount: picked.length,
      suppliers,
      rates,
      rateFetchedAt: rateData.fetchedAt,
    })
  } catch (error) {
    console.error('Error analysing supplier pre orders:', error)
    return NextResponse.json({ error: 'Analysis failed' }, { status: 500 })
  }
}
