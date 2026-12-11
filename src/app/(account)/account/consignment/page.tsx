'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'

interface PricedLine { description: string; qty: number; unitPrice: number; netUnit: number; net: number }
interface Line extends PricedLine { lineId: string; reported: number; remaining: number; image?: string }
interface SoInvoice {
  id: string; docNumber: string; date: string; status: string; discountPct: number
  qty: number; total: number; paid: number; due: number; lines: PricedLine[]
}
interface SalesOrder {
  soId: string; soNumber: string; date: string; clientName: string; sourceQuoteNumber: string; lines: Line[]
  totalQty: number; totalReported: number; totalRemaining: number; sentQty: number; soldQty: number
  discountPct: number; outValue: number; outValueNet: number
  invoicedTotal: number; paid: number; due: number; invoices: SoInvoice[]
}

function Tile({ label, value, sub, tone = 'text-gray-900' }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 min-w-0">
      <div className="text-[10px] uppercase tracking-wide text-gray-400 truncate" title={label}>{label}</div>
      <div className={`text-base font-bold ${tone}`}>{value}</div>
      {sub && <div className="text-[11px] text-gray-500 truncate" title={sub}>{sub}</div>}
    </div>
  )
}
interface Report { id: string; soNumber: string; status: 'new' | 'invoiced' | 'rejected'; createdAt: string; invoiceNumber?: string; totalQty: number }

