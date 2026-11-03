'use client';

// The map, like Google Maps: every route option, each with a callout (time + Safer / Riskier). The selected route
// is on top and colored by crash risk along the way (green / amber / red on roads in our data, blue elsewhere);
// the other options are light blue and can be tapped. Satellite view with road names by default, plain map on a toggle.
// Uses Google Maps when NEXT_PUBLIC_GOOGLE_MAPS_KEY is set, otherwise Leaflet with Esri satellite imagery and
// OpenStreetMap (no key needed).

import 'leaflet/dist/leaflet.css';
import { useEffect, useRef, useState } from 'react';

export const LABEL_COLORS = { Safe: '#188038', Caution: '#e37400', Dangerous: '#d93025', 'Not enough data': '#80868b' };
export const LEVEL_COLORS = { low: '#188038', medium: '#f29900', high: '#d93025' };
export const VERDICTS = {
  safer: { text: 'Safer route', short: 'Safer', bg: '#188038', fg: '#ffffff' },
  similar: { text: 'About as safe', short: 'About as safe', bg: '#1a73e8', fg: '#ffffff' },
  riskier: { text: 'Riskier', short: 'Riskier', bg: '#d93025', fg: '#ffffff' },
  only: { text: 'Scored', short: 'Scored', bg: '#5f6368', fg: '#ffffff' },
  unscored: { text: 'No crash data', short: 'No data', bg: '#e8eaed', fg: '#3c4043' },
};
const BLUE = '#1a73e8';
const ALT = '#8ab4f8';      // other options, light blue like Google Maps
const CENTER = [40.27, -74.01];

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const ESRI_ATTR = 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community';
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

