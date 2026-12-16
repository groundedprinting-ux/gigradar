import { Check, ImagePlus, Loader2, X } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { postOrQueue } from '../lib/api'
import { parseScreenshot, readImage, type Parsed, type ParsedOrder, type ParsedWeek } from '../lib/ocr'
import { useApp } from '../lib/store'
import { Btn, inputCls } from './ui'

interface Item { id: number; file: File; url: string; status: 'reading' | 'ready' | 'error' | 'saved'; parsed?: Parsed; include: boolean; dup?: boolean; error?: string }

const fieldCls = inputCls + ' !min-h-10 !py-2 !text-[15px]'
const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(/[$,]/g, '')))
const NumBox = ({ label, value, onChange, step = '0.01' }: { label: string; value: number | null; onChange: (v: number | null) => void; step?: string }) => (
  <label className="block min-w-0"><span className="mb-1 block text-[11px] text-white/40">{label}</span>
    <input className={fieldCls} inputMode="decimal" type="number" step={step} value={value ?? ''} onChange={(e) => onChange(num(e.target.value))} /></label>
)

export default function ScreenshotImport() {
  const { area, history, reloadHistory, loc } = useApp()
  const [items, setItems] = useState<Item[]>([])
  const [progress, setProgress] = useState<number | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const nextId = useRef(1)
  const food = useMemo(() => area?.pois.filter((p) => p.kind === 'food' && p.name) ?? [], [area])

  const isDup = (p: Parsed) => {
    if (p.kind !== 'order' || p.total == null) return false
    const t = new Date(p.ts).getTime()
    return (history?.deliveries ?? []).some((d) => Math.abs(new Date(d.ts).getTime() - t) <= 3 * 60e3 && Math.abs(d.payout + d.tip - p.total!) < 0.02)
  }

  const add = async (files: FileList | null) => {
    if (!files?.length) return
    setMsg(null)
    const fresh: Item[] = [...files].filter((f) => f.type.startsWith('image/')).map((file) => ({ id: nextId.current++, file, url: URL.createObjectURL(file), status: 'reading', include: true }))
    setItems((xs) => [...xs, ...fresh])
    for (const it of fresh) {
      try {
        setProgress(0)
        const text = await readImage(it.file, setProgress)
        // Screenshot files carry the moment they were taken — a good fallback for the order time.
        const parsed = parseScreenshot(text, { taken: new Date(it.file.lastModified || Date.now()), known: food })
        const dup = isDup(parsed)
        setItems((xs) => xs.map((x) => (x.id === it.id ? { ...x, status: 'ready', parsed, dup, include: !dup } : x)))
      } catch (e) {
        setItems((xs) => xs.map((x) => (x.id === it.id ? { ...x, status: 'error', include: false, error: e instanceof Error ? e.message : 'Could not read image' } : x)))
      }
    }
    setProgress(null)
  }

  const patch = (id: number, p: Partial<ParsedOrder> | Partial<ParsedWeek>) =>
    setItems((xs) => xs.map((x) => (x.id === id && x.parsed ? { ...x, parsed: { ...x.parsed, ...p } as Parsed } : x)))

  const save = async () => {
    let n = 0, queued = 0
    for (const it of items) {
      if (!it.include || it.status !== 'ready' || !it.parsed) continue
      const p = it.parsed
      try {
        if (p.kind === 'order') {
          const match = p.restaurant ? food.find((f) => f.name!.toLowerCase() === p.restaurant!.toLowerCase()) : undefined
          const tip = p.tip ?? 0
          const payout = p.base ?? Math.max(0, (p.total ?? 0) - tip)
          const r = await postOrQueue('/api/deliveries', {
            ts: p.ts, platform: p.platform === 'unknown' ? 'other' : p.platform, restaurant_name: p.restaurant, osm_id: match?.id ?? null,
            pickup_lat: match?.lat ?? null, pickup_lon: match?.lon ?? null, payout, tip, miles: p.miles, duration_minutes: p.minutes, notes: 'from screenshot',
          })
          if (r.queued) queued++
        } else {
          const tips = p.tips ?? 0
          const r = await postOrQueue('/api/shifts', {
            date: p.start, platform: p.platform === 'unknown' ? 'other' : p.platform, online_minutes: p.onlineMinutes ?? p.activeMinutes ?? 0,
            active_minutes: p.activeMinutes, miles: p.miles ?? 0, earnings: Math.max(0, (p.total ?? 0) - tips), tips,
            start_lat: loc?.lat ?? null, start_lon: loc?.lon ?? null,
            notes: `Summary ${p.start}–${p.end}${p.deliveries ? ` · ${p.deliveries} deliveries` : ''} (screenshot)`,
          })
          if (r.queued) queued++
        }
        n++
        setItems((xs) => xs.map((x) => (x.id === it.id ? { ...x, status: 'saved', include: false } : x)))
      } catch (e) {
        setItems((xs) => xs.map((x) => (x.id === it.id ? { ...x, status: 'error', error: e instanceof Error ? e.message : 'Save failed' } : x)))
      }
    }
    setMsg(`Saved ${n} item${n === 1 ? '' : 's'}${queued ? ` (${queued} will sync when online)` : ''}.`)
    reloadHistory()
    setTimeout(() => setItems((xs) => xs.filter((x) => x.status !== 'saved')), 1500)
  }

  const ready = items.filter((x) => x.include && x.status === 'ready').length
  return (
    <section className="space-y-3">
      <label className="flex min-h-14 cursor-pointer items-center justify-center gap-2.5 rounded-xl bg-white text-[16px] font-medium text-black active:bg-white/80">
        <ImagePlus size={20} /> Add order screenshots
        <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { add(e.target.files); e.target.value = '' }} />
      </label>
      <p className="text-[12px] text-white/40">Completed-order details or weekly/daily summaries from DoorDash or Uber Eats. Text is read on this phone; images aren’t uploaded or kept. Check each one before saving.</p>
      {progress != null && <div className="flex items-center gap-2 text-[13px] text-white/55"><Loader2 size={14} className="animate-spin" />Reading screenshot… {Math.round(progress * 100)}%{items.filter((x) => x.status !== 'reading').length === 0 ? ' (first time downloads the text reader, ~5 MB)' : ''}</div>}

      {items.map((it) => {
        const p = it.parsed
        return (
          <div key={it.id} className={`rise flex gap-3 border-t border-white/[.08] pt-3 ${it.include ? '' : 'opacity-50'}`}>
            <img src={it.url} alt="" className="h-36 w-[4.5rem] shrink-0 rounded-lg object-cover object-top" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[13px] text-white/60">
                  {it.status === 'reading' ? 'Reading…' : it.status === 'error' ? <span className="text-red-400">{it.error}</span> : it.status === 'saved' ? 'Saved ✓'
                    : p ? `${p.kind === 'order' ? 'Order' : 'Summary'} · ${p.confidence >= 70 ? 'looks good' : 'check this'}${it.dup ? ' · already saved?' : ''}` : ''}
                </div>
                <button aria-label={it.include ? 'Skip this one' : 'Include this one'} onClick={() => setItems((xs) => xs.map((x) => (x.id === it.id ? { ...x, include: !x.include } : x)))}
                  className={`flex h-8 w-8 items-center justify-center rounded-full ${it.include ? 'bg-white text-black' : 'bg-white/10 text-white/60'}`}>{it.include ? <Check size={16} /> : <X size={16} />}</button>
              </div>
              {p && it.status === 'ready' && (
                <>
                  <select className={fieldCls} value={p.platform} onChange={(e) => patch(it.id, { platform: e.target.value as ParsedOrder['platform'] })}>
                    <option value="doordash">DoorDash</option><option value="ubereats">Uber Eats</option><option value="unknown">Not sure</option>
                  </select>
                  {p.kind === 'order' ? (
                    <>
                      <input className={fieldCls} placeholder="Restaurant" value={p.restaurant ?? ''} list="gr-rest" onChange={(e) => patch(it.id, { restaurant: e.target.value || null })} />
                      <input className={fieldCls} type="datetime-local" value={p.ts} onChange={(e) => patch(it.id, { ts: e.target.value })} />
                      <div className="grid grid-cols-3 gap-2">
                        <NumBox label="Total $" value={p.total} onChange={(v) => patch(it.id, { total: v })} />
                        <NumBox label="Tip $" value={p.tip} onChange={(v) => patch(it.id, { tip: v })} />
                        <NumBox label="Base $" value={p.base} onChange={(v) => patch(it.id, { base: v })} />
                        <NumBox label="Miles" value={p.miles} onChange={(v) => patch(it.id, { miles: v })} step="0.1" />
                        <NumBox label="Minutes" value={p.minutes} onChange={(v) => patch(it.id, { minutes: v })} step="1" />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <input className={fieldCls} type="date" value={p.start} onChange={(e) => patch(it.id, { start: e.target.value })} />
                        <input className={fieldCls} type="date" value={p.end} onChange={(e) => patch(it.id, { end: e.target.value })} />
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <NumBox label="Total $" value={p.total} onChange={(v) => patch(it.id, { total: v })} />
                        <NumBox label="Tips $" value={p.tips} onChange={(v) => patch(it.id, { tips: v })} />
                        <NumBox label="Orders" value={p.deliveries} onChange={(v) => patch(it.id, { deliveries: v })} step="1" />
                        <NumBox label="Active min" value={p.activeMinutes} onChange={(v) => patch(it.id, { activeMinutes: v })} step="1" />
                        <NumBox label="Online min" value={p.onlineMinutes} onChange={(v) => patch(it.id, { onlineMinutes: v })} step="1" />
                        <NumBox label="Miles" value={p.miles} onChange={(v) => patch(it.id, { miles: v })} step="0.1" />
                      </div>
                      <div className="text-[11px] text-white/35">Saved as one summary entry. Don’t also import single orders from these same days, or they’ll count twice.</div>
                    </>
                  )}
                  {!!p.notes.length && <div className="text-[11px] text-amber-300/70">{p.notes.join(' · ')}</div>}
                </>
              )}
            </div>
          </div>
        )
      })}
      <datalist id="gr-rest">{food.slice(0, 400).map((f) => <option key={f.id} value={f.name} />)}</datalist>
      {ready > 0 && <Btn className="w-full" onClick={save}>Save {ready} item{ready === 1 ? '' : 's'}</Btn>}
      {msg && <div className="text-[13px] text-white/70">{msg}</div>}
    </section>
  )
}
