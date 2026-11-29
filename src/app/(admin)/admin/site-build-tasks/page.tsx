'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import type { TaskGroup, TaskRow } from '@/app/api/admin/site-build-tasks/route'

const STOCKTAKE_ORIGIN = 'Stocktake 2026-11-28 - Site Build Task List'
const OPEN_KEY = 'r66-site-build-open'

function readOpen(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') } catch { return {} }
}

export default function SiteBuildTasksPage() {
  const [groups, setGroups] = useState<TaskGroup[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [hideDone, setHideDone] = useState(true)
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [rowErr, setRowErr] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    setError('')
    try {
      const r = await fetch('/api/admin/site-build-tasks', { cache: 'no-store' })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`)
      setGroups(d.groups || [])
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { setOpen(readOpen()); load() }, [load])

  // Re-check live data when the tab regains focus — fixes done in another tab tick here
  useEffect(() => {
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [load])

  const toggle = (id: string) => setOpen(prev => {
    const next = { ...prev, [id]: !prev[id] }
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(next)) } catch { /* private mode */ }
    return next
  })

  async function mark(key: string, body: Record<string, unknown>) {
    const r = await fetch('/api/admin/site-build-tasks', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, ...body }),
    })
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`)
  }

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(b => ({ ...b, [key]: true }))
    setRowErr(e => ({ ...e, [key]: '' }))
    try { await fn(); await load() } catch (e: any) { setRowErr(x => ({ ...x, [key]: e.message })) }
    finally { setBusy(b => ({ ...b, [key]: false })) }
  }

  const saveCount = (row: TaskRow) => run(row.key, async () => {
    const n = parseInt(counts[row.key] ?? '', 10)
    if (isNaN(n) || n < 0) throw new Error('Enter the shelf count (0 or more)')
    if (!row.productId) throw new Error('No product to update')
    const r = await fetch(`/api/admin/products/${row.productId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Stock-Origin': STOCKTAKE_ORIGIN },
      body: JSON.stringify({ quantity: n }),
    })
    if (!r.ok) throw new Error(`Qty save failed (${r.status})`)
    await mark(row.key, { counted: n, note: notes[row.key] ?? row.manual?.note })
    setCounts(c => ({ ...c, [row.key]: '' }))
  })

  const markOk = (row: TaskRow) => run(row.key, async () => {
    const note = (notes[row.key] ?? row.manual?.note ?? '').trim()
    if (!note) throw new Error('Add a short note saying why it is correct')
    await mark(row.key, { checked: true, note })
  })

  const undo = (row: TaskRow) => run(row.key, () => mark(row.key, { clear: true }))

  const all = groups.flatMap(g => g.rows)
  const doneCount = all.filter(r => r.done).length
  const pct = all.length ? Math.round((doneCount / all.length) * 100) : 0

  if (loading) {
    return <div className="flex items-center justify-center h-64"><div className="text-gray-400 text-sm animate-pulse">Checking live data…</div></div>
  }

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Site Build Task List</h1>
          <p className="text-sm text-gray-500 mt-0.5 max-w-2xl">
            Everything the 28 Nov 2026 stock audit found — worksheets and Excel imports against Inventory.
            Each row re-checks live data and ticks itself once the problem is gone. Work top to bottom.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-gray-600">
            <input type="checkbox" checked={hideDone} onChange={e => setHideDone(e.target.checked)} /> Hide done
          </label>
          <button onClick={() => { setLoading(true); load() }} className="px-3 py-1.5 text-sm rounded-lg border border-gray-300 hover:bg-gray-50">↻ Re-check</button>
        </div>
      </div>

      {error && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}

      <div className="mb-6 p-4 rounded-xl border border-gray-200 bg-white">
        <div className="flex justify-between text-sm mb-2">
          <span className="font-semibold text-gray-800">Overall</span>
          <span className="text-gray-600">{doneCount} / {all.length} done · {pct}%</span>
        </div>
        <div className="h-2.5 rounded-full bg-gray-100 overflow-hidden">
          <div className="h-full bg-green-500 transition-all" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="space-y-4">
        {groups.map(g => {
          const done = g.rows.filter(r => r.done).length
          const complete = g.rows.length === 0 || done === g.rows.length
          const isOpen = open[g.id] ?? !complete
          const rows = hideDone ? g.rows.filter(r => !r.done) : g.rows
          return (
            <section key={g.id} className={`rounded-xl border bg-white ${complete ? 'border-green-200' : 'border-gray-200'}`}>
              <button onClick={() => toggle(g.id)} className="w-full flex items-center gap-3 p-4 text-left">
                <span className={`flex-none w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold ${complete ? 'bg-green-500 text-white' : 'bg-gray-100 text-gray-700'}`}>
                  {complete ? '✓' : g.step}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block font-semibold text-gray-900">Step {g.step} · {g.title}</span>
                  <span className="block text-xs text-gray-500">{done} / {g.rows.length} done</span>
                </span>
                <span className="text-gray-400">{isOpen ? '▾' : '▸'}</span>
              </button>

              {isOpen && (
                <div className="px-4 pb-4">
                  <div className="grid md:grid-cols-2 gap-3 mb-4 text-sm">
                    <div className="p-3 rounded-lg bg-amber-50 text-amber-900"><div className="font-semibold mb-1">What is wrong</div>{g.why}</div>
                    <div className="p-3 rounded-lg bg-blue-50 text-blue-900">
                      <div className="font-semibold mb-1">How to fix</div>
                      <ol className="list-decimal ml-4 space-y-0.5">{g.how.map((h, i) => <li key={i}>{h}</li>)}</ol>
                    </div>
                  </div>

                  {g.rows.length === 0 && <p className="text-sm text-green-700">Nothing to do here.</p>}
                  {g.rows.length > 0 && rows.length === 0 && <p className="text-sm text-green-700">All done — untick &ldquo;Hide done&rdquo; to see them.</p>}

                  <div className="divide-y divide-gray-100">
                    {rows.map(row => (
                      <div key={row.key} className={`py-3 flex flex-wrap gap-3 items-start ${row.done ? 'opacity-70' : ''}`}>
                        <span className={`flex-none mt-0.5 w-5 h-5 rounded border flex items-center justify-center text-xs ${row.done ? 'bg-green-500 border-green-500 text-white' : 'border-gray-300'}`}>
                          {row.done ? '✓' : ''}
                        </span>
                        <div className="flex-1 min-w-[220px]">
                          <div className="flex flex-wrap items-baseline gap-x-3">
                            <span className="font-mono font-semibold text-gray-900">{row.label}</span>
                            {row.liveQty != null && <span className="text-xs text-gray-600">Live qty <b>{row.liveQty}</b></span>}
                            {row.expected != null && <span className="text-xs text-gray-600">Expected <b>{row.expected}</b></span>}
                            {row.gap != null && row.gap !== 0 && (
                              <span className={`text-xs font-semibold ${row.gap < 0 ? 'text-red-600' : 'text-orange-600'}`}>Gap at audit {row.gap > 0 ? '+' : ''}{row.gap}</span>
                            )}
                          </div>
                          {row.detail && <div className="text-xs text-gray-500 mt-0.5 break-words">{row.detail}</div>}
                          {row.done && (
                            <div className="text-xs text-green-700 mt-1">
                              {row.auto ? `Auto ✓ ${row.autoReason || ''}` : row.manual?.counted != null ? `✓ Shelf count ${row.manual.counted} recorded` : '✓ Checked — correct as is'}
                              {row.manual?.note ? ` · “${row.manual.note}”` : ''}
                              {row.manual?.at ? ` · ${row.manual.at.slice(0, 10)}` : ''}
                            </div>
                          )}
                          {rowErr[row.key] && <div className="text-xs text-red-600 mt-1">{rowErr[row.key]}</div>}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {row.link && <Link href={row.link} target="_blank" className="px-2.5 py-1 text-xs rounded-md border border-gray-300 hover:bg-gray-50">{row.linkLabel || 'Open'} ↗</Link>}
                          {!row.done && (
                            <>
                              {row.countable && (
                                <span className="flex items-center gap-1">
                                  <input type="number" min={0} inputMode="numeric" placeholder="Count"
                                    value={counts[row.key] ?? ''} onChange={e => setCounts(c => ({ ...c, [row.key]: e.target.value }))}
                                    className="w-20 px-2 py-1 text-xs border border-gray-300 rounded-md" />
                                  <button disabled={busy[row.key]} onClick={() => saveCount(row)}
                                    className="px-2.5 py-1 text-xs rounded-md bg-gray-900 text-white disabled:opacity-50">Record count</button>
                                </span>
                              )}
                              <input placeholder="Note" value={notes[row.key] ?? row.manual?.note ?? ''}
                                onChange={e => setNotes(n => ({ ...n, [row.key]: e.target.value }))}
                                className="w-40 px-2 py-1 text-xs border border-gray-300 rounded-md" />
                              <button disabled={busy[row.key]} onClick={() => markOk(row)}
                                className="px-2.5 py-1 text-xs rounded-md border border-green-600 text-green-700 hover:bg-green-50 disabled:opacity-50">Correct as is</button>
                            </>
                          )}
                          {row.done && !row.auto && row.manual && (
                            <button disabled={busy[row.key]} onClick={() => undo(row)} className="px-2.5 py-1 text-xs rounded-md border border-gray-300 text-gray-600 hover:bg-gray-50">Undo</button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
