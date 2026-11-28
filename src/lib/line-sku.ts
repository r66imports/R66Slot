// SKU reading for order lines and products — the ONE place this is done.
//
// Order lines save as "SKU – Title". Every screen that needs the SKU back used to split the
// description its own way, and one copy split on ANY hyphen: "KHMG261-CH – Kaido House…"
// read as "KHMG261", matched no product, and R66INV174 showed "no cost" on every line
// (Nov 2026). Rules enforced here:
//   1. Split only on the en/em dash separator (or a hyphen with spaces both sides) —
//      never a bare hyphen, which is part of SKUs like KHMG261-CH and KS-099-790.
//   2. Strip quote marks, backticks and invisible characters. Google Sheets / Excel paste
//      codes as "KHMG261-CH" or with smart quotes; a SKU never contains them.
//   3. A line that carries its own `sku` field (set when the product is picked) uses it.
//
// Pure — no imports — so it is safe in client components and server routes alike.
// Tested by scripts/test-line-sku.mjs (part of `npm test`).

const QUOTES = /["'`‘’‚‛“”„‟′″]/g
const INVISIBLE = /[​-‍⁠﻿]/g
const SEPARATOR = /\s*[–—]\s*|\s+-\s+/

/** Clean a raw SKU: no quotes, no invisible characters, single spaces, trimmed. Case kept. */
export function normalizeSku(raw: unknown): string {
  return String(raw ?? '')
    .replace(QUOTES, '')
    .replace(INVISIBLE, '')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Comparison key for a SKU — normalised and upper-cased. */
export function skuKey(raw: unknown): string {
  return normalizeSku(raw).toUpperCase()
}

/** Split "SKU – Title". `hasSeparator` is false when the description has no SKU prefix. */
export function splitLineDescription(desc: unknown): { sku: string; title: string; hasSeparator: boolean } {
  const s = String(desc ?? '')
  const m = SEPARATOR.exec(s)
  if (!m) return { sku: normalizeSku(s), title: s.trim(), hasSeparator: false }
  return {
    sku: normalizeSku(s.slice(0, m.index)),
    title: s.slice(m.index + m[0].length).trim(),
    hasSeparator: true,
  }
}

/** SKU from a line description; the whole description when there is no separator. */
export function skuFromLineDescription(desc: unknown): string {
  return splitLineDescription(desc).sku
}

/** SKU of an order line — its own `sku` field first, else read from the description. */
export function lineSku(li: { sku?: unknown; description?: unknown } | null | undefined): string {
  if (!li) return ''
  return normalizeSku(li.sku) || skuFromLineDescription(li.description)
}

/** Same product code? Ignores case, quotes and stray spaces. */
export function sameSku(a: unknown, b: unknown): boolean {
  const ka = skuKey(a)
  return ka !== '' && ka === skuKey(b)
}
