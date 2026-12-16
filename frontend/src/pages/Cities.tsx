import { Navigation, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { directionsUrl, Segmented } from '../components/ui'
import { api } from '../lib/api'
import { distKm, KM_PER_MI } from '../lib/geo'
import { enrichHours, isOpen } from '../lib/hours'
import { evaluateRelocation, expectedRate, peakWindow } from '../lib/relocation'
import { AreaModel, scoreColor } from '../lib/scoring'
import { useApp } from '../lib/store'
import type { AreaData, Poi } from '../lib/types'

const RANGE_MI = 25
const CITY_MI = 3

interface CityRow {
  p: Poi; name: string; mi: number; now: number; dinner: number; restaurants: number; openNow: number; withHours: number
  pop: number | null; travel?: { miles: number; minutes: number; method: string }
}

function dinnerTime(now: Date) {
  const d = new Date(now)
  if (d.getHours() >= 19) d.setDate(d.getDate() + 1)
  d.setHours(18, 30, 0, 0)
  return d
}

export default function Cities({ go }: { go: (tab: string) => void }) {
  const { loc, settings, historyModel, now, baseRate, setManualLocation, saveSettings, current, prefs } = useApp()
  const [area, setArea] = useState<AreaData | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [sort, setSort] = useState<'value' | 'now' | 'dinner' | 'near'>('value')
  const [travel, setTravel] = useState<Record<string, { miles: number; minutes: number; method: string }>>({})
  const base = settings?.home ?? loc

  const load = async () => {
    if (!base) return
    setLoading(true); setErr(null)
    try {
      const a = await api.get<AreaData>(`/api/area?lat=${base.lat}&lon=${base.lon}&radius_mi=${RANGE_MI}`)
      setArea({ ...a, pois: enrichHours(a.pois) })
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not load') } finally { setLoading(false) }
  }
  useEffect(() => { load() }, [base?.lat, base?.lon]) // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo<CityRow[]>(() => {
    if (!area || !base || !settings) return []
    const avoid = new Set([...prefs].filter(([, s]) => s === 'avoid').map(([id]) => id))
    // Score the whole region once so every city is graded on the same scale.
    const model = new AreaModel(area, RANGE_MI + CITY_MI, historyModel, avoid)
    const cellsNow = model.score({ center: base, at: now, weights: settings.weights })
    const cellsDinner = model.score({ center: base, at: dinnerTime(now), weights: settings.weights })
    const top = (cells: typeof cellsNow, lat: number, lon: number) => {
      const cs = cells.filter((c) => c.confidence >= 35 && distKm(lat, lon, c.lat, c.lon) <= CITY_MI * KM_PER_MI).map((c) => c.score).sort((a, b) => b - a)
      return cs.length ? Math.round(cs.slice(0, 3).reduce((a, b) => a + b, 0) / Math.min(3, cs.length)) : 0
    }
    const seen = new Set<string>()
    return area.pois.filter((p) => p.kind === 'place' && p.name).flatMap((p) => {
      const name = p.name!
      const mi = distKm(base.lat, base.lon, p.lat, p.lon) / KM_PER_MI
      if (mi > RANGE_MI || seen.has(name)) return []
      seen.add(name)
      const food = model.foodPois.filter((f) => distKm(p.lat, p.lon, f.lat, f.lon) <= CITY_MI * KM_PER_MI)
      if (food.length < 5) return []
      const states = food.map((f) => isOpen(f, now))
      const pop = p.population ? Number(String(p.population).replace(/[^0-9]/g, '')) || null : null
      return [{ p, name, mi, now: top(cellsNow, p.lat, p.lon), dinner: top(cellsDinner, p.lat, p.lon), restaurants: food.length,
        openNow: states.filter((x) => x === true).length, withHours: states.filter((x) => x !== null).length, pop }]
    })
  }, [area, base, settings, historyModel, now, prefs])

  // Real road times for the most promising cities (OSRM demo, light use), estimates for the rest.
  const travelKey = rows.map((r) => r.name).sort().join('|')
  useEffect(() => {
    if (!base || !rows.length) return
    const pick = [...rows].sort((a, b) => b.now - a.now).slice(0, 8)
    api.post<{ results: { miles: number; minutes: number; method: string }[] }>('/api/route-table', { origin: [base.lat, base.lon], destinations: pick.map((r) => [r.p.lat, r.p.lon]) })
      .then((r) => { const t: typeof travel = {}; pick.forEach((c, i) => { if (r.results[i]) t[c.name] = r.results[i] }); setTravel(t) }).catch(() => undefined)
  }, [travelKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const peak = peakWindow(historyModel, now)
  const here = useMemo(() => rows.reduce<CityRow | null>((b, r) => (!b || r.mi < b.mi ? r : b), null), [rows])
  const enriched = rows.map((r) => {
    const t = travel[r.name] ?? { miles: r.mi * 1.35, minutes: (r.mi * 1.35 / 28) * 60 + 2, method: 'estimate' }
    const isHere = r === here
    const reloc = settings ? evaluateRelocation({
      currentScore: here?.now ?? current?.score ?? 50, destScore: r.now, destLabel: r.name, miles: t.miles, minutes: t.minutes, travelMethod: t.method,
      fuelPrice: settings.fuel_price, mpg: settings.mpg, maintenancePerMile: settings.maintenance_per_mile, baseRate: baseRate.rate, peak,
    }) : null
    const value = expectedRate(r.now, baseRate.rate) * Math.max(0, (reloc?.windowMin ?? 90) - (isHere ? 0 : t.minutes)) / 60 - (isHere ? 0 : reloc?.cost ?? 0)
    return { ...r, travel: t, isHere, reloc, value }
  })
  const sorted = [...enriched].sort((a, b) => sort === 'now' ? b.now - a.now : sort === 'dinner' ? b.dinner - a.dinner : sort === 'near' ? a.mi - b.mi : b.value - a.value)

  const workHere = (r: CityRow) => {
    setManualLocation({ lat: r.p.lat, lon: r.p.lon, label: `${r.name}`, source: 'zip' })
    saveSettings({ city_lock: true }).catch(() => undefined)
    go('home')
  }

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-white/45">Cities within {RANGE_MI} mi of {(base as { label?: string })?.label?.split(',')[0] ?? 'you'}, ranked on real restaurants, posted hours, population and drive time. Scores are predictions; nobody outside the apps can see live orders.</p>
      <Segmented value={sort} onChange={setSort} options={[{ value: 'value', label: 'Worth it' }, { value: 'now', label: 'Busiest now' }, { value: 'dinner', label: 'Dinner' }, { value: 'near', label: 'Closest' }]} />
      {loading && <div className="flex items-center gap-2 py-6 text-[13px] text-white/45"><RefreshCw size={14} className="animate-spin" />Loading {RANGE_MI}-mile area from OpenStreetMap… first time can take a minute.</div>}
      {err && <div className="text-[13px] text-red-300">{err} <button className="underline" onClick={load}>Retry</button></div>}
      <ul>
        {sorted.map((r) => (
          <li key={r.name} className="border-b border-white/[.06] py-4">
            <div className="flex items-center gap-4">
              <button onClick={() => workHere(r)} className="min-w-0 flex-1 text-left">
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-[19px] font-light">{r.name}</span>
                  {r.isHere && <span className="text-[12px] text-white/40">you’re here</span>}
                </div>
                <div className="mt-0.5 text-[13px] text-white/45">
                  {r.isHere ? '' : `${r.travel!.minutes.toFixed(0)} min · ${r.travel!.miles.toFixed(1)} mi${r.travel!.method === 'osrm' ? '' : ' (est.)'} · `}
                  {r.restaurants} restaurants · {r.withHours ? `${r.openNow}/${r.withHours} open` : 'hours unknown'}{r.pop ? ` · ${(r.pop / 1000).toFixed(0)}k people` : ''}
                </div>
                {!r.isHere && r.reloc && <div className={`mt-1 text-[13px] ${r.reloc.action.startsWith('relocate') ? 'text-white' : 'text-white/40'}`}>
                  {r.reloc.action.startsWith('relocate') ? `Worth the drive now · +$${r.reloc.net.toFixed(0)} est.` : r.reloc.action === 'wait' ? `Go before ${r.reloc.detail[2]?.split(' starts')[0]?.toLowerCase() ?? 'the rush'}` : 'Not worth the drive right now'}
                </div>}
              </button>
              <div className="text-right">
                <div className="text-[30px] font-extralight leading-none tabular-nums" style={{ color: scoreColor(r.now, 60) }}>{r.now}</div>
                <div className="mt-1 text-[11px] text-white/40">now · <span className="tabular-nums" style={{ color: scoreColor(r.dinner, 60) }}>{r.dinner}</span> dinner</div>
              </div>
              <a aria-label={`Navigate to ${r.name}`} href={directionsUrl(r.p.lat, r.p.lon)} target="_blank" rel="noopener" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/[.07]"><Navigation size={17} /></a>
            </div>
          </li>
        ))}
        {!loading && area && !sorted.length && (area.status.pois?.ok === false
          ? <li className="py-6 text-[13px] text-white/55">OpenStreetMap’s free servers are busy right now, so no restaurant data came back. <button className="underline" onClick={load}>Try again</button></li>
          : <li className="py-6 text-[13px] text-white/45">No cities with enough restaurants mapped nearby.</li>)}
      </ul>
      {!!sorted.length && <p className="text-[12px] text-white/35">Tap a city to work there: GigRadar centers on it and keeps suggestions inside it. “Worth it” weighs predicted demand against fuel, wear and unpaid drive time.</p>}
    </div>
  )
}
