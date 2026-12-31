// ======================================================================
//  Where a mark on a frozen 3D view sits on the ground, and where that ground is in another view (src/figure-geom.js).
//  Plain numbers, no page and no three.js in here: tests/figure-geom.test.mjs.
//  A shot is a frozen view: { P: projection, W: world matrix of the camera, V: its inverse (16 numbers each, by column),
//  o: [cx, cy, z0, vex] }. Scene x = E - cx, y = (z - z0) * vex, scene z = cy - N. Picture positions run from 0 to 1.
//  Also the paper sizes, and the check of figures that come out of a package.
//  A shot of the 2D map has F: [x0, y1, width, height] in metres instead, or to: a function from E, N to the picture.
//  A section can follow a path instead of a straight line: p: [[E, N, metres along it], …].
//  A shot of a section has X: { a, b: ends as [E, N], len, x: [left, right], y: [top, bottom] on the picture, z: [top, bottom] heights }.
// ======================================================================
const mul = (m, [x, y, z, w]) => [0, 1, 2, 3].map(i => m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12] * w);
const eye = s => [s.W[12], s.W[13], s.W[14]];
export const lookFrom = s => { const [cx, cy, z0, vex] = s.o, [x, y, z] = eye(s); return [x + cx, cy - z, y / vex + z0]; };
// The bearing the camera looks at, in degrees from grid north
export const bearing = s => (Math.atan2(-s.W[8], s.W[10]) * 180 / Math.PI + 360) % 360;

// How far along a path a place is, and how far beside it: right is positive. Before its start and past its end the path goes straight on.
export function pathAt(p, E, N) {
  let best = null, near = Infinity; for (let i = 1; i < p.length; i++) {
    const [x, y, d] = p[i - 1], ex = p[i][0] - x, ey = p[i][1] - y, l = Math.hypot(ex, ey); if (!l) continue; let t = ((E - x) * ex + (N - y) * ey) / l; if (i > 1) t = Math.max(0, t); if (i < p.length - 1) t = Math.min(l, t);
    const px = E - x - ex / l * t, py = N - y - ey / l * t, q = Math.hypot(px, py); if (q < near) { near = q; best = [d + t, Math.sign(px * ey - py * ex) * q]; }
  }
  return best || [NaN, NaN];
}
export function pathPoint(p, d) { let a = 1, b = p.length - 1; while (a < b) { const m = a + b >> 1; if (p[m][2] < d) a = m + 1; else b = m; } const [x, y, s] = p[a - 1], l = p[a][2] - s || 1, t = (d - s) / l; return [x + (p[a][0] - x) * t, y + (p[a][1] - y) * t]; }
// Ground point [E, N, z] to picture [x, y], or null when it is behind the camera
export function toPicture(s, [E, N, z]) {
  if (s.X) { const { a, b, len, x, y, z: h, p } = s.X, d = p ? pathAt(p, E, N)[0] : ((E - a[0]) * (b[0] - a[0]) + (N - a[1]) * (b[1] - a[1])) / len; return [x[0] + (x[1] - x[0]) * d / len, y[0] + (y[1] - y[0]) * (h[0] - z) / (h[0] - h[1])]; }
  if (s.to) return s.to(E, N); if (s.F) return [(E - s.F[0]) / s.F[2], (s.F[1] - N) / s.F[3]];
  const [cx, cy, z0, vex] = s.o, v = mul(s.P, mul(s.V, [E - cx, (z - z0) * vex, cy - N, 1])); return v[3] <= 1e-6 ? null : [(v[0] / v[3] + 1) / 2, (1 - v[1] / v[3]) / 2];
}
function ray(s, [x, y]) {                                                      // from the camera through a spot of the picture, in scene metres
  const p = s.P, a = [(2 * x - 1 + p[8]) / p[0], (1 - 2 * y + p[9]) / p[5], -1, 0], d = mul(s.W, a), l = Math.hypot(d[0], d[1], d[2]); return { o: eye(s), d: [d[0] / l, d[1] / l, d[2] / l] };
}
// Walks along a ray until it meets the ground. height(E, N) gives metres or NaN. Returns the distance, or null.
function march(s, o, d, height, most, cell) {
  const [cx, cy, z0, vex] = s.o, above = t => { const h = height(o[0] + d[0] * t + cx, cy - o[2] - d[2] * t); return h === h ? o[1] + d[1] * t > (h - z0) * vex : null; };
  let was = null, last = 0;
  for (let t = .2, n = 0; t < most && n < 9000; n++) {
    const a = above(t);
    if (a === false && was) { let lo = last, hi = t; for (let k = 0; k < 22; k++) { const m = (lo + hi) / 2; if (above(m) === false) hi = m; else lo = m; } return hi; }
    if (a !== null) was = a; last = t; t += cell * (1 + t / 300);
  }
  return null;
}
export function toGround(s, p, height, cell = 1) {
  if (s.X) { const { a, b, x, y, z, len, p: path } = s.X, t = (p[0] - x[0]) / (x[1] - x[0]), at = path && pathPoint(path, t * len); return [...(at || [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]), z[0] - (z[0] - z[1]) * (p[1] - y[0]) / (y[1] - y[0])]; }
  if (s.F) return [s.F[0] + p[0] * s.F[2], s.F[1] - p[1] * s.F[3], 0];
  const { o, d } = ray(s, p), t = march(s, o, d, height, 20000, Math.max(.25, cell)); if (t === null) return null;
  const [cx, cy, z0, vex] = s.o; return [o[0] + d[0] * t + cx, cy - o[2] - d[2] * t, (o[1] + d[1] * t) / vex + z0];
}
// Whether the ground hides a point. It counts as hidden only when the ground in between is well in front of it.
export function hidden(s, [E, N, z], height, cell = 1) {
  if (s.F || s.to || s.X) return false;
  const [cx, cy, z0, vex] = s.o, o = eye(s), to = [E - cx, (z + 1.2 - z0) * vex, cy - N], v = to.map((q, i) => q - o[i]), far = Math.hypot(...v); if (far < 2) return false;
  return march(s, o, v.map(q => q / far), height, far * .99 - 2, Math.max(1, cell, far / 500)) !== null;
}

