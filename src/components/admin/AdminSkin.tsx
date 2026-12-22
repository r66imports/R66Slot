'use client'

/**
 * Admin Themes — themes for the back office, chosen from Settings → Themes.
 * Mirrored verbatim between R66Slot and R66Emporium.
 *
 * The themes are the account skins (src/lib/account-skins.ts) and use the same
 * stylesheet (account-skins.css works on any [data-skin] element), but admin
 * offers only a subset:
 * • Default — the standard look the back office was built with. It sets no
 *   data-skin at all, so it is exactly the original admin.
 * • Every skin not in ADMIN_EXCLUDED_SKINS. The original client colour skins
 *   are excluded; any skin added from now on appears here automatically. To
 *   keep a new skin off admin, add its id to the list. Slotcar is offered, but
 *   only R66Slot defines it, so it shows on Slot admin alone.
 *
 * Font sizes — each theme has its own (the ⚙ on a theme row), kept per admin
 * page; clicked-item edits are per item, per page. The settings
 * panel lists every text size used on the page being viewed and changes apply
 * live; Save keeps them, × goes back to the theme list and drops anything
 * unsaved. They resize text in the admin <main> only (the header has its own
 * autofit), as a <style> tag rendered by AdminSkinMain.
 *
 * Scope is the admin <main> content only — the header and its menus keep the
 * site's brand colours. Theme and font choices are per admin user, per browser
 * (localStorage keyed by username).
 *
 * System default (20 Dec 2026): the main Admin's theme and Admin's settings
 * for it are copied to the server (/api/admin/admin-theme) whenever Admin saves
 * them. Every other account uses them for anything it has not set itself — a
 * user's own pick or own edits still win.
 */

import { useContext, useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { usePathname } from 'next/navigation'
import {
  ACCOUNT_SKINS,
  DEFAULT_SKIN_ID,
  SKIN_STORAGE_KEY,
  getSkin,
  skinStyle,
  type AccountSkin,
} from '@/lib/account-skins'
import { AdminAuthContext } from '@/lib/admin-auth-context'
import AdminPopupMover from '@/components/admin/AdminPopupMover'
import { SkinLogo } from '@/components/account/SkinPicker'

/** Client skins that are never offered on admin. */
const ADMIN_EXCLUDED_SKINS = ['chrome', 'pitlane', 'emerald', 'carbon', 'midnight', 'plum', 'mono']

const DEFAULT_THEME = {
  ...getSkin(DEFAULT_SKIN_ID),
  name: 'Default',
  blurb: 'The standard admin look.',
}

export const ADMIN_THEMES: AccountSkin[] = [
  DEFAULT_THEME,
  ...ACCOUNT_SKINS.filter((s) => s.id !== DEFAULT_SKIN_ID && !ADMIN_EXCLUDED_SKINS.includes(s.id)),
]

const themeName = (id: string) => ADMIN_THEMES.find((t) => t.id === id)?.name || 'Default'

const isAdminTheme = (id: unknown): id is string =>
  typeof id === 'string' && ADMIN_THEMES.some((t) => t.id === id)

const storageKey = (username: string | null) => `${SKIN_STORAGE_KEY}.admin.${username || 'default'}`
const fontsKey = (username: string | null, themeId: string) => `${storageKey(username)}.fonts.${themeId}`

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeLocal(key: string, value: string | null): boolean {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
    if (isMainAdminKey(key)) schedulePublish()
    return true
  } catch {
    /* private browsing or storage full — the choice just won't be remembered */
    return false
  }
}

// ── System default (the main Admin's look) ──────────────────────────────────

const MAIN_ADMIN = 'Admin'
const DEFAULTS_EVENT = 'r66-admin-theme-defaults'
const DEFAULTS_URL = '/api/admin/admin-theme'

/** Admin's stored values, keyed by what follows `storageKey('Admin')` ('' =
 *  the theme pick, '.styles.<theme>', '.fonts.<theme>@<page>', …). */
let systemDefaults: Record<string, string> | null = null
let defaultsLoading: Promise<void> | null = null

const isMainAdminKey = (key: string) => {
  const base = storageKey(MAIN_ADMIN)
  return key === base || key.startsWith(base + '.')
}

function loadSystemDefaults(): Promise<void> {
  if (!defaultsLoading) {
    defaultsLoading = fetch(DEFAULTS_URL, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        systemDefaults = d && typeof d.values === 'object' && d.values ? d.values : {}
        window.dispatchEvent(new Event(DEFAULTS_EVENT))
      })
      .catch(() => {
        systemDefaults = {}
      })
  }
  return defaultsLoading
}

/** Everything Admin has stored for admin themes, in this browser. */
function mainAdminValues(): Record<string, string> {
  const base = storageKey(MAIN_ADMIN)
  const out: Record<string, string> = {}
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (k && isMainAdminKey(k)) out[k.slice(base.length)] = window.localStorage.getItem(k) ?? ''
    }
  } catch {
    /* storage unavailable */
  }
  return out
}

let publishTimer = 0
/** Admin saved something: send Admin's whole look to the server (debounced,
 *  so one Save that writes several keys is one request). */
function schedulePublish() {
  window.clearTimeout(publishTimer)
  publishTimer = window.setTimeout(() => {
    const values = mainAdminValues()
    fetch(DEFAULTS_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values }),
    })
      .then((r) => {
        if (r.ok) systemDefaults = values
      })
      .catch(() => {})
  }, 400)
}

/** Admin opened the admin in a browser whose saved look differs from the
 *  server copy (e.g. saved before this existed): publish it. */
function syncMainAdmin() {
  loadSystemDefaults().then(() => {
    if (JSON.stringify(mainAdminValues()) !== JSON.stringify(systemDefaults ?? {})) schedulePublish()
  })
}

/** This user's own value; failing that, the system default (Admin's value). */
function readSetting(username: string | null, key: string): string | null {
  const own = readLocal(key)
  if (own !== null || username === MAIN_ADMIN || !systemDefaults) return own
  const base = storageKey(username)
  if (!key.startsWith(base)) return null
  return systemDefaults[key.slice(base.length)] ?? null
}

/** Keeps the content area and the Themes pop-up in step without a provider. */
const EVENT = 'r66-admin-skin'
const FONT_EVENT = 'r66-admin-fonts'

function useAdminThemeId(): [string, (id: string) => void] {
  const { username } = useContext(AdminAuthContext)
  const [themeId, setThemeIdState] = useState(DEFAULT_SKIN_ID)

  useEffect(() => {
    const pick = () => {
      const stored = readSetting(username, storageKey(username))
      // A retired or excluded theme falls back to Default.
      setThemeIdState(isAdminTheme(stored) ? stored : DEFAULT_SKIN_ID)
    }
    pick()
    if (username === MAIN_ADMIN) syncMainAdmin()
    else if (username) loadSystemDefaults()
    const onChange = (e: Event) => {
      const id = (e as CustomEvent<string>).detail
      if (isAdminTheme(id)) setThemeIdState(id)
    }
    window.addEventListener(EVENT, onChange)
    window.addEventListener(DEFAULTS_EVENT, pick)
    return () => {
      window.removeEventListener(EVENT, onChange)
      window.removeEventListener(DEFAULTS_EVENT, pick)
    }
  }, [username])

  const setThemeId = (id: string) => {
    if (!isAdminTheme(id)) return
    writeLocal(storageKey(username), id)
    window.dispatchEvent(new CustomEvent(EVENT, { detail: id }))
  }

  return [themeId, setThemeId]
}

// ── Font sizes ──────────────────────────────────────────────────────────────

/** Size token → px. Keys are Tailwind size classes, plus 'base' for text with
 *  no size class (it inherits the <main> font size). */
type FontMap = Record<string, number>

