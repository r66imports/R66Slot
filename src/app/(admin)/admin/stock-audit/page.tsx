'use client'

import { useState, useEffect, useCallback } from 'react'
import StockAdjustModal from '@/components/admin/StockAdjustModal'
import StockAdjustmentHistory from '@/components/admin/StockAdjustmentHistory'
import { ImportedViaBadge } from '@/components/admin/SkuAuditPanel'

interface InvoiceLine {
  docNumber: string
  type: 'invoice' | 'salesorder' | 'siteorder'
  date: string
  clientName: string
  qty: number
  synced: boolean
}

interface SkuAuditRow {
  sku: string
  title: string
  supplier: string
  currentQty: number
  impliedStarting: number
  startingSource: 'log' | 'worksheet' | 'derived'
  worksheetIntake?: number | null
  totalSoldQty: number
  syncedSoldQty: number
  totalReservedQty: number
  unsyncedDocs: string[]
  invoices: InvoiceLine[]
  variance: number | null
  historyPartial?: boolean
  noIntakeLogged?: boolean
  status: 'ok' | 'unsynced' | 'oversold' | 'unaudited' | 'unaccounted'
  importedVia?: 'emporium' | 'imports'
  worksheets?: string[]
}

interface AuditData {
  totalDocs: number
  syncedDocs: number
  unsyncedDocs: number
  rows: SkuAuditRow[]
}

