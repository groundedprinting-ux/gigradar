import { clamp, distKm, GridIndex, KM_PER_MI, percentile } from './geo'
import type { HistoryModel } from './history'
import { isOpen } from './hours'
import { MEAL_LABEL, mealPeriod } from './timecurve'
import type { AreaData, Cell, Closure, Factor, FactorKey, HourWx, Poi, Tract, Weights, Zone } from './types'

export const FACTOR_LABEL: Record<FactorKey, string> = {
  restaurant_density: 'Restaurant density', time_of_day: 'Time of day & history', open_restaurants: 'Open restaurants',
  population: 'Residential population', weather: 'Weather', events: 'Events & holidays', history: 'Your delivery history',
}

export const RESTAURANT_KM = 1.2
export const POP_KM = 3
export const HISTORY_KM = 1.5
export const MIN_HISTORY = 5
export const GRAY_BELOW = 35

export function cellStep(radiusMi: number): number {
  if (radiusMi <= 3) return 0.006
  if (radiusMi <= 5) return 0.008
  if (radiusMi <= 10) return 0.012
  if (radiusMi <= 15) return 0.016
  return 0.024
}

/** Weighted mean over available factors: unavailable factors' weight is redistributed, never filled in. */
export function combine(factors: Factor[]): { score: number; availableShare: number } {
  const total = factors.reduce((a, f) => a + f.weight, 0)
  const avail = factors.filter((f) => f.score != null && f.weight > 0)
  const w = avail.reduce((a, f) => a + f.weight, 0)
  if (!w) return { score: 0, availableShare: 0 }
  return { score: avail.reduce((a, f) => a + f.weight * (f.score as number), 0) / w, availableShare: total ? w / total : 0 }
}

export function weatherScore(wx: Pick<HourWx, 'code' | 'temp_f' | 'precip_prob'> | null, rainMultiplier: number | null): { score: number | null; note: string } {
  if (!wx) return { score: null, note: 'Weather unavailable' }
  const c = wx.code
  let s = 45, note = 'Mild weather — normal demand'
  if (c >= 95) { s = 85; note = 'Thunderstorms — people stay in' }
  else if (c === 65 || c === 82 || c === 67) { s = 95; note = 'Heavy rain — orders usually jump' }
  else if ((c >= 51 && c <= 66) || (c >= 80 && c <= 81)) { s = 88; note = 'Rain — more people order in' }
  else if ((c >= 71 && c <= 77) || c === 85 || c === 86) { s = 85; note = 'Snow — more people order in' }
  else if (wx.temp_f >= 100) { s = 75; note = `Extreme heat (${Math.round(wx.temp_f)}°F)` }
  else if (wx.temp_f >= 90) { s = 63; note = `Hot (${Math.round(wx.temp_f)}°F)` }
  else if (wx.temp_f <= 40) { s = 68; note = `Cold (${Math.round(wx.temp_f)}°F)` }
  else if (wx.temp_f <= 50) { s = 56; note = `Chilly (${Math.round(wx.temp_f)}°F)` }
  else if ((wx.precip_prob ?? 0) >= 60) { s = 62; note = `Rain likely (${wx.precip_prob}%)` }
  else if (c === 3 || c === 45 || c === 48) { s = 50; note = 'Overcast' }
  if (rainMultiplier && s >= 85) {
    s = clamp(50 + (s - 50) * Math.min(1.6, Math.max(0.4, rainMultiplier)))
    note += ` · your rain $/hr is ${Math.round((rainMultiplier - 1) * 100)}% vs dry`
  }
  return { score: s, note }
}

