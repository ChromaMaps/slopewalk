import 'sw/instruments';   // keeps the start-up order: this file runs right after instruments.js
import { PHONE, kv } from 'sw/core';
import { INDEX, runPool, readRastersFast, readOverviewFast, LIDAR_FILES } from 'sw/tiles';
import { SUN, SLOPE_CLASSES, ELEV_LUT } from 'sw/terrain-mesh';
import { toggleBig } from 'sw/map';
import { LAYOUT } from 'sw/layout';
import { LMAP } from 'sw/controls-ui';

// ======================================================================
//  MAP2D: 2D LiDAR overview raster cache, off-thread shading worker pool (hillshade & slope), and Tab shortcut
//  to toggle the Leaflet 2D LiDAR map (LMAP).
// ======================================================================
const MAP2D = (() => {
  const toggle = () => { if (document.body.classList.contains('mp-guest')) return; const b = document.body.classList.contains('bigmap'); if (b && LMAP.on) toggleBig(false); else LAYOUT.openMap('lidar'); };
  addEventListener('keydown', e => { if (e.key !== 'Tab' || e.target.closest?.('input,textarea,select') || e.altKey || e.ctrlKey || document.body.classList.contains('mp-guest')) return; e.preventDefault(); toggle(); });

  // a tile's smallest overview as a little hillshade picture (+ its heights); per-epoch LRU maps so switching epochs stays instant
  const OVR_EPOCHS = new Map(), OVR_MAX = PHONE ? 120 : 600, OVR_EPOCH_MAX = PHONE ? 1 : 3;
  function freeOvRec(r) {
    if (!r) return;
    if (r.cv) { r.cv.width = 0; r.cv.height = 0; }
    if (r.slopeCv) { r.slopeCv.width = 0; r.slopeCv.height = 0; r.slopeCv = null; }
    if (r.elevCv) { r.elevCv.width = 0; r.elevCv.height = 0; r.elevCv = null; }
  }
  function freeOvMap(m) {
    for (const p of m.values()) p.then(freeOvRec).catch(() => {});
    m.clear();
  }
  function getOVR() {
    const key = INDEX ? `${INDEX.label}|${INDEX.tiles.length}|${INDEX.bounds.x0}|${INDEX.bounds.y0}` : '';
    let m = OVR_EPOCHS.get(key);
    if (m) { OVR_EPOCHS.delete(key); OVR_EPOCHS.set(key, m); return m; }
    m = new Map();
    OVR_EPOCHS.set(key, m);
    while (OVR_EPOCHS.size > OVR_EPOCH_MAX) {
      const oldK = OVR_EPOCHS.keys().next().value, oldM = OVR_EPOCHS.get(oldK);
      OVR_EPOCHS.delete(oldK);
      freeOvMap(oldM);
    }
    return m;
  }
  const OV_IDB_MAX = 2500;     // about 25 KB each
  let ovIdbKeysP = null, ovIdbFlushT = 0;
  const ovIdbPending = new Map(), ovIdbDrop = [];
  async function flushOvIdb() {
    ovIdbFlushT = 0;
    if (!ovIdbPending.size && !ovIdbDrop.length) return;
    try {
      const keys = await ovIdbKeysP;
      const puts = [...ovIdbPending.entries()];
      const dels = ovIdbDrop.splice(0, ovIdbDrop.length);
      ovIdbPending.clear();
      puts.push(['ovv1:keys', keys]);
      if (kv.setMany) await kv.setMany(puts, dels);
      else { for (const d of dels) kv.del(d); for (const [k, v] of puts) await kv.set(k, v); }
    } catch (e) {}
  }
  async function ovIdbPut(k, val) {
    try {
      if (!ovIdbKeysP) ovIdbKeysP = kv.get('ovv1:keys').then(a => {
        // 'ovv1:' heights could be misread from uncompressed files: drop them
        const all = Array.isArray(a) ? a : [];
        for (const old of all) if (old.startsWith('ovv1:')) kv.del(old);
        return all.filter(x => !x.startsWith('ovv1:'));
      });
      const keys = await ovIdbKeysP;
      const i = keys.indexOf(k); if (i >= 0) keys.splice(i, 1);
      keys.push(k);
      while (keys.length > OV_IDB_MAX) ovIdbDrop.push(keys.shift());
      ovIdbPending.set(k, val);
      clearTimeout(ovIdbFlushT);
      ovIdbFlushT = setTimeout(flushOvIdb, 250);
    } catch (e) {}
  }
  // Pack overview elevations to compact Int16 (0.02 m vertical precision, ~2x smaller IndexedDB footprint); fall back to Float32 if relief > 600 m
  function packOvData(d, ok) {
    let zmin = Infinity, zmax = -Infinity;
    for (let i = 0; i < d.length; i++) { const v = d[i]; if (ok(v)) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; } }
    if (!isFinite(zmin) || zmax - zmin > 600) return { d };
    const z0 = (zmin + zmax) * 0.5, q = new Int16Array(d.length);
    for (let i = 0; i < d.length; i++) {
      const v = d[i];
      q[i] = ok(v) ? Math.max(-32767, Math.min(32767, Math.round((v - z0) * 50))) : -32768;
    }
    return { q, z0 };
  }
  function unpackOvData(cached) {
    if (cached.q && cached.q.length) {
      const q = cached.q, z0 = cached.z0 || 0, d = new Float32Array(q.length);
      for (let i = 0; i < q.length; i++) d[i] = q[i] === -32768 ? NaN : z0 + q[i] * 0.02;
      return d;
    }
    return cached.d || null;
  }
  // Background Web Worker pool for overview hillshade and slope shading (supports live 2D Sun azimuth, altitude & multi-direction hillshade)
  const sunKey = () => `${SUN.az}|${SUN.alt}|${SUN.multi ? 1 : 0}`;
  const sunVecs = () => {
    const alt = SUN.alt * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
    const dirs = SUN.multi ? [225, 270, 315, 360] : [SUN.az];
    return dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });
  };
  let ovWPool = null, ovWLoad = [], ovWSeq = 0;
  const ovWPending = new Map();
  const OV_W_MAX = PHONE ? 1 : Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) >> 1));
  function getOvWorker() {
    if (ovWPool === false) return null;
    if (!ovWPool) {
      try {
        const src = `
        const SL_COL = ${JSON.stringify(SLOPE_CLASSES.map(c => c[2]))};
        const EL_COL = ${JSON.stringify(ELEV_LUT)};
        const T10 = Math.tan(10*Math.PI/180)**2, T20 = Math.tan(20*Math.PI/180)**2, T30 = Math.tan(30*Math.PI/180)**2;
        function shadePixels(d, q, z0, sw, sh, cx, cy, nd, mode, sun, zRange) {
          const px = new Uint8ClampedArray(sw * sh * 4);
          const alt = ((sun && sun.alt) || 45) * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
          const multi = !!(sun && sun.multi);
          const dirs = multi ? [225, 270, 315, 360] : [sun && sun.az != null ? sun.az : 315];
          const Ls = dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });
          const nL = Ls.length;
          const zmin = zRange ? zRange[0] : 0, span = zRange ? Math.max(1e-6, zRange[1] - zRange[0]) : 1000;
          const invSpan255 = 255 / span;
          const useQ = !!(q && q.length);
          const ok = v => v !== nd && v > -1000 && v === v;
          const read = idx => {
            if (useQ) { const v = q[idx]; return v === -32768 ? NaN : z0 + v * 0.02; }
            const v = d[idx]; return ok(v) ? v : NaN;
          };
          for (let r = 0; r < sh; r++) {
            const rU = r > 0 ? r - 1 : 0, rD = r < sh - 1 ? r + 1 : sh - 1;
            const iy = (r > 0 && r < sh - 1) ? 0.5 / cy : 1 / cy;
            const ro = r * sw, roU = rU * sw, roD = rD * sw;
            for (let c = 0; c < sw; c++) {
              const i = ro + c, v = read(i); if (!(v === v)) continue;
              const cL = c > 0 ? c - 1 : 0, cR = c < sw - 1 ? c + 1 : sw - 1;
              const xL = read(ro + cL), xR = read(ro + cR), yU = read(roU + c), yD = read(roD + c);
              const ix = (c > 0 && c < sw - 1) ? 0.5 / cx : 1 / cx;
              const dx = ((xR === xR ? xR : v) - (xL === xL ? xL : v)) * ix;
              const dy = ((yU === yU ? yU : v) - (yD === yD ? yD : v)) * iy;
              const g2 = dx * dx + dy * dy, inv = 1 / Math.sqrt(g2 + 1), nx = -dx * inv, ny = -dy * inv, nz = inv;
              let hs = 0;
              for (let j = 0; j < nL; j++) { const L = Ls[j], dot = nx * L[0] + ny * L[1] + nz * L[2]; if (dot > 0) hs += dot; }
              hs /= nL;
              if (multi) hs = Math.max(0, Math.min(1, (hs - 0.35) * 1.6 + 0.35));
              const o = i * 4;
              if (mode === 'slope') {
                const cls = g2 < T10 ? 0 : g2 < T20 ? 1 : g2 < T30 ? 2 : g2 < 1 ? 3 : 4;
                const col = SL_COL[cls], k = 0.7 + 0.45 * hs;
                px[o] = Math.min(255, col[0] * k); px[o + 1] = Math.min(255, col[1] * k); px[o + 2] = Math.min(255, col[2] * k); px[o + 3] = 255;
              } else if (mode === 'elev') {
                let idx = ((v - zmin) * invSpan255) | 0;
                if (idx < 0) idx = 0; else if (idx > 255) idx = 255;
                const col = EL_COL[idx], k = 0.6 + 0.55 * hs;
                px[o] = Math.min(255, col[0] * k); px[o + 1] = Math.min(255, col[1] * k); px[o + 2] = Math.min(255, col[2] * k); px[o + 3] = 255;
              } else {
                const k = 70 + 165 * hs;
                px[o] = k; px[o + 1] = k; px[o + 2] = k * 0.98; px[o + 3] = 255;
              }
            }
          }
          return px;
        }
        function resampleAndPack(src, tw, th, rx, ry, wM, hM, nd, maxSide) {
          const ok = v => v !== nd && v > -1000 && v === v;
          let d, sw, sh, cx, cy, outNd = nd;
          if (tw <= maxSide && th <= maxSide) {
            d = src instanceof Float32Array ? src : Float32Array.from(src);
            sw = tw; sh = th; cx = rx; cy = ry;
          } else {
            const scale = maxSide / Math.max(tw, th);
            sw = Math.max(8, Math.round(tw * scale)); sh = Math.max(8, Math.round(th * scale));
            const sx = tw / sw, sy = th / sh;
            d = new Float32Array(sw * sh);
            const val = (c, r) => {
              if (c < 0 || r < 0 || c >= tw || r >= th) return NaN;
              const v = src[r * tw + c]; return ok(v) ? v : NaN;
            };
            const bil = (fc, fr) => {
              const c0 = Math.max(0, Math.min(tw - 2, Math.floor(fc)));
              const r0 = Math.max(0, Math.min(th - 2, Math.floor(fr)));
              const u = fc - c0, w = fr - r0;
              if (u >= 0 && u <= 1 && w >= 0 && w <= 1) {
                const i0 = r0 * tw + c0;
                const a = src[i0], b = src[i0 + 1], c = src[i0 + tw], e = src[i0 + tw + 1];
                if (ok(a) && ok(b) && ok(c) && ok(e)) return (a * (1 - u) + b * u) * (1 - w) + (c * (1 - u) + e * u) * w;
              }
              return val(Math.max(0, Math.min(tw - 1, Math.round(fc))), Math.max(0, Math.min(th - 1, Math.round(fr))));
            };
            const super2 = Math.max(sx, sy) >= 1.8, qx = sx * 0.25, qy = sy * 0.25;
            for (let r = 0; r < sh; r++) {
              const fr = (r + 0.5) * sy - 0.5, ro = r * sw;
              for (let c = 0; c < sw; c++) {
                const fc = (c + 0.5) * sx - 0.5;
                if (super2) {
                  let s = 0, k = 0;
                  const v1 = bil(fc - qx, fr - qy); if (v1 === v1) { s += v1; k++; }
                  const v2 = bil(fc + qx, fr - qy); if (v2 === v2) { s += v2; k++; }
                  const v3 = bil(fc - qx, fr + qy); if (v3 === v3) { s += v3; k++; }
                  const v4 = bil(fc + qx, fr + qy); if (v4 === v4) { s += v4; k++; }
                  d[ro + c] = k ? s / k : NaN;
                } else {
                  d[ro + c] = bil(fc, fr);
                }
              }
            }
            cx = wM / sw; cy = hM / sh; outNd = NaN;
          }
          const okOut = v => v !== outNd && v > -1000 && v === v;
          let zmin = Infinity, zmax = -Infinity;
          for (let i = 0; i < d.length; i++) { const v = d[i]; if (okOut(v)) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; } }
          let q = null, z0 = 0, keepD = null;
          if (isFinite(zmin) && zmax - zmin <= 600) {
            z0 = (zmin + zmax) * 0.5; q = new Int16Array(d.length);
            for (let i = 0; i < d.length; i++) {
              const v = d[i];
              q[i] = okOut(v) ? Math.max(-32767, Math.min(32767, Math.round((v - z0) * 50))) : -32768;
            }
          } else {
            keepD = d === src ? new Float32Array(d) : d;
          }
          return { d, q, keepD, z0, sw, sh, cx, cy, nd: q ? NaN : outNd };
        }
        self.onmessage = e => {
          const m = e.data;
          if (m.op === 'hiPrepare') {
            const p = resampleAndPack(m.src, m.tw, m.th, m.rx, m.ry, m.wM, m.hM, m.nd, m.maxSide);
            const px = shadePixels(p.d, null, 0, p.sw, p.sh, p.cx, p.cy, p.nd, m.mode, m.sun, m.zRange);
            const transfers = [px.buffer];
            if (p.q) transfers.push(p.q.buffer);
            else if (p.keepD) transfers.push(p.keepD.buffer);
            self.postMessage({ id: m.id, hi: { sw: p.sw, sh: p.sh, cx: p.cx, cy: p.cy, nd: p.nd, q: p.q, d: p.keepD, z0: p.z0, buf: px.buffer } }, transfers);
            return;
          }
          const { id, mode, d, q, z0, sw, sh, cx, cy, nd, sun, zRange } = m;
          const px = shadePixels(d, q, z0 || 0, sw, sh, cx, cy, nd, mode, sun, zRange);
          self.postMessage({ id, buf: px.buffer }, [px.buffer]);
        };`;
        const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
        ovWLoad = new Array(OV_W_MAX).fill(0);
        ovWPool = Array.from({ length: OV_W_MAX }, (_, idx) => {
          const w = new Worker(url);
          w.onmessage = ev => {
            const { id, buf, hi } = ev.data, rec = ovWPending.get(id);
            if (rec) { ovWPending.delete(id); ovWLoad[rec.idx]--; rec.res(hi || buf); }
          };
          w.onerror = () => {
            for (const x of ovWPool || []) try { x.terminate(); } catch (e) {}
            ovWPool = false;
            for (const rec of ovWPending.values()) rec.res(null);
            ovWPending.clear();
          };
          return w;
        });
        URL.revokeObjectURL(url);
      } catch (e) { ovWPool = false; }
    }
    if (!ovWPool) return null;
    let best = 0;
    for (let i = 1; i < ovWPool.length; i++) if (ovWLoad[i] < ovWLoad[best]) best = i;
    return { w: ovWPool[best], idx: best };
  }
  addEventListener('pagehide', e => { if (e.persisted) return; if (Array.isArray(ovWPool)) for (const w of ovWPool) try { w.terminate(); } catch (err) {} ovWPool = null; });
  function shadeInWorker(payload, transfer = false) {
    const slot = getOvWorker();
    if (!slot) return Promise.resolve(null);
    return new Promise(res => {
      const id = ++ovWSeq;
      ovWPending.set(id, { res, idx: slot.idx });
      ovWLoad[slot.idx]++;
      const msg = { id, sun: { az: SUN.az, alt: SUN.alt, multi: SUN.multi }, ...payload };
      if (transfer && payload.d && payload.d.buffer) slot.w.postMessage(msg, [payload.d.buffer]);
      else slot.w.postMessage(msg);
    });
  }
  function hiPrepareInWorker(payload, transferSrc = false) {
    const slot = getOvWorker();
    if (!slot) return Promise.resolve(null);
    return new Promise(res => {
      const id = ++ovWSeq;
      ovWPending.set(id, { res, idx: slot.idx });
      ovWLoad[slot.idx]++;
      const msg = { id, op: 'hiPrepare', sun: { az: SUN.az, alt: SUN.alt, multi: SUN.multi }, ...payload };
      if (transferSrc && payload.src && payload.src.buffer) slot.w.postMessage(msg, [payload.src.buffer]);
      else slot.w.postMessage(msg);
    });
  }
  const hasWorker = () => ovWPool !== false && typeof Worker !== 'undefined';
  function buildOvHill(d, sw, sh, cx, cy, ok, reuseCv) {
    const cv = reuseCv && reuseCv.width === sw && reuseCv.height === sh ? reuseCv : document.createElement('canvas');
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
    const ctx = cv.getContext('2d'), im = ctx.createImageData(sw, sh), Ls = sunVecs(), nL = Ls.length;
    for (let r = 0; r < sh; r++) for (let c = 0; c < sw; c++) {
      const i = r * sw + c, v = d[i]; if (!ok(v)) continue;
      const g = (cc, rr) => { cc = Math.min(sw - 1, Math.max(0, cc)); rr = Math.min(sh - 1, Math.max(0, rr)); const x = d[rr * sw + cc]; return ok(x) ? x : v; };
      const dx = (g(c + 1, r) - g(c - 1, r)) / (2 * cx), dy = (g(c, r - 1) - g(c, r + 1)) / (2 * cy), inv = 1 / Math.hypot(dx, dy, 1);
      const nx = -dx * inv, ny = -dy * inv, nz = inv;
      let sh2 = 0; for (let j = 0; j < nL; j++) { const L = Ls[j], dot = nx * L[0] + ny * L[1] + nz * L[2]; if (dot > 0) sh2 += dot; }
      sh2 /= nL; if (SUN.multi) sh2 = Math.max(0, Math.min(1, (sh2 - 0.35) * 1.6 + 0.35));
      const k = 70 + 165 * sh2;
      im.data.set([k, k, k * 0.98, 255], i * 4);
    }
    ctx.putImageData(im, 0, 0);
    return cv;
  }
  async function buildOvHillAsync(d, sw, sh, cx, cy, nd, ok, reuseCv) {
    const buf = await shadeInWorker({ mode: 'hill', d, sw, sh, cx, cy, nd });
    if (!buf) return buildOvHill(d, sw, sh, cx, cy, ok, reuseCv);
    const cv = reuseCv && reuseCv.width === sw && reuseCv.height === sh ? reuseCv : document.createElement('canvas');
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf), sw, sh), 0, 0);
    return cv;
  }
  async function ovReshadeHill(rec) {
    const sk = sunKey();
    if (!rec || rec.sunKey === sk) return rec ? rec.cv : null;
    rec.cv = await buildOvHillAsync(rec.d, rec.sw, rec.sh, rec.cx, rec.cy, rec.nd, rec.ok, rec.cv);
    rec.sunKey = sk;
    return rec.cv;
  }
  async function ovPreShadeSlope(rec) {
    const sk = sunKey();
    if (!rec || (rec.slopeCv && rec.slopeCv.width > 0 && rec.slopeSunKey === sk)) return rec ? rec.slopeCv : null;
    const buf = await shadeInWorker({ mode: 'slope', d: rec.d, sw: rec.sw, sh: rec.sh, cx: rec.cx, cy: rec.cy, nd: rec.nd });
    if (!buf) return ovSlope(rec);
    const cv = rec.slopeCv && rec.slopeCv.width === rec.sw && rec.slopeCv.height === rec.sh ? rec.slopeCv : document.createElement('canvas');
    if (cv.width !== rec.sw || cv.height !== rec.sh) { cv.width = rec.sw; cv.height = rec.sh; }
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf), rec.sw, rec.sh), 0, 0);
    rec.slopeCv = cv; rec.slopeSunKey = sk;
    return cv;
  }
  async function ovPreShadeElev(rec, zmin, zmax) {
    if (!rec) return null;
    const ek = `${sunKey()}|${zmin}|${zmax}`;
    if (rec.elevCv && rec.elevCv.width > 0 && rec.elevKey === ek) return rec.elevCv;
    const buf = await shadeInWorker({ mode: 'elev', d: rec.d, sw: rec.sw, sh: rec.sh, cx: rec.cx, cy: rec.cy, nd: rec.nd, zRange: [zmin, zmax] });
    if (!buf) return ovElev(rec, zmin, zmax);
    const cv = rec.elevCv && rec.elevCv.width === rec.sw && rec.elevCv.height === rec.sh ? rec.elevCv : document.createElement('canvas');
    if (cv.width !== rec.sw || cv.height !== rec.sh) { cv.width = rec.sw; cv.height = rec.sh; }
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf), rec.sw, rec.sh), 0, 0);
    rec.elevCv = cv; rec.elevKey = ek;
    return cv;
  }
  // Direct file.slice() sampler for uncompressed single-band GeoTIFFs (Compression === 1): reads ~1% of file with zero decompression (<3 ms/tile)
  async function readUncompressedOv(file, img, fd, iw, ih, sw, sh, isTiled) {
    const comp = fd.Compression == null ? 1 : fd.Compression;
    if (comp !== 1) return null;
    const spp = fd.SamplesPerPixel || 1;
    if (spp !== 1) return null;
    // These tags can be a number, an array or a typed array
    const bps = (fd.BitsPerSample?.[0] ?? fd.BitsPerSample) || 32;
    const sf = (fd.SampleFormat?.[0] ?? fd.SampleFormat) || 1;
    const bpp = bps >> 3;
    if (![2, 4, 8].includes(bpp)) return null;
    const le = img.littleEndian !== false;
    const at = isTiled ? fd.TileOffsets : fd.StripOffsets;
    if (at && LIDAR_FILES.ok) {
      try {
        return await LIDAR_FILES.ask({ file, p: { iw, ih, sw, sh, bpp, sf, le, offsets: Float64Array.from(at, Number), rps: fd.RowsPerStrip || ih, tw: isTiled ? fd.TileWidth : 0, th: isTiled ? fd.TileLength : 0 } });
      } catch (e) { console.warn('overview worker', e); }
    }
    const readVal = (dv, off) => {
      if (sf === 3) return bpp === 4 ? dv.getFloat32(off, le) : bpp === 8 ? dv.getFloat64(off, le) : NaN;
      if (sf === 2) return bpp === 2 ? dv.getInt16(off, le) : bpp === 4 ? dv.getInt32(off, le) : NaN;
      return bpp === 2 ? dv.getUint16(off, le) : bpp === 4 ? dv.getUint32(off, le) : NaN;
    };
    const out = new Float32Array(sw * sh);
    if (!isTiled && fd.StripOffsets) {
      const rps = fd.RowsPerStrip || ih, offsets = fd.StripOffsets;
      const rows = Array.from({ length: sh }, (_, r) => r);
      await runPool(rows, 8, async r => {
        const sr = Math.min(ih - 1, Math.floor((r + 0.5) * ih / sh));
        const si = Math.floor(sr / rps), rowIn = sr - si * rps;
        const base = Number(offsets[si]) + rowIn * iw * bpp;
        const dv = new DataView(await file.slice(base, base + iw * bpp).arrayBuffer());
        for (let c = 0; c < sw; c++) {
          const sc = Math.min(iw - 1, Math.floor((c + 0.5) * iw / sw));
          out[r * sw + c] = readVal(dv, sc * bpp);
        }
      });
      return out;
    }
    if (isTiled && fd.TileOffsets && fd.TileWidth && fd.TileLength) {
      const tw = fd.TileWidth, th = fd.TileLength, offsets = fd.TileOffsets, tx = Math.ceil(iw / tw);
      const rows = Array.from({ length: sh }, (_, r) => r);
      await runPool(rows, 6, async r => {
        const sr = Math.min(ih - 1, Math.floor((r + 0.5) * ih / sh));
        const tj = Math.floor(sr / th), rowIn = sr - tj * th;
        const byTile = new Map();
        for (let c = 0; c < sw; c++) {
          const sc = Math.min(iw - 1, Math.floor((c + 0.5) * iw / sw));
          const ti = Math.floor(sc / tw);
          (byTile.get(ti) || byTile.set(ti, []).get(ti)).push([c, sc - ti * tw]);
        }
        for (const [ti, cols] of byTile) {
          const base = Number(offsets[tj * tx + ti]) + rowIn * tw * bpp;
          const dv = new DataView(await file.slice(base, base + tw * bpp).arrayBuffer());
          for (const [c, colIn] of cols) out[r * sw + c] = readVal(dv, colIn * bpp);
        }
      });
      return out;
    }
    return null;
  }
  // Decode compact overview heights (shared by primary ovRaster & comparison ovHeightsCmp, with IndexedDB + non-COG fast paths)
  // Stored overviews only save decoding time. Browser storage can stall, so after 1.5 s without
  // an answer read the LiDAR files instead, and stop asking storage until the page is reloaded.
  let ovStoreStalled = false;
  function storedOverview(key) {
    if (ovStoreStalled) return null;
    let timer;
    const late = new Promise(res => { timer = setTimeout(() => { ovStoreStalled = true; res(null); }, 1500); });
    return Promise.race([kv.get(key), late]).finally(() => clearTimeout(timer));
  }
  async function decodeOvHeights(t, keyPref) {
    const w = t.x1 - t.x0, h = t.y1 - t.y0;
    const file = await t.getFile();
    const idbKey = keyPref + JSON.stringify([t.path || t.name, file.size, file.lastModified, t.x0, t.y0, w, h]);
    const cached = file.lastModified ? await storedOverview(idbKey) : null;
    if (cached && (cached.q || cached.d) && cached.sw && cached.sh) {
      const d = unpackOvData(cached);
      if (d) {
        const nd = cached.nd, ok = v => v !== nd && v > -1000 && v === v;
        return { d, sw: cached.sw, sh: cached.sh, cx: cached.cx, cy: cached.cy, nd, ok };
      }
    }
    if (typeof DEM_ASCII !== 'undefined' && DEM_ASCII.isAsciiDem(t.name || file.name)) {
      const rec = await DEM_ASCII.readRaster(file, t.name || file.name, keyPref + (t.path || t.name));
      const S = 112;
      const sw = Math.max(8, Math.min(rec.w, Math.round(S * Math.min(1, w / h))));
      const sh = Math.max(8, Math.min(rec.h, Math.round(S * Math.min(1, h / w))));
      const d = new Float32Array(sw * sh);
      for (let r = 0; r < sh; r++) {
        const sr = Math.min(rec.h - 1, Math.floor((r + 0.5) * rec.h / sh));
        for (let c = 0; c < sw; c++) {
          const sc = Math.min(rec.w - 1, Math.floor((c + 0.5) * rec.w / sw));
          d[r * sw + c] = rec.data[sr * rec.w + sc];
        }
      }
      const ok = v => v > -1000 && v === v, cx = w / sw, cy = h / sh;
      ovIdbPut(idbKey, { ...packOvData(d, ok), sw, sh, cx, cy, nd: null });
      return { d, sw, sh, cx, cy, nd: null, ok };
    }
    // Fast off-thread single-open GeoTIFF overview path (zero main-thread GeoTIFF.fromBlob IFD opens + fast LZW/uncompressed block sampling)
    const fastOv = await readOverviewFast(file, w, h, keyPref + (t.path || t.name));
    if (fastOv && fastOv.d && fastOv.sw && fastOv.sh) {
      const { d, sw, sh, cx, cy, nd } = fastOv;
      const ok = v => v !== nd && v > -1000 && v === v;
      ovIdbPut(idbKey, { ...packOvData(d, ok), sw, sh, cx, cy, nd });
      return { d, sw, sh, cx, cy, nd, ok };
    }
    const tiff = await GeoTIFF.fromBlob(file), n = await tiff.getImageCount(), img = await tiff.getImage(n - 1);
    let nd = img.getGDALNoData();
    if (nd == null && n > 1) { try { nd = (await tiff.getImage(0)).getGDALNoData(); } catch (e) {} }
    const iw = img.getWidth(), ih = img.getHeight(), fd = img.fileDirectory || {};
    const rps = fd.RowsPerStrip || ih, isTiled = !!(img.isTiled || fd.TileWidth);
    const bigRaw = n === 1 && file.size > 12 * 2 ** 20 && iw * ih > 250000;
    const sparseRows = bigRaw && !isTiled && rps <= ih / 16;
    const tw = fd.TileWidth || 256, th = fd.TileLength || 256;
    const ntx = isTiled ? Math.ceil(iw / tw) : 0, nty = isTiled ? Math.ceil(ih / th) : 0;
    const sparseTiled = bigRaw && isTiled && ntx * nty >= 36;
    let S = sparseRows ? 48 : 112;
    let sw = Math.max(8, Math.round(S * Math.min(1, w / h))), sh = Math.max(8, Math.round(S * Math.min(1, h / w)));
    let d = null;
    // Fast path 1: large uncompressed GeoTIFF direct slice (zero decompression, ~1% of file bytes)
    if (bigRaw && (fd.Compression == null || fd.Compression === 1)) {
      try { d = await readUncompressedOv(file, img, fd, iw, ih, sw, sh, isTiled); } catch (e) { d = null; }
    }
    // Fast path 2: large compressed strip GeoTIFF without pyramids -> read sh single-row strips (~3% of file bytes)
    if (!d && sparseRows) {
      try {
        const out = new Float32Array(sw * sh);
        const rows = Array.from({ length: sh }, (_, r) => r);
        await runPool(rows, 2, async r => {
          const srcRow = Math.min(ih - 1, Math.floor((r + 0.5) * ih / sh));
          const [row] = await readRastersFast(file, n - 1, img, { window: [0, srcRow, iw, srcRow + 1], width: sw, height: 1, resampleMethod: 'nearest', interleave: false }, keyPref + (t.path || t.name));
          if (!row || row.length !== sw) throw new Error('row width mismatch');
          out.set(row, r * sw);
        });
        d = out;
      } catch (e) { d = null; }
    }
    // Fast path 3: large compressed tiled GeoTIFF without pyramids -> decode sparse subset of internal tiles
    if (!d && sparseTiled) {
      try {
        const stride = Math.max(2, Math.round(Math.sqrt((ntx * nty) / 36)));
        const xs = [], ys = [];
        for (let ti = 0; ti < ntx; ti += stride) xs.push(ti);
        if (xs[xs.length - 1] !== ntx - 1) xs.push(ntx - 1);
        for (let tj = 0; tj < nty; tj += stride) ys.push(tj);
        if (ys[ys.length - 1] !== nty - 1) ys.push(nty - 1);
        const gw = xs.length * 2, gh = ys.length * 2;
        const out = new Float32Array(gw * gh);
        const jobs = [];
        for (let j = 0; j < ys.length; j++) for (let i = 0; i < xs.length; i++) jobs.push([i, j, xs[i], ys[j]]);
        await runPool(jobs, 2, async ([i, j, ti, tj]) => {
          const wx0 = ti * tw, wy0 = tj * th, wx1 = Math.min(iw, wx0 + tw), wy1 = Math.min(ih, wy0 + th);
          const [blk] = await readRastersFast(file, n - 1, img, { window: [wx0, wy0, wx1, wy1], width: 2, height: 2, resampleMethod: 'nearest', interleave: false }, keyPref + (t.path || t.name));
          if (!blk || blk.length < 4) throw new Error('tile blk mismatch');
          out[(j * 2) * gw + i * 2] = blk[0]; out[(j * 2) * gw + i * 2 + 1] = blk[1];
          out[(j * 2 + 1) * gw + i * 2] = blk[2]; out[(j * 2 + 1) * gw + i * 2 + 1] = blk[3];
        });
        sw = gw; sh = gh; d = out;
      } catch (e) { d = null; }
    }
    if (!d) {
      const [raw] = await readRastersFast(file, n - 1, img, { width: sw, height: sh, resampleMethod: 'nearest', interleave: false }, keyPref + (t.path || t.name));
      d = raw instanceof Float32Array ? raw : Float32Array.from(raw);
    }
    const ok = v => v !== nd && v > -1000 && v === v, cx = w / sw, cy = h / sh;
    ovIdbPut(idbKey, { ...packOvData(d, ok), sw, sh, cx, cy, nd });
    return { d, sw, sh, cx, cy, nd, ok };
  }
  function ovTouch(t) {
    const OVR = getOVR(), tk = t.path || t.name || t;
    if (OVR.has(tk)) { const hit = OVR.get(tk); OVR.delete(tk); OVR.set(tk, hit); return true; }
    return false;
  }
  async function ovRaster(t) {
    const OVR = getOVR(), tk = t.path || t.name || t;
    if (OVR.has(tk)) { const hit = OVR.get(tk); OVR.delete(tk); OVR.set(tk, hit); return hit; }
    const p = (async () => {
      const h = await decodeOvHeights(t, 'ovv2:');
      let zmin = Infinity, zmax = -Infinity;
      for (let i = 0; i < h.d.length; i++) { const v = h.d[i]; if (h.ok(v)) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; } }
      const sk = sunKey();
      const cv = await buildOvHillAsync(h.d, h.sw, h.sh, h.cx, h.cy, h.nd, h.ok);
      return { cv, slopeCv: null, elevCv: null, sunKey: sk, slopeSunKey: '', elevKey: '', zmin, zmax, d: h.d, sw: h.sw, sh: h.sh, cx: h.cx, cy: h.cy, nd: h.nd, ok: h.ok };
    })();
    OVR.set(tk, p); p.catch(() => OVR.delete(tk));
    while (OVR.size > OVR_MAX) {
      const oldK = OVR.keys().next().value, oldP = OVR.get(oldK);
      OVR.delete(oldK);
      oldP.then(freeOvRec).catch(() => {});
    }
    return p;
  }
  const _ovT10 = Math.tan(10 * Math.PI / 180) ** 2, _ovT20 = Math.tan(20 * Math.PI / 180) ** 2, _ovT30 = Math.tan(30 * Math.PI / 180) ** 2;
  function ovSlope(rec) {
    if (!rec) return null;
    const sk = sunKey();
    if (rec.slopeCv && rec.slopeCv.width > 0 && rec.slopeSunKey === sk) return rec.slopeCv;
    const { d, sw, sh, cx, cy, ok } = rec;
    const cv = rec.slopeCv && rec.slopeCv.width === sw && rec.slopeCv.height === sh ? rec.slopeCv : document.createElement('canvas');
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
    const ctx = cv.getContext('2d'), im = ctx.createImageData(sw, sh), px = im.data, Ls = sunVecs(), nL = Ls.length;
    for (let r = 0; r < sh; r++) for (let c = 0; c < sw; c++) {
      const i = r * sw + c, v = d[i]; if (!ok(v)) continue;
      const g = (cc, rr) => { cc = Math.min(sw - 1, Math.max(0, cc)); rr = Math.min(sh - 1, Math.max(0, rr)); const x = d[rr * sw + cc]; return ok(x) ? x : v; };
      const dx = (g(c + 1, r) - g(c - 1, r)) / (2 * cx), dy = (g(c, r - 1) - g(c, r + 1)) / (2 * cy);
      const g2 = dx * dx + dy * dy, inv = 1 / Math.sqrt(g2 + 1), nx = -dx * inv, ny = -dy * inv, nz = inv;
      let sh2 = 0; for (let j = 0; j < nL; j++) { const L = Ls[j], dot = nx * L[0] + ny * L[1] + nz * L[2]; if (dot > 0) sh2 += dot; }
      sh2 /= nL; if (SUN.multi) sh2 = Math.max(0, Math.min(1, (sh2 - 0.35) * 1.6 + 0.35));
      const cls = g2 < _ovT10 ? 0 : g2 < _ovT20 ? 1 : g2 < _ovT30 ? 2 : g2 < 1 ? 3 : 4;
      const col = SLOPE_CLASSES[cls][2], k = 0.7 + 0.45 * sh2, o = i * 4;
      px[o] = Math.min(255, col[0] * k); px[o + 1] = Math.min(255, col[1] * k); px[o + 2] = Math.min(255, col[2] * k); px[o + 3] = 255;
    }
    ctx.putImageData(im, 0, 0);
    rec.slopeCv = cv; rec.slopeSunKey = sk;
    return cv;
  }
  function ovElev(rec, zmin, zmax) {
    if (!rec) return null;
    const ek = `${sunKey()}|${zmin}|${zmax}`;
    if (rec.elevCv && rec.elevCv.width > 0 && rec.elevKey === ek) return rec.elevCv;
    const { d, sw, sh, cx, cy, ok } = rec;
    const cv = rec.elevCv && rec.elevCv.width === sw && rec.elevCv.height === sh ? rec.elevCv : document.createElement('canvas');
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
    const ctx = cv.getContext('2d'), im = ctx.createImageData(sw, sh), px = im.data, Ls = sunVecs(), nL = Ls.length;
    const invSpan255 = 255 / Math.max(1e-6, zmax - zmin);
    for (let r = 0; r < sh; r++) for (let c = 0; c < sw; c++) {
      const i = r * sw + c, v = d[i]; if (!ok(v)) continue;
      const g = (cc, rr) => { cc = Math.min(sw - 1, Math.max(0, cc)); rr = Math.min(sh - 1, Math.max(0, rr)); const x = d[rr * sw + cc]; return ok(x) ? x : v; };
      const dx = (g(c + 1, r) - g(c - 1, r)) / (2 * cx), dy = (g(c, r - 1) - g(c, r + 1)) / (2 * cy);
      const inv = 1 / Math.hypot(dx, dy, 1), nx = -dx * inv, ny = -dy * inv, nz = inv;
      let sh2 = 0; for (let j = 0; j < nL; j++) { const L = Ls[j], dot = nx * L[0] + ny * L[1] + nz * L[2]; if (dot > 0) sh2 += dot; }
      sh2 /= nL; if (SUN.multi) sh2 = Math.max(0, Math.min(1, (sh2 - 0.35) * 1.6 + 0.35));
      const idx = Math.max(0, Math.min(255, ((v - zmin) * invSpan255) | 0));
      const col = ELEV_LUT[idx], k = 0.6 + 0.55 * sh2, o = i * 4;
      px[o] = Math.min(255, col[0] * k); px[o + 1] = Math.min(255, col[1] * k); px[o + 2] = Math.min(255, col[2] * k); px[o + 3] = 255;
    }
    ctx.putImageData(im, 0, 0);
    rec.elevCv = cv; rec.elevKey = ek;
    return cv;
  }
  return { toggle, ovTouch, ovRaster, ovSlope, ovPreShadeSlope, ovElev, ovPreShadeElev, ovReshadeHill, shadeInWorker, hiPrepareInWorker, hasWorker, sunKey, get on() { return false; }, get busy() { return false; } };
})();

export { MAP2D };
