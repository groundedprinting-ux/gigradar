import { RefreshCw } from 'lucide-react'
import { useApp } from '../lib/store'
import { ago, Badge, Card } from './ui'

const NAMES: Record<string, string> = {
  pois: 'Restaurants & places (OSM)', tracts: 'Population (Census)', weather: 'Weather', holidays: 'Holidays',
  events: 'Local events', closures: 'Road closures', traffic_speed: 'Live traffic speed',
}

export default function DataStatus() {
  const { area, areaOrigin, areaLoading, areaError, refreshArea, current, online, queued } = useApp()
  return (
    <Card title="Data freshness & confidence" right={
      <button onClick={() => refreshArea(true)} className="flex items-center gap-1 text-xs text-white/60" disabled={areaLoading}>
        <RefreshCw size={14} className={areaLoading ? 'animate-spin' : ''} /> Refresh
      </button>}>
      <div className="mb-2 flex flex-wrap gap-2 text-xs">
        {!online && <Badge tone="bad">Offline</Badge>}
        {areaOrigin === 'offline' && <Badge tone="warn">Showing saved snapshot</Badge>}
        {queued > 0 && <Badge tone="warn">{queued} entries waiting to sync</Badge>}
        {current && <Badge tone={current.confidence >= 70 ? 'good' : current.confidence >= 35 ? 'warn' : 'bad'}>Prediction confidence {current.confidence}%</Badge>}
        <Badge>All demand = predicted, not live platform data</Badge>
      </div>
      {areaError && <div className="mb-2 text-xs text-red-300">Last refresh failed: {areaError}</div>}
      <ul className="space-y-1.5 text-sm">
        {area && Object.entries(area.status).map(([k, s]) => (
          <li key={k} className="flex items-start justify-between gap-3">
            <span className="text-white/70">{NAMES[k] ?? k}</span>
            <span className="text-right text-xs">
              {s.ok ? <span className={s.stale ? 'text-yellow-300' : 'text-green-300'}>{s.stale ? 'stale · ' : ''}{ago(s.fetched_at)}</span>
                : <span className="text-white/40">unavailable</span>}
              {s.error && <div className="max-w-[14rem] truncate text-white/35" title={s.error}>{s.error}</div>}
            </span>
          </li>
        ))}
        {!area && <li className="text-white/50">{areaLoading ? 'Loading area data…' : 'No area data yet.'}</li>}
      </ul>
    </Card>
  )
}
