import { useMemo } from 'react'
import type { HistoryModel } from './history'
import { evaluateRelocation, expectedRate, peakWindow, type RelocationResult } from './relocation'
import { planDay, predictWeek, type HourPrediction } from './schedule'
import { useApp } from './store'
import type { Cell, Settings, Zone } from './types'

/** value = estimated $ over the next demand window at that zone, minus the cost of getting there. */
export interface ZoneAdvice { zone: Zone; reloc: RelocationResult; miles: number; minutes: number; method: string; value: number; isHere: boolean }

export function adviseZones(zones: Zone[], current: Cell | null, settings: Settings, baseRate: number, history: HistoryModel, now: Date): ZoneAdvice[] {
  if (!current) return []
  const peak = peakWindow(history, now)
  const histRatio = (c: Cell) => {
    const f = c.factors.find((x) => x.key === 'history')
    return f?.score != null ? 1 + (f.score - 50) / 50 : null
  }
  return zones.map((z) => {
    const miles = z.travel?.miles ?? z.distanceMi * 1.35
    const minutes = z.travel?.minutes ?? (miles / 28) * 60 + 2
    const method = z.travel?.method === 'osrm' ? 'road route, no live traffic' : 'straight-line estimate'
    const reloc = evaluateRelocation({
      currentScore: current.score, destScore: z.score, destLabel: z.label, miles, minutes, travelMethod: method,
      currentHistRatio: histRatio(current), destHistRatio: histRatio(z),
      fuelPrice: settings.fuel_price, mpg: settings.mpg, maintenancePerMile: settings.maintenance_per_mile, baseRate, peak,
    })
    // Closures near the zone are a cost we cannot quantify — flag them in the advice.
    if (z.closuresNear.length) reloc.detail.push(`⚠ ${z.closuresNear.length} active road closure(s) within ~1 mi`)
    const isHere = z.id === current.id || z.distanceMi < 0.75
    const value = expectedRate(z.score, baseRate) * (Math.max(0, reloc.windowMin - minutes) / 60) - (isHere ? 0 : reloc.cost)
    return { zone: z, reloc, miles, minutes, method, value, isHere }
  })
}

/** Zones ranked by estimated value after travel cost (best first). */
export function useZoneAdvice(): ZoneAdvice[] {
  const { zones, current, settings, baseRate, historyModel, now } = useApp()
  return useMemo(() => {
    if (!settings) return []
    const a = adviseZones(zones, current, settings, baseRate.rate, historyModel, now)
    return a.sort((x, y) => y.value - x.value || y.zone.score - x.zone.score)
  }, [zones, current, settings, baseRate, historyModel, now])
}

export function useWeek(): HourPrediction[][] {
  const { area, historyModel, settings, loc, now } = useApp()
  const hourKey = `${now.toDateString()}-${now.getHours()}`
  return useMemo(() => {
    if (!settings || !loc) return []
    return predictWeek(area, historyModel, settings.weights, loc, now)
  }, [area, historyModel, settings, loc?.lat.toFixed(2), loc?.lon.toFixed(2), hourKey]) // eslint-disable-line react-hooks/exhaustive-deps
}

export function bestUpcomingWindow(week: HourPrediction[][], now: Date, baseRate: number) {
  if (!week.length) return null
  const today = planDay(week[0], 'max', 4, baseRate, now)
  const b = today.blocks.sort((x, y) => y.avg - x.avg)[0]
  if (b) return { day: 0, ...b }
  const tomorrow = planDay(week[1], 'max', 4, baseRate, now)
  const t = tomorrow.blocks.sort((x, y) => y.avg - x.avg)[0]
  return t ? { day: 1, ...t } : null
}

/** Headline recommendation: move only when a zone that is not where you already are is worth it. */
export function bestMove(advice: ZoneAdvice[]): { title: string; advice: ZoneAdvice | null } {
  const move = advice.find((a) => !a.isHere && (a.reloc.action === 'relocate' || a.reloc.action === 'relocate_nearby' || a.reloc.action === 'wait'))
  if (move) return { title: move.reloc.title, advice: move }
  const alt = advice.find((a) => !a.isHere) ?? advice[0] ?? null
  return { title: 'Stay in your current area', advice: alt }
}
