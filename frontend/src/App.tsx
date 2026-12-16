import { CalendarClock, Calculator, DollarSign, Home, Map, Settings, Utensils } from 'lucide-react'
import { useState } from 'react'
import { Btn, inputCls } from './components/ui'
import { setToken } from './lib/api'
import { AppProvider, useApp } from './lib/store'
import Dashboard from './pages/Dashboard'
import Earnings from './pages/Earnings'
import MapPage from './pages/MapPage'
import Restaurants from './pages/Restaurants'
import Schedule from './pages/Schedule'
import SettingsPage from './pages/SettingsPage'
import Tools from './pages/Tools'

const TABS = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'map', label: 'Map', icon: Map },
  { id: 'schedule', label: 'Schedule', icon: CalendarClock },
  { id: 'restaurants', label: 'Food', icon: Utensils },
  { id: 'earnings', label: 'Earnings', icon: DollarSign },
  { id: 'tools', label: 'Tools', icon: Calculator },
  { id: 'settings', label: 'Settings', icon: Settings },
] as const

function TokenGate() {
  const [t, setT] = useState('')
  return (
    <div className="mx-auto mt-24 max-w-sm space-y-3 p-6">
      <h1 className="text-2xl font-bold">GigRadar</h1>
      <p className="text-sm text-white/60">This server is protected. Enter the access token you set in GIGRADAR_TOKEN.</p>
      <input className={inputCls} type="password" value={t} onChange={(e) => setT(e.target.value)} />
      <Btn className="w-full" onClick={() => { setToken(t); location.reload() }}>Unlock</Btn>
    </div>
  )
}

function Shell() {
  const { authNeeded, online } = useApp()
  const [tab, setTab] = useState<string>('home')
  if (authNeeded) return <TokenGate />
  return (
    <div className="mx-auto min-h-dvh max-w-5xl pb-24" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <header className="flex items-center justify-between px-4 py-3">
        <div className="flex items-center gap-2"><img src={`${import.meta.env.BASE_URL}icon-192.png`} alt="" className="h-7 w-7 rounded-lg" /><span className="text-lg font-extrabold tracking-tight">GigRadar</span></div>
        <span className={`text-xs ${online ? 'text-white/40' : 'text-red-300'}`}>{online ? 'Predictions, not live app data' : 'Offline — showing saved data'}</span>
      </header>
      <main className="px-3">
        {tab === 'home' && <Dashboard go={setTab} />}
        {tab === 'map' && <MapPage />}
        {tab === 'schedule' && <Schedule />}
        {tab === 'restaurants' && <Restaurants />}
        {tab === 'earnings' && <Earnings />}
        {tab === 'tools' && <Tools />}
        {tab === 'settings' && <SettingsPage />}
      </main>
      <nav className="fixed inset-x-0 bottom-0 z-[1000] border-t border-white/10 bg-black/95 backdrop-blur" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="mx-auto flex max-w-5xl">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button key={id} onClick={() => { setTab(id); window.scrollTo(0, 0) }} className={`flex flex-1 flex-col items-center gap-0.5 py-2.5 text-[10px] ${tab === id ? 'text-white' : 'text-white/40'}`}>
              <Icon size={21} strokeWidth={tab === id ? 2.4 : 1.8} />{label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  )
}

export default function App() {
  return <AppProvider><Shell /></AppProvider>
}