const NAMED_PX: Record<string, number> = {
  'text-xs': 12,
  'text-sm': 14,
  'text-base': 16,
  'text-lg': 18,
  'text-xl': 20,
  'text-2xl': 24,
  'text-3xl': 30,
  'text-4xl': 36,
  'text-5xl': 48,
  'text-6xl': 60,
}
const NAMED_LABEL: Record<string, string> = {
  'text-xs': 'Extra small',
  'text-sm': 'Small',
  'text-base': 'Normal',
  'text-lg': 'Large',
  'text-xl': 'Extra large',
  'text-2xl': 'Heading',
  'text-3xl': 'Big heading',
  'text-4xl': 'Title',
  'text-5xl': 'Big title',
  'text-6xl': 'Huge',
}
const SIZE_TOKEN = /^text-(?:xs|sm|base|lg|xl|[2-6]xl|\[\d+(?:\.\d+)?(?:px|rem)\])$/
const MIN_PX = 8
const MAX_PX = 40
/** Text size presets in Theme settings — px added to every standard size. */
const SIZE_PRESETS = [
  { label: 'Small', by: 0 },
  { label: 'Medium', by: 2 },
  { label: 'Large', by: 4 },
  { label: 'Extra large', by: 6 },
] as const

function defaultPx(token: string): number {
  if (token === 'base') return 16
  if (NAMED_PX[token]) return NAMED_PX[token]
  const m = token.match(/\[(\d+(?:\.\d+)?)(px|rem)\]/)
  if (!m) return 16
  return m[2] === 'rem' ? Math.round(parseFloat(m[1]) * 16) : parseFloat(m[1])
}

function sizeLabel(token: string): string {
  if (token === 'base') return 'Body text'
  if (NAMED_LABEL[token]) return NAMED_LABEL[token]
  const px = defaultPx(token)
  return px <= 10 ? 'Tiny' : px <= 11 ? 'Fine print' : 'Custom'
}

/** Every size class on the page being viewed, smallest first, with counts. */
function scanPageSizes(): { token: string; count: number }[] {
  const counts = new Map<string, number>([['base', 0]])
  document.querySelectorAll('main[data-admin-main] [class]').forEach((el) => {
    el.classList.forEach((c) => {
      if (SIZE_TOKEN.test(c)) counts.set(c, (counts.get(c) || 0) + 1)
    })
  })
  return [...counts.entries()]
    .map(([token, count]) => ({ token, count }))
    .sort((a, b) => defaultPx(a.token) - defaultPx(b.token) || a.token.localeCompare(b.token))
}

function fontsCss(fonts: FontMap | null): string {
  if (!fonts) return ''
  return Object.entries(fonts)
    .filter(([token, px]) => px !== defaultPx(token))
    .map(([token, px]) =>
      token === 'base'
        ? `main[data-admin-main]{font-size:${px}px}`
        : `main[data-admin-main] [class~="${token}"]{font-size:${px}px!important;line-height:1.35!important}`,
    )
    .join('\n')
}

function readJson<T>(username: string | null, key: string): T | null {
  try {
    const raw = readSetting(username, key)
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? (parsed as T) : null
  } catch {
    return null
  }
}
/** Font sizes are kept per admin page. A page with none of its own falls back
 *  to the older theme-wide map (saved before sizes were per page). */
const pageFontsKey = (username: string | null, themeId: string, page: string) => `${fontsKey(username, themeId)}@${page}`
const readFonts = (username: string | null, themeId: string, page: string) =>
  readJson<FontMap>(username, pageFontsKey(username, themeId, page)) ?? readJson<FontMap>(username, fontsKey(username, themeId))

// ── Edited items (click-to-edit) ────────────────────────────────────────────

/** One edited item: the single element that was clicked, on the one admin page
 *  (`page` = its path) it was clicked on. Items saved before 20 Nov 2026 have
 *  no `page` and a class-only `sel`, so they still apply on every page. */
type StyleRule = {
  sel: string
  label: string
  page?: string
  /** Older all-pages items only: pages where it was removed or replaced. */
  except?: string[]
  size?: number
  color?: string
  bold?: boolean
  bg?: string
  /** Set when a background was given to an item with no padding of its own:
   *  it gets a small inner gap so the text doesn't touch the edge. */
  pad?: boolean
  /** Colours while the pointer is over the item. */
  hoverColor?: string
  hoverBg?: string
}

/** True when the item has (almost) no padding — a background on it would sit
 *  tight against the text. Measured before any gap of ours is applied. */
function needsPad(sel: string): boolean | undefined {
  const el = safeAll(sel)[0]
  if (!el) return undefined
  const cs = getComputedStyle(el)
  return parseFloat(cs.paddingLeft) < 4 || parseFloat(cs.paddingTop) < 2
}

const rulesKey = (username: string | null, themeId: string) => `${storageKey(username)}.styles.${themeId}`
const readRules = (username: string | null, themeId: string) => {
  const r = readJson<StyleRule[]>(username, rulesKey(username, themeId))
  return Array.isArray(r) ? r : null
}

/** Never-matching id: lifts edited items above every other !important colour
 *  rule (the readability layer's @scope rules use the same trick). */
const LIFT = ':is(*,#_edit)'

const onPage = (r: StyleRule, page: string) => (r.page ? r.page === page : !r.except?.includes(page))
/** Only this page's own items are edited in place; an older all-pages item is
 *  never changed — editing it here makes a copy for this page and hides the
 *  original on this page, so no other page is touched. */
const sameItem = (r: StyleRule, sel: string, page: string) => r.sel === sel && r.page === page

const hideHere = (r: StyleRule, page: string): StyleRule => ({ ...r, except: [...(r.except ?? []), page] })

function rulesCss(rules: StyleRule[] | null, page: string): string {
  if (!rules) return ''
  const out: string[] = []
  for (const r of rules) {
    if (!onPage(r, page)) continue
    const s = r.sel + LIFT
    if (r.size) {
      out.push(`${s}{font-size:${r.size}px!important;line-height:1.35!important}`)
      // A fixed-height box (h-8 button, h-9 input) grows with its text instead
      // of the text pressing on its border.
      if (/\.h-\d/.test(r.sel)) out.push(`${s}{height:auto!important;padding-top:.3em!important;padding-bottom:.3em!important}`)
    }
    if (r.bg) out.push(`${s}{background-color:${r.bg}!important}`)
    if (r.bg && r.pad) out.push(`${s}{padding:.25em .5em!important;border-radius:4px!important}`)
    const text = [r.color && `color:${r.color}!important`, r.bold !== undefined && `font-weight:${r.bold ? 700 : 400}!important`]
      .filter(Boolean)
      .join(';')
    if (text) out.push(`${s},${r.sel} *${LIFT}{${text}}`)
    // Hover beats the plain colours: :hover adds to the selector's weight.
    if (r.hoverBg) out.push(`${r.sel}:hover${LIFT}{background-color:${r.hoverBg}!important}`)
    if (r.hoverColor) out.push(`${r.sel}:hover${LIFT},${r.sel}:hover *${LIFT}{color:${r.hoverColor}!important}`)
    // A switched-off button keeps the colours chosen for it, not a faded copy.
    if (r.bg || r.color) out.push(`${s}:disabled{opacity:1!important}`)
  }
  return out.join('\n')
}

/** Classes that say how an element looks; state variants (hover:, md:) and
 *  behaviour classes are left out. */
const IGNORED_CLASS = /:|^(group|peer|transition|duration-|ease-|animate-|cursor-|select-|pointer-events-|truncate$)/

function selectorFor(el: Element | null): { sel: string; el: Element } | null {
  while (el && el.matches('main[data-admin-main] *')) {
    const classes = [...el.classList].filter((c) => !IGNORED_CLASS.test(c))
    if (classes.length) return { sel: pathTo(el, classes), el }
    el = el.parentElement
  }
  return null
}

/** Siblings built the same way (same tag, same classes). */
const alikeSiblings = (e: Element) =>
  [...(e.parentElement?.children ?? [])].filter((s) => s !== e && s.tagName === e.tagName && s.className === e.className)
const firstWord = (e: Element) => (e.textContent || '').trim().split(/\s+/)[0] || ''
/** Rows of a list or table, or items drawn from one list (look-alikes that
 *  start with the same word), repeat. Table cells are columns — never rows. */
const isRepeatedRow = (e: Element, alike: Element[]) =>
  !/^(TD|TH)$/.test(e.tagName) &&
  (/^(TR|LI)$/.test(e.tagName) || alike.length >= 2 || alike.every((s) => firstWord(s) === firstWord(e)))

