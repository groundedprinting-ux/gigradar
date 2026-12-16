import { clamp, distKm } from './geo'
import type { HistoryModel } from './history'
import { isOpen } from './hours'
import { expectedRate } from './relocation'
import { combine, eventsScore, FACTOR_LABEL, weatherAt, weatherScore } from './scoring'
import { mealPeriod } from './timecurve'
import type { AreaData, Factor, Meal, Poi, Weights } from './types'

export interface HourPrediction {
  at: Date; dow: number; hour: number; meal: Meal
  demand: number; confidence: number; factors: Factor[]; personalShare: number
  holiday: string | null; wxDesc: string | null
}

export type ShiftMode = 'morning' | 'evening' | 'split' | 'full' | 'max' | 'min_drive'
export const MODE_LABEL: Record<ShiftMode, string> = {
  morning: 'Morning', evening: 'Evening', split: 'Split shift', full: 'Full day', max: 'Max earnings', min_drive: 'Minimum driving',
}

export interface Block { start: number; end: number; avg: number; estEarnings: number }
export interface DayPlan { date: Date; blocks: Block[]; breaks: { start: number; end: number; reason: string }[]; notes: string[]; totalHours: number; estEarnings: number }

/** Restaurants used for the area-wide "open share": nearest 400 with known hours (keeps it fast). */
export function samplePool(pois: Poi[], lat: number, lon: number, n = 400): Poi[] {
  return pois.filter((p) => p.kind === 'food' && p.opening_hours)
    .map((p) => ({ p, d: distKm(lat, lon, p.lat, p.lon) })).sort((a, b) => a.d - b.d).slice(0, n).map((x) => x.p)
}

export function predictWeek(area: AreaData | null, history: HistoryModel, weights: Weights, center: { lat: number; lon: number }, start = new Date()): HourPrediction[][] {
  const pool = area ? samplePool(area.pois, center.lat, center.lon) : []
  const totalFood = area?.pois.filter((p) => p.kind === 'food').length ?? 0
  const hoursUsable = pool.length >= 5 && pool.length / Math.max(1, Math.min(totalFood, 400)) >= 0.2
  const day0 = new Date(start); day0.setHours(0, 0, 0, 0)
  const raw: { at: Date; open: number | null }[] = []
  for (let d = 0; d < 7; d++)
    for (let h = 0; h < 24; h++) {
      const at = new Date(day0); at.setDate(day0.getDate() + d); at.setHours(h, 30, 0, 0)
      let open: number | null = null
      if (hoursUsable) {
        let k = 0, o = 0
        for (const p of pool) { const s = isOpen(p, at); if (s !== null) { k++; if (s) o++ } }
        open = k ? o / k : null
      }
      raw.push({ at, open })
    }
  const maxOpen = Math.max(1e-6, ...raw.map((r) => r.open ?? 0))
  const days: HourPrediction[][] = []
  for (let d = 0; d < 7; d++) {
    const row: HourPrediction[] = []
    for (let h = 0; h < 24; h++) {
      const { at, open } = raw[d * 24 + h]
      const ti = history.timeIndex(at.getDay(), h)
      const wxh = weatherAt(area, at)
      const wx = weatherScore(wxh, history.rainMultiplier)
      const ev = eventsScore(area, at, center.lat, center.lon)
      const factors: Factor[] = [
        { key: 'time_of_day', label: FACTOR_LABEL.time_of_day, weight: weights.time_of_day, score: Math.round(ti.value * 100), note: '', source: '' },
        { key: 'open_restaurants', label: FACTOR_LABEL.open_restaurants, weight: weights.open_restaurants, score: open == null ? null : clamp((100 * open) / maxOpen), note: open == null ? 'hours coverage too low' : `${Math.round(open * 100)}% of sampled restaurants open`, source: 'OSM' },
        { key: 'weather', label: FACTOR_LABEL.weather, weight: weights.weather, score: wx.score, note: wx.note, source: '' },
        { key: 'events', label: FACTOR_LABEL.events, weight: weights.events, score: ev.score, note: ev.note, source: '' },
      ]
      const { score, availableShare } = combine(factors)
      const hol = area?.holidays.find((x) => x.date === localDate(at)) ?? null
      row.push({
        at, dow: at.getDay(), hour: h, meal: mealPeriod(h), demand: Math.round(score),
        confidence: Math.round(100 * availableShare * (ti.personalShare ? 1 : 0.85)), factors, personalShare: ti.personalShare,
        holiday: hol?.name ?? null, wxDesc: wxh?.desc ?? null,
      })
    }
    days.push(row)
  }
  return days
}

