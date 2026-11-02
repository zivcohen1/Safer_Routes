// Small geometry helpers. Points are [lat, lon]. Distances in meters.

const R = 6371000;

export function meters(a, b) {
  const p1 = (a[0] * Math.PI) / 180;
  const p2 = (b[0] * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((b[1] - a[1]) * Math.PI) / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Flat x/y in meters around a reference point (accurate enough over a few km)
export function makeProjector(lat0, lon0) {
  const kx = (Math.PI / 180) * R * Math.cos((lat0 * Math.PI) / 180);
  const ky = (Math.PI / 180) * R;
  return ([lat, lon]) => [(lon - lon0) * kx, (lat - lat0) * ky];
}

export function pointToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = a[0] + t * dx - p[0];
  const y = a[1] + t * dy - p[1];
  return Math.sqrt(x * x + y * y);
}

// Compass heading (0 = north, 90 = east) of the direction a -> b in projected x/y
export function heading(a, b) {
  return ((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI + 360) % 360;
}

export const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

export function lineLength(points) {
  let m = 0;
  for (let i = 1; i < points.length; i += 1) m += meters(points[i - 1], points[i]);
  return m;
}

// Points every `step` meters along a [lat, lon] line, each with the heading of the line there
export function densify(points, project, step = 10) {
  const out = [];
  let next = step / 2;   // distance along the line of the next sample; each sample stands for `step` meters
  let walked = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = project(points[i - 1]);
    const b = project(points[i]);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len === 0) continue;
    const h = heading(a, b);
    while (next <= walked + len) {
      const d = next - walked;
      out.push({ xy: [a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len], heading: h });
      next += step;
    }
    walked += len;
  }
  return out;
}

// Google's encoded polyline format -> [[lat, lon], ...]
export function decodePolyline(str) {
  const pts = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0;
      let result = 0;
      let b;
      do {
        b = str.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta; else lon += delta;
    }
    pts.push([lat / 1e5, lon / 1e5]);
  }
  return pts;
}
