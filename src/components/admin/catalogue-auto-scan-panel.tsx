'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DEFAULT_AUTO_SCAN,
  formatSast,
  scheduleProblem,
  SCANNERS,
  type AutoScanConfig,
  type ScannerKey,
} from '@/lib/catalogue-auto-scan'

interface Review {
  running: boolean
  waiting: number
  configured: boolean
  finishedAt: string | null
}

interface Status {
  config: AutoScanConfig
  nextRunAt: string | null
  runner: { running: boolean; current: ScannerKey | null }
  review: Record<ScannerKey, Review>
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const API = '/api/admin/supplier-catalogue/auto-scan'

/**
 * Auto Scanner — scans the ticked supplier sites on the admin's schedule.
 * Full scans only: a finished scan waits on its supplier's sheet for review;
 * nothing reaches the catalogue until Apply is pressed there.
 */
export default function CatalogueAutoScanPanel({ onOpen }: { onOpen: (key: ScannerKey) => void }) {
  const [s, setS] = useState<Status | null>(null)
  const [draft, setDraft] = useState<AutoScanConfig>(DEFAULT_AUTO_SCAN)
  const [open, setOpen] = useState(false)
  const [dirty, setDirtyState] = useState(false)
  const dirtyRef = useRef(false)
  const setDirty = (v: boolean) => {
    dirtyRef.current = v
    setDirtyState(v)
  }
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(API)
    if (!res.ok) return
    const next: Status = await res.json()
    setS(next)
    // Never overwrite what the admin is still editing.
    if (!dirtyRef.current) setDraft(next.config)
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const busy = !!s && (s.runner.running || Object.values(s.review).some((r) => r.running))
  useEffect(() => {
    if (!busy) return
    const t = setInterval(load, 10000)
    return () => clearInterval(t)
  }, [busy, load])

  const set = (patch: Partial<AutoScanConfig>) => {
    setDraft((d) => ({ ...d, ...patch }))
    setDirty(true)
    setMsg(null)
  }
  const toggle = (list: number[], n: number) => (list.includes(n) ? list.filter((x) => x !== n) : [...list, n].sort((a, b) => a - b))

  const post = async (body: any) => {
    setMsg(null)
    const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const out = await res.json().catch(() => ({}))
    if (!res.ok) setMsg({ ok: false, text: out.error || 'Failed' })
    return res.ok
  }

  const save = async () => {
    if (await post({ action: 'save', config: draft })) {
      setDirty(false)
      setMsg({ ok: true, text: draft.enabled ? 'Schedule saved and switched on' : 'Schedule saved (switched off)' })
      await load()
    }
  }

  const runNow = async () => {
    const names = SCANNERS.filter((x) => draft.scanners[x.key]).map((x) => x.label)
    if (names.length === 0) return setMsg({ ok: false, text: 'Tick at least one supplier site' })
    if (!window.confirm(`Scan ${names.join(', ')} now, one after another? Full scans only — results wait for your review, nothing is applied.`)) return
    if (await post({ action: 'run-now', keys: SCANNERS.filter((x) => draft.scanners[x.key]).map((x) => x.key) })) {
      setMsg({ ok: true, text: 'Scanning — you can leave this page; it carries on.' })
      await load()
    }
  }

  const problem = scheduleProblem(draft)
  const waiting = s ? SCANNERS.filter((x) => s.review[x.key].waiting > 0) : []
  const cfg = s?.config

  return (
    <div className="bg-white rounded-lg shadow-sm p-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="button" onClick={() => setOpen((v) => !v)} className="flex items-center gap-2 text-left">
          <h2 className="font-semibold text-gray-900">Auto Scanner</h2>
          <span className="text-gray-400">{open ? '▲' : '▼'}</span>
        </button>
        <span className={`text-xs px-2 py-0.5 rounded-full ${cfg?.enabled ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}`}>
          {cfg?.enabled ? 'On' : 'Off'}
        </span>
        {s?.runner.running ? (
          <span className="text-sm text-blue-800">
            Scanning {SCANNERS.find((x) => x.key === s.runner.current)?.label || '…'} now
          </span>
        ) : (
          cfg?.enabled && <span className="text-sm text-gray-600">Next scan: <strong>{formatSast(s?.nextRunAt)}</strong></span>
        )}
        {waiting.length > 0 && (
          <span className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5">
            Waiting for your review:{' '}
            {waiting.map((x, i) => (
              <span key={x.key}>
                {i > 0 && ', '}
                <button type="button" className="underline font-medium" onClick={() => onOpen(x.key)}>
                  {x.label} ({s!.review[x.key].waiting})
                </button>
              </span>
            ))}
          </span>
        )}
      </div>
      <p className="text-xs text-gray-500 mt-1">
        Scans the supplier sites you tick, on your schedule. Full scans only — a scan that stops part-way keeps nothing. A
        finished scan waits on that supplier&apos;s sheet until you review it and press Apply.
      </p>

      {open && (
        <div className="mt-4 space-y-4 text-sm">
          <div>
            <span className="block text-xs font-medium text-gray-500 mb-1">Supplier sites to scan</span>
            <div className="grid gap-2 sm:grid-cols-3">
              {SCANNERS.map((x) => {
                const r = s?.review[x.key]
                return (
                  <label key={x.key} className="flex items-start gap-2 border border-gray-200 rounded-md p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={draft.scanners[x.key]}
                      onChange={(e) => set({ scanners: { ...draft.scanners, [x.key]: e.target.checked } })}
                    />
                    <span>
                      <strong className="block">{x.label}</strong>
                      <span className="block text-xs text-gray-500">{x.site} — {x.what}</span>
                      {r && !r.configured && <span className="block text-xs text-red-600">Login not set on Railway — will be skipped</span>}
                      {r?.finishedAt && <span className="block text-xs text-gray-500">Last scan {formatSast(r.finishedAt)}</span>}
                    </span>
                  </label>
                )
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-4">
            <label className="block">
              <span className="block text-xs font-medium text-gray-500 mb-1">Start on</span>
              <input
                type="date"
                value={draft.startDate}
                onChange={(e) => set({ startDate: e.target.value })}
                className="px-3 py-2 border border-gray-300 rounded-md"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-gray-500 mb-1">Time (SA)</span>
              <input
                type="time"
                value={draft.time}
                onChange={(e) => set({ time: e.target.value })}
                className="px-3 py-2 border border-gray-300 rounded-md"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-gray-500 mb-1">Repeat</span>
              <select
                value={draft.repeat}
                onChange={(e) => set({ repeat: e.target.value as AutoScanConfig['repeat'] })}
                className="px-3 py-2 border border-gray-300 rounded-md"
              >
                <option value="daily">Every day</option>
                <option value="weekly">Weekly — on the days I tick</option>
                <option value="monthly">Monthly — on the dates I pick</option>
              </select>
            </label>
          </div>

          {draft.repeat === 'weekly' && (
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map((d, i) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => set({ weekdays: toggle(draft.weekdays, i) })}
                  className={`px-3 py-1.5 rounded-md border text-sm ${
                    draft.weekdays.includes(i) ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-300'
                  }`}
                >
                  {d}
                </button>
              ))}
            </div>
          )}

          {draft.repeat === 'monthly' && (
            <div>
              <div className="grid grid-cols-7 gap-1 max-w-xs">
                {Array.from({ length: 31 }, (_, i) => i + 1).map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => set({ monthDays: toggle(draft.monthDays, n) })}
                    className={`py-1 rounded border text-xs ${
                      draft.monthDays.includes(n) ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-300'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <p className="text-xs text-gray-500 mt-1">29–31 run on the last day in shorter months.</p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
              <span>Schedule on</span>
            </label>
            <button
              type="button"
              onClick={save}
              disabled={!dirty || (draft.enabled && !!problem)}
              title={draft.enabled && problem ? problem : ''}
              className="px-3 py-1.5 font-medium rounded-md bg-gray-900 text-white hover:bg-gray-800 disabled:opacity-40"
            >
              Save schedule
            </button>
            <button
              type="button"
              onClick={runNow}
              disabled={busy}
              className="px-3 py-1.5 font-medium rounded-md border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-40"
            >
              Scan ticked sites now
            </button>
            {draft.enabled && problem && <span className="text-xs text-red-600">{problem}</span>}
            {msg && <span className={`text-xs ${msg.ok ? 'text-green-700' : 'text-red-600'}`}>{msg.text}</span>}
          </div>

          {cfg?.lastRun && (
            <div className="border-t border-gray-100 pt-3">
              <p className="text-xs text-gray-500">
                Last {cfg.lastRun.trigger === 'schedule' ? 'scheduled' : 'manual'} run {formatSast(cfg.lastRun.startedAt)}
                {cfg.lastRun.finishedAt ? '' : ' — still running'}
              </p>
              <ul className="mt-1 space-y-0.5">
                {cfg.lastRun.results.map((r) => (
                  <li key={r.key} className="text-xs">
                    <span
                      className={`inline-block w-16 font-medium ${
                        r.status === 'finished' ? 'text-green-700' : r.status === 'stopped' ? 'text-red-700' : 'text-gray-500'
                      }`}
                    >
                      {r.status === 'finished' ? 'Finished' : r.status === 'stopped' ? 'Stopped' : 'Skipped'}
                    </span>
                    <strong>{SCANNERS.find((x) => x.key === r.key)?.label}</strong> — {r.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
