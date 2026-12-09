'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { useAnchoredMenu } from '@/hooks/use-anchored-menu'
import Link from 'next/link'

// ─── Types ─────────────────────────────────────────────────────────────────

interface Supplier {
  id: string
  name: string
  companyName?: string
  code: string
  email: string
  phone: string
  address?: string
  country: string
  website: string
  notes: string
  isActive: boolean
  createdAt: string
}

interface CompanyInfo {
  name: string
  contactPerson?: string
  address: string
  city: string
  postalCode: string
  country: string
  phone: string
  email: string
  website: string
  vatNumber: string
  registrationNumber: string
  shipToName?: string
  shipToContactName?: string
  shipToEmail?: string
  shipToPhone?: string
  shipToAddress?: string
  shipToCity?: string
  shipToPostalCode?: string
  shipToCountry?: string
}


interface Backorder {
  id: string
  clientName: string
  clientEmail: string
  clientPhone: string
  sku: string
  description: string
  brand: string
  qty: number
  price: number
  /** Resolved currency of price — line's own, else the supplier contact's. null = Rand. */
  currency?: string | null
  supplierName?: string
  supplierId?: string
  supplierOrderRef?: string
  supplierOrderName?: string
  status: 'active' | 'complete' | 'cancelled'
  orderStatus?: string
  notes?: string
  quoteNumber?: string
  source?: string
  createdAt: string
  updatedAt?: string
}

// A line on a supplier order — its own store, no longer a backorder row.
interface SupplierOrderLine {
  id: string
  supplierId?: string
  supplierName: string
  supplierOrderRef: string
  supplierOrderName: string
  sku: string
  description: string
  brand?: string
  qty: number
  price: number
  currency?: string
  clientName?: string
  clientEmail?: string
  clientPhone?: string
  quoteNumber?: string
  notes?: string
  source?: string
  status: 'active' | 'complete' | 'cancelled'
  createdAt: string
  updatedAt: string
}

// Blank row used to render a supplier order line through the shared table shape.
const EMPTY_ROW: Backorder = {
  id: '',
  clientName: '',
  clientEmail: '',
  clientPhone: '',
  sku: '',
  description: '',
  brand: '',
  qty: 0,
  price: 0,
  status: 'active',
  createdAt: '',
}

const EMPTY_SUPPLIER: Omit<Supplier, 'id' | 'isActive' | 'createdAt'> = {
  name: '',
  companyName: '',
  code: '',
  email: '',
  phone: '',
  address: '',
  country: '',
  website: '',
  notes: '',
}

