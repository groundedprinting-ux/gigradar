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
  const nc = nextChange(poi, at)
  const t = nc ? nc.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''
  return o ? (t ? `Open · closes ${t}` : 'Open') : t ? `Closed · opens ${t}` : 'Closed'
}
