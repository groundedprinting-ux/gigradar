import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { useEffect, useRef } from 'react'
import { isOpen } from '../lib/hours'
import { scoreColor, scoreWord } from '../lib/scoring'
import { useApp } from '../lib/store'
import type { Cell, Zone } from '../lib/types'

export interface Layers { heat: boolean; restaurants: boolean; openOnly: boolean; shopping: boolean; zones: boolean; closures: boolean; places: boolean }
export const DEFAULT_LAYERS: Layers = { heat: true, restaurants: false, openOnly: false, shopping: true, zones: true, closures: true, places: false }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

function cellPopup(c: Cell): string {
  const rows = c.factors.map((f) => `<tr><td>${esc(f.label)}</td><td style="text-align:right">${f.score == null ? '<i>n/a</i>' : Math.round(f.score)}</td><td style="text-align:right;opacity:.6">${f.weight}%</td></tr>`).join('')
  return `<div class="gr-pop"><b>${c.score} · ${scoreWord(c.score, c.confidence)}</b> <span style="opacity:.7">confidence ${c.confidence}%</span>
  <div style="opacity:.7;font-size:11px">Predicted demand — not live platform data</div>
  <ul>${c.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
  <table>${rows}</table><div style="opacity:.6">${c.distanceMi.toFixed(1)} mi away</div></div>`
}

