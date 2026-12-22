'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useEffect, useRef, useMemo } from 'react'
import { useLocalCart } from '@/context/local-cart-context'
import { CartDrawer } from '@/components/cart/cart-drawer'
import type { SiteSettings } from '@/lib/site-settings/schema'

// ─── Google Font loader ───────────────────────────────────────────────────────
function loadGoogleFont(fontFamily: string) {
  const match = fontFamily.match(/'([^']+)'/)
  if (!match) return
  const fontName = match[1]
  const id = `gfont-${fontName.replace(/\s+/g, '-').toLowerCase()}`
  if (document.getElementById(id)) return
  const link = document.createElement('link')
  link.id = id
  link.rel = 'stylesheet'
  link.href = `https://fonts.googleapis.com/css2?family=${fontName.replace(/ /g, '+')}:wght@400;500;600;700&display=swap`
  document.head.appendChild(link)
}

// Only one dropdown open at a time. Moving onto another menu shuts the previous
// one at once instead of letting it linger through its close grace period.
let closeOpenDropdown: (() => void) | null = null

// ─── NavLink with hover support + optional dropdown ──────────────────────────
function NavLink({ item, hConfig, onClick }: {
  item: NonNullable<SiteSettings['header']>['navItems'][0]
  hConfig: NonNullable<SiteSettings['header']>
  onClick?: () => void
}) {
  const [hovered, setHovered] = useState(false)
  const [dropOpen, setDropOpen] = useState(false)
  const [activeItem, setActiveItem] = useState<number | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const mouseInside = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { textColor, navFontFamily, navFontSize = 14, navFontWeight = 500, navHoverColor, navHoverEffect = 'color', backgroundColor } = hConfig
  const hoverColor = navHoverColor || '#ef4444'
  const hasDropdown = Array.isArray(item.dropdown) && item.dropdown.length > 0

  const cancelClose = () => {
    if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null }
  }

  const closeNow = useRef(() => {})
  closeNow.current = () => { cancelClose(); setDropOpen(false); setActiveItem(null) }
  const closeSelf = useRef(() => closeNow.current()).current

  // Register as the open dropdown; shut whichever other one was open.
  useEffect(() => {
    if (!dropOpen) {
      if (closeOpenDropdown === closeSelf) closeOpenDropdown = null
      return
    }
    if (closeOpenDropdown && closeOpenDropdown !== closeSelf) closeOpenDropdown()
    closeOpenDropdown = closeSelf
  }, [dropOpen, closeSelf])

  useEffect(() => () => { if (closeOpenDropdown === closeSelf) closeOpenDropdown = null }, [closeSelf])

  // Mouse only — touch fires emulated enter/leave that would fight the tap toggle.
  const handlePointerEnter = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    mouseInside.current = true
    cancelClose()
    if (closeOpenDropdown && closeOpenDropdown !== closeSelf) closeOpenDropdown()
    setDropOpen(true)
  }
  // Short grace period so a cursor that slips off the edge doesn't snap the menu shut.
  const handlePointerLeave = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    mouseInside.current = false
    cancelClose()
    closeTimer.current = setTimeout(() => { setDropOpen(false); setActiveItem(null) }, 200)
  }

  useEffect(() => cancelClose, [])

  // Close dropdown on outside click
  useEffect(() => {
    if (!dropOpen) return
    const handler = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setDropOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [dropOpen])

  const linkStyle: React.CSSProperties = {
    color: (hovered || dropOpen) && (navHoverEffect === 'color' || navHoverEffect === 'background' || navHoverEffect === 'underline' || navHoverEffect === 'bold') ? hoverColor : textColor,
    fontFamily: navFontFamily || undefined,
    fontSize: `var(--nav-fs, ${navFontSize}px)`,
    fontWeight: (hovered || dropOpen) && navHoverEffect === 'bold' ? 700 : navFontWeight,
    textDecoration: (hovered || dropOpen) && navHoverEffect === 'underline' ? `underline 2px ${hoverColor}` : 'none',
    backgroundColor: (hovered || dropOpen) && navHoverEffect === 'background' ? `${hoverColor}22` : undefined,
    padding: navHoverEffect === 'background' ? '3px 8px' : undefined,
    borderRadius: navHoverEffect === 'background' ? '5px' : undefined,
    // Not `all` — a font-size transition makes the autofit measure a size
    // that is still animating, so the row never converges on a fit
    transition: 'color 0.15s ease, background-color 0.15s ease, text-decoration-color 0.15s ease',
    display: 'flex',
    alignItems: 'center',
    whiteSpace: 'nowrap',
    flexShrink: 0,
    gap: hasDropdown ? 4 : undefined,
  }

  if (hasDropdown) {
    return (
      <div ref={wrapRef} className="relative flex-shrink-0" onPointerEnter={handlePointerEnter} onPointerLeave={handlePointerLeave}>
        <button
          style={linkStyle}
          // With a mouse, hover already opened it — a click must not toggle it shut.
          // `onClick` closes the mobile menu, so it runs from the dropdown links instead.
          onClick={() => setDropOpen(v => mouseInside.current ? true : !v)}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          aria-expanded={dropOpen}
          aria-haspopup="true"
        >
          {item.label}
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 transition-transform" style={{ transform: dropOpen ? 'rotate(180deg)' : 'none', color: 'inherit' }} fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        {/* Dropdown panel — the pt-2 wrapper is an invisible bridge so the cursor never leaves the hover area on the way down */}
        {dropOpen && (
          <div className="absolute top-full left-0 pt-2 z-50">
            <div
              className="min-w-[200px] rounded-xl border border-gray-200 shadow-xl overflow-hidden py-1"
              style={{ backgroundColor: backgroundColor || '#ffffff' }}
            >
              {item.dropdown!.map((dd, i) => {
                const active = activeItem === i
                return (
                  <Link
                    key={i}
                    href={dd.href}
                    target={dd.isExternal ? '_blank' : undefined}
                    rel={dd.isExternal ? 'noopener noreferrer' : undefined}
                    // Desktop: stay open until the cursor leaves the box. Mobile: close the menu after the tap.
                    onClick={() => { if (onClick) { setDropOpen(false); onClick() } }}
                    onMouseEnter={() => setActiveItem(i)}
                    onMouseLeave={() => setActiveItem(null)}
                    className="block px-4 py-2.5 text-sm whitespace-nowrap transition-colors"
                    style={{
                      color: active ? hoverColor : textColor,
                      backgroundColor: active ? `${hoverColor}1a` : undefined,
                      fontFamily: navFontFamily || undefined,
                      fontWeight: navFontWeight,
                    }}
                  >
                    {dd.label}
                  </Link>
                )
              })}
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <Link
      href={item.href}
      target={item.isExternal ? '_blank' : undefined}
      rel={item.isExternal ? 'noopener noreferrer' : undefined}
      style={linkStyle}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={onClick}
    >
      {item.label}
    </Link>
  )
}

export function DynamicHeader() {
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [isCartOpen, setIsCartOpen] = useState(false)
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [allProducts, setAllProducts] = useState<any[]>([])
  const { totalItems } = useLocalCart()
  const [settings, setSettings] = useState<SiteSettings | null>(null)
  const [isAdmin, setIsAdmin] = useState(false)
  const [editorEnabled, setEditorEnabled] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const router = useRouter()

  useEffect(() => {
    const fetchSettingsAndEditorAccess = async () => {
      try {
        const [settingsRes, accessRes] = await Promise.all([
          fetch('/api/settings'),
          fetch('/api/editor/access'),
        ])
        const settingsData = await settingsRes.json()
        const accessData = await accessRes.json()
        setSettings(settingsData)
        setIsAdmin(!!accessData.authenticated)
        setEditorEnabled(!!accessData.enabled)
      } catch (error) {
        console.error('Error fetching settings or editor access:', error)
      } finally {
        setIsLoading(false)
      }
    }
    fetchSettingsAndEditorAccess()
  }, [])

  // Load products when search opens (once)
  useEffect(() => {
    if (isSearchOpen && allProducts.length === 0) {
      fetch('/api/admin/products')
        .then((r) => r.json())
        .then((data) => {
          if (Array.isArray(data)) setAllProducts(data.filter((p: any) => p.status === 'active'))
        })
        .catch(() => {})
    }
    if (isSearchOpen) {
      searchInputRef.current?.focus()
    }
  }, [isSearchOpen])

  // Close dropdown on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsSearchOpen(false)
        setSearchQuery('')
      }
    }
    if (isSearchOpen) document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [isSearchOpen])

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q || q.length < 1) return []
    return allProducts
      .filter((p) =>
        p.sku?.toLowerCase().includes(q) ||
        p.title?.toLowerCase().includes(q) ||
        p.brand?.toLowerCase().includes(q)
      )
      .slice(0, 8)
  }, [searchQuery, allProducts])

  function handleSelectProduct(id: string) {
    router.push(`/product/${id}`)
    setIsSearchOpen(false)
    setSearchQuery('')
  }

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (searchResults.length === 1) {
      handleSelectProduct(searchResults[0].id)
    } else if (searchQuery.trim()) {
      router.push(`/products?q=${encodeURIComponent(searchQuery.trim())}`)
      setIsSearchOpen(false)
      setSearchQuery('')
    }
  }

  // Extract header config with defaults
  const headerConfig = settings?.header || {
    logoText: 'R66SLOT',
    logoStyle: 'split' as const,
    logoPosition: 'left' as const,
    backgroundColor: '#ffffff',
    textColor: '#111827',
    navItems: [
      { label: 'New Arrivals', href: '/collections/new-arrivals' },
    ],
    showSearch: true,
    showAccount: true,
    showCart: true,
    sticky: true,
  }

  const logoPosition = headerConfig.logoPosition || 'left'
  const headerHeight = headerConfig.headerHeight ?? 64

  // ─── Nav autofit ────────────────────────────────────────────────────────────
  // Fit the nav into whatever the logo and the account/cart icons leave behind,
  // in order of what costs the least: spacing, then font size, then a second row.
  // Item widths are summed directly — scrollWidth lies on a flex row whose
  // children overflow — and every candidate is applied and re-measured, because
  // glyph widths don't scale linearly with font-size.
  const rowRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const baseNavFontSize = headerConfig.navFontSize || 14
  const BASE_NAV_GAP = 32
  const MIN_NAV_GAP = 10
  // Below this a single line stops being worth reading — wrap instead
  const READABLE_FONT = 13
  const MIN_WRAPPED_FONT = 11
  // Slack for the padding the hover effect adds to one item, plus rounding
  const FIT_SLACK = 20

  useEffect(() => {
    let frame = 0

    const fit = () => {
      const nav = navRef.current
      const row = rowRef.current
      if (!nav || !row) return
      if (window.getComputedStyle(nav).display === 'none') return // phones: the menu handles it

      const items = Array.prototype.slice.call(nav.children) as HTMLElement[]
      if (!items.length) return

      // What the logo and the search/account/cart block leave for the nav
      let used = 0
      Array.prototype.forEach.call(row.children, (child: Element) => {
        if (child !== nav) used += (child as HTMLElement).offsetWidth
      })
      const available = row.clientWidth - used - FIT_SLACK
      if (available <= 0) return
      const maxHeight = Math.max(40, row.clientHeight - 16)

      const apply = (fs: number, gap: number) => {
        nav.style.setProperty('--nav-fs', `${fs}px`)
        nav.style.setProperty('--nav-gap', `${gap}px`)
      }
      // Applies the candidate, then reports whether one line of it fits
      const fitsOneLine = (fs: number, gap: number) => {
        apply(fs, gap)
        let w = 0
        items.forEach((el) => { w += el.offsetWidth })
        return w + gap * (items.length - 1) <= available
      }
      const setWrap = (on: boolean) => {
        nav.style.flexWrap = on ? 'wrap' : 'nowrap'
        nav.style.justifyContent = on ? 'center' : ''
        nav.style.rowGap = on ? '2px' : ''
        nav.style.maxWidth = on ? `${available}px` : ''
      }

      setWrap(false)

      // 1. Everything at the size set in /admin/header
      if (fitsOneLine(baseNavFontSize, BASE_NAV_GAP)) return

      // 2. Keep the font, take it out of the spacing — largest gap that still fits
      if (fitsOneLine(baseNavFontSize, MIN_NAV_GAP)) {
        let lo = MIN_NAV_GAP, hi = BASE_NAV_GAP
        for (let i = 0; i < 8; i++) {
          const mid = (lo + hi) / 2
          if (fitsOneLine(baseNavFontSize, mid)) lo = mid; else hi = mid
        }
        fitsOneLine(baseNavFontSize, lo)
        return
      }

      // 3. Shrink the font on one line, but never past readable
      if (fitsOneLine(READABLE_FONT, MIN_NAV_GAP)) {
        let lo = READABLE_FONT, hi = baseNavFontSize
        for (let i = 0; i < 10; i++) {
          const mid = (lo + hi) / 2
          if (fitsOneLine(mid, MIN_NAV_GAP)) lo = mid; else hi = mid
        }
        fitsOneLine(lo, MIN_NAV_GAP)
        return
      }

      // 4. Too many items for one readable line — wrap, and take the largest font
      //    whose wrapped block still fits the header's height
      setWrap(true)
      const wrappedFits = (fs: number) => {
        apply(fs, MIN_NAV_GAP)
        return nav.scrollHeight <= maxHeight
      }
      if (wrappedFits(baseNavFontSize)) return
      let lo = MIN_WRAPPED_FONT, hi = baseNavFontSize
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) / 2
        if (wrappedFits(mid)) lo = mid; else hi = mid
      }
      wrappedFits(lo)
    }

    const schedule = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(fit)
    }

    fit()
    // Observe the row only — observing the nav would loop, since fit() resizes it
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    if (ro && rowRef.current) ro.observe(rowRef.current)
    window.addEventListener('resize', schedule)
    window.addEventListener('orientationchange', schedule)
    // Web fonts and the logo image land after first paint and change the sums
    if (typeof document !== 'undefined' && (document as any).fonts?.ready) {
      ;(document as any).fonts.ready.then(schedule).catch(() => {})
    }
    const t = setTimeout(fit, 300)
    return () => {
      clearTimeout(t)
      if (frame) cancelAnimationFrame(frame)
      if (ro) ro.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('orientationchange', schedule)
    }
  }, [headerConfig.navItems, headerConfig.navFontFamily, baseNavFontSize, isLoading, logoPosition, editorEnabled, isAdmin])

  // Load Google Font when navFontFamily changes
  useEffect(() => {
    if (headerConfig.navFontFamily) loadGoogleFont(headerConfig.navFontFamily)
  }, [headerConfig.navFontFamily])

  // Keep CSS variable in sync with actual header height so page content can offset correctly
  useEffect(() => {
    document.documentElement.style.setProperty('--r66-header-height', `${headerHeight}px`)
  }, [headerHeight])

  // Render company name next to logo
  const renderCompanyName = () => {
    const { showCompanyName, companyName, companyNameSize, companyNameBold, companyNameColor, companyNameOutline, companyNameLetterColors, textColor } = headerConfig
    if (!showCompanyName || !companyName) return null
    const size = companyNameSize || 20
    const bold = companyNameBold
    const color = companyNameColor || textColor
    const outline = companyNameOutline
    const letterColors = companyNameLetterColors || []

    if (letterColors.length > 0) {
      return (
        <span className="ml-2 flex items-center leading-none" style={{ fontSize: size, fontWeight: bold ? 700 : 400 }}>
          {companyName.split('').map((ch, i) => (
            <span key={i} style={{ color: letterColors[i] || color, WebkitTextStroke: outline ? `1px ${outline}` : undefined }}>{ch}</span>
          ))}
        </span>
      )
    }
    return (
      <span className="ml-2 leading-none" style={{ fontSize: size, fontWeight: bold ? 700 : 400, color, WebkitTextStroke: outline ? `1px ${outline}` : undefined }}>
        {companyName}
      </span>
    )
  }

  // Render logo — image takes priority over text
  const renderLogo = () => {
    const { logoText, logoStyle, logoImage, logoSize } = headerConfig
    const logoEl = logoImage ? (
      <img src={logoImage} alt={logoText || 'Logo'} style={{ width: logoSize || 80, height: logoSize || 80, objectFit: 'contain' }} />
    ) : logoStyle === 'split' && logoText && logoText.length > 3 ? (
      <div className="text-2xl font-bold">
        <span style={{ color: headerConfig.textColor }}>{logoText.substring(0, 3)}</span>
        <span className="text-primary">{logoText.substring(3)}</span>
      </div>
    ) : (
      <div className="text-2xl font-bold" style={{ color: headerConfig.textColor }}>{logoText}</div>
    )
    return (
      <div className="flex items-center">
        {logoEl}
        {renderCompanyName()}
      </div>
    )
  }

  // Don't render anything during initial load to prevent flash
  if (isLoading) {
    return (
      <header
        className="sticky top-0 z-50 w-full border-b border-gray-200"
        style={{ backgroundColor: headerConfig.backgroundColor }}
      >
        <div className="container mx-auto px-4">
          <div className="flex items-center justify-between" style={{ height: headerHeight }}>
            <div className="text-2xl font-bold animate-pulse bg-gray-200 rounded w-32 h-8" />
          </div>
        </div>
      </header>
    )
  }

  return (
    <>
      {/* Announcement Banner */}
      {settings?.announcement?.enabled && (
        <div
          className={`py-2 text-center text-sm font-medium ${
            settings.announcement.type === 'info'
              ? 'bg-blue-600 text-white'
              : settings.announcement.type === 'warning'
              ? 'bg-yellow-500 text-black'
              : 'bg-green-600 text-white'
          }`}
        >
          {settings.announcement.message}
        </div>
      )}

      <header
        className="sticky top-0 z-50 w-full border-b border-gray-200"
        style={{ backgroundColor: headerConfig.backgroundColor }}
      >
        {/* Search overlay bar + live dropdown */}
        {isSearchOpen && (
          <div ref={dropdownRef} className="border-b border-gray-200 bg-white px-4 py-3 relative z-50">
            <form onSubmit={handleSearchSubmit} className="flex items-center gap-3 container mx-auto">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 text-gray-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by SKU, name or brand…"
                className="flex-1 text-sm outline-none bg-transparent"
                autoComplete="off"
              />
              <button type="button" onClick={() => { setIsSearchOpen(false); setSearchQuery('') }} className="text-gray-400 hover:text-gray-600 p-1">
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
              {searchQuery.trim() && (
                <button type="submit" className="text-sm font-semibold text-red-600 hover:text-red-700 px-3 py-1 border border-red-600 rounded whitespace-nowrap">
                  Search
                </button>
              )}
            </form>

            {/* Live results dropdown */}
            {searchQuery.trim().length > 0 && (
              <div className="container mx-auto mt-2">
                {searchResults.length === 0 ? (
                  <p className="text-sm text-gray-400 py-2 pl-8">No products found for &ldquo;{searchQuery}&rdquo;</p>
                ) : (
                  <div className="bg-white border border-gray-200 rounded-xl shadow-lg overflow-hidden">
                    {searchResults.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSelectProduct(p.id)}
                        className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-gray-50 transition-colors border-b border-gray-50 last:border-0 text-left"
                      >
                        {/* Thumbnail */}
                        <div className="w-10 h-10 rounded-lg bg-gray-100 flex-shrink-0 overflow-hidden">
                          {p.imageUrl
                            ? <img src={p.imageUrl} alt={p.title} className="w-full h-full object-contain" />
                            : <span className="w-full h-full flex items-center justify-center text-lg">🏎️</span>
                          }
                        </div>
                        {/* Info */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            {p.sku && <span className="font-mono text-xs font-bold text-indigo-600">{p.sku}</span>}
                            {p.brand && <span className="text-xs text-gray-400">{p.brand}</span>}
                            {p.isPreOrder && (
                              <span className="text-[10px] font-bold text-orange-600 bg-orange-50 border border-orange-200 px-1.5 py-0.5 rounded">
                                NEXT SHIPMENT
                              </span>
                            )}
                          </div>
                          <p className="text-sm text-gray-800 truncate">{p.title}</p>
                        </div>
                        {/* Price */}
                        {p.price > 0 && (
                          <span className="text-sm font-bold text-gray-900 flex-shrink-0">R{Number(p.price).toFixed(2)}</span>
                        )}
                      </button>
                    ))}
                    {searchResults.length === 8 && (
                      <button
                        type="submit"
                        className="w-full py-2 text-xs text-center text-red-600 hover:bg-red-50 font-medium transition-colors"
                      >
                        See all results for &ldquo;{searchQuery}&rdquo; →
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div className="container mx-auto px-4">
          <div ref={rowRef} className={`flex items-center ${logoPosition === 'center' ? 'relative justify-between' : 'justify-between'}`} style={{ height: headerHeight }}>
            {/* Logo — left or center */}
            {logoPosition !== 'right' && (
              <Link
                href="/"
                className={`flex items-center space-x-2 flex-shrink-0 ${logoPosition === 'center' ? 'absolute left-1/2 -translate-x-1/2 z-10' : ''}`}
              >
                {renderLogo()}
              </Link>
            )}

            {/* Desktop Navigation - Dynamic from settings */}
            {logoPosition === 'center' ? (
              /* Center layout: nav on left side */
              <nav ref={navRef} className="hidden md:flex items-center min-w-0" style={{ '--nav-fs': `clamp(11px, 1.35vw, ${baseNavFontSize}px)`, '--nav-gap': 'clamp(8px, 1.4vw, 32px)', gap: 'var(--nav-gap)' } as React.CSSProperties}>
                {headerConfig.navItems.map((item, index) => (
                  <NavLink key={index} item={item} hConfig={headerConfig as any} />
                ))}
                {editorEnabled && isAdmin && (
                  <NavLink item={{ label: 'Editor', href: '/r66-editor' }} hConfig={headerConfig as any} />
                )}
              </nav>
            ) : logoPosition === 'right' ? (
              /* Right layout: nav on left side */
              <nav ref={navRef} className="hidden md:flex items-center min-w-0" style={{ '--nav-fs': `clamp(11px, 1.35vw, ${baseNavFontSize}px)`, '--nav-gap': 'clamp(8px, 1.4vw, 32px)', gap: 'var(--nav-gap)' } as React.CSSProperties}>
                {headerConfig.navItems.map((item, index) => (
                  <NavLink key={index} item={item} hConfig={headerConfig as any} />
                ))}
                {editorEnabled && isAdmin && (
                  <NavLink item={{ label: 'Editor', href: '/r66-editor' }} hConfig={headerConfig as any} />
                )}
              </nav>
            ) : (
              /* Left layout (default): nav in center */
              <nav ref={navRef} className="hidden md:flex items-center min-w-0" style={{ '--nav-fs': `clamp(11px, 1.35vw, ${baseNavFontSize}px)`, '--nav-gap': 'clamp(8px, 1.4vw, 32px)', gap: 'var(--nav-gap)' } as React.CSSProperties}>
                {headerConfig.navItems.map((item, index) => (
                  <NavLink key={index} item={item} hConfig={headerConfig as any} />
                ))}
                {editorEnabled && isAdmin && (
                  <NavLink item={{ label: 'Editor', href: '/r66-editor' }} hConfig={headerConfig as any} />
                )}
              </nav>
            )}

            {/* Right Actions (+ logo when position = right) */}
            <div className="flex items-center space-x-1 flex-shrink-0">
              {/* Search Icon */}
              {headerConfig.showSearch && (
                <button
                  onClick={() => setIsSearchOpen((prev) => !prev)}
                  className={`p-2 rounded-md transition-colors ${isSearchOpen ? 'bg-gray-100' : 'hover:bg-gray-100'}`}
                  aria-label="Search"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke={headerConfig.textColor}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                    />
                  </svg>
                </button>
              )}

              {/* Account Link */}
              {headerConfig.showAccount && (
                <Link
                  href="/account/login"
                  className="hidden md:flex p-2 hover:bg-gray-100 rounded-md transition-colors"
                  aria-label="Account"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke={headerConfig.textColor}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
                    />
                  </svg>
                </Link>
              )}

              {/* Cart */}
              {headerConfig.showCart && (
                <button
                  onClick={() => setIsCartOpen(true)}
                  className="relative p-2 hover:bg-gray-100 rounded-md transition-colors"
                  aria-label={`Cart${totalItems > 0 ? ` (${totalItems} items)` : ''}`}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke={headerConfig.textColor}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"
                    />
                  </svg>
                  {totalItems > 0 && (
                    <span className="absolute -top-1 -right-1 bg-red-600 text-white text-xs font-bold rounded-full h-5 w-5 flex items-center justify-center">
                      {totalItems > 9 ? '9+' : totalItems}
                    </span>
                  )}
                </button>
              )}

              {/* Logo — right position */}
              {logoPosition === 'right' && (
                <Link href="/" className="hidden md:flex items-center ml-2 flex-shrink-0">
                  {renderLogo()}
                </Link>
              )}

              {/* Mobile Menu Button */}
              <button
                className="md:hidden p-2 hover:bg-gray-100 rounded-md transition-colors"
                onClick={() => setIsMenuOpen(!isMenuOpen)}
                aria-label="Menu"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-5 w-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke={headerConfig.textColor}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d={isMenuOpen ? 'M6 18L18 6M6 6l12 12' : 'M4 6h16M4 12h16M4 18h16'}
                  />
                </svg>
              </button>
            </div>
          </div>

          {/* Mobile Menu - Dynamic from settings */}
          {isMenuOpen && (
            <nav className="md:hidden py-4 border-t border-gray-200">
              <div className="flex flex-col space-y-4">
                {headerConfig.navItems.map((item, index) => (
                  <NavLink key={index} item={item} hConfig={headerConfig as any} onClick={() => setIsMenuOpen(false)} />
                ))}

                {editorEnabled && isAdmin && (
                  <NavLink item={{ label: 'Editor', href: '/r66-editor' }} hConfig={headerConfig as any} onClick={() => setIsMenuOpen(false)} />
                )}

                {headerConfig.showAccount && (
                  <Link
                    href="/account/login"
                    className="text-sm font-medium hover:text-primary transition-colors"
                    style={{ color: headerConfig.textColor }}
                    onClick={() => setIsMenuOpen(false)}
                  >
                    Account
                  </Link>
                )}

                {headerConfig.showCart && (
                  <button
                    className="text-sm font-medium hover:text-primary transition-colors text-left flex items-center gap-2"
                    style={{ color: headerConfig.textColor }}
                    onClick={() => { setIsMenuOpen(false); setIsCartOpen(true) }}
                  >
                    Cart
                    {totalItems > 0 && (
                      <span className="bg-red-600 text-white text-xs font-bold rounded-full h-5 w-5 flex items-center justify-center">
                        {totalItems}
                      </span>
                    )}
                  </button>
                )}
              </div>
            </nav>
          )}
        </div>

        {/* Cart Drawer */}
        <CartDrawer isOpen={isCartOpen} onClose={() => setIsCartOpen(false)} />
      </header>
    </>
  )
}
