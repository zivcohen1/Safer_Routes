// Numbers and drawings for the landing page, computed when the site is built (server side) from the same county data
// the app uses (web/data/county), so the page never shows a number the model didn't produce.

import fs from 'node:fs';
import path from 'node:path';
import { conditionsAt, nyLocalToDate, LABELS } from './conditions.js';
import { boxOf, countyMeta, dataFor } from './countyData.js';
import { decodePolyline } from './geo.js';
import { makeScorer } from './score.js';

const meta = countyMeta();
const overview = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'county', 'overview.json'), 'utf8'));

export const MODEL = meta.model;
export const MODEL_RESULTS = meta.model.comparison.map((m) => ({
  name: m.name, test: m.test, chosen: m.name === meta.model.name, baseline: m.name.startsWith('Condition average'),
  vsBaseline: m.vs_baseline ?? 1 - m.test / meta.model.baseline_test_deviance,   // share of the baseline's 2025 error removed
}));
export const RANKING = { train: meta.model.train_ranking * 100, test: meta.model.test_ranking * 100, ceiling: meta.model.ceiling_ranking * 100 };
// located / placed: from step 2 (crashes_geocoded.csv: 64,151 came with coordinates, 40,891 were placed from mileposts
// and intersections, 5,892 could not be placed); rows: step 6 (model_table.parquet)
export const STATS = {
  ...meta.stats, years: '2019–2025', conditions: meta.conditions.length, rows: 6660160, located: 105042, placed: 40891, geocodeErrorM: 12,
};
export const CONDITION_RATES = meta.condition_effects_2020_2024;   // crashes per million vehicle-km, 2020–2024
export const BUSY = meta.nj36.busy;
export const PLACE_NAMES = Object.values(meta.places).map((p) => p.name);

