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

// 4. A full evaluation in study-route mode (kept in the order given, one route marked safer, the other riskier)
const show = (res) => {
  for (const o of res.options) {
    console.log(`   ${o.name} ${o.via} [${o.verdict}] ${o.label}, ${o.riskPerKm?.toFixed(2)}/km: ${o.verdictText}`);
    o.because.forEach((b) => console.log(`        because: ${b}`));
  }
  console.log(`   Summary: ${res.summary.headline}`);
  res.summary.why.forEach((w) => console.log(`     - ${w}`));
};
const res = scorer.evaluate(scorer.pilotRoutes('CAMPUS', 'JOHNNY_MACS'), conditionsAt(nyLocalToDate('2026-11-06T23:30'), 'precip'));
console.log(`4. Monmouth -> Johnny Mac's, Fri 11:30 pm, rain (${res.conditionKey}):`);
show(res);
ok(res.options.filter((o) => o.verdict === 'safer').length === 1, 'exactly one safer option');
ok(res.options.filter((o) => o.verdict === 'riskier').every((o) => o.because.length > 0), 'riskier routes explain why');
ok(res.options.find((o) => o.verdict === 'safer').because.length > 0, 'safer route explains why');

// 5. As if Google had returned the Target -> Monmouth options: Google's order must stay as it is
const times = [12, 10, 11];
const fake = scorer.pilotRoutes('TARGET', 'CAMPUS').map((o, i) => ({ id: `G${i + 1}`, source: 'Google Maps', path: o.path, minutes: times[i], description: `via test ${o.id}` }));
const g = scorer.evaluate(fake, conditionsAt(nyLocalToDate('2026-11-07T23:30'), 'dry'));
console.log(`5. Google-style Target -> Monmouth, Sat 11:30 pm, dry:`);
show(g);
ok(g.options.map((o) => o.id).join() === 'G1,G2,G3' && g.options.map((o) => o.minutes).join() === times.join(), 'Google order kept');
ok(new Set(g.options.map((o) => o.name)).size === 3 && g.options[0].name === 'the test T4C route', 'named after Google\'s via road');
ok(g.options.every((o) => o.covered && o.pieces.length > 0), 'Google-style options matched to segments');
const leaked = Object.keys(g.options[0]).filter((k) => k.startsWith('_'));
ok(!leaked.length, `internal fields left in output: ${leaked}`);

// 6. A route outside the pilot area is not scored and says so
const far = [{ id: 'G1', source: 'Google Maps', minutes: 20, path: [[40.40, -74.30], [40.45, -74.35]] }, fake[0]];
const h = scorer.evaluate(far, conditionsAt(nyLocalToDate('2026-11-07T14:00'), 'dry'));
console.log('6. One route outside the pilot area:');
show(h);
ok(h.options[0].verdict === 'unscored' && h.options[1].verdict === 'only', 'unscored route handled');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
