// NSR SKU format — every NSR SKU in Inventory is "NSR-<code>": NSR-3041, NSR-3043F, NSR-1446.
//
// Suppliers print NSR codes three ways: bare on NSR's own invoices and stock sheet ("3041",
// "3043F"), run together on reseller invoices ("NSR3041" on Slot Car Supply), or with a space
// ("NSR 3041"). Any of those reaching Inventory as-is becomes a second product for a part we
// already stock — NSR3041 was created on 27 Nov 2026 by a Slot Car Supply import with the 5
// motors that belonged on NSR-3041, which then could not be invoiced. Every import path and
// the server save points run SKUs through here so one part only ever has one SKU.

/** A code known to be NSR (NSR supplier, NSR invoice) → "NSR-<code>". Bare or prefixed in. */
export function nsrSku(code: string): string {
  const bare = (code || '').trim().toUpperCase().replace(/^NSR[\s\-_]*/, '')
  return bare ? `NSR-${bare}` : ''
}

/**
 * Any SKU from any supplier: if it is an NSR code written without the hyphen ("NSR3041",
 * "nsr 3041", "NSR_3041", "nsr-3041") it becomes "NSR-3041". Anything else — including a
 * multi-word title someone typed into the SKU box — is returned trimmed and untouched.
 * Only the prefix is fixed; the code after it keeps its case, so the open NSR-3043f /
 * NSR-3043F duplicate (awaiting a shelf count) is never silently merged by a save.
 */
export function normalizeNsrSku(sku: string | null | undefined): string {
  const s = String(sku ?? '').trim()
  // The code must carry a digit (every NSR part number does), so a word that merely starts
  // with "NSR" is left alone.
  const m = /^NSR[\s\-_]*(?=[A-Za-z0-9\-\/.]*\d)([A-Za-z0-9][A-Za-z0-9\-\/.]*)$/i.exec(s)
  if (!m) return s
  return `NSR-${m[1]}`
}
