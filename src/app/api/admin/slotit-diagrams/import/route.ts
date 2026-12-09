import { NextRequest, NextResponse } from 'next/server'
import { blobRead, blobWrite } from '@/lib/blob-storage'
import { r2Upload } from '@/lib/r2-storage'
import {
  parseSlotItCarPage, SLOTIT_DIAGRAM_KEYS,
  type StoredSlotItCar, type SlotItDiagramIndex,
} from '@/lib/slotit-diagrams-parse'
import { fetchAlbumSpecs } from '@/lib/slotit-album-specs'

/**
 * POST /api/admin/slotit-diagrams/import?page=1&perPage=10
 *
 * Imports slot.it car pages (BODY / CHASSIS SPARES parts diagrams) one page of
 * WordPress posts at a time, copying every diagram and part photo into our R2
 * storage (slotit/…) so our product pages never hot-link slot.it. Call page 1,
 * 2, … until `done` — the response says how many pages there are.
 *
 * Idempotent: a photo already copied (images.json keyed by its slot.it URL) is
 * not fetched again, and a car is overwritten with its latest parse. Admin only
 * (middleware gates /api/admin). Writes nothing to products or stock.
 */
export const dynamic = 'force-dynamic'
export const maxDuration = 300

const WP = 'https://www.slot.it/wp-json/wp/v2/posts'
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; R66Slot catalogue import)' }
const FIELDS = '_fields=id,link,title,content'

interface WpPost { id: number; link: string; title: { rendered: string }; content?: { rendered: string } }

/**
 * slot.it's server is slow and some of its pages are broken: CA25g's post took
 * 183 s to answer 500 on the API and 110 s to 500 as a web page (2 Dec 2026).
 * Every call is capped so one bad post is skipped instead of running the request
 * past Cloudflare's 100 s limit.
 */
const REST_MS = 25_000
const HTML_MS = 25_000
const IMAGE_MS = 20_000

function fetchT(url: string, ms: number) {
  return fetch(url, { headers: UA, cache: 'no-store', signal: AbortSignal.timeout(ms) })
}

async function getJson(url: string): Promise<{ ok: boolean; data: any; total: number; totalPages: number }> {
  try {
    const r = await fetchT(url, REST_MS)
    if (!r.ok) return { ok: false, data: null, total: 0, totalPages: 0 }
    return {
      ok: true,
      data: await r.json(),
      total: Number(r.headers.get('x-wp-total')) || 0,
      totalPages: Number(r.headers.get('x-wp-totalpages')) || 0,
    }
  } catch {
    return { ok: false, data: null, total: 0, totalPages: 0 }
  }
}

/**
 * One page of posts. slot.it's REST API 500s on a few posts when content is
 * included, which kills the whole page — so on failure each post is fetched on
 * its own, and a post that still fails is read from its public HTML page.
 */
async function loadPosts(page: number, perPage: number) {
  const whole = await getJson(`${WP}?per_page=${perPage}&page=${page}&${FIELDS}`)
  if (whole.ok) return { posts: whole.data as WpPost[], totalPages: whole.totalPages, fallbacks: 0, failed: [] as string[] }

  const posts: WpPost[] = []
  const failed: string[] = []
  let fallbacks = 0
  let totalPages = 0
  const first = (page - 1) * perPage + 1
  for (let n = first; n < first + perPage; n++) {
    // With one post per request the whole-page call above WAS this post — don't repeat it.
    if (perPage > 1) {
      const one = await getJson(`${WP}?per_page=1&page=${n}&${FIELDS}`)
      if (one.ok && one.data[0]) { posts.push(one.data[0]); continue }
    }
    const meta = await getJson(`${WP}?per_page=1&page=${n}&_fields=id,link,title`)
    if (meta.ok && perPage === 1) totalPages = meta.totalPages
    const p = meta.ok ? (meta.data[0] as WpPost | undefined) : undefined
    if (!p) { failed.push(`post #${n}`); continue }
    const html = await fetchT(p.link, HTML_MS).then((r) => (r.ok ? r.text() : '')).catch(() => '')
    if (html) { posts.push({ ...p, content: { rendered: html } }); fallbacks++ }
    else failed.push(p.link)
  }
  if (!totalPages) {
    const head = await getJson(`${WP}?per_page=${perPage}&page=1&_fields=id`)
    totalPages = head.totalPages
  }
  return { posts, totalPages, fallbacks, failed }
}

