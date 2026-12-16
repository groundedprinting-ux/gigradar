import { ChevronUp, Crosshair, Layers as LayersIcon, LocateFixed, Navigation, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import Calculator from '../components/Calculator'
import DataStatus from '../components/DataStatus'
import HourlyBars from '../components/HourlyBars'
import MapView, { DEFAULT_LAYERS, type Layers } from '../components/MapView'
import { Badge, Btn, Card, directionsUrl, Estimate, inputCls, ScorePill, Stat } from '../components/ui'
import { bestMove, bestUpcomingWindow, useWeek, useZoneAdvice } from '../lib/advice'
import { api } from '../lib/api'
import { money } from '../lib/geo'
import { hourLabel } from '../lib/schedule'
import { scoreColor, scoreWord } from '../lib/scoring'
import { useApp } from '../lib/store'
import type { Stats, Zone } from '../lib/types'

function CountUp({ value }: { value: number }) {
  const [v, setV] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    const a = from.current, t0 = performance.now(), dur = 700
    let raf = 0
    const tick = (t: number) => { const k = Math.min(1, (t - t0) / dur), e = 1 - (1 - k) ** 3; setV(Math.round(a + (value - a) * e)); if (k < 1) raf = requestAnimationFrame(tick); else from.current = value }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value])
  return <>{v}</>
}

const NAV_H = 64
const PEEK = 268
const RADII = [3, 5, 10, 15, 25]

