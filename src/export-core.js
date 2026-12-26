// ======================================================================
//  Writers for every export (src/export-core.js)
//    LiDAR terrain: GeoTIFF, ASC, XYZ, hillshade GeoTIFF, Google Earth overlay
//    Sites:         Excel, CSV, KMZ, KML, GeoJSON, Shapefile, DXF
//  Runs in export-worker.js. No access to the page.
// ======================================================================
import { Zip } from './zip.js';
const ND = -9999;

// ---- coordinate systems ----
export function wktOf(def, code) {
  const csrs = !def.datumCode || /none/i.test(def.datumCode), wgs = /wgs/i.test(def.datumCode || '');
  const gcs = wgs || code === 4326
    ? 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]'
    : `GEOGCS["GCS_North_American_1983${csrs ? '_CSRS' : ''}",DATUM["D_North_American_1983${csrs ? '_CSRS' : ''}",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]`;
  if (def.projName === 'longlat') return gcs;
  const utm = def.projName === 'utm', deg = r => +(r * 180 / Math.PI).toFixed(9);
  const p = utm ? { fe: 500000, fn: def.utmSouth ? 10000000 : 0, cm: def.zone * 6 - 183, k: 0.9996, lat: 0 } : { fe: def.x0 || 0, fn: def.y0 || 0, cm: deg(def.long0 || 0), k: def.k0 ?? def.k ?? 1, lat: deg(def.lat0 || 0) };
  const name = utm ? `${wgs ? 'WGS_1984' : csrs ? 'NAD_1983_CSRS' : 'NAD_1983'}_UTM_Zone_${def.zone}${def.utmSouth ? 'S' : 'N'}` : `EPSG_${code}`;
  return `PROJCS["${name}",${gcs},PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",${p.fe}],PARAMETER["False_Northing",${p.fn}],PARAMETER["Central_Meridian",${p.cm}],PARAMETER["Scale_Factor",${p.k}],PARAMETER["Latitude_Of_Origin",${p.lat}],UNIT["Meter",1.0]]`;
}

