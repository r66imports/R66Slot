// Import Checklist → A4 PDF. Download and Print both use this, so the two always match.
// Client-side only: jspdf is loaded on click, not with the page.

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

export function checklistFileName(cl: ChecklistPdfData) {
  const base = clean(cl.name || cl.supplier).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `Checklist-${base || 'items'}.pdf`
}

export async function buildChecklistPdf(cl: ChecklistPdfData, dateLabel: string) {
  const { jsPDF } = await import('jspdf')
  const autoTable = (await import('jspdf-autotable')).default
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const margin = 12
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()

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
      const size = 4.2
      const x = data.cell.x + (data.cell.width - size) / 2
      const top = data.cell.y + (data.cell.height - size) / 2
      doc.setDrawColor(60).setLineWidth(0.3).rect(x, top, size, size)
      if (cl.items[data.row.index]?.checked) {
        doc.setDrawColor(22, 130, 60).setLineWidth(0.7)
        doc.line(x + 0.8, top + 2.2, x + 1.8, top + 3.3)
        doc.line(x + 1.8, top + 3.3, x + 3.5, top + 0.9)
      }
    },
  })

  const pages = doc.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(130)
    doc.text(`Page ${p} of ${pages}`, pageW - margin, pageH - 7, { align: 'right' })
  }
  return doc
}
