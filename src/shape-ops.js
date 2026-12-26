// ======================================================================
//  Split, combine and crop lines and areas (src/shape-ops.js). Only geometry: no page, no map. Coordinates are
//  [lon, lat] pairs, and every corner that is not moved keeps its exact value.
//  A shape is { type: 'line' | 'poly' | 'point', lonlat, holes }, as in src/site-geom.js.
// ======================================================================
import { union, intersection, difference } from './vendor/polygon-clipping.js';

const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const boxOf = pts => { const b = [Infinity, Infinity, -Infinity, -Infinity]; for (const [x, y] of pts) { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; } return b; };
const apart = (a, b) => a[0] > b[2] || a[2] < b[0] || a[1] > b[3] || a[3] < b[1];
const open = r => r.length > 1 && same(r[0], r.at(-1)) ? r.slice(0, -1) : r;
const shut = r => same(r[0], r.at(-1)) ? r : [...r, r[0]];
const rings = g => [g.lonlat, ...(g.holes || [])].map(r => r.map(([x, y]) => [x, y])).filter(r => open(r).length > 2);
const toGeom = ([a, ...h]) => ({ type: 'poly', lonlat: shut(a), ...(h.length && { holes: h.map(shut) }) });

// Where a–b meets c–d, as the way along each (0 to 1), or null. Lines on top of each other do not count.
function meet(a, b, c, d) {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], k = rx * sy - ry * sx;
  if (!k) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / k, u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / k;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [t, u] : null;
}
const along = (a, b, t) => t <= 0 ? a : t >= 1 ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

// Walks a line past other lines. Gives the line with a corner added at every crossing, and which corners those are.
function crossed(line, others) {
  const boxes = others.map(boxOf), out = [line[0]], cuts = new Set();
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], box = boxOf([a, b]), ts = [];
    others.forEach((o, n) => {
      if (apart(box, boxes[n])) return;
      for (let j = 0; j + 1 < o.length; j++) {
        const c = o[j], d = o[j + 1];
        if (Math.max(c[0], d[0]) < box[0] || Math.min(c[0], d[0]) > box[2] || Math.max(c[1], d[1]) < box[1] || Math.min(c[1], d[1]) > box[3]) continue;
        const m = meet(a, b, c, d); if (m) ts.push(m[0]);
      }
    });
    for (const t of ts.sort((x, y) => x - y)) {
      const p = along(a, b, t); if (!same(p, out.at(-1))) out.push(p); cuts.add(out.length - 1);
    }
    if (!same(b, out.at(-1))) out.push(b);
  }
  return { pts: out, cuts };
}

export function inside(p, area) {                               // area: a list of rings; holes are outside
  let hit = false;
  for (const r of area) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i], b = r[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}

// ---- split ----
export function splitLine(line, cut) {
  const { pts, cuts } = crossed(line, [cut]), out = []; let from = 0;
  for (const i of [...cuts, pts.length - 1].sort((a, b) => a - b)) if (i > from) { out.push(pts.slice(from, i + 1)); from = i; }
  return out.length > 1 ? out : [line];
}
// An area is cut with a slit far thinner than a hair. Then the corners the slit made go back onto the cut itself, so
// the two sides share the same corners and can be combined again without a gap. A cut that ends inside changes nothing.
const HAIR = 1e-8;                                             // degrees, about 1 mm
export function splitArea(g, cut) {
  const area = rings(g), box = boxOf(area[0]); if (!area.length || apart(box, boxOf(cut))) return [g];
  const slits = [], marks = cut.slice();
  for (let i = 0; i + 1 < cut.length; i++) {
    const [a, b] = [cut[i], cut[i + 1]], n = Math.hypot(b[0] - a[0], b[1] - a[1]); if (!n) continue;
    const x = (b[0] - a[0]) / n * HAIR / 2, y = (b[1] - a[1]) / n * HAIR / 2;
    slits.push([[[a[0] - x - y, a[1] - y + x], [b[0] + x - y, b[1] + y + x], [b[0] + x + y, b[1] + y - x], [a[0] - x + y, a[1] - y - x], [a[0] - x - y, a[1] - y + x]]]);
    for (let j = i + 2; j + 1 < cut.length; j++) { const m = meet(a, b, cut[j], cut[j + 1]); if (m) marks.push(along(a, b, m[0])); }      // the cut crosses itself
  }
  if (!slits.length) return [g];
  for (const r of area) { const c = crossed(shut(r), [cut]); for (const i of c.cuts) marks.push(c.pts[i]); }
  const own = new Set(area.flat().map(String)), back = p => {
    if (own.has(String(p))) return p;
    let best = p, d = Infinity; for (const m of marks) { const e = (m[0] - p[0]) ** 2 + (m[1] - p[1]) ** 2; if (e < d) { d = e; best = m; } }
    return best;
  };
  const parts = difference([area], ...slits).map(p => p.map(r => tidy(r.map(back))).filter(r => r.length > 2)).filter(p => p.length && Math.abs(turn(p[0])) > HAIR * HAIR);
  return parts.length > 1 ? parts.map(toGeom) : [g];
}
const turn = r => r.reduce((n, p, i) => { const q = r[(i + 1) % r.length], o = r[0]; return n + (p[0] - o[0]) * (q[1] - o[1]) - (q[0] - o[0]) * (p[1] - o[1]); }, 0) / 2;
function tidy(ring) {                                          // no corner twice in a row, no way in and straight back
  const out = [];
  for (const p of open(ring)) {
    if (out.length && same(out.at(-1), p)) continue;
    if (out.length > 1 && same(out.at(-2), p)) { out.pop(); continue; }
    out.push(p);
  }
  for (let again = true; again && out.length > 2;) {
    again = false;
    if (same(out[0], out.at(-1))) { out.pop(); again = true; } else if (same(out[1], out.at(-1))) { out.shift(); again = true; } else if (same(out[0], out.at(-2))) { out.pop(); again = true; }
  }
  return out;
}

