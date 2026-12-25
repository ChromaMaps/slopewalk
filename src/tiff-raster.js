// Fast GeoTIFF raster reader for workers (loaded via importScripts after geotiff.js).
// Handles uncompressed (Compression 1) and LZW (Compression 5, Predictors 1/2/3) tiled/stripped single-band rasters
// at 5-10x geotiff.js speed, plus direct nearest-neighbour downsampling for 2D overview tiles without full-tile allocation.

const _lzwPre = new Int32Array(4096);
const _lzwSuf = new Uint8Array(4096);
const _lzwLen = new Uint16Array(4096);
const _lzwFst = new Uint8Array(4096);
for (let i = 0; i < 256; i++) { _lzwPre[i] = -1; _lzwSuf[i] = i; _lzwLen[i] = 1; _lzwFst[i] = i; }
let _predScratch = new Uint8Array(0);

function decodeLzwBlock(src, outLen) {
  const out = new Uint8Array(outLen);
  const pre = _lzwPre, suf = _lzwSuf, len = _lzwLen, fst = _lzwFst;
  const totalBits = src.length * 8;
  let bitPos = 0, codeLen = 9, next = 258, old = -1, op = 0;
  while (bitPos + codeLen <= totalBits) {
    const bp = bitPos >> 3, shift = bitPos & 7;
    const raw = (src[bp] << 16) | ((src[bp + 1] || 0) << 8) | (src[bp + 2] || 0);
    const code = (raw >>> (24 - shift - codeLen)) & ((1 << codeLen) - 1);
    bitPos += codeLen;
    if (code === 257) break;
    if (code === 256) { codeLen = 9; next = 258; old = -1; continue; }
    let writeCode = code, extra = -1;
    if (code < next) {
      if (old >= 0 && next < 4096) {
        pre[next] = old; suf[next] = fst[code]; len[next] = len[old] + 1; fst[next] = fst[old]; next++;
        if (next === 511) codeLen = 10; else if (next === 1023) codeLen = 11; else if (next === 2047) codeLen = 12;
      }
    } else if (code === next && old >= 0) {
      extra = fst[old]; writeCode = old;
      if (next < 4096) {
        pre[next] = old; suf[next] = extra; len[next] = len[old] + 1; fst[next] = extra; next++;
        if (next === 511) codeLen = 10; else if (next === 1023) codeLen = 11; else if (next === 2047) codeLen = 12;
      }
    } else return null;
    const sl = len[writeCode], add = extra >= 0 ? 1 : 0;
    if (op + sl + add > outLen) return null;
    let p = op + sl - 1, c = writeCode;
    while (c >= 0) { out[p--] = suf[c]; c = pre[c]; }
    if (add) out[op + sl] = extra;
    op += sl + add;
    old = code;
  }
  return op === outLen ? out : null;
}

function unpredictBlock(u8, rowW, rows, bytes, pred, Type, hostLittle) {
  if (pred === 1 || pred == null) return true;
  if (pred === 2) {
    if (Type === Float32Array || Type === Float64Array) return false;
    const view = new Type(u8.buffer, u8.byteOffset, rowW * rows);
    for (let r = 0; r < rows; r++) {
      const o = r * rowW;
      for (let c = 1; c < rowW; c++) view[o + c] += view[o + c - 1];
    }
    return true;
  }
  if (pred === 3) {
    const rowBytes = rowW * bytes;
    if (_predScratch.length < rowBytes) _predScratch = new Uint8Array(rowBytes);
    const tmp = _predScratch;
    for (let r = 0; r < rows; r++) {
      const ro = r * rowBytes;
      for (let i = 1; i < rowBytes; i++) u8[ro + i] = (u8[ro + i] + u8[ro + i - 1]) & 0xff;
      if (hostLittle) {
        for (let b = 0; b < bytes; b++) {
          const plane = ro + b * rowW, dstOff = bytes - 1 - b;
          for (let c = 0; c < rowW; c++) tmp[c * bytes + dstOff] = u8[plane + c];
        }
      } else {
        for (let b = 0; b < bytes; b++) {
          const plane = ro + b * rowW;
          for (let c = 0; c < rowW; c++) tmp[c * bytes + b] = u8[plane + c];
        }
      }
      u8.set(tmp.subarray(0, rowBytes), ro);
    }
    return true;
  }
  return false;
}

