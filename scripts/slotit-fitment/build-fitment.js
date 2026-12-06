// Builds Slot.it car <-> part fitment from: Slot.it Spare Parts catalogue 2024 (Issuu, read in full)
// + slot.it car-page parts diagrams (132 liveries). Every link carries its source.
const fs = require('fs')
const MAP = require(process.argv[2])            // src/lib/slotit-car-parts.json
const DIAG = require('./diagrams-raw.json')
const CAT = require('./cat.json')
const EXTRA = ['CA49C-EDD', 'CA60B', 'CH130', 'P160090', 'SICA60B-EDD']
const EXTRA_DESC = { 'CA49C-EDD': 'Nissan GT-R NISMO GT3 (livery car)', CA60B: 'Mazda 767B (livery car)', CH130: 'Anglewinder motor mount 1.25 offset - hard - orange', P160090: 'Pinion 9t x 6mm', 'SICA60B-EDD': 'Mazda 767B (livery car)' }
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')

// ---- Classes, pages 66 & 68 (verified against page images) ----
const CLASS_BY_NUM = {}
const setC = (cls, nums) => nums.forEach((n) => (CLASS_BY_NUM[n] = cls))
setC('Classic DTM / Touring Cars', [35, 40, 50, 45, 59, 44, 53, 54, 47, 36])
setC('Group C', [13, 7, 42, 62, 8, 21, 15, 60, 28, 9, 2, 25, 52, 34, 17, 3, 6, 19, 41])
setC('Classic', [11, 16, 46, 51, 18, 20, 37, 27, 57, 67, 26])
setC('GT', [10, 4, 5, 14, 23])
setC('LMP', [56, 29, 24, 38, 33, 1, 12, 31, 22, 39, 55])
setC('Modern GT', [58, 43, 48, 49])
const CLASSES = ['Classic DTM / Touring Cars', 'Group C', 'Classic', 'GT', 'LMP', 'Modern GT', 'Not in the 2024 catalogue']

// ---- Car types: one per model; years/versions in brackets are versions of the same type ----
const baseModel = (m) => m.replace(/\s*\([^)]*\)\s*$/, '').replace(/^Mercede /, 'Mercedes ').replace(/XJR1O/, 'XJR10').trim()
const titleCase = (s) => s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase())
const types = {} // key -> {key, model, class, nums:Set, versions:[], liveries:Set}
const typeByNum = {}
function addType(model, cls, nums, version) {
  const key = baseModel(model)
  const t = (types[key] = types[key] || { key, model: key, class: cls, nums: new Set(), versions: [], liveries: new Set() })
  nums.forEach((n) => { t.nums.add(n); typeByNum[n] = typeByNum[n] || key })
  if (version) t.versions.push(version)
  return t
}
for (const c of MAP.cars) addType(c.model, CLASS_BY_NUM[c.match.nums[0]] || 'Not in the 2024 catalogue', c.match.nums, `${c.carCode} ${c.model}`)
const numOf = (code) => { const m = norm(code).match(/^(?:SI)?CA(\d{1,3})/); return m ? Number(m[1]) : null }
for (const [code, d] of Object.entries(DIAG)) {
  const n = numOf(code)
  if (n == null || typeByNum[n]) continue
  const model = titleCase((d.model || code).replace(/\s+/g, ' ').trim())
  addType(model, 'Not in the 2024 catalogue', [n], `CA${n} ${model} (slot.it page)`)
}
for (const code of Object.keys(DIAG)) { const n = numOf(code); if (typeByNum[n]) types[typeByNum[n]].liveries.add(code) }

// ---- Our SKUs ----
const ours = new Map()
for (const i of CAT) ours.set(norm(i.sku), { sku: i.sku, description: i.description, category: i.category || '' })
for (const s of EXTRA) if (!ours.has(norm(s))) ours.set(norm(s), { sku: s, description: EXTRA_DESC[s] || '', category: s.match(/CA\d/) ? 'Livery Cars' : '' })
for (const [, o] of ours) { const n = numOf(o.sku); if (n != null && typeByNum[n]) types[typeByNum[n]].liveries.add(o.sku) }

