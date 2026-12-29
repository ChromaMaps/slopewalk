// ======================================================================
//  Marks on a picture (src/marks.js): what they are, how they are drawn, and which one is under the pointer. No page and no
//  app in here: tests/marks.test.mjs. Marks are kept as data beside the picture; the picture itself never changes.
//  A mark: { t: kind, c: colour, pts: [[x, y], …], text, and its look (LOOK below) } with positions from 0 to 1.
//  w: thickness. d: 0 solid, 1 dashed, 2 dotted. f: how solid the fill is, 0 to 1; fc: its colour, '' for the colour of the line.
//  tip: end of an arrow. e: what sets a line off from the picture. b: label. s: size of the text, and of the cells of a blur. r: round corners.
//  call: tip, then the middle of the label. arrow: tail, tip. box, oval, blur: two opposite corners. line, area, pen: every corner.
//  z: a text made larger or smaller by its corners, times its size. Only a text has more than one line.
//  lk: locked, so it cannot be moved, changed or deleted by accident.
//  pho: where a photo was taken, a badge with its number, and an arrow to where it looks. id: which photo it is.
//  sta: a station with the borehole symbol: where it is, then the middle of its name. id: which station it is.
// ======================================================================
export const KINDS = { call: 2, arrow: 2, line: 2, pen: 2, hl: 2, area: 3, box: 2, oval: 2, tri: 2, table: 2, text: 1, blur: 2, sta: 2, pho: 2 };
export const LOOK = { w: 3, d: 0, f: .15, fc: '', tip: 'arrow', stip: 'none', e: 'shadow', b: 'white', s: 1, fs: 0, r: true, op: 1 };
const TEXT = [18, 24, 34], HOLE = [13, 17, 23], CELL = [11, 17, 27];                                 // thousandths of the longer side, like w
export const TIPS = ['none', 'arrow', 'open', 'dot', 'odot', 'bar', 'sq', 'dia'];
const EDGES = ['none', 'shadow', 'white'], LABELS = ['white', 'boxed', 'dark', 'colour', 'plain'];
const CORNERS = new Set(['box', 'oval', 'tri', 'table', 'blur']), OPEN = new Set(['line', 'area', 'pen', 'hl']);   // OPEN: any number of points
export const NAMED = new Set(['call', 'text', 'sta']);                          // marks with a label
const MOST = 500, MOST_POINTS = 3000, isColour = c => /^#[0-9a-f]{6}$/i.test(c);
const num = v => typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.max(-1, Math.min(2, v)) * 1e5) / 1e5 : NaN;

const SHAPES = new Set(['area', 'box', 'oval', 'tri']);
// The look of a mark, with what is missing or odd filled in
export function look(m) {
  const one = (v, list, or) => list.includes(v) ? v : or, within = (v, a, b, or) => typeof v === 'number' && v >= a && v <= b ? Math.round(v * 100) / 100 : or;
  const minW = !m.t || SHAPES.has(m.t) ? 0 : 1;
  const defTip = m.t === 'line' ? 'none' : LOOK.tip;
  const fs = typeof m.fs === 'number' && m.fs >= 8 && m.fs <= 96 ? Math.round(m.fs) : 0;
  return { w: within(m.w, minW, 12, LOOK.w), d: one(m.d, [0, 1, 2], 0), f: within(m.f, 0, 1, LOOK.f), fc: isColour(m.fc) ? m.fc : '', tip: one(m.tip, TIPS, defTip), stip: one(m.stip, TIPS, 'none'), e: one(m.e, EDGES, LOOK.e), b: one(m.b, LABELS, LOOK.b), s: one(m.s, [0, 1, 2], 1), fs, r: m.r !== false, op: within(m.op, .05, 1, m.t === 'hl' ? .38 : 1) };
}
export const Z = [.4, 8];
// What was typed, as it is kept: a text can have six lines, a name has one
export const tidy = (t, v) => (t === 'text' ? String(v ?? '').split('\n').map(l => l.replace(/\s+/g, ' ').trim()).join('\n').trim().split('\n').slice(0, 6).join('\n').slice(0, 240) : String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)).trim();
// Marks from a file or from storage: only what is understood comes through
export function clean(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list.slice(0, MOST) : []) {
    if (!m || !Object.hasOwn(KINDS, m.t) || !Array.isArray(m.pts)) continue;
    const pts = m.pts.slice(0, MOST_POINTS).map(p => Array.isArray(p) ? [num(p[0]), num(p[1])] : [NaN]);
    if (pts.length < KINDS[m.t] || pts.some(p => p.length < 2 || p.some(Number.isNaN))) continue;
    const text = tidy(m.t, m.text);
    if (NAMED.has(m.t) && !text) continue;
    const rows = m.t === 'table' && Array.isArray(m.rows) && m.rows.length ? m.rows.slice(0, 12).map(r => Array.isArray(r) ? r.slice(0, 8).map(v => String(v ?? '').slice(0, 60)) : ['']) : null;
    out.push({ t: m.t, c: isColour(m.c) ? m.c : '#ffc53d', ...look(m), ...(m.t === 'text' && typeof m.z === 'number' && m.z >= Z[0] && m.z <= Z[1] && m.z !== 1 && { z: Math.round(m.z * 1000) / 1000 }), ...(m.lk === true && { lk: true }), ...(text && { text }), ...(rows && { rows }), ...((m.t === 'sta' || m.t === 'pho') && m.id && { id: String(m.id).slice(0, 160) }), pts: OPEN.has(m.t) ? pts : pts.slice(0, KINDS[m.t]) });
  }
  return out;
}

