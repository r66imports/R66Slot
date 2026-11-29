'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatZAR } from '@/lib/preorder-pricing'

/**
 * Stock Purchase Analyser — pop-up on /admin/supplier-preorders.
 *
 * Two ways to collect data:
 *   1. Calculate All  — every open request not yet placed with a supplier.
 *   2. Selected       — only the pre orders sent to the analyser from the page.
 *
 * Groups demand per supplier, compares the order cost (wholesale, supplier
 * currency) against that supplier's MOQ and suggests sold-out SKUs to top the
 * order up to it. Read only — nothing here writes a pre order or stock.
 */

type MoqRule = {
  supplierId: string
  supplierName: string
  basis: 'value' | 'units'
  amount: number
  currency: string
  unitLabel?: string
}

type DemandLine = {
  sku: string
  brand: string
  description: string
  imageUrl: string
  requested: number
  inStock: number
  onOrder: number
  need: number
  wholesale: number
  currency: string
  isNewSku: boolean
  clients: { ref: string; clientName: string; qty: number }[]
  /** Qty on invoices in the chosen window (sales sources only). */
  sold: number
  invoices: number
  lastSold: string
  /** products.price — 0 when never priced or never carried. */
  retailZAR: number
} & Econ

/** Per-unit ZAR economics from the server (Rule 60 calculator). */
type Econ = { landedZAR: number; estRetailZAR: number; vatPct: number }

type Candidate = {
  sku: string
  brand: string
  description: string
  imageUrl: string
  wholesale: number
  currency: string
  retailZAR: number
  timesRequested: number
  /** All-time qty sold — ranks the suggestions. */
  soldEver: number
} & Econ

type SupplierResult = {
  supplierId: string
  supplierName: string
  currency: string
  moq: MoqRule | null
  orders: { id: string; ref: string; clientName: string; status: string; lines: number }[]
  lines: DemandLine[]
  candidates: Candidate[]
}

type Source = 'preorders' | 'selected' | 'sales' | 'combined'

const SOURCE_LABEL: Record<Source, string> = {
  preorders: 'All open Supplier Pre Orders',
  selected: 'Selected Supplier Pre Orders',
  sales: 'Most purchased items (sales history)',
  combined: 'Open Pre Orders + Most purchased',
}

type Analysis = {
  mode: Source
  months: number
  topN: number
  requestCount: number
  salesInvoiceCount: number
  soldSkuCount: number
  suppliers: SupplierResult[]
  rates: Record<string, number>
  rateFetchedAt: string
}

const SYMBOL: Record<string, string> = { EUR: '€', USD: '$', GBP: '£', ZAR: 'R' }

function fmtMoney(n: number, cur: string): string {
  const v = Number.isFinite(n) ? n : 0
  const body = v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  const sym = SYMBOL[(cur || '').toUpperCase()]
  return sym ? `${sym}${body}` : `${cur} ${body}`
}

const keyOf = (s: SupplierResult) => s.supplierId || s.supplierName

type UnitProfit = { retail: number; basis: string; sell: number; revenue: number; landed: number; profit: number } | null

