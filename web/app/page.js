'use client';

import { useCallback, useMemo, useState } from 'react';
import meta from '../data/meta.json';
import RouteMap, { COLORS } from '../components/RouteMap';

function tripsFromMeta() {
  const seen = new Map();
  for (const r of Object.values(meta.pilot_routes)) {
    const k = `${r.from}>${r.to}`;
    if (!seen.has(k)) seen.set(k, { from: r.from, to: r.to, label: `${meta.places[r.from].name} → ${meta.places[r.to].name}` });
  }
  return [...seen.values()];
}

const pct = (x) => `${Math.round(Math.abs(x) * 100)}%`;

export default function Home() {
  const trips = useMemo(tripsFromMeta, []);
  const [trip, setTrip] = useState(trips.find((t) => t.to === 'JOHNNY_MACS') ? `CAMPUS>JOHNNY_MACS` : `${trips[0].from}>${trips[0].to}`);
  const [leaveNow, setLeaveNow] = useState(true);
  const [departure, setDeparture] = useState('');
  const [weather, setWeather] = useState('forecast');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const plan = useCallback(async (e) => {
    e?.preventDefault();
    setBusy(true);
    setError('');
    const [from, to] = trip.split('>');
    try {
      const r = await fetch('/api/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to, departure: leaveNow ? null : departure, weather }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Something went wrong.');
      setResult(data);
    } catch (err) {
      setError(err.message);
      setResult(null);
    } finally {
      setBusy(false);
    }
  }, [trip, leaveNow, departure, weather]);

  return (
    <main>
      <header>
        <h1>Safer Routes</h1>
        <p className="sub">Which Google Maps route is safer right now? Pilot: Monmouth University to and from Johnny Mac&apos;s, The Bluffs and Target.</p>
      </header>

      <form className="panel" onSubmit={plan}>
        <label>
          Trip
          <select value={trip} onChange={(e) => setTrip(e.target.value)}>
            {trips.map((t) => <option key={`${t.from}>${t.to}`} value={`${t.from}>${t.to}`}>{t.label}</option>)}
          </select>
        </label>
        <label>
          Departure
          <div className="row">
            <select value={leaveNow ? 'now' : 'later'} onChange={(e) => setLeaveNow(e.target.value === 'now')}>
              <option value="now">Leave now</option>
              <option value="later">Pick a time</option>
            </select>
            {!leaveNow && <input type="datetime-local" value={departure} onChange={(e) => setDeparture(e.target.value)} required />}
          </div>
        </label>
        <label>
          Weather
          <select value={weather} onChange={(e) => setWeather(e.target.value)}>
            <option value="forecast">Use the forecast</option>
            <option value="dry">Dry</option>
            <option value="precip">Rain or snow</option>
          </select>
        </label>
        <button type="submit" disabled={busy}>{busy ? 'Checking…' : 'Compare routes'}</button>
      </form>

      {error && <p className="error">{error}</p>}

      {result && (
        <section>
          <div className="conditions">
            <strong>{result.conditions.local}</strong>
            {result.conditions.text.map((t) => <span key={t} className="chip">{t}</span>)}
          </div>
          <p className="note">{result.conditions.weatherNote}</p>
          <p className="note">
            {result.mode === 'google' ? 'Route options: live from Google Maps.' : 'Route options: the 16 study routes.'}
            {result.notes.map((n) => ` ${n}`)}
          </p>

          <RouteMap options={result.options} places={result.places} />

          <div className="cards">
            {result.options.map((o) => (
              <article key={o.id} className={`card${o.safest ? ' best' : ''}`} style={{ borderTopColor: COLORS[o.label] }}>
                <div className="card-head">
                  <span className="badge" style={{ background: COLORS[o.label] }}>{o.label}</span>
                  {o.safest && <span className="safest">Safest option</span>}
                </div>
                <h3>{o.name}</h3>
                <p className="facts">
                  {o.description && <>{o.description} · </>}
                  {o.minutes != null && <>{o.minutes} min · </>}
                  {(o.km * 0.621371).toFixed(1)} mi
                  {o.covered && <> · risk {o.riskPerKm.toFixed(2)} per km</>}
                  {o.covered && !o.safest && o.vsSafest > 0.005 && <> · <b>{pct(o.vsSafest)} more risk</b> than the safest</>}
                </p>
                {o.coverage < 0.98 && o.covered && <p className="note">{pct(o.coverage)} of this route is on studied roads.</p>}
                <ul>{o.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
              </article>
            ))}
          </div>

          <p className="legend">
            Labels use risk per km: Safe up to {result.cutoffs.safe_up_to.toFixed(2)}, Caution up to {result.cutoffs.caution_up_to.toFixed(2)},
            Dangerous above (expected severity-weighted crashes per million vehicle-km). The safest option has the lowest risk for the whole trip.
          </p>
        </section>
      )}

      <footer>
        <p>
          How it works: a {meta.model.name.toLowerCase()} trained on NJDOT crashes ({meta.model.train_years}), weighted by severity and divided by
          traffic, predicts each road segment&apos;s risk for the light, weather, time of day and day type. Tested on unseen {meta.model.test_year}, it made {Math.round(meta.model.improvement_vs_baseline * 100)}% less
          error than a simple baseline. Guidance based on past crashes, not a guarantee.
        </p>
      </footer>
    </main>
  );
}
