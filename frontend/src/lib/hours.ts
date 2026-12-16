import OpeningHours from 'opening_hours'
import type { Poi } from './types'

// Parsing is relatively expensive; cache one parser per distinct opening_hours string.
const parsers = new Map<string, OpeningHours | null>()
let region = { lat: 34.09, lon: -117.43, cc: 'us', state: 'California' }

export function setRegion(lat: number, lon: number, cc = 'us', state = '') {
  if (Math.abs(lat - region.lat) > 1 || Math.abs(lon - region.lon) > 1 || cc !== region.cc) parsers.clear()
  region = { lat, lon, cc: cc.toLowerCase(), state }
}

function parser(value: string): OpeningHours | null {
  if (parsers.has(value)) return parsers.get(value)!
  let p: OpeningHours | null = null
  try {
    // The nominatim-style object lets "PH off" (public holiday) rules evaluate correctly.
    p = new OpeningHours(value, { lat: region.lat, lon: region.lon, address: { country_code: region.cc, state: region.state } } as never, { mode: 0 } as never)
  } catch {
    p = null
  }
  parsers.set(value, p)
  return p
}

/** true = open, false = closed, null = unknown (no or unparseable hours). Never guesses. */
export function isOpen(poi: Poi, at: Date): boolean | null {
  if (!poi.opening_hours) return null
  const p = parser(poi.opening_hours)
  if (!p) return null
  try {
    if (p.getUnknown(at)) return null
    return p.getState(at)
  } catch {
    return null
  }
}

export function nextChange(poi: Poi, at: Date): Date | null {
  if (!poi.opening_hours) return null
  const p = parser(poi.opening_hours)
  if (!p) return null
  try {
    return p.getNextChange(at) ?? null
  } catch {
    return null
  }
}

export function hoursLabel(poi: Poi, at: Date): string {
  const o = isOpen(poi, at)
  if (o === null) return poi.opening_hours ? 'Hours unclear' : 'Hours unknown'
  const chain = poi.hours_inferred ? ' (chain hours)' : ''
  const nc = nextChange(poi, at)
  const t = nc ? nc.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''
  return (o ? (t ? `Open · closes ${t}` : 'Open') : t ? `Closed · opens ${t}` : 'Closed') + chain
}

/**
 * Fill missing hours from other locations of the same chain (real posted hours, not guesses).
 * Uses the most common opening_hours among locations sharing a brand (or, for unbranded names,
 * at least two same-named locations that agree). Marked hours_inferred so the UI can say so.
 */
export function enrichHours(pois: Poi[]): Poi[] {
  const key = (p: Poi) => (p.brand || p.name || '').trim().toLowerCase()
  const byKey = new Map<string, Map<string, number>>()
  for (const p of pois) {
    if (p.kind !== 'food' || !p.opening_hours || !key(p)) continue
    const m = byKey.get(key(p)) ?? new Map<string, number>()
    m.set(p.opening_hours, (m.get(p.opening_hours) ?? 0) + 1)
    byKey.set(key(p), m)
  }
  return pois.map((p) => {
    if (p.kind !== 'food' || p.opening_hours || !key(p)) return p
    const m = byKey.get(key(p))
    if (!m) return p
    const [best, n] = [...m.entries()].sort((a, b) => b[1] - a[1])[0]
    const total = [...m.values()].reduce((a, b) => a + b, 0)
    if (!p.brand && n < 2) return p // unbranded: need two agreeing locations
    if (n / total < 0.5) return p // locations disagree: don't pick one
    return { ...p, opening_hours: best, hours_inferred: true }
  })
}
