import { Crosshair, MapPin } from 'lucide-react'
import { useState } from 'react'
import { api } from '../lib/api'
import { useApp } from '../lib/store'
import { Btn, inputCls } from './ui'

export default function LocationBar() {
  const { loc, gps, enableGps, disableGps, setManualLocation, placeLabel } = useApp()
  const [zip, setZip] = useState('')
  const [open, setOpen] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const go = async () => {
    setErr(null)
    try {
      const r = await api.get<{ lat: number; lon: number; label: string }>(`/api/geocode/zip/${encodeURIComponent(zip.trim())}`)
      disableGps()
      setManualLocation({ lat: r.lat, lon: r.lon, label: r.label, source: 'zip' })
      setOpen(false)
    } catch (e) { setErr(e instanceof Error ? e.message : 'Lookup failed') }
  }
  const label = loc?.source === 'zip' ? loc.label : placeLabel ?? loc?.label
  return (
    <div>
      <div className="flex items-center gap-2">
        <MapPin size={18} className="shrink-0 text-white/60" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{label ?? 'Locating…'}</div>
          <div className="text-[11px] text-white/45">
            {loc?.source === 'gps' ? `GPS${loc.accuracy ? ` ±${Math.round(loc.accuracy)} m` : ''}` : loc?.source === 'zip' ? 'ZIP code' : 'Home location (set in Settings)'}
            {gps.error && <span className="text-red-300"> · {gps.error}</span>}
          </div>
        </div>
        <button aria-label="Use GPS" onClick={gps.enabled ? disableGps : enableGps}
          className={`rounded-xl p-2.5 ${gps.enabled ? 'bg-blue-500 text-white' : 'bg-white/5 text-white/70'}`}><Crosshair size={18} /></button>
        <button onClick={() => setOpen(!open)} className="rounded-xl bg-white/5 px-3 py-2 text-sm text-white/80">ZIP</button>
      </div>
      {open && (
        <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); go() }}>
          <input className={inputCls} inputMode="numeric" placeholder="ZIP code, e.g. 92335" value={zip} onChange={(e) => setZip(e.target.value)} />
          <Btn type="submit">Go</Btn>
        </form>
      )}
      {err && <div className="mt-2 text-xs text-red-300">{err}</div>}
    </div>
  )
}