function fmt(d: string) {
  if (!d) return '—'
  try { return new Date(d).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' }) }
  catch { return d }
}

export default function StockAuditPage() {
  const [data, setData] = useState<AuditData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'unsynced' | 'oversold' | 'unaccounted' | 'unaudited' | 'ok'>('all')
  const [supplierFilter, setSupplierFilter] = useState('all')
  const [detail, setDetail] = useState<SkuAuditRow | null>(null)
  const [supplierNames, setSupplierNames] = useState<string[]>([])
  const [tab, setTab] = useState<'audit' | 'history'>('audit')
  const [historySku, setHistorySku] = useState<string | undefined>(undefined)
  const [adjustSku, setAdjustSku] = useState<string | null>(null)
  const [adjustInput, setAdjustInput] = useState('')

  // An adjustment changes only the shelf QTY; patch it in place rather than reload the
  // whole audit (which would blank the table and close nothing the user had open).
  const onAdjusted = (r: { sku: string; qtyAfter: number }) => {
    const k = r.sku.toLowerCase()
    setData(d => d ? { ...d, rows: d.rows.map(x => x.sku.toLowerCase() === k ? { ...x, currentQty: r.qtyAfter } : x) } : d)
    setDetail(d => d && d.sku.toLowerCase() === k ? { ...d, currentQty: r.qtyAfter } : d)
  }

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/orders/stock-audit')
      if (!res.ok) throw new Error(await res.text())
      setData(await res.json())
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  // The table is loaded once, but a Sales Order saved since then has moved stock. The card
  // re-reads its SKU live when it opens, when it closes, and when you come back to the tab,
  // and patches the table row so the two always agree.
  const [detailFresh, setDetailFresh] = useState(false)
  const refreshSku = useCallback(async (sku: string, toCard: boolean) => {
    try {
      const res = await fetch(`/api/admin/orders/stock-audit?sku=${encodeURIComponent(sku)}`, { cache: 'no-store' })
      if (!res.ok) return
      const fresh: SkuAuditRow | undefined = (await res.json()).rows?.[0]
      if (!fresh) return
      const k = sku.toLowerCase()
      setData(d => d ? { ...d, rows: d.rows.map(x => x.sku.toLowerCase() === k ? fresh : x) } : d)
      if (toCard) { setDetail(d => d && d.sku.toLowerCase() === k ? fresh : d); setDetailFresh(true) }
    } catch { /* keep what is showing */ }
  }, [])
  const openDetail = (row: SkuAuditRow) => { setDetail(row); setDetailFresh(false); refreshSku(row.sku, true) }
  const closeDetail = () => { const sku = detail?.sku; setDetail(null); if (sku) refreshSku(sku, false) }
  const detailSku = detail?.sku
  useEffect(() => {
    if (!detailSku) return
    const onFocus = () => { if (document.visibilityState === 'visible') refreshSku(detailSku, true) }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus) }
  }, [detailSku, refreshSku])
  useEffect(() => {
    fetch('/api/admin/supplier-contacts')
      .then(r => r.ok ? r.json() : [])
      .then((list: any[]) => setSupplierNames(Array.isArray(list) ? list.map(s => s.name).filter(Boolean) : []))
      .catch(() => {})
  }, [])

  // Every supplier from Supplier Network Contacts, plus any supplier name seen in the audit rows
  // that isn't in that list (e.g. a legacy/typo'd name), so nothing already filterable is lost.
  const suppliers = ['all', ...Array.from(new Set([
    ...supplierNames,
    ...(data ? data.rows.map(r => r.supplier).filter(Boolean) : []),
  ])).sort()]

  const filtered = data?.rows.filter(row => {
    if (filter !== 'all' && row.status !== filter) return false
    if (supplierFilter !== 'all' && row.supplier !== supplierFilter) return false
    if (search) {
      const q = search.toLowerCase()
      if (!row.sku.toLowerCase().includes(q) && !row.title.toLowerCase().includes(q)) return false
    }
    return true
  }) ?? []

  const counts = {
    all: data?.rows.length ?? 0,
    unsynced: data?.rows.filter(r => r.status === 'unsynced').length ?? 0,
    oversold: data?.rows.filter(r => r.status === 'oversold').length ?? 0,
    unaccounted: data?.rows.filter(r => r.status === 'unaccounted').length ?? 0,
    unaudited: data?.rows.filter(r => r.status === 'unaudited').length ?? 0,
    ok: data?.rows.filter(r => r.status === 'ok').length ?? 0,
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Stock Audit</h1>
          <p className="text-sm text-gray-500 mt-1">
            Total purchased vs sold vs remaining — click any row for invoice breakdown
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          {/* Any SKU, not only the ones the audit lists */}
          <input
            type="text"
            placeholder="SKU to adjust…"
            value={adjustInput}
            onChange={e => setAdjustInput(e.target.value.toUpperCase())}
            onKeyDown={e => { if (e.key === 'Enter' && adjustInput.trim()) setAdjustSku(adjustInput.trim()) }}
            className="w-40 px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            onClick={() => adjustInput.trim() && setAdjustSku(adjustInput.trim())}
            disabled={!adjustInput.trim()}
            className="px-4 py-2 bg-white border border-indigo-300 text-indigo-700 rounded-lg text-sm font-semibold hover:bg-indigo-50 disabled:opacity-40"
          >
            Adjust Stock
          </button>
          <button
            onClick={load}
            disabled={loading}
            className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm hover:bg-indigo-700 disabled:opacity-50 transition-colors"
          >
            {loading ? 'Loading...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-gray-200">
        {([['audit', 'Audit'], ['history', 'Adjustment History']] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => { setTab(k); if (k === 'history') setHistorySku(undefined) }}
            className={`px-4 py-2 text-sm font-semibold border-b-2 -mb-px ${tab === k ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'history' && (
        <StockAdjustmentHistory key={historySku ?? '__all__'} initialSku={historySku} />
      )}

      {tab === 'audit' && <>
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-red-700 text-sm">{error}</div>
      )}

      {/* Summary cards */}
      {data && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="bg-white rounded-lg border border-gray-200 p-4">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Total Documents</p>
            <p className="text-2xl font-bold text-gray-900 mt-1">{data.totalDocs}</p>
          </div>
          <div className="bg-white rounded-lg border border-green-200 p-4">
            <p className="text-xs text-green-600 uppercase tracking-wide">Synced to Stock</p>
            <p className="text-2xl font-bold text-green-600 mt-1">{data.syncedDocs}</p>
          </div>
          <div className="bg-white rounded-lg border border-amber-200 p-4">
            <p className="text-xs text-amber-600 uppercase tracking-wide">Not Yet Synced</p>
            <p className="text-2xl font-bold text-amber-600 mt-1">{data.unsyncedDocs}</p>
          </div>
          <div className="bg-white rounded-lg border border-gray-200 p-4">
            <p className="text-xs text-gray-500 uppercase tracking-wide">SKUs Tracked</p>
            <p className="text-2xl font-bold text-gray-900 mt-1">{data.rows.length}</p>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center justify-between flex-wrap">
        <div className="flex gap-1 bg-gray-100 rounded-lg p-1">
          {(['all', 'unsynced', 'oversold', 'unaccounted', 'unaudited', 'ok'] as const).map(f => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                filter === f ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
              <span className={`ml-1.5 text-xs px-1.5 py-0.5 rounded-full ${
                f === 'unsynced' ? 'bg-amber-100 text-amber-700' :
                f === 'oversold' ? 'bg-red-100 text-red-700' :
                f === 'unaccounted' ? 'bg-orange-100 text-orange-700' :
                f === 'unaudited' ? 'bg-slate-200 text-slate-700' :
                f === 'ok' ? 'bg-green-100 text-green-700' :
                'bg-gray-200 text-gray-600'
              }`}>{counts[f]}</span>
            </button>
          ))}
        </div>
        <div className="flex gap-2 flex-wrap">
          <select
            value={supplierFilter}
            onChange={e => setSupplierFilter(e.target.value)}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            {suppliers.map(s => (
              <option key={s} value={s}>{s === 'all' ? 'All Suppliers' : s}</option>
            ))}
          </select>
          <input
            type="text"
            placeholder="Search SKU or product..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full sm:w-60 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-gray-400 text-sm">Loading audit data...</div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-gray-400 text-sm">No rows match your filter.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b border-gray-200">
                <tr>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Status</th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">SKU</th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Product</th>
                  <th className="text-left px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Supplier</th>
                  <th className="text-right px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide" title="Stock booked into the system — the worksheet push that put it there. Marked est. where nothing was ever booked in and the figure is only sales added back, which cannot be audited.">Logged In</th>
                  <th className="text-right px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Total Sold</th>
                  <th className="text-right px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Synced</th>
                  <th className="text-right px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Reserved (SO)</th>
                  <th className="text-right px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">In Stock</th>
                  <th className="px-3 py-3"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filtered.map(row => {
                  const unsynced = row.totalSoldQty - row.syncedSoldQty
                  return (
                    <tr
                      key={row.sku}
                      onClick={() => openDetail(row)}
                      className={`cursor-pointer transition-colors ${
                        row.status === 'oversold' ? 'bg-red-50 hover:bg-red-100' :
                        row.status === 'unaccounted' ? 'bg-orange-50 hover:bg-orange-100' :
                        row.status === 'unsynced' ? 'bg-amber-50 hover:bg-amber-100' :
                        'hover:bg-gray-50'
                      }`}
                    >
                      <td className="px-3 py-3">
                        {row.status === 'ok' && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-700">OK</span>}
                        {row.status === 'unsynced' && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-700">Unsynced</span>}
                        {row.status === 'oversold' && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700">Oversold</span>}
                        {row.status === 'unaccounted' && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-orange-100 text-orange-700" title="What was booked in does not match stock on hand plus everything sold and reserved">Unaccounted</span>}
                        {row.status === 'unaudited' && <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-slate-200 text-slate-700" title="No intake was ever booked in for this SKU, so there is nothing to check the sales against">Unaudited</span>}
                      </td>
                      <td className="px-3 py-3 font-mono text-xs text-indigo-700 font-semibold">{row.sku.toUpperCase()}</td>
                      <td className="px-3 py-3 text-gray-900 max-w-[200px] truncate">{row.title}</td>
                      <td className="px-3 py-3 text-gray-500 text-xs">{row.supplier || '—'}</td>
                      <td className="px-3 py-3 text-right font-medium text-gray-700">
                        {row.impliedStarting}
                        {row.startingSource === 'derived' && (
                          <span className="ml-1 text-[10px] font-normal text-gray-400" title="Nothing was booked in for this SKU — this is in stock + sold + reserved added back up, not a booking">est.</span>
                        )}
                        {row.startingSource === 'worksheet' && (
                          <span className="ml-1 text-[10px] font-normal text-indigo-400" title="From the worksheet that pushed this SKU to Inventory — the ledger holds no intake for it">ws</span>
                        )}
                        {row.historyPartial && (
                          <span className="ml-1 text-[10px] font-normal text-gray-400" title="This SKU was already trading before the stock log recorded movement, so the intake figure is incomplete">partial</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right font-bold text-gray-900">
                        {row.totalSoldQty || '—'}
                        {unsynced > 0 && (
                          <span className="ml-1 text-xs text-amber-600 font-normal">({unsynced} unsynced)</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right text-green-700">{row.syncedSoldQty || '—'}</td>
                      <td className="px-3 py-3 text-right text-blue-600">{row.totalReservedQty || '—'}</td>
                      <td className={`px-3 py-3 text-right font-bold ${row.currentQty === 0 ? 'text-red-600' : 'text-gray-900'}`}>
                        {row.currentQty}
                      </td>
                      <td className="px-3 py-3 text-right">
                        <button
                          onClick={e => { e.stopPropagation(); setAdjustSku(row.sku) }}
                          className="px-2.5 py-1 text-xs font-semibold text-indigo-700 border border-indigo-200 rounded-md hover:bg-indigo-50"
                        >
                          Adjust
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-4 text-xs text-gray-400">
        <span><strong>Logged In</strong> = Stock booked into the system (worksheet import / inventory save)</span>
        <span><strong>ws</strong> = taken from the worksheet that pushed it to Inventory. <strong>est.</strong> = nothing was booked in anywhere, so it is only sales added back and cannot be audited</span>
        <span><strong>Total Sold</strong> = Every invoice line item (synced or not), plus site orders not yet invoiced</span>
        <span><strong>Synced</strong> = Stock actually deducted in system</span>
        <span>Click any row for full invoice breakdown</span>
      </div>

      {/* Detail Modal */}
      {detail && (
        <div
          className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
          onClick={closeDetail}
        >
          <div
            className="bg-white rounded-xl shadow-2xl w-full max-w-3xl max-h-[85vh] flex flex-col"
            onClick={e => e.stopPropagation()}
          >
            {/* Modal header */}
            <div className="px-6 py-4 border-b border-gray-200">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-mono text-sm font-bold text-indigo-700">{detail.sku.toUpperCase()}</p>
                  <h2 className="text-lg font-bold text-gray-900 mt-0.5">{detail.title}</h2>
                  {detail.supplier && <p className="text-sm text-gray-500 mt-0.5">Supplier: {detail.supplier}</p>}
                  <div className="mt-1 flex items-center gap-2">
                    <ImportedViaBadge via={detail.importedVia} worksheets={detail.worksheets} />
                    <span className={`text-[11px] ${detailFresh ? 'text-green-600' : 'text-gray-400'}`}>{detailFresh ? '● live' : 'refreshing…'}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setAdjustSku(detail.sku)}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-md hover:bg-indigo-700"
                  >
                    Adjust Stock
                  </button>
                  <button
                    onClick={() => { setHistorySku(detail.sku.toUpperCase()); setTab('history'); closeDetail() }}
                    className="px-3 py-1.5 text-xs font-semibold text-gray-700 border border-gray-300 rounded-md hover:bg-gray-50"
                  >
                    History
                  </button>
                  <button onClick={closeDetail} className="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
                </div>
              </div>

              {/* SKU stats */}
              <div className="grid grid-cols-4 gap-3 mt-4">
                <div className="bg-gray-50 rounded-lg p-3 text-center">
                  <p className="text-xs text-gray-500">Logged In</p>
                  <p className="text-xl font-bold text-gray-900">{detail.impliedStarting}</p>
                  <p className="text-xs text-gray-400">{detail.startingSource === 'log' ? 'from stock log' : detail.startingSource === 'worksheet' ? 'from worksheet' : 'nothing booked in'}</p>
                </div>
                <div className="bg-red-50 rounded-lg p-3 text-center">
                  <p className="text-xs text-red-600">Total Sold</p>
                  <p className="text-xl font-bold text-red-700">{detail.totalSoldQty}</p>
                  <p className="text-xs text-gray-400">{detail.syncedSoldQty} synced</p>
                </div>
                <div className="bg-blue-50 rounded-lg p-3 text-center">
                  <p className="text-xs text-blue-600">Reserved (SO)</p>
                  <p className="text-xl font-bold text-blue-700">{detail.totalReservedQty || 0}</p>
                </div>
                <div className={`rounded-lg p-3 text-center ${detail.currentQty === 0 ? 'bg-red-50' : 'bg-green-50'}`}>
                  <p className={`text-xs ${detail.currentQty === 0 ? 'text-red-600' : 'text-green-600'}`}>In Stock Now</p>
                  <p className={`text-xl font-bold ${detail.currentQty === 0 ? 'text-red-700' : 'text-green-700'}`}>{detail.currentQty}</p>
                </div>
              </div>

              {/* Does it add up? Logged in, less everything sold and reserved, should be what is on the shelf. */}
              {detail.noIntakeLogged ? (
                <p className="mt-3 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                  <strong>Nothing booked in — this cannot be audited.</strong> No worksheet pushed this
                  SKU to Inventory and the stock log holds no intake for it. The {detail.impliedStarting}
                  {' '}above is not a booking, it is {detail.currentQty} in stock + {detail.totalSoldQty} sold
                  {detail.totalReservedQty ? ` + ${detail.totalReservedQty} reserved` : ''} added back up,
                  so it matches the sales by construction and would do so whatever really arrived. Sales
                  and stock on hand below are complete and can be trusted; the intake side has nothing to
                  check them against until a worksheet or a physical count sets one.
                </p>
              ) : detail.historyPartial ? (
                <p className="mt-3 text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                  <strong>Partial history.</strong> This SKU was already selling before the stock log
                  started recording movement for it, so the {detail.impliedStarting} logged in only
                  covers part of what came through. Sales and stock on hand below are complete; the
                  intake figure is not, so the two are not expected to reconcile.
                </p>
              ) : (detail.variance ?? 0) === 0 ? (
                <p className="mt-3 text-xs text-gray-500">
                  Balances: {detail.impliedStarting} logged in &minus; {detail.totalSoldQty} sold
                  {detail.totalReservedQty ? ` − ${detail.totalReservedQty} reserved` : ''}
                  {' '}= {detail.currentQty} in stock
                </p>
              ) : (
                <p className="mt-3 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  <strong>{Math.abs(detail.variance ?? 0)} unit{Math.abs(detail.variance ?? 0) === 1 ? '' : 's'} unaccounted for.</strong>{' '}
                  {detail.startingSource === 'worksheet'
                    ? `The worksheet pushed ${detail.impliedStarting} to Inventory`
                    : `${detail.impliedStarting} was booked in`}, but stock on hand plus everything
                  sold and reserved comes to {detail.impliedStarting - (detail.variance ?? 0)}.
                  {(detail.variance ?? 0) > 0
                    ? ' Stock left without a document behind it.'
                    : ' More went out than was ever booked in.'}
                </p>
              )}

              {/* Cross-check: the ledger wins wherever it has intake, but a worksheet that
                  disagrees with it is worth seeing rather than silently overruled. */}
              {detail.startingSource === 'log' && detail.worksheetIntake != null && detail.worksheetIntake !== detail.impliedStarting && (
                <p className="mt-2 text-xs text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-2">
                  <strong>Worksheet says {detail.worksheetIntake}.</strong> The stock log is used here
                  because it has intake rows for this SKU, but the worksheets that pushed it to
                  Inventory total {detail.worksheetIntake}. One of the two is incomplete — check the
                  sheet before acting on the figure above.
                </p>
              )}
            </div>

            {/* Invoice list */}
            <div className="overflow-y-auto flex-1">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b border-gray-200 sticky top-0">
                  <tr>
                    <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500 uppercase">Doc #</th>
                    <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500 uppercase">Type</th>
                    <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500 uppercase">Date</th>
                    <th className="text-left px-4 py-2.5 text-xs font-semibold text-gray-500 uppercase">Client</th>
                    <th className="text-right px-4 py-2.5 text-xs font-semibold text-gray-500 uppercase">Qty</th>
                    <th className="text-center px-4 py-2.5 text-xs font-semibold text-gray-500 uppercase">Stock Synced</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {detail.invoices.map((inv, i) => (
                    <tr key={i} className={inv.synced ? '' : 'bg-amber-50'}>
                      <td className="px-4 py-2.5 font-mono text-xs text-indigo-700 font-semibold">{inv.docNumber}</td>
                      <td className="px-4 py-2.5">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          inv.type === 'invoice' ? 'bg-gray-100 text-gray-700'
                          : inv.type === 'siteorder' ? 'bg-purple-100 text-purple-700'
                          : 'bg-blue-100 text-blue-700'
                        }`}>
                          {inv.type === 'invoice' ? 'Invoice' : inv.type === 'siteorder' ? 'Site Order' : 'Sales Order'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-gray-600 text-xs">{fmt(inv.date)}</td>
                      <td className="px-4 py-2.5 text-gray-900 max-w-[180px] truncate">{inv.clientName || '—'}</td>
                      <td className="px-4 py-2.5 text-right font-bold text-gray-900">{inv.qty}</td>
                      <td className="px-4 py-2.5 text-center">
                        {inv.synced
                          ? <span className="text-green-600 text-sm">✓</span>
                          : <span className="text-amber-500 text-xs font-medium">Pending</span>}
                      </td>
                    </tr>
                  ))}
                  {detail.invoices.length === 0 && (
                    <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-400 text-sm">No document history found.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      </>}

      {adjustSku && (
        <StockAdjustModal sku={adjustSku} onClose={() => setAdjustSku(null)} onDone={onAdjusted} />
      )}
    </div>
  )
}