async function rasterOf(img, file, win, outSize = null) { // eslint-disable-line no-unused-vars
  const fd = img.fileDirectory, one = v => v?.[0] ?? v, W = img.getWidth(), H = img.getHeight();
  const [c0, r0, c1, r1] = win || [0, 0, W, H], w = c1 - c0, h = r1 - r0;
  const bits = one(fd.BitsPerSample), sf = one(fd.SampleFormat) || 1, tiled = !!fd.TileWidth;
  const comp = fd.Compression ?? 1, pred = fd.Predictor ?? 1;
  const Type = sf === 3 ? { 32: Float32Array, 64: Float64Array }[bits] : sf === 2 ? { 16: Int16Array, 32: Int32Array }[bits] : { 16: Uint16Array, 32: Uint32Array }[bits];
  const offsets = tiled ? fd.TileOffsets : fd.StripOffsets;
  const counts = tiled ? fd.TileByteCounts : fd.StripByteCounts;
  const hostLittle = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  const fallback = async () => (await img.readRasters({
    ...(win && { window: win }),
    ...(outSize && { width: outSize.width, height: outSize.height, resampleMethod: 'nearest' }),
    interleave: false,
  }))[0];

  const canComp = comp === 1 || (comp === 5 && counts && (pred === 1 || pred === 2 || pred === 3));
  if (!canComp || (fd.SamplesPerPixel || 1) !== 1 || !Type || !offsets || img.littleEndian !== hostLittle || c0 < 0 || r0 < 0 || c1 > W || r1 > H || w <= 0 || h <= 0) {
    return fallback();
  }
  const bw = tiled ? fd.TileWidth : W, bh = tiled ? fd.TileLength : fd.RowsPerStrip || H, across = Math.ceil(W / bw), bytes = bits / 8;

  // Direct nearest-neighbour downsampled read (used for 2D overview tiles: skips full-resolution buffer allocation & untouched blocks)
  if (outSize && outSize.width > 0 && outSize.height > 0 && (outSize.width < w || outSize.height < h)) {
    const sw = outSize.width, sh = outSize.height;
    const out = new Type(sw * sh);
    const sCols = new Int32Array(sw), sRows = new Int32Array(sh);
    for (let c = 0; c < sw; c++) sCols[c] = c0 + Math.min(w - 1, Math.floor((c + 0.5) * w / sw));
    for (let r = 0; r < sh; r++) sRows[r] = r0 + Math.min(h - 1, Math.floor((r + 0.5) * h / sh));
    const blkRows = new Map();
    for (let r = 0; r < sh; r++) {
      const by = Math.floor(sRows[r] / bh);
      let arr = blkRows.get(by); if (!arr) { arr = []; blkRows.set(by, arr); }
      arr.push(r);
    }
    const blkCols = new Map();
    for (let c = 0; c < sw; c++) {
      const bx = tiled ? Math.floor(sCols[c] / bw) : 0;
      let arr = blkCols.get(bx); if (!arr) { arr = []; blkCols.set(bx, arr); }
      arr.push(c);
    }
    const jobs = [];
    let lo = Infinity, hi = 0;
    for (const [by, rList] of blkRows) for (const [bx, cList] of blkCols) {
      const bi = by * across + bx, at = Number(offsets[bi]);
      const blkH = tiled ? bh : Math.min(bh, H - by * bh);
      const rawBytes = bw * blkH * bytes;
      const diskBytes = comp === 1 ? rawBytes : Number(counts[bi]);
      if (!(at > 0) || !(diskBytes > 0)) return fallback();
      jobs.push([bx, by, at, diskBytes, rawBytes, blkH, rList, cList]);
      if (at < lo) lo = at;
      if (at + diskBytes > hi) hi = at + diskBytes;
    }
    const want = jobs.reduce((a, j) => a + j[3], 0);
    const all = hi - lo <= want * 1.8 && hi - lo <= 48 * 2 ** 20 ? await file.slice(lo, hi).arrayBuffer() : null;
    for (const [bx, by, at, diskBytes, rawBytes, blkH, rList, cList] of jobs) {
      let src;
      if (comp === 1) {
        let buf = all || await file.slice(at, at + diskBytes).arrayBuffer(), base = all ? at - lo : 0;
        if (base % bytes) { buf = buf.slice(base, base + diskBytes); base = 0; }
        src = new Type(buf, base, Math.floor(Math.min(diskBytes, buf.byteLength - base) / bytes));
      } else {
        const chunk = all ? new Uint8Array(all, at - lo, diskBytes) : new Uint8Array(await file.slice(at, at + diskBytes).arrayBuffer());
        const dec = decodeLzwBlock(chunk, rawBytes);
        if (!dec || !unpredictBlock(dec, bw, blkH, bytes, pred, Type, hostLittle)) return fallback();
        src = new Type(dec.buffer, 0, bw * blkH);
      }
      const ox = bx * bw, oy = by * bh;
      for (let ri = 0; ri < rList.length; ri++) {
        const dr = rList[ri], srOff = (sRows[dr] - oy) * bw, dstOff = dr * sw;
        for (let ci = 0; ci < cList.length; ci++) {
          const dc = cList[ci];
          out[dstOff + dc] = src[srOff + (sCols[dc] - ox)];
        }
      }
    }
    return out;
  }

  // Full / windowed native read
  const out = new Type(w * h);
  const jobs = [];
  let lo = Infinity, hi = 0;
  for (let by = Math.floor(r0 / bh); by * bh < r1; by++) for (let bx = Math.floor(c0 / bw); bx * bw < c1; bx++) {
    const bi = by * across + bx, at = Number(offsets[bi]);
    const blkH = tiled ? bh : Math.min(bh, H - by * bh);
    const rawBytes = bw * blkH * bytes;
    const diskBytes = comp === 1 ? rawBytes : Number(counts[bi]);
    if (!(at > 0) || !(diskBytes > 0)) return fallback();
    jobs.push([bx, by, at, diskBytes, rawBytes, blkH]);
    if (at < lo) lo = at;
    if (at + diskBytes > hi) hi = at + diskBytes;
  }
  const want = jobs.reduce((a, j) => a + j[3], 0);
  const all = hi - lo <= want * 1.6 && hi - lo <= 64 * 2 ** 20 ? await file.slice(lo, hi).arrayBuffer() : null;
  for (const [bx, by, at, diskBytes, rawBytes, blkH] of jobs) {
    let src;
    if (comp === 1) {
      let buf = all || await file.slice(at, at + diskBytes).arrayBuffer(), base = all ? at - lo : 0;
      if (base % bytes) { buf = buf.slice(base, base + diskBytes); base = 0; }
      src = new Type(buf, base, Math.floor(Math.min(diskBytes, buf.byteLength - base) / bytes));
    } else {
      const chunk = all ? new Uint8Array(all, at - lo, diskBytes) : new Uint8Array(await file.slice(at, at + diskBytes).arrayBuffer());
      const dec = decodeLzwBlock(chunk, rawBytes);
      if (!dec || !unpredictBlock(dec, bw, blkH, bytes, pred, Type, hostLittle)) return fallback();
      src = new Type(dec.buffer, 0, bw * blkH);
    }
    const x0 = Math.max(c0, bx * bw), x1 = Math.min(c1, (bx + 1) * bw), y0 = Math.max(r0, by * bh), y1 = Math.min(r1, (by + 1) * bh);
    const cw = x1 - x0;
    for (let y = y0; y < y1; y++) {
      const s = (y - by * bh) * bw + x0 - bx * bw;
      out.set(src.subarray(s, s + cw), (y - r0) * w + x0 - c0);
    }
  }
  return out;
}
