import mapData from '@/lib/slotit-car-parts.json'
import diagData from '@/lib/slotit-fitment-diagrams.json'

/**
 * Slot.it car <-> part fitment RULES, run live against our Supplier Catalogue.
 *
 * Sources (the only ones the user gave — never link a part to a car from anything else):
 *  - Slot.it Spare Parts catalogue 2024 (Issuu spareparts_slotit_policar_2024, all
 *    129 pages) → slotit-car-parts.json (car table pp 66-69) + the rules below.
 *  - slot.it car-page parts diagrams → slotit-fitment-diagrams.json.
 *
 * Every link carries its source page. A new Slot.it SKU added to the catalogue is
 * matched automatically the next time the fitment is built (slotit-fitment.ts
 * rebuilds every few minutes) — no script, no file to regenerate.
 *
 * Ported unchanged from scripts/slotit-fitment/build-fitment.js (6 Dec 2026).
 */

export type FitHow = 'specific' | 'on the car' | 'fits' | 'tuning option' | 'same size' | 'other compound'
export interface FitType { key: string; class: string; nums: number[]; versions: string[] }
export interface FitPart { c?: [string, FitHow, string][]; a?: string; n?: string }
export interface FitmentData { source: string; builtAt: string; classes: string[]; types: FitType[]; parts: Record<string, FitPart> }
export interface FitCatalogueRow { sku: string; description?: string; category?: string }

interface MapCar { carCode: string; model: string; cataloguePages: string; match: { nums: number[] }; parts: Record<string, string[]> }
interface Diag { model: string; groups: { key: string; skus: string[] }[] }

const MAP = mapData as unknown as { cars: MapCar[] }
const DIAG = diagData as unknown as Record<string, Diag>

const SOURCE = 'Slot.it Spare Parts catalogue 2024 (Issuu spareparts_slotit_policar_2024, all 129 pages) + slot.it car-page parts diagrams'
const EXTRA = ['CA49C-EDD', 'CA60B', 'CH130', 'P160090', 'SICA60B-EDD']
const EXTRA_DESC: Record<string, string> = { 'CA49C-EDD': 'Nissan GT-R NISMO GT3 (livery car)', CA60B: 'Mazda 767B (livery car)', CH130: 'Anglewinder motor mount 1.25 offset - hard - orange', P160090: 'Pinion 9t x 6mm', 'SICA60B-EDD': 'Mazda 767B (livery car)' }
const norm = (s: string) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')

// ---- Classes, pages 66 & 68 (verified against page images) ----
const CLASS_BY_NUM: Record<number, string> = {}
const setC = (cls: string, nums: number[]) => nums.forEach((n) => (CLASS_BY_NUM[n] = cls))
setC('Classic DTM / Touring Cars', [35, 40, 50, 45, 59, 44, 53, 54, 47, 36])
setC('Group C', [13, 7, 42, 62, 8, 21, 15, 60, 28, 9, 2, 25, 52, 34, 17, 3, 6, 19, 41])
setC('Classic', [11, 16, 46, 51, 18, 20, 37, 27, 57, 67, 26])
setC('GT', [10, 4, 5, 14, 23])
setC('LMP', [56, 29, 24, 38, 33, 1, 12, 31, 22, 39, 55])
setC('Modern GT', [58, 43, 48, 49])
export const CLASSES = ['Classic DTM / Touring Cars', 'Group C', 'Classic', 'GT', 'LMP', 'Modern GT', 'Not in the 2024 catalogue']