// ---- grids: { nx, ny, x0, y1, cx, cy, data (NaN = no data), epsg }, row 0 is the north edge ----
function sampler(g) {
  const { nx, ny, x0, y1, cx, cy, data } = g;
  return (x, y) => {
    const u = (x - x0) / cx - 0.5, v = (y1 - y) / cy - 0.5;
    if (u < -0.5 || v < -0.5 || u > nx - 0.5 || v > ny - 0.5) return NaN;
    const c = Math.max(0, Math.min(nx - 2, Math.floor(u))), r = Math.max(0, Math.min(ny - 2, Math.floor(v))), i = r * nx + c;
    const fu = u - c, fv = v - r;                                     // extends the slope over the outer half cell
    const z = (data[i] * (1 - fu) + data[i + 1] * fu) * (1 - fv) + (data[i + nx] * (1 - fu) + data[i + nx + 1] * fu) * fv;
    return z === z ? z : data[Math.max(0, Math.min(ny - 1, Math.round(v))) * nx + Math.max(0, Math.min(nx - 1, Math.round(u)))];
  };
}
// Resample to another coordinate system and cell size. toSrc and toDst convert single points.
export function warp(g, { epsg, cell, toDst, toSrc, geographic, maxCells = 64e6 }) {
  const x1 = g.x0 + g.nx * g.cx, y0 = g.y1 - g.ny * g.cy, edge = [];
  for (let i = 0; i <= 24; i++) { const f = i / 24, X = g.x0 + (x1 - g.x0) * f, Y = y0 + (g.y1 - y0) * f; edge.push(toDst(X, y0), toDst(X, g.y1), toDst(g.x0, Y), toDst(x1, Y)); }
  const xs = edge.map(p => p[0]), ys = edge.map(p => p[1]);
  let X0 = Math.min(...xs), X1 = Math.max(...xs), Y0 = Math.min(...ys), Y1 = Math.max(...ys), dx = cell, dy = cell;
  if (geographic) { dy = cell / 111320; dx = dy / Math.cos((Y0 + Y1) * Math.PI / 360); }
  else { X0 = Math.floor(X0 / cell) * cell; Y1 = Math.ceil(Y1 / cell) * cell; }
  const nx = Math.max(2, Math.ceil((X1 - X0) / dx - 1e-6)), ny = Math.max(2, Math.ceil((Y1 - Y0) / dy - 1e-6));
  if (nx * ny > maxCells) throw new Error('The result is too large. Pick a bigger cell size.');
  const out = new Float32Array(nx * ny), at = sampler(g), S = 16, bw = Math.ceil(nx / S) + 1;
  // exact conversion on a 16-cell lattice, linear in between
  let top = null;
  const line = r => { const a = new Float64Array(bw * 2); for (let k = 0; k < bw; k++) { const p = toSrc(X0 + (k * S + 0.5) * dx, Y1 - (r + 0.5) * dy); a[k * 2] = p[0]; a[k * 2 + 1] = p[1]; } return a; };
  for (let r0 = 0; r0 < ny; r0 += S) {
    top = top || line(r0); const bot = line(r0 + S);
    for (let r = r0; r < Math.min(ny, r0 + S); r++) {
      const fr = (r - r0) / S;
      for (let c = 0; c < nx; c++) {
        const k = (c / S) | 0, fc = (c - k * S) / S, j = k * 2;
        const mix = o => (top[j + o] * (1 - fc) + top[j + 2 + o] * fc) * (1 - fr) + (bot[j + o] * (1 - fc) + bot[j + 2 + o] * fc) * fr;
        out[r * nx + c] = at(mix(0), mix(1));
      }
    }
    top = bot;
  }
  return { nx, ny, x0: X0, y1: Y1, cx: dx, cy: dy, data: out, epsg };
}
export function hillshade(g, { az = 315, alt = 45 } = {}, geographic = false) {
  const { nx, ny, data } = g, out = new Uint8Array(nx * ny);
  const mx = geographic ? g.cx * 111320 * Math.cos((g.y1 - g.ny * g.cy / 2) * Math.PI / 180) : g.cx, my = geographic ? g.cy * 111320 : g.cy;
  const inv2x = 1 / (2 * mx), inv2y = 1 / (2 * my), inv1x = 1 / mx, inv1y = 1 / my;
  const a = az * Math.PI / 180, e = alt * Math.PI / 180, lx = Math.sin(a) * Math.cos(e), ly = Math.cos(a) * Math.cos(e), lz = Math.sin(e);
  for (let r = 0; r < ny; r++) {
    const ro = r * nx, hasN = r > 0, hasS = r < ny - 1, iy = hasN && hasS ? inv2y : inv1y;
    for (let c = 0; c < nx; c++) {
      const i = ro + c, z = data[i]; if (z !== z) continue;
      const hasW = c > 0, hasE = c < nx - 1;
      const wv = hasW ? data[i - 1] : z, xv = hasE ? data[i + 1] : z;
      const nv = hasN ? data[i - nx] : z, sv = hasS ? data[i + nx] : z;
      const gx = ((xv === xv ? xv : z) - (wv === wv ? wv : z)) * (hasW && hasE ? inv2x : inv1x);
      const gy = ((nv === nv ? nv : z) - (sv === sv ? sv : z)) * iy;
      const dot = -gx * lx - gy * ly + lz;
      const v = dot > 0 ? Math.round(32 + 212 * dot / Math.sqrt(gx * gx + gy * gy + 1)) : 32;
      out[i] = v > 255 ? 255 : v < 1 ? 1 : v;
    }
  }
  return out;
}

