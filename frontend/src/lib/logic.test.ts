import { describe, expect, it } from 'vitest'
import { buildHistory, shiftHours } from './history'
import { isOpen } from './hours'
import { evaluateOffer } from './profit'
import { evaluateRelocation, peakWindow } from './relocation'
import { planDay, predictWeek } from './schedule'
import { AreaModel, combine, eventsScore, weatherScore } from './scoring'
import type { AreaData, Factor, History, Poi } from './types'

// Test fixtures only — the app itself never fabricates restaurants or earnings.
const W = { restaurant_density: 20, time_of_day: 25, open_restaurants: 15, population: 10, weather: 10, events: 5, history: 15 }
const ok = { ok: true, error: null, fetched_at: Date.now() / 1000, stale: false, source: 'test' }

function fixtureArea(): AreaData {
  const pois: Poi[] = []
  // dense cluster A near (34.10, -117.43), sparse B near (34.05, -117.50)
  for (let i = 0; i < 30; i++) pois.push({ id: `a${i}`, kind: 'food', lat: 34.1 + (i % 6) * 0.001, lon: -117.43 + Math.floor(i / 6) * 0.001, name: `A${i}`, amenity: 'fast_food', opening_hours: 'Mo-Su 10:00-22:00' })
  for (let i = 0; i < 3; i++) pois.push({ id: `b${i}`, kind: 'food', lat: 34.05 + i * 0.001, lon: -117.5, name: `B${i}`, amenity: 'restaurant' })
  pois.push({ id: 'm1', kind: 'shopping', lat: 34.101, lon: -117.431, name: 'Test Plaza' })
  return {
    query: { center: [34.1, -117.45], bbox: [33.9, -117.7, 34.3, -117.2], radius_mi: 10, generated_at: Date.now() / 1000 },
    pois,
    tracts: [{ geoid: '1', lat: 34.1, lon: -117.43, pop: 8000, housing: 2500, land_km2: 2, density_km2: 4000 }],
    weather: null, holidays: [], events: { events: [], unlocated: [] }, closures: [],
    status: { pois: ok, tracts: ok, weather: { ...ok, ok: false }, holidays: ok, events: ok, closures: ok },
    attribution: [],
  }
}

describe('combine()', () => {
  it('redistributes weight of unavailable factors instead of inventing values', () => {
    const f = (score: number | null, weight: number): Factor => ({ key: 'weather', label: '', score, weight, note: '', source: '' })
    const r = combine([f(80, 20), f(null, 30), f(40, 20)])
    expect(r.score).toBe(60)
    expect(r.availableShare).toBeCloseTo(40 / 70)
  })
})

describe('opening hours', () => {
  it('returns null (unknown) when hours are missing, never assumes open', () => {
    expect(isOpen({ id: 'x', kind: 'food', lat: 0, lon: 0 }, new Date())).toBeNull()
    const p: Poi = { id: 'y', kind: 'food', lat: 34, lon: -117, opening_hours: 'Mo-Su 10:00-22:00' }
    expect(isOpen(p, new Date(2026, 11, 16, 12, 0))).toBe(true)
    expect(isOpen(p, new Date(2026, 11, 16, 23, 0))).toBe(false)
  })
})

describe('AreaModel', () => {
  const model = new AreaModel(fixtureArea(), 10, buildHistory(null))
  const at = new Date(2026, 11, 16, 18, 30) // Wednesday dinner
  const cells = model.score({ center: { lat: 34.08, lon: -117.46 }, at, weights: W })

  it('scores the dense, open cluster above the sparse one', () => {
    const near = (lat: number, lon: number) => cells.reduce((b, c) => (Math.hypot(c.lat - lat, c.lon - lon) < Math.hypot(b.lat - lat, b.lon - lon) ? c : b))
    expect(near(34.102, -117.428).score).toBeGreaterThan(near(34.051, -117.5).score)
  })
  it('marks weather and history unavailable and explains it', () => {
    const c = cells[0]
    expect(c.factors.find((f) => f.key === 'weather')!.score).toBeNull()
    expect(c.factors.find((f) => f.key === 'history')!.score).toBeNull()
    expect(c.confidence).toBeLessThan(100)
    expect(c.reasons.join(' ')).toMatch(/Not used/)
  })
  it('drops the open-restaurant factor where hours coverage is too thin', () => {
    const sparse = cells.find((c) => c.food > 0 && c.hoursKnown === 0)!
    expect(sparse.factors.find((f) => f.key === 'open_restaurants')!.score).toBeNull()
  })
  it('picks distinct zones labelled from real place names', () => {
    const zones = model.zones(cells)
    expect(zones[0].label).toBe('Near Test Plaza')
    expect(zones.length).toBeGreaterThan(0)
  })
  it('dinner beats 4 AM', () => {
    const late = model.score({ center: { lat: 34.08, lon: -117.46 }, at: new Date(2026, 11, 16, 4, 0), weights: W })
    const max = (xs: typeof cells) => Math.max(...xs.map((c) => c.score))
    expect(max(cells)).toBeGreaterThan(max(late))
  })
})

