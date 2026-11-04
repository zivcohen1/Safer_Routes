// Score route options with the exported model numbers (web/data, made by export_for_app.py).
//
// A route's risk = sum over its road segments of
//     (segment's predicted risk per km in this condition) x (km driven on that segment)
// = expected severity-weighted crashes per million trips. Risk per km decides the label
// (Safe / Caution / Dangerous, same cutoffs as train_models.py); risk per trip decides the safest option.

import { conditionKey } from './conditions.js';
import { angleDiff, decodePolyline, densify, heading, lineLength, makeProjector, pointToSegment } from './geo.js';

const STEP = 10;            // meters between sample points on a route
const MAX_OFF = 20;         // a route point within 20 m of a segment is on that segment
const MIN_COVERAGE = 0.6;   // below this share of studied road, a route is not scored
const LIGHT_FALLBACK = { day: ['twilight', 'dark'], twilight: ['dark', 'day'], dark: ['twilight', 'day'] };

const pct = (x) => `${Math.round(x * 100)}%`;

export function makeScorer({ segments, risk, facts, meta }) {
  const index = Object.fromEntries(risk.conditions.map((k, i) => [k, i]));
  const project = makeProjector(40.27, -74.01);
  // A one-way segment's shape is not always stored in the driving direction; the study routes say which
  // way traffic goes on it (every route drives a one-way segment the same way).
  const drivenReversed = {};
  for (const r of Object.values(meta.pilot_routes)) for (const [sid, rev] of r.segments || []) drivenReversed[sid] = rev;
  const segs = {};
  for (const s of segments) {
    const xy = s.coords.map(project);
    const flip = s.oneway && drivenReversed[s.id] ? 180 : 0;
    const edges = [];
    for (let i = 1; i < xy.length; i += 1) edges.push({ a: xy[i - 1], b: xy[i], heading: (heading(xy[i - 1], xy[i]) + flip) % 360 });
    segs[s.id] = { ...s, edges };
  }
  const segList = Object.values(segs);
  // A grid of 50 m cells -> the segment edges that pass through them, so matching a route only looks nearby
  const CELL = 50;
  const grid = new Map();
  const cellKey = (cx, cy) => `${cx},${cy}`;
  for (const s of segList) {
    for (const e of s.edges) {
      const x0 = Math.floor(Math.min(e.a[0], e.b[0]) / CELL); const x1 = Math.floor(Math.max(e.a[0], e.b[0]) / CELL);
      const y0 = Math.floor(Math.min(e.a[1], e.b[1]) / CELL); const y1 = Math.floor(Math.max(e.a[1], e.b[1]) / CELL);
      for (let cx = x0; cx <= x1; cx += 1) for (let cy = y0; cy <= y1; cy += 1) {
        const k = cellKey(cx, cy);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push([s, e]);
      }
    }
  }
  const nearby = (xy) => {
    const cx = Math.floor(xy[0] / CELL); const cy = Math.floor(xy[1] / CELL);
    const out = [];
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) { const c = grid.get(cellKey(cx + dx, cy + dy)); if (c) out.push(...c); }
    return out;
  };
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
        if (r.path) return { id, source: 'study route', path: decodePolyline(r.path), totalM: r.km * 1000 };   // county data: matched like Google
        const path = [];
        for (const [sid, rev] of r.segments) {
          const pts = rev ? [...segs[sid].coords].reverse() : segs[sid].coords;
          path.push(...(path.length ? pts.slice(1) : pts));
        }
        return { id, source: 'study route', parts: r.segments.map(([sid]) => ({ id: sid, meters: segs[sid].length_m })), path, totalM: r.km * 1000 };
      })
      .sort((a, b) => a.totalM - b.totalM);
  }

  // ---- any other line (a Google route): find the segments it drives on ----
  function matchPath(path) {
    const samples = densify(path, project, STEP);
    const hits = new Map();
    const order = [];
    for (const p of samples) {
      let best = null;
      for (const [s, e] of nearby(p.xy)) {
        if (s.oneway && angleDiff(p.heading, e.heading) > 90) continue;   // wrong side of a divided road
        const d = pointToSegment(p.xy, e.a, e.b);
        if (d <= MAX_OFF && (!best || d < best.d)) best = { d, id: s.id };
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

  // A segment's risk per km in a condition key, or (no forecast yet) in a mix of dry and wet: {dry, wet, p}
  function rateOf(id, key) {
    const r = risk.rates[id];
    if (typeof key === 'string') return r[index[key]];
    return (1 - key.p) * r[index[key.dry]] + key.p * r[index[key.wet]];
  }

  // The key to score with: one condition, or, when there is no forecast (cond.pWet = the chance of a wet hour in
  // that month and time of day in past years), the expected risk: (1 - p) x dry + p x wet
  function scoringKey(cond) {
    if (cond.pWet == null) return resolveKey(cond);
    const dry = resolveKey({ ...cond, weather: 'dry' });
    const wet = resolveKey({ ...cond, weather: 'precip' });
    return { key: { dry: dry.key, wet: wet.key, p: cond.pWet }, note: dry.note || wet.note };
  }

  function riskOf(parts, key) {
    let total = 0;
    const per = parts.map((p) => {
      const r = rateOf(p.id, key) * (p.meters / 1000);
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
    if (cond.pWet != null) {   // no forecast yet: the risk already counts the chance of wet weather from past years
      const dryT = riskOf(parts, key.dry).total;
      const wetT = riskOf(parts, key.wet).total;
      if (dryT > 0) out.push(`No forecast yet, so this counts the ${pct(cond.pWet)} chance of ${cond.wetWord || 'rain'} from past years. If it does rain, risk on this route is about ${pct(wetT / dryT - 1)} higher than on a dry day.`);
    } else {
      const other = riskOf(parts, resolveKey({ ...cond, weather: cond.weather === 'precip' ? 'dry' : 'precip' }).key).total;
      if (cond.weather === 'precip' && other > 0) {
        out.push(`${cond.wetLabel || 'Rain'} expected: about ${pct(total / other - 1)} more risk on this route than on a dry day.`);
      } else if (total > 0) {
        out.push(`Dry roads expected. If it rains, risk on this route rises about ${pct(other / total - 1)}.`);
      }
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

  // Colored pieces of a route for the map: each studied segment by its own risk level
  function pieces(parts, key) {
    return parts.map((p) => {
      const r = rateOf(p.id, key);
      return { path: segs[p.id].coords, level: r <= safeCut ? 'low' : r <= cautionCut ? 'medium' : 'high' };
    });
  }

  // ---- comparing two routes: what makes `a` riskier than `b` ----
  // The stretch (road in a town) whose risk differs most between the two routes is the main reason.
  function biggestGap(a, b) {
    const sum = (st) => st.reduce((m, x) => m.set(x.name, (m.get(x.name) || 0) + x.risk), new Map());
    const ra = sum(a._st);
    const rb = sum(b._st);
    let best = null;
    for (const [name, r] of ra) {
      const gap = r - (rb.get(name) || 0);
      if (!best || gap > best.gap) best = { name, gap, risk: r, onOther: rb.has(name) };
    }
    if (!best || best.gap <= 0) return null;
    const [road, town] = best.name.split('|');
    return { road, town, share: best.risk / a._total, onOther: best.onOther };
  }

  const isNight = (cond) => cond.tod === 'late_night' || cond.tod === 'evening' || cond.light !== 'day';
  const perMile = (o) => ((o._facts.crashes || 0) / Math.max(o.km, 0.1)) * 1.609;

  // Why `a` is riskier than `b` (shown on the riskier route's card)
  function whyRiskier(a, b, cond) {
    const out = [];
    const g = biggestGap(a, b);
    if (g) {
      out.push(g.onOther
        ? `More of the trip on ${g.road} in ${g.town}, which carries ${pct(g.share)} of its risk.`
        : `It uses ${g.road} in ${g.town}, which carries ${pct(g.share)} of its risk; ${b.name} avoids it.`);
    }
    if (cond.weather === 'precip' && a._rainLift > b._rainLift + 0.05) {
      out.push(`Rain hits it harder: its risk goes up about ${pct(a._rainLift)}, vs ${pct(b._rainLift)} on ${b.name}.`);
    }
    if (isNight(cond) && (a._facts.alcohol || 0) > (b._facts.alcohol || 0)) {
      out.push(`More drunk-driving crashes in the past: ${a._facts.alcohol} vs ${b._facts.alcohol || 0} on ${b.name} (2019–2025).`);
    }
    if (cond.light !== 'day' && a._facts.crashes && b._facts.crashes
        && a._facts.dark / a._facts.crashes > b._facts.dark / b._facts.crashes + 0.05) {
      out.push(`More of its past crashes happened in the dark: ${pct(a._facts.dark / a._facts.crashes)} vs ${pct(b._facts.dark / b._facts.crashes)}.`);
    }
    if (out.length < 2 && perMile(a) > perMile(b) * 1.2) {
      out.push(`More past crashes per mile: ${perMile(a).toFixed(0)} vs ${perMile(b).toFixed(0)} on ${b.name} (2019–2025).`);
    }
    return out.slice(0, 3);
  }

  // Why `b` is safer than `a` (shown on the safer route's card and in the summary)
  function whySafer(b, a, cond) {
    const out = [];
    const g = biggestGap(a, b);
    if (g) {
      out.push(g.onOther
        ? `Less of the trip on ${g.road} in ${g.town}, which carries ${pct(g.share)} of ${a.name}'s risk.`
        : `It avoids ${g.road} in ${g.town}, which carries ${pct(g.share)} of ${a.name}'s risk.`);
    }
    if (cond.weather === 'precip' && a._rainLift > b._rainLift + 0.05) {
      out.push(`Rain hurts it less: its risk goes up about ${pct(b._rainLift)}, vs ${pct(a._rainLift)} on ${a.name}.`);
    }
    if (isNight(cond) && (a._facts.alcohol || 0) > (b._facts.alcohol || 0)) {
      out.push(`Fewer drunk-driving crashes in the past: ${b._facts.alcohol || 0} vs ${a._facts.alcohol} on ${a.name} (2019–2025).`);
    }
    if (out.length < 2 && perMile(a) > perMile(b) * 1.2) {
      out.push(`Fewer past crashes per mile: ${perMile(b).toFixed(0)} vs ${perMile(a).toFixed(0)} on ${a.name} (2019–2025).`);
    }
    return out.slice(0, 3);
  }

  const SIMILAR = 0.05;   // routes within 5% of the lowest risk count as "about as safe"

  // options: [{ id, name?, source, path, parts?, totalM?, minutes?, meters?, description? }]
  // Keeps the order they come in (Google's order). Adds to each one: its risk and label, and a verdict
  // compared with the other options ("safer" / "similar" / "riskier" / "unscored") with the reasons why.
  function evaluate(options, cond) {
    const { key, note } = scoringKey(cond);
    const flipped = cond.pWet != null ? key.wet : resolveKey({ ...cond, weather: cond.weather === 'precip' ? 'dry' : 'precip' }).key;
    const scored = options.map((o, i) => {
      const m = o.parts ? { parts: o.parts, totalM: o.totalM } : matchPath(o.path);
      const { total, per } = riskOf(m.parts, key);
      const matchedKm = m.parts.reduce((a, p) => a + p.meters, 0) / 1000;
      const totalKm = (o.meters ?? m.totalM) / 1000;   // Google's own distance when it gives one
      const coverage = totalKm ? Math.min(1, matchedKm / totalKm) : 0;
      const riskPerKm = matchedKm ? total / matchedKm : null;
      const covered = coverage >= MIN_COVERAGE && riskPerKm !== null;
      const roads = mainRoads(m.parts);
      const other = riskOf(m.parts, flipped).total;
      return {
        id: o.id, source: o.source, minutes: o.minutes ?? null, traffic: o.traffic ?? null, order: i + 1,
        name: `Route ${i + 1}`,   // replaced below by "the <road> route" when that is unique
        via: o.description || (roads.length ? `via ${roads[0]}` : ''),
        roads, km: totalKm, coverage, riskPerKm, covered,
        tripRisk: covered ? riskPerKm * totalKm : null,   // unknown road counted at the route's own per-km risk
        label: covered ? label(riskPerKm) : 'Not enough data',
        details: covered ? [
          ...(coverage < 0.9 ? [`${pct(1 - coverage)} of this route is outside Monmouth County, so not in our crash data. That part is counted at the same risk per km as the rest.`] : []),
          ...reasons(m.parts, cond, key, total, per),
        ] : [],
        path: o.path,
        pieces: pieces(m.parts, key),
        _st: stretches(per), _total: total, _facts: factsOf(m.parts),
        _rainLift: cond.pWet != null
          ? (riskOf(m.parts, key.dry).total > 0 ? other / riskOf(m.parts, key.dry).total - 1 : 0)
          : total > 0 ? (cond.weather === 'precip' ? total / other - 1 : other / total - 1) : 0,
      };
    });

    // Names people recognize: "the Norwood Ave route" (Google's "via ..." road), else "Route 2"
    const short = scored.map((s) => s.via.replace(/^via /, '').trim());
    scored.forEach((s, i) => {
      if (short[i] && short.filter((x) => x === short[i]).length === 1) s.name = `the ${short[i]} route`;
    });
    const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

    const ok = scored.filter((s) => s.covered);
    const best = ok.length ? ok.reduce((a, b) => (b.tripRisk < a.tripRisk ? b : a)) : null;
    const similar = ok.filter((s) => s.tripRisk <= best.tripRisk * (1 + SIMILAR));
    const riskier = ok.filter((s) => !similar.includes(s));
    const oneSafer = similar.length === 1 && riskier.length > 0;
    const others = (s) => ok.filter((x) => x !== s);
    const names = (list) => list.map((x) => x.name).join(list.length === 2 ? ' and ' : ', ');

    for (const s of scored) {
      s.vsSafest = s.covered && best ? s.tripRisk / best.tripRisk - 1 : null;
      s.minutesVsSafest = s.minutes != null && best?.minutes != null && s !== best ? s.minutes - best.minutes : null;
      if (!s.covered) {
        s.verdict = 'unscored';
        s.verdictText = `Not scored: only ${pct(s.coverage)} of this route is on roads in our crash data (Monmouth County).`;
        s.because = [];
      } else if (ok.length === 1) {
        s.verdict = 'only';
        s.verdictText = scored.length === 1
          ? `Google found only this route, so there is nothing to compare. Risk level right now: ${s.label}.`
          : 'The only route on roads in our crash data, so there is nothing to compare it with.';
        s.because = [];
      } else if (s === best && oneSafer) {
        const gaps = riskier.map((x) => x.tripRisk / s.tripRisk - 1);
        const lo = Math.min(...gaps.map((g) => 1 - 1 / (1 + g)));
        const hi = Math.max(...gaps.map((g) => 1 - 1 / (1 + g)));
        s.verdict = 'safer';
        s.verdictText = riskier.length === 1
          ? `${pct(lo)} less crash risk than ${riskier[0].name}.`
          : `Lowest crash risk: ${pct(lo)}–${pct(hi)} less than ${names(riskier)}.`;
        // explain against the riskier route that comes first in Google's order
        s.because = whySafer(s, riskier[0], cond);
      } else if (similar.includes(s)) {
        s.verdict = 'similar';
        s.verdictText = riskier.length
          ? `About as safe as ${names(similar.filter((x) => x !== s))} (within 5%) and safer than ${names(riskier)}.`
          : `About the same crash risk as ${names(others(s))} (within 5%).`;
        s.because = riskier.length ? whySafer(s, riskier[0], cond) : [];
      } else {
        s.verdict = 'riskier';
        const d = s.minutes != null && best.minutes != null ? s.minutes - best.minutes : null;
        const time = d == null ? '' : d < 0 ? `, but this one is ${-d} min faster` : d > 0 ? ` and is ${d} min faster` : ', same travel time';
        s.verdictText = `${cap(best.name)} has ${pct(1 - best.tripRisk / s.tripRisk)} less crash risk than this one${time}.`;
        s.because = whyRiskier(s, best, cond);
      }
    }

    let headline;
    let why = [];
    if (!ok.length) {
      headline = 'These routes are mostly outside the roads in our crash data (Monmouth County, NJ), so they are not scored.';
    } else if (ok.length === 1 && scored.length === 1) {
      headline = `Google found one route for this trip, so there is nothing to compare. Its risk level right now: ${ok[0].label}.`;
    } else if (ok.length === 1) {
      headline = `Only ${ok[0].name} is on roads in our crash data (Monmouth County), so there is nothing to compare it with.`;
    } else if (!riskier.length) {
      headline = 'All routes have about the same crash risk (within 5%). Pick the one you like.';
    } else if (oneSafer) {
      const d = best.minutes != null && riskier[0].minutes != null ? best.minutes - riskier[0].minutes : null;
      const time = d == null ? '' : d === 0 ? ', same travel time' : d < 0 ? `, and it is ${-d} min faster` : ` for ${d} more min`;
      headline = `${cap(best.name)} is the safer choice: ${pct(1 - best.tripRisk / riskier[0].tripRisk)} less crash risk than ${riskier[0].name}${time}.`;
      why = whySafer(best, riskier[0], cond);
    } else {
      headline = `${cap(names(similar))} are about equally safe; ${names(riskier)} ${riskier.length === 1 ? 'is' : 'are'} riskier.`;
    }
    const unscored = scored.filter((s) => !s.covered);
    if (ok.length && unscored.length) why.push(`${cap(names(unscored))} ${unscored.length === 1 ? 'is' : 'are'} mostly outside our crash data, so not scored.`);

    for (const s of scored) for (const k of Object.keys(s)) if (k.startsWith('_')) delete s[k];
    return { conditionKey: typeof key === 'string' ? key : `${key.dry} (${pct(1 - key.p)}) + ${key.wet} (${pct(key.p)})`, conditionNote: note, hasTimes: scored.every((s) => s.minutes != null), summary: { headline, why }, options: scored };
  }

  return { evaluate, pilotRoutes, matchPath, resolveKey, riskOf, label };
}
