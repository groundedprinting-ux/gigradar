import { Ban, Star } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Badge, Card, inputCls, Segmented } from '../components/ui'
import { distMi, GridIndex, money } from '../lib/geo'
import { hoursLabel, isOpen } from '../lib/hours'
import { scoreColor } from '../lib/scoring'
import { useApp } from '../lib/store'
import type { Poi } from '../lib/types'

type Filter = 'all' | 'open' | 'fav' | 'avoid'
type View = 'restaurants' | 'clusters'

export default function Restaurants() {
  const { area, cells, zones, loc, now, prefs, setPref, history, settings } = useApp()
  const [filter, setFilter] = useState<Filter>('all')
  const [view, setView] = useState<View>('restaurants')
  const [q, setQ] = useState('')
  const [limit, setLimit] = useState(60)

  const rows = useMemo(() => {
    if (!area || !loc) return []
    const cellIdx = new GridIndex(cells)
    const stats = new Map<string, { deliveries: number; avg_earnings: number; avg_wait: number | null }>()
    for (const r of history?.restaurants ?? []) {
      if (r.osm_id) stats.set(r.osm_id, r)
      if (r.name) stats.set(`name:${r.name.toLowerCase()}`, r)
    }
    const radius = settings?.radius_mi ?? 10
    return area.pois.filter((p) => p.kind === 'food').map((p) => {
      const d = distMi(loc.lat, loc.lon, p.lat, p.lon)
      const cell = cellIdx.near(p.lat, p.lon, 1.2).sort((a, b) => a.km - b.km)[0]?.item
      const open = isOpen(p, now)
      const st = stats.get(p.id) ?? (p.name ? stats.get(`name:${p.name.toLowerCase()}`) : undefined)
      // Opportunity: zone score where it sits, adjusted for open status, chain/fast-food, and your history there.
      let opp = cell?.score ?? 0
      if (open === false) opp *= 0.3
      else if (open === null) opp *= 0.8
      if (p.brand || p.amenity === 'fast_food') opp += 5
      if (st && st.deliveries >= 3 && st.avg_wait != null && st.avg_wait > 12) opp -= 8
      const popF = cell?.factors.find((f) => f.key === 'population')
      return { p, d, open, opp: Math.max(0, Math.min(100, Math.round(opp))), conf: cell?.confidence ?? 0, st, pop: popF?.note ?? 'n/a', pref: prefs.get(p.id) }
    }).filter((r) => r.d <= radius)
  }, [area, cells, loc, now, prefs, history, settings])

  const shown = rows.filter((r) => {
    if (filter === 'open' && r.open !== true) return false
    if (filter === 'fav' && r.pref !== 'favorite') return false
    if (filter === 'avoid' && r.pref !== 'avoid') return false
    if (filter !== 'avoid' && r.pref === 'avoid') return false
    if (q && !`${r.p.name} ${r.p.cuisine} ${r.p.brand}`.toLowerCase().includes(q.toLowerCase())) return false
    return true
  }).sort((a, b) => (b.pref === 'favorite' ? 1 : 0) - (a.pref === 'favorite' ? 1 : 0) || b.opp - a.opp || a.d - b.d)

  const cat = (p: Poi) => [p.amenity?.replace('_', ' '), p.cuisine?.split(';')[0]?.replace('_', ' ')].filter(Boolean).join(' · ')
  const withHours = rows.filter((r) => r.p.opening_hours).length

  return (
    <div className="space-y-4">
      <Segmented value={view} onChange={setView} options={[{ value: 'restaurants', label: 'Restaurants' }, { value: 'clusters', label: 'Clusters' }]} />
      {view === 'clusters' ? (
        <Card title="Restaurant clusters (hotspot zones)">
          <ul className="divide-y divide-white/5">
            {zones.map((z) => (
              <li key={z.id} className="py-3">
                <div className="flex items-center justify-between"><b>#{z.rank} {z.label}</b><span className="text-xs" style={{ color: scoreColor(z.score, z.confidence) }}>{z.score}</span></div>
                <div className="text-xs text-white/50">{z.food} restaurants · {z.openNow} open (of {z.hoursKnown} with hours) · {z.distanceMi.toFixed(1)} mi{z.parkingKnown ? ' · parking mapped' : ''}</div>
                <div className="mt-1 truncate text-xs text-white/40">{z.restaurants.slice(0, 6).map((r) => r.name).filter(Boolean).join(', ')}</div>
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <>
          <input className={inputCls} placeholder="Search name, cuisine, brand" value={q} onChange={(e) => setQ(e.target.value)} />
          <Segmented value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'open', label: 'Open now' }, { value: 'fav', label: 'Favorites' }, { value: 'avoid', label: 'Avoided' }]} />
          <p className="text-[11px] text-white/40">{rows.length} restaurants in range · {withHours} have published hours in OpenStreetMap. Opportunity is a prediction; GigRadar cannot see whether a restaurant has orders right now.</p>
          <ul className="space-y-2">
            {shown.slice(0, limit).map((r) => (
              <li key={r.p.id} className="rounded-xl border border-white/10 bg-charcoal p-3">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-sm font-bold" style={{ background: `${scoreColor(r.opp, r.conf)}26`, color: scoreColor(r.opp, r.conf) }}>{r.opp}</div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{r.p.name ?? r.p.brand ?? 'Unnamed restaurant'}</div>
                    <div className="truncate text-xs text-white/50">{cat(r.p)} · {r.d.toFixed(1)} mi{r.p.addr_street ? ` · ${r.p.addr_housenumber ?? ''} ${r.p.addr_street}` : ''}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Badge tone={r.open ? 'good' : r.open === false ? 'bad' : 'neutral'}>{hoursLabel(r.p, now)}</Badge>
                      {r.st ? <Badge>{r.st.deliveries} deliveries · avg {money(r.st.avg_earnings)}{r.st.avg_wait != null ? ` · wait ${r.st.avg_wait} min` : ''}</Badge> : <Badge>no history</Badge>}
                    </div>
                    <div className="mt-1 text-[11px] text-white/35">{r.pop}</div>
                  </div>
                  <div className="flex flex-col gap-1">
                    <button aria-label="Favorite" onClick={() => setPref(r.p.id, r.p.name, r.pref === 'favorite' ? null : 'favorite')} className={`rounded-lg p-2 ${r.pref === 'favorite' ? 'bg-yellow-400 text-black' : 'bg-white/5 text-white/50'}`}><Star size={16} /></button>
                    <button aria-label="Avoid" onClick={() => setPref(r.p.id, r.p.name, r.pref === 'avoid' ? null : 'avoid')} className={`rounded-lg p-2 ${r.pref === 'avoid' ? 'bg-red-500 text-white' : 'bg-white/5 text-white/50'}`}><Ban size={16} /></button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {shown.length > limit && <button className="w-full rounded-xl bg-white/5 py-3 text-sm" onClick={() => setLimit(limit + 60)}>Show more ({shown.length - limit})</button>}
          {!shown.length && <p className="text-sm text-white/50">No restaurants match.</p>}
        </>
      )}
    </div>
  )
}
