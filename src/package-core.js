// ======================================================================
//  .swp: one file with LiDAR, sites and photos (src/package-core.js). No page, no map: used by the page, by
//  package-worker.js and by the tests. The file is a zip whose parts are stored one after another, so that SlopeWalk can
//  read a single tile out of the middle without opening the rest. Named .zip, it opens anywhere: normal GeoTIFFs and a KMZ.
// ======================================================================
import { crc32, crc32Parts } from './zip.js';

export const FORMAT = 'slopewalk-package', VERSION = 1, MANIFEST = 'slopewalk.json', ND = -9999, TILE = 256;
const pack = async (bytes, how) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream(how))).arrayBuffer());

// ---- heights ----
// Keeps the cells whose middle lies inside the rings (even-odd, so holes are left out). Everything else becomes empty.
// g: { data, w, h, x0, y1, rx, ry }. Returns how many cells were taken out, and how many are left with a height.
export function mask(g, rings) {
  let out = 0, left = 0; const { data, w, h, x0, y1, rx, ry } = g, edges = [];
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] !== r[j][1]) edges.push([r[i], r[j]]);
  for (let row = 0; row < h; row++) {
    const y = y1 - (row + .5) * ry, xs = [];
    for (const [a, b] of edges) if (a[1] > y !== b[1] > y) xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
    xs.sort((p, q) => p - q);
    let c = 0, at = row * w;
    const empty = to => { for (; c < to; c++) if (data[at + c] !== ND) { data[at + c] = ND; out++; } };
    for (let k = 0; k + 1 < xs.length; k += 2) {
      empty(Math.max(0, Math.min(w, Math.ceil((xs[k] - x0) / rx - .5)))); const to = Math.max(c, Math.min(w, Math.ceil((xs[k + 1] - x0) / rx - .5)));
      for (; c < to; c++) if (data[at + c] !== ND) left++;
    }
    empty(w);
  }
  return { out, left };
}
// Where a tile lies: 'in' or 'out' of the rings, or 'edge' when a ring runs through it. h: { x0, y0, x1, y1 }
export function place(h, rings) {
  let odd = false; const X = (h.x0 + h.x1) / 2, Y = (h.y0 + h.y1) / 2;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [ax, ay] = r[j], [bx, by] = r[i];
    if (ay > Y !== by > Y && X < (bx - ax) * (Y - ay) / (by - ay) + ax) odd = !odd;
    if (Math.max(ax, bx) < h.x0 || Math.min(ax, bx) > h.x1 || Math.max(ay, by) < h.y0 || Math.min(ay, by) > h.y1) continue;
    const side = (x, y) => Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax)), s = side(h.x0, h.y0);
    if (!s || side(h.x1, h.y0) !== s || side(h.x0, h.y1) !== s || side(h.x1, h.y1) !== s) return 'edge';
  }
  return odd ? 'in' : 'out';
}
// Any raster as 32-bit heights with one value for "nothing here"
export function heights(src, nodata) {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) { const z = src[i]; out[i] = z === nodata || !(z > -1e5 && z < 1e5) ? ND : z; }
  return out;
}
// Half the cells each way; a cell is the mean of the heights under it
function half(data, w, h) {
  const W = Math.ceil(w / 2), H = Math.ceil(h / 2), out = new Float32Array(W * H);
  const w2 = w >> 1, h2 = h >> 1;
  for (let y = 0; y < h2; y++) {
    const r0 = (y << 1) * w, r1 = r0 + w, dst = y * W;
    for (let x = 0; x < w2; x++) {
      const c = x << 1;
      const a = data[r0 + c], b = data[r0 + c + 1], d = data[r1 + c], e = data[r1 + c + 1];
      let n = 0, sum = 0;
      if (a !== ND) { sum += a; n++; }
      if (b !== ND) { sum += b; n++; }
      if (d !== ND) { sum += d; n++; }
      if (e !== ND) { sum += e; n++; }
      out[dst + x] = n ? sum / n : ND;
    }
    if (W > w2) {
      const c = w2 << 1, a = data[r0 + c], d = data[r1 + c];
      let n = 0, sum = 0;
      if (a !== ND) { sum += a; n++; }
      if (d !== ND) { sum += d; n++; }
      out[dst + w2] = n ? sum / n : ND;
    }
  }
  if (H > h2) {
    const r0 = (h2 << 1) * w, dst = h2 * W;
    for (let x = 0; x < W; x++) {
      const c = x << 1, a = data[r0 + c], b = c + 1 < w ? data[r0 + c + 1] : ND;
      let n = 0, sum = 0;
      if (a !== ND) { sum += a; n++; }
      if (b !== ND) { sum += b; n++; }
      out[dst + x] = n ? sum / n : ND;
    }
  }
  return { data: out, w: W, h: H };
}
// Rounding to 1/128 m keeps every height within 4 mm and leaves far less to store
const round = data => { for (let i = 0; i < data.length; i++) if (data[i] !== ND) data[i] = Math.round(data[i] * 128) / 128; };