function fmtR(n: number) { return 'R ' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') }
function fmtDate(iso: string) {
  return iso ? new Date(iso).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'
}

export default function ConsignmentChecklistPage() {
  const [orders, setOrders] = useState<SalesOrder[]>([])
  const [reports, setReports] = useState<Report[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<string>('')
  const [sold, setSold] = useState<Record<string, number>>({})
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState('')
  const [search, setSearch] = useState('')

  const load = async () => {
    try {
      const res = await fetch('/api/account/consignment')
      if (res.status === 401) { window.location.href = '/account/login'; return }
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Could not load your consignment stock')
      if (d.isReseller !== true) { window.location.href = '/account'; return }
      setOrders(d.salesOrders || [])
      setReports(d.reports || [])
    } catch (e: any) { setError(e.message) } finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])

  const so = orders.find(o => o.soId === selected)
  const picked = useMemo(() => so ? so.lines.filter(l => (sold[l.lineId] || 0) > 0) : [], [so, sold])
  const pickedQty = picked.reduce((s, l) => s + (sold[l.lineId] || 0), 0)
  const pickedValue = picked.reduce((s, l) => s + (sold[l.lineId] || 0) * l.netUnit, 0)
  // Search by SKU or product name — line description is "SKU – Title". Ticked qtys survive filtering.
  const shownLines = useMemo(() => {
    if (!so) return []
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (terms.length === 0) return so.lines
    return so.lines.filter(l => { const d = l.description.toLowerCase(); return terms.every(t => d.includes(t)) })
  }, [so, search])

  const setQty = (l: Line, q: number) => setSold(p => ({ ...p, [l.lineId]: Math.max(0, Math.min(l.remaining, q)) }))

  const submit = async () => {
    if (!so || picked.length === 0) return
    setSending(true); setError(''); setDone('')
    try {
      const res = await fetch('/api/account/consignment', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ soId: so.soId, note: note.trim() || undefined, lines: picked.map(l => ({ lineId: l.lineId, qty: sold[l.lineId] })) }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Could not send')
      setDone(`✓ Sent — ${pickedQty} item${pickedQty === 1 ? '' : 's'} off ${so.soNumber}. We'll invoice you for these.`)
      setSold({}); setNote('')
      await load()
    } catch (e: any) { setError(e.message) } finally { setSending(false) }
  }

  if (loading) return <div className="bg-white rounded-lg shadow-sm p-8 text-gray-400">Loading…</div>

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-lg shadow-sm p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold">Consignment Checklist</h2>
            <p className="text-sm text-gray-500 mt-1">Pick a consignment order, tick off the qtys you have sold, and send. We&apos;ll invoice you for what you sold.</p>
          </div>
          {/* Rule 71 — every reseller's location is a hub; see and request each other's stock. */}
          <Link href="/account/slotcar-hub" className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 whitespace-nowrap">
            Slotcar Hub →
          </Link>
        </div>

        {error && <div className="mt-4 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>}
        {done && <div className="mt-4 px-4 py-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-700">{done}</div>}

        {orders.length === 0 && (
          <p className="mt-6 text-gray-400 text-center py-8">You have no consignment stock with us right now.</p>
        )}
      </div>

      {orders.length > 0 && (
        <div className="bg-white rounded-lg shadow-sm p-6">
          <h3 className="font-bold mb-4">Your consignment orders <span className="text-gray-400 font-normal text-sm">— {orders.length} order{orders.length === 1 ? '' : 's'}</span></h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
            {orders.map(o => (
              <button key={o.soId} onClick={() => { setSelected(o.soId); setSold({}); setNote(''); setSearch(''); setDone(''); setError('') }}
                className="text-left rounded-lg border border-gray-200 bg-white px-3 py-2.5 hover:border-blue-400 hover:shadow-sm transition min-w-0">
                <div className="font-bold text-sm font-mono truncate border-b pb-1.5 mb-1.5" title={o.soNumber}>{o.soNumber}</div>
                <div className="flex justify-between text-[11px] text-gray-500"><span>Date</span><b className="text-gray-800">{fmtDate(o.date)}</b></div>
                <div className="flex justify-between text-[11px] text-gray-500"><span>SKUs</span><b className="text-gray-800">{o.lines.length}</b></div>
                <div className="flex justify-between text-[11px] text-gray-500"><span>With you</span><b className="text-gray-800">{o.totalQty}</b></div>
                <div className="flex justify-between text-[11px] text-gray-500"><span>Left to report</span><b className="text-gray-800">{o.totalRemaining}</b></div>
                {o.soldQty > 0 && <div className="flex justify-between text-[11px] text-green-700"><span>Sold</span><b>{o.soldQty}</b></div>}
                {o.due > 0.005 && <div className="flex justify-between text-[11px] text-red-600"><span>You owe</span><b>{fmtR(o.due)}</b></div>}
              </button>
            ))}
          </div>
        </div>
      )}

      {so && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-start sm:items-center justify-center p-2 sm:p-6" onClick={() => setSelected('')}>
          <div className="bg-white rounded-lg shadow-xl w-full max-w-7xl max-h-[94vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b">
              <div className="min-w-0">
                <h3 className="text-[22px] font-bold font-mono truncate">{so.soNumber}</h3>
                <p className="text-[14px] text-gray-500">
                  {fmtDate(so.date)} · {so.lines.length} SKU{so.lines.length === 1 ? '' : 's'} · {so.totalRemaining} of {so.totalQty} left to report
                </p>
              </div>
              <button onClick={() => setSelected('')} className="px-3 py-1.5 rounded-lg border text-[17px] hover:bg-gray-50">Close</button>
            </div>

            <div className="overflow-auto px-5 py-3">
              {error && <div className="mb-3 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>}
              {done && <div className="mb-3 px-4 py-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-700">{done}</div>}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <Tile label="Sent to you" value={`${so.sentQty} units`} sub={so.sourceQuoteNumber ? `${so.sourceQuoteNumber} → ${so.soNumber}` : so.soNumber} />
                <Tile label="Sold (invoiced)" value={`${so.soldQty} units`} sub={`${so.invoices.length} invoice${so.invoices.length === 1 ? '' : 's'}`} tone="text-green-700" />
                <Tile label="Still with you" value={`${so.totalQty} units`} sub={so.totalReported > 0 ? `${so.totalReported} sent to us, not yet invoiced` : undefined} />
                <Tile label="Your discount" value={`${so.discountPct}%`} sub="on the whole order" />
                <Tile label="Still with you — full price" value={fmtR(so.outValue)} />
                <Tile label={so.discountPct > 0 ? `Still with you — less ${so.discountPct}%` : 'Still with you — your price'} value={fmtR(so.outValueNet)} />
                <Tile label="Invoiced to date" value={fmtR(so.invoicedTotal)} sub={`Paid ${fmtR(so.paid)}`} />
                <Tile label="You owe" value={fmtR(so.due)} tone={so.due > 0.005 ? 'text-red-600' : 'text-green-700'} sub={so.due > 0.005 ? 'on invoices below' : 'all paid up'} />
              </div>

              <div className="mt-4 flex items-center gap-2">
                <input type="search" value={search} onChange={e => setSearch(e.target.value)}
                  placeholder="Search product or SKU on this order…"
                  className="flex-1 min-w-0 px-3 py-2 border rounded-lg text-[16px]" />
                {search && <span className="text-sm text-gray-500 whitespace-nowrap">{shownLines.length} of {so.lines.length}</span>}
              </div>

              <table className="mt-3 w-full text-[19px]">
                <thead className="text-[17px] uppercase text-gray-400 border-b sticky top-0 bg-white z-10">
                  <tr>
                    <th className="text-left py-2 pr-2">Item</th>
                    <th className="text-center py-2 px-2 whitespace-nowrap">Price</th>
                    <th className="text-center py-2 px-2 whitespace-nowrap text-green-700">With you</th>
                    <th className="text-center py-2 px-2 whitespace-nowrap">Reported</th>
                    <th className="text-center py-2 px-2 whitespace-nowrap">Left</th>
                    <th className="text-center py-2 px-2 whitespace-nowrap">Sold now</th>
                  </tr>
                </thead>
                <tbody>
                  {shownLines.length === 0 && (
                    <tr><td colSpan={6} className="py-8 text-center text-gray-400 text-[16px]">No items on {so.soNumber} match &ldquo;{search}&rdquo;</td></tr>
                  )}
                  {shownLines.map(l => {
                    const q = sold[l.lineId] || 0
                    const full = l.remaining === 0
                    return (
                      <tr key={l.lineId} className={`border-b last:border-0 ${q > 0 ? 'bg-green-50' : ''} ${full ? 'opacity-50' : ''}`}>
                        <td className="py-3 pr-3 min-w-[384px]">
                          <label className="flex items-center gap-4 cursor-pointer">
                            <input type="checkbox" disabled={full} checked={q > 0}
                              onChange={e => setQty(l, e.target.checked ? 1 : 0)} className="w-5 h-5 accent-green-600 shrink-0" />
                            {l.image
                              ? <img src={l.image} alt="" className="w-[115px] h-[115px] object-contain rounded bg-gray-50 shrink-0" />
                              : <div className="w-[115px] h-[115px] rounded bg-gray-100 shrink-0" />}
                            <span>{l.description}</span>
                          </label>
                        </td>
                        <td className="py-3 px-3 text-center">
                          <div className="leading-tight whitespace-nowrap">
                            <div className="text-[17px] font-semibold text-gray-800">{fmtR(l.netUnit)}</div>
                            {l.netUnit < l.unitPrice && (
                              <div className="text-[14px] text-gray-400"><s>{fmtR(l.unitPrice)}</s> · less {so.discountPct}%</div>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-center bg-green-50"><div className="text-[22px] font-bold text-green-700">{l.qty}</div></td>
                        <td className="py-3 px-3 text-center text-gray-500">{l.reported}</td>
                        <td className="py-3 px-3 text-center"><b className="text-[22px]">{l.remaining}</b></td>
                        <td className="py-3 px-3">
                          {full ? <div className="text-center text-[14px] text-green-600 font-semibold">All reported</div> : (
                            <div className="flex items-center justify-center gap-1">
                              <button onClick={() => setQty(l, q - 1)} disabled={q === 0} className="w-9 h-9 rounded border hover:bg-gray-100 disabled:opacity-30">−</button>
                              <span className="w-10 text-center text-[22px] font-bold">{q}</span>
                              <button onClick={() => setQty(l, q + 1)} disabled={q >= l.remaining} className="w-9 h-9 rounded border hover:bg-gray-100 disabled:opacity-30">+</button>
                              <button onClick={() => setQty(l, l.remaining)} disabled={q >= l.remaining} className="ml-1 px-2 h-9 text-[14px] rounded border hover:bg-gray-100 disabled:opacity-30">All</button>
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>

              <textarea value={note} onChange={e => setNote(e.target.value)} placeholder="Note (optional)" rows={2}
                className="mt-4 w-full px-3 py-2 border rounded-lg text-sm" />

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-gray-600">{pickedQty} item{pickedQty === 1 ? '' : 's'} ticked · {fmtR(pickedValue)}</p>
                <button onClick={submit} disabled={sending || pickedQty === 0}
                  className="px-5 py-2 rounded-lg bg-green-600 text-white text-sm font-semibold hover:bg-green-700 disabled:opacity-40">
                  {sending ? 'Sending…' : 'Send sold qtys'}
                </button>
              </div>

              {so.invoices.length > 0 && (
                <div className="mt-6 border-t pt-4">
                  <h3 className="font-bold mb-1">Invoiced from {so.soNumber}</h3>
                  <p className="text-xs text-gray-500 mb-3">Each batch you sell is invoiced on its own new invoice.</p>
                  <div className="space-y-5">
                    {so.invoices.map(inv => (
                      <div key={inv.id}>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <span className="font-mono font-bold">{inv.docNumber} <span className="font-sans font-normal text-gray-500">· {fmtDate(inv.date)} · {inv.qty} item{inv.qty === 1 ? '' : 's'}</span></span>
                          <span>
                            Total <b>{fmtR(inv.total)}</b> · Paid <span className="text-green-700 font-semibold">{fmtR(inv.paid)}</span> · {inv.due > 0.005
                              ? <span className="text-red-600 font-bold">Due {fmtR(inv.due)}</span>
                              : <span className="text-green-700 font-bold">Paid up</span>}
                          </span>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs mt-2">
                            <thead className="text-gray-400 uppercase border-b">
                              <tr>
                                <th className="text-left py-1">Item</th>
                                <th className="text-right py-1 px-2">Qty</th>
                                <th className="text-right py-1 px-2">Price</th>
                                {inv.discountPct > 0 && <th className="text-right py-1 px-2">Less {inv.discountPct}%</th>}
                                <th className="text-right py-1">Line</th>
                              </tr>
                            </thead>
                            <tbody>
                              {inv.lines.map((l, i) => (
                                <tr key={i} className="border-b last:border-0">
                                  <td className="py-1.5 pr-2">{l.description}</td>
                                  <td className="py-1.5 px-2 text-right font-semibold">{l.qty}</td>
                                  <td className="py-1.5 px-2 text-right text-gray-500 whitespace-nowrap">{fmtR(l.unitPrice)}</td>
                                  {inv.discountPct > 0 && <td className="py-1.5 px-2 text-right whitespace-nowrap">{fmtR(l.netUnit)}</td>}
                                  <td className="py-1.5 text-right font-semibold whitespace-nowrap">{fmtR(l.net)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {reports.length > 0 && (
        <div className="bg-white rounded-lg shadow-sm p-6">
          <h3 className="font-bold mb-3">Sent so far</h3>
          <table className="w-full text-sm">
            <thead className="text-xs uppercase text-gray-400 border-b">
              <tr><th className="text-left py-2">Date</th><th className="text-left py-2">Order</th><th className="text-right py-2">Qty</th><th className="text-right py-2">Status</th></tr>
            </thead>
            <tbody>
              {reports.map(r => (
                <tr key={r.id} className="border-b last:border-0">
                  <td className="py-2 text-gray-500">{fmtDate(r.createdAt)}</td>
                  <td className="py-2 font-mono">{r.soNumber}</td>
                  <td className="py-2 text-right">{r.totalQty}</td>
                  <td className="py-2 text-right">
                    {r.status === 'invoiced' ? <span className="text-green-600 font-semibold">Invoiced {r.invoiceNumber}</span>
                      : r.status === 'rejected' ? <span className="text-gray-400">Returned to your list</span>
                      : <span className="text-amber-600 font-semibold">Received</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
