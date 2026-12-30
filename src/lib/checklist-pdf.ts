// Import Checklist and Event Checklist → A4 PDF. Download and Print both use this, so the two always match.
// Client-side only: jspdf is loaded on click, not with the page.

import type { jsPDF as JsPdf } from 'jspdf'

export interface ChecklistPdfData {
  name: string
  supplier: string
  date: string
  items: { sku: string; description: string; qty: number; checked: boolean; notes?: string }[]
}

// The built-in PDF fonts only cover Western characters; anything else prints as garbage.
const clean = (s: unknown) =>
  String(s ?? '')
    .replace(/[\u2010-\u2012\u2212]/g, '-')
    .replace(/[\u00a0\u2000-\u200a\u202f]/g, ' ')
    .replace(/[^\x20-\x7e\xa1-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u20ac\u2122\n]/g, '')

/** A tick box centred in a table cell. */
function drawTickBox(doc: JsPdf, cell: { x: number; y: number; width: number; height: number }, checked: boolean) {
  const size = 4.2
  const x = cell.x + (cell.width - size) / 2
  const top = cell.y + (cell.height - size) / 2
  doc.setDrawColor(60).setLineWidth(0.3).rect(x, top, size, size)
  if (!checked) return
  doc.setDrawColor(22, 130, 60).setLineWidth(0.7)
  doc.line(x + 0.8, top + 2.2, x + 1.8, top + 3.3)
  doc.line(x + 1.8, top + 3.3, x + 3.5, top + 0.9)
}

function addPageNumbers(doc: JsPdf, margin: number) {
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const pages = doc.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(130)
    doc.text(`Page ${p} of ${pages}`, pageW - margin, pageH - 7, { align: 'right' })
  }
}

export function checklistFileName(cl: { name: string; supplier?: string }) {
  const base = clean(cl.name || cl.supplier).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `Checklist-${base || 'items'}.pdf`
}

export async function buildChecklistPdf(cl: ChecklistPdfData, dateLabel: string) {
  const { jsPDF } = await import('jspdf')
  const autoTable = (await import('jspdf-autotable')).default
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const margin = 12
  const pageW = doc.internal.pageSize.getWidth()

  const received = cl.items.filter(it => it.checked).length
  const totalQty = cl.items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0)

  doc.setFont('helvetica', 'bold').setFontSize(15).setTextColor(20)
  const title: string[] = doc.splitTextToSize(clean(cl.name) || 'Checklist', pageW - margin * 2)
  doc.text(title, margin, 17)
  let y = 17 + (title.length - 1) * 6.5 + 6
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(90)
  const info = [
    clean(cl.supplier), dateLabel, `${cl.items.length} items`, `${totalQty} qty`, `${received}/${cl.items.length} received`,
  ].filter(Boolean).join('   |   ')
  const infoLines: string[] = doc.splitTextToSize(info, pageW - margin * 2)
  doc.text(infoLines, margin, y)
  y += infoLines.length * 4

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin, top: 12, bottom: 14 },
    head: [['', '#', 'SKU', 'Description', 'Qty', 'Notes']],
    body: cl.items.map((it, i) => ['', String(i + 1), clean(it.sku), clean(it.description), String(it.qty ?? ''), clean(it.notes)]),
    theme: 'grid',
    rowPageBreak: 'avoid',
    styles: { font: 'helvetica', fontSize: 9, cellPadding: 1.8, textColor: 30, lineColor: 205, lineWidth: 0.1, valign: 'middle', overflow: 'linebreak', minCellHeight: 8 },
    headStyles: { fillColor: [40, 40, 40], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 9 },
      1: { cellWidth: 10, halign: 'right', textColor: 120 },
      2: { cellWidth: 34 },
      4: { cellWidth: 13, halign: 'center', fontStyle: 'bold' },
      5: { cellWidth: 40 },
    },
    didDrawCell: data => {
      if (data.section !== 'body' || data.column.index !== 0) return
      drawTickBox(doc, data.cell, !!cl.items[data.row.index]?.checked)
    },
  })

  addPageNumbers(doc, margin)
  return doc
}

