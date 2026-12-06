'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'

export interface SlotItCard {
  sku: string
  description: string
  category: string
  imageUrl: string
  /** The Rand price a client is quoted; 0 = On request. */
  priceZAR: number
  priceBasis: 'retail' | 'estimate'
  qtyAvailable: number
  /** Active Inventory product → card opens /product/<id>; null → Supplier Pre Orders. */
  productId: string | null
  /** Slot.it car types this SKU fits (src/lib/slotit-fitment.ts); 'ALL' = every car. */
  fits: string[] | 'ALL'
}

type Sort = 'sku' | 'price-asc' | 'price-desc' | 'stock'

const fmtR = (n: number) => 'R' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')

export default function SlotItTest({
  items,
  disclaimer,
  carTypes,
}: {
  items: SlotItCard[]
  disclaimer: string
  carTypes: { class: string; types: string[] }[]
}) {
  const [category, setCategory] = useState('All')
  const [car, setCar] = useState('')
  // ?car=Mazda%20767B — the "Fits these Slot.it cars" links on part pages land here.
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get('car')
    if (c) setCar(c)
  }, [])
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<Sort>('sku')
  const [inStockOnly, setInStockOnly] = useState(false)

  const categories = useMemo(() => {
    const counts = new Map<string, number>()
    for (const i of items) counts.set(i.category, (counts.get(i.category) || 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1])
  }, [items])

  const inStockCount = useMemo(() => items.filter((i) => i.qtyAvailable > 0).length, [items])

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const list = items.filter(
      (i) =>
        (category === 'All' || i.category === category) &&
        (!car || i.fits === 'ALL' || i.fits.includes(car)) &&
        (!inStockOnly || i.qtyAvailable > 0) &&
        words.every((w) => `${i.sku} ${i.description} ${i.category}`.toLowerCase().includes(w))
    )
    const price = (i: SlotItCard) => i.priceZAR || Number.POSITIVE_INFINITY
    if (sort === 'price-asc') list.sort((a, b) => price(a) - price(b))
    else if (sort === 'price-desc') list.sort((a, b) => (b.priceZAR || 0) - (a.priceZAR || 0))
    else if (sort === 'stock') list.sort((a, b) => b.qtyAvailable - a.qtyAvailable)
    return list
  }, [items, category, q, sort, inStockOnly, car])

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-amber-100 text-amber-900 text-center text-sm py-2 px-4">
        Test page — built live from the Supplier Catalogue. Not linked from the menu and hidden from search engines.
      </div>

      {/* Hero */}
      <div className="bg-gradient-to-r from-neutral-900 via-red-800 to-red-600 text-white py-14">
        <div className="container mx-auto px-4 text-center">
          <h1 className="text-4xl md:text-5xl font-bold mb-3">Slot.it</h1>
          <p className="text-lg md:text-xl text-red-100">1:32 racing cars, chassis, motors &amp; performance parts</p>
          <div className="mt-6 flex flex-wrap justify-center gap-3 text-sm">
            <span className="bg-white/15 rounded-full px-4 py-1.5">{items.length} products</span>
            <span className="bg-white/15 rounded-full px-4 py-1.5">{categories.length} categories</span>
            <span className="bg-white/15 rounded-full px-4 py-1.5">{inStockCount} in stock now</span>
          </div>
        </div>
      </div>

      <div className="container mx-auto px-4 py-8">
        {/* Controls */}
        <div className="flex flex-col md:flex-row gap-3 md:items-center mb-4">
          <select
            value={car}
            onChange={(e) => setCar(e.target.value)}
            className={`border rounded-lg px-3 py-2.5 bg-white md:w-72 ${car ? 'border-red-500 ring-2 ring-red-200' : 'border-gray-300'}`}
          >
            <option value="">Pick your Slot.it car — all parts</option>
            {carTypes.map((g) => (
              <optgroup key={g.class} label={g.class}>
                {g.types.map((t) => <option key={t} value={t}>{t}</option>)}
              </optgroup>
            ))}
          </select>
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search SKU or description — e.g. CH47, Pinion 10, HRS2"
            className="flex-1 border border-gray-300 rounded-lg px-4 py-2.5 bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
          />
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
            className="border border-gray-300 rounded-lg px-3 py-2.5 bg-white"
          >
            <option value="sku">Sort: SKU</option>
            <option value="price-asc">Price: low to high</option>
            <option value="price-desc">Price: high to low</option>
            <option value="stock">In stock first</option>
          </select>
          <label className="flex items-center gap-2 text-sm text-gray-700 whitespace-nowrap">
            <input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} />
            In stock only
          </label>
        </div>

        {/* Category chips */}
        <div className="flex flex-wrap gap-2 mb-6">
          {[['All', items.length] as [string, number], ...categories].map(([name, count]) => (
            <button
              key={name}
              onClick={() => setCategory(name)}
              className={`text-sm rounded-full px-3 py-1.5 border transition-colors ${
                category === name
                  ? 'bg-red-600 border-red-600 text-white'
                  : 'bg-white border-gray-300 text-gray-700 hover:border-red-400'
              }`}
            >
              {name} <span className="opacity-70">({count})</span>
            </button>
          ))}
        </div>

        <p className="text-sm text-gray-500 mb-4">
          Showing {shown.length} of {items.length}
          {car && (
            <>
              {' '}— parts that fit the <b>{car}</b>{' '}
              <button onClick={() => setCar('')} className="text-red-600 underline">clear</button>
            </>
          )}
        </p>

        {/* Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {/* An active product opens its product page; every other SKU opens its
              Slot.it item page (same layout, matching parts + diagrams). */}
          {shown.map((i) => (
            <Link key={i.sku} href={i.productId ? `/product/${i.productId}` : `/slot-it-test/${encodeURIComponent(i.sku)}`}
              className="bg-white rounded-lg shadow-sm hover:shadow-lg hover:ring-1 hover:ring-red-300 transition-shadow overflow-hidden flex flex-col">
              <div className="aspect-square bg-white flex items-center justify-center p-3 border-b border-gray-100">
                {i.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={i.imageUrl} alt={`${i.sku} ${i.description}`} loading="lazy" className="max-h-full max-w-full object-contain" />
                ) : (
                  <span className="text-gray-300 text-sm">No photo</span>
                )}
              </div>
              <div className="p-3 flex flex-col flex-1">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-xs font-mono font-semibold text-red-700">{i.sku}</span>
                  <span className="text-[11px] text-gray-400 truncate">{i.category}</span>
                </div>
                <h3 className="text-sm text-gray-900 leading-snug line-clamp-3 flex-1">{i.description || i.sku}</h3>
                <div className="mt-3">
                  <div className="text-lg font-bold text-gray-900">
                    {i.priceZAR > 0 ? fmtR(i.priceZAR) : 'On request'}
                  </div>
                  {i.qtyAvailable > 0 ? (
                    <span className="inline-block mt-1 text-xs font-medium text-green-700 bg-green-50 rounded px-2 py-0.5">
                      In stock ({i.qtyAvailable})
                    </span>
                  ) : (
                    <span className="inline-block mt-1 text-xs font-medium text-blue-700 bg-blue-50 rounded px-2 py-0.5">
                      Order in{i.priceZAR > 0 ? ' · est. price' : ''}
                    </span>
                  )}
                  <span className="block mt-2 text-xs font-semibold text-red-600">
                    View product →
                  </span>
                </div>
              </div>
            </Link>
          ))}
        </div>

        {shown.length === 0 && <p className="text-center text-gray-500 py-16">Nothing matches that search.</p>}

        <p className="text-xs text-gray-500 text-center mt-10 max-w-2xl mx-auto">{disclaimer}</p>

        <div className="text-center mt-6">
          <Link href="/account/supplier-preorders" className="inline-block bg-red-600 hover:bg-red-700 text-white font-semibold px-6 py-3 rounded-lg">
            Order Slot.it parts →
          </Link>
        </div>
      </div>
    </div>
  )
}
