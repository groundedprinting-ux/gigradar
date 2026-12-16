import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import App from './App'
import { parseScreenshot, readImage } from './lib/ocr'
import './index.css'

// Pick up new versions automatically: check on launch and every 30 min, reload once the new one takes over.
registerSW({ immediate: true, onRegisteredSW: (_url, reg) => { if (reg) setInterval(() => reg.update(), 30 * 60 * 1000) } })
if ('serviceWorker' in navigator) {
  let reloaded = false
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload() } })
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)

// Diagnostics hook (used to verify screenshot reading on a real device).
;(window as unknown as Record<string, unknown>).__grTest = { parseScreenshot, readImage }