// A GeoTIFF in tiles of 256, deflated with the floating-point predictor, with smaller copies for zooming out
export async function geotiff(g, { small = false, withCrc = false } = {}) {
  if (small) round(g.data);
  const levels = [g]; while (Math.max(levels.at(-1).w, levels.at(-1).h) > TILE) { const l = levels.at(-1), n = half(l.data, l.w, l.h); round(n.data); levels.push(n); }
  let blank = null; const images = [];
  const fScratch = new Float32Array(TILE * TILE);
  for (const { data, w, h } of levels) {
    const across = Math.ceil(w / TILE), down = Math.ceil(h / TILE), total = across * down;
    const made = new Array(total);
    let next = 0;
    const conc = Math.min(16, total);
    await Promise.all(Array.from({ length: conc }, async () => {
      while (next < total) {
        const idx = next++;
        const ty = (idx / across) | 0, tx = idx - ty * across;
        const rows = Math.min(TILE, h - ty * TILE), cols = Math.min(TILE, w - tx * TILE);
        const partial = rows < TILE || cols < TILE;
        if (partial) fScratch.fill(ND);
        let any = false;
        for (let y = 0; y < rows; y++) {
          const from = (ty * TILE + y) * w + tx * TILE, to = y * TILE;
          const row = data.subarray(from, from + cols);
          fScratch.set(row, to);
          if (!any) { for (let c = 0; c < cols; c++) if (row[c] !== ND) { any = true; break; } }
        }
        if (any) {
          const pred = predict(fScratch);
          made[idx] = await pack(pred, 'deflate');
        } else {
          if (!blank) { if (!partial) fScratch.fill(ND); blank = pack(predict(fScratch), 'deflate'); }
          made[idx] = await blank;
        }
      }
    }));
    images.push({ w, h, made });
  }
  return assemble(images, g, withCrc);
}
function predict(f) {                                          // TIFF predictor 3: the bytes of a row in four planes, then differences
  const src = new Uint8Array(f.buffer), out = new Uint8Array(src.length), n = TILE * 4;
  for (let r = 0; r < TILE; r++) {
    const o = r * n, b0 = o, b1 = o + TILE, b2 = o + TILE * 2, b3 = o + TILE * 3;
    for (let i = 0, s = o; i < TILE; i++, s += 4) {
      out[b0 + i] = src[s + 3]; out[b1 + i] = src[s + 2]; out[b2 + i] = src[s + 1]; out[b3 + i] = src[s];
    }
    for (let i = n - 1; i > 0; i--) out[o + i] -= out[o + i - 1];
  }
  return out;
}
function assemble(images, g, withCrc = false) {
  const SIZE = { 2: 1, 3: 2, 4: 4, 12: 8 }, keys = [[1024, 1], [1025, g.point ? 2 : 1], [3072, g.epsg], [3076, 9001], ...(g.vertical ? [[4096, g.vertical]] : [])];
  const ifds = images.map(({ w, h, made }, i) => [
    ...(i ? [[254, 4, [1]]] : []), [256, 4, [w]], [257, 4, [h]], [258, 3, [32]], [259, 3, [8]], [262, 3, [1]], [277, 3, [1]], [317, 3, [3]], [322, 3, [TILE]], [323, 3, [TILE]],
    [324, 4, made.map(() => 0)], [325, 4, made.map(t => t.length)], [339, 3, [3]],
    ...(i ? [] : [[33550, 12, [g.rx, g.ry, 0]], [33922, 12, [0, 0, 0, g.x0, g.y1, 0]], [34735, 3, [1, 1, 0, keys.length, ...keys.flatMap(([k, v]) => [k, 0, 1, v])]]]),
    [42113, 2, [...ND + '\0'].map(c => c.charCodeAt(0))]]);
  let at = 8; const starts = [];
  for (const tags of ifds) { starts.push(at); at += 6 + tags.length * 12; for (const t of tags) { const n = t[2].length * SIZE[t[1]]; if (n > 4) { at += (8 - at % 8) % 8; t[3] = at; at += n; } } at += at % 2; }
  const head = at, body = [], put = new Map();
  images.forEach(({ made }, i) => { const off = ifds[i].find(t => t[0] === 324)[2]; made.forEach((t, k) => { if (!put.has(t)) { put.set(t, at); body.push(t); at += t.length; } off[k] = put.get(t); }); });
  const v = new DataView(new ArrayBuffer(head)), set = (type, p, x) => type === 2 ? v.setUint8(p, x) : type === 3 ? v.setUint16(p, x, true) : type === 4 ? v.setUint32(p, x, true) : v.setFloat64(p, x, true);
  v.setUint16(0, 0x4949); v.setUint16(2, 42, true); v.setUint32(4, 8, true);
  ifds.forEach((tags, i) => {
    let p = starts[i]; v.setUint16(p, tags.length, true); p += 2;
    for (const [tag, type, vals, where] of tags) { v.setUint16(p, tag, true); v.setUint16(p + 2, type, true); v.setUint32(p + 4, vals.length, true); if (where) v.setUint32(p + 8, where, true); vals.forEach((x, k) => set(type, (where || p + 8) + k * SIZE[type], x)); p += 12; }
    v.setUint32(p, starts[i + 1] || 0, true);
  });
  const blob = new Blob([v.buffer, ...body], { type: 'image/tiff' });
  if (!withCrc) return blob;
  return { blob, crc: crc32Parts([new Uint8Array(v.buffer), ...body]) };
}

