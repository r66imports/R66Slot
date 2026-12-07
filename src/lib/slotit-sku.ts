/**
 * "SI" is Slotcar Supply's prefix for Slot.it (user, 7 Dec 2026): their SICA60B-EDD
 * is Slot.it's CA60B, SIPT1209 is PT1209. We always store the plain Slot.it code.
 *
 * Only an SI code whose remainder is a Slot.it product family is changed, so another
 * brand's SKU that happens to start with "SI" is left alone. The "-EDD" suffix
 * Slotcar Supply adds to its SI car codes goes with the prefix.
 *
 * Used by the Slotcar Supply invoice import and /api/admin/migrate/si-sku-fix.
 */
const SLOTIT_FAMILY = /^(CA|CH|CS|PA|PI|PS|PT|GS|GA|GI|GO|GM|W|SP|KK|MN|MX|TL|SCP|CN)\d/

/** SICA60B-EDD → CA60B; SIPT1209 → PT1209; null when the SKU is not an SI Slot.it code. */
export function plainSlotItSku(sku: string): string | null {
  const s = String(sku || '').trim().toUpperCase()
  const m = s.match(/^SI([A-Z]{1,3}\d[A-Z0-9]*)(?:-EDD)?$/)
  if (!m || !SLOTIT_FAMILY.test(m[1])) return null
  return m[1]
}

/** The SKU to store: the plain Slot.it code for an SI code, otherwise unchanged. */
export function dropSiPrefix(sku: string): string {
  return plainSlotItSku(sku) ?? sku
}
