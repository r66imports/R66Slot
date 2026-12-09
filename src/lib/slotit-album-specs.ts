/**
 * The spec card on a slot.it car's album PDF (the ALBUM tab on slot.it car
 * pages): length, height, wheelbase, width, weight, motor layout, motor,
 * pinion/gear and front/rear rims + tyres.
 *
 * Every album checked (CA15d, CA28f, CA28i, CA36a — 2019 to 2026) uses the same
 * card: the values sit in one right-hand column, top to bottom, in that order.
 * pdfjs gives each text cell with its position, so the values are read in
 * column order and recognised by their form (mm, g, 9/28, 15.8x8.2x1.5…), never
 * by a fixed position — a card that moved a few points still reads.
 *
 * Server only: pdfjs is loaded at runtime from node_modules (webpackIgnore), so
 * it never enters a bundle.
 */

export interface SlotItSpecs {
  lengthMm: string
  heightMm: string
  wheelbaseMm: string
  widthMm: string
  weightG: string
  /** INLINE, SIDEWINDER, ANGLEWINDER… */
  layout: string
  motor: string
  pinionGear: string
  frontRim: string
  frontTyre: string
  rearRim: string
  rearTyre: string
  /** Race / year line and drivers, as printed on the card. */
  event: string
  drivers: string
}

export interface PdfCell { str: string; x: number; y: number }

const LAYOUTS = /^(INLINE|SIDEWINDER|ANGLEWINDER|ANGLE-WINDER|4WD|BOXER)$/i
const MM = /^(\d+(?:[.,]\d+)?)\s*mm$/i
const G = /^(\d+(?:[.,]\d+)?)\s*g$/i
const RIM = /^\d+(?:[.,]\d+)?x\d+(?:[.,]\d+)?x\d+(?:[.,]\d+)?$/i
const RATIO = /^\d{1,2}\s*\/\s*\d{2}$/
const LABEL = /^(MOTOR:?|PINION\/?|GEAR:?|FRONT|REAR|RIMS\/?|TYRES:?|slot\.it)$/i

/** Read the spec card out of one page's text cells. Null when the page has no card. */
export function parseSpecCells(cells: PdfCell[]): SlotItSpecs | null {
  const live = cells.map((c) => ({ ...c, str: c.str.trim() })).filter((c) => c.str)
  const motorLabel = live.find((c) => /^MOTOR:?$/i.test(c.str))
  if (!motorLabel) return null

  // The value column sits right of the labels (MOTOR: at x≈648, values at x≈691).
  const valueX = motorLabel.x + 20
  const col = live
    .filter((c) => c.x >= valueX && !LABEL.test(c.str))
    .sort((a, b) => b.y - a.y) // PDF y grows upwards → top of the card first

  const mm = col.filter((c) => MM.test(c.str)).map((c) => c.str.replace(MM, '$1').replace(',', '.'))
  const weight = col.find((c) => G.test(c.str))
  const layout = col.find((c) => LAYOUTS.test(c.str))
  const pinion = col.find((c) => RATIO.test(c.str))
  const rims = col.filter((c) => RIM.test(c.str))
  // The motor is the value printed level with its label.
  const motor = col
    .filter((c) => Math.abs(c.y - motorLabel.y) <= 4 && !MM.test(c.str) && !G.test(c.str))
    .map((c) => c.str)[0] || ''
  // A tyre is the cell straight under its rim.
  const tyreUnder = (rim: PdfCell | undefined) => {
    if (!rim) return ''
    const t = col.find((c) => c.y < rim.y && rim.y - c.y <= 25 && !RIM.test(c.str) && /^[A-Z]*\d{3,4}[A-Z0-9-]*$/i.test(c.str))
    return t ? t.str : ''
  }

  // Header block (code, model, event, drivers) — left of the value column, above it.
  const header = live
    .filter((c) => c.x < valueX && c.x > motorLabel.x - 40 && c.y > motorLabel.y + 150 && !LABEL.test(c.str))
    .sort((a, b) => b.y - a.y)
    .map((c) => c.str)

  const specs: SlotItSpecs = {
    lengthMm: mm[0] || '',
    heightMm: mm[1] || '',
    wheelbaseMm: mm[2] || '',
    widthMm: mm[3] || '',
    weightG: weight ? weight.str.replace(G, '$1').replace(',', '.') : '',
    layout: layout ? layout.str.toUpperCase() : '',
    motor,
    pinionGear: pinion ? pinion.str.replace(/\s+/g, '') : '',
    frontRim: rims[0]?.str || '',
    frontTyre: tyreUnder(rims[0]),
    rearRim: rims[1]?.str || '',
    rearTyre: tyreUnder(rims[1]),
    event: header[2] || '',
    drivers: header[3] || '',
  }
  // A card with nothing recognisable is not a card.
  return specs.lengthMm || specs.motor || specs.frontRim ? specs : null
}

/** Fetch nothing — parse PDF bytes. Looks at the last page first (where slot.it puts the card). */
export async function extractAlbumSpecs(pdf: Uint8Array): Promise<SlotItSpecs | null> {
  const pdfjs: any = await import(/* webpackIgnore: true */ 'pdfjs-dist/legacy/build/pdf.mjs' as string)
  const task = pdfjs.getDocument({ data: pdf, useWorkerFetch: false, isEvalSupported: false, disableFontFace: true })
  const doc = await task.promise
  try {
    const order = Array.from({ length: doc.numPages }, (_, i) => doc.numPages - i)
    for (const n of order) {
      const page = await doc.getPage(n)
      const tc = await page.getTextContent()
      const cells: PdfCell[] = (tc.items as any[])
        .filter((i) => typeof i.str === 'string')
        .map((i) => ({ str: i.str, x: i.transform[4], y: i.transform[5] }))
      const specs = parseSpecCells(cells)
      if (specs) return specs
    }
    return null
  } finally {
    await Promise.resolve(task.destroy()).catch(() => {})
  }
}

/** Download a slot.it album PDF and read its spec card. Never throws. */
export async function fetchAlbumSpecs(url: string, timeoutMs = 30_000): Promise<{ specs: SlotItSpecs | null; error?: string }> {
  if (!url) return { specs: null, error: 'no album' }
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; R66Slot catalogue import)' },
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!r.ok) return { specs: null, error: `${r.status} ${url}` }
    const buf = new Uint8Array(await r.arrayBuffer())
    if (buf.length > 40 * 1024 * 1024) return { specs: null, error: `too large: ${url}` }
    const specs = await extractAlbumSpecs(buf)
    return specs ? { specs } : { specs: null, error: `no spec card: ${url}` }
  } catch (e: any) {
    return { specs: null, error: `${e?.message || 'failed'} ${url}` }
  }
}
