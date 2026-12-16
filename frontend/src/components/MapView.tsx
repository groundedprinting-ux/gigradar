import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MLMap, StyleSpecification } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useEffect, useRef, useState } from 'react'
import { distKm } from '../lib/geo'
import { hoursLabel, isOpen } from '../lib/hours'
import { scoreColor, scoreWord } from '../lib/scoring'
import { inBoundary } from '../local/sources'
import { useApp } from '../lib/store'
import type { Cell, Zone } from '../lib/types'
import { directionsUrl } from './ui'

// The bundler must ship MapLibre's worker as its own file; point MapLibre at it explicitly.
maplibregl.setWorkerUrl(workerUrl)

export interface Layers { heat: boolean; restaurants: boolean; openOnly: boolean; shopping: boolean; zones: boolean; closures: boolean; places: boolean }
export const DEFAULT_LAYERS: Layers = { heat: true, restaurants: true, openOnly: false, shopping: false, zones: true, closures: true, places: false }

// Free vector tiles, no key, no view limits (OpenFreeMap). Raster OSM is only a fallback.
const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark'
const FALLBACK: StyleSpecification = {
  version: 8,
  sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, attribution: '© OpenStreetMap contributors' } },
  layers: [{ id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-saturation': -0.8, 'raster-brightness-max': 0.35 } }],
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features })
const pt = (lon: number, lat: number, properties: Record<string, unknown> = {}): GeoJSON.Feature => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties })

function circlePoly(lat: number, lon: number, mi: number): GeoJSON.Feature {
  const pts: number[][] = []
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * 2 * Math.PI
    pts.push([lon + (mi / (69 * Math.cos((lat * Math.PI) / 180))) * Math.cos(a), lat + (mi / 69) * Math.sin(a)])
  }
  return { type: 'Feature', geometry: { type: 'LineString', coordinates: pts }, properties: {} }
}

function cellPopup(c: Cell): string {
  const rows = c.factors.map((f) => `<div class="gr-row"><span>${esc(f.label)}</span><b>${f.score == null ? '—' : Math.round(f.score)}</b></div>`).join('')
  return `<div class="gr-pop"><div class="gr-big" style="color:${scoreColor(c.score, c.confidence)}">${c.score} <span>${scoreWord(c.score, c.confidence)}</span></div>
  <div class="gr-sub">Predicted · ${c.confidence}% confidence · ${c.distanceMi.toFixed(1)} mi away</div>
  <ul>${c.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>${rows}</div>`
}

function zoneEl(z: Zone): HTMLElement {
  const el = document.createElement('button')
  el.className = `gr-zone ${z.rank === 1 ? 'gr-pulse' : ''}`
  el.style.setProperty('--c', scoreColor(z.score, z.confidence))
  el.innerHTML = `<span>${z.rank}</span>`
  el.setAttribute('aria-label', `Hotspot ${z.rank}: ${z.label}`)
  return el
}

