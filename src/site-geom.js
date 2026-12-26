// ======================================================================
//  Long site lines (pipelines, centrelines): reading, storing and drawing
//  them without freezing the page. Used by the page and by kml-worker.js.
// ======================================================================
// A long line keeps its coordinates in one Float64Array (lon, lat, lon, lat, …) at full precision.
// `rank` holds, for each vertex, how far the line would move (in Web Mercator units, world = 1) if
// that vertex and the smaller ones were left out. The map uses it to skip vertices nobody can see.
export const BIG_TEXT = 1500, BIG_COUNT = 50;
const WORLD_M = 40075016.686;

// Same rules as short lines: skip pairs that are empty, not numbers or out of range.
export function parseFlat(s) {
  let out = new Float64Array(1024), n = 0, i = 0;
  const len = s.length;
  while (i < len) {
    while (i < len && s.charCodeAt(i) <= 32) i++;
    let j = i, c1 = -1, c2 = -1;
    for (; j < len && s.charCodeAt(j) > 32; j++) if (s.charCodeAt(j) === 44) { if (c1 < 0) c1 = j; else if (c2 < 0) c2 = j; }
    if (c1 > i) {
      const e = c2 < 0 ? j : c2;
      if (e > c1 + 1) {
        const lon = +s.slice(i, c1), lat = +s.slice(c1 + 1, e);
        if (Math.abs(lon) <= 180 && Math.abs(lat) <= 90) {
          if (n + 2 > out.length) { const b = new Float64Array(out.length * 2); b.set(out); out = b; }
          out[n++] = lon; out[n++] = lat;
        }
      }
    }
    i = j;
  }
  return out.slice(0, n);
}

export function mercPoint(lon, lat) {
  const s = Math.sin(Math.max(-85.0511287798, Math.min(85.0511287798, lat)) * Math.PI / 180);
  return [lon / 360 + 0.5, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}

export function mercator(flat) {
  const m = new Float64Array(flat.length), D = Math.PI / 180;
  for (let i = 0; i < flat.length; i += 2) {
    const s = Math.sin(Math.max(-85.0511287798, Math.min(85.0511287798, flat[i + 1])) * D);
    m[i] = flat[i] / 360 + 0.5;
    m[i + 1] = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  }
  return m;
}

// Douglas-Peucker, run once for every tolerance.
export function rankVertices(m) {
  const n = m.length / 2, rank = new Float32Array(n);
  if (!n) return rank;
  rank[0] = rank[n - 1] = Infinity;
  const stack = [0, n - 1, Infinity];
  while (stack.length) {
    const cap = stack.pop(), b = stack.pop(), a = stack.pop();
    if (b - a < 2) continue;
    const ax = m[2 * a], ay = m[2 * a + 1], dx = m[2 * b] - ax, dy = m[2 * b + 1] - ay, L = dx * dx + dy * dy;
    let best = -1, at = a + 1;
    for (let i = a + 1; i < b; i++) {
      const px = m[2 * i] - ax, py = m[2 * i + 1] - ay;
      let t = L ? (px * dx + py * dy) / L : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = px - t * dx, ey = py - t * dy, d = ex * ex + ey * ey;
      if (d > best) { best = d; at = i; }
    }
    const r = Math.min(cap, Math.sqrt(best));
    rank[at] = r;
    stack.push(a, at, r, at, b, r);
  }
  return rank;
}

export class SiteLine {
  constructor(type, flat, rank = null, merc = null) { this.type = type; this.flat = flat; this._rank = rank; this._merc = merc; this._ll = this._pts = this._box = null; }
  get count() { return this.flat.length / 2; }
  get merc() { return this._merc ||= mercator(this.flat); }
  get rank() { return this._rank ||= rankVertices(this.merc); }
  // Full-detail pairs, built only when something needs them (export, autopilot)
  get lonlat() { return this._ll ||= Array.from({ length: this.count }, (_, i) => this.at(i)); }
  get pts() { return this._pts ||= Array.from({ length: this.count }, (_, i) => this._fwd(this.at(i))); }
  at(i) { return [this.flat[2 * i], this.flat[2 * i + 1]]; }
  // The same box in Web Mercator, y down
  get mercBox() {
    if (this._mbox) return this._mbox;
    const m = this.merc; let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let i = 0; i < m.length; i += 2) { const x = m[i], y = m[i + 1]; if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y; }
    return this._mbox = [a, b, c, d];
  }
  // [minLon, minLat, maxLon, maxLat]
  get box() {
    if (this._box) return this._box;
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let i = 0; i < this.flat.length; i += 2) {
      const x = this.flat[i], y = this.flat[i + 1];
      if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y;
    }
    return this._box = [a, b, c, d];
  }
  // Set the working coordinate system. `rough` is the line in it, within `tol` metres.
  project(forward, tol = 20) {
    this._fwd = forward; this._pts = null; this.tol = tol; this.rough = [];
    const min = tol / WORLD_M, rank = this.rank;
    for (let i = 0; i < rank.length; i++) if (rank[i] > min) this.rough.push(forward(this.at(i)));
  }
  // Stretches that pass near a lon/lat box, as [first, last] vertex numbers
  near([x0, y0, x1, y1]) {
    const runs = [], f = this.flat, b = this.box;
    if (b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) return runs;
    let start = -1;
    for (let i = 0; i + 3 < f.length; i += 2) {
      const ax = f[i], ay = f[i + 1], bx = f[i + 2], by = f[i + 3];
      const hit = !((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (ay < y0 && by < y0) || (ay > y1 && by > y1));
      if (hit) { if (start < 0) start = i / 2; }
      else if (start >= 0) { runs.push([start, i / 2]); start = -1; }
    }
    if (start >= 0) runs.push([start, this.count - 1]);
    return runs;
  }
  slice(a, b) { const out = []; for (let i = a; i <= b; i++) out.push(this._fwd(this.at(i))); return out; }
}

