import { useEffect, useState } from 'react'
import Calculator from '../components/Calculator'
import DataStatus from '../components/DataStatus'
import HourlyBars from '../components/HourlyBars'
import LocationBar from '../components/LocationBar'
import MapView from '../components/MapView'
import { Badge, Card, Estimate, ScorePill, ScoreRing, Stat } from '../components/ui'
import { bestMove, bestUpcomingWindow, useWeek, useZoneAdvice } from '../lib/advice'
import { api } from '../lib/api'
import { money } from '../lib/geo'
import { hourLabel } from '../lib/schedule'
import { scoreWord } from '../lib/scoring'
import { useApp } from '../lib/store'
import type { Stats } from '../lib/types'

export default function Dashboard({ go }: { go: (tab: string) => void }) {
  const { current, area, areaLoading, now, baseRate, history } = useApp()
  const advice = useZoneAdvice()
  const week = useWeek()
  const win = bestUpcomingWindow(week, now, baseRate.rate)
  const [stats, setStats] = useState<Stats | null>(null)
  useEffect(() => { api.get<Stats>('/api/stats').then(setStats).catch(() => undefined) }, [history])
  const move = bestMove(advice)
  const best = move.advice
  const wx = area?.weather?.current

  return (
    <div className="space-y-4">
      <Card><LocationBar /></Card>

      <Card title="Right now">
        {current ? (
          <div className="flex items-center gap-4">
            <ScoreRing score={current.score} confidence={current.confidence} />
            <div className="min-w-0 flex-1">
              <div className="text-lg font-bold">{scoreWord(current.score, current.confidence)} demand <span className="text-xs font-normal text-white/40">(predicted)</span></div>
              <div className="text-xs text-white/50">Confidence {current.confidence}% · {current.openNow}/{current.hoursKnown} known-hours restaurants open nearby{wx ? ` · ${Math.round(wx.temp_f)}°F ${wx.desc}` : ''}</div>
              <ul className="mt-1.5 space-y-0.5 text-xs text-white/70">{current.reasons.slice(0, 3).map((r) => <li key={r}>{r}</li>)}</ul>
            </div>
          </div>
        ) : <p className="text-sm text-white/50">{areaLoading ? 'Loading nearby restaurants, weather and census data… The first load can take up to a minute; after that it opens fast (data is saved on your phone for 24 h).' : 'No restaurants found in range yet — try a bigger radius or check data status below.'}</p>}
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Best move">
          {best ? (
            <div>
              <div className="flex items-center justify-between gap-2"><div className="font-bold">{move.title}</div><ScorePill score={best.zone.score} confidence={best.zone.confidence} /></div>
              <div className="mt-1 text-xs text-white/50">{move.title.startsWith('Stay') ? 'Best alternative: ' : ''}#{best.zone.rank} {best.zone.label} · {best.miles.toFixed(1)} mi · {Math.round(best.minutes)} min</div>
              <ul className="mt-2 space-y-0.5 text-xs text-white/65">{best.reloc.detail.map((d) => <li key={d}>{d}</li>)}</ul>
            </div>
          ) : <p className="text-sm text-white/50">No hotspots yet.</p>}
        </Card>
        <Card title="Best upcoming window" right={<Estimate />}>
          {win ? (
            <div>
              <div className="text-2xl font-bold">{win.day === 0 ? 'Today' : 'Tomorrow'} {hourLabel(win.start)}–{hourLabel(win.end)}</div>
              <div className="text-xs text-white/50">Avg predicted demand {Math.round(win.avg)} · est. {money(win.estEarnings, 0)} at {baseRate.fromHistory ? 'your' : 'your target'} rate</div>
              <button className="mt-2 text-xs text-blue-300" onClick={() => go('schedule')}>Open 7-day schedule →</button>
            </div>
          ) : <p className="text-sm text-white/50">Building forecast…</p>}
        </Card>
      </div>

      <Card title="Hotspot map" right={<button className="text-xs text-blue-300" onClick={() => go('map')}>Full map →</button>}>
        <MapView height="260px" />
        <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-white/50">
          {[['#ef4444', 'Very high'], ['#f97316', 'High'], ['#eab308', 'Moderate'], ['#22c55e', 'Low'], ['#6b7280', 'Insufficient data']].map(([c, l]) => (
            <span key={l} className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: c }} />{l}</span>))}
        </div>
      </Card>

      <Card title="Top 5 zones">
        <ol className="divide-y divide-white/5">
          {advice.slice(0, 5).map((a) => (
            <li key={a.zone.id} className="flex items-center gap-3 py-2.5">
              <span className="w-5 text-center text-sm font-bold text-white/50">{a.zone.rank}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">{a.zone.label}</div>
                <div className="text-[11px] text-white/45">{a.isHere ? 'You are here · ' : ''}{a.miles.toFixed(1)} mi · {Math.round(a.minutes)} min{a.zone.travel?.method === 'osrm' ? '' : ' (est.)'} · {a.zone.food} restaurants{a.zone.parkingKnown ? ' · parking mapped' : ''}{a.zone.closuresNear.length ? ' · ⚠ closure' : ''}</div>
              </div>
              <ScorePill score={a.zone.score} confidence={a.zone.confidence} />
            </li>
          ))}
          {!advice.length && <li className="py-2 text-sm text-white/50">No zones yet.</li>}
        </ol>
      </Card>

      <Card title="Today's hourly demand forecast" right={<Badge>predicted</Badge>}>
        {week[0] ? <HourlyBars hours={week[0]} now={now} /> : <p className="text-sm text-white/50">…</p>}
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Earnings" right={<button className="text-xs text-blue-300" onClick={() => go('earnings')}>Log / details →</button>}>
          {stats ? (
            <div className="grid grid-cols-3 gap-3">
              <Stat label="Today" value={money(stats.today.gross, 0)} sub={stats.today.net_hourly ? `${money(stats.today.net_hourly)}/hr net` : 'no shift logged'} />
              <Stat label="This week" value={money(stats.this_week.gross, 0)} sub={stats.this_week.per_mile ? `${money(stats.this_week.per_mile)}/mi` : '—'} />
              <Stat label="This month" value={money(stats.this_month.gross, 0)} sub={stats.this_month.net ? `net ${money(stats.this_month.net, 0)}` : '—'} />
            </div>
          ) : <p className="text-sm text-white/50">Server unreachable.</p>}
        </Card>
        <Card title="Order calculator" right={<button className="text-xs text-blue-300" onClick={() => go('tools')}>Full →</button>}>
          <Calculator compact />
        </Card>
      </div>

      <DataStatus />
    </div>
  )
}