export default function MapView({ layers = DEFAULT_LAYERS, height = '100%', focus, inset = 0, recenter = 0 }: {
  layers?: Layers; height?: string; focus?: Zone | null; inset?: number; rounded?: boolean; recenter?: number
}) {
  const { loc, mapCells: cells, zones, area, settings, now, model, city } = useApp()
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MLMap | null>(null)
  const [ready, setReady] = useState(false)
  const markers = useRef<maplibregl.Marker[]>([])
  const me = useRef<maplibregl.Marker | null>(null)
  const cellsRef = useRef<Cell[]>([])
  cellsRef.current = cells

  useEffect(() => {
    if (!el.current || map.current) return
    const m = new maplibregl.Map({
      container: el.current, style: STYLE_URL, center: [loc?.lon ?? -117.435, loc?.lat ?? 34.092], zoom: 11.6,
      attributionControl: { compact: true }, pitchWithRotate: true, maxPitch: 65, fadeDuration: 150,
    })
    let fellBack = false
    m.on('error', (e) => {
      if (!fellBack && !m.isStyleLoaded() && String((e as unknown as { error?: { message?: string } }).error?.message ?? '').match(/style|fetch|Failed/i)) { fellBack = true; m.setStyle(FALLBACK) }
    })
    m.on('load', () => {
      // Make the basemap a touch deeper and calmer so the demand glow carries the colour.
      try { if (m.getLayer('background')) m.setPaintProperty('background', 'background-color', '#08090b') } catch { /* style variant */ }
      try { if (m.getLayer('water')) m.setPaintProperty('water', 'fill-color', '#0c1420') } catch { /* style variant */ }
      if (m.getSource('openmaptiles') && !m.getLayer('gr-3d')) {
        m.addLayer({ id: 'gr-3d', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building', minzoom: 14,
          paint: { 'fill-extrusion-color': '#1d2026', 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': 0.85 } })
      }
      const empty = fc([])
      for (const id of ['gr-cells', 'gr-radius', 'gr-food', 'gr-shop', 'gr-places', 'gr-city']) m.addSource(id, { type: 'geojson', data: empty })
      m.addLayer({ id: 'gr-city-line', type: 'line', source: 'gr-city', paint: { 'line-color': '#ffffff', 'line-opacity': 0.55, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.2, 15, 2.5] } })
      m.addLayer({ id: 'gr-radius', type: 'line', source: 'gr-radius', paint: { 'line-color': '#ffffff', 'line-opacity': 0.25, 'line-width': 1.2, 'line-dasharray': [2, 3] } })
      // Soft glow per zone, coloured by its own score (not by how many zones overlap).
      m.addLayer({ id: 'gr-heat', type: 'circle', source: 'gr-cells', filter: ['!=', ['get', 'gray'], true], layout: { 'circle-sort-key': ['get', 's'] }, paint: {
        'circle-color': ['step', ['get', 's'], '#22c55e', 40, '#eab308', 60, '#f97316', 75, '#ef4444'],
        'circle-radius': 20, 'circle-blur': 1,
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 13, ['interpolate', ['linear'], ['get', 's'], 20, 0.06, 50, 0.13, 75, 0.24, 100, 0.34], 16, ['interpolate', ['linear'], ['get', 's'], 20, 0.03, 50, 0.06, 75, 0.1, 100, 0.14]],
        'circle-pitch-alignment': 'map',
      } })
      m.addLayer({ id: 'gr-gray', type: 'circle', source: 'gr-cells', filter: ['==', ['get', 'gray'], true], paint: { 'circle-radius': 14, 'circle-color': '#6b7280', 'circle-opacity': 0.18, 'circle-blur': 0.85 } })
      m.addLayer({ id: 'gr-places', type: 'circle', source: 'gr-places', paint: { 'circle-radius': 3, 'circle-color': ['get', 'c'], 'circle-opacity': 0.8 } })
      m.addLayer({ id: 'gr-shop', type: 'circle', source: 'gr-shop', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 3, 15, 7], 'circle-color': '#c084fc', 'circle-opacity': 0.25, 'circle-stroke-color': '#c084fc', 'circle-stroke-width': 1.5 } })
      m.addLayer({ id: 'gr-food', type: 'circle', source: 'gr-food', layout: { 'circle-sort-key': ['get', 'o'] }, paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2.2, 13, 3.5, 16, 7],
        'circle-color': ['get', 'c'], 'circle-opacity': ['get', 'a'],
        'circle-stroke-color': '#0b0b0d', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12, 0.5, 16, 1.5],
      } })
      if (m.getStyle().glyphs) m.addLayer({ id: 'gr-food-label', type: 'symbol', source: 'gr-food', minzoom: 14.3, layout: {
        'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, 0.9], 'text-anchor': 'top',
        'text-max-width': 8, 'text-optional': true, 'symbol-sort-key': ['-', 0, ['get', 'o']],
      }, paint: { 'text-color': ['case', ['==', ['get', 'o'], 2], '#e4e4e7', '#8b8b93'], 'text-halo-color': '#000', 'text-halo-width': 1.2 } })
      m.on('click', 'gr-food', (e: maplibregl.MapLayerMouseEvent) => {
        const f = e.features?.[0]
        const p = f?.properties as Record<string, string>
        const [lon, lat] = (f?.geometry as GeoJSON.Point).coordinates
        new maplibregl.Popup({ offset: 10, maxWidth: '260px' }).setLngLat([lon, lat]).setHTML(`<div class="gr-pop"><div class="gr-title">${esc(p.name)}</div><div class="gr-sub">${esc(p.cat)}</div>
          <div style="margin-top:6px;color:${p.o === '2' ? '#3ddc84' : p.o === '0' ? '#a1a1aa' : '#d4d4d8'}">${esc(p.status)}</div>
          <a class="gr-nav" href="${directionsUrl(lat, lon)}" target="_blank" rel="noopener">Navigate</a></div>`).addTo(m)
      })
      m.on('click', (e: maplibregl.MapMouseEvent) => {
        if (m.queryRenderedFeatures(e.point, { layers: ['gr-food'] }).length) return
        let best: Cell | null = null, bd = Infinity
        for (const c of cellsRef.current) { const d = distKm(e.lngLat.lat, e.lngLat.lng, c.lat, c.lon); if (d < bd) { bd = d; best = c } }
        if (best && bd < 1.5) new maplibregl.Popup({ maxWidth: '300px' }).setLngLat([best.lon, best.lat]).setHTML(cellPopup(best)).addTo(m)
      })
      // Keep the credit line small: it stays tappable via the (i) button.
      el.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show')
      setReady(true)
    })
    map.current = m
    return () => { m.remove(); map.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Keep controls and the "centre" of the map above the bottom sheet.
  useEffect(() => { map.current?.easeTo({ padding: { top: 70, bottom: Math.min(inset, 400), left: 0, right: 0 }, duration: 300 }) }, [inset])

  const src = (id: string) => map.current?.getSource(id) as GeoJSONSource | undefined

  useEffect(() => {
    if (!ready || !loc) return
    if (!me.current) {
      const d = document.createElement('div'); d.className = 'gr-me'
      me.current = new maplibregl.Marker({ element: d }).setLngLat([loc.lon, loc.lat]).addTo(map.current!)
    } else me.current.setLngLat([loc.lon, loc.lat])
    src('gr-radius')?.setData(fc([circlePoly(loc.lat, loc.lon, settings?.radius_mi ?? 10)]))
  }, [ready, loc, settings?.radius_mi])

  // Outline of the city you're locked to (real Census boundary).
  useEffect(() => {
    if (!ready) return
    src('gr-city')?.setData(fc(city ? [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: city.rings }, properties: {} }] : []))
    map.current!.setLayoutProperty('gr-radius', 'visibility', city ? 'none' : 'visible')
  }, [ready, city])

  useEffect(() => {
    if (ready && loc) map.current!.easeTo({ center: [loc.lon, loc.lat], duration: 600 })
  }, [ready, loc?.lat.toFixed(3), loc?.lon.toFixed(3)]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (ready && recenter && loc) map.current!.flyTo({ center: [loc.lon, loc.lat], zoom: 13, pitch: 0, bearing: 0, duration: 900 })
  }, [recenter]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (ready && focus) map.current!.flyTo({ center: [focus.lon, focus.lat], zoom: 15.2, pitch: 55, bearing: -20, duration: 1600, essential: true })
  }, [focus, ready])

  // Glow radius tracks the grid spacing in screen pixels at every zoom, so neighbouring zones blend into one smooth field.
  useEffect(() => {
    if (!ready || !model || !loc) return
    const stepM = model.step * 111_000
    const k = (1.7 * stepM) / (78_271.5 * Math.cos((loc.lat * Math.PI) / 180))
    map.current!.setPaintProperty('gr-gray', 'circle-radius', ['interpolate', ['exponential', 2], ['zoom'], 8, Math.max(2, k * 256), 17, Math.min(1500, k * 131072)])
    map.current!.setPaintProperty('gr-heat', 'circle-radius', ['interpolate', ['exponential', 2], ['zoom'], 8, Math.max(2, k * 256), 17, Math.min(1500, k * 131072)])
  }, [ready, model, loc?.lat.toFixed(1)]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ready) return
    const feats = layers.heat ? cells.map((c) => pt(c.lon, c.lat, { s: c.score, gray: c.confidence < 35 })) : []
    src('gr-cells')?.setData(fc(feats))
  }, [ready, cells, layers.heat])

  useEffect(() => {
    if (!ready || !area) return
    const inCity = (p: { lat: number; lon: number }) => !city || inBoundary(city, p.lat, p.lon)
    const food = !layers.restaurants ? [] : area.pois.filter((p) => p.kind === 'food' && inCity(p)).flatMap((p) => {
      const o = isOpen(p, now)
      if (layers.openOnly && o !== true) return []
      const cat = [p.amenity?.replace('_', ' '), p.cuisine?.split(';')[0]?.replace('_', ' ')].filter(Boolean).join(' · ')
      return [pt(p.lon, p.lat, { name: p.name ?? p.brand ?? 'Restaurant', cat, status: hoursLabel(p, now), o: o === true ? 2 : o === false ? 0 : 1,
        c: o === true ? '#3ddc84' : o === false ? '#52525b' : '#d4d4d8', a: o === null ? 0.45 : 1 })]
    })
    src('gr-food')?.setData(fc(food))
    src('gr-shop')?.setData(fc(layers.shopping ? area.pois.filter((p) => p.kind === 'shopping' && p.name && inCity(p)).map((p) => pt(p.lon, p.lat)) : []))
    const col: Record<string, string> = { education: '#60a5fa', hospital: '#f472b6', warehouse: '#fbbf24', office: '#94a3b8' }
    src('gr-places')?.setData(fc(layers.places ? area.pois.filter((p) => col[p.kind]).map((p) => pt(p.lon, p.lat, { c: col[p.kind] })) : []))
  }, [ready, area, layers.restaurants, layers.openOnly, layers.shopping, layers.places, now, city])

  // Hotspots and closures as DOM markers (crisp, animated).
  useEffect(() => {
    if (!ready) return
    for (const mk of markers.current) mk.remove()
    markers.current = []
    if (layers.zones) for (const z of zones) {
      const t = z.travel ? `${z.travel.miles.toFixed(1)} mi · ${Math.round(z.travel.minutes)} min` : `${z.distanceMi.toFixed(1)} mi`
      markers.current.push(new maplibregl.Marker({ element: zoneEl(z) }).setLngLat([z.lon, z.lat])
        .setPopup(new maplibregl.Popup({ maxWidth: '300px', offset: 18 }).setHTML(`<div class="gr-pop"><div class="gr-title">#${z.rank} ${esc(z.label)}</div><div class="gr-sub">${t}</div></div>${cellPopup(z)}`))
        .addTo(map.current!))
    }
    if (layers.closures && area) for (const c of area.closures) {
      const d = document.createElement('div'); d.className = 'gr-closure'; d.textContent = '✕'
      markers.current.push(new maplibregl.Marker({ element: d }).setLngLat([c.lon, c.lat])
        .setPopup(new maplibregl.Popup({ offset: 10 }).setHTML(`<div class="gr-pop"><b>Road closure</b><div class="gr-sub">${esc(c.route)} ${esc(c.location)}</div><div>${esc(c.type)} · ${esc(c.facility)} · lanes ${esc(c.lanes_closed)}</div><div class="gr-sub">Ends ${esc(c.ends)} · Caltrans</div></div>`))
        .addTo(map.current!))
    }
  }, [ready, zones, area, layers.zones, layers.closures])

  return <div ref={el} style={{ height, ['--inset' as string]: `${inset}px` }} className="gr-map w-full" />
}
