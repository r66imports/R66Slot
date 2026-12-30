'use client'

import { useEffect, useState, useMemo } from 'react'
import Link from 'next/link'
import DocumentViewer from '@/components/account/DocumentViewer'
import PackingListBadges from '@/components/orders/PackingListBadges'

import type { AccountEntry, AccountItem } from '@/lib/account-orders'
import { buildStatementHtml, fmtAmount, getOutstanding } from '@/lib/account-documents'

type Item = AccountItem
type Entry = AccountEntry

const TYPE_META: Record<string, { label: string; color: string; bg: string; icon: string }> = {
  order:      { label: 'Shop Order',   color: 'text-green-700',  bg: 'bg-green-100',  icon: '🛒' },
  preorder:   { label: 'Pre-Order',    color: 'text-orange-700', bg: 'bg-orange-100', icon: '📦' },
  booking:    { label: 'Booking',      color: 'text-orange-700', bg: 'bg-orange-100', icon: '📋' },
  quote:      { label: 'Quote',        color: 'text-blue-700',   bg: 'bg-blue-100',   icon: '📄' },
  salesorder: { label: 'Sales Order',  color: 'text-purple-700', bg: 'bg-purple-100', icon: '📑' },
  invoice:    { label: 'Invoice',      color: 'text-red-700',    bg: 'bg-red-100',    icon: '🧾' },
}

const STATUS_COLOR: Record<string, string> = {
  pending:    'bg-yellow-100 text-yellow-700',
  active:     'bg-yellow-100 text-yellow-700',
  processing: 'bg-yellow-100 text-yellow-700',
  draft:      'bg-gray-100 text-gray-600',
  sent:       'bg-blue-100 text-blue-700',
  accepted:   'bg-green-100 text-green-700',
  complete:   'bg-green-100 text-green-700',
  delivered:  'bg-green-100 text-green-700',
  paid:       'bg-green-100 text-green-700',
  shipped:    'bg-blue-100 text-blue-700',
  archived:   'bg-gray-100 text-gray-500',
  cancelled:  'bg-red-100 text-red-700',
  rejected:   'bg-red-100 text-red-700',
}

const TABS = [
  { key: 'all',        label: 'All' },
  { key: 'order',      label: 'Shop Orders' },
  { key: 'booking',    label: 'Bookings' },
  { key: 'quote',      label: 'Quotes' },
  { key: 'salesorder', label: 'Sales Orders' },
  { key: 'invoice',    label: 'Invoices' },
  { key: 'spo',        label: 'Supplier Pre Orders' },
]

/** A client's Supplier Pre Order as /api/account/supplier-preorders returns it (no wholesale). */
interface ClientSpo {
  id: string; ref: string; supplierName: string; status: string; createdAt: string
  lines: { sku: string; description: string; qty: number; status: string }[]
  totalZAR: number
}

const SPO_STATUS: Record<string, { label: string; cls: string }> = {
  submitted:      { label: 'Submitted',              cls: 'bg-yellow-100 text-yellow-700' },
  reviewed:       { label: 'Reviewed',               cls: 'bg-blue-100 text-blue-700' },
  quoted:         { label: 'Quoted',                 cls: 'bg-blue-100 text-blue-700' },
  ordered:        { label: 'Ordered from supplier',  cls: 'bg-purple-100 text-purple-700' },
  'deposit-paid': { label: 'Deposit paid',           cls: 'bg-teal-100 text-teal-700' },
  paid:           { label: 'Paid',                   cls: 'bg-green-100 text-green-700' },
  archived:       { label: 'Completed',              cls: 'bg-gray-100 text-gray-500' },
}

/** Admin documents the client can open full-screen, download and email. */
const VIEWABLE = new Set(['quote', 'salesorder', 'invoice'])

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

const fmt = fmtAmount

const searchWords = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean)
const squash = (s: string) => s.replace(/[^a-z0-9]/g, '')

