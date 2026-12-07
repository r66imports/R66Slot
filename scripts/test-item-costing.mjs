// Spec for itemAccount (src/lib/preorder-pricing.ts) — run by `npm test`.
// The rule is the user's (7 Dec 2026), never edit an expectation to match the code:
//   Livery Cars + White Kits → JDM (no VAT), always.
//   Anything retailing over R1 000 → JDM.  Everything else → R66 Imports (15% VAT).
//   The R1 000 test is on the VAT-inclusive R66 price.
import assert from 'node:assert/strict'
import { itemAccount, isNoVatCategory, calcEstRetailZAR } from '../src/lib/preorder-pricing.ts'

let n = 0
const eq = (a, b, label) => { assert.deepEqual(a, b, label); n++ }

// Live accounts, 7 Dec 2026 — identical but for VAT.
const ACCOUNTS = [
  { id: 'JDM', name: 'JDM Garage PTY LTD', vatPct: 0, markupPct: 30, customsPct: 20, handlingPct: 0, shippingPct: 25, landedMultiplier: 1 },
  { id: 'R66', name: 'Route 66 Imports PTY LTD', vatPct: 15, markupPct: 30, customsPct: 20, handlingPct: 0, shippingPct: 25, landedMultiplier: 1 },
]
const USD = 17.4216
const pick = (w, cats, sup = 'Slotcars Supply') => itemAccount(ACCOUNTS, w, USD, cats, sup).id

// Categories
eq(isNoVatCategory('Livery Cars'), true, 'Livery Cars')
eq(isNoVatCategory(['Tyres', 'White Kit']), true, 'White Kit singular, in a list')
eq(isNoVatCategory('Body Kits'), false, 'a body kit is not a car')
eq(isNoVatCategory(undefined), false, 'no category')

// Cars are JDM whatever the price
eq(pick(56.99, 'Livery Cars'), 'JDM', 'livery car')
eq(pick(1.0, 'White Kits'), 'JDM', 'cheap white kit still JDM')

// Spares: R66 up to R1 000 incl. VAT, JDM above
eq(pick(11.99, 'Body Parts'), 'R66', 'KK01B-size spare stays R66')
eq(pick(11.99, undefined), 'R66', 'no category, small → R66')
eq(pick(30, 'Motors'), 'JDM', '$30 motor is over R1 000 with VAT → JDM')

// The boundary is the VAT-inclusive R66 price
const r66 = ACCOUNTS[1]
const atLimit = 1000 / calcEstRetailZAR(1, USD, r66)   // wholesale whose R66 price is exactly R1 000
eq(pick(atLimit * 0.999, 'Gears'), 'R66', 'just under R1 000 incl. VAT → R66')
eq(pick(atLimit * 1.001, 'Gears'), 'JDM', 'just over R1 000 incl. VAT → JDM')

// No R66 account on file → JDM, never a crash
eq(itemAccount([ACCOUNTS[0]], 5, USD, 'Tyres').id, 'JDM', 'missing R66 falls back to JDM')

console.log(`item-costing: ${n} checks passed`)
