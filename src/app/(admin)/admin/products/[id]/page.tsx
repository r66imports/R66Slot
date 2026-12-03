'use client'

import { useState, useEffect, use, useRef } from 'react'
import { useAnchoredMenu } from '@/hooks/use-anchored-menu'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { MediaLibraryPicker } from '@/components/page-editor/media-library-picker'
import SlotItMatchingParts from '@/components/slotit/SlotItMatchingParts'

const BASE_CAR_BRANDS = ['Datsun 510', 'Ford Escort MK I', 'Ford Escort MK II', 'BMW M3 E30', 'Porsche 911', 'Ferrari 308', 'Lancia Delta', 'Audi Quattro']
const fmtRand = (n: number) => Number(n || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')

/** Anything not listed falls back to the ISO code, never to a bare number. */
const CURRENCY_SYMBOLS: Record<string, string> = {
  EUR: '€', USD: '$', GBP: '£', ZAR: 'R', CHF: 'CHF ', JPY: '¥',
  AUD: 'A$', CAD: 'C$', HKD: 'HK$', CNY: '¥',
}

interface Product {
  id: string
  title: string
  description: string
  price: number
  compareAtPrice: number | null
  costPerItem: number | null
  sku: string
  barcode: string
  brand: string
  productType: string
  carType: string
  partType: string
  scale: string
  supplier: string
  collections: string[]
  tags: string[]
  quantity: number
  trackQuantity: boolean
  weight: number | null
  weightUnit: string
  boxSize: string
  dimensions: {
    length: number | null
    width: number | null
    height: number | null
  }
  eta: string
  status: 'draft' | 'active'
  imageUrl: string
  images: string[]
  pageId: string
  seo: {
    metaTitle: string
    metaDescription: string
    metaKeywords: string
    ogImage?: string
  }
  createdAt: string
  updatedAt: string
}

export default function EditProductPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = use(params)
  const router = useRouter()
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const [product, setProduct] = useState<Product | null>(null)
  const [saveError, setSaveError] = useState('')
  const [uploadingImages, setUploadingImages] = useState(false)
  const [mediaLibraryOpen, setMediaLibraryOpen] = useState(false)
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null)
  const draggedIdx = useRef<number | null>(null)

  // Editable fields
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [price, setPrice] = useState('')
  const [compareAtPrice, setCompareAtPrice] = useState('')
  const [preOrderPrice, setPreOrderPrice] = useState('')
  // Read-only. Written only by a Worksheet import, frozen at that sheet's rate.
  const [worksheetEst, setWorksheetEst] = useState<{
    value: number; exRate: number; currency: string; pricedAt: string | null
  } | null>(null)
  // Retail discount. price stays the full retail figure; discountPct derives the
  // discounted selling price, so the original retail is never overwritten.
  const [discountPct, setDiscountPct] = useState('')
  const discountPctNum = Math.max(0, Math.min(100, parseFloat(discountPct) || 0))
  const discountedPrice = discountPctNum > 0
    ? Math.round((parseFloat(price) || 0) * (1 - discountPctNum / 100) * 100) / 100
    : 0
  const [isLatestArrival, setIsLatestArrival] = useState(false)
  const [latestArrivalId, setLatestArrivalId] = useState<string | null>(null)
  const [isLandingSoon, setIsLandingSoon] = useState(false)
  const [landingSoonId, setLandingSoonId] = useState<string | null>(null)
  const [isSpecial, setIsSpecial] = useState(false)
  const [specialId, setSpecialId] = useState<string | null>(null)
  const [costPerItem, setCostPerItem] = useState('')
  const [auctionReservePrice, setAuctionReservePrice] = useState('')
  const [sku, setSku] = useState('')
  const [barcode, setBarcode] = useState('')
  const [trackQuantity, setTrackQuantity] = useState(true)
  const [quantity, setQuantity] = useState('0')
  const [weight, setWeight] = useState('')
  const [weightUnit, setWeightUnit] = useState('kg')
  const [brand, setBrand] = useState('')
  const [productType, setProductType] = useState('')
  const [carType, setCarType] = useState('')
  const [carTypes, setCarTypes] = useState<string[]>([])
  const [partType, setPartType] = useState('')
  const [scale, setScale] = useState('')
  const [supplier, setSupplier] = useState('')
  const [supplierOptions, setSupplierOptions] = useState<{ id: string; name: string; preferredCurrency?: string }[]>([])
  const [wholesaleInfo, setWholesaleInfo] = useState<{ price: number; currency: string } | null>(null)

  /**
   * The server-derived Book Now estimate (Rule 63). Computed in
   * @/lib/preorder-estimate and returned on the product read, so this page shows
   * exactly what the storefront and the Pre-Order Dashboard show.
   */
  const [liveEstimate, setLiveEstimate] = useState<{
    estimateZAR: number
    source: 'live' | 'landed' | 'stored'
    floating: boolean
    wholesalePrice: number
    currency: string
    exRate: number
    accountId: string
  } | null>(null)

  /**
   * Cost per item is a Rand figure. When it matches a foreign wholesale price to
   * the cent it is not a coincidence — it is that price copied across without
   * conversion, which is how R33.90 came to stand for €33.90 and every margin
   * built on it went wrong. Flag it rather than quietly costing from it.
   */
  const costLooksForeign =
    !!wholesaleInfo &&
    !!wholesaleInfo.currency &&
    wholesaleInfo.currency !== 'ZAR' &&
    wholesaleInfo.price > 0 &&
    Math.abs((parseFloat(costPerItem) || 0) - wholesaleInfo.price) < 0.01
  const [collections, setCollections] = useState<string[]>([])
  const [tags, setTags] = useState('')
  const [status, setStatus] = useState('draft')
  const [boxSize, setBoxSize] = useState('')
  const [dimLength, setDimLength] = useState('')
  const [dimWidth, setDimWidth] = useState('')
  const [dimHeight, setDimHeight] = useState('')
  const [mediaFiles, setMediaFiles] = useState<{ name: string; url: string; type: string }[]>([])
  const [eta, setEta] = useState('')
  const [pageIds, setPageIds] = useState<string[]>([])
  const [pageDropdownOpen, setPageDropdownOpen] = useState(false)
  const [pageUrl, setPageUrl] = useState('')
  const [categoryIds, setCategoryIds] = useState<string[]>([])
  const [allCategories, setAllCategories] = useState<{ id: string; name: string }[]>([])
  const [catBrowseOpen, setCatBrowseOpen] = useState(false)
  const [catSearch, setCatSearch] = useState('')
  const [units, setUnits] = useState<string[]>([])
  const [newUnitInput, setNewUnitInput] = useState('')
  const [unitSaved, setUnitSaved] = useState(false)
  const [carBrands, setCarBrands] = useState<string[]>([])
  const [carBrandDropdownOpen, setCarBrandDropdownOpen] = useState(false)
  const [carBrandOptions, setCarBrandOptions] = useState<string[]>([...BASE_CAR_BRANDS])
  const [newCarBrandInput, setNewCarBrandInput] = useState('')
  const [sidewaysBrands, setSidewaysBrands] = useState<string[]>([])
  const [sidewaysBrandDropdownOpen, setSidewaysBrandDropdownOpen] = useState(false)
  const [sidewaysBrandOptions, setSidewaysBrandOptions] = useState<string[]>([...BASE_CAR_BRANDS])
  const [newSidewaysBrandInput, setNewSidewaysBrandInput] = useState('')
  // Sideways Parts Filter
  const DEFAULT_REVO_PARTS = ['Tyres', 'Wheels', 'Axle', 'Bearings', 'Gears', 'Pinions', 'Screws and Nuts', 'Motors', 'Guides', 'Body Plates & Chassis', 'White body parts set', 'Clear parts set', 'Lexan Cockpit Set']
  const [sidewaysPartOptions, setSidewaysPartOptions] = useState<string[]>(DEFAULT_REVO_PARTS)
  const [selectedSidewaysParts, setSelectedSidewaysParts] = useState<string[]>([])
  const [sidewaysPartDropdownOpen, setSidewaysPartDropdownOpen] = useState(false)
  const [newSidewaysPartInput, setNewSidewaysPartInput] = useState('')
  const [saveInPlaceSuccess, setSaveInPlaceSuccess] = useState(false)
  const [taskListSent, setTaskListSent] = useState(false)
  const [sendingTask, setSendingTask] = useState(false)
  const [isPreOrder, setIsPreOrder] = useState(false)
  const [availablePages, setAvailablePages] = useState<{ id: string; title: string }[]>([])
  const [seoTitle, setSeoTitle] = useState('')
  const [seoDescription, setSeoDescription] = useState('')
  const [seoKeywords, setSeoKeywords] = useState('')
  const [seoImage, setSeoImage] = useState('')
  // Revo Racing Class Filter
  const DEFAULT_CAR_CLASSES = ['GT', 'GT 1', 'GT 2', 'GT 3', 'Group 2', 'Group 5', 'GT/IUMSA']
  const [carClassOptions, setCarClassOptions] = useState<string[]>(DEFAULT_CAR_CLASSES)
  const [selectedCarClasses, setSelectedCarClasses] = useState<string[]>([])
  const [carClassDropdownOpen, setCarClassDropdownOpen] = useState(false)
  const [newCarClassInput, setNewCarClassInput] = useState('')
  const [titleCollapsed, setTitleCollapsed] = useState(false)
  const [mediaCollapsed, setMediaCollapsed] = useState(false)
  const [pricingCollapsed, setPricingCollapsed] = useState(false)
  const [inventoryCollapsed, setInventoryCollapsed] = useState(false)
  const [skuHighlighted, setSkuHighlighted] = useState(false)
  const [skuEntityTag, setSkuEntityTag] = useState('')
  const skuRef = useRef<HTMLInputElement>(null)
  const [shippingCollapsed, setShippingCollapsed] = useState(false)
  const [statusCollapsed, setStatusCollapsed] = useState(false)
  const [sageCollapsed, setSageCollapsed] = useState(true)
  const [seoCollapsed, setSeoCollapsed] = useState(false)
  const [infoCollapsed, setInfoCollapsed] = useState(false)
  const [generalOrgCollapsed, setGeneralOrgCollapsed] = useState(true)
  const [productOrgCollapsed, setProductOrgCollapsed] = useState(true)
  const [sidewaysOrgCollapsed, setSidewaysOrgCollapsed] = useState(true)
  const [carClassPillsHidden, setCarClassPillsHidden] = useState(false)
  const [carBrandPillsHidden, setCarBrandPillsHidden] = useState(false)
  const [sidewaysBrandPillsHidden, setSidewaysBrandPillsHidden] = useState(false)
  const [carTypePillsHidden, setCarTypePillsHidden] = useState(false)
  const [sidewaysCarTypePillsHidden, setSidewaysCarTypePillsHidden] = useState(false)
  const [pagePillsHidden, setPagePillsHidden] = useState(false)
  // Sideways Car Type
  const [sidewaysCarTypes, setSidewaysCarTypes] = useState<string[]>([])
  const [sidewaysCarTypeDropdownOpen, setSidewaysCarTypeDropdownOpen] = useState(false)
  const [newSidewaysCarTypeInput, setNewSidewaysCarTypeInput] = useState('')

  // Revo Parts Filter
  const [revoPartOptions, setRevoPartOptions] = useState<string[]>(DEFAULT_REVO_PARTS)
  const [selectedRevoParts, setSelectedRevoParts] = useState<string[]>([])
  const [revoPartDropdownOpen, setRevoPartDropdownOpen] = useState(false)
  const [newRevoPartInput, setNewRevoPartInput] = useState('')
  const [revoPartsPillsHidden, setRevoPartsPillsHidden] = useState(false)
  const [sidewaysPartsPillsHidden, setSidewaysPartsPillsHidden] = useState(false)

  // Sideways Race Class Filter
  const [selectedSidewaysCarClasses, setSelectedSidewaysCarClasses] = useState<string[]>([])
  const [sidewaysCarClassDropdownOpen, setSidewaysCarClassDropdownOpen] = useState(false)
  const [newSidewaysCarClassInput, setNewSidewaysCarClassInput] = useState('')
  const [sidewaysCarClassPillsHidden, setSidewaysCarClassPillsHidden] = useState(false)

  // Custom Brand Org Cards
  const [customOrgCards, setCustomOrgCards] = useState<{ id: string; name: string }[]>([])
  const [customOrgData, setCustomOrgData] = useState<Record<string, { brands: string[]; carClasses: string[]; parts: string[]; carTypes: string[] }>>({})
  const [customOrgBrands, setCustomOrgBrands] = useState<Record<string, string[]>>({})
  const [customOrgDropdowns, setCustomOrgDropdowns] = useState<Record<string, string | null>>({}) // cardId → 'brands'|'carClasses'|'parts'|'carTypes'|null
  const [customOrgNewInput, setCustomOrgNewInput] = useState<Record<string, string>>({})
  const [customOrgCollapsed, setCustomOrgCollapsed] = useState<Record<string, boolean>>({})
  const [showNewOrgInput, setShowNewOrgInput] = useState(false)
  const [newOrgName, setNewOrgName] = useState('')

  // Lists for custom options (loaded from API)
  const [brands, setBrands] = useState(['NSR', 'Revo', 'Pioneer', 'Sideways'])
  const [scales, setScales] = useState(['1/32', '1/24'])
  const [productTypes, setProductTypes] = useState<string[]>([])
  const [carTypeOptions, setCarTypeOptions] = useState(['Livery', 'White Kit', 'White Body Kit', 'White Body'])

  const [categoryBrands, setCategoryBrands] = useState<string[]>([])
  const [itemCategories, setItemCategories] = useState<string[]>([])
  const [itemCategoryDropdownOpen, setItemCategoryDropdownOpen] = useState(false)

  // Sage Accounts
  const [salesAccount, setSalesAccount] = useState<string[]>([])
  const [purchaseAccount, setPurchaseAccount] = useState<string[]>([])
  const [salesAccountOptions, setSalesAccountOptions] = useState<string[]>([])
  const [purchaseAccountOptions, setPurchaseAccountOptions] = useState<string[]>([])
  const [salesAccountDropdownOpen, setSalesAccountDropdownOpen] = useState(false)
  const [purchaseAccountDropdownOpen, setPurchaseAccountDropdownOpen] = useState(false)
  const [newSalesAccountInput, setNewSalesAccountInput] = useState('')
  const [newPurchaseAccountInput, setNewPurchaseAccountInput] = useState('')
  const [brandAccountMap, setBrandAccountMap] = useState<Record<string, { salesAccount: string[]; purchaseAccount: string[] }>>({})
  const [accountsAutoFilled, setAccountsAutoFilled] = useState(false)
  const [accountsOverride, setAccountsOverride] = useState(false)

  // Dropdown open states for Product Organization
  const [brandDropdownOpen, setBrandDropdownOpen] = useState(false)
  const [carTypeDropdownOpen, setCarTypeDropdownOpen] = useState(false)
  const [scaleDropdownOpen, setScaleDropdownOpen] = useState(false)

  // Inline add inputs
  const [newBrandInput, setNewBrandInput] = useState('')
  const [newCategoryInput, setNewCategoryInput] = useState('')
  const [newCarTypeInput, setNewCarTypeInput] = useState('')
  const [newScaleInput, setNewScaleInput] = useState('')

  // Autosave
  const [autosaveStatus, setAutosaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle')
  const isLoaded = useRef(false)
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Stock and visibility are owned by Inventory, the Worksheet and invoicing — not by this
  // form. A tab opened before a Worksheet import still holds the pre-import figures, and
  // because autosave fires on ANY field change it stamped them back over real stock
  // movements. The API COALESCEs nulls, so quantity and status are now sent ONLY when this
  // form actually changed them. These hold what was loaded.
  const loadedQuantity = useRef<string | null>(null)
  const loadedStatus = useRef<string | null>(null)
  // Guards against two saves uploading the same pending image at once
  const uploadingRef = useRef(false)

  // Dropdown refs for click-outside
  const brandRef = useRef<HTMLDivElement>(null)

  const carTypeRef = useRef<HTMLDivElement>(null)
  const scaleRef = useRef<HTMLDivElement>(null)
  const carBrandRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const itemCategoryRef = useRef<HTMLDivElement>(null)
  const salesAccountRef = useRef<HTMLDivElement>(null)
  const purchaseAccountRef = useRef<HTMLDivElement>(null)
  const { menuRef: brandMenu, menuStyle: brandMenuStyle } = useAnchoredMenu<HTMLDivElement, HTMLDivElement>(brandDropdownOpen, { anchor: brandRef, maxHeight: 224 })
  const { menuRef: itemCategoryMenu, menuStyle: itemCategoryMenuStyle } = useAnchoredMenu<HTMLDivElement, HTMLDivElement>(itemCategoryDropdownOpen, { anchor: itemCategoryRef, maxHeight: 224 })
  const { menuRef: salesAccountMenu, menuStyle: salesAccountMenuStyle } = useAnchoredMenu<HTMLDivElement, HTMLDivElement>(salesAccountDropdownOpen, { anchor: salesAccountRef, maxHeight: 224 })
  const { menuRef: purchaseAccountMenu, menuStyle: purchaseAccountMenuStyle } = useAnchoredMenu<HTMLDivElement, HTMLDivElement>(purchaseAccountDropdownOpen, { anchor: purchaseAccountRef, maxHeight: 224 })
  const carClassRef = useRef<HTMLDivElement>(null)
  const revoPartRef = useRef<HTMLDivElement>(null)
  const sidewaysBrandRef = useRef<HTMLDivElement>(null)
  const sidewaysPartRef = useRef<HTMLDivElement>(null)
  const sidewaysCarTypeRef = useRef<HTMLDivElement>(null)
  const sidewaysCarClassRef = useRef<HTMLDivElement>(null)

  // Load categories list
  useEffect(() => {
    fetch('/api/admin/categories').then(r => r.json()).then(d => setAllCategories(Array.isArray(d) ? d : [])).catch(() => {})
    fetch('/api/admin/supplier-contacts').then(r => r.json()).then(d => setSupplierOptions(Array.isArray(d) ? d.map((s: any) => ({ id: s.id, name: s.name, preferredCurrency: s.preferredCurrency })) : [])).catch(() => {})
  }, [])

  // Fetch wholesale price from inventory pricelist when supplier + SKU are set
  useEffect(() => {
    if (!supplier || !sku) { setWholesaleInfo(null); return }
    const found = supplierOptions.find(s => s.name === supplier)
    if (!found) { setWholesaleInfo(null); return }
    fetch(`/api/admin/inventory-pricelists?supplierId=${found.id}`)
      .then(r => r.json())
      .then((entries: any[]) => {
        const entry = Array.isArray(entries) ? entries.find((e: any) => (e.sku || '').toLowerCase() === sku.toLowerCase()) : null
        // The entry's own currency wins; the supplier's is only a fallback for
        // rows saved before the field existed. Never default to ZAR — that is
        // what made a €33.90 wholesale read as R33.90 and wrecked the costing.
        setWholesaleInfo(
          entry
            ? {
                price: Number(entry.wholesalePrice),
                currency: (entry.currency || found.preferredCurrency || '').toUpperCase(),
              }
            : null
        )
      })
      .catch(() => setWholesaleInfo(null))
  }, [supplier, sku, supplierOptions])

  // Save options to persistent store
  const saveOptions = async (key: string, list: string[]) => {
    try {
      await fetch('/api/admin/product-options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [key]: list }),
      })
    } catch { /* non-critical */ }
  }

  // Load persistent dropdown options + pages
  useEffect(() => {
    fetch('/api/admin/product-options')
      .then(r => r.json())
      .then(opts => {
        if (opts.brands?.length) setBrands(opts.brands)
        if (opts.scales?.length) setScales(opts.scales)
        if (opts.categories?.length) setProductTypes(opts.categories)
        if (opts.carTypes?.length) setCarTypeOptions(opts.carTypes)
        if (opts.salesAccounts?.length) setSalesAccountOptions(opts.salesAccounts)
        if (opts.purchaseAccounts?.length) setPurchaseAccountOptions(opts.purchaseAccounts)
        if (opts.carClasses?.length) setCarClassOptions(opts.carClasses)
        if (opts.revoParts?.length) setRevoPartOptions(opts.revoParts)
        if (opts.sidewaysParts?.length) setSidewaysPartOptions(opts.sidewaysParts)
        if (opts.customOrgCards?.length) setCustomOrgCards(opts.customOrgCards)
        if (opts.customOrgBrands) setCustomOrgBrands(opts.customOrgBrands)
        if (opts.brandAccountMap) setBrandAccountMap(opts.brandAccountMap)
      })
      .catch(() => {})
    fetch('/api/admin/pages')
      .then(res => res.json())
      .then(pages => {
        if (Array.isArray(pages)) {
          setAvailablePages(pages.map((p: any) => ({ id: p.id, title: p.title })))
        }
      })
      .catch(() => {})
  }, [])

  // Load product data
  useEffect(() => {
    loadProduct()
  }, [id])

  const loadProduct = async () => {
    try {
      // no-store: the list is served with a 60s browser cache. Reopening a product within
      // that window loaded the copy from before the last save — old images and all — and
      // the next autosave wrote them back over the new ones.
      const res = await fetch('/api/admin/products', { cache: 'no-store' })
      if (res.ok) {
        const products: Product[] = await res.json()
        const found = products.find((p) => p.id === id)
        if (found) {
          setProduct(found)
          setTitle(found.title || '')
          setDescription(found.description || '')
          setPrice(found.price?.toString() || '')
          setCompareAtPrice(found.compareAtPrice?.toString() || '')
          setPreOrderPrice((found as any).preOrderPrice?.toString() || '')
          {
            const w = found as any
            setWorksheetEst(
              w.worksheetEstRetail != null
                ? {
                    value: Number(w.worksheetEstRetail) || 0,
                    exRate: Number(w.worksheetExRate) || 0,
                    currency: (w.worksheetCurrency || '').toUpperCase(),
                    pricedAt: w.worksheetPricedAt || null,
                  }
                : null
            )
          }
          // Derived server-side so this page cannot disagree with the storefront.
          const f = found as any
          setLiveEstimate(
            f.preOrderPriceSource
              ? {
                  estimateZAR: Number(f.preOrderPriceLive) || 0,
                  source: f.preOrderPriceSource,
                  floating: !!f.preOrderPriceFloating,
                  wholesalePrice: Number(f.wholesalePrice) || 0,
                  currency: (f.wholesaleCurrency || '').toUpperCase(),
                  exRate: Number(f.wholesaleExRate) || 0,
                  accountId: f.costingAccount || 'JDM',
                }
              : null
          )
          setDiscountPct((found as any).discountPct?.toString() || '')
          setCostPerItem(found.costPerItem?.toString() || '')
          setAuctionReservePrice((found as any).auctionReservePrice?.toString() || '')
          setSku(found.sku || '')
          if (found.sku) {
            fetch('/api/admin/sku-entity-map')
              .then(r => r.ok ? r.json() : {})
              .then((map: Record<string, string>) => setSkuEntityTag(map[found.sku.trim().toUpperCase()] || ''))
              .catch(() => {})
            loadSliderStatus('/api/admin/latest-arrivals', found.sku, setIsLatestArrival, setLatestArrivalId)
            loadSliderStatus('/api/admin/landing-soon', found.sku, setIsLandingSoon, setLandingSoonId)
            loadSliderStatus('/api/admin/specials', found.sku, setIsSpecial, setSpecialId)
          }
          setBarcode(found.barcode || '')
          setTrackQuantity(found.trackQuantity ?? true)
          setQuantity(found.quantity?.toString() || '0')
          loadedQuantity.current = found.quantity?.toString() || '0'
          setWeight(found.weight?.toString() || '')
          setWeightUnit(found.weightUnit || 'kg')
          setBrand(found.brand || '')
          setProductType(found.productType || '')
          setCategoryBrands(Array.isArray((found as any).categoryBrands) ? (found as any).categoryBrands : [])
          setItemCategories(Array.isArray((found as any).itemCategories) ? (found as any).itemCategories : (found.productType ? [found.productType] : []))
          setCarType(found.carType || '')
          setCarTypes(Array.isArray((found as any).carTypes) ? (found as any).carTypes : (found.carType ? [found.carType] : []))
          setPartType(found.partType || '')
          setScale(found.scale || '')
          setSupplier(found.supplier || '')
          setCollections(found.collections || [])
          setTags(Array.isArray(found.tags) ? found.tags.join(', ') : '')
          setEta(found.eta || '')
          setStatus(found.status || 'draft')
          loadedStatus.current = found.status || 'draft'
          setBoxSize(found.boxSize || '')
          setDimLength(found.dimensions?.length?.toString() || '')
          setDimWidth(found.dimensions?.width?.toString() || '')
          setDimHeight(found.dimensions?.height?.toString() || '')
          setPageIds(Array.isArray((found as any).pageIds) ? (found as any).pageIds : (found.pageId ? [found.pageId] : []))
          setPageUrl((found as any).pageUrl || '')
          setCategoryIds(Array.isArray((found as any).categoryIds) ? (found as any).categoryIds : [])
          const loadedBrands: string[] = Array.isArray((found as any).carBrands) ? (found as any).carBrands : []
          setCarBrands(loadedBrands)
          const extraCarBrands = loadedBrands.filter(b => !BASE_CAR_BRANDS.includes(b))
          if (extraCarBrands.length) setCarBrandOptions(prev => [...prev, ...extraCarBrands.filter(x => !prev.includes(x))])
          const loadedSidewaysBrands: string[] = Array.isArray((found as any).sidewaysBrands) ? (found as any).sidewaysBrands : []
          setSidewaysBrands(loadedSidewaysBrands)
          const extraSidewaysBrands = loadedSidewaysBrands.filter(b => !BASE_CAR_BRANDS.includes(b))
          if (extraSidewaysBrands.length) setSidewaysBrandOptions(prev => [...prev, ...extraSidewaysBrands.filter(x => !prev.includes(x))])
          setSelectedSidewaysParts(Array.isArray((found as any).sidewaysParts) ? (found as any).sidewaysParts : [])
          setSidewaysCarTypes(Array.isArray((found as any).sidewaysCarTypes) ? (found as any).sidewaysCarTypes : ((found as any).sidewaysCarType ? [(found as any).sidewaysCarType] : []))
          setSelectedSidewaysCarClasses(Array.isArray((found as any).sidewaysCarClasses) ? (found as any).sidewaysCarClasses : [])
          setCustomOrgData((found as any).customOrgs && typeof (found as any).customOrgs === 'object' ? (found as any).customOrgs : {})
          setIsPreOrder((found as any).isPreOrder || false)
          setUnits(Array.isArray((found as any).units) ? (found as any).units : [])
          setSelectedCarClasses(Array.isArray((found as any).carClasses) ? (found as any).carClasses : ((found as any).carClass ? [(found as any).carClass] : []))
          setSelectedRevoParts(Array.isArray((found as any).revoParts) ? (found as any).revoParts : [])
          setSeoTitle(found.seo?.metaTitle || '')
          setSeoDescription(found.seo?.metaDescription || '')
          setSeoKeywords(found.seo?.metaKeywords || '')
          setSeoImage(found.seo?.ogImage || '')
          setSalesAccount(Array.isArray((found as any).salesAccount) ? (found as any).salesAccount : [])
          setPurchaseAccount(Array.isArray((found as any).purchaseAccount) ? (found as any).purchaseAccount : [])

          // Load images
          const images: { name: string; url: string; type: string }[] = []
          if (found.images && found.images.length > 0) {
            found.images.forEach((url, i) => {
              images.push({ name: `image-${i + 1}`, url, type: 'image/jpeg' })
            })
          } else if (found.imageUrl) {
            images.push({ name: 'product-image', url: found.imageUrl, type: 'image/jpeg' })
          }
          setMediaFiles(images)

          // Add brand/scale to lists if not already there
          if (found.brand && !brands.some(b => b.toLowerCase() === found.brand.toLowerCase())) {
            setBrands(prev => [...prev, found.brand])
          }
          if (found.scale && !scales.includes(found.scale)) {
            setScales(prev => [...prev, found.scale])
          }
        }
      }
    } catch (err) {
      console.error('Error loading product:', err)
      // Focus SKU field if ?focus=sku
      if (new URLSearchParams(window.location.search).get('focus') === 'sku') {
        setInventoryCollapsed(false)
        setTimeout(() => {
          skuRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
          skuRef.current?.focus()
          skuRef.current?.select()
          setSkuHighlighted(true)
          setTimeout(() => setSkuHighlighted(false), 3000)
        }, 150)
      }
    } finally {
      // isLoaded is set by the effect after the autosave effect, once these values render.
      setLoading(false)
    }
  }

  // Add new item functions — update local state and persist to DB
  const handleAddScale = (val: string) => {
    const v = val.trim()
    if (v && !scales.includes(v)) {
      const next = [...scales, v]
      setScales(next)
      saveOptions('scales', next)
    }
    if (v) setScale(v)
    setNewScaleInput('')
    setScaleDropdownOpen(false)
  }
  const handleAddProductType = (val: string) => {
    const v = val.trim()
    if (v && !productTypes.includes(v)) {
      const next = [...productTypes, v]
      setProductTypes(next)
      saveOptions('categories', next)
    }
    if (v) setProductType(v.toLowerCase().replace(/ /g, '-'))
    setNewCategoryInput('')
  }
  const handleAddCarType = (val: string) => {
    const v = val.trim()
    if (!v) return
    if (!carTypeOptions.includes(v)) {
      const next = [...carTypeOptions, v]
      setCarTypeOptions(next)
      saveOptions('carTypes', next)
    }
    if (!carTypes.includes(v)) setCarTypes(prev => [...prev, v])
    setNewCarTypeInput('')
  }

  // ── Unit autosave handlers ─────────────────────────────────────────────────
  const handleAddUnit = async () => {
    const val = newUnitInput.trim()
    if (!val || units.includes(val)) return
    const next = [...units, val]
    setUnits(next)
    setNewUnitInput('')
    try {
      await fetch(`/api/admin/products/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ units: next }),
      })
      setUnitSaved(true)
      setTimeout(() => setUnitSaved(false), 2000)
    } catch { /* non-critical */ }
  }

  const handleDeleteUnit = async (unit: string) => {
    if (!confirm(`Are you fucking sure you want to delete "${unit}"?`)) return
    const next = units.filter((u) => u !== unit)
    setUnits(next)
    try {
      await fetch(`/api/admin/products/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ units: next }),
      })
    } catch { /* non-critical */ }
  }

  // ── Homepage slider toggles (Latest Arrivals / Landing Soon / Specials) ──────
  // Each toggle saves immediately (not on Save) into its own blob; OFF removes the entry.
  const loadSliderStatus = async (
    endpoint: string,
    productSku: string,
    setOn: (v: boolean) => void,
    setEntryId: (v: string | null) => void,
  ) => {
    try {
      const res = await fetch(endpoint)
      if (!res.ok) return
      const entries: any[] = await res.json()
      const match = Array.isArray(entries) ? entries.find(a => a.sku?.trim().toLowerCase() === productSku.trim().toLowerCase()) : null
      setOn(!!match)
      setEntryId(match?.id || null)
    } catch { /* non-critical */ }
  }

  const toggleSlider = async (
    endpoint: string,
    isOn: boolean,
    entryId: string | null,
    setOn: (v: boolean) => void,
    setEntryId: (v: string | null) => void,
    extra: Record<string, unknown> = {},
  ) => {
    if (!sku) return
    try {
      if (isOn) {
        if (entryId) await fetch(`${endpoint}?id=${encodeURIComponent(entryId)}`, { method: 'DELETE' })
        setOn(false)
        setEntryId(null)
        return
      }
      // mediaFiles can still hold un-uploaded data: URLs, so fall back to the saved
      // product record. The public feeds also resolve this server-side as a backstop.
      const imgUrl = mediaFiles.find(f => !f.url.startsWith('data:'))?.url
        || [product?.imageUrl, ...(product?.images || [])].find(u => u && !u.startsWith('data:'))
        || ''
      // compareAtPrice is deliberately not sent: on R66Slot it is the internal Average
      // Cost, and these entries are served to the public storefront.
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku,
          title,
          imageUrl: imgUrl,
          price: parseFloat(price) || 0,
          quantity: parseInt(quantity) || 0,
          productId: product?.id,
          ...extra,
        }),
      })
      if (res.ok) {
        const saved = await res.json()
        setOn(true)
        setEntryId(saved?.id || null)
      }
    } catch { /* non-critical */ }
  }

  const isChasecar = () => /chasecar/i.test(sku) || /chasecar/i.test(title)

  const handleToggleLatestArrival = () => {
    if (!isLatestArrival && isChasecar()) { alert('This item cannot be sent to Latest Arrivals.'); return }
    return toggleSlider('/api/admin/latest-arrivals', isLatestArrival, latestArrivalId, setIsLatestArrival, setLatestArrivalId)
  }
  const handleToggleLandingSoon = () => {
    if (!isLandingSoon && isChasecar()) { alert('This item cannot be sent to Landing Soon.'); return }
    return toggleSlider('/api/admin/landing-soon', isLandingSoon, landingSoonId, setIsLandingSoon, setLandingSoonId)
  }
  const handleToggleSpecial = () =>
    toggleSlider('/api/admin/specials', isSpecial, specialId, setIsSpecial, setSpecialId, { discountPct: discountPctNum })

  // Autosave — saves current fields without redirecting
  // quantity and status go in a save ONLY when this form changed them — see loadedQuantity.
  // Both handleSave and doAutosave build their body from this one helper so the two stay
  // identical, and both call commitStockBaseline() on success so a saved edit becomes the
  // new baseline rather than being re-sent on every later keystroke.
  const changedStockFields = () => {
    const n = parseInt(quantity)
    const qty = isNaN(n) ? 0 : n
    const out: Record<string, any> = {}
    const base = loadedQuantity.current === null ? null : (parseInt(loadedQuantity.current) || 0)
    if (base === null || qty !== base) out.quantity = qty
    if (loadedStatus.current === null || status !== loadedStatus.current) out.status = status
    return out
  }
  const commitStockBaseline = () => {
    const n = parseInt(quantity)
    loadedQuantity.current = String(isNaN(n) ? 0 : n)
    loadedStatus.current = status
  }

  const doAutosave = async () => {
    if (!title.trim()) return
    setAutosaveStatus('saving')
    const cleanFloat = (v: string) => { const n = parseFloat(v); return isNaN(n) ? 0 : n }
    try {
      // Upload pasted images first — the API COALESCEs, so sending the filtered
      // list before they upload would wipe images off the record instead.
      const imageUrls = savedImageUrls(await uploadPendingImages())
      const res = await fetch(`/api/admin/products/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(), description,
          price: cleanFloat(price),
          compareAtPrice: compareAtPrice ? cleanFloat(compareAtPrice) : null,
          costPerItem: costPerItem ? cleanFloat(costPerItem) : null,
          preOrderPrice: preOrderPrice ? cleanFloat(preOrderPrice) : null,
          auctionReservePrice: auctionReservePrice ? cleanFloat(auctionReservePrice) : null,
          // Always a number — the PUT route COALESCEs, so null would keep the old discount.
          discountPct: discountPctNum,
          sku, barcode, trackQuantity, ...changedStockFields(),
          weight: weight ? cleanFloat(weight) : null, weightUnit,
          brand: categoryBrands[0] || brand, productType: itemCategories[0] || productType, categoryBrands, itemCategories,
          carBrands, sidewaysBrands, isPreOrder, units, salesAccount, purchaseAccount,
          carClass: selectedCarClasses[0] || '', revoParts: selectedRevoParts, sidewaysParts: selectedSidewaysParts,
          sidewaysCarClasses: selectedSidewaysCarClasses, customOrgs: customOrgData,
          carType: carTypes[0] || carType, carTypes, sidewaysCarTypes, partType, scale, supplier, collections,
          tags: tags.split(',').map((t: string) => t.trim()).filter(Boolean),
          boxSize,
          dimensions: {
            length: dimLength ? cleanFloat(dimLength) : null,
            width: dimWidth ? cleanFloat(dimWidth) : null,
            height: dimHeight ? cleanFloat(dimHeight) : null,
          },
          eta,
          images: imageUrls,
          imageUrl: imageUrls[0] || '',
          pageIds, pageId: pageIds[0] || '', pageUrl,
          seo: { metaTitle: seoTitle, metaDescription: seoDescription, metaKeywords: seoKeywords, ogImage: seoImage },
        }),
      })
      // A rejected save (expired login, server error) used to show "Saved ✓" anyway.
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        setSaveError(`Autosave failed: ${err.error || `server error (${res.status})`}`)
        setAutosaveStatus('idle')
        return
      }
      commitStockBaseline()
      setAutosaveStatus('saved')
      setTimeout(() => setAutosaveStatus('idle'), 2000)
    } catch {
      setAutosaveStatus('idle')
    }
  }

  // Auto-deselect Pre Order when stock comes in
  useEffect(() => {
    if (!isLoaded.current) return
    if (isPreOrder && parseInt(quantity || '0') > 0) {
      setIsPreOrder(false)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quantity])

  // Auto-fill Sage accounts when Category Brand changes
  useEffect(() => {
    if (!isLoaded.current || accountsOverride) return
    const brand = categoryBrands[0]
    if (!brand) return
    const entry = brandAccountMap[brand]
    if (!entry) { setAccountsAutoFilled(false); return }
    if (entry.salesAccount?.length) setSalesAccount(entry.salesAccount)
    if (entry.purchaseAccount?.length) setPurchaseAccount(entry.purchaseAccount)
    setAccountsAutoFilled(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryBrands, brandAccountMap])

  // Autosave effect — debounced 1500ms after any field change (skips during initial load)
  useEffect(() => {
    if (!isLoaded.current) return
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current)
    autosaveTimer.current = setTimeout(doAutosave, 1500)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, description, price, compareAtPrice, costPerItem, preOrderPrice, discountPct, sku, barcode, trackQuantity,
      quantity, weight, weightUnit, brand, productType, categoryBrands, itemCategories,
      carBrands, sidewaysBrands, isPreOrder, units, carTypes, sidewaysCarTypes, partType, scale, supplier, collections,
      selectedCarClasses, selectedRevoParts, selectedSidewaysParts, selectedSidewaysCarClasses,
      customOrgData,
      tags, status, boxSize, dimLength, dimWidth, dimHeight, eta, pageIds, pageUrl,
      seoTitle, seoDescription, seoKeywords, seoImage, salesAccount, purchaseAccount, mediaFiles])

  // The form counts as loaded only once the loaded values have rendered — this effect sits
  // below the autosave effect so, on that render, autosave still sees "not loaded". Set
  // inside loadProduct, it landed a render early: the product's own values read as an edit
  // and every open saved them straight back 1.5s later.
  useEffect(() => {
    if (!loading) isLoaded.current = true
  }, [loading])

  // Click-outside — close all custom dropdowns (registered once; no state deps needed)
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = e.target as Node
      if (brandRef.current && !brandRef.current.contains(t)) setBrandDropdownOpen(false)

      if (carTypeRef.current && !carTypeRef.current.contains(t)) setCarTypeDropdownOpen(false)
      if (scaleRef.current && !scaleRef.current.contains(t)) setScaleDropdownOpen(false)
      if (carBrandRef.current && !carBrandRef.current.contains(t)) setCarBrandDropdownOpen(false)
      if (pageRef.current && !pageRef.current.contains(t)) setPageDropdownOpen(false)
      if (itemCategoryRef.current && !itemCategoryRef.current.contains(t)) setItemCategoryDropdownOpen(false)
      if (salesAccountRef.current && !salesAccountRef.current.contains(t)) setSalesAccountDropdownOpen(false)
      if (purchaseAccountRef.current && !purchaseAccountRef.current.contains(t)) setPurchaseAccountDropdownOpen(false)
      if (carClassRef.current && !carClassRef.current.contains(t)) setCarClassDropdownOpen(false)
      if (revoPartRef.current && !revoPartRef.current.contains(t)) setRevoPartDropdownOpen(false)
      if (sidewaysBrandRef.current && !sidewaysBrandRef.current.contains(t)) setSidewaysBrandDropdownOpen(false)
      if (sidewaysPartRef.current && !sidewaysPartRef.current.contains(t)) setSidewaysPartDropdownOpen(false)
      if (sidewaysCarTypeRef.current && !sidewaysCarTypeRef.current.contains(t)) setSidewaysCarTypeDropdownOpen(false)
      if (sidewaysCarClassRef.current && !sidewaysCarClassRef.current.contains(t)) setSidewaysCarClassDropdownOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  // Paste-to-upload: Ctrl+V anywhere on the page adds clipboard images to mediaFiles
  useEffect(() => {
    const handler = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items
      if (!items) return
      Array.from(items).forEach((item) => {
        if (!item.type.startsWith('image/')) return
        const file = item.getAsFile()
        if (!file) return
        const reader = new FileReader()
        reader.onloadend = () => {
          setMediaFiles(prev => [...prev, {
            name: `pasted-${Date.now()}.png`,
            url: reader.result as string,
            type: file.type,
          }])
        }
        reader.readAsDataURL(file)
      })
    }
    document.addEventListener('paste', handler)
    return () => document.removeEventListener('paste', handler)
  }, [])

  // Upload base64 images to the server and return the media files with real URLs.
  // A failed upload keeps its data: URL so the next save retries instead of dropping it.
  const uploadPendingImages = async (): Promise<{ name: string; url: string; type: string }[]> => {
    const current = mediaFiles
    if (!current.some(f => f.url.startsWith('data:'))) return current
    if (uploadingRef.current) return current
    uploadingRef.current = true
    try {
      const resolved: { name: string; url: string; type: string }[] = []
      const uploaded = new Map<string, string>()   // data: URL → saved URL
      const failed: string[] = []
      for (const file of current) {
        if (!file.url.startsWith('data:')) {
          resolved.push(file)
          continue
        }
        try {
          const res = await fetch(file.url)
          const blob = await res.blob()
          const formData = new FormData()
          formData.append('file', blob, file.name || 'image.jpg')
          const uploadRes = await fetch('/api/admin/media/upload', { method: 'POST', body: formData })
          if (uploadRes.ok) {
            const data = await uploadRes.json()
            uploaded.set(file.url, data.url)
            resolved.push({ ...file, url: data.url })
          } else {
            // The route says why (file type, size, R2 config, login) — say it on the page.
            // Left silent, the thumbnail stayed while every save quietly left it out.
            const err = await uploadRes.json().catch(() => ({}))
            failed.push(`${file.name}: ${err.error || `upload failed (${uploadRes.status})`}`)
            resolved.push(file)
          }
        } catch (err) {
          console.error('Image upload failed:', err)
          failed.push(`${file.name}: upload failed — check your connection`)
          resolved.push(file)
        }
      }
      // Merge into the list as it stands now, not the copy taken when the upload began —
      // writing that copy back undid any image removed, reordered or added meanwhile.
      if (uploaded.size) setMediaFiles(prev => prev.map(f => (uploaded.has(f.url) ? { ...f, url: uploaded.get(f.url)! } : f)))
      if (failed.length) setSaveError(`Image not saved — ${failed.join('; ')}`)
      return resolved
    } finally {
      uploadingRef.current = false
    }
  }

  // Saved image URLs only — never persist a data: URL to the product record
  const savedImageUrls = (files: { url: string }[]) =>
    files.map(f => f.url).filter(u => !u.startsWith('data:'))

  const handleSave = async (shouldRedirect = true) => {
    setSaving(true)
    setSaveError('')

    if (!title.trim()) {
      setSaveError('Product title is required')
      setSaving(false)
      return
    }

    const cleanFloat = (v: string) => { const n = parseFloat(v); return isNaN(n) ? 0 : n }

    try {
      setUploadingImages(true)
      const imageUrls = savedImageUrls(await uploadPendingImages())
      setUploadingImages(false)

      const productData = {
        title: title.trim(),
        description,
        price: cleanFloat(price),
        compareAtPrice: compareAtPrice ? cleanFloat(compareAtPrice) : null,
        costPerItem: costPerItem ? cleanFloat(costPerItem) : null,
        discountPct: discountPctNum,
        sku,
        barcode,
        trackQuantity,
        ...changedStockFields(),
        weight: weight ? cleanFloat(weight) : null,
        weightUnit,
        brand: categoryBrands[0] || brand,
        productType: itemCategories[0] || productType,
        categoryBrands,
        itemCategories,
        carBrands,
        sidewaysBrands,
        carClass: selectedCarClasses[0] || '',
        revoParts: selectedRevoParts,
        sidewaysParts: selectedSidewaysParts,
        isPreOrder,
        units,
        carType: carTypes[0] || carType,
        carTypes,
        sidewaysCarTypes,
        partType,
        scale,
        supplier,
        collections,
        tags: tags.split(',').map(t => t.trim()).filter(Boolean),
        boxSize,
        dimensions: {
          length: dimLength ? cleanFloat(dimLength) : null,
          width: dimWidth ? cleanFloat(dimWidth) : null,
          height: dimHeight ? cleanFloat(dimHeight) : null,
        },
        eta,
        salesAccount,
        purchaseAccount,
        images: imageUrls,
        imageUrl: imageUrls.length > 0 ? imageUrls[0] : '',
        pageIds,
        pageId: pageIds[0] || '',
        pageUrl,
        categoryIds,
        seo: {
          metaTitle: seoTitle,
          metaDescription: seoDescription,
          metaKeywords: seoKeywords,
        },
      }

      const res = await fetch(`/api/admin/products/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(productData),
      })

      if (res.ok) {
        commitStockBaseline()
        // Sync categories — add/remove product from each category's productIds
        fetch('/api/admin/categories/sync-product', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productId: id, categoryIds }),
        }).catch(() => {})
        if (shouldRedirect) {
          router.push('/admin/products')
        } else {
          setSaving(false)
          setSaveInPlaceSuccess(true)
          setTimeout(() => setSaveInPlaceSuccess(false), 2500)
        }
      } else {
        let errMsg = `Server error (${res.status})`
        try {
          const errData = await res.json()
          if (errData.error) errMsg = errData.error
        } catch {}
        setSaveError(errMsg)
        setSaving(false)
      }
    } catch (error) {
      console.error('Error saving product:', error)
      setSaveError('Network error - check your connection')
      setUploadingImages(false)
      setSaving(false)
    }
  }

  const handleSendToTaskList = async () => {
    setSendingTask(true)
    try {
      const res = await fetch('/api/admin/task-list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku,
          productId: id,
          productTitle: title,
          brand,
          imageUrl: mediaFiles.find((f) => !f.url.startsWith('data:'))?.url || '',
        }),
      })
      if (res.ok) {
        setTaskListSent(true)
        setTimeout(() => setTaskListSent(false), 3000)
      }
    } finally {
      setSendingTask(false)
    }
  }

  const handleExportToWhatsApp = () => {
    const header = isPreOrder
      ? `🎯 *PRE-ORDER – ${title || 'Product'}*`
      : `🛒 *${title || 'Product'}*`

    const parts: string[] = [header, '']
    if (brand) parts.push(`*Brand:* ${brand}`)
    if (carBrands.length > 0) parts.push(`*Car Brand:* ${carBrands.join(', ')}`)
    if (carTypes.length) parts.push(`*Car Type:* ${carTypes.join(', ')}`)
    if (scale) parts.push(`*Scale:* ${scale}`)
    if (productType) parts.push(`*Type:* ${productType}`)
    if (partType) parts.push(`*Part Type:* ${partType}`)
    if (sku) parts.push(`*SKU:* ${sku}`)
    if (price) parts.push(`*Price:* R${parseFloat(price).toFixed(2)}`)
    if (compareAtPrice) parts.push(`*Was:* R${parseFloat(compareAtPrice).toFixed(2)}`)
    if (eta) parts.push(`*ETA:* ${eta}`)
    if (quantity && quantity !== '0') parts.push(`*Stock:* ${quantity} units`)
    if (description) { parts.push(''); parts.push(description) }
    if (isPreOrder) {
      parts.push('', `📋 *Book Now:* https://r66slot.co.za/pre-orders`)
    } else if (pageUrl) {
      parts.push('', `🔗 ${pageUrl}`)
    }

    const message = parts.join('\n')
    window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, '_blank')
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-gray-900"></div>
      </div>
    )
  }

  if (!product) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen">
        <p className="text-lg text-gray-600 mb-4">Product not found</p>
        <Link href="/admin/products" className="text-blue-600 hover:underline">Back to Products</Link>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <div className="bg-white border-b border-gray-200 sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center gap-4">
              <Link href="/admin/products" className="text-gray-600 hover:text-gray-900">
                ← Products
              </Link>
              <h1 className="text-xl font-semibold text-gray-900">Edit product</h1>
            </div>
            <div className="flex items-center gap-3">
              <button
                onClick={handleSendToTaskList}
                disabled={sendingTask}
                type="button"
                className={`px-3 py-2 text-sm font-medium rounded-lg flex items-center gap-1.5 transition-colors ${
                  taskListSent
                    ? 'bg-green-100 text-green-700 border border-green-300'
                    : 'bg-amber-50 text-amber-700 border border-amber-300 hover:bg-amber-100'
                }`}
              >
                {taskListSent ? '✓ On Task List' : sendingTask ? '…' : '📋 Task List'}
              </button>
              <button
                onClick={handleExportToWhatsApp}
                className="px-4 py-2 text-sm font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 flex items-center gap-2"
                type="button"
              >
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/>
                </svg>
                Export to WhatsApp
              </button>
              <button
                onClick={() => window.open(`/products/${id}`, '_blank')}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
              >
                View Live
              </button>
              <button
                onClick={() => router.push('/admin/products')}
                className="px-4 py-2 text-sm font-medium text-gray-700 hover:text-gray-900"
                disabled={saving}
              >
                Discard
              </button>
              {autosaveStatus === 'saving' && <span className="text-xs text-gray-400">Saving...</span>}
              {autosaveStatus === 'saved' && <span className="text-xs text-green-600 font-medium">Saved ✓</span>}
              <button
                onClick={() => handleSave(false)}
                className="px-4 py-2 text-sm font-medium text-yellow-300 bg-green-600 rounded-lg hover:bg-green-700 disabled:opacity-50"
                disabled={saving}
              >
                {saveInPlaceSuccess ? 'Saved ✓' : saving ? 'Saving...' : 'Save'}
              </button>
              <button
                onClick={() => handleSave(true)}
                className="px-4 py-2 text-sm font-medium text-white bg-gray-900 rounded-lg hover:bg-gray-800 disabled:opacity-50"
                disabled={saving}
              >
                {uploadingImages ? 'Uploading...' : saving ? 'Saving...' : 'Save & Exit'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Error Banner */}
      {saveError && (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4">
          <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-center gap-3">
            <span className="text-red-600 font-medium text-sm">Error: {saveError}</span>
            <button onClick={() => setSaveError('')} className="ml-auto text-red-400 hover:text-red-600 text-lg">&times;</button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column */}
          <div className="lg:col-span-2 space-y-6">
            {/* Title & Description */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
              <button type="button" onClick={() => setTitleCollapsed(!titleCollapsed)} className="w-full flex items-center justify-between mb-4 text-left group">
                <h3 className="text-sm font-medium text-gray-700 group-hover:text-gray-900">Title &amp; Description</h3>
                <svg className={`w-4 h-4 text-gray-400 transition-transform ${titleCollapsed ? '-rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
              </button>
              {!titleCollapsed && <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Title</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Short sleeve t-shirt"
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Description</label>
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={6}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                    placeholder="Product description..."
                  />
                </div>
              </div>}
            </div>

            {/* Media */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
              <button type="button" onClick={() => setMediaCollapsed(!mediaCollapsed)} className="w-full flex items-center justify-between mb-4 text-left group">
                <h3 className="text-sm font-medium text-gray-700 group-hover:text-gray-900">Media</h3>
                <svg className={`w-4 h-4 text-gray-400 transition-transform ${mediaCollapsed ? '-rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
              </button>
              {!mediaCollapsed && <>{mediaFiles.length > 0 && (
                <div className="grid grid-cols-3 gap-3 mb-4">
                  {mediaFiles.map((file, index) => (
                    <div
                      key={index}
                      draggable
                      onDragStart={() => { draggedIdx.current = index }}
                      onDragOver={(e) => { e.preventDefault(); setDragOverIdx(index) }}
                      onDragLeave={() => setDragOverIdx(null)}
                      onDrop={(e) => {
                        e.preventDefault()
                        setDragOverIdx(null)
                        const from = draggedIdx.current
                        if (from !== null && from !== index) {
                          setMediaFiles(prev => {
                            const next = [...prev]
                            const [item] = next.splice(from, 1)
                            next.splice(index, 0, item)
                            return next
                          })
                        }
                        draggedIdx.current = null
                      }}
                      className={`relative group cursor-grab active:cursor-grabbing rounded-lg ${dragOverIdx === index ? 'ring-2 ring-blue-400' : ''}`}
                    >
                      {file.type.startsWith('image/') || file.url.match(/\.(jpg|jpeg|png|gif|webp)$/i) ? (
                        <img src={file.url} alt={file.name} className="w-full h-32 object-contain rounded-lg border border-gray-200 bg-gray-50" />
                      ) : (
                        <div className="w-full h-32 flex items-center justify-center rounded-lg border border-gray-200 bg-gray-50">
                          <div className="text-center">
                            <svg className="mx-auto h-8 w-8 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                            </svg>
                            <p className="text-xs text-gray-500 mt-1 truncate px-2">{file.name}</p>
                          </div>
                        </div>
                      )}
                      {/* MAIN badge */}
                      {index === 0 ? (
                        <span className="absolute bottom-1 left-1 bg-green-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded pointer-events-none">
                          MAIN
                        </span>
                      ) : (
                        <button
                          onClick={() => setMediaFiles(prev => {
                            const next = [...prev]
                            const [item] = next.splice(index, 1)
                            next.unshift(item)
                            return next
                          })}
                          className="absolute bottom-1 left-1 bg-blue-600 text-white text-[10px] font-semibold px-1.5 py-0.5 rounded opacity-0 group-hover:opacity-100 transition-opacity"
                        >
                          Set Main
                        </button>
                      )}
                      {/* Remove */}
                      <button
                        onClick={() => setMediaFiles(prev => prev.filter((_, i) => i !== index))}
                        className="absolute top-1 right-1 bg-red-500 text-white rounded-full w-6 h-6 flex items-center justify-center text-xs opacity-0 group-hover:opacity-100 transition-opacity"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <label className="border-2 border-dashed border-gray-300 rounded-lg p-8 text-center cursor-pointer block hover:border-gray-400 transition-colors">
                <div className="space-y-2">
                  <svg className="mx-auto h-12 w-12 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  <div className="text-sm text-gray-600">
                    <span className="text-blue-600 hover:text-blue-700 font-medium">Add file</span>
                    {' '}or drop files to upload
                  </div>
                  <p className="text-xs text-gray-400">Images, PDFs, documents &middot; or <kbd className="px-1 py-0.5 bg-gray-100 border border-gray-300 rounded text-[10px] font-mono">Ctrl+V</kbd> to paste</p>
                </div>
                <input
                  type="file"
                  multiple
                  accept="image/*,.pdf,.doc,.docx"
                  onChange={(e) => {
                    const files = e.target.files
                    if (!files) return
                    Array.from(files).forEach(file => {
                      const reader = new FileReader()
                      reader.onloadend = () => {
                        setMediaFiles(prev => [...prev, {
                          name: file.name,
                          url: reader.result as string,
                          type: file.type,
                        }])
                      }
                      reader.readAsDataURL(file)
                    })
                    e.target.value = ''
                  }}
                  className="hidden"
                />
              </label>
              <button
                type="button"
                onClick={() => setMediaLibraryOpen(true)}
                className="mt-3 w-full px-4 py-2 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50 transition-colors flex items-center justify-center gap-2"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
                </svg>
                Choose from Media Library
              </button>
              <MediaLibraryPicker
                open={mediaLibraryOpen}
                onClose={() => setMediaLibraryOpen(false)}
                onSelect={(url) => {
                  const name = url.split('/').pop() || 'image'
                  setMediaFiles(prev => [...prev, { name, url, type: 'image/jpeg' }])
                }}
              />
              </>}
            </div>

            {/* Pricing */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
              <button type="button" onClick={() => setPricingCollapsed(!pricingCollapsed)} className="w-full flex items-center justify-between mb-4 text-left group">
                <h3 className="text-sm font-medium text-gray-700 group-hover:text-gray-900">Pricing (Rand)</h3>
                <svg className={`w-4 h-4 text-gray-400 transition-transform ${pricingCollapsed ? '-rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
              </button>
              {!pricingCollapsed && <>
              {/* The supplier's wholesale price, in the supplier's own currency —
                  every estimate is costed from it, so it belongs where the costing
                  is read, not only beside the Supplier field. Every other figure on
                  this card is Rand. */}
              {wholesaleInfo && (
                <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                  <span className="text-xs font-medium text-gray-600">
                    Wholesale {wholesaleInfo.currency && `(${wholesaleInfo.currency})`}
                    <span className="ml-1 font-normal text-gray-400">from {supplier || 'supplier'}</span>
                  </span>
                  <span className={`text-sm font-semibold ${wholesaleInfo.currency ? 'text-gray-900' : 'text-amber-700'}`}>
                    {wholesaleInfo.currency
                      ? `${CURRENCY_SYMBOLS[wholesaleInfo.currency] ?? `${wholesaleInfo.currency} `}${wholesaleInfo.price.toFixed(2)}`
                      : `${wholesaleInfo.price.toFixed(2)} — currency not set`}
                  </span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Price</label>
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-gray-500">R</span>
                    <input
                      type="number"
                      step="0.01"
                      value={price}
                      onChange={(e) => setPrice(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-7 pr-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
                    Average Cost <span className="text-xs text-gray-400 font-normal">(internal)</span>
                    {skuEntityTag && (
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${skuEntityTag === 'R66' ? 'bg-blue-100 text-blue-700' : 'bg-purple-100 text-purple-700'}`}>
                        {skuEntityTag === 'R66' ? 'R66 +VAT' : 'JDM'}
                      </span>
                    )}
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-gray-500">R</span>
                    <input
                      type="number"
                      step="0.01"
                      value={compareAtPrice}
                      onChange={(e) => setCompareAtPrice(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-7 pr-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                    />
                  </div>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Cost per item</label>
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-gray-500">R</span>
                    <input
                      type="number"
                      step="0.01"
                      value={costPerItem}
                      onChange={(e) => setCostPerItem(e.target.value)}
                      placeholder="0.00"
                      className={`w-full pl-7 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent ${
                        costLooksForeign ? 'border-amber-400 bg-amber-50' : 'border-gray-300'
                      }`}
                    />
                  </div>
                  {costLooksForeign ? (
                    <p className="mt-2 text-xs text-amber-700">
                      This is the same number as the {wholesaleInfo?.currency} wholesale price, so it
                      is almost certainly {wholesaleInfo?.currency} sitting in a Rand field. It must
                      be the landed Rand cost.
                    </p>
                  ) : (
                    <p className="mt-2 text-xs text-gray-500">Customers won&apos;t see this</p>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-1.5">
                    Auction Reserve
                    <span className="text-xs font-normal text-amber-600 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">🔨 Auction</span>
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-gray-500">R</span>
                    <input
                      type="number"
                      step="0.01"
                      value={auctionReservePrice}
                      onChange={(e) => setAuctionReservePrice(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-7 pr-3 py-2 border border-amber-200 rounded-lg focus:ring-2 focus:ring-amber-400 focus:border-transparent"
                    />
                  </div>
                  <p className="mt-2 text-xs text-gray-500">Auto-fills auction reserve price</p>
                </div>
              </div>
              <div className="mt-4">
                <label className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
                  Estimate Retail for Pre Order Dashboard
                  {liveEstimate?.floating && (
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700">
                      LIVE
                    </span>
                  )}
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-2 text-gray-500">R</span>
                  <input
                    type="number"
                    step="0.01"
                    value={liveEstimate?.floating ? liveEstimate.estimateZAR.toFixed(2) : preOrderPrice}
                    onChange={(e) => setPreOrderPrice(e.target.value)}
                    placeholder="0.00"
                    readOnly={!!liveEstimate?.floating}
                    title={liveEstimate?.floating ? 'Derived from the wholesale price and the live exchange rate' : undefined}
                    className={`w-full pl-7 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent ${
                      liveEstimate?.floating
                        ? 'border-emerald-300 bg-emerald-50 text-gray-900 font-semibold cursor-not-allowed'
                        : 'border-gray-300'
                    }`}
                  />
                </div>
                {/* Rule 63 — this estimate floats with the rate for as long as a
                    wholesale price exists, landed or not: it answers what the NEXT
                    shipment would cost, so an arrival does not settle it. A typed
                    figure would be stale by the next rate change, which is why the
                    field is read-only while it floats. The historical number is not
                    lost — the Worksheet writes it to the field below. */}
                {liveEstimate?.floating ? (
                  <p className="mt-2 text-xs text-emerald-700">
                    Floats with the exchange rate:{' '}
                    {liveEstimate.currency && liveEstimate.wholesalePrice > 0
                      ? `${CURRENCY_SYMBOLS[liveEstimate.currency] ?? `${liveEstimate.currency} `}${liveEstimate.wholesalePrice.toFixed(2)} × ${liveEstimate.exRate.toFixed(4)}`
                      : 'live rate'}{' '}
                    → {liveEstimate.accountId} costing, excl. VAT. Same figure as the
                    Pre-Order Dashboard. Keeps floating after the shipment lands — the
                    settled figure is kept below, from the Worksheet.
                  </p>
                ) : liveEstimate?.source === 'landed' ? (
                  <p className="mt-2 text-xs text-gray-500">
                    Shipment has landed and this SKU has no wholesale price on file, so there
                    is nothing to float against. Add one to its supplier price list.
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-gray-500">
                    Special price for pre-order invoices. Add a wholesale price to this SKU’s
                    supplier price list and it will float with the exchange rate.
                  </p>
                )}
              </div>

              {/* Estimate Retail Price from Worksheet — written only by a Worksheet
                  import and deliberately read-only. Unlike the estimate above it does
                  NOT float: it is a historical fact about one sheet, and it is kept
                  with the exchange rate it was worked out at so the figure can always
                  be explained months later. */}
              <div className="mt-4">
                <label className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
                  Estimate Retail Price from Worksheet
                  {worksheetEst && (
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700">
                      WORKSHEET
                    </span>
                  )}
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-2 text-gray-500">R</span>
                  <input
                    type="text"
                    readOnly
                    value={worksheetEst ? worksheetEst.value.toFixed(2) : ''}
                    placeholder="Set when a Worksheet is imported"
                    title="Written by the Worksheet only — fixed at the exchange rate on that sheet"
                    className={`w-full pl-7 pr-3 py-2 border rounded-lg cursor-not-allowed ${
                      worksheetEst
                        ? 'border-indigo-300 bg-indigo-50 text-gray-900 font-semibold'
                        : 'border-gray-200 bg-gray-50 text-gray-400'
                    }`}
                  />
                </div>
                {worksheetEst ? (
                  <p className="mt-2 text-xs text-indigo-700">
                    Set{worksheetEst.pricedAt ? ` ${new Date(worksheetEst.pricedAt).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}
                    {worksheetEst.exRate > 0
                      ? ` at ${worksheetEst.currency || 'FC'} 1 = R${worksheetEst.exRate.toFixed(4)}`
                      : ''}
                    . Fixed at the rate on that sheet — it does not float.
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-gray-500">
                    Filled in automatically the next time this SKU comes through a Worksheet import.
                  </p>
                )}
              </div>
              {/* Retail Discount — % and the resulting price are two-way bound. Price above stays
                  the full retail figure so the original is never lost. Display-only: shown on the
                  Specials slider; the store, cart, checkout and invoices still charge full price. */}
              <div className="mt-4 grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-1.5">
                    Discount
                    <span className="text-xs font-normal text-rose-600 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded">🏷️ Specials</span>
                  </label>
                  <div className="flex gap-2">
                    <div className="relative w-24 flex-shrink-0">
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        max="100"
                        value={discountPct}
                        onChange={(e) => setDiscountPct(e.target.value)}
                        placeholder="0"
                        className="w-full pl-3 pr-7 py-2 border border-rose-200 rounded-lg focus:ring-2 focus:ring-rose-400 focus:border-transparent text-sm"
                      />
                      <span className="absolute right-2 top-2 text-gray-400 text-sm">%</span>
                    </div>
                    <div className="relative flex-1">
                      <span className="absolute left-3 top-2 text-gray-500">R</span>
                      <input
                        type="number"
                        step="0.01"
                        value={discountedPrice > 0 ? discountedPrice.toFixed(2) : ''}
                        onChange={(e) => {
                          const dp = parseFloat(e.target.value)
                          const p = parseFloat(price)
                          if (!isNaN(dp) && !isNaN(p) && p > 0) {
                            setDiscountPct(Math.max(0, Math.min(100, (1 - dp / p) * 100)).toFixed(1))
                          } else if (e.target.value === '') {
                            setDiscountPct('')
                          }
                        }}
                        placeholder="0.00"
                        className="w-full pl-7 pr-3 py-2 border border-rose-200 rounded-lg focus:ring-2 focus:ring-rose-400 focus:border-transparent"
                      />
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-gray-500">
                    {discountPctNum > 0
                      ? `Retail R ${fmtRand(parseFloat(price) || 0)} less ${discountPctNum}% — sells at R ${fmtRand(discountedPrice)}`
                      : 'Discounts the retail price. Shown on the Specials slider.'}
                  </p>
                </div>
              </div></>}
            </div>

            {/* Inventory */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
              <button type="button" onClick={() => setInventoryCollapsed(!inventoryCollapsed)} className="w-full flex items-center justify-between mb-4 text-left group">
                <h3 className="text-sm font-medium text-gray-700 group-hover:text-gray-900">Inventory</h3>
                <svg className={`w-4 h-4 text-gray-400 transition-transform ${inventoryCollapsed ? '-rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
              </button>
              {!inventoryCollapsed && <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">SKU (Stock Keeping Unit)</label>
                    <input
                      ref={skuRef}
                      type="text"
                      value={sku}
                      onChange={(e) => setSku(e.target.value)}
                      className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:border-transparent transition-all duration-300 ${skuHighlighted ? 'border-blue-500 ring-2 ring-blue-400 bg-blue-50' : 'border-gray-300 focus:ring-gray-900'}`}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Barcode (ISBN, UPC, GTIN, etc.)</label>
                    <input
                      type="text"
                      value={barcode}
                      onChange={(e) => setBarcode(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Supplier</label>
                    <select
                      value={supplier}
                      onChange={(e) => setSupplier(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                    >
                      <option value="">— No supplier —</option>
                      {supplierOptions.map((s) => (
                        <option key={s.id} value={s.name}>{s.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Wholesale Price
                      {wholesaleInfo?.currency && (
                        <span className="ml-1 text-xs font-normal text-gray-400">
                          ({wholesaleInfo.currency})
                        </span>
                      )}
                    </label>
                    <div
                      className={`w-full px-3 py-2 border rounded-lg text-sm ${
                        wholesaleInfo && !wholesaleInfo.currency
                          ? 'border-amber-300 bg-amber-50 text-amber-900 font-semibold'
                          : wholesaleInfo
                            ? 'border-gray-300 bg-gray-50 text-gray-900 font-semibold'
                            : 'border-gray-200 bg-gray-50 text-gray-400 italic'
                      }`}
                    >
                      {wholesaleInfo
                        ? wholesaleInfo.currency
                          ? `${CURRENCY_SYMBOLS[wholesaleInfo.currency] ?? `${wholesaleInfo.currency} `}${wholesaleInfo.price.toFixed(2)}`
                          : `${wholesaleInfo.price.toFixed(2)} — currency not set`
                        : supplier && sku
                          ? 'Not in pricelist'
                          : '— No supplier / SKU —'}
                    </div>
                    {wholesaleInfo && !wholesaleInfo.currency && (
                      <p className="mt-1 text-xs text-amber-700">
                        Set this supplier’s Preferred Currency — every estimate is costed from this
                        price.
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex items-center">
                  <input
                    type="checkbox"
                    id="trackQuantity"
                    checked={trackQuantity}
                    onChange={(e) => setTrackQuantity(e.target.checked)}
                    className="h-4 w-4 text-gray-900 border-gray-300 rounded focus:ring-gray-900"
                  />
                  <label htmlFor="trackQuantity" className="ml-2 text-sm text-gray-700">Track quantity</label>
                </div>
                {trackQuantity && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Quantity</label>
                    <input
                      type="number"
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                    />
                  </div>
                )}
              </div>}
            </div>

            {/* Slot.it matching parts — renders nothing unless the Slot.it parts catalogue covers this SKU */}
            <SlotItMatchingParts sku={sku} brand={brand} mode="admin" />

            {/* Shipping */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
              <button type="button" onClick={() => setShippingCollapsed(!shippingCollapsed)} className="w-full flex items-center justify-between mb-4 text-left group">
                <h3 className="text-sm font-medium text-gray-700 group-hover:text-gray-900">Shipping</h3>
                <svg className={`w-4 h-4 text-gray-400 transition-transform ${shippingCollapsed ? '-rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
              </button>
              {!shippingCollapsed && <><div className="mb-4">
                <label className="block text-sm font-medium text-gray-700 mb-2">Box Size</label>
                <select
                  value={boxSize}
                  onChange={(e) => setBoxSize(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                >
                  <option value="">Select box size...</option>
                  <option value="extra-small">Extra Small</option>
                  <option value="small">Small</option>
                  <option value="medium">Medium</option>
                  <option value="large">Large</option>
                  <option value="extra-large">Extra Large</option>
                </select>
              </div>
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-700 mb-2">Dimensions (cm)</label>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <input
                      type="number"
                      step="0.1"
                      value={dimLength}
                      onChange={(e) => setDimLength(e.target.value)}
                      placeholder="Length"
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                    />
                    <p className="text-xs text-gray-400 mt-1 text-center">Length</p>
                  </div>
                  <div>
                    <input
                      type="number"
                      step="0.1"
                      value={dimWidth}
                      onChange={(e) => setDimWidth(e.target.value)}
                      placeholder="Width"
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                    />
                    <p className="text-xs text-gray-400 mt-1 text-center">Width</p>
                  </div>
                  <div>
                    <input
                      type="number"
                      step="0.1"
                      value={dimHeight}
                      onChange={(e) => setDimHeight(e.target.value)}
                      placeholder="Height"
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                    />
                    <p className="text-xs text-gray-400 mt-1 text-center">Height</p>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-4">
                <div className="flex-1">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Weight</label>
                  <input
                    type="number"
                    step="0.01"
                    value={weight}
                    onChange={(e) => setWeight(e.target.value)}
                    placeholder="0.0"
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                  />
                </div>
                <div className="w-32">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Unit</label>
                  <select
                    value={weightUnit}
                    onChange={(e) => setWeightUnit(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                  >
                    <option value="kg">kg</option>
                    <option value="lb">lbs</option>
                  </select>
                </div>
              </div></>}
            </div>
          </div>

          {/* Right Column */}
          <div className="space-y-6">
            {/* Product Status */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
              <button type="button" onClick={() => setStatusCollapsed(!statusCollapsed)} className="w-full flex items-center justify-between mb-4 text-left group">
                <h3 className="text-sm font-medium text-gray-700 group-hover:text-gray-900">Product status</h3>
                <svg className={`w-4 h-4 text-gray-400 transition-transform ${statusCollapsed ? '-rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
              </button>
              {/* Pre Order toggle — always visible */}
              <button
                type="button"
                onClick={() => setIsPreOrder(!isPreOrder)}
                className={`w-full mb-4 flex items-center justify-between px-4 py-3 rounded-lg border-2 transition-all font-medium text-sm ${
                  isPreOrder
                    ? 'bg-amber-50 border-amber-400 text-amber-800'
                    : 'bg-gray-50 border-gray-200 text-gray-500 hover:border-gray-300'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span className="text-base">{isPreOrder ? '🎯' : '📦'}</span>
                  Book for Next Shipment
                </span>
                <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${isPreOrder ? 'bg-amber-400 text-white' : 'bg-gray-200 text-gray-400'}`}>
                  {isPreOrder ? 'ON' : 'OFF'}
                </span>
              </button>
              {isPreOrder && (
                <p className="text-xs text-amber-600 mb-4 -mt-2">Item is bookable. Auto-disables when stock arrives.</p>
              )}
              {([
                { on: isLatestArrival, onClick: handleToggleLatestArrival, icon: '🆕', label: 'Latest Arrivals', active: 'bg-purple-50 border-purple-400 text-purple-800', pill: 'bg-purple-400', note: 'text-purple-700' },
                { on: isLandingSoon, onClick: handleToggleLandingSoon, icon: '🛬', label: 'Landing Soon', active: 'bg-sky-50 border-sky-400 text-sky-800', pill: 'bg-sky-400', note: 'text-sky-700' },
                { on: isSpecial, onClick: handleToggleSpecial, icon: '🏷️', label: 'Specials', active: 'bg-rose-50 border-rose-400 text-rose-800', pill: 'bg-rose-400', note: 'text-rose-700' },
              ]).map(t => (
                <div key={t.label}>
                  <button
                    type="button"
                    onClick={t.onClick}
                    disabled={!sku}
                    className={`w-full mb-4 flex items-center justify-between px-4 py-3 rounded-lg border-2 transition-all font-medium text-sm ${
                      t.on ? t.active : 'bg-gray-50 border-gray-200 text-gray-500 hover:border-gray-300'
                    } disabled:opacity-40`}
                  >
                    <span className="flex items-center gap-2">
                      <span className="text-base">{t.icon}</span>
                      {t.label}
                    </span>
                    <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${t.on ? `${t.pill} text-white` : 'bg-gray-200 text-gray-400'}`}>
                      {t.on ? 'ON' : 'OFF'}
                    </span>
                  </button>
                  {t.on && (
                    <p className={`text-xs ${t.note} mb-4 -mt-2`}>This product shows on the homepage {t.label} slider.</p>
                  )}
                </div>
              ))}
              {!statusCollapsed && <><select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
              >
                <option value="draft">Draft</option>
                <option value="active">Active</option>
                <option value="archived">Archived</option>
              </select>
              {status === 'archived' && (
                <p className="mt-2 text-xs text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1.5">
                  ⚠ Archived — hidden from website, inventory, and all dropdowns.
                </p>
              )}
              <div className="mt-3">
                <label className="block text-sm font-medium text-gray-700 mb-2">ETA</label>
                <input
                  type="text"
                  value={eta}
                  onChange={(e) => setEta(e.target.value)}
                  placeholder="e.g. 2-3 weeks"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                />
              </div></>}
            </div>

            {/* Categories */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-5">
              <h3 className="text-sm font-medium text-gray-700 mb-3">Categories</h3>

              {/* Selected pills */}
              {categoryIds.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {allCategories.filter(c => categoryIds.includes(c.id)).map(cat => (
                    <span key={cat.id} className="inline-flex items-center gap-1 bg-blue-100 text-blue-700 text-xs font-medium px-2.5 py-0.5 rounded-full">
                      {cat.name}
                      <button
                        type="button"
                        onClick={() => setCategoryIds(prev => prev.filter(id => id !== cat.id))}
                        className="text-blue-400 hover:text-blue-700 leading-none text-sm"
                      >×</button>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-gray-400 mb-3">No categories assigned</p>
              )}

              {/* Browse toggle */}
              <button
                type="button"
                onClick={() => { setCatBrowseOpen(o => !o); setCatSearch('') }}
                className="text-xs text-blue-600 hover:text-blue-800 font-medium flex items-center gap-1 mb-2"
              >
                {catBrowseOpen ? '▲ Hide categories' : `▼ Browse categories (${allCategories.length})`}
              </button>

              {/* Searchable list */}
              {catBrowseOpen && (
                <div className="border border-gray-200 rounded-lg overflow-hidden mb-2">
                  <div className="px-2 py-1.5 border-b border-gray-100">
                    <input
                      type="text"
                      value={catSearch}
                      onChange={e => setCatSearch(e.target.value)}
                      placeholder="Search categories…"
                      className="w-full text-xs px-2 py-1 border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-blue-400"
                      autoFocus
                    />
                  </div>
                  <div className="max-h-48 overflow-y-auto divide-y divide-gray-50">
                    {allCategories.length === 0 ? (
                      <p className="text-xs text-gray-400 py-4 text-center">No categories yet</p>
                    ) : [...allCategories]
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .filter(cat => !catSearch || cat.name.toLowerCase().includes(catSearch.toLowerCase()))
                      .map(cat => {
                        const checked = categoryIds.includes(cat.id)
                        return (
                          <label key={cat.id} className={`flex items-center gap-2.5 px-3 py-2 cursor-pointer hover:bg-gray-50 ${checked ? 'bg-blue-50' : ''}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => setCategoryIds(prev =>
                                e.target.checked ? [...prev, cat.id] : prev.filter(id => id !== cat.id)
                              )}
                              className="rounded accent-blue-500 flex-shrink-0"
                            />
                            <span className="text-sm text-gray-700">{cat.name}</span>
                          </label>
                        )
                      })}
                    {allCategories.length > 0 && catSearch && allCategories.filter(c => c.name.toLowerCase().includes(catSearch.toLowerCase())).length === 0 && (
                      <p className="text-xs text-gray-400 py-3 text-center">No matches</p>
                    )}
                  </div>
                </div>
              )}

              {/* Quick-create + manage link */}
              <input
                type="text"
                placeholder="+ Create new category…"
                className="w-full text-xs border border-gray-200 rounded px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-blue-400 mb-1"
                onKeyDown={async (e) => {
                  if (e.key === 'Enter' && e.currentTarget.value.trim()) {
                    const name = e.currentTarget.value.trim()
                    e.currentTarget.value = ''
                    const res = await fetch('/api/admin/categories', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) })
                    const cat = await res.json()
                    setAllCategories(prev => [...prev, cat])
                    setCategoryIds(prev => [...prev, cat.id])
                  }
                }}
              />
              <Link href="/admin/categories" className="text-xs text-blue-500 hover:text-blue-700 inline-block">Manage Categories →</Link>
            </div>
            {/* Sage Accounts */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
              <button type="button" onClick={() => setSageCollapsed(!sageCollapsed)} className="w-full flex items-center justify-between mb-4 text-left group">
                <h3 className="text-sm font-medium text-gray-700 group-hover:text-gray-900">Sage Accounts</h3>
                <svg className={`w-4 h-4 text-gray-400 transition-transform ${sageCollapsed ? '-rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
              </button>
              <p className="text-xs text-gray-400 mb-4">For Sage accounting &amp; CSV imports/exports</p>
              {!sageCollapsed && <div className="space-y-4">

                {/* Category (Brand) */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Category (Brand)</label>
                  <div className="relative" ref={brandRef}>
                    <button type="button" onClick={() => setBrandDropdownOpen(!brandDropdownOpen)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-left text-sm flex items-center justify-between focus:ring-2 focus:ring-gray-900 bg-white">
                      <span className={categoryBrands.length === 0 ? 'text-gray-400' : 'text-gray-900'}>
                        {categoryBrands.length === 0 ? 'Select brand...' : categoryBrands.length === 1 ? categoryBrands[0] : `${categoryBrands.length} selected`}
                      </span>
                      <svg className={`w-4 h-4 text-gray-400 transition-transform ${brandDropdownOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                    </button>
                    {brandDropdownOpen && (
                      <div ref={brandMenu} style={brandMenuStyle} className="z-50 bg-white border border-gray-200 rounded-lg shadow-lg overflow-y-auto overscroll-contain">
                        <label className="flex items-center gap-2 px-3 py-2 hover:bg-gray-50 cursor-pointer border-b border-gray-100">
                          <input type="checkbox" checked={categoryBrands.length === 0} onChange={() => setCategoryBrands([])} className="rounded" />
                          <span className="text-sm text-gray-400 italic">— None —</span>
                        </label>
                        {brands.map(b => (
                          <div key={b} className="flex items-center gap-1 px-3 py-1.5 hover:bg-gray-50">
                            <label className="flex-1 flex items-center gap-2 cursor-pointer">
                              <input type="checkbox" checked={categoryBrands.includes(b)} onChange={e => setCategoryBrands(e.target.checked ? [...categoryBrands, b] : categoryBrands.filter(c => c !== b))} className="rounded" />
                              <span className="text-sm text-gray-900">{b}</span>
                            </label>
                            <button type="button" onClick={() => { const next = brands.filter(x => x !== b); setBrands(next); saveOptions('brands', next); setCategoryBrands(prev => prev.filter(c => c !== b)) }} className="p-0.5 text-gray-300 hover:text-red-500" title="Remove option">
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                            </button>
                          </div>
                        ))}
                        <div className="border-t border-gray-100 px-3 py-2 flex gap-2">
                          <input type="text" value={newBrandInput} onChange={e => setNewBrandInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && newBrandInput.trim()) { e.preventDefault(); const v = newBrandInput.trim(); if (!brands.includes(v)) { const next = [...brands, v]; setBrands(next); saveOptions('brands', next) }; setCategoryBrands(prev => prev.includes(v) ? prev : [...prev, v]); setNewBrandInput('') } }} placeholder="+ Add brand..." className="flex-1 px-2 py-1 text-xs border border-gray-200 rounded focus:ring-1 focus:ring-gray-400" />
                          <button type="button" onClick={() => { const v = newBrandInput.trim(); if (!v) return; if (!brands.includes(v)) { const next = [...brands, v]; setBrands(next); saveOptions('brands', next) }; setCategoryBrands(prev => prev.includes(v) ? prev : [...prev, v]); setNewBrandInput('') }} className="px-2 py-1 text-xs bg-gray-900 text-white rounded hover:bg-gray-700">Add</button>
                        </div>
                      </div>
                    )}
                  </div>
                  {categoryBrands.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {categoryBrands.map(cb => (
                        <span key={cb} className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-100 text-blue-700 text-xs rounded-full font-semibold">
                          {cb}<button type="button" onClick={() => setCategoryBrands(categoryBrands.filter(c => c !== cb))} className="hover:text-blue-900">×</button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Item Categories (Unit) */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Item Categories (Unit)</label>
                  <div className="relative" ref={itemCategoryRef}>
                    <button type="button" onClick={() => setItemCategoryDropdownOpen(!itemCategoryDropdownOpen)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-left text-sm flex items-center justify-between focus:ring-2 focus:ring-gray-900 bg-white">
                      <span className={itemCategories.length === 0 ? 'text-gray-400' : 'text-gray-900'}>
                        {itemCategories.length === 0 ? 'Select category...' : itemCategories.length === 1 ? itemCategories[0] : `${itemCategories.length} selected`}
                      </span>
                      <svg className={`w-4 h-4 text-gray-400 transition-transform ${itemCategoryDropdownOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                    </button>
                    {itemCategoryDropdownOpen && (
                      <div ref={itemCategoryMenu} style={itemCategoryMenuStyle} className="z-50 bg-white border border-gray-200 rounded-lg shadow-lg overflow-y-auto overscroll-contain">
                        <label className="flex items-center gap-2 px-3 py-2 hover:bg-gray-50 cursor-pointer border-b border-gray-100">
                          <input type="checkbox" checked={itemCategories.length === 0} onChange={() => setItemCategories([])} className="rounded" />
                          <span className="text-sm text-gray-400 italic">— None —</span>
                        </label>
                        {productTypes.map(pt => (
                          <div key={pt} className="flex items-center gap-1 px-3 py-1.5 hover:bg-gray-50">
                            <label className="flex-1 flex items-center gap-2 cursor-pointer">
                              <input type="checkbox" checked={itemCategories.includes(pt)} onChange={e => setItemCategories(e.target.checked ? [...itemCategories, pt] : itemCategories.filter(c => c !== pt))} className="rounded" />
                              <span className="text-sm text-gray-900">{pt}</span>
                            </label>
                            <button type="button" onClick={() => { const next = productTypes.filter(t => t !== pt); setProductTypes(next); saveOptions('categories', next); setItemCategories(prev => prev.filter(c => c !== pt)) }} className="p-0.5 text-gray-300 hover:text-red-500" title="Remove option">
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                            </button>
                          </div>
                        ))}
                        <div className="border-t border-gray-100 px-3 py-2 flex gap-2">
                          <input type="text" value={newCategoryInput} onChange={e => setNewCategoryInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && newCategoryInput.trim()) { e.preventDefault(); handleAddProductType(newCategoryInput) } }} placeholder="+ Add category..." className="flex-1 px-2 py-1 text-xs border border-gray-200 rounded focus:ring-1 focus:ring-gray-400" />
                          <button type="button" onClick={() => { if (newCategoryInput.trim()) handleAddProductType(newCategoryInput) }} className="px-2 py-1 text-xs bg-gray-900 text-white rounded hover:bg-gray-700">Add</button>
                        </div>
                      </div>
                    )}
                  </div>
                  {itemCategories.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {itemCategories.map(cat => (
                        <span key={cat} className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-100 text-blue-700 text-xs rounded-full font-semibold">
                          {cat}<button type="button" onClick={() => setItemCategories(itemCategories.filter(c => c !== cat))} className="hover:text-blue-900">×</button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Sage Accounts — auto-filled from brand mapping, manual override available */}
                {(accountsAutoFilled && !accountsOverride) ? (
                  <div className="rounded-lg border border-green-200 bg-green-50 px-3 py-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold text-green-700">Sage Accounts — auto-filled from brand</span>
                      <button type="button" onClick={() => setAccountsOverride(true)} className="text-xs text-green-600 underline hover:text-green-800">Override</button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {salesAccount.map(a => <span key={a} className="text-xs px-2 py-0.5 bg-white text-green-800 border border-green-300 rounded-full font-medium">Sales: {a}</span>)}
                      {purchaseAccount.map(a => <span key={a} className="text-xs px-2 py-0.5 bg-white text-blue-800 border border-blue-300 rounded-full font-medium">Purchase: {a}</span>)}
                      {salesAccount.length === 0 && purchaseAccount.length === 0 && <span className="text-xs text-green-500 italic">No accounts mapped for this brand</span>}
                    </div>
                  </div>
                ) : (
                  <>
                {/* Sales Account */}
                <div>
                  {accountsOverride && (
                    <div className="flex items-center justify-between mb-2">
                      <label className="block text-sm font-medium text-gray-700">Sales Account</label>
                      <button type="button" onClick={() => { setAccountsOverride(false); setAccountsAutoFilled(true) }} className="text-xs text-indigo-600 underline hover:text-indigo-800">Use auto-fill</button>
                    </div>
                  )}
                  {!accountsOverride && <label className="block text-sm font-medium text-gray-700 mb-1">Sales Account</label>}
                  <div className="relative" ref={salesAccountRef}>
                    <button type="button" onClick={() => setSalesAccountDropdownOpen(!salesAccountDropdownOpen)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-left text-sm flex items-center justify-between focus:ring-2 focus:ring-gray-900 bg-white">
                      <span className={salesAccount.length === 0 ? 'text-gray-400' : 'text-gray-900'}>
                        {salesAccount.length === 0 ? 'Select account...' : salesAccount.length === 1 ? salesAccount[0] : `${salesAccount.length} selected`}
                      </span>
                      <svg className={`w-4 h-4 text-gray-400 transition-transform ${salesAccountDropdownOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                    </button>
                    {salesAccountDropdownOpen && (
                      <div ref={salesAccountMenu} style={salesAccountMenuStyle} className="z-50 bg-white border border-gray-200 rounded-lg shadow-lg overflow-y-auto overscroll-contain">
                        <label className="flex items-center gap-2 px-3 py-2 hover:bg-gray-50 cursor-pointer border-b border-gray-100">
                          <input type="checkbox" checked={salesAccount.length === 0} onChange={() => setSalesAccount([])} className="rounded" />
                          <span className="text-sm text-gray-400 italic">— None —</span>
                        </label>
                        {salesAccountOptions.map(opt => (
                          <div key={opt} className="flex items-center gap-1 px-3 py-1.5 hover:bg-gray-50">
                            <label className="flex-1 flex items-center gap-2 cursor-pointer">
                              <input type="checkbox" checked={salesAccount.includes(opt)} onChange={e => setSalesAccount(e.target.checked ? [...salesAccount, opt] : salesAccount.filter(a => a !== opt))} className="rounded" />
                              <span className="text-sm text-gray-900">{opt}</span>
                            </label>
                            <button type="button" onClick={() => { const next = salesAccountOptions.filter(o => o !== opt); setSalesAccountOptions(next); saveOptions('salesAccounts', next); setSalesAccount(prev => prev.filter(a => a !== opt)) }} className="p-0.5 text-gray-300 hover:text-red-500" title="Remove option">
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                            </button>
                          </div>
                        ))}
                        <div className="border-t border-gray-100 px-3 py-2 flex gap-2">
                          <input type="text" value={newSalesAccountInput} onChange={e => setNewSalesAccountInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && newSalesAccountInput.trim()) { e.preventDefault(); const v = newSalesAccountInput.trim(); if (!salesAccountOptions.includes(v)) { const next = [...salesAccountOptions, v]; setSalesAccountOptions(next); saveOptions('salesAccounts', next) }; setSalesAccount(prev => prev.includes(v) ? prev : [...prev, v]); setNewSalesAccountInput('') } }} placeholder="+ Add account..." className="flex-1 px-2 py-1 text-xs border border-gray-200 rounded focus:ring-1 focus:ring-gray-400" />
                          <button type="button" onClick={() => { const v = newSalesAccountInput.trim(); if (!v) return; if (!salesAccountOptions.includes(v)) { const next = [...salesAccountOptions, v]; setSalesAccountOptions(next); saveOptions('salesAccounts', next) }; setSalesAccount(prev => prev.includes(v) ? prev : [...prev, v]); setNewSalesAccountInput('') }} className="px-2 py-1 text-xs bg-gray-900 text-white rounded hover:bg-gray-700">Add</button>
                        </div>
                      </div>
                    )}
                  </div>
                  {salesAccount.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {salesAccount.map(a => (
                        <span key={a} className="inline-flex items-center gap-1 px-2 py-0.5 bg-green-100 text-green-700 text-xs rounded-full font-semibold">
                          {a}<button type="button" onClick={() => setSalesAccount(salesAccount.filter(x => x !== a))} className="hover:text-green-900">×</button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Purchase Account */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Purchase Account</label>
                  <div className="relative" ref={purchaseAccountRef}>
                    <button type="button" onClick={() => setPurchaseAccountDropdownOpen(!purchaseAccountDropdownOpen)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-left text-sm flex items-center justify-between focus:ring-2 focus:ring-gray-900 bg-white">
                      <span className={purchaseAccount.length === 0 ? 'text-gray-400' : 'text-gray-900'}>
                        {purchaseAccount.length === 0 ? 'Select account...' : purchaseAccount.length === 1 ? purchaseAccount[0] : `${purchaseAccount.length} selected`}
                      </span>
                      <svg className={`w-4 h-4 text-gray-400 transition-transform ${purchaseAccountDropdownOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                    </button>
                    {purchaseAccountDropdownOpen && (
                      <div ref={purchaseAccountMenu} style={purchaseAccountMenuStyle} className="z-50 bg-white border border-gray-200 rounded-lg shadow-lg overflow-y-auto overscroll-contain">
                        <label className="flex items-center gap-2 px-3 py-2 hover:bg-gray-50 cursor-pointer border-b border-gray-100">
                          <input type="checkbox" checked={purchaseAccount.length === 0} onChange={() => setPurchaseAccount([])} className="rounded" />
                          <span className="text-sm text-gray-400 italic">— None —</span>
                        </label>
                        {purchaseAccountOptions.map(opt => (
                          <div key={opt} className="flex items-center gap-1 px-3 py-1.5 hover:bg-gray-50">
                            <label className="flex-1 flex items-center gap-2 cursor-pointer">
                              <input type="checkbox" checked={purchaseAccount.includes(opt)} onChange={e => setPurchaseAccount(e.target.checked ? [...purchaseAccount, opt] : purchaseAccount.filter(a => a !== opt))} className="rounded" />
                              <span className="text-sm text-gray-900">{opt}</span>
                            </label>
                            <button type="button" onClick={() => { const next = purchaseAccountOptions.filter(o => o !== opt); setPurchaseAccountOptions(next); saveOptions('purchaseAccounts', next); setPurchaseAccount(prev => prev.filter(a => a !== opt)) }} className="p-0.5 text-gray-300 hover:text-red-500" title="Remove option">
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                            </button>
                          </div>
                        ))}
                        <div className="border-t border-gray-100 px-3 py-2 flex gap-2">
                          <input type="text" value={newPurchaseAccountInput} onChange={e => setNewPurchaseAccountInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && newPurchaseAccountInput.trim()) { e.preventDefault(); const v = newPurchaseAccountInput.trim(); if (!purchaseAccountOptions.includes(v)) { const next = [...purchaseAccountOptions, v]; setPurchaseAccountOptions(next); saveOptions('purchaseAccounts', next) }; setPurchaseAccount(prev => prev.includes(v) ? prev : [...prev, v]); setNewPurchaseAccountInput('') } }} placeholder="+ Add account..." className="flex-1 px-2 py-1 text-xs border border-gray-200 rounded focus:ring-1 focus:ring-gray-400" />
                          <button type="button" onClick={() => { const v = newPurchaseAccountInput.trim(); if (!v) return; if (!purchaseAccountOptions.includes(v)) { const next = [...purchaseAccountOptions, v]; setPurchaseAccountOptions(next); saveOptions('purchaseAccounts', next) }; setPurchaseAccount(prev => prev.includes(v) ? prev : [...prev, v]); setNewPurchaseAccountInput('') }} className="px-2 py-1 text-xs bg-gray-900 text-white rounded hover:bg-gray-700">Add</button>
                        </div>
                      </div>
                    )}
                  </div>
                  {purchaseAccount.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {purchaseAccount.map(a => (
                        <span key={a} className="inline-flex items-center gap-1 px-2 py-0.5 bg-purple-100 text-purple-700 text-xs rounded-full font-semibold">
                          {a}<button type="button" onClick={() => setPurchaseAccount(purchaseAccount.filter(x => x !== a))} className="hover:text-purple-900">×</button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                  </>
                )}

              </div>}
            </div>

            {/* SEO Settings */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
              <button type="button" onClick={() => setSeoCollapsed(!seoCollapsed)} className="w-full flex items-center justify-between mb-4 text-left group">
                <h3 className="text-sm font-medium text-gray-700 group-hover:text-gray-900">SEO Settings</h3>
                <svg className={`w-4 h-4 text-gray-400 transition-transform ${seoCollapsed ? '-rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
              </button>
              {!seoCollapsed && <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Meta Title</label>
                  <input
                    type="text"
                    value={seoTitle}
                    onChange={(e) => setSeoTitle(e.target.value)}
                    placeholder={title || 'Product title'}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                  />
                  <p className="mt-1 text-xs text-gray-500">{seoTitle.length}/70 characters</p>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Meta Description</label>
                  <textarea
                    value={seoDescription}
                    onChange={(e) => setSeoDescription(e.target.value)}
                    placeholder={description ? description.slice(0, 160) : 'Brief product description for search engines'}
                    rows={3}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                  />
                  <p className="mt-1 text-xs text-gray-500">{seoDescription.length}/160 characters</p>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Meta Keywords</label>
                  <input
                    type="text"
                    value={seoKeywords}
                    onChange={(e) => setSeoKeywords(e.target.value)}
                    placeholder="slot car, 1/32, racing"
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent"
                  />
                  <p className="mt-1 text-xs text-gray-500">Separate with commas</p>
                </div>

                {/* OG Image picker */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    OG Image <span className="text-xs font-normal text-gray-400">(social sharing preview)</span>
                  </label>
                  {(() => {
                    const imgs = mediaFiles.filter(f => !f.url.startsWith('data:'))
                    if (imgs.length === 0) {
                      return <p className="text-xs text-gray-400 italic">No product images loaded — upload images first to select an OG image.</p>
                    }
                    return (
                      <div className="space-y-3">
                        <div className="flex flex-wrap gap-2">
                          {/* "Default" / no selection option */}
                          <button
                            type="button"
                            onClick={() => setSeoImage('')}
                            className={`w-16 h-16 flex flex-col items-center justify-center gap-0.5 border-2 rounded-lg text-[10px] leading-tight transition-colors ${!seoImage ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-200 text-gray-400 hover:border-gray-300'}`}
                          >
                            {!seoImage && <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>}
                            <span>Default</span>
                          </button>
                          {/* Image thumbnails */}
                          {imgs.map((f, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => setSeoImage(f.url)}
                              className={`relative w-16 h-16 border-2 rounded-lg overflow-hidden transition-all ${seoImage === f.url ? 'border-blue-500 ring-2 ring-blue-200' : 'border-gray-200 hover:border-gray-400'}`}
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={f.url} alt="" className="w-full h-full object-cover" />
                              {seoImage === f.url && (
                                <div className="absolute inset-0 bg-blue-500 bg-opacity-20 flex items-center justify-center">
                                  <svg className="w-5 h-5 text-blue-600 drop-shadow" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                                </div>
                              )}
                            </button>
                          ))}
                        </div>
                        {seoImage && (
                          <div className="flex items-center gap-3 p-2 bg-blue-50 border border-blue-200 rounded-lg">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={seoImage} alt="OG preview" className="w-24 h-16 object-cover rounded border border-blue-200 flex-shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-blue-800">Selected OG Image</p>
                              <p className="text-[10px] text-blue-600 truncate">{seoImage}</p>
                              <button type="button" onClick={() => setSeoImage('')} className="mt-1 text-[10px] text-red-500 hover:text-red-700">✕ Remove</button>
                            </div>
                          </div>
                        )}
                        <p className="text-xs text-gray-500">Used when sharing on social media. Falls back to product image if not set.</p>
                      </div>
                    )
                  })()}
                </div>
              </div>}
            </div>

            {/* Metadata */}
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
              <button type="button" onClick={() => setInfoCollapsed(!infoCollapsed)} className="w-full flex items-center justify-between mb-3 text-left group">
                <h3 className="text-sm font-medium text-gray-700 group-hover:text-gray-900">Info</h3>
                <svg className={`w-4 h-4 text-gray-400 transition-transform ${infoCollapsed ? '-rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
              </button>
              {!infoCollapsed && <div className="space-y-2 text-xs text-gray-500">
                <p>Created: {new Date(product.createdAt).toLocaleString()}</p>
                <p>Updated: {new Date(product.updatedAt).toLocaleString()}</p>
                <p className="font-mono text-[10px] text-gray-400">ID: {product.id}</p>
              </div>}
            </div>
          </div>
        </div>
      </div>


    </div>
  )
}
