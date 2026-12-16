import type { ReactNode } from 'react'
import { scoreColor, scoreWord } from '../lib/scoring'

export function Card({ title, right, children, className = '' }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-white/10 bg-charcoal p-4 ${className}`}>
      {(title || right) && (
        <header className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold uppercase tracking-wide text-white/60">{title}</h2>}
          {right}
        </header>
      )}
      {children}
    </section>
  )
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'good' | 'warn' | 'bad' }) {
  const c = tone === 'good' ? 'text-green-400' : tone === 'warn' ? 'text-yellow-400' : tone === 'bad' ? 'text-red-400' : 'text-white'
  return (
    <div className="min-w-0">
      <div className="text-xs text-white/50">{label}</div>
      <div className={`truncate text-xl font-bold tabular-nums ${c}`}>{value}</div>
      {sub && <div className="truncate text-xs text-white/40">{sub}</div>}
    </div>
  )
}

export function ScoreRing({ score, confidence, size = 88 }: { score: number; confidence: number; size?: number }) {
  const r = size / 2 - 7, c = 2 * Math.PI * r
  const color = scoreColor(score, confidence)
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Score ${score}`}>
      <circle cx={size / 2} cy={size / 2} r={r} stroke="#2a2a2a" strokeWidth="7" fill="none" />
      <circle cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth="7" fill="none" strokeLinecap="round"
        strokeDasharray={`${(c * score) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" fill="white" fontSize={size * 0.32} fontWeight="700">{score}</text>
    </svg>
  )
}

export function ScorePill({ score, confidence }: { score: number; confidence: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold" style={{ background: `${scoreColor(score, confidence)}22`, color: scoreColor(score, confidence) }}>
      <span className="h-2 w-2 rounded-full" style={{ background: scoreColor(score, confidence) }} />
      {score} · {scoreWord(score, confidence)}
    </span>
  )
}

export function Btn({ children, onClick, kind = 'primary', className = '', type = 'button', disabled }: {
  children: ReactNode; onClick?: () => void; kind?: 'primary' | 'ghost' | 'danger'; className?: string; type?: 'button' | 'submit'; disabled?: boolean
}) {
  const k = kind === 'primary' ? 'bg-white text-black hover:bg-white/90' : kind === 'danger' ? 'bg-red-500/15 text-red-300 hover:bg-red-500/25' : 'bg-white/5 text-white hover:bg-white/10'
  return <button type={type} disabled={disabled} onClick={onClick} className={`rounded-xl px-3.5 py-2.5 text-sm font-semibold transition disabled:opacity-40 ${k} ${className}`}>{children}</button>
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-white/50">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-white/35">{hint}</span>}
    </label>
  )
}

export const inputCls = 'w-full rounded-xl border border-white/10 bg-black px-3 py-2.5 text-base text-white outline-none focus:border-white/40'

export function NumInput({ value, onChange, step = 'any', min, placeholder }: { value: number | '' | null | undefined; onChange: (v: number | '') => void; step?: string; min?: number; placeholder?: string }) {
  return <input className={inputCls} type="number" inputMode="decimal" step={step} min={min} placeholder={placeholder} value={value ?? ''}
    onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
}

export function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-1 rounded-xl bg-black p-1">
      {options.map((o) => (
        <button key={String(o.value)} onClick={() => onChange(o.value)}
          className={`flex-1 rounded-lg px-2.5 py-1.5 text-sm font-medium ${o.value === value ? 'bg-white text-black' : 'text-white/70'}`}>{o.label}</button>
      ))}
    </div>
  )
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) {
  const c = { neutral: 'bg-white/10 text-white/70', good: 'bg-green-500/15 text-green-300', warn: 'bg-yellow-500/15 text-yellow-300', bad: 'bg-red-500/15 text-red-300' }[tone]
  return <span className={`inline-block rounded-md px-1.5 py-0.5 text-[11px] font-medium ${c}`}>{children}</span>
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