// ---- Motor mount families (pp 15-23) ----
const MOUNTS: Record<string, { label: string; nums: number[]; page: string }> = {
  inlineV12: { label: 'Inline, V12 motor', nums: [13, 110, 24], page: 'p22' },
  inlineBoxer: { label: 'Inline, Boxer/Flat-6 motor', nums: [48, 114, 49], page: 'p23' },
  sideV12: { label: 'Sidewinder, V12 motor', nums: [67, 68, 69, 65, 115, 70, 75], page: 'p20-21' },
  angle: { label: 'Anglewinder, Boxer/Flat-6 motor', nums: [61, 117, 60, 118, 74, 82, 119, 123, 124, 130, 131, 76], page: 'p16-19' },
}
const mountFam = (k: string): string | null => { const m = k.match(/^CH(\d+)/); if (!m) return null; const n = Number(m[1]); return Object.keys(MOUNTS).find((f) => MOUNTS[f].nums.includes(n)) || null }
const BOX_STOCK_MOUNT: Record<string, [string, string]> = { 'Classic DTM / Touring Cars': ['inlineV12', 'CH110 p22'], 'Group C': ['inlineV12', 'CH110 p22'], 'Classic': ['sideV12', 'CH67 p20'], 'GT': ['angle', 'CH74 p18'], 'LMP': ['angle', 'CH74 p18'], 'Modern GT': ['sideV12', 'CH65 p21 (GT3)'] }
const RANK: Record<string, number> = { specific: 0, 'on the car': 1, 'box stock': 1, 'fits': 2, 'tuning option': 3, 'same size': 4, 'other compound': 4 }

const baseModel = (m: string) => m.replace(/\s*\([^)]*\)\s*$/, '').replace(/^Mercede /, 'Mercedes ').replace(/XJR1O/, 'XJR10').trim()
const titleCase = (s: string) => s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase())
const numOf = (code: string): number | null => { const m = norm(code).match(/^(?:SI)?CA(\d{1,3})/); return m ? Number(m[1]) : null }