// Ties marks to the ground: each spot gets its ground point, or keeps its distance on the picture from the mark's first one that has.
// Labels always keep their distance. A mark that is only on the sky stays where it is on the picture.
export function anchor(marks, s, height, cell) {
  return marks.map(m => {
    if (m.t === 'sta' || m.t === 'pho' || m.t === 'blur') return m;
    const box = m.t === 'table' || !s.F && !s.X && (m.t === 'box' || m.t === 'oval' || m.t === 'tri'), pts = box ? [[(m.pts[0][0] + m.pts[1][0]) / 2, (m.pts[0][1] + m.pts[1][1]) / 2]] : m.pts, own = m.t === 'call' ? 1 : pts.length;
    const at = pts.map((p, i) => i < own ? toGround(s, p, height, cell) : null), k = at.findIndex(Boolean); if (k < 0) return m;
    return { m, at, k, off: (box ? m.pts : pts).map(p => [p[0] - pts[k][0], p[1] - pts[k][1]]), box };
  });
}
// The marks in another view. away: marks whose ground is out of the picture or behind a ridge; they are kept, not drawn.
export function follow(ties, s, height, cell) {
  const marks = [], away = [];
  for (const a of ties) {
    if (!a.at) { marks.push(a); continue; }
    const g = a.at.map(p => p && toPicture(s, p)), first = g[a.k], bad = !first || a.at.some((p, i) => p && !g[i]);
    if (bad || !a.at.some((p, i) => p && g[i][0] > 0 && g[i][0] < 1 && g[i][1] > 0 && g[i][1] < 1 && !hidden(s, p, height, cell))) { away.push(a); continue; }
    marks.push({ ...a.m, pts: a.off.map((o, i) => !a.box && g[i] || [first[0] + o[0], first[1] + o[1]]) });
  }
  return { marks, away };
}

// Places for station names that stay clear of each other and of the symbols. l: [{ x, y, w }] in pixels, h: height of a name
export function spread(l, W, H, r, h, taken = []) {
  const took = [...taken, ...l.map(s => [s.x - r, s.y - r, 2 * r, 2 * r])], over = b => took.some(t => b[0] < t[0] + t[2] && b[0] + b[2] > t[0] && b[1] < t[1] + t[3] && b[1] + b[3] > t[1]);
  return l.map(s => {
    let best = null;
    for (const d of [2, 3.2, 5, 7.5, 11, 15]) { for (const a of [-.4, .4, Math.PI + .4, Math.PI - .4, -1.2, 1.2, -1.9, 1.9]) { const x = s.x + Math.cos(a) * d * r, y = s.y + Math.sin(a) * d * r - h / 2, b = [Math.cos(a) > 0 ? x : x - s.w, y, s.w, h]; if (b[0] > 3 && b[1] > 3 && b[0] + b[2] < W - 3 && b[1] + b[3] < H - 3 && !over(b)) { best = b; break; } } if (best) break; }
    best ||= [Math.max(3, Math.min(W - s.w - 3, s.x + r * 1.6)), Math.max(3, Math.min(H - h - 3, s.y - h / 2)), s.w, h]; took.push(best); return [best[0] + s.w / 2, best[1] + h / 2];
  });
}

