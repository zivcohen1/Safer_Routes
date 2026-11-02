// npm test: checks that the app adds up risk exactly like train_models.py, that route matching finds
// the right road segments, and that times turn into the right conditions.

import { readFileSync } from 'node:fs';
import { conditionKey, conditionsAt, nyLocalToDate } from '../lib/conditions.js';
import { makeScorer } from '../lib/score.js';

const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const data = {
  segments: load('../data/segments.json'), risk: load('../data/risk.json'),
  facts: load('../data/facts.json'), meta: load('../data/meta.json'),
};
const check = load('./route_risk_check.json');
const scorer = makeScorer(data);
let failures = 0;
const ok = (cond, msg) => { if (!cond) { failures += 1; console.log(`FAIL ${msg}`); } };

// 1. Study routes: app risk = route_risk.csv, in every condition
let worst = 0;
for (const [id, r] of Object.entries(data.meta.pilot_routes)) {
  const route = scorer.pilotRoutes(r.from, r.to).find((o) => o.id === id);
  for (const [key, want] of Object.entries(check[id])) {
    const got = scorer.riskOf(route.parts, key).total;
    worst = Math.max(worst, Math.abs(got - want) / want);
  }
}
console.log(`1. Risk vs route_risk.csv: largest difference ${(worst * 100).toFixed(4)}%`);
ok(worst < 0.001, 'route risks differ from route_risk.csv');

// 2. Matching: feed each study route's own line through the matcher (as if Google had returned it)
for (const [id, r] of Object.entries(data.meta.pilot_routes)) {
  const truth = scorer.pilotRoutes(r.from, r.to).find((o) => o.id === id);
  const m = scorer.matchPath(truth.path);
  const trueIds = new Set(truth.parts.map((p) => p.id));
  const found = m.parts.reduce((a, p) => a + (trueIds.has(p.id) ? p.meters : 0), 0);
  const extra = m.parts.reduce((a, p) => a + (trueIds.has(p.id) ? 0 : p.meters), 0);
  const key = data.risk.conditions[0];
  const diff = scorer.riskOf(m.parts, key).total / scorer.riskOf(truth.parts, key).total - 1;
  const recall = found / (r.km * 1000);
  console.log(`2. ${id}: matched ${(recall * 100).toFixed(1)}% of its road, ${Math.round(extra)} m on other segments, risk ${(diff * 100).toFixed(1)}%`);
  ok(recall > 0.9 && extra < 150 && Math.abs(diff) < 0.08, `matching ${id}`);
}

// 3. Conditions from times (New Jersey local)
const cases = [
  ['2026-06-20T13:00', 'day|dry|midday|weekend'],          // Saturday early afternoon
  ['2026-12-18T23:30', 'dark|dry|late_night|weekday'],     // Friday 11:30 pm (Friday counts as a weekday)
  ['2026-11-07T07:00', 'day|dry|morning|weekend'],         // Saturday 7 am, sunrise about 6:30
  ['2026-03-09T06:50', 'twilight|dry|morning|weekday'],    // Monday, just before sunrise (after the clock change)
];
for (const [local, want] of cases) {
  const got = conditionKey(conditionsAt(nyLocalToDate(local), 'dry'));
  console.log(`3. ${local} -> ${got}`);
  ok(got === want, `${local} expected ${want}`);
}

// 4. A full evaluation in study-route mode
const res = scorer.evaluate(scorer.pilotRoutes('CAMPUS', 'JOHNNY_MACS'), conditionsAt(nyLocalToDate('2026-11-06T23:30'), 'precip'));
console.log(`4. Monmouth -> Johnny Mac's, Fri 11:30 pm, rain (${res.conditionKey}):`);
for (const o of res.options) console.log(`   ${o.safest ? '*' : ' '} ${o.name}: ${o.label}, ${o.riskPerKm.toFixed(2)}/km, trip ${o.tripRisk.toFixed(1)} | ${o.reasons[0]}`);
ok(res.options.filter((o) => o.safest).length === 1, 'exactly one safest option');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
