// POST /api/plan  { from, to, departure: "YYYY-MM-DDTHH:mm" (New Jersey time) | null, weather: "forecast" | "dry" | "precip" }
// -> the trip's conditions and every route option with its risk, label, reasons, and whether it is the safest.

import { NextResponse } from 'next/server';
import segments from '../../../data/segments.json';
import risk from '../../../data/risk.json';
import facts from '../../../data/facts.json';
import meta from '../../../data/meta.json';
import { LABELS, conditionsAt, nyLocalToDate } from '../../../lib/conditions.js';
import { forecastAt } from '../../../lib/forecast.js';
import { googleRoutes } from '../../../lib/google.js';
import { makeScorer } from '../../../lib/score.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const scorer = makeScorer({ segments, risk, facts, meta });

export async function POST(request) {
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Send JSON.' }, { status: 400 }); }
  const { from, to, departure = null, weather = 'forecast' } = body || {};
  const origin = meta.places[from];
  const destination = meta.places[to];
  if (!origin || !destination || from === to) return NextResponse.json({ error: 'Pick two different places.' }, { status: 400 });

  const when = departure ? nyLocalToDate(departure) : new Date();
  if (!when || Number.isNaN(when.getTime())) return NextResponse.json({ error: 'Bad departure time.' }, { status: 400 });

  // ---- weather: the forecast, or the user's choice ----
  let wet = weather === 'precip';
  let weatherNote = weather === 'precip' ? 'Rain or snow (chosen by you)' : 'Dry (chosen by you)';
  if (weather === 'forecast') {
    const f = await forecastAt(origin.lat, origin.lon, when);
    wet = f.wet;
    weatherNote = f.note;
  }
  const cond = conditionsAt(when, wet ? 'precip' : 'dry');

  // ---- route options: Google's (live) or the study routes ----
  const notes = [];
  let options = [];
  let mode = 'study';
  const key = process.env.GOOGLE_MAPS_SERVER_KEY;
  if (key) {
    try {
      options = (await googleRoutes(origin, destination, when, key)).map((o, i) => ({ ...o, name: `Option ${i + 1}` }));
      mode = 'google';
      if (!options.length) notes.push('Google returned no routes; showing the study routes instead.');
    } catch (err) {
      notes.push(`${err.message}. Showing the study routes instead.`);
    }
  } else {
    notes.push('(No Google key set yet: GOOGLE_MAPS_SERVER_KEY.)');
  }
  if (!options.length) {
    mode = 'study';
    options = scorer.pilotRoutes(from, to);
    if (!options.length) {
      return NextResponse.json({ error: 'This pilot covers trips from Monmouth University to The Bluffs, Target and Johnny Mac\'s, and back.' }, { status: 400 });
    }
  }

  const result = scorer.evaluate(options, cond);
  if (result.conditionNote) notes.push(result.conditionNote);
  return NextResponse.json({
    mode,
    from: origin.name,
    to: destination.name,
    when: when.toISOString(),
    conditions: {
      ...cond,
      text: [LABELS.light[cond.light], LABELS.weather[cond.weather], LABELS.tod[cond.tod], LABELS.daytype[cond.daytype]],
      weatherNote,
    },
    notes,
    cutoffs: meta.label_cutoffs,
    model: meta.model,
    places: { from: origin, to: destination },
    options: result.options,
  });
}
