import { NextResponse } from 'next/server'
import { blobRead, blobWrite } from '@/lib/blob-storage'

const KEY = 'data/site-rules.json'

export interface SiteRule {
  id: string
  name: string
  description: string
  active: boolean
  appliesTo: string[]
  value?: string
  options?: Array<{ label: string; value: string }>
  category?: string
  sortOrder?: number
}

const DEFAULT_RULES: SiteRule[] = [
  {
    id: 'site_font',
    name: 'Rule 0 \u2014 Site Font',
    description: 'The global font used across all pages of the store, admin, and customer-facing areas. Currently set to Play (Google Fonts). Applied via the root layout body class \u2014 affects headings, body text, and UI elements site-wide.',
    active: true,
    appliesTo: ['Online Store', 'Admin', 'Customer Account', 'All Pages'],
    value: 'Play',
    category: 'System',
  },
  {
    id: 'enforce_stock_limit',
    name: 'Rule 1 \u2014 Enforce Stock Limits',
    description: 'Prevent selling more items than what is available in stock. Invoices are ALWAYS hard-blocked — this part is not toggleable. If a line item asks for more than the product holds (including stock 0), the invoice is refused and the offending SKUs are named. That applies everywhere an invoice is raised: Create Invoice, Quote → Send to Invoice (both Create New and Add to Existing), and Pre-Order Dashboard → Send to Invoice. Exceptions: converting a Sales Order that already reserved the stock, and site orders that already deducted at checkout (Rule 31) — those stock movements have happened already. Sales Orders are NOT blocked — an SO legitimately reserves stock that has not landed yet. The toggle controls the softer limits: capping quantity at stock level in the invoice line-item picker and blocking POS sales at 0.',
    active: true,
    appliesTo: ['Admin Invoices', 'POS / Scanner', 'Online Store'],
    category: 'Inventory',
  },
  {
    id: 'auto_create_product',
    name: 'Rule 2 \u2014 Auto-Create Product from Invoice',
    description: 'When a new invoice is created, any line item whose SKU does not already exist in the Products inventory is automatically created as a draft product. Flow: Create Invoice \u2192 line items checked against Products DB \u2192 SKU not found \u2192 draft product created with SKU, title (from description), and price (from line item unit price) \u2192 product visible in Products admin with status Draft \u2192 you can edit and complete the product details at any time. Only runs on new invoices \u2014 editing an existing invoice does not re-trigger auto-creation.',
    active: true,
    appliesTo: ['Admin Invoices', 'Products'],
    category: 'Inventory',
  },
  {
    id: 'invoice_stock_deduction',
    name: 'Rule 3 \u2014 Stock Deduction on Invoice & Sales Order',
    description: 'Automatically adjusts inventory when documents are created, edited, rejected or deleted. Flow: Quote created \u2192 no stock impact. Sales Order created \u2192 stock reserved (deducted immediately, pending delivery). Invoice created \u2192 stock confirmed as sold (deducted). Line items edited on active SO/Invoice \u2192 old quantities restored, new quantities deducted. ARCHIVING MOVES NO STOCK. Archive is a view filter: it clears a spent quote or a finished invoice off the active list to keep the working list fast, and carries no business meaning on any document type, paid or unpaid. An archived document is INERT \u2014 no later save deducts or restores it, and returning it to active moves nothing either. TO UNDO A SALE, REJECT THE DOCUMENT OR DELETE IT. Both restore stock deliberately, and a rejection restores from any status, including a document that was archived first. Use the "Sync Inventory" button on the Orders page to apply deductions to historical invoices and sales orders that predate this rule; it skips archived and rejected documents.',
    active: true,
    appliesTo: ['Admin Invoices', 'Sales Orders'],
    category: 'Inventory',
  },
  {
    id: 'backorder_to_invoice',
    name: 'Rule 4 \u2014 Backorder \u2192 Send to Invoice',
    description: 'Allows selected backorder items to be converted directly into an invoice without going through the Quote \u2192 Sales Order flow. Flow: Back Orders page \u2192 tick item checkboxes for a client \u2192 click "Send to Invoice (n)" \u2192 Create Invoice modal opens pre-filled with selected items and client details \u2192 save the invoice \u2192 stock is automatically deducted (Rule 2) \u2192 backorder items are marked as invoiced. Applies only to the checked items; unchecked items in the same client group remain as active backorders.',
    active: true,
    appliesTo: ['Back Orders', 'Admin Invoices'],
    category: 'Invoices',
  },
  {
    id: 'document_shipping',
    name: 'Rule 5 \u2014 Shipping & Discounts on Quotes, Sales Orders & Invoices',
    description: 'Discount and shipping can be applied to any document type. Discount %: applied to the line items subtotal only \u2014 reduces the base total before shipping is added. Shipping Cost: added after discount and is never discounted. Formula: Total = Subtotal \u2212 Discount + Shipping. Flow: Create or Edit Quote / Sales Order / Invoice \u2192 scroll to Line Items totals \u2192 enter Discount % (optional) \u2192 select Shipping Method (Pudo Locker-to-Locker, Pudo Door-to-Door, The Courier Guy, Fastway, Aramex, PostNet, Collection, Other) \u2192 enter Shipping Cost \u2192 enter Tracking Number (hidden for Collection) \u2192 final Total = Subtotal \u2212 Discount + Shipping \u2192 appears correctly in the document list, PDF, print, and email. Tracking number field only appears when a shipping method is selected and method is not Collection.',
    active: true,
    appliesTo: ['Admin Invoices', 'Quotes', 'Sales Orders'],
    category: 'Invoices',
  },
  {
    id: 'configurable_dropdowns',
    name: 'Rule 7 \u2014 Configurable Dropdown Options',
    description: 'All dropdown menus across the admin can have their options managed inline. Each dropdown shows a + Add and trash Delete icon directly inside the dropdown popup. Adding a new option: type the label, choose a colour dot, press + or Enter. Deleting: hover the option and click the trash icon. Changes save automatically. Applies to: Status, Instructions, Courier (Shipment Log), Box Sizes, and any future dropdown fields.',
    active: true,
    appliesTo: ['Admin', 'Shipment Log', 'All Dropdowns'],
    category: 'System',
  },
  {
    id: 'inventory_count_sync',
    name: 'Rule 9 \u2014 Inventory Count (Cross-Reference Only)',
    description: 'Inventory Count is a cross-reference / audit column only \u2014 it never updates Shop Inventory. Use it during a physical stock take to record your counted quantities and compare them against the Shop Inventory column. Stock is only moved by POS sales, invoice deductions (Rule 3), or manual edits on the product. The last stock-take date is shown above the Inventory Count column header. Mouse wheel scrolling is disabled on count inputs to prevent accidental changes \u2014 use the up/down arrows or type directly. Values autosave 1.5 seconds after the last keystroke.',
    active: true,
    appliesTo: ['Inventory Page'],
    category: 'Inventory',
  },
  {
    id: 'button_alignment',
    name: 'Rule 10 \u2014 Button Alignment in Page Editor',
    description: 'Enables the Left / Center / Right alignment control for Button elements in the Page Editor. When ON: each button element can be independently aligned using the Alignment picker in the properties panel (right sidebar). When OFF: buttons default to center-aligned. This rule is always enforced \u2014 the alignment picker is visible in the editor regardless, but this rule documents the feature and allows it to be toggled for new defaults.',
    active: true,
    appliesTo: ['Page Editor'],
    category: 'Elements',
  },
  {
    id: 'worksheet_wholesale_sync',
    name: 'Rule 12 \u2014 Worksheet Wholesale Price \u2192 Inventory & Product Sync',
    description: 'Wholesale Price on the Worksheet is always shown in the supplier\u2019s selected currency (e.g. EUR for Sideways, USD for US suppliers). Every time a Worksheet is saved, Update Costing is run, or Send to Inventory is triggered, the Wholesale Price for each line item is automatically written to the Inventory pricelist \u2014 the Inventory page \u2018Wholesale (EUR/USD)\u2019 column always reflects the exact wholesale price from the Worksheet, not a calculated ZAR value. The Wholesale Price also reflects on the Price (Rand) card on the Product add and edit pages in the admin \u2014 it is used for cost calculations (Landed, Final Landed, Landed Retail). Wholesale Price is strictly an internal/admin field and is NEVER shown on the customer-facing website or any public product page. Applies per supplier: the supplier selected on the Worksheet determines which pricelist and product rows are updated. UPDATE PRODUCTS NEVER OVERWRITES A BRAND INVENTORY ALREADY HOLDS. The Worksheet’s Category column is one coarse label for a whole shipment, while a product’s brand is curated per item — a single Revo sheet carrying livery cars, white kits and spares would otherwise stamp every line with the same brand and undo that split (it did, twice, on 19 September 2026: 35 cars and kits landed in Revo Spares). So Category fills a BLANK brand, always refreshes categoryBrands, and where it disagrees with the stored brand the SKU is listed back to the admin (“kept X, sheet said Y”) instead of being changed silently — correcting a genuinely wrong brand is done in Inventory, which is the authority. Quantity is likewise never touched by Update Products.',
    active: true,
    appliesTo: ['Worksheet', 'Inventory', 'Products'],
    category: 'Inventory',
  },
  {
    id: 'product_grid_show_stock',
    name: 'Rule 11 \u2014 Show Stock Quantity in Product Grid',
    description: 'Displays the available stock quantity beneath the price on each product card in the online store Product Grid. When ON: products show a green \u201cX in stock\u201d label (or a gray \u201cOut of stock\u201d label when qty is 0). Pre-order products are excluded \u2014 they never show a stock count. When OFF: stock counts are hidden and only the price is shown.',
    active: true,
    appliesTo: ['Online Store', 'Page Editor'],
    category: 'Online Store',
  },
  {
    id: 'preorder_checkout_separation',
    name: 'Rule 8 \u2014 In-Stock vs Pre-Order Checkout Routing',
    description: 'Separates the checkout flow for in-stock items and pre-order items in the online store. In-stock items route to /checkout. Pre-order items route to /pre-orders. Mixed cart: both buttons shown with a notice to checkout separately. This ensures pre-order bookings are handled through the booking form while in-stock purchases go through standard checkout.',
    active: true,
    appliesTo: ['Online Store', 'Cart'],
    category: 'System',
  },
  {
    id: 'header_sticky_top',
    name: 'Rule 17 \u2014 Header Always Locked to Top of Page',
    description: 'The website header (navigation bar) is permanently locked to the top of the viewport using CSS sticky positioning. As the user scrolls down any page, the header remains visible at the top at all times. Implemented via sticky top-0 z-50 on the header element. The sticky behaviour is controlled by the sticky flag in the header config (Admin \u2192 Settings \u2192 Site Settings \u2192 Header). Default is always ON. Applies to all customer-facing pages that use the DynamicHeader component (Content and Store layouts). The admin layout uses its own fixed sidebar and is not affected.',
    active: true,
    appliesTo: ['Online Store', 'All Pages'],
    category: 'System',
  },
  {
    id: 'reports_column_sort',
    name: 'Rule 16 \u2014 Column Sort (Sales Reports + Products)',
    description: 'Clickable column sort applies to two admin pages. (1) Sales Reports: SKU column sorts A\u2192Z / Z\u2192A; overrides the Sort dropdown when active. (2) Products: all column headers are sortable \u2014 SKU, Product, Category (Brand), Item Categories (Unit), Price, ETA, Qty, Status. The Item Categories (Unit) column is labelled "Unit" in the table header (Sage terminology) and sorts alphabetically by the first unit value. Sort direction toggles on each click (\u2191 \u2193). The \u2195 icon indicates no active sort.',
    active: true,
    appliesTo: ['Sales Reports', 'Products'],
    category: 'System',
  },
  {
    id: 'worksheet_tracking_url',
    name: 'Rule 16 \u2014 Worksheet Tracking URL',
    description: 'URL template used to turn a tracking number on the Worksheet into a clickable link. Use {tracking} as the placeholder for the tracking number — e.g. https://www.fedex.com/fedextrack/?trknbr={tracking}. If the tracking field already contains a full URL (starts with http) it is used as-is. Leave value blank to disable link generation for bare tracking numbers.',
    active: true,
    appliesTo: ['Worksheet'],
    value: 'https://www.fedex.com/fedextrack/?trknbr={tracking}',
    category: 'Inventory',
  },
  {
    id: 'products_supplier_filter',
    name: 'Rule 15 \u2014 Products Page Supplier Filter',
    description: 'A Supplier dropdown on the Products page filters the product list to show only items belonging to the selected supplier. The supplier-to-SKU mapping is sourced from the inventory pricelist (written by worksheets via Send to Inventory). Flow: Products page loads \u2192 fetches all suppliers and inventory pricelist entries \u2192 Supplier dropdown appears in the filter bar \u2192 select a supplier \u2192 only products whose SKU appears in that supplier\u2019s pricelist are shown. Selecting \u201cAll Suppliers\u201d removes the filter. The supplier filter combines with existing search, brand, category, and Revo filters. Products not yet assigned to any supplier via a worksheet will not appear under any supplier filter \u2014 they are visible under All Suppliers only.',
    active: true,
    appliesTo: ['Products'],
    category: 'Inventory',
  },
  {
    id: 'worksheet_csv_export',
    name: 'Rule 14 \u2014 Worksheet CSV Export',
    description: 'Defines the columns included when exporting a Worksheet to CSV. Exported columns: #, SKU, Description, Retail (ZAR) \u2014 the saved retail price from the Products database, In Stock \u2014 current inventory quantity, Unit, Category, Qty (order quantity), Wholesale (supplier currency), Landed (ZAR) \u2014 wholesale \u00d7 exchange rate, Calc Retail (ZAR) \u2014 landed \u00d7 markup \u00d7 VAT, Final Landed (ZAR), Landed Retail (ZAR), Total (supplier currency). The TOTAL row at the bottom shows grand total in supplier currency and ZAR equivalent. File is named worksheet-{supplier}-{date}.csv.',
    active: true,
    appliesTo: ['Worksheet'],
    category: 'Inventory',
  },
  {
    id: 'event_sku_drill_down',
    name: 'Rule 13 \u2014 Event SKU Invoice Drill-down',
    description: 'When ON: clicking any SKU in the Events sales table opens a popup showing every invoice that included that product during the event period \u2014 date, client, quantity, unit price, and line total. Also shows the current stock quantity for that SKU so you can immediately see how much is left after the event. When OFF: SKUs are plain text with no drill-down.',
    active: true,
    appliesTo: ['Events', 'Admin Invoices', 'Inventory'],
    category: 'Invoices',
  },
  {
    id: 'invoice_price_type',
    name: 'Rule 6 \u2014 Invoice Default Price Type',
    description: 'Sets the default price type applied when adding products to an invoice. Choose between Retail, Cost, or Pre-Order as the default. Can be overridden per-invoice using the Retail | Cost | Pre-Order selector in the Line Items header. Per-row quick-switch buttons also appear under each line item showing all available prices. Products without a Pre-Order price configured will fall back to Retail when Pre-Order mode is selected.',
    active: true,
    appliesTo: ['Admin Invoices'],
    value: 'retail',
    options: [
      { label: 'Retail Price', value: 'retail' },
      { label: 'Cost Price', value: 'cost' },
      { label: 'Pre-Order Price', value: 'preorder' },
    ],
    category: 'Invoices',
  },
  {
    id: 'so_renumber_format',
    name: 'Rule 19 — Sales Order Numbering & Master PDF Format',
    description: 'Sales Orders are numbered in the format SO001, SO002, SO003… in chronological order (oldest = SO001). New Sales Orders auto-generate the next SO number. Use the "Renumber SO" button on the Sales Orders tab to re-sequence all existing SOs by date. PDF format (Download, Print, Email): matches the modal preview — brand image block shown below the header, white background on Subtotal/Discount rows with grey text, red Discount text, dark (#1f2937) TOTAL row with white text. The old blue autotable footer background is removed. Applies to all document output types: Print, Print & Email, Email, Download.',
    active: true,
    appliesTo: ['Sales Orders', 'Admin Orders'],
    category: 'Orders',
  },
  {
    id: 'product_wholesale_price_display',
    name: 'Rule 20 — Supplier Wholesale Price on Product Pages',
    description: 'Displays the Wholesale Price from the Inventory Pricelist next to the Supplier field on both Add and Edit Product pages. The price shown is the value stored via the Worksheet (Send to Inventory) for the current SKU + Supplier combination. Currency is determined by the supplier\'s Preferred Currency setting (e.g. Sideways = EUR shown as €, USD suppliers shown as $). If no pricelist entry exists for the SKU, the field shows "Not in pricelist". The field is read-only — it reflects the pricelist and is updated via the Worksheet.',
    active: true,
    appliesTo: ['Products', 'Inventory', 'Worksheet'],
    category: 'Inventory',
  },
  {
    id: 'packing_list_autosave',
    name: 'Rule 21 — Packing List Cell Autosave',
    description: 'Every cell edit on the Packing List page (/admin/shipments) is saved automatically — no Save button required. Flow: click any cell to edit → type or select a value → changes are written to the database immediately on blur or dropdown select. Applies to all editable columns: Account, Name, Invoice, Wix Ref, Status, Instructions, Box Size, Tracking Number, Send Via, Notes. The footer hint "Click any cell to edit — changes auto-save" is always shown to remind users that no manual save is needed.',
    active: true,
    appliesTo: ['Packing List', 'Shipping Network'],
    category: 'Shipping',
  },
  {
    id: 'hover_tooltips',
    name: 'Rule 22 — Hover Tooltip Icons',
    description: 'Status and action icons across the admin show a descriptive tooltip on hover. Examples: the shipping box icon under an invoice status shows "Sent to Packing List", payment method badges show the method name, and action icon buttons show their function. Tooltips are rendered as native HTML title attributes — no extra UI elements are added. When ON: all tooltip-enabled icons are active. When OFF: icons remain visible but no tooltip text appears on hover.',
    active: true,
    appliesTo: ['Admin Invoices', 'Orders', 'Packing List', 'Admin'],
    category: 'Admin UI',
  },
  {
    id: 'columns_media_library',
    name: 'Rule 23 — Columns Component: Media Library Image Picker',
    description: 'Enables the Media Library image picker inside the page editor Columns component. When ON: each column in the Columns block shows a "Choose from Media Library" button (empty state) and a "Library" button on hover (when an image is already set). Clicking either opens the full Media Library modal — browse, search by name, filter by folder, or upload a new image directly from the picker. Selecting an image sets it as the column image. When OFF: the Library button is hidden and only direct file upload is available. The media library fetches all images from /api/admin/media (media_files table). Applies to the Columns element in the Page Editor.',
    active: true,
    appliesTo: ['Page Editor', 'Columns', 'Media Library'],
    category: 'Page Editor',
  },
  {
    id: 'item_categories_unit',
    name: 'Rule 27 — Item Categories (Unit): Import Mapping & Display',
    description: 'Governs two behaviours for the Item Categories (Unit) field on Products. (1) CSV Import mapping: the field is read from column headers in priority order — "item categories (unit)" (exported header), "item categories", "unit", "type". Previously only "unit" and "type" were checked, so re-importing an exported CSV would silently skip the field. Fix applied Apr 2026 across all 6 import profiles (generic, NSR, Revo, BRM, Pioneer, Sideways). (2) Display: Item Categories (Unit) badges in the products table are always rendered as plain grey tags — no hyperlinks. Previously, if a category name matched a page category with a URL it would render as a blue link, which was incorrect for unit-type values like Bushing, Bushings, Slot Car.',
    active: true,
    appliesTo: ['Products', 'Import'],
    category: 'Products',
  },
  {
    id: 'inventory_shop_inventory_unlock',
    name: 'Rule 26 — Inventory: Shop Inventory Unlock Editing',
    description: 'Adds a padlock toggle to the Shop Inventory column header on the Inventory page (both supplier mode and base mode). When locked (default): the Shop Inventory column shows the actual stock quantity as a read-only value. When unlocked: each row shows an editable input (blue-tinted) allowing manual stock correction. Changes are saved when the Save button is clicked — the updated quantity is written to the products table via PUT /api/admin/products/{id}. Row highlight: if the Inventory Count value for a row does not match the Shop Inventory quantity, the entire row is highlighted red and the Shop Inventory value is shown in red text — this flags a stock discrepancy between the physical count and the system record.',
    active: true,
    appliesTo: ['Inventory', 'Products'],
    category: 'Inventory',
  },
  {
    id: 'product_grid_auto_rows',
    name: 'Rule 25 — Product Grid: Auto-Expand Rows',
    description: 'The Product Grid component on live pages automatically shows ALL matching active products — there is no "Rows to Show" cap. As new products are added and assigned to a page or category, they appear in the grid immediately on the next page load without any editor changes required. The grid respects the columns setting (Desktop / Tablet / Mobile), the Category filter, and the Image Fit / Card Size / Gap / Padding settings. The "Rows to Show" field has been removed from the editor; the grid grows vertically to accommodate every product that matches the current filter. In the page editor, the preview shows a fixed 2-row placeholder to indicate the layout. Category Filter list in the Settings tab is automatically sorted A→Z so categories are easy to find.',
    active: true,
    appliesTo: ['Page Editor', 'Product Grid', 'Online Store'],
    category: 'Page Editor',
  },
  {
    id: 'export_supplier_csv',
    name: 'Rule 24 — Export Supplier CSV Format',
    description: 'Controls the column set exported by the "Export Supplier" button on the Products page. Current columns (Apr 2026): Code, Description, Brand, Category (Brand), Item Categories (Unit), Categories, Price (Retail), Average Cost, Cost Per Item, Pre Order Price, Barcode, Supplier, Car Class, Sales Account, Purchases Account. Qty (stock quantity) is intentionally excluded from the supplier export — it is an internal inventory figure not relevant to supplier ordering. Filename format: supplier-{supplier-name}-products-{date}.csv. The export respects the active supplier filter so you can export per-supplier by selecting a supplier first.',
    active: true,
    appliesTo: ['Products', 'Export'],
    category: 'Products',
  },
  {
    id: 'columns_per_viewport',
    name: 'Rule 34 \u2014 Columns Element: Per-Viewport Column Count',
    description: 'The Columns element supports independent column counts for Desktop, Tablet, and Mobile viewports. Desktop sets the actual number of child columns (1\u20134). Tablet inherits the desktop value if not explicitly set. Mobile defaults to min(2, desktop) if not set. Each setting is saved independently \u2014 changing mobile columns never affects the desktop layout. The renderer injects a scoped CSS \u003cstyle\u003e block with @media queries so the grid collapses correctly on real devices without relying on Tailwind breakpoint classes. Use Case: a 4-column desktop grid can show 2 columns on mobile (2\u00d72 layout) or 1 column (stacked) without any change to the desktop view. Applies to the Columns element in the Page Editor.',
    active: true,
    appliesTo: ['Page Editor', 'Columns', 'Online Store'],
    category: 'Page Editor',
  },
  {
    id: 'product_grid_mobile_cols',
    name: 'Rule 33 \u2014 Product Grid: Mobile = 1 Column',
    description: 'Forces all Product Grid elements across every page to display 1 column on mobile devices. On desktop, the grid uses its configured column count (e.g. 3 or 4). On tablet, it inherits the desktop value unless overridden. On mobile, this rule locks the column count to 1 so products stack in a single column and are not squeezed into multiple columns on small screens. Use the "Apply to All Pages" button to immediately update every Product Grid on every published and draft page. The setting is saved directly to each page\'s component data — no further page editing is required.',
    active: true,
    appliesTo: ['Page Editor', 'Product Grid', 'Online Store'],
    category: 'Page Editor',
  },
  {
    id: 'hero_image_display',
    name: 'Rule 29 — Hero Element: Full-Width Image Display',
    description: 'Hero elements are always rendered full-width (no left/right padding or auto margins) — they bleed edge-to-edge on every screen size. Image Display modes: Fill (cover — crops edges to fill canvas), Fit All (contain — shows complete image), Stretch (100%×100% — distorts to exact canvas size). Image Position: 3×3 grid (top-left to bottom-right) controls background-position. Height is set in px (desktop); on mobile/tablet the browser scales proportionally. The Layout Mode panel (Flow/Freeform) has been removed from Hero — it was non-functional. Text content (title/subtitle/buttons) is stacked and respects the Alignment setting (Left/Center/Right) in the Style tab.',
    active: true,
    appliesTo: ['Pages', 'Editor', 'Hero'],
    category: 'Editor',
  },
  {
    id: 'quote_auto_archive',
    name: 'Rule 28 — Quote Auto-Archive on Conversion',
    description: `When a Quote is converted to a Sales Order or Invoice via "Send to Sales Order" or "Send to Invoice" in the Actions menu: (1) The original Quote is automatically archived - it moves out of the active Quotes list and into the Archive. (2) The resulting Sales Order or Invoice stores the source Quote number as "sourceQuoteNumber". This reference is displayed on the document header as "Quote Ref: Q-XXXX", in the PDF, and as a small label under the document number in the Orders table. This creates a complete audit trail from Quote to Sales Order / Invoice. (3) Consolidating several Quotes onto ONE Invoice keeps that trail complete: each further Quote merged in via "Send to Invoice > Add to Existing" (Orders) or the Pre-Order Dashboard Send-to dropdown APPENDS its number to sourceQuoteNumber, so "Quote Ref:" reads "QR66126, QR66100, QR66131" rather than naming only the Quote that created the Invoice. (4) Every payment carried across from a Quote (Rule 50(1)) is stamped in its notes with "From Quote QR66xxx" on ALL carry-over paths - convert-to-new-Invoice and add-to-existing alike - so the Payments list on a consolidated Invoice shows which Quote each deposit came from. The stamp is applied once and is never duplicated by a re-merge.`,
    active: true,
    appliesTo: ['Orders', 'Quotes'],
    category: 'Orders',
  },
  {
    id: 'site_orders_stock_deduction',
    name: 'Rule 31 \u2014 Site Orders: Stock Deducted at Checkout',
    description: 'When a customer places an order on the website via /checkout, stock is immediately deducted from the product inventory at the time of order submission. This means Site Orders arrive in /admin/site-orders with stock already deducted. When you click "Send to Invoice" on a Site Order, the resulting invoice is created with stockDeducted=true so that the stock is NOT deducted a second time. Flow: Customer submits order \u2192 stock deducted immediately \u2192 order saved to data/checkout-orders.json \u2192 appears in Site Orders admin \u2192 "Send to Invoice" creates invoice (no re-deduction) \u2192 order status changes to Invoiced with invoice reference.',
    active: true,
    appliesTo: ['Online Store', 'Admin Invoices', 'Products'],
    category: 'Inventory',
  },
  {
    id: 'auto_preorder_on_oos',
    name: 'Rule 30 \u2014 Sold Out at Zero Stock (Pre-Order is Manual)',
    description: 'When a product\'s stock quantity reaches 0 (via invoice deduction, site checkout, POS sale, or direct inventory edit) the storefront shows it as Sold Out: QTY reads 0, the Add to Cart button is disabled, and it cannot be purchased. Selling out NEVER converts a product to Pre-Order. The Pre-Order flag is owned by the product record and is only ever set deliberately \u2014 it is not derived from the stock level, and restoring stock no longer clears it. Pre Order / Book Now is reserved for products genuinely offered as pre-orders \u2014 those show a "Book Now" button and route through /pre-orders instead of /checkout. IMPORTANT — Pre-Order checkout goes to Back Orders, NOT Invoices: when a customer books via /pre-orders, the submission is saved directly to the Back Orders list (/admin/backorders) so you can manage it like any other backorder (quote → sales order → invoice once stock arrives). You cannot invoice a client for stock you do not have — pre-orders sit in Back Orders until stock is received, then follow the normal fulfilment flow.',
    active: true,
    appliesTo: ['Online Store', 'Admin Invoices', 'Sales Orders', 'POS / Scanner', 'Products'],
    category: 'Inventory',
  },
  {
    id: 'sku_stats_include_archived',
    name: 'Rule 32 \u2014 SKU Sales History Includes Archived Invoices',
    description: 'When viewing the SKU Stats popup on the Inventory page (click any SKU), the Sales History table includes ALL invoices for that SKU \u2014 both active and archived. Archived invoices represent completed or cancelled sales that have been filed away from the main Orders view, but they are still part of the full sales record. Including them ensures the Total Units Sold, Total Revenue, and Invoice Count figures are accurate for the entire lifetime of the product. Flow: click SKU in Inventory \u2192 popup opens \u2192 GET /api/admin/products/sku-stats?sku= \u2192 all invoices (regardless of status) are scanned \u2192 Sales History table shows INV0001 onwards. This rule is always enforced \u2014 archived invoice data is never excluded from historical reporting.',
    active: true,
    appliesTo: ['Inventory', 'Admin Invoices', 'Sales Reports'],
    category: 'Invoices',
  },
  {
    id: 'sku_on_documents',
    name: 'Rule 38 — SKU Shown on All Documents',
    description: 'All Quotes, Sales Orders, and Invoices must display the item SKU as a separate column alongside the description. The SKU is extracted from the line item description (format: "SKU – Description"). This applies to: the document preview modal, the printed/emailed HTML document, the jsPDF download, and the create/edit modal line items table. The SKU column appears in indigo monospace font. If a line item has no SKU prefix, a dash is shown.',
    active: true,
    appliesTo: ['Quotes', 'Sales Orders', 'Invoices', 'Admin Orders'],
    category: 'Invoices',
  },
  {
    id: 'booking_retail_price',
    name: 'Rule 37 — Booking Uses Retail Price',
    description: 'All "Book for Next Shipment" booking pages display and submit the retail price (product.price) — never the cost price, pre-order price, or wholesale price. This applies to the booking confirmation page (/pre-orders) and any booking form across the site. The price shown to the customer when booking must always match the retail price displayed on the product page.',
    active: true,
    appliesTo: ['Online Store', 'Bookings', 'Products'],
    category: 'Pricing',
  },
  {
    id: 'site_search_live_dropdown',
    name: 'Rule 36 — Site Search Live SKU Dropdown',
    description: 'When a customer types in any site search bar (header search, /products page), results appear instantly as a live dropdown. Each result shows: product thumbnail, SKU (indigo mono), brand, title, price, and an orange "NEXT SHIPMENT" badge for pre-order items. Clicking a result navigates directly to the product page. If exactly one result matches, pressing Enter navigates directly. If 8+ results exist, a "See all results" link appears. This behaviour applies to the header search overlay and the /products page search bar.',
    active: true,
    appliesTo: ['Online Store', 'Header', 'Products Page'],
    category: 'Search',
  },
  {
    id: 'product_archive',
    name: 'Rule 35 — Product Archive',
    description: 'When a product is set to "Archived" status it is permanently removed from the website storefront, the Inventory page, all SKU dropdowns (Backorders, Worksheet, Orders), and any product grids. Archived products are not deleted — they are stored in a separate Product Archive (/admin/products/archive) where they can be viewed and unarchived if the supplier restocks the item in future. Use archiving when an item is discontinued or no longer available from the supplier. Archived products do NOT appear in stock counts, sales reports SKU lists, or any customer-facing page. To unarchive: go to /admin/products/archive → find the product → click Unarchive → set status back to Draft or Active.',
    active: true,
    appliesTo: ['Products', 'Inventory', 'Online Store', 'Back Orders', 'Worksheet'],
    category: 'Products',
  },
  {
    id: 'media_editor',
    name: 'Rule 39 — Media Library Image Editor',
    description: 'Enables the Image Editor panel inside the Media Library (/admin/media). When ON: every image in the library shows an Edit button (hover overlay on grid, inline on list view). Clicking Edit opens a slide-in drawer with: full image preview + pixel dimensions, a link to the Photo Editor (/admin/photo-editor), aspect ratio crop presets (Original / 1:1 / 4:3 / 16:9) using canvas center-crop, custom pixel size inputs (width × height), Apply & Save (canvas crop → upload to R2 → new URL), Where Used scanner (scans Products + Pages and lists every location this image appears), and Sync to Website button (POST /api/admin/media/sync) which replaces the old URL with the new URL across all products (imageUrl + images array) and all pages (components JSONB) simultaneously. Multi-select: when multiple files are selected the toolbar shows a batch Edit Image button. The sync ensures that a single crop/resize operation immediately updates every product image and page component that references the original URL — no manual re-assignment required.',
    active: true,
    appliesTo: ['Media Library', 'Products', 'Pages'],
    category: 'Admin UI',
  },
  {
    id: 'category_box_two_line',
    name: 'Rule 18 — Category Box Two-Line Text Display',
    description: 'Category cards on the Categories admin page display the full category name across up to two lines. Previously, long names were truncated with an ellipsis (…) making them unreadable. With this rule active: the label area at the bottom of each card grows to accommodate two lines of text — no name is cut off. Card image height is set to h-28 to compensate. Applies to the Categories grid at /admin/categories.',
    active: true,
    appliesTo: ['Categories'],
    category: 'Admin UI',
  },
  {
    id: 'element_background_image',
    name: 'Rule 40 — Page Elements: Background Image',
    description: 'Enables a Background Image on three Page Editor elements: Content Block, Columns, and Divider/Rule. Each element\'s properties panel shows a "Background Image" section below the existing settings. Controls: Background Image (pick from Media Library or upload directly), Image Fit (Cover — fills and crops, Contain — shows full image, Stretch, Original size), Image Position (9 presets: Centre, Top, Bottom, Left, Right, and all four corners), Dark Overlay slider (0–100%) — a transparent black layer placed above the background image and below the content, ensuring text remains readable over busy photos. The overlay is a position:absolute div; the content is positioned above it via z-index. All three elements use position:relative on the outer container when a background image is set, so the overlay clips correctly to the element bounds (including any border-radius). Applies to: Content Block, Columns, and Divider/Rule elements in the Page Editor.',
    active: true,
    appliesTo: ['Page Editor', 'Content Block', 'Columns', 'Divider'],
    category: 'Page Editor',
  },
  {
    id: 'item_category_brand',
    name: 'Rule 41 — Item Category (Brand)',
    description: 'Defines how Category (Brand) is used across the system. Category (Brand) is the Sage accounting category linked to a product\'s brand name (e.g. NSR, Carrera, Slot.it). It maps directly to the Sage Category field in CSV exports. In the Worksheet "Update Product Information" modal, selecting a Category (Brand) automatically auto-fills the Sage Sales Account and Sage Purchase Account for that product row — these mappings are configured via the "Brand Accounts" button in the modal header. Category (Brand) is stored in the products table as the categoryBrands JSONB column and appears in the Sage Accounts card on the Edit Product page.',
    active: true,
    appliesTo: ['Worksheet', 'Products', 'Sage Accounts', 'CSV Export'],
    category: 'Products',
  },
  {
    id: 'header_typography',
    name: 'Rule 43 — Header Typography & Fonts',
    description: 'Full font customisation for the site header navigation. Settings are configured in Edit Header → Typography card. Nav Font Family: choose from 21 fonts including system defaults (System Default, Arial, Georgia), Google Sans-Serif fonts (Inter, Roboto, Open Sans, Lato, Montserrat, Poppins, Nunito, Raleway, Work Sans, Oswald), Serif fonts (Playfair Display, Merriweather, Lora), and Display/Handwritten fonts (Bebas Neue, Anton, Dancing Script, Pacifico, Lobster). Google Fonts are loaded on-demand via the Google Fonts API (display=swap). Font Size: 10–32px slider (default 14px). Font Weight: Regular (400), Medium (500), Semi-Bold (600), Bold (700). Hover Color: any color picker value (default brand red #ef4444). Hover Effect: Color Change (text switches to hover color), Underline (colored underline), Background (translucent highlight behind link), Bold (text weight becomes 700 + hover color). All settings stored in the header object in site-settings.json under navFontFamily, navFontSize, navFontWeight, navHoverColor, navHoverEffect. Applied to all desktop nav links, mobile nav links, and the Editor link if admin is logged in.',
    active: true,
    appliesTo: ['Header', 'Navigation', 'Typography'],
    category: 'Header',
  },
  {
    id: 'item_category_unit',
    name: 'Rule 42 — Item Category (Unit)',
    description: 'Defines how Item Category (Unit) is used across the system. Item Category (Unit) is the Sage item category that represents the product\'s unit type (e.g. Accessories, Axle, Body Kit, Brushings, Controllers, Decals, Gear). It maps to the Sage Unit field in CSV exports. In the Worksheet "Update Product Information" modal, the Item Category (Unit) column is populated from the inventory item categories list — the same options available on the Products admin page under Sage Accounts → Item Categories (Unit). Selecting an item category here updates the product\'s itemCategories JSONB column. On the Products admin Edit page, Item Categories (Unit) appears in the Sage Accounts card.',
    active: true,
    appliesTo: ['Worksheet', 'Products', 'Sage Accounts', 'CSV Export'],
    category: 'Products',
  },
  {
    id: 'preorder_dashboard_image_upload',
    name: 'Rule 43 — Pre-Order Dashboard: Image Upload',
    description: 'Controls image upload behaviour on the Pre-Order Dashboard cards. Three methods are supported: (1) Click the image zone to open a file browser. (2) Hover over the image zone and press Ctrl+V to paste an image from clipboard. (3) Drag an image file or URL from anywhere and drop it onto the image zone. Size toggle (S / M / L) appears on hover to resize the image zone — S = compact (144px), M = medium (208px), L = large (288px). Hover over an existing image to reveal Replace and Remove buttons.',
    active: true,
    appliesTo: ['Pre-Order Dashboard'],
    category: 'Admin UI',
  },
  {
    id: 'payments_record_payment_only',
    name: 'Rule 44 — Payments Recorded via Record Payment Only',
    description: `All payments against an invoice are captured exclusively through the Record Payment action (Orders → invoice row → Actions → Record Payment). Each submission is appended to the invoice's payments[] history array (date, amount, method, reference) and the invoice's amountPaid, creditApplied and overpaymentCredit fields are updated cumulatively — never overwritten. No other flow (Create Invoice, Edit Invoice, line-item changes, PATCH from other pages) writes to amountPaid. Flow: open Record Payment → enter amount/method/reference → save → payment appended to history → amountPaid recalculated as the sum of all payments + credit applied. The invoice list, invoice detail/print view, and the customer's Order History page all read from this single source of truth to show the Balance Due / Outstanding amount (red "Due R..." badge) or a green "Paid" badge once the outstanding balance reaches zero. The Payment Method / Amount / Payment Method 2 / Amount fields have been removed from the Create/Edit Quote, Sales Order and Invoice form — these documents no longer capture or display payment information; Status is the only field remaining in that row. Payment recording happens solely after the fact via Record Payment.`,
    active: true,
    appliesTo: ['Admin Invoices', 'Customer Payments', 'Customer Account'],
    category: 'Invoices',
  },
  {
    id: 'payments_carry_over_and_consistent_output',
    name: 'Rule 45 — Payments Carry Over on Conversion & Match Across View/Print/Download/Email',
    description: `(1) Carry-over on conversion: when a Quote is converted to a Sales Order or Invoice ("Send to Invoice" / "Send to Sales Order"), any amountPaid, creditApplied, overpaymentCredit, payments[] history and depositPaid already recorded against the source Quote (via Record Payment) are copied onto the new document so deposits/payments taken on the quote are immediately reflected — they are never lost or re-requested. (2) No manual deposit/payment entry: the Create/Edit Quote, Sales Order and Invoice modal has no manual "Deposit Paid" or payment-amount input for standard documents — Amount Paid, Credit Applied and Balance Due are read-only, sourced entirely from Record Payment (Rule 44). The only exception is Pre-Order Deposit quotes (preOrderDeposit flag), where the deposit amount is auto-computed from Deposit % — that feature is unrelated and untouched. (3) Consistent output everywhere: the View modal, Print, Print & Email, Email, and Download (PDF) for a document must all show the same Amount Paid, Credit Applied and Balance Due (or omit them and show "PAID IN FULL" / no balance row when fully settled) — computed from the same fields (amountPaid, creditApplied, depositPaid) using the same "whichever is larger of amountPaid/depositPaid, plus creditApplied" rule to avoid double-counting a deposit that has since been folded into amountPaid via Record Payment. If a future field is added to the totals block, it must be added to all four output paths (generateDocHTML for view/print, doEmail, doDownload/PDF, and the React preview) — not just one.`,
    active: true,
    appliesTo: ['Admin Invoices', 'Customer Payments', 'Customer Account'],
    category: 'Invoices',
  },
  {
    id: 'document_totals_block_order',
    name: 'Rule 46 — Document Totals Block: Fixed Row Order & Colours',
    description: `Every Quote, Sales Order and Invoice — including Pre-Order Deposit quotes — renders one single totals block in this fixed order: Subtotal, Discount, Shipping, TOTAL, Deposit Due / Deposit Paid, Credit Applied, the individual payment lines, Amount Paid, Deposit Still Due (Pre Order Deposit part-paid), BALANCE ON ARRIVAL / BALANCE DUE. When more than one payment has been recorded, each payment is itemised on its own indented line (date · method, negative amount) directly above the Amount Paid row, which continues to show the cumulative total — a single payment is not itemised because it repeats the Amount Paid row. The deposit row always sits between TOTAL and the balance row — never below the balance. Colours are fixed: TOTAL is a dark navy bar (#1f2937) with white bold text, the deposit row is a RED bar (#dc2626) with white bold text, and the balance row is an orange bar (#ea580c) with white bold text. Pre-Order Deposit docs have no separate layout — the only thing that differs is the document title ("PRE ORDER DEPOSIT") and that the deposit amount is auto-computed from Deposit % rather than entered. There are no "Full Order Total", "DEPOSIT DUE", "% Deposit Payable", "BALANCE ON DELIVERY" or "BALANCE DUE ON ARRIVAL" variants. Rows are omitted when their value is zero. Per Rule 45(3) this block must be identical across all four output paths — the React preview (DocumentBody), Print / View (generateDocHTML), Email (doEmail) and Download PDF (jsPDF footRows + didParseCell) — so any change to the order or colours must be made in all four.`,
    active: true,
    appliesTo: ['Admin Invoices', 'Admin Quotes', 'Admin Sales Orders'],
    category: 'Invoices',
  },
  {
    id: 'petty_cash_cash_book',
    name: 'Rule 47 — Petty Cash: Cash Book & Running Balance',
    description: `Accounting → 💵 Petty Cash is a cash book for controlling the physical cash float, stored in the data/petty-cash.json blob via /api/admin/petty-cash (GET list newest-first, POST add, PATCH edit, DELETE ?id=…). Every entry is { date, type: 'in' | 'out', description, category, reference, amount } and the amount is ALWAYS stored positive — direction lives only in the type field, so a sign error can never corrupt the balance. Cash In records money put into the tin (float top-ups, cash banked to the float); Cash Out records money taken out (fuel, courier, refreshments, stationery, parking, staff, banking, etc.). Balance on Hand = total Cash In − total Cash Out, and the card turns red with an "Overdrawn — float needs a top-up" note when it goes negative. The table is a proper cash book — Date, Description, Category, Reference/Received By, Cash In, Cash Out, running Balance — where the running balance is computed over EVERY entry in chronological order (date, then createdAt), never just the visible rows, so filtering by type or category still shows the true balance after each movement. The footer separately reports the net for the filtered view and the true balance on hand, so the two are never confused. Filters are All / Cash In / Cash Out plus a category dropdown that lists the ten defaults merged with any category already used by an existing entry. Entries are editable in place (the ✏ Edit button reloads the form) and deletable. Amounts are single-currency ZAR in the standard R1 000.00 spacing format. The tab has TWO views, toggled in the toolbar: 📒 Cash Book (everything above) and 🧾 Invoice Cash (Rule 48).`,
    active: true,
    appliesTo: ['Accounting', 'Petty Cash'],
    category: 'Payments & Credits',
  },
  {
    id: 'petty_cash_invoice_cash_import',
    name: 'Rule 48 — Petty Cash: Invoice Cash Payments & Booking',
    description: `Accounting → Petty Cash → 🧾 Invoice Cash lists every payment recorded against an invoice with Payment Type = Cash, and lets those payments be booked into the cash book. WHERE THE DATA COMES FROM: exactly the same fields the Orders list "Payment Type" column reads — payments[] is the source of truth per Rule 44 (an entry counts when its paymentMethod matches and amountPaid > 0.005), and the flat paymentMethod / paymentMethod2 pair is ONLY read for legacy docs that have no payment history at all. ARCHIVED INVOICES ARE INCLUDED — only cancelled ones are excluded. This differs deliberately from the Statistics tab: archiving is a filing action and does not un-receive the money, so excluding archived docs would hide most of the cash ever taken in. Archived rows carry an "archived" marker beside the invoice number. A method counts as cash when it matches /^cash\\b/i — so "Cash", "Cash Deposit" and "cash payment" all qualify, but "Cashback" does not. LEGACY SPLIT-PAYMENT GUARD: when method 1 is Cash but paymentMethod1Amount is blank, the full amountPaid is used ONLY if there is no second method — if a second method exists, the cash amount is treated as zero rather than booking the other method's money as cash. MISSING-AMOUNT FALLBACK: a doc that carries a cash method but never recorded an amount at all (amountPaid absent, no paymentMethod1Amount, no payments[]) counts for its full document total, but ONLY when its status is paid and there is no second method. Docs written before Rule 44 removed the payment fields from the invoice form kept the Cash label without a figure, and reading those as R0.00 hid real cash. An amountPaid of exactly 0 is NOT treated this way — that means settled by credit, not cash. This matches how the Statistics tab and the Events report already read the same docs. THE VIEW: four cards (Total Cash Received, Cash Payments count, Invoices count, Not Yet in Cash Book), a chip strip listing every distinct invoice number paid with cash, and a table of Date, Invoice #, Client, Payment Type, Amount and Cash Book status. Search is a From/To date range plus a text box matching invoice number or client name; the cards and footer always reflect the FILTERED view. BOOKING IS OPT-IN, never automatic — cash taken on an invoice does not necessarily go into the physical petty cash tin, so the operator decides. "↓ Book" books one payment; "↓ Book N to Cash Book" books every unbooked payment in the current filtered view. Booked payments become Cash In entries with category "Invoice Cash" and reference = the invoice number, so they flow into Balance on Hand. IDEMPOTENCY: every payment carries a sourceId (\`docId:paymentIndex\`, or \`docId:m1\`/\`docId:m2\` for legacy docs) which is stored on the petty cash entry. POST { action: 'import' } skips any sourceId already booked and reports { imported, skipped }; a single POST carrying a duplicate sourceId returns 409. The same cash therefore can NEVER be booked twice, however many times the button is pressed. Deleting an imported entry releases its sourceId so the payment can be booked again.`,
    active: true,
    appliesTo: ['Accounting', 'Petty Cash', 'Admin Invoices'],
    category: 'Payments & Credits',
  },
  {
    id: 'quote_to_supplier_order',
    name: 'Rule 49 — Quote → Supplier Order',
    description: `Quotes (and Pre Order Deposit quotes, which are Quotes) carry an "Add to Supplier Order" tick box directly beneath the Pre Order Deposit tick box. It exists ONLY on Quotes — Sales Orders and Invoices never show it, because a supplier order is raised to BUY stock, which happens before the customer document is committed. Ticking it reveals a Supplier dropdown (from data/supplier-network.json) and a choice of target: "Create New Supplier Order", which takes an editable name defaulting to "Supplier – DD/MM/YYYY", or "Add to Existing Supplier Order", which lists only that supplier's currently open orders with their line counts and is disabled when the supplier has none. Nothing is sent while the box is being configured — the push happens on Save, and Save is blocked with an error if no supplier is chosen or the quote has no line items. ON SAVE every line on the quote is POSTed to /api/admin/backorders carrying supplierId, supplierName, supplierOrderRef, supplierOrderName, the quote number and source 'quote-supplier-order'. PRICE: the line's cost price is used where it has one, falling back to the unit price — a supplier order is a purchasing document, so it must never carry retail. WHAT MAKES AN ORDER DISCRETE: backorder lines are grouped on /admin/suppliers by supplierName PLUS supplierOrderRef, so two orders raised for the same supplier stay separate accordions with their own names, Send to Worksheet and Download Order buttons. Legacy lines that carry no ref fall into that supplier's default unnamed order exactly as before, so nothing already in the system moves. NO DOUBLE SENDING: the quote is stamped supplierOrderSent once the lines land, the tick box locks and reads "✓ Sent to Supplier Orders", and re-saving or re-opening the quote will not push the lines again. If any line fails to post, the stamp is rolled back and the modal reports the failure instead of closing, so the send can be retried cleanly. DELETING AN ORDER: every supplier order accordion on /admin/suppliers carries a red Delete button next to Send to Worksheet and Download Order. It opens a confirm modal naming the order and its line count, and on confirm DELETEs /api/admin/suppliers/orders with a body of { ids, ref }. The ids are the backorder lines the accordion is currently showing, so exactly the lines on screen are removed and anything added since the page loaded is never caught. When the order carries a ref, supplierOrderSent / supplierOrderRef / supplierOrderName / supplierOrderSupplier are cleared on any quote stamped with it, so that quote can be sent to a supplier order again. Stock, pre-orders and customer documents are untouched. PRE-ORDER DASHBOARD SENDS: 'Send to Supplier Order' on /admin/preorder-dashboard/[supplier] stamps a fresh supplierOrderRef and a supplierOrderName of 'Supplier – DD/MM/YYYY' on every line it posts, so each send lands as its own discrete order rather than merging into the supplier's default group.`,
    active: true,
    appliesTo: ['Admin Quotes', 'Supplier Orders', 'Back Orders'],
    category: 'Orders',
  },
  {
    id: 'preorder_dashboard_doc_relink',
    name: 'Rule 51 — Pre-Order Dashboard: Cards Follow the Document',
    description: `A Quote covers every SKU the customer reserved, but on the Pre-Order Dashboard that is one customer entry per card, each carrying its own linkedDocId / linkedDocNumber and showing it as the chip beside Send to. WHEN A QUOTE IS CONVERTED, ALL OF ITS CARDS MOVE TOGETHER: sending a Quote to an Invoice from any card — "Add to Existing Invoice" or "Create New Invoice" — re-points every dashboard entry on that Quote to the resulting Invoice, not only the card whose dropdown was used. Otherwise the customer's other cards keep showing a Quote number for a Quote that has already been archived into the Invoice, while its lines sit on that Invoice. The relink runs server-side via /api/admin/preorder-dashboard/relink over the WHOLE blob, not just the supplier page on screen, because one Quote can span suppliers; entries are matched on linkedDocId and fall back to linkedDocNumber for entries saved before the id was stored. Cards already rendered are updated through a window event rather than a reload, so unsaved edits on other cards are not discarded. WHAT DOES NOT RELINK: adding a single card's line to an existing document is not a conversion — only that entry links. A Quote that is still open keeps its own number on every card; only an archived (converted) Quote resolves forward. RESOLVING HISTORIC LINKS: the forward pointer from a Quote to the Invoice that absorbed it is the Invoice's sourceQuoteNumber, which under Rule 28 names every Quote merged in, so a consolidated Invoice resolves all of its Quotes. Where one Quote number somehow appears on more than one Invoice the entry is left alone and reported rather than guessed at.`,
    active: true,
    appliesTo: ['Pre-Order Dashboard', 'Admin Quotes', 'Invoices'],
    category: 'Orders',
  },
  {
    id: 'site_order_invoice_reallocation',
    name: 'Rule 52 — Site Orders: Re-Allocate to a Different Invoice',
    description: `A Site Order stays re-pointable after it has been invoiced. The Send to Invoice button remains on the row once the order is Invoiced, where it reads "Change Invoice", and once it is Cancelled; only Archived orders lose it. The picker offers Create New Invoice or any of that client's open invoices EXCEPT the one the order already sits on. CHOOSING A TARGET MOVES THE ORDER: its line items are pulled off the invoice they were on and placed on the chosen one, and the order's invoiceRef is re-pointed. Lines raised from a Site Order are stamped with sourceOrderId so they can be found again; invoices raised before the stamp existed are matched on line description instead, one line per ordered item. A move always asks first — the picker opens even when the client has no other invoices — and names the invoice the lines are leaving. AN EMPTIED INVOICE IS BINNED: if the move leaves the old invoice with no lines and it has taken no money (no amountPaid, creditApplied, depositPaid or payment history) it is deleted to the Invoice Bin, where it can be restored. An invoice that HAS taken money is left in place, empty, to be dealt with by hand. The new invoice number is worked out before the detach, so a binned number is never reused. STOCK DOES NOT MOVE. Under Rule 31 a site order's stock is deducted at checkout and held by the ORDER, not by the invoice it happens to be attached to, so shuffling lines between invoices touches no inventory: these PATCHes carry skipStockAdjust (a request-only hint, never persisted) so the document layer leaves stock alone, and new invoices carry stockAlreadyReserved as before. This is also why "Add to Existing" no longer deducts on top of the checkout deduction. THE ONE EXCEPTION is an order that was Cancelled AND had its stock restored: invoicing it again has to take that stock back out. /api/checkout is PATCHed with deductStock, which re-checks availability first and refuses with a 409 naming the shortfall when the items have since been sold elsewhere, and the stock is handed straight back if the invoice then fails to create. The picker warns with a blue banner before this happens.`,
    active: true,
    appliesTo: ['Online Store', 'Admin Invoices'],
    category: 'Orders',
  },
  {
    id: 'customer_saved_addresses_to_contact',
    name: 'Rule 53 \u2014 Customer Saved Addresses vs the Contact Address',
    description: `A customer's address lives in TWO separate stores and they are deliberately not the same thing. (1) SAVED ADDRESSES — what the customer types into Account → Saved Addresses in their own back office. Stored in data/addresses.json, one row per address, keyed by customerId, using the field names address1, address2, city, state, zip, country, phone, isDefault. These are the customer's real physical addresses. (2) THE CONTACT ADDRESS — the single address on the contact record in data/contacts.json, fields addressStreet, addressCity, addressProvince, addressPostalCode, addressCountry. This is the address invoices, quotes, statements and the Contacts card autofill from. THE CONTACT ADDRESS IS OFTEN NOT A HOME ADDRESS. It is frequently the Courier Guy kiosk, PUDO locker or PostNet branch the admin captured to match the customer's delivery preference — a contact showing K2K with a Courier Guy branch as its street address is correct, not stale data. That is why the sync is FILL-ONLY AND NEVER OVERWRITES. src/lib/customer-address-sync.ts mirrors a customer's DEFAULT saved address onto their contact ONLY when the contact has no address at all; it runs from all three account address routes (POST /api/account/addresses, PUT and DELETE /api/account/addresses/[id], POST /api/account/addresses/[id]/default) and is non-fatal — the customer's address is already saved before it runs, so a failure there must never fail their request. Contacts are matched to customers by customerId first, then by email, which is how the rest of the app links the two stores. When the contact already has an address, the customer's saved addresses are instead shown READ-ONLY on the admin Contacts card under "Saved Addresses — entered by the customer" (fed by GET /api/admin/contact-addresses, admin-session gated), default first, each with a "Use" button. Pressing Use is the only path that overwrites the contact address — a human decides, never the code. An address already on the contact shows "✓ In use" instead of a button. PATCH /api/admin/contacts/[id] falls back to an email lookup and then creates the row, so Use also works on a virtual contact merged in from customers.json by GET. Before this rule, nothing on the admin side read data/addresses.json at all, so an address a customer entered themselves was invisible to admin forever.`,
    active: true,
    appliesTo: ['Admin', 'Customer Account', 'Contacts'],
    category: 'System',
  },
  {
    id: 'customer_preferred_shipping',
    name: 'Rule 54 \u2014 Customer Preferred Shipping',
    description: `The customer chooses how their orders ship, in their own back office at Account → Saved Addresses → Preferred Shipping, and that choice prints on the invoice. THERE ARE EXACTLY SIX OPTIONS and they live in ONE place — SHIPPING_OPTIONS in src/lib/shipping-options.ts. RAM — Door to Door; RAM — Door to PostNet (needs a branch); Courier Guy — Kiosk to Kiosk; Courier Guy — Door to Door (flagged "More expensive" to the customer); Courier Guy — Door to Door with Insurance; Courier Guy — Kiosk to Kiosk with Insurance. The customer picker, the admin Contacts card and the admin Edit Customer form all render that one array, so a label can never drift between what the customer chose and what prints on the invoice — never hard-code these strings anywhere else. THREE OPTIONS REQUIRE A BRANCH: both Kiosk to Kiosk options need a Courier Guy Branch, and RAM — Door to PostNet needs a PostNet Branch. requiresBranch is set on those three, and each carries its own branchLabel and branchPlaceholder so the customer picker, the admin Edit Customer form and the validation error all name the right depot instead of hard-coding "Courier Guy". A branch choice with no branch is refused by PUT /api/account/shipping-preference and by the admin Edit Customer form, and the customer picker holds the save until the branch is typed rather than saving a preference the invoice cannot use. Switching between options with DIFFERENT branch labels clears the stored branch — a PostNet branch must never print as a Courier Guy one. shippingLabel(id, branch) is the single formatter: it returns the option label with the branch appended in brackets for branch options. Switching away from a branch option clears the stored branch so a stale one never prints. THE CUSTOMER PICKER GROUPS OPTIONS BY CARRIER using CARRIER_HEADINGS in the same file — RAM's group is headed "RAM Shipping" with the note "Min shipping rate R87.67 for box size 40 x 30 x 20 — Economy Service (ES)", so the customer sees the minimum before choosing. THE PICKER AUTOSAVES — there is no Save button. Choosing an option PUTs immediately; the branch field debounces 800ms. Storage is preferredShipping + courierGuyBranch on the customer record in data/customers.json, mirrored onto the contact in data/contacts.json by syncShippingPreferenceToContact. That mirror DOES overwrite, unlike the address sync in Rule 53, and deliberately: only the customer sets this field, so there is no admin-captured value to protect. Both fields must stay in the PATCH allowedFields whitelist in /api/admin/contacts/[id] or an admin edit saves and silently vanishes on reload. ON THE INVOICE: THESE SIX ARE NOT MENU ENTRIES IN THE SHIPPING DROPDOWN — that keeps its own Pudo / network courier / Collection / Other list. Selecting a client in the Create Invoice client autofill prefills the shipping method from their preference, but ONLY when no method has been chosen on that document yet — a method already set is never overwritten. Because the prefilled label is not one of the dropdown's own entries it is rendered as a single extra option, or the select would show blank. When the document differs from the client's preference a blue "Client prefers" row appears under the shipping line with the preference and a Use button, so the difference is visible rather than silent. From there it rides the existing shippingMethod field, which already prints on the invoice HTML, the emailed copy and the PDF. The preference is also shown on the admin Contacts card and is editable in the Edit Customer form for orders taken over the phone. Preferred Shipping is SEPARATE from the older Delivery Options tick boxes (deliveryDoorToDoor / deliveryKioskToKiosk / deliveryPudoLocker / deliveryPostnetAramex), which stay as they are — those are broad admin tags, this is the one specific method that prints.`,
    active: true,
    appliesTo: ['Customer Account', 'Admin Invoices', 'Contacts'],
    category: 'System',
  },
  {
    id: 'specials_slider',
    name: 'Rule 55 — Latest Arrivals & Specials Sliders: Product Status Toggles',
    description: `Latest Arrivals and Specials are two homepage product sliders, each on its own separate list — they never interfere. Flow: Product Edit → Product status → 🆕 Latest Arrivals or 🏷️ Specials toggle → saves immediately (not on Save) → the product is upserted into its blob (data/latest-arrivals.json or data/specials.json: sku, title, image, price, quantity, productId, addedAt) via /api/admin/latest-arrivals or /api/admin/specials → switching the toggle OFF removes that entry. Two ways in for Latest Arrivals: the Product Edit toggle, and the Pre-Order Dashboard's “🆕 Send to Latest Arrivals” button, which resolves the real product row by SKU so the card's quantity is live Inventory stock and NOT the dashboard's own reservation-slot count. The dashboard tracks its own sentToLatestArrivals flag so the button reads “🆕 In Latest Arrivals” after a reload — that field must stay in the PATCH allowedFields whitelist in /api/admin/preorder-dashboard/[id], or the flag saves and silently vanishes. Specials has one way in only, the Product Edit toggle. A third way in for Latest Arrivals is the Worksheet's “Latest Arrivals” button, which sends every SKU row on the sheet in one go as an array to ?mode=merge: each row is upserted by SKU and the rest of the slider is left alone, so a Worksheet send can never wipe cards added one at a time from the Pre-Order Dashboard or a Product Edit toggle. An existing SKU keeps its id and its place in the running order and has its price, qty, image and addedAt refreshed (which restarts its Days Visible clock); a new SKU is appended. Without ?mode=merge an array still REPLACES the whole blob. A verification modal then lists what the blob actually holds, with a ✕ per row to pull one straight back out. ARRIVING REMOVES FROM LANDING SOON: every route into Latest Arrivals — Worksheet, Pre-Order Dashboard and the Product Edit toggle — clears that SKU from data/landing-soon.json, because stock that has landed is no longer on its way. Landing Soon has no expiry of its own (Days Visible 0), so without this an arrived item would sit on the pre-arrival slider until somebody took it off by hand. The Worksheet never adds to Specials. An item sent to Latest Arrivals has landed, so it is no longer a pre-order and leaves the Pre-Order Dashboard list — hidden, never deleted: its customers and document links stay, a search still finds it, and the toolbar's “🆕 Show arrived (N)” button brings the hidden items back. The Page Editor has matching "Latest Arrivals" and "Specials" slider elements that read /api/latest-arrivals and /api/specials. Both merge live stock quantities from the products table; /api/specials also re-reads title, price, Discount % and image, so the card always reflects the current product. Each element shows exactly the products with its toggle switched ON — there is no manual product picker. Card images are never trusted from the blob snapshot alone: flipping the toggle before an image finishes uploading stores an empty imageUrl, so /api/specials resolves the image from the product's own image_url / images[0] when the stored one is blank or a data: URL. Deleting a product does not leave a phantom Specials card — /api/specials drops any entry whose SKU no longer matches a product row — but the blob entry is only removed by the toggle or the admin DELETE, so restoring a product under the same SKU brings its special back. COST PRIVACY: on R66Slot compareAtPrice is the internal Average Cost, not a "was" price — the toggles never send it and all three public feeds strip it, so it can never reach the storefront. Differences between the two, both intentional: (1) Days Visible defaults to 30 on Latest Arrivals and 0 on Specials, where 0 means never expire — a special stays up until the toggle is switched off; (2) Specials cards show the retail price struck through, the discount % and the discounted price (Rule 56); Latest Arrivals cards show a single plain price. Chasecar items cannot be added to Latest Arrivals (or Landing Soon, Rule 57); Specials has no such exclusion. LOOPING: with Slider Auto Speed above 0, a slider only glides and loops once one set of cards is wider than its row (re-measured on resize). Until then it sits still and shows each card once — it never renders the duplicate set that the seamless loop needs, so a short slider can never show a card twice. All three sliders render through one shared component (ProductSliderLive on the live site, one shared case in the editor canvas) so their layout, colours and settings can never diverge — any change to one must be made in the shared component, and each element type must stay registered in all six places: lib/pages/schema.ts, the editor COMPONENT_DEFAULTS, the r66-editor sidebar library, rendered-component.tsx, editor-properties-panel.tsx and component-renderer.tsx.`,
    active: true,
    appliesTo: ['Page Editor', 'Products', 'Online Store'],
    category: 'Page Editor',
  },
  {
    id: 'product_retail_discount',
    name: 'Rule 56 — Product Retail Discount %',
    description: `Product Edit → Pricing (Rand) has a Discount field: a % box and the resulting rand price, two-way bound (type a % and the price fills in, or type a price and the % back-fills). The Price field above it ALWAYS stays the full retail figure — it is never overwritten by the discount. The discounted price is derived as price × (1 − discountPct/100), so the original retail is never lost and the discount can be cleared back to 0 at any time. Stored in products.discount_pct (self-healing ALTER TABLE on product save, and once per process in /api/specials so the slider works before any product is saved). handleSave and doAutosave both always send discountPct as a number, never null, because the PUT route COALESCEs nulls and a null would silently keep the previous discount. Where it shows: the Specials slider card renders three lines — retail price struck through, the discount % (e.g. -10%), and the discounted price. /api/specials re-reads price and discount_pct from the products table on every request, so changing a product's Discount % updates the slider immediately with no need to toggle Specials off and on. A Specials card with no Discount % shows a single plain price — there is no compareAtPrice fallback on R66Slot (compareAtPrice is the internal Average Cost). The Specials element's Colours section has its own Discount % and Discounted Price pickers (defaults #f59e0b and #22c55e). WHERE THE DISCOUNT APPLIES: the Specials slider, the Page Editor product grid and the store product page /product/{id} all show retail struck through, the -% and the discounted price, and Add to Cart from the grid or product page puts the DISCOUNTED price in the cart, so checkout and the order charge what the customer was shown. The grid and product page compute it with sellingPrice() in src/lib/retail-discount.ts (same rounding as the Specials card). The product page never shows compareAtPrice — on R66Slot that is the internal Average Cost. Other listings (/products, collections, brand pages) still show full retail.`,
    active: true,
    appliesTo: ['Products', 'Page Editor', 'Online Store'],
    category: 'Page Editor',
  },
  {
    id: 'landing_soon_slider',
    name: 'Rule 57 — Landing Soon Slider & Product Status Toggle',
    description: `Landing Soon is the pre-arrival slider — stock that is on its way but has not landed yet. It works like Latest Arrivals (Rule 55) on its own separate list; Latest Arrivals, Landing Soon and Specials are three independent blobs that never interfere. Three ways in, all writing data/landing-soon.json via /api/admin/landing-soon: (1) Product Edit → Product status → 🛬 Landing Soon toggle → saves immediately (not on Save) → upserts the product → switching OFF removes that entry; (2) Pre-Order Dashboard item → “🛬 Send to Landing Soon” button, which snapshots the dashboard's remaining slots as the card qty (the item has not landed, so it has no Inventory stock) and sets sentToLandingSoon on the card so the button reads “🛬 In Landing Soon” after a reload — that field must stay in the PATCH allowedFields whitelist in /api/admin/preorder-dashboard/[id]. (3) Worksheet → “Landing Soon” button, the pre-arrival twin of the Worksheet's Latest Arrivals button: it sends every SKU row on the sheet as an array to ?mode=merge, which upserts each row by SKU and leaves the rest of the slider alone, and opens the same verification modal. Without ?mode=merge an array still REPLACES the whole blob. Entries leave this slider three ways: the toggle, the modal's ✕, or the SKU being sent to Latest Arrivals, which drops it automatically (Rule 55) — it has landed, so it is no longer on its way. The snapshot qty is the worksheet's incoming qty because the stock has not landed and Inventory is still 0; where the SKU is on the Pre-Order Dashboard, /api/landing-soon overrides it with the remaining slots anyway. The Page Editor "Landing Soon" slider element reads /api/landing-soon, which merges live price and image from the products table. QUANTITY IS THE EXCEPTION: where the SKU is on the Pre-Order Dashboard, the card's qty is the dashboard's remaining slots, NOT products.quantity. The formula is the one the dashboard prints as "(N in stock)" — minOrderQty > 0 ? max(0, minOrderQty − total reserved customer qty) : extraQty — duplicated in dashboardAvailableQty() in /api/landing-soon and the inStock const in admin/preorder-dashboard/[supplier]/page.tsx, so the two must stay in step. Pre-arrival stock has no inventory yet, so reading products.quantity would show every card as sold out while the dashboard still had slots open. Where the same SKU appears on more than one dashboard item, the highest availability wins. An entry with a dashboard match but no product row is kept (pre-order stock legitimately has no product row until the shipment lands); only an entry missing from BOTH sides is dropped. A SKU not on the dashboard falls back to products.quantity. Days Visible defaults to 0 (never expire) — incoming stock stays up until the toggle is switched off, usually once the shipment lands and it moves across to Latest Arrivals. Cards show a single plain price with no discount lines. The Chasecar exclusion applies to Landing Soon — a pre-arrival reveal is exactly the exposure it exists to prevent. Landing Soon shares ProductSliderLive, the looping rule and the six-place registration rule in Rule 55.`,
    active: true,
    appliesTo: ['Page Editor', 'Products', 'Pre-Order Dashboard', 'Online Store'],
    category: 'Page Editor',
  },
  {
    id: 'slider_card_sizes',
    name: 'Rule 58 — Slider Card Sizes (Latest Arrivals, Landing Soon, Specials)',
    description: `All three product sliders share one Card Size control in the Page Editor properties panel, with four options: Small (160px wide / 140px image), Medium (220px / 200px), Large (280px / 260px) and Extra Large (360px / 340px). The size map is duplicated in exactly two places and the two must stay in step or the editor canvas will preview a different size to the live site: cardSizeMap in ProductSliderLive (component-renderer.tsx) and the inline laCardW / laCardH maps in the shared slider case in rendered-component.tsx. The live cardSizeMap falls back to Small on an unrecognised value rather than returning undefined, so a page saved with a card size that was later removed still renders instead of crashing on a missing width. Card size affects the card width and the image height only — font sizes are set independently in the panel's Font Sizes section, so bumping to Extra Large does not scale the title or price text.`,
    active: true,
    appliesTo: ['Page Editor', 'Online Store'],
    category: 'Page Editor',
  },
  {
    id: 'supplier_preorders_never_inventory',
    name: 'Rule 59 — Supplier Pre Orders Are Requests, Never Inventory',
    description: `A Supplier Pre Order is a client asking us to order something from a supplier. It is not stock and must never behave like stock. Submitting, editing, merging or archiving one creates no product, writes nothing to products.quantity, raises no reservation and produces no stock-log movement. The Supplier Catalogue behind it (data/supplier-catalogue.json) is likewise a list of what a supplier can sell us, not what we own — a SKU can sit on the sheet forever without ever having been a product, which is the point: clients request items we have never carried. Stock only ever appears the ordinary way, when the goods are merged into a Supplier Order, shipped, and landed through the Worksheet. A client may also type in a SKU that is not on the sheet at all; those lines are flagged isNewSku and carry no price until someone costs them by hand. TWO QTY COLUMNS SIT SIDE BY SIDE on both the client sheet and the admin request view, and neither is a reservation: “In Stock” is products.quantity, what is on the shelf right now; “Qty Ordered” is qty already PLACED WITH THE SUPPLIER — lines on pre-orders at status ordered, deposit-paid or paid. A request still being gathered (submitted, reviewed, quoted) counts as 0, deliberately: it may never be bought, and counting it would tell both sides stock is coming when nothing has been ordered. Rejected lines and binned requests never count. The figure is SCOPED BY VIEWER — admin sees the total across every client, a client sees only their own qty on order, so no client ever learns what another has asked for. Both columns are derived on read (getOnOrderQtyBySku in lib/supplier-catalogue.ts) and never written back into the request.`,
    active: true,
    appliesTo: ['Supplier Pre Orders', 'Supplier Catalogue', 'Inventory'],
    category: 'Orders',
  },
  {
    id: 'supplier_preorder_estimate_formula',
    name: 'Rule 60 — Supplier Pre Order Estimated Retail',
    description: `Every estimate on a Supplier Pre Order comes from one function, calcEstRetailZAR in src/lib/preorder-pricing.ts, so the client sheet, the admin page and the quote can never disagree. The formula is landed = wholesale × exRate × (1 + (shipping% + customs% + handling%)/100), then × landedMultiplier, then retail = landed × (1 + markup%) × (1 + vat%). It is seeded to reproduce the Business Calculator's Spare Parts mode exactly: that calculator carries shipping and customs as one 45% figure, split here into 25% shipping + 20% customs so the two can be tuned separately — 25 + 20 must keep summing to whatever the calculator uses or the two will quote different prices for the same item. 100 EUR at R20.00 gives R4 335.50 in both. landedMultiplier is 1 for BOTH accounts: the Worksheet's calcEntityFinalLanded adds 15% on landed for Route 66 Imports as an internal inter-company figure, but a client is quoted against the Spare Parts Calculator, which has no such uplift, so the client estimate does not apply it either. The field is kept so it can be raised on the Costing Accounts panel without a deploy. The percentages come from the costing account (data/costing-accounts.json), chosen PER ITEM by itemAccount in src/lib/preorder-pricing.ts (user, 7 Dec 2026 — cut VAT on large items): Livery Cars and White Kits always go on JDM Garage (no VAT); anything whose Route 66 Imports price incl. VAT is over R1 000 goes on JDM; everything else (spares, small items, R1 000 or less) goes on Route 66 Imports (15% VAT). The supplier contact's account and the per-order account no longer set the price; NSR keeps its own VAT band (Rule 68). The client never sees or picks the account, the wholesale price or the percentages. The exchange rate is live and re-read on every page load, so an estimate moves until it is fixed — which is why every client-facing price carries the disclaimer that estimated retail prices fluctuate with the rate of exchange. Once a Worksheet Final covers a SKU, the line's finalExRate and derived shipping/customs/handling percentages are copied onto it and priceLocked is set; a locked line is never re-priced against the live rate again. TWO PRICES SIT SIDE BY SIDE — on the client sheet, on the client's downloaded PDF and on the admin request view — and they are not the same number: “Retail” is products.price, what the SKU sells for on the site today, and reads “—” for a SKU we have never carried; “Est. Retail” is this rule's calculation off the wholesale price and reads “On request” when no wholesale is known. They differ legitimately — the shelf price was set against an older rate and landing, the estimate floats with today's (Rule 63) — so neither is corrected to match the other. Retail is carried on MergedItem.retailZAR, taken from the product row only; the wholesale sheet has no shelf price, and on R66Slot compareAtPrice is Average Cost and never leaves the admin. On the admin line table and in the PDF the same figure comes from getSkuInfo, which reads products.price and nothing a client may not see. WHERE THE WHOLESALE PRICE COMES FROM on the client sheet, in order: the supplier catalogue row's own wholesalePrice, then the SKU's entry in the inventory pricelist (data/inventory-pricelists.json) through estimateFor in lib/preorder-estimate.ts — the same estimator the Pre-Order Dashboard and the booking widget use, so a client cannot be quoted one number here and another there. Only when NEITHER knows a wholesale price does Est. Retail fall back to pre_order_price, then products.price, which is why an item with no wholesale on file reads the same in both columns: that is a gap in the pricelist, not a calculation. A SKU carrying a landed costPerItem has arrived and its price is settled, so it stops floating (Rule 63).`,
    active: true,
    appliesTo: ['Supplier Pre Orders', 'Worksheet', 'Quotes'],
    category: 'Orders',
  },
  {
    id: 'supplier_catalogue_brand_mapping',
    name: 'Rule 61 — Brand Drives the Supplier Pre Order Sheet',
    description: `The client sheet is brand-first: a client picks one or more brands and gets that brand's SKUs in natural alphanumeric order (so RS9, RS10, RS100 — never the plain string sort that puts RS100 before RS9). What they can order is TWO sources merged on SKU, in src/lib/supplier-catalogue.ts: every non-archived product in Inventory that carries a brand, plus the wholesale catalogue, which adds SKUs we have never stocked. The catalogue wins on overlap, because a wholesale price entered or imported there is more current than anything Inventory can say. This is why picking a brand lists its SKUs without anyone maintaining a second list by hand — and listing a product here does not make the request inventory; a pre-order still reserves and deducts nothing (Rule 59). Pricing follows the same precedence: a known wholesale price goes through the costing calculator; an Inventory item without one keeps the retail we already sell it for (pre_order_price ahead of price, since that field exists for goods bought ahead); neither means the client sees "On request" and an admin prices it by hand. A line priced that second way must not be recalculated on later reads — lineEstRetailZAR keeps the stored figure when the calculation returns 0, or every reload would blank the price. Search runs server-side, word by word, over SKU, description, brand and saved Item Categories (singular or plural) and works with NO brand selected, so a client who knows the SKU need not guess its brand first, and "Tyres" finds a tyre whose title never says so. A SKU that exists only in the catalogue has no categories, so it is found by its SKU, description or brand. The brand resolves the supplier, and through it the currency and costing account: picking Sideways reaches Slotcar Boutique's. That mapping lives in the brands[] array on the supplier contact, maintained on the Supplier Catalogue page, falling back to the product's own supplier field. The one exception to the pricing precedence above is a local supplier: a ZAR wholesale price skips the calculator and keeps the Inventory retail (Rule 65).`,
    active: true,
    appliesTo: ['Supplier Pre Orders', 'Supplier Catalogue', 'Suppliers'],
    category: 'Orders',
  },
  {
    id: 'supplier_preorder_send_merge_archive',
    name: 'Rule 62 — Supplier Pre Orders: Send, Merge, Pay, Archive',
    description: `Client pre-orders are gathered separately from the supplier orders we raise ourselves, and join them only when sent. Every selected pre-order for a supplier lands on ONE supplier order ref, whether that is a new SPO-ORD#### or an existing non-client order being merged into; a send spanning two suppliers is refused outright, because one supplier order goes to one supplier. Merge targets deliberately exclude orders already built from client requests — those are the thing being merged, not a destination. The pushed line carries the WHOLESALE price in the supplier's currency, never the client's ZAR estimate: a supplier order is what we pay, not what we charge. Client-typed SKUs travel with a note to confirm them with the supplier. Send to Quote posts to /api/admin/orders/documents with stockAlreadyReserved:true — that flag is load-bearing, not decoration: without it the documents API runs autoCreateMissingProducts and every client-requested SKU becomes a draft Inventory product, breaking Rule 59. Add-to-existing to a QUOTE takes every kept line and sends both stockAlreadyReserved and skipStockAdjust — stockAlreadyReserved does NOT stop stock moving on PATCH, it only skips the shortfall check; skipStockAdjust is the flag that stops the movement. INVOICE AND SALES ORDER DIRECT (user, 28 Oct 2026): New Invoice, New Sales Order, and Add to an existing open invoice or sales order take ONLY the kept lines the shelf covers in full (In Stock ≥ Qty, product in Inventory). Lines short of stock stay on the pre order for the supplier; with nothing in stock the buttons are disabled. These are real sales of goods we hold, so no stock flags are sent: the documents API deducts the stock and refuses an invoice the shelf cannot cover. The lines that went leave the pre order's lines and are kept in its fulfilled list (SKU, qty, price, document) shown as Supplied from stock. THE LINKED QUOTE FOLLOWS THE PRE ORDER: changing a Qty, Wholesale, Keep, the costing account or currency, deleting a line (🗑 per row), or moving lines to an invoice rewrites the linked quote's lines for this pre order's SKUs in place — new qty and price, or dropped — leaving its other lines alone. Only while the linked document is still an open quote; once it is an invoice or sales order it holds stock and is edited from Orders. Every document line is priced at what the client is shown (clientQuoteZAR: shelf Retail for stock on hand, else Est. Retail), and the admin table shows that as Line Total. IN STOCK CAN BE CORRECTED HERE: the In Stock cell is editable for a SKU in Inventory. It writes products.quantity only (the product PUT would overwrite weight) on the same row the stock path moves (resolveStockRow), and logs it as source stocktake, reference "Stocktake <date> - Supplier Pre Orders" — a shelf count, never intake, so the worksheet stays the intake figure (Rule 59's one exception). Adding uses appendLineItems so the server merges against the document as it stands; building the array client-side from a stale copy is what used to drop lines when two sends raced. A quote that comes back with no lines never badges the pre-order as quoted — an unlinked request can be retried, a wrongly-linked one strands the client. DELETING THE LINKED DOCUMENT UNLINKS THE PRE ORDER: the documents DELETE route calls unlinkSupplierPreOrdersFromDoc (src/lib/supplier-preorder-links.ts), which clears quoteId and quoteNumber and returns a quoted request to reviewed so it can be quoted again; later statuses stay. The same call puts back any lines that were supplied from stock onto a deleted invoice or sales order — the delete already returned their stock, and leaving them parked in fulfilled lost the client's lines (SPO0014, 28 Oct 2026, when SO026 was deleted). SENT TO THE WRONG DOCUMENT: each Supplied from stock record has ↩ Return to pre order, which takes exactly the qty this request put on that document off it (the documents PATCH restores the stock; anything else on the document stays) and puts the lines back on the request. Open documents only — a paid or archived one is corrected from Orders. Each fulfilled entry keeps the whole request line so a return is exact; older entries are rebuilt from the supplier catalogue. The Add to existing list names each document with its date and line count, and the confirm names the document type, number and client. Deposit Paid and Invoice Paid are read off the linked document through payment-math.ts (settledAmount / balanceDue), never hand-rolled. Mark as Paid then Archive. ARCHIVE IS HISTORY, NOT DELETION: it is the record of a request that was created and sent to a supplier order. It stays live data, stays visible to the client, and the server refuses to edit, re-price or re-send it so a stale tab cannot reopen one. An archived request can still be binned. DELETE IS THE BIN: it sets deletedAt rather than dropping the row, so it can be undone. Admin and client read the same store (data/supplier-preorders.json), so a binned request disappears from the client's account immediately — there is no second client-side copy to clean up — while admin keeps it indefinitely. Restore returns it to the status it held when binned, so restoring something archived goes back to Archived, not Open. A binned request is refused by PATCH and by the send route until it is restored. NOTHING IN THE BIN EXPIRES ON A TIMER: it holds what it holds until an admin empties it, so a delete is never lost to a clock and there is no scheduler to depend on. Emptying the Bin, or Delete forever inside it, is the one irreversible step and the only one that warns it cannot be undone.`,
    active: true,
    appliesTo: ['Supplier Pre Orders', 'Supplier Orders', 'Quotes', 'Invoices', 'Sales Orders', 'Inventory'],
    category: 'Orders',
  },
  {
    id: 'estimate_prices_float_with_exchange_rate',
    name: 'Rule 63 — Estimated Retail Prices Always Float With the Exchange Rate',
    description: `An estimated retail price is never a stored number. It is DERIVED, on every read, from the supplier's wholesale price in the supplier's own currency multiplied by the live exchange rate, and it moves as that rate moves — which is why every client-facing estimate carries the disclaimer that estimated retail prices fluctuate with the rate of exchange. The wholesale price is the single source of truth and it must carry its currency: a price without a unit is not a price, and inferring one from the supplier at read time (or worse, defaulting to ZAR) is what once made a €33.90 Sideways price read as R33.90 and every margin built on it wrong. So the currency is stored on the price list entry itself, stamped when written, and changing a supplier's currency later cannot silently re-interpret prices already quoted. It follows that a converted ZAR figure must never be frozen into a product field as a substitute for the estimate — the moment it is stored it stops floating, and it is stale by the next rate change. costPerItem is the one exception and it is not an estimate: it is the REAL landed Rand cost of goods actually received, written by the Worksheet when a shipment lands. AN ESTIMATE DOES NOT STOP FLOATING WHEN THE SHIPMENT LANDS. It floats for as long as a wholesale price exists, arrived or not, because it answers what the NEXT shipment would cost — the rand keeps moving after goods arrive, and a client quoted off a landed SKU was being quoted at whatever the rate did months ago. This reverses the earlier lock-on-landing behaviour, which only existed because a landed price was a historical fact with nowhere else to live. It now has somewhere: ESTIMATE RETAIL PRICE FROM WORKSHEET on the product Pricing card (worksheet_est_retail) holds the figure a Worksheet import produced, stored with the exchange rate, currency and sheet date it was worked out at, read-only and never floating. The two sit one above the other and are meant to differ: the top one is live, the bottom one is history. 245 products were backfilled from the 16 saved worksheets on 22 Sept 2026, each at its own sheet's percentages — several older sheets ran at 15% VAT and shipping between 0 and 50%, and those settings were honoured rather than restated at today's, because the field records what that sheet said. The date is always the SHEET's date on every path, live import and backfill alike; stamping a re-import with today would pair today's date with a months-old rate. source 'landed' now means only “landed and no wholesale price on file”, the one case with nothing to float against, where the settled figure beats showing nothing. A foreign wholesale price copied into costPerItem is therefore always a bug — the two are different quantities in different currencies — and the Product Edit page flags the field when it equals the foreign wholesale price to the cent, because that equality is the signature of an un-converted copy rather than a coincidence.`,
    active: true,
    appliesTo: ['Products', 'Inventory', 'Supplier Pre Orders', 'Worksheet', 'Online Store'],
    category: 'Inventory',
  },
  {
    id: 'account_skins_are_cosmetic',
    name: 'Rule 64 — Account Skins Are Cosmetic and Client-Owned',
    description: `A client may choose a colour skin for their My Account area — Route 66, Chrome, Pit Lane, Emerald, Carbon, Midnight, Plum, Mono, Gulf Racing, Red Bull Racing or Slotcar — and the choice is theirs alone: it is stored on their customer record as accountSkin, mirrored to localStorage so it applies before first paint, and follows them to another browser or device. Slotcar is the one R66Slot-only skin and the one exception to the skins being mirrored with R66Emporium. Slotcar adds decorative track lanes on the page background and a chequered stripe on the sidebar, Gulf Racing (powder blue and orange) and Red Bull Racing (red and yellow on matte navy) add a livery stripe on both and are shared with R66Emporium; that decoration sits behind the content and never under a table or form. A skin is PURELY COSMETIC. It is a set of CSS variables, plus that decoration on Slotcar, Gulf Racing and Red Bull Racing, and nothing else, so it can never change a price, a quantity, a permission, what a client may see, or what any document says. Scope stops at the account wrapper: the storefront header, footer and product pages keep site branding, because a client recolouring their own back office must never repaint the shop for anyone. The skin repaints the grayscale and primary Tailwind utilities inside [data-skin] rather than each page being rewritten, which is what makes a new account page skinned for free — but it also means semantic colour must stay semantic: status chips, success and error boxes keep their own hue and are only re-mixed against the card on dark skins so they read as tinted badges instead of glowing blocks. The default skin, Route 66, reproduces the account area exactly as it looked before skins existed, so a client who never picks one sees no change at all, and an unknown or retired skin id falls back to it rather than leaving the account unstyled. Admin and staff choose an Admin Theme from Settings → Themes, a pop-up that saves the pick immediately and closes on its × or a click outside it (src/components/admin/AdminSkin.tsx, mirrored on both sites). Admin offers only Default — the standard look the back office was built with, which applies no skin at all — plus Gulf Racing, Red Bull Racing, Slotcar, a theme for each Formula 1 team and any theme created after them; the original client colour skins are never offered on admin (ADMIN_EXCLUDED_SKINS). Slotcar on admin is R66Slot only, like the skin itself. An admin theme repaints the admin content area only — the header and its menus keep the site's brand colours. The choice is per admin user, per browser (localStorage keyed by username), and is just as purely cosmetic. The main Admin's theme, and Admin's own Theme settings for it (edited items, font sizes, background), are the system default: they are copied to the server whenever Admin saves them, and every other admin and staff account uses them for anything it has not set for itself — a user's own theme pick or own edits still win. An edited item is the same line in every row of a list or table, not only the row that was clicked. The Formula 1 team themes (one per 2026 team) are offered to clients in My Account as well as on admin.`,
    active: true,
    appliesTo: ['My Account', 'Supplier Pre Orders', 'Online Store'],
    category: 'Online Store',
  },
  {
    id: 'local_suppliers_price_from_inventory',
    name: 'Rule 65 — Local Suppliers Are Priced From Inventory, Not the Import Calculator',
    description: `A supplier who bills us in Rands is local: the goods were never shipped in and never cleared customs, so the costing calculator's import percentages — 25% shipping and 20% customs (Rule 60) — would add a cost we never paid and quote a client roughly 2.17x what we bought at. A local price is therefore NOT derived. Where the supplier's currency is ZAR the calculator is skipped entirely and the estimate is the retail we already sell the item for: pre_order_price ahead of price, exactly the Inventory fallback Rule 61 uses for an item with no wholesale price at all. This is the one case where a known wholesale price does NOT go through the calculator, and it is deliberate: local retail is a figure we set, not one we work out, so R8.00 cost against R15.00 retail must quote R15.00 and never R17.34. A local SKU we have never stocked has no retail to fall back on and reads "On request" for an admin to price by hand, rather than being invented from percentages. The wholesale price is still stored and still shown to admin, because it is what we pay and the margin is read off it; the Supplier Catalogue page shows "From Inventory" in the estimate column for these rows so admin and client can never disagree about the number (Rule 60). Nothing here touches foreign suppliers, whose estimates keep floating with the exchange rate (Rule 63) — a ZAR price has no rate to float against, which is the same reason it needs no conversion.`,
    active: true,
    appliesTo: ['Supplier Pre Orders', 'Supplier Catalogue', 'Suppliers'],
    category: 'Orders',
  },
  {
    id: 'bulk_change_supplier',
    name: 'Rule 66 — Bulk Change Supplier Assigns the Supplier and Nothing Else',
    description: `Tick any batch of rows on the Inventory (Products) page and "Change Supplier" in the bulk bar writes one supplier name onto every selected product. It is a FILING action, not a costing one: it PATCHes products.supplier and touches nothing else — brand, Category (Brand), item categories, price, wholesale price, cost, quantity and status are all left exactly as they were, and no stock movement or ledger row is produced. This is the deliberate difference from "Change Brand", which also replaces Category (Brand) because brand and category brand are one idea; a supplier is who we buy from, which is a separate fact from what the thing is. Rows are PATCHed ten at a time with a live counter because a brand can run to 400+ products, and the list and brand/supplier summary are refreshed in place afterwards rather than by reload, so nothing else on the page is lost. The supplier may be picked from the supplier contacts dropdown — which shows each supplier's preferred currency, so Revo Slot (USD) and Revo Spares/BRM (EUR) can never be confused — or typed in free-form for a supplier not yet on the network. This exists because one brand can be split across two suppliers (Rule 63's currency trap is the reason it matters): Revo livery cars and white kits are bought from Revo Slot in USD while every Revo spare comes from Revo Spares/BRM in EUR, and the split is classified by item category, NEVER by the SKU prefix. Assigning the supplier by hand in batches is how that split is maintained, so the supplier filter, the Suppliers grouping on the brand grid and the per-supplier CSV exports all agree. A product's own supplier field is what the Supplier filter matches; only a product that has never been assigned one falls back to matching on its brand name, so the filter keeps working for un-assigned stock and gets sharper as batches are filed.`,
    active: true,
    appliesTo: ['Inventory', 'Products', 'Suppliers'],
    category: 'Inventory',
  },
  {
    id: 'preorder_dashboard_costing',
    name: 'Rule 67 — Pre-Order Dashboard Costing Is One Formula With Per-Item Percentages',
    description: `Every Pre-Order Dashboard item is costed by ONE formula, with the percentages living on the item rather than in code: wholesale × exchange rate = Cost, Cost × (1 + (Ship % + Customs %)/100) = Landed, Landed × (1 + Markup %) × (1 + VAT %) = Est. Retail Price. The defaults are 25 shipping, 20 customs, 30 markup and 0 VAT. PRE-ORDER ESTIMATES ARE QUOTED WITHOUT VAT on R66Slot, the same as R66Emporium, whose pre-order costing has no VAT step at all — this is the one place the dashboard departs from Rule 60's Supplier Pre Order percentages, which do carry 15% VAT, so the two quote the same goods differently by design and neither is corrected to match the other. The VAT box is kept editable rather than removed so a one-off item can carry VAT without a deploy; an item with VAT on it renders amber like any other off-standard figure. All four are editable per item in the Costing box under Est. Retail Price on the item card, which prints the full working line by line; a value off the standard renders amber with a Reset button so an item priced differently is visible at a glance. THERE ARE NO PER-SUPPLIER FORMULAS. Motorhelix previously had its own hard-coded ×1.20 ×1.30 USD branch that also skipped VAT entirely; it is gone, and a supplier with genuinely different freight is handled by typing different percentages on that item, never by adding a branch back. The percentages are stored as shipPct, customsPct, markupPct and vatPct and MUST stay in the PATCH allowedFields whitelist in /api/admin/preorder-dashboard/[id] or they save and silently vanish on reload. Items saved before this rule carry none of them and fall back to the defaults, so nothing needed migrating — an absent percentage means "use the standard", which is why the defaults are never written onto a card just for being opened. THIS FIXED A REAL PRICING FAULT: the dashboard used to read its percentages from a useState default of 20% shipping, fed by /api/admin/costing-settings — a route that was never built. The fetch 404'd on every load and the placeholder stood, so every pre-order was quoted with NO customs in it, roughly 20.83% under on the shipping leg. In practice the damage was worse and less predictable than that: the page ALSO fetched /api/admin/exchange-rates when the route is /api/admin/exchange-rate, singular, so the rate table was empty on every load and calcRetailPrice — which bails when it has no rate for the currency — silently never ran at all for a foreign-currency card, which was 89 of the 92 live cards. Est. Retail was only ever whatever had been typed by hand. BOTH dead fetches are fixed; a fetch on this page that fails must never be swallowed into a default. Est. Retail is DERIVED ON EVERY READ and floats with the rate (Rule 63): the admin grid, the item card, the public pre-order listing and item pages, and the share-card price all price through priceCards in src/lib/preorder-dashboard-price.ts, so the same item cannot be advertised at two different prices. The stored estimatedRetailPrice is a FALLBACK only, used when the exchange-rate feed is unavailable, so a rate problem can stall the figures but can never blank them. A booking stores qty and no price, so existing reservations re-price with the card automatically. THE FLOAT NO LONGER STOPS WHEN THE SHIPMENT LANDS (changed 22 Sept 2026). It keeps moving for as long as a wholesale price exists, because the estimate answers what the NEXT shipment would cost. The settled figure is not lost: it lives on the product Pricing card as Estimate Retail Price from Worksheet, frozen at its sheet's exchange rate. A card only stops floating when it has no wholesale price to float against, or when an admin pins it with the ✏ Manual toggle. The ⚡ Auto / ✏ Manual toggle is the one escape hatch: switching to Manual sets priceManual and pins the typed figure, and the card reopens on Manual so an autosave cannot silently re-float a price that was deliberately pinned. A price is captured the moment an item is sent to a Quote — the line's unitPrice is snapshotted there — so a customer's deposit is taken against the rate on the day they were quoted and never moves afterwards, even while the card keeps floating for everyone else.`,
    active: true,
    appliesTo: ['Pre-Orders', 'Orders', 'Online Store', 'Suppliers'],
    category: 'Orders',
  },
  {
    id: 'nsr_vat_band_and_prefix',
    name: 'Rule 68 — NSR Is Costed by Price Band and Every NSR SKU Carries the NSR- Prefix',
    description: `NSR's VAT does not come from its costing account. It comes from the line's net wholesale price in EUR (user, 10 Nov 2026): 30 EUR or more is costed with NO VAT, and anything under 30 EUR is costed at 15% VAT. Shipping, customs, handling and markup still come from the account (Rule 60). The band is read off the supplier's own net price, never the Rand figure, so a line never changes band when the exchange rate moves. It is applied in ONE place, vatPctFor in src/lib/preorder-pricing.ts, which calcEstRetailZAR calls. Every caller passes the supplier name: the Supplier Catalogue page, its import preview (the VAT step names the band), the client Supplier Pre Order sheet, the admin request view and estimateFor. If a caller drops the supplier name, it silently falls back to the account's VAT. The same band applies on the Import Invoice page and in the Worksheet. On Import Invoice, an NSR invoice ignores the VAT toggle, and the badge in its place shows the band. If NSR is detected but no supplier was picked, the NSR contact is selected, so the sheet is filed under NSR. In the Worksheet, a sheet whose supplier is NSR costs both Pre-Order and Final retail by the band (lineVatPct), and its VAT % boxes are disabled. The Worksheet is where an imported invoice lands and where Update Products takes its prices, so the band has to hold there too. A supplier counts as NSR when its name contains the word NSR. NSR prints bare codes ("1446", "3043F"), but every NSR SKU in Inventory carries the NSR- prefix. So the Supplier Catalogue importer applies nsrSku (src/lib/catalogue-import.ts) to every row it reads for an NSR supplier, the same conversion the Import Invoice NSR parser uses. A code that is already prefixed is not doubled. NSR PDF price lists may print all-digit codes, which the generic PDF reader would take for quantities, so all-digit codes of 3 to 8 digits are accepted as SKUs for NSR only.`,
    active: true,
    appliesTo: ['Supplier Catalogue', 'Supplier Pre Orders', 'Suppliers'],
    category: 'Orders',
  },
  {
    id: 'consignment_stock',
    name: 'Rule 69 — Consignment Stock: The Sales Order Is the Consignment',
    description: `Stock handed to a reseller to sell on our behalf is a Sales Order ticked "Consignment stock" (consignment: true). The SO IS the consignment record — there is no separate numbering. STOCK: the SO takes the stock off Inventory QTY when it is made (Rule 3). CHECKLIST: only a ticked SO, matched to the client by email, shows on Account → Consignment Checklist (ONLY clients ticked Reseller on Contacts see the tab, the page and its API; anyone else is turned away even with a consignment SO in their name); the client picks the SO and ticks the qtys sold, never more than is left on a line. INVOICING works exactly like Orders' partial Sales Order → Invoice: Orders → Consignment Orders → "Send to New Invoice" takes the sold qtys OFF the Sales Order onto a NEW INV invoice noted "Items from SO…", and the invoice takes the SO's stock deduction over (stockAlreadyReserved + stockTransferred), so nothing is deducted twice; if the invoice fails the SO is put back as it was. Every batch of sales goes on a new invoice, never added to an earlier one. So the SO always shows what is STILL OUT, and the invoices noted "Items from SO…" are what SOLD — Out on Consignment reads Sent = still out + sold, and shows the Quote → Sales Order → Invoice chain. Reject sends reported qtys back to the client's checklist; Reopen undoes it. An archived or rejected SO drops off the checklist. RETURNS: unsold stock coming back is a qty reduction on the SO, which restores it to Inventory. DISCOUNT: the discount on the FIRST invoice raised from the SO applies to the WHOLE consignment (INV0457 at 20% makes all of SO025 20% off); every later Send to New Invoice carries it, and Out on Consignment values what is still out at that discounted price. MONEY: Out on Consignment shows invoiced, paid and due (from the invoices' own payments — no payment needs recording for the sale to count) and profit on the LATEST landed cost (product costPerItem, kept current by the Worksheet) for sold, still-out and the whole order; a missing or suspect cost (under 15% of the price) is listed and never guessed. Profit is also shown as a % of the sale (net of discount) per line, per invoice and per block. CLIENT VIEW: the client's Consignment Checklist shows the same picture as admin's Out on Consignment — sent / sold / still with you, the order discount, still-out value at full and discounted price, prices on every line, every invoice from the SO with its lines, and invoiced / paid / owing — but NEVER landed cost or profit; the client API strips them on the server. The ticked-sold total uses the discounted price.`,
    active: true,
    appliesTo: ['Sales Orders', 'Invoices', 'My Account'],
    category: 'Orders',
  },
  {
    id: 'stock_purchase_analyser',
    name: 'Rule 70 — Stock Purchase Analyser: The MOQ Is the Floor AND the Ceiling, Priced in the Supplier Currency',
    description: `The Stock Purchase Analyser (📊 on Supplier Pre Orders) suggests ONE order per supplier from four data sources: all open Supplier Pre Orders, selected pre orders only, Most Purchased (invoices over a chosen period, top N), or Combined. SOLD means invoices not cancelled, archived included — the same count as Accounting → Profit; service lines are skipped. Order Qty defaults to requested + sold, less stock on hand when "Deduct stock" is ticked. MOQ: each supplier's MOQ (src/lib/supplier-moq.ts, blob data/supplier-moq.json, editable in the analyser) is BOTH the minimum AND the maximum of the order (user, 28 Nov 2026) — defaults NSR €500, Revo Spares/BRM €500, Sideways €1 000 on wholesale value, Revo Slot 24 livery cars on units. A value MOQ is totalled in the MOQ currency at the live rate (rateFor). Fit to MOQ funds client-requested lines first, then scales best sellers down in proportion, then fills leftover budget a unit at a time; top-ups from sold-out lines are added only where they fit the remaining gap. An order over the MOQ shows "Over MOQ by X", Create Supplier Order is disabled, and POST /api/admin/supplier-preorders/analyse/order REFUSES it server-side — never relax that check on the client alone. CURRENCY: every price is the supplier's wholesale in the supplier's currency (Rule 62, /supplier-currency skill); each line saved carries currency and source 'stock-analyser'. Est. Profit is a planning figure only: retail (shelf price, else Est. Retail) less the discount (default 20%), ex VAT when ticked, minus landed cost (Rule 60). SENDING writes supplier order lines (new SPO-ORD#### or an existing open order of the SAME supplier) and may mark the covered client pre orders 'ordered' — it creates no product, moves no stock and reserves nothing (Rule 59); stock arrives through the Worksheet as always.`,
    active: true,
    appliesTo: ['Supplier Pre Orders', 'Suppliers'],
    category: 'Orders',
  },
  {
    id: 'slotcar_hub',
    name: 'Rule 71 — Slotcar Hub: Each Reseller Location Is a Hub',
    description: `Every reseller (Contacts Reseller tick) holding an open consignment Sales Order (Rule 69) is a HUB — the stock we sent to their location. A hub's stock = what is still on their open consignment SOs, less qtys they have reported sold and not yet been invoiced for. ACCESS: the "Slotcar Hub" button sits top-right of Account → Consignment Checklist; the page and its API are for resellers only. VISIBILITY: every reseller sees what is at every hub — qty per item WITH its price (the line's retail less that hub's Sales Order discount; user, 1 Dec 2026), never another reseller's sales, invoices, Sales Order numbers or what they owe (their own stays on the Consignment Checklist). REQUEST: a reseller with a hub of their own can ask another hub for a qty of an item, never more than that hub holds; they can withdraw it while it waits. ACCEPT: only the holder answers. Accept moves the qty OFF the holder's consignment SO(s) (oldest SO first; emptied lines drop off) ONTO the requester's newest consignment SO — added to the same item at the same price, else a new line — with skipStockAdjust, so Inventory QTY is never touched (the stock was already out on consignment). SOs that hold their stock differently (stockDeducted) never trade. If any SO fails to save, every SO already written is put back. Decline leaves both SOs as they were. MONEY FOLLOWS THE CAR: whoever holds the stock owes for it; sales still go SO → new INV invoice per reseller (Rule 69). Requests live in data/slotcar-hub-requests.json; admin sees every request and transfer under Orders → Consignment Orders → Slotcar Hub Transfers. R66Emporium runs the same as its 64 Reseller Hub (Rule 73).`,
    active: true,
    appliesTo: ['Sales Orders', 'My Account'],
    category: 'Orders',
  },
  {
    id: 'catalogue_auto_scanner',
    name: 'Rule 72 — Supplier Catalogue Scans: Full Scans Only, Reviewed Before Apply',
    description: `The Supplier Catalogue's site scans — Slotcars Supply (slotcarsupply.com, signed in: Wholesale = YOUR PRICE, MSRP, first-time description), NSR (nsrslot.com photos and categories) and Sideways (Slotcar Boutique, signed in) — NEVER write the catalogue while they scan (user, 2 Dec 2026). A scan has to check every row to count: one that is stopped, loses its login, is blocked or errors part-way keeps NOTHING, and the catalogue stays as it was. A scan that finishes STAGES its results — Slotcars Supply and NSR in data/scs-sync-staged.json and data/nsr-site-sync-staged.json, Sideways in its own sync blob — and the report on that supplier's sheet shows exactly what would change. Nothing reaches the catalogue until an admin reviews it and presses Apply there; Discard throws the staged scan away. The same holds for the manual buttons and for the AUTO SCANNER at the top of /admin/supplier-catalogue. The Auto Scanner runs on a schedule the admin sets: a start date, a time (SAST), and every day, chosen weekdays, or chosen dates of the month (29–31 fall on the last day of a shorter month). It offers Slotcars Supply and NSR only — Sideways blocks the server, so its scan stays a browser-console scan on the Sideways sheet. It scans only the supplier sites ticked, one after another, never two at once, through the same code as the buttons. Saving the schedule never back-fills runs missed before the save. If the server was down at a due time, the run happens on its next 5-minute check, and only the latest missed run is made up. It runs on the production server only. A ticked site whose login is not set on Railway is skipped and reported. Supplier prices still come from the signed-in site only: if the login fails or prices stop showing, that scan stops and stages nothing.`,
    active: true,
    appliesTo: ['Supplier Catalogue', 'Suppliers'],
    category: 'Orders',
  },
  {
    id: 'packing_list_client_shipping_status',
    name: 'Rule 73 — Packing List Status Shows on Orders and the Client\'s Invoice',
    description: `Once an invoice or Sales Order is sent to the Packing List (/admin/shipments), its Packing List state shows in the Status column on admin Orders (Invoices + Sales Orders tabs) and on the client's Back Office (My Account → Orders row + invoice viewer header). Sent but nothing entered yet → "🚚 Sent to Packing List". When a Packing List Status is entered (e.g. Packed) it shows as a pill; when an Instruction is entered (e.g. Ready to Ship) it shows as a second pill — each exactly as labelled and coloured in the Packing List dropdowns. Read live from the Packing List row whose Invoice matches the document number (newest row wins if listed twice), so every Packing List edit shows at once; nothing is copied onto the document. Whenever the Packing List row has a courier (Send Via) and/or tracking number, the client Back Office also shows them ("Via <courier> · Tracking <number>") at any stage; admin Orders shows only the Status / Instruction pills. Logic: src/lib/shipping-progress.ts, src/components/orders/PackingListBadges.tsx, joined in buildAccountEntries (src/lib/account-orders.ts) and the Orders page.`,
    active: true,
    appliesTo: ['Packing List', 'Customer Account', 'Admin Invoices', 'Orders'],
    category: 'Orders',
  },
]