const deflate = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
// One band, deflated strips, georeferenced by EPSG code
export async function geotiff(g, { byte = null, geographic = false } = {}) {
  const { nx, ny } = g, bpp = byte ? 1 : 4, rows = Math.max(1, Math.min(ny, Math.floor(1048576 / (nx * bpp)) || 1)), strips = [];
  for (let r = 0; r < ny; r += rows) {
    const n = Math.min(rows, ny - r) * nx;
    let raw;
    if (byte) raw = byte.subarray(r * nx, r * nx + n);
    else { const f = new Float32Array(n); for (let i = 0; i < n; i++) { const z = g.data[r * nx + i]; f[i] = z === z ? z : ND; } raw = new Uint8Array(f.buffer); }
    strips.push(deflate(raw));
    if (strips.length % 8 === 0) await Promise.all(strips);            // a few at a time, to limit memory
  }
  for (let i = 0; i < strips.length; i++) strips[i] = await strips[i];
  const keys = geographic ? [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, g.epsg] : [1, 1, 0, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, g.epsg, 3076, 0, 1, 9001];
  const nd = byte ? '0' : String(ND), size = { 2: 1, 3: 2, 4: 4, 12: 8 };
  const tags = [[256, 4, [nx]], [257, 4, [ny]], [258, 3, [bpp * 8]], [259, 3, [8]], [262, 3, [1]], [273, 4, strips.map(() => 0)], [277, 3, [1]], [278, 4, [rows]], [279, 4, strips.map(s => s.length)], [284, 3, [1]],
    [339, 3, [byte ? 1 : 3]], [33550, 12, [g.cx, g.cy, 0]], [33922, 12, [0, 0, 0, g.x0, g.y1, 0]], [34735, 3, keys], [42113, 2, [...nd + '\0'].map(c => c.charCodeAt(0))]];
  let extra = 8 + 2 + tags.length * 12 + 4;
  for (const t of tags) { const n = t[2].length * size[t[1]]; if (n > 4) { extra += extra % 2; t[3] = extra; extra += n; } }
  extra += (8 - extra % 8) % 8;
  let off = extra; for (let i = 0; i < strips.length; i++) { tags[5][2][i] = off; off += strips[i].length; }
  if (off > 4e9) throw new Error('The result is over 4 GB. Pick a bigger cell size.');
  const dv = new DataView(new ArrayBuffer(extra));
  dv.setUint16(0, 0x4949); dv.setUint16(2, 42, true); dv.setUint32(4, 8, true); dv.setUint16(8, tags.length, true);
  const put = (type, at, v) => type === 2 ? dv.setUint8(at, v) : type === 3 ? dv.setUint16(at, v, true) : type === 4 ? dv.setUint32(at, v, true) : dv.setFloat64(at, v, true);
  tags.forEach(([tag, type, vals, where], k) => {
    const at = 10 + k * 12; dv.setUint16(at, tag, true); dv.setUint16(at + 2, type, true); dv.setUint32(at + 4, vals.length, true);
    if (where) dv.setUint32(at + 8, where, true);
    vals.forEach((v, i) => put(type, (where || at + 8) + i * size[type], v));
  });
  return new Blob([dv.buffer, ...strips], { type: 'image/tiff' });
}
// Text built as bytes. Numbers are written digit by digit, which is many times faster than toFixed on millions of them.
export class Text {
  constructor() { this.parts = []; this.buf = new Uint8Array(1 << 20); this.n = 0; }
  room(k) { if (this.n + k > this.buf.length) { this.parts.push(this.buf.subarray(0, this.n)); this.buf = new Uint8Array(Math.max(1 << 20, k)); this.n = 0; } }
  str(s) {
    const L = s.length;
    if (L < 64) {                                             // short plain text, by far the most common
      this.room(L * 3);
      const b = this.buf, n = this.n; let i = 0;
      for (; i < L; i++) { const c = s.charCodeAt(i); if (c > 127) break; b[n + i] = c; }
      if (i === L) { this.n += L; return this; }
    }
    this.room(L * 3); this.n += enc.encodeInto(s, this.buf.subarray(this.n)).written; return this;
  }
  byte(c) { if (this.n === this.buf.length) this.room(1); this.buf[this.n++] = c; return this; }
  // Rounded to dp decimals. `trim` leaves out zeros at the end.
  num(v, dp, trim = false) {
    this.room(40);
    let k = Math.round(Math.abs(v) * P10[dp]);
    if (!(k < 9e15)) return this.str(trim ? String(v) : v.toFixed(dp));
    const b = this.buf; let d = dp;
    if (trim) while (d && k % 10 === 0) { k /= 10; d--; }
    if (v < 0 && k) b[this.n++] = 45;
    let whole = Math.floor(k / P10[d]), frac = k - whole * P10[d], len = 1;
    if (whole < 1e9 && frac < 1e9) {                         // integer steps
      let w = whole | 0, f = frac | 0;
      while (len < 10 && w >= P10[len]) len++;
      for (let i = this.n + len - 1; i >= this.n; i--) { const q = (w / 10) | 0; b[i] = 48 + w - q * 10; w = q; }
      this.n += len;
      if (d) { b[this.n] = 46; for (let i = this.n + d; i > this.n; i--) { const q = (f / 10) | 0; b[i] = 48 + f - q * 10; f = q; } this.n += d + 1; }
      return this;
    }
    while (len < 16 && whole >= P10[len]) len++;
    for (let i = this.n + len - 1; i >= this.n; i--) { const q = Math.floor(whole / 10); b[i] = 48 + whole - q * 10; whole = q; }
    this.n += len;
    if (d) {
      b[this.n] = 46;
      for (let i = this.n + d; i > this.n; i--) { const q = Math.floor(frac / 10); b[i] = 48 + frac - q * 10; frac = q; }
      this.n += d + 1;
    }
    return this;
  }
  blob(type) { return new Blob([...this.parts, this.buf.subarray(0, this.n)], { type }); }
}
const enc = new TextEncoder(), P10 = Array.from({ length: 17 }, (_, i) => 10 ** i);
export function ascGrid(g) {
  const dp = g.cx < 0.01 ? 9 : 3, t = new Text();
  t.str(`ncols ${g.nx}\r\nnrows ${g.ny}\r\nxllcorner ${g.x0.toFixed(dp)}\r\nyllcorner ${(g.y1 - g.ny * g.cy).toFixed(dp)}\r\ncellsize ${g.cx}\r\nNODATA_value ${ND}\r\n`);
  for (let r = 0; r < g.ny; r++) {
    for (let c = 0; c < g.nx; c++) { const z = g.data[r * g.nx + c]; if (c) t.byte(32); if (z === z) t.num(z, 3); else t.str(String(ND)); }
    t.str('\r\n');
  }
  return t.blob('text/plain');
}
export function xyzText(g) {
  const dp = g.cx < 0.01 ? 8 : 3, t = new Text().str('X,Y,Z\r\n');
  for (let r = 0; r < g.ny; r++) {
    const y = g.y1 - (r + 0.5) * g.cy;
    for (let c = 0; c < g.nx; c++) { const z = g.data[r * g.nx + c]; if (z === z) t.num(g.x0 + (c + 0.5) * g.cx, dp).byte(44).num(y, dp).byte(44).num(z, 3).byte(13).byte(10); }
  }
  return t.blob('text/plain');
}

