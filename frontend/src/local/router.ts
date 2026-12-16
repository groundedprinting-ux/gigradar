/** Phone-only mode: answers the app's /api/* calls on the device, with no server. */
import type { Delivery, LocalEvent, Settings, Shift } from '../lib/types'
import * as src from './sources'
import { DEFAULT_SETTINGS, insert, insertMany, load, removeRow, saveSynced, table, updateRow, wipe } from './store'
import * as tr from './tracker'

export class LocalError extends Error { constructor(public status: number, msg: string) { super(msg) } }

export async function getSettings(): Promise<Settings> {
  const s = await load<Partial<Settings>>('settings', {})
  return { ...(DEFAULT_SETTINGS as Settings), ...s }
}

async function history() {
  const shifts = await table<Shift>('shifts'), deliveries = await table<Delivery>('deliveries')
  return { shifts, deliveries, restaurants: tr.restaurantStats(deliveries) }
}

const sortDesc = <T,>(xs: T[], k: (x: T) => string) => [...xs].sort((a, b) => k(b).localeCompare(k(a)))

export async function localApi(method: string, path: string, body?: unknown): Promise<unknown> {
  const url = new URL(path, 'https://local.invalid')
  const p = url.pathname, q = url.searchParams
  const seg = p.split('/').filter(Boolean) // ['api', ...]
  try {
    if (p === '/api/health') return { ok: true, mode: 'phone' }
    if (p === '/api/settings') {
      if (method === 'PUT') { const cur = await getSettings(); const next = { ...cur }; for (const [k, v] of Object.entries(body as object)) if (k in DEFAULT_SETTINGS) (next as Record<string, unknown>)[k] = v; await saveSynced('settings', next); return next }
      return getSettings()
    }
    if (p === '/api/area') {
      const s = await getSettings()
      return src.getArea(+q.get('lat')!, +q.get('lon')!, +(q.get('radius_mi') ?? s.radius_mi), (s as Settings & { weather_primary?: 'nws' }).weather_primary ?? 'open-meteo')
    }
    if (p === '/api/route-table') {
      const b = body as { origin: number[]; destinations: number[][] }
      return src.routeTable(b.origin, b.destinations, (await getSettings()).routing_enabled)
    }
    if (seg[1] === 'geocode' && seg[2] === 'zip') {
      try { return await src.zipLookup(decodeURIComponent(seg[3])) } catch (e) { throw new LocalError(404, (e as Error).message) }
    }
    if (p === '/api/city') { try { return await src.getCityBoundary(+q.get('lat')!, +q.get('lon')!) } catch (e) { throw new LocalError(503, (e as Error).message) } }
    if (p === '/api/geocode/reverse') { try { return await src.reverse(+q.get('lat')!, +q.get('lon')!) } catch { return { label: null } } }
    if (p === '/api/history') return history()
    if (p === '/api/stats') { const h = await history(); return tr.stats(h.shifts, h.deliveries, await getSettings()) }
    if (p === '/api/sources/status') return { usage_today: await src.usageToday() }

    for (const [name, validate, order] of [['shifts', tr.validateShift, (x: Shift) => `${x.date}${x.start_time ?? ''}`], ['deliveries', tr.validateDelivery, (x: Delivery) => x.ts]] as const) {
      if (seg[1] !== name) continue
      const id = seg[2] ? Number(seg[2]) : null
      if (method === 'GET') return sortDesc(await table(name), order as (x: unknown) => string).slice(0, Number(q.get('limit') ?? 1000))
      if (method === 'POST') return { id: await insert(name, (validate as (r: Record<string, unknown>) => object)(body as Record<string, unknown>)) }
      if (method === 'PUT' && id) { await updateRow(name, id, (validate as (r: Record<string, unknown>) => object)(body as Record<string, unknown>)); return { ok: true } }
      if (method === 'DELETE' && id) { await removeRow(name, id); return { ok: true } }
    }

    if (seg[1] === 'restaurants' && seg[2] === 'prefs') {
      const prefs = await load<Record<string, { osm_id: string; name?: string; status: string }>>('prefs', {})
      if (method === 'GET') return Object.values(prefs)
      const id = decodeURIComponent(seg[3])
      if (method === 'PUT') {
        const b = body as { status: string; name?: string }
        if (b.status !== 'favorite' && b.status !== 'avoid') throw new LocalError(422, 'status must be favorite or avoid')
        prefs[id] = { osm_id: id, name: b.name, status: b.status }
      } else delete prefs[id]
      await saveSynced('prefs', prefs); return { ok: true }
    }

    if (seg[1] === 'events') {
      if (method === 'GET') return { events: sortDesc(await table<LocalEvent>('events'), (e) => e.start_ts), feeds: [] }
      if (method === 'POST') {
        const b = body as LocalEvent
        if (!b.title || !b.start_ts) throw new LocalError(422, 'title and start time are required')
        return { id: await insert('events', { ...b, source: 'manual' }) }
      }
      if (method === 'DELETE') { await removeRow('events', Number(seg[2])); return { ok: true } }
    }
    if (seg[1] === 'event-feeds') throw new LocalError(422, 'Calendar feeds need the optional PC server: most calendar sites block phone browsers from reading them. Add events manually instead.')

    if (seg[1] === 'import') {
      const kind = seg[2] as 'shifts' | 'deliveries'
      const f = (body as FormData).get('file') as File
      if (f.size > 10e6) throw new LocalError(413, 'CSV too large (10 MB max)')
      const r = tr.importCsv(kind, await f.text())
      await insertMany(kind, r.rows as never[])
      return { imported: r.rows.length, errors: r.errors.slice(0, 50), error_count: r.errors.length, columns_used: r.columns_used }
    }
    if (p === '/api/data' && method === 'DELETE') { await wipe(q.get('scope') === 'all' ? 'all' : 'history'); return { ok: true } }
    throw new LocalError(404, `No local handler for ${method} ${p}`)
  } catch (e) {
    if (e instanceof tr.ValidationError) throw new LocalError(422, e.message)
    throw e
  }
}

