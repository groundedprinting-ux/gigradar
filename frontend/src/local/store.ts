/** On-device storage (IndexedDB). Phone-only mode keeps every record on this phone. */
import { createStore, get, set } from 'idb-keyval'

const data = createStore('gigradar-data', 'kv')
const cache = createStore('gigradar-cache', 'kv')

export const DEFAULT_SETTINGS = {
  fuel_price: 4.9, mpg: 28, maintenance_per_mile: 0.12, min_hourly: 22, min_per_mile: 1.5, target_hourly: 22,
  max_hours_per_day: 10, radius_mi: 10,
  home: { lat: 34.0922, lon: -117.435, label: 'Fontana, CA' },
  weights: { restaurant_density: 20, time_of_day: 25, open_restaurants: 15, population: 10, weather: 10, events: 5, history: 15 },
  tiles: { provider: 'osm', carto_key: '' },
  routing_enabled: true,
  city_lock: true,
}

export async function load<T>(key: string, fallback: T): Promise<T> {
  try { return ((await get(key, data)) as T | undefined) ?? fallback } catch { return fallback }
}
export async function save(key: string, value: unknown): Promise<void> {
  await set(key, value, data)
}

/**
 * Rows kept as one array per table (personal-scale data). Every row carries a permanent `uid`
 * and an `updated_at` (ms) so it can be synced to the user's account; deletions leave a tombstone.
 */
export interface Synced { id?: number; uid?: string; updated_at?: number }
export const newUid = () => (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`)

const listeners = new Set<() => void>()
/** Called after any local change (used to trigger a background sync). */
export const onLocalChange = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) }
const changed = () => listeners.forEach((f) => { try { f() } catch { /* ignore */ } })

export async function table<T extends Synced>(name: string): Promise<T[]> {
  const rows = await load<T[]>(`t:${name}`, [])
  // Older rows (before sync existed) get their uid lazily.
  if (rows.some((r) => !r.uid)) {
    for (const r of rows) { r.uid ??= newUid(); r.updated_at ??= Date.now() }
    await save(`t:${name}`, rows)
  }
  return rows
}
export async function insert<T extends Synced>(name: string, row: T): Promise<number> {
  const rows = await table<T>(name)
  const id = (await load<number>(`seq:${name}`, 0)) + 1
  rows.push({ ...row, id, uid: row.uid ?? newUid(), updated_at: Date.now() })
  await save(`t:${name}`, rows)
  await save(`seq:${name}`, id)
  changed()
  return id
}
export async function insertMany<T extends Synced>(name: string, list: T[]): Promise<void> {
  const rows = await table<T>(name)
  let id = await load<number>(`seq:${name}`, 0)
  for (const r of list) rows.push({ ...r, id: ++id, uid: r.uid ?? newUid(), updated_at: r.updated_at ?? Date.now() })
  await save(`t:${name}`, rows)
  await save(`seq:${name}`, id)
  changed()
}
export async function updateRow<T extends Synced>(name: string, id: number, row: T): Promise<void> {
  const rows = await table<T>(name)
  await save(`t:${name}`, rows.map((r) => (r.id === id ? { ...row, id, uid: r.uid, updated_at: Date.now() } : r)))
  changed()
}
export async function removeRow(name: string, id: number): Promise<void> {
  const rows = await table<Synced>(name)
  const gone = rows.find((r) => r.id === id)
  await save(`t:${name}`, rows.filter((r) => r.id !== id))
  if (gone?.uid) await addTombstone(name, gone.uid)
  changed()
}
export async function addTombstone(name: string, uid: string) {
  const t = await load<Record<string, number>>(`del:${name}`, {})
  t[uid] = Date.now()
  await save(`del:${name}`, t)
}
/** Settings/prefs saves also count as changes to sync. */
export async function saveSynced(key: string, value: unknown) {
  await save(key, value)
  await save(`mtime:${key}`, Date.now())
  changed()
}

// ----------------------------------------------------------------- cache with TTL + stale fallback
interface Entry { data: unknown; fetchedAt: number; expiresAt: number; source: string; bbox?: number[] }
export async function cacheGet(key: string): Promise<Entry | undefined> {
  try { return (await get(key, cache)) as Entry | undefined } catch { return undefined }
}
export async function cachePut(key: string, source: string, value: unknown, ttlMs: number, bbox?: number[]) {
  try { await set(key, { data: value, fetchedAt: Date.now(), expiresAt: Date.now() + ttlMs, source, bbox }, cache) } catch { /* storage full */ }
}
export async function cacheIndex(prefix: string): Promise<{ key: string; e: Entry }[]> {
  const idx = await load<string[]>(`idx:${prefix}`, [])
  const out: { key: string; e: Entry }[] = []
  for (const k of idx) { const e = await cacheGet(k); if (e) out.push({ key: k, e }) }
  return out
}
export async function cacheIndexAdd(prefix: string, key: string) {
  const idx = await load<string[]>(`idx:${prefix}`, [])
  if (!idx.includes(key)) { idx.push(key); await save(`idx:${prefix}`, idx.slice(-20)) }
}

export async function wipe(scope: 'history' | 'all') {
  const { clear } = await import('idb-keyval')
  if (scope === 'all') { await clear(data); await clear(cache); changed(); return }
  for (const t of ['shifts', 'deliveries']) {
    for (const r of await table<Synced>(t)) if (r.uid) await addTombstone(t, r.uid)
    await save(`t:${t}`, [])
  }
  changed()
}

/** Ask the browser not to evict our data (important on iPhone; works best once installed to Home Screen). */
export async function requestPersistence(): Promise<boolean> {
  try { return (await navigator.storage?.persist?.()) ?? false } catch { return false }
}
