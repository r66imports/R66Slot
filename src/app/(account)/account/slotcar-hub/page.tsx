'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'

interface HubItem {
  sku: string; description: string; qty: number; requested: number; brand: string; image: string
  /** As per the hub's Sales Order: retail, and the price after the order's discount. */
  retail: number; price: number; discountPct: number
}
interface Hub { id: string; name: string; mine: boolean; totalQty: number; items: HubItem[] }
interface Req {
  id: string; sku: string; description: string; qty: number; note: string
  holderName: string; requesterName: string; status: 'pending' | 'accepted' | 'declined' | 'cancelled'
  createdAt: string; decidedAt?: string; mySoNumbers: string[]; incoming: boolean
}
interface Asking { hub: Hub; item: HubItem }
interface Row { sku: string; description: string; image: string; at: Map<string, HubItem> }
interface Brand { name: string; rows: Row[]; units: number; myUnits: number; hubs: number }

function fmtR(n: number) { return 'R' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') }
/** Discounted price per the Sales Order, retail struck through underneath when there is a discount. */
function Price({ it }: { it: HubItem }) {
  if (!it.retail) return null
  return (
    <div className="mt-1 leading-tight whitespace-nowrap">
      <div className="text-[17px] font-semibold text-gray-800">{fmtR(it.price)}</div>
      {it.price < it.retail && (
        <div className="text-[14px] text-gray-400"><s>{fmtR(it.retail)}</s> · less {it.discountPct}%</div>
      )}
    </div>
  )
}

function fmtDate(iso?: string) {
  return iso ? new Date(iso).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'
}
const STATUS: Record<Req['status'], string> = {
  pending: 'text-amber-600', accepted: 'text-green-600', declined: 'text-gray-400', cancelled: 'text-gray-400',
}

export default function ResellerHubPage() {
  const [hubs, setHubs] = useState<Hub[]>([])
  const [requests, setRequests] = useState<Req[]>([])
  const [hasHub, setHasHub] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [search, setSearch] = useState('')
  const [asking, setAsking] = useState<Asking | null>(null)
  const [askQty, setAskQty] = useState(1)
  const [askNote, setAskNote] = useState('')
  const [busy, setBusy] = useState('')
  const [openBrand, setOpenBrand] = useState<string | null>(null)

  const load = async () => {
    try {
      const res = await fetch('/api/account/slotcar-hub')
      if (res.status === 401) { window.location.href = '/account/login'; return }
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Could not load the hub')
      if (d.isReseller !== true) { window.location.href = '/account'; return }
      setHubs(d.hubs || []); setRequests(d.requests || []); setHasHub(!!d.hasHub)
    } catch (e: any) { setError(e.message) } finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])

  // Mine first, then the other hubs.
  const cols = useMemo(() => [...hubs].sort((a, b) => Number(b.mine) - Number(a.mine)), [hubs])
  // Grouped by brand, like Admin → Products. A brand block opens every SKU and the hub holding it.
  const brands = useMemo(() => {
    const rowMap = new Map<string, Row & { brand: string }>()
    for (const h of hubs) for (const it of h.items) {
      const r = rowMap.get(it.sku) || { sku: it.sku, description: it.description, image: it.image, brand: it.brand || 'Other', at: new Map() }
      r.at.set(h.id, it)
      rowMap.set(it.sku, r)
    }
    const myId = hubs.find(h => h.mine)?.id
    const map = new Map<string, Brand>()
    for (const r of rowMap.values()) {
      const b = map.get(r.brand) || { name: r.brand, rows: [], units: 0, myUnits: 0, hubs: 0 }
      b.rows.push(r)
      map.set(r.brand, b)
    }
    for (const b of map.values()) {
      b.rows.sort((x, y) => x.description.localeCompare(y.description))
      const ids = new Set<string>()
      for (const r of b.rows) for (const [id, it] of r.at) {
        b.units += it.qty
        ids.add(id)
        if (id === myId) b.myUnits += it.qty
      }
      b.hubs = ids.size
    }
    return Array.from(map.values())
      .sort((a, b) => Number(a.name === 'Other') - Number(b.name === 'Other') || a.name.localeCompare(b.name))
  }, [hubs])

  const q = search.trim().toLowerCase()
  const rowMatches = (r: Row) => r.description.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q)
  const shownBrands = brands.filter(b => !q || b.name.toLowerCase().includes(q) || b.rows.some(rowMatches))
  const brand = brands.find(b => b.name === openBrand) || null
  // In the pop-up a brand-name search shows every SKU; an item/SKU search narrows the list.
  const brandRows = brand ? (!q || brand.name.toLowerCase().includes(q) ? brand.rows : brand.rows.filter(rowMatches)) : []

  const incoming = requests.filter(r => r.incoming && r.status === 'pending')
  const outgoing = requests.filter(r => !r.incoming && r.status === 'pending')
  const history = requests.filter(r => r.status !== 'pending').slice(0, 30)

  const act = async (body: any, okMsg: string) => {
    setBusy(body.id || 'ask'); setError(''); setDone('')
    try {
      const res = await fetch('/api/account/slotcar-hub', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Could not complete that')
      setDone(okMsg)
      setAsking(null); setAskNote('')
      await load()
    } catch (e: any) { setError(e.message) } finally { setBusy('') }
  }

  const openAsk = (hub: Hub, item: HubItem) => { setAsking({ hub, item }); setAskQty(1); setAskNote(''); setDone(''); setError('') }

  if (loading) return <div className="bg-white rounded-lg shadow-sm p-8 text-gray-400">Loading…</div>

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-lg shadow-sm p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold">Slotcar Hub</h2>
            <p className="text-sm text-gray-500 mt-1">Every reseller&apos;s location is a hub. See what is at each hub and ask another hub for stock. When they accept, it moves onto your consignment order.</p>
          </div>
          <Link href="/account/consignment" className="px-4 py-2 rounded-lg border text-sm font-semibold hover:bg-gray-50 whitespace-nowrap">← Consignment Checklist</Link>
        </div>

        {error && <div className="mt-4 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>}
        {done && <div className="mt-4 px-4 py-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-700">{done}</div>}

        {hubs.length > 0 && (
          <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-2">
            {cols.map(h => (
              <div key={h.id} className={`rounded-lg border px-3 py-2 min-w-0 ${h.mine ? 'border-green-400 bg-green-50' : 'border-gray-200 bg-white'}`}>
                <div className="text-[10px] uppercase tracking-wide text-gray-400 truncate">{h.mine ? 'Your hub' : 'Hub'}</div>
                <div className="font-bold truncate" title={h.name}>{h.name}</div>
                <div className="text-[11px] text-gray-500">{h.totalQty} units · {h.items.length} items</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {incoming.length > 0 && (
        <div className="bg-white rounded-lg shadow-sm p-6 border-2 border-amber-300">
          <h3 className="font-bold mb-1">Requests for your stock ({incoming.length})</h3>
          <p className="text-xs text-gray-500 mb-3">Accept once you have handed the stock over. It comes off your consignment order and goes onto theirs. You stop owing for it, and they start owing for it.</p>
          <div className="space-y-2">
            {incoming.map(r => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-b last:border-0 pb-2">
                <div className="text-sm min-w-0">
                  <b>{r.requesterName}</b> asks for <b>{r.qty}</b> × {r.description}
                  <div className="text-xs text-gray-500">{fmtDate(r.createdAt)}{r.note ? ` · “${r.note}”` : ''}</div>
                </div>
                <div className="flex gap-2">
                  <button disabled={!!busy} onClick={() => act({ action: 'accept', id: r.id }, `✓ ${r.qty} × ${r.description} moved to ${r.requesterName}`)}
                    className="px-4 py-1.5 rounded-lg bg-green-600 text-white text-sm font-semibold hover:bg-green-700 disabled:opacity-40">
                    {busy === r.id ? 'Moving…' : 'Accept'}
                  </button>
                  <button disabled={!!busy} onClick={() => act({ action: 'decline', id: r.id }, 'Request declined')}
                    className="px-4 py-1.5 rounded-lg border text-sm hover:bg-gray-50 disabled:opacity-40">Decline</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-white rounded-lg shadow-sm p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h3 className="font-bold">Stock at the hubs <span className="text-gray-400 font-normal text-sm">— {brands.length} brands</span></h3>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search brands, items or SKU"
            className="w-full sm:w-72 px-3 py-2 border rounded-lg text-sm" />
        </div>
        {!hasHub && hubs.length > 0 && (
          <p className="mb-3 text-xs text-gray-500">You need consignment stock of your own before you can request from another hub.</p>
        )}
        {hubs.length === 0 ? (
          <p className="text-gray-400 text-center py-8">No hub has consignment stock right now.</p>
        ) : shownBrands.length === 0 ? (
          <p className="text-gray-400 text-center py-8">Nothing matches &ldquo;{search}&rdquo;.</p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
            {shownBrands.map(b => (
              <button key={b.name} onClick={() => { setOpenBrand(b.name); setAsking(null) }}
                className="text-left rounded-lg border border-gray-200 bg-white px-3 py-2.5 hover:border-blue-400 hover:shadow-sm transition min-w-0">
                <div className="font-bold text-sm truncate border-b pb-1.5 mb-1.5" title={b.name}>{b.name}</div>
                <div className="flex justify-between text-[11px] text-gray-500"><span>SKUs</span><b className="text-gray-800">{b.rows.length}</b></div>
                <div className="flex justify-between text-[11px] text-gray-500"><span>Units</span><b className="text-gray-800">{b.units}</b></div>
                <div className="flex justify-between text-[11px] text-gray-500"><span>Hubs</span><b className="text-gray-800">{b.hubs}</b></div>
                {b.myUnits > 0 && <div className="flex justify-between text-[11px] text-green-700"><span>Yours</span><b>{b.myUnits}</b></div>}
              </button>
            ))}
          </div>
        )}
      </div>

      {brand && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-start sm:items-center justify-center p-2 sm:p-6" onClick={() => setOpenBrand(null)}>
          <div className="bg-white rounded-lg shadow-xl w-full max-w-7xl max-h-[94vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b">
              <div className="min-w-0">
                <h3 className="text-[22px] font-bold truncate">{brand.name}</h3>
                <p className="text-[14px] text-gray-500">{brandRows.length} SKU{brandRows.length === 1 ? '' : 's'} · {brand.units} units across {brand.hubs} hub{brand.hubs === 1 ? '' : 's'}</p>
              </div>
              <button onClick={() => setOpenBrand(null)} className="px-3 py-1.5 rounded-lg border text-[17px] hover:bg-gray-50">Close</button>
            </div>

            {asking && (
              <div className="mx-5 mt-4 p-4 rounded-lg border-2 border-blue-300 bg-blue-50/40">
                <div className="font-bold text-sm">Request from {asking.hub.name}</div>
                <p className="text-sm mt-0.5">{asking.item.description}</p>
                <p className="text-xs text-gray-500">{asking.item.qty} at this hub{asking.item.requested > 0 ? ` · ${asking.item.requested} already requested` : ''}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button onClick={() => setAskQty(n => Math.max(1, n - 1))} disabled={askQty <= 1} className="w-8 h-8 rounded border bg-white hover:bg-gray-100 disabled:opacity-30">−</button>
                  <span className="w-10 text-center font-bold">{askQty}</span>
                  <button onClick={() => setAskQty(n => Math.min(asking.item.qty, n + 1))} disabled={askQty >= asking.item.qty} className="w-8 h-8 rounded border bg-white hover:bg-gray-100 disabled:opacity-30">+</button>
                  <input value={askNote} onChange={e => setAskNote(e.target.value)} placeholder="Note (optional)"
                    className="flex-1 min-w-[160px] px-3 py-1.5 border rounded-lg text-sm" />
                  <button disabled={!!busy}
                    onClick={() => act({ action: 'request', hubId: asking.hub.id, sku: asking.item.sku, qty: askQty, note: askNote }, `✓ Asked ${asking.hub.name} for ${askQty} × ${asking.item.description}`)}
                    className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-40">
                    {busy === 'ask' ? 'Sending…' : 'Send request'}
                  </button>
                  <button onClick={() => setAsking(null)} className="px-3 py-1.5 rounded-lg border bg-white text-sm hover:bg-gray-50">Cancel</button>
                </div>
              </div>
            )}

            <div className="overflow-auto px-5 py-3">
              <table className="w-full text-[19px]">
                <thead className="text-[17px] uppercase text-gray-400 border-b sticky top-0 bg-white">
                  <tr>
                    <th className="text-left py-2 pr-2">Item</th>
                    {cols.map(h => (
                      <th key={h.id} className={`text-center py-2 px-2 whitespace-nowrap ${h.mine ? 'text-green-700' : ''}`}>{h.mine ? 'You' : h.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {brandRows.map(r => (
                    <tr key={r.sku} className="border-b last:border-0">
                      <td className="py-3 pr-3 min-w-[384px]">
                        <div className="flex items-center gap-4">
                          {r.image
                            ? <img src={r.image} alt="" className="w-[115px] h-[115px] object-contain rounded bg-gray-50 shrink-0" />
                            : <div className="w-[115px] h-[115px] rounded bg-gray-100 shrink-0" />}
                          <span>{r.description}</span>
                        </div>
                      </td>
                      {cols.map(h => {
                        const it = r.at.get(h.id)
                        if (!it) return <td key={h.id} className="py-2 px-2 text-center text-gray-300">—</td>
                        if (h.mine) return (
                          <td key={h.id} className="py-3 px-3 text-center bg-green-50">
                            <div className="text-[22px] font-bold text-green-700">{it.qty}</div>
                            <Price it={it} />
                          </td>
                        )
                        return (
                          <td key={h.id} className="py-2 px-2 text-center">
                            <button disabled={!hasHub} onClick={() => openAsk(h, it)} title={hasHub ? `Request from ${h.name}` : ''}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border hover:bg-blue-50 hover:border-blue-300 disabled:hover:bg-transparent disabled:cursor-default">
                              <b className="text-[22px]">{it.qty}</b>{hasHub && <span className="text-[14px] text-blue-600">Request</span>}
                            </button>
                            <Price it={it} />
                            {it.requested > 0 && <div className="text-[14px] text-amber-600">{it.requested} asked</div>}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {(outgoing.length > 0 || history.length > 0) && (
        <div className="bg-white rounded-lg shadow-sm p-6">
          <h3 className="font-bold mb-3">Hub transfers</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs uppercase text-gray-400 border-b">
                <tr><th className="text-left py-2">Date</th><th className="text-left py-2">Item</th><th className="text-right py-2 px-2">Qty</th><th className="text-left py-2 px-2">From → To</th><th className="text-right py-2">Status</th></tr>
              </thead>
              <tbody>
                {[...outgoing, ...history].map(r => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="py-2 text-gray-500 whitespace-nowrap">{fmtDate(r.decidedAt || r.createdAt)}</td>
                    <td className="py-2 pr-2">{r.description}</td>
                    <td className="py-2 px-2 text-right font-semibold">{r.qty}</td>
                    <td className="py-2 px-2 whitespace-nowrap">{r.incoming ? 'You' : r.holderName} → {r.incoming ? r.requesterName : 'You'}</td>
                    <td className="py-2 text-right whitespace-nowrap">
                      {r.status === 'pending' && !r.incoming ? (
                        <span className="inline-flex items-center gap-2">
                          <span className={STATUS.pending + ' font-semibold'}>Waiting</span>
                          <button disabled={!!busy} onClick={() => act({ action: 'cancel', id: r.id }, 'Request withdrawn')} className="text-xs underline text-gray-500">Withdraw</button>
                        </span>
                      ) : (
                        <span className={`${STATUS[r.status]} font-semibold capitalize`}>
                          {r.status}{r.status === 'accepted' && r.mySoNumbers?.length ? ` · ${r.mySoNumbers.join(', ')}` : ''}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