// ---- combine ----
export const joinAreas = list => union(...list.map(g => [rings(g)]).filter(a => a[0].length)).map(toGeom);
// Lines whose ends lie within `near` metres become one line. Gives back as few lines as possible.
export function joinLines(lines, near = 1) {
  const left = lines.filter(l => l.length > 1).map(l => l.slice()), out = [];
  const gap = (a, b) => Math.hypot((a[0] - b[0]) * Math.cos((a[1] + b[1]) * Math.PI / 360), a[1] - b[1]) * 111320;
  while (left.length) {
    let a = left.shift();
    for (;;) {
      let best = null;
      left.forEach((b, i) => { for (const [way, p, q] of [[0, a.at(-1), b[0]], [1, a.at(-1), b.at(-1)], [2, a[0], b.at(-1)], [3, a[0], b[0]]]) { const d = gap(p, q); if (d <= near && (!best || d < best.d)) best = { d, i, way }; } });
      if (!best) break;
      let b = left.splice(best.i, 1)[0]; if (best.way % 2) b = b.reverse();
      const [x, y] = best.way < 2 ? [a, b] : [b, a]; a = [...x, ...(same(x.at(-1), y[0]) ? y.slice(1) : y)];
    }
    out.push(a);
  }
  return out;
}

// ---- crop: what lies inside an area ----
export function cropLine(line, area, box = boxOf(area[0])) {
  if (apart(boxOf(line), box)) return [];
  const { pts, cuts } = crossed(line, area.map(shut)), out = []; let from = 0;
  for (const i of [...cuts, pts.length - 1].sort((a, b) => a - b)) if (i > from) {
    const a = pts[from], b = pts[from + 1], part = pts.slice(from, i + 1);
    if (inside([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], area)) { const last = out.at(-1); if (last && same(last.at(-1), a)) last.push(...part.slice(1)); else out.push(part); }
    from = i;
  }
  return out;
}
// The shapes of one site inside the area. Returns the same list when nothing changes, and an empty one when nothing is left.
export function cropShapes(geoms, crop) {
  const area = rings(crop), box = boxOf(area[0]), out = []; let changed = false;
  for (const g of geoms) {
    if (g.type === 'point') { if (inside(g.lonlat[0], area)) out.push(g); else changed = true; continue; }
    const b = g.box || boxOf(g.lonlat);
    if (apart(b, box)) { changed = true; continue; }
    if (g.type === 'line') {
      const parts = cropLine(g.lonlat, area, box);
      if (parts.length === 1 && parts[0].length >= g.lonlat.length && same(parts[0][0], g.lonlat[0]) && same(parts[0].at(-1), g.lonlat.at(-1))) out.push(g);
      else { changed = true; for (const p of parts) out.push({ type: 'line', lonlat: p }); }
    } else {
      const own = rings(g); if (!own.length) { changed = true; continue; }
      const whole = own[0].every(p => inside(p, area)) && !crossed(shut(own[0]), area.map(shut)).cuts.size && !area.slice(1).some(h => inside(h[0], own));
      if (whole) out.push(g); else { changed = true; out.push(...intersection([own], [area]).map(toGeom)); }
    }
  }
  return changed ? out : geoms;
}

