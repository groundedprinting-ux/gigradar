// Nightly: download real OpenStreetMap data for the home region and publish it with the app,
// so phones load it instantly instead of waiting on (often busy) public Overpass servers.
// Usage: node scripts/prebake.mjs <outDir>   (no dependencies; Node 18+)
import { mkdirSync, writeFileSync } from 'node:fs'

const OUT = process.argv[2] ?? 'data'
const UA = 'GigRadar-prebake/1.0 (https://github.com/groundedprinting-ux/gigradar)'
const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter']
// [name, centerLat, centerLon, radiusMi, wide]  — wide = restaurants/malls/city names only
const REGIONS = [
  ['ie-wide', 34.10, -117.45, 31, true],   // covers the Cities tab (25 mi + margin) around Fontana
  ['ie-core', 34.10, -117.45, 16, false],  // full detail for the Drive map up to a 10-mi radius
]
const FOOD = new Set(['restaurant', 'fast_food', 'cafe', 'food_court', 'ice_cream'])
const KEEP = ['name', 'population', 'place', 'brand', 'cuisine', 'amenity', 'opening_hours', 'shop', 'addr:street', 'addr:housenumber', 'addr:city']

const bbox = (lat, lon, mi) => { const dl = mi / 69, dn = mi / (69 * Math.cos((lat * Math.PI) / 180)); return [lat - dl, lon - dn, lat + dl, lon + dn].map((x) => Math.round(x * 1e4) / 1e4) }
const query = ([s, w, n, e], wide) => wide
  ? `[out:json][timeout:180][bbox:${s},${w},${n},${e}];(nwr["amenity"~"^(restaurant|fast_food|cafe|food_court)$"];nwr["shop"~"^(mall|department_store)$"];node["place"~"^(city|town)$"];);out tags center qt;`
  : `[out:json][timeout:180][bbox:${s},${w},${n},${e}];(nwr["amenity"~"^(restaurant|fast_food|cafe|food_court|ice_cream)$"];nwr["shop"~"^(mall|department_store|supermarket)$"];nwr["landuse"="retail"]["name"];nwr["amenity"~"^(school|university|college|hospital)$"];nwr["building"="warehouse"]["name"];nwr["industrial"~"^(warehouse|distribution)$"];nwr["office"]["name"];nwr["amenity"="parking"]["access"!~"^(private|no|customers_only)$"];node["place"~"^(city|town)$"];);out tags center qt;`

function classify(t) {
  const a = t.amenity
  if (t.place === 'city' || t.place === 'town') return 'place'
  if (a && FOOD.has(a)) return 'food'
  if (a === 'parking') return 'parking'
  if (['school', 'university', 'college'].includes(a)) return 'education'
  if (a === 'hospital') return 'hospital'
  if (t.shop === 'mall' || t.shop === 'department_store' || t.landuse === 'retail') return 'shopping'
  if (t.shop === 'supermarket') return 'grocery'
  if (t.building === 'warehouse' || ['warehouse', 'distribution'].includes(t.industrial)) return 'warehouse'
  if ('office' in t) return 'office'
  return null
}
function normalize(raw) {
  const out = []
  for (const el of raw.elements ?? []) {
    const t = el.tags ?? {}, kind = classify(t)
    const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon
    if (!kind || lat == null || lon == null) continue
    const p = { id: `${el.type[0]}${el.id}`, kind, lat: +lat.toFixed(6), lon: +lon.toFixed(6) }
    if (kind === 'parking') { if (t.capacity) p.capacity = t.capacity } else for (const k of KEEP) if (t[k]) p[k.replace('addr:', 'addr_')] = t[k]
    out.push(p)
  }
  return out
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function fetchRegion(q) {
  for (let attempt = 0; attempt < 6; attempt++) {
    for (const url of ENDPOINTS) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'User-Agent': UA }, body: new URLSearchParams({ data: q }) })
        const text = await r.text()
        if (!r.ok || !text.trimStart().startsWith('{')) throw new Error(`${url} ${r.status}: ${text.slice(0, 80)}`)
        return { json: JSON.parse(text), url }
      } catch (e) { console.warn(String(e).slice(0, 200)) }
      await sleep(5000)
    }
    await sleep(30000 * (attempt + 1)) // back off, as Overpass asks when busy
  }
  throw new Error('all Overpass endpoints failed')
}

mkdirSync(OUT, { recursive: true })
const manifest = { generated_at: new Date().toISOString(), source: 'OpenStreetMap contributors (ODbL) via Overpass API', regions: [] }
for (const [name, lat, lon, mi, wide] of REGIONS) {
  const b = bbox(lat, lon, mi)
  const { json, url } = await fetchRegion(query(b, wide))
  const pois = normalize(json)
  if (pois.length < 100) throw new Error(`${name}: only ${pois.length} features — refusing to publish a suspicious snapshot`)
  writeFileSync(`${OUT}/${name}.json`, JSON.stringify(pois))
  manifest.regions.push({ name, file: `${name}.json`, bbox: b, wide, count: pois.length, from: new URL(url).host })
  console.log(name, pois.length, 'features from', url)
  await sleep(10000)
}
writeFileSync(`${OUT}/index.json`, JSON.stringify(manifest, null, 2))
