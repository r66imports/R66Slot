import type { AccountEntry } from '@/lib/account-orders'

/**
 * Client account statement — one builder for the downloaded and the emailed copy, so the
 * two can never drift. Pure string building; safe on server and client.
 */

const money = (n: number) => n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')

export function fmtAmount(n: number) {
  return 'R' + money(n)
}

export function getOutstanding(entry: AccountEntry): number {
  if (entry.type !== 'invoice') return 0
  const paid = entry.amountPaid ?? 0
  return Math.max(0, entry.total - paid)
}

export function statementTotals(entries: AccountEntry[]) {
  const invoices = entries.filter(e => e.type === 'invoice')
  const totalOutstanding = invoices.reduce((s, e) => s + getOutstanding(e), 0)
  const totalCredit = invoices.reduce((s, e) => {
    const paid = (e.amountPaid ?? 0) + (e.creditApplied ?? 0)
    return s + Math.max(0, paid - e.total)
  }, 0)
  return { invoices, totalOutstanding, totalCredit }
}

export function buildStatementHtml(entries: AccountEntry[]): string {
  const { invoices, totalOutstanding, totalCredit } = statementTotals(entries)

  const rowsHtml = invoices.map(e => {
    const outstanding = getOutstanding(e)
    const paid = e.amountPaid ?? 0
    const statusCls = outstanding > 0
      ? 'color:#b91c1c;font-weight:700'
      : 'color:#15803d;font-weight:700'
    const statusLabel = outstanding > 0 ? `Due: R ${money(outstanding)}` : 'Paid'
    return `<tr>
      <td style="padding:8px 12px;font-size:12px;">${new Date(e.date).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
      <td style="padding:8px 12px;font-size:12px;font-weight:600;">#${e.ref}</td>
      <td style="padding:8px 12px;font-size:12px;">${e.status.charAt(0).toUpperCase() + e.status.slice(1)}</td>
      <td style="padding:8px 12px;text-align:right;font-size:12px;">R ${money(e.total)}</td>
      <td style="padding:8px 12px;text-align:right;font-size:12px;">R ${money(paid)}</td>
      <td style="padding:8px 12px;text-align:right;font-size:12px;${statusCls}">${statusLabel}</td>
    </tr>`
  }).join('')

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Account Statement</title>
  <style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:-apple-system,sans-serif;padding:20mm}
  h1{font-size:24px;font-weight:800;margin-bottom:4px}
  .sub{font-size:13px;color:#6b7280;margin-bottom:28px}
  table{width:100%;border-collapse:collapse;margin-top:20px}
  thead tr{border-bottom:2px solid #111}
  th{padding:8px 12px;text-align:left;font-size:11px;font-weight:700;text-transform:uppercase;color:#6b7280}
  th.r{text-align:right}
  tbody tr{border-bottom:1px solid #f3f4f6}
  tbody tr:nth-child(even){background:#f9fafb}
  .summary{margin-top:24px;text-align:right}
  .summary p{font-size:13px;margin-bottom:4px}
  .due{font-size:16px;font-weight:800;color:#b91c1c}
  .credit{font-size:16px;font-weight:800;color:#15803d}
  @page{size:A4;margin:0}</style>
  </head><body>
  <h1>Account Statement</h1>
  <p class="sub">Generated ${new Date().toLocaleDateString('en-ZA', { day: '2-digit', month: 'long', year: 'numeric' })}</p>
  <table>
    <thead><tr>
      <th>Date</th><th>Invoice #</th><th>Status</th>
      <th class="r">Total</th><th class="r">Paid</th><th class="r">Balance</th>
    </tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="summary">
    ${totalOutstanding > 0 ? `<p class="due">Amount Due: R ${money(totalOutstanding)}</p>` : ''}
    ${totalCredit > 0 ? `<p class="credit">Credit: R ${money(totalCredit)}</p>` : ''}
    ${totalOutstanding === 0 && totalCredit === 0 ? '<p style="color:#15803d;font-weight:700;">All invoices paid — account is clear</p>' : ''}
  </div>
  </body></html>`
}
