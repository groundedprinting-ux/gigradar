/**
 * Optional private accounts (Supabase free tier). The app stays local-first: everything is saved on
 * the phone immediately, then synced to the signed-in user's own rows (row-level security means
 * nobody else, not even a friend using the same app, can read them).
 */
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { addTombstone, load, newUid, onLocalChange, save, type Synced } from './store'

const TABLES = { shifts: 'shift', deliveries: 'delivery', events: 'event' } as const
type TableName = keyof typeof TABLES

interface Config { supabaseUrl: string; supabaseAnonKey: string }
let cfg: Promise<Config | null> | null = null
let client: SupabaseClient | null = null

export async function accountConfig(): Promise<Config | null> {
  cfg ??= fetch(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => (j?.supabaseUrl && j?.supabaseAnonKey ? j : null))
    .catch(() => null)
  return cfg
}

/** Tests only: inject a fake client. */
export function __setClient(c: SupabaseClient | null) { client = c; cfg = Promise.resolve(c ? { supabaseUrl: 'x', supabaseAnonKey: 'x' } : null) }

export async function supa(): Promise<SupabaseClient | null> {
  if (client) return client
  const c = await accountConfig()
  if (!c) return null
  const { createClient } = await import('@supabase/supabase-js')
  client = createClient(c.supabaseUrl, c.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'gigradar-auth' } })
  return client
}

export async function getSession(): Promise<Session | null> {
  const s = await supa()
  if (!s) return null
  return (await s.auth.getSession()).data.session
}

export async function signUp(email: string, password: string) {
  const s = await supa(); if (!s) throw new Error('Accounts are not set up yet')
  const { data, error } = await s.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + import.meta.env.BASE_URL } })
  if (error) throw error
  return { needsConfirm: !data.session }
}
export async function signIn(email: string, password: string) {
  const s = await supa(); if (!s) throw new Error('Accounts are not set up yet')
  const { error } = await s.auth.signInWithPassword({ email, password })
  if (error) throw error
}
export async function resetPassword(email: string) {
  const s = await supa(); if (!s) throw new Error('Accounts are not set up yet')
  const { error } = await s.auth.resetPasswordForEmail(email, { redirectTo: location.origin + import.meta.env.BASE_URL })
  if (error) throw error
}
export async function signOut() {
  const s = await supa()
  await s?.auth.signOut()
}

// ------------------------------------------------------------------ sync
interface Remote { kind: string; uid: string; data: Record<string, unknown>; deleted: boolean; updated_at: string }
export interface SyncResult { pushed: number; pulled: number; at: number }

/** Before the first sync on this phone for an account, decide what happens to data already here. */
export async function localOwner(): Promise<string | null> { return load<string | null>('sync:owner', null) }

let running: Promise<SyncResult> | null = null
export function sync(): Promise<SyncResult> {
  running ??= doSync().finally(() => { running = null })
  return running
}

async function doSync(): Promise<SyncResult> {
  const s = await supa()
  const session = await getSession()
  if (!s || !session) throw new Error('Not signed in')
  const uidUser = session.user.id
  await save('sync:owner', uidUser)
  const lastPush = await load<number>('sync:lastPush', 0)
  const lastPull = await load<string>('sync:lastPull', '1970-01-01T00:00:00Z')
  const started = Date.now()

  // ---- push local changes
  const up: Remote[] = []
  for (const [name, kind] of Object.entries(TABLES) as [TableName, string][]) {
    for (const r of await load<Synced[]>(`t:${name}`, [])) {
      if (!r.uid) continue
      if ((r.updated_at ?? 0) > lastPush) { const { id: _id, ...data } = r; up.push({ kind, uid: r.uid, data, deleted: false, updated_at: new Date(r.updated_at ?? started).toISOString() }) }
    }
    for (const [uid, t] of Object.entries(await load<Record<string, number>>(`del:${name}`, {})))
      if (t > lastPush) up.push({ kind, uid, data: {}, deleted: true, updated_at: new Date(t).toISOString() })
  }
  for (const key of ['settings', 'prefs']) {
    const m = await load<number>(`mtime:${key}`, 0)
    if (m > lastPush) up.push({ kind: key === 'settings' ? 'settings' : 'prefs', uid: 'me', data: await load<Record<string, unknown>>(key, {}), deleted: false, updated_at: new Date(m).toISOString() })
  }
  for (let i = 0; i < up.length; i += 500) {
    const { error } = await s.from('records').upsert(up.slice(i, i + 500).map((r) => ({ ...r, user_id: uidUser })), { onConflict: 'user_id,kind,uid' })
    if (error) throw new Error(error.message)
  }

  // ---- pull remote changes (from this or other devices)
  let pulled = 0
  let maxSeen = lastPull
  for (let page = 0; ; page++) {
    const { data, error } = await s.from('records').select('kind,uid,data,deleted,updated_at').gt('updated_at', lastPull)
      .order('updated_at', { ascending: true }).range(page * 1000, page * 1000 + 999)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as Remote[]
    pulled += await applyRemote(rows)
    for (const r of rows) if (r.updated_at > maxSeen) maxSeen = r.updated_at
    if (rows.length < 1000) break
  }
  await save('sync:lastPush', started)
  await save('sync:lastPull', maxSeen)
  await save('sync:at', Date.now())
  return { pushed: up.length, pulled, at: Date.now() }
}

