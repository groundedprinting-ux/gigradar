import Calculator from '../components/Calculator'
import { Badge, Card, Estimate, ScorePill } from '../components/ui'
import { useZoneAdvice } from '../lib/advice'
import { money } from '../lib/geo'
import { useApp } from '../lib/store'

const TONE = { relocate: 'good', relocate_nearby: 'good', stay: 'neutral', wait: 'warn', avoid: 'bad' } as const

export default function Tools() {
  const advice = useZoneAdvice()
  const { current, baseRate } = useApp()
  return (
    <div className="space-y-4">
      <Card title="Order profitability calculator"><Calculator /></Card>
      <Card title="Should I relocate?" right={<Estimate />}>
        {current && <div className="mb-3 flex items-center justify-between text-sm"><span className="text-white/60">Your area now</span><ScorePill score={current.score} confidence={current.confidence} /></div>}
        <ul className="space-y-3">
          {advice.map((a) => (
            <li key={a.zone.id} className="border-b border-white/[.06] py-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-semibold">#{a.zone.rank} {a.zone.label}</div>
                  <div className="text-xs text-white/45">{a.miles.toFixed(1)} mi · {Math.round(a.minutes)} min ({a.method})</div>
                </div>
                <ScorePill score={a.zone.score} confidence={a.zone.confidence} />
              </div>
              <div className="mt-2 flex items-center gap-2"><Badge tone={TONE[a.reloc.action]}>{a.reloc.title}</Badge>
                <span className={`text-xs ${a.reloc.net > 0 ? 'text-green-300' : 'text-white/50'}`}>{a.reloc.net >= 0 ? '+' : ''}{money(a.reloc.net)} est.</span></div>
              <ul className="mt-1.5 text-xs text-white/55">{a.reloc.detail.map((d) => <li key={d}>{d}</li>)}</ul>
            </li>
          ))}
          {!advice.length && <li className="text-sm text-white/50">No zones yet.</li>}
        </ul>
        <p className="mt-2 text-[11px] text-white/35">Uses {baseRate.fromHistory ? 'your historical' : 'your target'} rate of {money(baseRate.rate)}/hr, fuel, wear, unpaid drive time and the predicted rush duration. Traffic speeds are not available for free and are not included.</p>
      </Card>
    </div>
  )
}