// ---- drawing: lat/lon -> SVG coordinates ----
function projector(bounds, width, aspect = null) {
  let { minLat, maxLat, minLon, maxLon } = bounds;
  const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
  if (aspect) {
    const w0 = (maxLon - minLon) * k;
    const h0 = maxLat - minLat;
    if (w0 / h0 < aspect) { const extra = (h0 * aspect - w0) / k / 2; minLon -= extra; maxLon += extra; }
    else { const extra = (w0 / aspect - h0) / 2; minLat -= extra; maxLat += extra; }
  }
  const w = (maxLon - minLon) * k;
  const h = maxLat - minLat;
  const scale = width / w;
  const inBox = ([lat, lon]) => lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon;
  return { width, height: h * scale, inBox, xy: ([lat, lon]) => [(lon - minLon) * k * scale, (maxLat - lat) * scale] };
}
const pathD = (pts, xy) => pts.map((p, i) => { const [x, y] = xy(p); return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`; }).join('');
// a light version for background streets: whole pixels, points closer than 2 px to the last one dropped
const lightD = (pts, xy) => {
  const out = [];
  let last = null;
  pts.forEach((p, i) => {
    const [x, y] = xy(p).map(Math.round);
    if (i > 0 && i < pts.length - 1 && last && Math.abs(x - last[0]) + Math.abs(y - last[1]) < 2) return;
    if (last && x === last[0] && y === last[1]) return;
    out.push(`${out.length ? 'L' : 'M'}${x} ${y}`);
    last = [x, y];
  });
  return out.length > 1 ? out.join('') : '';
};
const pad = (b, dLat, dLon) => ({ minLat: b.minLat - dLat, maxLat: b.maxLat + dLat, minLon: b.minLon - dLon, maxLon: b.maxLon + dLon });

// Monmouth County: its outline and main roads, with the four study places
export function networkDrawing(width = 560) {
  const proj = projector(pad(boxOf([overview.outline]), 0.01, 0.01), width);
  const places = Object.entries(meta.places).map(([key, p]) => { const [x, y] = proj.xy([p.lat, p.lon]); return { key, name: p.name, x, y }; });
  return {
    width: proj.width, height: proj.height, outline: `${pathD(overview.outline, proj.xy)}Z`,
    roads: overview.roads.map((r) => pathD(r, proj.xy)), places,
  };
}

// ---- the interactive example: Johnny Mac's -> Monmouth University at different moments ----
// Two of the trip's study routes, about the same length. With the county model the answer changes with the moment:
// about the same at noon on a weekday, the Monmouth Rd route clearly safer on a rainy weekend night (npm test checks it).
const DEMO = { from: 'JOHNNY_MACS', to: 'CAMPUS', routes: { T6B: 'via Norwood Ave', T6C: 'via Monmouth Rd' } };
export const PHONE_MAP_ASPECT = 296 / 470;
const MOMENTS = [
  { key: 'noon', title: 'Tuesday, noon', at: '2026-11-10T12:00', weather: 'dry' },
  { key: 'evening', title: 'Friday, 6 pm', at: '2026-11-13T18:00', weather: 'precip' },
  { key: 'late', title: 'Saturday, 1:30 am', at: '2026-11-14T01:30', weather: 'precip' },
];

function bubbleSpot(pathPts, other, xy) {
  const pts = pathPts.map(xy);
  const oth = other.map(xy);
  let best = null;
  for (let i = Math.floor(pts.length * 0.3); i < Math.ceil(pts.length * 0.7); i += 1) {
    let d = Infinity;
    let near = null;
    for (const q of oth) {
      const dd = (pts[i][0] - q[0]) ** 2 + (pts[i][1] - q[1]) ** 2;
      if (dd < d) { d = dd; near = q; }
    }
    if (!best || d > best.d) best = { d, x: pts[i][0], y: pts[i][1], side: near && pts[i][0] < near[0] ? 'left' : 'right' };
  }
  return best;
}

export function tripExample() {
  const paths = Object.keys(DEMO.routes).map((id) => decodePolyline(meta.pilot_routes[id].path));
  const data = dataFor(boxOf(paths));
  const scorer = makeScorer(data);
  const routes = scorer.pilotRoutes(DEMO.from, DEMO.to).filter((o) => DEMO.routes[o.id]).map((o) => ({ ...o, description: DEMO.routes[o.id] }));
  const box = boxOf(routes.map((r) => r.path));
  const proj = projector({ ...pad(box, 0.004, 0.006), minLat: box.minLat - 0.008 }, 360, PHONE_MAP_ASPECT);
  // the streets around the trip, for the map background (only those inside the drawn box)
  // (joined into one path: thousands of streets as separate elements would make the page heavy)
  const network = [data.segments.filter((s) => s.coords.some(proj.inBox)).map((s) => lightD(s.coords, proj.xy)).join('')];
  const shapes = Object.fromEntries(routes.map((r) => [r.id, pathD(r.path, proj.xy)]));
  const bubbles = Object.fromEntries(routes.map((r) => [r.id, bubbleSpot(r.path, routes.find((x) => x.id !== r.id).path, proj.xy)]));
  const end = (key) => ({ name: meta.places[key].name, xy: proj.xy([meta.places[key].lat, meta.places[key].lon]) });
  const ends = { from: end(DEMO.from).xy, to: end(DEMO.to).xy, fromName: end(DEMO.from).name, toName: end(DEMO.to).name };
  const moments = MOMENTS.map((m) => {
    const cond = conditionsAt(nyLocalToDate(m.at), m.weather);
    const r = scorer.evaluate(routes, cond);
    return {
      key: m.key, title: m.title, sub: `${LABELS.light[cond.light]} · ${cond.weather === 'precip' ? 'rain' : 'dry'}`,
      conditions: [LABELS.light[cond.light], LABELS.weather[cond.weather], LABELS.tod[cond.tod].replace(/ \(.*\)/, ''), LABELS.daytype[cond.daytype]],
      headline: r.summary.headline,
      options: r.options.map((o) => ({
        id: o.id, via: o.via, name: o.name, miles: (o.km * 0.621371).toFixed(1), verdict: o.verdict, verdictText: o.verdictText,
        because: o.because, label: o.label,
        pieces: o.pieces.map((p) => ({ d: pathD(p.path, proj.xy), level: p.level })),
      })),
    };
  });
  return { width: proj.width, height: proj.height, network, shapes, bubbles, ends, moments };
}
