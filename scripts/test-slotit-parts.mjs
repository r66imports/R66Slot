// Spec for src/lib/slotit-parts-match.ts against the real catalogue map — run by `npm test`.
// Expectations are read off the Slot.it Spare Parts catalogue (pp 54-58, 66-69); never
// edit one to match the code.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { plainSlotItSku, dropSiPrefix } from '../src/lib/slotit-sku.ts'
import {
  parseCarSku, isSlotItCar, carsForSku, carsUsingPart, partGroupsFor,
} from '../src/lib/slotit-parts-match.ts'

const { cars } = JSON.parse(readFileSync(new URL('../src/lib/slotit-car-parts.json', import.meta.url), 'utf8'))
let n = 0
const eq = (a, b, label) => { assert.deepEqual(a, b, label); n++ }
const models = (rows) => rows.map((r) => r.model)
const group = (sku, key) => partGroupsFor(carsForSku(cars, sku)[0]).find((g) => g.key === key)?.skus || []

eq(cars.length, 60, '60 cars in the catalogue tables')

// SKU parsing — live SKU shapes
eq(parseCarSku('CA15A'), { num: 15, variant: 'a' }, 'plain')
eq(parseCarSku('SICA14F-EDD'), { num: 14, variant: 'f' }, 'SI prefix + suffix')
eq(parseCarSku('ca60b'), { num: 60, variant: 'b' }, 'lower case')
eq(parseCarSku('CS15PP'), null, 'a part is not a car')
eq(parseCarSku('CA1524'), null, 'four digits is not a car code')

// Brand gate
eq(isSlotItCar('CA15A', 'Slot.it'), true, 'Slot.it brand')
eq(isSlotItCar('CA15A', 'slot it'), true, 'brand spelling')
eq(isSlotItCar('SICA15A', ''), true, 'SICA prefix needs no brand')
eq(isSlotItCar('CA15A', 'NSR'), false, 'other brand')

// Mazda 787B (CA15)
eq(models(carsForSku(cars, 'CA15A')), ['Mazda 787B'], '787B row')
eq(group('CA15A', 'spareParts'), ['CS15PP'], '787B spare parts')
eq(group('CA15A', 'cockpitPolycarbonate'), ['CS15LX'], '787B cockpit')
eq(group('CA15A', 'bodyKit'), ['CS15B'], '787B body kit')
eq(group('CA15A', 'wheelInserts'), ['PA44'], '787B wheel inserts')
eq(group('CA15A', 'chassis'), [], '787B chassis blank in catalogue')

// Shared parts: every 956/962 uses CS02p3 + PA55
eq(carsUsingPart(cars, 'CS02P3').length, 7, 'CS02p3 on 7 Porsches')
eq(group('CA03', 'wheelInserts'), ['PA55'], '962C LH inserts')

// CA49 split by livery
eq(carsForSku(cars, 'CA49A').map((c) => c.carCode), ['CA49a-b'], 'CA49a')
eq(carsForSku(cars, 'CA49F').map((c) => c.carCode), ['CA49d'], 'CA49f → d and later')
eq(carsForSku(cars, 'CA49C-EDD').length, 2, 'CA49c is in neither range → both rows')

// CA04/05 shares one row
eq(models(carsForSku(cars, 'CA05B')), ['Nissan R390 GT1'], 'CA05 → R390')

// Reverse lookup
eq(carsUsingPart(cars, 'pa44').map((f) => f.car.model), ['Mazda 787B'], 'PA44 fits 787B')
eq(carsUsingPart(cars, 'CH81B').map((f) => f.group)[0], 'cockpitPlastic', 'CH81b is a plastic cockpit')
eq(carsUsingPart(cars, 'NOPE1'), [], 'unknown part')

// ── slot.it diagram pages (src/lib/slotit-diagrams-parse.ts) ──
const { labelFromFilename, tokensFromLabel, resolveCodes, carCodeFrom, parseSlotItCarPage } =
  await import('../src/lib/slotit-diagrams-parse.ts')

// Popup filenames seen on slot.it (Dec 2026)
eq(labelFromFilename('https://www.slot.it/wp-content/uploads/2019/04/PA44_chassis.jpg'), 'PA44', 'plain')
eq(labelFromFilename('.../W16508215a-PT1167C1_chassis-263x300.jpg'), 'W16508215a-PT1167C1', 'resized')
eq(labelFromFilename('.../W17309715a-PT1323C1_chassis-1.jpg'), 'W17309715a-PT1323C1', 'duplicate upload')
eq(labelFromFilename('.../ch85d-sp19-sp45_chassis-e1699007448679.jpeg'), 'ch85d-sp19-sp45', 'WP edit suffix')
eq(labelFromFilename('.../CH67-CN06-chassis.jpg'), 'CH67-CN06', 'hyphen chassis')
eq(labelFromFilename('.../W15808215A-PT1228C1_ok.jpg'), 'W15808215A-PT1228C1', '_ok')
eq(labelFromFilename('.../CH110-1.jpg'), 'CH110', 'CH110-1')

