import { del, get, set } from 'idb-keyval'
import { LocalError, localApi, localFile } from '../local/router'

/** Phone-only mode (default build): no server; everything runs on the device. Build with VITE_SERVER=1 for the PC server. */
export const LOCAL = import.meta.env.VITE_SERVER !== '1'

const TOKEN_KEY = 'gigradar_token'
export const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) ?? '' } catch { return '' } }
export const setToken = (t: string) => { try { localStorage.setItem(TOKEN_KEY, t) } catch { /* private mode */ } }

export class ApiError extends Error { constructor(public status: number, msg: string) { super(msg) } }

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (LOCAL) {
    try { return (await localApi(method, path, body)) as T } catch (e) {
      if (e instanceof LocalError) throw new ApiError(e.status, e.message)
      throw new ApiError(500, e instanceof Error ? e.message : String(e))
    }
  }
  const headers: Record<string, string> = {}
  const t = getToken()
  if (t) headers.Authorization = `Bearer ${t}`
  let payload: BodyInit | undefined
  if (body instanceof FormData) payload = body
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body) }
  const r = await fetch(path, { method, headers, body: payload })
  if (!r.ok) {
    let msg = r.statusText
    try { msg = (await r.json()).detail ?? msg } catch { /* not json */ }
    throw new ApiError(r.status, typeof msg === 'string' ? msg : JSON.stringify(msg))
  }
  const ct = r.headers.get('content-type') ?? ''
  return (ct.includes('json') ? r.json() : r.text()) as Promise<T>
}

export const api = {
  get: <T>(p: string) => req<T>('GET', p),
  post: <T>(p: string, b?: unknown) => req<T>('POST', p, b),
  put: <T>(p: string, b?: unknown) => req<T>('PUT', p, b),
  del: <T>(p: string) => req<T>('DELETE', p),
}

/** Download a file through fetch so the bearer token is sent. */
export async function download(path: string, filename: string) {
  if (LOCAL) { saveBlob(await localFile(path), filename); return }
  const headers: Record<string, string> = {}
  const t = getToken()
  if (t) headers.Authorization = `Bearer ${t}`
  const r = await fetch(path, { headers })
  if (!r.ok) throw new ApiError(r.status, r.statusText)
  saveBlob(await r.blob(), filename)
}

function saveBlob(blob: Blob, filename: string) {
  // iPhone: share sheet lets you save to Files / AirDrop / email; elsewhere a normal download.
  const file = new File([blob], filename, { type: blob.type })
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean }
  if (/iPhone|iPad/.test(navigator.userAgent) && nav.canShare?.({ files: [file] })) { navigator.share({ files: [file] }).catch(() => undefined); return }
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: filename })
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

// ------------------------------------------------------------------ offline support (IndexedDB)
export const snapshot = {
  save: (key: string, value: unknown) => set(`snap:${key}`, { value, savedAt: Date.now() }).catch(() => undefined),
  load: async <T>(key: string): Promise<{ value: T; savedAt: number } | undefined> => { try { return await get(`snap:${key}`) } catch { return undefined } },
  clear: (key: string) => del(`snap:${key}`).catch(() => undefined),
}

interface OutboxItem { path: string; body: unknown; queuedAt: number }

/** POST, or queue it in IndexedDB if the server is unreachable (e.g. no signal). */
export async function postOrQueue<T>(path: string, body: unknown): Promise<{ queued: boolean; result?: T }> {
  try {
    return { queued: false, result: await api.post<T>(path, body) }
  } catch (e) {
    if (e instanceof ApiError) throw e // server answered: a real validation error, do not queue
    const box = ((await get('outbox')) as OutboxItem[] | undefined) ?? []
    box.push({ path, body, queuedAt: Date.now() })
    await set('outbox', box)
    return { queued: true }
  }
}

export async function flushOutbox(): Promise<number> {
  const box = ((await get('outbox')) as OutboxItem[] | undefined) ?? []
  if (!box.length) return 0
  const left: OutboxItem[] = []
  let sent = 0
  for (const it of box) {
    try { await api.post(it.path, it.body); sent++ } catch (e) { if (!(e instanceof ApiError)) left.push(it) }
  }
  await set('outbox', left)
  return sent
}

export async function outboxCount(): Promise<number> {
  return (((await get('outbox')) as OutboxItem[] | undefined) ?? []).length
}
