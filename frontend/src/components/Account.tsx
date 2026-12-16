import { useEffect, useState } from 'react'
import { LOCAL } from '../lib/api'
import { useApp } from '../lib/store'
import { Btn, inputCls } from './ui'

type Mode = 'signin' | 'signup' | 'reset'

export default function Account() {
  const { syncState, reloadAll, history } = useApp()
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [email, setEmail] = useState('')
  const [user, setUser] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<Mode>('signin')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [ask, setAsk] = useState<null | { count: number }>(null)

  useEffect(() => {
    if (!LOCAL) { setConfigured(false); return }
    ;(async () => {
      const m = await import('../local/sync')
      setConfigured(!!(await m.accountConfig()))
      const s = await m.getSession()
      setUser(s?.user.email ?? null)
    })()
  }, [syncState.signedIn])

  const afterSignIn = async () => {
    const m = await import('../local/sync')
    const s = await m.getSession()
    if (!s) return
    setUser(s.user.email ?? null)
    const owner = await m.localOwner()
    const localCount = (history?.shifts.length ?? 0) + (history?.deliveries.length ?? 0)
    if (owner && owner !== s.user.id) await m.clearLocalAccountData() // another person's data was on this phone
    else if (!owner && localCount > 0) { setAsk({ count: localCount }); return }
    await runSync()
  }

  const runSync = async () => {
    setBusy(true); setMsg(null)
    try {
      const m = await import('../local/sync')
      const r = await m.sync()
      await reloadAll()
      setMsg(`Synced · ${r.pushed} sent, ${r.pulled} received`)
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Sync failed') } finally { setBusy(false) }
  }

  const submit = async () => {
    setBusy(true); setMsg(null)
    try {
      const m = await import('../local/sync')
      if (mode === 'reset') { await m.resetPassword(email); setMsg('Check your email for a reset link.'); return }
      if (password.length < 8) throw new Error('Use at least 8 characters for the password')
      if (mode === 'signup') {
        const r = await m.signUp(email, password)
        if (r.needsConfirm) { setMsg('Check your email and tap the confirmation link, then sign in here.'); setMode('signin'); return }
      } else await m.signIn(email, password)
      setPassword('')
      await afterSignIn()
    } catch (e) {
      const t = e instanceof Error ? e.message : 'Something went wrong'
      setMsg(/Invalid login/i.test(t) ? 'Wrong email or password.' : /not confirmed/i.test(t) ? 'Confirm your email first (check your inbox).' : t)
    } finally { setBusy(false) }
  }

  const signOut = async () => {
    if (!window.confirm('Sign out? Your data stays in your account and is removed from this phone.')) return
    const m = await import('../local/sync')
    try { await m.sync() } catch { /* best effort */ }
    await m.signOut()
    await m.clearLocalAccountData()
    setUser(null)
    await reloadAll()
  }

  if (configured === null) return null
  return (
    <section className="space-y-3 border-t border-white/[.08] pt-4">
      <h2 className="text-[13px] text-white/45">Account</h2>
      {!configured ? (
        <p className="text-[13px] text-white/50">Accounts aren’t switched on for this app yet. Your data is saved on this phone only.</p>
      ) : user ? (
        <div className="space-y-3">
          <div>
            <div className="text-[17px] font-light">{user}</div>
            <div className="text-[12px] text-white/40">
              {syncState.error ? <span className="text-red-400">{syncState.error}</span> : syncState.at ? `Synced ${new Date(syncState.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Signed in'} · private to you
            </div>
          </div>
          <div className="flex gap-2">
            <Btn kind="ghost" className="flex-1" onClick={runSync} disabled={busy}>{busy ? 'Syncing…' : 'Sync now'}</Btn>
            <Btn kind="ghost" className="flex-1" onClick={signOut}>Sign out</Btn>
          </div>
        </div>
      ) : ask ? (
        <div className="space-y-3">
          <p className="text-[14px] text-white/75">This phone already has {ask.count} entries. Add them to your account?</p>
          <div className="flex gap-2">
            <Btn className="flex-1" onClick={async () => { setAsk(null); await runSync() }}>Add them</Btn>
            <Btn kind="ghost" className="flex-1" onClick={async () => { setAsk(null); const m = await import('../local/sync'); await m.clearLocalAccountData(); await runSync() }}>Start fresh</Btn>
          </div>
        </div>
      ) : (
        <form className="space-y-2.5" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <p className="text-[13px] text-white/50">Sign in to back up your earnings and use them on any phone. Each person’s data is private, so a friend can use the same app with their own account.</p>
          <input className={inputCls} type="email" autoComplete="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          {mode !== 'reset' && <input className={inputCls} type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />}
          <Btn type="submit" className="w-full" disabled={busy}>{busy ? 'One moment…' : mode === 'signup' ? 'Create account' : mode === 'reset' ? 'Send reset link' : 'Sign in'}</Btn>
          <div className="flex justify-between text-[13px] text-white/50">
            <button type="button" onClick={() => setMode(mode === 'signup' ? 'signin' : 'signup')}>{mode === 'signup' ? 'I have an account' : 'Create an account'}</button>
            <button type="button" onClick={() => setMode(mode === 'reset' ? 'signin' : 'reset')}>{mode === 'reset' ? 'Back to sign in' : 'Forgot password?'}</button>
          </div>
        </form>
      )}
      {msg && <div className="text-[13px] text-white/70">{msg}</div>}
    </section>
  )
}
