import { Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import ScreenshotImport from '../components/ScreenshotImport'
import { Badge, Btn, Card, Field, inputCls, NumInput, Segmented, Stat } from '../components/ui'
import { api, download, postOrQueue } from '../lib/api'
import { distMi, money } from '../lib/geo'
import { hourLabel } from '../lib/schedule'
import { useApp } from '../lib/store'
import type { Delivery, Shift, Stats, Summary } from '../lib/types'

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const today = () => new Date().toLocaleDateString('en-CA')
const nowLocal = () => { const d = new Date(); d.setSeconds(0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16) }
const num = (v: number | '') => (v === '' ? null : v)

function SummaryGrid({ s }: { s: Summary }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Stat label="Gross (pay + tips)" value={money(s.gross)} sub={`tips ${money(s.tips)}`} />
      <Stat label="Net after costs" value={money(s.net)} sub={`fuel ${money(s.fuel)}${s.fuel_estimated ? '*' : ''} · wear ${money(s.maintenance)}`} tone={s.net > 0 ? 'good' : undefined} />
      <Stat label="Gross / hour" value={money(s.gross_hourly)} sub={`${s.online_hours} h online`} />
      <Stat label="Net / hour" value={money(s.net_hourly)} sub={s.active_hourly ? `${money(s.active_hourly)}/active hr` : 'active time not logged'} />
      <Stat label="$ / mile" value={money(s.per_mile)} sub={`${s.miles} mi`} />
      <Stat label="DoorDash" value={money(s.by_platform.doordash ?? 0)} />
      <Stat label="Uber Eats" value={money(s.by_platform.ubereats ?? 0)} />
      <Stat label="Days worked" value={s.days} />
    </div>
  )
}

