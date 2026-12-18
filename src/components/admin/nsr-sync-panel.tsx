'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { NsrReport } from '@/lib/nsr-site'

interface Status {
  job: { running: boolean; progress: string }
  report: NsrReport | null
  /** Rows a finished scan staged — waiting for Apply / Discard. */
  staged: number
}

/**
 * NSR sheet only: pull photos + categories from nsrslot.com for the SKUs already
 * on the catalogue. Runs in the background on the server; this polls.
 */
export default function NsrSyncPanel({ onFinished }: { onFinished: () => void }) {
  const [s, setS] = useState<Status | null>(null)
  const [show, setShow] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/supplier-catalogue/nsr-sync')
    if (res.ok) setS(await res.json())
  }, [])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!s?.job.running) return
    const t = setInterval(async () => {
      const res = await fetch('/api/admin/supplier-catalogue/nsr-sync')
      if (!res.ok) return
      const next: Status = await res.json()
      setS(next)
      if (!next.job.running) {
        setShow(true)
        onFinished()
      }
    }, 5000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.job.running])

  const post = async (action: string) => {
    setError('')
    const res = await fetch('/api/admin/supplier-catalogue/nsr-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    })
    const out = await res.json().catch(() => ({}))
    if (!res.ok) setError(out.error || 'Failed')
    await load()
  }

  const review = async (action: 'apply' | 'discard') => {
    const n = s?.staged || 0
    const ok = window.confirm(
      action === 'apply'
        ? `Apply the reviewed nsrslot.com scan to ${n} rows (photos and categories)?`
        : `Discard the nsrslot.com scan? ${n} staged rows are thrown away; the catalogue is not changed.`
    )
    if (!ok) return
    await post(action)
    onFinished()
  }

  const start = () => {
    if (
      !window.confirm(
        'Scan nsrslot.com for the photo and category of every NSR SKU on this sheet? 50 at a time, slowly — about 1¾ hours. Prices are not touched; a category you already set is kept. Full scans only: nothing changes until you review and press Apply.'
      )
    )
      return
    post('start')
  }

  const byCategory = useMemo(() => {
    const m: Record<string, number> = {}
    for (const u of s?.report?.updated || []) if (u.category) m[u.category] = (m[u.category] || 0) + 1
    return Object.entries(m).sort((a, b) => b[1] - a[1])
  }, [s?.report])

  const r = s?.report
  return (
    <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <strong>nsrslot.com photos &amp; categories</strong>
        {s?.job.running ? (
          <>
            <span>{s.job.progress || 'starting'} — you can leave this page; it carries on.</span>
            <button
              type="button"
              onClick={() => post('stop')}
              className="px-3 py-1.5 text-sm font-medium rounded-md border border-red-300 text-red-700 bg-white hover:bg-red-50"
            >
              Stop scan
            </button>
          </>
        ) : (
          <>
            {r && (
              <span>
                Last scan{r.finishedAt ? ` ${new Date(r.finishedAt).toLocaleString('en-ZA')}` : ''}: <strong>{r.message}</strong>
              </span>
            )}
            {r && (
              <button type="button" onClick={() => setShow((v) => !v)} className="underline">
                {show ? 'Hide report' : 'Show report'}
              </button>
            )}
            {(s?.staged || 0) > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => review('apply')}
                  className="px-3 py-1.5 text-sm font-medium rounded-md bg-emerald-700 text-white hover:bg-emerald-800"
                >
                  Apply {s!.staged} rows
                </button>
                <button
                  type="button"
                  onClick={() => review('discard')}
                  className="px-3 py-1.5 text-sm font-medium rounded-md border border-emerald-300 bg-white hover:bg-emerald-100"
                >
                  Discard
                </button>
              </>
            )}
            <button
              type="button"
              onClick={start}
              className="ml-auto px-3 py-1.5 text-sm font-medium rounded-md bg-emerald-700 text-white hover:bg-emerald-800"
            >
              Scan nsrslot.com
            </button>
          </>
        )}
      </div>
      {error && <p className="mt-2 text-red-700">{error}</p>}

      {show && r && !s?.job.running && (
        <div className="mt-3 space-y-3">
          <p>
            Checked {r.checked} of {r.total} · {r.updated.length} found · {r.updated.length - r.noImage.length} with a photo ·{' '}
            {r.notFound.length} not on nsrslot.com · {r.unsorted.length} need a category · {r.keptCategory} kept your category
          </p>
          {byCategory.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {byCategory.map(([c, n]) => (
                <span key={c} className="px-2 py-0.5 rounded bg-white border border-emerald-200 text-xs">
                  {c} <strong>{n}</strong>
                </span>
              ))}
            </div>
          )}
          {r.unsorted.length > 0 && (
            <div>
              <strong>Need a category (NSR’s category shown):</strong>
              <ul className="mt-1 max-h-48 overflow-y-auto text-xs font-mono bg-white rounded border border-emerald-100 p-2">
                {r.unsorted.map((u) => (
                  <li key={u.sku}>
                    {u.sku} — {u.supplierCategory}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {r.notFound.length > 0 && (
            <p>
              <strong>Not on nsrslot.com:</strong> <span className="font-mono text-xs">{r.notFound.join(', ')}</span>
            </p>
          )}
          {r.noImage.length > 0 && (
            <p>
              <strong>Found but no photo:</strong> <span className="font-mono text-xs">{r.noImage.join(', ')}</span>
            </p>
          )}
        </div>
      )}
    </div>
  )
}
