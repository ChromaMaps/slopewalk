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
export const packGeom = g => g.flat ? { type: g.type, flat: g.flat, rank: g.rank } : { type: g.type, lonlat: g.lonlat };
export function unpackGeom(g) {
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
      const w = new Worker(new URL('./kml-worker.js?v=1', import.meta.url), { type: 'module' });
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