describe('weather & events', () => {
  it('rain raises the weather factor', () => {
    expect(weatherScore({ code: 63, temp_f: 60, precip_prob: 80 }, null).score!).toBeGreaterThan(weatherScore({ code: 0, temp_f: 70, precip_prob: 0 }, null).score!)
    expect(weatherScore(null, null).score).toBeNull()
  })
  it('applies holiday impact for the meal period', () => {
    const a = fixtureArea()
    a.holidays = [{ date: '2026-02-08', id: 'super_bowl', name: 'Super Bowl Sunday', kind: 'observance', impact: { dinner: 40 } }]
    expect(eventsScore(a, new Date(2026, 1, 8, 18)).score).toBe(90)
    expect(eventsScore(a, new Date(2026, 1, 8, 9)).score).toBe(50)
  })
})

describe('profitability calculator', () => {
  const base = { fuelPrice: 5, mpg: 25, maintenancePerMile: 0.1, minHourly: 20, minPerMile: 1.5 }
  it('accepts a good offer', () => {
    const r = evaluateOffer({ ...base, payout: 12, miles: 5, minutes: 20, returnMiles: 0 })
    expect(r.perMile).toBeCloseTo(2.4)
    expect(r.hourly).toBeCloseTo(36)
    expect(r.fuel).toBeCloseTo(1)
    expect(r.net).toBeCloseTo(10.5)
    expect(r.verdict).toBe('Accept')
  })
  it('declines a bad one and counts unpaid return miles', () => {
    const r = evaluateOffer({ ...base, payout: 3, miles: 6, minutes: 25, returnMiles: 4 })
    expect(r.totalMiles).toBe(10)
    expect(r.verdict).toBe('Decline')
  })
  it('consider in the grey zone', () => {
    expect(evaluateOffer({ ...base, payout: 7, miles: 5, minutes: 22, returnMiles: 0 }).verdict).toBe('Consider')
  })
})

describe('history learning', () => {
  const h: History = {
    shifts: Array.from({ length: 6 }, (_, i) => ({ date: `2026-12-0${i + 1}`, platform: 'doordash', start_time: '17:30', end_time: '21:00', online_minutes: 210, miles: 40, earnings: 70, tips: 35 })),
    deliveries: [], restaurants: [],
  }
  it('splits shifts into clock hours with fractions', () => {
    const parts = shiftHours(h.shifts[0])
    expect(parts.map((p) => p.hour)).toEqual([17, 18, 19, 20])
    expect(parts[0].frac).toBe(0.5)
  })
  it('blends personal data into the time factor', () => {
    const m = buildHistory(h)
    expect(m.overallRate).toBeCloseTo(30)
    const dow = new Date('2026-12-01T18:00').getDay()
    expect(m.timeIndex(dow, 18).personalShare).toBeGreaterThan(0)
    expect(m.timeIndex(dow, 4).personalShare).toBe(0)
  })
})

describe('relocation', () => {
  const hist = buildHistory(null)
  const common = { destLabel: 'X', travelMethod: 'estimate', fuelPrice: 5, mpg: 25, maintenancePerMile: 0.1, baseRate: 25 }
  const inPeak = peakWindow(hist, new Date(2026, 11, 16, 17, 30))
  it('stays when the gain is small', () => {
    expect(evaluateRelocation({ ...common, currentScore: 60, destScore: 64, miles: 3, minutes: 8, peak: inPeak }).action).toBe('stay')
  })
  it('relocates when a much better zone is close during a rush', () => {
    expect(evaluateRelocation({ ...common, currentScore: 30, destScore: 90, miles: 3, minutes: 8, peak: inPeak }).action).toBe('relocate_nearby')
  })
  it('avoids a long drive for a modest gain', () => {
    expect(evaluateRelocation({ ...common, currentScore: 50, destScore: 62, miles: 22, minutes: 35, peak: inPeak }).action).toBe('avoid')
  })
  it('suggests waiting before the rush', () => {
    const pre = peakWindow(hist, new Date(2026, 11, 16, 14, 30))
    expect(evaluateRelocation({ ...common, currentScore: 30, destScore: 80, miles: 3, minutes: 8, peak: pre }).action).toBe('wait')
  })
})

describe('schedule', () => {
  const area = fixtureArea()
  const week = predictWeek(area, buildHistory(null), W, { lat: 34.1, lon: -117.43 }, new Date(2026, 11, 14, 8))
  it('predicts 7×24 hours with dinner as a peak', () => {
    expect(week).toHaveLength(7)
    expect(week[0]).toHaveLength(24)
    expect(week[2][18].demand).toBeGreaterThan(week[2][4].demand)
  })
  it('plans each mode', () => {
    const now = new Date(2026, 11, 14, 8)
    const split = planDay(week[1], 'split', 10, 25, now)
    expect(split.blocks).toHaveLength(2)
    expect(split.breaks).toHaveLength(1)
    const full = planDay(week[1], 'full', 8, 25, now)
    expect(full.totalHours).toBe(8)
    const max = planDay(week[1], 'max', 6, 25, now)
    expect(max.totalHours).toBeLessThanOrEqual(7)
    expect(planDay(week[1], 'evening', 10, 25, now).blocks[0].start).toBeGreaterThanOrEqual(15)
  })
  it('never plans hours that already passed today', () => {
    const now = new Date(2026, 11, 14, 19, 10)
    const p = planDay(week[0], 'full', 9, 25, now)
    for (const b of p.blocks) expect(b.start).toBeGreaterThanOrEqual(19)
  })
})