/** Selector for this item: its place under the admin <main>, step by step,
 *  ending in the element's own look classes. The same line in every row is
 *  the same item (20 Dec 2026 — every "⚠ Flagged" / "Allocate →" line on
 *  Bank Transactions, not just the row clicked), and a line still matches when
 *  a row has an extra line above it. Look-alike items that say something
 *  different — the next button in a toolbar, another column — are not caught. */
function pathTo(el: Element, classes: string[]): string {
  const nth = (e: Element) => `:nth-child(${[...(e.parentElement?.children ?? [])].indexOf(e) + 1})`
  const own = alikeSiblings(el)
  const word = firstWord(el)
  // Pin the clicked item's position only when a look-alike beside it is a different item.
  const pinSelf = own.some((s) => firstWord(s) !== word)
  const steps = [`${el.tagName.toLowerCase()}.${classes.map((c) => CSS.escape(c)).join('.')}${pinSelf ? nth(el) : ''}`]
  for (let p = el.parentElement; p && !p.matches('main[data-admin-main]'); p = p.parentElement) {
    const alike = alikeSiblings(p)
    // Pinned only where it tells two different boxes apart; rows repeat, and a
    // box with no look-alike needs no position (a line above it may come and go).
    const pin = alike.length > 0 && !isRepeatedRow(p, alike)
    steps.unshift(`${p.tagName.toLowerCase()}${pin ? nth(p) : ''}`)
  }
  return `main[data-admin-main] > ${steps.join(' > ')}`
}

function labelFor(el: Element): string {
  const t = (el.textContent || '').replace(/\s+/g, ' ').trim()
  return t ? (t.length > 40 ? t.slice(0, 40) + '…' : t) : `<${el.tagName.toLowerCase()}>`
}

/** Live preview: { themeId, fonts, rules } previews; null for both goes back
 *  to what is saved. */
// ── Page background image ───────────────────────────────────────────────────

/** Image (a downscaled JPEG data URL) shown behind the admin content, faded
 *  to `opacity` % over the theme's canvas colour. */
type BgSetting = { image?: string; opacity: number }
const NO_BG: BgSetting = { opacity: 30 }
const bgKey = (username: string | null, themeId: string) => `${storageKey(username)}.bg.${themeId}`
/** Per admin page, like font sizes; a page with none of its own shows the older
 *  theme-wide image (saved before backgrounds were per page). */
const pageBgKey = (username: string | null, themeId: string, page: string) => `${bgKey(username, themeId)}@${page}`
const readBg = (username: string | null, themeId: string, page: string) =>
  readJson<BgSetting>(username, pageBgKey(username, themeId, page)) ?? readJson<BgSetting>(username, bgKey(username, themeId))

function bgCss(bg: BgSetting | null): string {
  if (!bg?.image) return ''
  const veil = `color-mix(in srgb, var(--skin-bg, #F9FAFB) ${100 - bg.opacity}%, transparent)`
  return `main[data-admin-main]{background-image:linear-gradient(${veil},${veil}),url("${bg.image}")!important;background-size:cover!important;background-position:center!important;background-attachment:fixed!important}`
}

/** Fits a picked image inside 1920px and re-encodes it as JPEG so it fits in
 *  localStorage (a few hundred KB). */
async function shrinkImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image()
      i.onload = () => res(i)
      i.onerror = rej
      i.src = url
    })
    const scale = Math.min(1, 1920 / Math.max(img.width, img.height))
    const c = document.createElement('canvas')
    c.width = Math.round(img.width * scale)
    c.height = Math.round(img.height * scale)
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
    let q = 0.82
    let out = c.toDataURL('image/jpeg', q)
    while (out.length > 1_200_000 && q > 0.4) out = c.toDataURL('image/jpeg', (q -= 0.12))
    return out
  } finally {
    URL.revokeObjectURL(url)
  }
}

type FontDetail = { themeId: string; fonts: FontMap | null; rules: StyleRule[] | null; bg: BgSetting | null }
const announceFonts = (detail: FontDetail) => window.dispatchEvent(new CustomEvent(FONT_EVENT, { detail }))

function useAppliedStyles(themeId: string): string {
  const { username } = useContext(AdminAuthContext)
  const page = usePathname() || ''
  const [fonts, setFonts] = useState<FontMap | null>(null)
  const [rules, setRules] = useState<StyleRule[] | null>(null)
  const [bg, setBg] = useState<BgSetting | null>(null)

  useEffect(() => {
    setFonts(readFonts(username, themeId, page))
    setRules(readRules(username, themeId))
    setBg(readBg(username, themeId, page))
    const onChange = (e: Event) => {
      const d = (e as CustomEvent<FontDetail>).detail
      if (d.themeId !== themeId) return
      setFonts(d.fonts ?? readFonts(username, themeId, page))
      setRules(d.rules ?? readRules(username, themeId))
      setBg(d.bg ?? readBg(username, themeId, page))
    }
    const onDefaults = () => {
      setFonts(readFonts(username, themeId, page))
      setRules(readRules(username, themeId))
      setBg(readBg(username, themeId, page))
    }
    window.addEventListener(FONT_EVENT, onChange)
    window.addEventListener(DEFAULTS_EVENT, onDefaults)
    return () => {
      window.removeEventListener(FONT_EVENT, onChange)
      window.removeEventListener(DEFAULTS_EVENT, onDefaults)
    }
  }, [username, themeId, page])

  return [bgCss(bg), fontsCss(fonts), rulesCss(rules, page)].filter(Boolean).join('\n')
}

// ── Autofit to page ─────────────────────────────────────────────────────────

/** Sent (on window) whenever the admin page may no longer fit across: a font
 *  size or spacing edit, a window resize, or new content. A page whose table
 *  fits its own columns (Orders) listens for it and marks the table's box
 *  `data-own-fit`; every other table is fitted here. */
export const FIT_EVENT = 'r66-admin-fit'
/** Smallest a table is shrunk to before it is left to scroll. */
const MIN_FIT = 0.6

/** Autofit to page: once the theme has size or spacing edits on this page, a
 *  table wider than its box is scaled down (CSS zoom) until it fits, so the
 *  last columns are never cut off. Without such edits the page is untouched. */
function useAutoFit(css: string) {
  useEffect(() => {
    const main = document.querySelector<HTMLElement>('main[data-admin-main]')
    if (!main) return
    const sized = /font-size|padding|height:auto/.test(css)
    let raf = 0
    const fit = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        window.dispatchEvent(new Event(FIT_EVENT))
        main.querySelectorAll<HTMLElement>('table').forEach((t) => {
          if (t.closest('[data-own-fit]')) return
          const had = t.style.getPropertyValue('zoom')
          if (had) t.style.removeProperty('zoom')
          if (!sized) return
          const box = t.parentElement
          if (!box) return
          const avail = box.clientWidth
          const need = t.offsetWidth
          if (avail > 0 && need > avail + 1) t.style.setProperty('zoom', String(Math.max(MIN_FIT, avail / need)))
        })
      })
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(main)
    // New rows, a tab switch, a page change — only added/removed nodes, so our
    // own zoom (an attribute change) never re-triggers it.
    const mo = new MutationObserver(fit)
    mo.observe(main, { childList: true, subtree: true })
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      mo.disconnect()
      main.querySelectorAll<HTMLElement>('table').forEach((t) => t.style.removeProperty('zoom'))
    }
  }, [css])
}

/** True between the browser's beforeprint and afterprint (Print / Save as PDF). */
function usePrinting(): boolean {
  const [printing, setPrinting] = useState(false)
  useEffect(() => {
    // flushSync so the default look is in the DOM before the browser lays out the print.
    const on = () => flushSync(() => setPrinting(true))
    const off = () => setPrinting(false)
    window.addEventListener('beforeprint', on)
    window.addEventListener('afterprint', off)
    return () => {
      window.removeEventListener('beforeprint', on)
      window.removeEventListener('afterprint', off)
    }
  }, [])
  return printing
}

