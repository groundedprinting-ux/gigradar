import type { ReactNode } from 'react'
import { scoreColor, scoreWord } from '../lib/scoring'

export function Card({ title, right, children, className = '' }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`border-t border-white/[.08] pt-4 pb-2 ${className}`}>
      {(title || right) && (
        <header className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-[13px] font-medium text-white/45">{title}</h2>}
          {right}
        </header>
      )}
      {children}
    </section>
  )
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'good' | 'warn' | 'bad' }) {
  const c = tone === 'good' ? 'text-white' : tone === 'warn' ? 'text-yellow-400' : tone === 'bad' ? 'text-red-400' : 'text-white'
  return (
    <div className="min-w-0 py-1">
      <div className="text-[12px] text-white/45">{label}</div>
      <div className={`truncate text-[26px] font-light tracking-[-0.02em] tabular-nums ${c}`}>{value}</div>
      {sub && <div className="truncate text-xs text-white/40">{sub}</div>}
    </div>
  )
}

export function ScoreRing({ score, confidence, size = 88 }: { score: number; confidence: number; size?: number }) {
  const r = size / 2 - 7, c = 2 * Math.PI * r
  const color = scoreColor(score, confidence)
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Score ${score}`}>
      <circle cx={size / 2} cy={size / 2} r={r} stroke="#2a2a2e" strokeWidth="7" fill="none" />
      <circle cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth="7" fill="none" strokeLinecap="round"
        strokeDasharray={`${(c * score) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" fill="white" fontSize={size * 0.34} fontWeight="800">{score}</text>
    </svg>
  )
}

export function ScorePill({ score, confidence }: { score: number; confidence: number }) {
  const col = scoreColor(score, confidence)
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-[13px] tabular-nums text-white/80">
      <span className="h-2 w-2 rounded-full" style={{ background: col }} />
      {score} · {scoreWord(score, confidence)}
    </span>
  )
}

export function Btn({ children, onClick, kind = 'primary', className = '', type = 'button', disabled }: {
  children: ReactNode; onClick?: () => void; kind?: 'primary' | 'ghost' | 'danger' | 'accent'; className?: string; type?: 'button' | 'submit'; disabled?: boolean
}) {
  const k = { primary: 'bg-white text-black active:bg-white/80', accent: 'bg-white text-black active:bg-white/80', danger: 'bg-transparent text-red-400 ring-1 ring-red-400/30 active:bg-red-500/10', ghost: 'bg-white/[.07] text-white active:bg-white/15' }[kind]
  return <button type={type} disabled={disabled} onClick={onClick} className={`min-h-11 rounded-xl px-4 py-2.5 text-[15px] font-medium transition disabled:opacity-40 ${k} ${className}`}>{children}</button>
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12px] text-white/45">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-white/35">{hint}</span>}
    </label>
  )
}

export const inputCls = 'w-full min-h-11 rounded-xl border border-transparent bg-white/[.06] px-3.5 py-2.5 text-base text-white placeholder:text-white/25 outline-none focus:bg-white/[.1]'

export function NumInput({ value, onChange, step = 'any', min, placeholder }: { value: number | '' | null | undefined; onChange: (v: number | '') => void; step?: string; min?: number; placeholder?: string }) {
  return <input className={inputCls} type="number" inputMode="decimal" step={step} min={min} placeholder={placeholder} value={value ?? ''}
    onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
}

export function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="no-scrollbar flex gap-5 overflow-x-auto border-b border-white/[.08]">
      {options.map((o) => (
        <button key={String(o.value)} onClick={() => onChange(o.value)}
          className={`-mb-px min-h-11 shrink-0 border-b-2 py-2 text-[15px] transition ${o.value === value ? 'border-white text-white' : 'border-transparent text-white/40'}`}>{o.label}</button>
      ))}
    </div>
  )
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) {
  const c = { neutral: 'text-white/40', good: 'text-white/70', warn: 'text-white/40', bad: 'text-red-400' }[tone]
  return <span className={`inline-block text-[12px] ${c}`}>{children}</span>
}

export function Estimate() {
  return <Badge tone="warn">estimate</Badge>
}

export function ago(ts: number | null | undefined): string {
  if (!ts) return 'never'
  const s = Math.round(Date.now() / 1000 - ts)
  if (s < 90) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

/** Opens turn-by-turn directions in the phone's maps app (Apple Maps on iPhone, Google Maps elsewhere). */
export function directionsUrl(lat: number, lon: number): string {
  const ios = /iPhone|iPad|Macintosh/.test(navigator.userAgent)
  return ios ? `https://maps.apple.com/?daddr=${lat},${lon}&dirflg=d` : `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=driving`
}
