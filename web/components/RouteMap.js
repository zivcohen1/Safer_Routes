'use client';

// The map, styled like Google Maps directions: every route option with a time bubble (time + Safer / Riskier),
// the selected route on top in blue with its crash risk colored along the way, the other options in light blue
// (tap to select), a white dot at the start and a red pin at the end, and a Satellite / Map switch.
// The free map (Esri satellite / OpenStreetMap) shows right away. When NEXT_PUBLIC_GOOGLE_MAPS_KEY is set, Google
// Maps loads underneath, invisible, and replaces the free map only once Google has really drawn its map pictures.
// If Google refuses the key (gm_authFailure) or is not ready within a few seconds, the free map simply stays:
// nobody waits for Google.

import 'leaflet/dist/leaflet.css';
import { useCallback, useEffect, useRef, useState } from 'react';

export const LABEL_COLORS = { Safe: '#188038', Caution: '#e37400', Dangerous: '#d93025', 'Not enough data': '#80868b' };
export const LEVEL_COLORS = { low: '#1e8e3e', medium: '#f9ab00', high: '#d93025' };
export const VERDICTS = {
  safer: { text: 'Safer route', short: 'Safer', icon: 'shield', cls: 'v-safer' },
  similar: { text: 'About as safe', short: 'About as safe', icon: 'equal', cls: 'v-similar' },
  riskier: { text: 'Riskier', short: 'Riskier', icon: 'warning', cls: 'v-riskier' },
  only: { text: 'Scored', short: 'Scored', icon: 'equal', cls: 'v-none' },
  unscored: { text: 'No crash data', short: 'No data', icon: 'help', cls: 'v-none' },
};
const SEL = '#1a73e8';
const SEL_EDGE = '#0b4ea2';
const ALT = '#a9bdf5';
const ALT_EDGE = '#6f86d6';
const CENTER = [40.27, -74.01];
const GOOGLE_WAIT_MS = 6000;   // after this, stop trying Google for this visit (the free map is already showing)

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const ESRI_ATTR = 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community';
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

// ---- where each route's time bubble goes: in the middle part of the route, as far as possible from the
// other routes (where they split), pointing away from them so bubbles don't cover each other ----
function calloutPoints(options) {
  const thin = (path, n) => { const step = Math.max(1, Math.floor(path.length / n)); return path.filter((_, i) => i % step === 0 || i === path.length - 1); };
  const others = options.map((o) => thin(o.path, 300));
  const d2 = (p, r) => (p[0] - r[0]) ** 2 + ((p[1] - r[1]) * 0.76) ** 2;
  const toPiece = (p, a, b) => {   // squared distance from p to the line a-b (longitude scaled for New Jersey)
    const ax = a[1] * 0.76; const ay = a[0]; const bx = b[1] * 0.76; const by = b[0]; const px = p[1] * 0.76; const py = p[0];
    const dx = bx - ax; const dy = by - ay; const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
    return (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
  };
  const out = {};
  options.forEach((o, i) => {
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
      const score = Math.sqrt(d) * (1 - Math.abs(t - 0.5)) - Math.abs(t - 0.5) * 1e-9;
      if (score > bestScore) { bestScore = score; best = p; bestNear = near; }
    });
    out[o.id] = { at: best, side: !bestNear ? 'up' : best[1] < bestNear[1] ? 'left' : 'right' };
  });
  return out;
}

function calloutHtml(o, selected, side) {
  const v = VERDICTS[o.verdict] || VERDICTS.unscored;
  const top = o.minutes != null ? `${o.minutes} min` : `${(o.km * 0.621371).toFixed(1)} mi`;
  return `<div class="co ${side}${selected ? ' sel' : ''}"><b class="t-${o.traffic || 'none'}">${top}</b><span class="${v.cls}">${v.short}</span></div>`;
}

const split = (options, selectedId) => {
  const sel = options.find((o) => o.id === selectedId) || options[0];
  return { others: options.filter((o) => o !== sel), sel };
};

// ---------------------------------------------------------------- Google Maps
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

