'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ScannedItem } from '@/lib/sideways-boutique'
import { sidewaysBookmarklet, SIDEWAYS_SHOP_ORIGIN } from '@/lib/sideways-browser-script'

/**
 * Supplier Catalogue → Sideways: log in to slotcar-boutique.com, scan the
 * Sideways category, map each SKU to an Item Category, review, then apply.
 * Unplaced SKUs show up on the Site Build Task List automatically.
 */

interface Status {
  job: { running: boolean; progress: string; error: string; startedAt: string }
  configured: boolean
  scannedAt: string | null
  appliedAt: string | null
  overrides: Record<string, string>
  summary: { total: number; mapped: number; unmatched: number; missingCategory: number; noSku: number; noPrice: number }
  items: ScannedItem[]
  log: { pagesFetched: number; categoriesWalked: string[]; warnings: string[] } | null
}

const FLAG_LABEL: Record<string, string> = {
  unmatched: 'No category',
  'missing-category': 'Category missing on site',
  'no-sku': 'No SKU',
  'no-price': 'No price',
}

const euro = (n: number) => `€${n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`
const when = (iso: string | null) => (iso ? iso.slice(0, 16).replace('T', ' ') : '—')

export default function SidewaysSyncPanel({ onApplied }: { onApplied: () => void }) {
  const [st, setSt] = useState<Status | null>(null)
  const [cats, setCats] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [filter, setFilter] = useState<'flagged' | 'all'>('flagged')
  // Opened by the Update Sideways bookmark: wait for the scan to arrive from the shop tab.
  const [receiving, setReceiving] = useState(false)
  const [scanProgress, setScanProgress] = useState('')
  const bookmarkRef = useRef<HTMLAnchorElement>(null)

  const load = useCallback(async () => {
    const r = await fetch('/api/admin/supplier-catalogue/sideways-sync', { cache: 'no-store' })
    if (r.ok) setSt(await r.json())
  }, [])

  // React refuses javascript: hrefs in JSX, so the bookmark link gets its href directly.
  useEffect(() => {
    bookmarkRef.current?.setAttribute('href', sidewaysBookmarklet(window.location.origin))
  }, [!!st])

  useEffect(() => {
    setReceiving(new URLSearchParams(window.location.search).get('sideways') === 'receive')
    let handled = false
    const onMessage = async (e: MessageEvent) => {
      if (e.origin !== SIDEWAYS_SHOP_ORIGIN || !e.data || typeof e.data !== 'object') return
      if (e.data.type === 'sideways-progress') {
        setReceiving(true)
        setScanProgress(String(e.data.text || ''))
        return
      }
      if (e.data.type !== 'sideways-scan' || !Array.isArray(e.data.items)) return
      // Confirm every copy (the shop tab re-sends until it hears back), upload once.
      ;(e.source as Window | null)?.postMessage({ type: 'sideways-received' }, e.origin)
      if (handled) return
      handled = true
      setScanProgress(`Received ${e.data.items.length} items — uploading…`)
      const r = await fetch('/api/admin/supplier-catalogue/sideways-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'upload', items: e.data.items, log: e.data.log }),
      })
      const d = await r.json().catch(() => ({}))
      setReceiving(false)
      setScanProgress('')
      setMsg(
        r.ok
          ? { kind: 'ok', text: `Scan received — ${d.summary.total} items, ${d.summary.mapped} with a category. Check the flagged list, then press Apply to catalogue.` }
          : { kind: 'err', text: d.error || 'Upload failed' }
      )
      load()
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [load])

  useEffect(() => {
    load()
    fetch('/api/admin/product-options')
      .then((r) => (r.ok ? r.json() : null))
      .then((o) => o && setCats(o.categories || []))
  }, [load])

  // Poll while a scan runs.
  useEffect(() => {
    if (!st?.job.running) return
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [st?.job.running, load])

  const post = async (body: any, okText?: (d: any) => string) => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await fetch('/api/admin/supplier-catalogue/sideways-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || 'Failed')
      if (okText) setMsg({ kind: 'ok', text: okText(d) })
      await load()
      return d
    } catch (e: any) {
      setMsg({ kind: 'err', text: e?.message || 'Failed' })
    } finally {
      setBusy(false)
    }
  }

  // Supplier categories that still have flagged items — one mapping fixes them all.
  const unplaced = useMemo(() => {
    const m = new Map<string, number>()
    for (const i of st?.items || []) {
      if (i.flag !== 'unmatched' && i.flag !== 'missing-category') continue
      const leaf = i.supplierPath[i.supplierPath.length - 1] || ''
      if (leaf) m.set(leaf, (m.get(leaf) || 0) + 1)
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [st?.items])

  const shown = useMemo(
    () => (st?.items || []).filter((i) => filter === 'all' || i.flag).slice(0, 500),
    [st?.items, filter]
  )

  if (!st) return null
  const s = st.summary

  return (
    <div className="bg-white rounded-lg shadow-sm p-5 mb-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-3">
        <div>
          <h2 className="font-semibold text-gray-900">Sideways sync — slotcar-boutique.com</h2>
          <p className="text-xs text-gray-500">
            Last scan {when(st.scannedAt)} · applied {when(st.appliedAt)} · prices EUR excl. tax · writes catalogue rows only, never Inventory or stock
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label
            className={`px-3 py-2 text-sm rounded-md border border-gray-300 hover:bg-gray-50 cursor-pointer ${busy ? 'opacity-40 pointer-events-none' : ''}`}
            title="Only if the bookmark saved sideways-scan.json instead of sending it here"
          >
            Upload scan file
            <input
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (!f) return
                try {
                  const data = JSON.parse(await f.text())
                  await post({ action: 'upload', items: data.items, log: data.log }, (d) => `Uploaded — ${d.summary.total} items, ${d.summary.mapped} mapped`)
                } catch {
                  setMsg({ kind: 'err', text: 'That is not a sideways-scan.json file' })
                }
              }}
            />
          </label>
          <button
            type="button"
            disabled={busy || st.job.running || !st.scannedAt}
            onClick={() => post({ action: 'reclassify' }, () => 'Categories re-checked')}
            className="px-3 py-2 text-sm rounded-md border border-gray-300 hover:bg-gray-50 disabled:opacity-40"
          >
            Re-check categories
          </button>
          <button
            type="button"
            disabled={busy || st.job.running || !s.total}
            onClick={async () => {
              if (!confirm(`Write ${s.total - s.noSku} Sideways rows into the Supplier Catalogue?`)) return
              const d = await post({ action: 'apply' }, (d) => `Applied — ${d.added} new, ${d.updated} updated`)
              if (d) onApplied()
            }}
            className="px-3 py-2 text-sm font-medium rounded-md bg-primary text-black disabled:opacity-40"
          >
            Apply to catalogue
          </button>
        </div>
      </div>

      {/* How to update — the server cannot reach the shop, so the scan starts from the admin's browser. */}
      <div className="flex flex-col md:flex-row md:items-center gap-3 rounded-md border border-blue-100 bg-blue-50 p-3 mb-3 text-sm">
        <a
          ref={bookmarkRef}
          onClick={(e) => {
            e.preventDefault()
            setMsg({ kind: 'err', text: 'Drag this button to your bookmarks bar — then click it while on slotcar-boutique.com.' })
          }}
          className="inline-block px-3 py-2 rounded-md bg-gray-900 text-white font-medium cursor-grab whitespace-nowrap"
          title="Drag me to your bookmarks bar"
        >
          🔖 Update Sideways
        </a>
        <ol className="list-decimal list-inside text-gray-700 space-y-0.5">
          <li><b>Once:</b> drag the button to your Chrome bookmarks bar (Ctrl+Shift+B shows the bar).</li>
          <li>To update: open slotcar-boutique.com signed in, click <b>Update Sideways</b>. This page opens and fills in by itself — then press <b>Apply to catalogue</b>.</li>
        </ol>
      </div>

      {receiving && (
        <p className="text-sm text-blue-800 bg-blue-50 rounded p-2 mb-3">
          ⏳ {scanProgress || 'Waiting for the scan from slotcar-boutique.com — keep that tab open…'}
        </p>
      )}
      {msg && (
        <p className={`text-sm rounded p-2 mb-3 ${msg.kind === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>
          {msg.text}
        </p>
      )}

      {s.total > 0 && (
        <>
          <div className="flex flex-wrap gap-4 text-sm mb-4">
            <span>Items <b>{s.total}</b></span>
            <span className="text-green-700">Mapped <b>{s.mapped}</b></span>
            <span className="text-amber-700">No category <b>{s.unmatched}</b></span>
            <span className="text-amber-700">Category missing <b>{s.missingCategory}</b></span>
            <span className="text-red-700">No SKU <b>{s.noSku}</b></span>
            <span className="text-red-700">No price <b>{s.noPrice}</b></span>
            {st.log && <span className="text-gray-500">{st.log.categoriesWalked.length} supplier categories · {st.log.pagesFetched} pages</span>}
          </div>

          {unplaced.length > 0 && (
            <div className="mb-4">
              <h3 className="text-sm font-semibold text-gray-800 mb-2">Map a supplier category (fills in its items that have no category)</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {unplaced.map(([leaf, n]) => (
                  <label key={leaf} className="flex items-center gap-2 text-sm">
                    <span className="flex-1 truncate" title={leaf}>
                      {leaf} <span className="text-gray-400">({n})</span>
                    </span>
                    <select
                      value={st.overrides[leaf] || ''}
                      disabled={busy}
                      onChange={(e) => post({ action: 'map', supplierCategory: leaf, category: e.target.value })}
                      className="border border-gray-300 rounded px-2 py-1 text-sm w-48"
                    >
                      <option value="">— choose —</option>
                      {cats.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <p className="text-xs text-gray-500 mt-2">
                Need a category that is not listed? Add it on a product’s Item Categories, then Re-check. Unplaced SKUs are listed on the Site Build Task List.
              </p>
            </div>
          )}

          <div className="flex gap-2 mb-2 text-sm">
            <button type="button" onClick={() => setFilter('flagged')} className={filter === 'flagged' ? 'font-semibold underline' : 'text-gray-500'}>Flagged</button>
            <button type="button" onClick={() => setFilter('all')} className={filter === 'all' ? 'font-semibold underline' : 'text-gray-500'}>All</button>
          </div>
          <div className="overflow-x-auto max-h-96 overflow-y-auto border border-gray-100 rounded">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 sticky top-0">
                <tr className="text-left text-gray-600">
                  <th className="p-2"></th>
                  <th className="p-2">SKU</th>
                  <th className="p-2">Description</th>
                  <th className="p-2">Supplier category</th>
                  <th className="p-2">Our category</th>
                  <th className="p-2 text-right">Wholesale</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((i) => (
                  <tr key={i.url || i.sku} className="border-t border-gray-100">
                    <td className="p-2">{i.imageUrl && <img src={i.imageUrl} alt="" className="w-10 h-10 object-contain" />}</td>
                    <td className="p-2 font-mono whitespace-nowrap">{i.sku || '—'}</td>
                    <td className="p-2">
                      <a href={i.url} target="_blank" rel="noreferrer" className="hover:underline">{i.description}</a>
                    </td>
                    <td className="p-2 text-gray-600">{i.supplierPath.slice(1).join(' › ') || i.supplierPath[0]}</td>
                    <td className="p-2">
                      {i.category || (
                        <span className="text-amber-700">
                          {FLAG_LABEL[i.flag] || '—'}
                          {i.suggested ? ` (wants “${i.suggested}”)` : ''}
                        </span>
                      )}
                    </td>
                    <td className="p-2 text-right whitespace-nowrap">{i.wholesalePrice > 0 ? euro(i.wholesalePrice) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
