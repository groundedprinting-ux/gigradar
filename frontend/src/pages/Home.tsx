import { ChevronLeft, ChevronRight, Crosshair, Layers as LayersIcon, LocateFixed, Navigation, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import MapView, { DEFAULT_LAYERS, type Layers } from '../components/MapView'
import { directionsUrl } from '../components/ui'
import { bestUpcomingWindow, useWeek, useZoneAdvice } from '../lib/advice'
import { api } from '../lib/api'
import { peakWindow } from '../lib/relocation'
import { hourLabel } from '../lib/schedule'
import { scoreColor, scoreWord } from '../lib/scoring'
import { useApp } from '../lib/store'
import type { Zone } from '../lib/types'

const RADII = [3, 5, 10, 15, 25]

function CountUp({ value }: { value: number }) {
  const [v, setV] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    const a = from.current, t0 = performance.now()
    let raf = 0
    const tick = (t: number) => { const k = Math.min(1, (t - t0) / 700), e = 1 - (1 - k) ** 3; setV(Math.round(a + (value - a) * e)); if (k < 1) raf = requestAnimationFrame(tick); else from.current = value }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value])
  return <>{v}</>
}

const iconBtn = 'flex h-12 w-12 items-center justify-center rounded-full bg-black/70 text-white/85 backdrop-blur-md active:bg-white/15'

