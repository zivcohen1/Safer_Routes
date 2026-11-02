// Score route options with the exported model numbers (web/data, made by export_for_app.py).
//
// A route's risk = sum over its road segments of
//     (segment's predicted risk per km in this condition) x (km driven on that segment)
// = expected severity-weighted crashes per million trips. Risk per km decides the label
// (Safe / Caution / Dangerous, same cutoffs as train_models.py); risk per trip decides the safest option.

import { conditionKey } from './conditions.js';
import { angleDiff, densify, heading, lineLength, makeProjector, pointToSegment } from './geo.js';

const STEP = 10;            // meters between sample points on a route
const MAX_OFF = 20;         // a route point within 20 m of a segment is on that segment
const MIN_COVERAGE = 0.6;   // below this share of known road, a route is "not covered"
const LIGHT_FALLBACK = { day: ['twilight', 'dark'], twilight: ['dark', 'day'], dark: ['twilight', 'day'] };

const pct = (x) => `${Math.round(x * 100)}%`;

export function makeScorer({ segments, risk, facts, meta }) {
  const index = Object.fromEntries(risk.conditions.map((k, i) => [k, i]));
  const project = makeProjector(40.27, -74.01);
  // A one-way segment's shape is not always stored in the driving direction; the study routes say which
  // way traffic goes on it (every route drives a one-way segment the same way).
  const drivenReversed = {};
  for (const r of Object.values(meta.pilot_routes)) for (const [sid, rev] of r.segments) drivenReversed[sid] = rev;
  const segs = {};
  for (const s of segments) {
    const xy = s.coords.map(project);
    const flip = s.oneway && drivenReversed[s.id] ? 180 : 0;
    const edges = [];
    for (let i = 1; i < xy.length; i += 1) edges.push({ a: xy[i - 1], b: xy[i], heading: (heading(xy[i - 1], xy[i]) + flip) % 360 });
    segs[s.id] = { ...s, edges };
  }
  const segList = Object.values(segs);
  const { safe_up_to: safeCut, caution_up_to: cautionCut } = meta.label_cutoffs;

  function resolveKey(cond) {
    const key = conditionKey(cond);
    if (key in index) return { key, note: null };
    for (const light of LIGHT_FALLBACK[cond.light] || []) {
      const k = conditionKey({ ...cond, light });
      if (k in index) return { key: k, note: `No data for ${cond.light} in this time slot; used ${light}.` };
    }
    for (const daytype of ['weekday', 'weekend']) {
      const k = conditionKey({ ...cond, daytype });
      if (k in index) return { key: k, note: `Used ${daytype} numbers.` };
    }
    return { key: risk.conditions[0], note: 'Condition not in the data; used a default.' };
  }

  const label = (rpk) => (rpk <= safeCut ? 'Safe' : rpk <= cautionCut ? 'Caution' : 'Dangerous');

  // ---- the 16 study routes: their exact segment lists ----
  function pilotRoutes(from, to) {
    return Object.entries(meta.pilot_routes)
      .filter(([, r]) => r.from === from && r.to === to)
      .map(([id, r]) => {
        const path = [];
        for (const [sid, rev] of r.segments) {
          const pts = rev ? [...segs[sid].coords].reverse() : segs[sid].coords;
          path.push(...(path.length ? pts.slice(1) : pts));
        }
        return { id, source: 'study route', parts: r.segments.map(([sid]) => ({ id: sid, meters: segs[sid].length_m })), path, totalM: r.km * 1000 };
      });
  }

  // ---- any other line (a Google route): find the segments it drives on ----
  function matchPath(path) {
    const samples = densify(path, project, STEP);
    const hits = new Map();
    const order = [];
    for (const p of samples) {
      let best = null;
      for (const s of segList) {
        for (const e of s.edges) {
          if (s.oneway && angleDiff(p.heading, e.heading) > 90) continue;   // wrong side of a divided road
          const d = pointToSegment(p.xy, e.a, e.b);
          if (d <= MAX_OFF && (!best || d < best.d)) best = { d, id: s.id };
        }
      }
      if (!best) continue;
      if (!hits.has(best.id)) { hits.set(best.id, 0); order.push(best.id); }
      hits.set(best.id, hits.get(best.id) + STEP);
    }
    const parts = order
      .map((id) => ({ id, meters: Math.min(hits.get(id), segs[id].length_m) }))
      .filter((p) => p.meters >= Math.min(30, 0.5 * segs[p.id].length_m));   // skip brushes at intersections
    return { parts, totalM: Math.max(samples.length * STEP, lineLength(path)) };
  }

  function riskOf(parts, key) {
    const i = index[key];
    let total = 0;
    const per = parts.map((p) => {
      const r = risk.rates[p.id][i] * (p.meters / 1000);
      total += r;
      return { ...p, risk: r };
    });
    return { total, per };
  }

  function stretches(per) {
    const out = [];
    for (const p of per) {
      const s = segs[p.id];
      const name = `${s.road}|${s.town}`;
      const last = out[out.length - 1];
      if (last && last.name === name) { last.km += p.meters / 1000; last.risk += p.risk; } else {
        out.push({ name, road: s.road, town: s.town, km: p.meters / 1000, risk: p.risk });
      }
    }
    return out;
  }

  function factsOf(parts) {
    const sum = {};
    for (const p of parts) {
      const share = Math.min(1, p.meters / segs[p.id].length_m);
      for (const [k, v] of Object.entries(facts[p.id] || {})) sum[k] = (sum[k] || 0) + v * share;
    }
    for (const k of Object.keys(sum)) sum[k] = Math.round(sum[k]);
    return sum;
  }

  function mainRoads(parts) {
    const km = new Map();
    const first = new Map();
    parts.forEach((p, i) => {
      const road = segs[p.id].road;
      if (road === 'unnamed road' || segs[p.id].highway === 'service') return;
      km.set(road, (km.get(road) || 0) + p.meters / 1000);
      if (!first.has(road)) first.set(road, i);
    });
    return [...km.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
      .sort((a, b) => first.get(a[0]) - first.get(b[0])).map(([road]) => road);
  }

  function reasons(parts, cond, key, total, per) {
    const out = [];
    const st = stretches(per);
    if (st.length && total > 0) {
      const top = st.reduce((a, b) => (b.risk > a.risk ? b : a));
      out.push(`Highest-risk stretch: ${top.road} in ${top.town}, ${pct(top.risk / total)} of this route's risk in ${top.km.toFixed(1)} km.`);
    }
    const flipped = resolveKey({ ...cond, weather: cond.weather === 'precip' ? 'dry' : 'precip' }).key;
    const other = riskOf(parts, flipped).total;
    if (cond.weather === 'precip' && other > 0) {
      out.push(`Rain or snow expected: about ${pct(total / other - 1)} more risk on this route than on a dry day.`);
    } else if (total > 0) {
      out.push(`Dry roads expected. If it rains, risk on this route rises about ${pct(other / total - 1)}.`);
    }
    const f = factsOf(parts);
    if (cond.tod === 'late_night' || cond.tod === 'evening' || cond.light !== 'day') {
      if (f.alcohol > 0) {
        out.push(`${f.alcohol} past crashes on this route involved alcohol${f.alcohol_weekend_late_night ? `, ${f.alcohol_weekend_late_night} of them on weekend late nights` : ''} (2019–2025).`);
      }
      if (cond.light !== 'day' && f.crashes > 0) out.push(`${pct(f.dark / f.crashes)} of its past crashes happened in the dark.`);
    } else if (f.crashes > 0) {
      out.push(`${f.crashes} past crashes on this route (2019–2025), ${pct(f.injury / f.crashes)} with an injury.`);
    }
    const busy = parts.map((p) => segs[p.id]).filter((s) => s.aadt_source === 'count' && s.aadt >= 20000)
      .sort((a, b) => b.aadt - a.aadt)[0];
    if (busy) {
      out.push(`Busiest road: ${busy.road} (about ${(Math.round(busy.aadt / 100) * 100).toLocaleString('en-US')} vehicles a day). Risk is measured per car, so heavy traffic alone doesn't make a road look dangerous.`);
    }
    return out;
  }

  // options: [{ id, name?, source, path, parts?, totalM?, minutes?, description? }]
  function evaluate(options, cond) {
    const { key, note } = resolveKey(cond);
    const scored = options.map((o) => {
      const m = o.parts ? { parts: o.parts, totalM: o.totalM } : matchPath(o.path);
      const { total, per } = riskOf(m.parts, key);
      const matchedKm = m.parts.reduce((a, p) => a + p.meters, 0) / 1000;
      const totalKm = m.totalM / 1000;
      const coverage = totalKm ? Math.min(1, matchedKm / totalKm) : 0;
      const riskPerKm = matchedKm ? total / matchedKm : null;
      const covered = coverage >= MIN_COVERAGE && riskPerKm !== null;
      const roads = mainRoads(m.parts);
      return {
        id: o.id, source: o.source, description: o.description || '', minutes: o.minutes ?? null,
        name: `${o.name || o.id}${roads.length ? ` via ${roads.join(', ')}` : ''}`,
        roads, km: totalKm, coverage, riskPerKm, covered,
        tripRisk: covered ? riskPerKm * totalKm : null,   // unknown road counted at the route's own per-km risk
        label: covered ? label(riskPerKm) : 'Not covered',
        reasons: covered ? reasons(m.parts, cond, key, total, per) : ['Most of this route is outside the study roads, so it is not scored.'],
        path: o.path,
      };
    });
    const ok = scored.filter((s) => s.covered);
    const best = ok.length ? Math.min(...ok.map((s) => s.tripRisk)) : null;
    for (const s of scored) {
      s.safest = s.covered && s.tripRisk === best && ok.length > 1;
      s.vsSafest = s.covered && best ? s.tripRisk / best - 1 : null;
    }
    scored.sort((a, b) => (a.covered === b.covered ? (a.tripRisk ?? 0) - (b.tripRisk ?? 0) : a.covered ? -1 : 1));
    return { conditionKey: key, conditionNote: note, options: scored };
  }

  return { evaluate, pilotRoutes, matchPath, resolveKey, riskOf, label };
}