export async function GET() {
  try {
    const stored = await blobRead<SiteRule[]>(KEY, DEFAULT_RULES)
    // Merge in any new default rules not yet in the stored data
    const merged = DEFAULT_RULES.map((def) => {
      const found = stored.find((r) => r.id === def.id)
      if (!found) return def
      return {
        ...def,
        ...found,
        options: def.options,
        // Fall back to default category if stored rule has none
        category: found.category ?? def.category,
      }
    })
    // Sort by rule number (extract from name "Rule N — …")
    const getRuleNum = (name: string) => { const m = name.match(/Rule\s+(\d+)/i); return m ? parseInt(m[1], 10) : 999 }
    merged.sort((a, b) => getRuleNum(a.name) - getRuleNum(b.name))

    // Deduplicate by rule number — keep first occurrence if any duplicates crept in
    const seen = new Set<number>()
    const deduped = merged.filter((r) => {
      const n = getRuleNum(r.name)
      if (seen.has(n)) return false
      seen.add(n)
      return true
    })

    // Assign initial sortOrder per category if not yet set
    const catCounters: Record<string, number> = {}
    for (const rule of deduped) {
      const cat = rule.category || 'Uncategorized'
      if (rule.sortOrder === undefined || rule.sortOrder === null) {
        catCounters[cat] = catCounters[cat] ?? 0
        rule.sortOrder = catCounters[cat]++
      } else {
        catCounters[cat] = Math.max(catCounters[cat] ?? 0, rule.sortOrder + 1)
      }
    }

    // Write back if any new rules were added or sortOrders initialised
    const hasNew = DEFAULT_RULES.some((def) => !stored.find((r) => r.id === def.id))
    const needsSortInit = deduped.some((r) => stored.find((s) => s.id === r.id && s.sortOrder === undefined))
    if (hasNew || needsSortInit) await blobWrite(KEY, deduped)
    return NextResponse.json(deduped)
  } catch {
    return NextResponse.json(DEFAULT_RULES)
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json()
    const current = await blobRead<SiteRule[]>(KEY, DEFAULT_RULES)
    // Merge patches; preserve options from defaults
    const updated = DEFAULT_RULES.map((def) => {
      const stored = current.find((r) => r.id === def.id) || def
      const patch = body.find((b: any) => b.id === def.id)
      return patch
        ? { ...def, ...stored, ...patch, options: def.options }
        : { ...def, ...stored, options: def.options, category: stored.category ?? def.category }
    })
    await blobWrite(KEY, updated)
    return NextResponse.json(updated)
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}
