// The landing page: what Safer Routes does, how it works, and what the model found.
// A server component: every number and drawing is computed at build time from web/data (see lib/landing.js).

import Link from 'next/link';
import s from './landing.module.css';
import Reveal from '../components/landing/Reveal';
import TripDemo from '../components/landing/TripDemo';
import {
  CONDITION_RATES, MODEL_RESULTS, NJ36, RANKING, STATS, TOWNS, networkDrawing, tripExample,
} from '../lib/landing';

export const metadata = {
  title: 'Safer Routes · The fastest way isn’t always the safest',
  description: 'Safer Routes checks Google Maps’ driving routes against seven years of New Jersey crash records, the weather and the light outside, and tells you which one is safer, and why.',
};

const REPO = 'https://github.com/zivcohen1/Safer_Routes';

// One horizontal bar chart: thin bars from one baseline, value at the tip, the bar the story is about in blue
function Bars({ rows, max, unit, digits = 2 }) {
  return (
    <div className={s.bars} role="table" aria-label={unit}>
      {rows.map((r) => (
        <div key={r.label} className={s.barRow} role="row" title={`${r.label}: ${r.value.toFixed(digits)} ${unit}`}>
          <span className={s.barLabel} role="cell">{r.label}</span>
          <span className={s.barTrack} role="cell">
            <span className={`${s.bar} ${r.hi ? s.barHi : ''}`} style={{ width: `${(r.value / max) * 100}%` }} />
            <span className={s.barValue}>{r.value.toFixed(digits)}</span>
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
  const baseline = MODEL_RESULTS.find((m) => m.baseline).test;
  const chosen = MODEL_RESULTS.find((m) => m.chosen);
  const better = Math.round((1 - chosen.test / baseline) * 100);
  const modelRows = [...MODEL_RESULTS].sort((a, b) => a.test - b.test);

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
            <a href="#data">Data</a>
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
          <div className={s.ctas}>
            <Link href="/plan" className={s.btn}>Plan a trip</Link>
            <a href="#how" className={s.link}>See how it works <span aria-hidden>›</span></a>
          </div>
          <p className={s.where}>Works today around Monmouth University, West Long Branch, New Jersey.</p>
        </Reveal>
      </header>

      {/* ---------- the live example ---------- */}
      <section className={s.sectionGrey} id="example">
        <Reveal className={s.wrap}>
          <p className={s.kicker}>One trip, three moments</p>
          <h2 className={s.h2}>Same roads. Different answer.</h2>
          <p className={s.sub}>
            Monmouth University to Johnny Mac&apos;s in Asbury Park. Google offers two routes of about the same length.
            Pick a moment and see what the model says.
          </p>
        </Reveal>
        <Reveal className={s.wrapWide} delay={100}>
          <TripDemo data={demo} />
        </Reveal>
      </section>

      {/* ---------- how it works ---------- */}
      <section className={s.section} id="how">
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
      </section>

      {/* ---------- findings ---------- */}
      <section className={s.sectionGrey} id="findings">
        <Reveal className={s.wrap}>
          <p className={s.kicker}>What the data says</p>
          <h2 className={s.h2}>What changes the risk.</h2>
          <p className={s.sub}>
            Crashes per million vehicle-kilometers on the study roads, 2020–2024. Dividing by how much people drive
            makes a busy road and a quiet road comparable.
          </p>
        </Reveal>
        <div className={s.bento}>
          <Reveal className={`${s.tile} ${s.tileWide}`}>
            <p className={s.tileKicker}>Weather</p>
            <p className={s.big}>{rainX.toFixed(1)}×</p>
            <p className={s.tileText}>Rain or snow raises the crash rate per mile driven by about {Math.round((rainX - 1) * 100)}%.</p>
            <Bars unit="crashes per million vehicle-km" max={4.2} rows={[
              { label: 'Dry', value: r.weather.dry },
              { label: 'Rain or snow', value: r.weather.precip, hi: true },
            ]} />
          </Reveal>
          <Reveal className={s.tile} delay={80}>
            <p className={s.tileKicker}>Time of day</p>
            <h3 className={s.tileTitle}>Mornings are calmest.</h3>
            <Bars unit="crashes per million vehicle-km" max={3.2} rows={[
              { label: 'Morning', value: r.tod.morning, hi: true },
              { label: 'Midday', value: r.tod.midday },
              { label: 'Evening', value: r.tod.evening },
              { label: 'Late night', value: r.tod.late_night },
            ]} />
          </Reveal>
          <Reveal className={s.tile} delay={120}>
            <p className={s.tileKicker}>Day of the week</p>
            <h3 className={s.tileTitle}>Weekends are lower, per car.</h3>
            <Bars unit="crashes per million vehicle-km" max={3.2} rows={[
              { label: 'Weekday', value: r.daytype.weekday },
              { label: 'Weekend', value: r.daytype.weekend, hi: true },
            ]} />
          </Reveal>
          <Reveal className={`${s.tile} ${s.tileWide}`} delay={160}>
            <p className={s.tileKicker}>Light</p>
            <h3 className={s.tileTitle}>Dark alone isn&apos;t the story.</h3>
            <p className={s.tileText}>Most of these roads are lit. Per car, darkness by itself was not riskier here. Rain, the hour and the road matter more.</p>
            <Bars unit="crashes per million vehicle-km" max={3.2} rows={[
              { label: 'Daylight', value: r.light.day },
              { label: 'Dusk or dawn', value: r.light.twilight },
              { label: 'Dark', value: r.light.dark, hi: true },
            ]} />
          </Reveal>
          <Reveal className={`${s.tile} ${s.tileDark}`} delay={200}>
            <div>
              <p className={s.tileKicker}>Busy isn&apos;t dangerous</p>
              <h3 className={s.tileTitle}>Route 36 has the most crashes per km. It&apos;s also the safest way back from Target.</h3>
              <p className={s.tileText}>
                The Route 36 option has {NJ36.rawPerKmNJ36} crashes per km, against {NJ36.rawPerKmParker} via Parker Road. But Route 36 carries
                about {(Math.round(NJ36.carsPerDay / 1000) * 1000).toLocaleString('en-US')} cars a day. Per car, it is the safest way back to
                campus in {NJ36.safestIn} of {NJ36.of} conditions.
              </p>
            </div>
            <div className={s.compare}>
              <span className={s.compareLabel}>Crashes per km, 2019–2024 (complete town-years)</span>
              <div className={s.compareBar}><span style={{ width: '86%' }} /><b>{NJ36.rawPerKmNJ36}</b></div>
              <div className={`${s.compareBar} ${s.compareMuted}`}><span style={{ width: `${(NJ36.rawPerKmParker / NJ36.rawPerKmNJ36) * 86}%` }} /><b>{NJ36.rawPerKmParker}</b></div>
              <p className={s.compareKey}><i className={s.keyA} />Route 36 <i className={s.keyB} />Parker Road</p>
              <span className={s.compareLabel}>Safest option, per car</span>
              <p className={s.compareBig}>{NJ36.safestIn} of {NJ36.of} <small>conditions: Route 36</small></p>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ---------- the model ---------- */}
      <section className={s.section} id="model">
        <Reveal className={s.wrap}>
          <p className={s.kicker}>The model</p>
          <h2 className={s.h2}>Six models. One honest test.</h2>
          <p className={s.sub}>
            Each model learned from 2020–2024. We chose the winner on 2024, then tested it once on 2025, a year it had never seen.
            The same way the app is used: predicting the future from the past.
          </p>
        </Reveal>

        <Reveal className={s.timeline} delay={60}>
          {[
            ['2019', 'History', 'Only for “past crashes” on each road'],
            ['2020–2023', 'Learn', 'Models fit their settings'],
            ['2024', 'Choose', 'Best settings and best model'],
            ['2025', 'Test once', 'Never seen before'],
          ].map(([years, title, text], i) => (
            <div key={years} className={`${s.tl} ${i === 3 ? s.tlTest : ''}`} style={{ flexGrow: i === 1 ? 4 : 1 }}>
              <span className={s.tlBar} />
              <b>{years}</b>
              <span>{title}</span>
              <small>{text}</small>
            </div>
          ))}
        </Reveal>

        <div className={s.modelGrid}>
          <Reveal className={s.card}>
            <h3 className={s.cardTitle}>Error on unseen 2025</h3>
            <p className={s.cardSub}>Poisson deviance, lower is better</p>
            <Bars unit="Poisson deviance on 2025" max={0.5} digits={3} rows={modelRows.map((m) => ({
              label: m.chosen ? `${m.name} (chosen)` : m.name, value: m.test, hi: m.chosen,
            }))} />
            <p className={s.cardNote}>
              The random forest made {better}% less error than the baseline, which gives every road the same rate.
              XGBoost scored a hair better on 2025, but we had already chosen on 2024. Switching after seeing the test would be cheating.
            </p>
          </Reveal>
          <Reveal className={s.card} delay={80}>
            <h3 className={s.cardTitle}>Is 67% good?</h3>
            <p className={s.cardSub}>Pick two road segments at random. How often does the model say which one had more crashes per car?</p>
            <Bars unit="% of segment pairs ranked correctly" max={100} digits={0} rows={[
              { label: 'Coin flip', value: 50 },
              { label: 'Our model, 2025', value: RANKING.test, hi: true },
              { label: 'Perfect knowledge', value: RANKING.ceiling },
              { label: 'Training years', value: RANKING.train },
            ]} />
            <p className={s.cardNote}>
              Crashes are rare and partly random: in 95% of our rows (one road piece, one condition, one year) there was no crash at all. Even a model that knew every road&apos;s true risk
              would get only about {RANKING.ceiling}% right on one year of crashes. On 2025 ours gets {Math.round(RANKING.test)}%, most of the way there.
              The training score is higher, as it always is; the test year is the honest number.
            </p>
          </Reveal>
        </div>
      </section>

      {/* ---------- data ---------- */}
      <section className={s.sectionGrey} id="data">
        <Reveal className={s.wrap}>
          <p className={s.kicker}>Built on public data</p>
          <h2 className={s.h2}>Nothing hidden. Everything checkable.</h2>
        </Reveal>
        <div className={s.sources}>
          {[
            ['NJDOT crash records', `${STATS.crashes.toLocaleString('en-US')} police-reported crashes, ${STATS.years}, in the ${STATS.towns} towns the trips cross. Time, place, light, weather, severity, alcohol.`],
            ['NJDOT traffic counts', `${STATS.trafficCounts} count stations (TCDS). How many cars use each road, so busy roads aren’t flagged just for being busy.`],
            ['Open-Meteo weather', 'Hourly rain and snow, 2019–2025, to know which hours were wet when the crashes happened.'],
            ['OpenStreetMap', `The road network: ${STATS.routes} routes rebuilt and cut into ${STATS.segments} shared road segments of about 200 m.`],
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
          <div><b>{STATS.routeCrashes.toLocaleString('en-US')}</b><span>crashes on the study roads</span></div>
          <div><b>{STATS.geocoded}%</b><span>of crashes without coordinates placed back on the map, {STATS.geocodeErrorM} m median error</span></div>
          <div><b>{STATS.rows.toLocaleString('en-US')}</b><span>rows to learn from: road segment × condition × year</span></div>
          <div><b>{STATS.conditions}</b><span>conditions: light × weather × time of day × weekday or weekend</span></div>
        </Reveal>
      </section>

      {/* ---------- coverage ---------- */}
      <section className={s.section} id="coverage">
        <div className={s.coverage}>
          <Reveal className={s.coverageText}>
            <p className={s.kicker}>Where it works today</p>
            <h2 className={s.h2Left}>Around campus, for now.</h2>
            <p className={s.subLeft}>
              The crash model covers {STATS.segments} road segments, {STATS.roadKm} km of road, across eight towns:
              {' '}{TOWNS.join(', ')}. Outside that area, the app still shows Google&apos;s routes and marks them “No crash data”.
            </p>
            <p className={s.subLeft}>
              Safer Routes is guidance from past crashes, not a guarantee. The road in front of you always comes first.
            </p>
          </Reveal>
          <Reveal className={s.coverageMap} delay={100}>
            <svg viewBox={`0 0 ${net.width} ${net.height}`} role="img" aria-label="The study road network around Monmouth University">
              {net.roads.map((rd, i) => <path key={i} d={rd.d} stroke={rd.main ? '#0071e3' : '#7fb2f0'} strokeWidth={rd.main ? 3.2 : 2.2} fill="none" strokeLinecap="round" />)}
              {net.places.map((p) => (
                <g key={p.key}>
                  <circle cx={p.x} cy={p.y} r="6" fill="#fff" stroke="#1d1d1f" strokeWidth="3" />
                  <text x={p.x + (p.key === 'TARGET' ? 10 : -10)} y={p.y - 10} textAnchor={p.key === 'TARGET' ? 'start' : 'end'} className={s.placeText}>{p.name}</text>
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