// Where to put each route's callout: a point in the middle part of the route that is as far as possible from the
// other routes, so callouts sit on the part where the routes split (like Google's time bubbles).
function calloutPoints(options) {
  const thin = (path, n) => { const step = Math.max(1, Math.floor(path.length / n)); return path.filter((_, i) => i % step === 0 || i === path.length - 1); };
  const others = options.map((o) => thin(o.path, 300));
  const out = {};
  const d2 = (p, r) => (p[0] - r[0]) ** 2 + ((p[1] - r[1]) * 0.76) ** 2;
  // squared distance from point p to the line piece a-b (longitude scaled for New Jersey's latitude)
  const toPiece = (p, a, b) => {
    const ax = a[1] * 0.76; const ay = a[0]; const bx = b[1] * 0.76; const by = b[0]; const px = p[1] * 0.76; const py = p[0];
    const dx = bx - ax; const dy = by - ay; const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
    return (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
  };
  options.forEach((o, i) => {
    // share of the route's length at each point, so "middle part" means distance, not point count
    const along = [0];
    for (let j = 1; j < o.path.length; j += 1) along.push(along[j - 1] + Math.sqrt(d2(o.path[j], o.path[j - 1])));
    const total = along[along.length - 1] || 1;
    const step = Math.max(1, Math.floor(o.path.length / 120));
    const cand = o.path.map((p, j) => ({ p, t: along[j] / total })).filter((_, j) => j % step === 0);
    let best = cand.reduce((a, b) => (Math.abs(b.t - 0.5) < Math.abs(a.t - 0.5) ? b : a)).p;
    let bestScore = -Infinity;
    let bestNear = null;
    cand.forEach(({ p, t }) => {
      if (t < 0.2 || t > 0.8) return;
      let d = Infinity;
      let near = null;
      others.forEach((q, k) => {
        if (k === i) return;
        for (let m = 1; m < q.length; m += 1) {
          const dd = toPiece(p, q[m - 1], q[m]);
          if (dd < d) { d = dd; near = q[m]; }
        }
      });
      if (d === Infinity) d = 0;
      const score = Math.sqrt(d) * (1 - Math.abs(t - 0.5)) - Math.abs(t - 0.5) * 1e-9;   // far from the others, near the middle
      if (score > bestScore) { bestScore = score; best = p; bestNear = near; }
    });
    // the bubble points away from the other routes (west of them -> bubble on the left), so they don't overlap
    const side = !bestNear ? 'up' : best[1] < bestNear[1] ? 'left' : 'right';
    out[o.id] = { at: best, side };
  });
  return out;
}

function calloutHtml(o, selected, side) {
  const v = VERDICTS[o.verdict] || VERDICTS.unscored;
  const top = o.minutes != null ? `${o.minutes} min` : `${(o.km * 0.621371).toFixed(1)} mi`;
  return `<div class="co ${side}${selected ? ' sel' : ''}"><b>${top}</b><span style="background:${v.bg};color:${v.fg}">${v.short}</span></div>`;
}

// Draw order: other routes (under), then the selected route, then its colored pieces (on top)
function split(options, selectedId) {
  const sel = options.find((o) => o.id === selectedId) || options[0];
  return { others: options.filter((o) => o !== sel), sel };
}

let googleLoading = null;
function loadGoogleMaps(key) {
  if (window.google?.maps?.Map) return Promise.resolve(window.google.maps);
  if (!googleLoading) {
    googleLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly`;
      s.async = true;
      s.onload = () => (window.google?.maps?.Map ? resolve(window.google.maps) : reject(new Error('no maps')));
      s.onerror = () => reject(new Error('Google Maps could not load'));
      document.head.appendChild(s);
    });
  }
  return googleLoading;
}

function GoogleMap({ apiKey, options, selectedId, places, onSelect, onFail }) {
  const box = useRef(null);
  const map = useRef(null);
  const drawn = useRef([]);
  const fittedFor = useRef(null);

  useEffect(() => {
    let cancelled = false;
    window.gm_authFailure = onFail;   // Google calls this when the key is refused; then the free map takes over
    loadGoogleMaps(apiKey).then((maps) => {
      if (cancelled || !box.current) return;
      if (!map.current) {
        map.current = new maps.Map(box.current, {
          center: { lat: CENTER[0], lng: CENTER[1] }, zoom: 13,
          mapTypeId: 'hybrid',   // satellite with road names
          mapTypeControl: true,
          mapTypeControlOptions: { mapTypeIds: ['hybrid', 'roadmap'], style: maps.MapTypeControlStyle.HORIZONTAL_BAR, position: maps.ControlPosition.TOP_LEFT },
          streetViewControl: false, fullscreenControl: true,
        });
      }
      // HTML callouts on the map
      class Callout extends maps.OverlayView {
        constructor(pos, html, onClick) { super(); this.pos = pos; this.html = html; this.onClick = onClick; }
        onAdd() {
          this.div = document.createElement('div');
          this.div.className = 'callout';
          this.div.innerHTML = this.html;
          this.div.addEventListener('click', this.onClick);
          maps.OverlayView.preventMapHitsAndGesturesFrom(this.div);
          this.getPanes().floatPane.appendChild(this.div);
        }
        draw() {
          const p = this.getProjection().fromLatLngToDivPixel(new maps.LatLng(this.pos[0], this.pos[1]));
          if (p) { this.div.style.left = `${p.x}px`; this.div.style.top = `${p.y}px`; }
        }
        onRemove() { this.div?.remove(); }
      }
      drawn.current.forEach((d) => d.setMap(null));
      drawn.current = [];
      const ll = (pts) => pts.map(([lat, lng]) => ({ lat, lng }));
      const line = (path, color, weight, z) => new maps.Polyline({ map: map.current, path: ll(path), strokeColor: color, strokeOpacity: 1, strokeWeight: weight, zIndex: z });
      const { others, sel } = split(options, selectedId);
      for (const o of others) {
        drawn.current.push(line(o.path, '#ffffff', 9, 1));
        const l = line(o.path, ALT, 6, 2);
        l.addListener('click', () => onSelect(o.id));
        drawn.current.push(l);
      }
      if (sel) {
        drawn.current.push(line(sel.path, '#ffffff', 12, 3), line(sel.path, BLUE, 8, 4));
        for (const p of sel.pieces || []) drawn.current.push(line(p.path, LEVEL_COLORS[p.level], 8, 5));
      }
      const spots = calloutPoints(options);
      for (const o of options) {
        const c = new Callout(spots[o.id].at, calloutHtml(o, o === sel, spots[o.id].side), () => onSelect(o.id));
        c.setMap(map.current);
        drawn.current.push(c);
      }
      for (const [p, text] of [[places.from, 'A'], [places.to, 'B']]) {
        if (p?.lat) drawn.current.push(new maps.Marker({ map: map.current, position: { lat: p.lat, lng: p.lon }, label: text, title: p.name, zIndex: 6 }));
      }
      if (fittedFor.current !== options) {
        const bounds = new maps.LatLngBounds();
        options.forEach((o) => o.path.forEach(([lat, lng]) => bounds.extend({ lat, lng })));
        if (!bounds.isEmpty()) map.current.fitBounds(bounds, 56);
        fittedFor.current = options;
      }
    }).catch(onFail);
    return () => { cancelled = true; };
  }, [apiKey, options, selectedId, places, onSelect, onFail]);

  return <div ref={box} className="map" />;
}

function FreeMap({ options, selectedId, places, onSelect }) {
  const box = useRef(null);
  const state = useRef({ L: null, map: null, group: null, fittedFor: null });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const s = state.current;
      if (!s.L) s.L = (await import('leaflet')).default;
      if (cancelled || !box.current) return;
      const { L } = s;
      if (!s.map) {
        s.map = L.map(box.current, { zoomControl: true, zoomSnap: 0.25 }).setView(CENTER, 13);
        const satellite = L.layerGroup([
          L.tileLayer(`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, attribution: ESRI_ATTR }),
          L.tileLayer(`${ESRI}/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19 }),
          L.tileLayer(`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19 }),
        ]);
        const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTR });
        satellite.addTo(s.map);
        L.control.layers({ Satellite: satellite, Map: street }, null, { collapsed: false, position: 'topright' }).addTo(s.map);
        s.group = L.layerGroup().addTo(s.map);
      }
      s.group.clearLayers();
      const { others, sel } = split(options, selectedId);
      for (const o of others) {
        L.polyline(o.path, { color: '#ffffff', weight: 9, opacity: 1 }).addTo(s.group);
        L.polyline(o.path, { color: ALT, weight: 6, opacity: 1 }).on('click', () => onSelect(o.id)).addTo(s.group);
      }
      if (sel) {
        L.polyline(sel.path, { color: '#ffffff', weight: 12, opacity: 1 }).addTo(s.group);
        L.polyline(sel.path, { color: BLUE, weight: 8, opacity: 1 }).addTo(s.group);
        for (const p of sel.pieces || []) L.polyline(p.path, { color: LEVEL_COLORS[p.level], weight: 8, opacity: 1 }).addTo(s.group);
      }
      const spots = calloutPoints(options);
      for (const o of options) {
        L.marker(spots[o.id].at, {
          icon: L.divIcon({ className: 'callout', html: calloutHtml(o, o === sel, spots[o.id].side), iconSize: null }),
          zIndexOffset: o === sel ? 1000 : 500,
        }).on('click', () => onSelect(o.id)).addTo(s.group);
      }
      for (const [p, text, color] of [[places.from, 'A', '#188038'], [places.to, 'B', '#d93025']]) {
        if (!p?.lat) continue;
        L.marker([p.lat, p.lon], {
          title: p.name, zIndexOffset: 2000,
          icon: L.divIcon({ className: 'pin', html: `<span style="background:${color}">${text}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] }),
        }).addTo(s.group);
      }
      if (s.fittedFor !== options) {
        const all = options.flatMap((o) => o.path);
        if (all.length) s.map.fitBounds(L.latLngBounds(all), { padding: [48, 48] });
        s.fittedFor = options;
      }
    })();
    return () => { cancelled = true; };
  }, [options, selectedId, places, onSelect]);

  useEffect(() => () => { state.current.map?.remove(); state.current.map = null; }, []);

  return <div ref={box} className="map" />;
}

export default function RouteMap(props) {
  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY;
  const [failed, setFailed] = useState(false);
  const onFail = useRef(() => setFailed(true)).current;
  if (!props.options?.length) return <div className="map map-empty">Enter a trip to see the routes.</div>;
  return apiKey && !failed ? <GoogleMap apiKey={apiKey} onFail={onFail} {...props} /> : <FreeMap {...props} />;
}