function GoogleMap({ apiKey, options, selectedId, hoverId, places, mapType, onSelect, onFail, onReady }) {
  const box = useRef(null);
  const map = useRef(null);
  const drawn = useRef([]);
  const fittedFor = useRef(null);
  const watchdog = useRef(null);

  useEffect(() => () => clearTimeout(watchdog.current), []);

  useEffect(() => {
    let cancelled = false;
    window.gm_authFailure = () => onFail('Google refused the map key');
    loadGoogleMaps(apiKey).then((maps) => {
      if (cancelled || !box.current) return;
      if (!map.current) {
        map.current = new maps.Map(box.current, {
          center: { lat: CENTER[0], lng: CENTER[1] }, zoom: 13,
          mapTypeId: mapType === 'satellite' ? 'hybrid' : 'roadmap',
          disableDefaultUI: true, zoomControl: true,
          zoomControlOptions: { position: maps.ControlPosition.RIGHT_BOTTOM },
          gestureHandling: 'greedy', clickableIcons: false,
        });
        // If Google's map pictures never arrive (key not allowed for the Maps JavaScript API, billing, blocked
        // network), the map stays grey: switch to the free map instead.
        let loaded = false;
        maps.event.addListenerOnce(map.current, 'tilesloaded', () => { loaded = true; clearTimeout(watchdog.current); onReady(); });
        watchdog.current = setTimeout(() => { if (!loaded) onFail('Google map pictures did not load'); }, GOOGLE_WAIT_MS);
      }
      map.current.setMapTypeId(mapType === 'satellite' ? 'hybrid' : 'roadmap');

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
      const line = (path, color, weight, z) => new maps.Polyline({ map: map.current, path: ll(path), strokeColor: color, strokeOpacity: 1, strokeWeight: weight, zIndex: z, clickable: false });
      const { others, sel } = split(options, selectedId);
      for (const o of others) {
        const hover = o.id === hoverId;
        drawn.current.push(line(o.path, hover ? SEL_EDGE : ALT_EDGE, hover ? 10 : 9, 1));
        const l = line(o.path, hover ? '#7fa2f0' : ALT, 6, 2);
        l.setOptions({ clickable: true });
        l.addListener('click', () => onSelect(o.id));
        drawn.current.push(l);
      }
      if (sel) {
        drawn.current.push(line(sel.path, SEL_EDGE, 11, 3), line(sel.path, SEL, 7, 4));
        for (const p of sel.pieces || []) drawn.current.push(line(p.path, LEVEL_COLORS[p.level], 7, 5));
      }
      const spots = calloutPoints(options);
      for (const o of options) {
        const c = new Callout(spots[o.id].at, calloutHtml(o, o === sel, spots[o.id].side), () => onSelect(o.id));
        c.setMap(map.current);
        drawn.current.push(c);
      }
      if (places.from?.lat) {
        drawn.current.push(new maps.Marker({
          map: map.current, position: { lat: places.from.lat, lng: places.from.lon }, title: places.from.name, zIndex: 7,
          icon: { path: maps.SymbolPath.CIRCLE, scale: 7, fillColor: '#ffffff', fillOpacity: 1, strokeColor: '#202124', strokeWeight: 3 },
        }));
      }
      if (places.to?.lat) {
        drawn.current.push(new maps.Marker({ map: map.current, position: { lat: places.to.lat, lng: places.to.lon }, title: places.to.name, zIndex: 8 }));
      }
      if (fittedFor.current !== options) {
        const bounds = new maps.LatLngBounds();
        options.forEach((o) => o.path.forEach(([lat, lng]) => bounds.extend({ lat, lng })));
        if (!bounds.isEmpty()) map.current.fitBounds(bounds, 64);
        fittedFor.current = options;
      }
    }).catch(() => onFail('Google Maps could not load'));
    return () => { cancelled = true; };
  }, [apiKey, options, selectedId, hoverId, places, mapType, onSelect, onFail, onReady]);

  return <div ref={box} className="map" />;
}

// ---------------------------------------------------------------- free map (Leaflet)
const PIN_SVG = '<svg width="27" height="40" viewBox="0 0 27 40"><path d="M13.5 39C13.5 39 26 23.6 26 13.5a12.5 12.5 0 0 0-25 0C1 23.6 13.5 39 13.5 39Z" fill="#ea4335" stroke="#b31412" stroke-width="1.2"/><circle cx="13.5" cy="13.5" r="4.6" fill="#7a0d0b"/></svg>';

