// The county model's numbers (web/data/county, made by 08_export_for_app.py), loaded on demand by map tile.
// Server side only (reads files). A trip loads just the ~2 km tiles around its routes, not all 37,680 segments.

import fs from 'node:fs';
import path from 'node:path';
import { decodePolyline } from './geo.js';

const DIR = path.join(process.cwd(), 'data', 'county');
let META = null;
const TILES = new Map();

export function countyMeta() {
  if (!META) META = JSON.parse(fs.readFileSync(path.join(DIR, 'meta.json'), 'utf8'));
  return META;
}

function tile(key) {
  if (!TILES.has(key)) {
    const file = path.join(DIR, 'tiles', `${key}.json`);
    const segs = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).segs : [];
    for (const s of segs) s.coords = decodePolyline(s.pts);
    TILES.set(key, segs);
  }
  return TILES.get(key);
}

// Bounding box of some lines ([[lat, lon], ...]), as {minLat, maxLat, minLon, maxLon}
export function boxOf(paths) {
  const b = { minLat: 90, maxLat: -90, minLon: 180, maxLon: -180 };
  for (const p of paths) for (const [lat, lon] of p) {
    b.minLat = Math.min(b.minLat, lat); b.maxLat = Math.max(b.maxLat, lat);
    b.minLon = Math.min(b.minLon, lon); b.maxLon = Math.max(b.maxLon, lon);
  }
  return b;
}

// Everything makeScorer needs for the segments in and around a box (one tile of margin on each side)
export function dataFor(box) {
  const meta = countyMeta();
  const T = meta.tile_size;
  const segments = [];
  const rates = {};
  const facts = {};
  if (box.minLat <= box.maxLat) {
    for (let x = Math.floor(box.minLon / T) - 1; x <= Math.floor(box.maxLon / T) + 1; x += 1) {
      for (let y = Math.floor(box.minLat / T) - 1; y <= Math.floor(box.maxLat / T) + 1; y += 1) {
        const key = `${x}_${y}`;
        if (!meta.tiles[key]) continue;
        for (const s of tile(key)) {
          segments.push({
            id: s.id, road: s.road, ref: s.ref, highway: s.hw, length_m: s.len, oneway: !!s.ow, bearing: s.brg,
            town: s.town, aadt: s.aadt, aadt_source: s.src === 'c' ? 'count' : 'estimate', coords: s.coords,
          });
          rates[s.id] = s.r;
          facts[s.id] = Object.fromEntries(meta.fact_keys.map((k, i) => [k, s.f[i]]));
        }
      }
    }
  }
  return { segments, risk: { conditions: meta.conditions, rates }, facts, meta };
}
