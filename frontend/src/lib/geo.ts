export const KM_PER_MI = 1.609344

export function distKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371.0088
  const p1 = (lat1 * Math.PI) / 180, p2 = (lat2 * Math.PI) / 180
  const dp = p2 - p1, dl = ((lon2 - lon1) * Math.PI) / 180
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}
export const distMi = (a: number, b: number, c: number, d: number) => distKm(a, b, c, d) / KM_PER_MI

/** Cheap spatial index: bucket points into ~1.1 km grid squares. */
export class GridIndex<T extends { lat: number; lon: number }> {
  private buckets = new Map<string, T[]>()
  constructor(items: T[], private step = 0.01) {
    for (const it of items) {
      const k = this.key(it.lat, it.lon)
      const b = this.buckets.get(k)
      if (b) b.push(it); else this.buckets.set(k, [it])
    }
  }
  private key(lat: number, lon: number) { return `${Math.floor(lat / this.step)}:${Math.floor(lon / this.step)}` }
  near(lat: number, lon: number, km: number): { item: T; km: number }[] {
    const span = Math.ceil(km / (111 * this.step * Math.max(0.3, Math.cos((lat * Math.PI) / 180)))) + 1
    const bi = Math.floor(lat / this.step), bj = Math.floor(lon / this.step)
    const out: { item: T; km: number }[] = []
    for (let i = bi - span; i <= bi + span; i++)
      for (let j = bj - span; j <= bj + span; j++) {
        const b = this.buckets.get(`${i}:${j}`)
        if (!b) continue
        for (const it of b) {
          const d = distKm(lat, lon, it.lat, it.lon)
          if (d <= km) out.push({ item: it, km: d })
        }
      }
    return out
  }
}

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  const idx = Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))
  return s[idx]
}

export const clamp = (v: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v))
export const fmtMi = (mi: number) => (mi < 0.1 ? '<0.1 mi' : `${mi.toFixed(1)} mi`)
export const money = (v: number | null | undefined, d = 2) => (v == null || Number.isNaN(v) ? '—' : `$${v.toFixed(d)}`)
