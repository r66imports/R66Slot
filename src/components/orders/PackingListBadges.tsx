import { PACKING_TAG_PILL, type ShippingProgress } from '@/lib/shipping-progress'

/**
 * Packing List state of an invoice, shown on admin Orders and the client Back Office.
 * Sent to the Packing List → "🚚 Sent to Packing List". Once a Status and/or
 * Instruction is entered on the Packing List, each shows as its own pill, in the
 * same label + colour as the Packing List dropdown.
 */
export default function PackingListBadges({ shipping, className = '' }: { shipping?: ShippingProgress; className?: string }) {
  if (!shipping) return null
  const { packingStatus: st, packingInstruction: ins } = shipping
  const base = 'inline-block text-xs px-2 py-0.5 rounded-full font-semibold whitespace-nowrap'
  if (!st && !ins) {
    return <span className={`${base} ${PACKING_TAG_PILL.blue} ${className}`} title="Sent to Packing List">🚚 Sent to Packing List</span>
  }
  return (
    <>
      {st && <span className={`${base} ${PACKING_TAG_PILL[st.color] ?? PACKING_TAG_PILL.gray} ${className}`} title="Packing List status">🚚 {st.label}</span>}
      {ins && <span className={`${base} ${PACKING_TAG_PILL[ins.color] ?? PACKING_TAG_PILL.gray} ${className}`} title="Packing List instruction">{st ? '' : '🚚 '}{ins.label}</span>}
    </>
  )
}