// ---- vectors: [{ name, folder, desc, color, data, E, N, z, geoms: [{ type: 'point' | 'line' | 'poly', flat, holes }] }] ----
// Coordinates are flat arrays x, y, x, y, … A polygon's holes are arrays of the same kind.
const same = p => p.length > 3 && p[0] === p[p.length - 2] && p[1] === p[p.length - 1];
const closed = p => { if (same(p) || p.length < 2) return p; const q = new Float64Array(p.length + 2); q.set(p); q[p.length] = p[0]; q[p.length + 1] = p[1]; return q; };
const signed = p => { let a = 0; for (let i = 0; i + 3 < p.length; i += 2) a += (p[i + 2] - p[i]) * (p[i + 3] + p[i + 1]); return a; };   // > 0: clockwise
const turned = p => { const q = new Float64Array(p.length); for (let i = 0; i < p.length; i += 2) { q[i] = p[p.length - 2 - i]; q[i + 1] = p[p.length - 1 - i]; } return q; };
const ring = (p, clockwise) => { p = closed(p); return signed(p) > 0 === clockwise ? p : turned(p); };
const plain = v => /^-?(0|[1-9]\d{0,11})(\.\d{1,10})?$/.test(v);     // a number, not a code such as 007
// Fields that every export writes fresh. A file exported earlier carries old copies of them.
export const FRESH = /^(easting|northing|epsg|elevation_m|color)$/i;
const own = data => Object.entries(data || {}).filter(([k, v]) => !FRESH.test(k) && v != null && v !== '');