export interface EventChecklistPdfData {
  name: string
  location: string
  dates: string
  notes: string
  /** One line of sales totals; empty until something is invoiced. */
  sales: string
  /** qtyIn null = not counted yet, printed blank to be filled in by hand. */
  rows: { sku: string; title: string; out: number; qtyIn: number | null; sold: number; invoices: string; returned: boolean }[]
  totals: { out: number; back: number; sold: number; returned: string }
  unlisted: { sku: string; title: string; qty: number }[]
}

export async function buildEventChecklistPdf(ev: EventChecklistPdfData) {
  const { jsPDF } = await import('jspdf')
  const autoTable = (await import('jspdf-autotable')).default
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const margin = 12
  const textW = doc.internal.pageSize.getWidth() - margin * 2
  let y = 17

  const write = (text: string, size: number, color: number, bold = false) => {
    if (!text) return
    doc.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size).setTextColor(color)
    const lines: string[] = doc.splitTextToSize(text, textW)
    doc.text(lines, margin, y)
    y += lines.length * size * 0.45 + 1
  }
  write(clean(ev.name) || 'Event Checklist', 15, 20, true)
  write([clean(ev.dates), clean(ev.location), `${ev.rows.length} SKUs`].filter(Boolean).join('   |   '), 9, 90)
  write(clean(ev.sales), 9, 90)
  write(ev.notes.trim() ? `Notes: ${clean(ev.notes.trim())}` : '', 9, 60)

  const styles = { font: 'helvetica', fontSize: 9, cellPadding: 1.8, textColor: 30, lineColor: 205, lineWidth: 0.1, valign: 'middle', overflow: 'linebreak', minCellHeight: 8 } as const
  const headStyles = { fillColor: [40, 40, 40], textColor: 255, fontStyle: 'bold' } as { fillColor: [number, number, number]; textColor: number; fontStyle: 'bold' }

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin, top: 12, bottom: 14 },
    head: [['#', 'SKU', 'Product', 'Event Stock', 'QTY In', 'Sold', 'Invoice #', 'Returned']],
    body: ev.rows.map((r, i) => [
      String(i + 1), clean(r.sku), clean(r.title), String(r.out || ''), r.qtyIn === null ? '' : String(r.qtyIn), String(r.sold || ''), clean(r.invoices), '',
    ]),
    foot: [['', 'Total', '', String(ev.totals.out), String(ev.totals.back), String(ev.totals.sold), '', ev.totals.returned]],
    showFoot: 'lastPage',
    theme: 'grid',
    rowPageBreak: 'avoid',
    styles,
    headStyles,
    footStyles: { fillColor: [238, 238, 238], textColor: 20, fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 10, halign: 'right', textColor: 120 },
      1: { cellWidth: 38 },
      3: { cellWidth: 24, halign: 'center' },
      4: { cellWidth: 18, halign: 'center' },
      5: { cellWidth: 14, halign: 'center' },
      6: { cellWidth: 48 },
      7: { cellWidth: 20, halign: 'center' },
    },
    didParseCell: data => {
      if (data.section !== 'body' && [3, 4, 5, 7].includes(data.column.index)) data.cell.styles.halign = 'center'
    },
    didDrawCell: data => {
      if (data.section === 'body' && data.column.index === 7) drawTickBox(doc, data.cell, !!ev.rows[data.row.index]?.returned)
    },
  })

  if (ev.unlisted.length) {
    const lastY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
    autoTable(doc, {
      startY: lastY + 7,
      margin: { left: margin, right: margin, top: 12, bottom: 14 },
      head: [['Invoiced but not on the checklist', 'Product', 'Invoiced']],
      body: ev.unlisted.map(u => [clean(u.sku), clean(u.title), String(u.qty)]),
      theme: 'grid',
      rowPageBreak: 'avoid',
      styles,
      headStyles,
      columnStyles: { 0: { cellWidth: 60 }, 2: { cellWidth: 24, halign: 'center' } },
    })
  }

  addPageNumbers(doc, margin)
  return doc
}
