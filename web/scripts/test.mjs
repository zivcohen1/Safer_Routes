// npm test (run from web/): checks that the app scores routes like the Python export (08_export_for_app.py), that
// route matching finds the county segments, that times turn into the right conditions, and that the verdicts behave.

import { readFileSync } from 'node:fs';
import { conditionKey, conditionsAt, nyLocalToDate } from '../lib/conditions.js';
import { boxOf, countyMeta, dataFor } from '../lib/countyData.js';
import { decodePolyline } from '../lib/geo.js';
import { makeScorer } from '../lib/score.js';

const meta = countyMeta();
const check = JSON.parse(readFileSync(new URL('./study_risk_check.json', import.meta.url), 'utf8'));
const study = Object.fromEntries(Object.entries(meta.pilot_routes).map(([id, r]) => [id, decodePolyline(r.path)]));
let failures = 0;
const ok = (cond, msg) => { if (!cond) { failures += 1; console.log(`FAIL ${msg}`); } };

// 1. The 16 study routes: the app's risk vs the Python export (both match the route line to the county segments)
const t0 = Date.now();
const scorer = makeScorer(dataFor(boxOf(Object.values(study))));
console.log(`1. Loaded the tiles around the study routes in ${Date.now() - t0} ms`);
let worst = 0;
const keyIdx = Object.fromEntries(meta.conditions.map((k, i) => [k, i]));
for (const [id, path] of Object.entries(study)) {
  const m = scorer.matchPath(path);
  const matchedKm = m.parts.reduce((a, p) => a + p.meters, 0) / 1000;
  const km = meta.pilot_routes[id].km;
  for (const [key, want] of Object.entries(check[id])) {
    const got = scorer.riskOf(m.parts, key).total / matchedKm * km;
    worst = Math.max(worst, Math.abs(got / want - 1));
  }
  ok(matchedKm / km > 0.75, `${id}: only ${Math.round(matchedKm / km * 100)}% of the route matched`);
}
console.log(`   Largest difference between the app and the Python export over 16 routes x 32 conditions: ${(worst * 100).toFixed(1)}%`);
ok(worst < 0.1, 'app and Python route risks differ by more than 10%');
ok(Object.keys(keyIdx).length === 32, 'expected 32 conditions');

// 2. Conditions from times (New Jersey local)
const cases = [
  ['2026-06-20T13:00', 'day|dry|midday|weekend'],
  ['2026-12-18T23:30', 'dark|dry|late_night|weekday'],
  ['2026-11-07T07:00', 'day|dry|morning|weekend'],
  ['2026-03-09T06:50', 'twilight|dry|morning|weekday'],
];
for (const [local, want] of cases) {
  const got = conditionKey(conditionsAt(nyLocalToDate(local), 'dry'));
  ok(got === want, `${local} expected ${want}, got ${got}`);
}
console.log('2. Times -> conditions: checked', cases.length, 'cases');

// 3. A study trip, scored (Monmouth University -> Johnny Mac's, Friday 11:30 pm, rain)
const show = (res) => {
  for (const o of res.options) {
    console.log(`   ${o.name} [${o.verdict}] ${o.label}, ${o.riskPerKm?.toFixed(2)}/km, coverage ${Math.round(o.coverage * 100)}%: ${o.verdictText}`);
    o.because.forEach((b) => console.log(`        because: ${b}`));
  }
  console.log(`   Summary: ${res.summary.headline}`);
};
const trip = scorer.pilotRoutes('CAMPUS', 'JOHNNY_MACS');
const t1 = Date.now();
const res = scorer.evaluate(trip, conditionsAt(nyLocalToDate('2026-11-06T23:30'), 'precip'));
console.log(`3. Monmouth -> Johnny Mac's, Fri 11:30 pm, rain (${res.conditionKey}), ${Date.now() - t1} ms:`);
show(res);
ok(res.options.every((o) => o.covered), 'study routes should all be scored');
ok(res.options.filter((o) => o.verdict === 'safer').length <= 1, 'at most one safer option');
ok(res.options.filter((o) => o.verdict === 'riskier').every((o) => o.because.length > 0), 'riskier routes explain why');

// 4. Google-style options keep Google's order
const fake = scorer.pilotRoutes('TARGET', 'CAMPUS').map((o, i) => ({ id: `G${i + 1}`, source: 'Google Maps', path: o.path, minutes: [12, 10, 11][i], description: `via test ${o.id}` }));
const scorer2 = makeScorer(dataFor(boxOf(fake.map((o) => o.path))));
const g = scorer2.evaluate(fake, conditionsAt(nyLocalToDate('2026-11-07T23:30'), 'dry'));
console.log('4. Google-style Target -> Monmouth, Sat 11:30 pm, dry:');
show(g);
ok(g.options.map((o) => o.id).join() === 'G1,G2,G3', 'Google order kept');
ok(g.options.every((o) => o.covered && o.pieces.length > 0), 'Google-style options matched to segments');
ok(!Object.keys(g.options[0]).some((k) => k.startsWith('_')), 'internal fields left in the output');

// 5. A route outside Monmouth County is not scored and says so (Trenton)
const far = [{ id: 'G1', source: 'Google Maps', minutes: 20, path: [[40.2206, -74.7597], [40.2300, -74.7400], [40.2400, -74.7200]] }];
const h = makeScorer(dataFor(boxOf(far.map((o) => o.path)))).evaluate(far, conditionsAt(nyLocalToDate('2026-11-07T14:00'), 'dry'));
console.log(`5. Trenton: ${h.options[0].verdict} - ${h.options[0].verdictText}`);
ok(h.options[0].verdict === 'unscored', 'a route outside the county is unscored');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
