/** Public data sources, called directly from the phone (all support browser CORS requests). */
import type { AreaData, Closure, Holiday, HourWx, LocalEvent, Poi, SourceStatus, Tract, Weather } from '../lib/types'
import { cacheGet, cacheIndex, cacheIndexAdd, cachePut, load, save, table } from './store'

export class SourceError extends Error {}

// ------------------------------------------------------------------ geo helpers
const snap = (v: number, step: number) => Math.round(Math.round(v / step) * step * 1e6) / 1e6
export function bboxAround(lat: number, lon: number, mi: number): [number, number, number, number] {
  const dlat = mi / 69, dlon = mi / (69 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)))
  const r = (x: number) => Math.round(x * 1e4) / 1e4
  return [r(lat - dlat), r(lon - dlon), r(lat + dlat), r(lon + dlon)]
}
/** Snap to a ~3.5 mi grid: third parties never see your precise position. */
export function areaBox(lat: number, lon: number, mi: number) {
  const slat = snap(lat, 0.05), slon = snap(lon, 0.05)
  return { bbox: bboxAround(slat, slon, mi + 3), slat, slon }
}
const contains = (o: number[], i: number[]) => o[0] <= i[0] && o[1] <= i[1] && o[2] >= i[2] && o[3] >= i[3]
const intersects = (a: number[], b: number[]) => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3])
function hav(lat1: number, lon1: number, lat2: number, lon2: number) {
  const p1 = (lat1 * Math.PI) / 180, p2 = (lat2 * Math.PI) / 180, dp = p2 - p1, dl = ((lon2 - lon1) * Math.PI) / 180
  return 2 * 3958.8 * Math.asin(Math.sqrt(Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2))
}

// ------------------------------------------------------------------ fetch, throttle, quota
const last = new Map<string, number>()
const GAP: Record<string, number> = { 'nominatim.openstreetmap.org': 1100, 'overpass-api.de': 2000, 'overpass.private.coffee': 2000, 'router.project-osrm.org': 1100 }
let chain: Promise<unknown> = Promise.resolve()

async function throttle(host: string) {
  const p = chain.then(async () => {
    const wait = (last.get(host) ?? 0) + (GAP[host] ?? 150) - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    last.set(host, Date.now())
  })
  chain = p.catch(() => undefined)
  return p
}

export async function bumpUsage(source: string, cap?: number) {
  const day = new Date().toLocaleDateString('en-CA')
  const u = await load<Record<string, Record<string, number>>>('usage', {})
  const n = u[day]?.[source] ?? 0
  if (cap != null && n >= cap) throw new SourceError(`${source}: self-imposed daily cap of ${cap} reached`)
  await save('usage', { [day]: { ...(u[day] ?? {}), [source]: n + 1 } })
}
export async function usageToday(): Promise<Record<string, number>> {
  const u = await load<Record<string, Record<string, number>>>('usage', {})
  return u[new Date().toLocaleDateString('en-CA')] ?? {}
}

async function http(url: string, init: RequestInit = {}, timeoutMs = 45000): Promise<Response> {
  if (!navigator.onLine) throw new SourceError('No internet connection')
  await throttle(new URL(url).host)
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal, referrerPolicy: 'strict-origin-when-cross-origin' })
    if (!r.ok) throw new SourceError(`${new URL(url).host} returned HTTP ${r.status}`)
    return r
  } catch (e) {
    if (e instanceof SourceError) throw e
    throw new SourceError(`${new URL(url).host}: ${e instanceof Error && e.name === 'AbortError' ? 'timed out' : 'unreachable or blocked'}`)
  } finally { clearTimeout(t) }
}

/** JSONP fallback for ArcGIS (TIGERweb) in case a browser refuses its CORS response. */
function jsonp<T>(url: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const cb = `__gr${Date.now()}${Math.floor(Math.random() * 1e6)}`
    const s = document.createElement('script')
    const done = () => { s.remove(); delete (window as never as Record<string, unknown>)[cb] }
    ;(window as never as Record<string, unknown>)[cb] = (d: T) => { done(); resolve(d) }
    s.onerror = () => { done(); reject(new SourceError('JSONP failed')) }
    s.src = `${url}&callback=${cb}`
    document.head.appendChild(s)
    setTimeout(() => { done(); reject(new SourceError('JSONP timed out')) }, 40000)
  })
}

interface Got<T> { data: T; fetchedAt: number; stale: boolean; source: string; error: string | null }

