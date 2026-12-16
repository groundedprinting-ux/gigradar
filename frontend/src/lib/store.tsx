import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, ApiError, flushOutbox, LOCAL, outboxCount, snapshot } from './api'
import { requestPersistence } from '../local/store'
import { distMi } from './geo'
import { inBoundary, type CityBoundary } from '../local/sources'
import { buildHistory, type HistoryModel } from './history'
import { enrichHours, setRegion } from './hours'
import { baseRateOf } from './relocation'
import { AreaModel } from './scoring'
import type { AreaData, Cell, History, Settings, Zone } from './types'

export interface Loc { lat: number; lon: number; accuracy?: number; source: 'gps' | 'zip' | 'home'; label?: string; at: number }
type Travel = Record<string, { miles: number; minutes: number; method: string }>

interface AppState {
  settings: Settings | null
  saveSettings: (s: Partial<Settings>) => Promise<void>
  loc: Loc | null
  setManualLocation: (l: Omit<Loc, 'at'>) => void
  gps: { enabled: boolean; error: string | null }
  enableGps: () => void
  disableGps: () => void
  area: AreaData | null
  areaOrigin: 'network' | 'offline' | null
  areaLoading: boolean
  areaError: string | null
  refreshArea: (force?: boolean) => Promise<void>
  history: History | null
  historyModel: HistoryModel
  reloadHistory: () => Promise<void>
  reloadAll: () => Promise<void>
  syncState: { at: number | null; error: string | null; signedIn: boolean }
  prefs: Map<string, 'favorite' | 'avoid'>
  setPref: (id: string, name: string | undefined, status: 'favorite' | 'avoid' | null) => Promise<void>
  model: AreaModel | null
  cells: Cell[]
  zones: Zone[]
  current: Cell | null
  travel: Travel
  baseRate: { rate: number; fromHistory: boolean }
  now: Date
  online: boolean
  queued: number
  authNeeded: boolean
  setAuthNeeded: (v: boolean) => void
  placeLabel: string | null
  lockCity: string | null
  city: CityBoundary | null
  mapCells: Cell[]
}

const Ctx = createContext<AppState | null>(null)
export const useApp = () => {
  const v = useContext(Ctx)
  if (!v) throw new Error('useApp outside provider')
  return v
}

const AREA_MAX_AGE = 30 * 60 * 1000

