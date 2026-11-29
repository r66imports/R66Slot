import { NextResponse } from 'next/server'
import { blobRead, blobWrite } from '@/lib/blob-storage'
import { getRates, rateFor } from '@/lib/exchange-rates'
import { findBySkus, getSkuInfo } from '@/lib/supplier-catalogue'
import { db } from '@/lib/db'
import {
  accountById,
  calcEstRetailZAR,
  calcLandedZAR,
  DEFAULT_COSTING_ACCOUNTS,
  isLocalSupplierCurrency,
  vatPctFor,
} from '@/lib/preorder-pricing'
import type { CostingAccount, SupplierPreOrder, SupplierPreOrderStatus } from '@/types/supplier-preorder'
import type { SupplierContact } from '@/app/api/admin/supplier-contacts/route'
import { lineSku } from '@/lib/line-sku'

/**
 * Stock Purchase Analyser — builds a suggested supplier order from client
 * Supplier Pre Orders and checks it against each supplier's MOQ.
 *
 * READ ONLY. Nothing here writes a pre-order, a product or a stock figure
 * (Rule 59). The only write is the MOQ table itself (PUT).
 */

const PREORDERS_KEY = 'data/supplier-preorders.json'
const MOQ_KEY = 'data/supplier-moq.json'
const DOCS_KEY = 'data/order-documents.json'

/**
 * What to analyse:
 *   preorders — every open client request not yet placed with a supplier
 *   selected  — only the requests sent from the page
 *   sales     — most purchased items: invoice lines over a period
 *   combined  — open requests + most purchased
 */