async function cached<T>(key: string, ttlMs: number, loader: () => Promise<[T, string]>, staleOkMs = 7 * 864e5): Promise<Got<T>> {
  const hit = await cacheGet(key)
  if (hit && hit.expiresAt >= Date.now()) return { data: hit.data as T, fetchedAt: hit.fetchedAt, stale: false, source: hit.source, error: null }
  try {
    const [d, src] = await loader()
    await cachePut(key, src, d, ttlMs)
    return { data: d, fetchedAt: Date.now(), stale: false, source: src, error: null }
  } catch (e) {
    if (hit && hit.expiresAt + staleOkMs >= Date.now()) return { data: hit.data as T, fetchedAt: hit.fetchedAt, stale: true, source: hit.source, error: String((e as Error).message) }
    throw e
  }
}

// ------------------------------------------------------------------ OpenStreetMap / Overpass
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter']
const FOOD = new Set(['restaurant', 'fast_food', 'cafe', 'food_court', 'ice_cream'])

/** Wide areas (city comparison) use a lighter query so the free server doesn't time out. */
export const isWide = (b: number[]) => b[2] - b[0] > 0.6
export function overpassQuery([s, w, n, e]: number[]) {
  if (isWide([s, w, n, e])) return `[out:json][timeout:120][bbox:${s},${w},${n},${e}];
(
  nwr["amenity"~"^(restaurant|fast_food|cafe|food_court)$"];
  nwr["shop"~"^(mall|department_store)$"];
  node["place"~"^(city|town)$"];
);
out tags center qt;`
  return `[out:json][timeout:90][bbox:${s},${w},${n},${e}];
(
  nwr["amenity"~"^(restaurant|fast_food|cafe|food_court|ice_cream)$"];
  nwr["shop"~"^(mall|department_store|supermarket)$"];
  nwr["landuse"="retail"]["name"];
  nwr["amenity"~"^(school|university|college|hospital)$"];
  nwr["building"="warehouse"]["name"];
  nwr["industrial"~"^(warehouse|distribution)$"];
  nwr["office"]["name"];
  nwr["amenity"="parking"]["access"!~"^(private|no|customers_only)$"];
  node["place"~"^(city|town)$"];
);
out tags center qt;`
}

function classify(t: Record<string, string>): Poi['kind'] | null {
  const a = t.amenity
  if (t.place === 'city' || t.place === 'town') return 'place'
  if (a && FOOD.has(a)) return 'food'
  if (a === 'parking') return 'parking'
  if (a === 'school' || a === 'university' || a === 'college') return 'education'
  if (a === 'hospital') return 'hospital'
  if (t.shop === 'mall' || t.shop === 'department_store' || t.landuse === 'retail') return 'shopping'
  if (t.shop === 'supermarket') return 'grocery'
  if (t.building === 'warehouse' || t.industrial === 'warehouse' || t.industrial === 'distribution') return 'warehouse'
  if ('office' in t) return 'office'
  return null
}
const KEEP = ['name', 'population', 'place', 'brand', 'cuisine', 'amenity', 'opening_hours', 'shop', 'addr:street', 'addr:housenumber', 'addr:city']