/** Files offered for download in phone-only mode. */
export async function localFile(path: string): Promise<Blob> {
  const csv = (t: string) => new Blob([t], { type: 'text/csv' })
  if (path.includes('/template/')) {
    const kind = path.includes('shifts') ? tr.SHIFT_COLS : tr.DELIVERY_COLS
    return csv(kind.join(',') + '\n')
  }
  if (path.endsWith('shifts.csv')) return csv(tr.toCsv('shifts', await table('shifts')))
  if (path.endsWith('deliveries.csv')) return csv(tr.toCsv('deliveries', await table('deliveries')))
  // Full backup as one JSON file (restorable).
  const dump = { app: 'GigRadar', exported_at: new Date().toISOString(), settings: await getSettings(), shifts: await table('shifts'), deliveries: await table('deliveries'),
    events: await table('events'), prefs: await load('prefs', {}) }
  return new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' })
}

export async function restoreBackup(text: string): Promise<string> {
  const d = JSON.parse(text)
  if (d.app !== 'GigRadar') throw new Error('Not a GigRadar backup file')
  if (d.settings) await saveSynced('settings', d.settings)
  for (const t of ['shifts', 'deliveries', 'events']) if (Array.isArray(d[t])) { const have = new Set((await table<{ uid?: string }>(t)).map((r) => r.uid)); await insertMany(t, d[t].filter((r: { uid?: string }) => !r.uid || !have.has(r.uid)).map(({ id: _id, ...r }: { id?: number }) => r)) }
  if (d.prefs) await saveSynced('prefs', d.prefs)
  return `Restored ${d.shifts?.length ?? 0} shifts and ${d.deliveries?.length ?? 0} deliveries.`
}