export const pale = h => { const n = parseInt(h.slice(1), 16); return (.3 * (n >> 16) + .59 * (n >> 8 & 255) + .11 * (n & 255)) / 255 > .6; };
const labels = new WeakMap();                                                  // where the label of a mark was drawn last, in pixels
export const labelBox = m => labels.get(m);
const ends = ([a, b]) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
// A soft shadow. Canvas shadows ignore the scale of the drawing, so it is taken into account here.
function shade(g, u, k = 1) { const z = Math.abs(g.getTransform?.()?.a || 1); g.shadowColor = 'rgba(8,14,18,.5)'; g.shadowBlur = 5 * u * k * z; g.shadowOffsetY = 1.2 * u * k * z; }
function flat(g) { g.shadowColor = 'rgba(0,0,0,0)'; g.shadowBlur = g.shadowOffsetY = 0; }

// Draws marks on a picture of W × H pixels whose top left is at 0, 0. pic: the picture, for blur.
// Marks have one size on paper: a figure of another size than a letter page sets k while its marks are drawn
export const unit = { k: 1 };
export function draw(g, list, W, H, pic) {
  const u = Math.max(W, H) / 1000 * unit.k;
  for (const m of list) if (m.t === 'blur') blur(g, m, W, H, u, pic);           // below all other marks
  for (const m of list) {
    if (m.t === 'blur') continue;
    const X = m.pts.map(p => [p[0] * W, p[1] * H]), w = m.w * u, p = NAMED.has(m.t) ? place(g, m, X.at(-1), W, H, u) : null;
    g.save(); g.lineCap = g.lineJoin = 'round';
    if (m.t === 'area' || m.t === 'box' || m.t === 'oval' || m.t === 'tri') { if (m.f > 0) { outline(g, m, X, u); g.save(); g.globalAlpha = m.f; g.fillStyle = m.fc || m.c; g.fill(); g.restore(); } }
    // Once wider or with a shadow, to set it off from the picture, and once as it is: so no part throws a shadow on another part
    if (m.t === 'pho') { photo(g, m, X, u); g.restore(); continue; }
    if (m.t === 'sta') { station(g, m, X[0], p, u); write(g, m, p, u); g.restore(); continue; }
    if (m.t === 'table') { drawTable(g, m, X, u); g.restore(); continue; }
    if (m.t === 'hl') { g.save(); g.globalAlpha = m.op ?? .38; strokes(g, m, X, p, Math.max(w * 2.2, 8 * u), u, m.c, 0); g.restore(); g.restore(); continue; }
    if (m.t !== 'text' && m.w > 0) { const a0 = g.globalAlpha; if (m.op < 1) g.globalAlpha = m.op; if (m.e === 'shadow') { shade(g, u); strokes(g, m, X, p, w, u, m.c, 0); flat(g); } else if (m.e === 'white') strokes(g, m, X, p, w, u, pale(m.c) ? '#1b2126' : '#ffffff', 1.3 * u); strokes(g, m, X, p, w, u, m.c, 0); g.globalAlpha = a0; }
    if (p) write(g, m, p, u);
    g.restore();
  }
}
// Crisp table mark: header row + editable cells
function drawTable(g, m, X, u) {
  const [a, b, c, d] = ends(X), W = c - a, H = d - b; if (W < 8 || H < 8) return;
  const rows = m.rows?.length ? m.rows : [['Header 1', 'Header 2', 'Header 3'], ['', '', ''], ['', '', '']];
  const rn = rows.length, cn = Math.max(1, ...rows.map(r => r.length)), cw = W / cn, rh = H / rn;
  g.save();
  g.fillStyle = '#ffffff'; g.fillRect(a, b, W, H);
  g.fillStyle = m.c || '#17786f'; g.globalAlpha = .18; g.fillRect(a, b, W, rh); g.globalAlpha = 1;
  g.strokeStyle = '#14191d'; g.lineWidth = Math.max(.8, 1.1 * u);
  g.strokeRect(a, b, W, H);
  g.beginPath();
  for (let r = 1; r < rn; r++) { g.moveTo(a, b + r * rh); g.lineTo(c, b + r * rh); }
  for (let k = 1; k < cn; k++) { g.moveTo(a + k * cw, b); g.lineTo(a + k * cw, d); }
  g.stroke();
  const fsz = Math.max(6, Math.min(rh * .55, (m.fs >= 8 ? m.fs * 1.1 : TEXT[m.s ?? 1] * .72) * u));
  g.fillStyle = '#14191d'; g.textAlign = 'left'; g.textBaseline = 'middle';
  for (let r = 0; r < rn; r++) {
    g.font = `${r === 0 ? 700 : 400} ${fsz}px "Segoe UI", system-ui, Roboto, Helvetica, Arial, sans-serif`;
    for (let k = 0; k < cn; k++) {
      const txt = String(rows[r]?.[k] ?? ''); if (!txt) continue;
      g.save(); g.beginPath(); g.rect(a + k * cw + 2 * u, b + r * rh, cw - 4 * u, rh); g.clip();
      g.fillText(txt, a + k * cw + 4 * u, b + (r + .52) * rh);
      g.restore();
    }
  }
  g.restore();
}
// The classic borehole symbol: a circle in quarters. Its centre is the station; a thin line leads to a name that was moved away.
export const stationSize = (s, u) => HOLE[s] * u * .58;
function station(g, m, [x, y], p, u) {
  const r = stationSize(m.s, u), [a, b, c, d] = labels.get(m), ex = Math.max(a, Math.min(a + c, x)), ey = Math.max(b, Math.min(b + d, y));
  if (Math.hypot(ex - x, ey - y) > r * 1.25) for (const [q, w] of [['rgba(255,255,255,.85)', 2.6], ['#14191d', .9]]) { g.beginPath(); g.moveTo(x, y); g.lineTo(ex, ey); g.strokeStyle = q; g.lineWidth = w * u; g.stroke(); }
  g.beginPath(); g.arc(x, y, r + u, 0, 7); g.fillStyle = 'rgba(255,255,255,.9)'; g.fill(); g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = '#ffffff'; g.fill();
  g.fillStyle = m.c; for (const q of [-Math.PI / 2, Math.PI / 2]) { g.beginPath(); g.moveTo(x, y); g.arc(x, y, r, q, q + Math.PI / 2); g.closePath(); g.fill(); }
  g.strokeStyle = '#14191d'; g.lineWidth = r * .15; g.beginPath(); g.arc(x, y, r, 0, 7); g.moveTo(x - r, y); g.lineTo(x + r, y); g.moveTo(x, y - r); g.lineTo(x, y + r); g.stroke();
}
// The badge of a photo and its arrow. Both ends at one spot: the photo does not say where it looks.
export const photoSize = (s, u) => HOLE[s] * u * .72;
function photo(g, m, [[x, y], [a, b]], u) {
  const r = photoSize(m.s, u), long = Math.hypot(a - x, b - y), at = Math.atan2(b - y, a - x), L = 9 * u * (.8 + m.s * .2);
  if (long > r) for (const [c, w] of [['#ffffff', 2.2 * u], [m.c, 0]]) { g.strokeStyle = g.fillStyle = c; g.lineWidth = 2.4 * u + w; g.beginPath(); g.moveTo(x, y); g.lineTo(a - L * .7 * Math.cos(at), b - L * .7 * Math.sin(at)); g.stroke(); g.lineWidth = u + w; g.beginPath(); g.moveTo(a, b); for (const e of [.42, -.42]) g.lineTo(a - L * Math.cos(at + e), b - L * Math.sin(at + e)); g.closePath(); g.fill(); g.stroke(); }
  g.beginPath(); g.arc(x, y, r + 1.1 * u, 0, 7); g.fillStyle = '#ffffff'; g.fill(); g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = m.c; g.fill();
  const t = m.text || '', size = HOLE[m.s] * u * (t.length > 2 ? .72 : .95); g.font = `700 ${size}px "Segoe UI", system-ui, Roboto, Helvetica, Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = pale(m.c) ? '#14191d' : '#ffffff'; g.fillText(t, x, y + size * .05);
}
// Size of a name on a picture whose longer side is 1000 u: { w, h }
export function nameSize(g, m, u) { const b = place(g, m, [0, 0], 1e9, 1e9, u), l = labels.get(m); return { w: l[2], h: l[3], b }; }
function outline(g, m, X, u) {
  g.beginPath();
  if (m.t === 'box') { const [a, b, c, d] = ends(X); if (m.r && g.roundRect) g.roundRect(a, b, c - a, d - b, Math.min(9 * u, (c - a) / 2, (d - b) / 2)); else g.rect(a, b, c - a, d - b); }
  else if (m.t === 'oval') { const [a, b, c, d] = ends(X); g.ellipse((a + c) / 2, (b + d) / 2, (c - a) / 2, (d - b) / 2, 0, 0, Math.PI * 2); }
  else if (m.t === 'tri') { const [a, b, c, d] = ends(X); g.moveTo((a + c) / 2, b); g.lineTo(c, d); g.lineTo(a, d); g.closePath(); }
  else if (m.t === 'pen' || m.t === 'hl') { g.moveTo(...X[0]); for (let i = 1; i < X.length - 1; i++) g.quadraticCurveTo(...X[i], (X[i][0] + X[i + 1][0]) / 2, (X[i][1] + X[i + 1][1]) / 2); g.lineTo(...X.at(-1)); }
  else { g.moveTo(...X[0]); for (const p of X.slice(1)) g.lineTo(...p); if (m.t === 'area') g.closePath(); }
}
// Draw one line end-cap at point b arriving from direction `at`
function drawCap(g, cap, b, at, w, u, more, L) {
  if (!cap || cap === 'none') return;
  const spot = (r, e) => [b[0] - r * Math.cos(at + e), b[1] - r * Math.sin(at + e)];
  if (cap === 'arrow') {
    const soft = Math.min(1.6 * u, L * .1); g.lineWidth = 2 * (soft + more); g.beginPath(); g.moveTo(...spot(soft * 1.6, 0)); g.lineTo(...spot(L, .36)); g.lineTo(...spot(L * .74, 0)); g.lineTo(...spot(L, -.36)); g.closePath(); g.fill(); g.stroke();
  } else if (cap === 'open') {
    g.beginPath(); g.moveTo(...spot(L, .55)); g.lineTo(...spot(w * .5, 0)); g.lineTo(...spot(L, -.55)); g.stroke();
  } else if (cap === 'dot' || cap === 'odot') {
    const r = w * .9 + 3 * u + more; g.beginPath(); g.arc(...b, r, 0, Math.PI * 2);
    if (cap === 'dot') g.fill(); else { g.save(); g.fillStyle = '#ffffff'; g.fill(); g.restore(); g.stroke(); }
  } else if (cap === 'bar') {
    const r = L * .45; g.beginPath(); g.moveTo(b[0] - r * Math.sin(at), b[1] + r * Math.cos(at)); g.lineTo(b[0] + r * Math.sin(at), b[1] - r * Math.cos(at)); g.stroke();
  } else if (cap === 'sq' || cap === 'dia') {
    const r = w * .9 + 3.2 * u + more; g.save(); g.translate(b[0], b[1]); g.rotate(at + (cap === 'dia' ? Math.PI / 4 : 0)); g.beginPath(); g.rect(-r, -r, 2 * r, 2 * r); g.fill(); g.restore();
  }
}
// The lines of a mark in one colour. more: how much wider on each side
function strokes(g, m, X, p, w, u, colour, more) {
  g.strokeStyle = g.fillStyle = colour; g.lineWidth = w + 2 * more; const dash = () => g.setLineDash(m.d === 1 ? [w * 2.6 + 3 * u, w * 2 + 3 * u] : m.d === 2 ? [.01, w * 2.1 + 1 * u] : []);
  if (m.t === 'call') {
    const a = p ? [p.x, p.y] : X[0], b = X[0], long = Math.hypot(b[0] - a[0], b[1] - a[1]), at = Math.atan2(b[1] - a[1], b[0] - a[0]), L = Math.min(w * 2.6 + 8 * u, Math.max(1, long * .6));
    const cut = m.tip === 'arrow' ? L * .72 : m.tip === 'open' ? w * .5 : 0; dash(); g.beginPath(); g.moveTo(...a); g.lineTo(b[0] - cut * Math.cos(at), b[1] - cut * Math.sin(at)); g.stroke(); g.setLineDash([]);
    drawCap(g, m.tip, b, at, w, u, more, L); return;
  }
  if (m.t === 'arrow' || m.t === 'line') {
    const pts = X.map(q => [q[0], q[1]]), n = pts.length;
    const tip = m.tip || (m.t === 'arrow' ? 'arrow' : 'none'), stip = m.stip || 'none';
    const dEnd = Math.hypot(pts[n - 1][0] - pts[n - 2][0], pts[n - 1][1] - pts[n - 2][1]);
    const atEnd = Math.atan2(pts[n - 1][1] - pts[n - 2][1], pts[n - 1][0] - pts[n - 2][0]);
    const LEnd = Math.min(w * 2.6 + 8 * u, Math.max(1, dEnd * .6));
    const dSt = Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]);
    const atSt = Math.atan2(pts[0][1] - pts[1][1], pts[0][0] - pts[1][0]);
    const LSt = Math.min(w * 2.6 + 8 * u, Math.max(1, dSt * .6));
    const cutOf = (cap, L) => cap === 'arrow' ? L * .72 : cap === 'open' ? w * .5 : 0;
    const cEnd = cutOf(tip, LEnd), cSt = cutOf(stip, LSt);
    const drawPts = pts.map(q => [q[0], q[1]]);
    if (cSt > 0 && dSt > cSt) drawPts[0] = [pts[0][0] - cSt * Math.cos(atSt), pts[0][1] - cSt * Math.sin(atSt)];
    if (cEnd > 0 && dEnd > cEnd) drawPts[n - 1] = [pts[n - 1][0] - cEnd * Math.cos(atEnd), pts[n - 1][1] - cEnd * Math.sin(atEnd)];
    dash(); g.beginPath(); g.moveTo(...drawPts[0]); for (let i = 1; i < n; i++) g.lineTo(...drawPts[i]); g.stroke(); g.setLineDash([]);
    drawCap(g, stip, pts[0], atSt, w, u, more, LSt);
    drawCap(g, tip, pts[n - 1], atEnd, w, u, more, LEnd);
    return;
  }
  dash(); outline(g, m, X, u); g.stroke(); g.setLineDash([]);
}
// The label stays inside the picture, however close to its edge it was put
const FONT = '"Segoe UI", system-ui, Roboto, Helvetica, Arial, sans-serif', LINE = 1.22;
// Size of the letters of a name, its font and the height of a line, for typing on the picture itself
export function letters(m, W, H) { const size = (m.t === 'sta' ? HOLE[m.s] : m.fs >= 8 ? m.fs * 1.33 : TEXT[m.s]) * Math.max(W, H) / 1000 * unit.k * (m.t === 'text' && m.z || 1); return { size, font: `600 ${size}px ${FONT}`, line: size * LINE, ink: inkOf(m) }; }
const backOf = m => m.b === 'dark' ? '#1b2126' : m.b === 'colour' ? m.c : '#ffffff', inkOf = m => m.b === 'plain' ? m.c : pale(backOf(m)) ? '#14191d' : '#ffffff';
function place(g, m, [x, y], W, H, u) {
  const size = (m.t === 'sta' ? HOLE[m.s] : m.fs >= 8 ? m.fs * 1.33 : TEXT[m.s]) * u * (m.t === 'text' && m.z || 1); g.font = `600 ${size}px ${FONT}`;
  const t = (m.text || ' ').split('\n'), w = Math.max(...t.map(l => g.measureText(l).width)), pad = size * (m.b === 'boxed' ? .4 : .58), hw = w / 2 + pad, hh = size * (m.b === 'boxed' ? .74 : .84) + (t.length - 1) * size * LINE / 2, e = 4 * u;
  x = W < 2 * (hw + e) ? W / 2 : Math.max(hw + e, Math.min(W - hw - e, x)); y = H < 2 * (hh + e) ? H / 2 : Math.max(hh + e, Math.min(H - hh - e, y));
  labels.set(m, [x - hw, y - hh, 2 * hw, 2 * hh]); return { x, y, w, size, t, font: g.font };
}
function write(g, m, { x, y, size, t, font }, u) {
  const [a, b, c, d] = labels.get(m), rows = f => t.forEach((l, i) => f(l, x, y + size * .04 + (i - (t.length - 1) / 2) * size * LINE)); g.font = font; g.textBaseline = 'middle'; g.textAlign = 'center';
  if (m.b === 'plain') {
    if (m.e === 'white') { g.strokeStyle = pale(m.c) ? '#1b2126' : '#ffffff'; g.lineWidth = size * .2; rows((l, p, q) => g.strokeText(l, p, q)); }
    else if (m.e === 'shadow') { g.fillStyle = m.c; shade(g, u, .5); rows((l, p, q) => g.fillText(l, p, q)); }
  } else {
    if (m.e === 'shadow' && m.b !== 'boxed') shade(g, u); g.fillStyle = backOf(m); g.beginPath(); if (m.b === 'boxed' || !g.roundRect) g.rect(a, b, c, d); else g.roundRect(a, b, c, d, size * .36); g.fill(); flat(g);
    if (m.b === 'boxed') { g.strokeStyle = '#14191d'; g.lineWidth = Math.max(1, 1.2 * u); g.stroke(); }
  }
  flat(g); g.fillStyle = inkOf(m); rows((l, p, q) => g.fillText(l, p, q));
}
// Blur keeps one colour per cell, so the letters of a sign or a plate are gone from the saved picture, not only hidden
function blur(g, m, W, H, u, pic) {
  let [a, b, c, d] = ends(m.pts.map(p => [Math.max(0, Math.min(1, p[0])) * W, Math.max(0, Math.min(1, p[1])) * H])); const w = c - a, h = d - b; if (w < 1 || h < 1) return;
  const cell = CELL[m.s] * u, nx = Math.max(1, Math.round(w / cell)), ny = Math.max(1, Math.round(h / cell));
  if (!pic || typeof document === 'undefined') { g.fillStyle = '#8a9499'; g.fillRect(a, b, w, h); return; }
  const pw = pic.naturalWidth || pic.width, ph = pic.naturalHeight || pic.height; let sx = a / W * pw, sy = b / H * ph, sw = w / W * pw, sh = h / H * ph, from = pic, k = 8;
  for (; k; k = k >> 1) {                                                      // halved step by step, so that each cell is a real average
    const cv = document.createElement('canvas'); cv.width = nx * k; cv.height = ny * k; const x = cv.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(from, sx, sy, sw, sh, 0, 0, cv.width, cv.height); from = cv; sx = sy = 0; sw = cv.width; sh = cv.height;
  }
  g.save(); g.beginPath(); g.rect(a, b, w, h); g.clip(); g.imageSmoothingEnabled = false; g.drawImage(from, 0, 0, nx, ny, a, b, w, h); g.restore();
}

// ---- under the pointer; everything in pixels of the drawn picture ----
const toLine = (x, y, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], q = dx * dx + dy * dy, t = q ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / q)) : 0; return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy); };
const within = (x, y, P) => { let on = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if (P[i][1] > y !== P[j][1] > y && x < (P[j][0] - P[i][0]) * (y - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) on = !on; return on; };
export function hit(list, x, y, W, H, near = 8) {                             // the top mark there: labels and lines first, then the inside of a shape
  const u = Math.max(W, H) / 1000 * unit.k, all = list.map((m, i) => ({ m, i, X: m.pts.map(p => [p[0] * W, p[1] * H]), r: near + m.w * u / 2 })).sort((a, b) => (a.m.t === 'blur') - (b.m.t === 'blur') || b.i - a.i);
  const line = (X, r, closed) => X.some((p, i) => (i || closed) && toLine(x, y, X.at(i - 1), p) <= r);
  for (const { m, i, X, r } of all) {
    const b = labels.get(m); if (NAMED.has(m.t) && b && x >= b[0] - 3 && x <= b[0] + b[2] + 3 && y >= b[1] - 3 && y <= b[1] + b[3] + 3) return i;
    if (m.t === 'sta') { if (Math.hypot(x - X[0][0], y - X[0][1]) <= stationSize(m.s, u) + near / 2) return i; continue; }
    if (m.t === 'pho') { if (Math.hypot(x - X[0][0], y - X[0][1]) <= photoSize(m.s, u) + near / 2 || line(X, r)) return i; continue; }
    if (m.t === 'text' || m.t === 'blur') continue;
    if (m.t === 'box') { const [a, c, d, e] = ends(X); if (line([[a, c], [d, c], [d, e], [a, e]], r, true)) return i; }
    else if (m.t === 'tri') { const [a, c, d, e] = ends(X); if (line([[(a + d) / 2, c], [d, e], [a, e]], r, true)) return i; }
    else if (m.t === 'oval') { const [a, c, d, e] = ends(X); if (line(Array.from({ length: 40 }, (_, k) => [(a + d) / 2 + (d - a) / 2 * Math.cos(k * Math.PI / 20), (c + e) / 2 + (e - c) / 2 * Math.sin(k * Math.PI / 20)]), r, true)) return i; }
    else if (line(X, m.t === 'hl' ? r + 6 * u : r, m.t === 'area')) return i;
  }
  for (const { m, i, X } of all) if (CORNERS.has(m.t)) { const [a, b, c, d] = ends(X); if (m.t === 'oval' ? ((2 * x - a - c) / (c - a || 1)) ** 2 + ((2 * y - b - d) / (d - b || 1)) ** 2 <= 1 : m.t === 'tri' ? within(x, y, [[(a + c) / 2, b], [c, d], [a, d]]) : x >= a && x <= c && y >= b && y <= d) return i; } else if (m.t === 'area' && within(x, y, X)) return i;
  return -1;
}
// The points that can be dragged: [x, y, move], where move(x, y) gives the mark's new points
export function handles(m) {
  if (m.t === 'pen' || m.t === 'hl' || m.t === 'text' || m.t === 'sta') return [];
  if (m.t === 'pho') return [[...m.pts[1], (x, y) => [m.pts[0], [x, y]]]];
  const swap = (i, p) => m.pts.map((q, j) => j === i ? p : q);
  if (CORNERS.has(m.t)) { const [a, b, c, d] = ends(m.pts); return [[a, b, c, d], [c, b, a, d], [c, d, a, b], [a, d, c, b]].map(([x, y, ox, oy]) => [x, y, (px, py) => [[ox, oy], [px, py]]]); }
  return m.pts.slice(0, m.t === 'call' ? 1 : undefined).map((p, i) => [...p, (x, y) => swap(i, [x, y])]);
}
