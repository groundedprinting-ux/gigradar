import { CalendarClock, DollarSign, Map, MoreHorizontal, Utensils } from 'lucide-react'
import { useState } from 'react'
import { Btn, inputCls, Segmented } from './components/ui'
import { setToken } from './lib/api'
import { AppProvider, useApp } from './lib/store'
import Earnings from './pages/Earnings'
import Home from './pages/Home'
import Restaurants from './pages/Restaurants'
import Schedule from './pages/Schedule'
import SettingsPage from './pages/SettingsPage'
import Tools from './pages/Tools'

const TABS = [
  { id: 'home', label: 'Drive', icon: Map },
  { id: 'schedule', label: 'Schedule', icon: CalendarClock },
  { id: 'earnings', label: 'Earnings', icon: DollarSign },
  { id: 'restaurants', label: 'Food', icon: Utensils },
  { id: 'more', label: 'More', icon: MoreHorizontal },
] as const

const TITLES: Record<string, string> = { schedule: 'When to drive', earnings: 'Earnings', restaurants: 'Restaurants', more: 'More' }

function TokenGate() {
  const [t, setT] = useState('')
  return (
    <div className="mx-auto mt-24 max-w-sm space-y-3 p-6">
      <h1 className="text-3xl font-black tracking-tight">GigRadar</h1>
      <p className="text-sm text-white/60">This server is protected. Enter the access token you set in GIGRADAR_TOKEN.</p>
      <input className={inputCls} type="password" value={t} onChange={(e) => setT(e.target.value)} />
      <Btn className="w-full" onClick={() => { setToken(t); location.reload() }}>Unlock</Btn>
    </div>
  )
}

function More() {
  const [view, setView] = useState<'tools' | 'settings'>('tools')
  return (
    <div className="space-y-4">
      <Segmented value={view} onChange={setView} options={[{ value: 'tools', label: 'Order & move tools' }, { value: 'settings', label: 'Settings' }]} />
      {view === 'tools' ? <Tools /> : <SettingsPage />}
    </div>
  )
}

function Shell() {
  const { authNeeded, online } = useApp()
  const [tab, setTab] = useState<string>('home')
  if (authNeeded) return <TokenGate />
  const go = (t: string) => { setTab(t === 'map' ? 'home' : t === 'tools' || t === 'settings' ? 'more' : t); window.scrollTo(0, 0) }
  return (
    <div className="min-h-dvh">
      {tab === 'home' ? <Home go={go} /> : (
        <div className="mx-auto max-w-3xl px-4 pb-28" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 14px)' }}>
          <header className="mb-4 flex items-end justify-between">
            <h1 className="text-[32px] font-black leading-none tracking-tight">{TITLES[tab]}</h1>
            {!online && <span className="rounded-full bg-red-500/15 px-2.5 py-1 text-xs font-semibold text-red-300">Offline</span>}
          </header>
          {tab === 'schedule' && <Schedule />}
          {tab === 'restaurants' && <Restaurants />}
          {tab === 'earnings' && <Earnings />}
          {tab === 'more' && <More />}
        </div>
      )}
      <nav className="fixed inset-x-0 bottom-0 z-[1000] border-t border-white/[.06] bg-black/90 backdrop-blur-xl" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="mx-auto flex h-16 max-w-3xl">
          {TABS.map(({ id, label, icon: Icon }) => {
            const on = tab === id
            return (
              <button key={id} onClick={() => go(id)} aria-current={on ? 'page' : undefined} className="flex flex-1 flex-col items-center justify-center gap-1">
                <span className={`flex h-8 w-14 items-center justify-center rounded-full transition ${on ? 'bg-white/12' : ''}`}><Icon size={22} strokeWidth={on ? 2.5 : 1.8} className={on ? 'text-white' : 'text-white/45'} /></span>
                <span className={`text-[11px] font-semibold ${on ? 'text-white' : 'text-white/45'}`}>{label}</span>
              </button>
            )
          })}
        </div>
      </nav>
    </div>
  )
}

export default function App() {
  return <AppProvider><Shell /></AppProvider>
}