// ---- the file: write ----
// sink.write(blob) gets the parts in order. Nothing is held back, so a package can be larger than the memory.
export class Writer {
  constructor(sink) { this.sink = sink; this.at = 0; this.list = []; this.names = new Set(); }
  async put(part) { await this.sink.write(part); this.at += part.size ?? part.byteLength; }
  // squeeze: for text. LiDAR and photos are already as small as they get, and must stay readable in place.
  async add(name, data, { squeeze = false, crc = null } = {}) {
    for (let i = 2, m = /^(.*?)(\.[^./]*)?$/.exec(name); this.names.has(name.toLowerCase()); i++) name = `${m[1]} (${i})${m[2] || ''}`;      // two names that Windows takes for one
    this.names.add(name.toLowerCase());
    let blob = data instanceof Blob ? data : new Blob([data]); const size = blob.size;
    if (crc === null) crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    if (squeeze) blob = new Blob([await pack(blob, 'deflate-raw')]);
    if (size >= 0xffffffff) throw new Error(`“${name}” is over 4 GB`);
    const e = { id: new TextEncoder().encode(name), crc, size, packed: blob.size, how: squeeze ? 8 : 0, at: this.at }, v = new DataView(new ArrayBuffer(30));
    v.setUint32(0, 0x04034b50, true); this.fields(v, 4, e); await this.put(new Blob([v.buffer, e.id])); await this.put(blob); this.list.push(e);
    return name;
  }
  fields(v, o, e) { v.setUint16(o, 20, true); v.setUint16(o + 2, 0x800, true); v.setUint16(o + 4, e.how, true); v.setUint32(o + 6, 0x5c210000, true); v.setUint32(o + 10, e.crc, true); v.setUint32(o + 14, e.packed, true); v.setUint32(o + 18, e.size, true); v.setUint16(o + 22, e.id.length, true); }
  async end() {
    const from = this.at, parts = [], n = this.list.length;
    for (const e of this.list) {
      const far = e.at >= 0xffffffff, v = new DataView(new ArrayBuffer(46)); v.setUint32(0, 0x02014b50, true); v.setUint16(4, 45, true); this.fields(v, 6, e);
      if (far) v.setUint16(6, 45, true);
      v.setUint16(30, far ? 12 : 0, true); v.setUint32(42, far ? 0xffffffff : e.at, true); parts.push(v.buffer, e.id);
      if (far) { const x = new DataView(new ArrayBuffer(12)); x.setUint16(0, 1, true); x.setUint16(2, 8, true); x.setBigUint64(4, BigInt(e.at), true); parts.push(x.buffer); }
    }
    await this.put(new Blob(parts)); const size = this.at - from, big = n >= 0xffff || from >= 0xffffffff;
    if (big) {
      const a = new DataView(new ArrayBuffer(76)), B = (o, x) => a.setBigUint64(o, BigInt(x), true);
      a.setUint32(0, 0x06064b50, true); B(4, 44); a.setUint16(12, 45, true); a.setUint16(14, 45, true); B(24, n); B(32, n); B(40, size); B(48, from);
      a.setUint32(56, 0x07064b50, true); B(64, from + size); a.setUint32(72, 1, true); await this.put(new Blob([a.buffer]));
    }
    const v = new DataView(new ArrayBuffer(22)); v.setUint32(0, 0x06054b50, true); v.setUint16(8, Math.min(n, 0xffff), true); v.setUint16(10, Math.min(n, 0xffff), true); v.setUint32(12, size, true); v.setUint32(16, big ? 0xffffffff : from, true);
    await this.put(new Blob([v.buffer]));
  }
}