export default function Home({ go: _go }: { go: (tab: string) => void }) {
  const { current, area, areaLoading, areaError, refreshArea, now, baseRate, loc, gps, enableGps, disableGps, settings, saveSettings, placeLabel, historyModel, setManualLocation, lockCity } = useApp()
  const advice = useZoneAdvice()
  const week = useWeek()
  const win = bestUpcomingWindow(week, now, baseRate.rate)
  const peak = peakWindow(historyModel, now)

  // The strip walks through recommendations; index 0 is the app's pick.
  const options = advice.filter((a) => !a.isHere)
  const [idx, setIdx] = useState(0)
  useEffect(() => { if (idx >= options.length) setIdx(0) }, [options.length, idx])
  const sel = options[idx]
  const isMove = !!sel && idx === 0 && ['relocate', 'relocate_nearby'].includes(sel.reloc.action)

  const [focus, setFocus] = useState<Zone | null>(null)
  const [recenter, setRecenter] = useState(0)
  const [layers, setLayers] = useState<Layers>(DEFAULT_LAYERS)
  const [panel, setPanel] = useState<null | 'why' | 'layers' | 'place'>(null)
  const [zip, setZip] = useState('')
  const [zipErr, setZipErr] = useState<string | null>(null)

  const step = (d: number) => {
    if (!options.length) return
    const n = (idx + d + options.length) % options.length
    setIdx(n); setFocus(options[n].zone)
  }
  const goZip = async () => {
    setZipErr(null)
    try {
      const r = await api.get<{ lat: number; lon: number; label: string }>(`/api/geocode/zip/${encodeURIComponent(zip.trim())}`)
      disableGps(); setManualLocation({ lat: r.lat, lon: r.lon, label: r.label, source: 'zip' }); saveSettings({ home: { lat: r.lat, lon: r.lon, label: r.label } }).catch(() => undefined); setPanel(null)
    } catch (e) { setZipErr(e instanceof Error ? e.message : 'Lookup failed') }
  }

  const col = current ? scoreColor(current.score, current.confidence) : '#71717a'
  const place = (loc?.source === 'zip' ? loc.label : placeLabel ?? loc?.label)?.split(',')[0]
  const temp = area?.weather ? `${Math.round(area.weather.current.temp_f)}°` : ''
  const timeStr = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

  // One instruction, like a nav prompt.
  const poisDown = !areaLoading && area?.status.pois?.ok === false
  let headline = areaLoading ? 'Finding hotspots' : poisDown || areaError ? 'Map data didn’t load' : 'No restaurants in range'
  let sub = areaLoading ? 'Loading restaurants, weather and census data (up to ~1 min)' : poisDown || areaError ? 'Free map servers are busy · tap to retry' : 'Try a bigger radius'
  if (sel) {
    if (idx === 0 && !isMove) {
      headline = sel.reloc.action === 'wait' ? `Wait, then head to ${sel.zone.label.replace(/^Near /, '')}` : 'Stay here'
      sub = peak.inPeak ? `${peak.nextPeakLabel} · ~${peak.remainingMin} min left` : peak.nextPeakInMin != null ? `${peak.nextPeakLabel} in ${peak.nextPeakInMin} min` : 'Quiet period'
    } else {
      headline = `${idx === 0 ? 'Head to' : 'Option ·'} ${sel.zone.label.replace(/^Near /, '')}`
      sub = `${sel.miles.toFixed(1)} mi · ${Math.round(sel.minutes)} min · score ${sel.zone.score}`
    }
  }

  return (
    <div className="fixed inset-0 overflow-clip bg-black" style={{ bottom: 'calc(56px + env(safe-area-inset-bottom))' }}>
      <MapView layers={layers} height="100%" focus={focus} inset={190} recenter={recenter} />

      {/* Status line */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-[600] flex items-start justify-between px-5" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 12px)' }}>
        <button onClick={() => setPanel(panel === 'place' ? null : 'place')} className="pointer-events-auto text-left [text-shadow:0_1px_8px_rgba(0,0,0,.9)]">
          <div className="text-[15px] font-medium tabular-nums text-white">{timeStr}<span className="ml-2.5 text-white/55">{temp}</span></div>
          <div className="text-[13px] text-white/55">{place ?? 'Locating'}{gps.enabled ? ' · GPS' : lockCity ? ' · staying in city' : ''}</div>
        </button>
        <button aria-label={gps.enabled ? 'Stop GPS' : 'Use GPS'} onClick={gps.enabled ? disableGps : enableGps}
          className={`pointer-events-auto ${iconBtn} ${gps.enabled ? '!bg-white !text-black' : ''}`}><Crosshair size={20} strokeWidth={1.75} /></button>
      </div>

      {/* Right rail */}
      <div className="absolute right-4 z-[600] flex flex-col gap-2.5" style={{ bottom: 200 }}>
        <button aria-label="Map layers" onClick={() => setPanel(panel === 'layers' ? null : 'layers')} className={iconBtn}><LayersIcon size={20} strokeWidth={1.75} /></button>
        <button aria-label="Center on me" onClick={() => setRecenter((n) => n + 1)} className={iconBtn}><LocateFixed size={20} strokeWidth={1.75} /></button>
      </div>

      {/* Readout + instruction */}
      <div className="absolute inset-x-0 bottom-0 z-[650] bg-gradient-to-t from-black via-black/85 to-transparent px-5 pb-4 pt-14">
        <button onClick={() => setPanel(panel === 'why' ? null : 'why')} className="mb-3 block text-left" aria-label="Why this demand score">
          <div className="flex items-end gap-3">
            <span className="text-[76px] font-extralight leading-[.8] tracking-[-0.05em] tabular-nums text-white">{current ? <CountUp value={current.score} /> : '--'}</span>
            <span className="pb-1">
              <span className="block text-[15px] font-medium" style={{ color: col }}>{current ? scoreWord(current.score, current.confidence) : '—'}</span>
              <span className="block text-[12px] text-white/45">predicted demand{win ? ` · best ${hourLabel(win.start)}–${hourLabel(win.end)}` : ''}</span>
            </span>
          </div>
          <div className="mt-2.5 h-[3px] w-40 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full transition-all duration-700" style={{ width: `${current?.score ?? 0}%`, background: col }} /></div>
        </button>

        <div className="flex items-center gap-2 rounded-2xl bg-[#141416]/95 p-2 pl-1.5 backdrop-blur-md">
          <button aria-label="Previous option" onClick={() => step(-1)} className="flex h-11 w-8 items-center justify-center text-white/40 active:text-white"><ChevronLeft size={20} /></button>
          <button onClick={() => (sel ? setFocus(sel.zone) : refreshArea(true))} className="min-w-0 flex-1 text-left">
            <div className="truncate text-[17px] font-medium text-white">{headline}</div>
            <div className="truncate text-[13px] text-white/50">{sub}</div>
          </button>
          <button aria-label="Next option" onClick={() => step(1)} className="flex h-11 w-8 items-center justify-center text-white/40 active:text-white"><ChevronRight size={20} /></button>
          {sel && (
            <a aria-label={`Navigate to ${sel.zone.label}`} href={directionsUrl(sel.zone.lat, sel.zone.lon)} target="_blank" rel="noopener"
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${isMove ? 'bg-white text-black' : 'bg-white/10 text-white'}`}><Navigation size={19} strokeWidth={2} /></a>
          )}
        </div>
      </div>

      {/* Overlays */}
      {panel && (
        <div className="absolute inset-0 z-[800] flex items-end bg-black/60 backdrop-blur-sm" onClick={() => setPanel(null)}>
          <div className="rise w-full rounded-t-3xl bg-[#111113] px-5 pb-6 pt-5" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <div className="text-[17px] font-medium">{panel === 'why' ? 'Why this score' : panel === 'layers' ? 'Map' : 'Location'}</div>
              <button aria-label="Close" onClick={() => setPanel(null)} className="flex h-10 w-10 items-center justify-center rounded-full bg-white/8 text-white/70"><X size={18} /></button>
            </div>

            {panel === 'why' && current && (
              <div className="space-y-3">
                {current.factors.map((f) => (
                  <div key={f.key}>
                    <div className="flex justify-between text-[13px]"><span className="text-white/75">{f.label} <span className={`ml-1 text-[11px] ${f.source.startsWith('Real') || f.source.startsWith('Your') ? 'text-white/45' : 'text-amber-300/70'}`}>{f.source}</span></span><span className="tabular-nums text-white/90">{f.score == null ? 'no data' : Math.round(f.score)}</span></div>
                    <div className="mt-1 h-[3px] rounded-full bg-white/8"><div className="h-full rounded-full bg-white/70" style={{ width: `${f.score ?? 0}%`, opacity: f.score == null ? 0 : 1 }} /></div>
                    {f.note && <div className="mt-0.5 text-[11px] text-white/35">{f.note}</div>}
                  </div>
                ))}
                <div className="pt-1 text-[12px] text-white/40">{current.confidence}% confidence · a prediction from public data and your history, not live DoorDash/Uber Eats demand.</div>
              </div>
            )}

            {panel === 'layers' && (
              <div className="space-y-4">
                <div className="flex justify-between gap-1">{RADII.map((r) => (
                  <button key={r} onClick={() => saveSettings({ radius_mi: r })} className={`h-11 flex-1 rounded-xl text-[15px] ${r === (settings?.radius_mi ?? 10) ? 'bg-white font-medium text-black' : 'bg-white/6 text-white/60'}`}>{r} mi</button>))}</div>
                {([['heat', 'Demand glow'], ['zones', 'Hotspots'], ['restaurants', 'Restaurants'], ['openOnly', 'Open restaurants only'], ['shopping', 'Shopping centers'], ['closures', 'Road closures'], ['places', 'Schools, hospitals, warehouses']] as [keyof Layers, string][]).map(([k, l]) => (
                  <button key={k} onClick={() => setLayers((x) => ({ ...x, [k]: !x[k] }))} className="flex w-full items-center justify-between py-1 text-[15px]">
                    <span className="text-white/80">{l}</span>
                    <span className={`relative h-7 w-12 rounded-full transition ${layers[k] ? 'bg-white' : 'bg-white/15'}`}><span className={`absolute top-1 h-5 w-5 rounded-full transition-all ${layers[k] ? 'left-6 bg-black' : 'left-1 bg-white/70'}`} /></span>
                  </button>))}
              </div>
            )}

            {panel === 'place' && (
              <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); goZip() }}>
                <button type="button" onClick={() => { (gps.enabled ? disableGps : enableGps)(); setPanel(null) }} className="h-12 w-full rounded-xl bg-white/8 text-[15px] text-white">{gps.enabled ? 'Stop using GPS' : 'Use my GPS location'}</button>
                <div className="flex gap-2">
                  <input className="h-12 min-w-0 flex-1 rounded-xl bg-white/8 px-4 text-base text-white outline-none placeholder:text-white/30 focus:bg-white/12" inputMode="numeric" placeholder="ZIP code" value={zip} onChange={(e) => setZip(e.target.value)} />
                  <button type="submit" className="h-12 rounded-xl bg-white px-5 text-[15px] font-medium text-black">Go</button>
                </div>
                {loc?.source === 'zip' && (
                  <button type="button" onClick={() => saveSettings({ city_lock: !(settings?.city_lock !== false) })} className="flex w-full items-center justify-between py-1 text-[15px]">
                    <span className="text-white/80">Keep suggestions in {(loc.label ?? '').split(',')[0]}</span>
                    <span className={`relative h-7 w-12 rounded-full transition ${settings?.city_lock !== false ? 'bg-white' : 'bg-white/15'}`}><span className={`absolute top-1 h-5 w-5 rounded-full transition-all ${settings?.city_lock !== false ? 'left-6 bg-black' : 'left-1 bg-white/70'}`} /></span>
                  </button>
                )}
                {zipErr && <div className="text-[13px] text-red-300">{zipErr}</div>}
                {gps.error && <div className="text-[13px] text-red-300">{gps.error}</div>}
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