// ---- the paper of a figure, in points: the frame for the picture above a title block ----
export const PAPERS = { 'letter-l': ['Letter, wide', 792, 612, 'letter'], 'letter-p': ['Letter, tall', 612, 792, 'letter'], 'tabloid-l': ['11 × 17, wide', 1224, 792, '11 × 17'], 'tabloid-p': ['11 × 17, tall', 792, 1224, '11 × 17'] };
// The room for the picture on the slides of the person's template, or nothing. It is only a size to freeze in: on a PDF page such a figure keeps its scale
export const setSlide = frame => { if (frame) PAPERS.slide = ['PowerPoint', ...frame, 'slide']; else delete PAPERS.slide; };
export const MARGINS = [18, 24, 36, 54, 72], BLOCK = 88, SMALLEST = [230, 150];
export function sheetOf({ paper, m } = {}) { const [label, W, H, name] = PAPERS[paper] || PAPERS['letter-l'], M = paper === 'slide' && PAPERS.slide ? 0 : m >= 9 && m <= 90 ? m : 24; return { W, H, M, label, name, F: { x: M, y: M, w: W - 2 * M, h: H - 2 * M - (M ? BLOCK : 0) } }; }
// The size of the picture on it. Without a size of its own the picture fills the frame.
export function pictureOf(page = {}) { const { F } = sheetOf(page), fit = (v, i, most) => v > 0 ? Math.max(SMALLEST[i], Math.min(most, v)) : most; return [fit(page.w, 0, F.w), fit(page.h, 1, F.h)]; }