// ---- Fitment store: part -> type -> {how, source} ----
const fit = {}   // NSKU -> { [typeKey]: {how, source} }
const allCars = {} // NSKU -> {how, source}
const noCar = {}   // NSKU -> reason
const link = (sku, typeKey, how, source) => {
  const k = norm(sku); if (!typeKey) return
  fit[k] = fit[k] || {}
  const rank = { specific: 0, 'on the car': 1, 'box stock': 1, 'fits': 2, 'tuning option': 3, 'same size': 4, 'other compound': 4 }
  const cur = fit[k][typeKey]
  if (!cur || (rank[how] ?? 9) < (rank[cur.how] ?? 9)) fit[k][typeKey] = { how, source }
}
const typesWhere = (pred) => Object.values(types).filter(pred).map((t) => t.key)

// 1. Catalogue table pp 66-69 (car-specific)
for (const c of MAP.cars) for (const [g, skus] of Object.entries(c.parts)) for (const s of skus) link(s, typeByNum[c.match.nums[0]], 'specific', `Catalogue p${c.cataloguePages}`)
// 2. slot.it diagrams: everything drawn on that car
const carParts = {} // typeKey -> Set(NSKU) seen on its diagrams
for (const [code, d] of Object.entries(DIAG)) {
  const t = typeByNum[numOf(code)]; if (!t) continue
  carParts[t] = carParts[t] || new Set()
  for (const g of d.groups || []) for (const s of g.skus) { carParts[t].add(norm(s)); link(s, t, g.key === 'diagram' ? 'on the car' : 'specific', g.key === 'diagram' ? `slot.it diagram ${code}` : `Catalogue p66-69`) }
}
// 3. Slot.it code convention from the table: CSnn… / CAnnZ = car nn
for (const [k, o] of ours) {
  const m = k.match(/^CS(\d{2})/) || k.match(/^CA(\d{2,3})Z/)
  if (m && typeByNum[Number(m[1])]) link(o.sku, typeByNum[Number(m[1])], 'specific', 'Catalogue p66-69 (CS/CA code = car number)')
}

// ---- Motor mount families (pp 15-23) ----
const MOUNTS = {
  inlineV12: { label: 'Inline, V12 motor', nums: [13, 110, 24], page: 'p22' },
  inlineBoxer: { label: 'Inline, Boxer/Flat-6 motor', nums: [48, 114, 49], page: 'p23' },
  sideV12: { label: 'Sidewinder, V12 motor', nums: [67, 68, 69, 65, 115, 70, 75], page: 'p20-21' },
  angle: { label: 'Anglewinder, Boxer/Flat-6 motor', nums: [61, 117, 60, 118, 74, 82, 119, 123, 124, 130, 131, 76], page: 'p16-19' },
}
const mountFam = (k) => { const m = k.match(/^CH(\d+)/); if (!m) return null; const n = Number(m[1]); return Object.keys(MOUNTS).find((f) => MOUNTS[f].nums.includes(n)) || null }
const BOX_STOCK_MOUNT = { 'Classic DTM / Touring Cars': ['inlineV12', 'CH110 p22'], 'Group C': ['inlineV12', 'CH110 p22'], 'Classic': ['sideV12', 'CH67 p20'], 'GT': ['angle', 'CH74 p18'], 'LMP': ['angle', 'CH74 p18'], 'Modern GT': ['sideV12', 'CH65 p21 (GT3)'] }
const famsOf = {}
for (const t of Object.values(types)) {
  const seen = [...(carParts[t.key] || [])].filter((k) => /^CH\d/.test(k) && mountFam(k) && !/^CH(105|106)/.test(k))
  const fams = new Set(seen.map(mountFam))
  let src = 'slot.it diagram'
  if (!fams.size && BOX_STOCK_MOUNT[t.class]) { fams.add(BOX_STOCK_MOUNT[t.class][0]); src = `Catalogue box stock ${BOX_STOCK_MOUNT[t.class][1]}` }
  famsOf[t.key] = { fams: [...fams], src }
}
const typesWithFam = (f) => Object.keys(famsOf).filter((k) => famsOf[k].fams.includes(f))

