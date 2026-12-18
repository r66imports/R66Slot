import { blobRead, blobWrite } from '@/lib/blob-storage'
import {
  AUTO_SCAN_KEY,
  DEFAULT_AUTO_SCAN,
  latestDueSlot,
  SCANNERS,
  type AutoScanConfig,
  type AutoScanResult,
  type ScannerKey,
} from '@/lib/catalogue-auto-scan'
import * as scs from '@/app/api/admin/supplier-catalogue/scs-sync/route'
import * as nsr from '@/app/api/admin/supplier-catalogue/nsr-sync/route'
import * as sideways from '@/app/api/admin/supplier-catalogue/sideways-sync/route'

/**
 * Runs the Auto Scanner. Ticks every 5 minutes on the server; when a scheduled
 * slot is due it scans the ticked supplier sites ONE AT A TIME, each through its
 * own route (same code as the buttons). Scans only stage — the admin reviews and
 * applies on the Supplier Catalogue page.
 */

const TICK_MS = 5 * 60 * 1000
const POLL_MS = 15 * 1000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const ROUTES = {
  scs: { mod: scs, start: 'start' },
  nsr: { mod: nsr, start: 'start' },
  sideways: { mod: sideways, start: 'scan' },
} as const

const state: { running: boolean; current: ScannerKey | null; started: boolean } = ((globalThis as any).__r66AutoScan ??= {
  running: false,
  current: null,
  started: false,
})

export function autoScanState() {
  return { running: state.running, current: state.current }
}

export async function readAutoScan(): Promise<AutoScanConfig> {
  const saved = await blobRead<Partial<AutoScanConfig>>(AUTO_SCAN_KEY, {})
  return { ...DEFAULT_AUTO_SCAN, ...saved, scanners: { ...DEFAULT_AUTO_SCAN.scanners, ...(saved.scanners || {}) } }
}

async function getStatus(key: ScannerKey): Promise<any> {
  const res = await (ROUTES[key].mod.GET as () => Promise<Response>)()
  return res.json()
}

async function runOne(key: ScannerKey): Promise<AutoScanResult> {
  const before = await getStatus(key)
  if (before.job?.running) return { key, status: 'skipped', message: 'A scan was already running' }
  const startedAt = Date.now()
  const res = await ROUTES[key].mod.POST(
    new Request('http://local/auto-scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: ROUTES[key].start }),
    })
  )
  if (res.status !== 202) {
    const out = await res.json().catch(() => ({}))
    return { key, status: 'skipped', message: out.error || `Could not start (${res.status})` }
  }
  let s: any
  do {
    await sleep(POLL_MS)
    s = await getStatus(key)
  } while (s.job?.running)

  if (key === 'sideways') {
    if (s.job?.error) return { key, status: 'stopped', message: `${s.job.error} — nothing staged` }
    const fresh = s.scannedAt && Date.parse(s.scannedAt) >= startedAt
    return fresh
      ? { key, status: 'finished', message: `Full scan finished — ${s.summary?.total ?? 0} items waiting for your review (Apply on the Sideways sheet)` }
      : { key, status: 'stopped', message: 'Scan did not finish — nothing staged' }
  }
  const r = s.report
  return r?.status === 'done' && Date.parse(r.startedAt) >= startedAt - 1000
    ? { key, status: 'finished', message: r.message }
    : { key, status: 'stopped', message: r?.message || 'Scan did not finish — nothing staged' }
}

export async function runAutoScan(trigger: 'schedule' | 'manual', only?: ScannerKey[]): Promise<boolean> {
  if (state.running) return false
  state.running = true
  try {
    const cfg = await readAutoScan()
    const keys = SCANNERS.map((s) => s.key).filter((k) => (only ? only.includes(k) : cfg.scanners[k]))
    const lastRun: NonNullable<AutoScanConfig['lastRun']> = {
      trigger,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      results: [],
    }
    const save = async () => blobWrite(AUTO_SCAN_KEY, { ...(await readAutoScan()), lastRun })
    await save()
    for (const key of keys) {
      state.current = key
      try {
        lastRun.results.push(await runOne(key))
      } catch (e: any) {
        lastRun.results.push({ key, status: 'stopped', message: e?.message || 'Scan failed — nothing staged' })
      }
      await save()
    }
    lastRun.finishedAt = new Date().toISOString()
    await save()
    return true
  } finally {
    state.running = false
    state.current = null
  }
}

async function tick() {
  if (state.running) return
  const cfg = await readAutoScan()
  if (!cfg.enabled) return
  const after = Math.max(cfg.armedAt ? Date.parse(cfg.armedAt) : 0, cfg.lastDueAt ? Date.parse(cfg.lastDueAt) : 0)
  const due = latestDueSlot(cfg, after, Date.now())
  if (due === null) return
  await blobWrite(AUTO_SCAN_KEY, { ...cfg, lastDueAt: new Date(due).toISOString() })
  console.log(`[auto-scan] scheduled run for ${new Date(due).toISOString()}`)
  void runAutoScan('schedule').catch((e) => console.error('[auto-scan] run failed', e))
}

export function startAutoScanScheduler() {
  if (state.started) return
  state.started = true
  const safeTick = () => tick().catch((e) => console.error('[auto-scan] tick failed', e?.message || e))
  setTimeout(safeTick, 60 * 1000)
  setInterval(safeTick, TICK_MS)
  console.log('[auto-scan] scheduler started')
}