/** Landed / Retail / Sell / Est. Profit cells for one row. */
function ProfitCells({ u, q, compact }: { u: UnitProfit; q: number; compact?: boolean }) {
  const pad = compact ? 'px-2 py-1' : 'px-3 py-1.5'
  if (!u) {
    return (
      <>
        <td className={`${pad} text-right text-gray-400`}>—</td>
        <td className={`${pad} text-right text-gray-400`}>—</td>
        <td className={`${pad} text-right text-gray-400`}>—</td>
        <td className={`${pad} text-right text-amber-700 text-xs whitespace-nowrap`}>no cost/price</td>
      </>
    )
  }
  const line = q * u.profit
  return (
    <>
      <td className={`${pad} text-right whitespace-nowrap`}>{formatZAR(u.landed)}</td>
      <td className={`${pad} text-right whitespace-nowrap`} title={u.basis === 'retail' ? 'Shelf price' : 'Est. Retail — never priced on the shelf'}>
        {formatZAR(u.retail)}
        {u.basis === 'estimate' && <span className="text-[10px] text-gray-500"> est</span>}
      </td>
      <td className={`${pad} text-right whitespace-nowrap`}>{formatZAR(u.sell)}</td>
      <td className={`${pad} text-right whitespace-nowrap font-medium ${line >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
        {formatZAR(line)}
      </td>
    </>
  )
}

interface Props {
  open: boolean
  onClose: () => void
  /** Pre orders sent from the page. Empty = nothing selected. */
  selectedIds: string[]
  selectedRefs: string[]
  onClearSelected: () => void
  /** Called after a supplier order is created, so the page can reload. */
  onOrdered?: () => void
}

export default function StockPurchaseAnalyser({
  open,
  onClose,
  selectedIds,
  selectedRefs,
  onClearSelected,
  onOrdered,
}: Props) {
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [deductStock, setDeductStock] = useState(true)
  /** Data to analyse — picked from the dropdown, then GO. */
  const [source, setSource] = useState<Source>('preorders')
  const [months, setMonths] = useState(6)
  const [topN, setTopN] = useState(50)
  /** Suppliers to include — empty = all. */
  const [supplierPick, setSupplierPick] = useState<string[]>([])
  const [supplierMenu, setSupplierMenu] = useState(false)
  /** Est. profit: sell at Retail less this %. */
  const [discountPct, setDiscountPct] = useState(20)
  const [profitExVat, setProfitExVat] = useState(true)
  /** Per supplier: SKU → order qty for demand lines (overrides the default). */
  const [qtyEdits, setQtyEdits] = useState<Record<string, Record<string, number>>>({})
  /** Per supplier: SKU → qty of suggested top-up items. */
  const [topups, setTopups] = useState<Record<string, Record<string, number>>>({})
  const [showMoq, setShowMoq] = useState(false)
  const [moqs, setMoqs] = useState<MoqRule[]>([])
  const [supplierList, setSupplierList] = useState<{ id: string; name: string; currency: string }[]>([])
  const [moqNote, setMoqNote] = useState('')
  const [moreFor, setMoreFor] = useState<string | null>(null)
  /** Send-to-supplier-order panel: which supplier card has it open, and its form. */
  const [sendFor, setSendFor] = useState<string | null>(null)
  const [sendMode, setSendMode] = useState<'new' | 'existing'>('new')
  const [sendRef, setSendRef] = useState('')
  const [sendName, setSendName] = useState('')
  const [markOrdered, setMarkOrdered] = useState(true)
  const [sending, setSending] = useState(false)
  const [sendNote, setSendNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  /** Supplier card key → ref it was sent to, for the "Sent" badge. */
  const [sentTo, setSentTo] = useState<Record<string, string>>({})
  const [openOrders, setOpenOrders] = useState<{ ref: string; name: string; supplierId: string; supplierName: string; lines: number }[]>([])

  const loadOpenOrders = useCallback(async () => {
    const res = await fetch('/api/admin/supplier-orders')
    if (!res.ok) return
    const lines: any[] = await res.json()
    const map = new Map<string, { ref: string; name: string; supplierId: string; supplierName: string; lines: number }>()
    for (const l of lines) {
      if (!l.supplierOrderRef) continue
      const cur = map.get(l.supplierOrderRef)
      if (cur) cur.lines++
      else map.set(l.supplierOrderRef, { ref: l.supplierOrderRef, name: l.supplierOrderName || l.supplierOrderRef, supplierId: l.supplierId || '', supplierName: l.supplierName || '', lines: 1 })
    }
    setOpenOrders([...map.values()])
  }, [])

  const loadMoqs = useCallback(async () => {
    const res = await fetch('/api/admin/supplier-preorders/analyse')
    if (res.ok) {
      const d = await res.json()
      setMoqs(d.moqs || [])
      setSupplierList(d.suppliers || [])
    }
  }, [])

  useEffect(() => {
    if (open) loadMoqs()
  }, [open, loadMoqs])

  const convert = useCallback(
    (amount: number, from: string, to: string) => {
      if (!analysis) return 0
      const f = (from || '').toUpperCase()
      const t = (to || '').toUpperCase()
      if (f === t) return amount
      const rf = analysis.rates[f] || 0
      const rt = analysis.rates[t] || 0
      if (!rf || !rt) return 0
      return (amount * rf) / rt
    },
    [analysis]
  )

  const defaultQty = useCallback(
    (l: DemandLine) => (deductStock ? l.need : l.requested + l.sold),
    [deductStock]
  )

  /** One unit of a line in the MOQ's terms — cost in the MOQ currency, or 1 for a units MOQ. */
  const unitStep = useCallback(
    (s: SupplierResult, wholesale: number, currency: string) =>
      !s.moq ? 0 : s.moq.basis === 'units' ? 1 : convert(wholesale, currency, s.moq.currency),
    [convert]
  )

  /**
   * MOQ is the minimum AND the ceiling (user, 28 Nov 2026): an order that
   * would go over it is trimmed to fit. Client requests are kept first; best
   * sellers share what budget is left in proportion to their need, and any
   * remainder goes one unit at a time to the top sellers. Lines with no cost
   * cannot be measured, so they keep their full qty (and are flagged).
   */
  const fitted = useMemo(() => {
    const out: Record<string, Record<string, number>> = {}
    if (!analysis) return out
    for (const s of analysis.suppliers) {
      if (!s.moq || s.moq.amount <= 0) continue
      const map: Record<string, number> = {}
      let budget = s.moq.amount
      const items = s.lines
        .map((l) => ({ sku: l.sku, need: defaultQty(l), unit: unitStep(s, l.wholesale, l.currency), client: l.clients.length > 0 }))
        .filter((it) => it.need > 0)
      for (const it of items) if (!(it.unit > 0)) map[it.sku] = it.need
      for (const group of [items.filter((i) => i.client && i.unit > 0), items.filter((i) => !i.client && i.unit > 0)]) {
        const total = group.reduce((n, i) => n + i.need * i.unit, 0)
        if (total <= budget + 0.0001) {
          for (const i of group) map[i.sku] = i.need
          budget -= total
          continue
        }
        const f = budget > 0 && total > 0 ? budget / total : 0
        for (const i of group) {
          map[i.sku] = Math.floor(i.need * f)
          budget -= map[i.sku] * i.unit
        }
        for (let changed = true; changed; ) {
          changed = false
          for (const i of group) {
            if (map[i.sku] < i.need && i.unit <= budget + 0.0001) {
              map[i.sku]++
              budget -= i.unit
              changed = true
            }
          }
        }
      }
      out[keyOf(s)] = map
    }
    return out
  }, [analysis, defaultQty, unitStep])

  /**
   * Per-unit profit if sold at Retail less discountPct. Retail = shelf price,
   * else Est. Retail. Ex VAT takes the VAT out of the selling price first.
   * null when there is no landed cost or no price to sell at.
   */
  const unitProfit = useCallback(
    (it: { retailZAR: number } & Econ) => {
      const retail = it.retailZAR > 0 ? it.retailZAR : it.estRetailZAR
      if (!(retail > 0) || !(it.landedZAR > 0)) return null
      const sell = retail * (1 - discountPct / 100)
      const revenue = profitExVat ? sell / (1 + (it.vatPct || 0) / 100) : sell
      return { retail, basis: it.retailZAR > 0 ? 'retail' : 'estimate', sell, revenue, landed: it.landedZAR, profit: revenue - it.landedZAR }
    },
    [discountPct, profitExVat]
  )

  const orderQty = useCallback(
    (s: SupplierResult, l: DemandLine) => {
      const e = qtyEdits[keyOf(s)]?.[l.sku]
      if (e !== undefined) return e
      const f = fitted[keyOf(s)]?.[l.sku]
      return f !== undefined ? f : defaultQty(l)
    },
    [qtyEdits, fitted, defaultQty]
  )

  /** Totals for one supplier: cost in its own currency, progress in the MOQ's terms. */
  const totalsFor = useCallback(
    (s: SupplierResult, topupMap: Record<string, number> = topups[keyOf(s)] || {}) => {
      const moqCur = s.moq?.basis === 'value' ? s.moq.currency : s.currency
      let demandCost = 0
      let demandUnits = 0
      let unpriced = 0
      let revenue = 0
      let landed = 0
      let noProfit = 0
      const addProfit = (it: { retailZAR: number } & Econ, q: number) => {
        if (!q) return
        const u = unitProfit(it)
        if (!u) { noProfit++; return }
        revenue += q * u.revenue
        landed += q * u.landed
      }
      for (const l of s.lines) {
        const q = orderQty(s, l)
        demandUnits += q
        addProfit(l, q)
        if (q > 0 && !l.wholesale) unpriced++
        demandCost += convert(q * l.wholesale, l.currency, moqCur)
      }
      let topupCost = 0
      let topupUnits = 0
      for (const c of s.candidates) {
        const q = topupMap[c.sku] || 0
        if (!q) continue
        addProfit(c, q)
        topupUnits += q
        topupCost += convert(q * c.wholesale, c.currency, moqCur)
      }
      const totalCost = demandCost + topupCost
      const totalUnits = demandUnits + topupUnits
      const progress = s.moq ? (s.moq.basis === 'value' ? totalCost : totalUnits) : 0
      const demandProgress = s.moq ? (s.moq.basis === 'value' ? demandCost : demandUnits) : 0
      const shortfall = s.moq ? Math.max(0, s.moq.amount - progress) : 0
      const overBy = s.moq ? Math.max(0, progress - s.moq.amount) : 0
      const over = overBy > 0.005
      // Met once nothing else fits in the gap — the order can rarely land on the exact cent.
      const fits = (w: number, c: string) => {
        const st = unitStep(s, w, c)
        return st > 0 && st <= shortfall + 0.0001
      }
      const met =
        !!s.moq &&
        !over &&
        (shortfall <= 0.0001 ||
          !(s.lines.some((l) => fits(l.wholesale, l.currency)) || s.candidates.some((c) => fits(c.wholesale, c.currency))))
      return {
        overBy,
        over,
        met,
        moqCur,
        demandCost,
        demandUnits,
        topupCost,
        topupUnits,
        totalCost,
        totalUnits,
        progress,
        demandProgress,
        shortfall,
        unpriced,
        totalZAR: convert(totalCost, moqCur, 'ZAR'),
        revenue,
        landed,
        profit: revenue - landed,
        margin: revenue > 0 ? ((revenue - landed) / revenue) * 100 : 0,
        noProfit,
      }
    },
    [topups, orderQty, convert, unitProfit, unitStep]
  )

  /** Suggest top-ups: one of each sold-out SKU, best sellers first, until the MOQ is met. */
  const autoFill = useCallback(
    (s: SupplierResult) => {
      if (!s.moq || s.candidates.length === 0) {
        setTopups((t) => ({ ...t, [keyOf(s)]: {} }))
        return
      }
      const base = totalsFor(s, {})
      let short = base.shortfall
      const map: Record<string, number> = {}
      // Never past the MOQ — a top-up is added only when it still fits the gap.
      for (let round = 0, added = true; round < 50 && added && short > 0.0001; round++) {
        added = false
        for (const c of s.candidates) {
          const step = unitStep(s, c.wholesale, c.currency)
          if (step <= 0 || step > short + 0.0001) continue
          map[c.sku] = (map[c.sku] || 0) + 1
          short -= step
          added = true
        }
      }
      setTopups((t) => ({ ...t, [keyOf(s)]: map }))
    },
    [totalsFor, unitStep]
  )

  /**
   * Fit to MOQ: drop hand edits so the trimmed allocation applies, then refill
   * top-ups once that render has landed (autoFill must see the new quantities).
   */
  const [refit, setRefit] = useState<string[]>([])
  const fitToMoq = (s: SupplierResult) => {
    const k = keyOf(s)
    setQtyEdits((m) => {
      const { [k]: _drop, ...rest } = m
      return rest
    })
    setTopups((m) => ({ ...m, [k]: {} }))
    setRefit([k])
  }
  useEffect(() => {
    if (!analysis || refit.length === 0) return
    for (const s of analysis.suppliers) if (refit.includes(keyOf(s))) autoFill(s)
    setRefit([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refit])

  /** Runs the analysis for the chosen data source. `over` lets a caller run before state settles. */
  const run = useCallback(
    async (over?: Partial<{ source: Source; ids: string[] }>) => {
      const src = over?.source || source
      const ids = over?.ids || selectedIds
      if (src === 'selected' && ids.length === 0) {
        setError('No pre orders selected — tick them on the page or use 📊 Analyse on one.')
        return
      }
      setLoading(true)
      setError('')
      try {
        const res = await fetch('/api/admin/supplier-preorders/analyse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: src,
            ids: src === 'selected' ? ids : [],
            months,
            topN,
            supplierIds: src === 'selected' ? [] : supplierPick,
          }),
        })
        const d = await res.json()
        if (!res.ok) throw new Error(d.error || 'Analysis failed')
        setAnalysis(d)
        setQtyEdits({})
        setTopups({})
      } catch (e: any) {
        setError(e.message || 'Analysis failed')
      } finally {
        setLoading(false)
      }
    },
    [source, selectedIds, months, topN, supplierPick]
  )

  // Auto-suggest once each fresh analysis arrives.
  useEffect(() => {
    if (!analysis) return
    for (const s of analysis.suppliers) autoFill(s)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis])

  // Opening with pre orders sent from the page analyses those straight away.
  useEffect(() => {
    if (open && selectedIds.length > 0) {
      setSource('selected')
      run({ source: 'selected', ids: selectedIds })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedIds.join(',')])

  const grand = useMemo(() => {
    if (!analysis) return null
    let zar = 0
    let revenue = 0
    let profit = 0
    let met = 0
    let withMoq = 0
    for (const s of analysis.suppliers) {
      const t = totalsFor(s)
      zar += t.totalZAR
      revenue += t.revenue
      profit += t.profit
      if (s.moq) {
        withMoq++
        if (t.met) met++
      }
    }
    return { zar, revenue, profit, met, withMoq }
  }, [analysis, totalsFor])

  const orderRows = (s: SupplierResult) => {
    const rows: { sku: string; description: string; brand: string; qty: number; unit: number; currency: string; kind: string; notes: string; item: { retailZAR: number } & Econ }[] = []
    const curNote = (c: string) => (c && c !== s.currency ? `Price in ${c}` : '')
    for (const l of s.lines) {
      const q = orderQty(s, l)
      if (q <= 0) continue
      const notes = [
        l.clients.length ? `Clients: ${l.clients.map((c) => `${c.ref} ×${c.qty}`).join(', ')}` : '',
        l.sold ? `Best seller: sold ${l.sold}` : '',
        l.isNewSku ? 'Client-entered SKU — confirm with supplier' : '',
        curNote(l.currency),
      ].filter(Boolean).join(' · ')
      rows.push({ sku: l.sku, description: l.description, brand: l.brand, qty: q, unit: l.wholesale, currency: l.currency, kind: l.clients.length ? 'Client' : 'Best seller', notes, item: l })
    }
    const map = topups[keyOf(s)] || {}
    for (const c of s.candidates) {
      if (!map[c.sku]) continue
      const notes = ['Top-up to MOQ', curNote(c.currency)].filter(Boolean).join(' · ')
      rows.push({ sku: c.sku, description: c.description, brand: c.brand, qty: map[c.sku], unit: c.wholesale, currency: c.currency, kind: 'Top-up', notes, item: c })
    }
    return rows
  }

  const openSend = (s: SupplierResult) => {
    setSendFor(keyOf(s))
    setSendMode('new')
    setSendRef('')
    setSendName('')
    setMarkOrdered(true)
    setSendNote(null)
    loadOpenOrders()
  }

  const sendToSupplierOrder = async (s: SupplierResult) => {
    const rows = orderRows(s)
    if (rows.length === 0) {
      setSendNote({ kind: 'err', text: 'Nothing to order — every Order Qty is 0.' })
      return
    }
    if (sendMode === 'existing' && !sendRef) {
      setSendNote({ kind: 'err', text: 'Pick an order to add to.' })
      return
    }
    const target = sendMode === 'existing' ? sendRef : 'a new supplier order'
    if (!window.confirm(`Send ${rows.length} line${rows.length === 1 ? '' : 's'} to ${s.supplierName} on ${target}?`)) return
    setSending(true)
    setSendNote(null)
    try {
      const res = await fetch('/api/admin/supplier-preorders/analyse/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierId: s.supplierId,
          supplierName: s.supplierName,
          mode: sendMode,
          supplierOrderRef: sendMode === 'existing' ? sendRef : undefined,
          supplierOrderName: sendMode === 'new' ? sendName : undefined,
          lines: rows.map((r) => ({ sku: r.sku, description: r.description, brand: r.brand, qty: r.qty, price: r.unit, currency: r.currency, notes: r.notes })),
          preOrderIds: s.orders.map((o) => o.id),
          markOrdered,
        }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Failed to create the supplier order')
      setSentTo((m) => ({ ...m, [keyOf(s)]: d.supplierOrderRef }))
      setSendNote({
        kind: 'ok',
        text: `${d.linesAdded} line${d.linesAdded === 1 ? '' : 's'} sent to ${d.supplierOrderRef}${d.preOrdersMarked?.length ? ` · ${d.preOrdersMarked.join(', ')} marked Ordered` : ''}.`,
      })
      onOrdered?.()
    } catch (e: any) {
      setSendNote({ kind: 'err', text: e.message || 'Failed to create the supplier order' })
    } finally {
      setSending(false)
    }
  }

  const downloadCsv = (s: SupplierResult) => {
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`
    const lines = [['SKU', 'Description', 'Qty', 'Unit Cost', 'Currency', 'Line Cost', 'Source', 'Landed ZAR/unit', `Sell ZAR/unit (-${discountPct}%)`, `Est Profit ZAR${profitExVat ? ' ex VAT' : ''}`].map(esc).join(',')]
    for (const r of orderRows(s)) {
      const u = unitProfit(r.item)
      lines.push([r.sku, r.description, r.qty, r.unit.toFixed(2), r.currency, (r.qty * r.unit).toFixed(2), r.kind, u ? u.landed.toFixed(2) : '', u ? u.sell.toFixed(2) : '', u ? (r.qty * u.profit).toFixed(2) : ''].map(esc).join(','))
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `suggested-order-${s.supplierName.replace(/[^a-z0-9]+/gi, '-')}-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const copyOrder = async (s: SupplierResult) => {
    const text = [`Order — ${s.supplierName}`, ...orderRows(s).map((r) => `${r.sku}\t${r.qty}\t${r.description}`)].join('\n')
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      /* clipboard blocked — nothing to do */
    }
  }

  const saveMoqs = async () => {
    setMoqNote('')
    const res = await fetch('/api/admin/supplier-preorders/analyse', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ moqs }),
    })
    const d = await res.json().catch(() => ({}))
    if (res.ok) {
      setMoqs(d.moqs || moqs)
      setMoqNote('MOQs saved.')
      if (analysis) run({ source: analysis.mode })
    } else setMoqNote(d.error || 'Save failed')
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-lg shadow-xl w-full max-w-6xl my-4">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-200">
          <div>
            <h2 className="text-lg font-bold text-gray-900">📊 Stock Purchase Analyser</h2>
            <p className="text-xs text-gray-500">
              Suggested supplier orders from client pre orders, checked against each supplier&apos;s
              MOQ on cost. Read only — nothing is ordered or changed.
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-gray-500 hover:text-gray-900 text-xl px-2" aria-label="Close">
            ✕
          </button>
        </div>

        {/* Data to analyse — dropdown, options, GO */}
        <div className="px-5 py-4 border-b border-gray-200 space-y-3">
          <div className="flex flex-wrap items-end gap-3 text-sm">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-gray-700 uppercase">Data to analyse</span>
              <select
                value={source}
                onChange={(e) => setSource(e.target.value as Source)}
                className="px-3 py-2 border border-gray-300 rounded-md min-w-[18rem]"
              >
                {(Object.keys(SOURCE_LABEL) as Source[]).map((k) => (
                  <option key={k} value={k}>
                    {SOURCE_LABEL[k]}
                    {k === 'selected' ? ` (${selectedIds.length})` : ''}
                  </option>
                ))}
              </select>
            </label>

            {(source === 'sales' || source === 'combined') && (
              <>
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-gray-700 uppercase">Sales period</span>
                  <select
                    value={months}
                    onChange={(e) => setMonths(Number(e.target.value))}
                    className="px-3 py-2 border border-gray-300 rounded-md"
                  >
                    <option value={1}>Last month</option>
                    <option value={3}>Last 3 months</option>
                    <option value={6}>Last 6 months</option>
                    <option value={12}>Last 12 months</option>
                    <option value={0}>All time</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-gray-700 uppercase">Top items</span>
                  <select
                    value={topN}
                    onChange={(e) => setTopN(Number(e.target.value))}
                    className="px-3 py-2 border border-gray-300 rounded-md"
                  >
                    {[25, 50, 100, 200, 500].map((n) => (
                      <option key={n} value={n}>Top {n}</option>
                    ))}
                  </select>
                </label>
              </>
            )}

            {source !== 'selected' && (
              <div className="flex flex-col gap-1 relative">
                <span className="text-xs font-semibold text-gray-700 uppercase">Suppliers</span>
                <button
                  type="button"
                  onClick={() => setSupplierMenu((v) => !v)}
                  className="px-3 py-2 border border-gray-300 rounded-md min-w-[14rem] max-w-[22rem] text-left flex items-center justify-between gap-2 bg-white"
                >
                  <span className="truncate">
                    {supplierPick.length === 0
                      ? 'All suppliers'
                      : supplierPick.length <= 2
                        ? supplierList.filter((s) => supplierPick.includes(s.id)).map((s) => s.name).join(', ')
                        : `${supplierPick.length} suppliers`}
                  </span>
                  <span className="text-gray-500 text-xs">{supplierMenu ? '▲' : '▼'}</span>
                </button>
                {supplierMenu && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setSupplierMenu(false)} />
                    <div className="absolute top-full left-0 mt-1 z-20 w-72 max-h-80 overflow-y-auto bg-white border border-gray-300 rounded-md shadow-lg py-1">
                      <label className="flex items-center gap-2 px-3 py-1.5 hover:bg-gray-50 cursor-pointer font-medium border-b border-gray-100">
                        <input
                          type="checkbox"
                          checked={supplierPick.length === 0}
                          onChange={() => setSupplierPick([])}
                        />
                        All suppliers
                      </label>
                      {supplierList.map((s) => (
                        <label key={s.id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-gray-50 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={supplierPick.includes(s.id)}
                            onChange={() =>
                              setSupplierPick((list) =>
                                list.includes(s.id) ? list.filter((x) => x !== s.id) : [...list, s.id]
                              )
                            }
                          />
                          {s.name}
                        </label>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => run()}
              disabled={loading || (source === 'selected' && selectedIds.length === 0)}
              className="px-6 py-2 text-sm font-bold rounded-md bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40"
            >
              {loading ? 'Working…' : 'GO'}
            </button>
          </div>

          <p className="text-xs text-gray-500">
            {source === 'preorders' && 'Every open client request not yet placed with a supplier (submitted, reviewed, quoted).'}
            {source === 'selected' &&
              (selectedRefs.length > 0
                ? `Sent to the analyser: ${selectedRefs.join(', ')}`
                : 'Tick pre orders on the page (or use 📊 Analyse on one) to send them here.')}
            {source === 'sales' && 'Best sellers from invoices (every invoice not cancelled, archived included). Order Qty = what sold in the period less stock on hand.'}
            {source === 'combined' && 'Client requests plus best sellers. Order Qty = requested + sold in the period, less stock on hand.'}
            {source === 'selected' && selectedIds.length > 0 && (
              <button type="button" onClick={onClearSelected} className="ml-2 underline text-gray-700">
                Clear selection
              </button>
            )}
          </p>
        </div>

        {/* MOQ settings */}
        <div className="px-5 py-3 border-b border-gray-200">
          <button type="button" onClick={() => setShowMoq((v) => !v)} className="text-sm font-medium text-gray-700">
            {showMoq ? '▲' : '▼'} Supplier MOQs
            <span className="ml-2 text-xs text-gray-500 font-normal">
              {moqs.map((m) => `${m.supplierName} ${m.basis === 'value' ? fmtMoney(m.amount, m.currency) : `${m.amount} ${m.unitLabel || 'units'}`}`).join(' · ')}
            </span>
          </button>
          {showMoq && (
            <div className="mt-3 space-y-2">
              {moqs.map((m, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
                  <select
                    value={m.supplierId}
                    onChange={(e) => {
                      const s = supplierList.find((x) => x.id === e.target.value)
                      setMoqs((list) => list.map((x, j) => (j === i ? { ...x, supplierId: e.target.value, supplierName: s?.name || x.supplierName, currency: x.basis === 'value' ? x.currency || s?.currency || 'EUR' : '' } : x)))
                    }}
                    className="px-2 py-1 border border-gray-300 rounded-md min-w-[12rem]"
                  >
                    {!supplierList.some((x) => x.id === m.supplierId) && <option value={m.supplierId}>{m.supplierName || 'Pick supplier'}</option>}
                    {supplierList.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  <select
                    value={m.basis}
                    onChange={(e) => setMoqs((list) => list.map((x, j) => (j === i ? { ...x, basis: e.target.value as 'value' | 'units', currency: e.target.value === 'value' ? x.currency || 'EUR' : '', unitLabel: e.target.value === 'units' ? x.unitLabel || 'units' : undefined } : x)))}
                    className="px-2 py-1 border border-gray-300 rounded-md"
                  >
                    <option value="value">Cost</option>
                    <option value="units">Units</option>
                  </select>
                  <input
                    type="number"
                    min={0}
                    value={m.amount}
                    onChange={(e) => setMoqs((list) => list.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value) || 0 } : x)))}
                    className="w-24 px-2 py-1 border border-gray-300 rounded-md text-right"
                  />
                  {m.basis === 'value' ? (
                    <select
                      value={m.currency}
                      onChange={(e) => setMoqs((list) => list.map((x, j) => (j === i ? { ...x, currency: e.target.value } : x)))}
                      className="px-2 py-1 border border-gray-300 rounded-md"
                    >
                      {['EUR', 'USD', 'GBP', 'ZAR'].map((c) => <option key={c}>{c}</option>)}
                    </select>
                  ) : (
                    <input
                      value={m.unitLabel || ''}
                      placeholder="units"
                      onChange={(e) => setMoqs((list) => list.map((x, j) => (j === i ? { ...x, unitLabel: e.target.value } : x)))}
                      className="w-32 px-2 py-1 border border-gray-300 rounded-md"
                    />
                  )}
                  <button type="button" onClick={() => setMoqs((list) => list.filter((_, j) => j !== i))} className="text-red-600 px-2" aria-label="Remove MOQ">
                    🗑
                  </button>
                </div>
              ))}
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setMoqs((list) => [...list, { supplierId: supplierList[0]?.id || '', supplierName: supplierList[0]?.name || '', basis: 'value', amount: 500, currency: 'EUR' }])}
                  className="px-3 py-1.5 text-sm rounded-md border border-gray-300 text-gray-700"
                >
                  + Add MOQ
                </button>
                <button type="button" onClick={saveMoqs} className="px-3 py-1.5 text-sm font-medium rounded-md bg-gray-900 text-white">
                  Save MOQs
                </button>
                {moqNote && <span className="text-xs text-gray-600">{moqNote}</span>}
              </div>
            </div>
          )}
        </div>

        {/* Results */}
        <div className="px-5 py-4 space-y-5">
          {error && <div className="text-sm rounded-md px-3 py-2 bg-red-50 text-red-700 border border-red-200">{error}</div>}
          {loading && <p className="text-sm text-gray-500">Analysing…</p>}
          {!loading && !analysis && !error && (
            <p className="text-sm text-gray-500">Choose how to collect the data above.</p>
          )}

          {analysis && !loading && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50 border border-gray-200 rounded-md px-4 py-3 text-sm">
                <span>
                  <strong>{SOURCE_LABEL[analysis.mode]}</strong>
                  {' · '}
                  {analysis.mode !== 'sales' && `${analysis.requestCount} request${analysis.requestCount === 1 ? '' : 's'} · `}
                  {(analysis.mode === 'sales' || analysis.mode === 'combined') &&
                    `top ${analysis.soldSkuCount} sold SKUs from ${analysis.salesInvoiceCount} invoices (${analysis.months ? `last ${analysis.months} mo` : 'all time'}) · `}
                  {analysis.suppliers.length} supplier{analysis.suppliers.length === 1 ? '' : 's'}
                  {grand && grand.withMoq > 0 && ` · MOQ met ${grand.met}/${grand.withMoq}`}
                </span>
                <label className="flex items-center gap-2 text-gray-700">
                  <input
                    type="checkbox"
                    checked={deductStock}
                    onChange={(e) => {
                      setDeductStock(e.target.checked)
                      setQtyEdits({})
                      setRefit(analysis.suppliers.map(keyOf))
                    }}
                  />
                  Deduct stock on hand from requests
                </label>
                {grand && <span>Goods cost (ex shipping): <strong>{formatZAR(grand.zar)}</strong></span>}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 bg-emerald-50 border border-emerald-200 rounded-md px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-3 text-gray-800">
                  <span className="font-semibold">Est. Profits</span>
                  <label className="flex items-center gap-1.5">
                    Sell at
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={discountPct}
                      onChange={(e) => setDiscountPct(Math.min(100, Math.max(0, Number(e.target.value) || 0)))}
                      className="w-16 px-1.5 py-0.5 border border-gray-300 rounded text-right"
                    />
                    % off Retail
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={profitExVat} onChange={(e) => setProfitExVat(e.target.checked)} />
                    Ex VAT
                  </label>
                </div>
                {grand && (
                  <span>
                    Sales {formatZAR(grand.revenue)} − landed {formatZAR(grand.revenue - grand.profit)} ={' '}
                    <strong className={grand.profit >= 0 ? 'text-emerald-700' : 'text-red-700'}>
                      {formatZAR(grand.profit)}
                    </strong>
                    {grand.revenue > 0 && (
                      <span className="text-gray-500"> ({((grand.profit / grand.revenue) * 100).toFixed(1)}%)</span>
                    )}
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-500 -mt-3">
                Retail = shelf price, or Est. Retail where we have never priced it. Landed = wholesale × live
                rate + shipping, customs and handling from the supplier&apos;s costing account.
              </p>

              {analysis.suppliers.length === 0 && (
                <p className="text-sm text-gray-500">No open requests to analyse.</p>
              )}

              {analysis.suppliers.map((s) => {
                const k = keyOf(s)
                const t = totalsFor(s)
                const met = t.met
                const pct = s.moq && s.moq.amount > 0 ? Math.min(100, (t.progress / s.moq.amount) * 100) : 0
                const demandPct = s.moq && s.moq.amount > 0 ? Math.min(100, (t.demandProgress / s.moq.amount) * 100) : 0
                const fmtProgress = (n: number) =>
                  s.moq?.basis === 'units' ? `${Math.round(n)} ${s.moq.unitLabel || 'units'}` : fmtMoney(n, t.moqCur)
                const map = topups[k] || {}
                const showSold = analysis.mode === 'sales' || analysis.mode === 'combined'
                const chosen = s.candidates.filter((c) => map[c.sku])
                const others = s.candidates.filter((c) => !map[c.sku])
                return (
                  <div key={k} className="border border-gray-200 rounded-lg overflow-hidden">
                    <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold text-gray-900">{s.supplierName}</span>
                          <span className="ml-2 text-xs text-gray-500">
                            {s.orders.map((o) => o.ref).join(', ')}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-sm">
                          {s.moq ? (
                            <>
                              <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${met ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-700'}`}>
                                {t.over
                                  ? `Over MOQ by ${fmtProgress(t.overBy)}`
                                  : met
                                    ? 'MOQ met'
                                    : `Short ${fmtProgress(t.shortfall)}`}
                              </span>
                              {(t.over || qtyEdits[k]) && (
                                <button
                                  type="button"
                                  onClick={() => fitToMoq(s)}
                                  className="text-xs font-semibold px-2 py-0.5 rounded-full border border-gray-400 bg-white hover:bg-gray-50"
                                  title="Trim the order back to the MOQ: client requests first, then best sellers"
                                >
                                  Fit to MOQ
                                </button>
                              )}
                            </>
                          ) : (
                            <span className="text-xs px-2 py-0.5 rounded-full bg-gray-200 text-gray-700">No MOQ set</span>
                          )}
                          <span className="font-semibold">{fmtMoney(t.totalCost, t.moqCur)}</span>
                          <span className="text-xs text-gray-500">≈ {formatZAR(t.totalZAR)}</span>
                          <span
                            className={`text-xs font-semibold px-2 py-0.5 rounded-full ${t.profit >= 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'}`}
                            title={`Sales ${formatZAR(t.revenue)} − landed ${formatZAR(t.landed)}`}
                          >
                            Est. profit {formatZAR(t.profit)} · {t.margin.toFixed(1)}%
                          </span>
                        </div>
                      </div>
                      {s.moq && (
                        <div>
                          <div className="h-2.5 bg-gray-200 rounded-full overflow-hidden relative">
                            <div className={`absolute inset-y-0 left-0 ${t.over ? 'bg-red-300' : met ? 'bg-green-300' : 'bg-amber-300'}`} style={{ width: `${pct}%` }} />
                            <div className={`absolute inset-y-0 left-0 ${t.over ? 'bg-red-600' : met ? 'bg-green-600' : 'bg-amber-600'}`} style={{ width: `${demandPct}%` }} />
                          </div>
                          <div className="flex justify-between text-xs text-gray-500 mt-1">
                            <span>Clients {fmtProgress(t.demandProgress)} + top-ups {fmtProgress(t.progress - t.demandProgress)}</span>
                            <span>MOQ {fmtProgress(s.moq.amount)}</span>
                          </div>
                        </div>
                      )}
                      {t.unpriced > 0 && (
                        <p className="text-xs text-amber-700">
                          {t.unpriced} line{t.unpriced === 1 ? ' has' : 's have'} no wholesale cost and {t.unpriced === 1 ? 'is' : 'are'} not counted in the cost.
                        </p>
                      )}
                    </div>

                    {/* Client demand */}
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead className="bg-white text-xs text-gray-500 uppercase">
                          <tr className="border-b border-gray-100">
                            <th className="text-left px-3 py-2">SKU</th>
                            <th className="text-left px-3 py-2">Description</th>
                            <th className="text-left px-3 py-2">Clients</th>
                            <th className="text-right px-3 py-2">Requested</th>
                            {showSold && <th className="text-right px-3 py-2">Sold</th>}
                            <th className="text-right px-3 py-2">In Stock</th>
                            <th className="text-right px-3 py-2">On Order</th>
                            <th className="text-right px-3 py-2">Order Qty</th>
                            <th className="text-right px-3 py-2">Unit Cost</th>
                            <th className="text-right px-3 py-2">Line Cost</th>
                            <th className="text-right px-3 py-2">Landed</th>
                            <th className="text-right px-3 py-2">Retail</th>
                            <th className="text-right px-3 py-2">Sell −{discountPct}%</th>
                            <th className="text-right px-3 py-2">Est. Profit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {s.lines.map((l) => {
                            const q = orderQty(s, l)
                            return (
                              <tr key={l.sku} className={q === 0 ? 'text-gray-400' : ''}>
                                <td className="px-3 py-1.5 font-mono whitespace-nowrap">
                                  {l.sku}
                                  {l.isNewSku && <span className="ml-1 text-[10px] text-amber-700">new</span>}
                                </td>
                                <td className="px-3 py-1.5">{l.description}</td>
                                <td className="px-3 py-1.5 text-xs" title={l.clients.map((c) => `${c.ref} ${c.clientName} × ${c.qty}`).join('\n')}>
                                  {l.clients.length === 0
                                    ? `${l.invoices} invoice${l.invoices === 1 ? '' : 's'}`
                                    : l.clients.length === 1
                                      ? l.clients[0].clientName
                                      : `${l.clients.length} clients`}
                                </td>
                                <td className="px-3 py-1.5 text-right">{l.requested || '—'}</td>
                                {showSold && (
                                  <td
                                    className="px-3 py-1.5 text-right font-medium"
                                    title={l.lastSold ? `Last sold ${new Date(l.lastSold).toLocaleDateString('en-ZA')}` : ''}
                                  >
                                    {l.sold || '—'}
                                  </td>
                                )}
                                <td className="px-3 py-1.5 text-right">{l.inStock}</td>
                                <td className="px-3 py-1.5 text-right">{l.onOrder || '—'}</td>
                                <td className="px-3 py-1.5 text-right">
                                  <input
                                    type="number"
                                    min={0}
                                    value={q}
                                    onChange={(e) => {
                                      const v = Math.max(0, Math.floor(Number(e.target.value) || 0))
                                      setQtyEdits((m) => ({ ...m, [k]: { ...(m[k] || {}), [l.sku]: v } }))
                                    }}
                                    className="w-16 px-1.5 py-0.5 border border-gray-300 rounded text-right text-gray-900"
                                  />
                                </td>
                                <td className="px-3 py-1.5 text-right whitespace-nowrap">
                                  {l.wholesale ? fmtMoney(l.wholesale, l.currency) : <span className="text-amber-700">no cost</span>}
                                </td>
                                <td className="px-3 py-1.5 text-right whitespace-nowrap">{fmtMoney(q * l.wholesale, l.currency)}</td>
                                <ProfitCells u={unitProfit(l)} q={q} />
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Suggested top-ups */}
                    {s.moq && (
                      <div className="border-t border-gray-200 px-4 py-3 bg-amber-50/40">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-sm font-semibold text-gray-900">
                            Suggested top-ups to reach MOQ
                            <span className="ml-2 text-xs font-normal text-gray-500">
                              sold-out SKUs we carry, best sellers first
                            </span>
                          </div>
                          <div className="flex gap-2">
                            <button type="button" onClick={() => autoFill(s)} className="px-2.5 py-1 text-xs rounded-md border border-gray-300 bg-white">
                              Auto-fill to MOQ
                            </button>
                            <button type="button" onClick={() => setTopups((m) => ({ ...m, [k]: {} }))} className="px-2.5 py-1 text-xs rounded-md border border-gray-300 bg-white">
                              Clear top-ups
                            </button>
                          </div>
                        </div>
                        {s.candidates.length === 0 ? (
                          <p className="text-xs text-gray-500 mt-2">No sold-out priced SKUs on file for this supplier — add to client lines above.</p>
                        ) : (
                          <>
                            {chosen.length > 0 && (
                              <table className="w-full text-sm mt-2">
                                <tbody className="divide-y divide-amber-100">
                                  {chosen.map((c) => (
                                    <tr key={c.sku}>
                                      <td className="px-2 py-1 font-mono whitespace-nowrap">{c.sku}</td>
                                      <td className="px-2 py-1">{c.description}</td>
                                      <td className="px-2 py-1 text-xs text-gray-500 whitespace-nowrap">{[c.soldEver ? `sold ${c.soldEver}` : '', c.timesRequested ? `asked ${c.timesRequested}×` : ''].filter(Boolean).join(' · ')}</td>
                                      <td className="px-2 py-1 text-right">
                                        <input
                                          type="number"
                                          min={0}
                                          value={map[c.sku] || 0}
                                          onChange={(e) => {
                                            const v = Math.max(0, Math.floor(Number(e.target.value) || 0))
                                            setTopups((m) => ({ ...m, [k]: { ...(m[k] || {}), [c.sku]: v } }))
                                          }}
                                          className="w-16 px-1.5 py-0.5 border border-gray-300 rounded text-right"
                                        />
                                      </td>
                                      <td className="px-2 py-1 text-right whitespace-nowrap">{fmtMoney(c.wholesale, c.currency)}</td>
                                      <td className="px-2 py-1 text-right whitespace-nowrap">{fmtMoney((map[c.sku] || 0) * c.wholesale, c.currency)}</td>
                                      <ProfitCells u={unitProfit(c)} q={map[c.sku] || 0} compact />
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                            {others.length > 0 && (
                              <div className="mt-2">
                                <button type="button" onClick={() => setMoreFor(moreFor === k ? null : k)} className="text-xs text-gray-700 underline">
                                  {moreFor === k ? 'Hide' : 'Show'} {others.length} more sold-out SKU{others.length === 1 ? '' : 's'}
                                </button>
                                {moreFor === k && (
                                  <div className="mt-2 max-h-64 overflow-y-auto border border-gray-200 rounded bg-white">
                                    <table className="w-full text-sm">
                                      <tbody className="divide-y divide-gray-100">
                                        {others.map((c) => (
                                          <tr key={c.sku}>
                                            <td className="px-2 py-1 font-mono whitespace-nowrap">{c.sku}</td>
                                            <td className="px-2 py-1">{c.description}</td>
                                            <td className="px-2 py-1 text-xs text-gray-500 whitespace-nowrap">{[c.soldEver ? `sold ${c.soldEver}` : '', c.timesRequested ? `asked ${c.timesRequested}×` : ''].filter(Boolean).join(' · ')}</td>
                                            <td className="px-2 py-1 text-right whitespace-nowrap">{fmtMoney(c.wholesale, c.currency)}</td>
                                            <td className="px-2 py-1 text-right">
                                              <button
                                                type="button"
                                                onClick={() => setTopups((m) => ({ ...m, [k]: { ...(m[k] || {}), [c.sku]: 1 } }))}
                                                className="px-2 py-0.5 text-xs rounded border border-gray-300"
                                              >
                                                + Add
                                              </button>
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}

                    {/* Totals + export */}
                    <div className="border-t border-gray-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
                      <span className="text-gray-700">
                        Clients {fmtMoney(t.demandCost, t.moqCur)} ({t.demandUnits} units) + top-ups{' '}
                        {fmtMoney(t.topupCost, t.moqCur)} ({t.topupUnits} units) ={' '}
                        <strong>{fmtMoney(t.totalCost, t.moqCur)}</strong> · {t.totalUnits} units
                        <br />
                        Sales at −{discountPct}% {formatZAR(t.revenue)} − landed {formatZAR(t.landed)} = est. profit{' '}
                        <strong className={t.profit >= 0 ? 'text-emerald-700' : 'text-red-700'}>{formatZAR(t.profit)}</strong>
                        {t.noProfit > 0 && (
                          <span className="text-amber-700"> · {t.noProfit} line{t.noProfit === 1 ? '' : 's'} without cost or price left out</span>
                        )}
                      </span>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => copyOrder(s)} className="px-3 py-1.5 text-sm rounded-md border border-gray-300">
                          Copy order
                        </button>
                        <button type="button" onClick={() => downloadCsv(s)} className="px-3 py-1.5 text-sm rounded-md border border-gray-300">
                          Download CSV
                        </button>
                        <button
                          type="button"
                          onClick={() => (sendFor === k ? setSendFor(null) : openSend(s))}
                          className="px-3 py-1.5 text-sm font-medium rounded-md bg-amber-600 text-white hover:bg-amber-700"
                        >
                          📦 Send as Supplier Order
                        </button>
                      </div>
                    </div>
                    {sentTo[k] && sendFor !== k && (
                      <div className="border-t border-green-200 bg-green-50 px-4 py-2 text-sm text-green-800">
                        Sent to supplier order <strong>{sentTo[k]}</strong> — see Suppliers → Supplier Orders.
                      </div>
                    )}
                    {sendFor === k && (
                      <div className="border-t border-amber-200 bg-amber-50 px-4 py-3 space-y-3 text-sm">
                        <div className="font-semibold text-gray-900">
                          Send {orderRows(s).length} line{orderRows(s).length === 1 ? '' : 's'} to {s.supplierName} as a supplier order
                          <span className="ml-2 font-normal text-gray-600">
                            {fmtMoney(t.totalCost, t.moqCur)} · {t.totalUnits} units · wholesale in the supplier&apos;s currency
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-4">
                          <label className="flex items-center gap-2">
                            <input type="radio" checked={sendMode === 'new'} onChange={() => setSendMode('new')} />
                            New supplier order
                          </label>
                          {sendMode === 'new' && (
                            <input
                              value={sendName}
                              onChange={(e) => setSendName(e.target.value)}
                              placeholder={`${s.supplierName} — stock order ${new Date().toISOString().slice(0, 10)}`}
                              className="px-2 py-1 border border-gray-300 rounded-md min-w-[18rem]"
                            />
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-4">
                          <label className="flex items-center gap-2">
                            <input type="radio" checked={sendMode === 'existing'} onChange={() => setSendMode('existing')} />
                            Add to an open order
                          </label>
                          {sendMode === 'existing' && (() => {
                            const mine = openOrders.filter((o) =>
                              s.supplierId ? o.supplierId === s.supplierId || o.supplierName === s.supplierName : o.supplierName === s.supplierName
                            )
                            return mine.length === 0 ? (
                              <span className="text-gray-500">No open orders for {s.supplierName}.</span>
                            ) : (
                              <select value={sendRef} onChange={(e) => setSendRef(e.target.value)} className="px-2 py-1 border border-gray-300 rounded-md">
                                <option value="">Select an order…</option>
                                {mine.map((o) => (
                                  <option key={o.ref} value={o.ref}>
                                    {o.ref} — {o.name} ({o.lines} lines)
                                  </option>
                                ))}
                              </select>
                            )
                          })()}
                        </div>
                        {s.orders.length > 0 && (
                          <label className="flex items-center gap-2">
                            <input type="checkbox" checked={markOrdered} onChange={(e) => setMarkOrdered(e.target.checked)} />
                            Mark the client pre orders as Ordered ({s.orders.map((o) => o.ref).join(', ')})
                          </label>
                        )}
                        {sendNote && (
                          <div className={`rounded-md px-3 py-2 ${sendNote.kind === 'ok' ? 'bg-green-50 text-green-800 border border-green-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
                            {sendNote.text}
                          </div>
                        )}
                        {t.over && (
                          <div className="rounded-md px-3 py-2 bg-red-50 text-red-700 border border-red-200">
                            The order is over the {s.supplierName} MOQ by {fmtProgress(t.overBy)} and cannot be sent. Use Fit to
                            MOQ or reduce the Order Qty.
                          </div>
                        )}
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => sendToSupplierOrder(s)}
                            disabled={sending || t.over || (sendMode === 'existing' && !sendRef)}
                            className="px-4 py-2 font-medium rounded-md bg-gray-900 text-white disabled:opacity-40"
                          >
                            {sending ? 'Sending…' : 'Create Supplier Order'}
                          </button>
                          <button type="button" onClick={() => setSendFor(null)} className="px-4 py-2 rounded-md border border-gray-300 bg-white">
                            Close
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
              <p className="text-xs text-gray-400">
                Costs are supplier wholesale, converted at the live rate
                {analysis.rateFetchedAt ? ` (${new Date(analysis.rateFetchedAt).toLocaleString('en-ZA')})` : ''}. Shipping,
                customs and VAT are not included.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
