import { GridIndex } from './geo'
import { heuristic } from './timecurve'
import type { Delivery, History, Shift } from './types'

/**
 * The learning engine. Transparent statistics only (no ML) — the spec asks to avoid ML until there
 * is enough real data. Everything here is derived from the user's own entries.
 */
export interface HistoryModel {
  /** $ per online hour, by weekday (0=Sun) × hour, plus observed hours */
  rate: number[][]
  hours: number[][]
  overallRate: number | null
  /** blended time factor 0–1 and how much of it came from the user's data (0–1) */
  timeIndex: (dow: number, hour: number) => { value: number; personalShare: number }
  deliveries: GridIndex<Delivery & { lat: number; lon: number }>
  avgPerDelivery: number | null
  avgPerDeliveryHour: number | null
  rainMultiplier: number | null
  platform: Record<string, { gross: number; hours: number; rate: number | null }>
  months: { month: string; rate: number | null; hours: number }[]
  shiftCount: number
  deliveryCount: number
}

const RAIN_CODES = (c: number | null | undefined) => c != null && ((c >= 51 && c <= 67) || (c >= 80 && c <= 82) || c >= 95)

function toMinutes(t?: string | null) {
  if (!t) return null
  const [h, m] = t.split(':').map(Number)
  return Number.isFinite(h) ? h * 60 + (m || 0) : null
}

/** Spread a shift's earnings over the clock hours it covered. */
export function shiftHours(s: Shift): { dow: number; hour: number; frac: number }[] {
  const start = toMinutes(s.start_time)
  let end = toMinutes(s.end_time)
  if (start == null || end == null) return []
  if (end <= start) end += 24 * 60
  const out: { dow: number; hour: number; frac: number }[] = []
  const base = new Date(`${s.date}T00:00:00`)
  for (let m = start; m < end; m += 60) {
    const segEnd = Math.min(end, Math.floor(m / 60) * 60 + 60)
    const frac = (segEnd - m) / 60
    const dt = new Date(base.getTime() + m * 60000)
    out.push({ dow: dt.getDay(), hour: dt.getHours(), frac })
    m = segEnd - 60
  }
  return out
}

export function buildHistory(h: History | null): HistoryModel {
  const rate = Array.from({ length: 7 }, () => Array(24).fill(0))
  const hours = Array.from({ length: 7 }, () => Array(24).fill(0))
  const gross = Array.from({ length: 7 }, () => Array(24).fill(0))
  let totalGross = 0, totalHours = 0
  let rainG = 0, rainH = 0, dryG = 0, dryH = 0
  const platform: HistoryModel['platform'] = {}
  const monthMap = new Map<string, { g: number; h: number }>()
  for (const s of h?.shifts ?? []) {
    const g = (s.earnings || 0) + (s.tips || 0)
    const hrs = (s.online_minutes || 0) / 60
    totalGross += g; totalHours += hrs
    const p = (platform[s.platform] ??= { gross: 0, hours: 0, rate: null })
    p.gross += g; p.hours += hrs
    const mm = monthMap.get(s.date.slice(0, 7)) ?? { g: 0, h: 0 }
    mm.g += g; mm.h += hrs; monthMap.set(s.date.slice(0, 7), mm)
    if (RAIN_CODES(s.weather_code)) { rainG += g; rainH += hrs } else if (s.weather_code != null) { dryG += g; dryH += hrs }
    const parts = shiftHours(s)
    const covered = parts.reduce((a, b) => a + b.frac, 0)
    for (const part of parts) {
      hours[part.dow][part.hour] += part.frac
      gross[part.dow][part.hour] += covered ? (g * part.frac) / covered : 0
    }
  }
  for (const p of Object.values(platform)) p.rate = p.hours ? p.gross / p.hours : null
  for (let d = 0; d < 7; d++) for (let hr = 0; hr < 24; hr++) rate[d][hr] = hours[d][hr] ? gross[d][hr] / hours[d][hr] : 0
  const overallRate = totalHours >= 1 ? totalGross / totalHours : null

  // Pooled weekday/weekend rate per hour helps when a specific weekday has few samples.
  const pooled = (weekend: boolean, hr: number) => {
    let g = 0, hs = 0
    for (let d = 0; d < 7; d++) if ((d === 0 || d === 6) === weekend) { g += gross[d][hr]; hs += hours[d][hr] }
    return { r: hs ? g / hs : 0, h: hs }
  }
  const maxRate = Math.max(1, ...rate.flat().filter((_v, i) => hours[Math.floor(i / 24)][i % 24] >= 1))

  const timeIndex = (dow: number, hour: number) => {
    const heur = heuristic(dow, hour)
    if (!overallRate) return { value: heur, personalShare: 0 }
    const own = hours[dow][hour] >= 1 ? { r: rate[dow][hour], h: hours[dow][hour] } : pooled(dow === 0 || dow === 6, hour)
    if (own.h < 1) return { value: heur, personalShare: 0 }
    // Personal signal: rate relative to your best hours; weight grows with observed hours (max 80 %).
    const w = Math.min(0.8, own.h / 20)
    const personal = Math.min(1, own.r / maxRate)
    return { value: (1 - w) * heur + w * personal, personalShare: w }
  }

  const located = (h?.deliveries ?? []).filter((d) => d.pickup_lat != null && d.pickup_lon != null)
    .map((d) => ({ ...d, lat: d.pickup_lat as number, lon: d.pickup_lon as number }))
  const all = h?.deliveries ?? []
  const avgPerDelivery = all.length ? all.reduce((a, d) => a + d.payout + d.tip, 0) / all.length : null
  const timed = all.filter((d) => d.duration_minutes)
  const avgPerDeliveryHour = timed.length >= 5
    ? timed.reduce((a, d) => a + d.payout + d.tip, 0) / (timed.reduce((a, d) => a + (d.duration_minutes || 0), 0) / 60) : null

  return {
    rate, hours, overallRate, timeIndex,
    deliveries: new GridIndex(located),
    avgPerDelivery, avgPerDeliveryHour,
    rainMultiplier: rainH >= 6 && dryH >= 6 && dryG > 0 ? rainG / rainH / (dryG / dryH) : null,
    platform,
    months: [...monthMap.entries()].sort().map(([month, v]) => ({ month, rate: v.h ? v.g / v.h : null, hours: v.h })),
    shiftCount: h?.shifts.length ?? 0,
    deliveryCount: all.length,
  }
}
