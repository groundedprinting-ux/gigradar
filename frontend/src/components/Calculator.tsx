import { useState } from 'react'
import { money } from '../lib/geo'
import { evaluateOffer } from '../lib/profit'
import { useApp } from '../lib/store'
import { Field, NumInput } from './ui'

const n = (v: number | '') => (v === '' ? 0 : v)

export default function Calculator({ compact = false }: { compact?: boolean }) {
  const { settings } = useApp()
  const [payout, setPayout] = useState<number | ''>('')
  const [miles, setMiles] = useState<number | ''>('')
  const [minutes, setMinutes] = useState<number | ''>('')
  const [ret, setRet] = useState<number | ''>(0)
  const [fuel, setFuel] = useState<number | ''>('')
  const [mpg, setMpg] = useState<number | ''>('')
  if (!settings) return null
  const ready = payout !== '' && miles !== '' && minutes !== ''
  const r = ready ? evaluateOffer({
    payout: n(payout), miles: n(miles), minutes: n(minutes), returnMiles: n(ret),
    fuelPrice: fuel === '' ? settings.fuel_price : fuel, mpg: mpg === '' ? settings.mpg : mpg,
    maintenancePerMile: settings.maintenance_per_mile, minHourly: settings.min_hourly, minPerMile: settings.min_per_mile,
  }) : null
  const color = r?.verdict === 'Accept' ? 'bg-green-500 text-black' : r?.verdict === 'Consider' ? 'bg-yellow-400 text-black' : 'bg-red-500 text-white'
  return (
    <div>
      <div className="grid grid-cols-3 gap-2">
        <Field label="Payout $"><NumInput value={payout} onChange={setPayout} placeholder="8.50" /></Field>
        <Field label="Miles"><NumInput value={miles} onChange={setMiles} placeholder="5.2" /></Field>
        <Field label="Minutes"><NumInput value={minutes} onChange={setMinutes} placeholder="25" /></Field>
        {!compact && <>
          <Field label="Return miles"><NumInput value={ret} onChange={setRet} /></Field>
          <Field label="Fuel $/gal"><NumInput value={fuel} onChange={setFuel} placeholder={String(settings.fuel_price)} /></Field>
          <Field label="MPG"><NumInput value={mpg} onChange={setMpg} placeholder={String(settings.mpg)} /></Field>
        </>}
      </div>
      {r ? (
        <div className="mt-3 space-y-2">
          <div className={`rounded-xl px-4 py-3 text-center text-2xl font-extrabold ${color}`}>{r.verdict}</div>
          <div className="grid grid-cols-4 gap-2 text-center text-sm">
            <div><div className="text-white/45 text-xs">$/mile</div><b>{money(r.perMile)}</b></div>
            <div><div className="text-white/45 text-xs">$/hour</div><b>{money(r.hourly)}</b></div>
            <div><div className="text-white/45 text-xs">Fuel</div><b>{money(r.fuel)}</b></div>
            <div><div className="text-white/45 text-xs">Net profit</div><b className={r.net > 0 ? 'text-green-300' : 'text-red-300'}>{money(r.net)}</b></div>
          </div>
          {!compact && <ul className="text-xs text-white/60">{r.why.map((w) => <li key={w}>{w}</li>)}
            <li>Net after fuel + ${settings.maintenance_per_mile.toFixed(2)}/mi wear: {money(r.netHourly)}/hr · {money(r.netPerMile)}/mi</li></ul>}
          <p className="text-[11px] text-white/35">Advice only — GigRadar never accepts or declines orders for you.</p>
        </div>
      ) : <p className="mt-2 text-xs text-white/40">Enter payout, miles and minutes. Thresholds: ${settings.min_per_mile.toFixed(2)}/mi · ${settings.min_hourly.toFixed(0)}/hr (change in Settings).</p>}
    </div>
  )
}