export default function MapView({ layers = DEFAULT_LAYERS, height = '100%', focus, inset = 0, rounded = true, recenter = 0 }: { layers?: Layers; height?: string; focus?: Zone | null; inset?: number; rounded?: boolean; recenter?: number }) {
  const { loc, cells, zones, area, settings, now, gps } = useApp()
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const groups = useRef<Record<string, L.LayerGroup>>({})
  const tileLayer = useRef<L.TileLayer | null>(null)
  const renderer = useRef(L.canvas({ padding: 0.3 }))

  useEffect(() => {
    if (!el.current || map.current) return
    const m = L.map(el.current, { zoomControl: !('ontouchstart' in window), attributionControl: true, preferCanvas: true })
    m.setView([loc?.lat ?? 34.09, loc?.lon ?? -117.43], 12)
    for (const k of ['heat', 'places', 'restaurants', 'shopping', 'closures', 'zones', 'me']) groups.current[k] = L.layerGroup().addTo(m)
    map.current = m
    return () => { m.remove(); map.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Tiles: loaded only for the visible map (no prefetching, per the OSM tile policy).
  useEffect(() => {
    const m = map.current
    if (!m || !settings) return
    tileLayer.current?.remove()
    const carto = settings.tiles.provider === 'carto' && settings.tiles.carto_key
    tileLayer.current = carto
      ? L.tileLayer(`https://basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}.png?key=${encodeURIComponent(settings.tiles.carto_key)}`, {
          maxZoom: 20, maxNativeZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors © <a href="https://carto.com/attribution/">CARTO</a>' })
      : L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19, className: 'osm-dark', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' })
    tileLayer.current.addTo(m)
  }, [settings?.tiles.provider, settings?.tiles.carto_key]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const g = groups.current.me
    if (!g || !loc) return
    g.clearLayers()
    L.circle([loc.lat, loc.lon], { radius: (settings?.radius_mi ?? 10) * 1609.34, color: '#ffffff', weight: 1, opacity: 0.35, fill: false, dashArray: '4 6', interactive: false }).addTo(g)
    if (loc.accuracy && loc.accuracy < 2000) L.circle([loc.lat, loc.lon], { radius: loc.accuracy, color: '#3b82f6', weight: 0, fillOpacity: 0.15, interactive: false }).addTo(g)
    // A DOM marker (not canvas) so the heatmap can never paint over "you".
    L.marker([loc.lat, loc.lon], { icon: L.divIcon({ className: '', html: '<div class="gr-me"></div>', iconSize: [18, 18] }), zIndexOffset: 2000 })
      .bindTooltip(loc.source === 'gps' ? 'You (GPS)' : `Location: ${loc.label ?? loc.source}`).addTo(g)
  }, [loc, settings?.radius_mi, gps.enabled])

  useEffect(() => {
    const m = map.current
    if (m && loc) m.setView([loc.lat, loc.lon], m.getZoom() || 12, { animate: false })
  }, [loc?.lat.toFixed(3), loc?.lon.toFixed(3)]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (focus && map.current) map.current.setView([focus.lat, focus.lon], 15)
  }, [focus])

  useEffect(() => {
    if (recenter && map.current && loc) map.current.setView([loc.lat, loc.lon], 13)
  }, [recenter]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const g = groups.current.heat
    if (!g) return
    g.clearLayers()
    if (!layers.heat) return
    for (const c of cells) {
      const color = scoreColor(c.score, c.confidence)
      const h = c.size / 2
      L.rectangle([[c.lat - h, c.lon - h], [c.lat + h, c.lon + h]], {
        renderer: renderer.current, stroke: false, fillColor: color, fillOpacity: c.confidence < 35 ? 0.25 : 0.18 + 0.4 * (c.score / 100),
      }).bindPopup(() => cellPopup(c), { maxWidth: 300 }).addTo(g)
    }
  }, [cells, layers.heat])

  useEffect(() => {
    const g = groups.current.restaurants
    if (!g) return
    g.clearLayers()
    if (!layers.restaurants || !area) return
    for (const p of area.pois) {
      if (p.kind !== 'food') continue
      const o = isOpen(p, now)
      if (layers.openOnly && o !== true) continue
      L.circleMarker([p.lat, p.lon], { renderer: renderer.current, radius: 4, weight: 1, color: '#000',
        fillColor: o === true ? '#22c55e' : o === false ? '#3f3f46' : '#a1a1aa', fillOpacity: 0.9 })
        .bindPopup(`<b>${esc(p.name ?? 'Unnamed')}</b><br>${esc(p.cuisine ?? p.amenity)}<br>${o === null ? 'Hours unknown' : o ? 'Open now' : 'Closed now'}${p.opening_hours ? `<br><span style="opacity:.6">${esc(p.opening_hours)}</span>` : ''}`)
        .addTo(g)
    }
  }, [area, layers.restaurants, layers.openOnly, now])

  useEffect(() => {
    const g = groups.current.shopping
    if (!g) return
    g.clearLayers()
    if (!layers.shopping || !area) return
    for (const p of area.pois) {
      if (p.kind !== 'shopping' || !p.name) continue
      L.circleMarker([p.lat, p.lon], { renderer: renderer.current, radius: 6, weight: 2, color: '#c084fc', fillOpacity: 0.2 })
        .bindTooltip(esc(p.name)).addTo(g)
    }
  }, [area, layers.shopping])

  useEffect(() => {
    const g = groups.current.places
    if (!g) return
    g.clearLayers()
    if (!layers.places || !area) return
    const col: Record<string, string> = { education: '#60a5fa', hospital: '#f472b6', warehouse: '#fbbf24', office: '#94a3b8' }
    for (const p of area.pois) {
      if (!col[p.kind]) continue
      L.circleMarker([p.lat, p.lon], { renderer: renderer.current, radius: 3, weight: 0, fillColor: col[p.kind], fillOpacity: 0.8 })
        .bindTooltip(`${esc(p.name ?? p.kind)} (${p.kind})`).addTo(g)
    }
  }, [area, layers.places])

  useEffect(() => {
    const g = groups.current.closures
    if (!g) return
    g.clearLayers()
    if (!layers.closures || !area) return
    for (const c of area.closures) {
      L.marker([c.lat, c.lon], { icon: L.divIcon({ className: '', html: '<div class="gr-closure">✕</div>', iconSize: [18, 18] }) })
        .bindPopup(`<b>Road closure</b><br>${esc(c.route)} ${esc(c.location)}<br>${esc(c.type)} · ${esc(c.facility)} · lanes: ${esc(c.lanes_closed)}<br>ends ${esc(c.ends)}<br><span style="opacity:.6">Caltrans LCS</span>`)
        .addTo(g)
    }
  }, [area, layers.closures])

  useEffect(() => {
    const g = groups.current.zones
    if (!g) return
    g.clearLayers()
    if (!layers.zones) return
    for (const z of zones) {
      const t = z.travel ? `${z.travel.miles.toFixed(1)} mi · ${Math.round(z.travel.minutes)} min${z.travel.method === 'estimate' ? ' (est.)' : ''}` : `${z.distanceMi.toFixed(1)} mi`
      L.marker([z.lat, z.lon], {
        icon: L.divIcon({ className: '', html: `<div class="gr-zone" style="border-color:${scoreColor(z.score, z.confidence)}">${z.rank}</div>`, iconSize: [28, 28] }),
        zIndexOffset: 1000,
      }).bindPopup(`<div class="gr-pop"><b>#${z.rank} ${esc(z.label)}</b><br>${t}${cellPopup(z).replace('<div class="gr-pop">', '<div>')}</div>`, { maxWidth: 300 }).addTo(g)
    }
  }, [zones, layers.zones])

  // Controls (incl. the required OSM attribution) are lifted above any bottom sheet via --inset.
  return <div ref={el} style={{ height, ['--inset' as string]: `${inset}px` }} className={`gr-map w-full overflow-hidden ${rounded ? 'rounded-3xl' : ''}`} />
}
