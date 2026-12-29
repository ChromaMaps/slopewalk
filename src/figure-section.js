import { nice, textW, SCALES, PT } from './geopdf.js?v=5';
import { pathAt, pathPoint } from './figure-geom.js?v=6';

// ======================================================================
//  A SECTION as a figure: the ground along a straight line, to scale, with stations near the line, lines that cross it, and a
//  strip of the map above it. Plain numbers and a pen: no page and no map in here (tests/figure-section.test.mjs).
//  s: { a, b: [E, N] of both ends, epsg, len, z: heights at even steps along it, old: the same of an older surface or null,
//       pub: 1 where a height is public data, S: scale or null, vex: vertical stretch or null, reach: metres, plan: strip or not, letter }
//  A pipe profile also has p: the path (src/figure-geom.js), pipe: { z: heights at the same steps or null, ref: 'centre' or 'top', dia: metres or 0, name },
//  cover: { base, name, pts: [{ d, o, doc: cover, gs: surveyed height or null }] }, low: marks cover under so many metres. base says what the cover is
//  taken from: 'lidar' ground, 'survey' ground, or 'pipe' where the surveyed heights are the pipe itself. Surveyed and LiDAR ground are never mixed
// ======================================================================
export const VEX = [1, 1.5, 2, 3, 5, 10], REACH = [5, 10, 25, 50, 100, 250], STRIP = 78;
const SIDE = 46, TOP = 14, AXIS = 27, FOOT = 26, INK = '#14191d', SOFT = '#555f66', have = v => typeof v === 'number' && v === v;
// How far along the line a place is, and how far beside it. Right is positive, looking from A.
export function along(s, E, N) { if (s.p) return pathAt(s.p, E, N); const ux = (s.b[0] - s.a[0]) / s.len, uy = (s.b[1] - s.a[1]) / s.len, e = E - s.a[0], n = N - s.a[1]; return [e * ux + n * uy, e * uy - n * ux]; }
export function heightOn(s, d, z = s.z) { const t = d / s.len * (z.length - 1), i = Math.floor(t), f = t - i; if (t < 0 || t > z.length - 1) return NaN; const a = z[i], b = z[Math.min(i + 1, z.length - 1)]; return have(a) && have(b) ? a + (b - a) * f : have(a) && f < .5 ? a : have(b) && f >= .5 ? b : NaN; }
export const spotOn = (s, d) => s.p ? pathPoint(s.p, d) : [s.a[0] + (s.b[0] - s.a[0]) * d / s.len, s.a[1] + (s.b[1] - s.a[1]) * d / s.len];
const median = l => { const v = l.filter(have).sort((a, b) => a - b); return v.length ? (v[v.length - 1 >> 1] + v[v.length >> 1]) / 2 : NaN; };
// The top of the pipe at a point of the cover survey
export const topAt = (s, c, base = s.cover.base) => base === 'lidar' ? heightOn(s, c.d) - c.doc : c.gs === null ? NaN : base === 'survey' ? c.gs - c.doc : c.gs;
// The top of the pipe at every step, from the 3D centreline or else between the points of the cover survey
export function pipeTop(s) {
  if (s.pipe?.z) { const up = s.pipe.ref === 'centre' ? s.pipe.dia / 2 : 0; return s.pipe.z.map(v => have(v) ? v + up : null); } if (!s.cover) return null;
  const l = s.cover.pts.map(c => [c.d, topAt(s, c)]).filter(c => have(c[1])).sort((a, b) => a[0] - b[0]), n = s.z.length; let k = 1; return Array.from({ length: n }, (_, i) => { const d = i / (n - 1) * s.len; while (k < l.length - 1 && l[k][0] < d) k++; const a = l[k - 1], b = l[k]; return !b || d < a[0] - .01 || d > b[0] + .01 ? null : b[0] - a[0] < .01 ? b[1] : a[1] + (b[1] - a[1]) * (d - a[0]) / (b[0] - a[0]); });
}
// What the files say about each other. diff: how far the pipe by the cover survey is above the centreline, for each way to read the survey
export function check(s) {
  const top = pipeTop(s), n = s.z.length, out = { notes: [], diff: {} }; if (!top) return out; const f = v => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} m`, bare = { ...s, cover: null }, G = s.pub && s.pub.filter(Boolean).length > n / 2 ? 'public ground data' : 'LiDAR ground';
  if (s.pipe?.z && s.cover) {
    const line = pipeTop(bare), on = s.cover.pts.filter(c => have(heightOn(s, c.d, line))); for (const b of ['lidar', 'survey', 'pipe']) { const v = median(on.map(c => topAt(s, c, b) - heightOn(s, c.d, line))); if (have(v)) out.diff[b] = v; } out.n = on.length;
    const { lidar, survey, pipe } = out.diff; if (on.length) out.notes.push(`Cover survey against the centreline, middle of ${on.length} points: ${[have(lidar) && `from ${G} ${f(lidar)}`, have(survey) && `from the heights in the survey ${f(survey)}`].filter(Boolean).join(', ')}.`); else out.notes.push('No point of the cover survey is beside the centreline.');
    if (have(pipe) && Math.abs(pipe) < .4 && Math.abs(survey) > .8) out.notes.push('The heights in the survey match the pipe, not the ground. Taking the cover off them again would put the pipe too deep.');
    const side = median(on.map(c => Math.abs(c.o))); if (side > 3) out.notes.push(`The survey points lie about ${side.toFixed(0)} m beside the centreline. Check the coordinates of both files.`);
  }
  const g = (s.cover?.pts || []).map(c => c.gs).filter(have); if (g.length > 3 && g.every(v => Math.abs(v - Math.round(v)) < 1e-9)) out.notes.push('The heights in the survey are whole metres, so they are rough.');
  let least = Infinity, at = 0, over = 0; top.forEach((t, i) => { const c = have(t) && have(s.z[i]) ? s.z[i] - t : NaN; if (c < least) { least = c; at = i / (n - 1) * s.len; } if (c < 0) over++; }); if (have(least) && least < Infinity) { out.least = least; out.at = at; out.notes.push(over ? `The pipe is above the ${G} along ${Math.min(s.len, over / (n - 1) * s.len).toFixed(0)} m. It may be an open crossing, or the heights do not fit together.` : `Least cover under the ${G}: ${least.toFixed(1)} m, at ${at.toFixed(0)} m.`); }
  return out;
}
// The way to read the survey that fits the centreline best
export const bestBase = s => { const d = check({ ...s, cover: { ...s.cover, base: 'lidar' } }).diff, k = Object.keys(d).sort((a, b) => Math.abs(d[a]) - Math.abs(d[b])); return k[0] || (s.cover.pts.some(c => have(heightOn(s, c.d))) ? 'lidar' : 'survey'); };
// How deep a hole goes, from the columns of a table, in metres; NaN when it does not say
export function depthOf(data) {
  for (const [k, v] of Object.entries(data || {})) if (/^(total |hole |borehole |drill(ed)? |final |end |max\.? |maximum )?depth\b/i.test(k.trim()) && !/water|cover|to\b|level|screen/i.test(k) || /^(td|eoh)\b/i.test(k.trim())) { const n = parseFloat(String(v).replace(/,/g, '')); if (n > 0 && n < 5000) return /\b(ft|feet|foot)\b/i.test(k) || /\d\s*(ft|feet|')/i.test(String(v)) ? n * .3048 : n; }
  return NaN;
}
// Where everything goes on a picture of w × h points. holes: [{ d, z, depth }]
export function plot(s, [w, h], holes = []) {
  const all = [...s.z, ...(s.old || [])].filter(have); if (all.length < 2) return null; for (const o of holes) if (have(o.depth) && have(o.z)) all.push(o.z - o.depth);
  for (const v of pipeTop(s) || []) if (have(v)) all.push(v, v - (s.pipe?.dia || 0)); if (s.cover) for (const c of s.cover.pts) if (c.d >= 0 && c.d <= s.len) { const t = topAt(s, c); if (have(t)) all.push(t); if (s.cover.base === 'survey' && have(c.gs)) all.push(c.gs); }
  const low = all.reduce((a, b) => Math.min(a, b)), top = all.reduce((a, b) => Math.max(a, b)), rise = Math.max(1, top - low), step = nice(rise * 1.3, 6), lo = Math.floor((low - rise * .06) / step) * step, hi = Math.ceil((top + rise * .08) / step) * step, wide = w - 2 * SIDE, high = h - TOP - AXIS - FOOT - (s.p ? 11 : 0) - (s.plan ? STRIP + 14 : 0);
  const fits = (S, v) => s.len / (S * PT) <= wide + .01 && (hi - lo) * v / (S * PT) <= high + .01, scales = SCALES.filter(S => fits(S, 1)), least = scales[0] || Math.ceil(Math.max(s.len / wide, (hi - lo) / high) / PT / 1000) * 1000; let S = s.S && fits(s.S, 1) ? s.S : least; const tall = VEX.filter(v => fits(S, v)), vex = tall.includes(s.vex) ? s.vex : s.vex ? tall.at(-1) || 1 : tall.find(v => (hi - lo) * v / (S * PT) >= Math.min(90, high * .4)) || tall.at(-1) || 1;
  const m = S * PT, pw = s.len / m, ph = (hi - lo) * vex / m, more = s.plan ? Math.max(0, Math.min(100, (high - ph) * .6)) : 0, x = (w - pw) / 2, y = TOP + (s.plan ? STRIP + 14 + more : 0) + (high - ph - more) / 2;      // more: free room makes the map higher
  return { S, vex, m, x, y, w: pw, h: ph, lo, hi, step, scales: scales.length ? scales.slice(0, 9) : [S], tall, strip: s.plan ? { x, y: y - STRIP - more - 14, w: pw, h: STRIP + more } : null, X: d => x + d / m, Y: z => y + (hi - z) * vex / m, shot: { X: { a: s.a, b: s.b, len: s.len, x: [x / w, (x + pw) / w], y: [y / h, (y + ph) / h], z: [hi, lo], ...(s.p && { p: s.p }) } } };
}
// The drawing. It returns the boxes that names of stations should stay clear of, as [x, y, w, h]. crossings: [{ d, name, color }]; strip: draws the map of the strip at x, y, w, h, or nothing while it is made
export function drawSection(D, s, P, [w, h], { holes = [], crossings = [], strip = null, years = null } = {}) {
  const { X, Y, lo, hi, step } = P, n = s.z.length, at = i => i / (n - 1) * s.len, run = (z, ok) => { const out = []; let l = null; z.forEach((v, i) => { if (have(v) && ok(i)) { if (!l) out.push(l = []); l.push([X(at(i)), Y(v)]); } else l = null; }); return out.filter(l => l.length > 1); }, end = P.x + P.w, foot = P.y + P.h, deg = (Math.atan2(s.b[0] - s.a[0], s.b[1] - s.a[1]) * 180 / Math.PI + 360) % 360, wind = a => ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(a / 45) % 8];
  const busy = [], meets = b => busy.some(t => b[0] < t[0] + t[2] && b[0] + b[2] > t[0] && b[1] < t[1] + t[3] && b[1] + b[3] > t[1]);
  D.rect(0, 0, w, h, { fill: '#ffffff' }); const deci = step < 1 ? 1 : 0;
  for (const l of run(s.z, () => true)) D.poly([[...l, [l.at(-1)[0], foot], [l[0][0], foot]]], { fill: '#efe9dc', close: true });
  for (let k = 0, z = lo; z <= hi + 1e-6; z = lo + ++k * step) { D.poly([[[P.x, Y(z)], [end, Y(z)]]], { stroke: '#c9cfd2', lw: .35 }); for (const [x, align] of [[P.x - 5, 'right'], [end + 5, 'left']]) D.text(x, Y(z) + 2.4, z.toFixed(deci), { size: 7, align, color: INK }); }
  const by = nice(s.len, Math.max(3, P.w / 75)); for (let d = 0; d <= s.len + 1e-6; d += by) { D.poly([[[X(d), foot], [X(d), foot + 3]]], { stroke: INK, lw: .6 }); D.text(X(d), foot + 11, String(+d.toFixed(1)), { size: 7, align: 'center', color: INK }); }
  D.text((P.x + end) / 2, foot + 21, s.p ? 'Distance along the pipe, m' : 'Distance along the section, m', { size: 7, align: 'center', color: SOFT }); D.text(P.x - 30, (P.y + foot) / 2, 'Elevation, m', { size: 7, align: 'center', rot: 90, color: SOFT }); D.rect(P.x, P.y, P.w, P.h, { stroke: INK, lw: .7 });
  if (s.old) D.poly(run(s.old, () => true), { stroke: '#3a7bd5', lw: 1 });
  D.poly(run(s.z, i => !s.pub?.[i]), { stroke: '#3b2f1e', lw: 1.7 }); if (s.pub) D.poly(run(s.z, i => s.pub[i] || s.pub[i - 1] || s.pub[i + 1]), { stroke: '#c98a12', lw: 1.7 });
  const top = pipeTop(s), PIPE = '#c0392b', SURVEY = '#2f8f5b', dia = s.pipe?.dia || 0, shots = (s.cover?.pts || []).filter(c => c.d >= 0 && c.d <= s.len).sort((a, b) => a.d - b.d); let low = false;
  if (top && s.low) for (const l of run(s.z.map((v, i) => have(v) && have(top[i]) && v - top[i] < s.low ? v : null), () => true)) { low = true; D.poly([l], { stroke: '#ff8a00', lw: 4 }); D.poly([l], { stroke: '#3b2f1e', lw: 1.5 }); }
  if (s.cover?.base === 'survey') { const g = shots.filter(c => have(c.gs)).map(c => [X(c.d), Y(c.gs)]); if (g.length > 1) D.poly(dashes(g), { stroke: SURVEY, lw: .9 }); for (const p of g) D.circle(...p, 1.1, { fill: SURVEY }); }
  if (top) { for (const l of run(top, () => true)) { const w = dia * P.vex / P.m; if (w > 1.6) D.poly([[...l, ...l.map(([x, y]) => [x, y + w]).reverse()]], { fill: PIPE, stroke: '#7d2118', lw: .4, close: true }); else D.poly([l], { stroke: PIPE, lw: 2 }); for (let i = 0; i < l.length; i += 6) busy.push([l[i][0], l[i][1] - 2, 5, Math.max(4, w + 3)]); } }
  { let last = -99; for (const c of shots) { const t = topAt(s, c), g = s.cover.base === 'survey' ? c.gs : heightOn(s, c.d), x = X(c.d); if (!have(t)) continue; if (have(g) && s.cover.base !== 'pipe') D.poly([[[x, Y(g)], [x, Y(t)]]], { stroke: SURVEY, lw: .5 }); D.circle(x, Y(t), 1.5, { fill: '#ffffff', stroke: SURVEY, lw: .9 }); const y = Y(t) + 8 + dia * P.vex / P.m; if (x - last > 24 && x > P.x + 8 && x < end - 8 && y < foot - 1) { D.text(x, y, c.doc.toFixed(1), { size: 5.8, align: 'center', color: '#1f6b42', halo: '#efe9dc' }); busy.push([x - 7, y - 5, 14, 7]); last = x; } } }
  crossings.slice(0, 14).forEach((c, i) => { const z = heightOn(s, c.d); if (!have(z)) return; const x = X(c.d), y = Y(z), wide = textW(c.name, 6.5, true), mx = Math.max(P.x + wide / 2, Math.min(end - wide / 2, x)); let up = Math.max(P.y + 9, y - 20); for (let k = 0; k < 5 && meets([mx - wide / 2, up - 7, wide, 9]) && up > P.y + 17; k++) up -= 9; busy.push([mx - wide / 2 - 2, up - 7, wide + 4, y - up + 4]); D.poly([[[x, y], [x, up + 2]]], { stroke: c.color, lw: 1 }); D.circle(x, y, 1.9, { fill: c.color, stroke: '#ffffff', lw: .5 }); D.text(mx, up, c.name, { size: 6.5, bold: true, align: 'center', color: INK, halo: '#ffffff' }); });
  for (const o of holes) { const x = X(o.d), y = Y(o.z), b = have(o.depth) ? Y(o.z - o.depth) : y; busy.push([x - 4, y - 7, 8, b - y + 10]); if (b === y) continue; D.poly([[[x, y], [x, b]]], { stroke: '#ffffff', lw: 3.4 }); D.poly([[[x, y], [x, b]], [[x - 3.5, b], [x + 3.5, b]]], { stroke: INK, lw: 1.3 }); }
  for (const o of holes) {                                                     // how deep and how far beside the line: below the hole, or next to it where that is taken
    const deep = have(o.depth), x = X(o.d), b = deep ? Y(o.z - o.depth) : Y(o.z) + 7, side = Math.abs(o.o) < .5 ? 'on the line' : `${Math.round(Math.abs(o.o))} m ${o.o > 0 ? 'right' : 'left'}`, rows = deep ? [`${+o.depth.toFixed(1)} m deep`, side] : [side], wide = Math.max(...rows.map(t => textW(t, 6))) + 2, tall = rows.length * 6.6;
    const spots = [[x - wide / 2, b + 2.5]]; for (const dy of [-tall / 2 - 3, tall * .7, -tall * 1.7, tall * 1.8]) spots.push([x + 6, b + dy], [x - 6 - wide, b + dy]); const at = spots.find(([l, t]) => l > P.x && l + wide < end && t + tall < foot && !meets([l, t, wide, tall])) || (deep ? spots[0] : null); if (!at) continue; busy.push([...at, wide, tall]); rows.forEach((t, i) => D.text(at[0] + wide / 2, at[1] + 5.2 + i * 6.6, t, { size: 6, align: 'center', color: i || !deep ? SOFT : INK, halo: '#ffffff' }));
  }
  for (const l of run(s.z, () => true)) for (let i = 1, from = 0; i < l.length; i++) if (l[i][0] - l[from][0] > 7 || i === l.length - 1) { const y = l.slice(from, i + 1).map(p => p[1]), t = Math.min(...y); busy.push([l[from][0], t - 1.5, l[i][0] - l[from][0], Math.max(...y) - t + 3]); from = i; }
  if (P.strip) {
    const t = P.strip, mid = t.y + t.h / 2, half = t.h / 2 * P.m; D.rect(t.x, t.y, t.w, t.h, { fill: '#dfe4e2' }); strip?.(t.x, t.y, t.w, t.h); for (const [c, l] of [['#ffffff', 2.6], [INK, 1.1]]) D.poly([[[t.x, mid], [t.x + t.w, mid]]], { stroke: c, lw: l });
    for (const c of crossings) D.circle(X(c.d), mid, 1.9, { fill: c.color, stroke: '#ffffff', lw: .5 }); for (const o of holes) if (Math.abs(o.o) < half - 3.4 * P.m) { const x = X(o.d), y = mid + o.o / P.m; D.circle(x, y, 3.2, { fill: '#1f6fb8', stroke: '#ffffff', lw: .9 }); }
    D.rect(t.x, t.y, t.w, t.h, { stroke: INK, lw: .6 }); for (const c of shots) { const y = mid + c.o / P.m; if (Math.abs(c.o) < half) D.circle(X(c.d), y, 1.1, { fill: SURVEY, stroke: '#ffffff', lw: .3 }); }
    if (s.p && bends(s)) D.text(t.x + t.w - 4, t.y + 8, 'Map bent to follow the pipe', { size: 5.6, align: 'right', color: INK, halo: '#ffffff' }); else { const a = Math.PI / 2 - deg * Math.PI / 180, nx = t.x + t.w - 13, ny = t.y + 13, q = (r, e) => [nx + r * Math.sin(a + e), ny - r * Math.cos(a + e)]; D.circle(nx, ny, 10, { fill: '#ffffff', stroke: '#c5cccf', lw: .4 }); D.poly([[q(5, 0), q(5, 2.6), q(1.5, Math.PI), q(5, -2.6)]], { fill: INK, stroke: INK, lw: .3, close: true }); const [tx, ty] = q(7.6, 0); D.text(tx, ty + 1.8, 'N', { size: 5, bold: true, align: 'center', color: INK }); }
  }
  const ey = P.strip ? P.strip.y + P.strip.h / 2 : P.y + 2; for (const [x, t] of [[P.x - 17, s.letter], [end + 17, s.letter + "'"]]) { D.circle(x, ey, 8.5, { fill: '#ffffff', stroke: INK, lw: 1 }); D.text(x, ey + 3.4, t, { size: 9.5, bold: true, align: 'center', color: INK }); }
  for (const [x, a] of [[P.x - 17, deg + 180], [end + 17, deg]]) D.text(x, ey + 17, wind(a % 360), { size: 6.5, align: 'center', color: SOFT });
  // what the lines are, at the bottom right
  const key = [[s.pub && s.pub.every(Boolean) ? '#c98a12' : '#3b2f1e', s.pub && s.pub.every(Boolean) ? 'Ground, public data' : years ? `Ground, ${years[0]}` : 'Ground, LiDAR'], ...(s.pub?.some(Boolean) && !s.pub.every(Boolean) ? [['#c98a12', 'Ground, public data']] : []), ...(s.old ? [['#3a7bd5', years ? `Ground, ${years[1]}` : 'Older ground']] : []), ...(low ? [['#ff8a00', `Cover under ${s.low} m`]] : []), ...(s.cover?.base === 'survey' ? [[SURVEY, 'Ground by the survey']] : []), ...(top ? [[PIPE, s.pipe?.z ? 'Pipe, 3D centreline' : 'Pipe, from surveyed cover']] : []), ...(shots.length ? [[SURVEY, 'Surveyed cover, m', 1]] : [])]; let x = w - 10; const ly = h - (s.p ? 24 : 9); for (const [c, t, dot] of key.reverse()) { x -= textW(t, 7); D.text(x, ly, t, { size: 7, color: INK }); if (dot) { D.circle(x - 8, ly - 2.5, 1.8, { fill: '#ffffff', stroke: c, lw: 1 }); x -= 22; } else { D.poly([[[x - 17, ly - 2.5], [x - 4, ly - 2.5]]], { stroke: c, lw: 1.7 }); x -= 27; } }
  return busy;
}
// Where lines cross the section. paths: [{ name, color, pts: [[E, N], …] }]
export function crossingsOf(s, paths) {
  const out = [], add = (d, l) => { if (d >= 0 && d <= s.len && !out.some(c => c.name === l.name && Math.abs(c.d - d) < 1)) out.push({ d, name: l.name, color: l.color }); };
  if (s.p) {                                                                   // the line of the pipe itself runs along the path: only lines at an angle to it count
    const P = s.p.filter((_, i) => !(i % Math.max(1, Math.floor(s.p.length / 400))) || i === s.p.length - 1), box = [0, 1].map(k => [Math.min(...P.map(p => p[k])), Math.max(...P.map(p => p[k]))]);
    for (const l of paths) for (let i = 1; i < l.pts.length; i++) { const [a, b] = [l.pts[i - 1], l.pts[i]]; if ([0, 1].some(k => Math.max(a[k], b[k]) < box[k][0] || Math.min(a[k], b[k]) > box[k][1])) continue; for (let j = 1; j < P.length; j++) { const [p, q] = [P[j - 1], P[j]], rx = q[0] - p[0], ry = q[1] - p[1], sx = b[0] - a[0], sy = b[1] - a[1], x = rx * sy - ry * sx; if (Math.abs(x) < .26 * Math.hypot(rx, ry) * Math.hypot(sx, sy)) continue; const t = ((a[0] - p[0]) * sy - (a[1] - p[1]) * sx) / x, u = ((a[0] - p[0]) * ry - (a[1] - p[1]) * rx) / x; const L = Math.hypot(sx, sy), off = k => { const e = Math.max(0, Math.min(1, u + k * 6 / L)); return Math.abs(pathAt(s.p, a[0] + sx * e, a[1] + sy * e)[1]); }; if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && Math.max(off(1), off(-1)) > 1.5) add(p[2] + (q[2] - p[2]) * t, l); } }
    return out.sort((a, b) => a.d - b.d);
  }
  for (const l of paths) for (let i = 1; i < l.pts.length; i++) { const [d0, o0] = along(s, ...l.pts[i - 1]), [d1, o1] = along(s, ...l.pts[i]); if (o0 > 0 === o1 > 0) continue; add(d0 + (d1 - d0) * o0 / (o0 - o1), l); }
  return out.sort((a, b) => a.d - b.d);
}
// A line in dashes: straight between the points of a survey, so not measured there
function dashes(l) { const out = []; let left = 5, pen = [l[0]]; for (let i = 1; i < l.length; i++) { let [x, y] = l[i - 1]; const [u, v] = l[i]; let d = Math.hypot(u - x, v - y); while (d > left) { x += (u - x) * left / d; y += (v - y) * left / d; d -= left; if (pen) { pen.push([x, y]); out.push(pen); pen = null; left = 3; } else { pen = [[x, y]]; left = 5; } } left -= d; pen?.push([u, v]); } if (pen?.length > 1) out.push(pen); return out; }
// Whether a path turns so much that one north arrow is not true for all of it
export function bends(s) { const [a, b] = [spotOn(s, 0), spotOn(s, s.len)], x = b[0] - a[0], y = b[1] - a[1], l = Math.hypot(x, y) || 1; for (let i = 0; i < 20; i++) { const p = spotOn(s, s.len * i / 20), q = spotOn(s, s.len * (i + 1) / 20), u = q[0] - p[0], v = q[1] - p[1], k = Math.hypot(u, v) || 1; if ((u * x + v * y) / k / l < .985) return true; } return false; }
