'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  compareSku,
  formatZAR,
  accountById,
  calcEstRetailZAR,
  isLocalSupplierCurrency,
  isNsrSupplier,
} from '@/lib/preorder-pricing'
import CatalogueImportModal from '@/components/admin/catalogue-import-modal'
import SidewaysSyncPanel from '@/components/admin/sideways-sync-panel'
import NsrSyncPanel from '@/components/admin/nsr-sync-panel'
import CatalogueAutoScanPanel from '@/components/admin/catalogue-auto-scan-panel'
import { SIDEWAYS_SUPPLIER_ID } from '@/lib/sideways-boutique'
import type { CostingAccount, SupplierCatalogueItem } from '@/types/supplier-preorder'

interface Supplier {
  id: string
  name: string
  preferredCurrency?: string
  brands?: string[]
  defaultAccount?: 'JDM' | 'R66'
}

const CURRENCIES = ['EUR', 'USD', 'GBP', 'ZAR', 'CHF', 'JPY', 'AUD', 'CAD', 'HKD', 'CNY']

type SortKey = 'brand' | 'sku' | 'description' | 'category' | 'wholesale' | 'retail' | 'live'

/** Filter value for rows with no Item Category yet. */
const NO_CATEGORY = '__none__'

/** Only the Slotcar Supply sheet gets the signed-in price update. */
const IS_SCS = /slot\s*cars?\s*supply/i

interface ScsStatus {
  job: { running: boolean; progress: string }
  configured: boolean
  /** Rows a finished scan staged — waiting for Apply / Discard. */
  staged: number
  report: null | {
    startedAt: string
    finishedAt: string | null
    status: 'running' | 'done' | 'stopped'
    message: string
    total: number
    checked: number
    unchanged: number
    changes: { sku: string; oldWholesale: number; newWholesale: number; oldMsrp: number; newMsrp: number }[]
    descriptions?: { sku: string; oldDescription: string; newDescription: string }[]
    notFound: string[]
    noPrice: string[]
  }
}

const blankRow = () => ({
  id: '',
  brand: '',
  sku: '',
  description: '',
  category: '',
  wholesalePrice: 0,
  currency: '',
})

