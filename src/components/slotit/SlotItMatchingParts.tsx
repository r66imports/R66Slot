'use client'

import { useEffect, useState, type ReactNode } from 'react'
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

  useEffect(() => {
    if (!sku) { setData(null); return }
    let cancelled = false
    const qs = new URLSearchParams({ sku, brand: brand || '' })
    fetch(`/api/slotit-parts?${qs}`)
      .then((r) => r.json())
      .then((d: Data) => { if (!cancelled) setData(d) })
      .catch(() => { if (!cancelled) setData(null) })
    return () => { cancelled = true }
  }, [sku, brand])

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

  return wrap('Slot.it matching parts', (
    <>
      <p className="text-xs text-gray-500 mb-4">
        For the {data.cars.map((c) => `${c.model} (${c.carCode})`).join(' / ')} — from the Slot.it Spare Parts catalogue.
        {data.cars.some((c) => c.note) && (
          <span className="block mt-1 text-amber-700">{data.cars.map((c) => c.note).filter(Boolean).join(' · ')}</span>
        )}
      </p>
      <div className="space-y-5">
        {data.groups.map((g) => (
          <div key={g.key}>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2">{g.label}</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {g.items.map((it) => (
                <PartCard key={it.sku} it={it} admin={admin} href={it.productId ? productHref(it.productId) : null} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  ))
}

function PartCard({ it, admin, href }: { it: PartItem; admin: boolean; href: string | null }) {
  const body = (
    <div className="flex gap-3 items-center rounded-lg border border-gray-200 p-2 h-full hover:border-red-500 transition-colors bg-white">
      <div className="w-12 h-12 flex-shrink-0 rounded bg-gray-50 flex items-center justify-center overflow-hidden">
        {it.imageUrl
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={it.imageUrl} alt="" className="w-full h-full object-contain" />
          : <span className="text-gray-300 text-lg">⚙</span>}
      </div>
      <div className="min-w-0 flex-1">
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
