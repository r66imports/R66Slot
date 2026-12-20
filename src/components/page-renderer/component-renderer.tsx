'use client'

import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useState, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { useLocalCart } from '@/context/local-cart-context'
import type { PageComponent } from '@/lib/pages/schema'
import { AnimatedWrapper, type AnimationType } from './animated-wrapper'
import { ImageWithZoom } from '@/components/ui/image-zoom'
import { retailDiscountPct, sellingPrice, formatRand } from '@/lib/retail-discount'

// ─── Live Product Grid — fetches real products filtered by class ──────────────
function ProductGridLive({
  settings,
  containerStyle,
}: {
  settings: PageComponent['settings']
  containerStyle: React.CSSProperties
}) {
  const [products, setProducts] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [addedId, setAddedId] = useState<string | null>(null)
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [showStockQty, setShowStockQty] = useState(true)
  const [zoomedImage, setZoomedImage] = useState<{ url: string; alt: string } | null>(null)
  const { addItem } = useLocalCart()

  const getQty = (id: string) => quantities[id] ?? 1
  const setQty = (id: string, val: number) =>
    setQuantities((prev) => ({ ...prev, [id]: Math.max(1, val) }))

  useEffect(() => {
    fetch('/api/admin/site-rules')
      .then((r) => r.ok ? r.json() : [])
      .then((rules: any[]) => {
        const rule = rules.find((r: any) => r.id === 'product_grid_show_stock')
        setShowStockQty(rule ? rule.active !== false : true)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    fetch('/api/admin/products')
      .then((r) => r.json())
      .then((data) => {
        let list = Array.isArray(data) ? data.filter((p: any) => p.status === 'active') : []
        // Filter by assigned categories — show products in ANY of the selected categories
        const categoryFilter: string[] = Array.isArray(settings.assignedCategories) ? (settings.assignedCategories as string[]) : []
        if (categoryFilter.length > 0) {
          list = list.filter((p: any) => Array.isArray(p.categoryIds) && p.categoryIds.some((id: string) => categoryFilter.includes(id)))
        }
        // Sort by SKU — numeric where possible, else alphabetical
        list.sort((a: any, b: any) => {
          const aNum = parseFloat(a.sku)
          const bNum = parseFloat(b.sku)
          if (!isNaN(aNum) && !isNaN(bNum)) return aNum - bNum
          return (a.sku || '').localeCompare(b.sku || '')
        })
        setProducts(list)
      })
      .catch(() => setProducts([]))
      .finally(() => setLoading(false))
  }, [settings.assignedCategories])

  const handleAddToCart = (p: any) => {
    const stockQty = Number(p.quantity ?? 0)
    if (stockQty <= 0) return
    // stockQty/trackQty must be passed or the cart cap resolves to Infinity.
    addItem({
      id: p.id,
      sku: p.sku || '',
      title: p.title,
      brand: p.brand || '',
      price: sellingPrice(p),
      imageUrl: p.imageUrl || '',
      pageUrl: p.pageUrl || '',
      stockQty,
      trackQty: true,
      isPreOrder: p.isPreOrder ?? false,
    }, Math.min(getQty(p.id), stockQty))
    setQty(p.id, 1)
    setAddedId(p.id)
    setTimeout(() => setAddedId(null), 1500)
  }

  const deskCols = (settings.gridColumns as number) || 3
  const tabCols = (settings.gridColumnsTablet as number) || deskCols
  const mobCols = (settings.gridColumnsMobile as number) || Math.min(2, deskCols)
  const gridGapMap: Record<string, string> = { none: '0', xs: '0.5rem', sm: '0.75rem', md: '1rem', lg: '1.5rem', xl: '2rem' }
  const gridGap = gridGapMap[(settings.cardGap as string) || 'md'] ?? '1rem'
  const pgCls = `pg-${deskCols}d${tabCols}t${mobCols}m`

  return (
    <div style={containerStyle}>
      <div className="container mx-auto">
        {/* Class badge header */}
        {(() => {
          const badges: string[] = Array.isArray(settings.carClasses) && (settings.carClasses as string[]).length > 0
            ? (settings.carClasses as string[])
            : (settings.carClass ? [settings.carClass as string] : [])
          return badges.length > 0 ? (
            <div className="mb-5 flex items-center flex-wrap gap-2">
              <span className="text-sm font-semibold text-gray-600">Class:</span>
              {badges.map((cls) => (
                <span key={cls} className="px-3 py-1 bg-red-600 text-white text-xs font-bold rounded-full tracking-wide">
                  {cls}
                </span>
              ))}
            </div>
          ) : null
        })()}

        {loading ? (
          <div className="flex justify-center py-12">
            <div className="w-8 h-8 border-4 border-red-600 border-t-transparent rounded-full animate-spin" />
          </div>
        ) : products.length === 0 ? (
          <div className="text-center py-12 text-gray-400">
            <p className="text-4xl mb-3">🏎️</p>
            <p className="text-sm">
              {(Array.isArray(settings.carClasses) ? (settings.carClasses as string[]) : settings.carClass ? [settings.carClass] : []).length > 0
                ? `No active products for selected class filter`
                : (Array.isArray(settings.revoParts) ? (settings.revoParts as string[]) : settings.revoPart ? [settings.revoPart] : []).length > 0
                ? `No active products for selected parts filter`
                : 'No active products found'}
            </p>
          </div>
        ) : (
          <>
          <style>{`.${pgCls}{display:grid;grid-template-columns:repeat(${deskCols},minmax(0,1fr));gap:${gridGap}}@media(max-width:1023px){.${pgCls}{grid-template-columns:repeat(${tabCols},minmax(0,1fr))}}@media(max-width:639px){.${pgCls}{grid-template-columns:repeat(${mobCols},minmax(0,1fr))}}`}</style>
          <div className={pgCls}>
            {products.map((p) => {
              const imageAspect = (settings.imageAspect as string) || '1/1'
              const imgFit = ((settings.imageFit as string) || 'contain') as React.CSSProperties['objectFit']
              const cardPad = { none: '0', sm: '8px', md: '12px', lg: '16px', xl: '24px' }[(settings.cardPadding as string) || 'md'] || '12px'
              const szMap: Record<string, string> = { xs: '10px', sm: '12px', md: '14px', lg: '16px', xl: '20px' }
              const cardBgColor = (settings.cardBgColor as string) || '#ffffff'
              const metaColor = (settings.cardMetaColor as string) || '#000000'
              const titleColor = (settings.cardTitleColor as string) || '#000000'
              const priceColor = (settings.cardPriceColor as string) || '#dc2626'
              const discountColor = (settings.cardDiscountColor as string) || '#f59e0b'
              const stockColor = (settings.cardStockColor as string) || '#16a34a'
              const oldPriceColor = (settings.cardOldPriceColor as string) || '#9ca3af'
              const soldOutColor = (settings.cardSoldOutColor as string) || '#9ca3af'
              const metaFontSize = szMap[(settings.cardMetaSize as string) || 'xs'] || '10px'
              const titleFontSize = szMap[(settings.cardTitleSize as string) || 'md'] || '14px'
              const priceFontSize = szMap[(settings.cardPriceSize as string) || 'md'] || '14px'
              const productUrl = `/product/${p.id}`
              return (
              <div
                key={p.id}
                className="rounded-lg shadow-md overflow-hidden hover:shadow-lg transition-shadow flex flex-col"
                style={{ backgroundColor: cardBgColor }}
              >
                {/* Image — click to open product page; zoom icon opens full-size popup */}
                <div className="relative flex-shrink-0 group/img">
                  <a href={productUrl} target="_blank" rel="noopener noreferrer" className="block cursor-pointer">
                    <div className="relative bg-white flex items-center justify-center overflow-hidden w-full" style={{ aspectRatio: imageAspect }}>
                      {p.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.imageUrl}
                          alt={p.title}
                          className="w-full h-full"
                          style={{ objectFit: imgFit }}
                        />
                      ) : (
                        <span className="text-gray-400 text-4xl">🏎️</span>
                      )}
                    </div>
                  </a>
                  {p.imageUrl && (
                    <button
                      type="button"
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); setZoomedImage({ url: p.imageUrl, alt: p.title }) }}
                      className="absolute top-2 right-2 w-7 h-7 bg-black/50 hover:bg-black/75 text-white rounded-full flex items-center justify-center opacity-0 group-hover/img:opacity-100 transition-opacity z-10"
                      title="View full size"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0zM11 8v6M8 11h6" />
                      </svg>
                    </button>
                  )}
                </div>
                <div className="flex flex-col flex-1" style={{ padding: cardPad }}>
                  {p.brand && (
                    <p className="font-bold uppercase tracking-wider truncate mb-0.5" style={{ fontSize: metaFontSize, color: metaColor }}>{p.brand}</p>
                  )}
                  {p.sku && (
                    <p className="font-bold mb-1" style={{ fontSize: metaFontSize, color: metaColor }}>{p.sku}</p>
                  )}
                  <div className="flex-1 mb-2">
                    <h3 className="font-semibold mb-1 line-clamp-2" style={{ fontSize: titleFontSize, color: titleColor }}>{p.title}</h3>
                    {p.carClass && (
                      <span className="inline-block bg-black/80 text-white text-[10px] font-bold px-2 py-0.5 rounded">{p.carClass}</span>
                    )}
                  </div>
                  {settings.showPrice && (
                    p.price > 0 && retailDiscountPct(p) > 0 ? (
                      <div className="mb-1">
                        <div className="flex items-baseline gap-1.5 flex-wrap">
                          <span className="line-through" style={{ fontSize: metaFontSize, color: oldPriceColor }}>{formatRand(p.price)}</span>
                          <span className="font-bold" style={{ fontSize: metaFontSize, color: discountColor }}>
                            -{Number.isInteger(retailDiscountPct(p)) ? retailDiscountPct(p) : retailDiscountPct(p).toFixed(1)}%
                          </span>
                        </div>
                        <p className="font-bold" style={{ fontSize: priceFontSize, color: priceColor }}>{formatRand(sellingPrice(p))}</p>
                      </div>
                    ) : (
                      <p className="font-bold mb-1" style={{ fontSize: priceFontSize, color: priceColor }}>
                        {p.price > 0 ? formatRand(p.price) : 'POA'}
                      </p>
                    )
                  )}
                  {showStockQty && (!p.isPreOrder || p.quantity <= 0) && (
                    <p className="text-xs font-medium mb-2" style={{ color: p.quantity > 0 ? stockColor : soldOutColor }}>
                      {p.quantity > 0 ? `${p.quantity} in stock` : 'Sold Out'}
                    </p>
                  )}
                  {settings.showAddToCart && (
                    <div className="mt-auto">
                      {/* Sold Out wins over Pre Order — a 0-qty product is never purchasable,
                          whatever its pre-order flag. */}
                      {p.quantity <= 0 ? (
                        <button
                          disabled
                          className="block w-full text-center font-semibold py-2 px-3 rounded text-sm bg-gray-300 text-gray-500 cursor-not-allowed"
                        >
                          Sold Out
                        </button>
                      ) : p.isPreOrder ? (
                        <a
                          href={productUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="block w-full text-center font-semibold py-2 px-3 rounded text-sm bg-orange-500 text-white hover:bg-orange-600 transition-colors"
                        >
                          Book for Next Shipment
                        </a>
                      ) : (
                        <>
                          <div className="flex items-center justify-center gap-2 mb-2">
                            <button
                              type="button"
                              onClick={() => setQty(p.id, getQty(p.id) - 1)}
                              className="w-7 h-7 rounded border border-gray-300 text-gray-700 font-bold hover:bg-gray-100 flex items-center justify-center text-base leading-none"
                            >−</button>
                            <span className="w-6 text-center text-sm font-semibold">{getQty(p.id)}</span>
                            <button
                              type="button"
                              onClick={() => setQty(p.id, getQty(p.id) + 1)}
                              className="w-7 h-7 rounded border border-gray-300 text-gray-700 font-bold hover:bg-gray-100 flex items-center justify-center text-base leading-none"
                            >+</button>
                          </div>
                          <button
                            onClick={() => handleAddToCart(p)}
                            className={`block w-full text-center font-semibold py-2 px-3 rounded text-sm transition-all duration-300 ${
                              addedId === p.id
                                ? 'bg-green-600 text-white scale-95'
                                : 'bg-red-600 text-white hover:bg-red-700'
                            }`}
                          >
                            {addedId === p.id ? '✓ Added!' : 'Add to Cart'}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
              )
            })}
          </div>
          </>
        )}
      </div>

      {/* Full-size image popup — click anywhere to close */}
      {zoomedImage && (
        <div
          className="fixed inset-0 z-[9999] bg-black/85 flex items-center justify-center cursor-zoom-out"
          onClick={() => setZoomedImage(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={zoomedImage.url}
            alt={zoomedImage.alt}
            className="max-w-[90vw] max-h-[90vh] object-contain rounded shadow-2xl"
            onClick={() => setZoomedImage(null)}
          />
        </div>
      )}
    </div>
  )
}

// ─── Latest Arrivals / Landing Soon / Specials Slider ─────────────────────────
// One slider, three feeds: Latest Arrivals reads /api/latest-arrivals, Landing Soon
// reads /api/landing-soon, Specials reads /api/specials. Everything else — layout,
// settings, colours — is identical.
function ProductSliderLive({
  endpoint,
  defaultHeading,
  emptyText,
  defaultDaysVisible,
  showDiscount = false,
  settings,
  content,
  containerStyle,
}: {
  endpoint: string
  defaultHeading: string
  emptyText: string
  defaultDaysVisible: number
  showDiscount?: boolean
  settings: Record<string, any>
  content: string
  containerStyle: React.CSSProperties
}) {
  const [items, setItems] = useState<any[]>([])
  const [paused, setPaused] = useState(false)
  const sliderRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    fetch(endpoint)
      .then(r => r.json())
      .then((data: any[]) => {
        if (!Array.isArray(data)) return
        // 0 (or blank) means never expire — used by Specials, which stay up until the
        // product's Specials toggle is switched off.
        const days = Number(settings.daysVisible ?? defaultDaysVisible)
        if (!(days > 0)) { setItems(data); return }
        const cutoff = Date.now() - days * 86400000
        setItems(data.filter(item => new Date(item.addedAt).getTime() >= cutoff))
      })
      .catch(() => {})
  }, [endpoint, defaultDaysVisible, settings.daysVisible])

  const cardSizeMap: Record<string, { w: string; imgH: string }> = {
    small:  { w: '160px', imgH: '140px' },
    medium: { w: '220px', imgH: '200px' },
    large:  { w: '280px', imgH: '260px' },
    xlarge: { w: '360px', imgH: '340px' },
  }
  const cs = cardSizeMap[String(settings.cardSize || 'small')] ?? cardSizeMap.small

  const scroll = (dir: 'left' | 'right') => {
    const el = sliderRef.current
    if (!el) return
    const amount = dir === 'right' ? el.clientWidth * 0.8 : -(el.clientWidth * 0.8)
    el.scrollBy({ left: amount, behavior: 'smooth' })
  }

  // Auto-slide: 0 = off, 1 = one card every 10.5s (slowest) … 10 = one card every 6s
  // (fastest). Pauses while the cursor is over the slider so it can't fight the user.
  const autoSpeed = Math.max(0, Math.min(10, Number(settings.autoSpeed ?? 0)))
  // Does one set of cards overflow the row? Until it does there is nothing to scroll,
  // so the slider sits still and shows each card once.
  const [overflows, setOverflows] = useState(false)
  useEffect(() => {
    const el = sliderRef.current
    if (!el || items.length === 0) return
    const measure = () => {
      const first = el.children[0] as HTMLElement | undefined
      const last = el.children[items.length - 1] as HTMLElement | undefined
      if (!first || !last) return
      // One set's width, trailing gap included — the same figure whether or not the
      // copy is rendered, so the answer cannot flip-flop once the copy appears.
      const setW = last.offsetLeft + last.offsetWidth + 16 - first.offsetLeft
      setOverflows(setW > el.clientWidth + 16)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [items.length])
  // Looping renders the cards twice so the loop never runs out of track; once we pass
  // the first set we rewind by exactly one set width, invisible because the content
  // beyond it is identical. Only when the cards overflow the row, though: with three
  // specials and room for five, the copy sat right beside the originals and every card
  // showed twice.
  const loop = autoSpeed > 0 && overflows
  const loopItems = loop ? [...items, ...items] : items
  // Glides continuously rather than jumping a card at a time — a step every few
  // seconds reads as a broken slider, not a moving one. Speed sets how long one
  // card takes to travel its own width: (22 - speed) / 2 seconds.
  useEffect(() => {
    if (!loop || paused || items.length === 0) return
    const el = sliderRef.current
    if (!el) return
    const secsPerCard = (22 - autoSpeed) / 2
    let raf = 0
    let last = 0
    let pos = el.scrollLeft
    let written = el.scrollLeft
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      if (!last) { last = now; return }
      const dt = (now - last) / 1000
      last = now
      const first = el.children[0] as HTMLElement | undefined
      const firstDup = el.children[items.length] as HTMLElement | undefined
      if (!first) return
      // An arrow click or a manual drag moves scrollLeft out from under us —
      // pick up from wherever it actually is instead of yanking it back.
      if (Math.abs(el.scrollLeft - written) > 1) pos = el.scrollLeft
      // offsetLeft of the duplicate set's first card gives the exact set width,
      // gaps included — safer than halving scrollWidth.
      const setW = firstDup ? firstDup.offsetLeft - first.offsetLeft : 0
      pos += ((first.offsetWidth + 16) / secsPerCard) * dt
      if (setW > 0 && pos >= setW) pos -= setW
      el.scrollLeft = pos
      written = el.scrollLeft
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [loop, autoSpeed, paused, items.length])

  const fmtPrice = (p: number) =>
    `R ${Number(p).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`

  const bgColor = String(settings.bgColor || '#111111')
  const cardBg = String(settings.cardBgColor || '#1a1a1a')
  const titleColor = String(settings.titleColor || '#ffffff')
  const priceColor = String(settings.priceColor || '#ef4444')
  const descColor = String(settings.descColor || '#9ca3af')
  const titleSize = String(settings.titleSize || '13')
  const priceSize = String(settings.priceSize || '16')
  const headerColor = String(settings.headerColor || '#ffffff')
  const headerSize = String(settings.headerSize || '28')
  const accentColor = String(settings.accentColor || '#C41230')
  const discountColor = String(settings.discountColor || '#f59e0b')
  const discountedPriceColor = String(settings.discountedPriceColor || '#22c55e')

  return (
    <div style={{ ...containerStyle, backgroundColor: bgColor, position: 'relative' }}>
      <div className="container mx-auto">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <h2 style={{ color: headerColor, fontSize: `${headerSize}px`, fontWeight: 700 }}>
            {content || defaultHeading}
          </h2>
          <div className="flex gap-2">
            <button
              onClick={() => scroll('left')}
              className="w-9 h-9 rounded-full flex items-center justify-center transition-opacity hover:opacity-80"
              style={{ background: accentColor, color: '#fff' }}
            >‹</button>
            <button
              onClick={() => scroll('right')}
              className="w-9 h-9 rounded-full flex items-center justify-center transition-opacity hover:opacity-80"
              style={{ background: accentColor, color: '#fff' }}
            >›</button>
          </div>
        </div>

        {items.length === 0 ? (
          <p style={{ color: descColor, fontSize: '14px' }}>{emptyText}</p>
        ) : (
          // Snap must be off while auto-sliding, or it drags every sub-pixel scroll
          // back to the nearest card and the slider sits still.
          <div
            ref={sliderRef}
            className="flex gap-4 overflow-x-auto pb-2"
            style={{ scrollSnapType: loop ? 'none' : 'x mandatory', scrollbarWidth: 'none' }}
            onMouseEnter={() => setPaused(true)}
            onMouseLeave={() => setPaused(false)}
          >
            {loopItems.map((item, i) => (
              <Link
                key={`${item.id}-${i}`}
                href={item.productId ? `/product/${item.productId}` : `/products`}
                className="flex-none hover:opacity-90 transition-opacity"
                style={{ width: cs.w, scrollSnapAlign: 'start' }}
              >
                <div
                  className="rounded-xl overflow-hidden"
                  style={{ background: cardBg, border: `1px solid rgba(255,255,255,0.06)` }}
                >
                  {/* Image */}
                  <div
                    className="flex items-center justify-center overflow-hidden"
                    style={{ height: cs.imgH, background: 'rgba(255,255,255,0.04)' }}
                  >
                    {item.imageUrl ? (
                      <img src={item.imageUrl} alt={item.title} className="w-full h-full object-contain p-2" />
                    ) : (
                      <span className="text-4xl">🏎️</span>
                    )}
                  </div>
                  {/* Accent bar */}
                  <div style={{ height: '3px', background: accentColor }} />
                  {/* Details */}
                  <div className="p-2.5">
                    <p className="font-semibold leading-snug line-clamp-2 mb-1"
                      style={{ color: titleColor, fontSize: `${titleSize}px` }}>
                      {item.title}
                    </p>
                    {/* Specials show retail struck through, the discount %, and the new price.
                        Latest Arrivals shows the plain price only. */}
                    {(() => {
                      const retail = Number(item.price) || 0
                      const pct = Math.max(0, Math.min(100, Number(item.discountPct) || 0))
                      // No compareAtPrice "was" fallback here: on R66Slot that field is the
                      // internal Average Cost, and the public feeds never serve it.
                      if (!showDiscount || !pct) {
                        return (
                          <p className="font-bold mb-1.5" style={{ color: priceColor, fontSize: `${priceSize}px` }}>
                            {fmtPrice(retail)}
                          </p>
                        )
                      }
                      const was = retail
                      const now = Math.round(retail * (1 - pct / 100) * 100) / 100
                      return (
                        <div className="mb-1.5">
                          <div className="flex items-baseline gap-1.5 flex-wrap">
                            <p className="line-through" style={{ color: priceColor, fontSize: `${Math.max(10, Number(priceSize) - 4)}px` }}>
                              {fmtPrice(was)}
                            </p>
                            <span className="font-bold" style={{ color: discountColor, fontSize: `${Math.max(10, Number(priceSize) - 4)}px` }}>
                              -{Number.isInteger(pct) ? pct : pct.toFixed(1)}%
                            </span>
                          </div>
                          <p className="font-bold" style={{ color: discountedPriceColor, fontSize: `${priceSize}px` }}>
                            {fmtPrice(now)}
                          </p>
                        </div>
                      )
                    })()}
                    {item.quantity > 0 ? (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                        style={{ background: 'rgba(34,197,94,0.15)', color: '#22c55e' }}>
                        {item.quantity} in stock
                      </span>
                    ) : (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                        style={{ background: 'rgba(239,68,68,0.15)', color: '#ef4444' }}>
                        Pre Sold Out
                      </span>
                    )}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

const BookingFormWidget = dynamic(() => import('./booking-form-widget'), { ssr: false })

interface ComponentRendererProps {
  component: PageComponent
}

export function ComponentRenderer({ component }: ComponentRendererProps) {
  const { type, content, styles, settings, children } = component
  const animation = (settings.animation as AnimationType) || 'none'
  const animDuration = parseFloat(String(settings.animationDuration || '0.6'))
  const animDelay = parseFloat(String(settings.animationDelay || '0'))

  // Apply rotation for absolute-positioned components
  const wrapperStyle: React.CSSProperties | undefined =
    component.positionMode === 'absolute' && component.position?.rotation
      ? { transform: `rotate(${component.position.rotation}deg)` }
      : undefined

  // Compute opacity values
  const componentOpacity = styles.opacity ? parseInt(styles.opacity) / 100 : 1
  const bgOpacity = styles.backgroundOpacity ? parseInt(styles.backgroundOpacity) / 100 : 1
  const textOpacity = styles.textOpacity ? parseInt(styles.textOpacity) / 100 : 1

  // Helper to apply opacity to hex color
  const applyOpacity = (color: string | undefined, opacity: number): string | undefined => {
    if (!color || opacity >= 1) return color
    if (color.startsWith('#') && color.length === 7) {
      const alphaHex = Math.round(opacity * 255).toString(16).padStart(2, '0')
      return color + alphaHex
    }
    return color
  }

  // Convert styles object to inline CSS
  const containerStyle: React.CSSProperties = {
    opacity: componentOpacity < 1 ? componentOpacity : undefined,
    backgroundColor: applyOpacity(styles.backgroundColor, bgOpacity) || 'transparent',
    color: applyOpacity(styles.textColor, textOpacity) || 'inherit',
    paddingTop: styles.paddingTop || styles.padding || '0px',
    paddingBottom: styles.paddingBottom || styles.padding || '0px',
    paddingLeft: styles.paddingLeft || styles.padding || '16px',
    paddingRight: styles.paddingRight || styles.padding || '16px',
    marginTop: styles.marginTop || styles.margin || '0px',
    marginBottom: styles.marginBottom || styles.margin || '0px',
    marginLeft: styles.marginLeft || styles.margin || 'auto',
    marginRight: styles.marginRight || styles.margin || 'auto',
    textAlign: styles.textAlign as any,
    maxWidth: styles.maxWidth || '100%',
    minHeight: styles.minHeight,
    borderRadius: styles.borderRadius,
    border: styles.border,
    boxShadow: styles.boxShadow,
    // Layout mode styles
    display: styles.display as any,
    flexDirection: styles.flexDirection as any,
    justifyContent: styles.justifyContent as any,
    alignItems: styles.alignItems as any,
    gap: styles.gap,
    width: styles.width,
    height: styles.height,
  }

  const rendered = (() => { switch (type) {
    case 'header': {
      const logoText = (settings.logoText as string) || 'R66SLOT'
      const menuItemsStr = (settings.menuItems as string) || 'Products,Brands,About,Contact'
      const menuLinksStr = (settings.menuLinks as string) || '/products,/brands,/about,/contact'
      const menuItems = menuItemsStr.split(',').map(s => s.trim())
      const menuLinks = menuLinksStr.split(',').map(s => s.trim())
      const bgColor = styles.backgroundColor || '#1F2937'
      const iconColor = styles.textColor || '#FFFFFF'
      return (
        <header style={{
          backgroundColor: bgColor,
          height: styles.height || '64px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 24px',
          color: iconColor,
          width: '100%',
        }}>
          <Link href="/" style={{ textDecoration: 'none' }}>
            <div style={{ fontSize: '24px', fontWeight: 700 }}>
              <span style={{ color: '#ffffff' }}>{logoText.substring(0, 3)}</span>
              <span style={{ color: '#DC2626' }}>{logoText.substring(3)}</span>
            </div>
          </Link>
          <nav style={{ display: 'flex', alignItems: 'center', gap: '24px' }}>
            {menuItems.map((item, i) => (
              <Link
                key={i}
                href={menuLinks[i] || '#'}
                style={{ color: iconColor, fontSize: '14px', textDecoration: 'none', opacity: 0.9 }}
              >
                {item}
              </Link>
            ))}
          </nav>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            {/* Search */}
            <Link href="/products" aria-label="Search" style={{ color: iconColor, display: 'flex', padding: '8px' }}>
              <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
            </Link>
            {/* Account */}
            <Link href="/account" aria-label="Account" style={{ color: iconColor, display: 'flex', padding: '8px' }}>
              <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
            </Link>
            {/* Cart */}
            <Link href="/cart" aria-label="Cart" style={{ color: iconColor, display: 'flex', padding: '8px' }}>
              <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>
            </Link>
          </div>
        </header>
      )
    }

    case 'text': {
      const textSizeMap: Record<string, string> = {
        xs: '0.75rem', sm: '0.875rem', base: '1rem', lg: '1.125rem',
        xl: '1.25rem', '2xl': '1.5rem', '3xl': '1.875rem', '4xl': '2.25rem',
      }
      const textInlineStyle: React.CSSProperties = {
        fontSize: settings.textSize ? textSizeMap[settings.textSize as string] : undefined,
        color: (settings.textColor as string) || undefined,
        textAlign: (settings.textAlign as React.CSSProperties['textAlign']) || undefined,
        fontWeight: settings.textWeight === 'bold' ? 'bold' : undefined,
        fontStyle: settings.textItalic ? 'italic' : undefined,
      }
      return (
        <div style={containerStyle}>
          <div
            className="container mx-auto r66-text-block"
            style={textInlineStyle}
            dangerouslySetInnerHTML={{ __html: content }}
          />
        </div>
      )
    }

    case 'image': {
      const isFreeformImg = component.positionMode === 'absolute'
      const imgFit = (settings.objectFit as string) || 'cover'
      const imgPos = (settings.objectPosition as string) || 'center center'
      const imgWidth = styles.width || '100%'
      const imgHeight = isFreeformImg ? '100%' : (styles.height || 'auto')

      const imageElement = settings.imageUrl ? (
        <img
          src={settings.imageUrl as string}
          alt={(settings.alt as string) || ''}
          className={isFreeformImg ? 'w-full h-full' : ''}
          style={{
            objectFit: imgFit as any,
            objectPosition: imgPos,
            width: isFreeformImg ? '100%' : imgWidth,
            height: imgHeight,
            maxWidth: '100%',
            display: 'block',
          }}
        />
      ) : (
        <div className="bg-gray-200 flex items-center justify-center p-12">
          <p className="text-gray-500">No image selected</p>
        </div>
      )

      // For freeform images, render directly without container wrappers
      // to allow proper percentage-based sizing from parent
      if (isFreeformImg) {
        return settings.link ? (
          <a href={settings.link as string} target="_blank" rel="noopener noreferrer" className="block w-full h-full">
            {imageElement}
          </a>
        ) : (
          imageElement
        )
      }

      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            {settings.link ? (
              <a href={settings.link as string} target="_blank" rel="noopener noreferrer">
                {imageElement}
              </a>
            ) : settings.imageUrl ? (
              <ImageWithZoom
                src={settings.imageUrl as string}
                alt={(settings.alt as string) || ''}
                imgStyle={{
                  objectFit: imgFit as any,
                  objectPosition: imgPos,
                  width: imgWidth,
                  height: imgHeight,
                  maxWidth: '100%',
                  display: 'block',
                }}
              />
            ) : (
              imageElement
            )}
          </div>
        </div>
      )
    }

    case 'button': {
      const btnAlignment = styles.textAlign || 'left'
      const btnJustifyClass =
        btnAlignment === 'center'
          ? 'justify-center'
          : btnAlignment === 'right'
          ? 'justify-end'
          : 'justify-start'
      const btnVariant = (settings.variant as string) || 'primary'
      const btnSize = (settings.size as string) || 'medium'
      const btnShape = (settings.shape as string) || 'rounded'
      const btnIcon = (settings.icon as string) || ''
      const btnIconPos = (settings.iconPosition as string) || 'right'
      const btnFullWidth = !!settings.fullWidth
      const btnNewTab = !!settings.openInNewTab
      // Freeform buttons fill their container so the editor size is preserved on the live site
      const isFreeformBtn = component.positionMode === 'absolute'
      const btnMinWidth = (settings.minWidth as string) || ''

      const variantClasses: Record<string, string> = {
        primary: 'bg-primary text-black hover:brightness-110',
        secondary: 'bg-gray-800 text-white hover:bg-gray-700',
        outline: 'border-2 border-gray-800 text-gray-800 bg-transparent hover:bg-gray-800 hover:text-white',
        ghost: 'text-gray-800 bg-gray-100 hover:bg-gray-200',
        danger: 'bg-red-600 text-white hover:bg-red-700',
        success: 'bg-green-600 text-white hover:bg-green-700',
      }
      const sizeClasses: Record<string, string> = {
        small: 'py-1.5 px-4 text-sm',
        medium: 'py-3 px-8 text-base',
        large: 'py-4 px-10 text-lg',
      }
      const shapeClasses: Record<string, string> = {
        rounded: 'rounded-lg',
        pill: 'rounded-full',
        square: 'rounded-none',
      }

      return (
        <div style={containerStyle}>
          <div className={`${isFreeformBtn ? 'w-full h-full' : `container mx-auto flex ${btnJustifyClass}`}`}>
            <Link
              href={(settings.link as string) || '#'}
              target={btnNewTab ? '_blank' : undefined}
              rel={btnNewTab ? 'noopener noreferrer' : undefined}
              className={`inline-flex items-center justify-center gap-2 font-bold transition-all no-underline ${variantClasses[btnVariant] || variantClasses.primary} ${sizeClasses[btnSize] || sizeClasses.medium} ${shapeClasses[btnShape] || shapeClasses.rounded} ${btnFullWidth || isFreeformBtn ? 'w-full' : ''}`}
              style={btnMinWidth ? { minWidth: btnMinWidth } : undefined}
            >
              {btnIcon && btnIconPos === 'left' && <span>{btnIcon}</span>}
              {content || 'Button'}
              {btnIcon && btnIconPos === 'right' && <span>{btnIcon}</span>}
            </Link>
          </div>
        </div>
      )
    }

    case 'hero': {
      const heroHasImage = settings.imageUrl && (settings.imageUrl as string).trim() !== ''
      const overlayOpacity = typeof settings.overlayOpacity === 'number' ? settings.overlayOpacity : 0.5
      const heroHeight = typeof settings.heroHeight === 'number' ? settings.heroHeight : 400
      const heroImageFit = (settings.heroImageFit as string) || 'cover'
      const heroImagePosition = (settings.heroImagePosition as string) || 'center'

      return (
        <section
          style={{
            // Hero is always full-width edge-to-edge — override containerStyle padding/margin
            opacity: containerStyle.opacity,
            backgroundColor: (containerStyle.backgroundColor !== 'transparent' ? containerStyle.backgroundColor : undefined) || (heroHasImage ? undefined : '#1f2937'),
            color: containerStyle.color,
            backgroundImage: heroHasImage ? `url("${settings.imageUrl}")` : undefined,
            backgroundSize: heroImageFit === 'contain' ? 'contain' : heroImageFit === 'stretch' ? '100% 100%' : 'cover',
            backgroundPosition: heroImagePosition,
            backgroundRepeat: 'no-repeat',
            position: 'relative',
            width: '100%',
            height: `${heroHeight}px`,
            overflow: 'hidden',
            padding: 0,
            margin: 0,
            maxWidth: 'none',
            boxSizing: 'border-box',
          }}
        >
          {heroHasImage && (
            <div style={{ position: 'absolute', inset: 0, backgroundColor: `rgba(0,0,0,${overlayOpacity})` }} />
          )}

          {/* Hero content — stacked layout, centred by alignment setting */}
          {(settings.title || settings.subtitle || settings.buttonText || settings.secondaryButtonText) && (
            <div className={`relative z-10 flex flex-col h-full px-6 py-8 ${
              settings.alignment === 'center' ? 'items-center justify-center text-center' :
              settings.alignment === 'right' ? 'items-end justify-center text-right' :
              'items-start justify-center'
            }`}>
              {settings.title && (
                <h1 className="text-3xl sm:text-4xl md:text-6xl font-bold mb-4 leading-tight">
                  {String(settings.title)}
                </h1>
              )}
              {settings.subtitle && (
                <p className="text-base sm:text-lg md:text-xl opacity-90 mb-6 max-w-2xl">
                  {String(settings.subtitle)}
                </p>
              )}
              {(settings.buttonText || settings.secondaryButtonText) && (
                <div className="flex flex-col sm:flex-row gap-3 flex-wrap">
                  {settings.buttonText && (
                    <Button size="lg" className="bg-primary hover:bg-primary-dark text-white" asChild>
                      <Link href={(settings.buttonLink as string) || '#'}>{String(settings.buttonText)}</Link>
                    </Button>
                  )}
                  {settings.secondaryButtonText && (
                    <Button size="lg" variant="outline" className="bg-transparent text-white border-white hover:bg-white hover:text-secondary" asChild>
                      <Link href={(settings.secondaryButtonLink as string) || '#'}>{String(settings.secondaryButtonText)}</Link>
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      )
    }

    case 'two-column':
      return (
        <section style={containerStyle}>
          <div className="container mx-auto">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
              {children?.slice(0, 2).map((child) => {
                const imgFitTC = (child.settings.objectFit as string) || 'cover'
                const colContent = (
                  <div key={child.id}>
                    {(child.settings.imageUrl as string) && (
                      <div className="mb-3 overflow-hidden rounded-lg">
                        <img
                          src={child.settings.imageUrl as string}
                          alt={(child.settings.alt as string) || ''}
                          className="rounded-lg"
                          style={{
                            width: child.styles?.width || '100%',
                            height: child.styles?.height || 'auto',
                            objectFit: imgFitTC as any,
                            objectPosition: (child.settings.objectPosition as string) || 'center center',
                            maxWidth: '100%',
                            maxHeight: imgFitTC === 'contain' ? '300px' : undefined,
                          }}
                        />
                      </div>
                    )}
                    <div dangerouslySetInnerHTML={{ __html: child.content }} />
                  </div>
                )
                if (child.settings.link) {
                  return <Link key={child.id} href={child.settings.link as string} className="block no-underline text-inherit hover:opacity-80 transition-opacity">{colContent}</Link>
                }
                return colContent
              })}
            </div>
          </div>
        </section>
      )

    case 'three-column':
      return (
        <section style={containerStyle}>
          <div className="container mx-auto">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              {children?.map((child) => {
                const imgFit3C = (child.settings.objectFit as string) || 'cover'
                const colContent = (
                  <div
                    key={child.id}
                    style={{ textAlign: (child.styles?.textAlign as any) || 'left' }}
                  >
                    {child.settings.icon && (
                      <div className="inline-flex items-center justify-center w-16 h-16 bg-primary text-white rounded-full mb-4 text-2xl">
                        {child.settings.icon}
                      </div>
                    )}
                    {(child.settings.imageUrl as string) && (
                      <div className="mb-3 overflow-hidden rounded-lg">
                        <img
                          src={child.settings.imageUrl as string}
                          alt={(child.settings.alt as string) || ''}
                          className="rounded-lg"
                          style={{
                            width: child.styles?.width || '100%',
                            height: child.styles?.height || 'auto',
                            objectFit: imgFit3C as any,
                            objectPosition: (child.settings.objectPosition as string) || 'center center',
                            maxWidth: '100%',
                            maxHeight: imgFit3C === 'contain' ? '300px' : undefined,
                          }}
                        />
                      </div>
                    )}
                    <div dangerouslySetInnerHTML={{ __html: child.content }} />
                  </div>
                )
                if (child.settings.link) {
                  return <Link key={child.id} href={child.settings.link as string} className="block no-underline text-inherit hover:opacity-80 transition-opacity">{colContent}</Link>
                }
                return colContent
              })}
            </div>
          </div>
        </section>
      )

    case 'columns': {
      const colCount = (settings.columns as number) || 2
      const colTablet = (settings.columnsTablet as number) || colCount
      const colMobile = (settings.columnsMobile as number) || Math.min(2, colCount)
      const colCls = `colg-${colCount}d${colTablet}t${colMobile}m`
      const colStyle = `.${colCls}{display:grid;grid-template-columns:repeat(${colCount},minmax(0,1fr));gap:1.5rem}@media(max-width:1023px){.${colCls}{grid-template-columns:repeat(${colTablet},minmax(0,1fr))}}@media(max-width:639px){.${colCls}{grid-template-columns:repeat(${colMobile},minmax(0,1fr));gap:0.75rem}}`
      const colBgUrl = (settings.bgImageUrl as string) || ''
      const colBgSize = (settings.bgImageSize as string) || 'cover'
      const colBgPos = (settings.bgImagePosition as string) || 'center center'
      const colOverlay = (settings.bgOverlayOpacity as number) ?? 0
      const hasColBg = colBgUrl.trim() !== ''
      const colContainerStyle: React.CSSProperties = {
        ...containerStyle,
        ...(hasColBg ? {
          backgroundImage: `url("${colBgUrl}")`,
          backgroundSize: colBgSize,
          backgroundPosition: colBgPos,
          backgroundRepeat: 'no-repeat',
          position: 'relative',
        } : {}),
      }
      return (
        <section style={colContainerStyle}>
          <style>{colStyle}</style>
          {hasColBg && colOverlay > 0 && (
            <div style={{ position: 'absolute', inset: 0, backgroundColor: `rgba(0,0,0,${colOverlay})`, borderRadius: colContainerStyle.borderRadius }} />
          )}
          <div className="w-full max-w-screen-xl mx-auto px-4" style={{ position: hasColBg ? 'relative' : undefined, zIndex: hasColBg ? 1 : undefined }}>
            <div className={colCls}>
              {children?.slice(0, colCount).map((child) => {
                const imgFitCol = (child.settings.objectFit as string) || 'cover'
                // Per-viewport sizes (mobile < 640px, tablet 640-1024px, desktop > 1024px)
                const imgWidth = (child.settings.imageWidth as string) || (child.styles?.width as string) || ''
                const imgHeight = (child.settings.imageHeight as string) || (child.styles?.height as string) || ''
                const imgWidthTablet = (child.settings.imageWidthTablet as string) || imgWidth
                const imgHeightTablet = (child.settings.imageHeightTablet as string) || imgHeight
                const imgWidthMobile = (child.settings.imageWidthMobile as string) || imgWidth
                const imgHeightMobile = (child.settings.imageHeightMobile as string) || imgHeight
                const hasVpSizes = (child.settings.imageWidthMobile as string) || (child.settings.imageHeightMobile as string) || (child.settings.imageWidthTablet as string) || (child.settings.imageHeightTablet as string)
                const colTextAlign = (child.styles?.textAlign as string) || 'left'
                const colFlexAlign = colTextAlign === 'center' ? 'center' : colTextAlign === 'right' ? 'flex-end' : 'flex-start'
                const imgWrapperId = `cimg-${child.id}`
                const colContent = (
                  <div
                    key={child.id}
                    className="min-w-0 overflow-hidden"
                    style={{ display: 'flex', flexDirection: 'column', alignItems: colFlexAlign }}
                  >
                    {child.settings.icon && (
                      <div className="inline-flex items-center justify-center w-16 h-16 bg-primary text-white rounded-full mb-4 text-2xl">
                        {child.settings.icon}
                      </div>
                    )}
                    {(child.settings.imageUrl as string) && (
                      <>
                        {hasVpSizes && (
                          <style>{`
                            #${imgWrapperId} { ${imgWidth ? `width:${imgWidth};` : ''} ${imgHeight ? `height:${imgHeight};` : ''} }
                            @media (max-width: 639px) { #${imgWrapperId} { ${imgWidthMobile ? `width:${imgWidthMobile};` : ''} ${imgHeightMobile ? `height:${imgHeightMobile};` : ''} } }
                            @media (min-width: 640px) and (max-width: 1023px) { #${imgWrapperId} { ${imgWidthTablet ? `width:${imgWidthTablet};` : ''} ${imgHeightTablet ? `height:${imgHeightTablet};` : ''} } }
                          `}</style>
                        )}
                        <div
                          id={imgWrapperId}
                          className="mb-3 overflow-hidden rounded-lg"
                          style={hasVpSizes ? { maxWidth: '100%' } : {
                            ...(imgHeight ? { height: imgHeight } : {}),
                            ...(imgWidth ? { width: imgWidth, maxWidth: '100%' } : { alignSelf: 'stretch' }),
                          }}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={child.settings.imageUrl as string}
                            alt={(child.settings.alt as string) || ''}
                            className={`rounded-lg ${imgWidth ? '' : 'w-full'} ${imgHeight ? 'h-full' : 'h-auto'}`}
                            style={{
                              objectFit: imgFitCol as any,
                              objectPosition: (child.settings.objectPosition as string) || 'center center',
                              ...(imgWidth ? { width: '100%' } : {}),
                            }}
                          />
                        </div>
                      </>
                    )}
                    <div style={{ textAlign: colTextAlign as any, alignSelf: 'stretch' }} dangerouslySetInnerHTML={{ __html: child.content }} />
                  </div>
                )
                if (child.settings.link) {
                  return (
                    <Link key={child.id} href={child.settings.link as string} className="block no-underline text-inherit hover:opacity-80 transition-opacity">
                      {colContent}
                    </Link>
                  )
                }
                return colContent
              })}
            </div>
          </div>
        </section>
      )
    }

    case 'card':
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <div className={`grid grid-cols-1 md:grid-cols-${settings.columns || 3} gap-6`}>
              {children?.map((card) => (
                <div key={card.id} className="bg-white rounded-lg shadow-md p-6">
                  <div dangerouslySetInnerHTML={{ __html: card.content }} />
                </div>
              ))}
            </div>
          </div>
        </div>
      )

    case 'divider': {
      const divBgUrl = (settings.bgImageUrl as string) || ''
      const divOverlay = (settings.bgOverlayOpacity as number) ?? 0
      const hasDivBg = divBgUrl.trim() !== ''
      const divContainerStyle: React.CSSProperties = {
        ...containerStyle,
        ...(hasDivBg ? {
          backgroundImage: `url("${divBgUrl}")`,
          backgroundSize: (settings.bgImageSize as string) || 'cover',
          backgroundPosition: (settings.bgImagePosition as string) || 'center center',
          backgroundRepeat: 'no-repeat',
          position: 'relative',
        } : {}),
      }
      return (
        <div style={divContainerStyle}>
          {hasDivBg && divOverlay > 0 && (
            <div style={{ position: 'absolute', inset: 0, backgroundColor: `rgba(0,0,0,${divOverlay})` }} />
          )}
          <div className="container mx-auto" style={{ position: hasDivBg ? 'relative' : undefined, zIndex: hasDivBg ? 1 : undefined }}>
            <hr
              style={{
                borderTop: `${settings.thickness || '1px'} ${settings.style || 'solid'} ${settings.color || '#e5e7eb'}`,
              }}
            />
          </div>
        </div>
      )
    }

    case 'video':
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            {settings.videoUrl ? (
              <div className="aspect-video">
                <iframe
                  src={settings.videoUrl as string}
                  className="w-full h-full"
                  allowFullScreen
                  title={(settings.title as string) || 'Video'}
                />
              </div>
            ) : (
              <div className="aspect-video bg-gray-200 flex items-center justify-center">
                <p className="text-gray-500">No video URL provided</p>
              </div>
            )}
          </div>
        </div>
      )

    case 'quote':
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <blockquote className="text-2xl italic font-serif border-l-4 border-primary pl-6 py-4">
              {content}
              {settings.author && (
                <footer className="text-base not-italic font-sans text-gray-600 mt-2">
                  — {String(settings.author)}
                </footer>
              )}
            </blockquote>
          </div>
        </div>
      )

    case 'icon-text':
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <div className="flex items-start gap-4">
              {settings.icon && <div className="text-4xl">{settings.icon}</div>}
              <div className="flex-1">
                <div dangerouslySetInnerHTML={{ __html: content }} />
              </div>
            </div>
          </div>
        </div>
      )

    case 'gallery': {
      const galleryMode = (settings.galleryMode as string) || 'square'
      // gallery-level background and overlay
      const rawBg = (styles && styles.backgroundImage) || ''
      const bgUrl = rawBg ? (String(rawBg).replace(/^url\(("|')?/, '').replace(/("|')?\)$/, '')) : ''
      const overlayOpacity = Number(styles?.backgroundOverlayOpacity ?? 0)

      return (
        <div style={containerStyle}>
          <div className="container mx-auto" style={{ position: 'relative' }}>
            {bgUrl && (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  backgroundImage: `url("${bgUrl}")`,
                  backgroundSize: styles?.backgroundSize || 'cover',
                  backgroundPosition: styles?.backgroundPosition || 'center',
                  zIndex: 0,
                }}
              />
            )}
            {overlayOpacity > 0 && (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  backgroundColor: 'rgba(0,0,0,' + overlayOpacity + ')',
                  zIndex: 1,
                }}
              />
            )}
            <div className={`grid grid-cols-2 md:grid-cols-${settings.columns || 3} gap-4`} style={{ position: 'relative', zIndex: 2 }}>
              {children?.map((image, index) => {
                const imgWidth = (image.styles?.width as string) || ''
                const imgHeight = (image.styles?.height as string) || ''

                const imgStyle: React.CSSProperties =
                  galleryMode === 'fixed'
                    ? { width: imgWidth || '300px', height: imgHeight || 'auto', objectFit: 'contain' as const }
                    : galleryMode === 'responsive'
                    ? { width: imgWidth || '100%', height: imgHeight || 'auto', maxHeight: '100%', objectFit: 'contain' as const, display: 'block' }
                    : { objectFit: 'cover' as const, width: '100%', height: '100%' }

                const containerClass =
                  galleryMode === 'square'
                    ? 'bg-gray-200 overflow-hidden rounded-lg'
                    : galleryMode === 'fixed'
                    ? 'bg-gray-200 overflow-hidden rounded-lg flex justify-center'
                    : 'bg-gray-200 overflow-hidden rounded-lg'

                const containerSizeStyle: React.CSSProperties =
                  galleryMode === 'square' ? { width: '200px', height: '200px' } : {}

                const imageContent = (
                  <>
                    {image.settings.imageUrl ? (
                      <img
                        src={image.settings.imageUrl as string}
                        alt={(image.settings.alt as string) || ''}
                        className="hero-image hover:scale-110 transition-transform"
                        style={imgStyle}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-gray-400" style={{ minHeight: '120px' }}>
                        Image {index + 1}
                      </div>
                    )}
                  </>
                )

                return image.settings.link ? (
                  <Link
                    key={image.id}
                    href={image.settings.link as string}
                    className={`${containerClass} block cursor-pointer hover:shadow-xl transition-shadow`}
                    style={containerSizeStyle}
                  >
                    {imageContent}
                  </Link>
                ) : (
                  <div
                    key={image.id}
                    className={containerClass}
                    style={containerSizeStyle}
                  >
                    {imageContent}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )
    }

    case 'product-grid':
      return (
        <ProductGridLive settings={settings} containerStyle={containerStyle} />
      )

    case 'product-card':
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <div className="inline-block bg-white rounded-lg shadow-md overflow-hidden hover:shadow-lg transition-shadow">
              <div className="aspect-square bg-gray-200 flex items-center justify-center">
                {settings.imageUrl ? (
                  <img src={settings.imageUrl as string} alt={content} className="w-full h-full object-cover" />
                ) : (
                  <span className="text-gray-400 text-6xl">🏎️</span>
                )}
              </div>
              <div className="p-4">
                <h3 className="font-semibold text-xl mb-2">{content}</h3>
                <p className="text-primary font-bold text-lg mb-3">{String(settings.price || '$99.99')}</p>
                {settings.showAddToCart && (
                  <button className="w-full bg-primary text-black font-semibold py-2 px-4 rounded hover:bg-primary/90">
                    Add to Cart
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )

    case 'product-carousel':
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <div className="relative">
              <h2 className="text-2xl font-bold mb-6">Featured Products</h2>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 overflow-x-auto">
                {Array.from({ length: (settings.productCount as number) || 6 }).map((_, i) => (
                  <div key={i} className="bg-white rounded-lg shadow-md overflow-hidden min-w-[150px]">
                    <div className="aspect-square bg-gray-200 flex items-center justify-center">
                      <span className="text-gray-400 text-3xl">🏎️</span>
                    </div>
                    <div className="p-3">
                      <h4 className="font-semibold text-sm mb-1">Product {i + 1}</h4>
                      <p className="text-primary font-bold text-sm">$99.99</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )

    case 'latest-arrivals':
      return (
        <ProductSliderLive
          endpoint="/api/latest-arrivals"
          defaultHeading="Latest Arrivals"
          emptyText="No recent arrivals."
          defaultDaysVisible={30}
          settings={settings}
          content={content}
          containerStyle={containerStyle}
        />
      )

    case 'landing-soon':
      return (
        <ProductSliderLive
          endpoint="/api/landing-soon"
          defaultHeading="Landing Soon"
          emptyText="Nothing landing right now."
          defaultDaysVisible={0}
          settings={settings}
          content={content}
          containerStyle={containerStyle}
        />
      )

    case 'specials':
      return (
        <ProductSliderLive
          endpoint="/api/specials"
          defaultHeading="Specials"
          emptyText="No specials right now."
          defaultDaysVisible={0}
          showDiscount
          settings={settings}
          content={content}
          containerStyle={containerStyle}
        />
      )

    case 'featured-product':
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <div className="grid md:grid-cols-2 gap-8 items-center">
              <div className="aspect-square bg-gray-700 rounded-lg flex items-center justify-center">
                {settings.imageUrl ? (
                  <img src={settings.imageUrl as string} alt={content} className="w-full h-full object-cover rounded-lg" />
                ) : (
                  <span className="text-gray-400 text-8xl">🏎️</span>
                )}
              </div>
              <div>
                <h2 className="text-4xl font-bold mb-4">{content}</h2>
                <p className="text-lg mb-6">{String(settings.description || 'Premium slot car collection')}</p>
                <p className="text-primary text-3xl font-bold mb-6">{String(settings.price || '$149.99')}</p>
                <button className="bg-primary text-black font-bold py-4 px-8 rounded-lg text-lg hover:bg-primary/90">
                  Add to Cart
                </button>
              </div>
            </div>
          </div>
        </div>
      )

    case 'add-to-cart':
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <button
              style={{
                backgroundColor: styles.backgroundColor || '#FFDD00',
                color: styles.textColor || '#000000',
                padding: styles.padding || '16px 32px',
                borderRadius: styles.borderRadius || '8px',
                fontSize: styles.fontSize || '18px',
                fontWeight: styles.fontWeight || 'bold',
                border: 'none',
                cursor: 'pointer',
              }}
              className="hover:opacity-90 transition-opacity"
            >
              {content || 'Add to Cart'}
            </button>
          </div>
        </div>
      )

    case 'price-display':
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <div>
              <span
                style={{
                  fontSize: styles.fontSize || '32px',
                  fontWeight: styles.fontWeight || 'bold',
                  color: styles.textColor || '#FFDD00',
                }}
              >
                {content || '$99.99'}
              </span>
              {settings.showDiscount && settings.originalPrice && (
                <span className="ml-3 text-gray-500 line-through text-xl">
                  {String(settings.originalPrice)}
                </span>
              )}
            </div>
          </div>
        </div>
      )

    case 'box': {
      const isFreeformBox = component.positionMode === 'absolute'
      return (
        <div
          style={{
            ...containerStyle,
            position: 'relative',
            overflow: 'hidden',
            width: isFreeformBox ? '100%' : (styles.width || '100%'),
            height: isFreeformBox ? '100%' : (styles.height || '300px'),
          }}
        >
          {children && children.length > 0 ? (
            children.map((child) => {
              if (child.type === 'image') {
                return (
                  <div key={child.id} style={{ position: 'absolute', inset: 0 }}>
                    {child.settings.imageUrl ? (
                      <img
                        src={child.settings.imageUrl as string}
                        alt={(child.settings.alt as string) || ''}
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: (child.settings.objectFit as string as any) || 'cover',
                          objectPosition: (child.settings.objectPosition as string) || 'center center',
                        }}
                      />
                    ) : null}
                  </div>
                )
              }
              return <ComponentRenderer key={child.id} component={child} />
            })
          ) : null}
        </div>
      )
    }

    case 'section': {
      const sectionTitle = (settings.sectionTitle as string) || ''
      const sectionSubtitle = (settings.sectionSubtitle as string) || ''
      // Split children into flow and absolute (freeform) children
      const flowChildren = children?.filter(c => c.positionMode !== 'absolute') || []
      const absoluteChildren = children?.filter(c => c.positionMode === 'absolute') || []
      const sectionHasOnlyImages = flowChildren.length > 0 && flowChildren.every(c => c.type === 'image')
      return (
        <section style={{ ...containerStyle, position: 'relative', overflow: 'hidden' }}>
          <div className="container mx-auto" style={{ position: 'relative' }}>
            {sectionTitle && (
              <h2 className="text-3xl font-bold mb-2 text-center">{sectionTitle}</h2>
            )}
            {sectionSubtitle && (
              <p className="text-lg opacity-70 mb-8 text-center max-w-2xl mx-auto">{sectionSubtitle}</p>
            )}
            {flowChildren.length > 0 ? (
              <div className={sectionHasOnlyImages ? 'w-full' : 'space-y-4'}>
                {flowChildren.map((child) => {
                  if (child.type === 'image') {
                    const filledChild = {
                      ...child,
                      settings: {
                        ...child.settings,
                        objectFit: child.settings.objectFit || 'cover',
                        objectPosition: child.settings.objectPosition || 'center center',
                      },
                    }
                    return <ComponentRenderer key={child.id} component={filledChild} />
                  }
                  return <ComponentRenderer key={child.id} component={child} />
                })}
              </div>
            ) : null}
          </div>
          {/* Freeform absolute-positioned children */}
          {absoluteChildren.map((child) => {
            const hasNormalized = child.normalizedPosition?.desktop
            const pos = hasNormalized ? child.normalizedPosition!.desktop : null
            const legacyPos = child.position

            const posStyle: React.CSSProperties = hasNormalized && pos ? {
              position: 'absolute',
              left: `${pos.xPercent}%`,
              top: `${pos.yPercent}%`,
              width: `${pos.widthPercent}%`,
              height: `${pos.heightPercent}%`,
              zIndex: pos.zIndex || 10,
              transform: pos.rotation ? `rotate(${pos.rotation}deg)` : undefined,
            } : legacyPos ? {
              position: 'absolute',
              left: `${legacyPos.x}px`,
              top: `${legacyPos.y}px`,
              width: `${legacyPos.width}px`,
              height: `${legacyPos.height}px`,
              zIndex: legacyPos.zIndex || 10,
              transform: legacyPos.rotation ? `rotate(${legacyPos.rotation}deg)` : undefined,
            } : { position: 'absolute' as const }

            return (
              <div key={child.id} style={posStyle}>
                <ComponentRenderer component={child} />
              </div>
            )
          })}
        </section>
      )
    }

    case 'content-block': {
      const imgPos = (settings.imagePosition as string) || 'top'
      const hasImage = settings.imageUrl && (settings.imageUrl as string).trim() !== ''

      // Background image
      const bgImageUrl = (settings.bgImageUrl as string) || ''
      const bgImageSize = (settings.bgImageSize as string) || 'cover'
      const bgImagePosition = (settings.bgImagePosition as string) || 'center center'
      const bgOverlayOpacity = (settings.bgOverlayOpacity as number) ?? 0
      const hasBgImage = bgImageUrl.trim() !== ''

      const cbContainerStyle: React.CSSProperties = {
        ...containerStyle,
        ...(hasBgImage ? {
          backgroundImage: `url("${bgImageUrl}")`,
          backgroundSize: bgImageSize,
          backgroundPosition: bgImagePosition,
          backgroundRepeat: 'no-repeat',
          position: 'relative',
        } : {}),
      }

      const blockContent = (
        <div className="flex-1">
          <div dangerouslySetInnerHTML={{ __html: content }} />
          {settings.buttonText && (
            <div className="mt-4">
              <Button asChild>
                <Link href={(settings.buttonLink as string) || '#'}>
                  {settings.buttonText as string}
                </Link>
              </Button>
            </div>
          )}
        </div>
      )
      const blockImage = hasImage ? (
        <div className={imgPos === 'top' || imgPos === 'bottom' ? 'w-full' : 'w-1/2 flex-shrink-0'}>
          <img
            src={settings.imageUrl as string}
            alt={(settings.alt as string) || ''}
            className="w-full h-auto rounded-lg object-cover"
            style={{ maxHeight: imgPos === 'top' || imgPos === 'bottom' ? '300px' : undefined }}
          />
        </div>
      ) : null

      // Overlay + inner content wrapper
      const innerWrap = (children: React.ReactNode) => (
        <>
          {hasBgImage && bgOverlayOpacity > 0 && (
            <div style={{ position: 'absolute', inset: 0, backgroundColor: `rgba(0,0,0,${bgOverlayOpacity})`, borderRadius: cbContainerStyle.borderRadius }} />
          )}
          <div style={{ position: hasBgImage ? 'relative' : undefined, zIndex: hasBgImage ? 1 : undefined }}>
            {children}
          </div>
        </>
      )

      if (imgPos === 'left' && blockImage) {
        return (
          <div style={cbContainerStyle}>
            {innerWrap(
              <div className="container mx-auto flex flex-col md:flex-row gap-6 items-start">
                {blockImage}
                {blockContent}
              </div>
            )}
          </div>
        )
      }
      if (imgPos === 'right' && blockImage) {
        return (
          <div style={cbContainerStyle}>
            {innerWrap(
              <div className="container mx-auto flex flex-col md:flex-row gap-6 items-start">
                {blockContent}
                {blockImage}
              </div>
            )}
          </div>
        )
      }
      return (
        <div style={cbContainerStyle}>
          {innerWrap(
            <div className="container mx-auto">
              {imgPos === 'top' && blockImage}
              {blockContent}
              {imgPos === 'bottom' && blockImage}
            </div>
          )}
        </div>
      )
    }

    case 'ui-component': {
      const compType = (settings.componentType as string) || 'card'
      const uiTitle = (settings.title as string) || 'Component'
      const uiDescription = (settings.description as string) || ''
      const uiIcon = (settings.icon as string) || '🧩'

      if (compType === 'stat') {
        return (
          <div style={containerStyle}>
            <div className="container mx-auto text-center">
              <div className="text-4xl mb-2">{uiIcon}</div>
              <div className="text-3xl font-bold mb-1">{uiTitle}</div>
              {uiDescription && <p className="text-sm opacity-70">{uiDescription}</p>}
            </div>
          </div>
        )
      }
      if (compType === 'badge') {
        return (
          <div style={containerStyle}>
            <div className="container mx-auto flex justify-center">
              <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-blue-100 text-blue-800 text-sm font-semibold">
                <span>{uiIcon}</span> {uiTitle}
              </span>
            </div>
          </div>
        )
      }
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <div className="bg-white border border-gray-200 rounded-xl p-6 shadow-sm">
              <div className="text-3xl mb-3">{uiIcon}</div>
              <h3 className="text-lg font-bold mb-2">{uiTitle}</h3>
              {uiDescription && <p className="text-sm text-gray-600">{uiDescription}</p>}
              {settings.actionText && settings.actionLink && (
                <Link href={settings.actionLink as string} className="inline-block mt-4 text-primary font-semibold text-sm hover:underline">
                  {settings.actionText as string} &rarr;
                </Link>
              )}
            </div>
          </div>
        </div>
      )
    }

    case 'slot':
      // Slots render their children on the frontend, or nothing if empty
      return children && children.length > 0 ? (
        <div style={containerStyle}>
          <div className="container mx-auto">
            {children.map((child) => (
              <ComponentRenderer key={child.id} component={child} />
            ))}
          </div>
        </div>
      ) : null

    case 'widget': {
      const widgetType = (settings.widgetType as string) || 'search'
      if (widgetType === 'search') {
        return (
          <div style={containerStyle}>
            <div className="container mx-auto max-w-xl">
              <div className="relative">
                <input
                  type="text"
                  placeholder={(settings.placeholder as string) || 'Search...'}
                  className="w-full px-4 py-3 pl-12 border border-gray-300 rounded-xl text-sm focus:ring-2 focus:ring-primary focus:border-transparent"
                />
                <svg className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
              </div>
            </div>
          </div>
        )
      }
      if (widgetType === 'newsletter') {
        return (
          <div style={containerStyle}>
            <div className="container mx-auto max-w-lg text-center">
              <h3 className="text-xl font-bold mb-2">{(settings.title as string) || 'Subscribe'}</h3>
              <p className="text-sm opacity-70 mb-4">{(settings.description as string) || 'Get the latest updates'}</p>
              <form className="flex gap-2">
                <input type="email" placeholder="Enter your email" className="flex-1 px-4 py-2.5 border border-gray-300 rounded-lg text-sm" />
                <Button type="submit">Subscribe</Button>
              </form>
            </div>
          </div>
        )
      }
      if (widgetType === 'contact-form') {
        return (
          <div style={containerStyle}>
            <div className="container mx-auto max-w-lg">
              <h3 className="text-xl font-bold mb-4">{(settings.title as string) || 'Contact Us'}</h3>
              <form className="space-y-3">
                <input type="text" placeholder="Your Name" className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm" />
                <input type="email" placeholder="Email Address" className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm" />
                <textarea placeholder="Your Message" rows={4} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm resize-none" />
                <Button type="submit">Send Message</Button>
              </form>
            </div>
          </div>
        )
      }
      return null
    }

    case 'media': {
      const mediaType = (settings.mediaType as string) || 'image'
      const caption = (settings.caption as string) || ''
      const aspectRatio = (settings.aspectRatio as string) || '16/9'

      if (mediaType === 'video' && settings.videoUrl) {
        return (
          <div style={containerStyle}>
            <div className="container mx-auto">
              <div style={{ aspectRatio }} className="rounded-lg overflow-hidden">
                <iframe
                  src={settings.videoUrl as string}
                  className="w-full h-full"
                  allowFullScreen
                  title="Video"
                />
              </div>
              {caption && <p className="text-sm text-gray-500 mt-2 text-center italic">{caption}</p>}
            </div>
          </div>
        )
      }
      if (settings.imageUrl) {
        return (
          <div style={containerStyle}>
            <div className="container mx-auto">
              <figure>
                <img
                  src={settings.imageUrl as string}
                  alt={(settings.alt as string) || ''}
                  className="w-full rounded-lg object-cover"
                  style={{ aspectRatio }}
                />
                {caption && <figcaption className="text-sm text-gray-500 mt-2 text-center italic">{caption}</figcaption>}
              </figure>
            </div>
          </div>
        )
      }
      return null
    }

    case 'strip': {
      const stripFlowChildren = children?.filter(c => c.positionMode !== 'absolute') || []
      const stripAbsoluteChildren = children?.filter(c => c.positionMode === 'absolute') || []
      return (
        <div
          style={{
            ...containerStyle,
            width: '100%',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          {settings.imageUrl && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                backgroundImage: `url("${settings.imageUrl}")`,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
                zIndex: 0,
              }}
            />
          )}
          <div className="container mx-auto relative z-10">
            {stripFlowChildren.length > 0 ? (
              <div className="space-y-4">
                {stripFlowChildren.map((child) => (
                  <ComponentRenderer key={child.id} component={child} />
                ))}
              </div>
            ) : null}
          </div>
          {/* Freeform absolute-positioned children */}
          {stripAbsoluteChildren.map((child) => {
            const hasNormalized = child.normalizedPosition?.desktop
            const pos = hasNormalized ? child.normalizedPosition!.desktop : null
            const legacyPos = child.position

            const posStyle: React.CSSProperties = hasNormalized && pos ? {
              position: 'absolute',
              left: `${pos.xPercent}%`,
              top: `${pos.yPercent}%`,
              width: `${pos.widthPercent}%`,
              height: `${pos.heightPercent}%`,
              zIndex: pos.zIndex || 10,
              transform: pos.rotation ? `rotate(${pos.rotation}deg)` : undefined,
            } : legacyPos ? {
              position: 'absolute',
              left: `${legacyPos.x}px`,
              top: `${legacyPos.y}px`,
              width: `${legacyPos.width}px`,
              height: `${legacyPos.height}px`,
              zIndex: legacyPos.zIndex || 10,
              transform: legacyPos.rotation ? `rotate(${legacyPos.rotation}deg)` : undefined,
            } : { position: 'absolute' as const }

            return (
              <div key={child.id} style={posStyle}>
                <ComponentRenderer component={child} />
              </div>
            )
          })}
        </div>
      )
    }

    case 'banner': {
      const bannerText = content || 'Banner Text'
      const btnText = (settings.buttonText as string) || ''
      const btnLink = (settings.buttonLink as string) || '#'
      return (
        <div
          style={{
            ...containerStyle,
            width: '100%',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          {settings.imageUrl && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                backgroundImage: `url("${settings.imageUrl}")`,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
                zIndex: 0,
              }}
            />
          )}
          {settings.imageUrl && (
            <div style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 1 }} />
          )}
          <div className="container mx-auto relative z-10 flex items-center justify-center gap-6 flex-wrap">
            <span style={{ fontSize: styles.fontSize || '20px', fontWeight: styles.fontWeight || '600' }}>
              {bannerText}
            </span>
            {btnText && (
              <Link
                href={btnLink}
                className="inline-block bg-primary text-black font-semibold py-2 px-6 rounded-lg text-sm hover:bg-primary/90"
              >
                {btnText}
              </Link>
            )}
          </div>
        </div>
      )
    }

    case 'booking-form': {
      const bfTitle = (settings.bookingTitle as string) || 'Book for Next Shipment'
      const bfSubtitle = (settings.bookingSubtitle as string) || 'Browse available items and secure yours before it arrives'
      const bfAccent = styles.textColor || '#DC2626'
      const bfLayout = (settings.bookingLayout as 'grid' | 'list') || 'grid'
      const bfBrandFilter = settings.showBrandFilter !== false
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <BookingFormWidget
              title={bfTitle}
              subtitle={bfSubtitle}
              accentColor={bfAccent}
              backgroundColor={styles.backgroundColor || '#ffffff'}
              textColor={styles.textColor || '#1F2937'}
              layout={bfLayout}
              showBrandFilter={bfBrandFilter}
            />
          </div>
        </div>
      )
    }

    case 'footer':
      return null

    default:
      return (
        <div style={containerStyle}>
          <div className="container mx-auto">
            <p className="text-gray-500">Unknown component type: {type}</p>
          </div>
        </div>
      )
  } })()

  if (!rendered) return null

  const withRotation = wrapperStyle ? <div style={wrapperStyle}>{rendered}</div> : rendered

  if (animation !== 'none') {
    return (
      <AnimatedWrapper animation={animation} duration={animDuration} delay={animDelay}>
        {withRotation}
      </AnimatedWrapper>
    )
  }

  return withRotation
}
