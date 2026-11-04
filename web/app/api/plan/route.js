// POST /api/plan  { from: "any address or place", to: "...", departure: "YYYY-MM-DDTHH:mm" (New Jersey time) | null,
//                   weather: "forecast" | "dry" | "precip" }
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
  let wet = weather === 'precip';
  let weatherNote = weather === 'precip' ? 'Rain or snow (your choice)' : 'Dry (your choice)';
  if (weather === 'forecast') {
    const f = await forecastAt(origin.lat, origin.lon, when);
    wet = f.wet;
    weatherNote = f.note;
  }
  const cond = conditionsAt(when, wet ? 'precip' : 'dry');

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
      text: [LABELS.light[cond.light], LABELS.weather[cond.weather], LABELS.tod[cond.tod], LABELS.daytype[cond.daytype]],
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
