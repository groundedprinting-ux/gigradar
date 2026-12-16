import { describe, expect, it } from 'vitest'
import { cleanText, detectPlatform, parseScreenshot, type ParsedOrder, type ParsedWeek } from './ocr'
import type { Poi } from './types'

// Representative OCR output (layouts paraphrased; amounts and names are test fixtures).
const DD_ORDER = `9:41
< Delivery details
Chipotle Mexican Grill
Dec 14, 6:42 PM
DoorDash pay $4.50
Customer tip $6.00
Total $10.50
4.3 mi · 24 min`

const UE_TRIP = `Trip details
Wed, Dec 16 · 12:15 PM
Pickup: McDonald's
Duration 22 min 10 sec
Distance 5.4 mi
Fare S5.21
Tip $4.00
Your earnings $9.21`

const DD_WEEK = `Earnings
Dec 8 - Dec 14
$512.34
DoorDash pay $301.20
Customer tips $211.14
Active time 18 hr 32 min
Dash time 25 hr 5 min
54 deliveries`

const UE_WEEK = `Weekly earnings
Dec 8 – Dec 15
Total $688.90
Online 26h 40m
Trips 61
Tips $250.10`

const known: Poi[] = [{ id: 'n1', kind: 'food', lat: 34.1, lon: -117.4, name: 'In-N-Out Burger' }]
const taken = new Date(2026, 11, 16, 13, 0)

describe('screenshot parsing', () => {
  it('cleans common OCR slips', () => {
    expect(cleanText('Fare S5.21')).toBe('Fare $5.21')
    expect(cleanText('Total $1O.50')).toBe('Total $10.50')
  })
  it('detects the platform', () => {
    expect(detectPlatform(DD_ORDER)).toBe('doordash')
    expect(detectPlatform(UE_TRIP)).toBe('ubereats')
  })
  it('reads a DoorDash completed order', () => {
    const p = parseScreenshot(DD_ORDER, { taken }) as ParsedOrder
    expect(p).toMatchObject({ kind: 'order', platform: 'doordash', ts: '2026-12-14T18:42', restaurant: 'Chipotle Mexican Grill', total: 10.5, base: 4.5, tip: 6, miles: 4.3, minutes: 24 })
    expect(p.confidence).toBeGreaterThanOrEqual(80)
  })
  it('reads an Uber Eats trip', () => {
    const p = parseScreenshot(UE_TRIP, { taken }) as ParsedOrder
    expect(p).toMatchObject({ kind: 'order', platform: 'ubereats', ts: '2026-12-16T12:15', restaurant: "McDonald's", total: 9.21, base: 5.21, tip: 4, miles: 5.4, minutes: 22 })
  })
  it('reads a DoorDash weekly summary', () => {
    const p = parseScreenshot(DD_WEEK, { taken }) as ParsedWeek
    expect(p).toMatchObject({ kind: 'week', platform: 'doordash', start: '2026-12-08', end: '2026-12-14', total: 512.34, tips: 211.14, deliveries: 54, activeMinutes: 1112, onlineMinutes: 1505 })
  })
  it('reads an Uber Eats weekly summary', () => {
    const p = parseScreenshot(UE_WEEK, { taken }) as ParsedWeek
    expect(p).toMatchObject({ kind: 'week', platform: 'ubereats', start: '2026-12-08', end: '2026-12-15', total: 688.9, tips: 250.1, deliveries: 61, onlineMinutes: 1600 })
  })
  it('matches restaurant names to real nearby places', () => {
    const p = parseScreenshot('In-N-Out Burger\nTotal $8.25\nCustomer tip $3.00\nDoorDash pay $5.25', { taken, known }) as ParsedOrder
    expect(p.restaurant).toBe('In-N-Out Burger')
  })
  it('falls back to the screenshot time and flags missing fields', () => {
    const p = parseScreenshot('Total $7.00', { taken }) as ParsedOrder
    expect(p.ts).toBe('2026-12-16T13:00')
    expect(p.notes).toContain('Restaurant not found')
  })
  it('treats a December screenshot read in January as last year', () => {
    const p = parseScreenshot(DD_ORDER, { taken: new Date(2027, 0, 3, 9, 0) }) as ParsedOrder
    expect(p.ts.startsWith('2026-12-14')).toBe(true)
  })
})

describe('image prep', () => {
  it('turns light-gray-on-white text black and flips dark screens', async () => {
    const { binarize } = await import('./ocr')
    const light = [255, 255, 255, 255, 150, 150, 150, 255, 255, 255, 255, 255] // white, gray text, white
    binarize(light)
    expect([light[0], light[4], light[8]]).toEqual([255, 0, 255])
    const dark = [0, 0, 0, 255, 150, 150, 150, 255, 0, 0, 0, 255, 255, 255, 255, 255] // black bg, gray + white text
    binarize(dark)
    expect([dark[0], dark[4], dark[8], dark[12]]).toEqual([255, 0, 255, 0])
  })
})

describe('date vs range', () => {
  it('does not mistake "Dec 16 - 12:15 PM" for a date range', () => {
    const p = parseScreenshot('Trip details\nWed, Dec 16 - 12:15 PM\nPickup McDonald\'s\nFare $5.21\nTip $4.00\nYour earnings $9.21', { taken })
    expect(p.kind).toBe('order')
    expect((p as ParsedOrder).ts).toBe('2026-12-16T12:15')
  })
})
