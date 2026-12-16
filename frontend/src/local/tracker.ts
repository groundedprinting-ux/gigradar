/** Earnings tracker logic for phone-only mode (mirrors backend/app/tracker.py). */
import type { Delivery, Settings, Shift, Summary } from '../lib/types'

export const SHIFT_COLS = ['date', 'platform', 'start_time', 'end_time', 'online_minutes', 'active_minutes', 'miles', 'fuel_cost', 'earnings', 'tips', 'start_lat', 'start_lon', 'weather_code', 'notes']
export const DELIVERY_COLS = ['ts', 'platform', 'restaurant_name', 'osm_id', 'pickup_lat', 'pickup_lon', 'payout', 'tip', 'miles', 'duration_minutes', 'wait_minutes', 'weather_code', 'notes']
const NUMERIC = new Set(['online_minutes', 'active_minutes', 'miles', 'fuel_cost', 'earnings', 'tips', 'start_lat', 'start_lon', 'pickup_lat', 'pickup_lon', 'payout', 'tip', 'duration_minutes', 'wait_minutes', 'weather_code'])
const ALIASES: Record<string, string[]> = {
  date: ['date', 'day', 'shift date'], ts: ['ts', 'timestamp', 'datetime', 'date/time', 'time', 'date'], platform: ['platform', 'app', 'service', 'company'],
  earnings: ['earnings', 'base pay', 'pay', 'total pay', 'payout', 'amount'], tips: ['tips', 'tip', 'customer tips'],
  payout: ['payout', 'pay', 'base pay', 'total pay', 'earnings', 'amount'], tip: ['tip', 'tips', 'customer tip'],
  miles: ['miles', 'mileage', 'distance', 'distance (mi)'], online_minutes: ['online_minutes', 'online minutes', 'dash time (min)', 'online time (min)'],
  active_minutes: ['active_minutes', 'active minutes', 'active time (min)'], fuel_cost: ['fuel_cost', 'fuel', 'gas', 'fuel cost'],
  restaurant_name: ['restaurant_name', 'restaurant', 'store', 'merchant', 'pickup'], duration_minutes: ['duration_minutes', 'duration', 'minutes'], wait_minutes: ['wait_minutes', 'wait', 'wait time'],
}

export class ValidationError extends Error {}

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).replace(/[$,]/g, '').trim()
  if (!s) return null
  const n = Number(s)
  if (!Number.isFinite(n)) throw new ValidationError(`not a number: ${v}`)
  return n
}
function platform(v: unknown) {
  const s = String(v ?? 'doordash').toLowerCase().replace(/[\s_]/g, '')
  if (s.includes('uber')) return 'ubereats'
  if (s.includes('door') || s === 'dd') return 'doordash'
  return ['both', 'other'].includes(s) ? s : 'other'
}
function clean(row: Record<string, unknown>, cols: string[]) {
  const out: Record<string, unknown> = {}
  for (const c of cols) {
    const v = row[c]
    out[c] = NUMERIC.has(c) ? num(v) : v == null || v === '' ? null : String(v).trim()
  }
  out.platform = platform(row.platform)
  return out
}
const pad = (n: number) => String(n).padStart(2, '0')

