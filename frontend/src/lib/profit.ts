export interface OfferInput {
  payout: number; miles: number; minutes: number; returnMiles: number
  fuelPrice: number; mpg: number; maintenancePerMile: number
  minHourly: number; minPerMile: number
}
export interface OfferResult {
  totalMiles: number; totalMinutes: number; perMile: number; hourly: number
  fuel: number; maintenance: number; net: number; netHourly: number; netPerMile: number
  verdict: 'Accept' | 'Consider' | 'Decline'; why: string[]
}

export const RETURN_MPH = 28

/** Pure calculation — GigRadar never accepts or declines anything on a platform for you. */
export function evaluateOffer(i: OfferInput): OfferResult {
  const totalMiles = Math.max(0, i.miles) + Math.max(0, i.returnMiles)
  const returnMinutes = (Math.max(0, i.returnMiles) / RETURN_MPH) * 60
  const totalMinutes = Math.max(1, i.minutes + returnMinutes)
  const fuel = i.mpg > 0 ? (totalMiles / i.mpg) * i.fuelPrice : 0
  const maintenance = totalMiles * i.maintenancePerMile
  const net = i.payout - fuel - maintenance
  const perMile = totalMiles ? i.payout / totalMiles : i.payout
  const hourly = i.payout / (totalMinutes / 60)
  const netHourly = net / (totalMinutes / 60)
  const netPerMile = totalMiles ? net / totalMiles : net
  const why: string[] = []
  const mileOk = perMile >= i.minPerMile, hourOk = hourly >= i.minHourly
  why.push(`${mileOk ? '✓' : '✗'} $${perMile.toFixed(2)}/mi vs your $${i.minPerMile.toFixed(2)} minimum`)
  why.push(`${hourOk ? '✓' : '✗'} $${hourly.toFixed(2)}/hr vs your $${i.minHourly.toFixed(2)} minimum`)
  if (i.returnMiles > 0) why.push(`Includes ${i.returnMiles} mi / ${Math.round(returnMinutes)} min unpaid return`)
  let verdict: OfferResult['verdict']
  if (mileOk && hourOk) verdict = 'Accept'
  else if (perMile >= 0.8 * i.minPerMile && hourly >= 0.8 * i.minHourly) verdict = 'Consider'
  else verdict = 'Decline'
  if (net <= 0) { verdict = 'Decline'; why.push('✗ Loses money after fuel and maintenance') }
  return { totalMiles, totalMinutes, perMile, hourly, fuel, maintenance, net, netHourly, netPerMile, verdict, why }
}
