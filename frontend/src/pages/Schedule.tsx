import { useMemo, useState } from 'react'
import HourlyBars from '../components/HourlyBars'
import { Badge, Card, Estimate, Segmented } from '../components/ui'
import { useWeek } from '../lib/advice'
import { money } from '../lib/geo'
import { hourLabel, MODE_LABEL, planDay, type HourPrediction, type ShiftMode } from '../lib/schedule'
import { scoreColor } from '../lib/scoring'
import { MEAL_LABEL } from '../lib/timecurve'
import { useApp } from '../lib/store'

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export default function Schedule() {
  const week = useWeek()
  const { settings, baseRate, now, model, loc, historyModel } = useApp()
  const [mode, setMode] = useState<ShiftMode>('max')
  const [pick, setPick] = useState<HourPrediction | null>(null)
  const [dayIdx, setDayIdx] = useState(0)
  const plans = useMemo(() => week.map((d) => planDay(d, mode, settings?.max_hours_per_day ?? 10, baseRate.rate, now)), [week, mode, settings, baseRate, now])

  // Where to be at the start of each of today's blocks (scored at that future time).
  const where = useMemo(() => {
    if (!model || !loc || !settings || !plans[0]) return []
    return plans[0].blocks.map((b) => {
      const at = new Date(); at.setHours(b.start, 0, 0, 0)
      const z = model.zones(model.score({ center: loc, at, weights: settings.weights }), 1)[0]
      return z ? `${hourLabel(b.start)}: be near ${z.label} (score ${z.score})` : null
    }).filter(Boolean) as string[]
  }, [model, loc, settings, plans])

  if (!week.length) return <p className="text-white/50">Building forecast…</p>
  const personal = historyModel.shiftCount > 0
  return (
    <div className="space-y-4">
      <Card title="Shift style">
        <Segmented value={mode} onChange={setMode} options={(Object.keys(MODE_LABEL) as ShiftMode[]).map((m) => ({ value: m, label: MODE_LABEL[m] }))} />
        <p className="mt-2 text-[11px] text-white/40">Predictions blend a meal-time heuristic, restaurant opening hours, the weather forecast and holidays/events{personal ? ', plus your logged shifts' : ''}. {!personal && 'Log shifts with start/end times to personalize.'}</p>
      </Card>

      <Card title="7-day demand heatmap" right={<Badge>predicted</Badge>}>
        <div className="overflow-x-auto">
          <table className="border-separate" style={{ borderSpacing: 2 }}>
            <thead><tr><th />{Array.from({ length: 24 }, (_, h) => <th key={h} className="text-[9px] font-normal text-white/40">{h % 3 === 0 ? hourLabel(h) : ''}</th>)}</tr></thead>
            <tbody>
              {week.map((d, i) => (
                <tr key={i}>
                  <td className="pr-1 text-[11px] text-white/60">{i === 0 ? 'Today' : DAY[d[0].dow]}</td>
                  {d.map((h) => {
                    const inPlan = plans[i]?.blocks.some((b) => h.hour >= b.start && h.hour < b.end)
                    return <td key={h.hour} onClick={() => { setPick(h); setDayIdx(i) }} title={`${h.demand}`}
                      className="h-6 w-4 cursor-pointer rounded-[3px]" style={{ background: scoreColor(h.demand, h.confidence), opacity: 0.25 + (h.demand / 100) * 0.75, outline: inPlan ? '2px solid white' : undefined }} />
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-1 text-[11px] text-white/40">White outline = recommended {MODE_LABEL[mode].toLowerCase()} hours. Tap a cell for details.</p>
        {pick && (
          <div className="mt-3 border-t border-white/[.06] pt-3 text-sm">
            <div className="font-semibold">{dayIdx === 0 ? 'Today' : DAY[pick.dow]} {hourLabel(pick.hour)} · {MEAL_LABEL[pick.meal]} · demand {pick.demand} (confidence {pick.confidence}%)</div>
            {pick.holiday && <div className="text-xs text-yellow-300">{pick.holiday}</div>}
            <ul className="mt-1 text-xs text-white/60">{pick.factors.map((f) => <li key={f.key}>{f.label}: {f.score == null ? 'n/a' : Math.round(f.score)}{f.note ? ` — ${f.note}` : ''}</li>)}</ul>
          </div>
        )}
      </Card>

      <Card title="Today, hour by hour"><HourlyBars hours={week[0]} now={now} onPick={(h) => { setPick(h); setDayIdx(0) }} /></Card>

      <Card title={`Recommended ${MODE_LABEL[mode].toLowerCase()} plan`} right={<Estimate />}>
        <ul className="space-y-3">
          {plans.map((p, i) => (
            <li key={i} className="border-b border-white/[.06] py-3.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold">{i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : p.date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}</span>
                <span className="text-xs text-white/50">{p.totalHours} h · est. {money(p.estEarnings, 0)}</span>
              </div>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {p.blocks.map((b) => <span key={b.start} className="rounded-md bg-white/10 px-2 py-1 text-[13px] tabular-nums text-white">{hourLabel(b.start)}–{hourLabel(b.end)} · {Math.round(b.avg)}</span>)}
              </div>
              {p.breaks.map((br) => <div key={br.start} className="mt-1 text-xs text-white/55">☕ {hourLabel(br.start)}–{hourLabel(br.end)}: {br.reason}</div>)}
              {i === 0 && where.map((w) => <div key={w} className="mt-1 text-xs text-blue-300">📍 {w}</div>)}
              {p.notes.map((n) => <div key={n} className="mt-1 text-xs text-white/45">{n}</div>)}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[11px] text-white/35">Earnings are estimates at {baseRate.fromHistory ? 'your historical' : 'your target'} rate of {money(baseRate.rate)}/hr scaled by predicted demand — not verified earnings.</p>
      </Card>
    </div>
  )
}