export function parseDate(s: string): string {
  s = s.trim()
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/)
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(+m[1])}-${pad(+m[2])}`
  throw new ValidationError(`unrecognized date: ${s}`)
}
export function parseDateTime(s: string): string {
  s = s.trim()
  const d = parseDate(s)
  const t = s.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?/)
  let hh = 0, mm = 0
  if (t && s.indexOf(t[0]) > 5) {
    hh = +t[1]; mm = +t[2]
    if (t[3]) { const pm = t[3].toLowerCase() === 'pm'; if (hh === 12) hh = pm ? 12 : 0; else if (pm) hh += 12 }
  }
  return `${d}T${pad(hh)}:${pad(mm)}`
}

export function validateShift(r: Record<string, unknown>): Shift {
  const c = clean(r, SHIFT_COLS)
  if (!c.date) throw new ValidationError('date is required')
  c.date = parseDate(String(c.date))
  if (c.online_minutes == null && c.start_time && c.end_time) {
    const [a, b] = [String(c.start_time), String(c.end_time)].map((x) => { const [h, m] = x.split(':').map(Number); return h * 60 + (m || 0) })
    c.online_minutes = (b - a + 1440) % 1440
  }
  for (const k of ['online_minutes', 'miles', 'earnings', 'tips']) {
    c[k] = c[k] ?? 0
    if ((c[k] as number) < 0) throw new ValidationError(`${k} cannot be negative`)
  }
  return c as unknown as Shift
}

export function validateDelivery(r: Record<string, unknown>): Delivery {
  const c = clean(r, DELIVERY_COLS)
  if (!c.ts) throw new ValidationError('date/time is required')
  c.ts = parseDateTime(String(c.ts))
  c.payout = c.payout ?? 0; c.tip = c.tip ?? 0
  if ((c.payout as number) < 0 || (c.tip as number) < 0) throw new ValidationError('payout/tip cannot be negative')
  return c as unknown as Delivery
}

// ------------------------------------------------------------------ stats
interface Row { date: string; platform: string; gross: number; tips: number; online: number; active: number; miles: number; fuel: number; maint: number; est: boolean }

function rows(shifts: Shift[], dels: Delivery[], s: Settings): Row[] {
  const out: Row[] = []
  const days = new Set<string>()
  const cost = (miles: number, fuel: number | null | undefined) => ({ fuel: fuel ?? (miles / Math.max(1e-6, s.mpg)) * s.fuel_price, maint: miles * s.maintenance_per_mile, est: fuel == null })
  for (const x of shifts) {
    days.add(x.date)
    const c = cost(x.miles || 0, x.fuel_cost)
    out.push({ date: x.date, platform: x.platform, gross: (x.earnings || 0) + (x.tips || 0), tips: x.tips || 0, online: x.online_minutes || 0, active: x.active_minutes || 0, miles: x.miles || 0, ...c })
  }
  for (const d of dels) {
    const day = d.ts.slice(0, 10)
    if (days.has(day)) continue
    const c = cost(d.miles || 0, null), mins = d.duration_minutes || 0
    out.push({ date: day, platform: d.platform, gross: d.payout + d.tip, tips: d.tip, online: mins, active: mins, miles: d.miles || 0, ...c })
  }
  return out
}

const r2 = (v: number) => Math.round(v * 100) / 100
export function summarize(rs: Row[]): Summary {
  const gross = rs.reduce((a, r) => a + r.gross, 0), tips = rs.reduce((a, r) => a + r.tips, 0)
  const online = rs.reduce((a, r) => a + r.online, 0) / 60
  const act = rs.filter((r) => r.active), active = act.reduce((a, r) => a + r.active, 0) / 60
  const miles = rs.reduce((a, r) => a + r.miles, 0), fuel = rs.reduce((a, r) => a + r.fuel, 0), maint = rs.reduce((a, r) => a + r.maint, 0)
  const net = gross - fuel - maint
  const bp: Record<string, number> = {}
  for (const r of rs) bp[r.platform] = r2((bp[r.platform] ?? 0) + r.gross)
  return {
    days: new Set(rs.map((r) => r.date)).size, gross: r2(gross), tips: r2(tips), base: r2(gross - tips), online_hours: r2(online), active_hours: r2(active),
    miles: Math.round(miles * 10) / 10, fuel: r2(fuel), maintenance: r2(maint), net: r2(net),
    per_mile: miles ? r2(gross / miles) : null, gross_hourly: online ? r2(gross / online) : null,
    active_hourly: active ? r2(act.reduce((a, r) => a + r.gross, 0) / active) : null, net_hourly: online ? r2(net / online) : null,
    fuel_estimated: rs.some((r) => r.est), by_platform: bp,
  }
}

const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export function stats(shifts: Shift[], dels: Delivery[], s: Settings, ref = new Date()) {
  const rs = rows(shifts, dels, s)
  const today = iso(ref)
  const ws = new Date(ref); ws.setDate(ref.getDate() - ((ref.getDay() + 6) % 7))
  const sel = (lo: string, hi: string) => rs.filter((r) => r.date >= lo && r.date <= hi)
  const group = (key: (r: Row) => string, n: number) => {
    const m = new Map<string, Row[]>()
    for (const r of rs) { const k = key(r); m.set(k, [...(m.get(k) ?? []), r]) }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-n).map(([period, v]) => ({ period, ...summarize(v) }))
  }
  const weekOf = (d: string) => { const x = new Date(`${d}T12:00`); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return iso(x) }
  return {
    today: summarize(sel(today, today)), this_week: summarize(sel(iso(ws), today)), this_month: summarize(sel(today.slice(0, 8) + '01', today)),
    all_time: summarize(rs), daily: group((r) => r.date, 60), weekly: group((r) => weekOf(r.date), 26), monthly: group((r) => r.date.slice(0, 7), 24),
  }
}

export function restaurantStats(dels: Delivery[]) {
  const m = new Map<string, Delivery[]>()
  for (const d of dels) {
    if (!d.osm_id && !d.restaurant_name) continue
    const k = d.osm_id ?? d.restaurant_name!.toLowerCase()
    m.set(k, [...(m.get(k) ?? []), d])
  }
  return [...m.entries()].map(([key, v]) => {
    const waits = v.filter((d) => d.wait_minutes != null)
    return { key, name: v.find((d) => d.restaurant_name)?.restaurant_name ?? '', osm_id: v.find((d) => d.osm_id)?.osm_id ?? null, deliveries: v.length,
      avg_earnings: r2(v.reduce((a, d) => a + d.payout + d.tip, 0) / v.length),
      avg_wait: waits.length ? Math.round((waits.reduce((a, d) => a + (d.wait_minutes || 0), 0) / waits.length) * 10) / 10 : null, wait_samples: waits.length }
  }).sort((a, b) => b.deliveries - a.deliveries)
}

// ------------------------------------------------------------------ CSV
function parseCsv(text: string): string[][] {
  const out: string[][] = []
  let row: string[] = [], cell = '', q = false
  text = text.replace(/^﻿/, '')
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') q = false; else cell += ch
    } else if (ch === '"') q = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some((c) => c !== '')) out.push(row)
      row = []
    } else cell += ch
  }
  row.push(cell)
  if (row.some((c) => c !== '')) out.push(row)
  return out
}

export function importCsv(kind: 'shifts' | 'deliveries', text: string) {
  const cols = kind === 'shifts' ? SHIFT_COLS : DELIVERY_COLS
  const validate = kind === 'shifts' ? validateShift : validateDelivery
  const [head, ...body] = parseCsv(text)
  const low = (head ?? []).map((h) => h.trim().toLowerCase())
  const used = new Set<number>(), mapping: Record<string, number> = {}
  for (const c of cols) for (const a of [c, ...(ALIASES[c] ?? [])]) { const i = low.indexOf(a); if (i >= 0 && !used.has(i)) { mapping[c] = i; used.add(i); break } }
  const ok: (Shift | Delivery)[] = [], errors: { line: number; error: string }[] = []
  body.forEach((cells, k) => {
    try { ok.push(validate(Object.fromEntries(Object.entries(mapping).map(([c, i]) => [c, cells[i]])))) }
    catch (e) { errors.push({ line: k + 2, error: (e as Error).message }) }
  })
  return { rows: ok, errors, columns_used: Object.fromEntries(Object.entries(mapping).map(([c, i]) => [c, head[i]])) }
}

export function toCsv(kind: 'shifts' | 'deliveries', list: Record<string, unknown>[]): string {
  const cols = ['id', ...(kind === 'shifts' ? SHIFT_COLS : DELIVERY_COLS)]
  const esc = (v: unknown) => { if (v == null) return ''; const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  return [cols.join(','), ...list.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n'
}
