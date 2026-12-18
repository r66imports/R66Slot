/**
 * Supplier Catalogue Auto Scanner — schedule maths (client-safe, no server imports).
 *
 * The admin picks a start date, a time (SAST) and how it repeats: every day, on
 * chosen weekdays, or on chosen dates of the month. Each due run scans the ticked
 * supplier sites. Scans STAGE their results; nothing reaches the catalogue until
 * the admin reviews and presses Apply (full scans only, user rule 2 Dec 2026).
 */

export const AUTO_SCAN_KEY = 'data/catalogue-auto-scan.json'

export type ScannerKey = 'scs' | 'nsr' | 'sideways'

export const SCANNERS: { key: ScannerKey; label: string; site: string; what: string }[] = [
  { key: 'scs', label: 'Slotcars Supply', site: 'slotcarsupply.com', what: 'Wholesale, MSRP, description (signed in)' },
  { key: 'nsr', label: 'NSR', site: 'nsrslot.com', what: 'Photos & categories' },
  // Sideways is NOT offered: slotcar-boutique.com blocks the server, so its scan only works
  // from the browser console (Sideways sheet). The key and route stay for the manual sheet.
]

export type Repeat = 'daily' | 'weekly' | 'monthly'

export interface AutoScanResult {
  key: ScannerKey
  status: 'finished' | 'stopped' | 'skipped'
  message: string
}

export interface AutoScanConfig {
  enabled: boolean
  /** YYYY-MM-DD, SAST. No run before this date. */
  startDate: string
  /** HH:MM, SAST. */
  time: string
  repeat: Repeat
  /** 0 = Sunday … 6 = Saturday. */
  weekdays: number[]
  /** 1–31; a date past the month's end runs on its last day. */
  monthDays: number[]
  scanners: Record<ScannerKey, boolean>
  /** Set on every save — a saved schedule never back-fills runs before this. */
  armedAt: string | null
  /** The slot the last scheduled run was for. */
  lastDueAt: string | null
  lastRun: {
    trigger: 'schedule' | 'manual'
    startedAt: string
    finishedAt: string | null
    results: AutoScanResult[]
  } | null
}

export const DEFAULT_AUTO_SCAN: AutoScanConfig = {
  enabled: false,
  startDate: '',
  time: '02:00',
  repeat: 'weekly',
  weekdays: [1],
  monthDays: [1],
  scanners: { scs: false, nsr: false, sideways: false },
  armedAt: null,
  lastDueAt: null,
  lastRun: null,
}

const SAST_OFFSET_MS = 2 * 60 * 60 * 1000 // South Africa: UTC+2, no daylight saving
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_DAYS = 400

/** SAST calendar date (as a UTC-midnight timestamp) holding this instant. */
function sastDay(ms: number) {
  const d = new Date(ms + SAST_OFFSET_MS)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

function parseStart(cfg: AutoScanConfig): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cfg.startDate || '')
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null
}

function timeOffset(cfg: AutoScanConfig) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(cfg.time || '')
  const h = m ? Math.min(23, +m[1]) : 2
  const min = m ? Math.min(59, +m[2]) : 0
  return (h * 60 + min) * 60 * 1000 - SAST_OFFSET_MS
}

function dayMatches(cfg: AutoScanConfig, day: number) {
  const d = new Date(day)
  if (cfg.repeat === 'daily') return true
  if (cfg.repeat === 'weekly') return cfg.weekdays.includes(d.getUTCDay())
  const date = d.getUTCDate()
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  return cfg.monthDays.some((n) => n === date || (date === last && n > last))
}

export function scheduleProblem(cfg: AutoScanConfig): string | null {
  if (parseStart(cfg) === null) return 'Pick a start date'
  if (!/^\d{1,2}:\d{2}$/.test(cfg.time || '')) return 'Pick a time'
  if (cfg.repeat === 'weekly' && cfg.weekdays.length === 0) return 'Tick at least one weekday'
  if (cfg.repeat === 'monthly' && cfg.monthDays.length === 0) return 'Pick at least one date of the month'
  if (!Object.values(cfg.scanners).some(Boolean)) return 'Tick at least one supplier site'
  return null
}

/** Latest scheduled slot in (afterMs, nowMs], or null. */
export function latestDueSlot(cfg: AutoScanConfig, afterMs: number, nowMs: number): number | null {
  const start = parseStart(cfg)
  if (start === null || scheduleProblem(cfg)) return null
  const off = timeOffset(cfg)
  const first = Math.max(start, sastDay(afterMs) - DAY_MS, sastDay(nowMs) - MAX_DAYS * DAY_MS)
  for (let day = sastDay(nowMs); day >= first; day -= DAY_MS) {
    const slot = day + off
    if (slot > nowMs || !dayMatches(cfg, day)) continue
    return slot > afterMs ? slot : null
  }
  return null
}

/** Next scheduled slot after fromMs, or null. */
export function nextSlot(cfg: AutoScanConfig, fromMs: number): number | null {
  const start = parseStart(cfg)
  if (start === null || scheduleProblem(cfg)) return null
  const off = timeOffset(cfg)
  for (let day = Math.max(start, sastDay(fromMs) - DAY_MS), n = 0; n < MAX_DAYS; day += DAY_MS, n++) {
    const slot = day + off
    if (slot > fromMs && dayMatches(cfg, day)) return slot
  }
  return null
}

export function formatSast(ms: number | string | null | undefined) {
  if (!ms) return '—'
  return new Date(typeof ms === 'string' ? Date.parse(ms) : ms).toLocaleString('en-ZA', {
    timeZone: 'Africa/Johannesburg',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}
