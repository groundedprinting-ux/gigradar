import { afterEach, describe, expect, it, vi } from 'vitest'
import { localApi, localFile, restoreBackup } from './router'
import { getArea, normalizeOverpass, normalizeTracts, parseLcs, usHolidays } from './sources'
import { importCsv, parseDateTime, stats, validateShift } from './tracker'
import { DEFAULT_SETTINGS } from './store'
import type { Settings } from '../lib/types'

describe('holidays (on device)', () => {
  it('matches the server rules for 2026', () => {
    const h = Object.fromEntries(usHolidays(2026).map((x) => [x.id, x.date]))
    expect(h.thanksgiving).toBe('2026-11-26')
    expect(h.super_bowl).toBe('2026-02-08')
    expect(h.independence_day).toBe('2026-07-03')
    expect(h.memorial_day).toBe('2026-05-25')
    expect(h.mothers_day).toBe('2026-05-10')
    expect(h.black_friday).toBe('2026-11-27')
  })
})

describe('parsers', () => {
  it('normalizes Overpass elements', () => {
    const out = normalizeOverpass({ elements: [
      { type: 'node', id: 1, lat: 34.09, lon: -117.43, tags: { amenity: 'fast_food', name: 'Taco', 'addr:street': 'Sierra Ave' } },
      { type: 'way', id: 2, center: { lat: 34.08, lon: -117.44 }, tags: { shop: 'mall', name: 'Mall' } },
      { type: 'node', id: 3, lat: 1, lon: 1, tags: { amenity: 'bench' } },
    ] })
    expect(out.map((p) => p.kind)).toEqual(['food', 'shopping'])
    expect(out[0].addr_street).toBe('Sierra Ave')
  })
  it('normalizes TIGERweb tracts', () => {
    expect(normalizeTracts({ features: [{ attributes: { GEOID: '1', POP100: 6000, HU100: 10, AREALAND: 2e6, CENTLAT: '+34.09', CENTLON: '-117.43' } }] })[0].density_km2).toBe(3000)
  })
  it('keeps only active Caltrans closures', () => {
    const now = Date.now() / 1000
    const r = parseLcs({ data: [
      { lcs: { index: 'a', location: { begin: { beginLatitude: '34', beginLongitude: '-117' } }, closure: { code1097: { isCode1097: 'true' }, closureTimestamp: {} } } },
      { lcs: { index: 'b', location: { begin: { beginLatitude: '34', beginLongitude: '-117' } }, closure: { code1022: { isCode1022: 'true' }, closureTimestamp: {} } } },
    ] }, now)
    expect(r.map((c) => c.id)).toEqual(['a'])
  })
})

describe('tracker', () => {
  const s = DEFAULT_SETTINGS as Settings
  it('derives overnight shift minutes', () => {
    expect(validateShift({ date: '12/01/2026', start_time: '22:00', end_time: '01:30', earnings: 50 }).online_minutes).toBe(210)
  })
  it('parses US date-times with AM/PM', () => {
    expect(parseDateTime('12/01/2026 6:30 PM')).toBe('2026-12-01T18:30')
    expect(parseDateTime('2026-12-01T09:05')).toBe('2026-12-01T09:05')
  })
  it('computes stats like the server', () => {
    const today = new Date().toLocaleDateString('en-CA')
    const sh = [validateShift({ date: today, platform: 'DoorDash', start_time: '17:00', end_time: '21:00', active_minutes: 180, miles: 60, earnings: 80, tips: 40 }),
      validateShift({ date: today, platform: 'Uber Eats', online_minutes: 60, miles: 20, earnings: 20, tips: 5, fuel_cost: 3 })]
    const t = stats(sh, [], s).today
    expect(t.gross).toBe(145)
    expect(t.fuel).toBeCloseTo(13.5, 2)
    expect(t.net_hourly).toBeCloseTo((145 - 13.5 - 9.6) / 5, 2)
    expect(t.by_platform).toEqual({ doordash: 120, ubereats: 25 })
  })
  it('imports CSV with aliases, quotes and bad rows', () => {
    const r = importCsv('deliveries', 'Date/Time,App,Restaurant,Total Pay,Tip,Mileage\n"12/01/2026 18:30",Uber Eats,"In-N-Out, Fontana",$7.50,4,3.2\nbad,,,,,\n')
    expect(r.rows).toHaveLength(1)
    expect(r.errors).toHaveLength(1)
    expect(r.rows[0]).toMatchObject({ ts: '2026-12-01T18:30', platform: 'ubereats', restaurant_name: 'In-N-Out, Fontana', payout: 7.5 })
  })
})

