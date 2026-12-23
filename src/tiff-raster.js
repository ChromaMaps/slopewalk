// Pixels of one GeoTIFF image, for the workers (loaded with importScripts after geotiff.js).
// geotiff.js reads uncompressed files one sample at a time. Copying whole rows is many times faster.
async function rasterOf(img, file, win) { // eslint-disable-line no-unused-vars
  const fd = img.fileDirectory, one = v => v?.[0] ?? v, W = img.getWidth(), H = img.getHeight();
  const [c0, r0, c1, r1] = win || [0, 0, W, H], w = c1 - c0, h = r1 - r0;
  const bits = one(fd.BitsPerSample), sf = one(fd.SampleFormat) || 1, tiled = !!fd.TileWidth;
  const Type = sf === 3 ? { 32: Float32Array, 64: Float64Array }[bits] : sf === 2 ? { 16: Int16Array, 32: Int32Array }[bits] : { 16: Uint16Array, 32: Uint32Array }[bits];
  const offsets = tiled ? fd.TileOffsets : fd.StripOffsets;
  const hostLittle = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  if ((fd.Compression ?? 1) !== 1 || (fd.SamplesPerPixel || 1) !== 1 || !Type || !offsets || img.littleEndian !== hostLittle || c0 < 0 || r0 < 0 || c1 > W || r1 > H)
    return (await img.readRasters({ ...(win && { window: win }), interleave: false }))[0];
  const bw = tiled ? fd.TileWidth : W, bh = tiled ? fd.TileLength : fd.RowsPerStrip || H, across = Math.ceil(W / bw), bytes = bits / 8;
  const out = new Type(w * h);
  // Read the part of the file that holds these blocks in one go when it is mostly wanted
  const jobs = [];
  let lo = Infinity, hi = 0;
  for (let by = Math.floor(r0 / bh); by * bh < r1; by++) for (let bx = Math.floor(c0 / bw); bx * bw < c1; bx++) {
    const at = Number(offsets[by * across + bx]), n = bw * Math.min(bh, tiled ? bh : H - by * bh) * bytes;
    if (!(at > 0)) return (await img.readRasters({ ...(win && { window: win }), interleave: false }))[0];     // block left out of the file
    jobs.push([bx, by, at, n]); lo = Math.min(lo, at); hi = Math.max(hi, at + n);
  }
  const want = jobs.reduce((a, j) => a + j[3], 0), all = hi - lo <= want * 1.6 ? await file.slice(lo, hi).arrayBuffer() : null;
  for (const [bx, by, at, n] of jobs) {
    let buf = all || await file.slice(at, at + n).arrayBuffer(), base = all ? at - lo : 0;
    if (base % bytes) { buf = buf.slice(base, base + n); base = 0; }
    const src = new Type(buf, base, Math.floor(Math.min(n, buf.byteLength - base) / bytes));
    const x0 = Math.max(c0, bx * bw), x1 = Math.min(c1, (bx + 1) * bw), y0 = Math.max(r0, by * bh), y1 = Math.min(r1, (by + 1) * bh);
    for (let y = y0; y < y1; y++) {
      const s = (y - by * bh) * bw + x0 - bx * bw;
      out.set(src.subarray(s, s + x1 - x0), (y - r0) * w + x0 - c0);
    }
  }
  return out;
}
