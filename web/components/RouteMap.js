'use client';

// The routes on a map, colored by label. Uses Google Maps when NEXT_PUBLIC_GOOGLE_MAPS_KEY is set,
// otherwise a simple drawing (so the app also works without a key).

import { useCallback, useEffect, useRef, useState } from 'react';

export const COLORS = { Safe: '#2e7d32', Caution: '#e08a00', Dangerous: '#c62828', 'Not covered': '#7b7b7b' };

let loading = null;
function loadGoogleMaps(key) {
  if (typeof window !== 'undefined' && window.google?.maps?.Map) return Promise.resolve(window.google.maps);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly`;
      s.async = true;
      s.onload = () => (window.google?.maps?.Map ? resolve(window.google.maps) : reject(new Error('no maps')));
      s.onerror = () => reject(new Error('Google Maps could not load'));
      document.head.appendChild(s);
    });
  }
  return loading;
}

function GoogleMap({ apiKey, options, places, onFail }) {
  const box = useRef(null);
  const map = useRef(null);
  const drawn = useRef([]);

  useEffect(() => {
    let cancelled = false;
    loadGoogleMaps(apiKey).then((maps) => {
      if (cancelled || !box.current) return;
      if (!map.current) {
        map.current = new maps.Map(box.current, { center: { lat: 40.27, lng: -74.01 }, zoom: 13, mapTypeControl: false, streetViewControl: false });
      }
      drawn.current.forEach((d) => d.setMap(null));
      drawn.current = [];
      const bounds = new maps.LatLngBounds();
      const ordered = [...options].sort((a, b) => Number(a.safest) - Number(b.safest));   // safest drawn last, on top
      for (const o of ordered) {
        const path = o.path.map(([lat, lng]) => ({ lat, lng }));
        path.forEach((p) => bounds.extend(p));
        drawn.current.push(new maps.Polyline({
          map: map.current, path, strokeColor: COLORS[o.label] || '#555', strokeOpacity: o.safest ? 0.95 : 0.6,
          strokeWeight: o.safest ? 8 : 5, zIndex: o.safest ? 2 : 1,
        }));
      }
      for (const [p, text] of [[places.from, 'A'], [places.to, 'B']]) {
        drawn.current.push(new maps.Marker({ map: map.current, position: { lat: p.lat, lng: p.lon }, label: text, title: p.name }));
      }
      if (!bounds.isEmpty()) map.current.fitBounds(bounds, 40);
    }).catch(onFail);
    return () => { cancelled = true; };
  }, [apiKey, options, places, onFail]);

  return <div ref={box} className="map" />;
}

function DrawnMap({ options, places }) {
  const all = options.flatMap((o) => o.path).concat([[places.from.lat, places.from.lon], [places.to.lat, places.to.lon]]);
  const lats = all.map((p) => p[0]);
  const lons = all.map((p) => p[1]);
  const [minLat, maxLat, minLon, maxLon] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  const W = 640;
  const H = 420;
  const pad = 30;
  const kx = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const scale = Math.min((W - 2 * pad) / (((maxLon - minLon) * kx) || 1e-6), (H - 2 * pad) / ((maxLat - minLat) || 1e-6));
  const xy = ([lat, lon]) => [pad + (lon - minLon) * kx * scale, H - pad - (lat - minLat) * scale];
  const ordered = [...options].sort((a, b) => Number(a.safest) - Number(b.safest));
  return (
    <svg className="map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Route options drawn by risk label">
      <rect width={W} height={H} fill="#f4f2ed" />
      {ordered.map((o) => (
        <polyline key={o.id} fill="none" stroke={COLORS[o.label] || '#555'} strokeWidth={o.safest ? 7 : 4}
          strokeOpacity={o.safest ? 0.95 : 0.55} strokeLinejoin="round" strokeLinecap="round"
          points={o.path.map((p) => xy(p).join(',')).join(' ')} />
      ))}
      {[[places.from, 'A'], [places.to, 'B']].map(([p, t]) => {
        const [x, y] = xy([p.lat, p.lon]);
        return (
          <g key={t}>
            <circle cx={x} cy={y} r="11" fill="#1b2230" />
            <text x={x} y={y + 4} textAnchor="middle" fontSize="12" fill="#fff" fontWeight="700">{t}</text>
          </g>
        );
      })}
    </svg>
  );
}

export default function RouteMap({ options, places }) {
  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY;
  const [failed, setFailed] = useState(false);
  const onFail = useCallback(() => setFailed(true), []);
  if (!options?.length) return null;
  return apiKey && !failed
    ? <GoogleMap apiKey={apiKey} options={options} places={places} onFail={onFail} />
    : <DrawnMap options={options} places={places} />;
}
