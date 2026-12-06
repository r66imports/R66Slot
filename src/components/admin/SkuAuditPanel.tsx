'use client'

/**
 * One SKU's Stock Audit — the same figures as the row on /admin/stock-audit (Logged In,
 * Total Sold, Reserved, In Stock Now, every document it sold on) plus where the stock came
 * in: R66Slot (SKU on a worksheet) or Route 66 Imports (loaded into Inventory by hand).
 * Shown in the Stock Adjustment pop-up opened from an order, so you can see
 * what was sold before you adjust.
 */

import { useEffect, useState } from 'react'

interface AuditDoc { docNumber: string; type: 'invoice' | 'salesorder' | 'siteorder'; date: string; clientName: string; qty: number; synced: boolean }
interface AuditRow {
  sku: string; title: string; supplier: string; currentQty: number
  impliedStarting: number; startingSource: 'log' | 'worksheet' | 'derived'
  totalSoldQty: number; syncedSoldQty: number; totalReservedQty: number
  invoices: AuditDoc[]; variance: number | null; historyPartial?: boolean; noIntakeLogged?: boolean
  importedVia?: 'emporium' | 'imports'; worksheets?: string[]
}

function fmt(d: string) {
  if (!d) return '—'
  try { return new Date(d).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' }) }
  catch { return d }
}

export function ImportedViaBadge({ via, worksheets }: { via?: 'emporium' | 'imports'; worksheets?: string[] }) {
  if (!via) return null
  return via === 'emporium' ? (
    <span title={worksheets?.length ? `On worksheet: ${worksheets.join(', ')}` : undefined}
      className="inline-block px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-800">
      Imported through R66Slot{worksheets?.length ? ` · ${worksheets[0]}${worksheets.length > 1 ? ` +${worksheets.length - 1}` : ''}` : ''}
    </span>
  ) : (
    <span className="inline-block px-2 py-0.5 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-800">
      Imported through Route 66 Imports
    </span>
  )
}

/** The open, unsaved document: what this SKU's lines add up to on it right now. The
 *  audit only knows the saved copy, so the difference is laid over it live. */
export interface PendingDoc {
  docNumber: string
  type: 'invoice' | 'salesorder'
  nowQty: number
  /** Document has already taken its units off the book — a Save puts removed units back. */
  deducted: boolean
}

export default function SkuAuditPanel({ sku, refreshKey, pending, onStockShift }: {
  sku: string; refreshKey?: number; pending?: PendingDoc
  /** How far the unsaved order moves this SKU's stock once saved (0 = no change). */
  onStockShift?: (shift: number) => void
}) {
  const [row, setRow] = useState<AuditRow | null | undefined>(undefined)
  const [err, setErr] = useState('')

  useEffect(() => {
    let live = true
    setErr('')
    fetch(`/api/admin/orders/stock-audit?sku=${encodeURIComponent(sku)}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(d => {
        if (!live) return
        if (d.error) { setErr(d.error); setRow(null); return }
        setRow((d.rows || [])[0] ?? null)
      })
      .catch(() => { if (live) { setErr('Could not load the stock audit'); setRow(null) } })
    return () => { live = false }
  }, [sku, refreshKey])

  // Tell the Stock Adjustment box how the unsaved order moves stock, so its In stock and
  // New QTY move with the audit. Only a deducted order puts units back on Save.
  const shift = (() => {
    if (!row || !pending?.deducted) return 0
    const key = pending.docNumber.trim().toUpperCase()
    const saved = row.invoices
      .filter(d => d.docNumber.trim().toUpperCase() === key && d.type === pending.type)
      .reduce((a, d) => a + d.qty, 0)
    return saved - pending.nowQty
  })()
  useEffect(() => { onStockShift?.(shift) }, [shift]) // eslint-disable-line react-hooks/exhaustive-deps

  if (row === undefined) return <p className="text-xs text-gray-400">Loading stock audit…</p>
  if (err) return <p className="text-xs text-red-600">{err}</p>
  if (!row) return <p className="text-xs text-gray-500">No Stock Audit record for {sku}.</p>

  const v = row.variance ?? 0
  // Live overlay: saved qty of this SKU on the open document vs what its lines say now.
  const docKey = pending?.docNumber.trim().toUpperCase() || ''
  const isThisDoc = (d: AuditDoc) => !!docKey && d.docNumber.trim().toUpperCase() === docKey && d.type === pending!.type
  const savedQty = row.invoices.filter(isThisDoc).reduce((a, d) => a + d.qty, 0)
  const delta = pending ? pending.nowQty - savedQty : 0
  const live = {
    sold: row.totalSoldQty + (pending?.type === 'invoice' ? delta : 0),
    reserved: (row.totalReservedQty || 0) + (pending?.type === 'salesorder' ? delta : 0),
    stock: row.currentQty - (pending?.deducted ? delta : 0),
  }
  const changed = (a: number, b: number) => delta !== 0 && a !== b
  const was = (a: number, b: number) => changed(a, b)
    ? <p className="text-[10px] font-semibold text-amber-700">saved {b}</p> : null
  const ring = (a: number, b: number) => changed(a, b) ? ' ring-2 ring-amber-400' : ''
  const docs: (AuditDoc & { _was?: number })[] = delta === 0 ? row.invoices : (() => {
    const out: (AuditDoc & { _was?: number })[] = []
    let placed = false
    for (const d of row.invoices) {
      if (!isThisDoc(d)) { out.push(d); continue }
      if (placed) continue            // several lines on one doc collapse into one live row
      placed = true
      out.push({ ...d, qty: pending!.nowQty, _was: savedQty })
    }
    if (!placed) out.unshift({ docNumber: pending!.docNumber, type: pending!.type, date: '', clientName: '(this order)', qty: pending!.nowQty, synced: pending!.deducted, _was: 0 })
    return out
  })()
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide">Stock Audit</p>
        <ImportedViaBadge via={row.importedVia} worksheets={row.worksheets} />
      </div>
      {row.supplier && <p className="text-xs text-gray-500 -mt-2">Supplier: {row.supplier}</p>}

      {delta !== 0 && (
        <p className="text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
          <strong>Not saved yet.</strong> {pending!.docNumber} has {savedQty} → {pending!.nowQty} of this SKU.
          Figures below show it after Save{pending!.deducted ? ' (the order has already taken its units off the book, so In Stock moves too)' : ''}.
        </p>
      )}

      <div className="grid grid-cols-4 gap-2">
        <div className="bg-gray-50 rounded-lg p-2 text-center">
          <p className="text-[11px] text-gray-500">Logged In</p>
          <p className="text-lg font-bold text-gray-900">{row.impliedStarting}</p>
          <p className="text-[10px] text-gray-400">{row.startingSource === 'log' ? 'from stock log' : row.startingSource === 'worksheet' ? 'from worksheet' : 'nothing logged in'}</p>
        </div>
        <div className={`bg-red-50 rounded-lg p-2 text-center${ring(live.sold, row.totalSoldQty)}`}>
          <p className="text-[11px] text-red-600">Total Sold</p>
          <p className="text-lg font-bold text-red-700">{live.sold}</p>
          {was(live.sold, row.totalSoldQty) ?? <p className="text-[10px] text-gray-400">{row.syncedSoldQty} synced</p>}
        </div>
        <div className={`bg-blue-50 rounded-lg p-2 text-center${ring(live.reserved, row.totalReservedQty || 0)}`}>
          <p className="text-[11px] text-blue-600">Reserved (SO)</p>
          <p className="text-lg font-bold text-blue-700">{live.reserved}</p>
          {was(live.reserved, row.totalReservedQty || 0)}
        </div>
        <div className={`rounded-lg p-2 text-center ${live.stock === 0 ? 'bg-red-50' : 'bg-green-50'}${ring(live.stock, row.currentQty)}`}>
          <p className={`text-[11px] ${live.stock === 0 ? 'text-red-600' : 'text-green-600'}`}>In Stock Now</p>
          <p className={`text-lg font-bold ${live.stock === 0 ? 'text-red-700' : 'text-green-700'}`}>{live.stock}</p>
          {was(live.stock, row.currentQty)}
        </div>
      </div>

      {row.noIntakeLogged ? (
        <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
          <strong>Nothing logged in — cannot be audited.</strong> Logged In is stock + sold added back up.
        </p>
      ) : row.historyPartial ? (
        <p className="text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
          <strong>Partial history.</strong> Sold before its first recorded intake, so the figures are not expected to reconcile.
        </p>
      ) : delta !== 0 ? null : v === 0 ? (
        <p className="text-xs text-gray-500">
          Balances: {row.impliedStarting} logged in − {row.totalSoldQty} sold
          {row.totalReservedQty ? ` − ${row.totalReservedQty} reserved` : ''} = {row.currentQty} in stock
        </p>
      ) : (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          <strong>{Math.abs(v)} unit{Math.abs(v) === 1 ? '' : 's'} unaccounted for.</strong>
          {v > 0 ? ' Stock left without a document behind it.' : ' More went out than was ever booked in.'}
        </p>
      )}

      <div className="border border-gray-200 rounded-lg max-h-56 overflow-y-auto">
        <table className="w-full text-xs">
          <thead className="bg-gray-50 border-b border-gray-200 sticky top-0">
            <tr>
              <th className="text-left px-2 py-1.5 font-semibold text-gray-500 uppercase">Doc #</th>
              <th className="text-left px-2 py-1.5 font-semibold text-gray-500 uppercase">Type</th>
              <th className="text-left px-2 py-1.5 font-semibold text-gray-500 uppercase">Date</th>
              <th className="text-left px-2 py-1.5 font-semibold text-gray-500 uppercase">Client</th>
              <th className="text-right px-2 py-1.5 font-semibold text-gray-500 uppercase">Qty</th>
              <th className="text-center px-2 py-1.5 font-semibold text-gray-500 uppercase">Synced</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {docs.map((d, i) => (
              <tr key={i} className={d._was !== undefined ? (d.qty === 0 ? 'bg-red-50 text-gray-400' : 'bg-amber-50') : d.synced ? '' : 'bg-amber-50'}>
                <td className="px-2 py-1.5 font-mono text-indigo-700 font-semibold">{d.docNumber}</td>
                <td className="px-2 py-1.5">{d.type === 'invoice' ? 'Invoice' : d.type === 'siteorder' ? 'Site Order' : 'Sales Order'}</td>
                <td className="px-2 py-1.5 text-gray-600 whitespace-nowrap">{fmt(d.date)}</td>
                <td className="px-2 py-1.5 text-gray-900 max-w-[140px] truncate">{d.clientName || '—'}</td>
                <td className="px-2 py-1.5 text-right font-bold whitespace-nowrap">
                  {d._was !== undefined
                    ? <span className="text-amber-800">{d._was} → {d.qty}{d.qty === 0 ? ' removed' : ''}</span>
                    : d.qty}
                </td>
                <td className="px-2 py-1.5 text-center">{d.synced ? <span className="text-green-600">✓</span> : <span className="text-amber-600">Pending</span>}</td>
              </tr>
            ))}
            {docs.length === 0 && (
              <tr><td colSpan={6} className="px-2 py-4 text-center text-gray-400">No document history.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