// Code joins — suffixes stay on their code even when we do not stock it
const none = new Set()
eq(resolveCodes(tokensFromLabel('PA01-51-GI28-bz'), none), ['PA01-51', 'GI28-BZ'], 'axle + bronze crown')
eq(resolveCodes(tokensFromLabel('PA40-CH85-SP19-SP45'), none), ['PA40', 'CH85', 'SP19', 'SP45'], 'four codes')
eq(resolveCodes(tokensFromLabel('CS03t-60d'), none), ['CS03T-60D'], 'chassis hardness')
eq(resolveCodes(tokensFromLabel('PA01-48-W15808205P-PT1228C1'), none), ['PA01-48', 'W15808205P', 'PT1228C1'], 'axle + wheel + tyre')
eq(resolveCodes(tokensFromLabel('MX16-PI09'), new Set(['MX16', 'PI09'])), ['MX16', 'PI09'], 'known SKUs')
eq(resolveCodes(tokensFromLabel('GA1524-PL'), new Set(['GA1524-PL'])), ['GA1524-PL'], 'known hyphen SKU')
eq(resolveCodes(tokensFromLabel('CS28b'), new Set(['CS28B1'])), ['CS28B1'], 'body kit -> SCS revision')
eq(resolveCodes(tokensFromLabel('CS28b'), new Set(['CS28B', 'CS28B1'])), ['CS28B'], 'body kit we carry stays')
eq(resolveCodes(tokensFromLabel('CS28b'), none), ['CS28B'], 'body kit unknown stays')
eq(resolveCodes(tokensFromLabel('CS02P2'), new Set(['CS02P/2'])), ['CS02P/2'], 'pin without slash -> catalogue code')
eq(resolveCodes(tokensFromLabel('MX16M-PI09'), new Set(['MX16-M', 'PI09'])), ['MX16-M', 'PI09'], 'MX16M -> MX16-M')
eq(resolveCodes(tokensFromLabel('PA01-48'), new Set(['PA01-48', 'PA0148'])), ['PA01-48'], 'exact match wins')

eq(carCodeFrom('Mazda 787B 1991 - Test Car CA15d'), 'CA15D', 'car code from text')
eq(carCodeFrom('CA34c_PORSCHE-962-CK6-Le-Mans-1989_body.jpg'), 'CA34C', 'car code from filename')

// A minimal page in slot.it's markup: one diagram rendered twice (tabs + accordion)
const pinHtml = (top, left, file) =>
  `<div class='ult-hotspot-item ult-pulse ' style='top:calc(${top}% - 15px);left: calc(${left}% - 15px);'><span class='hotspot-tooltip-content'>&lt;img src=&#039;https://www.slot.it/wp-content/uploads/2019/04/${file}&#039; /&gt;</span></div>`
const diagramHtml = `<div class='ult_hotspot_container x'><img class='ult_hotspot_image' src=https://www.slot.it/wp-content/uploads/2022/11/CA15d-Mazda-787B-CHASSIS.jpg alt='null'/>${pinHtml(78.2, 37.92, 'PA44_chassis.jpg')}<div class='ult-hotspot-item ' style='top:calc(10% - 15px);left: calc(20% - 15px);'><span class='hotspot-tooltip-content'>CS15t</span></div></div>`
const page = parseSlotItCarPage(`<p>Mazda 787B 1991 - Test Car CA15d</p>${diagramHtml}${diagramHtml}`, 'Mazda 787B<br/>1991', 'https://www.slot.it/ca15d/')
eq(page.code, 'CA15D', 'page code')
eq([page.model, page.subtitle], ['Mazda 787B', '1991'], 'title split')
eq(page.diagrams.length, 1, 'duplicate tab render dropped')
eq(page.diagrams[0].kind, 'chassis', 'kind from filename')
eq(page.diagrams[0].pins.map((p) => [p.top, p.left, p.label]), [[78.2, 37.92, 'PA44'], [10, 20, 'CS15t']], 'pins incl. text-only and non-pulse')
eq(parseSlotItCarPage('<p>no diagrams</p>', 'x', 'u'), null, 'page without diagrams')

// SI = Slotcar Supply's prefix for Slot.it (user, 7 Dec 2026)
eq(dropSiPrefix('SICA60B-EDD'), 'CA60B', 'SI car + -EDD')
eq(dropSiPrefix('SICA14F-EDD'), 'CA14F', 'SI car + -EDD (2)')
eq(dropSiPrefix('SIPT1209'), 'PT1209', 'SI part')
eq(dropSiPrefix('sich74'), 'CH74', 'lower case')
eq(dropSiPrefix('CA60B'), 'CA60B', 'already plain')
eq(dropSiPrefix('NSR-3041'), 'NSR-3041', 'other brand untouched')
eq(dropSiPrefix('SIGMA12'), 'SIGMA12', 'SI word that is not a Slot.it family')
eq(plainSlotItSku('SI'), null, 'bare SI')

console.log(`slotit-parts: ${n} checks passed`)
