'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'

/**
 * Slot.it fitment section (src/lib/slotit-fitment.ts via /api/slotit-fitment).
 *  - On a car: every part for its car type, grouped (made for it, fitted to it,
 *    fits, tuning options, same-size wheels, other tyre compounds) + universal.
 *  - On a part: every Slot.it car type it fits, grouped by Class.
 * Renders nothing for a SKU the fitment does not know.
 */

type How = 'specific' | 'on the car' | 'fits' | 'tuning option' | 'same size' | 'other compound'
interface Item { description: string; imageUrl: string; priceZAR: number; qty: number }
type Answer =
  | { kind: 'car'; type: string; class: string; versions: string[]; groups: { how: How; label: string; skus: string[] }[]; universal: string[]; items: Record<string, Item> }
  | { kind: 'part'; byClass: { class: string; cars: { type: string; how: How; source: string }[] }[]; sources: string[] }
  | { kind: 'all'; source: string }
  | { kind: 'none'; reason: string }
  | { kind: 'unknown' }

const fmtR = (n: number) => 'R' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
const itemHref = (sku: string) => `/slot-it-test/${encodeURIComponent(sku)}`
const carHref = (type: string) => `/slot-it-test?car=${encodeURIComponent(type)}`

function PartTile({ sku, item }: { sku: string; item?: Item }) {
  return (
    <Link href={itemHref(sku)} className="flex gap-2 items-center bg-white border border-gray-200 rounded-lg p-2 hover:border-red-400 hover:shadow-sm">
      <div className="w-12 h-12 flex-shrink-0 flex items-center justify-center bg-gray-50 rounded">
        {item?.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.imageUrl} alt="" loading="lazy" className="max-w-full max-h-full object-contain" />
        ) : (
          <span className="text-gray-300 text-[10px]">No photo</span>
        )}
      </div>
      <div className="min-w-0">
        <div className="text-xs font-mono font-semibold text-red-700">{sku}</div>
        <div className="text-xs text-gray-700 line-clamp-2">{item?.description || ''}</div>
        <div className="text-xs font-semibold text-gray-900">
          {item && item.priceZAR > 0 ? fmtR(item.priceZAR) : 'On request'}
          {item && item.qty > 0 && <span className="ml-1 text-green-700 font-medium">· {item.qty} in stock</span>}
        </div>
      </div>
    </Link>
  )
}

export default function SlotItFitment({ sku }: { sku: string }) {
  const [data, setData] = useState<Answer | null>(null)

  useEffect(() => {
    let live = true
    fetch(`/api/slotit-fitment?sku=${encodeURIComponent(sku)}`)
      .then((r) => r.json())
      .then((d) => { if (live) setData(d) })
      .catch(() => {})
    return () => { live = false }
  }, [sku])

  if (!data || data.kind === 'unknown') return null

  return (
    <section className="mt-12 border-t border-gray-200 pt-8">
      {data.kind === 'car' && (
        <>
          <h2 className="text-xl font-bold text-gray-900">Parts for the {data.type}</h2>
          <p className="text-sm text-gray-500 mb-4">
            Class: <span className="font-semibold text-gray-700">{data.class}</span> · From the Slot.it Spare Parts catalogue and slot.it parts diagrams
          </p>
          {data.groups.map((g) => (
            <details key={g.how} open={g.how === 'specific' || g.how === 'on the car'} className="mb-3 bg-gray-50 rounded-lg border border-gray-200">
              <summary className="cursor-pointer px-4 py-2.5 font-semibold text-gray-800">
                {g.label} <span className="text-gray-400 font-normal">({g.skus.length})</span>
              </summary>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 p-3 pt-0">
                {g.skus.map((s) => <PartTile key={s} sku={s} item={data.items[s]} />)}
              </div>
            </details>
          ))}
          {data.universal.length > 0 && (
            <details className="mb-3 bg-gray-50 rounded-lg border border-gray-200">
              <summary className="cursor-pointer px-4 py-2.5 font-semibold text-gray-800">
                Fits every Slot.it car — screws, braid, magnets, tools… <span className="text-gray-400 font-normal">({data.universal.length})</span>
              </summary>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 p-3 pt-0">
                {data.universal.map((s) => <PartTile key={s} sku={s} item={data.items[s]} />)}
              </div>
            </details>
          )}
        </>
      )}

      {data.kind === 'part' && (
        <>
          <h2 className="text-xl font-bold text-gray-900">Fits these Slot.it cars</h2>
          <p className="text-sm text-gray-500 mb-4">Pick your car to see every part that fits it.</p>
          <div className="space-y-4">
            {data.byClass.map((g) => (
              <div key={g.class}>
                <h3 className="text-xs font-bold uppercase tracking-widest text-red-700 mb-2">{g.class}</h3>
                <div className="flex flex-wrap gap-2">
                  {g.cars.map((c) => (
                    <Link
                      key={c.type}
                      href={carHref(c.type)}
                      title={c.source}
                      className={`text-sm rounded-full px-3 py-1.5 border hover:border-red-500 ${
                        c.how === 'tuning option' ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-white border-gray-300 text-gray-800'
                      }`}
                    >
                      {c.type}
                      {c.how === 'tuning option' && <span className="ml-1 text-xs opacity-70">(upgrade)</span>}
                    </Link>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-400 mt-4">Source: {data.sources.join(' · ')}</p>
        </>
      )}

      {data.kind === 'all' && (
        <>
          <h2 className="text-xl font-bold text-gray-900">Fits every Slot.it car</h2>
          <p className="text-xs text-gray-400 mt-1">Source: {data.source}</p>
        </>
      )}

      {data.kind === 'none' && (
        <>
          <h2 className="text-lg font-bold text-gray-900">Not a car part</h2>
          <p className="text-sm text-gray-500 mt-1">{data.reason}</p>
        </>
      )}
    </section>
  )
}
