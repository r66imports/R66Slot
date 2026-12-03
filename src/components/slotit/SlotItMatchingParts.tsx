'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'

/**
 * "Matching parts" for a Slot.it product, from the Slot.it Spare Parts
 * catalogue map (src/lib/slotit-car-parts.json via /api/slotit-parts).
 *  - On a car: its chassis, spare parts, body kit, cockpits, wheel inserts…
 *  - On a part: the cars it fits, linking to the ones we sell.
 * Renders nothing for a product the catalogue does not cover.
 *
 * mode="store" links to the storefront product page and offers Supplier Pre
 * Orders for parts we do not stock; mode="admin" links to Product Edit and shows
 * status, catalogue presence and the estimated retail.
 */

interface PartItem {
  sku: string
  title: string
  productId: string | null
  price: number
  qty: number
  imageUrl: string
  inStock: boolean
  status?: string | null
  inCatalogue?: boolean
  estRetailZAR?: number
}
interface Data {
  kind: 'none' | 'car' | 'part'
  cars: { model: string; carCode: string; note: string; pages: string }[]
  groups: { key: string; label: string; items: PartItem[] }[]
  fits: {
    model: string
    carCode: string
    as: string
    products: { id: string; sku: string; title: string; qty: number; imageUrl: string }[]
  }[]
  diagram?: DiagramData | null
}
interface DiagramData {
  code: string
  model: string
  subtitle: string
  sourceUrl: string
  albumPdf: string
  /** slot.it has no page for this exact livery — another livery of the car is shown. */
  otherLivery: boolean
  diagrams: {
    kind: 'body' | 'chassis' | 'other'
    image: string
    pins: { top: number; left: number; image: string; label: string; skus: string[] }[]
  }[]
}

const rand = (n: number) => `R${(Number(n) || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`

export default function SlotItMatchingParts({
  sku,
  brand,
  mode,
}: {
  sku: string
  brand: string
  mode: 'store' | 'admin'
}) {
  const [data, setData] = useState<Data | null>(null)
  // Storefront: nothing is fetched until the visitor scrolls near the section,
  // so a visitor who never scrolls costs no lookup. Admin loads straight away.
  const [near, setNear] = useState(mode === 'admin')
  const sentinel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (near) return
    const el = sentinel.current
    if (!el || typeof IntersectionObserver === 'undefined') { setNear(true); return }
    const io = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) { setNear(true); io.disconnect() } },
      { rootMargin: '600px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [near])

  useEffect(() => {
    if (!sku) { setData(null); return }
    if (!near) return
    let cancelled = false
    const qs = new URLSearchParams({ sku, brand: brand || '' })
    fetch(`/api/slotit-parts?${qs}`)
      .then((r) => r.json())
      .then((d: Data) => { if (!cancelled) setData(d) })
      .catch(() => { if (!cancelled) setData(null) })
    return () => { cancelled = true }
  }, [sku, brand, near])

  if (!near) return <div ref={sentinel} aria-hidden="true" />
  if (!data || data.kind === 'none') return null
  const admin = mode === 'admin'
  const productHref = (id: string) => (admin ? `/admin/products/${id}` : `/product/${id}`)
  // Admin: its own Product Edit card, so a non-Slot.it product shows no empty box.
  const wrap = (title: string, inner: ReactNode) =>
    admin ? (
      <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
        <h3 className="text-sm font-medium text-gray-700 mb-1">{title}</h3>
        {inner}
      </div>
    ) : (
      <section className="mt-12 border-t border-gray-100 pt-8">
        <h2 className="text-xl font-bold text-gray-900 mb-1">{title}</h2>
        {inner}
      </section>
    )

  if (data.kind === 'part') {
    return wrap('Fits these Slot.it cars', (
      <>
        <p className="text-xs text-gray-500 mb-4">From the Slot.it Spare Parts catalogue.</p>
        <ul className="space-y-3">
          {data.fits.map((f) => (
            <li key={f.carCode + f.model} className="rounded-lg border border-gray-200 p-3">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-gray-900">{f.model}</span>
                <span className="font-mono text-xs text-gray-500">{f.carCode}</span>
                <span className="text-xs text-gray-400">· {f.as}</span>
              </div>
              {f.products.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {f.products.map((p) => (
                    <Link key={p.id} href={productHref(p.id)}
                      className="inline-flex items-center gap-2 rounded-md border border-gray-200 px-2 py-1 text-xs hover:border-red-500">
                      <span className="font-mono">{p.sku}</span>
                      <span className={p.qty > 0 ? 'text-green-600' : 'text-gray-400'}>
                        {p.qty > 0 ? `${p.qty} in stock` : 'Sold out'}
                      </span>
                    </Link>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      </>
    ))
  }

  const itemBySku = new Map(data.groups.flatMap((g) => g.items).map((i) => [i.sku, i]))

  return wrap('Slot.it matching parts', (
    <>
      {data.diagram && data.diagram.diagrams.length > 0 && (
        <PartsDiagram d={data.diagram} itemBySku={itemBySku} admin={admin} productHref={productHref} />
      )}
      <p className="text-xs text-gray-500 mb-4">
        {data.cars.length > 0
          ? <>For the {data.cars.map((c) => `${c.model} (${c.carCode})`).join(' / ')} — from the Slot.it Spare Parts catalogue{data.diagram ? ' and slot.it parts diagram' : ''}.</>
          : <>For the {data.diagram?.model} — from the slot.it parts diagram.</>}
        {data.cars.some((c) => c.note) && (
          <span className="block mt-1 text-amber-700">{data.cars.map((c) => c.note).filter(Boolean).join(' · ')}</span>
        )}
      </p>
      {/* The catalogue table's groups (chassis, body kit, cockpit…) usually hold one
          part each, so they share one grid with the group as a label on each card
          instead of a heading per card. The diagram's extra parts keep their own grid. */}
      <div className="space-y-5">
        {(() => {
          const table = data.groups.filter((g) => g.key !== 'diagram')
          const diagramGroups = data.groups.filter((g) => g.key === 'diagram')
          return (
            <>
              {table.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2">From the Slot.it parts catalogue</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {table.flatMap((g) => g.items.map((it) => (
                      <PartCard key={`${g.key}-${it.sku}`} it={it} admin={admin} group={g.label}
                        href={it.productId ? productHref(it.productId) : null} />
                    )))}
                  </div>
                </div>
              )}
              {diagramGroups.map((g) => (
                <div key={g.key}>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2">{g.label}</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {g.items.map((it) => (
                      <PartCard key={it.sku} it={it} admin={admin} href={it.productId ? productHref(it.productId) : null} />
                    ))}
                  </div>
                </div>
              ))}
            </>
          )
        })()}
      </div>
    </>
  ))
}

