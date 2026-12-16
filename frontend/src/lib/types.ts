export type Kind = 'food' | 'parking' | 'education' | 'hospital' | 'shopping' | 'grocery' | 'warehouse' | 'office' | 'place'

export interface Poi {
  id: string
  kind: Kind
  lat: number
  lon: number
  name?: string
  brand?: string
  cuisine?: string
  amenity?: string
  opening_hours?: string
  shop?: string
  addr_street?: string
  addr_housenumber?: string
  addr_city?: string
  capacity?: string
  place?: string
  population?: string
  /** opening_hours copied from other locations of the same chain (not posted for this one) */
  hours_inferred?: boolean
}

export interface Tract { geoid: string; lat: number; lon: number; pop: number; housing: number; land_km2: number; density_km2: number }

export interface HourWx { time: string; temp_f: number; precip_prob: number; precip_in: number | null; code: number; desc: string }
export interface Weather {
  timezone: string
  current: { temp_f: number; apparent_f: number | null; precip_in: number | null; code: number; desc: string; wind_mph: number | null }
  hourly: HourWx[]
  attribution: string
}

export type Meal = 'breakfast' | 'lunch' | 'afternoon' | 'dinner' | 'late' | 'overnight'
export interface Holiday { date: string; id: string; name: string; kind: string; impact: Partial<Record<Meal, number>> }
export interface LocalEvent { id?: number; title: string; start_ts: string; end_ts?: string | null; lat: number | null; lon: number | null; expected_size?: string; source?: string; location_text?: string }
export interface Closure { id: string; lat: number; lon: number; route?: string; location?: string; type?: string; facility?: string; lanes_closed?: string; ends?: string }

export interface SourceStatus { ok: boolean; error: string | null; fetched_at: number | null; stale: boolean; source: string | null }

export interface AreaData {
  query: { center: [number, number]; bbox: [number, number, number, number]; radius_mi: number; generated_at: number }
  pois: Poi[]
  tracts: Tract[]
  weather: Weather | null
  holidays: Holiday[]
  events: { events: LocalEvent[]; unlocated: LocalEvent[] }
  closures: Closure[]
  status: Record<string, SourceStatus>
  attribution: string[]
}

export interface Weights {
  restaurant_density: number; time_of_day: number; open_restaurants: number
  population: number; weather: number; events: number; history: number
}

export interface Settings {
  fuel_price: number; mpg: number; maintenance_per_mile: number
  min_hourly: number; min_per_mile: number; target_hourly: number; max_hours_per_day: number
  radius_mi: number
  home: { lat: number; lon: number; label: string }
  weights: Weights
  tiles: { provider: 'osm' | 'carto'; carto_key: string }
  routing_enabled: boolean
  city_lock: boolean
}

export interface Shift {
  id?: number; date: string; platform: string; start_time?: string | null; end_time?: string | null
  online_minutes: number; active_minutes?: number | null; miles: number; fuel_cost?: number | null
  earnings: number; tips: number; start_lat?: number | null; start_lon?: number | null; weather_code?: number | null; notes?: string | null
}
export interface Delivery {
  id?: number; ts: string; platform: string; restaurant_name?: string | null; osm_id?: string | null
  pickup_lat?: number | null; pickup_lon?: number | null; payout: number; tip: number; miles?: number | null
  duration_minutes?: number | null; wait_minutes?: number | null; weather_code?: number | null; notes?: string | null
}
export interface RestaurantStat { key: string; name: string; osm_id: string | null; deliveries: number; avg_earnings: number; avg_wait: number | null; wait_samples: number }
export interface History { shifts: Shift[]; deliveries: Delivery[]; restaurants: RestaurantStat[] }

export interface Summary {
  days: number; gross: number; tips: number; base: number; online_hours: number; active_hours: number; miles: number
  fuel: number; maintenance: number; net: number; per_mile: number | null; gross_hourly: number | null
  active_hourly: number | null; net_hourly: number | null; fuel_estimated: boolean; by_platform: Record<string, number>
}
export interface Stats {
  today: Summary; this_week: Summary; this_month: Summary; all_time: Summary
  daily: (Summary & { period: string })[]; weekly: (Summary & { period: string })[]; monthly: (Summary & { period: string })[]
}

export type FactorKey = keyof Weights
export interface Factor { key: FactorKey; label: string; score: number | null; weight: number; note: string; source: string }

export interface Cell {
  id: string; lat: number; lon: number; size: number
  score: number; confidence: number
  factors: Factor[]
  reasons: string[]
  food: number; openNow: number; hoursKnown: number
  distanceMi: number
}

export interface Zone extends Cell {
  rank: number; label: string; restaurants: Poi[]; parkingKnown: boolean; closuresNear: Closure[]
  travel?: { miles: number; minutes: number; method: string }
}
