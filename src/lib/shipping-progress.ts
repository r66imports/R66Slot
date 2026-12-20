/**
 * Client-facing shipping stage of an invoice, read from the admin Packing List
 * (data/shipment-log.json, matched on invoice number). The Packing List's
 * Instructions + Status dropdowns are admin-editable, so values are resolved to
 * their labels through data/shipment-options.json before being mapped.
 *
 * Priority: Shipped > Ready to Ship > Ships With Next Shipment > On Hold > Packed > Being Packed > In Packing Queue.
 * Internal instructions ("Pack/Hold", "Pack Don't Seal") show the client "On Hold";
 * waybill / combined-shipment instructions show "Ready to Ship"; "Checking" shows "Being Packed".
 */

export type ShippingStage = 'shipped' | 'ready' | 'next' | 'hold' | 'packed' | 'packing' | 'queued'

export interface ShippingProgress {
  stage: ShippingStage
  label: string
  courier?: string
  trackingNumber?: string
  updatedAt?: string
  /** Packing List Status / Instructions exactly as entered (dropdown label + colour). Shown on Orders + client Back Office. */
  packingStatus?: PackingTag
  packingInstruction?: PackingTag
}

export interface PackingTag { label: string; color: string }

interface Opt { value: string; label: string; color?: string }
interface ShipmentOptionsLite { statuses?: Opt[]; instructions?: Opt[]; couriers?: Opt[] }

const LABELS: Record<ShippingStage, string> = {
  shipped: 'Shipped',
  ready: 'Ready to Ship',
  next: 'Ships With Next Shipment',
  hold: 'On Hold',
  packed: 'Packed',
  packing: 'Being Packed',
  queued: 'In Packing Queue',
}

function labelOf(list: Opt[] | undefined, value: string): string {
  const v = (value || '').trim()
  if (!v) return ''
  const hit = (list || []).find((o) => o.value === v)
  return (hit?.label || v).trim().toLowerCase()
}

function tagOf(list: Opt[] | undefined, value: string): PackingTag | undefined {
  const v = (value || '').trim()
  if (!v) return undefined
  const hit = (list || []).find((o) => o.value === v)
  return { label: (hit?.label || v).trim(), color: hit?.color || 'gray' }
}

export function shippingProgressFor(row: any, options: ShipmentOptionsLite): ShippingProgress {
  const instr = labelOf(options.instructions, row.instruction)
  const status = labelOf(options.statuses, row.status)

  let stage: ShippingStage
  if (instr === 'shipped' || status === 'sent' || status === 'shipped') stage = 'shipped'
  else if (instr.includes('ready') || instr.includes('waybill')) stage = 'ready'
  else if (instr.includes('next shipment')) stage = 'next'
  else if (instr.includes('hold') || instr.includes('seal')) stage = 'hold'
  else if (instr.includes('checking')) stage = 'packing'
  else if (status === 'packed' || status === 'not sealed') stage = 'packed'
  else if (status === 'printed' || status.includes('combine') || status.startsWith('adding')) stage = 'packing'
  else stage = 'queued'

  const courierValue = (row.sendVia || '').trim()
  const courierHit = (options.couriers || []).find((o) => o.value === courierValue)
  const out: ShippingProgress = { stage, label: LABELS[stage], updatedAt: row.updatedAt || row.createdAt || '' }
  const ps = tagOf(options.statuses, row.status)
  const pi = tagOf(options.instructions, row.instruction)
  if (ps) out.packingStatus = ps
  if (pi) out.packingInstruction = pi
  // Courier (Send Via) + tracking go to the client Back Office whenever filled in, at any stage.
  if (courierValue) out.courier = courierHit?.label || courierValue
  if ((row.trackingNumber || '').trim()) out.trackingNumber = row.trackingNumber.trim()
  return out
}

/** invoiceNumber → progress, newest Packing List row wins when an invoice appears twice. */
export function shippingProgressMap(rows: any[], options: ShipmentOptionsLite): Map<string, ShippingProgress> {
  const latest = new Map<string, any>()
  for (const r of rows || []) {
    const key = (r.invoiceNumber || '').trim()
    if (!key) continue
    const prev = latest.get(key)
    if (!prev || (r.updatedAt || r.createdAt || '') > (prev.updatedAt || prev.createdAt || '')) latest.set(key, r)
  }
  const out = new Map<string, ShippingProgress>()
  latest.forEach((r, k) => out.set(k, shippingProgressFor(r, options)))
  return out
}

export const SHIPPING_STAGE_COLOR: Record<ShippingStage, string> = {
  shipped: 'bg-slate-800 text-white',
  ready: 'bg-green-100 text-green-700',
  next: 'bg-purple-100 text-purple-700',
  hold: 'bg-amber-100 text-amber-700',
  packed: 'bg-emerald-100 text-emerald-700',
  packing: 'bg-blue-100 text-blue-700',
  queued: 'bg-gray-100 text-gray-600',
}

/** Invoice flagged sentToPackingList but with no Packing List row yet. */
export const SENT_TO_PACKING_LIST: ShippingProgress = { stage: 'queued', label: 'Sent to Packing List' }

/** Same pill colours as the Packing List page dropdowns (admin/shipments). */
export const PACKING_TAG_PILL: Record<string, string> = {
  yellow: 'bg-yellow-100 text-yellow-800 border border-yellow-300',
  green:  'bg-green-100 text-green-800 border border-green-200',
  red:    'bg-red-100 text-red-800 border border-red-200',
  blue:   'bg-blue-100 text-blue-800 border border-blue-200',
  orange: 'bg-orange-100 text-orange-800 border border-orange-200',
  indigo: 'bg-indigo-100 text-indigo-800 border border-indigo-200',
  teal:   'bg-teal-100 text-teal-800 border border-teal-200',
  pink:   'bg-pink-100 text-pink-800 border border-pink-200',
  dark:   'bg-gray-800 text-white border border-gray-700',
  gray:   'bg-gray-100 text-gray-600 border border-gray-200',
}
