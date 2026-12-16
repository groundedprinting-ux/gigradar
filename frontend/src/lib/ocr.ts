/**
 * Read DoorDash / Uber Eats earnings screenshots on the phone (Tesseract.js, no upload) and turn
 * the text into a delivery or a weekly summary. Parsing is pure and unit-tested; every result is
 * shown to the user for review before anything is saved.
 */
import type { Poi } from './types'

export type Platform = 'doordash' | 'ubereats' | 'unknown'
export interface ParsedOrder {
  kind: 'order'; platform: Platform; ts: string; restaurant: string | null
  total: number | null; base: number | null; tip: number | null; miles: number | null; minutes: number | null
  confidence: number; notes: string[]
}
export interface ParsedWeek {
  kind: 'week'; platform: Platform; start: string; end: string
  total: number | null; tips: number | null; deliveries: number | null; activeMinutes: number | null; onlineMinutes: number | null; miles: number | null
  confidence: number; notes: string[]
}
export type Parsed = ParsedOrder | ParsedWeek

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const pad = (n: number) => String(n).padStart(2, '0')
const money = (s: string) => { const m = s.match(/\$\s?(\d{1,4}(?:,\d{3})*(?:\.\d{2})?)/); return m ? Number(m[1].replace(/,/g, '')) : null }
const allMoney = (s: string) => [...s.matchAll(/\$\s?(\d{1,4}(?:,\d{3})*\.\d{2})/g)].map((m) => Number(m[1].replace(/,/g, '')))

/** Common OCR slips on these screens: "S12.50" for "$12.50", "|" for "1", "O" for "0" inside numbers. */
export function cleanText(raw: string): string {
  return raw
    .replace(/(^|\s)[S§]\s?(\d+\.\d{2})/g, '$1$$$2')
    .replace(/(\d)[Oo](?=[\d.,])/g, '$10')
    .replace(/[|](\d)/g, '1$1')
    .replace(/ /g, ' ')
}

export function detectPlatform(t: string): Platform {
  const l = t.toLowerCase()
  const dd = (l.match(/doordash|dasher|dash time|customer tip|doordash pay|peak pay|dash summary/g) ?? []).length
  const ue = (l.match(/uber|fare|trip|your earnings|quest|surge|boost|online time|points/g) ?? []).length
  if (dd === 0 && ue === 0) return 'unknown'
  return dd >= ue ? 'doordash' : 'ubereats'
}

function lineAmount(lines: string[], re: RegExp): number | null {
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i])) continue
    const here = money(lines[i])
    if (here != null) return here
    const next = lines[i + 1] ? money(lines[i + 1]) : null // label and amount on separate lines
    if (next != null) return next
  }
  return null
}

function durationMinutes(s: string): number | null {
  const h = s.match(/(\d+)\s*(?:h|hr|hrs|hour|hours)\b/i), m = s.match(/(\d+)\s*(?:m|min|mins|minutes)\b/i)
  if (!h && !m) return null
  return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0)
}
function lineDuration(lines: string[], re: RegExp): number | null {
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i])) continue
    const d = durationMinutes(lines[i].replace(re, ' ')) ?? (lines[i + 1] ? durationMinutes(lines[i + 1]) : null)
    if (d != null) return d
  }
  return null
}

function findDate(t: string, fallback: Date): Date {
  const y = fallback.getFullYear()
  let d: Date | null = null
  const m1 = t.match(new RegExp(`\\b(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?`, 'i'))
  if (m1) d = new Date(Number(m1[3] ?? y), MONTHS.indexOf(m1[1].slice(0, 3).toLowerCase()), Number(m1[2]))
  const m2 = !d && t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/)
  if (m2) d = new Date(m2[3] ? Number(m2[3].length === 2 ? `20${m2[3]}` : m2[3]) : y, Number(m2[1]) - 1, Number(m2[2]))
  if (!d || Number.isNaN(d.getTime())) d = new Date(fallback)
  // A date "in the future" from a screenshot is really last year (e.g. Dec screenshot read in Jan).
  if (d.getTime() - fallback.getTime() > 2 * 864e5) d.setFullYear(d.getFullYear() - 1)
  const tm = t.match(/\b(\d{1,2}):(\d{2})\s*([AaPp])\.?\s*[Mm]\b/)
  if (tm) {
    let h = Number(tm[1]) % 12
    if (tm[3].toLowerCase() === 'p') h += 12
    d.setHours(h, Number(tm[2]), 0, 0)
  } else if (!m1 && !m2) d.setSeconds(0, 0)
  else d.setHours(fallback.getHours(), fallback.getMinutes(), 0, 0)
  return d
}
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const isoTs = (d: Date) => `${iso(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`