export function AppProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [loc, setLoc] = useState<Loc | null>(null)
  const [gps, setGps] = useState<{ enabled: boolean; error: string | null }>({ enabled: false, error: null })
  const [area, setArea] = useState<AreaData | null>(null)
  const [areaOrigin, setAreaOrigin] = useState<'network' | 'offline' | null>(null)
  const [areaLoading, setAreaLoading] = useState(false)
  const [areaError, setAreaError] = useState<string | null>(null)
  const [history, setHistory] = useState<History | null>(null)
  const [prefs, setPrefs] = useState<Map<string, 'favorite' | 'avoid'>>(new Map())
  const [travel, setTravel] = useState<Travel>({})
  const [now, setNow] = useState(new Date())
  const [online, setOnline] = useState(navigator.onLine)
  const [queued, setQueued] = useState(0)
  const [authNeeded, setAuthNeeded] = useState(false)
  const [placeLabel, setPlaceLabel] = useState<string | null>(null)
  const watchId = useRef<number | null>(null)

  const handleErr = useCallback((e: unknown) => { if (e instanceof ApiError && e.status === 401) setAuthNeeded(true) }, [])

  // ---------------------------------------------------------------- boot
  const reloadHistory = useCallback(async () => {
    try {
      const h = await api.get<History>('/api/history')
      setHistory(h); snapshot.save('history', h)
    } catch (e) {
      handleErr(e)
      const s = await snapshot.load<History>('history')
      if (s) setHistory(s.value)
    }
  }, [handleErr])

  // Reload everything from storage (after an account sync pulled changes from another device).
  const reloadAll = useCallback(async () => {
    try { const st = await api.get<Settings>('/api/settings'); setSettings(st); snapshot.save('settings', st) } catch (e) { handleErr(e) }
    try {
      const p = await api.get<{ osm_id: string; status: 'favorite' | 'avoid' }[]>('/api/restaurants/prefs')
      setPrefs(new Map(p.map((x) => [x.osm_id, x.status])))
    } catch (e) { handleErr(e) }
    await reloadHistory()
  }, [handleErr, reloadHistory])

  const [syncState, setSyncState] = useState<{ at: number | null; error: string | null; signedIn: boolean }>({ at: null, error: null, signedIn: false })
  useEffect(() => {
    if (!LOCAL) return
    let stop: (() => void) | undefined
    ;(async () => {
      const { getSession, startAutoSync, supa } = await import('../local/sync')
      const s = await supa()
      if (!s) return
      const refresh = async () => { const ok = !!(await getSession()); setSyncState((x) => ({ ...x, signedIn: ok })) }
      await refresh()
      s.auth.onAuthStateChange(() => { refresh() })
      stop = startAutoSync((r) => {
        if (r instanceof Error) setSyncState((x) => ({ ...x, error: r.message }))
        else { setSyncState((x) => ({ ...x, at: r.at, error: null })); if (r.pulled) reloadAll() }
      })
    })()
    return () => stop?.()
  }, [reloadAll])

  useEffect(() => {
    ;(async () => {
      if (LOCAL) requestPersistence()
      try {
        const s = await api.get<Settings>('/api/settings')
        setSettings(s); snapshot.save('settings', s)
      } catch (e) {
        handleErr(e)
        const s = await snapshot.load<Settings>('settings')
        if (s) setSettings(s.value)
      }
      reloadHistory()
      try {
        const p = await api.get<{ osm_id: string; status: 'favorite' | 'avoid' }[]>('/api/restaurants/prefs')
        setPrefs(new Map(p.map((x) => [x.osm_id, x.status])))
      } catch (e) { handleErr(e) }
      const lastLoc = await snapshot.load<Loc>('loc')
      if (lastLoc) setLoc(lastLoc.value)
      setQueued(await outboxCount())
    })()
    const t = setInterval(() => setNow(new Date()), 60_000)
    const on = async () => { setOnline(true); await flushOutbox(); setQueued(await outboxCount()); reloadHistory() }
    const off = () => setOnline(false)
    window.addEventListener('online', on); window.addEventListener('offline', off)
    return () => { clearInterval(t); window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [handleErr, reloadHistory])

  // Fall back to the home location from settings when nothing else is known.
  useEffect(() => {
    if (!loc && settings) setLoc({ ...settings.home, source: 'home', at: Date.now() })
  }, [loc, settings])

  const saveSettings = useCallback(async (patch: Partial<Settings>) => {
    const s = await api.put<Settings>('/api/settings', patch)
    setSettings(s); snapshot.save('settings', s)
  }, [])

  // ---------------------------------------------------------------- location
  const setManualLocation = useCallback((l: Omit<Loc, 'at'>) => {
    const v = { ...l, at: Date.now() }
    setLoc(v); snapshot.save('loc', v)
  }, [])

  const disableGps = useCallback(() => {
    if (watchId.current != null) navigator.geolocation.clearWatch(watchId.current)
    watchId.current = null
    setGps({ enabled: false, error: null })
  }, [])

  const enableGps = useCallback(() => {
    if (!('geolocation' in navigator)) { setGps({ enabled: false, error: 'This browser has no GPS access' }); return }
    if (!window.isSecureContext) { setGps({ enabled: false, error: 'GPS needs HTTPS (see README: Cloudflare Tunnel / Tailscale)' }); return }
    if (watchId.current != null) return
    setGps({ enabled: true, error: null })
    watchId.current = navigator.geolocation.watchPosition(
      (p) => {
        setLoc((prev) => {
          const moved = !prev || distMi(prev.lat, prev.lon, p.coords.latitude, p.coords.longitude) > 0.1
          if (!moved && prev?.source === 'gps') return prev
          const v: Loc = { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, source: 'gps', at: Date.now() }
          snapshot.save('loc', v)
          return v
        })
      },
      (err) => setGps({ enabled: false, error: err.message || 'Location permission denied' }),
      { enableHighAccuracy: true, maximumAge: 30_000, timeout: 30_000 },
    )
  }, [])

  // ---------------------------------------------------------------- area data
  const radius = settings?.radius_mi ?? 10
  const fetchKey = useRef('')
  const refreshArea = useCallback(async (force = false) => {
    if (!loc) return
    const stale = !area || Date.now() - area.query.generated_at * 1000 > AREA_MAX_AGE
    const far = !area || distMi(area.query.center[0], area.query.center[1], loc.lat, loc.lon) > 1.5
    const radiusChanged = !area || area.query.radius_mi !== radius
    if (!force && !stale && !far && !radiusChanged) return
    const key = `${loc.lat.toFixed(3)},${loc.lon.toFixed(3)},${radius},${force},${Math.floor(Date.now() / 300_000)}`
    if (fetchKey.current === key && !force) return
    fetchKey.current = key
    setAreaLoading(true); setAreaError(null)
    try {
      const a = await api.get<AreaData>(`/api/area?lat=${loc.lat}&lon=${loc.lon}&radius_mi=${radius}`)
      const e = { ...a, pois: enrichHours(a.pois) }
      setArea(e); setAreaOrigin('network'); snapshot.save('area', a)
    } catch (e) {
      handleErr(e)
      setAreaError(e instanceof Error ? e.message : String(e))
      const s = await snapshot.load<AreaData>('area')
      if (s && !area) { setArea({ ...s.value, pois: enrichHours(s.value.pois) }); setAreaOrigin('offline') }
    } finally {
      setAreaLoading(false)
    }
  }, [loc, radius, area, handleErr])

  useEffect(() => { refreshArea() }, [loc, radius, now, refreshArea])

  useEffect(() => {
    if (!loc) return
    setRegion(loc.lat, loc.lon)
    api.get<{ label: string | null; city?: string | null }>(`/api/geocode/reverse?lat=${loc.lat.toFixed(3)}&lon=${loc.lon.toFixed(3)}`)
      .then((r) => setPlaceLabel(r.city ?? r.label)).catch(() => undefined)
  }, [loc?.lat.toFixed(2), loc?.lon.toFixed(2)]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- prefs
  const setPref = useCallback(async (id: string, name: string | undefined, status: 'favorite' | 'avoid' | null) => {
    if (status) await api.put(`/api/restaurants/prefs/${encodeURIComponent(id)}`, { status, name })
    else await api.del(`/api/restaurants/prefs/${encodeURIComponent(id)}`)
    setPrefs((p) => { const n = new Map(p); if (status) n.set(id, status); else n.delete(id); return n })
  }, [])

  // ---------------------------------------------------------------- scoring
  const historyModel = useMemo(() => buildHistory(history), [history])
  const avoid = useMemo(() => new Set([...prefs].filter(([, s]) => s === 'avoid').map(([id]) => id)), [prefs])
  const model = useMemo(() => (area ? new AreaModel(area, radius, historyModel, avoid) : null), [area, radius, historyModel, avoid])
  const cells = useMemo(() => {
    if (!model || !loc || !settings) return []
    return model.score({ center: loc, at: now, weights: settings.weights })
  }, [model, loc, now, settings])
  // City lock: keep the main screen inside the real city you're in (2020 Census boundary), for GPS,
  // home and ZIP alike. Falls back to "nearest OSM city centre" only if the boundary can't be fetched.
  const [city, setCity] = useState<CityBoundary | null>(null)
  useEffect(() => {
    if (!loc) return
    if (city && (inBoundary(city, loc.lat, loc.lon) || (city.nearest && loc.lat >= city.bbox[0] - 0.02 && loc.lat <= city.bbox[2] + 0.02 && loc.lon >= city.bbox[1] - 0.02 && loc.lon <= city.bbox[3] + 0.02))) return
    let gone = false
    api.get<CityBoundary | null>(`/api/city?lat=${loc.lat.toFixed(5)}&lon=${loc.lon.toFixed(5)}`)
      .then((b) => { if (!gone) setCity(b) }).catch(() => { if (!gone) setCity(null) })
    return () => { gone = true }
  }, [loc?.lat.toFixed(3), loc?.lon.toFixed(3)]) // eslint-disable-line react-hooks/exhaustive-deps
  const lockOn = settings?.city_lock !== false
  const lockCity = lockOn ? city?.name ?? null : null
  const cityCells = useMemo(() => {
    if (!lockOn || !city) return cells
    const inside = cells.filter((c) => inBoundary(city, c.lat, c.lon))
    return inside.length ? inside : cells
  }, [cells, city, lockOn])
  const zonesRaw = useMemo(() => (model ? model.zones(cityCells) : []), [model, cityCells])
  const current = useMemo(() => {
    if (!cells.length || !loc) return null
    return cells.reduce((best, c) => (c.distanceMi < best.distanceMi ? c : best), cells[0])
  }, [cells, loc])

  const zoneKey = zonesRaw.map((z) => z.id).join('|') + `@${loc?.lat.toFixed(2)},${loc?.lon.toFixed(2)}`
  useEffect(() => {
    if (!loc || !zonesRaw.length) return
    api.post<{ results: { miles: number; minutes: number; method: string }[] }>('/api/route-table', {
      origin: [loc.lat, loc.lon], destinations: zonesRaw.map((z) => [z.lat, z.lon]),
    }).then((r) => {
      const t: Travel = {}
      zonesRaw.forEach((z, i) => { if (r.results[i]) t[z.id] = r.results[i] })
      setTravel(t)
    }).catch(() => undefined)
  }, [zoneKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const zones = useMemo(() => zonesRaw.map((z) => ({ ...z, travel: travel[z.id] })), [zonesRaw, travel])
  const baseRate = useMemo(() => baseRateOf(historyModel, settings?.target_hourly ?? 20), [historyModel, settings])

  const value: AppState = {
    settings, saveSettings, loc, setManualLocation, gps, enableGps, disableGps,
    area, areaOrigin, areaLoading, areaError, refreshArea,
    history, historyModel, reloadHistory, reloadAll, syncState, prefs, setPref,
    model, cells, zones, current, travel, baseRate, now, online, queued, authNeeded, setAuthNeeded, placeLabel, lockCity, city: lockOn ? city : null, mapCells: cityCells,
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
