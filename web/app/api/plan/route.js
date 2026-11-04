// POST /api/plan  { from: "any address or place", to: "...", departure: "YYYY-MM-DDTHH:mm" (New Jersey time) | null,
//                   weather: "forecast" | "dry" | "rain" | "snow" ("precip" = rain, kept for old links) }
// -> Google's route options in Google's own order, each with its crash risk and a verdict against the
//    other options (safer / about the same / riskier) with the reasons why, plus a one-line summary.

import { NextResponse } from 'next/server';
import { boxOf, countyMeta, dataFor } from '../../../lib/countyData.js';
import { LABELS, conditionsAt, nyLocalToDate } from '../../../lib/conditions.js';
import { forecastAt } from '../../../lib/forecast.js';
import { googleRoutes } from '../../../lib/google.js';
import { makeScorer } from '../../../lib/score.js';
import { decodePolyline } from '../../../lib/geo.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const meta = countyMeta();
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const TOD_WORDS = { late_night: 'late-night', morning: 'morning', midday: 'midday', evening: 'evening' };
const nyMonth = (d) => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'numeric' }).format(d));

// No forecast yet: how often that month and time of day was wet in past years (Monmouth University, 2019-2025)
function pastWeather(when, tod) {
  const c = meta.wet_climate;
  const m = nyMonth(when);
  const p = c?.by_month?.[m]?.[tod];
  if (p == null) return null;
  const snow = c.snow_share?.[m] ?? 0;
  const word = snow < 0.05 ? 'rain' : snow > 0.95 ? 'snow' : 'rain or snow';
  return { p, word, note: `In past ${MONTHS[m - 1]}s (${c.years.replace('-', '–')}), ${Math.round(p * 100)}% of ${TOD_WORDS[tod]} hours had ${word}, so the risk counts that chance.` };
}
// The study routes (used without a Google key) are scored like Google's: matched to the county segments
const studyScorer = makeScorer(dataFor(boxOf(Object.values(meta.pilot_routes).map((r) => decodeStudy(r)))));
function decodeStudy(r) { return decodePolyline(r.path); }
const norm = (t) => String(t || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// A typed name that is one of the 4 pilot places -> its exact point; anything else is sent to Google as typed
function resolvePlace(text) {
  const t = norm(text);
  for (const [key, p] of Object.entries(meta.places)) {
    if (t && (t === norm(p.name) || t === norm(key))) return { key, name: p.name, lat: p.lat, lon: p.lon };
  }
  return t ? { key: null, name: String(text).trim(), address: String(text).trim() } : null;
}

export async function POST(request) {
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Send JSON.' }, { status: 400 }); }
  const { departure = null, weather = 'forecast' } = body || {};
  const origin = resolvePlace(body?.from);
  const destination = resolvePlace(body?.to);
  if (!origin || !destination) return NextResponse.json({ error: 'Enter where you start and where you are going.' }, { status: 400 });

  const when = departure ? nyLocalToDate(departure) : new Date();
  if (!when || Number.isNaN(when.getTime())) return NextResponse.json({ error: 'Bad departure time.' }, { status: 400 });

  // ---- route options: Google's (live), or the study routes when there is no key ----
  const notes = [];
  let options = [];
  let mode = 'study';
  const key = process.env.GOOGLE_MAPS_SERVER_KEY;
  if (key) {
    try {
      options = await googleRoutes(origin, destination, when, key);
      mode = 'google';
      if (!options.length) return NextResponse.json({ error: 'Google found no driving route between these places.' }, { status: 404 });
      if (!origin.lat) Object.assign(origin, options[0].start);
      if (!destination.lat) Object.assign(destination, options[0].end);
    } catch (err) {
      notes.push(`${err.message}.`);
    }
  }
  if (!options.length) {
    if (!origin.key || !destination.key) {
      return NextResponse.json({
        error: key
          ? `Google could not be reached (${notes.join(' ')}) Try again, or use one of the pilot places.`
          : 'Searching any address needs the Google key (GOOGLE_MAPS_SERVER_KEY). Without it, try Monmouth University, Johnny Mac\'s, The Bluffs or Target.',
      }, { status: 400 });
    }
    options = studyScorer.pilotRoutes(origin.key, destination.key);
    if (!options.length) {
      return NextResponse.json({ error: 'Without Google, the app knows the pilot trips: Monmouth University to and from Johnny Mac\'s, The Bluffs and Target.' }, { status: 400 });
    }
    if (!key) notes.push("No Google key yet (GOOGLE_MAPS_SERVER_KEY), so these are the project's study routes for this trip. Add the key for Google's live options.");
  }

  // ---- conditions at departure: light from the sun, time, day, and the forecast for that hour ----
  // the model has one wet condition (rain or snow); the label says which one it is
  const chosen = { rain: 'Rain', precip: 'Rain', snow: 'Snow' }[weather];
  let wet = Boolean(chosen);
  let wetLabel = chosen || null;
  let weatherNote = chosen ? `${chosen} (your choice)` : 'Dry (your choice)';
  let past = null;
  if (weather === 'forecast') {
    const f = await forecastAt(origin.lat, origin.lon, when);
    wet = f.wet;
    wetLabel = f.kind;
    weatherNote = f.note;
    if (!f.available) {
      past = pastWeather(when, conditionsAt(when, 'dry').tod);
      weatherNote = past ? `${f.note} ${past.note}` : `${f.note} Assumed dry.`;
    }
  }
  const cond = {
    ...conditionsAt(when, wet ? 'precip' : 'dry'),
    wetLabel: wet ? wetLabel || 'Rain' : null,
    pWet: past ? past.p : null,
    wetWord: past ? past.word : null,
  };
  const weatherText = past ? `${Math.round(past.p * 100)}% chance of ${past.word}` : cond.wetLabel || LABELS.weather.dry;

  // score with the county segments around these routes (only the map tiles they touch are loaded)
  const scorer = makeScorer(dataFor(boxOf(options.map((o) => o.path))));
  const result = scorer.evaluate(options, cond);
  if (result.conditionNote) notes.push(result.conditionNote);
  return NextResponse.json({
    mode,
    hasTimes: result.hasTimes,
    when: when.toISOString(),
    conditions: {
      ...cond,
      text: [LABELS.light[cond.light], weatherText, LABELS.tod[cond.tod], LABELS.daytype[cond.daytype]],
      weatherNote,
    },
    notes,
    summary: result.summary,
    cutoffs: meta.label_cutoffs,
    places: {
      from: { name: origin.name, lat: origin.lat, lon: origin.lon },
      to: { name: destination.name, lat: destination.lat, lon: destination.lon },
    },
    options: result.options,
  });
}
