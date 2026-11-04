'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import meta from '../../data/county/meta.json';
import Icon from '../../components/Icons';
import RouteMap, { LABEL_COLORS, VERDICTS } from '../../components/RouteMap';

const PLACES = Object.values(meta.places).map((p) => p.name);
const miles = (km) => `${(km * 0.621371).toFixed(1)} mi`;
const LIGHT_ICON = { day: 'sun', twilight: 'dusk', dark: 'moon' };

const pctText = (x) => `${Math.round(x * 100)}%`;
const WEATHER_ICON = { Dry: 'dry', Rain: 'rain', Snow: 'snow', 'Rain and snow': 'snow' };

// The short line under a route's name: how it compares, in a few words
function compareText(o) {
  if (o.verdict === 'unscored') return `Only ${pctText(o.coverage)} in our crash data`;
  if (o.verdict === 'only') return 'Nothing to compare';
  if (o.verdict === 'safer') return 'Lowest crash risk';
  if (o.verdict === 'similar') return o.vsSafest > 0.005 ? `${pctText(o.vsSafest)} more risk, too close to call` : 'Lowest crash risk, others close';
  return `${pctText(o.vsSafest)} more crash risk`;
}

// One route = one compact row (like Google Maps). Tap it to select it on the map and see why.
function RouteRow({ o, selected, open, google, onToggle, onHover }) {
  const v = VERDICTS[o.verdict] || VERDICTS.unscored;
  const [more, setMore] = useState(false);
  const hasWhy = o.because.length > 0 || o.details.length > 0 || o.covered;
  return (
    <div
      role="button" tabIndex={0} aria-expanded={open}
      className={`row${selected ? ' sel' : ''}${open ? ' open' : ''}`}
      onClick={() => onToggle(o.id)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(o.id); } }}
      onMouseEnter={() => onHover(o.id)} onMouseLeave={() => onHover(null)}
    >
      <div className="row-head">
        <Icon name="car" size={22} className="row-car" />
        <div className="row-main">
          <div className="row-title">{o.via || o.name}</div>
          <div className="row-sub">
            <span className={`vpill ${v.cls}`}><Icon name={v.icon} size={14} strokeWidth={2.2} />{v.short}</span>
            <span className="row-compare">{compareText(o)}</span>
          </div>
        </div>
        <div className="row-time">
          {o.minutes != null ? <b className={`t-${o.traffic || 'none'}`}>{o.minutes} min</b> : <b>{miles(o.km)}</b>}
          {o.minutes != null && <span>{miles(o.km)}</span>}
        </div>
      </div>
      <div className="row-foot">
        {o.covered && (
          <span className="row-level"><i style={{ background: LABEL_COLORS[o.label] }} />{o.label} right now</span>
        )}
        {google && o.order === 1 && <span className="muted">Google&apos;s pick</span>}
        {hasWhy && (
          <span className="row-why">{open ? 'Hide' : o.verdict === 'riskier' ? 'Why riskier?' : o.verdict === 'safer' ? 'Why safer?' : 'Details'}
            <Icon name="chevron" size={16} className={open ? 'rot-up' : 'rot-down'} />
          </span>
        )}
      </div>
      {open && (
        <div className="row-body" onClick={(e) => e.stopPropagation()}>
          <p className="row-verdict">{o.verdictText}</p>
          {o.because.length > 0 && <ul className="why">{o.because.map((b) => <li key={b}>{b}</li>)}</ul>}
          {o.details.length > 0 && (
            <>
              <button type="button" className="linkish" onClick={() => setMore(!more)} aria-expanded={more}>
                <Icon name="chevron" size={16} className={more ? 'rot' : ''} />
                {more ? 'Less about this route' : 'More about this route'}
              </button>
              {more && (
                <div className="details">
                  {o.roads.length > 0 && <p className="muted">Main roads: {o.roads.join(', ')}</p>}
                  <ul>{o.details.map((r) => <li key={r}>{r}</li>)}</ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default function Home() {
  const [from, setFrom] = useState('Monmouth University');
  const [to, setTo] = useState("Johnny Mac's");
  const [leave, setLeave] = useState('now');
  const [departure, setDeparture] = useState('');
  const [weather, setWeather] = useState('forecast');
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
  const [open, setOpen] = useState(null);
  const [hover, setHover] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);

  const run = useCallback(async (p) => {
    if (!p.from.trim() || !p.to.trim()) return;
    if (p.leave === 'later' && !p.departure) return;
    const ticket = ++latest.current;
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: p.from, to: p.to, departure: p.leave === 'now' ? null : p.departure, weather: p.weather }),
      });
      const data = await r.json();
      if (ticket !== latest.current) return;
      if (!r.ok) throw new Error(data.error || 'Something went wrong.');
      setResult(data);
      setSelected(data.options[0]?.id ?? null);   // like Google Maps: its first route starts selected
      setOpen(null);
    } catch (err) {
      if (ticket !== latest.current) return;
      setError(err.message);
      setResult(null);
    } finally {
      if (ticket === latest.current) setBusy(false);
    }
  }, []);

  const params = { from, to, leave, departure, weather };
  const searchWith = (changes) => run({ ...params, ...changes });

  // A link like /plan?from=Freehold&to=Red%20Bank (from the home page) starts with that trip
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const start = { from: q.get('from') || 'Monmouth University', to: q.get('to') || "Johnny Mac's", leave: 'now', departure: '', weather: 'forecast' };
    setFrom(start.from);
    setTo(start.to);
    run(start);
  }, [run]);
  const toggle = useCallback((id) => {
    setSelected(id);
    setOpen((cur) => (cur === id ? null : id));
  }, []);

  const google = result?.mode === 'google';
  const c = result?.conditions;

  return (
    <div className="app">
      <section className="top">
        <Link href="/" className="brand" title="About Safer Routes">
          <span className="logo"><Icon name="shield" size={20} strokeWidth={2.2} /></span>
          <div>
            <h1>Safer Routes</h1>
            <p>Google&apos;s driving routes, with a safety check</p>
          </div>
        </Link>

        <form className="trip" onSubmit={(e) => { e.preventDefault(); searchWith({}); }}>
          <datalist id="places">{PLACES.map((p) => <option key={p} value={p} />)}</datalist>
          <div className="stops">
            <div className="stop-icons" aria-hidden>
              <span className="dot-start" />
              <span className="dots" />
              <Icon name="pin" size={20} className="pin-end" strokeWidth={2} />
            </div>
            <div className="stop-inputs">
              <input aria-label="Starting point" list="places" value={from} onChange={(e) => setFrom(e.target.value)} placeholder="Choose starting point" />
              <input aria-label="Destination" list="places" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Choose destination" />
            </div>
            <button
              type="button" className="iconbtn" title="Reverse starting point and destination" aria-label="Reverse starting point and destination"
              onClick={() => { setFrom(to); setTo(from); searchWith({ from: to, to: from }); }}
            >
              <Icon name="swap" size={20} />
            </button>
          </div>

          <div className="opts">
            <label className="pill">
              <Icon name="clock" size={18} />
              <select aria-label="When" value={leave} onChange={(e) => { setLeave(e.target.value); if (e.target.value === 'now') searchWith({ leave: 'now' }); }}>
                <option value="now">Leave now</option>
                <option value="later">Depart at…</option>
              </select>
            </label>
            {leave === 'later' && (
              <input
                className="pill when" type="datetime-local" aria-label="Departure time" value={departure}
                onChange={(e) => { setDeparture(e.target.value); searchWith({ leave: 'later', departure: e.target.value }); }}
              />
            )}
            <label className="pill">
              <Icon name={{ rain: 'rain', snow: 'snow' }[weather] || 'dry'} size={18} />
              <select aria-label="Weather" value={weather} onChange={(e) => { setWeather(e.target.value); searchWith({ weather: e.target.value }); }}>
                <option value="forecast">Weather: forecast</option>
                <option value="dry">Weather: dry</option>
                <option value="rain">Weather: rain</option>
                <option value="snow">Weather: snow</option>
              </select>
            </label>
            <button type="submit" className="go"><Icon name="search" size={18} strokeWidth={2.2} />Search</button>
          </div>
        </form>
        <div className={`progress${busy ? ' on' : ''}`} />
      </section>

      <section className="results">
        {error && <div className="error-card"><Icon name="warning" size={20} />{error}</div>}

        {!result && busy && (
          <div className="skeleton">{[0, 1, 2].map((i) => <div key={i} className="sk-row" />)}</div>
        )}

        {result && (
          <>
            <div className="conds" title={c.weatherNote}>
              <span className="cond-when">{c.local}</span>
              <span className="cond"><Icon name={LIGHT_ICON[c.light]} size={16} />{c.text[0]}</span>
              <span className="cond"><Icon name={WEATHER_ICON[c.text[1]] || 'rain'} size={16} />{c.text[1]}</span>
              <span className="cond"><Icon name="clock" size={16} />{c.text[2].replace(/ \(.*\)/, '')}</span>
              <span className="cond"><Icon name="calendar" size={16} />{c.text[3]}</span>
              <p className="cond-note">{c.weatherNote}</p>
            </div>

            <div className="safety">
              <Icon name="shield" size={22} className="safety-icon" strokeWidth={2} />
              <p className="safety-head">{result.summary.headline}</p>
            </div>

            {result.notes.length > 0 && <p className="note">{result.notes.join(' ')}</p>}

            <div className="routes">
              {result.options.map((o) => (
                <RouteRow
                  key={o.id} o={o} selected={o.id === selected} open={o.id === open} google={google}
                  onToggle={toggle} onHover={setHover}
                />
              ))}
            </div>
          </>
        )}

        <details className="about">
          <summary><Icon name="help" size={18} />How Safer Routes works</summary>
          <p>
            A machine learning model ({meta.model.name}) trained on {meta.stats.crashes.toLocaleString('en-US')} NJDOT crash records
            ({meta.model.train_years}), weighted by severity and divided by traffic, predicts the crash risk of each of
            the county&apos;s {meta.stats.segments.toLocaleString('en-US')} road segments for the light, weather, time of day and day of
            the week. Tested on unseen {meta.model.test_year} crashes, it made {Math.round(meta.model.improvement_vs_baseline * 100)}% less
            error than a simple baseline. We match each Google route to those road segments and add up the risk along the way. Crash
            data covers every street in Monmouth County, New Jersey. This is guidance based on past crashes, not a guarantee.
          </p>
          <p>
            &quot;Safer&quot; compares the routes in the list: the lowest expected crash risk for the whole trip, at least 5% below the others.
            &quot;Risk level&quot; is a fixed scale per km (Safe up to {meta.label_cutoffs.safe_up_to.toFixed(2)}, Caution up to{' '}
            {meta.label_cutoffs.caution_up_to.toFixed(2)}, Dangerous above), so late at night in the rain even the safer route can be Dangerous.
            {' '}<Link href="/#how">How it works</Link>
          </p>
        </details>
      </section>

      <RouteMap options={result?.options || []} selectedId={selected} hoverId={hover} places={result?.places || {}} onSelect={setSelected} busy={busy} />
    </div>
  );
}
