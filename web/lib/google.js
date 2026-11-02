// Google Routes API: the route options Google suggests for a trip (server side only; the key stays secret).

import { decodePolyline } from './geo.js';

const URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const FIELDS = 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.description,routes.routeLabels';

export async function googleRoutes(origin, destination, departure, key) {
  const latLng = (p) => ({ location: { latLng: { latitude: p.lat, longitude: p.lon } } });
  const body = {
    origin: latLng(origin),
    destination: latLng(destination),
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_AWARE',
    computeAlternativeRoutes: true,
    languageCode: 'en-US',
    units: 'IMPERIAL',
  };
  if (departure && departure.getTime() > Date.now() + 60 * 1000) body.departureTime = departure.toISOString();
  const r = await fetch(URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELDS },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!r.ok) throw new Error(`Google Routes API answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const data = await r.json();
  return (data.routes || []).map((route, i) => ({
    id: `G${i + 1}`,
    source: 'Google Maps',
    description: route.description || '',
    minutes: route.duration ? Math.round(parseInt(route.duration, 10) / 60) : null,
    path: decodePolyline(route.polyline?.encodedPolyline || ''),
  })).filter((o) => o.path.length > 1);
}
