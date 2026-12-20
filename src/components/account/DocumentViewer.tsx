'use client'

import { useEffect, useRef, useState } from 'react'
import { SHIPPING_STAGE_COLOR, type ShippingProgress } from '@/lib/shipping-progress'

interface LoadedDoc {
  docNumber: string
  label: string
  html: string
}

/**
 * Full-screen Quote / Sales Order / Invoice viewer for the client account.
 * The HTML comes from /api/account/documents/[id], built by the same generator admin
 * prints with — what the client sees here is the document admin sent.
 */
export default function DocumentViewer({ id, shipping, onClose }: { id: string; shipping?: ShippingProgress; onClose: () => void }) {
  const [doc, setDoc] = useState<LoadedDoc | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'download' | 'email' | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    let alive = true
    fetch(`/api/account/documents/${encodeURIComponent(id)}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}))
        if (!alive) return
        if (r.ok) setDoc(data)
        else setError(data.error || 'Could not open this document')
      })
      .catch(() => alive && setError('Could not open this document'))
    return () => { alive = false }
  }, [id])

  // Esc closes; the page behind must not scroll while the viewer is up.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [onClose])

  async function download() {
    const body = frameRef.current?.contentDocument?.body
    if (!doc || !body) return
    setBusy('download'); setNote(null)
    try {
      const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')])
      const canvas = await html2canvas(body, { scale: 2, useCORS: true, backgroundColor: '#ffffff', windowWidth: 794 })
      const pdf = new jsPDF({ unit: 'mm', format: 'a4' })
      const pageW = pdf.internal.pageSize.getWidth()
      const pageH = pdf.internal.pageSize.getHeight()
      const imgH = (canvas.height * pageW) / canvas.width
      const img = canvas.toDataURL('image/jpeg', 0.92)
      // One tall image, shifted up a page at a time.
      let offset = 0
      pdf.addImage(img, 'JPEG', 0, 0, pageW, imgH)
      while (imgH - offset > pageH + 0.5) {
        offset += pageH
        pdf.addPage()
        pdf.addImage(img, 'JPEG', 0, -offset, pageW, imgH)
      }
      pdf.save(`${doc.docNumber || doc.label}.pdf`)
    } catch {
      setNote({ ok: false, text: 'Download failed — try Print and choose “Save as PDF”' })
    } finally {
      setBusy(null)
    }
  }

  async function email() {
    setBusy('email'); setNote(null)
    try {
      const r = await fetch(`/api/account/documents/${encodeURIComponent(id)}`, { method: 'POST' })
      const data = await r.json().catch(() => ({}))
      setNote(r.ok
        ? { ok: true, text: `Sent to ${data.email || 'your email address'}` }
        : { ok: false, text: data.error || 'Could not send the email' })
    } catch {
      setNote({ ok: false, text: 'Could not send the email' })
    } finally {
      setBusy(null)
    }
  }

  const btn = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed'

  return (
    <div className="fixed inset-0 z-[9999] flex flex-col bg-gray-900/95" role="dialog" aria-modal="true">
      <div className="flex items-center gap-2 px-3 py-2 bg-gray-900 flex-wrap">
        <button onClick={onClose} className={`${btn} bg-gray-700 text-white hover:bg-gray-600`}>✕ Close</button>
        <span className="text-gray-300 text-sm font-medium mr-auto truncate">
          {doc ? `${doc.label} ${doc.docNumber}` : ''}
          {shipping && (
            <span className={`ml-2 inline-block text-xs px-2 py-0.5 rounded-full font-semibold ${SHIPPING_STAGE_COLOR[shipping.stage]} ${shipping.stage === 'shipped' ? 'ring-1 ring-gray-500' : ''}`}>
              🚚 {shipping.label}
              {shipping.stage === 'shipped' && shipping.courier ? ` · ${shipping.courier}` : ''}
              {shipping.stage === 'shipped' && shipping.trackingNumber ? ` · ${shipping.trackingNumber}` : ''}
            </span>
          )}
        </span>
        {note && <span className={`text-xs font-semibold ${note.ok ? 'text-green-400' : 'text-red-400'}`}>{note.text}</span>}
        <button onClick={() => frameRef.current?.contentWindow?.print()} disabled={!doc || busy !== null}
          className={`${btn} bg-gray-700 text-white hover:bg-gray-600`}>🖨 Print</button>
        <button onClick={download} disabled={!doc || busy !== null}
          className={`${btn} bg-blue-600 text-white hover:bg-blue-700`}>
          {busy === 'download' ? 'Preparing…' : '⬇ Download PDF'}
        </button>
        <button onClick={email} disabled={!doc || busy !== null}
          className={`${btn} bg-red-600 text-white hover:bg-red-700`}>
          {busy === 'email' ? 'Sending…' : '✉ Email to me'}
        </button>
      </div>
      <div className="flex-1 overflow-hidden flex justify-center bg-gray-200">
        {error ? (
          <p className="self-center text-red-600 font-semibold bg-white px-6 py-4 rounded-xl">{error}</p>
        ) : !doc ? (
          <div className="self-center w-10 h-10 border-4 border-red-600 border-t-transparent rounded-full animate-spin" />
        ) : (
          <iframe ref={frameRef} srcDoc={doc.html} title={`${doc.label} ${doc.docNumber}`}
            className="w-full max-w-[900px] h-full bg-white border-0 shadow-xl" />
        )}
      </div>
    </div>
  )
}