// Saved form. Records written before long lines had their own format still load.
export const packGeom = g => ({ type: g.type, ...(g.flat ? { flat: g.flat, rank: g.rank } : { lonlat: g.lonlat }), ...(g.holes?.length && { holes: g.holes }) });
export function unpackGeom(g) {
  const out = unpack(g);
  if (out !== g && g.holes?.length) out.holes = g.holes;
  return out;
}
function unpack(g) {
  if (g?.flat instanceof Float64Array) return new SiteLine(g.type, g.flat, g.rank instanceof Float32Array && g.rank.length * 2 === g.flat.length ? g.rank : null);
  if (g && g.type !== 'point' && Array.isArray(g.lonlat) && g.lonlat.length > BIG_COUNT && g.lonlat.every(p => Array.isArray(p))) {
    const flat = new Float64Array(g.lonlat.length * 2);
    g.lonlat.forEach((p, i) => { flat[2 * i] = typeof p[0] === 'number' ? p[0] : NaN; flat[2 * i + 1] = typeof p[1] === 'number' ? p[1] : NaN; });
    return new SiteLine(g.type, flat);
  }
  return g;
}
export const validGeom = g => {
  const ok = (lon, lat) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90;
  if (g?.flat) { for (let i = 0; i < g.flat.length; i += 2) if (!ok(g.flat[i], g.flat[i + 1])) return false; return g.flat.length > 1; }
  return !!g && Array.isArray(g.lonlat) && g.lonlat.length > 0 && g.lonlat.every(p => Array.isArray(p) && ok(p[0], p[1]));
};

// Take the long coordinate lists out of the KML text, so that the page only has to parse a small document.
export function splitKml(text) {
  const big = [];
  const small = text.replace(/(<((?:[\w.-]+:)?coordinates)(?:\s[^>]*)?>)([^<]*)(<\/\2\s*>)/g, (all, open, tag, body, end) => {
    if (body.length < BIG_TEXT) return all;
    const flat = parseFlat(body), merc = mercator(flat);
    big.push({ flat, merc, rank: rankVertices(merc) });
    return `${open}#${big.length - 1}${end}`;
  });
  return { text: small, big };
}