// ---- sizes, for the hint while drawing ----
export function size(pts, area) {
  const D = Math.PI / 180, R = 6371008.8, k = Math.cos(pts.reduce((n, p) => n + p[1], 0) / pts.length * D), m = pts.map(([x, y]) => [(x - pts[0][0]) * D * R * k, (y - pts[0][1]) * D * R]);
  return area ? Math.abs(turn(m)) : m.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - m[i][0], p[1] - m[i][1]), 0);
}

// ---- buffer: true-metre buffer around points, lines and polygons (Global Mapper-style, with optional dissolve) ----
function circleRing(cx, cy, r, segs = 20) {
  const out = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  out.push(out[0]);
  return out;
}
function capsuleRing(ax, ay, bx, by, r, halfSegs = 8) {
  const dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy);
  if (d < 1e-3) return circleRing(ax, ay, r, halfSegs * 2);
  const a0 = Math.atan2(dy, dx), out = [];
  for (let i = 0; i <= halfSegs; i++) {
    const a = a0 - Math.PI / 2 + (i / halfSegs) * Math.PI;
    out.push([bx + Math.cos(a) * r, by + Math.sin(a) * r]);
  }
  for (let i = 0; i <= halfSegs; i++) {
    const a = a0 + Math.PI / 2 + (i / halfSegs) * Math.PI;
    out.push([ax + Math.cos(a) * r, ay + Math.sin(a) * r]);
  }
  out.push(out[0]);
  return out;
}
// Balanced pairwise union avoids O(N^2) sequential growth on long multi-vertex pipelines/polygons
function unionBalanced(list) {
  if (!list.length) return [];
  let cur = list;
  while (cur.length > 1) {
    const next = [];
    for (let i = 0; i < cur.length; i += 2) {
      next.push(i + 1 < cur.length ? union(cur[i], cur[i + 1]) : cur[i]);
    }
    cur = next;
  }
  return cur[0];
}
function bufferOnePlane(geoms, r, toPlane) {
  const pieces = [];
  for (const g of geoms) {
    if (!g.lonlat?.length) continue;
    const pts = g.lonlat.map(([lon, lat]) => toPlane(lat, lon));
    if (g.type === 'point') {
      pieces.push([[circleRing(pts[0][0], pts[0][1], r, 24)]]);
    } else if (g.type === 'line') {
      for (let i = 0; i < pts.length - 1; i++) pieces.push([[capsuleRing(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r, 8)]]);
    } else {
      const outer = shut(pts);
      const holes = (g.holes || []).map(h => shut(h.map(([lon, lat]) => toPlane(lat, lon))));
      pieces.push([[outer, ...holes]]);
      for (let i = 0; i < outer.length - 1; i++) pieces.push([[capsuleRing(outer[i][0], outer[i][1], outer[i + 1][0], outer[i + 1][1], r, 6)]]);
    }
  }
  return unionBalanced(pieces);
}
const planeToGeom = (poly, toLonLat) => {
  const conv = ring => shut(ring.map(([e, n]) => { const [lat, lon] = toLonLat(e, n); return [lon, lat]; }));
  const [outer, ...holes] = poly.map(conv);
  return { type: 'poly', lonlat: outer, ...(holes.length && { holes }) };
};
// Returns array of { geoms, src } — single dissolved item if combine=true, else one per input site.
export function bufferSites(sites, distM, combine, toPlane, toLonLat) {
  const r = Math.max(0.5, Number(distM) || 0);
  const perSite = [];
  for (const s of sites) {
    const mp = bufferOnePlane(s.geoms, r, toPlane);
    if (mp.length) perSite.push({ mp, src: s });
  }
  if (!perSite.length) return [];
  if (combine) {
    const acc = unionBalanced(perSite.map(x => x.mp));
    return [{ geoms: acc.map(p => planeToGeom(p, toLonLat)), src: perSite.length === 1 ? perSite[0].src : null }];
  }
  return perSite.map(({ mp, src }) => ({ geoms: mp.map(p => planeToGeom(p, toLonLat)), src }));
}