export default function Earnings() {
  const { history, reloadHistory, area, loc, settings, historyModel } = useApp()
  const [stats, setStats] = useState<Stats | null>(null)
  const [period, setPeriod] = useState<'today' | 'this_week' | 'this_month' | 'all_time'>('this_week')
  const [form, setForm] = useState<'shift' | 'delivery'>('shift')
  const [msg, setMsg] = useState<string | null>(null)
  const [list, setList] = useState<{ shifts: Shift[]; deliveries: Delivery[] }>({ shifts: [], deliveries: [] })
  const refresh = async () => {
    try {
      setStats(await api.get<Stats>('/api/stats'))
      setList({ shifts: await api.get('/api/shifts?limit=30'), deliveries: await api.get('/api/deliveries?limit=30') })
    } catch { /* offline */ }
  }
  useEffect(() => { refresh() }, [history])

  // ------------------------------------------------ shift form
  const [sh, setSh] = useState({ date: today(), platform: 'doordash', start_time: '17:00', end_time: '21:00' })
  const [shN, setShN] = useState<Record<string, number | ''>>({ active_minutes: '', miles: '', fuel_cost: '', earnings: '', tips: '' })
  const submitShift = async () => {
    // online_minutes is omitted on purpose: the server derives it from start/end (handles overnight shifts).
    const body: Omit<Shift, 'online_minutes'> = { ...sh, miles: Number(shN.miles || 0), earnings: Number(shN.earnings || 0), tips: Number(shN.tips || 0),
      active_minutes: num(shN.active_minutes), fuel_cost: num(shN.fuel_cost),
      start_lat: loc?.lat ?? null, start_lon: loc?.lon ?? null,
      weather_code: sh.date === today() ? area?.weather?.current.code ?? null : null }
    try {
      const r = await postOrQueue('/api/shifts', body)
      setMsg(r.queued ? 'Saved offline — will sync when connected.' : 'Shift saved.')
      setShN({ active_minutes: '', miles: '', fuel_cost: '', earnings: '', tips: '' })
      reloadHistory()
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Error') }
  }

  // ------------------------------------------------ delivery form
  const nearby = useMemo(() => (area && loc ? area.pois.filter((p) => p.kind === 'food' && p.name).map((p) => ({ p, d: distMi(loc.lat, loc.lon, p.lat, p.lon) })).sort((a, b) => a.d - b.d).slice(0, 300) : []), [area, loc])
  const [dv, setDv] = useState({ ts: nowLocal(), platform: 'doordash', restaurant_name: '' })
  const [dvN, setDvN] = useState<Record<string, number | ''>>({ payout: '', tip: '', miles: '', duration_minutes: '', wait_minutes: '' })
  const submitDelivery = async () => {
    const match = nearby.find((x) => x.p.name?.toLowerCase() === dv.restaurant_name.trim().toLowerCase())
    const body: Delivery = { ...dv, payout: Number(dvN.payout || 0), tip: Number(dvN.tip || 0), miles: num(dvN.miles), duration_minutes: num(dvN.duration_minutes),
      wait_minutes: num(dvN.wait_minutes), osm_id: match?.p.id ?? null,
      pickup_lat: match?.p.lat ?? loc?.lat ?? null, pickup_lon: match?.p.lon ?? loc?.lon ?? null,
      weather_code: dv.ts.slice(0, 10) === today() ? area?.weather?.current.code ?? null : null }
    try {
      const r = await postOrQueue('/api/deliveries', body)
      setMsg(r.queued ? 'Saved offline — will sync when connected.' : `Delivery saved${match ? ` (linked to ${match.p.name})` : ''}.`)
      setDvN({ payout: '', tip: '', miles: '', duration_minutes: '', wait_minutes: '' }); setDv({ ...dv, ts: nowLocal(), restaurant_name: '' })
      reloadHistory()
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Error') }
  }

  const doImport = async (table: 'shifts' | 'deliveries', f: File | undefined) => {
    if (!f) return
    const fd = new FormData(); fd.append('file', f)
    try {
      const r = await api.post<{ imported: number; error_count: number; errors: { line: number; error: string }[] }>(`/api/import/${table}`, fd)
      setMsg(`Imported ${r.imported} ${table}. ${r.error_count ? `${r.error_count} rows skipped (e.g. line ${r.errors[0].line}: ${r.errors[0].error})` : ''}`)
      reloadHistory()
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Import failed') }
  }

  const bestHours = useMemo(() => {
    const out: { d: number; h: number; rate: number; hours: number }[] = []
    for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) if (historyModel.hours[d][h] >= 1) out.push({ d, h, rate: historyModel.rate[d][h], hours: historyModel.hours[d][h] })
    return out.sort((a, b) => b.rate - a.rate).slice(0, 6)
  }, [historyModel])

  const s = stats?.[period]
  return (
    <div className="space-y-4">
      <ScreenshotImport />
      <Card title="Summary" right={<Badge tone="good">your recorded data</Badge>}>
        <div className="mb-3"><Segmented value={period} onChange={setPeriod} options={[{ value: 'today', label: 'Today' }, { value: 'this_week', label: 'Week' }, { value: 'this_month', label: 'Month' }, { value: 'all_time', label: 'All' }]} /></div>
        {s ? <SummaryGrid s={s} /> : <p className="text-sm text-white/50">Server unreachable.</p>}
        {s?.fuel_estimated && <p className="mt-2 text-[11px] text-white/40">* Fuel estimated from miles ÷ {settings?.mpg} mpg × ${settings?.fuel_price}/gal where you didn’t enter a fuel cost.</p>}
      </Card>

      <Card title="Log">
        <Segmented value={form} onChange={setForm} options={[{ value: 'shift', label: 'Shift' }, { value: 'delivery', label: 'Single delivery' }]} />
        {form === 'shift' ? (
          <form className="mt-3 grid grid-cols-2 gap-2" onSubmit={(e) => { e.preventDefault(); submitShift() }}>
            <Field label="Date"><input className={inputCls} type="date" value={sh.date} onChange={(e) => setSh({ ...sh, date: e.target.value })} /></Field>
            <Field label="Platform"><select className={inputCls} value={sh.platform} onChange={(e) => setSh({ ...sh, platform: e.target.value })}><option value="doordash">DoorDash</option><option value="ubereats">Uber Eats</option><option value="both">Both (multi-app)</option></select></Field>
            <Field label="Start"><input className={inputCls} type="time" value={sh.start_time} onChange={(e) => setSh({ ...sh, start_time: e.target.value })} /></Field>
            <Field label="End"><input className={inputCls} type="time" value={sh.end_time} onChange={(e) => setSh({ ...sh, end_time: e.target.value })} /></Field>
            <Field label="Earnings (pay, no tips) $"><NumInput value={shN.earnings} onChange={(v) => setShN({ ...shN, earnings: v })} /></Field>
            <Field label="Tips $"><NumInput value={shN.tips} onChange={(v) => setShN({ ...shN, tips: v })} /></Field>
            <Field label="Miles driven"><NumInput value={shN.miles} onChange={(v) => setShN({ ...shN, miles: v })} /></Field>
            <Field label="Active minutes" hint="optional — on-delivery time"><NumInput value={shN.active_minutes} onChange={(v) => setShN({ ...shN, active_minutes: v })} /></Field>
            <Field label="Fuel cost $" hint="optional — else estimated"><NumInput value={shN.fuel_cost} onChange={(v) => setShN({ ...shN, fuel_cost: v })} /></Field>
            <div className="flex items-end"><Btn type="submit" className="w-full">Save shift</Btn></div>
          </form>
        ) : (
          <form className="mt-3 grid grid-cols-2 gap-2" onSubmit={(e) => { e.preventDefault(); submitDelivery() }}>
            <Field label="Date & time"><input className={inputCls} type="datetime-local" value={dv.ts} onChange={(e) => setDv({ ...dv, ts: e.target.value })} /></Field>
            <Field label="Platform"><select className={inputCls} value={dv.platform} onChange={(e) => setDv({ ...dv, platform: e.target.value })}><option value="doordash">DoorDash</option><option value="ubereats">Uber Eats</option></select></Field>
            <div className="col-span-2"><Field label="Restaurant" hint="Pick from the list to link the pickup location for zone learning">
              <input className={inputCls} list="rest-list" value={dv.restaurant_name} onChange={(e) => setDv({ ...dv, restaurant_name: e.target.value })} />
              <datalist id="rest-list">{nearby.map((x) => <option key={x.p.id} value={x.p.name}>{x.d.toFixed(1)} mi</option>)}</datalist>
            </Field></div>
            <Field label="Payout $"><NumInput value={dvN.payout} onChange={(v) => setDvN({ ...dvN, payout: v })} /></Field>
            <Field label="Tip $"><NumInput value={dvN.tip} onChange={(v) => setDvN({ ...dvN, tip: v })} /></Field>
            <Field label="Miles"><NumInput value={dvN.miles} onChange={(v) => setDvN({ ...dvN, miles: v })} /></Field>
            <Field label="Total minutes"><NumInput value={dvN.duration_minutes} onChange={(v) => setDvN({ ...dvN, duration_minutes: v })} /></Field>
            <Field label="Wait at restaurant (min)"><NumInput value={dvN.wait_minutes} onChange={(v) => setDvN({ ...dvN, wait_minutes: v })} /></Field>
            <div className="flex items-end"><Btn type="submit" className="w-full">Save delivery</Btn></div>
          </form>
        )}
        {msg && <p className="mt-2 text-sm text-blue-300">{msg}</p>}
      </Card>

      <Card title="What your history says">
        {historyModel.shiftCount === 0 ? <p className="text-sm text-white/50">Log shifts with start and end times. After a few weeks GigRadar’s time-of-day predictions shift from the generic curve toward your real $/hour.</p> : (
          <div className="space-y-3 text-sm">
            <div><div className="mb-1 text-xs text-white/50">Your best hours ($/online hour)</div>
              <div className="flex flex-wrap gap-1.5">{bestHours.map((b) => <Badge key={`${b.d}-${b.h}`} tone="good">{DAY[b.d]} {hourLabel(b.h)} · {money(b.rate, 0)} ({b.hours.toFixed(0)} h)</Badge>)}</div></div>
            <div><div className="mb-1 text-xs text-white/50">By platform</div>
              <div className="flex flex-wrap gap-1.5">{Object.entries(historyModel.platform).map(([k, v]) => <Badge key={k}>{k}: {money(v.rate)}/hr over {v.hours.toFixed(1)} h</Badge>)}</div></div>
            {historyModel.months.length > 1 && <div><div className="mb-1 text-xs text-white/50">By month (seasonality)</div>
              <div className="flex flex-wrap gap-1.5">{historyModel.months.map((m) => <Badge key={m.month}>{m.month}: {money(m.rate)}/hr</Badge>)}</div></div>}
            {historyModel.rainMultiplier && <div className="text-xs text-white/60">Rainy shifts earn {Math.round((historyModel.rainMultiplier - 1) * 100)}% vs dry ones — now used in weather scoring.</div>}
          </div>
        )}
      </Card>

      <Card title="Recent entries">
        <ul className="divide-y divide-white/5 text-sm">
          {list.shifts.slice(0, 10).map((x) => (
            <li key={`s${x.id}`} className="flex items-center justify-between py-2">
              <span>{x.date} {x.start_time}–{x.end_time} · {x.platform} · {money(x.earnings + x.tips)} · {x.miles} mi</span>
              <button aria-label="Delete shift" onClick={async () => { await api.del(`/api/shifts/${x.id}`); reloadHistory() }} className="p-1 text-white/40"><Trash2 size={15} /></button>
            </li>))}
          {list.deliveries.slice(0, 10).map((x) => (
            <li key={`d${x.id}`} className="flex items-center justify-between py-2">
              <span>{x.ts.replace('T', ' ')} · {x.restaurant_name ?? '—'} · {money(x.payout + x.tip)}</span>
              <button aria-label="Delete delivery" onClick={async () => { await api.del(`/api/deliveries/${x.id}`); reloadHistory() }} className="p-1 text-white/40"><Trash2 size={15} /></button>
            </li>))}
          {!list.shifts.length && !list.deliveries.length && <li className="py-2 text-white/50">Nothing logged yet.</li>}
        </ul>
      </Card>

      <Card title="Import / export CSV">
        <div className="grid grid-cols-2 gap-2 text-sm">
          <label className="cursor-pointer rounded-xl bg-white/5 px-3 py-2.5 text-center font-semibold">Import shifts<input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => doImport('shifts', e.target.files?.[0])} /></label>
          <label className="cursor-pointer rounded-xl bg-white/5 px-3 py-2.5 text-center font-semibold">Import deliveries<input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => doImport('deliveries', e.target.files?.[0])} /></label>
          <Btn kind="ghost" onClick={() => download('/api/export/shifts.csv', 'gigradar_shifts.csv')}>Export shifts</Btn>
          <Btn kind="ghost" onClick={() => download('/api/export/deliveries.csv', 'gigradar_deliveries.csv')}>Export deliveries</Btn>
          <Btn kind="ghost" onClick={() => download('/api/export/template/shifts.csv', 'shifts_template.csv')}>Shift template</Btn>
          <Btn kind="ghost" onClick={() => download('/api/export/template/deliveries.csv', 'deliveries_template.csv')}>Delivery template</Btn>
        </div>
        <p className="mt-2 text-[11px] text-white/40">Common column names (Date, App, Restaurant, Total Pay, Tip, Mileage…) are recognized automatically. Bad rows are skipped and reported.</p>
      </Card>
    </div>
  )
}