export function shapefile(type, recs, fields) {
  const code = { point: 1, line: 3, poly: 5 }[type], box = [Infinity, Infinity, -Infinity, -Infinity], body = [], shx = new DataView(new ArrayBuffer(recs.length * 8));
  const grow = (b, p) => { for (let i = 0; i < p.length; i += 2) { const x = p[i], y = p[i + 1]; if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; } };
  let off = 100;
  recs.forEach(({ parts }, i) => {
    const b = [Infinity, Infinity, -Infinity, -Infinity]; for (const p of parts) grow(b, p); grow(box, b);
    const n = parts.reduce((a, p) => a + p.length / 2, 0), len = type === 'point' ? 20 : 44 + parts.length * 4 + n * 16;
    const r = new DataView(new ArrayBuffer(8 + len)), rows = new Uint8Array(r.buffer);
    r.setInt32(0, i + 1); r.setInt32(4, len / 2); r.setInt32(8, code, true);
    if (type === 'point') { r.setFloat64(12, parts[0][0], true); r.setFloat64(20, parts[0][1], true); }
    else {
      b.forEach((v, k) => r.setFloat64(12 + k * 8, v, true));
      r.setInt32(44, parts.length, true); r.setInt32(48, n, true);
      let at = 52 + parts.length * 4, from = 0;
      parts.forEach((p, k) => { r.setInt32(52 + k * 4, from, true); from += p.length / 2; rows.set(new Uint8Array(Float64Array.from(p).buffer), at); at += p.length * 8; });
    }
    body.push(r); shx.setInt32(i * 8, off / 2); shx.setInt32(i * 8 + 4, len / 2); off += 8 + len;
  });
  if (off > 2147483000) throw new Error('The shapefile would be over 2 GB. Export fewer sites at once.');
  const head = len => { const h = new DataView(new ArrayBuffer(100)); h.setInt32(0, 9994); h.setInt32(24, len / 2); h.setInt32(28, 1000, true); h.setInt32(32, code, true); box.forEach((v, i) => h.setFloat64(36 + i * 8, v, true)); return h; };
  // attributes: dBASE, UTF-8 text up to 254 bytes, names up to 10 characters. Columns that hold only numbers become number fields.
  const used = new Set(), cut = (s, n) => { let b = enc.encode(s); if (b.length > n) { while (n > 0 && (b[n] & 0xc0) === 0x80) n--; b = b.slice(0, n); } return b; };
  const cols = fields.slice(0, 250).map(f => {
    const base = (String(f.name).normalize('NFKD').replace(/[^\w]+/g, '_').replace(/^_+/, '') || 'FIELD').slice(0, 10); let nm = base;
    for (let i = 1; used.has(nm.toUpperCase()); i++) nm = base.slice(0, 10 - String(i).length) + i;
    used.add(nm.toUpperCase());
    const text = recs.map(x => String(f.get(x) ?? '')), number = !f.text && text.some(Boolean) && text.every(t => !t || plain(t));
    const cells = text.map(t => cut(t, 254)), len = Math.max(1, ...cells.map(c => c.length));
    return { nm, cells, len, number, dp: number ? Math.max(0, ...text.map(t => (t.split('.')[1] || '').length)) : 0 };
  });
  for (const c of cols) if (c.number) c.len = Math.max(c.len, c.dp + 2);
  const rl = 1 + cols.reduce((a, c) => a + c.len, 0), hl = 33 + cols.length * 32, dbf = new Uint8Array(hl + rl * recs.length + 1).fill(32), dv = new DataView(dbf.buffer), now = new Date();
  dbf.fill(0, 0, hl); dbf.set([3, now.getFullYear() - 1900, now.getMonth() + 1, now.getDate()]); dv.setUint32(4, recs.length, true); dv.setUint16(8, hl, true); dv.setUint16(10, rl, true);
  cols.forEach((c, k) => { const at = 32 + k * 32; dbf.set(enc.encode(c.nm), at); dbf[at + 11] = c.number ? 78 : 67; dbf[at + 16] = c.len; dbf[at + 17] = c.dp; }); dbf[hl - 1] = 13;
  recs.forEach((_, i) => { let at = hl + i * rl + 1; for (const c of cols) { dbf.set(c.cells[i], c.number ? at + c.len - c.cells[i].length : at); at += c.len; } }); dbf[dbf.length - 1] = 26;
  return { shp: new Blob([head(off), ...body]), shx: new Blob([head(100 + recs.length * 8), shx]), dbf: new Blob([dbf]) };
}
export function dxf(feats, geographic) {
  const t = new Text(), dp = geographic ? 8 : 3, p = (...a) => { for (const v of a) t.str(v + '\r\n'); }, xy = (x, y, z) => { t.str('10\r\n').num(x, dp).str('\r\n20\r\n').num(y, dp).str(`\r\n30\r\n${z}\r\n`); };
  const clean = s => String(s || '').replace(/[\x00-\x1f]+/g, ' ').replace(/[^\x20-\x7e]/g, c => '\\U+' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')), layer = s => (String(s || 'SITES').normalize('NFKD').replace(/[^\w $-]+/g, '_').slice(0, 31) || 'SITES').toUpperCase();
  const names = [...new Set(feats.map(f => layer(f.folder)))], h = geographic ? 0.0001 : 2;
  p(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 0, 'ENDSEC', 0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, names.length);
  for (const n of names) p(0, 'LAYER', 2, n, 70, 0, 62, 7, 6, 'CONTINUOUS');
  p(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  for (const f of feats) {
    const l = layer(f.folder), z = (Number.isFinite(f.z) ? f.z : 0).toFixed(3);
    for (const g of f.geoms) {
      if (g.type === 'point') { p(0, 'POINT', 8, l); xy(g.flat[0], g.flat[1], z); }
      else for (const q of [g.flat, ...(g.holes || [])]) {
        const n = g.type === 'poly' && same(q) ? q.length - 2 : q.length, vertex = `0\r\nVERTEX\r\n8\r\n${l}\r\n`;
        p(0, 'POLYLINE', 8, l, 66, 1, 70, g.type === 'poly' ? 1 : 0, 10, 0, 20, 0, 30, 0);
        for (let i = 0; i < n; i += 2) { t.str(vertex); xy(q[i], q[i + 1], 0); }
        p(0, 'SEQEND', 8, l);
      }
    }
    if (f.name) { const [x, y] = f.geoms[0].flat; p(0, 'TEXT', 8, l); xy(x + h / 2, y + h / 2, z); p(40, h, 1, clean(f.name)); }
  }
  p(0, 'ENDSEC', 0, 'EOF');
  return t.blob('application/dxf');
}
export function geojson(feats) {
  const t = new Text().str('{"type":"FeatureCollection","features":[');
  const line = p => { t.byte(91); for (let i = 0; i < p.length; i += 2) { if (i) t.byte(44); t.byte(91).num(p[i], 7, true).byte(44).num(p[i + 1], 7, true).byte(93); } t.byte(93); };
  const shape = g => {
    if (g.type === 'point') t.str('{"type":"Point","coordinates":[').num(g.flat[0], 7, true).byte(44).num(g.flat[1], 7, true).str(']}');
    else if (g.type === 'line') { t.str('{"type":"LineString","coordinates":'); line(g.flat); t.byte(125); }
    else { t.str('{"type":"Polygon","coordinates":['); line(ring(g.flat, false)); for (const q of g.holes || []) { t.byte(44); line(ring(q, true)); } t.str(']}'); }
  };
  feats.forEach((f, k) => {
    const props = { ...Object.fromEntries(own(f.data)), name: f.name, folder: f.folder || undefined, description: f.desc || undefined, color: f.color || undefined, elevation_m: Number.isFinite(f.z) ? +f.z.toFixed(2) : undefined };
    t.str(`${k ? ',' : ''}\n{"type":"Feature","properties":${JSON.stringify(props)},"geometry":`);
    if (f.geoms.length === 1) shape(f.geoms[0]); else { t.str('{"type":"GeometryCollection","geometries":['); f.geoms.forEach((g, i) => { if (i) t.byte(44); shape(g); }); t.str(']}'); }
    t.byte(125);
  });
  return t.str('\n]}\n').blob('application/geo+json');
}
const xml = v => String(v ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
export function kml(feats, { title, epsg }) {
  const colour = f => f.color || (f.kind === 'line' ? '#e8603c' : f.kind === 'poly' ? '#4fd1c5' : '#3aa0e0');
  const abgr = hex => { const c = hex.replace('#', ''); return c.length === 6 ? 'ff' + c.slice(4, 6) + c.slice(2, 4) + c.slice(0, 2) : 'ffe0a03a'; };
  const palette = [...new Set(feats.map(colour))], t = new Text(), groups = new Map();
  t.str(`<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document><name>${xml(title)}</name>\n`);
  palette.forEach((c, i) => t.str(`<Style id="s${i}"><IconStyle><color>${abgr(c)}</color><scale>1.05</scale><Icon><href>http://maps.google.com/mapfiles/kml/paddle/wht-circle.png</href></Icon></IconStyle><LineStyle><color>${abgr(c)}</color><width>2.5</width></LineStyle><PolyStyle><color>44${abgr(c).slice(2)}</color></PolyStyle></Style>\n`));
  const coords = p => { t.str('<coordinates>'); for (let i = 0; i < p.length; i += 2) { if (i) t.byte(32); t.num(p[i], 7).byte(44).num(p[i + 1], 7).str(',0'); } t.str('</coordinates>'); };
  const shape = g => {
    if (g.type === 'point') { t.str('<Point><altitudeMode>clampToGround</altitudeMode>'); coords(g.flat); t.str('</Point>'); }
    else if (g.type === 'line') { t.str('<LineString><tessellate>1</tessellate>'); coords(g.flat); t.str('</LineString>'); }
    else {
      t.str('<Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing>'); coords(closed(g.flat)); t.str('</LinearRing></outerBoundaryIs>');
      for (const q of g.holes || []) { t.str('<innerBoundaryIs><LinearRing>'); coords(closed(q)); t.str('</LinearRing></innerBoundaryIs>'); }
      t.str('</Polygon>');
    }
  };
  for (const f of feats) (groups.get(f.folder || '') || groups.set(f.folder || '', []).get(f.folder || '')).push(f);
  for (const [folder, list] of groups) {
    if (folder) t.str(`<Folder><name>${xml(folder)}</name>\n`);
    for (const f of list) {
      const data = [];
      if (Number.isFinite(f.E)) data.push(['easting', f.E.toFixed(2)]);
      if (Number.isFinite(f.N)) data.push(['northing', f.N.toFixed(2)]);
      data.push(['epsg', epsg]);
      if (Number.isFinite(f.z)) data.push(['elevation_m', f.z.toFixed(2)]);
      if (f.color) data.push(['color', f.color]);
      data.push(...own(f.data));
      t.str(`<Placemark><name>${xml(f.name)}</name>${f.desc ? `<description>${xml(f.desc)}</description>` : ''}<styleUrl>#s${palette.indexOf(colour(f))}</styleUrl><ExtendedData>${data.map(([k, v]) => `<Data name="${xml(k)}"><value>${xml(v)}</value></Data>`).join('')}</ExtendedData>`);
      if (f.geoms.length > 1) t.str('<MultiGeometry>'); f.geoms.forEach(shape); if (f.geoms.length > 1) t.str('</MultiGeometry>');
      t.str('</Placemark>\n');
    }
    if (folder) t.str('</Folder>\n');
  }
  return t.str('</Document>\n</kml>\n').blob('application/vnd.google-earth.kml+xml');
}
export const csv = rows => new Blob(['\uFEFF' + rows.map(r => r.map(v => { const t = String(v ?? ''); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
export async function xlsx(rows, JSZip, sheet = 'Sites', numeric = new Set()) {
  numeric = new Set(numeric);
  if (rows.length > 1048576) throw new Error('Excel holds 1,048,576 rows. Use CSV instead.');
  // Columns that hold only numbers are saved as numbers. Excel takes at most 32,767 characters in a cell.
  rows[0].forEach((_, i) => { if (!numeric.has(i) && rows.some((r, j) => j && r[i] !== '' && r[i] != null) && rows.every((r, j) => !j || r[i] === '' || r[i] == null || plain(String(r[i])))) numeric.add(i); });
  const x = t => String(t ?? '').slice(0, 32767).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '');
  const col = i => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
  const body = rows.map((r, j) => `<row r="${j + 1}">${r.map((v, i) => v === '' || v == null ? '' : j && numeric.has(i) && Number.isFinite(+v) ? `<c r="${col(i)}${j + 1}"><v>${+v}</v></c>` : `<c r="${col(i)}${j + 1}"${j ? '' : ' s="1"'} t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`).join('')}</row>`).join('');
  const widths = rows[0].map((_, i) => Math.min(44, Math.max(9, ...rows.slice(0, 200).map(r => String(r[i] ?? '').length + 2))));
  const z = new Zip(JSZip), H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006';
  z.file('[Content_Types].xml', `${H}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`);
  z.file('_rels/.rels', `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  z.file('xl/workbook.xml', `${H}<workbook xmlns="${M}" xmlns:r="${R}"><sheets><sheet name="${x(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  z.file('xl/_rels/workbook.xml.rels', `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`);
  z.file('xl/styles.xml', `${H}<styleSheet xmlns="${M}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  z.file('xl/worksheets/sheet1.xml', `${H}<worksheet xmlns="${M}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData></worksheet>`);
  return z.blob('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

// ---- jobs: plain data in, [{ name, blob }] out ----
// Average blocks first when the new cells are much bigger, so no ground is skipped
function coarsen(g, cell) {
  const k = Math.floor(cell / Math.max(g.cx, g.cy) + 1e-6); if (k < 2) return g;
  const nx = Math.ceil(g.nx / k), ny = Math.ceil(g.ny / k), data = new Float32Array(nx * ny);
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) { let s = 0, n = 0; for (let j = r * k; j < Math.min(g.ny, (r + 1) * k); j++) for (let i = c * k; i < Math.min(g.nx, (c + 1) * k); i++) { const z = g.data[j * g.nx + i]; if (z === z) { s += z; n++; } } data[r * nx + c] = n ? s / n : NaN; }
  return { ...g, nx, ny, cx: g.cx * k, cy: g.cy * k, data };
}
async function overlayPng(gray, nx, ny) {
  const im = new ImageData(nx, ny), px = im.data;
  for (let i = 0; i < gray.length; i++) { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = gray[i]; px[i * 4 + 3] = gray[i] ? 255 : 0; }
  if (typeof OffscreenCanvas !== 'undefined') { const c = new OffscreenCanvas(nx, ny); c.getContext('2d').putImageData(im, 0, 0); return c.convertToBlob({ type: 'image/png' }); }
  const c = document.createElement('canvas'); c.width = nx; c.height = ny; c.getContext('2d').putImageData(im, 0, 0);
  return new Promise(done => c.toBlob(done, 'image/png'));
}
async function rasterJob({ grid: g, name, fmt, epsg, cell, sun }, { conv, def, JSZip }) {
  if (g.nd !== undefined) { const { data, nd } = g, out = new Float32Array(data.length); for (let i = 0; i < out.length; i++) { const v = data[i]; out[i] = v === nd || !(v > -1000) || v === Infinity ? NaN : v; } g = { ...g, data: out }; }
  const native = Math.max(g.cx, g.cy), ll = def(epsg).projName === 'longlat';
  cell = Math.max(cell, 0) || native;
  if (fmt === 'kmz') cell = Math.max(cell, Math.max(g.nx * g.cx, g.ny * g.cy) / 4096);
  if (fmt === 'asc' && ll) throw new Error('ASCII grids need metres. Pick a UTM or 10TM system.');
  if (epsg !== g.epsg || Math.abs(cell - native) > 1e-6 || (fmt === 'asc' && Math.abs(g.cx - g.cy) > 1e-9)) g = warp(coarsen(g, cell), { epsg, cell, geographic: ll, toDst: conv(g.epsg, epsg), toSrc: conv(epsg, g.epsg) });
  if (!g.data.some(z => z === z)) throw new Error('There are no heights to export here.');
  const prj = wktOf(def(epsg), epsg), tag = `${name}_${epsg === 4326 ? 'latlon' : epsg}`;
  if (fmt === 'tif') return [{ name: tag + '.tif', blob: await geotiff(g, { geographic: ll }) }];
  if (fmt === 'shade') return [{ name: tag + '_hillshade.tif', blob: await geotiff(g, { byte: hillshade(g, sun, ll), geographic: ll }) }];
  const z = new Zip(JSZip);
  if (fmt === 'kmz') {
    const f = v => v.toFixed(8);
    z.file('doc.kml', `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><GroundOverlay><name>${xml(name)}</name><Icon><href>hillshade.png</href></Icon><LatLonBox><north>${f(g.y1)}</north><south>${f(g.y1 - g.ny * g.cy)}</south><east>${f(g.x0 + g.nx * g.cx)}</east><west>${f(g.x0)}</west></LatLonBox></GroundOverlay></kml>`);
    z.file('hillshade.png', await overlayPng(hillshade(g, sun, true), g.nx, g.ny));
    return [{ name: name + '_hillshade.kmz', blob: await z.blob('application/vnd.google-earth.kmz', false) }];
  }
  z.file(`${tag}.${fmt}`, fmt === 'asc' ? ascGrid(g) : xyzText(g)); z.file(tag + '.prj', prj);         // text grids carry their projection beside them
  return [{ name: `${tag}_${fmt}.zip`, blob: await z.blob('application/zip') }];
}
async function sitesJob({ feats, rows, numeric, name, title, fmt, epsg, workEpsg }, { conv, def, JSZip }) {
  const file = async (ext, blob) => [{ name: `${name}.${ext}`, blob: await blob }];
  if (fmt === 'csv') return file('csv', csv(rows));
  if (fmt === 'xlsx') return file('xlsx', xlsx(rows, JSZip, 'Sites', new Set(numeric)));
  if (fmt === 'geojson') return file('geojson', geojson(feats));
  if (fmt === 'kml') return file('kml', kml(feats, { title, epsg: workEpsg }));
  const z = new Zip(JSZip);
  if (fmt === 'kmz') { z.file('doc.kml', kml(feats, { title, epsg: workEpsg })); return file('kmz', z.blob('application/vnd.google-earth.kmz')); }
  const to = conv(4326, epsg), move = p => { const q = new Float64Array(p.length); for (let i = 0; i < p.length; i += 2) { const r = to(p[i], p[i + 1]); q[i] = r[0]; q[i + 1] = r[1]; } return q; };
  const moved = feats.map(f => ({ ...f, geoms: f.geoms.map(g => ({ type: g.type, flat: move(g.flat), holes: (g.holes || []).map(move) })) }));
  if (fmt === 'dxf') return file('dxf', dxf(moved, def(epsg).projName === 'longlat'));
  const keys = [...new Set(feats.flatMap(f => own(f.data).map(([k]) => k)))];
  const hasFolder = feats.some(f => String(f.folder || '').trim() !== '');
  const fields = [
    { name: 'Name', text: true, get: f => f.name },
    ...(hasFolder ? [{ name: 'Folder', text: true, get: f => f.folder }] : []),
    { name: 'Notes', text: true, get: f => f.desc },
    { name: 'Elev_m', get: f => Number.isFinite(f.z) ? f.z.toFixed(2) : '' },
    ...keys.map(k => ({ name: k, get: f => f.data?.[k] })),
  ];
  for (const [type, suffix] of [['point', 'points'], ['line', 'lines'], ['poly', 'polygons']]) {
    const recs = [];
    for (const f of moved) {
      const gs = f.geoms.filter(g => g.type === type && g.flat.length); if (!gs.length) continue;
      if (type === 'point') for (const g of gs) recs.push({ ...f, parts: [g.flat] });
      else recs.push({ ...f, parts: gs.flatMap(g => type === 'line' ? [g.flat] : [ring(g.flat, true), ...g.holes.map(q => ring(q, false))]) });      // one record per site
    }
    if (!recs.length) continue;
    const s = shapefile(type, recs, fields), n = `${name}_${suffix}`;
    z.file(n + '.shp', s.shp); z.file(n + '.shx', s.shx); z.file(n + '.dbf', s.dbf); z.file(n + '.cpg', 'UTF-8'); z.file(n + '.prj', wktOf(def(epsg), epsg));
  }
  return file('zip', z.blob('application/zip'));
}
export function runJob(job, { proj4, JSZip }) {
  for (const [k, d] of Object.entries(job.defs || {})) if (!proj4.defs(k)) proj4.defs(k, d);
  const def = code => proj4.defs('EPSG:' + code), conv = (from, to) => { if (+from === +to) return (x, y) => [x, y]; const f = proj4('EPSG:' + from, 'EPSG:' + to); return (x, y) => f.forward([x, y]); };
  return (job.grid ? rasterJob : sitesJob)(job, { conv, def, JSZip });
}