// ── Content area ────────────────────────────────────────────────────────────

/** Replaces the admin layout's <main>; applies the theme and font sizes to the
 *  content only, and makes every admin pop-up movable. */
export function AdminSkinMain({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  const [themeId] = useAdminThemeId()
  const printing = usePrinting()
  // Print / Save as PDF always uses the default look; the theme stays on screen.
  const skin = getSkin(printing ? DEFAULT_SKIN_ID : themeId)
  const css = useAppliedStyles(getSkin(themeId).id)
  useAutoFit(css)

  const extras = (
    <>
      {/* Font/spacing edits are screen-only: a PDF is laid out by admin-print.css */}
      {css && <style data-admin-fonts>{`@media screen{${css}}`}</style>}
      <AdminPopupMover />
    </>
  )

  if (skin.id === DEFAULT_SKIN_ID) {
    return (
      <>
        <main className={className} data-admin-main>
          {children}
        </main>
        {extras}
      </>
    )
  }

  return (
    <>
      <main
        className={className}
        data-admin-main
        data-skin={skin.id}
        data-skin-dark={skin.dark ? '1' : '0'}
        // The livery stripes are for the client account canvas; on admin pages
        // they show between cards, so the content area keeps a plain canvas.
        style={{ ...skinStyle(skin), backgroundImage: 'none' }}
      >
        {children}
      </main>
      {extras}
    </>
  )
}

// ── Pop-up ──────────────────────────────────────────────────────────────────

const iconBtn: React.CSSProperties = {
  width: 32,
  height: 32,
  borderRadius: 8,
  border: 0,
  background: '#F3F4F6',
  color: '#374151',
  fontSize: 18,
  lineHeight: 1,
  cursor: 'pointer',
  flexShrink: 0,
}
const smallBtn: React.CSSProperties = {
  minWidth: 30,
  height: 30,
  padding: '0 8px',
  borderRadius: 7,
  border: '1px solid #D1D5DB',
  background: '#FFFFFF',
  color: '#111827',
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
}

/**
 * Settings → Themes pop-up. A theme pick saves straight away; the pop-up closes
 * on the × button, a click outside the box, or Escape. The ⚙ on a theme swaps
 * the box to that theme's font settings, which stay open while you work —
 * there is no backdrop then, so the page can be scrolled and checked. Colours
 * are inline on purpose: the box sits outside the skinned area and must look
 * the same whatever theme is on. Movable and resizable via AdminPopupMover.
 */
export function AdminThemesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [themeId, setThemeId] = useAdminThemeId()
  const [settingsFor, setSettingsFor] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (open) setSettingsFor(null)
  }, [open])

  useEffect(() => {
    if (!open || settingsFor) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose, settingsFor])

  // In settings, a press inside the box must not count as an outside click for
  // a menu left open on the page (that would close it mid-edit). React listens
  // on the document, so this stops the native event first, at window capture.
  // Only mousedown/touchstart: the pop-up mover needs pointerdown.
  useEffect(() => {
    if (!open || settingsFor === null) return
    const stop = (e: Event) => {
      if (boxRef.current?.contains(e.target as Node)) e.stopPropagation()
    }
    window.addEventListener('mousedown', stop, true)
    window.addEventListener('touchstart', stop, true)
    return () => {
      window.removeEventListener('mousedown', stop, true)
      window.removeEventListener('touchstart', stop, true)
    }
  }, [open, settingsFor])

  if (!open) return null
  const inSettings = settingsFor !== null

  return (
    <div
      data-movable-popup
      onClick={inSettings ? undefined : onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: inSettings ? 'transparent' : 'rgba(17, 24, 39, 0.35)',
        // Settings stay open while the page is used: the overlay lets clicks
        // and scrolling through, only the box catches them.
        pointerEvents: inSettings ? 'none' : 'auto',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal={!inSettings}
        aria-label={inSettings ? 'Font settings' : 'Themes'}
        data-skin-swatches
        ref={boxRef}
        onClick={(e) => e.stopPropagation()}
        style={{
          pointerEvents: 'auto',
          width: 440,
          height: 'min(78vh, 640px)',
          background: '#FFFFFF',
          color: '#111827',
          borderRadius: 14,
          boxShadow: '0 20px 50px rgba(0,0,0,0.3)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {inSettings ? (
          <FontSettings themeId={settingsFor} onBack={() => setSettingsFor(null)} />
        ) : (
          <ThemeList
            themeId={themeId}
            onPick={setThemeId}
            onSettings={(id) => {
              setThemeId(id)
              setSettingsFor(id)
            }}
            onClose={onClose}
          />
        )}
      </div>
    </div>
  )
}

function PanelHeader({
  title,
  subtitle,
  onClose,
  closeLabel,
}: {
  title: string
  subtitle: string
  onClose: () => void
  closeLabel: string
}) {
  return (
    <div
      title="Drag to move · drag the bottom-right corner to resize"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        padding: '12px 16px',
        borderBottom: '1px solid #E5E7EB',
        cursor: 'move',
        userSelect: 'none',
        flexShrink: 0,
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 700, fontSize: 17 }}>{title}</div>
        <div style={{ fontSize: 13, color: '#4B5563' }}>{subtitle}</div>
      </div>
      <button type="button" onClick={onClose} aria-label={closeLabel} title={closeLabel} style={iconBtn}>
        ×
      </button>
    </div>
  )
}

function ThemeList({
  themeId,
  onPick,
  onSettings,
  onClose,
}: {
  themeId: string
  onPick: (id: string) => void
  onSettings: (id: string) => void
  onClose: () => void
}) {
  return (
    <>
      <PanelHeader title="Themes" subtitle="Saved as soon as you pick one. ⚙ edits the page for that theme." onClose={onClose} closeLabel="Close" />
      <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {ADMIN_THEMES.map((t) => {
          const selected = t.id === themeId
          return (
            <div
              key={t.id}
              role="button"
              tabIndex={0}
              onClick={() => onPick(t.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onPick(t.id)
                }
              }}
              aria-pressed={selected}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                padding: '10px 12px',
                borderRadius: 10,
                cursor: 'pointer',
                border: `2px solid ${selected ? t.colors.accent : '#E5E7EB'}`,
                background: selected ? '#F9FAFB' : '#FFFFFF',
                flexShrink: 0,
              }}
            >
              {/* aria-label matches the livery swatch rules in account-skin-*.css */}
              <button
                type="button"
                tabIndex={-1}
                aria-label={`${t.name} theme`}
                style={{
                  position: 'relative',
                  overflow: 'hidden',
                  flexShrink: 0,
                  width: t.logo ? 64 : 34,
                  height: 34,
                  borderRadius: t.logo ? 8 : 9999,
                  padding: 0,
                  border: `1px solid ${t.colors.border}`,
                  background: `linear-gradient(135deg, ${t.colors.surface} 0 50%, ${t.colors.accent} 50% 100%)`,
                  pointerEvents: 'none',
                }}
              >
                <SkinLogo skin={t} radius={8} />
              </button>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 15 }}>{t.name}</div>
                <div style={{ fontSize: 13, color: '#4B5563' }}>{t.blurb}</div>
              </div>
              {selected && (
                <span aria-hidden style={{ color: t.colors.accent, fontWeight: 700, fontSize: 16 }}>
                  ✓
                </span>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onSettings(t.id)
                }}
                aria-label={`${t.name} font settings`}
                title="Theme settings — edit the page"
                style={{ ...iconBtn, fontSize: 16 }}
              >
                ⚙
              </button>
            </div>
          )
        })}
      </div>
    </>
  )
}

