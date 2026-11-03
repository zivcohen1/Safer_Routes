// Numbers and drawings for the landing page, computed when the site is built (server side) from the same data
// the app uses, so the page never shows a number the model didn't produce.

import segments from '../data/segments.json';
import risk from '../data/risk.json';
import facts from '../data/facts.json';
import meta from '../data/meta.json';
import { conditionsAt, nyLocalToDate, LABELS } from './conditions.js';
import { makeScorer } from './score.js';

const scorer = makeScorer({ segments, risk, facts, meta });

// Model results on the unseen test year 2025 (model_comparison.csv from train_models.py, final run).
// Poisson deviance: lower is better. The random forest was chosen on 2024, before 2025 was looked at.
export const MODEL_RESULTS = [
  { name: 'Random forest', test: 0.3690, chosen: true },
  { name: 'XGBoost', test: 0.3635 },
  { name: 'Poisson regression', test: 0.3883 },
  { name: 'Gradient boosting', test: 0.3914 },
  { name: 'KNN', test: 0.4487 },
  { name: 'Baseline (condition average)', test: 0.4311, baseline: true },
];

// From check_fit_output.txt: share of segment pairs put in the right order (training vs unseen 2025),
// and what a model that knew every segment's true risk would reach on one year of random crashes.
export const RANKING = { train: 80.2, test: 66.6, ceiling: 74 };

export const STATS = {
  crashes: 18917, routeCrashes: 2436, years: '2019–2025', towns: 8, segments: segments.length, routes: 16,
  trips: 6, conditions: risk.conditions.length, rows: 30304, roadKm: 38.5, geocoded: 97, geocodeErrorM: 10,
  trafficCounts: 20,
};

export const CONDITION_RATES = meta.condition_effects_2020_2024;   // crashes per million vehicle-km, 2020–2024

export const TOWNS = ['West Long Branch', 'Long Branch', 'Eatontown', 'Oceanport', 'Ocean Township', 'Deal', 'Allenhurst',
  'Asbury Park'];

// ---- drawing: lat/lon -> SVG coordinates ----
function projector(bounds, width, aspect = null) {
  let { minLat, maxLat, minLon, maxLon } = bounds;
  const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
  if (aspect) {   // widen or heighten the box (around its center) to exactly width:height = aspect
    const w0 = (maxLon - minLon) * k;
    const h0 = maxLat - minLat;
    if (w0 / h0 < aspect) { const extra = (h0 * aspect - w0) / k / 2; minLon -= extra; maxLon += extra; }
    else { const extra = (w0 / aspect - h0) / 2; minLat -= extra; maxLat += extra; }
  }
  const w = (maxLon - minLon) * k;
  const h = maxLat - minLat;
  const scale = width / w;
  return { width, height: h * scale, xy: ([lat, lon]) => [(lon - minLon) * k * scale, (maxLat - lat) * scale] };
}

const pathD = (pts, xy) => pts.map((p, i) => { const [x, y] = xy(p); return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`; }).join('');

function boundsOf(points, padLat, padLon) {
  const lats = points.map((p) => p[0]);
  const lons = points.map((p) => p[1]);
  return { minLat: Math.min(...lats) - padLat, maxLat: Math.max(...lats) + padLat, minLon: Math.min(...lons) - padLon, maxLon: Math.max(...lons) + padLon };
}

// The whole pilot road network (every segment), with the four places
export function networkDrawing(width = 600) {
  const all = segments.flatMap((s) => s.coords);
  const proj = projector(boundsOf(all, 0.004, 0.006), width);
  const roads = segments.filter((s) => s.highway !== 'service').map((s) => ({ d: pathD(s.coords, proj.xy), main: ['trunk', 'primary', 'secondary'].includes(s.highway) }));
  const places = Object.entries(meta.places).map(([key, p]) => { const [x, y] = proj.xy([p.lat, p.lon]); return { key, name: p.name, x, y }; });
  return { width: proj.width, height: proj.height, roads, places };
}

// ---- the interactive example: Monmouth University -> Johnny Mac's at different moments ----
const DESCRIPTIONS = { T5A: 'via Norwood Ave', T5B: 'via Monmouth Rd' };
export const PHONE_MAP_ASPECT = 296 / 470;
const MOMENTS = [
  { key: 'noon', title: 'Tuesday, noon', at: '2026-11-10T12:00', weather: 'dry' },
  { key: 'rain', title: 'Wednesday, 5:30 pm', at: '2026-11-11T17:30', weather: 'precip' },
  { key: 'late', title: 'Saturday, 1:30 am', at: '2026-11-14T01:30', weather: 'dry' },
];

// Where the "Safer" / "Riskier" bubble goes: middle part of the route, farthest from the other route
function bubbleSpot(path, other, xy) {
  const pts = path.map(xy);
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
  const routes = scorer.pilotRoutes('CAMPUS', 'JOHNNY_MACS').map((o) => ({ ...o, description: DESCRIPTIONS[o.id] }));
  const allPts = routes.flatMap((r) => r.path);
  // The phone's map area is 296 x 470 px (see .phoneMap); the bottom sheet covers the last ~4%, so pad the south more
  const box = boundsOf(allPts, 0.004, 0.006);
  box.minLat -= 0.004;
  const proj = projector(box, 360, PHONE_MAP_ASPECT);
  const network = segments.filter((s) => s.highway !== 'service').map((s) => pathD(s.coords, proj.xy));
  const shapes = Object.fromEntries(routes.map((r) => [r.id, pathD(r.path, proj.xy)]));
  const bubbles = Object.fromEntries(routes.map((r) => {
    const other = routes.find((x) => x.id !== r.id);
    return [r.id, bubbleSpot(r.path, other.path, proj.xy)];
  }));
  const ends = { from: proj.xy([meta.places.CAMPUS.lat, meta.places.CAMPUS.lon]), to: proj.xy([meta.places.JOHNNY_MACS.lat, meta.places.JOHNNY_MACS.lon]) };

  const moments = MOMENTS.map((m) => {
    const cond = conditionsAt(nyLocalToDate(m.at), m.weather);
    const r = scorer.evaluate(routes, cond);
    return {
      key: m.key, title: m.title, sub: `${LABELS.light[cond.light]} · ${cond.weather === 'precip' ? 'rain' : 'dry'}`,
      conditions: [LABELS.light[cond.light], LABELS.weather[cond.weather], LABELS.tod[cond.tod], LABELS.daytype[cond.daytype]],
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

// The NJ 36 story: crashes per km on the T4A (Route 36) and T4B (Parker Rd) options, 2019–2024 complete town-years
// (crashes_on_segments.csv, use = True), and route_risk.csv for the safest option per condition
export const NJ36 = { rawPerKmNJ36: 97, rawPerKmParker: 16, carsPerDay: 60884, safestIn: 29, of: 32 };
