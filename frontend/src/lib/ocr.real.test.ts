import { expect, it } from 'vitest'
import { parseScreenshot } from './ocr'
import sample from './ocr.fixture.json'
it('parses real OCR output', () => {
  const taken = new Date(2026, 11, 16, 13, 0)
  const r = Object.fromEntries(Object.entries(sample as Record<string, string>).map(([k, v]) => [k, parseScreenshot(v, { taken })]))
  expect(r['dd_order.png']).toMatchObject({ restaurant: 'Chipotle Mexican Grill', total: 10.5, tip: 6, ts: '2026-12-14T18:42' })
  expect(r['ue_trip.png']).toMatchObject({ platform: 'ubereats', restaurant: "McDonald's", ts: '2026-12-16T12:15', total: 9.21, tip: 4, miles: 5.4, minutes: 22 })
  expect(r['dd_week.png']).toMatchObject({ kind: 'week', total: 512.34, deliveries: 54, activeMinutes: 1112 })
})
