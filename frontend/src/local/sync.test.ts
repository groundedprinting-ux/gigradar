import { beforeEach, describe, expect, it } from 'vitest'
import { localApi } from './router'
import { __setClient, clearLocalAccountData, sync } from './sync'
import { save } from './store'

// In-memory stand-in for the Supabase table + auth (enough of the client API that sync uses).
function fakeSupabase(userId: string) {
  const rows = new Map<string, Record<string, unknown>>()
  const client = {
    rows,
    auth: { getSession: async () => ({ data: { session: { user: { id: userId, email: 'me@example.com' } } } }), onAuthStateChange: () => ({}) },
    from: () => ({
      upsert: async (list: Record<string, unknown>[]) => { for (const r of list) rows.set(`${r.user_id}|${r.kind}|${r.uid}`, { ...r }); return { error: null } },
      select: () => {
        let since = ''
        const q = {
          gt: (_c: string, v: string) => { since = v; return q },
          order: () => q,
          range: async (a: number, b: number) => ({ error: null, data: [...rows.values()].filter((r) => r.user_id === userId && String(r.updated_at) > since)
            .sort((x, y) => String(x.updated_at).localeCompare(String(y.updated_at))).slice(a, b + 1) }),
        }
        return q
      },
    }),
  }
  return client
}

describe('account sync', () => {
  beforeEach(async () => { await clearLocalAccountData(); await save('sync:lastPull', null) })

  it('backs up, restores on a fresh phone, and syncs deletes', async () => {
    const fake = fakeSupabase('user-1')
    __setClient(fake as never)
    await localApi('POST', '/api/shifts', { date: '2026-12-15', start_time: '17:00', end_time: '21:00', earnings: 90, tips: 40, miles: 55 })
    const { id } = (await localApi('POST', '/api/deliveries', { ts: '2026-12-15T18:10', restaurant_name: 'Chipotle', payout: 4.5, tip: 6 })) as { id: number }
    await localApi('PUT', '/api/settings', { mpg: 33 })
    const r1 = await sync()
    expect(r1.pushed).toBe(3)
    expect(fake.rows.size).toBe(3)

    // "New phone": empty local storage, same account → everything comes back.
    await clearLocalAccountData()
    await save('sync:lastPull', null)
    await save('settings', {})
    const r2 = await sync()
    expect(r2.pulled).toBe(3)
    const h = (await localApi('GET', '/api/history')) as { shifts: unknown[]; deliveries: { uid: string; restaurant_name: string }[] }
    expect(h.shifts).toHaveLength(1)
    expect(h.deliveries[0].restaurant_name).toBe('Chipotle')
    expect(((await localApi('GET', '/api/settings')) as { mpg: number }).mpg).toBe(33)

    // Delete here → tombstone goes up → marked deleted in the account.
    const local = (await localApi('GET', '/api/deliveries')) as { id: number; uid: string }[]
    await localApi('DELETE', `/api/deliveries/${local[0].id}`)
    await sync()
    expect([...fake.rows.values()].find((x) => x.uid === local[0].uid)?.deleted).toBe(true)
    void id
  })

  it("never shows one person's rows to another account", async () => {
    const a = fakeSupabase('user-a')
    __setClient(a as never)
    await localApi('POST', '/api/deliveries', { ts: '2026-12-15T18:10', restaurant_name: 'Taco', payout: 3, tip: 2 })
    await sync()
    // Friend signs in on their own phone: their (empty) account pulls nothing of user-a's.
    const b = Object.assign(fakeSupabase('user-b'), {})
    b.rows.clear(); for (const [k, v] of a.rows) b.rows.set(k, v) // same server table
    await clearLocalAccountData(); await save('sync:lastPull', null)
    __setClient(b as never)
    const r = await sync()
    expect(r.pulled).toBe(0)
  })
})
