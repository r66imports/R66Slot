// Spec for src/lib/slotit-parts-match.ts against the real catalogue map — run by `npm test`.
// Expectations are read off the Slot.it Spare Parts catalogue (pp 54-58, 66-69); never
// edit one to match the code.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

console.log(`slotit-parts: ${n} checks passed`)