export function weatherAt(area: AreaData | null, at: Date): HourWx | null {
  const wx = area?.weather
  if (!wx) return null
  const key = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}T${String(at.getHours()).padStart(2, '0')}`
  const h = wx.hourly.find((x) => x.time.startsWith(key))
  if (h) return h
  if (Math.abs(at.getTime() - Date.now()) < 90 * 60000) {
    const c = wx.current
    return { time: '', temp_f: c.temp_f, precip_prob: 0, precip_in: c.precip_in, code: c.code, desc: c.desc }
  }
  return null
}

const SIZE_PTS: Record<string, number> = { small: 15, medium: 25, large: 40 }

export function eventsScore(area: AreaData | null, at: Date, lat?: number, lon?: number): { score: number; note: string } {
  let s = 50
  const notes: string[] = []
  const ds = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
  const meal = mealPeriod(at.getHours())
  for (const h of area?.holidays ?? []) {
    if (h.date !== ds) continue
    const imp = h.impact[meal] ?? 0
    s += imp
    notes.push(`${h.name}${imp ? ` (${imp > 0 ? '+' : ''}${imp}, heuristic)` : ''}`)
  }
  if (lat != null && lon != null) {
    for (const e of area?.events.events ?? []) {
      if (e.lat == null || e.lon == null) continue
      const st = new Date(e.start_ts).getTime(), en = e.end_ts ? new Date(e.end_ts).getTime() : st + 3 * 3600e3
      if (at.getTime() < st - 3600e3 || at.getTime() > en + 3600e3) continue
      const d = distKm(lat, lon, e.lat, e.lon)
      if (d > 3) continue
      s += (SIZE_PTS[e.expected_size ?? 'medium'] ?? 25) * (1 - d / 3)
      notes.push(`Event: ${e.title}`)
    }
  }
  return { score: clamp(s), note: notes.join(' · ') || 'No holiday or nearby event' }
}

interface StaticCell {
  id: string; lat: number; lon: number
  food: { item: Poi; km: number }[]
  densityRaw: number; popRaw: number
  hist: { n: number; ratio: number | null; avg: number | null }
}

export interface ScoreInput {
  area: AreaData
  center: { lat: number; lon: number }
  radiusMi: number
  at: Date
  weights: Weights
  history: HistoryModel
  avoid?: Set<string>
}

/** Builds the per-cell static attributes once per area/radius; `score()` is then cheap enough to run every minute. */
export class AreaModel {
  readonly step: number
  private food: GridIndex<Poi>
  private tracts: GridIndex<Tract>
  private parking: GridIndex<Poi>
  private shopping: GridIndex<Poi>
  private closures: GridIndex<Closure>
  private cache = new Map<string, StaticCell>()
  readonly foodPois: Poi[]

  constructor(public area: AreaData, public radiusMi: number, private history: HistoryModel, avoid?: Set<string>) {
    this.step = cellStep(radiusMi)
    this.foodPois = area.pois.filter((p) => p.kind === 'food' && !avoid?.has(p.id))
    this.food = new GridIndex(this.foodPois)
    this.tracts = new GridIndex(area.tracts, 0.02)
    this.parking = new GridIndex(area.pois.filter((p) => p.kind === 'parking'))
    this.shopping = new GridIndex(area.pois.filter((p) => (p.kind === 'shopping' || p.kind === 'grocery') && p.name))
    this.closures = new GridIndex(area.closures)
  }

  private staticCell(i: number, j: number): StaticCell {
    const id = `${i}:${j}`
    const hit = this.cache.get(id)
    if (hit) return hit
    const lat = (i + 0.5) * this.step, lon = (j + 0.5) * this.step
    const food = this.food.near(lat, lon, RESTAURANT_KM)
    // Chains and fast food generate disproportionately many delivery orders (heuristic ×1.25).
    const densityRaw = food.reduce((a, f) => a + (1 - f.km / RESTAURANT_KM) * (f.item.brand || f.item.amenity === 'fast_food' ? 1.25 : 1), 0)
    const popRaw = this.tracts.near(lat, lon, POP_KM).reduce((a, t) => a + t.item.pop * (1 - t.km / POP_KM), 0)
    const near = this.history.deliveries.near(lat, lon, HISTORY_KM)
    let hist: StaticCell['hist'] = { n: near.length, ratio: null, avg: null }
    if (near.length >= MIN_HISTORY && this.history.avgPerDelivery) {
      const timed = near.filter((d) => d.item.duration_minutes)
      let ratio: number
      if (timed.length >= MIN_HISTORY && this.history.avgPerDeliveryHour) {
        const r = timed.reduce((a, d) => a + d.item.payout + d.item.tip, 0) / (timed.reduce((a, d) => a + (d.item.duration_minutes || 0), 0) / 60)
        ratio = r / this.history.avgPerDeliveryHour
      } else {
        ratio = near.reduce((a, d) => a + d.item.payout + d.item.tip, 0) / near.length / this.history.avgPerDelivery
      }
      hist = { n: near.length, ratio, avg: near.reduce((a, d) => a + d.item.payout + d.item.tip, 0) / near.length }
    }
    const sc = { id, lat, lon, food, densityRaw, popRaw, hist }
    this.cache.set(id, sc)
    return sc
  }

  cellsAround(lat: number, lon: number): StaticCell[] {
    const rKm = this.radiusMi * KM_PER_MI
    const dLat = rKm / 111, dLon = rKm / (111 * Math.cos((lat * Math.PI) / 180))
    const out: StaticCell[] = []
    for (let i = Math.floor((lat - dLat) / this.step); i <= Math.floor((lat + dLat) / this.step); i++)
      for (let j = Math.floor((lon - dLon) / this.step); j <= Math.floor((lon + dLon) / this.step); j++) {
        const c = this.staticCell(i, j)
        if (distKm(lat, lon, c.lat, c.lon) > rKm) continue
        if (c.food.length === 0 && c.hist.n === 0) continue // no pickups possible here: not a delivery zone
        out.push(c)
      }
    return out
  }

  score(inp: Omit<ScoreInput, 'area' | 'radiusMi' | 'history'>): Cell[] {
    const { center, at, weights } = inp
    const cells = this.cellsAround(center.lat, center.lon)
    if (!cells.length) return []
    const st = this.area.status
    const p95Density = Math.max(1e-6, percentile(cells.map((c) => c.densityRaw), 95))
    const p95Pop = Math.max(1, percentile(cells.map((c) => c.popRaw), 95))

    // Open-now per cell (weighted), only from restaurants with known hours.
    const openCache = new Map<string, boolean | null>()
    const openOf = (p: Poi) => { if (!openCache.has(p.id)) openCache.set(p.id, isOpen(p, at)); return openCache.get(p.id)! }
    const openStats = cells.map((c) => {
      let known = 0, open = 0, total = 0, openN = 0, knownN = 0, chainN = 0
      for (const f of c.food) {
        const w = 1 - f.km / RESTAURANT_KM
        total += w
        const o = openOf(f.item)
        if (o !== null) { known += w; knownN++; if (f.item.hours_inferred) chainN++ }
        if (o) { open += w; openN++ }
      }
      return { known, open, total, openN, knownN, chainN }
    })
    const p95Open = Math.max(1e-6, percentile(openStats.filter((o) => o.total && o.known / o.total >= 0.25).map((o) => o.open), 95))

    const ti = this.history.timeIndex(at.getDay(), at.getHours())
    const meal = mealPeriod(at.getHours())
    const wxHour = weatherAt(this.area, at)
    const wx = weatherScore(wxHour, this.history.rainMultiplier)
    const timeNote = `${MEAL_LABEL[meal]} · ${ti.personalShare > 0 ? `${Math.round(ti.personalShare * 100)}% from your history` : 'heuristic curve (no history yet)'}`

    return cells.map((c, idx) => {
      const os = openStats[idx]
      const poisOk = st.pois?.ok !== false
      const coverage = os.total ? os.known / os.total : 0
      const ev = eventsScore(this.area, at, c.lat, c.lon)
      const factors: Factor[] = [
        { key: 'restaurant_density', label: FACTOR_LABEL.restaurant_density, weight: weights.restaurant_density,
          score: poisOk ? clamp((100 * Math.log1p(c.densityRaw)) / Math.log1p(p95Density)) : null,
          note: `${c.food.length} restaurants within ${(RESTAURANT_KM / KM_PER_MI).toFixed(1)} mi`, source: 'Real · OpenStreetMap' },
        { key: 'time_of_day', label: FACTOR_LABEL.time_of_day, weight: weights.time_of_day, score: Math.round(ti.value * 100), note: timeNote,
          source: ti.personalShare ? `Your history ${Math.round(ti.personalShare * 100)}% + estimate` : 'Estimate · typical meal times' },
        { key: 'open_restaurants', label: FACTOR_LABEL.open_restaurants, weight: weights.open_restaurants,
          score: !poisOk ? null : os.total === 0 ? 0 : coverage < 0.25 ? null : clamp((100 * Math.log1p(os.open)) / Math.log1p(p95Open)),
          note: os.total === 0 ? 'No restaurants nearby' : coverage < 0.25 ? `Hours known for only ${os.knownN} of ${c.food.length} — not used`
            : `${os.openN} of ${os.knownN} with known hours open now${os.chainN ? ` (${os.chainN} use their chain's hours)` : ''}`, source: 'Real · posted hours' },
        { key: 'population', label: FACTOR_LABEL.population, weight: weights.population,
          score: st.tracts?.ok && this.area.tracts.length ? clamp((100 * c.popRaw) / p95Pop) : null,
          note: st.tracts?.ok ? `~${Math.round(c.popRaw / 1000)}k residents (distance-weighted) within ${(POP_KM / KM_PER_MI).toFixed(1)} mi` : 'Census data unavailable',
          source: 'Real · 2020 Census' },
        { key: 'weather', label: FACTOR_LABEL.weather, weight: weights.weather, score: wx.score, note: wx.note, source: 'Real forecast · effect estimated' },
        { key: 'events', label: FACTOR_LABEL.events, weight: weights.events, score: ev.score, note: ev.note, source: 'Real calendar · effect estimated' },
        { key: 'history', label: FACTOR_LABEL.history, weight: weights.history,
          score: c.hist.ratio != null ? clamp(50 + 50 * (c.hist.ratio - 1)) : null,
          note: c.hist.ratio != null ? `${c.hist.n} of your pickups here avg $${c.hist.avg!.toFixed(2)} (${c.hist.ratio >= 1 ? '+' : ''}${Math.round((c.hist.ratio - 1) * 100)}% vs your norm)`
            : `${c.hist.n} of your pickups nearby (need ${MIN_HISTORY})`, source: 'Real · your deliveries' },
      ]
      const { score, availableShare } = combine(factors)
      let q = 1
      if (ti.personalShare === 0) q *= 0.9
      if (os.total) q *= 0.75 + 0.25 * coverage
      if (st.pois?.stale) q *= 0.9
      if (st.weather?.stale) q *= 0.95
      const confidence = Math.round(100 * availableShare * q)
      return {
        id: c.id, lat: c.lat, lon: c.lon, size: this.step, score: Math.round(score), confidence, factors,
        reasons: explain(factors), food: c.food.length, openNow: os.openN, hoursKnown: os.knownN,
        distanceMi: distKm(center.lat, center.lon, c.lat, c.lon) / KM_PER_MI,
      }
    })
  }

  /** Pick distinct local maxima as hotspot zones. */
  zones(cells: Cell[], n = 8, minSepKm = 1.6): Zone[] {
    const ranked = [...cells].filter((c) => c.confidence >= GRAY_BELOW && c.food > 0).sort((a, b) => b.score - a.score)
    const picked: Cell[] = []
    for (const c of ranked) {
      if (picked.every((p) => distKm(p.lat, p.lon, c.lat, c.lon) >= minSepKm)) picked.push(c)
      if (picked.length >= n) break
    }
    const used = new Set<string>()
    return picked.map((c, i) => {
      const rest = this.food.near(c.lat, c.lon, RESTAURANT_KM).sort((a, b) => a.km - b.km).map((x) => x.item)
      const shop = this.shopping.near(c.lat, c.lon, 0.8).sort((a, b) => a.km - b.km)[0]?.item
      const named = rest.filter((r) => r.name).slice(0, 2).map((r) => r.name)
      let label = shop?.name ? `Near ${shop.name}` : named.length ? `${named.join(' / ')} area` : `Zone ${i + 1}`
      if (used.has(label)) label = named[0] ? `${named[0]} area` : `${label} (${i + 1})`
      if (used.has(label)) label = `${label} (${i + 1})`
      used.add(label)
      return {
        ...c, rank: i + 1, label, restaurants: rest,
        parkingKnown: this.parking.near(c.lat, c.lon, 0.4).length > 0,
        closuresNear: this.closures.near(c.lat, c.lon, 2).map((x) => x.item),
      }
    })
  }

  /** Area-wide share of known-hours restaurants open at a time (0–1), or null when hours coverage is too thin. */
  openShare(at: Date, lat: number, lon: number): number | null {
    const pool = this.food.near(lat, lon, this.radiusMi * KM_PER_MI).map((x) => x.item)
    const known = pool.map((p) => isOpen(p, at)).filter((o) => o !== null)
    if (!pool.length || known.length / pool.length < 0.2 || known.length < 5) return null
    return known.filter(Boolean).length / known.length
  }
}

export function explain(factors: Factor[]): string[] {
  const avail = factors.filter((f) => f.score != null && f.weight > 0)
  const pos = avail.filter((f) => (f.score as number) >= 60).sort((a, b) => b.weight * (b.score as number) - a.weight * (a.score as number))
  const neg = avail.filter((f) => (f.score as number) <= 30).sort((a, b) => a.weight * (a.score as number) - b.weight * (b.score as number))
  const out = pos.slice(0, 3).map((f) => `▲ ${f.note}`)
  if (neg.length) out.push(`▼ ${neg[0].note}`)
  const missing = factors.filter((f) => f.score == null && f.weight > 0)
  if (missing.length) out.push(`Not used (no data): ${missing.map((m) => m.label.toLowerCase()).join(', ')}`)
  return out
}

export function scoreColor(score: number, confidence: number): string {
  if (confidence < GRAY_BELOW) return '#6b7280'
  if (score >= 75) return '#ef4444'
  if (score >= 60) return '#f97316'
  if (score >= 40) return '#eab308'
  return '#22c55e'
}

export function scoreWord(score: number, confidence: number): string {
  if (confidence < GRAY_BELOW) return 'Insufficient data'
  if (score >= 75) return 'Very high'
  if (score >= 60) return 'High'
  if (score >= 40) return 'Moderate'
  return 'Low'
}
