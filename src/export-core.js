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
  const out = new Float32Array(nx * ny), S = 16, invS = 1 / S, bw = Math.ceil(nx / S) + 1;
  const gnx = g.nx, gny = g.ny, gx0 = g.x0, gy1 = g.y1, invCx = 1 / g.cx, invCy = 1 / g.cy, gd = g.data;
  const maxC = gnx - 2, maxR = gny - 2, maxC1 = gnx - 1, maxR1 = gny - 1;
  // exact conversion on a 16-cell lattice, linear in between (zero inner closures)
  let top = null;
  const line = r => { const a = new Float64Array(bw * 2); for (let k = 0; k < bw; k++) { const p = toSrc(X0 + (k * S + 0.5) * dx, Y1 - (r + 0.5) * dy); a[k * 2] = p[0]; a[k * 2 + 1] = p[1]; } return a; };
  for (let r0 = 0; r0 < ny; r0 += S) {
    top = top || line(r0); const bot = line(r0 + S);
    const rEnd = Math.min(ny, r0 + S);
    for (let r = r0; r < rEnd; r++) {
      const fr = (r - r0) * invS, fr1 = 1 - fr, dstRow = r * nx;
      let c = 0;
      for (let k = 0; c < nx; k++) {
        const j = k * 2, cEnd = Math.min(nx, c + S);
        const sxL = top[j] * fr1 + bot[j] * fr, sxR = top[j + 2] * fr1 + bot[j + 2] * fr;
        const syL = top[j + 1] * fr1 + bot[j + 1] * fr, syR = top[j + 3] * fr1 + bot[j + 3] * fr;
        const dsx = (sxR - sxL) * invS, dsy = (syR - syL) * invS;
        for (let t = 0; c < cEnd; c++, t++) {
          const u = (sxL + dsx * t - gx0) * invCx - 0.5, v = (gy1 - (syL + dsy * t)) * invCy - 0.5;
          if (u < -0.5 || v < -0.5 || u > gnx - 0.5 || v > gny - 0.5) { out[dstRow + c] = NaN; continue; }
          let cc = Math.floor(u), rr = Math.floor(v);
          if (cc < 0) cc = 0; else if (cc > maxC) cc = maxC;
          if (rr < 0) rr = 0; else if (rr > maxR) rr = maxR;
          const fu = u - cc, fv = v - rr, idx = rr * gnx + cc;
          const z = (gd[idx] * (1 - fu) + gd[idx + 1] * fu) * (1 - fv) + (gd[idx + gnx] * (1 - fu) + gd[idx + gnx + 1] * fu) * fv;
          if (z === z) { out[dstRow + c] = z; }
          else {
            let rc = Math.round(u), rrr = Math.round(v);
            if (rc < 0) rc = 0; else if (rc > maxC1) rc = maxC1;
            if (rrr < 0) rrr = 0; else if (rrr > maxR1) rrr = maxR1;
            out[dstRow + c] = gd[rrr * gnx + rc];
          }
        }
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
  const cLast = nx - 1;
  for (let r = 0; r < ny; r++) {
    const ro = r * nx, hasN = r > 0, hasS = r < ny - 1, iy = hasN && hasS ? inv2y : inv1y;
    const rN = hasN ? ro - nx : ro, rS = hasS ? ro + nx : ro;
    // Left border c = 0
    if (nx > 0) {
      const z = data[ro];
      if (z === z) {
        const xv = cLast > 0 ? data[ro + 1] : z, nv = data[rN], sv = data[rS];
        const gx = ((xv === xv ? xv : z) - z) * inv1x, gy = ((nv === nv ? nv : z) - (sv === sv ? sv : z)) * iy;
        const dot = -gx * lx - gy * ly + lz;
        const v = dot > 0 ? Math.round(32 + 212 * dot / Math.sqrt(gx * gx + gy * gy + 1)) : 32;
        out[ro] = v > 255 ? 255 : v < 1 ? 1 : v;
      }
    }
    // Interior columns: zero bounds ternaries
    for (let c = 1; c < cLast; c++) {
      const i = ro + c, z = data[i]; if (z !== z) continue;
      let wv = data[i - 1], xv = data[i + 1], nv = data[rN + c], sv = data[rS + c];
      if (wv !== wv) wv = z; if (xv !== xv) xv = z; if (nv !== nv) nv = z; if (sv !== sv) sv = z;
      const gx = (xv - wv) * inv2x, gy = (nv - sv) * inv2y;
      const dot = -gx * lx - gy * ly + lz;
      const v = dot > 0 ? (32.5 + 212 * dot / Math.sqrt(gx * gx + gy * gy + 1)) | 0 : 32;
      out[i] = v > 255 ? 255 : v < 1 ? 1 : v;
    }
    // Right border c = cLast
    if (cLast > 0) {
      const i = ro + cLast, z = data[i];
      if (z === z) {
        const wv = data[i - 1], nv = data[rN + cLast], sv = data[rS + cLast];
        const gx = (z - (wv === wv ? wv : z)) * inv1x, gy = ((nv === nv ? nv : z) - (sv === sv ? sv : z)) * iy;
        const dot = -gx * lx - gy * ly + lz;
        const v = dot > 0 ? Math.round(32 + 212 * dot / Math.sqrt(gx * gx + gy * gy + 1)) : 32;
        out[i] = v > 255 ? 255 : v < 1 ? 1 : v;
      }
    }
  }
  return out;
}

const deflate = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
// TIFF floating-point predictor 3 for a strip of `stripRows` rows of `nx` Float32s (faster deflate + ~40% smaller file)
function predictFloatStrip(f, nx, stripRows) {
  const src = new Uint8Array(f.buffer, f.byteOffset, nx * stripRows * 4);
  const out = new Uint8Array(src.length), rowBytes = nx * 4;
  for (let r = 0; r < stripRows; r++) {
    const o = r * rowBytes, b0 = o, b1 = o + nx, b2 = o + nx * 2, b3 = o + nx * 3;
    for (let i = 0, s = o; i < nx; i++, s += 4) {
      out[b0 + i] = src[s + 3]; out[b1 + i] = src[s + 2]; out[b2 + i] = src[s + 1]; out[b3 + i] = src[s];
    }
    for (let i = rowBytes - 1; i > 0; i--) out[o + i] -= out[o + i - 1];
  }
  return out;
}
// One band, deflated strips, georeferenced by EPSG code (256 KB strips pipelined 16-way across native zlib threads; Predictor 3 for Float32)
export async function geotiff(g, { byte = null, geographic = false } = {}) {
  const { nx, ny } = g, bpp = byte ? 1 : 4, rows = Math.max(1, Math.min(ny, Math.floor(262144 / (nx * bpp)) || 1));
  const total = Math.ceil(ny / rows), strips = new Array(total);
  let next = 0;
  const conc = Math.min(16, total);
  await Promise.all(Array.from({ length: conc }, async () => {
    while (next < total) {
      const idx = next++, r = idx * rows, sr = Math.min(rows, ny - r), n = sr * nx, off = r * nx;
      let raw;
      if (byte) raw = byte.subarray(off, off + n);
      else {
        const f = new Float32Array(n), d = g.data;
        for (let i = 0; i < n; i++) { const z = d[off + i]; f[i] = z === z ? z : ND; }
        raw = predictFloatStrip(f, nx, sr);
      }
      strips[idx] = await deflate(raw);
    }
  }));
  const keys = geographic ? [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, g.epsg] : [1, 1, 0, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, g.epsg, 3076, 0, 1, 9001];
  const nd = byte ? '0' : String(ND), size = { 2: 1, 3: 2, 4: 4, 12: 8 };
  const tags = [[256, 4, [nx]], [257, 4, [ny]], [258, 3, [bpp * 8]], [259, 3, [8]], [262, 3, [1]], [273, 4, strips.map(() => 0)], [277, 3, [1]], [278, 4, [rows]], [279, 4, strips.map(s => s.length)], [284, 3, [1]],
    ...(!byte ? [[317, 3, [3]]] : []),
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
  raw(u8) { this.room(u8.length); this.buf.set(u8, this.n); this.n += u8.length; return this; }
  bytes() {
    if (!this.parts.length) return this.buf.subarray(0, this.n);
    let len = this.n; for (let i = 0; i < this.parts.length; i++) len += this.parts[i].length;
    const out = new Uint8Array(len); let at = 0;
    for (let i = 0; i < this.parts.length; i++) { out.set(this.parts[i], at); at += this.parts[i].length; }
    out.set(this.buf.subarray(0, this.n), at);
    return out;
  }
  blob(type) { return new Blob([...this.parts, this.buf.subarray(0, this.n)], { type }); }
}
const enc = new TextEncoder(), P10 = Array.from({ length: 17 }, (_, i) => 10 ** i);
export function ascGrid(g) {
  const dp = g.cx < 0.01 ? 9 : 3, t = new Text(), ndStr = String(ND), { nx, ny, data } = g;
  t.str(`ncols ${nx}\r\nnrows ${ny}\r\nxllcorner ${g.x0.toFixed(dp)}\r\nyllcorner ${(g.y1 - ny * g.cy).toFixed(dp)}\r\ncellsize ${g.cx}\r\nNODATA_value ${ND}\r\n`);
  for (let r = 0; r < ny; r++) {
    const ro = r * nx;
    for (let c = 0; c < nx; c++) { const z = data[ro + c]; if (c) t.byte(32); if (z === z) t.num(z, 3); else t.str(ndStr); }
    t.byte(13).byte(10);
  }
  return t.blob('text/plain');
}
export function xyzText(g) {
  const dp = g.cx < 0.01 ? 8 : 3, t = new Text().str('X,Y,Z\r\n'), { nx, ny, x0, y1, cx, cy, data } = g;
  const xStr = new Array(nx);
  for (let c = 0; c < nx; c++) xStr[c] = (x0 + (c + 0.5) * cx).toFixed(dp) + ',';
  for (let r = 0; r < ny; r++) {
    const yStr = (y1 - (r + 0.5) * cy).toFixed(dp) + ',', ro = r * nx;
    for (let c = 0; c < nx; c++) {
      const z = data[ro + c];
      if (z === z) t.str(xStr[c]).str(yStr).num(z, 3).byte(13).byte(10);
    }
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
  const code = { point: 1, line: 3, poly: 5 }[type], box = [Infinity, Infinity, -Infinity, -Infinity], shx = new DataView(new ArrayBuffer(recs.length * 8));
  const grow = (b, p) => { for (let i = 0; i < p.length; i += 2) { const x = p[i], y = p[i + 1]; if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; } };
  let totalBytes = 100;
  const lens = new Int32Array(recs.length);
  for (let i = 0; i < recs.length; i++) {
    const parts = recs[i].parts;
    let n = 0;
    if (type !== 'point') for (let k = 0; k < parts.length; k++) n += parts[k].length >> 1;
    const len = type === 'point' ? 20 : 44 + parts.length * 4 + n * 16;
    lens[i] = len;
    totalBytes += 8 + len;
  }
  if (totalBytes > 2147483000) throw new Error('The shapefile would be over 2 GB. Export fewer sites at once.');
  const shpBuf = new ArrayBuffer(totalBytes), r = new DataView(shpBuf), rows = new Uint8Array(shpBuf);
  let off = 100;
  for (let i = 0; i < recs.length; i++) {
    const parts = recs[i].parts, len = lens[i];
    r.setInt32(off, i + 1); r.setInt32(off + 4, len >> 1); r.setInt32(off + 8, code, true);
    if (type === 'point') {
      const x = parts[0][0], y = parts[0][1];
      if (x < box[0]) box[0] = x; if (y < box[1]) box[1] = y; if (x > box[2]) box[2] = x; if (y > box[3]) box[3] = y;
      r.setFloat64(off + 12, x, true); r.setFloat64(off + 20, y, true);
    } else {
      const b = [Infinity, Infinity, -Infinity, -Infinity];
      let n = 0;
      for (let k = 0; k < parts.length; k++) { grow(b, parts[k]); n += parts[k].length >> 1; }
      grow(box, b);
      r.setFloat64(off + 12, b[0], true); r.setFloat64(off + 20, b[1], true); r.setFloat64(off + 28, b[2], true); r.setFloat64(off + 36, b[3], true);
      r.setInt32(off + 44, parts.length, true); r.setInt32(off + 48, n, true);
      let at = off + 52 + parts.length * 4, from = 0;
      for (let k = 0; k < parts.length; k++) {
        const p = parts[k];
        r.setInt32(off + 52 + k * 4, from, true); from += p.length >> 1;
        const f64 = p instanceof Float64Array ? p : Float64Array.from(p);
        rows.set(new Uint8Array(f64.buffer, f64.byteOffset, f64.byteLength), at);
        at += p.length * 8;
      }
    }
    shx.setInt32(i * 8, off >> 1); shx.setInt32(i * 8 + 4, len >> 1);
    off += 8 + len;
  }
  const writeHead = (dv, len) => { dv.setInt32(0, 9994); dv.setInt32(24, len >> 1); dv.setInt32(28, 1000, true); dv.setInt32(32, code, true); for (let i = 0; i < 4; i++) dv.setFloat64(36 + i * 8, box[i], true); };
  writeHead(r, off);
  const shxHead = new DataView(new ArrayBuffer(100)); writeHead(shxHead, 100 + recs.length * 8);
  // attributes: dBASE, UTF-8 text up to 254 bytes, names up to 10 characters. Columns that hold only numbers become number fields.
  const used = new Set(), cut = (s, n) => { let b = enc.encode(s); if (b.length > n) { while (n > 0 && (b[n] & 0xc0) === 0x80) n--; b = b.slice(0, n); } return b; };
  const cols = fields.slice(0, 250).map(f => {
    const base = (String(f.name).normalize('NFKD').replace(/[^\w]+/g, '_').replace(/^_+/, '') || 'FIELD').slice(0, 10); let nm = base;
    for (let i = 1; used.has(nm.toUpperCase()); i++) nm = base.slice(0, 10 - String(i).length) + i;
    used.add(nm.toUpperCase());
    const nRecs = recs.length, text = new Array(nRecs);
    let anyVal = false, allNum = !f.text, maxLen = 1, maxDp = 0, asciiOnly = true;
    for (let i = 0; i < nRecs; i++) {
      const raw = f.get(recs[i]);
      const t = raw == null ? '' : String(raw);
      text[i] = t;
      if (t) {
        anyVal = true;
        if (allNum) {
          if (!plain(t)) allNum = false;
          else { const dot = t.indexOf('.'); if (dot >= 0) { const dp = t.length - dot - 1; if (dp > maxDp) maxDp = dp; } }
        }
        if (asciiOnly) {
          const tl = t.length;
          if (tl > maxLen) maxLen = tl > 254 ? 254 : tl;
          for (let j = 0; j < tl; j++) if (t.charCodeAt(j) > 127) { asciiOnly = false; break; }
        }
      }
    }
    const number = allNum && anyVal;
    if (asciiOnly) return { nm, text, cells: null, len: number ? Math.max(maxLen, maxDp + 2) : maxLen, number, dp: number ? maxDp : 0 };
    const cells = text.map(t => cut(t, 254));
    let len = 1; for (let i = 0; i < cells.length; i++) if (cells[i].length > len) len = cells[i].length;
    return { nm, text: null, cells, len: number ? Math.max(len, maxDp + 2) : len, number, dp: number ? maxDp : 0 };
  });
  const rl = 1 + cols.reduce((a, c) => a + c.len, 0), hl = 33 + cols.length * 32, dbf = new Uint8Array(hl + rl * recs.length + 1).fill(32), dv = new DataView(dbf.buffer), now = new Date();
  dbf.fill(0, 0, hl); dbf.set([3, now.getFullYear() - 1900, now.getMonth() + 1, now.getDate()]); dv.setUint32(4, recs.length, true); dv.setUint16(8, hl, true); dv.setUint16(10, rl, true);
  cols.forEach((c, k) => { const at = 32 + k * 32; dbf.set(enc.encode(c.nm), at); dbf[at + 11] = c.number ? 78 : 67; dbf[at + 16] = c.len; dbf[at + 17] = c.dp; }); dbf[hl - 1] = 13;
  for (let i = 0; i < recs.length; i++) {
    let at = hl + i * rl + 1;
    for (let k = 0; k < cols.length; k++) {
      const c = cols[k];
      if (c.cells) { const b = c.cells[i]; dbf.set(b, c.number ? at + c.len - b.length : at); }
      else {
        const t = c.text[i], tl = t.length < 254 ? t.length : 254;
        const dst = c.number ? at + c.len - tl : at;
        for (let j = 0; j < tl; j++) dbf[dst + j] = t.charCodeAt(j);
      }
      at += c.len;
    }
  }
  dbf[dbf.length - 1] = 26;
  return { shp: new Blob([shpBuf]), shx: new Blob([shxHead, shx]), dbf: new Blob([dbf]) };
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
  const JBAD = /["\\\x00-\x1f]/;
  const jstr = s => {
    const v = String(s);
    if (!JBAD.test(v)) { t.byte(34).str(v).byte(34); return; }
    t.str(JSON.stringify(v));
  };
  for (let k = 0; k < feats.length; k++) {
    const f = feats[k];
    t.str(k ? ',\n{"type":"Feature","properties":{' : '\n{"type":"Feature","properties":{');
    let sep = false;
    const kv = (key, val) => { if (sep) t.byte(44); sep = true; jstr(key); t.byte(58); jstr(val); };
    if (f.data) {
      for (const dk in f.data) {
        const dv = f.data[dk];
        if (dv == null || dv === '' || FRESH.test(dk)) continue;
        if (sep) t.byte(44); sep = true;
        jstr(dk); t.byte(58);
        if (typeof dv === 'string') jstr(dv);
        else if (typeof dv === 'number' && Number.isFinite(dv)) t.str(String(dv));
        else if (typeof dv === 'boolean') t.str(dv ? 'true' : 'false');
        else t.str(JSON.stringify(dv));
      }
    }
    if (f.name !== undefined) kv('name', f.name);
    if (f.folder) kv('folder', f.folder);
    if (f.desc) kv('description', f.desc);
    if (f.color) kv('color', f.color);
    if (Number.isFinite(f.z)) { if (sep) t.byte(44); sep = true; t.str('"elevation_m":').num(f.z, 2, true); }
    t.str('},"geometry":');
    if (f.geoms.length === 1) shape(f.geoms[0]); else { t.str('{"type":"GeometryCollection","geometries":['); f.geoms.forEach((g, i) => { if (i) t.byte(44); shape(g); }); t.str(']}'); }
    t.byte(125);
  }
  return t.str('\n]}\n').blob('application/geo+json');
}
const XML_BAD = /[<>&'"\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/;
const XML_MAP = { '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' };
const xml = v => { const s = String(v ?? ''); return XML_BAD.test(s) ? s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/[<>&'"]/g, c => XML_MAP[c]) : s; };
export function kml(feats, { title, epsg }) {
  const colour = f => f.color || (f.kind === 'line' ? '#e8603c' : f.kind === 'poly' ? '#4fd1c5' : '#3aa0e0');
  const abgr = hex => { const c = hex.replace('#', ''); return c.length === 6 ? 'ff' + c.slice(4, 6) + c.slice(2, 4) + c.slice(0, 2) : 'ffe0a03a'; };
  const palette = [], palIdx = new Map(), t = new Text(), groups = new Map();
  for (let i = 0; i < feats.length; i++) { const c = colour(feats[i]); if (!palIdx.has(c)) { palIdx.set(c, palette.length); palette.push(c); } }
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
  const epsgTag = `<Data name="epsg"><value>${xml(epsg)}</value></Data>`;
  for (const f of feats) { const k = f.folder || ''; let arr = groups.get(k); if (!arr) { arr = []; groups.set(k, arr); } arr.push(f); }
  for (const [folder, list] of groups) {
    if (folder) t.str('<Folder><name>').str(xml(folder)).str('</name>\n');
    for (let li = 0; li < list.length; li++) {
      const f = list[li];
      t.str('<Placemark><name>').str(xml(f.name)).str('</name>');
      if (f.desc) t.str('<description>').str(xml(f.desc)).str('</description>');
      t.str('<styleUrl>#s').num(palIdx.get(colour(f)), 0).str('</styleUrl><ExtendedData>');
      if (Number.isFinite(f.E)) t.str('<Data name="easting"><value>').num(f.E, 2).str('</value></Data>');
      if (Number.isFinite(f.N)) t.str('<Data name="northing"><value>').num(f.N, 2).str('</value></Data>');
      t.str(epsgTag);
      if (Number.isFinite(f.z)) t.str('<Data name="elevation_m"><value>').num(f.z, 2).str('</value></Data>');
      if (f.color) t.str('<Data name="color"><value>').str(xml(f.color)).str('</value></Data>');
      if (f.data) {
        for (const k in f.data) {
          const v = f.data[k];
          if (v == null || v === '' || FRESH.test(k)) continue;
          t.str('<Data name="').str(xml(k)).str('"><value>').str(xml(v)).str('</value></Data>');
        }
      }
      t.str('</ExtendedData>');
      if (f.geoms.length > 1) t.str('<MultiGeometry>'); f.geoms.forEach(shape); if (f.geoms.length > 1) t.str('</MultiGeometry>');
      t.str('</Placemark>\n');
    }
    if (folder) t.str('</Folder>\n');
  }
  return t.str('</Document>\n</kml>\n').blob('application/vnd.google-earth.kml+xml');
}
const CSV_Q = /[",\r\n]/;
export function csv(rows) {
  const t = new Text();
  t.byte(0xef).byte(0xbb).byte(0xbf);
  for (let j = 0; j < rows.length; j++) {
    const r = rows[j];
    for (let i = 0; i < r.length; i++) {
      if (i) t.byte(44);
      const raw = r[i];
      if (raw == null || raw === '') continue;
      const s = typeof raw === 'string' ? raw : String(raw);
      if (CSV_Q.test(s)) t.byte(34).str(s.replace(/"/g, '""')).byte(34);
      else t.str(s);
    }
    t.byte(13).byte(10);
  }
  return t.blob('text/csv;charset=utf-8');
}
export async function xlsx(rows, JSZip, sheet = 'Sites', numeric = new Set()) {
  numeric = new Set(numeric);
  if (rows.length > 1048576) throw new Error('Excel holds 1,048,576 rows. Use CSV instead.');
  // Columns that hold only numbers are saved as numbers. Excel takes at most 32,767 characters in a cell.
  const nCols = rows[0].length, nRows = rows.length;
  for (let i = 0; i < nCols; i++) {
    if (numeric.has(i)) continue;
    let any = false, ok = true;
    for (let j = 1; j < nRows; j++) {
      const v = rows[j][i];
      if (v === '' || v == null) continue;
      any = true;
      if (!plain(String(v))) { ok = false; break; }
    }
    if (any && ok) numeric.add(i);
  }
  const x = t => {
    const s = String(t ?? '');
    const cut = s.length > 32767 ? s.slice(0, 32767) : s;
    return XML_BAD.test(cut) ? cut.replace(/[<>&"]/g, c => XML_MAP[c]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '') : cut;
  };
  const colName = i => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
  const cols = Array.from({ length: nCols }, (_, i) => colName(i));
  const isNum = Array.from({ length: nCols }, (_, i) => numeric.has(i));
  const widths = rows[0].map((_, i) => Math.min(44, Math.max(9, ...rows.slice(0, 200).map(r => String(r[i] ?? '').length + 2))));
  const H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006';
  const sh = new Text();
  sh.str(`${H}<worksheet xmlns="${M}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>`);
  for (let i = 0; i < nCols; i++) sh.str(`<col min="${i + 1}" max="${i + 1}" width="${widths[i]}" customWidth="1"/>`);
  sh.str('</cols><sheetData>');
  for (let j = 0; j < nRows; j++) {
    const r = rows[j], rn = String(j + 1);
    sh.str(`<row r="${rn}">`);
    for (let i = 0; i < r.length; i++) {
      const v = r[i];
      if (v === '' || v == null) continue;
      if (j && isNum[i]) {
        const nv = +v;
        if (Number.isFinite(nv)) { sh.str(`<c r="${cols[i]}${rn}"><v>${nv}</v></c>`); continue; }
      }
      sh.str(j ? `<c r="${cols[i]}${rn}" t="inlineStr"><is><t xml:space="preserve">` : `<c r="${cols[i]}${rn}" s="1" t="inlineStr"><is><t xml:space="preserve">`).str(x(v)).str('</t></is></c>');
    }
    sh.str('</row>');
  }
  sh.str('</sheetData></worksheet>');
  const z = new Zip(JSZip);
  z.file('[Content_Types].xml', `${H}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`);
  z.file('_rels/.rels', `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  z.file('xl/workbook.xml', `${H}<workbook xmlns="${M}" xmlns:r="${R}"><sheets><sheet name="${x(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  z.file('xl/_rels/workbook.xml.rels', `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`);
  z.file('xl/styles.xml', `${H}<styleSheet xmlns="${M}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  z.file('xl/worksheets/sheet1.xml', sh.bytes());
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