// ---- the file: read ----
// Lists what is inside from the last bytes of the file. A part is read only when get(name) is asked for it.
export async function openZip(file) {
  const bytes = async (a, b) => new DataView(await file.slice(a, b).arrayBuffer()), bad = why => new Error(why);
  const tail0 = Math.max(0, file.size - 66000), tail = await bytes(tail0, file.size); let p = tail.byteLength - 22;
  while (p >= 0 && !(tail.getUint32(p, true) === 0x06054b50 && p + 22 + tail.getUint16(p + 20, true) === tail.byteLength)) p--;
  if (p < 0) throw bad('it is not complete. Copy or save it again.');
  let n = tail.getUint16(p + 10, true), size = tail.getUint32(p + 12, true), from = tail.getUint32(p + 16, true);
  if (p >= 20 && tail.getUint32(p - 20, true) === 0x07064b50) {
    const at = Number(tail.getBigUint64(p - 12, true)), v = await bytes(at, at + 56); if (v.byteLength < 56 || v.getUint32(0, true) !== 0x06064b50) throw bad('its list of contents is damaged');
    n = Number(v.getBigUint64(32, true)); size = Number(v.getBigUint64(40, true)); from = Number(v.getBigUint64(48, true));
  }
  if (from + size > file.size) throw bad('it is not complete. Copy or save it again.');
  const dir = await bytes(from, from + size), files = new Map(), text = new TextDecoder(); let o = 0;
  for (let i = 0; i < n; i++) {
    if (o + 46 > dir.byteLength || dir.getUint32(o, true) !== 0x02014b50) throw bad('its list of contents is damaged');
    const e = { how: dir.getUint16(o + 10, true), packed: dir.getUint32(o + 20, true), size: dir.getUint32(o + 24, true), at: dir.getUint32(o + 42, true) }, id = dir.getUint16(o + 28, true), ex = dir.getUint16(o + 30, true);
    const name = text.decode(new Uint8Array(dir.buffer, o + 46, id));
    for (let x = o + 46 + id; x + 4 <= o + 46 + id + ex;) {
      const kind = dir.getUint16(x, true), len = dir.getUint16(x + 2, true);
      if (kind === 1) { let y = x + 4; for (const k of ['size', 'packed', 'at']) if (e[k] === 0xffffffff) { e[k] = Number(dir.getBigUint64(y, true)); y += 8; } }
      x += 4 + len;
    }
    files.set(name, e); o += 46 + id + ex + dir.getUint16(o + 32, true);
  }
  async function get(name) {
    const e = files.get(name); if (!e) throw bad(`“${name}” is missing in it`);
    return e.blob ||= (async () => {
      const h = await bytes(e.at, e.at + 30); if (h.byteLength < 30 || h.getUint32(0, true) !== 0x04034b50) throw bad('it is damaged');
      const at = e.at + 30 + h.getUint16(26, true) + h.getUint16(28, true), part = file.slice(at, at + e.packed);
      if (part.size !== e.packed || e.how !== 0 && e.how !== 8) throw bad('it is damaged');
      return e.how ? new Response(part.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob() : part;
    })();
  }
  return { files, get };
}
// The parts of a name that Windows, macOS and zip programs all accept
export const safe = (name, or = 'LiDAR') => String(name).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 90) || or;

