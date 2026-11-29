'use client'

// Adjustment History — every row in stock_audit_log, newest first. Ported from R66Emporium's
// Stock Audit tab; read-only (GET /api/admin/stock-log).

import { useState, useEffect, useCallback } from 'react'

// ─── Adjustment History types ────────────────────────────────────────────────
interface LogRow {
  id: number
  sku: string
  change_qty: number
  qty_before: number | null
  qty_after: number | null
  source: string
  reference: string | null
  notes: string | null
  created_at: string
}

const SOURCE_LABELS: Record<string, string> = {
  invoice:            'Invoice deduction',
  invoice_restore:    'Invoice restore',
  salesorder:         'Sales Order',
  salesorder_restore: 'SO restore',
  worksheet_import:   'Worksheet import',
  inventory_save:     'Inventory save',
  pos:                'POS',
  manual:             'Received / manual',
  product_create:     'Product created',
  site_order:         'Site order',
  site_order_restore: 'Site order restore',
  dedupe_merge:       'Duplicate merge',
  stocktake:          'Stocktake / write-off',
}

const SOURCE_COLORS: Record<string, string> = {
  invoice:            'bg-red-100 text-red-700',
  invoice_restore:    'bg-green-100 text-green-700',
  salesorder:         'bg-amber-100 text-amber-700',
  salesorder_restore: 'bg-blue-100 text-blue-700',
  worksheet_import:   'bg-indigo-100 text-indigo-700',
  inventory_save:     'bg-gray-100 text-gray-700',
  pos:                'bg-purple-100 text-purple-700',
  manual:             'bg-orange-100 text-orange-700',
  product_create:     'bg-teal-100 text-teal-700',
  site_order:         'bg-rose-100 text-rose-700',
  site_order_restore: 'bg-emerald-100 text-emerald-700',
  dedupe_merge:       'bg-violet-100 text-violet-700',
  stocktake:          'bg-cyan-100 text-cyan-700',
}

function fmtTs(dt: string) {
  const d = new Date(dt)
  return d.toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' })
    + ' ' + d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

export default function StockAdjustmentHistory({ initialSku }: { initialSku?: string }) {
  const [rows, setRows] = useState<LogRow[]>([])
  const [loading, setLoading] = useState(false)
  const [skuSearch, setSkuSearch] = useState(initialSku || '')
  const [activeSkuFilter, setActiveSkuFilter] = useState(initialSku || '')
  const [sourceFilter, setSourceFilter] = useState('')

  const load = useCallback(async (sku: string) => {
    setLoading(true)
    try {
      const url = sku ? `/api/admin/stock-log?sku=${encodeURIComponent(sku)}` : '/api/admin/stock-log'
      const data = await fetch(url, { cache: 'no-store' }).then(r => r.json())
      setRows(Array.isArray(data) ? data : [])
    } catch { setRows([]) } finally { setLoading(false) }
  }, [])

  useEffect(() => { load(initialSku || '') }, [load, initialSku])

  const handleSearch = () => { const s = skuSearch.trim().toUpperCase(); setActiveSkuFilter(s); load(s) }
  const handleClear = () => { setSkuSearch(''); setActiveSkuFilter(''); load('') }

  const visible = sourceFilter ? rows.filter(r => r.source === sourceFilter) : rows
  const sources = Array.from(new Set(rows.map(r => r.source))).sort()

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex gap-2">
          <input
            type="text"
            placeholder="Filter by SKU…"
            value={skuSearch}
            onChange={e => setSkuSearch(e.target.value.toUpperCase())}
            onKeyDown={e => e.key === 'Enter' && handleSearch()}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-400 w-48"
          />
          <button onClick={handleSearch} className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700">Search</button>
          {activeSkuFilter && <button onClick={handleClear} className="px-3 py-2 bg-gray-100 text-gray-600 rounded-lg text-sm hover:bg-gray-200">Clear</button>}
        </div>
        {sources.length > 0 && (
          <select value={sourceFilter} onChange={e => setSourceFilter(e.target.value)}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400">
            <option value="">All sources</option>
            {sources.map(s => <option key={s} value={s}>{SOURCE_LABELS[s] || s}</option>)}
          </select>
        )}
        <div className="text-sm text-gray-500 ml-auto">
          {loading ? 'Loading…' : `${visible.length} record${visible.length !== 1 ? 's' : ''}${activeSkuFilter ? ` for ${activeSkuFilter}` : ''}`}
        </div>
      </div>

      {loading ? (
        <div className="text-center py-16 text-gray-400">Loading…</div>
      ) : visible.length === 0 ? (
        <div className="text-center py-16 text-gray-400">
          {activeSkuFilter
            ? `No log entries for SKU ${activeSkuFilter}`
            : 'No stock changes logged yet. All changes from now on will appear here.'}
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">Date / Time</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">SKU</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">Source</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">Reference</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">Change</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">Before</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">After</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {visible.map(row => (
                <tr key={row.id} className="hover:bg-gray-50">
                  <td className="px-4 py-2.5 text-xs text-gray-500 whitespace-nowrap font-mono">{fmtTs(row.created_at)}</td>
                  <td className="px-4 py-2.5 font-mono font-bold text-gray-800 text-xs">
                    <button onClick={() => { setSkuSearch(row.sku); setActiveSkuFilter(row.sku); load(row.sku) }}
                      className="hover:text-indigo-600 hover:underline">{row.sku}</button>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${SOURCE_COLORS[row.source] || 'bg-gray-100 text-gray-600'}`}>
                      {SOURCE_LABELS[row.source] || row.source}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-gray-600">{row.reference || '—'}</td>
                  <td className="px-4 py-2.5 text-right">
                    <span className={`font-bold text-sm ${row.change_qty > 0 ? 'text-green-600' : 'text-red-600'}`}>
                      {row.change_qty > 0 ? `+${row.change_qty}` : row.change_qty}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right text-xs text-gray-500 font-mono">{row.qty_before ?? '—'}</td>
                  <td className="px-4 py-2.5 text-right text-xs font-mono font-semibold text-gray-800">{row.qty_after ?? '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-gray-500">{row.notes || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
