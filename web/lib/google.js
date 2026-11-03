// Google Routes API: the route options Google suggests for a trip (server side only; the key stays secret).
// Origin and destination can be typed addresses or places ({ address }) or exact points ({ lat, lon }).

import { decodePolyline } from './geo.js';

const URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const FIELDS = [
  'routes.distanceMeters', 'routes.duration', 'routes.staticDuration', 'routes.polyline.encodedPolyline', 'routes.description',
  'routes.routeLabels', 'routes.legs.startLocation', 'routes.legs.endLocation',
].join(',');

const waypoint = (p) => (p.address ? { address: p.address } : { location: { latLng: { latitude: p.lat, longitude: p.lon } } });
const point = (loc) => (loc?.latLng ? { lat: loc.latLng.latitude, lon: loc.latLng.longitude } : null);

export async function googleRoutes(origin, destination, departure, key) {
  const body = {
    origin: waypoint(origin),
    destination: waypoint(destination),
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_AWARE',
    computeAlternativeRoutes: true,
    languageCode: 'en-US',
    regionCode: 'us',
    units: 'IMPERIAL',
  };
  if (departure && departure.getTime() > Date.now() + 60 * 1000) body.departureTime = departure.toISOString();
  const r = await fetch(URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELDS },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!r.ok) {
    const text = await r.text();
    let msg = text.slice(0, 300);
    try { msg = JSON.parse(text).error?.message || msg; } catch { /* keep the raw text */ }
    throw new Error(`Google Routes API answered ${r.status}: ${msg}`);
  }
  const data = await r.json();
  const routes = (data.routes || []).map((route, i) => ({
    id: `G${i + 1}`,
    source: 'Google Maps',
    description: route.description ? `via ${route.description}` : '',
    minutes: route.duration ? Math.round(parseInt(route.duration, 10) / 60) : null,
    // traffic: how much longer than with empty roads (Google colors the time green / orange / red by this)
    traffic: route.duration && route.staticDuration
      ? (() => { const r = parseInt(route.duration, 10) / Math.max(1, parseInt(route.staticDuration, 10)); return r > 1.4 ? 'heavy' : r > 1.15 ? 'moderate' : 'light'; })()
      : null,
    meters: route.distanceMeters ?? null,
    path: decodePolyline(route.polyline?.encodedPolyline || ''),
    start: point(route.legs?.[0]?.startLocation),
    end: point(route.legs?.[route.legs.length - 1]?.endLocation),
  })).filter((o) => o.path.length > 1);
  return routes;
}
