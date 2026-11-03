'use client';

import { useCallback, useState } from 'react';
import meta from '../data/meta.json';
import RouteMap, { LABEL_COLORS, LEVEL_COLORS, VERDICTS } from '../components/RouteMap';

const PLACES = Object.values(meta.places).map((p) => p.name);
const miles = (km) => `${(km * 0.621371).toFixed(1)} mi`;

export default function Home() {
  const [from, setFrom] = useState('Monmouth University');
  const [to, setTo] = useState("Johnny Mac's");
  const [leaveNow, setLeaveNow] = useState(true);
  const [departure, setDeparture] = useState('');
  const [weather, setWeather] = useState('forecast');
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const search = useCallback(async (e) => {
    e?.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to, departure: leaveNow ? null : departure, weather }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Something went wrong.');
      setResult(data);
      setSelected(data.options[0]?.id ?? null);   // like Google Maps: its first route starts selected
    } catch (err) {
      setError(err.message);
      setResult(null);
    } finally {
      setBusy(false);
    }
  }, [from, to, leaveNow, departure, weather]);

  return (
    <main>
      <header>
        <h1>Safer Routes</h1>
        <p className="sub">Google Maps&apos; routes in Google&apos;s order. We add which one is safer and why, and you pick.</p>
      </header>

      <form className="search" onSubmit={search}>
        <datalist id="places">{PLACES.map((p) => <option key={p} value={p} />)}</datalist>
        <label className="grow">
          From
          <input list="places" value={from} onChange={(e) => setFrom(e.target.value)} placeholder="Starting point or address" required />
        </label>
        <button type="button" className="swap" title="Swap" onClick={() => { setFrom(to); setTo(from); }}>⇄</button>
        <label className="grow">
          To
          <input list="places" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Destination or address" required />
        </label>
        <label>
          Leave
          <div className="row">
            <select value={leaveNow ? 'now' : 'later'} onChange={(e) => setLeaveNow(e.target.value === 'now')}>
              <option value="now">Now</option>
              <option value="later">At…</option>
            </select>
            {!leaveNow && <input type="datetime-local" value={departure} onChange={(e) => setDeparture(e.target.value)} required />}
          </div>
        </label>
        <label>
          Weather
          <select value={weather} onChange={(e) => setWeather(e.target.value)}>
            <option value="forecast">Forecast</option>
            <option value="dry">Dry</option>
            <option value="precip">Rain or snow</option>
          </select>
        </label>
        <button type="submit" className="go" disabled={busy}>{busy ? 'Checking…' : 'Find routes'}</button>
      </form>

      {error && <p className="error">{error}</p>}

      {result && (
        <>
          <div className="summary">
            <p className="headline">{result.summary.headline}</p>
            {result.summary.why.length > 0 && <ul>{result.summary.why.map((w) => <li key={w}>{w}</li>)}</ul>}
            <div className="conditions">
              <span className="when">{result.conditions.local}</span>
              {result.conditions.text.map((t) => <span key={t} className="chip">{t}</span>)}
            </div>
            <p className="note">{result.conditions.weatherNote}{result.notes.length ? ` · ${result.notes.join(' ')}` : ''}</p>
          </div>

          <div className="layout">
            <div className="list">
              {result.options.map((o) => {
                const open = o.id === selected;
                const v = VERDICTS[o.verdict];
                return (
                  <button type="button" key={o.id} className={`route${open ? ' open' : ''}`} onClick={() => setSelected(o.id)}>
                    <div className="route-top">
                      <span className="time">{o.minutes != null ? `${o.minutes} min` : miles(o.km)}</span>
                      <span className="verdict" style={{ background: v.bg, color: v.fg }}>{v.text}</span>
                    </div>
                    <div className="route-name">{o.name}{o.via ? ` · ${o.via}` : ''}</div>
                    <div className="route-meta">
                      {o.minutes != null ? `${miles(o.km)}` : ''}
                      {o.order === 1 && result.mode === 'google' ? `${o.minutes != null ? ' · ' : ''}Google's first choice` : ''}
                    </div>
                    <p className="verdict-text">{o.verdictText}</p>
                    {o.because.length > 0 && (
                      <ul className="because">{o.because.map((b) => <li key={b}>{b}</li>)}</ul>
                    )}
                    {o.covered && (
                      <div className="level">
                        Risk level for these conditions:
                        <span className="label" style={{ background: LABEL_COLORS[o.label] }}>{o.label}</span>
                      </div>
                    )}
                    {open && o.details.length > 0 && (
                      <>
                        <p className="details-title">About this route</p>
                        <ul className="reasons">{o.details.map((r) => <li key={r}>{r}</li>)}</ul>
                      </>
                    )}
                    {!open && o.details.length > 0 && <span className="more">Tap for more about this route</span>}
                  </button>
                );
              })}
            </div>
            <div className="mapcol">
              <RouteMap options={result.options} selectedId={selected} places={result.places} onSelect={setSelected} />
              <div className="legend">
                <span>Selected route:</span>
                <span><i style={{ background: LEVEL_COLORS.low }} />Lower risk</span>
                <span><i style={{ background: LEVEL_COLORS.medium }} />Medium</span>
                <span><i style={{ background: LEVEL_COLORS.high }} />Higher risk</span>
                <span><i style={{ background: '#1a73e8' }} />Not in our crash data</span>
                <span><i style={{ background: '#8ab4f8' }} />Other routes (tap to select)</span>
              </div>
            </div>
          </div>

          <p className="fine">
            &quot;Safer&quot; compares the routes on this list: the one with the lowest expected crash risk for the whole trip, at least 5% below
            the others. The risk level uses crash risk per km: Safe up to {result.cutoffs.safe_up_to.toFixed(2)}, Caution up to{' '}
            {result.cutoffs.caution_up_to.toFixed(2)}, Dangerous above (expected severity-weighted crashes per million vehicle-km), so at night
            in the rain even the safer route can be &quot;Dangerous&quot;.
          </p>
        </>
      )}

      <footer>
        <p>
          How it works: a {meta.model.name.toLowerCase()} trained on NJDOT crashes ({meta.model.train_years}), weighted by severity and divided by
          traffic, predicts each road segment&apos;s crash risk for the light, weather, time of day and day type. Tested on unseen {meta.model.test_year},
          it made {Math.round(meta.model.improvement_vs_baseline * 100)}% less error than a simple baseline. Crash data covers the pilot area around
          Monmouth University. Guidance based on past crashes, not a guarantee.
        </p>
      </footer>
    </main>
  );
}