/** Build the whole fitment from the Slot.it rows of our Supplier Catalogue. */
export function buildFitment(catalogue: FitCatalogueRow[]): FitmentData {
  // ---- Car types: one per model; years/versions in brackets are versions of the same type ----
  const types: Record<string, { key: string; class: string; nums: Set<number>; versions: string[] }> = {}
  const typeByNum: Record<number, string> = {}
  const addType = (model: string, cls: string, nums: number[], version: string) => {
    const key = baseModel(model)
    const t = (types[key] = types[key] || { key, class: cls, nums: new Set(), versions: [] })
    nums.forEach((n) => { t.nums.add(n); typeByNum[n] = typeByNum[n] || key })
    if (version) t.versions.push(version)
  }
  for (const c of MAP.cars) addType(c.model, CLASS_BY_NUM[c.match.nums[0]] || 'Not in the 2024 catalogue', c.match.nums, `${c.carCode} ${c.model}`)
  for (const [code, d] of Object.entries(DIAG)) {
    const n = numOf(code)
    if (n == null || typeByNum[n]) continue
    const model = titleCase((d.model || code).replace(/\s+/g, ' ').trim())
    addType(model, 'Not in the 2024 catalogue', [n], `CA${n} ${model} (slot.it page)`)
  }
  const tOf = (n: number | null) => (n == null ? undefined : typeByNum[n])

  // ---- Our SKUs ----
  const ours = new Map<string, { sku: string; description: string; category: string }>()
  for (const i of catalogue) if (i.sku) ours.set(norm(i.sku), { sku: i.sku, description: i.description || '', category: i.category || '' })
  for (const s of EXTRA) if (!ours.has(norm(s))) ours.set(norm(s), { sku: s, description: EXTRA_DESC[s] || '', category: s.match(/CA\d/) ? 'Livery Cars' : '' })

  // ---- Fitment store: part -> type -> {how, source} ----
  const fit: Record<string, Record<string, { how: FitHow; source: string }>> = {}
  const allCars: Record<string, string> = {}
  const noCar: Record<string, string> = {}
  const link = (sku: string, typeKey: string | undefined, how: FitHow, source: string) => {
    const k = norm(sku); if (!typeKey) return
    fit[k] = fit[k] || {}
    const cur = fit[k][typeKey]
    if (!cur || (RANK[how] ?? 9) < (RANK[cur.how] ?? 9)) fit[k][typeKey] = { how, source }
  }
  const typesWhere = (pred: (t: (typeof types)[string]) => boolean) => Object.values(types).filter(pred).map((t) => t.key)

  // 1. Catalogue table pp 66-69 (car-specific)
  for (const c of MAP.cars) for (const skus of Object.values(c.parts)) for (const s of skus) link(s, typeByNum[c.match.nums[0]], 'specific', `Catalogue p${c.cataloguePages}`)
  // 2. slot.it diagrams: everything drawn on that car
  const carParts: Record<string, Set<string>> = {}
  for (const [code, d] of Object.entries(DIAG)) {
    const t = tOf(numOf(code)); if (!t) continue
    carParts[t] = carParts[t] || new Set()
    for (const g of d.groups || []) for (const s of g.skus) { carParts[t].add(norm(s)); link(s, t, g.key === 'diagram' ? 'on the car' : 'specific', g.key === 'diagram' ? `slot.it diagram ${code}` : `Catalogue p66-69`) }
  }
  // 3. Slot.it code convention from the table: CSnn… (body kits / body parts) = car nn.
  //    White kits (CAnnZ) are complete unpainted cars — linked as "Car of this type" below.
  for (const [k, o] of ours) {
    const m = k.match(/^CS(\d{2})/)
    if (m && typeByNum[Number(m[1])]) link(o.sku, typeByNum[Number(m[1])], 'specific', 'Catalogue p66-69 (CS/CA code = car number)')
  }

  const famsOf: Record<string, string[]> = {}
  for (const t of Object.values(types)) {
    const seen = [...(carParts[t.key] || [])].filter((k) => /^CH\d/.test(k) && mountFam(k) && !/^CH(105|106)/.test(k))
    const fams = new Set(seen.map((k) => mountFam(k) as string))
    if (!fams.size && BOX_STOCK_MOUNT[t.class]) fams.add(BOX_STOCK_MOUNT[t.class][0])
    famsOf[t.key] = [...fams]
  }
  const typesWithFam = (f: string) => Object.keys(famsOf).filter((k) => famsOf[k].includes(f))

  // ---- Rules over every SKU we sell ----
  const ALL = (sku: string, source: string) => { allCars[norm(sku)] = source }
  const NONE = (sku: string, reason: string) => { noCar[norm(sku)] = reason }
  const famRule = (k: string, fams: string[], how: FitHow, source: string) => fams.forEach((f) => typesWithFam(f).forEach((t) => link(k, t, how, source)))
  const lmp = typesWhere((t) => t.class === 'LMP')

  for (const [k, o] of ours) {
    const s = o.sku
    const fam = mountFam(k)
    // Motor mounts: same family = tuning option (other offset / material)
    if (/^CH\d/.test(k) && fam && !/^CH(105|106)$/.test(k)) { famRule(k, [fam], 'tuning option', `Catalogue ${MOUNTS[fam].page} — ${MOUNTS[fam].label}`); if (fam === 'inlineBoxer') famRule(k, ['inlineV12'], 'tuning option', 'Catalogue p14, p23 — inline mount for a Boxer/Flat-6 motor (swap from V12)'); continue }
    if (k === 'CH105') { famRule(k, ['sideV12', 'angle'], 'fits', 'Catalogue p62 — bearing for CH115/117/118/119'); continue }
    // Conversion kits p24-25
    if (/^KK1[0146]/.test(k)) { famRule(k, ['angle'], 'tuning option', 'Catalogue p24-25 — anglewinder conversion kit'); continue }
    if (/^KK1[23]/.test(k)) { famRule(k, ['sideV12'], 'tuning option', 'Catalogue p24 — sidewinder conversion kit'); continue }
    if (/^KK(0\d|15|17|18)/.test(k)) { NONE(s, 'Starter / upgrade kit for other brands’ cars (Carrera, Ninco, Policar) — Catalogue p46-47'); continue }
    // Gears p38-45
    if (/^(GI|GO|GM)\d/.test(k) || k === 'GIX1') { famRule(k, ['inlineV12', 'inlineBoxer'], 'fits', 'Catalogue p39-42, p45 — inline crowns (need CH13c/CH48b, offset GO: CH24c/CH49b)'); continue }
    if (/^GMF/.test(k) || k === 'GMS10') { famRule(k, ['inlineV12', 'inlineBoxer'], 'fits', 'Catalogue p40 — modular crown ferrule'); continue }
    if (/^GS18/.test(k)) { famRule(k, ['sideV12'], 'fits', 'Catalogue p38, p45 — need CH67/68/69'); continue }
    if (/^GS17/.test(k)) { famRule(k, ['sideV12'], 'fits', 'Sidewinder spur gear (Slotcar Supply title) — not in the 2024 catalogue'); continue }
    if (/^GS19/.test(k)) { famRule(k, ['sideV12'], 'fits', 'Catalogue p39, p45 — need CH65/67/68/69/115'); continue }
    if (/^GA/.test(k)) { famRule(k, ['angle'], 'fits', 'Catalogue p43-45 — anglewinder gears'); continue }
    // Pinions by diameter, p32-34 + p45
    if (/^(PI0[89]|PI1[01]|PIMX|PI55)/.test(k)) { famRule(k, ['inlineV12', 'inlineBoxer'], 'fits', 'Catalogue p32/34, p45 — Ø5.5 pinion for inline crowns'); continue }
    if (/^(PI60|PI609)/.test(k) || k === 'P160090') { famRule(k, ['sideV12', 'angle'], 'fits', 'Catalogue p32/34, p45 — Ø6 pinion (GS19 / GA plastic gears)'); continue }
    if (/^(PS1|PSMX|PI65)/.test(k)) { famRule(k, ['sideV12', 'angle'], 'fits', 'Catalogue p33, p45 — Ø6.5 pinion (GS18 / GA gears)'); continue }
    if (/^PI67/.test(k)) { famRule(k, ['angle'], 'fits', 'Catalogue p32, p45 — Ø6.75 pinion (GA long hub / Ø15 gears)'); continue }
    if (/^PI70/.test(k)) { famRule(k, ['angle'], 'fits', 'Catalogue p34, p45 — Ø7 pinion (GA15 plastic gears)'); continue }
    // Motors p30-31
    if (/^MX1[5-7]/.test(k)) { famRule(k, ['inlineV12', 'sideV12'], 'fits', 'Catalogue p31 — V12/4 motor'); continue }
    if (/^MN/.test(k)) { famRule(k, ['inlineBoxer', 'angle'], 'fits', 'Catalogue p30-31 — Flat-6 / Boxer motor'); continue }
    if (k === 'SP08') { NONE(s, 'Adaptor V12 → RX motor for other brands — Catalogue p31'); continue }
    // Pickups p11-12
    if (/^CH(84|88|112)/.test(k)) { lmp.forEach((t) => link(k, t, 'fits', 'Catalogue p12 — LMP pickup')); continue }
    if (k === 'CH111') { lmp.forEach((t) => link(k, t, 'tuning option', 'Catalogue p12 — LMP pickup for the 4WD system')); continue }
    if (/^CH(06|07|10|17|26|66|85)/.test(k)) { typesWhere((t) => t.class !== 'LMP').forEach((t) => link(k, t, 'fits', 'Catalogue p11 — standard Slot.it models pickup')); continue }
    if (/^SP(29|37)$/.test(k)) { lmp.forEach((t) => link(k, t, 'fits', 'Catalogue p10 — LMP braid / tabs')); continue }
    // 4WD p26-27
    if (/^CH(9[4-9]|10[0-4]|107|108|113)/.test(k) || /^PA7[234]/.test(k) || k === 'PA26') { lmp.forEach((t) => link(k, t, 'tuning option', 'Catalogue p26-27 + p12 — 4WD system for LMP cars (CH111 = LMP 4WD pickup)')); continue }
    // Anglewinder stoppers, sidewinder axles p53
    if (/^PA(57|25)$/.test(k)) { famRule(k, ['angle'], 'fits', 'Catalogue p53 — stopper for anglewinder'); continue }
    if (/^PA01\d+R$/.test(k)) { famRule(k, ['sideV12'], 'fits', 'Catalogue p53 — axle for sidewinder'); continue }
    // Universal HRS2 chassis p4-9
    if (/^CH(31|32|33|34|35|36|37|38|42|57|72|79|109)/.test(k) || k === 'SP07') { ALL(s, 'Catalogue p4-9 — HRS2 universal chassis'); continue }
    // Universal small parts
    if (/^(PA(58|40|37|54|66|50|01\d+H?|39|47|51|52|02|32)|CH(41|51|52|53|54|90|106|120|121|122|125|126|128|129|14|56)|SP(04|17|18|19|22|45|23|24|25)|CN(0[6-9]|1[0-2]))/.test(k)) { ALL(s, 'Catalogue p10, p53, p62-65 — common part'); continue }
    if (/^(CH(09|47|55|127|77))/.test(k)) { ALL(s, 'Catalogue p63 — suspension “for all type of motor mounts”'); continue }
    if (/^(TL|PA0?6$|PA67|PA76|SP39|SP40|SP41)/.test(k)) { ALL(s, 'Catalogue p35-37, p64, p82 — tool / maintenance'); continue }
    if (/^(SP16|SP42|SP44|SP48|O201|SP32|SP33|SP43|SP46|SP47|SP15|SP50)/.test(k)) { ALL(s, 'Catalogue p72-78 — in-car digital / lighting kit'); continue }
    // Not fitted to a car
    if (/^(SCP|TS0|O20[3-8]|P0\d\d|SP09|SP35|SP36|SP49|PGRC)/.test(k)) { NONE(s, 'Controller / track / timing / packaging — not fitted to a car (Catalogue p71-82)'); continue }
    if (/^(CH50|CH89|PA1[12]$|PA68|CN0[12])/.test(k)) { NONE(s, 'For other brands (Carrera, Scalextric, SCX, Proslot) — Catalogue p9, p62, p64'); continue }
  }

  // Wheel inserts named by car type or class, pp 54-59
  const ins = (sku: string, pred: (t: (typeof types)[string]) => boolean, label: string) => typesWhere(pred).forEach((t) => link(sku, t, 'fits', `Catalogue p54-59 — ${label}`))
  const mdl = (re: RegExp) => (t: (typeof types)[string]) => re.test(t.key)
  ins('PA55', mdl(/Porsche 95|Porsche 962/), 'Porsche 956/962 type'); ins('PA53', mdl(/LC2-85/), 'Lancia LC2-85'); ins('PA48', mdl(/Toyota 88C/), 'Toyota 88C')
  ins('PA65', mdl(/R89C/), 'Nissan R89C'); ins('PA44', mdl(/787B/), 'Mazda 787B'); ins('PA30', mdl(/Sauber C9/), 'Sauber C9'); ins('PA31', mdl(/Jaguar XJR/), 'Jaguar XJR')
  ins('PA34', mdl(/LC2-84/), 'Lancia LC2-84'); ins('PA87', mdl(/767B/), 'Mazda 767B'); ins('PA60', mdl(/911 GT1|Lola B|Aston/), 'Porsche 911 GT1, Lola B09-B11, Aston Martin')
  ins('PA79', mdl(/Maserati GT3/), 'Maserati GT3'); ins('PA82', mdl(/GT-R NISMO/), 'Nissan GT-R Nismo GT3'); ins('PA46', mdl(/Ford GT40|Ford MKII/), 'Ford GT40 type')
  ins('PA45', mdl(/Chaparral 2E/), 'Chaparral 2E'); ins('PA41', mdl(/33\/3/), 'Alfa Romeo 33/3'); ins('PA63P', mdl(/M8D/), 'McLaren M8D'); ins('PA64', mdl(/Matra/), 'Matra MS670B')
  ins('PA83', mdl(/512M/), 'Ferrari 512M'); ins('PA86', mdl(/Datsun 510/), 'Datsun 510')
  for (const s of ['PA75', 'PA77', 'PA71', 'PA78']) ins(s, (t) => t.class === 'Classic DTM / Touring Cars', 'Classic DTM inserts')
  for (const s of ['PA70', 'PA84', 'PA85', 'PA80', 'PA81', 'PA03B', 'PA03S', 'PA03G']) ins(s, (t) => t.class === 'Modern GT' || t.class === 'LMP', 'Modern GT / LMP inserts')

  // Wheels by diameter (car's own wheels from its diagram), tyres by drawing number
  const DIA_ALIAS: Record<string, string> = { '136': '158', '142': '165', '150': '173' }
  const diaOf = (k: string) => { const m = k.match(/^W(1\d\d)/); if (!m) return null; return DIA_ALIAS[m[1]] || m[1] }
  const dwgOf = (k: string) => { const m = k.match(/^PT(1\d{3})/); return m ? m[1] : null }
  const carDias: Record<string, Set<string>> = {}, carDwgs: Record<string, Set<string>> = {}
  for (const [t, set] of Object.entries(carParts)) for (const k of set) { const d = diaOf(k); if (d) (carDias[t] = carDias[t] || new Set()).add(d); const w = dwgOf(k); if (w) (carDwgs[t] = carDwgs[t] || new Set()).add(w) }
  for (const [k, o] of ours) {
    const d = diaOf(k)
    if (d) { let any = false; for (const t in carDias) if (carDias[t].has(d)) { link(k, t, 'same size', `Catalogue p48-52 — Ø${d.slice(0, 2)}.${d[2]} wheels, as on the car’s slot.it diagram`); any = true } if (!any) ALL(o.sku, 'Catalogue p48-52 — wheel; choose by size'); continue }
    const w = dwgOf(k)
    if (w) { let any = false; for (const t in carDwgs) if (carDwgs[t].has(w)) { link(k, t, 'other compound', `Catalogue p60-61 — tyre dwg ${w}, as on the car’s slot.it diagram`); any = true } if (!any && !fit[k]) ALL(o.sku, 'Catalogue p60-61 — tyre; choose by wheel size'); continue }
    if (/^PT\d/.test(k) && !fit[k]) ALL(o.sku, 'Catalogue p60-61 — tyre; choose by wheel size')
  }
  // Livery cars: the car itself
  for (const [k, o] of ours) { if (o.category === 'Livery Cars' || /^(SI)?CA\d/.test(k)) { const t = tOf(numOf(k)); if (t) link(k, t, 'specific', 'Car of this type') } }

  // ---- Output (compact: c = cars, a = all cars, n = not fitted to a car) ----
  const outTypes: FitType[] = Object.values(types)
    .map((t) => ({ key: t.key, class: t.class, nums: [...t.nums].sort((a, b) => a - b), versions: t.versions }))
    .sort((a, b) => CLASSES.indexOf(a.class) - CLASSES.indexOf(b.class) || a.key.localeCompare(b.key))
  const parts: Record<string, FitPart> = {}
  for (const [k, o] of ours) {
    const p: FitPart = {}
    if (fit[k]) p.c = Object.entries(fit[k]).map(([type, v]) => [type, v.how, v.source])
    if (allCars[k]) p.a = allCars[k]
    if (noCar[k]) p.n = noCar[k]
    parts[o.sku] = p
  }
  return { source: SOURCE, builtAt: new Date().toISOString(), classes: CLASSES, types: outTypes, parts }
}
