// Turn a departure time (and the weather) into one of the model's 32 conditions.
// Same rules as build_model_table.py: light from the sun's position at Monmouth University,
// time of day in 4 groups, weekday or weekend, dry or rain/snow.

const LAT = 40.28;
const LON = -74.01;
const TZ = 'America/New_York';

// Sun height above the horizon in degrees (NOAA approximation, same formula as build_model_table.py)
export function sunElevation(date) {
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const doy = Math.floor((date.getTime() - yearStart) / 864e5) + 1;
  const hour = date.getUTCHours() + date.getUTCMinutes() / 60;
  const g = ((2 * Math.PI) / 365) * (doy - 1 + (hour - 12) / 24);
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
    + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g)
    - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const trueSolarMin = hour * 60 + eqtime + 4 * LON;
  const hourAngle = ((trueSolarMin / 4 - 180) * Math.PI) / 180;
  const lat = (LAT * Math.PI) / 180;
  const cosZenith = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  return 90 - (Math.acos(Math.max(-1, Math.min(1, cosZenith))) * 180) / Math.PI;
}

export function lightOf(date) {
  const e = sunElevation(date);
  return e > 0 ? 'day' : e > -6 ? 'twilight' : 'dark';
}

// Local New Jersey clock parts of an instant
export function nyParts(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', weekday: 'short',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return {
    year: Number(get('year')), month: Number(get('month')), day: Number(get('day')),
    hour: Number(get('hour')) % 24, minute: Number(get('minute')), weekday: get('weekday'),
  };
}

// "2026-11-06T23:00" read as New Jersey local time -> the instant
export function nyLocalToDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(text || '');
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  let guess = wanted;
  for (let i = 0; i < 3; i += 1) {
    const p = nyParts(new Date(guess));
    guess += wanted - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return new Date(guess);
}

export function timeOfDay(hour) {
  if (hour >= 22 || hour < 4) return 'late_night';
  if (hour < 10) return 'morning';
  if (hour < 16) return 'midday';
  return 'evening';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function conditionsAt(date, weather) {
  const p = nyParts(date);
  const tripMiddle = new Date(date.getTime() + 8 * 60 * 1000);   // light about halfway through a short trip
  return {
    light: lightOf(tripMiddle),
    weather: weather === 'precip' ? 'precip' : 'dry',
    tod: timeOfDay(p.hour),
    daytype: p.weekday === 'Sat' || p.weekday === 'Sun' ? 'weekend' : 'weekday',
    local: `${p.weekday}, ${MONTHS[p.month - 1]} ${p.day}, ${(p.hour % 12) || 12}:${String(p.minute).padStart(2, '0')} ${p.hour < 12 ? 'AM' : 'PM'}`,
  };
}

export const conditionKey = (c) => `${c.light}|${c.weather}|${c.tod}|${c.daytype}`;

export const LABELS = {
  light: { day: 'Daylight', twilight: 'Dusk / dawn', dark: 'Dark' },
  weather: { dry: 'Dry', precip: 'Rain' },   // the API names the forecast's kind (Rain / Snow / Rain and snow)
  tod: { late_night: 'Late night (10 pm–4 am)', morning: 'Morning (4–10 am)', midday: 'Midday (10 am–4 pm)', evening: 'Evening (4–10 pm)' },
  daytype: { weekday: 'Weekday', weekend: 'Weekend' },
};