function FontSettings({ themeId, onBack }: { themeId: string; onBack: () => void }) {
  const { username } = useContext(AdminAuthContext)
  const page = usePathname() || ''
  const [sizes, setSizes] = useState<{ token: string; count: number }[]>([])
  const [saved, setSaved] = useState<FontMap>({})
  const [draft, setDraft] = useState<FontMap>({})
  const [savedRules, setSavedRules] = useState<StyleRule[]>([])
  const [rules, setRules] = useState<StyleRule[]>([])
  const [selected, setSelected] = useState<{ sel: string; label: string } | null>(null)
  // Items stepped out of with "Box around it", so "Back in" can return.
  const [trail, setTrail] = useState<{ sel: string; label: string }[]>([])
  const pick = (s: { sel: string; label: string } | null) => {
    setTrail([])
    setSelected(s)
  }
  /** The box the selected item sits in (the nearest one with its own look). */
  const outer = (() => {
    if (!selected) return null
    const el = safeAll(selected.sel)[0]
    const s = el?.parentElement ? selectorFor(el.parentElement) : null
    return s ? { sel: s.sel, label: labelFor(s.el) } : null
  })()
  const [savedBg, setSavedBg] = useState<BgSetting>(NO_BG)
  const [bgDraft, setBgDraft] = useState<BgSetting>(NO_BG)
  const [flash, setFlash] = useState('')
  // Paused = the page works normally (open a menu or dropdown), then resume
  // and click inside it to edit it.
  const [paused, setPaused] = useState(false)
  const palette = getSkin(themeId).palette

  useEffect(() => {
    const s = readFonts(username, themeId, page) || {}
    const r = readRules(username, themeId) || []
    setSaved(s)
    setDraft(s)
    setSavedRules(r)
    // Backgrounds set before gaps existed: work out the gap for those on this
    // page (shows as an unsaved change — Save keeps it).
    let fixed = false
    const withPad = r.map((x) => {
      if (!x.bg || x.pad !== undefined || !onPage(x, page)) return x
      const p = needsPad(x.sel)
      if (p === undefined) return x
      fixed = true
      return { ...x, pad: p }
    })
    setRules(withPad)
    if (fixed) announceFonts({ themeId, fonts: s, rules: withPad, bg: readBg(username, themeId, page) || NO_BG })
    pick(null)
    const b = readBg(username, themeId, page) || NO_BG
    setSavedBg(b)
    setBgDraft(b)
    setSizes(scanPageSizes())
  }, [username, themeId, page])

  const pxOf = (token: string) => draft[token] ?? defaultPx(token)
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved) || JSON.stringify(rules) !== JSON.stringify(savedRules) || JSON.stringify(bgDraft) !== JSON.stringify(savedBg)

  const update = (next: FontMap) => {
    // Sizes back at their default are dropped, so the stored map stays small.
    const clean: FontMap = {}
    for (const [k, v] of Object.entries(next)) if (v !== defaultPx(k)) clean[k] = v
    setDraft(clean)
    announceFonts({ themeId, fonts: clean, rules, bg: bgDraft })
  }

  const setRulesLive = (next: StyleRule[]) => {
    // An item with nothing left set is dropped.
    const clean = next.filter((r) => r.size || r.color || r.bg || r.bold !== undefined || r.hoverColor || r.hoverBg)
    setRules(clean)
    announceFonts({ themeId, fonts: draft, rules: clean, bg: bgDraft })
  }
  const setBgLive = (next: BgSetting) => {
    setBgDraft(next)
    announceFonts({ themeId, fonts: draft, rules, bg: next })
  }
  const current = selected ? rules.find((r) => sameItem(r, selected.sel, page)) : undefined
  const pageRules = rules.filter((r) => onPage(r, page))
  const editSelected = (patch: Partial<StyleRule>) => {
    if (!selected) return
    const legacy = rules.find((r) => !r.page && r.sel === selected.sel && onPage(r, page))
    const base: StyleRule = current || (legacy ? { ...legacy, except: undefined, page } : { sel: selected.sel, label: selected.label, page })
    const merged: StyleRule = { ...base, ...patch }
    if (patch.bg && merged.pad === undefined) merged.pad = needsPad(selected.sel) ?? false
    for (const k of Object.keys(patch) as (keyof StyleRule)[]) if (patch[k] === undefined) delete merged[k]
    if (current) return setRulesLive(rules.map((r) => (r === current ? merged : r)))
    const hidden = legacy ? rules.map((r) => (r === legacy ? hideHere(r, page) : r)) : rules
    setRulesLive([...hidden, merged])
  }
  const setPx = (token: string, px: number) =>
    update({ ...draft, [token]: Math.min(MAX_PX, Math.max(MIN_PX, Math.round(px))) })
  const bumpAll = (by: number) => {
    const next: FontMap = { ...draft }
    for (const { token } of sizes) next[token] = Math.min(MAX_PX, Math.max(MIN_PX, pxOf(token) + by))
    update(next)
  }
  /** Size presets: every size on the page = its standard size + the step.
   *  Small is the standard admin sizes. */
  const applyPreset = (by: number) => {
    const next: FontMap = {}
    for (const { token } of sizes) next[token] = Math.min(MAX_PX, Math.max(MIN_PX, defaultPx(token) + by))
    update(next)
  }
  const activePreset = SIZE_PRESETS.find((p) =>
    sizes.every(({ token }) => pxOf(token) === Math.min(MAX_PX, Math.max(MIN_PX, defaultPx(token) + p.by))),
  )?.by
  const save = () => {
    // Sizes are saved for this page only (an empty map still overrides the old
    // theme-wide one, so "all back to default" sticks here).
    writeLocal(pageFontsKey(username, themeId, page), JSON.stringify(draft))
    writeLocal(rulesKey(username, themeId), rules.length ? JSON.stringify(rules) : null)
    // Written for this page only, and only when changed here — an untouched
    // page keeps showing the older theme-wide image without copying it.
    const bgOk = JSON.stringify(bgDraft) === JSON.stringify(savedBg) || writeLocal(pageBgKey(username, themeId, page), JSON.stringify(bgDraft))
    setSaved(draft)
    setSavedRules(rules)
    if (bgOk) setSavedBg(bgDraft)
    announceFonts({ themeId, fonts: null, rules: null, bg: null })
    setFlash(bgOk ? 'Saved ✓' : 'Saved — but the image is too big to keep; try a smaller one')
    window.setTimeout(() => setFlash(''), 1800)
  }
  const back = () => {
    announceFonts({ themeId, fonts: null, rules: null, bg: null }) // drops anything unsaved
    onBack()
  }

  // What the selected item looks like right now (after any live edits).
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [, redraw] = useState(0)
  const info = selected ? describeItem(selected.sel) : null
  const hoverInfo = selected ? describeHover(selected.sel, current) : null
  // The colours this page's buttons use, offered beside the palette so a
  // picked item can match another button (blue, red, green, purple …).
  const pageColours = selected ? buttonColours() : []
  useEffect(() => {
    if (selected) scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }, [selected?.sel])
  useEffect(() => {
    // The <style> with live edits lands a frame after this render — re-read.
    const id = requestAnimationFrame(() => redraw((n) => n + 1))
    return () => cancelAnimationFrame(id)
  }, [rules, draft])

  const curSize = current?.size ??(selected ? Math.round(parseFloat(firstMatchStyle(selected.sel, 'fontSize')) || 14) : 14)

  return (
    <>
      <PanelHeader
        title={`${themeName(themeId)} — Theme settings`}
        subtitle="Click = pick to edit · Double-click = use it (open a menu, run an action). Save to keep; × goes back."
        onClose={back}
        closeLabel="Back to Themes"
      />
      {!paused && <PageEditor selected={selected?.sel ?? null} onSelect={pick} />}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '8px 16px',
          background: paused ? '#FEF3C7' : '#ECFDF5',
          borderBottom: '1px solid #E5E7EB',
          flexShrink: 0,
          fontSize: 13,
        }}
      >
        <span style={{ color: paused ? '#92400E' : '#065F46', fontWeight: 600 }}>
          {paused ? 'Editing paused — use the page (open a menu), then resume' : 'Editing on — click picks, double-click opens menus'}
        </span>
        <button type="button" style={smallBtn} onClick={() => setPaused((v) => !v)}>
          {paused ? '▶ Resume' : '⏸ Pause'}
        </button>
      </div>

      <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px 16px' }}>
        {/* ── Selected item ── */}
        <div style={{ padding: '6px 0 12px', borderBottom: '1px solid #E5E7EB' }}>
          {!selected ? (
            <div style={{ fontSize: 14, color: '#4B5563', padding: '10px 12px', background: '#F3F4F6', borderRadius: 8 }}>
              👆 Click any text, row or box on the page. That item changes — in every row of a list — on this page only. Clicked a label inside a coloured box? Use ⬆ Box around it to colour the box.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    “{selected.label}”
                  </div>
                  <div style={{ fontSize: 12, color: '#6B7280' }}>This item, this page only</div>
                  {info && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4, fontSize: 12, color: '#111827' }}>
                      <span style={{ fontWeight: 700 }}>Now:</span>
                      <span>
                        {info.px}px <span style={{ color: '#6B7280' }}>({info.token === 'base' ? 'body text' : info.token})</span>
                      </span>
                      <span>·</span>
                      <span title="Text colour" style={{ width: 14, height: 14, borderRadius: 9999, background: info.color, border: '1px solid #9CA3AF' }} />
                      <span>{info.color}{colourName(info.color, palette)}</span>
                      <span>·</span>
                      <span>{info.weight >= 600 ? 'bold' : 'normal'} ({info.weight})</span>
                      <span>·</span>
                      <span>background</span>
                      {info.bg ? (
                        <>
                          <span style={{ width: 14, height: 14, borderRadius: 3, background: info.bg, border: '1px solid #9CA3AF' }} />
                          <span>{info.bg}{colourName(info.bg, palette)}</span>
                        </>
                      ) : (
                        <span style={{ color: '#6B7280' }}>none</span>
                      )}
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 }}>
                  <button type="button" style={smallBtn} onClick={() => pick(null)} title="Stop editing this item">
                    Done
                  </button>
                  <button type="button" style={{ ...smallBtn, opacity: outer ? 1 : 0.4 }} disabled={!outer}
                    title="Edit the box this item sits in (e.g. the coloured box around a bold label)"
                    onClick={() => {
                      if (!outer || !selected) return
                      setTrail((t) => [...t, selected])
                      setSelected(outer)
                    }}>
                    ⬆ Box around it
                  </button>
                  {trail.length > 0 && (
                    <button type="button" style={smallBtn} title="Back to the item inside"
                      onClick={() => {
                        setSelected(trail[trail.length - 1])
                        setTrail((t) => t.slice(0, -1))
                      }}>
                      ⬇ Back in
                    </button>
                  )}
                </div>
              </div>
              <Row label="Size">
                <button type="button" style={smallBtn} onClick={() => editSelected({ size: Math.max(MIN_PX, curSize - 1) })}>
                  −
                </button>
                <input
                  type="number"
                  min={MIN_PX}
                  max={MAX_PX}
                  value={curSize}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value)
                    if (!isNaN(v)) editSelected({ size: Math.min(MAX_PX, Math.max(MIN_PX, Math.round(v))) })
                  }}
                  aria-label="Selected item size in px"
                  style={{ width: 56, height: 30, textAlign: 'center', border: '1px solid #D1D5DB', borderRadius: 7, fontSize: 14, color: '#111827', background: '#FFFFFF' }}
                />
                <button type="button" style={smallBtn} onClick={() => editSelected({ size: Math.min(MAX_PX, curSize + 1) })}>
                  +
                </button>
                {current?.size && (
                  <button type="button" style={smallBtn} onClick={() => editSelected({ size: undefined })} title="Back to the theme's size">
                    ↺
                  </button>
                )}
              </Row>
              <Row label="Text colour">
                <ColourChoice
                  palette={palette}
                  extra={pageColours}
                  value={current?.color}
                  fallback={toHex(firstMatchStyle(selected.sel, 'color'))}
                  onPick={(c) => editSelected({ color: c })}
                  what="Text colour"
                />
              </Row>
              <Row label="Bold">
                {([['Theme', undefined], ['Bold', true], ['Normal', false]] as const).map(([name, v]) => (
                  <button key={name} type="button" onClick={() => editSelected({ bold: v })}
                    style={{ ...smallBtn, background: current?.bold === v ? '#2563EB' : '#FFFFFF', color: current?.bold === v ? '#FFFFFF' : '#111827', fontWeight: name === 'Bold' ? 800 : 500 }}>
                    {name}
                  </button>
                ))}
              </Row>
              <Row label="Background">
                <ColourChoice
                  palette={palette}
                  extra={pageColours}
                  value={current?.bg}
                  fallback={toHex(firstMatchStyle(selected.sel, 'backgroundColor'))}
                  onPick={(c) => editSelected({ bg: c })}
                  what="Background"
                />
              </Row>

              {/* ── On hover ── */}
              <div style={{ marginTop: 4, paddingTop: 10, borderTop: '1px dashed #E5E7EB', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>
                  On hover{' '}
                  <span style={{ fontWeight: 400, color: '#6B7280', fontSize: 12 }}>
                    {hoverInfo
                      ? `now: text ${hoverInfo.color}${colourName(hoverInfo.color, palette)} · background ${hoverInfo.bg ? hoverInfo.bg + colourName(hoverInfo.bg, palette) : 'none'}`
                      : 'no hover colours yet'}{' '}
                    — point at the item on the page to see it
                  </span>
                </div>
                <Row label="Hover text">
                  <ColourChoice
                    palette={palette}
                    extra={pageColours}
                    value={current?.hoverColor}
                    fallback={hoverInfo?.color || '#000000'}
                    onPick={(c) => editSelected({ hoverColor: c })}
                    what="Hover text colour"
                  />
                </Row>
                <Row label="Hover background">
                  <ColourChoice
                    palette={palette}
                    extra={pageColours}
                    value={current?.hoverBg}
                    fallback={hoverInfo?.bg || '#FFFFFF'}
                    onPick={(c) => editSelected({ hoverBg: c })}
                    what="Hover background"
                  />
                </Row>
              </div>
            </div>
          )}
        </div>

        {/* ── Page background image ── */}
        <div style={{ padding: '12px 0', borderBottom: '1px solid #E5E7EB', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 14, fontWeight: 700 }}>Background image</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div
              aria-hidden
              style={{
                width: 72,
                height: 44,
                borderRadius: 6,
                border: '1px solid #D1D5DB',
                background: bgDraft.image ? `center / cover no-repeat url("${bgDraft.image}")` : '#F3F4F6',
                flexShrink: 0,
              }}
            />
            <label style={{ ...smallBtn, display: 'inline-flex', alignItems: 'center' }}>
              {bgDraft.image ? 'Change image…' : 'Choose image…'}
              <input
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (!file) return
                  try {
                    setBgLive({ ...bgDraft, image: await shrinkImage(file) })
                  } catch {
                    setFlash('Could not read that image')
                  }
                }}
              />
            </label>
            {bgDraft.image && (
              <button type="button" style={smallBtn} onClick={() => setBgLive({ ...bgDraft, image: undefined })}>
                Remove
              </button>
            )}
          </div>
          <Row label="Opacity">
            <input
              type="range"
              min={0}
              max={100}
              value={bgDraft.opacity}
              disabled={!bgDraft.image}
              onChange={(e) => setBgLive({ ...bgDraft, opacity: Number(e.target.value) })}
              aria-label="Background image opacity"
              style={{ flex: 1, minWidth: 120 }}
            />
            <span style={{ width: 44, textAlign: 'right', fontSize: 14, fontWeight: 600 }}>{bgDraft.opacity}%</span>
          </Row>
        </div>

        <div style={{ paddingTop: 4 }}>
          {pageRules.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>Edited items on this page ({pageRules.length})</div>
              {pageRules.map((r) => (
                <div key={`${r.page ?? '*'}|${r.sel}`} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 0' }}>
                  <button type="button" onClick={() => pick({ sel: r.sel, label: r.label })}
                    style={{ flex: 1, minWidth: 0, textAlign: 'left', border: 0, background: 'transparent', color: '#1D4ED8', fontSize: 13, cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: 0 }}>
                    {!r.page && <span title="Saved before edits were per page — shows on every page. Editing or × here affects this page only." style={{ color: '#B45309' }}>[all pages] </span>}“{r.label}”{r.size ? ` · ${r.size}px` : ''}{r.bold !== undefined ? (r.bold ? ' · bold' : ' · normal') : ''}
                  </button>
                  {r.color && <span title="Text colour" style={{ width: 14, height: 14, borderRadius: 9999, background: r.color, border: '1px solid #9CA3AF' }} />}
                  {r.bg && <span title="Background" style={{ width: 14, height: 14, borderRadius: 3, background: r.bg, border: '1px solid #9CA3AF' }} />}
                  {(r.hoverColor || r.hoverBg) && (
                    <span title={`Hover: ${r.hoverColor || 'theme'} on ${r.hoverBg || 'theme'}`} style={{ fontSize: 11, color: '#6B7280' }}>
                      hover
                    </span>
                  )}
                  <button type="button" onClick={() => setRulesLive(r.page ? rules.filter((x) => x !== r) : rules.map((x) => (x === r ? hideHere(x, page) : x)))} aria-label={`Remove edit for ${r.label}`} title="Undo this item"
                    style={{ border: 0, background: 'transparent', color: '#6B7280', cursor: 'pointer', fontSize: 15 }}>
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '12px 0 6px',
          flexWrap: 'wrap',
        }}
      >
        <span style={{ fontSize: 14, fontWeight: 600, width: '100%' }}>Text size</span>
        {SIZE_PRESETS.map((p) => {
          const on = activePreset === p.by
          return (
            <button
              key={p.label}
              type="button"
              aria-pressed={on}
              style={{ ...smallBtn, ...(on ? { background: '#2563EB', borderColor: '#2563EB', color: '#FFFFFF', fontWeight: 600 } : {}) }}
              onClick={() => applyPreset(p.by)}
              title={p.by ? `Every size ${p.by}px bigger than standard` : 'Standard sizes'}
            >
              {p.label}
            </button>
          )
        })}
        <span style={{ fontSize: 14, fontWeight: 600, width: '100%', marginTop: 6 }}>All sizes</span>
        <button type="button" style={smallBtn} onClick={() => bumpAll(-1)} title="Make every size 1px smaller">
          A−
        </button>
        <button type="button" style={smallBtn} onClick={() => bumpAll(1)} title="Make every size 1px bigger">
          A+
        </button>
        <button type="button" style={smallBtn} onClick={() => update({})} title="Back to the standard sizes">
          Reset sizes
        </button>
        <button
          type="button"
          style={smallBtn}
          onClick={() => setSizes(scanPageSizes())}
          title="Look again at the page — use after opening a different page"
        >
          ↻ Rescan page
        </button>
      </div>

        {sizes.map(({ token, count }) => {
          const px = pxOf(token)
          const changed = px !== defaultPx(token)
          const isSel = info?.token === token
          return (
            <div
              key={token}
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr auto',
                gap: '4px 10px',
                alignItems: 'center',
                padding: isSel ? '10px 8px' : '10px 0',
                borderBottom: '1px solid #F3F4F6',
                background: isSel ? '#EFF6FF' : undefined,
                borderLeft: isSel ? '3px solid #2563EB' : undefined,
                borderRadius: isSel ? 6 : undefined,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>
                  {isSel && <span style={{ color: '#2563EB' }}>◀ selected · </span>}
                  {sizeLabel(token)}{' '}
                  <span style={{ fontWeight: 400, color: '#6B7280', fontSize: 12 }}>
                    {token === 'base' ? 'no size set' : token} · standard {defaultPx(token)}px
                    {token !== 'base' && ` · ${count} on page`}
                  </span>
                </div>
                <div
                  style={{
                    fontSize: px,
                    lineHeight: 1.3,
                    color: changed ? '#111827' : '#374151',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  Sample text 123
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button type="button" style={smallBtn} onClick={() => setPx(token, px - 1)} aria-label={`Smaller ${token}`}>
                  −
                </button>
                <input
                  type="number"
                  min={MIN_PX}
                  max={MAX_PX}
                  value={px}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value)
                    if (!isNaN(v)) setPx(token, v)
                  }}
                  aria-label={`${token} size in px`}
                  style={{
                    width: 56,
                    height: 30,
                    textAlign: 'center',
                    border: `1px solid ${changed ? '#2563EB' : '#D1D5DB'}`,
                    borderRadius: 7,
                    fontSize: 14,
                    color: '#111827',
                    background: '#FFFFFF',
                  }}
                />
                <button type="button" style={smallBtn} onClick={() => setPx(token, px + 1)} aria-label={`Bigger ${token}`}>
                  +
                </button>
              </div>
              <input
                type="range"
                min={MIN_PX}
                max={MAX_PX}
                value={px}
                onChange={(e) => setPx(token, parseFloat(e.target.value))}
                aria-label={`${token} size slider`}
                style={{ gridColumn: '1 / -1', width: '100%' }}
              />
            </div>
          )
        })}
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '12px 16px',
          borderTop: '1px solid #E5E7EB',
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: 13, color: flash ? '#047857' : '#6B7280', fontWeight: flash ? 600 : 400 }}>
          {flash || (dirty ? 'Unsaved changes' : 'No unsaved changes')}
        </span>
        <button
          type="button"
          onClick={save}
          disabled={!dirty}
          style={{
            height: 36,
            padding: '0 18px',
            borderRadius: 8,
            border: 0,
            background: dirty ? '#2563EB' : '#9CA3AF',
            color: '#FFFFFF',
            fontSize: 14,
            fontWeight: 700,
            cursor: dirty ? 'pointer' : 'default',
          }}
        >
          Save
        </button>
      </div>
    </>
  )
}