export default function Home({ go }: { go: (tab: string) => void }) {
  const app = useApp()
  const { current, area, areaLoading, now, baseRate, history, loc, gps, enableGps, disableGps, settings, saveSettings, placeLabel, refreshArea } = app
  const advice = useZoneAdvice()
  const week = useWeek()
  const win = bestUpcomingWindow(week, now, baseRate.rate)
  const move = bestMove(advice)
  const best = move.advice
  const [stats, setStats] = useState<Stats | null>(null)
  useEffect(() => { api.get<Stats>('/api/stats').then(setStats).catch(() => undefined) }, [history])

  // ------------------------------------------------ bottom sheet
  const [open, setOpen] = useState(false)
  const [drag, setDrag] = useState<number | null>(null)
  const start = useRef<{ y: number; t: number } | null>(null)
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const sheetH = Math.round(vh * 0.86)
  const closedY = sheetH - PEEK
  const baseY = open ? 0 : closedY
  const y = drag == null ? baseY : Math.min(closedY, Math.max(0, baseY + drag))
  const onDown = (e: PointerEvent) => { start.current = { y: e.clientY, t: Date.now() }; (e.target as Element).setPointerCapture?.(e.pointerId) }
  const onMove = (e: PointerEvent) => { if (start.current) setDrag(e.clientY - start.current.y) }
  const onUp = (e: PointerEvent) => {
    if (!start.current) return
    const dy = e.clientY - start.current.y, v = dy / Math.max(1, Date.now() - start.current.t)
    if (Math.abs(dy) < 6) setOpen((o) => !o)
    else if (v < -0.35 || dy < -80) setOpen(true)
    else if (v > 0.35 || dy > 80) setOpen(false)
    start.current = null; setDrag(null)
  }

  // ------------------------------------------------ map overlay controls
  const [layers, setLayers] = useState<Layers>(DEFAULT_LAYERS)
  const [showLayers, setShowLayers] = useState(false)
  const [focus, setFocus] = useState<Zone | null>(null)
  const [recenter, setRecenter] = useState(0)
  const [zipOpen, setZipOpen] = useState(false)
  const [zip, setZip] = useState('')
  const [zipErr, setZipErr] = useState<string | null>(null)
  const goZip = async () => {
    setZipErr(null)
    try {
      const r = await api.get<{ lat: number; lon: number; label: string }>(`/api/geocode/zip/${encodeURIComponent(zip.trim())}`)
      disableGps(); app.setManualLocation({ lat: r.lat, lon: r.lon, label: r.label, source: 'zip' }); setZipOpen(false)
    } catch (e) { setZipErr(e instanceof Error ? e.message : 'Lookup failed') }
  }
  const place = loc?.source === 'zip' ? loc.label : placeLabel ?? loc?.label
  const radius = settings?.radius_mi ?? 10
  const LBL: Record<keyof Layers, string> = { heat: 'Heatmap', zones: 'Hotspots', restaurants: 'Restaurants', openOnly: 'Open only', shopping: 'Shopping', closures: 'Closures', places: 'Schools · hospitals · warehouses' }
  const col = current ? scoreColor(current.score, current.confidence) : '#6b7280'

  return (
    <div className="fixed inset-0 overflow-hidden" style={{ bottom: `calc(${NAV_H}px + env(safe-area-inset-bottom))` }}>
      <MapView layers={layers} height="100%" focus={focus} inset={open ? sheetH : PEEK - 8} recenter={recenter} />

      {/* Top controls */}
      <div className={`pointer-events-none absolute inset-x-0 top-0 z-[600] px-3 transition-opacity duration-200 ${open ? 'opacity-0 [&_*]:!pointer-events-none' : ''}`} style={{ paddingTop: 'calc(env(safe-area-inset-top) + 10px)' }}>
        <div className="pointer-events-auto flex items-center gap-2">
          <button onClick={() => setZipOpen(!zipOpen)} className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-full glass px-4 text-left shadow-lg">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: col, boxShadow: `0 0 0 4px ${col}33` }} />
            <span className="min-w-0">
              <span className="block truncate text-[15px] font-bold leading-tight">{place ?? 'Locating…'}</span>
              <span className="block truncate text-[11px] text-white/50">{gps.enabled ? 'Live GPS' : loc?.source === 'zip' ? 'ZIP code · tap to change' : 'Home · tap to set ZIP'}</span>
            </span>
          </button>
          <button aria-label={gps.enabled ? 'Stop GPS' : 'Use GPS'} onClick={gps.enabled ? disableGps : enableGps}
            className={`flex h-12 w-12 items-center justify-center rounded-full shadow-lg backdrop-blur-md ${gps.enabled ? 'bg-blue-500 text-white' : 'glass text-white'}`}><Crosshair size={20} /></button>
          <button aria-label="Map layers" onClick={() => setShowLayers(!showLayers)} className="flex h-12 w-12 items-center justify-center rounded-full glass text-white shadow-lg"><LayersIcon size={20} /></button>
        </div>
        {gps.error && <div className="pointer-events-auto mt-2 rounded-2xl bg-red-500/90 px-3 py-2 text-xs font-semibold">{gps.error}</div>}
        {zipOpen && (
          <form className="pointer-events-auto mt-2 flex gap-2 rounded-3xl glass p-2 shadow-lg" onSubmit={(e) => { e.preventDefault(); goZip() }}>
            <input autoFocus className={inputCls} inputMode="numeric" placeholder="ZIP code, e.g. 92335" value={zip} onChange={(e) => setZip(e.target.value)} />
            <Btn type="submit">Go</Btn>
          </form>
        )}
        {zipErr && <div className="pointer-events-auto mt-2 text-xs text-red-300">{zipErr}</div>}
        {showLayers && (
          <div className="pointer-events-auto mt-2 rounded-3xl glass p-3 shadow-lg">
            <div className="mb-2 text-xs font-semibold text-white/50">Radius</div>
            <div className="mb-3 flex gap-1.5">{RADII.map((r) => <button key={r} onClick={() => saveSettings({ radius_mi: r })} className={`min-h-9 flex-1 rounded-full text-sm font-bold ${r === radius ? 'bg-white text-black' : 'bg-raised text-white/70'}`}>{r} mi</button>)}</div>
            <div className="flex flex-wrap gap-1.5">{(Object.keys(LBL) as (keyof Layers)[]).map((k) => (
              <button key={k} onClick={() => setLayers((l) => ({ ...l, [k]: !l[k] }))} className={`min-h-9 rounded-full px-3 text-xs font-semibold ${layers[k] ? 'bg-white text-black' : 'bg-raised text-white/60'}`}>{LBL[k]}</button>))}</div>
          </div>
        )}
      </div>

      {/* Recenter */}
      <button aria-label="Center on me" onClick={() => setRecenter((n) => n + 1)}
        className="absolute right-3 z-[600] flex h-11 w-11 items-center justify-center rounded-full glass shadow-lg transition-[bottom] duration-300"
        style={{ bottom: (open ? sheetH : PEEK) + 12, opacity: open ? 0 : 1 }}><LocateFixed size={19} /></button>

      {/* Bottom sheet */}
      <div className={`sheet absolute inset-x-0 bottom-0 z-[700] flex flex-col rounded-t-[30px] bg-[#0b0b0d]/95 backdrop-blur-xl border-t border-white/[.06] shadow-[0_-16px_50px_rgba(0,0,0,.65)] ${drag != null ? 'dragging' : ''}`}
        style={{ height: sheetH, transform: `translateY(${y}px)` }}>
        <div className="shrink-0 cursor-grab touch-none px-4 pt-2.5" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/25" />
          {/* Peek: the one thing a driver needs at a glance */}
          {current ? (
            <div className="flex items-end justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white/50">Demand here now · predicted</div>
                <div className="flex items-baseline gap-2">
                  <span className="text-[48px] font-black leading-none tracking-[-0.04em] tabular-nums" style={{ color: col, textShadow: `0 0 28px ${col}66` }}><CountUp value={current.score} /></span>
                  <span className="truncate text-xl font-extrabold">{scoreWord(current.score, current.confidence)}</span>
                </div>
              </div>
              <div className="shrink-0 text-right text-[11px] leading-snug text-white/45">
                <div>{current.confidence}% confidence</div>
                <div>{current.openNow}/{current.hoursKnown} open · {area?.weather ? `${Math.round(area.weather.current.temp_f)}°` : ''}</div>
              </div>
            </div>
          ) : (
            areaLoading ? (
              <div className="space-y-2 py-1">
                <div className="shimmer h-3 w-40" /><div className="shimmer h-11 w-52" />
                <div className="flex items-center gap-2 pt-1 text-xs text-white/45"><RefreshCw size={13} className="animate-spin" />Scanning restaurants, weather &amp; census near you… first load can take up to a minute.</div>
              </div>
            ) : <div className="py-2 text-sm text-white/60">No restaurants in range. Try a bigger radius.</div>
          )}
        </div>

        <div className={`no-scrollbar min-h-0 flex-1 space-y-3 px-4 pb-6 pt-3 ${open ? 'overflow-y-auto' : 'overflow-hidden'}`}>
          {best && (
            <div className="rise rounded-3xl bg-gradient-to-br from-[#17171b] to-[#101013] p-4 ring-1 ring-white/[.06]">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white/50">Best move</div>
                  <div className="text-[17px] font-extrabold leading-snug">{move.title}</div>
                  <div className="mt-0.5 truncate text-xs text-white/50">{move.title.startsWith('Stay') ? 'Next best: ' : ''}{best.zone.label} · {best.miles.toFixed(1)} mi · {Math.round(best.minutes)} min</div>
                </div>
                <ScorePill score={best.zone.score} confidence={best.zone.confidence} />
              </div>
              <div className="mt-3 flex gap-2">
                {move.title.startsWith('Stay')
                  ? <a href={directionsUrl(best.zone.lat, best.zone.lon)} target="_blank" rel="noopener" className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-2xl bg-raised text-[15px] font-bold"><Navigation size={16} /> Route to next best</a>
                  : <a href={directionsUrl(best.zone.lat, best.zone.lon)} target="_blank" rel="noopener" className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-2xl bg-accent text-[15px] font-bold text-black"><Navigation size={17} /> Navigate</a>}
                <Btn kind="ghost" onClick={() => { setFocus(best.zone); setOpen(false) }}>Show</Btn>
                <Btn kind="ghost" onClick={() => setOpen(!open)} className="px-3"><ChevronUp size={18} className={`transition ${open ? 'rotate-180' : ''}`} /></Btn>
              </div>
              {open && <ul className="mt-3 space-y-0.5 text-xs text-white/55">{best.reloc.detail.map((d) => <li key={d}>{d}</li>)}</ul>}
            </div>
          )}

          {current && open && (
            <Card title="Why this score">
              <ul className="space-y-1 text-sm text-white/75">{current.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
            </Card>
          )}

          <div className="grid grid-cols-2 gap-3">
            <button onClick={() => go('schedule')} className="rounded-3xl bg-charcoal p-4 text-left">
              <div className="flex items-center justify-between"><span className="text-xs font-semibold text-white/50">Best window</span><Estimate /></div>
              <div className="mt-1 text-[22px] font-black tracking-tight">{win ? `${hourLabel(win.start)}–${hourLabel(win.end)}` : '—'}</div>
              <div className="text-xs text-white/45">{win ? `${win.day === 0 ? 'Today' : 'Tomorrow'} · est. ${money(win.estEarnings, 0)}` : 'Building forecast'}</div>
            </button>
            <button onClick={() => go('earnings')} className="rounded-3xl bg-charcoal p-4 text-left">
              <div className="text-xs font-semibold text-white/50">This week</div>
              <div className="mt-1 text-[22px] font-black tracking-tight">{stats ? money(stats.this_week.gross, 0) : '—'}</div>
              <div className="text-xs text-white/45">{stats?.this_week.net_hourly ? `${money(stats.this_week.net_hourly)}/hr net` : 'Tap to log a shift'}</div>
            </button>
          </div>

          <Card title="Hotspots" right={<Badge>predicted</Badge>}>
            <ol className="-mx-1">
              {advice.slice(0, 5).map((a) => (
                <li key={a.zone.id} className="rise flex items-center gap-3 rounded-2xl px-1 py-2.5" style={{ animationDelay: `${a.zone.rank * 40}ms` }}>
                  <button onClick={() => { setFocus(a.zone); setOpen(false) }} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-black" style={{ background: `${scoreColor(a.zone.score, a.zone.confidence)}22`, color: scoreColor(a.zone.score, a.zone.confidence) }}>{a.zone.score}</span>
                    <span className="min-w-0">
                      <span className="block truncate text-[15px] font-bold">{a.zone.label}</span>
                      <span className="block truncate text-xs text-white/45">{a.isHere ? 'You’re here · ' : ''}{a.miles.toFixed(1)} mi · {Math.round(a.minutes)} min · {a.zone.food} restaurants{a.zone.closuresNear.length ? ' · ⚠ closure' : ''}</span>
                    </span>
                  </button>
                  <a aria-label={`Navigate to ${a.zone.label}`} href={directionsUrl(a.zone.lat, a.zone.lon)} target="_blank" rel="noopener" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-raised"><Navigation size={16} /></a>
                </li>
              ))}
              {!advice.length && <li className="px-1 py-2 text-sm text-white/50">{areaLoading ? 'Finding hotspots…' : 'No hotspots yet.'}</li>}
            </ol>
          </Card>

          <Card title="Today, hour by hour" right={<Badge>predicted</Badge>}>
            {week[0] ? <HourlyBars hours={week[0]} now={now} /> : <p className="text-sm text-white/50">…</p>}
          </Card>

          {stats && (
            <div className="grid grid-cols-3 gap-2">
              <Stat label="Today" value={money(stats.today.gross, 0)} />
              <Stat label="Week" value={money(stats.this_week.gross, 0)} />
              <Stat label="Month" value={money(stats.this_month.gross, 0)} />
            </div>
          )}

          <Card title="Quick order check"><Calculator compact /></Card>
          <DataStatus />
          <button onClick={() => refreshArea(true)} className="w-full py-2 text-center text-xs text-white/40">Refresh data</button>
        </div>
      </div>
    </div>
  )
}