function bestWindow(day: HourPrediction[], len: number, from: number, to: number, after = -1): Block | null {
  let best: Block | null = null
  for (let s = Math.max(from, after + 1); s <= to && s + len <= 24; s++) {
    const seg = day.slice(s, s + len)
    const avg = seg.reduce((a, x) => a + x.demand, 0) / len
    if (!best || avg > best.avg) best = { start: s, end: s + len, avg, estEarnings: 0 }
  }
  return best
}

function blocksFromHours(hours: number[], day: HourPrediction[]): Block[] {
  const sorted = [...hours].sort((a, b) => a - b)
  const blocks: Block[] = []
  for (const h of sorted) {
    const last = blocks[blocks.length - 1]
    if (last && last.end === h) last.end = h + 1
    else blocks.push({ start: h, end: h + 1, avg: 0, estEarnings: 0 })
  }
  for (const b of blocks) b.avg = day.slice(b.start, b.end).reduce((a, x) => a + x.demand, 0) / (b.end - b.start)
  return blocks
}

export function planDay(day: HourPrediction[], mode: ShiftMode, maxHours: number, baseRate: number, now = new Date()): DayPlan {
  const isToday = day[0].at.toDateString() === now.toDateString()
  const after = isToday ? now.getHours() - 1 : -1 // never plan hours that already passed
  const usable = (h: number) => h > after
  let blocks: Block[] = []
  const breaks: DayPlan['breaks'] = []
  const notes: string[] = []
  const push = (b: Block | null) => { if (b) blocks.push(b) }
  switch (mode) {
    case 'morning': push(bestWindow(day, 4, 6, 10, after)); break
    case 'evening': push(bestWindow(day, 5, 15, 19, after)); break
    case 'split': {
      const lunch = bestWindow(day, 3, 10, 12, after)
      const dinner = bestWindow(day, 4, Math.max(16, lunch ? lunch.end + 1 : 16), 19, after)
      push(lunch); push(dinner)
      if (lunch && dinner) breaks.push({ start: lunch.end, end: dinner.start, reason: 'Afternoon lull between rushes — rest, eat, refuel' })
      break
    }
    case 'full': {
      const len = Math.min(maxHours, 9)
      const b = bestWindow(day, len, 8, 24 - len, after)
      push(b)
      if (b) {
        const inside = day.slice(b.start + 1, b.end - 1)
        const low = [...inside].sort((x, y) => x.demand - y.demand)[0]
        if (low && low.demand < 50) breaks.push({ start: low.hour, end: low.hour + 1, reason: 'Lowest-demand hour inside your shift — take your break here' })
      }
      break
    }
    case 'max': {
      const ranked = day.filter((x) => usable(x.hour) && x.demand >= 55).sort((a, b) => b.demand - a.demand).slice(0, maxHours).map((x) => x.hour)
      // Fill single-hour holes when the hole itself is not dead — avoids pointless log-off/log-on.
      const set = new Set(ranked)
      for (const h of ranked) if (!set.has(h + 1) && set.has(h + 2) && day[h + 1]?.demand >= 40 && set.size < maxHours) set.add(h + 1)
      blocks = blocksFromHours([...set], day)
      for (let k = 1; k < blocks.length; k++) breaks.push({ start: blocks[k - 1].end, end: blocks[k].start, reason: 'Demand dips — break or reposition' })
      break
    }
    case 'min_drive': {
      const peaks = day.filter((x) => usable(x.hour) && x.demand >= 68).map((x) => x.hour)
      blocks = blocksFromHours(peaks, day).sort((a, b) => b.avg - a.avg).slice(0, 2).sort((a, b) => a.start - b.start)
      notes.push('Peak hours only. Park in one zone and let orders come to you; skip relocating.')
      break
    }
  }
  blocks = blocks.filter((b) => b.end - 1 > after).map((b) => ({ ...b, start: Math.max(b.start, after + 1) }))
  for (const b of blocks) b.estEarnings = day.slice(b.start, b.end).reduce((a, x) => a + expectedRate(x.demand, baseRate), 0)
  if (!blocks.length) notes.push(isToday ? 'No good window left today for this mode.' : 'No hours meet this mode’s threshold.')
  const hol = day.find((x) => x.holiday)?.holiday
  if (hol) notes.push(`${hol} — holiday adjustments are heuristic.`)
  const totalHours = blocks.reduce((a, b) => a + b.end - b.start, 0)
  return { date: day[0].at, blocks, breaks, notes, totalHours, estEarnings: blocks.reduce((a, b) => a + b.estEarnings, 0) }
}

export const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export const hourLabel = (h: number) => `${((h + 11) % 12) + 1}${h < 12 || h === 24 ? 'a' : 'p'}`
