// Spec for src/lib/line-sku.ts — run by `npm test`. Node 22.6+ strips the TS types.
// Never edit an expectation to match the code: these are the SKUs that broke R66INV174.
import assert from 'node:assert/strict'
import {
  normalizeSku, skuKey, splitLineDescription, skuFromLineDescription, lineSku, sameSku,
} from '../src/lib/line-sku.ts'

let n = 0
const eq = (actual, expected, label) => { assert.equal(actual, expected, label); n++ }

// Hyphens inside SKUs survive — R66INV174 (Nov 2026)
eq(skuFromLineDescription('KHMG261-CH – Kaido House + MINIGT Volkswagen T1 GReddy Pickup V1'), 'KHMG261-CH', 'hyphen SKU')
eq(skuFromLineDescription('KS-099-790 – GCD 1:64 UD · ( RHD) KS-099-790'), 'KS-099-790', 'double-hyphen SKU')
eq(skuFromLineDescription('LCD18026-MG – LCD 1:18 Lamborghini Revuelto, matte grey'), 'LCD18026-MG', 'title with hyphen-free dash')
eq(skuFromLineDescription('SC-5068 – Scalextric car - red'), 'SC-5068', 'spaced hyphen later in title ignored')
eq(skuFromLineDescription('KHMG261-CH–Kaido House'), 'KHMG261-CH', 'em-dash without spaces')
eq(skuFromLineDescription('KHMG261-CH — Kaido House'), 'KHMG261-CH', 'em-dash (—)')
eq(skuFromLineDescription('Services - Tyre Truing'), 'Services', 'spaced hyphen separator')

// Quotes from Google Sheets / Excel are never part of a SKU
eq(normalizeSku('"KHMG261-CH"'), 'KHMG261-CH', 'straight quotes')
eq(normalizeSku('“KHMG261-CH”'), 'KHMG261-CH', 'smart double quotes')
eq(normalizeSku("'KHMG261-CH'"), 'KHMG261-CH', 'single quotes')
eq(normalizeSku('‘KHMG261-CH’'), 'KHMG261-CH', 'smart single quotes')
eq(normalizeSku('  KHMG261-CH '), 'KHMG261-CH', 'nbsp + spaces')
eq(normalizeSku('KHMG​261-CH﻿'), 'KHMG261-CH', 'zero-width characters')
eq(skuFromLineDescription('"KHMG261-CH" – Kaido House'), 'KHMG261-CH', 'quoted SKU in description')
eq(skuKey('"khmg261-ch"'), 'KHMG261-CH', 'key upper-cases')

// Split returns title and separator flag
const s = splitLineDescription('KS-073-743 – GCD 1:64 · (RHD ) KS-073-743')
eq(s.sku, 'KS-073-743', 'split sku'); eq(s.title, 'GCD 1:64 · (RHD ) KS-073-743', 'split title'); eq(s.hasSeparator, true, 'split flag')
eq(splitLineDescription('Free-text line').hasSeparator, false, 'no separator')
eq(splitLineDescription('Free-text line').sku, 'Free-text line', 'no separator → whole text')

// Line's own sku field wins
eq(lineSku({ sku: 'KHMG261-CH', description: 'anything – else' }), 'KHMG261-CH', 'sku field wins')
eq(lineSku({ sku: '', description: 'KHMG285-CH – Silverado' }), 'KHMG285-CH', 'empty sku field → description')
eq(lineSku({ description: 'KHMG245-CH – Radvan' }), 'KHMG245-CH', 'no sku field → description')
eq(lineSku(null), '', 'null line')

// Matching
eq(sameSku('"khmg261-ch"', 'KHMG261-CH'), true, 'match ignores quotes + case')
eq(sameSku('KHMG261', 'KHMG261-CH'), false, 'truncated SKU does not match')
eq(sameSku('', ''), false, 'empty never matches')

console.log(`line-sku: ${n} checks passed`)
