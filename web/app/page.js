// The landing page: what Safer Routes does, how it works, and what the model found.
// A server component: every number and drawing is computed at build time from web/data/county (see lib/landing.js).

import Link from 'next/link';
import s from './landing.module.css';
import Reveal from '../components/landing/Reveal';
import TripDemo from '../components/landing/TripDemo';
import HomeSearch from '../components/landing/HomeSearch';
import HowItWorks, { NextArrow } from '../components/landing/HowItWorks';
import {
  BUSY, CONDITION_RATES, MODEL, MODEL_RESULTS, PLACE_NAMES, RANKING, STATS, networkDrawing, tripExample,
} from '../lib/landing';

export const metadata = {
  title: 'Safer Routes · The fastest way isn’t always the safest',
  description: 'Safer Routes checks Google Maps’ driving routes against seven years of New Jersey crash records, the weather and the light outside, and tells you which one is safer, and why.',
};

const REPO = 'https://github.com/zivcohen1/Safer_Routes';

// One horizontal bar chart: thin bars from one baseline, value at the tip, the bar the story is about in blue
function Bars({ rows, max, unit, digits = 2, suffix = '' }) {
  return (
    <div className={s.bars} role="table" aria-label={unit}>
      {rows.map((r) => (
        <div key={r.label} className={s.barRow} role="row" title={`${r.label}: ${r.value.toFixed(digits)}${suffix} ${unit}`}>
          <span className={s.barLabel} role="cell">{r.label}</span>
          <span className={s.barTrack} role="cell">
            <span className={`${s.bar} ${r.hi ? s.barHi : ''}`} style={{ width: `${(r.value / max) * 100}%` }} />
            <span className={s.barValue}>{r.value.toFixed(digits)}{suffix}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function StepArt({ n }) {
  if (n === 1) {
    return (
      <svg viewBox="0 0 160 110" aria-hidden>
        <path d="M30 88C38 60 52 40 80 34s44-6 52-20" stroke="#b4c4f2" strokeWidth="7" fill="none" strokeLinecap="round" />
        <path d="M30 88c26-4 46-12 62-30s26-34 40-44" stroke="#0071e3" strokeWidth="7" fill="none" strokeLinecap="round" />
        <circle cx="30" cy="88" r="8" fill="#fff" stroke="#1d1d1f" strokeWidth="4" />
        <path d="M132 16c0 0-9-11-9-17a9 9 0 0 1 18 0c0 6-9 17-9 17Z" transform="translate(0 6)" fill="#e3342f" />
      </svg>
    );
  }
  if (n === 2) {
    return (
      <svg viewBox="0 0 160 110" aria-hidden>
        <path d="M44 30a20 20 0 1 0 22 26 16 16 0 0 1-22-26Z" fill="#1d1d1f" />
        <path d="M86 58a14 14 0 0 1 1.5-28 19 19 0 0 1 36 6 12 12 0 0 1 0 22Z" fill="#d2d2d7" />
        <path d="M94 70l-4 10M106 70l-4 10M118 70l-4 10" stroke="#0071e3" strokeWidth="4" strokeLinecap="round" />
        <rect x="34" y="78" width="40" height="14" rx="7" fill="#f5f5f7" />
        <text x="54" y="88.5" textAnchor="middle" fontSize="9" fontWeight="600" fill="#1d1d1f">11:30 PM</text>
      </svg>
    );
  }
  if (n === 3) {
    const colors = ['#248a3d', '#248a3d', '#f5a623', '#e3342f', '#f5a623', '#248a3d', '#248a3d'];
    return (
      <svg viewBox="0 0 160 110" aria-hidden>
        <rect x="10" y="44" width="140" height="22" rx="11" fill="#0b4ea2" />
        {colors.map((c, i) => <rect key={i} x={14 + i * 19} y="48" width="17" height="14" rx="4" fill={c} />)}
        <path d="M14 78h17M14 75v6M31 75v6" stroke="#86868b" strokeWidth="1.5" />
        <text x="36" y="81.5" fontSize="9" fill="#6e6e73">200 m</text>
        <text x="80" y="32" textAnchor="middle" fontSize="10" fontWeight="600" fill="#1d1d1f">risk per car, this hour</text>
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 160 110" aria-hidden>
      <rect x="18" y="22" width="124" height="28" rx="14" fill="#fff" stroke="#d2d2d7" />
      <rect x="92" y="28" width="44" height="16" rx="8" fill="#248a3d" />
      <text x="114" y="39.5" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#fff">Safer</text>
      <rect x="28" y="32" width="48" height="8" rx="4" fill="#d2d2d7" />
      <rect x="18" y="62" width="124" height="28" rx="14" fill="#fff" stroke="#d2d2d7" />
      <rect x="88" y="68" width="48" height="16" rx="8" fill="#e3342f" />
      <text x="112" y="79.5" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#fff">Riskier</text>
      <rect x="28" y="72" width="40" height="8" rx="4" fill="#d2d2d7" />
    </svg>
  );
}

export default function Landing() {
  const demo = tripExample();
  const net = networkDrawing(560);
  const r = CONDITION_RATES;
  const rainX = r.weather.precip / r.weather.dry;
  const chosen = MODEL_RESULTS.find((m) => m.chosen);
  const modelRows = MODEL_RESULTS.filter((m) => !m.baseline).sort((a, b) => b.vsBaseline - a.vsBaseline);
  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  const ahead = modelRows.filter((m) => m.vsBaseline > chosen.vsBaseline);   // better on 2025, but not the cross-validation pick
  const darkVsDay = Math.round((r.light.dark / r.light.day - 1) * 100);
  const q = BUSY.quiet_stats;
  const k = (n) => (Math.round(n / 1000) * 1000).toLocaleString('en-US');
  const perCar = q.risk_per_km / BUSY.risk_per_km - 1;   // Parker Road vs Route 36, risk per car
  const perCarWords = Math.abs(perCar) < 0.05 ? 'about the same risk' : perCar > 0 ? 'the lower risk' : 'the higher risk';
  const perCarText = Math.abs(perCar) < 0.05
    ? `puts the two within ${Math.max(1, Math.round(Math.abs(perCar) * 100))}% of each other, per car`
    : perCar > 0 ? `puts Parker Road ${Math.round(perCar * 100)}% higher, per car` : `puts Route 36 ${Math.round((1 / (1 + perCar) - 1) * 100)}% higher, per car`;

  return (
    <div className={s.page}>
      <nav className={s.nav}>
        <div className={s.navInner}>
          <Link href="/" className={s.navBrand}>
            <span className={s.navLogo} aria-hidden>
              <svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 3 5 6v5.5c0 4.2 3 7.7 7 9.5 4-1.8 7-5.3 7-9.5V6Z" fill="#fff" /></svg>
            </span>
            Safer Routes
          </Link>
          <div className={s.navLinks}>
            <a href="#how">How it works</a>
            <a href="#findings">Findings</a>
            <a href="#model">The model</a>
          </div>
          <Link href="/plan" className={s.navCta}>Plan a trip</Link>
        </div>
      </nav>

      {/* ---------- hero ---------- */}
      <header className={s.hero}>
        <Reveal>
          <p className={s.eyebrow}>Safer Routes</p>
          <h1 className={s.h1}>The fastest way<br />isn&apos;t always the safest.</h1>
          <p className={s.lead}>
            Safer Routes takes the routes Google Maps already gives you and checks each one against seven years of New Jersey
            crash records, the weather forecast and the light outside. Then it tells you which one is safer, and why.
          </p>
          <HomeSearch places={PLACE_NAMES} />
          <p className={s.where}>
            Every street in Monmouth County, New Jersey · {STATS.crashes.toLocaleString('en-US')} crash records · tested on
            {' '}{MODEL.test_year} crashes it had never seen
          </p>
        </Reveal>
      </header>

      <HowItWorks ids={['example', 'steps', 'findings', 'model', 'data', 'coverage']}>
      {/* ---------- the live example ---------- */}
      <section className={s.sectionGrey} id="example">
        <Reveal className={s.wrap}>
          <p className={s.kicker}>One trip, three moments</p>
          <h2 className={s.h2}>Same roads. Different answer.</h2>
          <p className={s.sub}>
            Johnny Mac&apos;s in Asbury Park back to Monmouth University: two routes of about the same length. At noon on a
            weekday they&apos;re about equally safe. On a rainy weekend night, one pulls ahead. Pick a moment and see what the model says.
          </p>
        </Reveal>
        <Reveal className={s.wrapWide} delay={100}>
          <TripDemo data={demo} />
        </Reveal>
        <NextArrow to="steps" label="How it works" />
      </section>

      {/* ---------- how it works ---------- */}
      <section className={s.section} id="steps">
        <Reveal className={s.wrap}>
          <p className={s.kicker}>How it works</p>
          <h2 className={s.h2}>Four steps. One clear answer.</h2>
        </Reveal>
        <div className={s.steps}>
          {[
            ['You pick a trip.', 'Type where you start and where you are going. Google Maps returns its usual route options, in its usual order. We never reorder them.'],
            ['We read the moment.', 'The sun’s position tells us if it is daylight, dusk or dark. The National Weather Service forecast tells us if the roads will be wet. Then the time of day and the day of the week.'],
            ['Every block gets a score.', 'Each route is matched to the ~200 m road pieces it drives on. For each piece, the model predicts the crash risk per car for this exact moment, and the pieces add up to the trip.'],
            ['You choose.', 'Each route is marked Safer, About as safe or Riskier, with the reasons: the stretch that makes the difference, how rain changes it, past drunk-driving crashes at night.'],
          ].map(([title, text], i) => (
            <Reveal key={title} className={s.step} delay={i * 80}>
              <div className={s.stepArt}><StepArt n={i + 1} /></div>
              <span className={s.stepNo}>{i + 1}</span>
              <h3>{title}</h3>
              <p>{text}</p>
            </Reveal>
          ))}
        </div>
        <NextArrow to="findings" label="What changes the risk" />
      </section>

      {/* ---------- findings ---------- */}
      <section className={s.sectionGrey} id="findings">
        <Reveal className={s.wrap}>
          <p className={s.kicker}>What the data says</p>
          <h2 className={s.h2}>What changes the risk.</h2>
          <p className={s.sub}>
            Crashes per million vehicle-kilometers on all of Monmouth County&apos;s roads, 2020–2024. Dividing by how much
            people drive makes a busy road and a quiet road comparable.
          </p>
        </Reveal>
        <div className={s.bento}>
          <Reveal className={`${s.tile} ${s.tileWide}`}>
            <p className={s.tileKicker}>Weather</p>
            <p className={s.big}>{rainX.toFixed(1)}×</p>
            <p className={s.tileText}>Wet weather (rain or snow) raises the crash rate per mile driven by about {Math.round((rainX - 1) * 100)}%.</p>
            <Bars unit="crashes per million vehicle-km" max={2.2} rows={[
              { label: 'Dry', value: r.weather.dry },
              { label: 'Wet', value: r.weather.precip, hi: true },
            ]} />
          </Reveal>
          <Reveal className={s.tile} delay={80}>
            <p className={s.tileKicker}>Time of day</p>
            <h3 className={s.tileTitle}>Mornings are calmest.</h3>
            <Bars unit="crashes per million vehicle-km" max={1.6} rows={[
              { label: 'Morning', value: r.tod.morning, hi: true },
              { label: 'Midday', value: r.tod.midday },
              { label: 'Evening', value: r.tod.evening },
              { label: 'Late night', value: r.tod.late_night },
            ]} />
          </Reveal>
          <Reveal className={s.tile} delay={120}>
            <p className={s.tileKicker}>Day of the week</p>
            <h3 className={s.tileTitle}>Weekends are lower, per car.</h3>
            <Bars unit="crashes per million vehicle-km" max={1.6} rows={[
              { label: 'Weekday', value: r.daytype.weekday },
              { label: 'Weekend', value: r.daytype.weekend, hi: true },
            ]} />
          </Reveal>
          <Reveal className={`${s.tile} ${s.tileWide}`} delay={160}>
            <p className={s.tileKicker}>Light</p>
            <h3 className={s.tileTitle}>Dark alone isn&apos;t the story.</h3>
            <p className={s.tileText}>
              Per car, dark hours were only {darkVsDay}% above daylight across the county. Rain, the hour and the road itself
              matter far more.
            </p>
            <Bars unit="crashes per million vehicle-km" max={1.6} rows={[
              { label: 'Daylight', value: r.light.day },
              { label: 'Dusk or dawn', value: r.light.twilight },
              { label: 'Dark', value: r.light.dark, hi: true },
            ]} />
          </Reveal>
          <Reveal className={`${s.tile} ${s.tileDark}`} delay={200}>
            <div>
              <p className={s.tileKicker}>Busy isn&apos;t dangerous</p>
              <h3 className={s.tileTitle}>Route 36 has {Math.round(BUSY.crashes_per_km / q.crashes_per_km)} times the crashes per km of Parker Road. Per car, it&apos;s {perCarWords}.</h3>
              <p className={s.tileText}>
                {BUSY.road} had {BUSY.crashes_per_km} crashes per km, 2019–2024, against {q.crashes_per_km} on Parker Road. But it carries
                about {k(BUSY.aadt)} cars a day in each direction; Parker Road about {k(q.aadt)}. Divide by the driving and the model
                {perCarText}.
                Counting crashes alone mostly measures traffic.
              </p>
            </div>
            <div className={s.compare}>
              <span className={s.compareLabel}>Crashes per km, 2019–2024</span>
              <div className={s.compareBar}><span style={{ width: '86%' }} /><b>{BUSY.crashes_per_km}</b></div>
              <div className={`${s.compareBar} ${s.compareMuted}`}><span style={{ width: `${(q.crashes_per_km / BUSY.crashes_per_km) * 86}%` }} /><b>{q.crashes_per_km}</b></div>
              <span className={s.compareLabel}>Predicted risk per car ({BUSY.condition})</span>
              <div className={s.compareBar}><span style={{ width: `${(BUSY.risk_per_km / q.risk_per_km) * 86}%` }} /><b>{BUSY.risk_per_km.toFixed(2)}</b></div>
              <div className={`${s.compareBar} ${s.compareMuted}`}><span style={{ width: '86%' }} /><b>{q.risk_per_km.toFixed(2)}</b></div>
              <p className={s.compareKey}><i className={s.keyA} />Route 36 <i className={s.keyB} />Parker Road</p>
            </div>
          </Reveal>
        </div>
        <NextArrow to="model" label="The model" />
      </section>

      {/* ---------- the model ---------- */}
      <section className={s.section} id="model">
        <Reveal className={s.wrap}>
          <p className={s.kicker}>The model</p>
          <h2 className={s.h2}>{['Four', 'Five', 'Six', 'Seven'][MODEL_RESULTS.length - 4] || MODEL_RESULTS.length} models. One honest test.</h2>
          <p className={s.sub}>
            We picked the winner with cross-validation by year: train on the earlier years, check on the next one, three times
            (2022, 2023, 2024). Then we retrained it on 2020–2024 and tested it once on 2025, a year it had never seen.
            The same way the app is used: predicting the future from the past.
          </p>
        </Reveal>

        <Reveal className={s.timeline} delay={60}>
          {[
            ['2019', 'History', 'Only for “past crashes” on each road'],
            ['2020–2021', 'Learn', 'Every fold starts with these'],
            ['2022–2024', 'Cross-validate', 'Learn the years before, check the next: 3 folds'],
            ['2025', 'Test once', 'Never seen before'],
          ].map(([years, title, text], i) => (
            <div key={years} className={`${s.tl} ${i === 3 ? s.tlTest : ''}`} style={{ flexGrow: [1, 2, 3, 1][i] }}>
              <span className={s.tlBar} />
              <b>{years}</b>
              <span>{title}</span>
              <small>{text}</small>
            </div>
          ))}
        </Reveal>

        <div className={s.modelGrid}>
          <Reveal className={s.card}>
            <h3 className={s.cardTitle}>Better than a simple guess?</h3>
            <p className={s.cardSub}>How much less error each model made on 2025, a year none of them saw, than a baseline that gives every road the same rate</p>
            <Bars unit="less error than the baseline on 2025" max={25} digits={1} suffix="%" rows={modelRows.map((m) => ({
              label: m.chosen ? `${m.name} (chosen)` : m.name, value: m.vsBaseline * 100, hi: m.chosen,
            }))} />
            <p className={s.cardNote}>
              Error means how far the predicted crashes were from the real 2025 crashes, road piece by road piece.
              {' '}{chosen.name} was picked by cross-validation on 2020–2024, before anyone looked at 2025.
              {ahead.length > 0 && ` On 2025, ${ahead.map((m) => `${m.name.toLowerCase()} (${pct(m.vsBaseline)})`).join(' and ')} came out slightly ahead of it (${pct(chosen.vsBaseline)}); we kept the cross-validation pick, because switching after seeing the test would be cheating.`}
            </p>
          </Reveal>
          <Reveal className={s.card} delay={80}>
            <h3 className={s.cardTitle}>Is {Math.round(RANKING.test)}% good?</h3>
            <p className={s.cardSub}>Pick two road segments at random. How often does the model say which one had more crashes per car?</p>
            <Bars unit="of segment pairs ranked correctly" max={100} digits={0} suffix="%" rows={[
              { label: 'Coin flip', value: 50 },
              { label: 'Our model, 2025', value: RANKING.test, hi: true },
              { label: 'Perfect knowledge', value: RANKING.ceiling },
              { label: 'Training years', value: RANKING.train },
            ]} />
            <p className={s.cardNote}>
              Crashes are rare and partly random: in 99% of our rows (one road piece, one condition, one year) there was no crash at all. Even a model that knew every road&apos;s true risk
              would get only about {Math.round(RANKING.ceiling)}% right on one year of crashes. On 2025 ours gets {Math.round(RANKING.test)}%, most of the way there.
              The training score is higher, as it always is; the test year is the honest number.
            </p>
          </Reveal>
        </div>
        <NextArrow to="data" label="The data" />
      </section>

      {/* ---------- data ---------- */}
      <section className={s.sectionGrey} id="data">
        <Reveal className={s.wrap}>
          <p className={s.kicker}>Built on public data</p>
          <h2 className={s.h2}>Nothing hidden. Everything checkable.</h2>
        </Reveal>
        <div className={s.sources}>
          {[
            ['NJDOT crash records', `${STATS.crashes.toLocaleString('en-US')} police-reported crashes, ${STATS.years}, in all ${STATS.towns} towns of Monmouth County. Time, place, light, weather, severity, alcohol.`],
            ['NJDOT traffic counts', `${STATS.stations} count stations (TCDS) in and around the county. How many cars use each road, so busy roads aren’t flagged just for being busy.`],
            ['Open-Meteo weather', 'Hourly rain and snow, 2019–2025, to know which hours were wet when the crashes happened.'],
            ['OpenStreetMap', `The road network: every drivable street in the county, ${STATS.road_km.toLocaleString('en-US')} km cut into ${STATS.segments.toLocaleString('en-US')} segments of about 200 m.`],
            ['National Weather Service', 'The hourly forecast for your trip, live. Free and public, no key needed.'],
            ['Google Maps', 'Your route options, travel times and the map. We add the safety check on top.'],
          ].map(([title, text], i) => (
            <Reveal key={title} className={s.source} delay={i * 50}>
              <h3>{title}</h3>
              <p>{text}</p>
            </Reveal>
          ))}
        </div>
        <Reveal className={s.numbers}>
          <div><b>{(Math.round((STATS.located / STATS.crashes) * 1000) / 10)}%</b><span>of crashes on the map, after placing {STATS.placed.toLocaleString('en-US')} that had no coordinates ({STATS.geocodeErrorM} m median error)</span></div>
          <div><b>{STATS.attached.toLocaleString('en-US')}</b><span>crashes matched to a road segment, {Math.round((STATS.attached / STATS.located) * 100)}% of those on the map</span></div>
          <div><b>{STATS.rows.toLocaleString('en-US')}</b><span>rows to learn from: road segment × condition × year</span></div>
          <div><b>{STATS.conditions}</b><span>conditions: light × weather × time of day × weekday or weekend</span></div>
        </Reveal>
        <NextArrow to="coverage" label="Where it works" />
      </section>

      {/* ---------- coverage ---------- */}
      <section className={s.section} id="coverage">
        <div className={s.coverage}>
          <Reveal className={s.coverageText}>
            <p className={s.kicker}>Where it works today</p>
            <h2 className={s.h2Left}>Every street in Monmouth County.</h2>
            <p className={s.subLeft}>
              The crash model covers all {STATS.segments.toLocaleString('en-US')} road segments, {STATS.road_km.toLocaleString('en-US')} km
              of road, in the county&apos;s {STATS.towns} towns: highways, county roads and side streets alike. Whatever route Google
              suggests inside the county, every block of it has a score. Outside the county, the app still shows Google&apos;s routes
              and marks them “No crash data”.
            </p>
            <p className={s.subLeft}>
              One known gap: the Garden State Parkway has no public traffic counts, so its traffic is estimated from its lanes.
            </p>
            <p className={s.subLeft}>
              Safer Routes is guidance from past crashes, not a guarantee. The road in front of you always comes first.
            </p>
          </Reveal>
          <Reveal className={s.coverageMap} delay={100}>
            <svg viewBox={`0 0 ${net.width} ${net.height}`} role="img" aria-label="Monmouth County, New Jersey, with its main roads">
              <path d={net.outline} fill="#e8f1fc" stroke="#7fb2f0" strokeWidth="2" strokeLinejoin="round" />
              {net.roads.map((d, i) => <path key={i} d={d} stroke="#0071e3" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />)}
              {net.places.filter((p) => p.key === 'CAMPUS').map((p) => (
                <g key={p.key}>
                  <circle cx={p.x} cy={p.y} r="6" fill="#fff" stroke="#1d1d1f" strokeWidth="3" />
                  <text x={p.x - 10} y={p.y - 10} textAnchor="end" className={s.placeText}>{p.name}</text>
                </g>
              ))}
            </svg>
          </Reveal>
        </div>
      </section>

      {/* ---------- final call ---------- */}
      <section className={s.final}>
        <Reveal className={s.wrap}>
          <h2 className={s.h2}>Try it on your next trip.</h2>
          <p className={s.sub}>Leave now, or pick a time. Compare the routes, then choose.</p>
          <div className={s.ctas}>
            <Link href="/plan" className={s.btn}>Plan a trip</Link>
            <a href={REPO} className={s.link}>Read the code on GitHub <span aria-hidden>›</span></a>
          </div>
        </Reveal>
      </section>

      </HowItWorks>

      <footer className={s.footer}>
        <div className={s.footInner}>
          <p>Safer Routes is a machine learning project by Ziv Cohen at Monmouth University, 2026.</p>
          <p>
            Data: NJDOT crash records and traffic counts, Open-Meteo, OpenStreetMap contributors, National Weather Service.
            Routes and maps: Google Maps. Satellite imagery without a Google key: Esri.
          </p>
          <p><a href={REPO}>GitHub</a> · <a href={`${REPO}/blob/main/docs/GUIDE.md`}>Project guide</a> · <Link href="/plan">Plan a trip</Link></p>
        </div>
      </footer>
    </div>
  );
}
