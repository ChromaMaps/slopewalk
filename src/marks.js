// ======================================================================
//  Marks on a picture (src/marks.js): what they are, how they are drawn, and which one is under the pointer. No page and no
//  app in here: tests/marks.test.mjs. Marks are kept as data beside the picture; the picture itself never changes.
//  A mark: { t: kind, c: colour, s: size 0 to 2, bg: white box behind the text, text, pts: [[x, y], …] } with positions from 0 to 1.
//  call: tip, then the middle of the label. arrow: tail, tip. box, oval, blur: two opposite corners. line, area, pen: every corner.
// ======================================================================
export const KINDS = { call: 2, arrow: 2, line: 2, pen: 2, area: 3, box: 2, oval: 2, text: 1, blur: 2 };
const LINE = [2.6, 4.4, 7.5], TEXT = [20, 27, 37], CELL = [11, 17, 27];          // thousandths of the longer side
const CORNERS = new Set(['box', 'oval', 'blur']), OPEN = new Set(['line', 'area', 'pen']),   // OPEN: any number of points
  MOST = 500, MOST_POINTS = 3000;
const num = v => typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.max(-1, Math.min(2, v)) * 1e5) / 1e5 : NaN;

// Marks from a file or from storage: only what is understood comes through
export function clean(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list.slice(0, MOST) : []) {
    if (!m || !Object.hasOwn(KINDS, m.t) || !Array.isArray(m.pts)) continue;
    const pts = m.pts.slice(0, MOST_POINTS).map(p => Array.isArray(p) ? [num(p[0]), num(p[1])] : [NaN]);
    if (pts.length < KINDS[m.t] || pts.some(p => p.length < 2 || p.some(Number.isNaN))) continue;
    const text = String(m.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if ((m.t === 'call' || m.t === 'text') && !text) continue;
    out.push({ t: m.t, c: /^#[0-9a-f]{6}$/i.test(m.c) ? m.c : '#ffd400', s: [0, 1, 2].includes(m.s) ? m.s : 1, bg: m.bg !== false, ...(text && { text }), pts: OPEN.has(m.t) ? pts : pts.slice(0, KINDS[m.t]) });
  }
  return out;
}

const pale = h => { const n = parseInt(h.slice(1), 16); return (.3 * (n >> 16) + .59 * (n >> 8 & 255) + .11 * (n & 255)) / 255 > .5; };
const labels = new WeakMap();                                                  // where the label of a mark was drawn last, in pixels
export const labelBox = m => labels.get(m);
const ends = ([a, b]) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];

// Draws marks on a picture of W × H pixels whose top left is at 0, 0. pic: the picture, for blur.
export function draw(g, list, W, H, pic) {
  const u = Math.max(W, H) / 1000;
  for (const m of list) if (m.t === 'blur') blur(g, m, W, H, u, pic);           // below all other marks
  for (const m of list) {
    if (m.t === 'blur') continue;
    const X = m.pts.map(p => [p[0] * W, p[1] * H]), lw = LINE[m.s] * u, edge = Math.max(1.6 * u, lw * .32), light = pale(m.c);
    g.save(); g.lineCap = g.lineJoin = 'round';
    const stroke = dash => {                                                   // a thin contrasting rim keeps a line readable on snow and on shade
      g.setLineDash(dash ? [lw * 3.4, lw * 2.6] : []); g.strokeStyle = light ? 'rgba(0,0,0,.6)' : 'rgba(255,255,255,.75)'; g.lineWidth = lw + edge * 2; g.stroke();
      g.strokeStyle = m.c; g.lineWidth = lw; g.stroke(); g.setLineDash([]);
    };
    const pointer = (a, b) => {                                                // a line from a that ends in an arrow head exactly at b
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]), w = Math.atan2(b[1] - a[1], b[0] - a[0]), L = Math.min(lw * 3.4 + 7 * u, Math.max(d, 1)), at = (r, e) => [b[0] - r * Math.cos(w + e), b[1] - r * Math.sin(w + e)];
      g.beginPath(); g.moveTo(...a); g.lineTo(...at(L * .7, 0)); stroke();
      g.beginPath(); g.moveTo(...b); g.lineTo(...at(L, .42)); g.lineTo(...at(L, -.42)); g.closePath(); g.strokeStyle = light ? 'rgba(0,0,0,.65)' : 'rgba(255,255,255,.8)'; g.lineWidth = edge; g.stroke(); g.fillStyle = m.c; g.fill();
    };
    if (m.t === 'call') { const p = place(g, m, X[1], W, H, u); pointer([p.x, p.y], X[0]); write(g, m, p, u); }
    else if (m.t === 'text') write(g, m, place(g, m, X[0], W, H, u), u);
    else if (m.t === 'arrow') pointer(...X);
    else if (m.t === 'box' || m.t === 'oval') {
      const [a, b, c, d] = ends(X); g.beginPath(); if (m.t === 'box') g.rect(a, b, c - a, d - b); else g.ellipse((a + c) / 2, (b + d) / 2, (c - a) / 2, (d - b) / 2, 0, 0, Math.PI * 2); stroke();
    } else {
      g.beginPath(); g.moveTo(...X[0]);
      if (m.t === 'pen') { for (let i = 1; i < X.length - 1; i++) g.quadraticCurveTo(...X[i], (X[i][0] + X[i + 1][0]) / 2, (X[i][1] + X[i + 1][1]) / 2); g.lineTo(...X.at(-1)); } else for (const p of X.slice(1)) g.lineTo(...p);
      if (m.t === 'area') { g.closePath(); g.save(); g.globalAlpha = .16; g.fillStyle = m.c; g.fill(); g.restore(); } stroke(m.t === 'area');
    }
    g.restore();
  }
}
// The label stays inside the picture, however close to its edge it was put
function place(g, m, [x, y], W, H, u) {
  const size = TEXT[m.s] * u; g.font = `bold ${size}px Arial, Helvetica, sans-serif`;
  const t = m.text || ' ', w = g.measureText(t).width, pad = size * .36, hw = w / 2 + pad, hh = size * .74, e = 3 * u;
  x = W < 2 * (hw + e) ? W / 2 : Math.max(hw + e, Math.min(W - hw - e, x)); y = Math.max(hh + e, Math.min(H - hh - e, y));
  labels.set(m, [x - hw, y - hh, 2 * hw, 2 * hh]); return { x, y, w, size, t };
}
function write(g, m, { x, y, w, size, t }, u) {
  const b = labels.get(m); g.textBaseline = 'middle'; g.textAlign = 'left'; g.lineJoin = 'round';
  if (m.bg) { g.fillStyle = '#ffffff'; g.fillRect(...b); g.strokeStyle = '#111111'; g.lineWidth = Math.max(1, 1.5 * u); g.strokeRect(...b); g.fillStyle = '#111111'; }
  else { g.strokeStyle = pale(m.c) ? 'rgba(0,0,0,.85)' : 'rgba(255,255,255,.9)'; g.lineWidth = size * .24; g.strokeText(t, x - w / 2, y + size * .04); g.fillStyle = m.c; }
  g.fillText(t, x - w / 2, y + size * .04);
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
  const u = Math.max(W, H) / 1000, all = list.map((m, i) => ({ m, i, X: m.pts.map(p => [p[0] * W, p[1] * H]), r: near + LINE[m.s] * u / 2 })).sort((a, b) => (a.m.t === 'blur') - (b.m.t === 'blur') || b.i - a.i);
  const line = (X, r, closed) => X.some((p, i) => (i || closed) && toLine(x, y, X.at(i - 1), p) <= r);
  for (const { m, i, X, r } of all) {
    const b = labels.get(m); if ((m.t === 'call' || m.t === 'text') && b && x >= b[0] - 3 && x <= b[0] + b[2] + 3 && y >= b[1] - 3 && y <= b[1] + b[3] + 3) return i;
    if (m.t === 'text' || m.t === 'blur') continue;
    if (m.t === 'box') { const [a, c, d, e] = ends(X); if (line([[a, c], [d, c], [d, e], [a, e]], r, true)) return i; }
    else if (m.t === 'oval') { const [a, c, d, e] = ends(X); if (line(Array.from({ length: 40 }, (_, k) => [(a + d) / 2 + (d - a) / 2 * Math.cos(k * Math.PI / 20), (c + e) / 2 + (e - c) / 2 * Math.sin(k * Math.PI / 20)]), r, true)) return i; }
    else if (line(X, r, m.t === 'area')) return i;
  }
  for (const { m, i, X } of all) if (CORNERS.has(m.t)) { const [a, b, c, d] = ends(X); if (m.t === 'oval' ? ((2 * x - a - c) / (c - a || 1)) ** 2 + ((2 * y - b - d) / (d - b || 1)) ** 2 <= 1 : x >= a && x <= c && y >= b && y <= d) return i; } else if (m.t === 'area' && within(x, y, X)) return i;
  return -1;
}
// The points that can be dragged: [x, y, move], where move(x, y) gives the mark's new points
export function handles(m) {
  if (m.t === 'pen' || m.t === 'text') return [];
  const swap = (i, p) => m.pts.map((q, j) => j === i ? p : q);
  if (CORNERS.has(m.t)) { const [a, b, c, d] = ends(m.pts); return [[a, b, c, d], [c, b, a, d], [c, d, a, b], [a, d, c, b]].map(([x, y, ox, oy]) => [x, y, (px, py) => [[ox, oy], [px, py]]]); }
  return m.pts.slice(0, m.t === 'call' ? 1 : undefined).map((p, i) => [...p, (x, y) => swap(i, [x, y])]);
}
