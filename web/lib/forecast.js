// Hourly forecast from the US National Weather Service (free, no key; asks for a User-Agent).
// "Wet" = the model's rain-or-snow condition: chance of precipitation >= 50%, or rain/snow named with >= 30%.

const WET_WORDS = /rain|snow|shower|drizzle|storm|sleet|flurr/i;
const SNOW_WORDS = /snow|flurr|sleet|freezing|wintry|ice/i;
const RAIN_WORDS = /rain|shower|drizzle|storm/i;

// What to call wet weather: the model has one wet condition, but people want to know which it is
export function wetKind(text) {
  const snow = SNOW_WORDS.test(text || '');
  const rain = RAIN_WORDS.test((text || '').replace(/freezing rain/i, 'freezing'));
  if (snow && rain) return 'Rain and snow';
  if (snow) return 'Snow';
  return 'Rain';
}

async function getJson(url, headers, ms = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers, signal: ctrl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function forecastAt(lat, lon, date) {
  const headers = {
    'User-Agent': process.env.NWS_USER_AGENT || 'SaferRoutes class project (github.com/zivcohen1/Safer_Routes)',
    Accept: 'application/geo+json',
  };
  try {
    const point = await getJson(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`, headers);
    const hourly = await getJson(point.properties.forecastHourly, headers);
    const t = date.getTime();
    const period = (hourly.properties.periods || []).find(
      (p) => new Date(p.startTime).getTime() <= t && t < new Date(p.endTime).getTime(),
    );
    if (!period) return { available: false, wet: false, note: 'No forecast for that hour yet (the National Weather Service covers about the next 7 days).' };
    const pop = period.probabilityOfPrecipitation?.value ?? 0;
    const text = period.shortForecast || '';
    const wet = pop >= 50 || (WET_WORDS.test(text) && pop >= 30);
    return { available: true, wet, kind: wet ? wetKind(text) : null, pop, text, note: `NWS: ${text}, ${pop}% chance of precipitation` };
  } catch (err) {
    return { available: false, wet: false, note: `Forecast unavailable right now (${err.message}).` };
  }
}