// ---- a figure out of a package: only what a figure can hold, or null ----
export function tidy(f) {
  const num = v => typeof v === 'number' && Number.isFinite(v), nums = (l, n) => Array.isArray(l) && l.length === n && l.every(num), str = (v, n = 200) => typeof v === 'string' ? v.slice(0, n) : '', obj = v => v && typeof v === 'object' && !Array.isArray(v);
  if (!obj(f) || !Array.isArray(f.marks) || !obj(f.at)) return null; const a = f.at, photo = f.kind === 'photo', grid4 = f.kind === 'grid4', s = f.shot, at = { lat: a.lat, lon: a.lon }; let shot = null, sec = null, slots = null;
  if (grid4) {
    if (!Array.isArray(f.slots) || !f.slots.length || f.slots.length > 4) return null;
    slots = f.slots.filter(obj).map(sl => ({ id: str(sl.id, 60), picId: str(sl.picId, 120), name: str(sl.name, 160), label: str(sl.label, 40), key: str(sl.key, 400), marks: Array.isArray(sl.marks) ? sl.marks : [], lat: num(sl.lat) ? sl.lat : null, lon: num(sl.lon) ? sl.lon : null, dir: num(sl.dir) ? sl.dir : null }));
    if (!slots.length) return null;
    at.lat = at.lon = null;
  } else if (photo) { if (num(a.lat) !== num(a.lon)) return null; if (!num(a.lat)) at.lat = at.lon = null; at.dir = num(a.dir) ? a.dir : null; }
  else if (!num(a.lat) || !num(a.lon) || !num(a.epsg) || !obj(s)) return null;
  else if (f.kind === 'sec') {
    const X = s.X, c = f.sec, pair = v => nums(v, 2), row = (l, n) => Array.isArray(l) && l.length === n && l.every(v => v === null || num(v)); if (!obj(X) || !pair(X.a) || !pair(X.b) || !(X.len > 0) || ![X.x, X.y, X.z].every(pair) || !obj(c) || !pair(c.a) || !pair(c.b) || !(c.len > 0) || !Array.isArray(c.z) || c.z.length < 2 || c.z.length > 5000 || !row(c.z, c.z.length) || c.old && !row(c.old, c.z.length) || c.pub && !row(c.pub, c.z.length) || !(a.S > 0)) return null;
    const path = c.p == null ? null : Array.isArray(c.p) && c.p.length > 1 && c.p.length <= 5000 && c.p.every((v, i) => nums(v, 3) && (!i || v[2] > c.p[i - 1][2])) ? c.p : 0, u = obj(c.pipe) ? c.pipe : null, k = obj(c.cover) ? c.cover : null; if (path === 0 || u?.z && !row(u.z, c.z.length) || k && !(Array.isArray(k.pts) && k.pts.length <= 20000 && k.pts.every(v => obj(v) && num(v.d) && num(v.doc) && (v.gs == null || num(v.gs))))) return null;
    shot = { X: { a: X.a, b: X.b, len: X.len, x: X.x, y: X.y, z: X.z, ...(path && { p: path }) } }; Object.assign(at, { sec: true, epsg: a.epsg, S: a.S, vex: num(a.vex) ? a.vex : 1, land: str(a.land), credits: (Array.isArray(a.credits) ? a.credits : []).filter(v => typeof v === 'string').slice(0, 12) }); const st = c.strip;
    sec = { a: c.a, b: c.b, len: c.len, epsg: a.epsg, z: c.z, old: c.old || null, pub: c.pub || null, S: c.S > 0 ? c.S : null, vex: c.vex > 0 ? c.vex : null, reach: c.reach > 0 ? +c.reach : 25, plan: c.plan !== false, ...(path && { p: path }), ...(u && { pipe: { z: u.z || null, ref: u.ref === 'top' ? 'top' : 'centre', dia: u.dia > 0 && u.dia < 5 ? u.dia : 0, name: str(u.name, 120) } }), ...(k && { cover: { base: ['lidar', 'survey', 'pipe'].includes(k.base) ? k.base : 'lidar', name: str(k.name, 120), pts: k.pts.map(v => ({ d: v.d, o: num(v.o) ? v.o : 0, doc: v.doc, gs: num(v.gs) ? v.gs : null })) } }), low: c.low > 0 ? c.low : 0, letter: /^[A-Z]$/.test(c.letter) ? c.letter : 'A', years: Array.isArray(c.years) && c.years.length === 2 ? c.years.map(v => str(String(v), 12)) : null, land: str(c.land), strip: obj(st) && typeof st.url === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(st.url) && st.url.length < 4e6 ? { key: str(st.key, 300), url: st.url } : null };
  }
  else if (a.flat) { if (!nums(s.F, 4) || !num(s.epsg) || !(a.S > 0) || !(s.F[2] > 0) || !(s.F[3] > 0)) return null; shot = { F: s.F, epsg: s.epsg, S: a.S, lat: a.lat, lon: a.lon }; Object.assign(at, { flat: true, epsg: a.epsg, S: a.S, back: str(a.back), outsideBg: a.outsideBg === true, land: str(a.land), legend: (Array.isArray(a.legend) ? a.legend : []).filter(r => Array.isArray(r) && r.length === 3 && r.every(x => typeof x === 'string')).slice(0, 12), credits: (Array.isArray(a.credits) ? a.credits : []).filter(c => typeof c === 'string').slice(0, 12) }); }
  else { if (![s.P, s.W, s.V].every(m => nums(m, 16)) || !nums(s.o, 4) || ![a.E, a.N, a.z, a.dir].every(num)) return null; shot = { P: s.P, W: s.W, V: s.V, o: s.o }; Object.assign(at, { E: a.E, N: a.N, z: a.z, dir: a.dir, up: num(a.up) ? a.up : null, vex: num(a.vex) ? a.vex : 1, epsg: a.epsg, target: nums(a.target, 3) ? a.target : null, land: str(a.land), colour: str(a.colour), img: !!a.img }); }
  const pg = obj(f.page) ? f.page : {}, names = {}; for (const [k, v] of Object.entries(obj(f.names) ? f.names : {}).slice(0, 500)) if (obj(v) && nums(v.off, 2)) names[k] = { text: str(v.text, 80), off: v.off, look: obj(v.look) ? v.look : {} };
  return { ...(sec && { kind: 'sec', sec }), ...(photo && { kind: 'photo', key: str(f.key, 400), facts: (Array.isArray(f.facts) ? f.facts : []).filter(r => Array.isArray(r) && r.length === 2 && r.every(x => typeof x === 'string')).slice(0, 12) }), ...(grid4 && { kind: 'grid4', slots }), title: str(f.title, 160), no: str(f.no, 8), marks: f.marks, shot, at, t: num(f.t) ? f.t : 0, gone: (Array.isArray(f.gone) ? f.gone : []).filter(x => typeof x === 'string'), names, away: [],
    page: { paper: PAPERS[pg.paper] ? pg.paper : 'letter-l', m: MARGINS.includes(pg.m) ? pg.m : 24, w: pg.w > 0 ? +pg.w : null, h: pg.h > 0 ? +pg.h : null }, pic: nums(f.pic, 2) && f.pic.every(v => v > 0) ? f.pic : [744, 476] };
}
