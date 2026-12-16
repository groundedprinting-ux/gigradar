import type { HistoryModel } from './history'
import { MEAL_LABEL, mealPeriod } from './timecurve'

export const PEAK = 0.6

/** Estimated earning rate for a demand score. Labelled "estimate" everywhere it is shown. */
export function expectedRate(score: number, baseRate: number): number {
  return baseRate * (0.55 + (0.9 * score) / 100)
}

export function baseRateOf(history: HistoryModel, targetHourly: number): { rate: number; fromHistory: boolean } {
  if (history.overallRate && history.shiftCount >= 3) return { rate: history.overallRate, fromHistory: true }
  return { rate: targetHourly, fromHistory: false }
}

export function peakWindow(history: HistoryModel, now: Date): { inPeak: boolean; remainingMin: number; nextPeakInMin: number | null; nextPeakLabel: string | null } {
  const idx = (d: Date) => history.timeIndex(d.getDay(), d.getHours()).value
  const inPeak = idx(now) >= PEAK
  const minsLeftInHour = 60 - now.getMinutes()
  if (inPeak) {
    let remaining = minsLeftInHour
    const t = new Date(now)
    for (let k = 1; k < 12; k++) {
      t.setTime(now.getTime() + k * 3600e3)
      if (idx(t) < PEAK) break
      remaining += 60
    }
    return { inPeak, remainingMin: remaining, nextPeakInMin: 0, nextPeakLabel: MEAL_LABEL[mealPeriod(now.getHours())] }
  }
  for (let k = 1; k <= 24; k++) {
    const t = new Date(now.getTime() + k * 3600e3)
    t.setMinutes(0, 0, 0)
    if (idx(t) >= PEAK) return { inPeak, remainingMin: 0, nextPeakInMin: Math.round((t.getTime() - now.getTime()) / 60000), nextPeakLabel: MEAL_LABEL[mealPeriod(t.getHours())] }
  }
  return { inPeak, remainingMin: 0, nextPeakInMin: null, nextPeakLabel: null }
}

export interface RelocationInput {
  currentScore: number; destScore: number; destLabel: string
  miles: number; minutes: number; travelMethod: string
  currentHistRatio?: number | null; destHistRatio?: number | null
  fuelPrice: number; mpg: number; maintenancePerMile: number
  baseRate: number
  peak: ReturnType<typeof peakWindow>
}
export type RelocationAction = 'stay' | 'relocate' | 'relocate_nearby' | 'wait' | 'avoid'
export interface RelocationResult {
  action: RelocationAction; title: string; detail: string[]
  gain: number; cost: number; net: number; fuel: number; unpaidMinutes: number; windowMin: number
}

export function evaluateRelocation(i: RelocationInput): RelocationResult {
  const adj = (score: number, ratio?: number | null) => expectedRate(score, i.baseRate) * (ratio ? Math.min(1.5, Math.max(0.6, ratio)) : 1)
  const rateCur = adj(i.currentScore, i.currentHistRatio)
  const rateDest = adj(i.destScore, i.destHistRatio)
  const fuel = i.mpg > 0 ? (i.miles / i.mpg) * i.fuelPrice : 0
  const maint = i.miles * i.maintenancePerMile
  // While repositioning you can still catch some orders, so only 80 % of the time counts as lost.
  const lostTime = (i.minutes / 60) * rateCur * 0.8
  const cost = fuel + maint + lostTime
  const windowMin = i.peak.inPeak ? Math.min(150, i.peak.remainingMin) : 90
  const gain = Math.max(0, rateDest - rateCur) * Math.max(0, windowMin - i.minutes) / 60
  const net = gain - cost
  const base = {
    gain, cost, net, fuel, unpaidMinutes: i.minutes, windowMin,
    detail: [
      `Est. ${'$'}${rateCur.toFixed(0)}/hr here vs ${'$'}${rateDest.toFixed(0)}/hr at ${i.destLabel} (estimates, not platform data)`,
      `${i.miles.toFixed(1)} mi · ${Math.round(i.minutes)} min unpaid (${i.travelMethod}) · fuel ${'$'}${fuel.toFixed(2)} + wear ${'$'}${maint.toFixed(2)}`,
      i.peak.inPeak ? `~${i.peak.remainingMin} min left in ${i.peak.nextPeakLabel?.toLowerCase()}` : i.peak.nextPeakInMin != null ? `${i.peak.nextPeakLabel} starts in ~${i.peak.nextPeakInMin} min` : 'No peak expected soon',
    ],
  }
  if (i.destScore - i.currentScore < 8)
    return { ...base, action: 'stay', title: 'Stay in your current area', detail: [...base.detail, i.destScore <= i.currentScore ? `Your area scores ${i.currentScore - i.destScore} points higher — stay put.` : `Only ${i.destScore - i.currentScore} points better — not worth the drive.`] }
  if (!i.peak.inPeak && i.peak.nextPeakInMin != null && i.peak.nextPeakInMin > i.minutes + 20)
    return { ...base, action: 'wait', title: `Wait until the ${i.peak.nextPeakLabel?.toLowerCase()}`,
      detail: [...base.detail, `Leave for ${i.destLabel} about ${Math.round(i.minutes + 10)} min before it starts (~${i.peak.nextPeakInMin} min from now).`] }
  if (net > Math.max(2, 0.25 * cost))
    return { ...base, action: i.miles <= 4 ? 'relocate_nearby' : 'relocate',
      title: i.miles <= 4 ? `Relocate to nearby cluster: ${i.destLabel}` : `Relocate to ${i.destLabel}`,
      detail: [...base.detail, `Estimated benefit ${'$'}${gain.toFixed(2)} − cost ${'$'}${cost.toFixed(2)} = +${'$'}${net.toFixed(2)}`] }
  return { ...base, action: 'avoid', title: 'Avoid relocating — benefit does not justify the cost',
    detail: [...base.detail, `Estimated benefit ${'$'}${gain.toFixed(2)} vs cost ${'$'}${cost.toFixed(2)}`] }
}
