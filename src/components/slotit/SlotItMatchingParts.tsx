'use client'

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useLocalCart } from '@/context/local-cart-context'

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
  /** Catalogue-only, so it can go on a Supplier Pre Order. */
  orderable?: boolean
  /** Client quote in Rand for a catalogue-only item (0 = on request). */
  quote?: number
  quoteBasis?: 'retail' | 'estimate'
  /** Livery Cars / White Kits (liveries list only). */
  category?: string
}
interface Data {
  kind: 'none' | 'car' | 'part'
  /** Full-catalogue fitment (src/lib/slotit-fitment.ts): the car's type + Class… */
  carType?: { type: string; class: string } | null
  /** …or, on a part, every Slot.it car type it fits, by Class. */
  fitClasses?: { class: string; cars: { type: string; how: string; source: string }[] }[]
  fitSources?: string[]
  fitAll?: string | null
  notCarPart?: string | null
  cars: { model: string; carCode: string; note: string; pages: string }[]
  groups: { key: string; label: string; items: PartItem[] }[]
  fits: {
    model: string
    carCode: string
    as: string
    products: { id: string; sku: string; title: string; qty: number; imageUrl: string }[]
  }[]
  diagram?: DiagramData | null
  /** Every livery of this car type we can supply (catalogue + Inventory). */
  liveries?: PartItem[]
}
interface Specs {
  lengthMm: string; heightMm: string; wheelbaseMm: string; widthMm: string; weightG: string
  layout: string; motor: string; pinionGear: string
  frontRim: string; frontTyre: string; rearRim: string; rearTyre: string
  event: string; drivers: string
}
interface DiagramData {
  code: string
  model: string
  subtitle: string
  sourceUrl: string
  albumPdf: string
  /** slot.it has no page for this exact livery — another livery of the car is shown. */
  otherLivery: boolean
  /** The album PDF's spec card. */
  specs?: Specs | null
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
  template = false,
}: {
  sku: string
  brand: string
  mode: 'store' | 'admin'
  /**
   * The full car template (Specs tab, Main parts, liveries, qty + Add, pre order
   * tray) — TEST pages only (/slot-it-test, user 8 Dec 2026). Product pages and
   * Product Edit keep the plain matching-parts section until the user says otherwise.
   */
  template?: boolean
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
        <DiagramReimport />
      </div>
    ) : (
      <section className="mt-12 border-t border-gray-100 pt-8">
        <h2 className="text-xl font-bold text-gray-900 mb-1">{title}</h2>
        {inner}
      </section>
    )

  if (data.kind === 'part') {
    const byClass = data.fitClasses || []
    if (!byClass.length && !data.fits.length) {
      if (data.fitAll) return wrap('Fits every Slot.it car', <p className="text-xs text-gray-500">Source: {data.fitAll}</p>)
      if (data.notCarPart) return wrap('Not a car part', <p className="text-sm text-gray-500">{data.notCarPart}</p>)
      return null
    }
    const carLink = (type: string) => (admin ? null : `/slot-it-test?car=${encodeURIComponent(type)}`)
    return wrap('Fits these Slot.it cars', (
      <>
        {byClass.length > 0 && (
          <div className="space-y-4 mb-6">
            <p className="text-xs text-gray-500">Every Slot.it car type this part fits, by Class.{!admin && ' Pick your car to see every part for it.'}</p>
            {byClass.map((g) => (
              <div key={g.class}>
                <h3 className="text-xs font-bold uppercase tracking-widest text-red-700 mb-2">{g.class}</h3>
                <div className="flex flex-wrap gap-2">
                  {g.cars.map((c) => {
                    const cls = `text-sm rounded-full px-3 py-1.5 border ${c.how === 'tuning option' ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-white border-gray-300 text-gray-800'}`
                    const label = <>{c.type}{c.how === 'tuning option' && <span className="ml-1 text-xs opacity-70">(upgrade)</span>}</>
                    const href = carLink(c.type)
                    return href
                      ? <Link key={c.type} href={href} title={c.source} className={`${cls} hover:border-red-500`}>{label}</Link>
                      : <span key={c.type} title={c.source} className={cls}>{label}</span>
                  })}
                </div>
              </div>
            ))}
            {data.fitSources && data.fitSources.length > 0 && (
              <p className="text-[11px] text-gray-400">Source: {data.fitSources.join(' · ')}</p>
            )}
          </div>
        )}
        {data.fits.length > 0 && <p className="text-xs text-gray-500 mb-3">Listed for these cars in the Slot.it catalogue table{data.fits.some((f) => f.products.length) ? ' — with the cars we sell' : ''}:</p>}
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
  for (const l of data.liveries || []) if (!itemBySku.has(l.sku)) itemBySku.set(l.sku, l)

  // The main parts of the car = every part on slot.it's BODY / CHASSIS diagrams.
  const mainBy = (kind: 'body' | 'chassis') => [...new Set(
    (data.diagram?.diagrams || []).filter((d) => d.kind === kind).flatMap((d) => d.pins.flatMap((p) => p.skus))
  )].map((s) => itemBySku.get(s) || blankItem(s))
  const mainBody = template ? mainBy('body') : []
  const mainChassis = template ? mainBy('chassis') : []
  const mainSet = new Set([...mainBody, ...mainChassis].map((i) => i.sku))
  const typeName = data.carType?.type || data.diagram?.model || ''
  const liveries = template ? data.liveries || [] : []

  return wrap('Slot.it matching parts', (
    <TemplateContext.Provider value={template}>
    <PreOrderProvider enabled={template && !admin}>
      {data.carType && (
        <p className="text-sm text-gray-700 mb-3">
          <span className="font-semibold">{data.carType.type}</span>
          <span className="text-gray-400"> · Class: </span>
          <span className="font-semibold">{data.carType.class}</span>
        </p>
      )}
      {data.diagram && (data.diagram.diagrams.length > 0 || data.diagram.specs) && (
        <PartsDiagram d={data.diagram} itemBySku={itemBySku} admin={admin} productHref={productHref} />
      )}

      {(mainBody.length > 0 || mainChassis.length > 0) && (
        <div className="mb-6">
          <h3 className="text-base font-bold text-gray-900 mb-1">Main parts for this car</h3>
          <p className="text-xs text-gray-500 mb-3">The standard parts on slot.it&apos;s body and chassis diagrams{data.diagram?.otherLivery ? ` (diagram of ${data.diagram.code})` : ''}.</p>
          {[{ label: 'Body spares', items: mainBody }, { label: 'Chassis spares', items: mainChassis }].filter((g) => g.items.length).map((g) => (
            <div key={g.label} className="mb-4">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2">{g.label}</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {g.items.map((it) => (
                  <PartCard key={it.sku} it={it} admin={admin} href={it.productId ? productHref(it.productId) : null} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {liveries.length > 0 && (
        <div className="mb-6">
          <h3 className="text-base font-bold text-gray-900 mb-1">{typeName} — liveries</h3>
          <p className="text-xs text-gray-500 mb-3">Every {typeName} we can supply.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {liveries.map((it) => (
              <PartCard key={it.sku} it={it} admin={admin} group={it.category || undefined}
                current={it.sku === sku.toUpperCase()}
                href={it.productId ? productHref(it.productId) : null} />
            ))}
          </div>
        </div>
      )}

      <p className="text-xs text-gray-500 mb-4">
        {data.cars.length > 0
          ? <>More for the {data.cars.map((c) => `${c.model} (${c.carCode})`).join(' / ')} — from the Slot.it Spare Parts catalogue{data.diagram ? ' and slot.it parts diagram' : ''}.</>
          : <>More for the {data.diagram?.model || typeName}.</>}
        {data.cars.some((c) => c.note) && (
          <span className="block mt-1 text-amber-700">{data.cars.map((c) => c.note).filter(Boolean).join(' · ')}</span>
        )}
      </p>
      {/* The catalogue table's groups (chassis, body kit, cockpit…) usually hold one
          part each, so they share one grid with the group as a label on each card
          instead of a heading per card. A part already under Main parts is not repeated. */}
      <div className="space-y-5">
        {(() => {
          const notMain = (g: Data['groups'][number]) => ({ ...g, items: g.items.filter((i) => !mainSet.has(i.sku)) })
          const table = data.groups.filter((g) => g.key !== 'diagram' && !g.key.startsWith('fit-')).map(notMain).filter((g) => g.items.length)
          const diagramGroups = data.groups.filter((g) => g.key === 'diagram' || (g.key.startsWith('fit-') && g.key !== 'fit-all')).map(notMain).filter((g) => g.items.length)
          const allCars = data.groups.find((g) => g.key === 'fit-all')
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
              {allCars && (
                <details className="rounded-lg border border-gray-200">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-semibold uppercase tracking-wider text-gray-500">
                    {allCars.label} ({allCars.items.length})
                  </summary>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 p-2">
                    {allCars.items.map((it) => (
                      <PartCard key={it.sku} it={it} admin={admin} href={it.productId ? productHref(it.productId) : null} />
                    ))}
                  </div>
                </details>
              )}
            </>
          )
        })()}
      </div>
      <PreOrderTray />
    </PreOrderProvider>
    </TemplateContext.Provider>
  ))
}

/** True on the test pages' full car template; false keeps the plain live section. */
const TemplateContext = createContext(false)

const blankItem = (sku: string): PartItem => ({ sku, title: '', productId: null, price: 0, qty: 0, imageUrl: '', inStock: false })

/** What a client pays for one item: the shelf price, or the catalogue quote. */
function priceLine(it: PartItem, full: boolean): ReactNode {
  if (it.productId) {
    return (
      <>
        {it.price > 0 && <span className="font-semibold text-gray-900 mr-2">{rand(it.price)}</span>}
        <span className={it.inStock ? 'text-green-600' : 'text-gray-400'}>{it.inStock ? `${it.qty} in stock` : 'Sold out'}</span>
      </>
    )
  }
  if (!full) return <span className="text-gray-500">Available to order</span>
  if (it.orderable) {
    return (
      <>
        <span className="font-semibold text-gray-900 mr-2">{it.quote ? rand(it.quote) : 'On request'}</span>
        <span className="text-blue-700">{it.quote && it.quoteBasis === 'estimate' ? 'Est. · ' : ''}we order it in</span>
      </>
    )
  }
  return <span className="text-gray-400">Not available</span>
}

/* ── Ordering: Add to Cart for Inventory items, Supplier Pre Order for catalogue-only ── */

interface PreOrderLine { sku: string; title: string; qty: number; quote: number }
interface PreOrderCtx {
  enabled: boolean
  lines: PreOrderLine[]
  add: (it: PartItem, qty: number) => void
  setQty: (sku: string, qty: number) => void
  clear: () => void
}
const PreOrderContext = createContext<PreOrderCtx>({ enabled: false, lines: [], add: () => {}, setQty: () => {}, clear: () => {} })
// Kept in the browser so a visitor who has to sign in first does not lose the list.
const PREORDER_KEY = 'r66-slotit-preorder'

function PreOrderProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [lines, setLines] = useState<PreOrderLine[]>([])
  const loaded = useRef(false)
  useEffect(() => {
    if (!enabled) return
    try { setLines(JSON.parse(localStorage.getItem(PREORDER_KEY) || '[]')) } catch { /* empty list */ }
    loaded.current = true
  }, [enabled])
  useEffect(() => {
    if (enabled && loaded.current) localStorage.setItem(PREORDER_KEY, JSON.stringify(lines))
  }, [enabled, lines])
  const add = (it: PartItem, qty: number) => setLines((prev) => {
    const i = prev.findIndex((l) => l.sku === it.sku)
    if (i >= 0) return prev.map((l, j) => (j === i ? { ...l, qty: l.qty + qty } : l))
    return [...prev, { sku: it.sku, title: it.title, qty, quote: it.quote || 0 }]
  })
  const setQty = (sku: string, qty: number) =>
    setLines((prev) => (qty <= 0 ? prev.filter((l) => l.sku !== sku) : prev.map((l) => (l.sku === sku ? { ...l, qty } : l))))
  return (
    <PreOrderContext.Provider value={{ enabled, lines, add, setQty, clear: () => setLines([]) }}>
      {children}
    </PreOrderContext.Provider>
  )
}

function QtyStepper({ value, max, onChange }: { value: number; max: number; onChange: (n: number) => void }) {
  return (
    <div className="inline-flex items-center rounded-md border border-gray-300 bg-white">
      <button type="button" aria-label="Less" onClick={() => onChange(Math.max(1, value - 1))}
        className="w-7 h-7 text-gray-700 hover:bg-gray-100 disabled:opacity-30" disabled={value <= 1}>−</button>
      <input type="number" min={1} max={max} value={value} aria-label="Quantity"
        onChange={(e) => onChange(Math.min(max, Math.max(1, Math.floor(Number(e.target.value) || 1))))}
        className="w-10 h-7 text-center text-sm border-x border-gray-300 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none" />
      <button type="button" aria-label="More" onClick={() => onChange(Math.min(max, value + 1))}
        className="w-7 h-7 text-gray-700 hover:bg-gray-100 disabled:opacity-30" disabled={value >= max}>+</button>
    </div>
  )
}

/** Qty + Add: to the cart when we stock it, to the Supplier Pre Order list when it is catalogue-only. */
function OrderControl({ it }: { it: PartItem }) {
  const po = useContext(PreOrderContext)
  const { addItem } = useLocalCart()
  const [n, setN] = useState(1)
  const [done, setDone] = useState(false)
  if (!po.enabled) return null
  const toCart = !!it.productId && it.inStock
  if (!toCart && !it.orderable) return null
  const flash = () => { setDone(true); setTimeout(() => setDone(false), 1500) }
  const onAdd = () => {
    if (toCart) {
      addItem({
        id: it.productId!, sku: it.sku, title: it.title || it.sku, brand: 'Slot.it',
        price: it.price, imageUrl: it.imageUrl, pageUrl: `/product/${it.productId}`,
        stockQty: it.qty, trackQty: true, isPreOrder: false,
      }, Math.min(n, it.qty))
    } else po.add(it, n)
    setN(1)
    flash()
  }
  return (
    <div className="flex items-center gap-2 mt-2">
      <QtyStepper value={n} max={toCart ? Math.max(1, it.qty) : 99} onChange={setN} />
      <button type="button" onClick={onAdd}
        className={`px-3 h-7 rounded-md text-xs font-bold text-white transition-colors ${done ? 'bg-green-600' : toCart ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-700 hover:bg-blue-800'}`}>
        {done ? '✓ Added' : toCart ? 'Add to cart' : 'Add to pre order'}
      </button>
    </div>
  )
}

/** The Supplier Pre Order list, fixed to the bottom of the screen while it has lines. */
function PreOrderTray() {
  const po = useContext(PreOrderContext)
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<'idle' | 'sending' | 'login' | 'sent' | 'error'>('idle')
  const [msg, setMsg] = useState('')
  if (!po.enabled || (po.lines.length === 0 && state !== 'sent')) return null
  const units = po.lines.reduce((t, l) => t + l.qty, 0)
  const total = po.lines.reduce((t, l) => t + l.qty * l.quote, 0)

  const send = async () => {
    setState('sending')
    setMsg('')
    try {
      const r = await fetch('/api/account/supplier-preorders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lines: po.lines.map((l) => ({ brand: 'Slot.it', sku: l.sku, description: l.title, qty: l.qty })),
          notes: 'From the Slot.it car page',
        }),
      })
      if (r.status === 401) { setState('login'); return }
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setState('error'); setMsg(j.error || 'Could not send'); return }
      po.clear()
      setState('sent')
    } catch {
      setState('error')
      setMsg('Could not send — try again')
    }
  }

  return (
    <div className="fixed bottom-0 inset-x-0 z-40 border-t border-blue-200 bg-white shadow-[0_-4px_16px_rgba(0,0,0,0.08)]">
      <div className="max-w-6xl mx-auto px-4 py-3">
        {state === 'sent' ? (
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-green-700 font-semibold">Pre order sent — see it under Supplier Pre Orders in your account.</span>
            <span className="flex gap-3">
              <Link href="/account/supplier-preorders" className="text-blue-700 font-semibold hover:underline">View</Link>
              <button type="button" onClick={() => setState('idle')} className="text-gray-500 hover:text-gray-800">Close</button>
            </span>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <button type="button" onClick={() => setOpen(!open)} className="text-sm font-semibold text-gray-900">
                Supplier Pre Order · {units} item{units === 1 ? '' : 's'}
                {total > 0 && <span className="ml-2 text-gray-600 font-normal">est. {rand(total)}</span>}
                <span className="ml-2 text-blue-700">{open ? 'Hide ▾' : 'Show ▴'}</span>
              </button>
              <div className="flex items-center gap-2">
                {state === 'login' && (
                  <span className="text-xs text-amber-700">
                    <Link href="/account/login" className="font-semibold underline">Sign in</Link> (or register) first — your list is kept.
                  </span>
                )}
                {state === 'error' && <span className="text-xs text-red-600">{msg}</span>}
                <button type="button" onClick={send} disabled={state === 'sending'}
                  className="px-4 py-2 rounded-md bg-blue-700 text-white text-sm font-bold hover:bg-blue-800 disabled:opacity-60">
                  {state === 'sending' ? 'Sending…' : 'Send pre order'}
                </button>
              </div>
            </div>
            {open && (
              <ul className="mt-2 max-h-60 overflow-y-auto divide-y divide-gray-100 text-sm">
                {po.lines.map((l) => (
                  <li key={l.sku} className="flex items-center gap-3 py-1.5">
                    <span className="font-mono font-semibold w-28 flex-shrink-0">{l.sku}</span>
                    <span className="flex-1 min-w-0 truncate text-gray-600">{l.title}</span>
                    <QtyStepper value={l.qty} max={99} onChange={(q) => po.setQty(l.sku, q)} />
                    <span className="w-24 text-right text-gray-700">{l.quote ? rand(l.quote * l.qty) : 'On request'}</span>
                    <button type="button" aria-label={`Remove ${l.sku}`} onClick={() => po.setQty(l.sku, 0)} className="text-gray-400 hover:text-red-600">✕</button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1 text-[11px] text-gray-500">Estimated prices — final price confirmed when the supplier invoices.</p>
          </>
        )}
      </div>
    </div>
  )
}

function PartCard({ it, admin, href, group, current }: { it: PartItem; admin: boolean; href: string | null; group?: string; current?: boolean }) {
  const full = useContext(TemplateContext)
  const link = href || (!admin ? `/slot-it-test/${encodeURIComponent(it.sku)}` : null)
  const info = (
    <div className="flex gap-3 items-center">
      <div className="w-12 h-12 flex-shrink-0 rounded bg-gray-50 flex items-center justify-center overflow-hidden">
        {it.imageUrl
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={it.imageUrl} alt="" loading="lazy" decoding="async" className="w-full h-full object-contain" />
          : <span className="text-gray-300 text-lg">⚙</span>}
      </div>
      <div className="min-w-0 flex-1">
        {group && <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 leading-tight">{group}</p>}
        <p className="font-mono text-xs font-semibold text-gray-800">
          {it.sku}{current && <span className="ml-2 font-sans text-[10px] font-bold uppercase text-red-600">this car</span>}
        </p>
        {it.title && <p className="text-xs text-gray-600 truncate" title={it.title}>{it.title}</p>}
        <p className="text-xs mt-0.5">
          {admin && !it.productId ? (
            <span className="text-gray-500">
              Not in Inventory{it.inCatalogue ? ' · in supplier catalogue' : ' · not in catalogue'}
              {it.estRetailZAR ? ` · est. ${rand(it.estRetailZAR)}` : ''}
            </span>
          ) : priceLine(it, full)}
          {admin && it.productId && it.status && it.status !== 'active' && (
            <span className="ml-2 text-amber-600">{it.status}</span>
          )}
        </p>
      </div>
    </div>
  )
  return (
    <div className={`rounded-lg border p-2 h-full bg-white transition-colors ${current ? 'border-red-400' : 'border-gray-200 hover:border-red-500'}`}>
      {link ? <Link href={link} className="block" title={href ? undefined : 'See it and order it'}>{info}</Link> : info}
      <OrderControl it={it} />
    </div>
  )
}

/** The album's spec card — slot.it's ALBUM tab, as a table. */
function SpecsCard({ d }: { d: DiagramData }) {
  const s = d.specs!
  const rows: [string, string][] = [
    ['Length', s.lengthMm && `${s.lengthMm} mm`],
    ['Height', s.heightMm && `${s.heightMm} mm`],
    ['Wheelbase', s.wheelbaseMm && `${s.wheelbaseMm} mm`],
    ['Width', s.widthMm && `${s.widthMm} mm`],
    ['Weight', s.weightG && `${s.weightG} g`],
    ['Motor layout', s.layout],
    ['Motor', s.motor],
    ['Pinion / gear', s.pinionGear],
    ['Front rims / tyres', [s.frontRim, s.frontTyre].filter(Boolean).join(' · ')],
    ['Rear rims / tyres', [s.rearRim, s.rearTyre].filter(Boolean).join(' · ')],
  ].filter((r): r is [string, string] => !!r[1])
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 sm:p-6">
      <p className="font-mono text-xs font-bold text-gray-900">{d.code}</p>
      <p className="text-2xl font-bold text-red-600 leading-tight">{d.model}</p>
      {s.event && <p className="text-sm font-semibold text-gray-800">{s.event}</p>}
      {s.drivers && <p className="text-sm text-gray-600">{s.drivers}</p>}
      <dl className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-x-8">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 border-b border-gray-100 py-2 text-sm">
            <dt className="text-gray-500">{k}</dt>
            <dd className="font-semibold text-gray-900 text-right">{v}</dd>
          </div>
        ))}
      </dl>
      {d.otherLivery && <p className="mt-3 text-xs text-amber-700">Specs of {d.code} — another livery of this car.</p>}
    </div>
  )
}

/**
 * slot.it's BODY / CHASSIS parts diagram: their photo (copied to our storage)
 * with numbered pins, plus the album's spec card as a third tab. Clicking a pin
 * shows that part's photo and every SKU on it, each with our price and a qty +
 * Add button. The panel sits under the photo rather than as a tooltip so it
 * never runs off a phone screen.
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
  const full = useContext(TemplateContext)
  const tabs = [
    ...d.diagrams.map((g, i) => ({
      key: `d${i}`,
      label: full
        ? (g.kind === 'body' ? 'Body spares' : g.kind === 'chassis' ? 'Chassis spares' : 'Parts')
        : `${g.kind === 'body' ? 'Body' : g.kind === 'chassis' ? 'Chassis' : 'Parts'} parts`,
      diagram: g,
    })),
    ...(full && d.specs ? [{ key: 'specs', label: 'Specs', diagram: null }] : []),
  ]
  const [tab, setTab] = useState(0)
  const [pinIdx, setPinIdx] = useState<number | null>(null)
  const current = tabs[Math.min(tab, tabs.length - 1)]
  const diagram = current?.diagram || null
  const pin = diagram && pinIdx != null ? diagram.pins[pinIdx] : null
  if (!current) return null

  return (
    <div className="mb-6">
      <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
        <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden">
          {tabs.map((t, i) => (
            <button key={t.key} type="button" onClick={() => { setTab(i); setPinIdx(null) }}
              className={`px-4 py-1.5 text-sm font-semibold transition-colors ${full ? 'uppercase tracking-wide' : ''} ${i === tab ? (full ? 'bg-orange-600 text-white' : 'bg-red-600 text-white') : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
              {t.label}
            </button>
          ))}
        </div>
        {diagram && <p className="text-xs text-gray-500">Tap a pin to see the part</p>}
      </div>

      {!diagram ? <SpecsCard d={d} /> : (
        <div className="relative w-full rounded-lg border border-gray-200 bg-white overflow-hidden select-none">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={diagram.image} alt={`${d.model} ${current.label.toLowerCase()} diagram`} loading="lazy" decoding="async" className="w-full h-auto block" />
          {diagram.pins.map((p, i) => (
            <button key={i} type="button" onClick={() => setPinIdx(i === pinIdx ? null : i)}
              aria-label={`Part ${i + 1}: ${p.skus.join(', ') || p.label}`}
              style={{ top: `${p.top}%`, left: `${p.left}%` }}
              className={`absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full text-xs font-bold flex items-center justify-center shadow-md border-2 border-white transition-transform ${i === pinIdx ? 'bg-gray-900 text-white scale-125 z-10' : 'bg-orange-500 text-white hover:scale-110'}`}>
              {i + 1}
            </button>
          ))}
        </div>
      )}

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
            <ul className="space-y-2">
              {pin.skus.map((s) => {
                const it = itemBySku.get(s) || blankItem(s)
                const href = it.productId ? productHref(it.productId) : !admin ? `/slot-it-test/${encodeURIComponent(s)}` : null
                const line = (
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-sm font-semibold text-gray-900">{s}</span>
                    {it.title && <span className="text-xs text-gray-600">{it.title}</span>}
                    <span className="text-xs">
                      {admin && !it.productId
                        ? <span className="text-gray-500">{`Not in Inventory${it.inCatalogue ? ' · in supplier catalogue' : ''}${it.estRetailZAR ? ` · est. ${rand(it.estRetailZAR)}` : ''}`}</span>
                        : priceLine(it, full)}
                    </span>
                  </span>
                )
                return (
                  <li key={s}>
                    {href ? <Link href={href} className="hover:underline">{line}</Link> : line}
                    <OrderControl it={it} />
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

/**
 * Admin: re-import every slot.it car page (POST /api/admin/slotit-diagrams/import,
 * one post per request — slot.it is slow and Cloudflare cuts a request at 100 s).
 * Safe to run any time: photos already copied are skipped, cars are overwritten
 * with their latest parse, nothing touches products or stock. Runs in this tab,
 * one request at a time — each request rewrites the shared car index, so two in
 * parallel would drop each other's entries. Stop ends it after the current post.
 */
function DiagramReimport() {
  const [status, setStatus] = useState<{ updatedAt: string; cars: number } | null>(null)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0, cars: 0, photos: 0 })
  const [unreadable, setUnreadable] = useState<string[]>([])
  const [message, setMessage] = useState('')
  const [specsMsg, setSpecsMsg] = useState('')
  const [specsRunning, setSpecsRunning] = useState(false)
  const stop = useRef(false)

  // Album spec cards (POST /api/admin/slotit-diagrams/specs) — 5 cars a request, skips cars already read.
  const readSpecs = async () => {
    setSpecsRunning(true)
    let offset = 0, read = 0, total = 0
    try {
      for (;;) {
        const r = await fetch(`/api/admin/slotit-diagrams/specs?offset=${offset}&limit=5`, { method: 'POST' })
        const j = await r.json()
        if (!r.ok) throw new Error(j.error || 'failed')
        read += j.read.length
        total = j.total
        setSpecsMsg(`Album specs: ${Math.min(j.next, total)} of ${total} cars checked · ${read} read`)
        if (j.done) break
        offset = j.next
      }
    } catch (e: any) {
      setSpecsMsg(`Album specs stopped: ${e?.message || 'error'}`)
    }
    setSpecsRunning(false)
  }

  const loadStatus = () =>
    fetch('/api/admin/slotit-diagrams/import')
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => s && setStatus({ updatedAt: s.updatedAt, cars: s.cars }))
      .catch(() => {})

  useEffect(() => { loadStatus() }, [])

  const importOne = async (n: number) => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const r = await fetch(`/api/admin/slotit-diagrams/import?page=${n}&perPage=1`, { method: 'POST' })
        const j = await r.json()
        if (r.ok && !j.error) return j
      } catch { /* retried below */ }
    }
    return null
  }

  const run = async () => {
    stop.current = false
    setRunning(true)
    setUnreadable([])
    setMessage('')
    const first = await importOne(1)
    if (!first) { setMessage('Could not reach the import — try again.'); setRunning(false); return }
    const total = first.totalPages || 1
    let next = 2
    const tally = { done: 1, total, cars: first.imported.length, photos: first.imagesCopied }
    const bad: string[] = [...(first.unreadable || [])]
    setProgress({ ...tally })

    const worker = async () => {
      while (!stop.current && next <= total) {
        const n = next++
        const j = await importOne(n)
        tally.done++
        if (j) {
          tally.cars += j.imported.length
          tally.photos += j.imagesCopied
          bad.push(...(j.unreadable || []))
        } else bad.push(`post #${n}`)
        setProgress({ ...tally })
        setUnreadable([...bad])
      }
    }
    await worker()
    setMessage(stop.current ? `Stopped after ${tally.done} of ${total} posts.` : `Done — ${tally.done} posts checked.`)
    setRunning(false)
    loadStatus()
  }

  const when = status?.updatedAt
    ? new Date(status.updatedAt).toLocaleString('en-ZA', { dateStyle: 'medium', timeStyle: 'short' })
    : 'never'

  return (
    <div className="mt-5 border-t border-gray-100 pt-4 text-xs text-gray-600">
      <div className="flex flex-wrap items-center gap-3">
        <span>slot.it diagrams: <strong>{status?.cars ?? '…'}</strong> cars · last import {when}</span>
        {!running ? (
          <button type="button" onClick={run}
            className="px-3 py-1.5 rounded-md bg-gray-900 text-white font-semibold hover:bg-black">
            Re-import slot.it diagrams
          </button>
        ) : (
          <button type="button" onClick={() => { stop.current = true }}
            className="px-3 py-1.5 rounded-md border border-gray-300 font-semibold hover:bg-gray-50">
            Stop
          </button>
        )}
      </div>
      {(running || progress.total > 0) && (
        <div className="mt-2">
          <div className="h-1.5 w-full rounded bg-gray-100 overflow-hidden">
            <div className="h-full bg-red-600 transition-all"
              style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
          </div>
          <p className="mt-1">
            Post {progress.done} of {progress.total} · {progress.cars} cars updated · {progress.photos} new photos copied
            {running && ' · keep this tab open'}
          </p>
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button type="button" onClick={readSpecs} disabled={specsRunning}
          className="px-3 py-1.5 rounded-md border border-gray-300 font-semibold hover:bg-gray-50 disabled:opacity-60">
          {specsRunning ? 'Reading album specs…' : 'Read album specs'}
        </button>
        {specsMsg && <span>{specsMsg}</span>}
      </div>
      {message && <p className="mt-1 font-semibold text-gray-800">{message}</p>}
      {unreadable.length > 0 && (
        <p className="mt-1 text-amber-700">
          slot.it pages that could not be read (left as they were): {unreadable.join(', ')}
        </p>
      )}
    </div>
  )
}