export default function SupplierCataloguePage() {
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [catalogue, setCatalogue] = useState<SupplierCatalogueItem[]>([])
  const [accounts, setAccounts] = useState<CostingAccount[]>([])
  const [rates, setRates] = useState<Record<string, number>>({})

  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [itemCategories, setItemCategories] = useState<string[]>([])
  const [sortBy, setSortBy] = useState<SortKey>('brand')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [draft, setDraft] = useState(blankRow())
  const [brandInput, setBrandInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [showCosting, setShowCosting] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [scs, setScs] = useState<ScsStatus | null>(null)
  const [showScsReport, setShowScsReport] = useState(false)

  const supplier = useMemo(() => suppliers.find((s) => s.id === selectedId), [suppliers, selectedId])
  const isScs = IS_SCS.test(supplier?.name || '')

  const loadScs = useCallback(async () => {
    const res = await fetch('/api/admin/supplier-catalogue/scs-sync')
    if (res.ok) setScs(await res.json())
  }, [])

  // Poll while an update runs; reload the sheet when it finishes.
  useEffect(() => {
    if (!isScs) return
    loadScs()
  }, [isScs, loadScs])
  useEffect(() => {
    if (!isScs || !scs?.job.running) return
    const t = setInterval(async () => {
      const res = await fetch('/api/admin/supplier-catalogue/scs-sync')
      if (!res.ok) return
      const next: ScsStatus = await res.json()
      setScs(next)
      if (!next.job.running && supplier) {
        setShowScsReport(true)
        loadCatalogue(supplier.id)
      }
    }, 5000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isScs, scs?.job.running])

  const startScs = async () => {
    if (!window.confirm('Update wholesale and MSRP for every Slotcar Supply row from their site (signed in)? Rows that have never had it also get their description from the Slotcar Supply product title. This takes about an hour. Full scans only: nothing changes until you review the result and press Apply.')) return
    const res = await fetch('/api/admin/supplier-catalogue/scs-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start' }),
    })
    const out = await res.json().catch(() => ({}))
    if (!res.ok) setNote({ kind: 'err', text: out.error || 'Could not start the update' })
    await loadScs()
  }

  const reviewScs = async (action: 'apply' | 'discard') => {
    const n = scs?.staged || 0
    const ok = window.confirm(
      action === 'apply'
        ? `Apply the reviewed Slotcar Supply scan to ${n} rows (wholesale, MSRP and first-time descriptions)?`
        : `Discard the Slotcar Supply scan? ${n} staged rows are thrown away; the catalogue is not changed.`
    )
    if (!ok) return
    const res = await fetch('/api/admin/supplier-catalogue/scs-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    })
    const out = await res.json().catch(() => ({}))
    if (!res.ok) setNote({ kind: 'err', text: out.error || 'Failed' })
    else setNote({ kind: 'ok', text: action === 'apply' ? `Applied ${out.applied} Slotcar Supply rows` : 'Slotcar Supply scan discarded' })
    await loadScs()
    if (supplier) loadCatalogue(supplier.id)
  }

  const openScanner = (key: 'scs' | 'nsr' | 'sideways') => {
    const match = suppliers.find((s) =>
      key === 'sideways' ? s.id === SIDEWAYS_SUPPLIER_ID : key === 'nsr' ? isNsrSupplier(s.name) : IS_SCS.test(s.name || '')
    )
    if (match) {
      setSelectedId(match.id)
      if (key === 'scs') setShowScsReport(true)
    }
  }

  const stopScs = async () => {
    await fetch('/api/admin/supplier-catalogue/scs-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stop' }),
    })
    await loadScs()
  }

  const loadCatalogue = useCallback(async (supplierId: string) => {
    if (!supplierId) return setCatalogue([])
    const res = await fetch(`/api/admin/supplier-catalogue?supplierId=${supplierId}&all=true`)
    if (res.ok) setCatalogue(await res.json())
  }, [])

  useEffect(() => {
    ;(async () => {
      const [sRes, aRes, rRes, oRes] = await Promise.all([
        fetch('/api/admin/supplier-contacts'),
        fetch('/api/admin/costing-accounts'),
        fetch('/api/admin/exchange-rate'),
        fetch('/api/admin/product-options'),
      ])
      // The site's Item Categories — the only names a catalogue row may carry.
      if (oRes.ok) setItemCategories(((await oRes.json()).categories || []).slice().sort())
      if (sRes.ok) {
        const list: Supplier[] = await sRes.json()
        setSuppliers(list)
        // Deliberately NOT list[0]: auto-selecting the first supplier opened the
        // page on NSR and invited edits to whichever sheet happened to sort
        // first. Nothing is selected until an admin picks one.
        // An explicit ?supplier= link (the Update Sideways bookmark) is a pick.
        const wanted = new URLSearchParams(window.location.search).get('supplier')
        if (wanted && list.some((s) => s.id === wanted)) setSelectedId(wanted)
      }
      if (aRes.ok) setAccounts(await aRes.json())
      if (rRes.ok) setRates((await rRes.json()).rates || {})
    })()
  }, [])

  useEffect(() => {
    loadCatalogue(selectedId)
  }, [selectedId, loadCatalogue])

  const currency = (supplier?.preferredCurrency || 'EUR').toUpperCase()
  const account = accountById(accounts, supplier?.defaultAccount)
  const rate = currency === 'ZAR' ? 1 : rates[currency] || 0

  const saveSupplier = async (patch: Partial<Supplier>) => {
    if (!supplier) return
    const next = { ...supplier, ...patch }
    setSuppliers((prev) => prev.map((s) => (s.id === supplier.id ? next : s)))
    await fetch(`/api/admin/supplier-contacts/${supplier.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
  }

  const addBrand = () => {
    const b = brandInput.trim()
    if (!b || !supplier) return
    const brands = supplier.brands || []
    if (brands.some((x) => x.toLowerCase() === b.toLowerCase())) return setBrandInput('')
    saveSupplier({ brands: [...brands, b].sort((a, c) => a.localeCompare(c)) })
    setBrandInput('')
  }

  const removeBrand = (b: string) =>
    saveSupplier({ brands: (supplier?.brands || []).filter((x) => x !== b) })

  const saveAccount = async (acct: CostingAccount) => {
    setAccounts((prev) => prev.map((a) => (a.id === acct.id ? acct : a)))
    await fetch('/api/admin/costing-accounts', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(acct),
    })
  }

  const saveRow = async (row: Partial<SupplierCatalogueItem>) => {
    if (!supplier || !(row.sku || '').trim()) return
    setBusy(true)
    try {
      const res = await fetch('/api/admin/supplier-catalogue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...row,
          supplierId: supplier.id,
          supplierName: supplier.name,
          currency: row.currency || currency,
        }),
      })
      if (!res.ok) throw new Error((await res.json())?.error || 'Save failed')
      await loadCatalogue(supplier.id)
      setDraft(blankRow())
      setNote(null)
    } catch (e: any) {
      setNote({ kind: 'err', text: e?.message || 'Save failed' })
    } finally {
      setBusy(false)
    }
  }

  const deleteRow = async (id: string) => {
    if (!confirm('Remove this item from the supplier sheet? It does not affect Inventory.')) return
    await fetch(`/api/admin/supplier-catalogue?id=${id}`, { method: 'DELETE' })
    loadCatalogue(selectedId)
  }

  const runSeed = async (dryRun: boolean) => {
    setBusy(true)
    setNote(null)
    try {
      const res = await fetch(`/api/admin/supplier-catalogue/seed?dryRun=${dryRun}`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Seed failed')
      const tail = data.skippedNoBrand > 0 ? ` ${data.skippedNoBrand} skipped (no brand on the product).` : ''
      setNote({
        kind: 'ok',
        text: dryRun
          ? `Dry run: would add ${data.added} items across ${data.brands.length} brands.${tail}`
          : `Added ${data.added} items.${tail}`,
      })
      if (!dryRun) loadCatalogue(selectedId)
    } catch (e: any) {
      setNote({ kind: 'err', text: e?.message || 'Seed failed' })
    } finally {
      setBusy(false)
    }
  }

  /** Est. Retail for one row, in ZAR — the figure the client is quoted. */
  const retailOf = useCallback(
    (i: SupplierCatalogueItem) =>
      isLocalSupplierCurrency(i.currency)
        ? 0
        : calcEstRetailZAR(
            i.wholesalePrice,
            i.currency === currency ? rate : rates[i.currency] || 0,
            account,
            supplier?.name || i.supplierName
          ),
    [currency, rate, rates, account, supplier]
  )

  /** Brand → SKU is the default; ties fall back to it so nothing looks random. */
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    const rows = catalogue.filter((i) => {
      if (categoryFilter === NO_CATEGORY ? (i.category || '') !== '' : categoryFilter && i.category !== categoryFilter)
        return false
      return !q || i.sku.toLowerCase().includes(q) || i.description.toLowerCase().includes(q)
    })
    const dir = sortDir === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      let cmp = 0
      if (sortBy === 'brand') cmp = a.brand.localeCompare(b.brand)
      else if (sortBy === 'sku') cmp = compareSku(a.sku, b.sku)
      else if (sortBy === 'description')
        cmp = (a.description || '').localeCompare(b.description || '')
      else if (sortBy === 'category') cmp = (a.category || '').localeCompare(b.category || '')
      else if (sortBy === 'wholesale') cmp = a.wholesalePrice - b.wholesalePrice
      else if (sortBy === 'retail') cmp = retailOf(a) - retailOf(b)
      else if (sortBy === 'live') cmp = Number(a.active !== false) - Number(b.active !== false)
      if (cmp !== 0) return cmp * dir
      return a.brand.localeCompare(b.brand) || compareSku(a.sku, b.sku)
    })
  }, [catalogue, search, categoryFilter, sortBy, sortDir, retailOf])

  /** Categories actually used on this supplier's sheet, with counts, for the filter. */
  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const i of catalogue) counts.set(i.category || '', (counts.get(i.category || '') || 0) + 1)
    return counts
  }, [catalogue])

  /** Header cell that sorts the list; clicking the active column flips it. */
  const sortTh = (col: SortKey, label: string, className: string) => {
    const active = sortBy === col
    return (
      <th className={`${className} font-medium`}>
        <button
          type="button"
          onClick={() => {
            if (active) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
            else {
              setSortBy(col)
              setSortDir('asc')
            }
          }}
          className={`group inline-flex items-center gap-1 uppercase tracking-wide ${
            active ? 'text-gray-900' : 'hover:text-gray-700'
          }`}
        >
          {label}
          <span className={active ? 'opacity-100' : 'opacity-0 group-hover:opacity-40'}>
            {active && sortDir === 'desc' ? '↑' : '↓'}
          </span>
        </button>
      </th>
    )
  }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Supplier Catalogue</h1>
        <p className="text-sm text-gray-600 mt-1">
          The sheet clients order from. These rows are <strong>requests only</strong> — nothing here
          is inventory, creates a product or moves stock.
        </p>
      </div>

      {note && (
        <div
          className={`text-sm rounded-md px-3 py-2 ${
            note.kind === 'ok'
              ? 'bg-green-50 text-green-800 border border-green-200'
              : 'bg-red-50 text-red-700 border border-red-200'
          }`}
        >
          {note.text}
        </div>
      )}

      <CatalogueAutoScanPanel onOpen={openScanner} />

      {/* Supplier + brands */}
      <div className="bg-white rounded-lg shadow-sm p-5 space-y-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Supplier</label>
            <select
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-md text-sm min-w-56"
            >
              <option value="">Select supplier…</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Currency</label>
            <select
              value={supplier ? currency : ''}
              disabled={!supplier}
              onChange={(e) => saveSupplier({ preferredCurrency: e.target.value })}
              className="px-3 py-2 border border-gray-300 rounded-md text-sm disabled:bg-gray-100 disabled:text-gray-400"
            >
              <option value="">—</option>
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Costing account</label>
            <select
              value={supplier ? supplier.defaultAccount || 'JDM' : ''}
              disabled={!supplier}
              onChange={(e) => saveSupplier({ defaultAccount: e.target.value as 'JDM' | 'R66' })}
              className="px-3 py-2 border border-gray-300 rounded-md text-sm disabled:bg-gray-100 disabled:text-gray-400"
            >
              <option value="">—</option>
              <option value="JDM">JDM Garage — standard</option>
              <option value="R66">Route 66 Imports — spare parts</option>
            </select>
          </div>
          <div className="text-sm text-gray-500 pb-2">
            {!supplier
              ? 'Pick a supplier to load its sheet.'
              : rate > 0
                ? `Rate: 1 ${currency} = ${formatZAR(rate)}`
                : `Rate: no rate for ${currency}`}
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">
            Brands this supplier sells
          </label>
          <div className="flex flex-wrap gap-2 mb-2">
            {(supplier?.brands || []).length === 0 && (
              <span className="text-sm text-gray-400">
                None yet — a brand must be listed here for clients to find it.
              </span>
            )}
            {(supplier?.brands || []).map((b) => (
              <span
                key={b}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-gray-100 text-sm text-gray-800"
              >
                {b}
                <button
                  type="button"
                  onClick={() => removeBrand(b)}
                  className="text-gray-400 hover:text-red-600"
                  aria-label={`Remove ${b}`}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              value={brandInput}
              onChange={(e) => setBrandInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addBrand())}
              placeholder="Add a brand…"
              className="px-3 py-2 border border-gray-300 rounded-md text-sm w-56"
            />
            <button
              type="button"
              onClick={addBrand}
              className="px-3 py-2 text-sm font-medium rounded-md bg-gray-900 text-white hover:bg-gray-800"
            >
              Add
            </button>
          </div>
        </div>
      </div>

      {/* Costing accounts */}
      <div className="bg-white rounded-lg shadow-sm p-5">
        <button
          type="button"
          onClick={() => setShowCosting((v) => !v)}
          className="flex items-center justify-between w-full text-left"
        >
          <div>
            <h2 className="font-semibold text-gray-900">Costing accounts</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Drives every estimated retail price on the client sheet. Set to match the Business
              Calculator’s Spare Parts mode — its single 45% shipping &amp; customs figure split into
              25% + 20%. Keep those two summing to 45 or the two will quote different prices.
            </p>
          </div>
          <span className="text-gray-400">{showCosting ? '▲' : '▼'}</span>
        </button>

        {showCosting && (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {accounts.map((a) => (
              <div key={a.id} className="border border-gray-200 rounded-md p-4">
                <h3 className="font-semibold text-sm text-gray-900 mb-3">
                  {a.name}
                  <span className="ml-2 text-xs font-normal text-gray-500">
                    {a.id === 'R66' ? 'spare parts' : 'standard'}
                  </span>
                </h3>
                <div className="grid grid-cols-2 gap-3">
                  {(
                    [
                      ['shippingPct', 'Shipping %'],
                      ['customsPct', 'Customs %'],
                      ['handlingPct', 'Handling %'],
                      ['markupPct', 'Markup %'],
                      ['vatPct', 'VAT %'],
                      ['landedMultiplier', 'Landed ×'],
                    ] as const
                  ).map(([field, label]) => (
                    <label key={field} className="block">
                      <span className="block text-xs text-gray-500 mb-1">{label}</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={a[field]}
                        onChange={(e) =>
                          setAccounts((prev) =>
                            prev.map((x) =>
                              x.id === a.id ? { ...x, [field]: Number(e.target.value) || 0 } : x
                            )
                          )
                        }
                        onBlur={() => saveAccount(a)}
                        className="w-full px-2 py-1.5 border border-gray-300 rounded text-sm"
                      />
                    </label>
                  ))}
                </div>
                <p className="mt-3 text-xs text-gray-500">
                  100.00 {currency} →{' '}
                  <strong className="text-gray-800">{formatZAR(calcEstRetailZAR(100, rate, a))}</strong>{' '}
                  est. retail
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      {supplier?.id === SIDEWAYS_SUPPLIER_ID && <SidewaysSyncPanel onApplied={() => loadCatalogue(selectedId)} />}

      {/* Catalogue rows */}
      <div className="bg-white rounded-lg shadow-sm p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
          <h2 className="font-semibold text-gray-900">
            Items <span className="text-sm font-normal text-gray-500">({visible.length})</span>
          </h2>
          <div className="flex gap-2">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
              className="px-3 py-2 border border-gray-300 rounded-md text-sm"
            >
              <option value="">All categories</option>
              {[...categoryCounts.keys()]
                .filter(Boolean)
                .sort()
                .map((c) => (
                  <option key={c} value={c}>
                    {c} ({categoryCounts.get(c)})
                  </option>
                ))}
              {categoryCounts.get('') ? (
                <option value={NO_CATEGORY}>Uncategorised ({categoryCounts.get('')})</option>
              ) : null}
            </select>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search SKU or description…"
              className="px-3 py-2 border border-gray-300 rounded-md text-sm w-60"
            />
            <button
              type="button"
              onClick={() => setShowImport(true)}
              disabled={busy || !supplier}
              className="px-3 py-2 text-sm font-medium rounded-md bg-primary text-black disabled:opacity-40"
            >
              Import price list
            </button>
            <button
              type="button"
              onClick={() => runSeed(true)}
              disabled={busy}
              className="px-3 py-2 text-sm rounded-md border border-gray-300 hover:bg-gray-50 disabled:opacity-40"
              title="Pull SKUs already linked to a supplier on the Price Lists page"
            >
              From Price Lists (dry run)
            </button>
            <button
              type="button"
              onClick={() => runSeed(false)}
              disabled={busy}
              className="px-3 py-2 text-sm font-medium rounded-md bg-gray-900 text-white hover:bg-gray-800 disabled:opacity-40"
            >
              From Price Lists
            </button>
            {isScs &&
              (scs?.job.running ? (
                <button
                  type="button"
                  onClick={stopScs}
                  className="px-3 py-2 text-sm font-medium rounded-md border border-red-300 text-red-700 hover:bg-red-50"
                >
                  Stop update
                </button>
              ) : (
                <button
                  type="button"
                  onClick={startScs}
                  disabled={busy || scs?.configured === false}
                  title={scs?.configured === false ? 'Set SCS_USERNAME and SCS_PASSWORD on Railway' : 'Sign in to slotcarsupply.com and refresh Wholesale (YOUR PRICE) and MSRP'}
                  className="px-3 py-2 text-sm font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-40"
                >
                  Update from Slotcar Supply
                </button>
              ))}
          </div>
        </div>

        {supplier && isNsrSupplier(supplier.name) && <NsrSyncPanel onFinished={() => loadCatalogue(supplier.id)} />}

        {isScs && scs && (scs.job.running || scs.report) && (
          <div className="mb-4 rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
            {scs.job.running ? (
              <span>Updating from Slotcar Supply — {scs.job.progress || 'starting'}. You can leave this page; it carries on.</span>
            ) : scs.report ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  Last update{scs.report.finishedAt ? ` ${new Date(scs.report.finishedAt).toLocaleString('en-ZA')}` : ''}:{' '}
                  <strong>{scs.report.message}</strong>
                </span>
                <button type="button" onClick={() => setShowScsReport((v) => !v)} className="underline">
                  {showScsReport ? 'Hide report' : 'Show report'}
                </button>
                {scs.staged > 0 && (
                  <span className="ml-auto flex gap-2">
                    <button
                      type="button"
                      onClick={() => reviewScs('apply')}
                      className="px-3 py-1.5 text-sm font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800"
                    >
                      Apply {scs.staged} rows
                    </button>
                    <button
                      type="button"
                      onClick={() => reviewScs('discard')}
                      className="px-3 py-1.5 text-sm font-medium rounded-md border border-blue-300 bg-white hover:bg-blue-50"
                    >
                      Discard
                    </button>
                  </span>
                )}
              </div>
            ) : null}
            {showScsReport && scs.report && !scs.job.running && (
              <div className="mt-3 space-y-3">
                <p>
                  Checked {scs.report.checked} of {scs.report.total} · {scs.report.changes.length} changed ·{' '}
                  {scs.report.unchanged} already right · {scs.report.notFound.length} not found ·{' '}
                  {scs.report.noPrice.length} showed no price · {scs.report.descriptions?.length || 0} descriptions updated
                </p>
                {scs.report.changes.length > 0 && (
                  <table className="min-w-full text-xs bg-white rounded border border-blue-100">
                    <thead>
                      <tr className="text-left text-gray-500">
                        <th className="px-2 py-1">SKU</th>
                        <th className="px-2 py-1 text-right">Wholesale was</th>
                        <th className="px-2 py-1 text-right">Wholesale now</th>
                        <th className="px-2 py-1 text-right">MSRP was</th>
                        <th className="px-2 py-1 text-right">MSRP now</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scs.report.changes.map((c) => (
                        <tr key={c.sku} className="border-t border-blue-50">
                          <td className="px-2 py-1 font-mono">{c.sku}</td>
                          <td className="px-2 py-1 text-right">{c.oldWholesale.toFixed(2)}</td>
                          <td className="px-2 py-1 text-right font-semibold">{c.newWholesale.toFixed(2)}</td>
                          <td className="px-2 py-1 text-right">{c.oldMsrp ? c.oldMsrp.toFixed(2) : '—'}</td>
                          <td className="px-2 py-1 text-right">{c.newMsrp ? c.newMsrp.toFixed(2) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {(scs.report.descriptions?.length || 0) > 0 && (
                  <table className="min-w-full text-xs bg-white rounded border border-blue-100">
                    <thead>
                      <tr className="text-left text-gray-500">
                        <th className="px-2 py-1">SKU</th>
                        <th className="px-2 py-1">Description was</th>
                        <th className="px-2 py-1">Description now</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scs.report.descriptions!.map((d) => (
                        <tr key={d.sku} className="border-t border-blue-50">
                          <td className="px-2 py-1 font-mono">{d.sku}</td>
                          <td className="px-2 py-1 text-gray-500">{d.oldDescription || '—'}</td>
                          <td className="px-2 py-1 font-semibold">{d.newDescription}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {scs.report.notFound.length > 0 && (
                  <p>
                    <strong>Not found on their site:</strong> <span className="font-mono">{scs.report.notFound.join(', ')}</span>
                  </p>
                )}
                {scs.report.noPrice.length > 0 && (
                  <p>
                    <strong>Found but showed no price:</strong> <span className="font-mono">{scs.report.noPrice.join(', ')}</span>
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-gray-500 border-b border-gray-200">
                {sortTh('brand', 'Brand', 'py-2 pr-3')}
                {sortTh('sku', 'SKU', 'py-2 pr-3')}
                {sortTh('description', 'Description', 'py-2 pr-3')}
                {sortTh('category', 'Category', 'py-2 pr-3')}
                {sortTh('wholesale', 'Wholesale', 'py-2 pr-3 text-right')}
                {isScs && <th className="py-2 pr-3 text-right font-medium">MSRP</th>}
                {sortTh('retail', 'Est. Retail', 'py-2 pr-3 text-right')}
                {sortTh('live', 'Live', 'py-2 pr-3 text-center')}
                <th className="py-2 font-medium"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {/* New row */}
              <tr className="bg-gray-50">
                <td className="py-2 pr-3">
                  <input
                    list="brand-options"
                    value={draft.brand}
                    onChange={(e) => setDraft({ ...draft, brand: e.target.value })}
                    placeholder="Brand"
                    className="w-28 px-2 py-1 border border-gray-300 rounded text-sm"
                  />
                  <datalist id="brand-options">
                    {(supplier?.brands || []).map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                </td>
                <td className="py-2 pr-3">
                  <input
                    value={draft.sku}
                    onChange={(e) => setDraft({ ...draft, sku: e.target.value })}
                    placeholder="SKU"
                    className="w-28 px-2 py-1 border border-gray-300 rounded text-sm font-mono"
                  />
                </td>
                <td className="py-2 pr-3">
                  <input
                    value={draft.description}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    placeholder="Description"
                    className="w-full px-2 py-1 border border-gray-300 rounded text-sm"
                  />
                </td>
                <td className="py-2 pr-3">
                  <select
                    value={draft.category}
                    onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                    aria-label="Category"
                    className="w-32 px-2 py-1 border border-gray-300 rounded text-sm"
                  >
                    <option value="">—</option>
                    {itemCategories.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </td>
                <td className="py-2 pr-3">
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={draft.wholesalePrice || ''}
                    onChange={(e) => setDraft({ ...draft, wholesalePrice: Number(e.target.value) || 0 })}
                    placeholder="0.00"
                    className="w-24 px-2 py-1 border border-gray-300 rounded text-sm text-right"
                  />
                </td>
                {isScs && <td></td>}
                <td className="py-2 pr-3 text-right text-gray-500">
                  {isLocalSupplierCurrency(currency)
                    ? 'From Inventory'
                    : formatZAR(calcEstRetailZAR(draft.wholesalePrice, rate, account, supplier?.name))}
                </td>
                <td></td>
                <td className="py-2 text-right">
                  <button
                    type="button"
                    onClick={() => saveRow(draft)}
                    disabled={busy || !draft.sku.trim() || !draft.brand.trim()}
                    className="px-3 py-1 text-sm font-medium rounded bg-primary text-black disabled:opacity-30"
                  >
                    Add
                  </button>
                </td>
              </tr>

              {visible.map((item) => (
                <tr key={item.id} className={item.active === false ? 'opacity-50' : undefined}>
                  <td className="py-2 pr-3 text-gray-600">{item.brand}</td>
                  <td className="py-2 pr-3 font-mono text-xs">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const next = window.prompt(`Image URL for ${item.sku} (blank to remove)`, item.imageUrl || '')
                          if (next !== null && next.trim() !== (item.imageUrl || '')) saveRow({ ...item, imageUrl: next.trim() })
                        }}
                        title={item.imageUrl ? 'Change image' : 'Add image'}
                        className="w-8 h-8 shrink-0 rounded border border-gray-200 bg-white flex items-center justify-center overflow-hidden text-gray-300 hover:border-gray-400"
                      >
                        {item.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={item.imageUrl} alt={item.sku} className="w-full h-full object-contain" />
                        ) : (
                          '+'
                        )}
                      </button>
                      <span>{item.sku}</span>
                    </div>
                  </td>
                  <td className="py-2 pr-3">
                    <input
                      defaultValue={item.description}
                      onBlur={(e) =>
                        e.target.value !== item.description &&
                        saveRow({ ...item, description: e.target.value })
                      }
                      className="w-full px-2 py-1 border border-transparent hover:border-gray-300 focus:border-gray-300 rounded text-sm"
                    />
                  </td>
                  <td className="py-2 pr-3">
                    <select
                      value={item.category || ''}
                      onChange={(e) => saveRow({ ...item, category: e.target.value })}
                      aria-label={`Category for ${item.sku}`}
                      className="w-32 px-1 py-1 border border-transparent hover:border-gray-300 focus:border-gray-300 rounded text-sm bg-transparent"
                    >
                      <option value="">—</option>
                      {/* A category not in the site list still shows, so it is never silently blanked. */}
                      {item.category && !itemCategories.includes(item.category) && (
                        <option value={item.category}>{item.category}</option>
                      )}
                      {itemCategories.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </td>
                  <td className="py-2 pr-3 text-right">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      defaultValue={item.wholesalePrice}
                      onBlur={(e) =>
                        Number(e.target.value) !== item.wholesalePrice &&
                        saveRow({ ...item, wholesalePrice: Number(e.target.value) || 0 })
                      }
                      className="w-24 px-2 py-1 border border-transparent hover:border-gray-300 focus:border-gray-300 rounded text-sm text-right"
                    />
                    <span className="ml-1 text-xs text-gray-400">{item.currency}</span>
                  </td>
                  {isScs && (
                    <td className="py-2 pr-3 text-right text-gray-500" title="MSRP as Slotcar Supply's signed-in site shows it">
                      {item.msrp ? item.msrp.toFixed(2) : '—'}
                    </td>
                  )}
                  <td className="py-2 pr-3 text-right font-semibold">
                    {isLocalSupplierCurrency(item.currency) ? (
                      <span className="font-normal text-gray-500" title="A local supplier pays no shipping or customs, so the client is quoted the Inventory retail price (Rule 65)">
                        From Inventory
                      </span>
                    ) : (
                      formatZAR(
                        calcEstRetailZAR(
                          item.wholesalePrice,
                          item.currency === currency ? rate : rates[item.currency] || 0,
                          account,
                          supplier?.name || item.supplierName
                        )
                      )
                    )}
                  </td>
                  <td className="py-2 pr-3 text-center">
                    <input
                      type="checkbox"
                      checked={item.active !== false}
                      onChange={(e) => saveRow({ ...item, active: e.target.checked })}
                      className="w-4 h-4"
                      aria-label={`Show ${item.sku} on the client sheet`}
                    />
                  </td>
                  <td className="py-2 text-right">
                    <button
                      type="button"
                      onClick={() => deleteRow(item.id)}
                      className="text-red-500 hover:text-red-700 text-sm px-2"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}

              {visible.length === 0 && (
                <tr>
                  <td colSpan={isScs ? 9 : 8} className="py-6 text-center text-sm text-gray-500">
                    No items yet. Add one above, or import from Price Lists.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showImport && supplier && (
        <CatalogueImportModal
          supplierId={supplier.id}
          supplierName={supplier.name}
          supplierCurrency={currency}
          brands={supplier.brands || []}
          rates={rates}
          account={account}
          onClose={() => setShowImport(false)}
          onImported={(added, updated, removed) => {
            setShowImport(false)
            setNote({
              kind: 'ok',
              text: `Imported ${added} new item${added === 1 ? '' : 's'}${
                updated > 0 ? `, updated ${updated} existing` : ''
              }${removed > 0 ? `, removed ${removed} not on the new sheet` : ''}.`,
            })
            loadCatalogue(selectedId)
          }}
        />
      )}
    </div>
  )
}