// ---- Rules over every SKU we sell + every SKU the catalogue names ----
const ALL = (sku, source) => { allCars[norm(sku)] = { how: 'fits all Slot.it cars', source } }
const NONE = (sku, reason) => { noCar[norm(sku)] = reason }
const famRule = (k, fams, how, source) => fams.forEach((f) => typesWithFam(f).forEach((t) => link(k, t, how, source)))
const four = typesWhere((t) => [...(carParts[t.key] || [])].some((k) => /^CH(9[5-9]|10[0-4]|108|111|113)$/.test(k) || /^PA7[234]/.test(k)))
const lmp = typesWhere((t) => t.class === 'LMP')

for (const [k, o] of ours) {
  const s = o.sku
  let m
  // Motor mounts: same family = tuning option (other offset / material)
  if (/^CH\d/.test(k) && mountFam(k) && !/^CH(105|106)$/.test(k)) { famRule(k, [mountFam(k)], 'tuning option', `Catalogue ${MOUNTS[mountFam(k)].page} — ${MOUNTS[mountFam(k)].label}`); if (mountFam(k) === 'inlineBoxer') famRule(k, ['inlineV12'], 'tuning option', 'Catalogue p14, p23 — inline mount for a Boxer/Flat-6 motor (swap from V12)'); continue }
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
  if ((m = k.match(/^(PI0[89]|PI1[01]|PIMX|PI55)/))) { famRule(k, ['inlineV12', 'inlineBoxer'], 'fits', 'Catalogue p32/34, p45 — Ø5.5 pinion for inline crowns'); continue }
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
const ins = (sku, pred, label) => typesWhere(pred).forEach((t) => link(sku, t, 'fits', `Catalogue p54-59 — ${label}`))
const mdl = (re) => (t) => re.test(t.model)
ins('PA55', mdl(/Porsche 95|Porsche 962/), 'Porsche 956/962 type'); ins('PA53', mdl(/LC2-85/), 'Lancia LC2-85'); ins('PA48', mdl(/Toyota 88C/), 'Toyota 88C')
ins('PA65', mdl(/R89C/), 'Nissan R89C'); ins('PA44', mdl(/787B/), 'Mazda 787B'); ins('PA30', mdl(/Sauber C9/), 'Sauber C9'); ins('PA31', mdl(/Jaguar XJR/), 'Jaguar XJR')
ins('PA34', mdl(/LC2-84/), 'Lancia LC2-84'); ins('PA87', mdl(/767B/), 'Mazda 767B'); ins('PA60', mdl(/911 GT1|Lola B|Aston/), 'Porsche 911 GT1, Lola B09-B11, Aston Martin')
ins('PA79', mdl(/Maserati GT3/), 'Maserati GT3'); ins('PA82', mdl(/GT-R NISMO/), 'Nissan GT-R Nismo GT3'); ins('PA46', mdl(/Ford GT40|Ford MKII/), 'Ford GT40 type')
ins('PA45', mdl(/Chaparral 2E/), 'Chaparral 2E'); ins('PA41', mdl(/33\/3/), 'Alfa Romeo 33/3'); ins('PA63P', mdl(/M8D/), 'McLaren M8D'); ins('PA64', mdl(/Matra/), 'Matra MS670B')
ins('PA83', mdl(/512M/), 'Ferrari 512M'); ins('PA86', mdl(/Datsun 510/), 'Datsun 510')
for (const s of ['PA75', 'PA77', 'PA71', 'PA78']) ins(s, (t) => t.class === 'Classic DTM / Touring Cars', 'Classic DTM inserts')
for (const s of ['PA70', 'PA84', 'PA85', 'PA80', 'PA81', 'PA03B', 'PA03S', 'PA03G']) ins(s, (t) => t.class === 'Modern GT' || t.class === 'LMP', 'Modern GT / LMP inserts')

// Wheels by diameter (car's own wheels from its diagram), tyres by drawing number
const diaOf = (k) => { const m = k.match(/^W(1\d\d)/); if (!m) return null; return { '136': '158', '142': '165', '150': '173' }[m[1]] || m[1] }
const dwgOf = (k) => { const m = k.match(/^PT(1\d{3})/); return m ? m[1] : null }
const carDias = {}, carDwgs = {}
for (const [t, set] of Object.entries(carParts)) for (const k of set) { const d = diaOf(k); if (d) (carDias[t] = carDias[t] || new Set()).add(d); const w = dwgOf(k); if (w) (carDwgs[t] = carDwgs[t] || new Set()).add(w) }
for (const [k, o] of ours) {
  const d = diaOf(k)
  if (d) { let any = false; for (const t in carDias) if (carDias[t].has(d)) { link(k, t, 'same size', `Catalogue p48-52 — Ø${d.slice(0, 2)}.${d[2]} wheels, as on the car’s slot.it diagram`); any = true } if (!any) ALL(o.sku, 'Catalogue p48-52 — wheel; choose by size'); continue }
  const w = dwgOf(k)
  if (w) { let any = false; for (const t in carDwgs) if (carDwgs[t].has(w)) { link(k, t, 'other compound', `Catalogue p60-61 — tyre dwg ${w}, as on the car’s slot.it diagram`); any = true } if (!any && !fit[k]) ALL(o.sku, 'Catalogue p60-61 — tyre; choose by wheel size'); continue }
  if (/^PT\d/.test(k) && !fit[k]) ALL(o.sku, 'Catalogue p60-61 — tyre; choose by wheel size')
}
// Livery cars: the car itself
for (const [k, o] of ours) { if (o.category === 'Livery Cars' || /^(SI)?CA\d/.test(k)) { const t = typeByNum[numOf(k)]; if (t) link(k, t, 'specific', 'Car of this type') } }

// ---- Output ----
const out = { source: 'Slot.it Spare Parts catalogue 2024 (Issuu spareparts_slotit_policar_2024, all 129 pages) + slot.it car-page parts diagrams', builtAt: new Date().toISOString(), classes: CLASSES, mountFamilies: Object.fromEntries(Object.entries(MOUNTS).map(([k, v]) => [k, v.label])), types: [], parts: {} }
for (const t of Object.values(types)) out.types.push({ key: t.key, class: t.class, nums: [...t.nums].sort((a, b) => a - b), versions: t.versions, liveries: [...t.liveries].sort(), setup: famsOf[t.key] })
out.types.sort((a, b) => CLASSES.indexOf(a.class) - CLASSES.indexOf(b.class) || a.key.localeCompare(b.key))
for (const [k, o] of ours) {
  out.parts[o.sku] = { description: o.description, category: o.category, all: allCars[k] || null, none: noCar[k] || null, cars: fit[k] ? Object.entries(fit[k]).map(([type, v]) => ({ type, ...v })) : [] }
}
fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 1))
const P = Object.values(out.parts)
const withCar = P.filter((p) => p.cars.length).length, all = P.filter((p) => !p.cars.length && p.all).length, none = P.filter((p) => !p.cars.length && !p.all && p.none).length
const left = Object.entries(out.parts).filter(([, p]) => !p.cars.length && !p.all && !p.none)
console.log('types', out.types.length, 'by class', JSON.stringify(CLASSES.map((c) => [c, out.types.filter((t) => t.class === c).length])))
console.log('parts', P.length, '| specific cars', withCar, '| all cars', all, '| no car (not fitted)', none, '| UNMATCHED', left.length)
console.log('unmatched:', left.map(([s, p]) => `${s} [${p.category}] ${p.description}`).join('\n  '))
console.log('types with no parts:', out.types.filter((t) => !P.some((p) => p.cars.some((c) => c.type === t.key))).map((t) => t.key).join(', '))
