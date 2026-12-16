import { useState } from 'react'
import MapView, { DEFAULT_LAYERS, type Layers } from '../components/MapView'
import { ScorePill, Segmented } from '../components/ui'
import { useZoneAdvice } from '../lib/advice'
import { useApp } from '../lib/store'
import type { Zone } from '../lib/types'

const RADII = [3, 5, 10, 15, 25]

export default function MapPage() {
  const { settings, saveSettings, areaLoading } = useApp()
  const [layers, setLayers] = useState<Layers>(DEFAULT_LAYERS)
  const [focus, setFocus] = useState<Zone | null>(null)
  const advice = useZoneAdvice()
  const toggle = (k: keyof Layers) => setLayers((l) => ({ ...l, [k]: !l[k] }))
  const LBL: Record<keyof Layers, string> = { heat: 'Heatmap', zones: 'Hotspots', restaurants: 'Restaurants', openOnly: 'Open only', shopping: 'Shopping centers', closures: 'Closures', places: 'Schools/hospitals/warehouses/offices' }
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-xs text-white/50">Radius</span>
        <div className="flex-1"><Segmented value={settings?.radius_mi ?? 10} options={RADII.map((r) => ({ value: r, label: `${r} mi` }))} onChange={(r) => saveSettings({ radius_mi: r })} /></div>
      </div>
      <div className="relative">
        <MapView layers={layers} height="calc(100dvh - 330px)" focus={focus} />
        {areaLoading && <div className="absolute left-3 top-3 z-[500] rounded-lg bg-black/80 px-2 py-1 text-xs">Updating…</div>}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {(Object.keys(LBL) as (keyof Layers)[]).map((k) => (
          <button key={k} onClick={() => toggle(k)} className={`rounded-full px-3 py-1 text-xs ${layers[k] ? 'bg-white text-black' : 'bg-white/5 text-white/60'}`}>{LBL[k]}</button>
        ))}
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {advice.map((a) => (
          <button key={a.zone.id} onClick={() => setFocus(a.zone)} className="min-w-[11rem] rounded-xl border border-white/10 bg-charcoal p-2.5 text-left">
            <div className="truncate text-sm font-semibold">#{a.zone.rank} {a.zone.label}</div>
            <div className="mb-1 text-[11px] text-white/45">{a.miles.toFixed(1)} mi · {Math.round(a.minutes)} min</div>
            <ScorePill score={a.zone.score} confidence={a.zone.confidence} />
          </button>
        ))}
      </div>
      <p className="text-[11px] text-white/35">Colors show predicted demand from public data and your history — never live DoorDash/Uber Eats demand. Tap a cell to see why.</p>
    </div>
  )
}
