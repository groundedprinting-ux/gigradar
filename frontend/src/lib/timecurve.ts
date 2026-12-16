import type { Meal } from './types'

/**
 * HEURISTIC meal-time demand curve (0–1). This is a transparent rule of thumb about when people
 * order food, NOT platform data. It is shown to the user as "heuristic" and is progressively
 * replaced by the user's own earnings-by-hour as history accumulates (see history.ts).
 */
const WEEKDAY = [0.12, 0.08, 0.05, 0.03, 0.03, 0.05, 0.12, 0.25, 0.3, 0.28, 0.38, 0.7, 0.8, 0.62, 0.4, 0.36, 0.48, 0.78, 0.93, 0.88, 0.68, 0.5, 0.36, 0.22]

function dayCurve(dow: number): number[] {
  const c = [...WEEKDAY]
  if (dow === 5) { // Friday: bigger, later dinner
    for (let h = 17; h <= 23; h++) c[h] = Math.min(1, c[h] * 1.1 + (h >= 20 ? 0.08 : 0))
  }
  if (dow === 6) { // Saturday: brunch + big dinner + late night
    for (let h = 9; h <= 13; h++) c[h] = Math.min(1, c[h] + 0.1)
    for (let h = 17; h <= 23; h++) c[h] = Math.min(1, c[h] * 1.08 + (h >= 20 ? 0.1 : 0))
    c[0] = 0.22; c[1] = 0.14
  }
  if (dow === 0) { // Sunday: brunch, early strong dinner, quiet late
    for (let h = 9; h <= 13; h++) c[h] = Math.min(1, c[h] + 0.12)
    c[17] = 0.88; c[18] = 1; c[19] = 0.9; c[21] = 0.42; c[22] = 0.28; c[23] = 0.16
  }
  if (dow === 1) c[0] = 0.18 // Sunday night spill-over into Monday 00h
  return c
}

const CURVES = [0, 1, 2, 3, 4, 5, 6].map(dayCurve)

export function heuristic(dow: number, hour: number): number {
  return CURVES[dow][hour]
}

export function mealPeriod(hour: number): Meal {
  if (hour >= 6 && hour <= 10) return 'breakfast'
  if (hour >= 11 && hour <= 14) return 'lunch'
  if (hour >= 15 && hour <= 16) return 'afternoon'
  if (hour >= 17 && hour <= 20) return 'dinner'
  if (hour >= 21 || hour <= 1) return 'late'
  return 'overnight'
}

export const MEAL_LABEL: Record<Meal, string> = {
  breakfast: 'Breakfast', lunch: 'Lunch rush', afternoon: 'Afternoon slowdown', dinner: 'Dinner rush', late: 'Late night', overnight: 'Overnight lull',
}