export function normalizeOverpass(raw: { elements?: { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[] }): Poi[] {
  const out: Poi[] = []
  for (const el of raw.elements ?? []) {
    const t = el.tags ?? {}
    const kind = classify(t)
    const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon
    if (!kind || lat == null || lon == null) continue
    const p: Poi = { id: `${el.type[0]}${el.id}`, kind, lat: +lat.toFixed(6), lon: +lon.toFixed(6) }
    if (kind === 'parking') p.capacity = t.capacity
    else for (const k of KEEP) if (t[k]) (p as unknown as Record<string, string>)[k.replace('addr:', 'addr_')] = t[k]
    out.push(p)
  }
  return out
}

interface SnapIndex { generated_at: string; regions: { name: string; file: string; bbox: number[]; wide: boolean; count: number }[] }
let snapIndex: Promise<SnapIndex | null> | null = null
async function fromSnapshot(bbox: number[]): Promise<{ pois: Poi[]; at: number; source: string } | null> {
  const base = (import.meta.env.BASE_URL ?? '/')
  snapIndex ??= fetch(`${base}data/index.json`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
  const idx = await snapIndex
  if (!idx) return null
  const at = Date.parse(idx.generated_at)
  if (!(Date.now() - at < 3 * 864e5)) return null // older than 3 days: prefer live data
  const wide = isWide(bbox)
  const region = idx.regions.filter((r) => contains(r.bbox, bbox) && (wide || !r.wide)).sort((a, b) => (a.bbox[2] - a.bbox[0]) - (b.bbox[2] - b.bbox[0]))[0]
  if (!region) return null
  const pois = (await (await fetch(`${base}data/${region.file}`)).json()) as Poi[]
  return { pois, at, source: `OpenStreetMap (nightly snapshot ${idx.generated_at.slice(0, 10)})` }
}

export async function getPois(bbox: number[]): Promise<Got<Poi[]>> {
  const filt = (ps: Poi[]) => ps.filter((p) => p.lat >= bbox[0] && p.lat <= bbox[2] && p.lon >= bbox[1] && p.lon <= bbox[3])
  const entries = await cacheIndex('overpass2')
  const wide = isWide(bbox)
  const reuse = (allowStale: boolean) => entries.find(({ e }) => e.bbox && contains(e.bbox, bbox) && (wide || !isWide(e.bbox)) && (e.expiresAt >= Date.now() || (allowStale && e.expiresAt + 30 * 864e5 >= Date.now())))
  const fresh = reuse(false)
  if (fresh) return { data: filt(fresh.e.data as Poi[]), fetchedAt: fresh.e.fetchedAt, stale: false, source: fresh.e.source, error: null }
  const errors: string[] = []
  const key = `overpass2:${bbox.join(',')}`
  // 1) Nightly snapshot published with the app (same site: instant, never "server busy").
  try {
    const snap = await fromSnapshot(bbox)
    if (snap) {
      await cachePut(key, snap.source, snap.pois, 24 * 3600e3, bbox)
      await cacheIndexAdd('overpass2', key)
      return { data: filt(snap.pois), fetchedAt: snap.at, stale: false, source: snap.source, error: null }
    }
  } catch { /* no snapshot for this area */ }
  // 2) Live Overpass, retrying busy servers with backoff (as Overpass asks) — but never longer than ~75 s.
  const deadline = Date.now() + 75_000
  for (let round = 0; round < 3 && Date.now() < deadline; round++) {
    for (const url of OVERPASS) {
      if (Date.now() > deadline) break
      try {
        await bumpUsage('overpass', 60)
        const r = await http(url, { method: 'POST', body: new URLSearchParams({ data: overpassQuery(bbox) }) }, Math.max(5000, Math.min(wide ? 60000 : 40000, deadline - Date.now())))
        const text = await r.text()
        if (!text.trimStart().startsWith('{')) throw new SourceError(`${new URL(url).host} busy`)
        const pois = normalizeOverpass(JSON.parse(text))
        const src = `OpenStreetMap via ${new URL(url).host}${wide ? ' (restaurants only)' : ''}`
        await cachePut(key, src, pois, 24 * 3600e3, bbox)
        await cacheIndexAdd('overpass2', key)
        return { data: pois, fetchedAt: Date.now(), stale: false, source: src, error: null }
      } catch (e) {
        errors.push((e as Error).message)
        if ((e as Error).message.includes('cap')) { round = 9; break }
      }
    }
    if (round < 2 && Date.now() + 4000 < deadline) await new Promise((r) => setTimeout(r, round === 0 ? 3000 : 8000))
  }
  const stale = reuse(true)
  if (stale) return { data: filt(stale.e.data as Poi[]), fetchedAt: stale.e.fetchedAt, stale: true, source: stale.e.source, error: errors.join('; ') }
  throw new SourceError(`OpenStreetMap servers are busy (${errors.length} tries). ${errors.slice(-1)[0] ?? ''}`)
}

// ------------------------------------------------------------------ Census (TIGERweb, 2020 tracts)
const TIGER = 'https://tigerweb.geo.census.gov/arcgis/rest/services/Census2020/Tracts_Blocks/MapServer/0/query'
interface Arc { features?: { attributes: Record<string, string | number | null> }[]; error?: unknown }

export function normalizeTracts(j: Arc): Tract[] {
  const out: Tract[] = []
  for (const f of j.features ?? []) {
    const a = f.attributes
    const lat = parseFloat(String(a.CENTLAT)), lon = parseFloat(String(a.CENTLON))
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
    const land = Number(a.AREALAND || 0) / 1e6, pop = Number(a.POP100 || 0)
    out.push({ geoid: String(a.GEOID), lat, lon, pop, housing: Number(a.HU100 || 0), land_km2: land, density_km2: land > 0 ? Math.round((pop / land) * 10) / 10 : 0 })
  }
  return out
}

export function getTracts(bbox: number[]): Promise<Got<Tract[]>> {
  const [s, w, n, e] = bbox
  return cached(`census:${bbox.join(',')}`, 90 * 864e5, async () => {
    await bumpUsage('census', 300)
    const q = new URLSearchParams({ where: '1=1', geometry: `${w},${s},${e},${n}`, geometryType: 'esriGeometryEnvelope', inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects', outFields: 'GEOID,POP100,HU100,AREALAND,CENTLAT,CENTLON', returnGeometry: 'false', f: 'json' })
    let j: Arc
    try { j = await (await http(`${TIGER}?${q}`)).json() } catch { j = await jsonp<Arc>(`${TIGER}?${q}`) }
    if (j.error) throw new SourceError(JSON.stringify(j.error))
    return [normalizeTracts(j), 'U.S. Census Bureau (2020)']
  }, 365 * 864e5)
}

// ------------------------------------------------------------------ City boundaries (Census TIGERweb places)
const PLACES = 'https://tigerweb.geo.census.gov/arcgis/rest/services/Census2020/Places_CouSub_ConCity_SubMCD/MapServer'
export interface CityBoundary { name: string; geoid: string; kind: 'city' | 'community'; rings: number[][][]; bbox: number[]; nearest?: boolean }

/** Even-odd ray casting over all rings (handles holes and multi-part cities). Rings are [lon, lat]. */
export function inBoundary(b: CityBoundary, lat: number, lon: number): boolean {
  if (lat < b.bbox[0] || lat > b.bbox[2] || lon < b.bbox[1] || lon > b.bbox[3]) return false
  let inside = false
  for (const ring of b.rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j]
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
    }
  return inside
}

/** The real city (or unincorporated community) that contains a point, from the 2020 Census. */
export async function getCityBoundary(lat: number, lon: number): Promise<CityBoundary | null> {
  for (const { e } of await cacheIndex('cityb')) {
    const b = e.data as CityBoundary
    if (e.expiresAt > Date.now() && inBoundary(b, lat, lon)) return b
  }
  const query = async (layer: number, extra: Record<string, string>) => {
    const q = new URLSearchParams({ geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', outSR: '4326',
      spatialRel: 'esriSpatialRelIntersects', outFields: 'NAME,BASENAME,GEOID', returnGeometry: 'true', maxAllowableOffset: '0.0003', geometryPrecision: '5', f: 'json', ...extra })
    const url = `${PLACES}/${layer}/query?${q}`
    let j: { features?: { attributes: Record<string, string>; geometry?: { rings: number[][][] } }[] }
    try { j = await (await http(url)).json() } catch { j = await jsonp(url) }
    return (j.features ?? []).filter((x) => x.geometry?.rings?.length)
  }
  const toBoundary = (f: { attributes: Record<string, string>; geometry?: { rings: number[][][] } }, kind: CityBoundary['kind']): CityBoundary => {
    const rings = f.geometry!.rings
    let s = 90, w = 180, n = -90, ea = -180
    for (const r of rings) for (const [x, y] of r) { s = Math.min(s, y); n = Math.max(n, y); w = Math.min(w, x); ea = Math.max(ea, x) }
    return { name: f.attributes.BASENAME || f.attributes.NAME, geoid: f.attributes.GEOID, kind, rings, bbox: [s, w, n, ea] }
  }
  const remember = async (b: CityBoundary) => {
    const key = `cityb:${b.geoid}`
    await cachePut(key, 'U.S. Census Bureau places (2020)', b, 180 * 864e5)
    await cacheIndexAdd('cityb', key)
    return b
  }
  // 1) The incorporated city that contains you.
  const inCity = await query(4, {})
  if (inCity[0]) return remember(toBoundary(inCity[0], 'city'))
  // 2) Named unincorporated community (Census-designated place, e.g. Bloomington).
  const cdp = await query(5, {})
  if (cdp[0]) return remember(toBoundary(cdp[0], 'community'))
  // 3) Unnamed county "islands" (common around Fontana, Rialto, Bloomington): use the
  //    nearest incorporated city within ~2 miles — that's the city drivers and addresses use.
  const near = await query(4, { distance: '3200', units: 'esriSRUnit_Meter' })
  if (near.length) {
    const dist = (f: (typeof near)[number]) => Math.min(...f.geometry!.rings.flat().map(([x, y]) => (x - lon) ** 2 * Math.cos((lat * Math.PI) / 180) ** 2 + (y - lat) ** 2))
    const best = near.sort((a, b) => dist(a) - dist(b))[0]
    return remember({ ...toBoundary(best, 'city'), nearest: true })
  }
  return null
}

// ------------------------------------------------------------------ Weather: Open-Meteo → NWS fallback
const WMO: Record<number, string> = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Rain showers', 81: 'Rain showers', 82: 'Violent rain showers', 85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm', 99: 'Thunderstorm' }

async function openMeteo(lat: number, lon: number): Promise<[Weather, string]> {
  await bumpUsage('open-meteo', 1500)
  const q = new URLSearchParams({ latitude: String(lat), longitude: String(lon),
    current: 'temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m',
    hourly: 'temperature_2m,precipitation_probability,precipitation,weather_code',
    temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch', timezone: 'auto', forecast_days: '7' })
  const j = await (await http(`https://api.open-meteo.com/v1/forecast?${q}`)).json()
  const c = j.current, h = j.hourly
  const hourly: HourWx[] = h.time.map((t: string, i: number) => ({ time: t, temp_f: h.temperature_2m[i], precip_prob: h.precipitation_probability[i] ?? 0, precip_in: h.precipitation[i], code: h.weather_code[i], desc: WMO[h.weather_code[i]] ?? '' }))
  return [{ timezone: j.timezone, current: { temp_f: c.temperature_2m, apparent_f: c.apparent_temperature, precip_in: c.precipitation, code: c.weather_code, desc: WMO[c.weather_code] ?? '', wind_mph: c.wind_speed_10m }, hourly, attribution: 'Weather data by Open-Meteo.com (CC BY 4.0)' }, 'Open-Meteo']
}

function nwsCode(t: string) {
  t = t.toLowerCase()
  if (t.includes('thunder')) return 95
  if (t.includes('snow')) return 73
  if (t.includes('heavy rain')) return 65
  if (t.includes('rain') || t.includes('shower')) return 63
  if (t.includes('drizzle')) return 53
  if (t.includes('fog')) return 45
  if (t.includes('cloudy')) return t.includes('mostly') ? 3 : 2
  return 0
}

async function nws(lat: number, lon: number): Promise<[Weather, string]> {
  await bumpUsage('nws', 1500)
  const p = await (await http(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`)).json()
  const per = (await (await http(p.properties.forecastHourly)).json()).properties.periods as { startTime: string; temperature: number; probabilityOfPrecipitation?: { value: number | null }; shortForecast: string }[]
  const hourly: HourWx[] = per.slice(0, 168).map((x) => ({ time: x.startTime.slice(0, 16), temp_f: x.temperature, precip_prob: x.probabilityOfPrecipitation?.value ?? 0, precip_in: null, code: nwsCode(x.shortForecast), desc: x.shortForecast }))
  const c = hourly[0]
  return [{ timezone: p.properties.timeZone, current: { temp_f: c?.temp_f, apparent_f: null, precip_in: null, code: c?.code ?? 0, desc: c?.desc ?? '', wind_mph: null }, hourly, attribution: 'Weather data: U.S. National Weather Service' }, 'National Weather Service']
}

export function getWeather(lat: number, lon: number, primary: 'open-meteo' | 'nws' = 'open-meteo'): Promise<Got<Weather>> {
  const slat = snap(lat, 0.05), slon = snap(lon, 0.05)
  const order = primary === 'nws' ? [nws, openMeteo] : [openMeteo, nws]
  return cached(`weather:${slat},${slon}`, 30 * 60e3, async () => {
    const errs: string[] = []
    for (const fn of order) { try { return await fn(slat, slon) } catch (e) { errs.push((e as Error).message) } }
    throw new SourceError(errs.join('; '))
  }, 6 * 3600e3)
}

// ------------------------------------------------------------------ Holidays (computed locally, 5 U.S.C. 6103 + observances)
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const nth = (y: number, m: number, wd: number, n: number) => { const d = new Date(y, m, 1); d.setDate(1 + ((wd - d.getDay() + 7) % 7) + 7 * (n - 1)); return d }
const lastWd = (y: number, m: number, wd: number) => { const d = new Date(y, m + 1, 0); d.setDate(d.getDate() - ((d.getDay() - wd + 7) % 7)); return d }
const observed = (d: Date) => { const x = new Date(d); if (x.getDay() === 6) x.setDate(x.getDate() - 1); else if (x.getDay() === 0) x.setDate(x.getDate() + 1); return x }

export function usHolidays(y: number): Holiday[] {
  const OFF = { lunch: 8, dinner: 5 }
  const H: Holiday[] = []
  const add = (d: Date, id: string, name: string, kind: string, impact: Holiday['impact']) => H.push({ date: iso(d), id, name, kind, impact })
  add(observed(new Date(y, 0, 1)), 'new_years_day', "New Year's Day", 'federal', { lunch: 12, dinner: 8 })
  add(nth(y, 0, 1, 3), 'mlk_day', 'Martin Luther King Jr. Day', 'federal', OFF)
  add(nth(y, 1, 1, 3), 'presidents_day', "Washington's Birthday", 'federal', OFF)
  add(lastWd(y, 4, 1), 'memorial_day', 'Memorial Day', 'federal', { lunch: 5 })
  add(observed(new Date(y, 5, 19)), 'juneteenth', 'Juneteenth', 'federal', OFF)
  add(observed(new Date(y, 6, 4)), 'independence_day', 'Independence Day', 'federal', { dinner: -10, late: -10 })
  add(nth(y, 8, 1, 1), 'labor_day', 'Labor Day', 'federal', { lunch: 5 })
  add(nth(y, 9, 1, 2), 'columbus_day', 'Columbus Day', 'federal', { lunch: 3 })
  add(observed(new Date(y, 10, 11)), 'veterans_day', 'Veterans Day', 'federal', { lunch: 3 })
  const tg = nth(y, 10, 4, 4)
  add(tg, 'thanksgiving', 'Thanksgiving Day', 'federal', { lunch: -20, dinner: -25, late: -10 })
  add(observed(new Date(y, 11, 25)), 'christmas', 'Christmas Day', 'federal', { breakfast: -10, lunch: -15, dinner: -10 })
  add(nth(y, 1, 0, 2), 'super_bowl', 'Super Bowl Sunday (2nd Sun of Feb)', 'observance', { lunch: 5, dinner: 40, late: 10 })
  add(new Date(y, 1, 14), 'valentines', "Valentine's Day", 'observance', { dinner: 20 })
  add(new Date(y, 4, 5), 'cinco_de_mayo', 'Cinco de Mayo', 'observance', { dinner: 10 })
  add(nth(y, 4, 0, 2), 'mothers_day', "Mother's Day", 'observance', { breakfast: 25, lunch: 15, dinner: 5 })
  add(nth(y, 5, 0, 3), 'fathers_day', "Father's Day", 'observance', { lunch: 10, dinner: 5 })
  add(new Date(y, 9, 31), 'halloween', 'Halloween', 'observance', { dinner: 10 })
  add(new Date(tg.getFullYear(), tg.getMonth(), tg.getDate() + 1), 'black_friday', 'Black Friday', 'observance', { lunch: 10, dinner: 5 })
  add(new Date(y, 11, 24), 'christmas_eve', 'Christmas Eve', 'observance', { dinner: -10 })
  add(new Date(y, 11, 31), 'new_years_eve', "New Year's Eve", 'observance', { dinner: 20, late: 25 })
  return H.sort((a, b) => a.date.localeCompare(b.date))
}

export function holidaysAhead(days = 8): Holiday[] {
  const s = new Date(), e = new Date(); e.setDate(e.getDate() + days)
  const lo = iso(s), hi = iso(e)
  return [...new Set([s.getFullYear(), e.getFullYear()])].flatMap(usHolidays).filter((h) => h.date >= lo && h.date <= hi)
}

// ------------------------------------------------------------------ Caltrans closures (CA only; may be refused by the browser)
const DISTRICTS: Record<number, number[]> = {
  1: [38.7, -124.5, 42.0, -122.3], 2: [39.5, -123.2, 42.0, -119.9], 3: [38.0, -122.5, 40.5, -119.9], 4: [36.9, -123.1, 38.9, -121.2],
  5: [34.3, -121.9, 37.3, -119.4], 6: [35.0, -120.9, 37.8, -117.9], 7: [33.7, -119.5, 34.9, -117.6], 8: [33.4, -117.8, 35.8, -114.1],
  9: [35.0, -119.7, 38.7, -115.6], 10: [36.8, -121.6, 38.9, -119.2], 11: [32.5, -117.6, 33.6, -114.4], 12: [33.3, -118.15, 33.95, -117.4],
}
const truthy = (v: unknown) => String(v).toLowerCase() === 'true'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseLcs(j: any, now: number): Closure[] {
  const out: Closure[] = []
  for (const rec of Array.isArray(j?.data) ? j.data : j?.data ? [j.data] : []) {
    const l = rec.lcs ?? rec
    try {
      const c = l.closure, b = l.location.begin, ts = c.closureTimestamp ?? {}
      if (truthy(c.code1022?.isCode1022) || truthy(c.code1098?.isCode1098)) continue
      const st = Number(ts.closureStartEpoch || 0), en = Number(ts.closureEndEpoch || 0)
      if (!(truthy(c.code1097?.isCode1097) || (st && st <= now && (!en || en >= now)))) continue
      const lat = parseFloat(b.beginLatitude), lon = parseFloat(b.beginLongitude)
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
      out.push({ id: l.index, lat, lon, route: b.beginRoute, location: b.beginLocationName, type: c.typeOfClosure, facility: c.facility, lanes_closed: c.lanesClosed, ends: `${ts.closureEndDate ?? ''} ${ts.closureEndTime ?? ''}` })
    } catch { /* malformed record */ }
  }
  return out
}

export async function getClosures(lat: number, lon: number, mi: number, bbox: number[]): Promise<Got<Closure[]>> {
  const ds = Object.entries(DISTRICTS).filter(([, b]) => intersects(b, bbox)).map(([d]) => Number(d))
  if (!ds.length) throw new SourceError('No free road-closure feed for this region')
  const all: Closure[] = [], errs: string[] = [], srcs: string[] = []
  let fetchedAt = Date.now(), stale = false
  for (const d of ds) {
    try {
      const g = await cached(`lcs:${d}`, 10 * 60e3, async () => {
        await bumpUsage('caltrans', 500)
        const r = await http(`https://cwwp2.dot.ca.gov/data/d${d}/lcs/lcsStatusD${String(d).padStart(2, '0')}.json`)
        return [parseLcs(await r.json(), Date.now() / 1000), `Caltrans D${d}`]
      }, 2 * 3600e3)
      all.push(...g.data); srcs.push(g.source); fetchedAt = Math.min(fetchedAt, g.fetchedAt); stale ||= g.stale
    } catch (e) { errs.push(`D${d}: ${(e as Error).message}`) }
  }
  if (!srcs.length) throw new SourceError(errs.join('; '))
  return { data: all.filter((c) => hav(lat, lon, c.lat, c.lon) <= mi + 3), fetchedAt, stale, source: srcs.join(', '), error: errs.join('; ') || null }
}

// ------------------------------------------------------------------ Geocoding
export async function zipLookup(zip: string) {
  const key = `zip:${zip.trim()}`
  const hit = await cacheGet(key)
  if (hit) return hit.data as { lat: number; lon: number; label: string }
  let res: { lat: number; lon: number; label: string }
  try {
    const j = await (await http(`https://api.zippopotam.us/us/${encodeURIComponent(zip.trim())}`)).json()
    const p = j.places[0]
    res = { lat: +p.latitude, lon: +p.longitude, label: `${p['place name']}, ${p['state abbreviation']} ${zip.trim()}` }
  } catch {
    await bumpUsage('nominatim')
    const j = await (await http(`https://nominatim.openstreetmap.org/search?postalcode=${encodeURIComponent(zip.trim())}&country=us&format=jsonv2&limit=1`)).json()
    if (!j.length) throw new SourceError(`ZIP ${zip} not found`)
    res = { lat: +j[0].lat, lon: +j[0].lon, label: String(j[0].display_name).slice(0, 80) }
  }
  await cachePut(key, 'geocode', res, 365 * 864e5)
  return res
}

export async function reverse(lat: number, lon: number): Promise<{ label: string | null; city?: string | null }> {
  const slat = snap(lat, 0.01), slon = snap(lon, 0.01)
  const key = `rev:${slat},${slon}`
  const hit = await cacheGet(key)
  if (hit && hit.expiresAt > Date.now() && 'city' in (hit.data as object)) return hit.data as { label: string; city: string | null }
  await bumpUsage('nominatim')
  const j = await (await http(`https://nominatim.openstreetmap.org/reverse?lat=${slat}&lon=${slon}&format=jsonv2&zoom=14&addressdetails=1`)).json()
  const a = j.address ?? {}
  const city = a.city || a.town || a.village || a.hamlet || a.county || ''
  const res = { label: [a.neighbourhood || a.suburb, city, a.state].filter(Boolean).join(', ') || null, city: city || null }
  await cachePut(key, 'nominatim', res, 30 * 864e5)
  return res
}

// ------------------------------------------------------------------ Routing (OSRM demo, light use) → estimate
export function estimateTravel(o: number[], ds: number[][]) {
  return ds.map((d) => { const mi = hav(o[0], o[1], d[0], d[1]) * 1.35; return { miles: Math.round(mi * 100) / 100, minutes: Math.round((mi / 28) * 600 + 20) / 10, method: 'estimate' } })
}
export async function routeTable(origin: number[], dests: number[][], enabled: boolean) {
  dests = dests.slice(0, 8)
  if (!dests.length) return { results: [] }
  if (!enabled) return { results: estimateTravel(origin, dests), source: 'estimate' }
  const o = [snap(origin[0], 0.008), snap(origin[1], 0.008)]
  const coords = [o, ...dests.map((d) => [+d[0].toFixed(4), +d[1].toFixed(4)])].map(([a, b]) => `${b},${a}`).join(';')
  try {
    const g = await cached(`osrm:${coords}`, 15 * 60e3, async () => {
      await bumpUsage('osrm', 200)
      const j = await (await http(`https://router.project-osrm.org/table/v1/driving/${coords}?sources=0&annotations=duration,distance`)).json()
      if (j.code !== 'Ok') throw new SourceError(j.message ?? 'osrm error')
      return [dests.map((d, i) => j.durations[0][i + 1] == null ? estimateTravel(o, [d])[0] : { miles: Math.round((j.distances[0][i + 1] / 1609.34) * 100) / 100, minutes: Math.round(j.durations[0][i + 1] / 6) / 10, method: 'osrm' }), 'OSRM']
    }, 864e5)
    return { results: g.data, source: g.source }
  } catch {
    return { results: estimateTravel(origin, dests), source: 'estimate' }
  }
}

// ------------------------------------------------------------------ Events (manual; .ics feeds when the publisher allows browser access)
export async function getEvents(lat: number, lon: number, mi: number): Promise<{ events: LocalEvent[]; unlocated: LocalEvent[] }> {
  const now = Date.now()
  const all = (await table<LocalEvent & { id?: number }>('events')).filter((e) => {
    const t = new Date(e.start_ts).getTime()
    return t >= now - 12 * 3600e3 && t <= now + 8 * 864e5
  })
  return { events: all.filter((e) => e.lat != null && hav(lat, lon, e.lat!, e.lon!) <= mi + 5), unlocated: all.filter((e) => e.lat == null) }
}

// ------------------------------------------------------------------ Everything for one area
const st = <T,>(g: Got<T> | null, err?: string): SourceStatus => g
  ? { ok: true, error: g.error, fetched_at: g.fetchedAt / 1000, stale: g.stale, source: g.source }
  : { ok: false, error: err ?? null, fetched_at: null, stale: false, source: null }

async function safe<T>(p: Promise<T>): Promise<[T | null, string | undefined]> {
  try { return [await p, undefined] } catch (e) { return [null, (e as Error).message] }
}

export async function getArea(lat: number, lon: number, mi: number, weatherPrimary: 'open-meteo' | 'nws' = 'open-meteo'): Promise<AreaData> {
  const { bbox, slat, slon } = areaBox(lat, lon, mi)
  const [[pois, e1], [tracts, e2], [wx, e3], [cl, e6]] = await Promise.all([
    safe(getPois(bbox)), safe(getTracts(bbox)), safe(getWeather(lat, lon, weatherPrimary)), safe(getClosures(slat, slon, mi, bbox)),
  ])
  const events = await getEvents(slat, slon, mi)
  const now = Date.now() / 1000
  return {
    query: { center: [slat, slon], bbox: bbox as [number, number, number, number], radius_mi: mi, generated_at: now },
    pois: pois?.data ?? [], tracts: tracts?.data ?? [], weather: wx?.data ?? null, holidays: holidaysAhead(), events, closures: cl?.data ?? [],
    status: {
      pois: st(pois, e1), tracts: st(tracts, e2), weather: st(wx, e3),
      holidays: { ok: true, error: null, fetched_at: now, stale: false, source: 'computed on device' },
      events: { ok: true, error: null, fetched_at: now, stale: false, source: 'your events' },
      closures: st(cl, e6),
      traffic_speed: { ok: false, error: 'No free live traffic-speed feed; not used.', fetched_at: null, stale: false, source: null },
    },
    attribution: ['© OpenStreetMap contributors (ODbL)', 'U.S. Census Bureau TIGERweb', wx?.data.attribution ?? 'Weather unavailable', 'Caltrans CWWP2 (CA closures)'],
  }
}