describe('local API (IndexedDB)', () => {
  it('stores, lists, exports, restores and deletes history', async () => {
    await localApi('POST', '/api/shifts', { date: '2026-12-01', start_time: '17:00', end_time: '20:00', earnings: 60, tips: 20, miles: 30 })
    await localApi('POST', '/api/deliveries', { ts: '2026-12-01T18:00', restaurant_name: 'Taco', payout: 6, tip: 3, wait_minutes: 7 })
    await expect(localApi('POST', '/api/shifts', { date: '2026-12-01', earnings: -1 })).rejects.toMatchObject({ status: 422 })
    const h = (await localApi('GET', '/api/history')) as { shifts: unknown[]; restaurants: { avg_wait: number }[] }
    expect(h.shifts).toHaveLength(1)
    expect(h.restaurants[0].avg_wait).toBe(7)
    const backup = await (await localFile('/api/export/all.json')).text()
    expect(await (await localFile('/api/export/shifts.csv')).text()).toContain('2026-12-01')
    await localApi('DELETE', '/api/data?scope=history')
    expect(((await localApi('GET', '/api/history')) as { shifts: unknown[] }).shifts).toHaveLength(0)
    expect(await restoreBackup(backup)).toMatch(/1 shifts and 1 deliveries/)
    const set = (await localApi('PUT', '/api/settings', { mpg: 40, junk: 1 })) as Record<string, unknown>
    expect(set.mpg).toBe(40); expect(set.junk).toBeUndefined()
  })
})

describe('area fetch (mocked network)', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('collects real-shaped responses and reports failures per source', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url)
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 })
      if (u.includes('overpass')) return json({ elements: [{ type: 'node', id: 9, lat: 34.09, lon: -117.43, tags: { amenity: 'restaurant', name: 'R' } }] })
      if (u.includes('tigerweb')) return json({ features: [{ attributes: { GEOID: '1', POP100: 100, HU100: 1, AREALAND: 1e6, CENTLAT: '34.09', CENTLON: '-117.43' } }] })
      if (u.includes('open-meteo')) return json({ timezone: 'America/Los_Angeles', current: { temperature_2m: 60, apparent_temperature: 59, precipitation: 0, weather_code: 61, wind_speed_10m: 3 },
        hourly: { time: ['2026-12-16T10:00'], temperature_2m: [60], precipitation_probability: [50], precipitation: [0.01], weather_code: [61] } })
      return new Response('nope', { status: 403 }) // Caltrans refused (as a browser might)
    }))
    const a = await getArea(34.0922, -117.435, 5)
    expect(a.pois).toHaveLength(1)
    expect(a.tracts).toHaveLength(1)
    expect(a.weather?.current.desc).toBe('Light rain')
    expect(a.status.closures.ok).toBe(false)
    expect(a.status.pois.ok).toBe(true)
    expect(a.query.center).toEqual([34.1, -117.45])
  }, 20000)
})

describe('real-data improvements', () => {
  it('fills missing hours only from agreeing locations of the same chain', async () => {
    const { enrichHours } = await import('../lib/hours')
    const P = (id: string, o: Partial<import('../lib/types').Poi>) => ({ id, kind: 'food' as const, lat: 34, lon: -117, ...o })
    const out = enrichHours([
      P('a', { brand: 'Taco Bell', opening_hours: 'Mo-Su 07:00-02:00' }), P('b', { brand: 'Taco Bell' }),
      P('c', { name: 'Joe Diner', opening_hours: 'Mo-Fr 08:00-15:00' }), P('d', { name: 'Joe Diner' }), // only 1 source → no fill
      P('e', { name: 'Pho 99' }),
    ])
    expect(out[1]).toMatchObject({ opening_hours: 'Mo-Su 07:00-02:00', hours_inferred: true })
    expect(out[3].opening_hours).toBeUndefined()
    expect(out[4].opening_hours).toBeUndefined()
  })
  it('uses a lighter Overpass query for wide areas and keeps city names', async () => {
    const { overpassQuery, normalizeOverpass } = await import('./sources')
    expect(overpassQuery([33.6, -117.9, 34.5, -117.0])).not.toContain('parking')
    expect(overpassQuery([34.0, -117.5, 34.2, -117.3])).toContain('parking')
    const p = normalizeOverpass({ elements: [{ type: 'node', id: 1, lat: 34.09, lon: -117.43, tags: { place: 'city', name: 'Fontana', population: '208393' } }] })
    expect(p[0]).toMatchObject({ kind: 'place', name: 'Fontana', population: '208393' })
  })
})

describe('city boundary', () => {
  it('tests points against real-style rings, including holes', async () => {
    const { inBoundary } = await import('./sources')
    const b = { name: 'Testville', geoid: '1', kind: 'city' as const, bbox: [0, 0, 10, 10],
      rings: [[[0, 0], [0, 10], [10, 10], [10, 0], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] }
    expect(inBoundary(b, 2, 2)).toBe(true)   // inside
    expect(inBoundary(b, 5, 5)).toBe(false)  // in the hole (e.g. an unincorporated island)
    expect(inBoundary(b, 11, 5)).toBe(false) // outside
  })
  it('fetches the containing city from the Census and caches it', async () => {
    const { getCityBoundary } = await import('./sources')
    const calls: string[] = []
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      calls.push(String(u))
      return new Response(JSON.stringify({ features: String(u).includes('/4/query') ? [{ attributes: { BASENAME: 'Fontana', NAME: 'Fontana city', GEOID: '0624680' },
        geometry: { rings: [[[-117.53, 34.03], [-117.53, 34.2], [-117.37, 34.2], [-117.37, 34.03], [-117.53, 34.03]]] } }] : [] }), { status: 200 })
    }))
    const b = await getCityBoundary(34.0922, -117.435)
    expect(b?.name).toBe('Fontana')
    const again = await getCityBoundary(34.1, -117.44)
    expect(again?.geoid).toBe('0624680')
    expect(calls).toHaveLength(1) // second lookup served from cache
    vi.unstubAllGlobals()
  })
})