// Minimal KMZ (zip) reader on the browser's own decompressor. Returns null when it can't handle the file.
export async function kmlFromKmz(buf) {
  const v = new DataView(buf), u8 = new Uint8Array(buf);
  let e = buf.byteLength - 22;
  for (const stop = Math.max(0, e - 65535); e >= stop && v.getUint32(e, true) !== 0x06054b50; e--);
  if (e < 0 || v.getUint32(e, true) !== 0x06054b50) return null;
  let p = v.getUint32(e + 16, true);
  const kmls = [];
  for (let i = v.getUint16(e + 10, true); i > 0; i--) {
    if (v.getUint32(p, true) !== 0x02014b50) return null;
    const nameLen = v.getUint16(p + 28, true), name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    if (/\.kml$/i.test(name)) kmls.push({ name, flags: v.getUint16(p + 8, true), method: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true) });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  if (!kmls.length) throw new Error('No .kml inside the KMZ.');
  const f = kmls.find(k => /(^|\/)doc\.kml$/i.test(k.name)) || kmls[0];
  if (f.flags & 1 || (f.method !== 0 && f.method !== 8) || f.at === 0xffffffff || v.getUint32(f.at, true) !== 0x04034b50) return null;
  const from = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true), data = u8.subarray(from, from + f.size);
  if (!f.method) return new TextDecoder().decode(data);
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
}

// Read a KML or KMZ off the page's own thread. The same file is read once, however many parts of the page ask.
const seen = new WeakMap();
export function readKml(file, JSZip) {
  if (!seen.has(file)) seen.set(file, load(file, JSZip));
  return seen.get(file);
}
async function load(file, JSZip) {
  const kmz = /\.kmz$/i.test(file.name);
  try {
    const r = await new Promise((done, fail) => {
      const w = new Worker(new URL('./kml-worker.js?v=3', import.meta.url), { type: 'module' });
      w.onmessage = e => { w.terminate(); done(e.data); };
      w.onerror = e => { w.terminate(); fail(e); };
      w.postMessage({ file, kmz });
    });
    if (r.error) throw Object.assign(new Error(r.error), { final: true });
    if (!r.retry) return r;
  } catch (err) { if (err.final) throw err; }
  let text;
  if (kmz) {
    const zip = await JSZip.loadAsync(file), kmls = Object.keys(zip.files).filter(n => /\.kml$/i.test(n));
    if (!kmls.length) throw new Error('No .kml inside the KMZ.');
    text = await zip.file(kmls.find(n => /(^|\/)doc\.kml$/i.test(n)) || kmls[0]).async('string');
  } else text = await file.text();
  return splitKml(text);
}