/** Every word typed must be in this item's SKU, description or brand. SKU dashes are optional. */
function itemMatches(item: Item, words: string[]): boolean {
  const text = `${item.sku} ${item.description} ${item.brand || ''}`.toLowerCase()
  const sku = squash((item.sku || item.description.split(/[–—]/)[0]).toLowerCase())
  return words.every(w => text.includes(w) || (squash(w).length > 2 && sku.includes(squash(w))))
}

function entryMatches(entry: Entry, words: string[]): boolean {
  if (words.length === 0) return true
  return entry.items.some(i => itemMatches(i, words)) || String(entry.ref || '').toLowerCase().includes(words.join(' '))
}

function spoMatches(o: ClientSpo, words: string[]): boolean {
  if (words.length === 0) return true
  return o.lines.some(l => l.status !== 'rejected' && itemMatches({ sku: l.sku || '', description: l.description || '', qty: l.qty, price: 0, brand: o.supplierName }, words)) || String(o.ref || '').toLowerCase().includes(words.join(' '))
}

export default function OrdersPage() {
  const [entries, setEntries] = useState<Entry[]>([])
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState('all')
  const [search, setSearch] = useState('')
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [emailing, setEmailing] = useState(false)
  const [emailNote, setEmailNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [spos, setSpos] = useState<ClientSpo[]>([])
  useEffect(() => {
    fetch('/api/account/supplier-preorders')
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => { if (Array.isArray(d)) setSpos(d) })
      .catch(() => {})
  }, [])

  useEffect(() => {
    fetch('/api/account/orders')
      .then((r) => {
        if (r.status === 401) { window.location.href = '/account/login'; return null }
        return r.json()
      })
      .then((data) => { if (Array.isArray(data)) setEntries(data) })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  // Stats
  const stats = useMemo(() => {
    const invoices = entries.filter(e => e.type === 'invoice')

    const totalInvoiced = invoices.reduce((s, e) => s + e.total, 0)
    const totalPaid = invoices.reduce((s, e) => s + (e.amountPaid ?? 0), 0)
    const totalOutstanding = invoices.reduce((s, e) => s + getOutstanding(e), 0)
    const totalCredit = invoices.reduce((s, e) => {
      const paid = (e.amountPaid ?? 0) + ((e as any).creditApplied ?? 0)
      return s + Math.max(0, paid - e.total)
    }, 0)

    const totalItems = entries.reduce((s, e) => s + e.items.reduce((si, i) => si + i.qty, 0), 0)

    const skuCount: Record<string, { desc: string; qty: number }> = {}
    entries.forEach(e => e.items.forEach(i => {
      const key = i.sku || i.description
      if (!key) return
      if (!skuCount[key]) skuCount[key] = { desc: i.description || i.sku, qty: 0 }
      skuCount[key].qty += i.qty
    }))
    const topItem = Object.values(skuCount).sort((a, b) => b.qty - a.qty)[0]

    return { totalInvoiced, totalPaid, totalOutstanding, totalCredit, totalItems, topItem }
  }, [entries])

  // Monthly breakdown — last 6 months
  const monthly = useMemo(() => {
    const now = new Date()
    const months = Array.from({ length: 6 }, (_, i) => {
      const d = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1)
      return { year: d.getFullYear(), month: d.getMonth(), label: MONTHS[d.getMonth()] }
    })
    return months.map(m => {
      const total = entries
        .filter(e => {
          const d = new Date(e.date)
          return d.getMonth() === m.month && d.getFullYear() === m.year
        })
        .reduce((s, e) => s + e.total, 0)
      return { label: m.label, total }
    })
  }, [entries])

  const maxMonthly = Math.max(...monthly.map(m => m.total), 1)

  // Search first, then the tab — so the tab counts follow the search
  const words = useMemo(() => searchWords(search), [search])
  const searching = words.length > 0
  const found = useMemo(() => entries.filter(e => entryMatches(e, words)), [entries, words])
  const foundSpos = useMemo(() => spos.filter(o => spoMatches(o, words)), [spos, words])
  const inTab = (e: Entry) => tab === 'all' || e.type === tab || (tab === 'booking' && e.type === 'preorder')
  const filtered = found.filter(inTab)
  const shown = tab === 'spo' ? foundSpos.length : filtered.length
  const tabTotal = tab === 'spo' ? spos.length : entries.filter(inTab).length

  // Tab counts
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: found.length }
    found.forEach(e => { c[e.type] = (c[e.type] || 0) + 1 })
    c['booking'] = (c['booking'] || 0) + (c['preorder'] || 0)
    return c
  }, [found])

  function downloadStatement() {
    const html = buildStatementHtml(entries)
    const win = window.open('', '_blank')
    if (win) { win.document.write(html); win.document.close(); win.focus(); setTimeout(() => win.print(), 350) }
  }

  // The server rebuilds the statement from the account's own records and mails it to the
  // address on the session, so the client can only ever email themselves.
  async function emailStatement() {
    setEmailing(true)
    setEmailNote(null)
    try {
      const res = await fetch('/api/account/email-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'statement' }),
      })
      const data = await res.json().catch(() => ({}))
      setEmailNote(res.ok
        ? { ok: true, text: `Sent to ${data.email || 'your email address'}` }
        : { ok: false, text: data.error || 'Could not send the email' })
    } catch {
      setEmailNote({ ok: false, text: 'Could not send the email' })
    } finally {
      setEmailing(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="w-10 h-10 border-4 border-red-600 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (entries.length === 0 && spos.length === 0) {
    return (
      <div className="bg-white rounded-2xl shadow-sm p-16 text-center">
        <div className="text-6xl mb-4">📦</div>
        <h2 className="text-2xl font-bold text-gray-900 mb-2">No history yet</h2>
        <p className="text-gray-500 mb-6">Start shopping to see your orders here</p>
        <Link href="/products" className="inline-block px-6 py-3 bg-red-600 text-white font-bold rounded-xl hover:bg-red-700 transition-colors">
          Browse Products
        </Link>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Order History</h2>
          <p className="text-sm text-gray-500 mt-0.5">All your orders, bookings and documents</p>
        </div>
        {entries.some(e => e.type === 'invoice') && (
          <div className="flex flex-col items-end gap-2 flex-shrink-0">
          <div className="flex items-center justify-end gap-2 flex-wrap">
          <button
            onClick={downloadStatement}
            className="flex items-center gap-2 text-sm px-4 py-2 rounded-xl border border-gray-200 text-gray-600 hover:bg-gray-50 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
            Download Statement
          </button>
          <button
            onClick={emailStatement}
            disabled={emailing}
            className="flex items-center gap-2 text-sm px-4 py-2 rounded-xl border border-gray-200 text-gray-600 hover:bg-gray-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {emailing ? (
              <span className="w-4 h-4 border-2 border-gray-400 border-t-transparent rounded-full animate-spin" />
            ) : (
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
            )}
            {emailing ? 'Sending…' : 'Email Statement'}
          </button>
          </div>
          {emailNote && (
            <p className={`text-xs font-semibold ${emailNote.ok ? 'text-green-600' : 'text-red-600'}`}>{emailNote.text}</p>
          )}
          </div>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Total Invoiced */}
        <div className="bg-white rounded-2xl shadow-sm p-5">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Total Invoiced</p>
          <p className="text-2xl font-bold text-gray-900">{fmt(stats.totalInvoiced)}</p>
          <p className="text-xs text-gray-400 mt-1">Total billed to you</p>
        </div>

        {/* Total Paid */}
        <div className="bg-green-50 border border-green-100 rounded-2xl shadow-sm p-5">
          <p className="text-xs font-semibold text-green-500 uppercase tracking-wide mb-1">Total Paid</p>
          <p className="text-2xl font-bold text-green-600">{fmt(stats.totalPaid)}</p>
          <p className="text-xs text-green-500 mt-1">Payments recorded</p>
        </div>

        {/* Outstanding */}
        {stats.totalOutstanding > 0 ? (
          <div className="bg-red-50 border border-red-100 rounded-2xl shadow-sm p-5">
            <p className="text-xs font-semibold text-red-400 uppercase tracking-wide mb-1">Outstanding</p>
            <p className="text-2xl font-bold text-red-600">{fmt(stats.totalOutstanding)}</p>
            <p className="text-xs text-red-400 mt-1">Amount still owed</p>
          </div>
        ) : (
          <div className="bg-green-50 border border-green-100 rounded-2xl shadow-sm p-5">
            <p className="text-xs font-semibold text-green-500 uppercase tracking-wide mb-1">Outstanding</p>
            <p className="text-2xl font-bold text-green-600">All Clear</p>
            <p className="text-xs text-green-500 mt-1">No amount owing</p>
          </div>
        )}

        {/* Credits */}
        {stats.totalCredit > 0 ? (
          <div className="bg-blue-50 border border-blue-100 rounded-2xl shadow-sm p-5">
            <p className="text-xs font-semibold text-blue-500 uppercase tracking-wide mb-1">Store Credit</p>
            <p className="text-2xl font-bold text-blue-600">{fmt(stats.totalCredit)}</p>
            <p className="text-xs text-blue-400 mt-1">Available credit</p>
          </div>
        ) : (
          <div className="bg-white rounded-2xl shadow-sm p-5">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Total Items</p>
            <p className="text-2xl font-bold text-gray-900">{stats.totalItems}</p>
            <p className="text-xs text-gray-400 mt-1">Across {entries.length} records</p>
          </div>
        )}
      </div>

      {/* Monthly spend chart */}
      <div className="bg-white rounded-2xl shadow-sm p-6">
        <p className="text-sm font-semibold text-gray-700 mb-4">Monthly Spend — Last 6 Months</p>
        <div className="flex items-end gap-3 h-28">
          {monthly.map((m) => (
            <div key={m.label} className="flex-1 flex flex-col items-center gap-1">
              <p className="text-xs text-gray-500 font-medium">{m.total > 0 ? fmt(m.total) : ''}</p>
              <div className="w-full rounded-t-lg bg-red-100 relative" style={{ height: '80px' }}>
                <div
                  className="absolute bottom-0 left-0 right-0 bg-red-600 rounded-t-lg transition-all duration-500"
                  style={{ height: `${Math.round((m.total / maxMonthly) * 80)}px` }}
                />
              </div>
              <p className="text-xs text-gray-500">{m.label}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Search + tabs */}
      <div className="bg-white rounded-2xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-gray-100">
          <div className="relative">
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search by model, description, brand or SKU…"
              aria-label="Search your orders and pre-orders"
              className="w-full border border-gray-200 rounded-xl pl-4 pr-16 py-2.5 text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-gray-500 hover:text-red-600"
              >
                Clear
              </button>
            )}
          </div>
          {searching && (
            <p className="text-xs text-gray-500 mt-2">Showing {shown} of {tabTotal}</p>
          )}
        </div>
        <div className="flex overflow-x-auto border-b border-gray-100">
          {TABS.map((t) => {
            const count = t.key === 'spo' ? foundSpos.length : (counts[t.key] || 0)
            if (t.key !== 'all' && t.key !== tab && count === 0) return null
            return (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={`flex-shrink-0 px-4 py-3 text-sm font-medium transition-colors border-b-2 ${
                  tab === t.key
                    ? 'border-red-600 text-red-600'
                    : 'border-transparent text-gray-500 hover:text-gray-800'
                }`}
              >
                {t.label}
                {count > 0 && (
                  <span className={`ml-1.5 text-xs px-1.5 py-0.5 rounded-full ${tab === t.key ? 'bg-red-100 text-red-600' : 'bg-gray-100 text-gray-500'}`}>
                    {count}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {/* List */}
        {tab === 'spo' && shown > 0 ? (
          <div className="divide-y divide-gray-50">
            {foundSpos.map((o) => {
              const st = SPO_STATUS[o.status] || { label: o.status, cls: 'bg-gray-100 text-gray-600' }
              const kept = o.lines.filter((l) => l.status !== 'rejected')
              const d = new Date(o.createdAt)
              return (
                <Link key={o.id} href="/account/supplier-preorders" className="flex items-center gap-4 px-5 py-4 hover:bg-gray-50 transition-colors">
                  <span className="text-xl">📋</span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-gray-900">{o.ref}</span>
                      <span className="text-xs text-gray-500">{o.supplierName}</span>
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${st.cls}`}>{st.label}</span>
                    </div>
                    <p className="text-sm text-gray-600 truncate">
                      {kept.length === 1 ? (kept[0].description || kept[0].sku) : `${kept.length} items`}
                    </p>
                    <p className="text-xs text-gray-400">{d.getDate()} {MONTHS[d.getMonth()]} {d.getFullYear()}</p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className="font-bold text-gray-900">{fmt(o.totalZAR)}</p>
                    <p className="text-[11px] text-gray-400">estimate</p>
                  </div>
                </Link>
              )
            })}
          </div>
        ) : shown === 0 ? (
          <div className="py-16 text-center text-gray-400">
            <p className="text-4xl mb-3">📭</p>
            <p className="text-sm">{searching ? `Nothing found for "${search.trim()}"${tab === 'all' ? '' : ' in this tab'}` : 'No records in this category'}</p>
            {searching && tab !== 'all' && found.length > 0 && (
              <button type="button" onClick={() => setTab('all')} className="mt-3 text-sm font-semibold text-red-600 hover:underline">
                Show {found.length} in All
              </button>
            )}
            {searching && tab !== 'spo' && foundSpos.length > 0 && (
              <button type="button" onClick={() => setTab('spo')} className="mt-3 mx-3 text-sm font-semibold text-red-600 hover:underline">
                Show {foundSpos.length} in Supplier Pre Orders
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-gray-50">
            {filtered.map((entry) => {
              const meta = TYPE_META[entry.type] || TYPE_META.order
              const statusCls = STATUS_COLOR[entry.status] || 'bg-gray-100 text-gray-600'
              const itemSummary = entry.items.length === 1
                ? entry.items[0].description || entry.items[0].sku
                : `${entry.items.length} items`
              const outstanding = getOutstanding(entry)
              const isInvoice = entry.type === 'invoice'
              const canView = VIEWABLE.has(entry.type)
              const showEtas = entry.status !== 'archived' && entry.items.some(i => i.eta)
              // While searching, list only the matching cars (all of them when the order number matched)
              const hits = searching ? entry.items.filter(i => itemMatches(i, words)) : []
              const listed = hits.length > 0 ? hits : entry.items
              const showLines = showEtas || (hits.length > 0 && entry.items.length > 1)

              return (
                <div key={entry.id}>
                  {/* Row */}
                  <div
                    className={`px-6 py-4 flex items-center gap-4 ${canView ? 'cursor-pointer hover:bg-gray-50/60 transition-colors' : ''}`}
                    onClick={() => canView && setViewingId(entry.id)}
                    title={canView ? 'Open document' : undefined}
                  >
                    {/* Icon — documents have the View icon instead */}
                    {!canView && (
                      <div className="w-10 h-10 rounded-xl bg-gray-50 flex items-center justify-center text-xl flex-shrink-0">
                        {meta.icon}
                      </div>
                    )}

                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${meta.bg} ${meta.color}`}>
                          {meta.label}
                        </span>
                        <span className="font-semibold text-sm text-gray-900">#{entry.ref}</span>
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${statusCls}`}>
                          {entry.status.charAt(0).toUpperCase() + entry.status.slice(1)}
                        </span>
                        {entry.preOrderDeposit && (
                          <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-amber-100 text-amber-700">
                            Pre Order Deposit
                          </span>
                        )}
                        <PackingListBadges shipping={entry.shipping} />
                      </div>
                      {(entry.shipping?.courier || entry.shipping?.trackingNumber) && (
                        <p className="text-xs text-gray-600 mt-0.5">
                          {entry.shipping!.courier ? `Via ${entry.shipping!.courier}` : ''}
                          {entry.shipping!.courier && entry.shipping!.trackingNumber ? ' · ' : ''}
                          {entry.shipping!.trackingNumber ? <>Tracking <span className="font-mono font-semibold">{entry.shipping!.trackingNumber}</span></> : ''}
                        </p>
                      )}
                      <p className="text-sm text-gray-500 mt-0.5 truncate">{itemSummary}</p>
                      {/* Search matches, and for Quotes the ETA per car as posted on the Pre-Order Dashboard */}
                      {showLines && (
                        <ul className="mt-1.5 space-y-1">
                          {listed.map((i, n) => (
                            <li key={n} className="flex items-center justify-between gap-2 text-xs">
                              <span className="text-gray-600 truncate">{i.qty > 1 ? `${i.qty} × ` : ''}{i.description || i.sku}</span>
                              {!showEtas ? null : i.eta
                                ? <span className="flex-shrink-0 bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full font-medium">ETA: {i.eta}</span>
                                : <span className="flex-shrink-0 text-gray-400">ETA TBC</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="text-xs text-gray-400 mt-0.5">
                        {new Date(entry.date).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' })}
                      </p>
                    </div>

                    {/* Total + outstanding badge */}
                    <div className="text-right flex-shrink-0 flex flex-col items-end gap-1">
                      <p className="font-bold text-gray-900">{fmt(entry.total)}</p>
                      <p className="text-xs text-gray-400">{entry.items.reduce((s, i) => s + i.qty, 0)} item{entry.items.reduce((s, i) => s + i.qty, 0) !== 1 ? 's' : ''}</p>
                      {isInvoice && outstanding > 0 && (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                          Due {fmt(outstanding)}
                        </span>
                      )}
                      {isInvoice && outstanding === 0 && (entry.amountPaid ?? 0) > 0 && (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-green-100 text-green-700">
                          Paid
                        </span>
                      )}
                      {/* Quotes / Sales Orders: same deposit info the admin Orders list shows */}
                      {!isInvoice && canView && entry.status !== 'archived' && (entry.amountPaid ?? 0) > 0.005 && (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-green-100 text-green-700">
                          ✓ Deposit Paid {fmt(entry.amountPaid ?? 0)}
                        </span>
                      )}
                      {/* Part-paid deposit: Deposit Owed, only above R100 (same rule as the admin Orders list) */}
                      {!isInvoice && canView && entry.status !== 'archived' && entry.status !== 'paid' && (entry.depositOwed ?? 0) > 0 && (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                          Deposit Owed {fmt(entry.depositOwed ?? 0)}
                        </span>
                      )}
                      {!isInvoice && canView && entry.status !== 'archived' && entry.preOrderDeposit && (entry.amountPaid ?? 0) <= 0.005 && (entry.depositRequired ?? 0) > 0.005 && (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">
                          Deposit Required {fmt(entry.depositRequired ?? 0)}
                        </span>
                      )}
                    </div>

                    {/* Open full-screen document */}
                    {canView && (
                      <div className="flex flex-col items-center gap-0.5 flex-shrink-0 text-gray-400 hover:text-red-600 transition-colors">
                        <span className="text-[11px] font-semibold uppercase tracking-wide leading-none">View</span>
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
                        </svg>
                      </div>
                    )}
                  </div>

                </div>
              )
            })}
          </div>
        )}
      </div>

      {viewingId && <DocumentViewer id={viewingId} shipping={entries.find((e) => e.id === viewingId)?.shipping} onClose={() => setViewingId(null)} />}
    </div>
  )
}