// ---- one LiDAR tile, start to end ----
// job: { file, rings (in the tile's coordinate system, or null), small, epsg (when the file does not say) }. Gives null when nothing of it is left.
const reach = (rings, ox, oy, rx, ry, W, H) => {              // the cells that can be inside, as [left, top, right, bottom], or null
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (const r of rings) for (const [x, y] of r) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
  const w = [Math.max(0, Math.floor((a - ox) / rx)), Math.max(0, Math.floor((oy - d) / ry)), Math.min(W, Math.ceil((c - ox) / rx)), Math.min(H, Math.ceil((oy - b) / ry))];
  return w[2] > w[0] && w[3] > w[1] ? w : null;
};
export async function makeTile({ file, rings, small, epsg, raster }, { GeoTIFF, rasterOf }) {
  let g, tidy = false;
  if (raster) {                                                // an ASC or XYZ file, read by the page
    const { w: W, h: H, x0, y1, rx, ry } = raster, win = rings ? reach(rings, x0, y1, rx, ry, W, H) : [0, 0, W, H]; if (!win) return null;
    const w = win[2] - win[0], h = win[3] - win[1], all = heights(raster.data, NaN), data = w === W ? all.slice(win[1] * W, win[3] * W) : new Float32Array(w * h);
    if (w !== W) for (let y = 0; y < h; y++) data.set(all.subarray((win[1] + y) * W + win[0], (win[1] + y) * W + win[2]), y * w);
    g = { data, w, h, x0: x0 + win[0] * rx, y1: y1 - win[1] * ry, rx, ry, epsg: raster.epsg || epsg };
  } else {
    const tiff = await GeoTIFF.fromBlob(file), img = await tiff.getImage(), [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution().map(Math.abs), geo = img.getGeoKeys() || {}, W = img.getWidth(), H = img.getHeight();
    const win = rings ? reach(rings, ox, oy, rx, ry, W, H) : [0, 0, W, H]; if (!win) return null;
    const whole = win[2] - win[0] === W && win[3] - win[1] === H;
    const comp = img.fileDirectory?.Compression ?? 1;
    // Already-compressed tiled/pyramided GeoTIFF with valid CRS and no crop/rounding: copy verbatim without decoding or recompressing
    if (!rings && !small && whole && !!geo.ProjectedCSTypeGeoKey && comp !== 1 && (await tiff.getImageCount()) > 1) {
      const blob = file.slice(0, file.size, 'image/tiff');
      return { blob, crc: crc32(new Uint8Array(await blob.arrayBuffer())), x0: ox, y0: oy - H * ry, x1: ox + W * rx, y1: oy, epsg: geo.ProjectedCSTypeGeoKey };
    }
    g = { data: heights(await rasterOf(img, file, whole ? null : win), img.getGDALNoData()), w: win[2] - win[0], h: win[3] - win[1], x0: ox + win[0] * rx, y1: oy - win[1] * ry, rx, ry,
      epsg: geo.ProjectedCSTypeGeoKey || epsg, point: geo.GTRasterTypeGeoKey === 2, vertical: Number.isInteger(geo.VerticalCSTypeGeoKey) && geo.VerticalCSTypeGeoKey < 65536 ? geo.VerticalCSTypeGeoKey : 0 };
    tidy = whole && !!geo.ProjectedCSTypeGeoKey && await tiff.getImageCount() > 1;
  }
  if (rings) { const m = mask(g, rings); if (!m.left) return null; if (m.out) tidy = false; } else {
    let any = false; for (let i = 0; i < g.data.length; i++) if (g.data[i] !== ND) { any = true; break; }
    if (!any) return null;
  }
  let { blob, crc } = await geotiff(g, { small, withCrc: true });
  if (tidy && !small && file.size <= blob.size) {
    blob = file.slice(0, file.size, 'image/tiff');              // the original is already the smaller one
    crc = crc32(new Uint8Array(await blob.arrayBuffer()));
  }
  return { blob, crc, x0: g.x0, y0: g.y1 - g.h * g.ry, x1: g.x0 + g.w * g.rx, y1: g.y1, epsg: g.epsg };
}