// Leaflet layers that project only the vertices visible at the current zoom, near the current view.
export function siteLayers(L) {
  const base = {
    initialize(g, options) {
      L.Polyline.prototype.initialize.call(this, [], options);
      this._g = g;
      const b = g.box; this._bounds = L.latLngBounds([b[1], b[0]], [b[3], b[2]]);
    },
    _project() {
      const map = this._map, s = 256 * 2 ** map.getZoom(), o = map.getPixelOrigin(), { merc, rank } = this._g, n = rank.length;
      const v = map.getPixelBounds(), w = v.getSize(), all = !this._windowed, eps = 0.5 / s;
      const x0 = (v.min.x - w.x) / s, y0 = (v.min.y - w.y) / s, x1 = (v.max.x + w.x) / s, y1 = (v.max.y + w.y) / s;
      this._window = L.bounds(v.min.subtract(o).subtract(w), v.max.subtract(o).add(w));
      const b = this._bounds, pt = ll => map.latLngToLayerPoint(ll);
      this._rawPxBounds = L.bounds(pt(b.getNorthWest()), pt(b.getSouthEast())); this._updateBounds();
      this._rings = [];
      if (!all && !this._rawPxBounds.intersects(this._window)) return;
      const P = i => L.point(merc[2 * i] * s - o.x, merc[2 * i + 1] * s - o.y);
      let ring = null, prev = -1;
      for (let i = 0; i < n; i++) {
        if (rank[i] <= eps) continue;
        if (prev >= 0) {
          const ax = merc[2 * prev], ay = merc[2 * prev + 1], bx = merc[2 * i], by = merc[2 * i + 1];
          if (all || !((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (ay < y0 && by < y0) || (ay > y1 && by > y1))) {
            if (!ring) this._rings.push(ring = [P(prev)]);
            ring.push(P(i));
          } else ring = null;
        }
        prev = i;
      }
    },
    _update() {
      if (!this._map) return;
      if (this._windowed && this._window && !this._window.contains(this._renderer._bounds)) this._project();
      L.Polyline.prototype._update.call(this);
    },
  };
  const Line = L.Polyline.extend({ ...base, _windowed: true }), Poly = L.Polygon.extend(base);
  return (g, options) => g.type === 'line' ? new Line(g, options) : new Poly(g, options);
}

// Thousands of short lines or shapes with one look, drawn as one Leaflet layer. A layer per line costs far more than
// the drawing itself. Items are { f, parts: [SiteLine, …] }; `hit` is the item last found under the cursor.
export function lineBatch(L) {
  const Batch = L.Path.extend({
    // Square ends and corners look the same on lines this thin, and draw faster
    options: { lineCap: 'butt', lineJoin: 'bevel' },
    initialize(options) { L.setOptions(this, options); this._items = []; this._rings = []; this._parts = []; this.hit = null; },
    setItems(items) {
      if (items.length === this._items.length && items.every((x, i) => x === this._items[i])) return this;
      this._items = items; this.hit = null;
      if (!items.length && this._tooltip) this.closeTooltip();
      return this.redraw();
    },
    _reset() { this._project(); this._update(); },
    _project() {
      const map = this._map, s = 256 * 2 ** map.getZoom(), o = map.getPixelOrigin(), eps = 0.5 / s, closed = this.options.fill;
      const v = map.getPixelBounds(), w = v.getSize();
      const x0 = (v.min.x - w.x) / s, y0 = (v.min.y - w.y) / s, x1 = (v.max.x + w.x) / s, y1 = (v.max.y + w.y) / s;
      this._window = L.bounds(v.min.subtract(o).subtract(w), v.max.subtract(o).add(w));
      this._rings = [];
      for (const item of this._items) {
        const parts = item.parts;
        let b = parts[0].mercBox;
        if (parts.length > 1) {
          let bx0 = b[0], by0 = b[1], bx1 = b[2], by1 = b[3];
          for (let p = 1; p < parts.length; p++) {
            const pb = parts[p].mercBox;
            if (pb[0] < bx0) bx0 = pb[0]; if (pb[1] < by0) by0 = pb[1];
            if (pb[2] > bx1) bx1 = pb[2]; if (pb[3] > by1) by1 = pb[3];
          }
          b = [bx0, by0, bx1, by1];
        }
        if (b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) continue;
        const rings = parts.map(g => {
          const { merc, rank } = g, pts = [];
          for (let i = 0; i < rank.length; i++) if (rank[i] > eps) pts.push(merc[2 * i] * s - o.x, merc[2 * i + 1] * s - o.y);
          return pts;
        });
        this._rings.push({ item, rings, closed, box: [b[0] * s - o.x, b[1] * s - o.y, b[2] * s - o.x, b[3] * s - o.y] });
      }
    },
    _update() {
      if (!this._map) return;
      const b = this._renderer._bounds;
      if (!this._window || !this._window.contains(b)) this._project();
      this._pxBounds = b;
      this._parts = this._rings.filter(({ box }) => box[0] <= b.max.x && box[2] >= b.min.x && box[1] <= b.max.y && box[3] >= b.min.y);
    },
    _updatePath() {
      const r = this._renderer, ctx = r._ctx;
      if (!r._drawing || !this._parts.length) return;
      const flush = () => { r._fillStroke(ctx, this); ctx.beginPath(); };
      let n = 0;
      ctx.beginPath();
      for (const { rings, closed } of this._parts) {
        for (const p of rings) {
          ctx.moveTo(p[0], p[1]);
          for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
          if (closed) ctx.closePath();
          n += p.length;
        }
        if (closed || n > 6000) { flush(); n = 0; }              // shapes keep their own fill
      }
      if (n) flush();
    },
    _containsPoint(p) {
      const w = this._clickTolerance(), w2 = w * w;
      for (let k = this._parts.length - 1; k >= 0; k--) {
        const { item, rings, closed, box } = this._parts[k];
        if (p.x < box[0] - w || p.x > box[2] + w || p.y < box[1] - w || p.y > box[3] + w) continue;
        let inside = false;
        for (const q of rings) for (let i = 2; i < q.length; i += 2) {
          const ax = q[i - 2], ay = q[i - 1], dx = q[i] - ax, dy = q[i + 1] - ay, L2 = dx * dx + dy * dy;
          let t = L2 ? ((p.x - ax) * dx + (p.y - ay) * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = p.x - ax - t * dx, ey = p.y - ay - t * dy;
          if (ex * ex + ey * ey <= w2) { this.hit = item; return true; }
          if (closed && (ay > p.y) !== (q[i + 1] > p.y) && p.x < dx * (p.y - ay) / dy + ax) inside = !inside;
        }
        if (inside) { this.hit = item; return true; }
      }
      return false;
    },
  });
  return (options, tip) => {
    const layer = new Batch(options);
    if (tip) {
      let shown = null;
      layer.bindTooltip(() => (shown = layer.hit) ? tip(layer.hit.f) : '', { className: 'sw', sticky: true });
      // Moving straight from one line to the next stays inside the same layer
      layer.on('mousemove', () => { if (layer.hit !== shown && layer.isTooltipOpen()) layer.getTooltip().update(); });
    }
    return layer;
  };
}

// Collision-culled Canvas label pass shared by pointBatch and labelBatch (< 1.2 ms/frame even at 50k sites).
function drawCanvasLabels(ctx, b, items, px, py, vis, vn, pickedIdxs, alpha) {
  const MAX_LABELS = 180;
  const minX = b.min.x - 40, maxX = b.max.x + 40, minY = b.min.y - 24, maxY = b.max.y + 24;
  ctx.save();
  ctx.font = '600 11.5px system-ui, Segoe UI, Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = 'rgba(10,15,20,0.92)';
  const boxes = [];   // flat [x0, y0, x1, y1, ...]
  let drawn = 0;
  const tryDraw = (k, isPicked) => {
    if (drawn >= MAX_LABELS && !isPicked) return;
    const x = px[k], y = py[k];
    if (x < minX || x > maxX || y < minY || y > maxY) return;
    const raw = items[vis[k]].lbl;
    if (!raw) return;
    const txt = raw.length > 28 ? raw.slice(0, 27) + '…' : raw;
    const halfW = Math.min(115, ctx.measureText(txt).width * 0.5 + 4);
    const ly = y - (isPicked ? 11 : 9);
    const bx0 = x - halfW, bx1 = x + halfW, by0 = ly - 15, by1 = ly + 2;
    if (!isPicked) {
      for (let i = 0; i < boxes.length; i += 4) {
        if (bx0 < boxes[i + 2] && bx1 > boxes[i] && by0 < boxes[i + 3] && by1 > boxes[i + 1]) return;
      }
    }
    boxes.push(bx0, by0, bx1, by1);
    ctx.globalAlpha = isPicked ? 1 : Math.max(0.65, alpha);
    ctx.strokeText(txt, x, ly);
    ctx.fillStyle = isPicked ? '#ffd56b' : '#f4f8fa';
    ctx.fillText(txt, x, ly);
    drawn++;
  };
  for (let j = 0; j < pickedIdxs.length; j++) tryDraw(pickedIdxs[j], true);
  if (drawn < MAX_LABELS) {
    const stride = vn > 2500 ? Math.max(1, Math.floor(vn / 1800)) : 1;
    for (let k = 0; k < vn && drawn < MAX_LABELS; k += stride) {
      if (items[vis[k]].picked) continue;
      tryDraw(k, false);
    }
  }
  ctx.restore();
}

// Tens of thousands of point sites drawn in one Canvas layer per set, with a 24 px spatial grid for O(1) hit-testing.
// Items are { s, mx, my, fill, picked, lbl }; `hit` is the item last found under the cursor.
export function pointBatch(L) {
  const CELL = 24;
  const Batch = L.Path.extend({
    options: { interactive: true, stroke: true, fill: true, color: '#0f1418', weight: 1.5, opacity: 1, fillOpacity: 1 },
    initialize(options) {
      L.setOptions(this, options);
      this._items = [];
      this._px = new Float32Array(0);
      this._py = new Float32Array(0);
      this._vis = new Int32Array(0);
      this._visN = 0;
      this._grid = new Map();
      this._occ = null;
      this._showLabels = !!options?.showLabels;
      this.hit = null;
    },
    setItems(items) {
      this._items = items;
      this._window = null;
      this.hit = null;
      if (!items.length && this._tooltip) this.closeTooltip();
      return this.redraw();
    },
    setLabels(show, fn) {
      this._showLabels = !!show;
      if (fn) for (let i = 0; i < this._items.length; i++) this._items[i].lbl = show ? fn(this._items[i].s) : '';
      return this.redraw();
    },
    setFade(a) {
      this.options.opacity = a;
      this.options.fillOpacity = a;
      return this.redraw();
    },
    restyle(fn) {
      for (let i = 0; i < this._items.length; i++) fn(this._items[i]);
      return this.redraw();
    },
    _reset() { this._project(); this._update(); },
    _project() {
      const map = this._map;
      if (!map) return;
      const s = 256 * 2 ** map.getZoom(), o = map.getPixelOrigin();
      const v = map.getPixelBounds(), w = v.getSize();
      const pad = Math.max(w.x, w.y, 128);
      const x0 = (v.min.x - pad) / s, y0 = (v.min.y - pad) / s, x1 = (v.max.x + pad) / s, y1 = (v.max.y + pad) / s;
      this._window = L.bounds(v.min.subtract(o).subtract([pad, pad]), v.max.subtract(o).add([pad, pad]));
      const items = this._items, n = items.length;
      if (this._px.length < n) {
        this._px = new Float32Array(n);
        this._py = new Float32Array(n);
        this._vis = new Int32Array(n);
      }
      const px = this._px, py = this._py, vis = this._vis, grid = this._grid;
      grid.clear();
      let vn = 0;
      for (let i = 0; i < n; i++) {
        const it = items[i];
        if (it.mx < x0 || it.mx > x1 || it.my < y0 || it.my > y1) continue;
        const x = it.mx * s - o.x, y = it.my * s - o.y;
        px[vn] = x; py[vn] = y; vis[vn] = i;
        const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL);
        const key = (gx + 32768) * 65536 + (gy + 32768);
        let bucket = grid.get(key);
        if (!bucket) { bucket = []; grid.set(key, bucket); }
        bucket.push(vn);
        vn++;
      }
      this._visN = vn;
    },
    _update() {
      if (!this._map) return;
      const b = this._renderer._bounds;
      if (!this._window || !this._window.contains(b)) this._project();
      this._pxBounds = b;
    },
    _updatePath() {
      const r = this._renderer, ctx = r._ctx, vn = this._visN;
      if (!r._drawing || !vn) return;
      const b = r._bounds, minX = b.min.x - 10, maxX = b.max.x + 10, minY = b.min.y - 10, maxY = b.max.y + 10;
      const items = this._items, px = this._px, py = this._py, vis = this._vis;
      const alpha = this.options.opacity ?? 1;
      // When thousands of dots fall in view, skip exact same-2px-bucket same-colour overdraw (never skip picked dots)
      const dedup = vn > 3000;
      let occ = null, ow = 0, oh = 0;
      if (dedup) {
        ow = Math.max(1, Math.ceil((maxX - minX) / 2) + 2);
        oh = Math.max(1, Math.ceil((maxY - minY) / 2) + 2);
        const need = ow * oh;
        if (!this._occ || this._occ.length < need) this._occ = new Uint8Array(need);
        occ = this._occ;
        occ.fill(0, 0, need);
      }
      const byCol = new Map(), picked = [];
      for (let k = 0; k < vn; k++) {
        const x = px[k], y = py[k];
        if (x < minX || x > maxX || y < minY || y > maxY) continue;
        const it = items[vis[k]];
        if (it.picked) { picked.push(k); continue; }
        if (occ) {
          const idx = (((y - minY) * 0.5) | 0) * ow + (((x - minX) * 0.5) | 0);
          if (idx >= 0 && idx < occ.length) {
            if (occ[idx]) continue;
            occ[idx] = 1;
          }
        }
        let arr = byCol.get(it.fill);
        if (!arr) { arr = []; byCol.set(it.fill, arr); }
        arr.push(k);
      }
      ctx.save();
      ctx.strokeStyle = this.options.color || '#0f1418';
      ctx.lineWidth = this.options.weight || 1.5;
      const rad = 5.5, tau = Math.PI * 2;
      if (alpha < 1) ctx.globalAlpha = alpha;
      for (const [fill, idxs] of byCol) {
        ctx.fillStyle = fill;
        for (let start = 0; start < idxs.length; start += 2000) {
          const end = Math.min(idxs.length, start + 2000);
          ctx.beginPath();
          for (let j = start; j < end; j++) {
            const k = idxs[j], x = px[k], y = py[k];
            ctx.moveTo(x + rad, y);
            ctx.arc(x, y, rad, 0, tau);
          }
          ctx.fill();
          ctx.stroke();
        }
      }
      if (picked.length) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#e0a43a';
        const pRad = 7;
        ctx.beginPath();
        for (let j = 0; j < picked.length; j++) {
          const k = picked[j], x = px[k], y = py[k];
          ctx.moveTo(x + pRad, y);
          ctx.arc(x, y, pRad, 0, tau);
        }
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
      if (this._showLabels) drawCanvasLabels(ctx, b, items, px, py, vis, vn, picked, alpha);
    },
    _containsPoint(p) {
      if (!this._visN) return false;
      const tol = 7 + this._clickTolerance(), tol2 = tol * tol;
      const gx0 = Math.floor(p.x / CELL), gy0 = Math.floor(p.y / CELL);
      const px = this._px, py = this._py, vis = this._vis, items = this._items, grid = this._grid;
      let best = null, bestD2 = tol2, bestPicked = false;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const bucket = grid.get((gx0 + dx + 32768) * 65536 + (gy0 + dy + 32768));
        if (!bucket) continue;
        for (let j = bucket.length - 1; j >= 0; j--) {
          const k = bucket[j], ex = p.x - px[k], ey = p.y - py[k], d2 = ex * ex + ey * ey;
          if (d2 > tol2) continue;
          const it = items[vis[k]];
          if (it.picked && !bestPicked || (it.picked === bestPicked && d2 <= bestD2)) {
            best = it; bestD2 = d2; bestPicked = it.picked;
          }
        }
      }
      if (best) { this.hit = best; return true; }
      return false;
    },
  });
  return (options, tip) => {
    const layer = new Batch(options);
    if (tip) {
      let shown = null;
      layer.bindTooltip(() => (shown = layer.hit) ? tip(layer.hit.s) : '', { className: 'sw', sticky: true, direction: 'top', offset: [0, -6] });
      layer.on('mousemove', () => { if (layer.hit !== shown && layer.isTooltipOpen()) layer.getTooltip().update(); });
    }
    return layer;
  };
}

