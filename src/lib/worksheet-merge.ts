/**
 * Re-importing an updated supplier invoice onto a Worksheet that already has work on it.
 *
 * "Keep my work" mode: every line already on the sheet stays exactly as the user left it
 * (retail, overrides, category, sentToInventory, qty, price). Only SKUs the sheet does not
 * have yet are appended. Lines whose qty/price differ on the new invoice are reported, not
 * changed — the user decides. Lines on the sheet but missing from the new invoice are kept.
 *
 * See the `/worksheet-reimport` skill.
 */

export interface IncomingLine {
  id: string
  sku: string
  description: string
  qty: number
  wholesalePrice: number
}

export interface ChangedLine {
  sku: string
  sheetQty: number
  invoiceQty: number
  sheetPrice: number
  invoicePrice: number
}

export interface MergePlan {
  added: IncomingLine[]
  unchanged: number
  changed: ChangedLine[]
  /** SKUs on the sheet that the new invoice no longer lists — kept as they are. */
  notOnInvoice: string[]
}

const key = (s: unknown) => String(s ?? '').trim().toUpperCase()

/** A sheet line answers to its SKU and to the reference it was searched by (SKU pick can rename it). */
function lineKeys(line: any): string[] {
  return [key(line?.sku), key(line?.skuSearch)].filter(Boolean)
}

export function planWorksheetMerge(sheetItems: any[], incoming: IncomingLine[]): MergePlan {
  const byKey = new Map<string, any>()
  for (const line of sheetItems ?? []) for (const k of lineKeys(line)) if (!byKey.has(k)) byKey.set(k, line)

  const added: IncomingLine[] = []
  const changed: ChangedLine[] = []
  const matchedLines = new Set<any>()
  const addedKeys = new Set<string>()
  let unchanged = 0

  for (const it of incoming) {
    const k = key(it.sku)
    if (!k) continue
    const line = byKey.get(k)
    if (!line) {
      // The same SKU twice on one invoice is one new line, not two.
      if (addedKeys.has(k)) continue
      addedKeys.add(k)
      added.push(it)
      continue
    }
    matchedLines.add(line)
    const sheetQty = Number(line.qty) || 0
    const sheetPrice = Number(line.wholesalePrice) || 0
    if (sheetQty !== it.qty || Math.abs(sheetPrice - it.wholesalePrice) > 0.0001) {
      changed.push({ sku: line.sku || it.sku, sheetQty, invoiceQty: it.qty, sheetPrice, invoicePrice: it.wholesalePrice })
    } else {
      unchanged++
    }
  }

  const notOnInvoice = (sheetItems ?? [])
    .filter(l => !matchedLines.has(l) && key(l?.sku))
    .map(l => String(l.sku))

  return { added, unchanged, changed, notOnInvoice }
}

/** The existing sheet untouched, with the new lines appended as blank worksheet rows. */
export function applyWorksheetMerge(existingSheet: any, plan: MergePlan, invoiceNumber?: string) {
  const items: any[] = Array.isArray(existingSheet?.items) ? existingSheet.items : []
  const usedIds = new Set(items.map(l => l?.id))
  const appended = plan.added.map((it, i) => {
    let id = it.id
    if (!id || usedIds.has(id)) id = `imp_${Date.now()}_m${i}_${Math.random().toString(36).slice(2, 6)}`
    usedIds.add(id)
    return {
      id, sku: it.sku, skuSearch: it.sku, description: it.description,
      unit: '', category: '', inStock: 0, retailPrice: 0, preOrderPrice: 0,
      qty: it.qty, wholesalePrice: it.wholesalePrice, retailOverride: '', sentToInventory: false,
    }
  })
  return {
    ...existingSheet,
    invoiceNumber: existingSheet?.invoiceNumber || invoiceNumber || '',
    items: [...items, ...appended],
  }
}