// ── Page editor helpers ─────────────────────────────────────────────────────

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      <span style={{ width: 86, fontSize: 13, fontWeight: 600, color: '#374151' }}>{label}</span>
      {children}
    </div>
  )
}

function safeAll(sel: string): Element[] {
  try {
    return [...document.querySelectorAll(sel)]
  } catch {
    return []
  }
}

function firstMatchStyle(sel: string, prop: 'fontSize' | 'color' | 'backgroundColor'): string {
  const el = safeAll(sel)[0]
  return el ? getComputedStyle(el)[prop] : ''
}

/** Computed colour (rgb(), rgba() or color(srgb …)) → #rrggbb for <input type=color>. */
function toHex(css: string): string {
  const m = css.match(/[\d.]+/g)
  if (!m || m.length < 3) return '#000000'
  const k = css.startsWith('color(') ? 255 : 1
  return '#' + m.slice(0, 3).map((v) => Math.round(parseFloat(v) * k).toString(16).padStart(2, '0')).join('')
}

/**
 * Edit mode on the page while Theme settings are open: hovering outlines what a
 * click would pick, a click selects it (and does nothing else — links and
 * buttons in the content area don't fire), a double-click uses the item as
 * normal (opens a menu, runs an action), and every item matching the selection
 * is outlined. Only the admin <main> is editable.
 */