const NOISE = /total|tip|pay|fare|earn|base|boost|peak|surge|promo|adjust|distance|duration|mile|\bmi\b|min|deliver|order|trip|details|summary|week|today|help|back|cancel|\$|^\W*$|^\d|am\b|pm\b|doordash|dasher|uber|completed|pickup$|drop/i

function findRestaurant(lines: string[], known: Poi[]): string | null {
  // 1) Labelled: "Pickup: McDonald's", "from Chipotle", "Restaurant  Taco Bell"
  for (const l of lines) {
    const m = l.match(/(?:pick\s?up(?: from)?|from|restaurant|store)\s*[:\-–]?\s+([A-Za-z0-9'&.,\- ]{3,40})$/i)
    if (m && !/\$|\d{1,2}:\d{2}/.test(m[1])) return tidy(m[1])
  }
  // 2) A line that matches a restaurant we know is nearby (real OSM names)
  const names = known.filter((p) => p.name).map((p) => ({ n: p.name!, k: norm(p.name!) }))
  for (const l of lines) {
    const k = norm(l)
    if (k.length < 3) continue
    const hit = names.find((x) => x.k.length >= 3 && (k === x.k || k.startsWith(x.k) || x.k.startsWith(k)))
    if (hit) return hit.n
  }
  // 3) First plain-text line that isn't a label or number
  const cand = lines.find((l) => l.length >= 3 && l.length <= 40 && !NOISE.test(l) && /[a-z]/i.test(l))
  return cand ? tidy(cand) : null
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const tidy = (s: string) => s.replace(/\s{2,}/g, ' ').replace(/[.,\-–\s]+$/, '').trim()

export function parseScreenshot(rawText: string, opts: { taken?: Date; known?: Poi[] } = {}): Parsed {
  const text = cleanText(rawText)
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const platform = detectPlatform(text)
  const taken = opts.taken ?? new Date()
  const notes: string[] = []
  const lower = text.toLowerCase()

  // ---- weekly / daily summary?
  const range = text.match(new RegExp(`\\b(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})\\s*[-–—]\\s*(?:(${MONTHS.join('|')})[a-z]*\\.?\\s+)?(\\d{1,2})(?![\\d:])`, 'i'))
  const count = text.match(/(\d{1,3})\s*(?:deliveries|delivery|trips|orders)\b/i) ?? text.match(/(?:deliveries|trips|orders)\s*[:\-]?\s*(\d{1,3})\b/i)
  const looksWeekly = !!range || /weekly|this week|last week|daily summary|dash summary|earnings summary|week of/i.test(lower) || (!!count && Number(count[1]) > 1)
  if (looksWeekly) {
    let start = taken, end = taken
    if (range) {
      const y = taken.getFullYear()
      const m1 = MONTHS.indexOf(range[1].slice(0, 3).toLowerCase())
      const m2 = range[3] ? MONTHS.indexOf(range[3].slice(0, 3).toLowerCase()) : m1
      start = new Date(y, m1, Number(range[2])); end = new Date(y, m2, Number(range[4]))
      if (end < start) end.setFullYear(y + 1)
      if (start.getTime() - taken.getTime() > 2 * 864e5) { start.setFullYear(y - 1); end.setFullYear(end.getFullYear() - 1) }
    } else notes.push('No date range found — set the dates')
    const total = lineAmount(lines, /total|earnings|you earned|net pay/i) ?? (allMoney(text).sort((a, b) => b - a)[0] ?? null)
    const tips = lineAmount(lines, /customer tips?|\btips?\b/i)
    const activeMinutes = lineDuration(lines, /active time|active/i)
    const onlineMinutes = lineDuration(lines, /dash time|online time|online|time online/i)
    const milesM = text.match(/(\d{1,4}(?:\.\d)?)\s*mi(?:les)?\b/i)
    const conf = [total, tips, count, activeMinutes ?? onlineMinutes, range].filter((x) => x != null).length / 5
    if (total == null) notes.push('Total not found')
    return {
      kind: 'week', platform, start: iso(start), end: iso(end), total, tips, deliveries: count ? Number(count[1]) : null,
      activeMinutes, onlineMinutes, miles: milesM ? Number(milesM[1]) : null, confidence: Math.round(conf * 100), notes,
    }
  }

  // ---- single order
  const total = lineAmount(lines, /\btotal\b|your earnings|you earned|earnings/i) ?? (allMoney(text).sort((a, b) => b - a)[0] ?? null)
  const tip = lineAmount(lines, /customer tip|\btips?\b/i)
  const base = lineAmount(lines, /doordash pay|base pay|\bfare\b|delivery fee/i)
  const milesM = text.match(/(\d{1,3}(?:\.\d{1,2})?)\s*mi(?:les)?\b/i)
  const minutes = lineDuration(lines, /duration|total time|time on|delivery time/i) ?? (() => { const m = text.match(/(\d{1,3})\s*min(?:ute)?s?\b/i); return m ? Number(m[1]) : null })()
  const when = findDate(text, taken)
  const restaurant = findRestaurant(lines, opts.known ?? [])
  let fixedTotal = total
  if (base != null && tip != null && (total == null || Math.abs(total - (base + tip)) > 0.02 && total < base + tip)) {
    fixedTotal = Math.round((base + tip) * 100) / 100
    notes.push('Total set to pay + tip')
  }
  if (fixedTotal == null) notes.push('Pay not found')
  if (!restaurant) notes.push('Restaurant not found')
  const conf = [fixedTotal, tip ?? base, restaurant, milesM, /\d{1,2}:\d{2}/.test(text) ? 1 : null].filter((x) => x != null).length / 5
  return {
    kind: 'order', platform, ts: isoTs(when), restaurant, total: fixedTotal, base, tip,
    miles: milesM ? Number(milesM[1]) : null, minutes, confidence: Math.round(conf * 100), notes,
  }
}

// ------------------------------------------------------------------ OCR engine (loaded on first use)
type Worker = { recognize: (img: Blob | File) => Promise<{ data: { text: string } }>; terminate: () => Promise<unknown> }
let worker: Promise<Worker> | null = null

export async function readImage(file: File, onProgress?: (p: number) => void): Promise<string> {
  worker ??= (async () => {
    const { createWorker } = await import('tesseract.js')
    return createWorker('eng', 1, { logger: (m: { status: string; progress: number }) => { if (m.status === 'recognizing text') onProgress?.(m.progress) } }) as unknown as Worker
  })()
  const w = await worker
  const { data } = await w.recognize(await upscale(file))
  return data.text
}

/**
 * Prepare a screenshot for OCR: scale small images up, flip dark-mode screens to dark-on-light,
 * then push faint gray labels (dates, captions) to solid black so they aren't dropped.
 */
async function upscale(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file)
    const scale = bmp.width < 1000 ? 1.6 : 1
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale)
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bmp, 0, 0, c.width, c.height)
    const img = ctx.getImageData(0, 0, c.width, c.height)
    binarize(img.data)
    ctx.putImageData(img, 0, 0)
    return await new Promise((res) => c.toBlob((b) => res(b ?? file), 'image/png'))
  } catch { return file }
}

/** In-place: luminance → invert if the screen is mostly dark → threshold. Exported for tests. */
export function binarize(px: Uint8ClampedArray | number[], threshold = 200): void {
  let sum = 0
  const n = px.length / 4
  for (let i = 0; i < px.length; i += 4) sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
  const dark = sum / n < 128
  for (let i = 0; i < px.length; i += 4) {
    let y = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
    if (dark) y = 255 - y
    const v = y < threshold ? 0 : 255
    px[i] = px[i + 1] = px[i + 2] = v
  }
}
