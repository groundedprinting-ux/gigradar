import { useEffect, useState } from 'react'
import { Btn, Card, Field, inputCls, NumInput } from '../components/ui'
import { api, download, getToken, LOCAL, setToken, snapshot } from '../lib/api'
import { restoreBackup } from '../local/router'
import { FACTOR_LABEL } from '../lib/scoring'
import { useApp } from '../lib/store'
import type { FactorKey, LocalEvent, Settings, Weights } from '../lib/types'

const DEFAULT_WEIGHTS: Weights = { restaurant_density: 20, time_of_day: 25, open_restaurants: 15, population: 10, weather: 10, events: 5, history: 15 }

export default function SettingsPage() {
  const { settings, saveSettings, loc, reloadHistory, area } = useApp()
  const [draft, setDraft] = useState<Settings | null>(settings)
  const [msg, setMsg] = useState<string | null>(null)
  const [events, setEvents] = useState<{ events: LocalEvent[]; feeds: { id: number; url: string; label: string; last_fetch: string | null; last_error: string | null }[] }>({ events: [], feeds: [] })
  const [ev, setEv] = useState({ title: '', start_ts: '', end_ts: '', expected_size: 'medium' })
  const [feed, setFeed] = useState('')
  const [token, setTok] = useState(getToken())
  const [usage, setUsage] = useState<Record<string, number>>({})
  useEffect(() => setDraft(settings), [settings])
  const loadEvents = () => api.get<typeof events>('/api/events').then(setEvents).catch(() => undefined)
  useEffect(() => { loadEvents(); api.get<{ usage_today: Record<string, number> }>('/api/sources/status').then((r) => setUsage(r.usage_today)).catch(() => undefined) }, [])
  if (!draft) return <p className="text-white/50">Loading settings…</p>
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft({ ...draft, [k]: v })
  const save = async () => { try { await saveSettings(draft); setMsg('Saved.') } catch (e) { setMsg(e instanceof Error ? e.message : 'Save failed') } }
  const wSum = Object.values(draft.weights).reduce((a, b) => a + b, 0)

  return (
    <div className="space-y-4">
      <Card title="Vehicle & thresholds">
        <div className="grid grid-cols-2 gap-2">
          <Field label="Fuel price $/gal"><NumInput value={draft.fuel_price} onChange={(v) => set('fuel_price', Number(v))} /></Field>
          <Field label="Vehicle MPG"><NumInput value={draft.mpg} onChange={(v) => set('mpg', Number(v))} /></Field>
          <Field label="Maintenance $/mile" hint="tires, oil, depreciation you set aside"><NumInput value={draft.maintenance_per_mile} onChange={(v) => set('maintenance_per_mile', Number(v))} /></Field>
          <Field label="Max hours per day"><NumInput value={draft.max_hours_per_day} onChange={(v) => set('max_hours_per_day', Number(v))} /></Field>
          <Field label="Minimum $/hour"><NumInput value={draft.min_hourly} onChange={(v) => set('min_hourly', Number(v))} /></Field>
          <Field label="Minimum $/mile"><NumInput value={draft.min_per_mile} onChange={(v) => set('min_per_mile', Number(v))} /></Field>
          <Field label="Target $/hour" hint="baseline for estimates until you have 3+ shifts"><NumInput value={draft.target_hourly} onChange={(v) => set('target_hourly', Number(v))} /></Field>
        </div>
      </Card>

      <Card title="Home location">
        <div className="grid grid-cols-2 gap-2">
          <Field label="Latitude"><NumInput value={draft.home.lat} onChange={(v) => set('home', { ...draft.home, lat: Number(v) })} /></Field>
          <Field label="Longitude"><NumInput value={draft.home.lon} onChange={(v) => set('home', { ...draft.home, lon: Number(v) })} /></Field>
          <div className="col-span-2"><Field label="Label"><input className={inputCls} value={draft.home.label} onChange={(e) => set('home', { ...draft.home, label: e.target.value })} /></Field></div>
        </div>
        {loc && <Btn kind="ghost" className="mt-2" onClick={() => set('home', { lat: +loc.lat.toFixed(5), lon: +loc.lon.toFixed(5), label: loc.label ?? 'Home' })}>Use current location</Btn>}
      </Card>

      <Card title="Scoring weights" right={<span className={`text-xs ${wSum === 100 ? 'text-white/50' : 'text-yellow-300'}`}>total {wSum}%</span>}>
        {(Object.keys(DEFAULT_WEIGHTS) as FactorKey[]).map((k) => (
          <div key={k} className="mb-2">
            <div className="flex justify-between text-sm"><span>{FACTOR_LABEL[k]}</span><span className="tabular-nums text-white/60">{draft.weights[k]}%</span></div>
            <input type="range" min={0} max={50} value={draft.weights[k]} className="w-full accent-white"
              onChange={(e) => set('weights', { ...draft.weights, [k]: Number(e.target.value) })} />
          </div>
        ))}
        <p className="text-[11px] text-white/40">Weights are relative; factors without data are dropped and the rest re-weighted automatically.</p>
        <Btn kind="ghost" className="mt-2" onClick={() => set('weights', DEFAULT_WEIGHTS)}>Reset to defaults</Btn>
      </Card>

      <Card title="Map & routing">
        <Field label="Map tiles">
          <select className={inputCls} value={draft.tiles.provider} onChange={(e) => set('tiles', { ...draft.tiles, provider: e.target.value as 'osm' | 'carto' })}>
            <option value="osm">OpenStreetMap (free, darkened in-app)</option>
            <option value="carto">CARTO Dark Matter (free key required)</option>
          </select>
        </Field>
        {draft.tiles.provider === 'carto' && <div className="mt-2"><Field label="CARTO basemaps key" hint="Free at carto.com/basemaps/apikey"><input className={inputCls} value={draft.tiles.carto_key} onChange={(e) => set('tiles', { ...draft.tiles, carto_key: e.target.value })} /></Field></div>}
        <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.routing_enabled} onChange={(e) => set('routing_enabled', e.target.checked)} />
          Use OSRM demo server for road travel times (light use; otherwise straight-line estimates)</label>
      </Card>

      <div className="sticky bottom-20 z-10"><Btn className="w-full shadow-lg" onClick={save}>Save settings</Btn>{msg && <p className="mt-1 text-center text-xs text-blue-300">{msg}</p>}</div>

      <Card title="Local events">
        <p className="mb-2 text-[11px] text-white/40">Add events (games, concerts, festivals) — zones within ~2 mi get a boost while they run. Uses your current map location.</p>
        <div className="grid grid-cols-2 gap-2">
          <div className="col-span-2"><Field label="Title"><input className={inputCls} value={ev.title} onChange={(e) => setEv({ ...ev, title: e.target.value })} /></Field></div>
          <Field label="Starts"><input className={inputCls} type="datetime-local" value={ev.start_ts} onChange={(e) => setEv({ ...ev, start_ts: e.target.value })} /></Field>
          <Field label="Ends"><input className={inputCls} type="datetime-local" value={ev.end_ts} onChange={(e) => setEv({ ...ev, end_ts: e.target.value })} /></Field>
          <Field label="Size"><select className={inputCls} value={ev.expected_size} onChange={(e) => setEv({ ...ev, expected_size: e.target.value })}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option></select></Field>
          <div className="flex items-end"><Btn className="w-full" onClick={async () => {
            if (!ev.title || !ev.start_ts || !loc) return
            await api.post('/api/events', { ...ev, end_ts: ev.end_ts || null, lat: loc.lat, lon: loc.lon }); setEv({ title: '', start_ts: '', end_ts: '', expected_size: 'medium' }); loadEvents()
          }}>Add at my location</Btn></div>
        </div>
        <ul className="mt-2 text-sm">{events.events.map((e) => <li key={e.id} className="flex justify-between py-1"><span>{e.title} · {e.start_ts.replace('T', ' ')}</span><button className="text-xs text-red-300" onClick={async () => { await api.del(`/api/events/${e.id}`); loadEvents() }}>remove</button></li>)}</ul>
        {!LOCAL && <div className="mt-3"><Field label="Public calendar feed (.ics / webcal://)" hint="e.g. your city’s or a venue’s published iCalendar link">
          <div className="flex gap-2"><input className={inputCls} value={feed} onChange={(e) => setFeed(e.target.value)} placeholder="https://…/calendar.ics" />
            <Btn onClick={async () => { try { await api.post('/api/event-feeds', { url: feed }); setFeed(''); loadEvents() } catch (e) { setMsg(e instanceof Error ? e.message : 'Bad URL') } }}>Add</Btn></div></Field></div>}
        <ul className="mt-2 text-xs text-white/60">{events.feeds.map((f) => <li key={f.id} className="flex justify-between gap-2 py-1"><span className="truncate">{f.url}{f.last_error ? <span className="text-red-300"> · {f.last_error}</span> : f.last_fetch ? ` · fetched ${f.last_fetch}` : ''}</span><button className="text-red-300" onClick={async () => { await api.del(`/api/event-feeds/${f.id}`); loadEvents() }}>remove</button></li>)}</ul>
        {!!area?.events.unlocated.length && <p className="mt-1 text-[11px] text-white/40">{area.events.unlocated.length} feed events had no mappable location and are not used.</p>}
      </Card>

      <Card title="Privacy & your data">
        <div className="grid grid-cols-2 gap-2">
          {LOCAL ? <Btn kind="ghost" onClick={() => download('/api/export/all.json', `gigradar_backup_${new Date().toLocaleDateString('en-CA')}.json`)}>Back up everything</Btn>
            : <Btn kind="ghost" onClick={() => download('/api/export/all.zip', 'gigradar_export.zip')}>Export everything (.zip)</Btn>}
          <Btn kind="danger" onClick={async () => { if (confirm('Delete all shifts and deliveries? This cannot be undone.')) { await api.del('/api/data?scope=history'); reloadHistory(); setMsg('History deleted.') } }}>Delete history</Btn>
          <Btn kind="danger" className="col-span-2" onClick={async () => {
            if (confirm('Delete ALL data: history, favorites, events, settings and cached map data? This cannot be undone.')) { await api.del('/api/data?scope=all'); for (const k of ['area', 'history', 'settings', 'loc']) await snapshot.clear(k); location.reload() }
          }}>Delete everything</Btn>
        </div>
        {LOCAL && <label className="mt-2 block cursor-pointer rounded-xl bg-white/5 px-3 py-2.5 text-center text-sm font-semibold">Restore a backup file
          <input type="file" accept=".json,application/json" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; try { setMsg(await restoreBackup(await f.text())); reloadHistory() } catch (err) { setMsg(err instanceof Error ? err.message : 'Restore failed') } }} /></label>}
        <p className="mt-2 text-[11px] text-white/40">{LOCAL
          ? 'Your records live only on this phone, in this browser. Add GigRadar to your Home Screen (Share → Add to Home Screen) so iOS keeps the data, and back up now and then — deleting the app or clearing Safari data erases it.'
          : 'Data lives only in the SQLite file on your own computer (backend/data/gigradar.db).'} Public-data lookups send a location rounded to ~3.5 miles. No platform logins are ever requested.</p>
        {!LOCAL && <div className="mt-3"><Field label="Access token" hint="Only needed if you started the server with GIGRADAR_TOKEN (recommended when using a tunnel)">
          <div className="flex gap-2"><input className={inputCls} type="password" value={token} onChange={(e) => setTok(e.target.value)} /><Btn onClick={() => { setToken(token); location.reload() }}>Save</Btn></div></Field></div>}
      </Card>

      <Card title="Public data usage today">
        <ul className="text-sm text-white/70">{Object.entries(usage).map(([k, v]) => <li key={k} className="flex justify-between"><span>{k}</span><span className="tabular-nums">{v}</span></li>)}{!Object.keys(usage).length && <li className="text-white/40">No calls yet today.</li>}</ul>
        <p className="mt-2 text-[11px] text-white/40">Self-limited to stay well inside each provider’s free-use policy (Overpass ≤60/day, Nominatim ≤1/s, Open-Meteo &lt;10k/day non-commercial).</p>
      </Card>

      <Card title="Credits">
        <ul className="space-y-1 text-[11px] text-white/45">
          {(area?.attribution ?? ['© OpenStreetMap contributors']).filter(Boolean).map((a) => <li key={a}>{a}</li>)}
          <li>Geocoding: Nominatim / Zippopotam.us · Routing: OSRM demo server</li>
          <li>GigRadar is not affiliated with DoorDash or Uber Eats and does not access their systems.</li>
        </ul>
      </Card>
    </div>
  )
}