type Source = 'preorders' | 'selected' | 'sales' | 'combined'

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
 * POST — analyse. Body: { source, ids?, months?, supplierId?, topN? }
 *   months     sales window (0 = all time), default 6
 *   supplierIds narrow to these suppliers ([] = all)
 *   topN       most purchased SKUs to take, default 50
 * Sold = invoice lines on every invoice that is not cancelled, archived
 * included — the same rule as Accounting → Profit. Service lines are skipped.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const ids: string[] = Array.isArray(body.ids) ? body.ids.filter(Boolean) : []
    const source: Source = ['preorders', 'selected', 'sales', 'combined'].includes(body.source)
      ? body.source
      : ids.length > 0
        ? 'selected'
        : 'preorders'
    const months = Math.max(0, Number(body.months ?? 6) || 0)
    const topN = Math.max(1, Math.min(500, Number(body.topN) || 50))
    // Empty = every supplier. supplierId (single) still accepted.
    const supplierFilter = new Set<string>(
      (Array.isArray(body.supplierIds) ? body.supplierIds : [body.supplierId])
        .map((v: unknown) => String(v || '').trim())
        .filter(Boolean)
    )
    const useSales = source === 'sales' || source === 'combined'

    const [all, moqs, rateData, contacts, savedAccounts, docs] = await Promise.all([
      blobRead<SupplierPreOrder[]>(PREORDERS_KEY, []),
      readMoqs(),
      getRates(),
      blobRead<SupplierContact[]>('data/supplier-contacts.json', []),
      blobRead<CostingAccount[]>('data/costing-accounts.json', []),
      // Read for every source — all-time sales also rank the top-up suggestions.
      blobRead<any[]>(DOCS_KEY, []),
    ])
    const accounts = savedAccounts.length > 0 ? savedAccounts : DEFAULT_COSTING_ACCOUNTS

    /**
     * Per-unit economics for the profit columns, from the same calculator the
     * pre order estimates use (Rule 60): landed = wholesale x rate x (1 + ship
     * + customs + handling), est. retail adds markup and VAT. A local (ZAR)
     * supplier has no import costs, so landed is the wholesale itself.
     */
    const economics = (wholesale: number, currency: string, supplierId: string, supplierName: string) => {
      const contact = (contacts || []).find((c) => c.id === supplierId)
      const account = accountById(accounts, contact?.defaultAccount)
      const rate = rateFor(rateData.rates, currency)
      const local = isLocalSupplierCurrency(currency)
      return {
        landedZAR: r2(local ? wholesale : calcLandedZAR(wholesale, rate, account)),
        estRetailZAR: r2(local ? 0 : calcEstRetailZAR(wholesale, rate, account, supplierName)),
        vatPct: vatPctFor(wholesale, account, supplierName),
      }
    }
    const live = (Array.isArray(all) ? all : []).filter((o) => !o.deletedAt)

    const inSupplier = (id: string) => supplierFilter.size === 0 || supplierFilter.has(id)
    const picked = (
      source === 'sales'
        ? []
        : source === 'selected'
          ? live.filter((o) => ids.includes(o.id) && o.status !== 'archived')
          : live.filter((o) => TO_BUY.includes(o.status))
    ).filter((o) => inSupplier(o.supplierId || ''))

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
      sold: number
      invoices: number
      lastSold: string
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
            sold: 0,
            invoices: 0,
            lastSold: '',
          })
        }
      }
    }

    // ── Most purchased: invoice lines ────────────────────────────────────────
    // soldEver (all time) ranks the top-up suggestions whatever the source.
    const soldEver: Record<string, number> = {}
    let salesInvoiceCount = 0
    let soldSkuCount = 0
    {
      const since = months > 0 ? Date.now() - months * 30.44 * 86400000 : 0
      const sold = new Map<string, { qty: number; docs: Set<string>; last: string; desc: string }>()
      const invoices = (Array.isArray(docs) ? docs : []).filter(
        (d) => d && d.type === 'invoice' && d.status !== 'cancelled'
      )
      for (const d of invoices) {
        const when = String(d.date || d.createdAt || '')
        const inWindow = !since || new Date(when).getTime() >= since
        let counted = false
        for (const li of d.lineItems || []) {
          if (li?._service) continue
          const qty = Number(li?.qty) || 0
          if (qty <= 0) continue
          const k = up(lineSku(li))
          if (!k) continue
          soldEver[k] = (soldEver[k] || 0) + qty
          if (!inWindow) continue
          counted = true
          const cur = sold.get(k) || { qty: 0, docs: new Set<string>(), last: '', desc: '' }
          cur.qty += qty
          cur.docs.add(d.docNumber || d.id)
          if (when > cur.last) cur.last = when
          if (!cur.desc) cur.desc = String(li.description || '')
          sold.set(k, cur)
        }
        if (counted) salesInvoiceCount++
      }

      if (useSales && sold.size > 0) {
        // Which supplier each sold SKU is bought from — the product's own supplier.
        const res = await db.query(
          `SELECT DISTINCT ON (UPPER(TRIM(sku))) UPPER(TRIM(sku)) AS sku,
                  TRIM(COALESCE(supplier, '')) AS supplier,
                  TRIM(COALESCE(brand, '')) AS brand,
                  TRIM(COALESCE(title, '')) AS title
             FROM products
            WHERE UPPER(TRIM(sku)) = ANY($1)
            ORDER BY UPPER(TRIM(sku)), (status = 'active') DESC, updated_at DESC NULLS LAST`,
          [[...sold.keys()]]
        )
        const prod = new Map<string, { supplier: string; brand: string; title: string }>()
        for (const r of res.rows as any[]) prod.set(r.sku, r)
        const byName = new Map((contacts || []).map((c) => [(c.name || '').trim().toLowerCase(), c]))

        const ranked = [...sold.entries()]
          .map(([sku, v]) => {
            const p = prod.get(sku)
            const contact = p?.supplier ? byName.get(p.supplier.toLowerCase()) : undefined
            return { sku, v, p, contact }
          })
          .filter((r) => inSupplier(r.contact?.id || ''))
          .sort((a, b) => b.v.qty - a.v.qty || b.v.docs.size - a.v.docs.size)
          .slice(0, topN)
        soldSkuCount = ranked.length

        for (const { sku, v, p, contact } of ranked) {
          const supplierName = contact?.name || p?.supplier || 'No supplier set'
          const key = contact?.id || `name:${supplierName.toLowerCase()}`
          let g = groups.get(key)
          if (!g) {
            g = {
              supplierId: contact?.id || '',
              supplierName,
              currency: up((contact as any)?.preferredCurrency || 'EUR'),
              orders: [],
              demand: new Map(),
            }
            groups.set(key, g)
          }
          const d = g.demand.get(sku)
          if (d) {
            d.sold += v.qty
            d.invoices += v.docs.size
            d.lastSold = v.last
          } else {
            g.demand.set(sku, {
              sku,
              brand: p?.brand || '',
              description: p?.title || v.desc,
              requested: 0,
              wholesale: 0,
              currency: up((contact as any)?.preferredCurrency || 'EUR'),
              isNewSku: false,
              clients: [],
              sold: v.qty,
              invoices: v.docs.size,
              lastSold: v.last,
            })
          }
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
    // findBySkus returns at most 1000 items, so look up in batches — NSR alone
    // has 1100+ sold-out SKUs, and one combined call silently dropped the demand
    // lines' wholesale prices (landed R0 on every Sideways best seller).
    const lookup = async (skus: string[]) => {
      const out = new Map<string, Awaited<ReturnType<typeof findBySkus>> extends Map<string, infer V> ? V : never>()
      const uniq = [...new Set(skus)]
      for (let i = 0; i < uniq.length; i += 800) {
        const part = await findBySkus(uniq.slice(i, i + 800))
        for (const [k, v] of part) out.set(k, v)
      }
      return out
    }
    const [skuInfo, demandMerged, candidateMerged] = await Promise.all([
      getSkuInfo(demandSkus),
      lookup(demandSkus),
      lookup(candidateSkus),
    ])
    const merged = new Map([...candidateMerged, ...demandMerged])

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
            ...economics(wholesale, currency, g.supplierId, g.supplierName),
            retailZAR: inf?.retailZAR || m?.retailZAR || 0,
            sku: d.sku,
            brand: d.brand || m?.brand || '',
            description: d.description || m?.description || inf?.title || '',
            imageUrl: inf?.imageUrl || m?.imageUrl || '',
            requested: d.requested,
            sold: d.sold,
            invoices: d.invoices,
            lastSold: d.lastSold,
            inStock,
            onOrder: inf?.qtyOnOrder || 0,
            // Client requests plus replacing what sold over the window, less the shelf.
            need: Math.max(0, d.requested + d.sold - inStock),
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
            ...economics(m.wholesalePrice, up(m.currency), g.supplierId, g.supplierName),
            sku: m.sku,
            brand: m.brand,
            description: m.description,
            imageUrl: m.imageUrl,
            wholesale: r2(m.wholesalePrice),
            currency: up(m.currency),
            retailZAR: m.retailZAR,
            timesRequested: askedCount[m.sku] || 0,
            soldEver: soldEver[m.sku] || 0,
          }))
          .sort(
            (a, b) =>
              b.soldEver - a.soldEver ||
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
          lines: lines.sort(
            (a, b) => b.sold - a.sold || b.requested - a.requested || a.sku.localeCompare(b.sku)
          ),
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
      mode: source,
      months,
      topN,
      requestCount: picked.length,
      salesInvoiceCount,
      soldSkuCount,
      suppliers,
      rates,
      rateFetchedAt: rateData.fetchedAt,
    })
  } catch (error) {
    console.error('Error analysing supplier pre orders:', error)
    return NextResponse.json({ error: 'Analysis failed' }, { status: 500 })
  }
}
