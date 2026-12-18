import { NextResponse } from 'next/server'
import { blobWrite } from '@/lib/blob-storage'
import { nextSlot, scheduleProblem, SCANNERS, type AutoScanConfig, type ScannerKey } from '@/lib/catalogue-auto-scan'
import { autoScanState, readAutoScan, runAutoScan } from '@/lib/catalogue-auto-scan-runner'
import { GET as scsGet } from '@/app/api/admin/supplier-catalogue/scs-sync/route'
import { GET as nsrGet } from '@/app/api/admin/supplier-catalogue/nsr-sync/route'
import { GET as sidewaysGet } from '@/app/api/admin/supplier-catalogue/sideways-sync/route'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Supplier Catalogue Auto Scanner.
 *
 *   GET                              → schedule, next run, last run, what is waiting for review
 *   POST { action: 'save', config }  → save the schedule (never back-fills missed runs)
 *   POST { action: 'run-now', keys? } → scan now (the ticked sites, or `keys`)
 *
 * Scans stage only; Apply / Discard live on each supplier's sheet.
 */

async function review() {
  const [scs, nsr, sw] = await Promise.all([scsGet(), nsrGet(), sidewaysGet()].map((p) => p.then((r) => r.json())))
  const swWaiting = !!sw.scannedAt && (!sw.appliedAt || Date.parse(sw.scannedAt) > Date.parse(sw.appliedAt))
  return {
    scs: { running: !!scs.job?.running, waiting: scs.staged || 0, configured: scs.configured !== false, finishedAt: scs.report?.finishedAt || null },
    nsr: { running: !!nsr.job?.running, waiting: nsr.staged || 0, configured: true, finishedAt: nsr.report?.finishedAt || null },
    sideways: {
      running: !!sw.job?.running,
      waiting: swWaiting ? sw.summary?.total || 0 : 0,
      configured: !!sw.configured,
      finishedAt: sw.scannedAt || null,
    },
  } satisfies Record<ScannerKey, unknown>
}

export async function GET() {
  const config = await readAutoScan()
  const next = config.enabled ? nextSlot(config, Date.now()) : null
  return NextResponse.json({
    config,
    problem: scheduleProblem(config),
    nextRunAt: next ? new Date(next).toISOString() : null,
    runner: autoScanState(),
    review: await review(),
  })
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}))
    const action = String(body.action || '')

    if (action === 'save') {
      const c = body.config || {}
      const current = await readAutoScan()
      const ints = (v: any, lo: number, hi: number) =>
        [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n >= lo && n <= hi))].sort((a, b) => a - b)
      const next: AutoScanConfig = {
        ...current,
        enabled: !!c.enabled,
        startDate: /^\d{4}-\d{2}-\d{2}$/.test(String(c.startDate || '')) ? String(c.startDate) : '',
        time: /^\d{1,2}:\d{2}$/.test(String(c.time || '')) ? String(c.time) : '02:00',
        repeat: ['daily', 'weekly', 'monthly'].includes(c.repeat) ? c.repeat : 'weekly',
        weekdays: ints(c.weekdays, 0, 6),
        monthDays: ints(c.monthDays, 1, 31),
        scanners: Object.fromEntries(SCANNERS.map((s) => [s.key, !!c.scanners?.[s.key]])) as AutoScanConfig['scanners'],
        armedAt: new Date().toISOString(),
      }
      const problem = scheduleProblem(next)
      if (next.enabled && problem) return NextResponse.json({ error: problem }, { status: 400 })
      await blobWrite('data/catalogue-auto-scan.json', next)
      return NextResponse.json({ ok: true })
    }

    if (action === 'run-now') {
      if (autoScanState().running) return NextResponse.json({ error: 'The Auto Scanner is already running' }, { status: 409 })
      const cfg = await readAutoScan()
      const keys: ScannerKey[] = Array.isArray(body.keys)
        ? SCANNERS.map((s) => s.key).filter((k) => body.keys.includes(k))
        : SCANNERS.map((s) => s.key).filter((k) => cfg.scanners[k])
      if (keys.length === 0) return NextResponse.json({ error: 'Tick at least one supplier site' }, { status: 400 })
      void runAutoScan('manual', keys).catch((e) => console.error('[auto-scan] manual run failed', e))
      return NextResponse.json({ started: true }, { status: 202 })
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Failed' }, { status: 500 })
  }
}