function PartCard({ it, admin, href, group }: { it: PartItem; admin: boolean; href: string | null; group?: string }) {
  const body = (
    <div className="flex gap-3 items-center rounded-lg border border-gray-200 p-2 h-full hover:border-red-500 transition-colors bg-white">
      <div className="w-12 h-12 flex-shrink-0 rounded bg-gray-50 flex items-center justify-center overflow-hidden">
        {it.imageUrl
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={it.imageUrl} alt="" loading="lazy" decoding="async" className="w-full h-full object-contain" />
          : <span className="text-gray-300 text-lg">⚙</span>}
      </div>
      <div className="min-w-0 flex-1">
        {group && <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 leading-tight">{group}</p>}
        <p className="font-mono text-xs font-semibold text-gray-800">{it.sku}</p>
        {it.title && <p className="text-xs text-gray-600 truncate" title={it.title}>{it.title}</p>}
        <p className="text-xs mt-0.5">
          {it.productId ? (
            <>
              {it.price > 0 && <span className="font-semibold text-gray-900 mr-2">{rand(it.price)}</span>}
              <span className={it.inStock ? 'text-green-600' : 'text-gray-400'}>
                {it.inStock ? `${it.qty} in stock` : 'Sold out'}
              </span>
              {admin && it.status && it.status !== 'active' && (
                <span className="ml-2 text-amber-600">{it.status}</span>
              )}
            </>
          ) : admin ? (
            <span className="text-gray-500">
              Not in Inventory{it.inCatalogue ? ' · in supplier catalogue' : ' · not in catalogue'}
              {it.estRetailZAR ? ` · est. ${rand(it.estRetailZAR)}` : ''}
            </span>
          ) : (
            <span className="text-gray-500">Available to order</span>
          )}
        </p>
      </div>
    </div>
  )
  if (href) return <Link href={href} className="block">{body}</Link>
  if (!admin) return <Link href="/account/supplier-preorders" className="block" title="Request it on Supplier Pre Orders">{body}</Link>
  return body
}

/**
 * slot.it's BODY / CHASSIS parts diagram: their photo (copied to our storage)
 * with numbered pins. Clicking a pin shows that part's photo and every SKU on
 * it, each with our price/stock and a link — or "Available to order".
 * The panel sits under the photo rather than as a tooltip so it never runs off
 * a phone screen.
 */
function PartsDiagram({
  d,
  itemBySku,
  admin,
  productHref,
}: {
  d: DiagramData
  itemBySku: Map<string, PartItem>
  admin: boolean
  productHref: (id: string) => string
}) {
  const [tab, setTab] = useState(0)
  const [pinIdx, setPinIdx] = useState<number | null>(null)
  const diagram = d.diagrams[Math.min(tab, d.diagrams.length - 1)]
  const pin = pinIdx != null ? diagram.pins[pinIdx] : null
  const tabLabel = (k: string) => (k === 'body' ? 'Body' : k === 'chassis' ? 'Chassis' : 'Parts')

  return (
    <div className="mb-6">
      <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
        <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden">
          {d.diagrams.map((g, i) => (
            <button key={i} type="button" onClick={() => { setTab(i); setPinIdx(null) }}
              className={`px-4 py-1.5 text-sm font-semibold transition-colors ${i === tab ? 'bg-red-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
              {tabLabel(g.kind)} parts
            </button>
          ))}
        </div>
        <p className="text-xs text-gray-500">Tap a pin to see the part</p>
      </div>

      <div className="relative w-full rounded-lg border border-gray-200 bg-white overflow-hidden select-none">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={diagram.image} alt={`${d.model} ${tabLabel(diagram.kind).toLowerCase()} parts diagram`} loading="lazy" decoding="async" className="w-full h-auto block" />
        {diagram.pins.map((p, i) => (
          <button key={i} type="button" onClick={() => setPinIdx(i === pinIdx ? null : i)}
            aria-label={`Part ${i + 1}: ${p.skus.join(', ') || p.label}`}
            style={{ top: `${p.top}%`, left: `${p.left}%` }}
            className={`absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full text-xs font-bold flex items-center justify-center shadow-md border-2 border-white transition-transform ${i === pinIdx ? 'bg-gray-900 text-white scale-125 z-10' : 'bg-orange-500 text-white hover:scale-110'}`}>
            {i + 1}
          </button>
        ))}
      </div>

      {pin && (
        <div className="mt-3 rounded-lg border border-orange-300 bg-orange-50/40 p-3 flex gap-3 items-start">
          <div className="w-24 h-24 flex-shrink-0 rounded bg-white border border-gray-200 flex items-center justify-center overflow-hidden">
            {(pin.image || itemBySku.get(pin.skus[0])?.imageUrl)
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={pin.image || itemBySku.get(pin.skus[0])?.imageUrl} alt={pin.label} decoding="async" className="w-full h-full object-contain" />
              : <span className="text-gray-300 text-2xl">⚙</span>}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-gray-500 mb-1">Part {pinIdx! + 1}</p>
            {pin.skus.length === 0 && <p className="text-sm font-mono text-gray-700">{pin.label}</p>}
            <ul className="space-y-1.5">
              {pin.skus.map((s) => {
                const it = itemBySku.get(s)
                const href = it?.productId ? productHref(it.productId) : !admin ? '/account/supplier-preorders' : null
                const line = (
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-sm font-semibold text-gray-900">{s}</span>
                    {it?.title && <span className="text-xs text-gray-600">{it.title}</span>}
                    {it?.productId ? (
                      <span className="text-xs">
                        {it.price > 0 && <span className="font-semibold text-gray-900 mr-1">{rand(it.price)}</span>}
                        <span className={it.inStock ? 'text-green-600' : 'text-gray-400'}>{it.inStock ? `${it.qty} in stock` : 'Sold out'}</span>
                      </span>
                    ) : (
                      <span className="text-xs text-gray-500">
                        {admin
                          ? `Not in Inventory${it?.inCatalogue ? ' · in supplier catalogue' : ''}${it?.estRetailZAR ? ` · est. ${rand(it.estRetailZAR)}` : ''}`
                          : 'Available to order'}
                      </span>
                    )}
                  </span>
                )
                return (
                  <li key={s}>
                    {href ? <Link href={href} className="hover:underline">{line}</Link> : line}
                  </li>
                )
              })}
            </ul>
          </div>
        </div>
      )}

      <p className="mt-2 text-xs text-gray-500 flex flex-wrap gap-x-3 gap-y-1">
        <span>Diagram: slot.it {d.code}{d.subtitle ? ` · ${d.subtitle}` : ''}</span>
        {d.otherLivery && <span className="text-amber-700">Shown for another livery of this car — body parts may differ.</span>}
        {d.albumPdf && (
          <a href={d.albumPdf} target="_blank" rel="noopener noreferrer" className="text-red-600 hover:underline">Album (PDF)</a>
        )}
      </p>
    </div>
  )
}