function FreeMap({ options, selectedId, hoverId, places, mapType, onSelect }) {
  const box = useRef(null);
  const state = useRef({ L: null, map: null, group: null, base: null, fittedFor: null });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const s = state.current;
      if (!s.L) s.L = (await import('leaflet')).default;
      if (cancelled || !box.current) return;
      const { L } = s;
      if (!s.map) {
        s.map = L.map(box.current, { zoomControl: false, zoomSnap: 0.25 }).setView(CENTER, 13);
        L.control.zoom({ position: 'bottomright' }).addTo(s.map);
        s.base = {
          satellite: L.layerGroup([
            L.tileLayer(`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, attribution: ESRI_ATTR }),
            L.tileLayer(`${ESRI}/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19 }),
            L.tileLayer(`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19 }),
          ]),
          map: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTR }),
        };
        s.group = L.layerGroup().addTo(s.map);
      }
      for (const [k, layer] of Object.entries(s.base)) {
        if (k === mapType && !s.map.hasLayer(layer)) layer.addTo(s.map);
        if (k !== mapType && s.map.hasLayer(layer)) s.map.removeLayer(layer);
      }
      s.group.clearLayers();
      const { others, sel } = split(options, selectedId);
      for (const o of others) {
        const hover = o.id === hoverId;
        L.polyline(o.path, { color: hover ? SEL_EDGE : ALT_EDGE, weight: hover ? 10 : 9, opacity: 1, interactive: false }).addTo(s.group);
        L.polyline(o.path, { color: hover ? '#7fa2f0' : ALT, weight: 6, opacity: 1 }).on('click', () => onSelect(o.id)).addTo(s.group);
      }
      if (sel) {
        L.polyline(sel.path, { color: SEL_EDGE, weight: 11, opacity: 1, interactive: false }).addTo(s.group);
        L.polyline(sel.path, { color: SEL, weight: 7, opacity: 1, interactive: false }).addTo(s.group);
        for (const p of sel.pieces || []) L.polyline(p.path, { color: LEVEL_COLORS[p.level], weight: 7, opacity: 1, interactive: false }).addTo(s.group);
      }
      const spots = calloutPoints(options);
      for (const o of options) {
        L.marker(spots[o.id].at, {
          icon: L.divIcon({ className: 'callout', html: calloutHtml(o, o === sel, spots[o.id].side), iconSize: null }),
          zIndexOffset: o === sel ? 1000 : 500,
        }).on('click', () => onSelect(o.id)).addTo(s.group);
      }
      if (places.from?.lat) {
        L.marker([places.from.lat, places.from.lon], {
          title: places.from.name, zIndexOffset: 2000,
          icon: L.divIcon({ className: 'start-dot', html: '<span></span>', iconSize: [18, 18], iconAnchor: [9, 9] }),
        }).addTo(s.group);
      }
      if (places.to?.lat) {
        L.marker([places.to.lat, places.to.lon], {
          title: places.to.name, zIndexOffset: 2100,
          icon: L.divIcon({ className: 'end-pin', html: PIN_SVG, iconSize: [27, 40], iconAnchor: [13.5, 39] }),
        }).addTo(s.group);
      }
      if (s.fittedFor !== options) {
        const all = options.flatMap((o) => o.path);
        if (all.length) s.map.fitBounds(L.latLngBounds(all), { padding: [64, 64] });
        s.fittedFor = options;
      }
    })();
    return () => { cancelled = true; };
  }, [options, selectedId, hoverId, places, mapType, onSelect]);

  useEffect(() => () => { state.current.map?.remove(); state.current.map = null; }, []);

  return <div ref={box} className="map" />;
}

// ---------------------------------------------------------------- the map with its floating controls
const GOOGLE_OFF = 'saferRoutesGoogleMapOff';
const googleOffBefore = () => { try { return window.sessionStorage.getItem(GOOGLE_OFF) === '1'; } catch { return false; } };

export default function RouteMap(props) {
  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY;
  // 'trying': Google loads hidden under the free map | 'ready': Google is shown | 'off': free map only
  const [google, setGoogle] = useState(apiKey ? 'trying' : 'off');
  const [mapType, setMapType] = useState('satellite');
  useEffect(() => { if (google === 'trying' && googleOffBefore()) setGoogle('off'); }, [google]);
  const onFail = useCallback((why) => {
    if (typeof console !== 'undefined') console.warn(`Safer Routes: ${why}; using the free map.`);
    try { window.sessionStorage.setItem(GOOGLE_OFF, '1'); } catch { /* private mode: try again next time */ }
    setGoogle('off');
  }, []);
  const onReady = useCallback(() => setGoogle((g) => (g === 'trying' ? 'ready' : g)), []);
  const has = props.options?.length > 0;
  const other = mapType === 'satellite' ? 'map' : 'satellite';

  return (
    <div className="mapwrap">
      {google !== 'ready' && <FreeMap mapType={mapType} {...props} />}
      {google !== 'off' && (
        <div className={google === 'ready' ? 'gm-layer' : 'gm-layer gm-hidden'} aria-hidden={google !== 'ready'}>
          <GoogleMap apiKey={apiKey} onFail={onFail} onReady={onReady} mapType={mapType} {...props} />
        </div>
      )}
      {!has && <div className="map-hint">{props.busy ? 'Finding routes…' : 'Enter a trip to see the routes.'}</div>}
      <button type="button" className={`layers to-${other}`} onClick={() => setMapType(other)} aria-label={`Show ${other === 'map' ? 'map' : 'satellite'} view`}>
        <span>{other === 'map' ? 'Map' : 'Satellite'}</span>
      </button>
      {has && (
        <div className="legend">
          <span className="legend-title">Crash risk on the selected route</span>
          <span><i style={{ background: LEVEL_COLORS.low }} />Lower</span>
          <span><i style={{ background: LEVEL_COLORS.medium }} />Medium</span>
          <span><i style={{ background: LEVEL_COLORS.high }} />Higher</span>
          <span><i style={{ background: SEL }} />No data</span>
        </div>
      )}
    </div>
  );
}
