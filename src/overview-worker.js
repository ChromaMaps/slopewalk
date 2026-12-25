// LiDAR file reading away from the page: tile headers, and a coarse grid of heights from uncompressed GeoTIFFs.

// Bounds and coordinate system from the first directory of a GeoTIFF, in two or three small reads.
// Returns null for anything unusual, and the page then uses its full reader.
async function header(file) {
  const read = async (at, n) => new DataView(await file.slice(at, Math.min(file.size, at + n)).arrayBuffer());
  let win = await read(0, 8192), base = 0;
  const bom = win.getUint16(0);
  if (bom !== 0x4949 && bom !== 0x4d4d) return null;
  const le = bom === 0x4949;
  if (win.getUint16(2, le) !== 42) return null;                      // BigTIFF
  const has = (at, n) => at >= base && at + n <= base + win.byteLength;
  const need = async (at, n) => { if (!has(at, n)) { base = at; win = await read(at, Math.max(n, 8192)); } if (!has(at, n)) throw Error('short'); return at - base; };
  const ifd = win.getUint32(4, le);
  let p = await need(ifd, 2);
  const count = win.getUint16(p, le);
  p = await need(ifd, 2 + count * 12) + 2;
  const tags = {};
  for (let i = 0; i < count; i++, p += 12) {
    const id = win.getUint16(p, le);
    if (id === 256 || id === 257 || id === 258 || id === 259 || id === 33550 || id === 33922 || id === 34264 || id === 34735) tags[id] = { type: win.getUint16(p + 2, le), n: win.getUint32(p + 4, le), at: ifd + 2 + i * 12 + 8, short: win.getUint16(p + 8, le), long: win.getUint32(p + 8, le) };
  }
  const packed = tags[259]?.short;
  if (packed === 50000 || packed === 50001) return { reject: 'packed', packed };
  if (tags[258]) {
    const bits = tags[258].n <= 2 ? tags[258].short : win.getUint16(await need(tags[258].long, 2), le);
    if (bits <= 8) return { reject: 'picture' };
  }
  if (!tags[256] || !tags[257] || !tags[33550] || !tags[33922] || tags[34264] || !tags[34735]) return null;
  const one = t => t.type === 3 ? t.short : t.type === 4 ? t.long : NaN;
  const doubles = async (t, n) => { if (t.type !== 12 || t.n < n) throw Error('type'); const q = await need(t.long, n * 8); return Array.from({ length: n }, (_, i) => win.getFloat64(q + i * 8, le)); };
  const w = one(tags[256]), h = one(tags[257]);
  if (tags[33922].n !== 6) return null;
  const [sx, sy] = await doubles(tags[33550], 3), [i, j, , x, y] = await doubles(tags[33922], 6);
  if (i || j || !(w > 0 && h > 0 && sx > 0 && sy > 0)) return null;
  const k = tags[34735]; if (k.type !== 3 || k.n < 4) return null;
  const q = await need(k.long, k.n * 2), geo = {};
  for (let g = 4; g + 3 < k.n; g += 4) if (!win.getUint16(q + g * 2 + 2, le)) geo[win.getUint16(q + g * 2, le)] = win.getUint16(q + g * 2 + 6, le);
  return { x0: x, y0: y - h * sy, x1: x + w * sx, y1: y, epsg: geo[3072] || (geo[1024] === 2 ? geo[2048] || 4326 : null) };
}

async function overview(file, { iw, ih, sw, sh, bpp, sf, le, offsets, rps, tw, th }) {
  const out = new Float32Array(sw * sh).fill(NaN);
  const get = sf === 3 ? { 4: 'getFloat32', 8: 'getFloat64' }[bpp] : sf === 2 ? { 2: 'getInt16', 4: 'getInt32' }[bpp] : { 2: 'getUint16', 4: 'getUint32' }[bpp];
  if (!get) return out;
  const cols = Array.from({ length: sw }, (_, c) => Math.min(iw - 1, Math.floor((c + 0.5) * iw / sw)));
  const rows = Array.from({ length: sh }, (_, r) => Math.min(ih - 1, Math.floor((r + 0.5) * ih / sh)));
  const bh = tw ? th : rps, across = tw ? Math.ceil(iw / tw) : 1, size = tw ? tw * th * bpp : iw * rps * bpp;
  // Thousands of tiny reads are far slower than one big one, so take a small file whole.
  const all = file.size <= 40 * 2 ** 20 ? new DataView(await file.arrayBuffer()) : null;
  for (let r = 0; r < sh;) {
    const band = Math.floor(rows[r] / bh), first = r;
    while (r < sh && Math.floor(rows[r] / bh) === band) r++;
    for (let c = 0; c < sw;) {
      const ti = tw ? Math.floor(cols[c] / tw) : 0, from = c, wide = tw || iw;
      while (c < sw && (tw ? Math.floor(cols[c] / tw) : 0) === ti) c++;
      const block = offsets[band * across + ti], y0 = rows[first] - band * bh, y1 = rows[r - 1] - band * bh;
      if (!(block > 0)) continue;                                   // block left out of the file
      const at = block + y0 * wide * bpp, dv = all || new DataView(await file.slice(at, Math.min(block + size, at + (y1 - y0 + 1) * wide * bpp)).arrayBuffer());
      const shift = (all ? block : -y0 * wide * bpp);
      for (let a = first; a < r; a++) for (let b = from; b < c; b++) {
        const o = shift + ((rows[a] - band * bh) * wide + cols[b] - ti * (tw || 0)) * bpp;
        if (o + bpp <= dv.byteLength) out[a * sw + b] = dv[get](o, le);
      }
    }
  }
  return out;
}

onmessage = async ({ data: { id, file, p, head } }) => {
  try {
    if (head) return postMessage({ id, out: await header(file) });
    const out = await overview(file, p);
    postMessage({ id, out }, [out.buffer]);
  } catch (err) { postMessage({ id, error: String(err) }); }
};
