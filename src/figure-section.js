import { nice, textW, SCALES, PT } from './geopdf.js?v=5';

// ======================================================================
//  A SECTION as a figure: the ground along a straight line, to scale, with stations near the line, lines that cross it, and a
//  strip of the map above it. Plain numbers and a pen: no page and no map in here (tests/figure-section.test.mjs).
//  s: { a, b: [E, N] of both ends, epsg, len, z: heights at even steps along it, old: the same of an older surface or null,
//       pub: 1 where a height is public data, S: scale or null, vex: vertical stretch or null, reach: metres, plan: strip or not, letter }
// ======================================================================
export const VEX = [1, 1.5, 2, 3, 5, 10], REACH = [5, 10, 25, 50, 100, 250], STRIP = 78;
const SIDE = 46, TOP = 14, AXIS = 27, FOOT = 26, INK = '#14191d', SOFT = '#555f66', have = v => typeof v === 'number' && v === v;
// How far along the line a place is, and how far beside it. Right is positive, looking from A.
export function along(s, E, N) { const ux = (s.b[0] - s.a[0]) / s.len, uy = (s.b[1] - s.a[1]) / s.len, e = E - s.a[0], n = N - s.a[1]; return [e * ux + n * uy, e * uy - n * ux]; }
export function heightOn(s, d, z = s.z) { const t = d / s.len * (z.length - 1), i = Math.floor(t), f = t - i; if (t < 0 || t > z.length - 1) return NaN; const a = z[i], b = z[Math.min(i + 1, z.length - 1)]; return have(a) && have(b) ? a + (b - a) * f : have(a) && f < .5 ? a : have(b) && f >= .5 ? b : NaN; }
// How deep a hole goes, from the columns of a table, in metres; NaN when it does not say
export function depthOf(data) {
  for (const [k, v] of Object.entries(data || {})) if (/^(total |hole |borehole |drill(ed)? |final |end |max\.? |maximum )?depth\b/i.test(k.trim()) && !/water|cover|to\b|level|screen/i.test(k) || /^(td|eoh)\b/i.test(k.trim())) { const n = parseFloat(String(v).replace(/,/g, '')); if (n > 0 && n < 5000) return /\b(ft|feet|foot)\b/i.test(k) || /\d\s*(ft|feet|')/i.test(String(v)) ? n * .3048 : n; }
  return NaN;
}
// Where everything goes on a picture of w × h points. holes: [{ d, z, depth }]
export function plot(s, [w, h], holes = []) {
  const all = [...s.z, ...(s.old || [])].filter(have); if (all.length < 2) return null; for (const o of holes) if (have(o.depth) && have(o.z)) all.push(o.z - o.depth);
  const low = all.reduce((a, b) => Math.min(a, b)), top = all.reduce((a, b) => Math.max(a, b)), rise = Math.max(1, top - low), step = nice(rise * 1.3, 6), lo = Math.floor((low - rise * .06) / step) * step, hi = Math.ceil((top + rise * .08) / step) * step, wide = w - 2 * SIDE, high = h - TOP - AXIS - FOOT - (s.plan ? STRIP + 14 : 0);
  const fits = (S, v) => s.len / (S * PT) <= wide + .01 && (hi - lo) * v / (S * PT) <= high + .01, scales = SCALES.filter(S => fits(S, 1)), least = scales[0] || Math.ceil(Math.max(s.len / wide, (hi - lo) / high) / PT / 1000) * 1000; let S = s.S && fits(s.S, 1) ? s.S : least; const tall = VEX.filter(v => fits(S, v)), vex = tall.includes(s.vex) ? s.vex : s.vex ? tall.at(-1) || 1 : tall.find(v => (hi - lo) * v / (S * PT) >= Math.min(90, high * .4)) || tall.at(-1) || 1;
  const m = S * PT, pw = s.len / m, ph = (hi - lo) * vex / m, more = s.plan ? Math.max(0, Math.min(100, (high - ph) * .6)) : 0, x = (w - pw) / 2, y = TOP + (s.plan ? STRIP + 14 + more : 0) + (high - ph - more) / 2;      // more: free room makes the map higher
  return { S, vex, m, x, y, w: pw, h: ph, lo, hi, step, scales: scales.length ? scales.slice(0, 9) : [S], tall, strip: s.plan ? { x, y: y - STRIP - more - 14, w: pw, h: STRIP + more } : null, X: d => x + d / m, Y: z => y + (hi - z) * vex / m, shot: { X: { a: s.a, b: s.b, len: s.len, x: [x / w, (x + pw) / w], y: [y / h, (y + ph) / h], z: [hi, lo] } } };
}
// The drawing. It returns the boxes that names of stations should stay clear of, as [x, y, w, h]. crossings: [{ d, name, color }]; strip: draws the map of the strip at x, y, w, h, or nothing while it is made
export function drawSection(D, s, P, [w, h], { holes = [], crossings = [], strip = null, years = null } = {}) {
  const { X, Y, lo, hi, step } = P, n = s.z.length, at = i => i / (n - 1) * s.len, run = (z, ok) => { const out = []; let l = null; z.forEach((v, i) => { if (have(v) && ok(i)) { if (!l) out.push(l = []); l.push([X(at(i)), Y(v)]); } else l = null; }); return out.filter(l => l.length > 1); }, end = P.x + P.w, foot = P.y + P.h, deg = (Math.atan2(s.b[0] - s.a[0], s.b[1] - s.a[1]) * 180 / Math.PI + 360) % 360, wind = a => ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(a / 45) % 8];
  const busy = [], meets = b => busy.some(t => b[0] < t[0] + t[2] && b[0] + b[2] > t[0] && b[1] < t[1] + t[3] && b[1] + b[3] > t[1]);
  D.rect(0, 0, w, h, { fill: '#ffffff' }); const deci = step < 1 ? 1 : 0;
  for (const l of run(s.z, () => true)) D.poly([[...l, [l.at(-1)[0], foot], [l[0][0], foot]]], { fill: '#efe9dc', close: true });
  for (let k = 0, z = lo; z <= hi + 1e-6; z = lo + ++k * step) { D.poly([[[P.x, Y(z)], [end, Y(z)]]], { stroke: '#c9cfd2', lw: .35 }); for (const [x, align] of [[P.x - 5, 'right'], [end + 5, 'left']]) D.text(x, Y(z) + 2.4, z.toFixed(deci), { size: 7, align, color: INK }); }
  const by = nice(s.len, Math.max(3, P.w / 75)); for (let d = 0; d <= s.len + 1e-6; d += by) { D.poly([[[X(d), foot], [X(d), foot + 3]]], { stroke: INK, lw: .6 }); D.text(X(d), foot + 11, String(+d.toFixed(1)), { size: 7, align: 'center', color: INK }); }
  D.text((P.x + end) / 2, foot + 21, 'Distance along the section, m', { size: 7, align: 'center', color: SOFT }); D.text(P.x - 30, (P.y + foot) / 2, 'Elevation, m', { size: 7, align: 'center', rot: 90, color: SOFT }); D.rect(P.x, P.y, P.w, P.h, { stroke: INK, lw: .7 });
  if (s.old) D.poly(run(s.old, () => true), { stroke: '#3a7bd5', lw: 1 });
  D.poly(run(s.z, i => !s.pub?.[i]), { stroke: '#3b2f1e', lw: 1.7 }); if (s.pub) D.poly(run(s.z, i => s.pub[i] || s.pub[i - 1] || s.pub[i + 1]), { stroke: '#c98a12', lw: 1.7 });
  crossings.slice(0, 14).forEach((c, i) => { const z = heightOn(s, c.d); if (!have(z)) return; const x = X(c.d), y = Y(z), wide = textW(c.name, 6.5, true), mx = Math.max(P.x + wide / 2, Math.min(end - wide / 2, x)); let up = Math.max(P.y + 9, y - 20); for (let k = 0; k < 5 && meets([mx - wide / 2, up - 7, wide, 9]) && up > P.y + 17; k++) up -= 9; busy.push([mx - wide / 2 - 2, up - 7, wide + 4, y - up + 4]); D.poly([[[x, y], [x, up + 2]]], { stroke: c.color, lw: 1 }); D.circle(x, y, 1.9, { fill: c.color, stroke: '#ffffff', lw: .5 }); D.text(mx, up, c.name, { size: 6.5, bold: true, align: 'center', color: INK, halo: '#ffffff' }); });
  for (const o of holes) { const x = X(o.d), y = Y(o.z), b = have(o.depth) ? Y(o.z - o.depth) : y; busy.push([x - 4, y - 7, 8, b - y + 10]); if (b === y) continue; D.poly([[[x, y], [x, b]]], { stroke: '#ffffff', lw: 3.4 }); D.poly([[[x, y], [x, b]], [[x - 3.5, b], [x + 3.5, b]]], { stroke: INK, lw: 1.3 }); }
  for (const o of holes) {                                                     // how deep and how far beside the line: below the hole, or next to it where that is taken
    const deep = have(o.depth), x = X(o.d), b = deep ? Y(o.z - o.depth) : Y(o.z) + 7, side = Math.abs(o.o) < .5 ? 'on the line' : `${Math.round(Math.abs(o.o))} m ${o.o > 0 ? 'right' : 'left'}`, rows = deep ? [`${+o.depth.toFixed(1)} m deep`, side] : [side], wide = Math.max(...rows.map(t => textW(t, 6))) + 2, tall = rows.length * 6.6;
    const spots = [[x - wide / 2, b + 2.5]]; for (const dy of [-tall / 2 - 3, tall * .7, -tall * 1.7, tall * 1.8]) spots.push([x + 6, b + dy], [x - 6 - wide, b + dy]); const at = spots.find(([l, t]) => l > P.x && l + wide < end && t + tall < foot && !meets([l, t, wide, tall])) || spots[0]; busy.push([...at, wide, tall]); rows.forEach((t, i) => D.text(at[0] + wide / 2, at[1] + 5.2 + i * 6.6, t, { size: 6, align: 'center', color: i || !deep ? SOFT : INK, halo: '#ffffff' }));
  }
  for (const l of run(s.z, () => true)) for (let i = 1, from = 0; i < l.length; i++) if (l[i][0] - l[from][0] > 7 || i === l.length - 1) { const y = l.slice(from, i + 1).map(p => p[1]), t = Math.min(...y); busy.push([l[from][0], t - 1.5, l[i][0] - l[from][0], Math.max(...y) - t + 3]); from = i; }
  if (P.strip) {
    const t = P.strip, mid = t.y + t.h / 2, half = t.h / 2 * P.m; D.rect(t.x, t.y, t.w, t.h, { fill: '#dfe4e2' }); strip?.(t.x, t.y, t.w, t.h); for (const [c, l] of [['#ffffff', 2.6], [INK, 1.1]]) D.poly([[[t.x, mid], [t.x + t.w, mid]]], { stroke: c, lw: l });
    for (const c of crossings) D.circle(X(c.d), mid, 1.9, { fill: c.color, stroke: '#ffffff', lw: .5 }); for (const o of holes) if (Math.abs(o.o) < half - 3.4 * P.m) { const x = X(o.d), y = mid + o.o / P.m; D.circle(x, y, 3.2, { fill: '#1f6fb8', stroke: '#ffffff', lw: .9 }); }
    D.rect(t.x, t.y, t.w, t.h, { stroke: INK, lw: .6 }); const a = Math.PI / 2 - deg * Math.PI / 180, nx = t.x + t.w - 13, ny = t.y + 13, q = (r, e) => [nx + r * Math.sin(a + e), ny - r * Math.cos(a + e)]; D.circle(nx, ny, 10, { fill: '#ffffff', stroke: '#c5cccf', lw: .4 }); D.poly([[q(5, 0), q(5, 2.6), q(1.5, Math.PI), q(5, -2.6)]], { fill: INK, stroke: INK, lw: .3, close: true }); const [tx, ty] = q(7.6, 0); D.text(tx, ty + 1.8, 'N', { size: 5, bold: true, align: 'center', color: INK });
  }
  const ey = P.strip ? P.strip.y + P.strip.h / 2 : P.y + 2; for (const [x, t] of [[P.x - 17, s.letter], [end + 17, s.letter + "'"]]) { D.circle(x, ey, 8.5, { fill: '#ffffff', stroke: INK, lw: 1 }); D.text(x, ey + 3.4, t, { size: 9.5, bold: true, align: 'center', color: INK }); }
  for (const [x, a] of [[P.x - 17, deg + 180], [end + 17, deg]]) D.text(x, ey + 17, wind(a % 360), { size: 6.5, align: 'center', color: SOFT });
  // what the lines are, at the bottom right
  const key = [[s.pub && s.pub.every(Boolean) ? '#c98a12' : '#3b2f1e', s.pub && s.pub.every(Boolean) ? 'Ground, public data' : years ? `Ground, ${years[0]}` : 'Ground, LiDAR'], ...(s.pub?.some(Boolean) && !s.pub.every(Boolean) ? [['#c98a12', 'Ground, public data']] : []), ...(s.old ? [['#3a7bd5', years ? `Ground, ${years[1]}` : 'Older ground']] : [])]; let x = w - 10; for (const [c, t] of key.reverse()) { x -= textW(t, 7); D.text(x, h - 9, t, { size: 7, color: INK }); D.poly([[[x - 19, h - 11.5], [x - 5, h - 11.5]]], { stroke: c, lw: 1.7 }); x -= 32; }
  return busy;
}
// Where lines cross the section. paths: [{ name, color, pts: [[E, N], …] }]
export function crossingsOf(s, paths) {
  const out = []; for (const l of paths) for (let i = 1; i < l.pts.length; i++) { const [d0, o0] = along(s, ...l.pts[i - 1]), [d1, o1] = along(s, ...l.pts[i]); if (o0 > 0 === o1 > 0) continue; const d = d0 + (d1 - d0) * o0 / (o0 - o1); if (d >= 0 && d <= s.len && !out.some(c => c.name === l.name && Math.abs(c.d - d) < 1)) out.push({ d, name: l.name, color: l.color }); }
  return out.sort((a, b) => a.d - b.d);
}
