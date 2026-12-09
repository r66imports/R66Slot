import { NextRequest, NextResponse } from 'next/server'
import { blobRead, blobWrite } from '@/lib/blob-storage'
import { fetchAlbumSpecs } from '@/lib/slotit-album-specs'
import { SLOTIT_DIAGRAM_KEYS, type SlotItDiagramIndex, type StoredSlotItCar } from '@/lib/slotit-diagrams-parse'

/**
 * POST /api/admin/slotit-diagrams/specs?offset=0&limit=5[&force=1]
 *
 * Reads the spec card off each stored slot.it car's album PDF (length, height,
 * wheelbase, width, weight, layout, motor, pinion/gear, rims, tyres) and saves
 * it on the car — without re-copying any diagram photo. Cars are taken in code
 * order; call with offset += limit until `done`. A car already read is skipped
 * unless force=1. Admin only (middleware gates /api/admin). Writes nothing to
 * products or stock.
 *
 * GET — how many stored cars have specs.
 */
export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(req: NextRequest) {
  const offset = Math.max(0, Number(req.nextUrl.searchParams.get('offset')) || 0)
  const limit = Math.min(10, Math.max(1, Number(req.nextUrl.searchParams.get('limit')) || 5))
  const force = req.nextUrl.searchParams.get('force') === '1'
  const index = await blobRead<SlotItDiagramIndex>(SLOTIT_DIAGRAM_KEYS.index, { updatedAt: '', cars: {} })
  const codes = Object.keys(index.cars).sort()
  const batch = codes.slice(offset, offset + limit)

  const read: string[] = []
  const skipped: string[] = []
  const errors: string[] = []
  for (const code of batch) {
    const car = await blobRead<StoredSlotItCar | null>(SLOTIT_DIAGRAM_KEYS.car(code), null)
    if (!car) { skipped.push(`${code} (not stored)`); continue }
    if (!force && car.specsReadAt) { skipped.push(code); continue }
    if (!car.albumPdf) {
      await blobWrite(SLOTIT_DIAGRAM_KEYS.car(code), { ...car, specs: null, specsReadAt: new Date().toISOString() })
      skipped.push(`${code} (no album)`)
      continue
    }
    const got = await fetchAlbumSpecs(car.albumPdf)
    if (got.error) errors.push(`${code}: ${got.error}`)
    await blobWrite(SLOTIT_DIAGRAM_KEYS.car(code), { ...car, specs: got.specs, specsReadAt: new Date().toISOString() })
    if (got.specs) read.push(code)
  }

  return NextResponse.json({
    offset,
    limit,
    total: codes.length,
    next: offset + limit,
    done: offset + limit >= codes.length,
    read,
    skipped,
    errors,
  })
}

export async function GET() {
  const index = await blobRead<SlotItDiagramIndex>(SLOTIT_DIAGRAM_KEYS.index, { updatedAt: '', cars: {} })
  const codes = Object.keys(index.cars).sort()
  let withSpecs = 0
  let checked = 0
  const missing: string[] = []
  for (const code of codes) {
    const car = await blobRead<StoredSlotItCar | null>(SLOTIT_DIAGRAM_KEYS.car(code), null)
    if (car?.specsReadAt) checked++
    if (car?.specs) withSpecs++
    else if (car?.specsReadAt) missing.push(code)
  }
  return NextResponse.json({ cars: codes.length, checked, withSpecs, noSpecCard: missing })
}