function PageEditor({ selected, onSelect }: { selected: string | null; onSelect: (s: { sel: string; label: string } | null) => void }) {
  const layer = useRef<HTMLDivElement | null>(null)
  const hovered = useRef<Element | null>(null)
  const selRef = useRef(selected)
  selRef.current = selected
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
    const inMain = (t: EventTarget | null) => t instanceof Element && !!t.closest('main[data-admin-main]')
    const block = (e: Event) => {
      if (!inMain(e.target)) return
      e.preventDefault()
      e.stopPropagation()
    }
    // Switched-off controls (disabled buttons, inputs) never receive a press, so
    // while editing they let it fall through to the box behind them (CSS below)
    // and the point is matched back to the control here — every box is pickable.
    const hit = (e: MouseEvent): Element => {
      let t = e.target as Element
      for (const d of t.querySelectorAll(':disabled')) {
        const r = d.getBoundingClientRect()
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) t = d
      }
      return t
    }
    const onMove = (e: PointerEvent) => {
      hovered.current = inMain(e.target) ? selectorFor(hit(e))?.el ?? null : null
    }
    // Double-click = use the page as normal: a second click on the same item
    // within DOUBLE_MS is passed through as a plain click, so "Actions" opens its
    // menu and a menu item runs its action or opens its pop-up. Detected here
    // because the blocked press means the browser never fires dblclick.
    const DOUBLE_MS = 450
    let last: { t: number; el: EventTarget } | null = null
    let passing = false
    const onClick = (e: MouseEvent) => {
      if (passing || !inMain(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      const target = hit(e)
      const now = Date.now()
      if (last && last.el === target && now - last.t < DOUBLE_MS) {
        last = null
        passing = true
        try {
          target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: e.clientX, clientY: e.clientY }))
        } finally {
          passing = false
        }
        return
      }
      last = { t: now, el: target }
      const s = selectorFor(target)
      if (s) onSelect({ sel: s.sel, label: labelFor(s.el) })
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onSelect(null)
    }
    document.addEventListener('pointermove', onMove, true)
    document.addEventListener('pointerdown', block, true)
    document.addEventListener('mousedown', block, true)
    document.addEventListener('click', onClick, true)
    window.addEventListener('keydown', onKey)

    // Outlines follow scrolling and live edits: redrawn every frame.
    let raf = 0
    const box = (r: DOMRect, style: string) =>
      `<div style="position:fixed;left:${r.left - 2}px;top:${r.top - 2}px;width:${r.width + 4}px;height:${r.height + 4}px;${style}"></div>`
    const draw = () => {
      const el = layer.current
      if (el) {
        let html = ''
        if (selRef.current)
          for (const m of safeAll(selRef.current).slice(0, 200)) {
            const r = m.getBoundingClientRect()
            if (r.bottom > 0 && r.top < window.innerHeight && r.width) html += box(r, 'border:2px dashed #F59E0B;border-radius:4px')
          }
        if (hovered.current) html += box(hovered.current.getBoundingClientRect(), 'border:2px solid #3B82F6;border-radius:4px;background:rgba(59,130,246,.08)')
        el.innerHTML = html
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)

    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener('pointermove', onMove, true)
      document.removeEventListener('pointerdown', block, true)
      document.removeEventListener('mousedown', block, true)
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [onSelect])

  if (!mounted) return null
  return createPortal(
    <>
      <style>{'main[data-admin-main], main[data-admin-main] * { cursor: crosshair !important; } main[data-admin-main] :disabled, main[data-admin-main] :disabled * { pointer-events: none !important; }'}</style>
      <div ref={layer} aria-hidden style={{ position: 'fixed', inset: 0, zIndex: 59, pointerEvents: 'none' }} />
    </>,
    document.body,
  )
}