function r2KeyFor(url: string): string {
  // …/uploads/2019/04/PA44_chassis.jpg → slotit/2019-04-PA44_chassis.jpg (same name in
  // two upload months must not collide).
  const m = url.match(/uploads\/(\d{4})\/(\d{2})\/([^/?#]+)$/)
  const name = (m ? `${m[1]}-${m[2]}-${m[3]}` : url.split('/').pop() || 'image').replace(/[^A-Za-z0-9._-]/g, '_')
  return `slotit/${name}`
}

async function copyImage(url: string, images: Record<string, string>): Promise<{ url: string; copied: boolean; error?: string }> {
  if (!url) return { url: '', copied: false }
  if (images[url]) return { url: images[url], copied: false }
  try {
    const r = await fetchT(url, IMAGE_MS)
    if (!r.ok) return { url: '', copied: false, error: `${r.status} ${url}` }
    const type = r.headers.get('content-type') || 'image/jpeg'
    if (!type.startsWith('image/')) return { url: '', copied: false, error: `not an image: ${url}` }
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length > 10 * 1024 * 1024) return { url: '', copied: false, error: `too large: ${url}` }
    const ours = await r2Upload(r2KeyFor(url), buf, type)
    images[url] = ours
    return { url: ours, copied: true }
  } catch (e: any) {
    return { url: '', copied: false, error: `${e?.message || 'fetch failed'} ${url}` }
  }
}

export async function POST(req: NextRequest) {
  const page = Math.max(1, Number(req.nextUrl.searchParams.get('page')) || 1)
  const perPage = Math.min(20, Math.max(1, Number(req.nextUrl.searchParams.get('perPage')) || 10))

  try {
    const { posts, totalPages, fallbacks, failed } = await loadPosts(page, perPage)
    const [index, images] = await Promise.all([
      blobRead<SlotItDiagramIndex>(SLOTIT_DIAGRAM_KEYS.index, { updatedAt: '', cars: {} }),
      blobRead<Record<string, string>>(SLOTIT_DIAGRAM_KEYS.images, {}),
    ])

    const imported: string[] = []
    const skipped: string[] = []
    const imageErrors: string[] = []
    let imagesCopied = 0

    for (const post of posts) {
      const parsed = parseSlotItCarPage(post.content?.rendered || '', post.title?.rendered || '', post.link)
      if (!parsed) { skipped.push(post.link); continue }
      const pinCount = parsed.diagrams.reduce((n, d) => n + d.pins.length, 0)
      // slot.it has a few cars on two posts — keep the fuller diagram.
      const existing = index.cars[parsed.code]
      if (existing && existing.sourceUrl !== parsed.sourceUrl && existing.pins > pinCount) {
        skipped.push(`${parsed.code} (fuller copy already stored)`)
        continue
      }

      const diagrams: StoredSlotItCar['diagrams'] = []
      for (const d of parsed.diagrams) {
        const base = await copyImage(d.sourceImage, images)
        if (base.copied) imagesCopied++
        if (base.error) imageErrors.push(base.error)
        const pins = []
        for (const p of d.pins) {
          const pic = await copyImage(p.sourceImage, images)
          if (pic.copied) imagesCopied++
          if (pic.error) imageErrors.push(pic.error)
          pins.push({ ...p, image: pic.url })
        }
        // A diagram whose photo could not be copied cannot be shown.
        if (base.url) diagrams.push({ ...d, image: base.url, pins })
      }
      if (diagrams.length === 0) { skipped.push(`${parsed.code} (no photos copied)`); continue }

      // The album's spec card — read once per album; a re-import of the same album keeps it.
      const prev = await blobRead<StoredSlotItCar | null>(SLOTIT_DIAGRAM_KEYS.car(parsed.code), null)
      let specs = prev && prev.albumPdf === parsed.albumPdf && prev.specs ? prev.specs : null
      let specsReadAt = specs ? prev?.specsReadAt : undefined
      if (!specs && parsed.albumPdf) {
        const got = await fetchAlbumSpecs(parsed.albumPdf)
        specs = got.specs
        specsReadAt = new Date().toISOString()
      }
      const car: StoredSlotItCar = { ...parsed, diagrams, specs, specsReadAt, importedAt: new Date().toISOString() }
      await blobWrite(SLOTIT_DIAGRAM_KEYS.car(parsed.code), car)
      index.cars[parsed.code] = {
        model: parsed.model,
        subtitle: parsed.subtitle,
        sourceUrl: parsed.sourceUrl,
        pins: pinCount,
      }
      imported.push(parsed.code)
    }

    index.updatedAt = new Date().toISOString()
    await Promise.all([
      blobWrite(SLOTIT_DIAGRAM_KEYS.index, index),
      blobWrite(SLOTIT_DIAGRAM_KEYS.images, images),
    ])

    return NextResponse.json({
      page,
      totalPages,
      done: page >= totalPages,
      posts: posts.length,
      restFallbacks: fallbacks,
      unreadable: failed,
      imported,
      skipped,
      imagesCopied,
      imageErrors,
      carsStored: Object.keys(index.cars).length,
    })
  } catch (err: any) {
    console.error('[slotit-diagrams/import]', err)
    return NextResponse.json({ error: err?.message || 'Import failed' }, { status: 500 })
  }
}

/** GET — what is stored: car count and when it last ran. */
export async function GET() {
  const index = await blobRead<SlotItDiagramIndex>(SLOTIT_DIAGRAM_KEYS.index, { updatedAt: '', cars: {} })
  return NextResponse.json({ updatedAt: index.updatedAt, cars: Object.keys(index.cars).length, codes: Object.keys(index.cars).sort() })
}
