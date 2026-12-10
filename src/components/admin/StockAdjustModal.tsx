'use client'

/**
 * Stock Adjustment pop-up — shared by Stock Audit (row + detail) and, later, the open
 * SO / Invoice modal. Non-blocking on purpose: the overlay lets clicks through, so the
 * window behind stays usable, and AdminPopupMover makes the box draggable
 * (data-movable-popup). Writes through POST /api/admin/stock-adjustment.
 */

import { useEffect, useState } from 'react'
import SkuAuditPanel, { type PendingDoc } from './SkuAuditPanel'

type Reason = 'count' | 'writeoff' | 'received'
interface Prod { id: string; sku: string; title: string; quantity: number }

const REASONS: { key: Reason; label: string; hint: string; field: string }[] = [
  { key: 'count', label: 'Stocktake', hint: 'Shelf count — sets the QTY. Not intake, not a sale.', field: 'Counted on the shelf' },
  { key: 'writeoff', label: 'Damaged / Lost', hint: 'Takes units off. Not a sale, not intake.', field: 'Units lost' },
  { key: 'received', label: 'Found / Received', hint: 'Adds units. Counts as intake in the audit.', field: 'Units received' },
]

export default function StockAdjustModal({
  sku, docRef, pickedQty, docked, showAudit, pending, onClose, onDone, onSaveDoc,
}: {
  sku: string
  /** Document the adjustment was made from (e.g. INV0026) — goes on the log reference. */
  docRef?: string
  /** Units of this document's line still on the book (document has not deducted). A
   *  shelf count is taken AFTER picking, so these are added back to it. */
  pickedQty?: number
  /** Open top-left beside a document window (which moves right) instead of centred. */
  docked?: boolean
  /** Show the SKU's Stock Audit (what was sold, where it came in) under the form. */
  showAudit?: boolean
  /** Open document's unsaved qty of this SKU — the audit shows the change live. */
  pending?: PendingDoc
  onClose: () => void
  onDone?: (r: { sku: string; qtyBefore: number; qtyAfter: number }) => void
  /** Saves the open document and keeps its window open; resolves true if it saved. With an
   *  unsaved order change, Save adjustment saves the order and the adjustment as one click. */
  onSaveDoc?: () => Promise<boolean>
}) {
  const [prods, setProds] = useState<Prod[] | null>(null)
  const [pid, setPid] = useState('')
  const [reason, setReason] = useState<Reason>('count')
  const [qty, setQty] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [saved, setSaved] = useState<string>('')
  const [allowed, setAllowed] = useState<Reason[]>([])
  const [auditKey, setAuditKey] = useState(0)
  // Units the open, unsaved order will put back (or take) on Save — from the audit panel.
  const [shift, setShift] = useState(0)

  const load = async () => {
    setErr('')
    try {
      const r = await fetch(`/api/admin/stock-adjustment?sku=${encodeURIComponent(sku)}`, { cache: 'no-store' })
      const d = await r.json()
      const list: Prod[] = d.products || []
      setProds(list)
      const ok: Reason[] = Array.isArray(d.allowed) ? d.allowed : []
      setAllowed(ok)
      setReason(cur => ok.includes(cur) ? cur : (ok[0] ?? cur))
      setPid(p => (p && list.some(x => x.id === p)) ? p : (list[0]?.id || ''))
    } catch { setErr('Could not load the product'); setProds([]) }
  }
  useEffect(() => { load() }, [sku]) // eslint-disable-line react-hooks/exhaustive-deps

  const prod = prods?.find(p => p.id === pid)
  const n = qty.trim() === '' ? NaN : Number(qty)
  const valid = allowed.includes(reason) && Number.isInteger(n) && (reason === 'count' ? n >= 0 : n >= 1)
  // Not-deducted order: its CURRENT lines come off the book on Save, so they are what is
  // added back to a count taken after picking (the line may have changed since Adjust).
  const picked = pending && !pending.deducted ? pending.nowQty : pickedQty
  const addBack = reason === 'count' && docRef && picked ? Math.max(0, picked) : 0
  // Deducted order with an unsaved change: Save will move the book by `shift`, so a count
  // is sent net of it and the shelf figure is what remains once the order is saved.
  const sendQty = reason === 'count' ? n + addBack - shift : n
  const liveQty = prod ? prod.quantity + shift : 0
  const after = !prod || !valid ? null
    : reason === 'count' ? n + addBack : reason === 'writeoff' ? liveQty - n : liveQty + n
  const r = REASONS.find(x => x.key === reason)!

  // Unsaved order change + a way to save the order: save the order first (the book moves by
  // `shift`), then post the adjustment against the saved figure — one click, no negatives.
  // Both windows stay open for the next line.
  const saveWithDoc = async () => {
    if (!prod || !valid || !onSaveDoc) return
    const p = prod, rsn = reason, cnt = n, add = addBack, nt = note, ref = docRef
    setBusy(true); setErr(''); setSaved('')
    try {
      const ok = await onSaveDoc()
      if (!ok) throw new Error(`${ref || 'The order'} did not save — see the order window. Nothing was adjusted.`)
      const res = await fetch('/api/admin/stock-adjustment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: p.id, reason: rsn, qty: rsn === 'count' ? cnt + add : cnt, docRef: ref,
          note: [nt, add ? `counted ${cnt} after picking + ${add} on ${ref}` : '', `saved with ${ref} edit`].filter(Boolean).join('; '),
        }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(`${ref} saved, but the adjustment failed: ${d.error || res.status}. Enter the count again.`)
      setSaved(`${ref} saved · ${d.sku}: ${d.qtyBefore} → ${d.qtyAfter}`)
      setQty(''); setNote('')
      onDone?.({ sku: d.sku, qtyBefore: d.qtyBefore, qtyAfter: d.qtyAfter })
      setAuditKey(k => k + 1)
      await load()
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }

  const save = async () => {
    if (!prod || !valid) return
    if (shift !== 0 && onSaveDoc) return saveWithDoc()
    if (reason === 'count' && sendQty < 0) { setErr(`Save ${docRef} first — its unsaved change puts ${shift} back, which is more than the count.`); return }
    setBusy(true); setErr(''); setSaved('')
    try {
      const res = await fetch('/api/admin/stock-adjustment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: prod.id, reason, qty: sendQty, docRef,
          note: [note, addBack ? `counted ${n} after picking + ${addBack} on ${docRef}` : '', reason === 'count' && shift ? `counted ${n}; ${docRef} unsaved change ${shift > 0 ? '+' : ''}${shift} on Save` : ''].filter(Boolean).join('; '),
        }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || `Save failed (${res.status})`)
      setSaved(`${d.sku}: ${d.qtyBefore} → ${d.qtyAfter}`)
      setQty(''); setNote('')
      onDone?.({ sku: d.sku, qtyBefore: d.qtyBefore, qtyAfter: d.qtyAfter })
      setAuditKey(k => k + 1)
      await load()
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }

  return (
    <div data-movable-popup className={`fixed inset-0 z-[70] flex p-4 pointer-events-none ${docked ? 'items-start justify-start' : 'items-center justify-center'}`}>
      <div className={`pointer-events-auto bg-white rounded-xl shadow-2xl border border-gray-300 w-full ${showAudit ? 'max-w-2xl max-h-[92vh] overflow-y-auto' : 'max-w-md'}`}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-200 cursor-move bg-gray-50 rounded-t-xl">
          <div>
            <h3 className="text-sm font-bold text-gray-900">Stock Adjustment</h3>
            <p className="text-xs font-mono text-gray-500">{sku}{docRef ? ` · ${docRef}` : ''}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none" aria-label="Close">✕</button>
        </div>

        <div className="p-5 space-y-4">
          {prods === null ? (
            <p className="text-sm text-gray-400">Loading…</p>
          ) : allowed.length === 0 ? (
            <p className="text-sm text-red-600">Your account has no Stock Adjustment access. Admin can tick it under Settings → User Accounts.</p>
          ) : prods.length === 0 ? (
            <p className="text-sm text-red-600">No product in Inventory carries SKU {sku}.</p>
          ) : (
            <>
              {prods.length > 1 && (
                <div>
                  <p className="text-xs text-amber-700 mb-1">{prods.length} records share this SKU — pick the one to adjust.</p>
                  <select value={pid} onChange={e => setPid(e.target.value)} className="w-full px-2 py-1.5 border border-gray-300 rounded text-sm">
                    {prods.map(p => <option key={p.id} value={p.id}>#{p.id} · {p.title} · QTY {p.quantity}</option>)}
                  </select>
                </div>
              )}
              {prod && (
                <div className="flex items-baseline justify-between">
                  <p className="text-sm text-gray-700 truncate pr-3">{prod.title}</p>
                  <p className="text-sm whitespace-nowrap text-right">
                    In stock <span className={`text-lg font-bold ${liveQty < 0 ? 'text-red-600' : shift ? 'text-amber-700' : 'text-gray-900'}`}>{liveQty}</span>
                    {shift !== 0 && <span className="block text-[10px] font-semibold text-amber-700">saved {prod.quantity} · after Save</span>}
                  </p>
                </div>
              )}

              <div className={`grid gap-1.5 ${allowed.length === 1 ? 'grid-cols-1' : allowed.length === 2 ? 'grid-cols-2' : 'grid-cols-3'}`}>
                {REASONS.filter(x => allowed.includes(x.key)).map(x => (
                  <button key={x.key} onClick={() => setReason(x.key)}
                    className={`px-2 py-2 rounded-lg text-xs font-semibold border ${reason === x.key ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}>
                    {x.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-gray-500 -mt-2">{r.hint}</p>
              {reason === 'count' && docRef && pickedQty !== undefined && (
                <p className="text-xs text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-2 -mt-1">
                  Count what is left on the shelf <strong>after picking this order</strong>.
                  {addBack > 0
                    ? ` ${docRef} has not taken its ${addBack} off the book yet, so they are added to your count.`
                    : ` ${docRef} has already taken its units off the book.`}
                </p>
              )}

              <div className="flex items-end gap-3">
                <label className="flex-1">
                  <span className="block text-xs font-medium text-gray-600 mb-1">{r.field}</span>
                  <input type="number" min={reason === 'count' ? 0 : 1} step={1} value={qty}
                    onChange={e => setQty(e.target.value)} onKeyDown={e => e.key === 'Enter' && save()}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" autoFocus />
                </label>
                <div className="text-right pb-2">
                  <span className="block text-xs text-gray-500">New QTY</span>
                  <span className={`text-lg font-bold ${after != null && after < 0 ? 'text-red-600' : 'text-gray-900'}`}>{after ?? '—'}</span>
                </div>
              </div>

              <label className="block">
                <span className="block text-xs font-medium text-gray-600 mb-1">Note (optional)</span>
                <input type="text" value={note} onChange={e => setNote(e.target.value)} maxLength={300}
                  placeholder={reason === 'writeoff' ? 'e.g. box crushed in transit' : ''}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
              </label>

              {err && <p className="text-sm text-red-600">{err}</p>}
              {saved && <p className="text-sm text-green-700">Saved — {saved}</p>}

              <div className="flex justify-end gap-2">
                <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Close</button>
                <button onClick={save} disabled={!valid || busy || !prod}
                  className="px-4 py-2 text-sm font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-40">
                  {busy ? 'Saving…' : shift !== 0 && onSaveDoc ? `Save ${docRef || 'order'} + adjustment` : 'Save adjustment'}
                </button>
              </div>
            </>
          )}
          {showAudit && (
            <div className="pt-4 border-t border-gray-200">
              <SkuAuditPanel sku={sku} refreshKey={auditKey} pending={pending} onStockShift={setShift} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