const EMPTY_COMPANY: CompanyInfo = {
  name: '',
  contactPerson: '',
  address: '',
  city: '',
  postalCode: '',
  country: 'South Africa',
  phone: '',
  email: '',
  website: '',
  vatNumber: '',
  registrationNumber: '',
  shipToName: '',
  shipToContactName: '',
  shipToEmail: '',
  shipToPhone: '',
  shipToAddress: '',
  shipToCity: '',
  shipToPostalCode: '',
  shipToCountry: '',
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function SuppliersNetworkPage() {
  // Suppliers
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [suppliersLoading, setSuppliersLoading] = useState(true)
  const [showAddModal, setShowAddModal] = useState(false)
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null)
  const [supplierForm, setSupplierForm] = useState({ ...EMPTY_SUPPLIER })
  const [supplierSaving, setSupplierSaving] = useState(false)
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)

  // Company Info
  const [companyInfo, setCompanyInfo] = useState<CompanyInfo>({ ...EMPTY_COMPANY })
  const [editingCompany, setEditingCompany] = useState(false)
  const [companyForm, setCompanyForm] = useState<CompanyInfo>({ ...EMPTY_COMPANY })
  const [companySaving, setCompanySaving] = useState(false)

  // Backorders
  const [backorders, setBackorders] = useState<Backorder[]>([])
  // Supplier order lines live in their own store now. Legacy backorder rows are still merged in
  // below so nothing already on this page disappears before they are cleared out.
  const [supplierOrderLines, setSupplierOrderLines] = useState<SupplierOrderLine[]>([])
  /** Supplier contact currency, keyed "id:<id>" and "name:<lowercase name>". */
  const [supplierCurrency, setSupplierCurrency] = useState<Record<string, string>>({})
  const [backordersLoading, setBackordersLoading] = useState(false)
  const [selectedSupplierFilter, setSelectedSupplierFilter] = useState<string>('all')
  const [supplierDropdownOpen, setSupplierDropdownOpen] = useState(false)
  const supplierDropdownRef = useRef<HTMLDivElement>(null)
  const supplierFilterMenu = useAnchoredMenu<HTMLDivElement, HTMLDivElement>(supplierDropdownOpen, { anchor: supplierDropdownRef, align: 'right', minWidth: 220 })
  const [closedGroups, setClosedGroups] = useState<Set<string>>(new Set())
  const [showCreateOrder, setShowCreateOrder] = useState(false)

  // Send to Worksheet
  const [wsModalSupplier, setWsModalSupplier] = useState<string | null>(null)
  const [wsModalItems, setWsModalItems] = useState<Backorder[]>([])
  const [allWorksheets, setAllWorksheets] = useState<{ id: string; name: string; supplier: string; date: string }[]>([])
  const [wsTargetId, setWsTargetId] = useState<string>('new')
  const [wsNewName, setWsNewName] = useState('')
  const [wsSending, setWsSending] = useState(false)
  const [wsSentResult, setWsSentResult] = useState('')
  const [wsCreatedId, setWsCreatedId] = useState('')

  // Delete Supplier Order
  const [deleteOrderTarget, setDeleteOrderTarget] = useState<{ ref: string; supplierName: string; label: string; ids: string[] } | null>(null)
  const [deletingOrder, setDeletingOrder] = useState(false)
  const [deleteOrderError, setDeleteOrderError] = useState('')

  // ─── Data Loading ──────────────────────────────────────────────────────

  const loadSuppliers = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/supplier-network')
      if (res.ok) setSuppliers(await res.json())
    } catch (e) {
      console.error('Failed to load suppliers', e)
    } finally {
      setSuppliersLoading(false)
    }
  }, [])

  const loadCompanyInfo = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/company-info')
      if (res.ok) {
        const data = await res.json()
        setCompanyInfo(data)
        setCompanyForm(data)
      }
    } catch (e) {
      console.error('Failed to load company info', e)
    }
  }, [])

  const loadBackorders = useCallback(async () => {
    setBackordersLoading(true)
    try {
      const [boRes, solRes, contactRes] = await Promise.all([
        fetch('/api/admin/backorders?all=true'),
        fetch('/api/admin/supplier-orders'),
        fetch('/api/admin/supplier-contacts'),
      ])
      if (boRes.ok) setBackorders(await boRes.json())
      if (solRes.ok) setSupplierOrderLines(await solRes.json())
      if (contactRes.ok) {
        const data = await contactRes.json()
        const list: any[] = Array.isArray(data) ? data : data.contacts || data.suppliers || []
        const map: Record<string, string> = {}
        for (const c of list) {
          const cur = String(c.preferredCurrency || '').toUpperCase()
          if (!cur) continue
          if (c.id) map[`id:${c.id}`] = cur
          if (c.name) map[`name:${String(c.name).trim().toLowerCase()}`] = cur
        }
        setSupplierCurrency(map)
      }
    } catch (e) {
      console.error('Failed to load supplier orders', e)
    } finally {
      setBackordersLoading(false)
    }
  }, [])

  useEffect(() => {
    loadSuppliers()
    loadCompanyInfo()
    loadBackorders()
  }, [loadSuppliers, loadCompanyInfo, loadBackorders])

  // Close dropdown on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (supplierDropdownRef.current && !supplierDropdownRef.current.contains(e.target as Node)) {
        setSupplierDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [])

  // ─── Supplier CRUD ─────────────────────────────────────────────────────

  function openAddModal() {
    setEditingSupplier(null)
    setSupplierForm({ ...EMPTY_SUPPLIER })
    setShowAddModal(true)
  }

  function openEditModal(s: Supplier) {
    setEditingSupplier(s)
    setSupplierForm({
      name: s.name,
      companyName: s.companyName || '',
      code: s.code,
      email: s.email,
      phone: s.phone,
      address: s.address || '',
      country: s.country,
      website: s.website,
      notes: s.notes,
    })
    setShowAddModal(true)
  }

  async function saveSupplier() {
    if (!supplierForm.name.trim()) return
    setSupplierSaving(true)
    try {
      const body = editingSupplier
        ? { ...supplierForm, id: editingSupplier.id }
        : supplierForm
      const res = await fetch('/api/admin/supplier-network', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.ok) {
        await loadSuppliers()
        setShowAddModal(false)
      }
    } finally {
      setSupplierSaving(false)
    }
  }

  async function deleteSupplier(id: string) {
    await fetch(`/api/admin/supplier-network?id=${id}`, { method: 'DELETE' })
    setDeleteConfirmId(null)
    loadSuppliers()
  }

  // ─── Company Info ──────────────────────────────────────────────────────

  async function saveCompanyInfo() {
    setCompanySaving(true)
    try {
      const res = await fetch('/api/admin/company-info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(companyForm),
      })
      if (res.ok) {
        setCompanyInfo({ ...companyForm })
        setEditingCompany(false)
      }
    } finally {
      setCompanySaving(false)
    }
  }

  // ─── Order Sheet Helpers ───────────────────────────────────────────────

  // Supplier order lines rendered through the same row shape as legacy backorder rows.
  // A line's own currency wins. Lines saved before currency was stored:
  // client pre order sends and the Stock Purchase Analyser always carry the
  // supplier's WHOLESALE price, so they take the supplier contact's currency.
  // Quote pushes carry a Rand cost/unit price and must stay Rand.
  const lineCurrency = (l: SupplierOrderLine): string | null => {
    if (l.currency) return l.currency.toUpperCase()
    const src = l.source || ''
    const wholesale = src.startsWith('supplier-preorder:') || src === 'stock-analyser'
    if (wholesale) {
      const cur =
        (l.supplierId && supplierCurrency[`id:${l.supplierId}`]) ||
        supplierCurrency[`name:${(l.supplierName || '').trim().toLowerCase()}`]
      if (cur) return cur
    }
    return parseCurrency(l.notes) || null
  }
  const orderLines: Backorder[] = supplierOrderLines.map((l) => ({
    ...EMPTY_ROW,
    currency: lineCurrency(l),
    id: l.id,
    clientName: l.clientName || '',
    clientEmail: l.clientEmail || '',
    clientPhone: l.clientPhone || '',
    sku: l.sku,
    description: l.description,
    brand: l.brand || '',
    qty: l.qty,
    price: l.price,
    supplierId: l.supplierId,
    supplierName: l.supplierName,
    supplierOrderRef: l.supplierOrderRef,
    supplierOrderName: l.supplierOrderName,
    quoteNumber: l.quoteNumber,
    notes: l.notes || '',
    source: l.source,
    status: l.status,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
  }))
  const allLines: Backorder[] = [...orderLines, ...backorders]

  // All unique supplier names from active lines
  const backorderSuppliers = Array.from(
    new Set(
      allLines
        .filter((b) => b.status === 'active' && b.supplierName)
        .map((b) => b.supplierName as string)
    )
  ).sort()

  const filteredBackorders = allLines.filter((b) => {
    if (b.status !== 'active') return false
    if (selectedSupplierFilter === 'all') return true
    if (selectedSupplierFilter === 'unassigned') return !b.supplierName
    return b.supplierName === selectedSupplierFilter
  })

  // Group backorders into supplier orders. Lines that carry a supplierOrderRef form their own
  // discrete order; legacy lines with no ref fall into that supplier's default (unnamed) order.
  const groupedBackorders: { key: string; ref: string; label: string; supplierName: string; items: Backorder[] }[] =
    Object.values(
      filteredBackorders.reduce<Record<string, { key: string; ref: string; label: string; supplierName: string; items: Backorder[] }>>((acc, b) => {
        const supplier = b.supplierName || 'Unassigned'
        const key = `${supplier}::${b.supplierOrderRef || ''}`
        if (!acc[key]) {
          acc[key] = {
            key,
            ref: b.supplierOrderRef || '',
            label: b.supplierOrderRef ? (b.supplierOrderName || supplier) : supplier,
            supplierName: supplier,
            items: [],
          }
        }
        acc[key].items.push(b)
        return acc
      }, {})
    )

  const totalQty = filteredBackorders.reduce((sum, b) => sum + b.qty, 0)
  // Totalled per currency — adding euros to rand gives a meaningless number.
  const totalsByCurrency = filteredBackorders.reduce<Record<string, number>>((acc, b) => {
    const cur = rowCurrency(b) || 'ZAR'
    acc[cur] = (acc[cur] || 0) + b.qty * b.price
    return acc
  }, {})

  /** Delete one line from a supplier order (either store). The order itself stays. */
  async function deleteLine(b: Backorder) {
    if (!confirm(`Delete ${b.sku} × ${b.qty}${b.clientName ? ` (${b.clientName})` : ''} from this supplier order?`)) return
    try {
      const res = await fetch('/api/admin/suppliers/orders', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        // ids only, no ref — so linked quotes are NOT un-stamped for a single line.
        body: JSON.stringify({ ids: [b.id] }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Delete failed')
    } catch (e: any) {
      window.alert(e?.message || 'Delete failed')
    } finally {
      await loadBackorders()
    }
  }

  /** Merge one supplier order (its lines on screen) into another of the same supplier. */
  async function mergeOrder(from: { ref: string; label: string; items: Backorder[] }, into: { ref: string; label: string }) {
    if (!confirm(`Merge "${from.label}" (${from.items.length} lines) into "${into.label}"?

The lines move onto ${into.label}; "${from.label}" disappears.`)) return
    try {
      const res = await fetch('/api/admin/suppliers/orders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: from.items.map((b) => b.id), fromRef: from.ref, intoRef: into.ref, intoName: into.label }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Merge failed')
    } catch (e: any) {
      window.alert(e?.message || 'Merge failed')
    } finally {
      await loadBackorders()
    }
  }

  function handlePrint() {
    window.print()
  }

  async function openWsModal(supplierName: string, items: Backorder[]) {
    setWsModalSupplier(supplierName)
    setWsModalItems(items)
    setWsTargetId('new')
    setWsNewName(`${supplierName} – ${new Date().toLocaleDateString('en-ZA')}`)
    setWsSentResult('')
    setWsCreatedId('')
    try {
      const res = await fetch('/api/admin/worksheets')
      if (res.ok) {
        const sheets = await res.json()
        setAllWorksheets(sheets.filter((s: any) => !s.archived).map((s: any) => ({ id: s.id, name: s.name, supplier: s.supplier, date: s.date })))
      }
    } catch { setAllWorksheets([]) }
  }

  async function handleSendToWorksheet() {
    if (!wsModalSupplier) return
    setWsSending(true)
    setWsSentResult('')
    try {
      // Build WsItems from backorders
      const newItems = wsModalItems.map((b) => ({
        id: `ws_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        sku: b.sku,
        skuSearch: '',
        description: b.description,
        unit: '',
        category: b.brand || '',
        inStock: 0,
        retailPrice: b.price || 0,
        preOrderPrice: 0,
        qty: b.qty,
        wholesalePrice: 0,
        retailOverride: '',
      }))

      let sheet: any
      if (wsTargetId === 'new') {
        // Create a fresh worksheet
        sheet = {
          id: `ws_${Date.now()}`,
          name: wsNewName || `${wsModalSupplier} – ${new Date().toISOString().slice(0, 10)}`,
          supplier: wsModalSupplier,
          date: new Date().toISOString().slice(0, 10),
          archived: false,
          currency: 'ZAR',
          exchangeRate: 1,
          markupPct: 0,
          shippingPct: 0,
          vatPct: 15,
          finalCurrency: 'ZAR',
          finalExRate: 1,
          finalShippingCost: 0,
          finalCustomsCost: 0,
          finalMarkupPct: 0,
          finalVatPct: 15,
          items: newItems,
        }
      } else {
        // Load existing and append
        const res = await fetch('/api/admin/worksheets')
        const sheets = await res.json()
        const existing = sheets.find((s: any) => s.id === wsTargetId)
        if (!existing) throw new Error('Worksheet not found')
        sheet = { ...existing, items: [...(existing.items || []), ...newItems] }
      }

      const res = await fetch('/api/admin/worksheets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sheet),
      })
      if (!res.ok) throw new Error('Save failed')
      setWsCreatedId(sheet.id)
      setWsSentResult(wsTargetId === 'new'
        ? `✓ Created new worksheet "${sheet.name}" with ${newItems.length} item(s)`
        : `✓ Added ${newItems.length} item(s) to "${allWorksheets.find(w => w.id === wsTargetId)?.name}"`
      )
    } catch (err: any) {
      setWsSentResult(`Error: ${err.message}`)
    } finally {
      setWsSending(false)
    }
  }

  function toggleGroup(name: string) {
    setClosedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  // Delete an entire supplier order - removes every backorder line in the group and
  // un-stamps the source quote so it can be sent to a supplier order again.
  async function confirmDeleteSupplierOrder() {
    if (!deleteOrderTarget) return
    setDeletingOrder(true)
    setDeleteOrderError('')
    try {
      const res = await fetch('/api/admin/suppliers/orders', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: deleteOrderTarget.ids, ref: deleteOrderTarget.ref }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        setDeleteOrderError(data.error || 'Failed to delete supplier order')
        return
      }
      setDeleteOrderTarget(null)
      await loadBackorders()
    } catch (e) {
      console.error('Failed to delete supplier order', e)
      setDeleteOrderError('Failed to delete supplier order')
    } finally {
      setDeletingOrder(false)
    }
  }

  function downloadSupplierOrder(supplierName: string, items: Backorder[]) {
    // Consolidate duplicate SKUs — sum their qtys
    const consolidated = Object.values(
      items.reduce<Record<string, { sku: string; description: string; qty: number }>>((acc, b) => {
        if (!acc[b.sku]) acc[b.sku] = { sku: b.sku, description: b.description, qty: 0 }
        acc[b.sku].qty += b.qty
        return acc
      }, {})
    )
    const date = new Date().toLocaleDateString('en-ZA')
    const totalQtyVal = consolidated.reduce((s, i) => s + i.qty, 0)
    const rows = consolidated
      .map(
        (item, i) => `
        <tr>
          <td style="padding:8px 12px;color:#6b7280;font-size:13px;">${i + 1}</td>
          <td style="padding:8px 12px;font-family:monospace;font-size:13px;font-weight:600;">${item.sku}</td>
          <td style="padding:8px 12px;font-size:13px;">${item.description}</td>
          <td style="padding:8px 12px;text-align:center;font-weight:700;font-size:13px;">${item.qty}</td>
        </tr>`
      )
      .join('')
    const companyBlock = companyInfo.name
      ? `<p style="font-size:13px;font-weight:700;">${companyInfo.name}</p>
         ${companyInfo.address ? `<p style="font-size:12px;color:#6b7280;">${companyInfo.address}</p>` : ''}
         ${(companyInfo.city || companyInfo.postalCode) ? `<p style="font-size:12px;color:#6b7280;">${[companyInfo.city, companyInfo.postalCode].filter(Boolean).join(', ')}</p>` : ''}
         ${companyInfo.phone ? `<p style="font-size:12px;color:#6b7280;">${companyInfo.phone}</p>` : ''}
         ${companyInfo.email ? `<p style="font-size:12px;color:#6b7280;">${companyInfo.email}</p>` : ''}
         ${companyInfo.vatNumber ? `<p style="font-size:11px;color:#9ca3af;">VAT: ${companyInfo.vatNumber}</p>` : ''}`
      : ''

    const html = `<!DOCTYPE html>
<html><head>
  <meta charset="utf-8">
  <title>Order Sheet – ${supplierName}</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:-apple-system,sans-serif;padding:20mm;background:white}
    .header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:32px}
    .title{font-size:24px;font-weight:800;margin-bottom:2px}
    .meta{font-size:13px;color:#6b7280;margin-top:4px}
    .supplier-box{background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:12px 16px;margin-bottom:28px}
    .supplier-box p{font-size:13px;margin-bottom:2px}
    table{width:100%;border-collapse:collapse}
    thead tr{border-bottom:2px solid #111827}
    th{padding:8px 12px;text-align:left;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#6b7280}
    th.center{text-align:center}
    tbody tr{border-bottom:1px solid #f3f4f6}
    tbody tr:nth-child(even){background:#f9fafb}
    tfoot tr{border-top:2px solid #111827}
    tfoot td{padding:10px 12px;font-weight:700;font-size:13px}
    @page{size:A4;margin:0}
  </style>
</head>
<body>
  <div class="header">
    <div>${companyBlock}</div>
    <div style="text-align:right">
      <p class="title">ORDER SHEET</p>
      <p class="meta">Date: ${date}</p>
    </div>
  </div>
  <div class="supplier-box">
    <p style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#9ca3af;margin-bottom:6px">Supplier</p>
    <p style="font-weight:700;font-size:14px;">${supplierName}</p>
  </div>
  <table>
    <thead><tr>
      <th style="width:40px">#</th>
      <th>SKU</th>
      <th>Description</th>
      <th class="center" style="width:80px">Qty</th>
    </tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr>
      <td colspan="3" style="text-align:right;padding-right:12px;color:#6b7280">Total</td>
      <td style="text-align:center">${totalQtyVal}</td>
    </tr></tfoot>
  </table>
</body></html>`
    const win = window.open('', '_blank')
    if (win) {
      win.document.write(html)
      win.document.close()
      win.focus()
      setTimeout(() => win.print(), 350)
    }
  }

  // ─── Render ────────────────────────────────────────────────────────────

  return (
    <>
      {/* Print-only styles */}
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #order-sheet-print-area, #order-sheet-print-area * { visibility: visible !important; }
          #order-sheet-print-area {
            position: fixed !important;
            top: 0; left: 0;
            width: 210mm;
            padding: 20mm;
            background: white !important;
          }
          @page { size: A4; margin: 0; }
        }
      `}</style>

      <div className="p-6 max-w-7xl mx-auto">
        {/* Nav */}
        <div className="flex gap-2 mb-5">
          <Link href="/admin/supplier-network" className="px-3 py-1.5 text-xs font-semibold bg-white border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50">← Supplier Network</Link>
          <Link href="/admin/supplier-contacts" className="px-3 py-1.5 text-xs font-semibold bg-white border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50">Supplier Contacts</Link>
          <Link href="/admin/supplier-stock-sheets" className="px-3 py-1.5 text-xs font-semibold bg-white border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50">Stock Sheets</Link>
        </div>

        {/* Page Header */}
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Suppliers Orders</h1>
            <p className="text-sm text-gray-500 mt-1">Supplier order sheets and backorder management</p>
          </div>
          <button
            onClick={() => setShowCreateOrder(true)}
            className="flex items-center gap-2 bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            Create Supplier Order
          </button>
        </div>

        <div>
            {/* Controls bar */}
            <div className="flex items-start justify-between mb-6 gap-4">
              {/* Company Info Block */}
              <div className="flex-1">
                {editingCompany ? (
                  <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3">
                    <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">Company Information</p>
                    <div className="grid grid-cols-2 gap-3">
                      <p className="col-span-2 text-xs font-semibold text-blue-600 uppercase tracking-wider pt-1">Bill To</p>
                      <div className="col-span-2">
                        <label className="block text-xs text-gray-500 mb-1">Company Name</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.name}
                          onChange={(e) => setCompanyForm({ ...companyForm, name: e.target.value })}
                          placeholder="Route 66 Imports (PTY) LTD"
                        />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs text-gray-500 mb-1">Contact Person</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.contactPerson || ''}
                          onChange={(e) => setCompanyForm({ ...companyForm, contactPerson: e.target.value })}
                          placeholder="e.g. Jacques Basson"
                        />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs text-gray-500 mb-1">Address</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.address}
                          onChange={(e) => setCompanyForm({ ...companyForm, address: e.target.value })}
                          placeholder="Street address"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">City</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.city}
                          onChange={(e) => setCompanyForm({ ...companyForm, city: e.target.value })}
                          placeholder="City"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Postal Code</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.postalCode}
                          onChange={(e) => setCompanyForm({ ...companyForm, postalCode: e.target.value })}
                          placeholder="0000"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Phone</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.phone}
                          onChange={(e) => setCompanyForm({ ...companyForm, phone: e.target.value })}
                          placeholder="+27 ..."
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Email</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.email}
                          onChange={(e) => setCompanyForm({ ...companyForm, email: e.target.value })}
                          placeholder="info@..."
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">VAT Number</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.vatNumber}
                          onChange={(e) => setCompanyForm({ ...companyForm, vatNumber: e.target.value })}
                          placeholder="VAT number"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Reg. Number</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.registrationNumber}
                          onChange={(e) => setCompanyForm({ ...companyForm, registrationNumber: e.target.value })}
                          placeholder="Registration number"
                        />
                      </div>
                      <p className="col-span-2 text-xs font-semibold text-blue-600 uppercase tracking-wider pt-2 border-t border-gray-100 mt-1">Ship To</p>
                      <div className="col-span-2">
                        <label className="block text-xs text-gray-500 mb-1">Ship To Name</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.shipToName || ''}
                          onChange={(e) => setCompanyForm({ ...companyForm, shipToName: e.target.value })}
                          placeholder="Route 66 Slot Cars"
                        />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs text-gray-500 mb-1">Contact Name</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.shipToContactName || ''}
                          onChange={(e) => setCompanyForm({ ...companyForm, shipToContactName: e.target.value })}
                          placeholder="Jacques Basson"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Email</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.shipToEmail || ''}
                          onChange={(e) => setCompanyForm({ ...companyForm, shipToEmail: e.target.value })}
                          placeholder="info@..."
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Phone</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.shipToPhone || ''}
                          onChange={(e) => setCompanyForm({ ...companyForm, shipToPhone: e.target.value })}
                          placeholder="+27 ..."
                        />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs text-gray-500 mb-1">Address</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.shipToAddress || ''}
                          onChange={(e) => setCompanyForm({ ...companyForm, shipToAddress: e.target.value })}
                          placeholder="Street address"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">City</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.shipToCity || ''}
                          onChange={(e) => setCompanyForm({ ...companyForm, shipToCity: e.target.value })}
                          placeholder="City"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">Postal Code</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.shipToPostalCode || ''}
                          onChange={(e) => setCompanyForm({ ...companyForm, shipToPostalCode: e.target.value })}
                          placeholder="0000"
                        />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs text-gray-500 mb-1">Country</label>
                        <input
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                          value={companyForm.shipToCountry || ''}
                          onChange={(e) => setCompanyForm({ ...companyForm, shipToCountry: e.target.value })}
                          placeholder="South Africa"
                        />
                      </div>
                    </div>
                    <div className="flex gap-2 pt-1">
                      <button
                        onClick={saveCompanyInfo}
                        disabled={companySaving}
                        className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-60 transition-colors"
                      >
                        {companySaving ? 'Saving...' : 'Save'}
                      </button>
                      <button
                        onClick={() => { setEditingCompany(false); setCompanyForm({ ...companyInfo }) }}
                        className="border border-gray-200 text-gray-600 px-4 py-2 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bg-white border border-gray-200 rounded-xl p-4">
                    {companyInfo.name ? (
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="font-semibold text-gray-900">{companyInfo.name}</p>
                          {companyInfo.contactPerson && <p className="text-sm text-gray-600">{companyInfo.contactPerson}</p>}
                          {companyInfo.address && <p className="text-sm text-gray-500">{companyInfo.address}</p>}
                          {(companyInfo.city || companyInfo.postalCode) && (
                            <p className="text-sm text-gray-500">
                              {[companyInfo.city, companyInfo.postalCode].filter(Boolean).join(', ')}
                            </p>
                          )}
                          {companyInfo.phone && <p className="text-sm text-gray-500">{companyInfo.phone}</p>}
                          {companyInfo.email && <p className="text-sm text-gray-500">{companyInfo.email}</p>}
                          {companyInfo.vatNumber && (
                            <p className="text-xs text-gray-400 mt-1">Tax No: {companyInfo.vatNumber}</p>
                          )}
                        </div>
                        <button
                          onClick={() => setEditingCompany(true)}
                          className="text-gray-400 hover:text-blue-600 transition-colors flex-shrink-0"
                          title="Edit company info"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                          </svg>
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setEditingCompany(true)}
                        className="flex items-center gap-2 text-sm text-blue-600 hover:text-blue-700"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                        </svg>
                        Add Company Info
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Right side: Supplier filter + PDF button */}
              <div className="flex items-center gap-3 flex-shrink-0">
                {/* Supplier Dropdown */}
                <div className="relative" ref={supplierDropdownRef}>
                  <button
                    onClick={() => setSupplierDropdownOpen(!supplierDropdownOpen)}
                    className="flex items-center gap-2 border border-gray-200 bg-white text-sm text-gray-700 px-4 py-2 rounded-lg hover:bg-gray-50 transition-colors min-w-[180px] justify-between"
                  >
                    <span className="truncate">
                      {selectedSupplierFilter === 'all'
                        ? 'All Suppliers'
                        : selectedSupplierFilter === 'unassigned'
                        ? 'Unassigned'
                        : selectedSupplierFilter}
                    </span>
                    <svg className={`w-4 h-4 text-gray-400 flex-shrink-0 transition-transform ${supplierDropdownOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>
                  {supplierDropdownOpen && (
                    <div ref={supplierFilterMenu.menuRef} style={supplierFilterMenu.menuStyle} className="bg-white border border-gray-200 rounded-xl shadow-lg z-20 min-w-[220px] py-1 overflow-y-auto overscroll-contain">
                      <button
                        onClick={() => { setSelectedSupplierFilter('all'); setSupplierDropdownOpen(false) }}
                        className={`w-full text-left px-4 py-2 text-sm hover:bg-gray-50 transition-colors ${selectedSupplierFilter === 'all' ? 'text-blue-600 font-medium' : 'text-gray-700'}`}
                      >
                        All Suppliers
                      </button>
                      <button
                        onClick={() => { setSelectedSupplierFilter('unassigned'); setSupplierDropdownOpen(false) }}
                        className={`w-full text-left px-4 py-2 text-sm hover:bg-gray-50 transition-colors ${selectedSupplierFilter === 'unassigned' ? 'text-blue-600 font-medium' : 'text-gray-700'}`}
                      >
                        Unassigned
                      </button>
                      {backorderSuppliers.length > 0 && (
                        <div className="border-t border-gray-100 my-1" />
                      )}
                      {backorderSuppliers.map((name) => (
                        <button
                          key={name}
                          onClick={() => { setSelectedSupplierFilter(name); setSupplierDropdownOpen(false) }}
                          className={`w-full text-left px-4 py-2 text-sm hover:bg-gray-50 transition-colors ${selectedSupplierFilter === name ? 'text-blue-600 font-medium' : 'text-gray-700'}`}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

              </div>
            </div>

            {/* Order Sheet Print Area */}
            <div id="order-sheet-print-area">
              {backordersLoading ? (
                <div className="flex items-center justify-center h-48 text-gray-400">
                  <svg className="w-5 h-5 animate-spin mr-2" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                  </svg>
                  Loading supplier orders...
                </div>
              ) : filteredBackorders.length === 0 ? (
                <div className="text-center py-16 text-gray-400">
                  <svg className="w-12 h-12 mx-auto mb-4 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                  </svg>
                  <p className="text-sm font-medium">No supplier orders</p>
                  <p className="text-xs mt-1">Send a Quote to a supplier order and it will appear here</p>
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Print header (visible in print only) */}
                  <div className="hidden print:flex items-start justify-between mb-6">
                    <div>
                      {companyInfo.name && (
                        <>
                          <p className="text-lg font-bold">{companyInfo.name}</p>
                          {companyInfo.address && <p className="text-sm">{companyInfo.address}</p>}
                          {(companyInfo.city || companyInfo.postalCode) && (
                            <p className="text-sm">{[companyInfo.city, companyInfo.postalCode].filter(Boolean).join(', ')}</p>
                          )}
                          {companyInfo.phone && <p className="text-sm">{companyInfo.phone}</p>}
                          {companyInfo.email && <p className="text-sm">{companyInfo.email}</p>}
                          {companyInfo.vatNumber && <p className="text-xs text-gray-500">VAT: {companyInfo.vatNumber}</p>}
                        </>
                      )}
                    </div>
                    <div className="text-right">
                      <p className="text-xl font-bold">ORDER SHEET</p>
                      <p className="text-sm text-gray-500">Date: {new Date().toLocaleDateString('en-ZA')}</p>
                    </div>
                  </div>

                  {/* Supplier groups — collapsible accordion */}
                  {groupedBackorders.map(({ key, ref, label, supplierName, items }) => {
                    const isOpen = !closedGroups.has(key)
                    const subtotalQty = items.reduce((s, b) => s + b.qty, 0)
                    return (
                      <div key={key} className="border border-gray-200 rounded-xl overflow-hidden">
                        {/* Accordion header */}
                        <div className="flex items-center justify-between px-5 py-3 bg-gray-50 border-b border-gray-200">
                          <button
                            type="button"
                            onClick={() => toggleGroup(key)}
                            className="flex items-center gap-3 flex-1 text-left"
                          >
                            <svg
                              className={`w-4 h-4 text-gray-400 transition-transform flex-shrink-0 ${isOpen ? 'rotate-0' : '-rotate-90'}`}
                              fill="none" stroke="currentColor" viewBox="0 0 24 24"
                            >
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                            </svg>
                            <span className="font-semibold text-gray-900 text-sm">{label}</span>
                            <span className="text-xs text-gray-400">{items.length} line{items.length !== 1 ? 's' : ''} · {subtotalQty} items</span>
                          </button>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            {(() => {
                              const others = groupedBackorders.filter((g) => g.key !== key && g.supplierName === supplierName && g.ref)
                              if (others.length === 0) return null
                              return (
                                <select
                                  value=""
                                  onChange={(e) => {
                                    const t = others.find((g) => g.key === e.target.value)
                                    if (t) mergeOrder({ ref, label, items }, { ref: t.ref, label: t.label })
                                  }}
                                  className="text-xs border border-gray-300 rounded-lg px-2 py-1.5 bg-white text-gray-700"
                                  title="Move this order's lines onto another order for the same supplier"
                                >
                                  <option value="">⇄ Merge into…</option>
                                  {others.map((g) => (
                                    <option key={g.key} value={g.key}>{g.label} ({g.items.length} lines)</option>
                                  ))}
                                </select>
                              )
                            })()}
                            <button
                              type="button"
                              onClick={() => openWsModal(supplierName, items)}
                              className="flex items-center gap-1.5 bg-indigo-600 text-white text-xs font-medium px-3 py-1.5 rounded-lg hover:bg-indigo-700 transition-colors"
                              title="Send orders to a worksheet"
                            >
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                              </svg>
                              Send to Worksheet
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadSupplierOrder(label, items)}
                              className="flex items-center gap-1.5 bg-gray-900 text-white text-xs font-medium px-3 py-1.5 rounded-lg hover:bg-gray-700 transition-colors"
                              title="Download order sheet as PDF"
                            >
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                              </svg>
                              Download Order
                            </button>
                            <button
                              type="button"
                              onClick={() => { setDeleteOrderError(''); setDeleteOrderTarget({ ref, supplierName, label, ids: items.map((b) => b.id) }) }}
                              className="flex items-center gap-1.5 border border-red-200 text-red-600 text-xs font-medium px-3 py-1.5 rounded-lg hover:bg-red-50 transition-colors"
                              title="Delete this supplier order"
                            >
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                              </svg>
                              Delete
                            </button>
                          </div>
                        </div>
                        {/* Collapsible table */}
                        {isOpen && (
                          <BackorderTable backorders={items} onDeleteLine={deleteLine} />
                        )}
                      </div>
                    )
                  })}

                  {/* Summary */}
                  <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 flex items-center justify-between">
                    <div className="text-sm text-gray-600">
                      <span className="font-medium">{filteredBackorders.length}</span> line{filteredBackorders.length !== 1 ? 's' : ''} &nbsp;·&nbsp;
                      <span className="font-medium">{totalQty}</span> total items
                    </div>
                    <div className="text-right">
                      <p className="text-xs text-gray-500">Total Value</p>
                      <p className="text-lg font-bold text-gray-900">
                        {Object.entries(totalsByCurrency).length === 0
                          ? fmtPrice(0, null)
                          : Object.entries(totalsByCurrency)
                              .map(([cur, v]) => fmtPrice(v, cur))
                              .join(' · ')}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
      </div>

      {/* ── Create Supplier Order Modal ────────────────────────────────── */}
      {showCreateOrder && (
        <CreateSupplierOrderModal
          suppliers={suppliers}
          companyInfo={companyInfo}
          onClose={() => setShowCreateOrder(false)}
        />
      )}

      {/* ── Delete Supplier Order Modal ──────────────────────── */}
      {deleteOrderTarget && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md">
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
              <div>
                <h2 className="text-base font-semibold text-gray-900">Delete Supplier Order</h2>
                <p className="text-xs text-gray-500 mt-0.5">{deleteOrderTarget.label}</p>
              </div>
              <button onClick={() => setDeleteOrderTarget(null)} className="text-gray-400 hover:text-gray-600">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-sm text-gray-600">
                This removes all <span className="font-semibold text-gray-900">{deleteOrderTarget.ids.length}</span> line
                {deleteOrderTarget.ids.length !== 1 ? 's' : ''} on this supplier order. Any quote they came from is
                unlocked so it can be sent to a supplier order again. Stock, pre-orders and customer documents are
                not affected.
              </p>
              <p className="text-xs text-gray-400">This cannot be undone.</p>

              {deleteOrderError && (
                <div className="bg-red-50 border border-red-100 text-red-600 text-xs rounded-lg px-3 py-2">{deleteOrderError}</div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-gray-100">
              <button
                type="button"
                onClick={() => setDeleteOrderTarget(null)}
                disabled={deletingOrder}
                className="px-4 py-2 text-sm font-medium text-gray-600 hover:text-gray-900 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDeleteSupplierOrder}
                disabled={deletingOrder}
                className="bg-red-600 text-white text-sm font-medium px-4 py-2 rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50"
              >
                {deletingOrder ? 'Deleting…' : 'Delete Order'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Send to Worksheet Modal ────────────────────────────────────── */}
      {wsModalSupplier && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md">
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
              <div>
                <h2 className="text-base font-semibold text-gray-900">Send to Worksheet</h2>
                <p className="text-xs text-gray-500 mt-0.5">{wsModalItems.length} order{wsModalItems.length !== 1 ? 's' : ''} · {wsModalSupplier}</p>
              </div>
              <button onClick={() => { setWsModalSupplier(null); setWsSentResult('') }} className="text-gray-400 hover:text-gray-600">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>

            <div className="p-6 space-y-5">
              {/* Items preview */}
              <div className="bg-gray-50 rounded-lg border border-gray-100 divide-y divide-gray-100 max-h-48 overflow-y-auto">
                {wsModalItems.map((b) => (
                  <div key={b.id} className="flex items-center justify-between px-3 py-2 text-xs">
                    <div>
                      <span className="font-mono font-semibold text-gray-700">{b.sku}</span>
                      <span className="text-gray-500 ml-2 truncate max-w-[200px] inline-block align-bottom">{b.description}</span>
                    </div>
                    <span className="text-gray-400 ml-2 flex-shrink-0">×{b.qty}</span>
                  </div>
                ))}
              </div>

              {/* Worksheet target */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Add to Worksheet</label>
                <select
                  value={wsTargetId}
                  onChange={e => setWsTargetId(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
                >
                  <option value="new">＋ New Worksheet</option>
                  {allWorksheets.map(ws => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}{ws.supplier ? ` · ${ws.supplier}` : ''}{ws.date ? ` · ${ws.date}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* New worksheet name */}
              {wsTargetId === 'new' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Worksheet Name</label>
                  <input
                    type="text"
                    value={wsNewName}
                    onChange={e => setWsNewName(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
                    placeholder="e.g. Sideways Order June 2026"
                  />
                </div>
              )}

              {/* Result message */}
              {wsSentResult && (
                <div className={`text-sm rounded-lg px-3 py-2 ${wsSentResult.startsWith('Error') ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-green-50 text-green-700 border border-green-200'}`}>
                  {wsSentResult}
                </div>
              )}

              {/* Actions */}
              <div className="flex gap-3 pt-1">
                <button
                  onClick={() => { setWsModalSupplier(null); setWsSentResult('') }}
                  className="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg text-sm hover:bg-gray-50"
                >
                  {wsSentResult && !wsSentResult.startsWith('Error') ? 'Close' : 'Cancel'}
                </button>
                {(!wsSentResult || wsSentResult.startsWith('Error')) && (
                  <button
                    onClick={handleSendToWorksheet}
                    disabled={wsSending || (wsTargetId === 'new' && !wsNewName.trim())}
                    className="flex-1 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {wsSending ? 'Sending…' : wsTargetId === 'new' ? 'Create & Send' : 'Add to Worksheet'}
                  </button>
                )}
                {wsSentResult && !wsSentResult.startsWith('Error') && (
                  <a
                    href={wsCreatedId ? `/admin/worksheet?id=${wsCreatedId}` : '/admin/worksheet'}
                    className="flex-1 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 text-center"
                  >
                    Open Worksheet →
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Add / Edit Supplier Modal ──────────────────────────────────── */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg">
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
              <h2 className="text-base font-semibold text-gray-900">
                {editingSupplier ? 'Edit Supplier' : 'Add Supplier'}
              </h2>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-gray-400 hover:text-gray-600"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Supplier Name *</label>
                  <input
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={supplierForm.name}
                    onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })}
                    placeholder="e.g. Sideways"
                    autoFocus
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Company Name</label>
                  <input
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={supplierForm.companyName || ''}
                    onChange={(e) => setSupplierForm({ ...supplierForm, companyName: e.target.value })}
                    placeholder="e.g. Sideways Slot Cars SRL"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Code</label>
                  <input
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 uppercase"
                    value={supplierForm.code}
                    onChange={(e) => setSupplierForm({ ...supplierForm, code: e.target.value.toUpperCase() })}
                    placeholder="REVO"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Country</label>
                  <input
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={supplierForm.country}
                    onChange={(e) => setSupplierForm({ ...supplierForm, country: e.target.value })}
                    placeholder="Spain"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Email</label>
                  <input
                    type="email"
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={supplierForm.email}
                    onChange={(e) => setSupplierForm({ ...supplierForm, email: e.target.value })}
                    placeholder="info@supplier.com"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Phone</label>
                  <input
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={supplierForm.phone}
                    onChange={(e) => setSupplierForm({ ...supplierForm, phone: e.target.value })}
                    placeholder="+34 ..."
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-gray-600 mb-1">Address</label>
                  <input
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={supplierForm.address || ''}
                    onChange={(e) => setSupplierForm({ ...supplierForm, address: e.target.value })}
                    placeholder="Street address, city, postal code"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-gray-600 mb-1">Website</label>
                  <input
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={supplierForm.website}
                    onChange={(e) => setSupplierForm({ ...supplierForm, website: e.target.value })}
                    placeholder="https://..."
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-gray-600 mb-1">Notes</label>
                  <textarea
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
                    rows={2}
                    value={supplierForm.notes}
                    onChange={(e) => setSupplierForm({ ...supplierForm, notes: e.target.value })}
                    placeholder="Any notes about this supplier..."
                  />
                </div>
              </div>
            </div>
            <div className="flex gap-3 px-6 py-4 border-t border-gray-100">
              <button
                onClick={() => setShowAddModal(false)}
                className="flex-1 border border-gray-200 text-gray-600 py-2 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={saveSupplier}
                disabled={supplierSaving || !supplierForm.name.trim()}
                className="flex-1 bg-blue-600 text-white py-2 rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-60 transition-colors"
              >
                {supplierSaving ? 'Saving...' : editingSupplier ? 'Save Changes' : 'Add Supplier'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// ─── Supplier Card ──────────────────────────────────────────────────────────

function SupplierCard({
  supplier,
  onEdit,
  onDelete,
  confirmingDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  supplier: Supplier
  onEdit: () => void
  onDelete: () => void
  confirmingDelete: boolean
  onConfirmDelete: () => void
  onCancelDelete: () => void
}) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5 flex flex-col gap-3 hover:border-gray-300 transition-colors">
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-gray-900 truncate">{supplier.name}</h3>
            {supplier.code && (
              <span className="flex-shrink-0 text-xs font-mono bg-gray-100 text-gray-500 px-2 py-0.5 rounded">
                {supplier.code}
              </span>
            )}
          </div>
          {supplier.country && (
            <p className="text-xs text-gray-400 mt-0.5">{supplier.country}</p>
          )}
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          <button
            onClick={onEdit}
            className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
            title="Edit"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
          </button>
          <button
            onClick={onDelete}
            className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors"
            title="Delete"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        </div>
      </div>

      <div className="space-y-1 text-sm text-gray-500">
        {supplier.email && (
          <div className="flex items-center gap-2">
            <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
            </svg>
            <span className="truncate">{supplier.email}</span>
          </div>
        )}
        {supplier.phone && (
          <div className="flex items-center gap-2">
            <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
            </svg>
            <span>{supplier.phone}</span>
          </div>
        )}
        {supplier.website && (
          <div className="flex items-center gap-2">
            <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9" />
            </svg>
            <a
              href={supplier.website}
              target="_blank"
              rel="noopener noreferrer"
              className="truncate hover:text-blue-600 transition-colors"
            >
              {supplier.website.replace(/^https?:\/\//, '')}
            </a>
          </div>
        )}
      </div>

      {supplier.notes && (
        <p className="text-xs text-gray-400 border-t border-gray-100 pt-3 leading-relaxed">
          {supplier.notes}
        </p>
      )}

      {confirmingDelete && (
        <div className="border-t border-red-100 pt-3 flex items-center justify-between">
          <p className="text-xs text-red-600 font-medium">Delete this supplier?</p>
          <div className="flex gap-2">
            <button
              onClick={onCancelDelete}
              className="text-xs px-3 py-1 border border-gray-200 rounded-lg hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              onClick={onConfirmDelete}
              className="text-xs px-3 py-1 bg-red-500 text-white rounded-lg hover:bg-red-600"
            >
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Backorder Table (per supplier group) ───────────────────────────────────

function parseCurrency(notes?: string): string | null {
  const m = (notes || '').match(/^([A-Z]{3}) /)
  return m ? m[1] : null
}

/** A row's currency: resolved on the line, else an "EUR " notes prefix (legacy backorder rows). */
function rowCurrency(b: Backorder): string | null {
  return b.currency || parseCurrency(b.notes)
}

function fmtPrice(price: number, currency: string | null): string {
  const label = currency && currency !== 'ZAR' ? currency : 'R'
  return `${label} ${price.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`
}

function BackorderTable({
  backorders,
  onDeleteLine,
}: {
  backorders: Backorder[]
  /** Remove one line from the supplier order. */
  onDeleteLine?: (b: Backorder) => void
}) {
  const subtotalQty = backorders.reduce((s, b) => s + b.qty, 0)
  const currencies = Array.from(new Set(backorders.map(b => rowCurrency(b))))
  const singleCurrency = currencies.length === 1 ? currencies[0] : null
  const subtotalValue = backorders.reduce((s, b) => s + b.qty * b.price, 0)

  return (
    <div className="bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-100">
              <th className="text-left px-5 py-2.5 text-xs font-medium text-gray-500 w-8">#</th>
              <th className="text-left px-3 py-2.5 text-xs font-medium text-gray-500">SKU</th>
              <th className="text-left px-3 py-2.5 text-xs font-medium text-gray-500">Description</th>
              <th className="text-left px-3 py-2.5 text-xs font-medium text-gray-500">Brand</th>
              <th className="text-left px-3 py-2.5 text-xs font-medium text-gray-500">Client</th>
              <th className="text-center px-3 py-2.5 text-xs font-medium text-gray-500">Qty</th>
              <th className="text-right px-5 py-2.5 text-xs font-medium text-gray-500">Unit Price</th>
              <th className="text-right px-5 py-2.5 text-xs font-medium text-gray-500">Total</th>
              {onDeleteLine && <th className="px-3 py-2.5 w-8"><span className="sr-only">Delete</span></th>}
            </tr>
          </thead>
          <tbody>
            {backorders.map((b, i) => {
              const cur = rowCurrency(b)
              return (
                <tr key={b.id} className={`border-b border-gray-50 ${i % 2 === 0 ? '' : 'bg-gray-50/50'}`}>
                  <td className="px-5 py-3 text-xs text-gray-400">{i + 1}</td>
                  <td className="px-3 py-3 font-mono text-xs text-gray-700">{b.sku}</td>
                  <td className="px-3 py-3 text-gray-800 max-w-xs">
                    <span className="line-clamp-2">{b.description}</span>
                  </td>
                  <td className="px-3 py-3 text-gray-600 text-xs">{b.brand || '—'}</td>
                  <td className="px-3 py-3 text-gray-600 text-xs">{b.clientName}</td>
                  <td className="px-3 py-3 text-center font-semibold text-gray-900">{b.qty}</td>
                  <td className="px-5 py-3 text-right text-gray-700">
                    {b.price > 0 ? fmtPrice(b.price, cur) : '—'}
                  </td>
                  <td className="px-5 py-3 text-right font-medium text-gray-900">
                    {b.price > 0 ? fmtPrice(b.qty * b.price, cur) : '—'}
                  </td>
                  {onDeleteLine && (
                    <td className="px-3 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => onDeleteLine(b)}
                        title={`Delete ${b.sku} from this order`}
                        aria-label={`Delete ${b.sku}`}
                        className="text-gray-400 hover:text-red-600"
                      >
                        🗑
                      </button>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-gray-200 bg-gray-50/80">
              <td colSpan={5} className="px-5 py-2.5 text-xs text-gray-500 text-right font-medium">Subtotal</td>
              <td className="px-3 py-2.5 text-center text-xs font-bold text-gray-900">{subtotalQty}</td>
              <td className="px-5 py-2.5" />
              <td className="px-5 py-2.5 text-right text-xs font-bold text-gray-900">
                {fmtPrice(subtotalValue, singleCurrency)}
              </td>
              {onDeleteLine && <td />}
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  )
}

// ─── Create Supplier Order Modal ─────────────────────────────────────────────

const EMPTY_ORDER_ITEM = { sku: '', description: '', qty: 1 }

function CreateSupplierOrderModal({
  suppliers,
  companyInfo,
  onClose,
}: {
  suppliers: Supplier[]
  companyInfo: CompanyInfo
  onClose: () => void
}) {
  const today = new Date().toISOString().slice(0, 10)
  const [selectedSupplier, setSelectedSupplier] = useState('')
  const [poNumber, setPoNumber] = useState('')
  const [orderDate, setOrderDate] = useState(today)
  const [items, setItems] = useState([{ ...EMPTY_ORDER_ITEM }])

  function updateItem(idx: number, field: string, value: string | number) {
    setItems((prev) => prev.map((it, i) => i === idx ? { ...it, [field]: value } : it))
  }

  function addItem() {
    setItems((prev) => [...prev, { ...EMPTY_ORDER_ITEM }])
  }

  function removeItem(idx: number) {
    setItems((prev) => prev.filter((_, i) => i !== idx))
  }

  function generatePDF() {
    const supplier = suppliers.find((s) => s.id === selectedSupplier)
    const supplierName = supplier?.name || selectedSupplier || 'Supplier'
    const date = new Date(orderDate).toLocaleDateString('en-ZA')
    const totalQty = items.reduce((s, i) => s + Number(i.qty), 0)

    const rows = items
      .filter((it) => it.sku || it.description)
      .map(
        (it, i) => `
        <tr>
          <td style="padding:8px 12px;color:#6b7280;font-size:13px;">${i + 1}</td>
          <td style="padding:8px 12px;font-family:monospace;font-size:13px;font-weight:600;">${it.sku}</td>
          <td style="padding:8px 12px;font-size:13px;">${it.description}</td>
          <td style="padding:8px 12px;text-align:center;font-weight:700;font-size:13px;">${it.qty}</td>
        </tr>`
      )
      .join('')

    const companyBlock = companyInfo.name
      ? `<p style="font-size:13px;font-weight:700;">${companyInfo.name}</p>
         ${companyInfo.address ? `<p style="font-size:12px;color:#6b7280;">${companyInfo.address}</p>` : ''}
         ${companyInfo.phone ? `<p style="font-size:12px;color:#6b7280;">${companyInfo.phone}</p>` : ''}
         ${companyInfo.email ? `<p style="font-size:12px;color:#6b7280;">${companyInfo.email}</p>` : ''}
         ${companyInfo.vatNumber ? `<p style="font-size:11px;color:#9ca3af;">VAT: ${companyInfo.vatNumber}</p>` : ''}`
      : ''

    const html = `<!DOCTYPE html>
<html><head>
  <meta charset="utf-8">
  <title>Supplier Order – ${supplierName}</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:-apple-system,sans-serif;padding:20mm;background:white}
    .header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:32px}
    .title{font-size:24px;font-weight:800;margin-bottom:2px}
    .meta{font-size:13px;color:#6b7280;margin-top:4px}
    .supplier-box{background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:12px 16px;margin-bottom:28px}
    .supplier-box p{font-size:13px;margin-bottom:2px}
    table{width:100%;border-collapse:collapse}
    thead tr{border-bottom:2px solid #111827}
    th{padding:8px 12px;text-align:left;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#6b7280}
    th.center{text-align:center}
    tbody tr{border-bottom:1px solid #f3f4f6}
    tbody tr:nth-child(even){background:#f9fafb}
    tfoot tr{border-top:2px solid #111827}
    tfoot td{padding:10px 12px;font-weight:700;font-size:13px}
    @page{size:A4;margin:0}
  </style>
</head>
<body>
  <div class="header">
    <div>${companyBlock}</div>
    <div style="text-align:right">
      <p class="title">SUPPLIER ORDER</p>
      ${poNumber ? `<p class="meta">PO: <strong>${poNumber}</strong></p>` : ''}
      <p class="meta">Date: ${date}</p>
    </div>
  </div>
  <div class="supplier-box">
    <p style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#9ca3af;margin-bottom:6px">Supplier</p>
    <p style="font-weight:700;font-size:14px;">${supplierName}</p>
    ${supplier?.email ? `<p style="font-size:12px;color:#6b7280;">${supplier.email}</p>` : ''}
    ${supplier?.phone ? `<p style="font-size:12px;color:#6b7280;">${supplier.phone}</p>` : ''}
  </div>
  <table>
    <thead><tr>
      <th style="width:40px">#</th>
      <th>SKU</th>
      <th>Description</th>
      <th class="center" style="width:80px">Qty</th>
    </tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr>
      <td colspan="3" style="text-align:right;padding-right:12px;color:#6b7280">Total</td>
      <td style="text-align:center">${totalQty}</td>
    </tr></tfoot>
  </table>
</body></html>`

    const win = window.open('', '_blank')
    if (win) {
      win.document.write(html)
      win.document.close()
      win.focus()
      setTimeout(() => win.print(), 350)
    }
  }

  const hasItems = items.some((it) => it.sku || it.description)

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
          <h2 className="text-base font-semibold text-gray-900">Create Supplier Order</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Order details */}
          <div className="grid grid-cols-3 gap-4">
            <div className="col-span-1">
              <label className="block text-xs font-medium text-gray-600 mb-1">Supplier *</label>
              <select
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                value={selectedSupplier}
                onChange={(e) => setSelectedSupplier(e.target.value)}
              >
                <option value="">— Select supplier —</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">PO / Reference</label>
              <input
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                value={poNumber}
                onChange={(e) => setPoNumber(e.target.value)}
                placeholder="PO-001"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Order Date</label>
              <input
                type="date"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                value={orderDate}
                onChange={(e) => setOrderDate(e.target.value)}
              />
            </div>
          </div>

          {/* Line items */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold text-gray-600 uppercase tracking-wider">Order Items</p>
              <span className="text-xs text-gray-400">{items.length} line{items.length !== 1 ? 's' : ''}</span>
            </div>
            <div className="space-y-2">
              {/* Column headers */}
              <div className="grid grid-cols-[1fr_2fr_60px_32px] gap-2 px-1">
                <p className="text-xs text-gray-400">SKU</p>
                <p className="text-xs text-gray-400">Description</p>
                <p className="text-xs text-gray-400 text-center">Qty</p>
                <span />
              </div>
              {items.map((item, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_2fr_60px_32px] gap-2 items-center">
                  <input
                    className="border border-gray-200 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={item.sku}
                    onChange={(e) => updateItem(idx, 'sku', e.target.value)}
                    placeholder="SKU"
                  />
                  <input
                    className="border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={item.description}
                    onChange={(e) => updateItem(idx, 'description', e.target.value)}
                    placeholder="Item description"
                  />
                  <input
                    type="number"
                    min={1}
                    className="border border-gray-200 rounded-lg px-3 py-2 text-sm text-center focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={item.qty}
                    onChange={(e) => updateItem(idx, 'qty', Math.max(1, Number(e.target.value)))}
                  />
                  <button
                    type="button"
                    onClick={() => removeItem(idx)}
                    disabled={items.length === 1}
                    className="text-gray-300 hover:text-red-500 disabled:opacity-20 transition-colors flex items-center justify-center"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={addItem}
                className="w-full border-2 border-dashed border-gray-200 text-gray-400 hover:border-blue-400 hover:text-blue-500 rounded-lg py-2 text-sm transition-colors"
              >
                + Add Item
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex gap-3 px-6 py-4 border-t border-gray-100">
          <button
            onClick={onClose}
            className="flex-1 border border-gray-200 text-gray-600 py-2.5 rounded-xl text-sm font-medium hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={generatePDF}
            disabled={!selectedSupplier || !hasItems}
            className="flex-1 flex items-center justify-center gap-2 bg-gray-900 text-white py-2.5 rounded-xl text-sm font-semibold hover:bg-gray-800 disabled:opacity-50 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            Generate PDF
          </button>
        </div>
      </div>
    </div>
  )
}