// Lightweight non-interactive Canvas label layer for line and polygon sites when per-layer Labels are enabled.
export function labelBatch(L) {
  const Batch = L.Path.extend({
    options: { interactive: false, stroke: false, fill: false, opacity: 1 },
    initialize(options) {
      L.setOptions(this, options);
      this._items = [];
      this._px = new Float32Array(0);
      this._py = new Float32Array(0);
      this._vis = new Int32Array(0);
      this._visN = 0;
    },
    setItems(items) { this._items = items; this._window = null; return this.redraw(); },
    _reset() { this._project(); this._update(); },
    _project() {
      const map = this._map; if (!map) return;
      const s = 256 * 2 ** map.getZoom(), o = map.getPixelOrigin();
      const v = map.getPixelBounds(), w = v.getSize(), pad = Math.max(w.x, w.y, 128);
      const x0 = (v.min.x - pad) / s, y0 = (v.min.y - pad) / s, x1 = (v.max.x + pad) / s, y1 = (v.max.y + pad) / s;
      this._window = L.bounds(v.min.subtract(o).subtract([pad, pad]), v.max.subtract(o).add([pad, pad]));
      const items = this._items, n = items.length;
      if (this._px.length < n) { this._px = new Float32Array(n); this._py = new Float32Array(n); this._vis = new Int32Array(n); }
      const px = this._px, py = this._py, vis = this._vis;
      let vn = 0;
      for (let i = 0; i < n; i++) {
        const it = items[i];
        if (!it.lbl || it.mx < x0 || it.mx > x1 || it.my < y0 || it.my > y1) continue;
        px[vn] = it.mx * s - o.x; py[vn] = it.my * s - o.y; vis[vn] = i; vn++;
      }
      this._visN = vn;
    },
    _update() {
      if (!this._map) return;
      const b = this._renderer._bounds;
      if (!this._window || !this._window.contains(b)) this._project();
      this._pxBounds = b;
    },
    _updatePath() {
      const r = this._renderer, ctx = r._ctx, vn = this._visN;
      if (!r._drawing || !vn) return;
      const items = this._items, vis = this._vis, picked = [];
      for (let k = 0; k < vn; k++) if (items[vis[k]].picked) picked.push(k);
      drawCanvasLabels(ctx, r._bounds, items, this._px, this._py, vis, vn, picked, this.options.opacity ?? 1);
    },
    _containsPoint() { return false; },
  });
  return options => new Batch(options);
}