/** Colour options for an edited item: a free picker, then the theme's palette
 *  swatches when it has one (Ferrari, Red Bull), otherwise a few quick swatches. */
function ColourChoice({
  palette,
  extra = [],
  value,
  fallback,
  onPick,
  what,
}: {
  palette?: { name: string; hex: string }[]
  extra?: string[]
  value?: string
  fallback: string
  onPick: (c: string | undefined) => void
  what: string
}) {
  const base = palette ?? ['#FFFFFF', '#111827', '#FFCC00', '#E21B4D', '#22C55E', '#3B82F6'].map((hex) => ({ name: hex, hex }))
  const have = new Set(base.map((c) => c.hex.toUpperCase()))
  const fromPage = extra.filter((h) => !have.has(h)).map((hex) => ({ name: `Page button ${hex}`, hex }))
  const swatches = [...base, ...fromPage]
  return (
    <>
      <input
        type="color"
        value={value || fallback}
        onChange={(e) => onPick(e.target.value)}
        aria-label={`${what} — any colour`}
        title="Any colour"
        style={{ width: 44, height: 30, border: '1px solid #D1D5DB', borderRadius: 7, padding: 2, background: '#FFFFFF' }}
      />
      {swatches.map((c) => {
        const on = value?.toUpperCase() === c.hex.toUpperCase()
        return (
          <button
            key={c.hex}
            type="button"
            onClick={() => onPick(c.hex)}
            title={`${c.name} ${c.hex}`}
            aria-label={`${what} ${c.name}`}
            aria-pressed={on}
            style={{
              width: 26,
              height: 26,
              borderRadius: 9999,
              border: on ? '3px solid #2563EB' : '1px solid #9CA3AF',
              background: c.hex,
              cursor: 'pointer',
              padding: 0,
            }}
          />
        )
      })}
      {value && (
        <button type="button" style={smallBtn} onClick={() => onPick(undefined)} title="Back to the theme's colour">
          ↺
        </button>
      )}
    </>
  )
}

/** The selected item as it looks now: size and which size class gives it,
 *  text colour, weight, and its own background (null when see-through). */
function describeItem(sel: string): { px: number; token: string; color: string; weight: number; bg: string | null } | null {
  const el = safeAll(sel)[0]
  if (!el) return null
  const cs = getComputedStyle(el)
  let token = 'base'
  for (let e: Element | null = el; e && e.matches('main[data-admin-main] *'); e = e.parentElement) {
    const t = [...e.classList].find((c) => SIZE_TOKEN.test(c))
    if (t) {
      token = t
      break
    }
  }
  const alpha = (cs.backgroundColor.match(/[\d.]+/g) || [])[3]
  const bg = alpha !== undefined && parseFloat(alpha) === 0 ? null : toHex(cs.backgroundColor).toUpperCase()
  return {
    px: Math.round(parseFloat(cs.fontSize)),
    token,
    color: toHex(cs.color).toUpperCase(),
    weight: parseInt(cs.fontWeight, 10) || 400,
    bg,
  }
}

/** Solid background colours of the buttons on this admin page (most used
 *  first, at most 8). White, black and greys are left out — the quick
 *  swatches cover those. */
function buttonColours(): string[] {
  const count = new Map<string, number>()
  document.querySelectorAll('main[data-admin-main] button, main[data-admin-main] a').forEach((el) => {
    const bg = getComputedStyle(el).backgroundColor
    const alpha = (bg.match(/[\d.]+/g) || [])[3]
    if (alpha !== undefined && parseFloat(alpha) < 0.5) return
    const hex = toHex(bg).toUpperCase()
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
    if (Math.max(r, g, b) - Math.min(r, g, b) < 24) return
    count.set(hex, (count.get(hex) || 0) + 1)
  })
  return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([h]) => h)
}

/** " (Livery yellow)" when a colour is one of the theme's palette swatches. */
function colourName(hex: string, palette?: { name: string; hex: string }[]): string {
  const p = palette?.find((c) => c.hex.toUpperCase() === hex.toUpperCase())
  return p ? ` (${p.name})` : ''
}

/**
 * The selected item's hover colours: an edited hover wins; otherwise its
 * hover: classes are tried on a hidden copy (plain bg-/text- versions, so the
 * theme's remaps apply). Null when the item has no hover colours at all.
 */
function describeHover(sel: string, rule?: StyleRule): { color: string; bg: string | null } | null {
  const el = safeAll(sel)[0]
  if (!el) return null
  const hoverClasses = [...el.classList].filter((c) => /^hover:(text|bg)-/.test(c)).map((c) => c.slice(6))
  let color: string | null = rule?.hoverColor ?? null
  let bg: string | null = rule?.hoverBg ?? null
  if (hoverClasses.length && (!color || !bg)) {
    const probe = el.cloneNode(false) as HTMLElement
    probe.textContent = 'x'
    // Drop the plain colour classes so they can't outrank the hover ones.
    ;[...probe.classList].filter((c) => /^(text|bg)-/.test(c)).forEach((c) => probe.classList.remove(c))
    probe.classList.add(...hoverClasses)
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none'
    el.parentElement?.appendChild(probe)
    const cs = getComputedStyle(probe)
    if (!color && hoverClasses.some((c) => c.startsWith('text-'))) color = toHex(cs.color).toUpperCase()
    if (!bg && hoverClasses.some((c) => c.startsWith('bg-'))) {
      const a = (cs.backgroundColor.match(/[\d.]+/g) || [])[3]
      bg = a !== undefined && parseFloat(a) === 0 ? null : toHex(cs.backgroundColor).toUpperCase()
    }
    probe.remove()
  }
  if (!color && !bg) return null
  return { color: color || toHex(getComputedStyle(el).color).toUpperCase(), bg }
}