async function applyRemote(rows: Remote[]): Promise<number> {
  let n = 0
  const byTable = new Map<TableName, Remote[]>()
  for (const r of rows) {
    if (r.kind === 'settings' || r.kind === 'prefs') {
      const key = r.kind
      const localM = await load<number>(`mtime:${key}`, 0)
      if (Date.parse(r.updated_at) >= localM) { await save(key, r.data); await save(`mtime:${key}`, Date.parse(r.updated_at)); n++ }
      continue
    }
    const t = (Object.entries(TABLES).find(([, k]) => k === r.kind)?.[0]) as TableName | undefined
    if (t) byTable.set(t, [...(byTable.get(t) ?? []), r])
  }
  for (const [t, list] of byTable) {
    const local = await load<Synced[]>(`t:${t}`, [])
    const idx = new Map(local.map((r, i) => [r.uid, i]))
    let seq = await load<number>(`seq:${t}`, 0)
    const dels = await load<Record<string, number>>(`del:${t}`, {})
    for (const r of list) {
      const ts = Date.parse(r.updated_at)
      const i = idx.get(r.uid)
      if (r.deleted) {
        if (i != null && (local[i].updated_at ?? 0) <= ts) { local.splice(i, 1); idx.clear(); local.forEach((x, j) => idx.set(x.uid, j)); n++ }
        continue
      }
      if (dels[r.uid] && dels[r.uid] >= ts) continue // deleted here more recently
      if (i == null) { local.push({ ...(r.data as Synced), id: ++seq, uid: r.uid, updated_at: ts }); idx.set(r.uid, local.length - 1); n++ }
      else if ((local[i].updated_at ?? 0) < ts) { local[i] = { ...(r.data as Synced), id: local[i].id, uid: r.uid, updated_at: ts }; n++ }
    }
    await save(`t:${t}`, local)
    await save(`seq:${t}`, seq)
  }
  return n
}

/** Wipe this phone's synced data (e.g. before a different person signs in on it). */
export async function clearLocalAccountData() {
  for (const t of Object.keys(TABLES)) { await save(`t:${t}`, []); await save(`del:${t}`, {}) }
  for (const k of ['prefs', 'sync:owner', 'sync:lastPush', 'sync:lastPull', 'sync:at', 'mtime:settings', 'mtime:prefs']) await save(k, k === 'prefs' ? {} : null)
  await save('sync:lastPush', 0)
}

/** Re-sync shortly after any local change while signed in. */
let timer: ReturnType<typeof setTimeout> | null = null
export function startAutoSync(onDone: (r: SyncResult | Error) => void) {
  const kick = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(async () => {
      if (!navigator.onLine || !(await getSession())) return
      try { onDone(await sync()) } catch (e) { onDone(e as Error) }
    }, 2500)
  }
  const off = onLocalChange(kick)
  window.addEventListener('online', kick)
  kick()
  return () => { off(); window.removeEventListener('online', kick) }
}

export { addTombstone, newUid }
