import { blobRead } from '@/lib/blob-storage'

/**
 * Supplier MOQs for the Stock Purchase Analyser.
 *
 * The amount is BOTH the minimum and the ceiling of an order (user, 28 Nov
 * 2026): a Sideways order is built up to €1 000 and may not go over it.
 *   value — wholesale cost, converted into `currency`
 *   units — total qty (e.g. Revo Slot: 24 livery cars)
 */
export type MoqRule = {
  supplierId: string
  supplierName: string
  basis: 'value' | 'units'
  amount: number
  currency: string
  /** What a unit is, for the units basis — e.g. "livery cars". */
  unitLabel?: string
}

export const MOQ_KEY = 'data/supplier-moq.json'

export const DEFAULT_MOQS: MoqRule[] = [
  { supplierId: 'sc-1', supplierName: 'NSR', basis: 'value', amount: 500, currency: 'EUR' },
  { supplierId: 'sc-1789771657724', supplierName: 'Revo Spares/BRM', basis: 'value', amount: 500, currency: 'EUR' },
  { supplierId: 'sc-4', supplierName: 'Sideways', basis: 'value', amount: 1000, currency: 'EUR' },
  { supplierId: 'sc-2', supplierName: 'Revo Slot', basis: 'units', amount: 24, currency: '', unitLabel: 'livery cars' },
]

export async function readMoqs(): Promise<MoqRule[]> {
  const saved = await blobRead<MoqRule[] | null>(MOQ_KEY, null)
  return Array.isArray(saved) ? saved : DEFAULT_MOQS
}

export function moqFor(moqs: MoqRule[], supplierId: string, supplierName: string): MoqRule | null {
  return (
    moqs.find((m) => supplierId && m.supplierId === supplierId) ||
    moqs.find((m) => m.supplierName.toLowerCase() === (supplierName || '').toLowerCase()) ||
    null
  )
}
