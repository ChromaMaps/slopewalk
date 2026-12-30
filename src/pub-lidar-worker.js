// Off-main-thread Mapterhorn Terrarium WebP fetcher + Hillshade/Slope shader (src/pub-lidar-worker.js)
// Keeps 2D map panning & zooming locked at 60 fps with zero main-thread pixel decode stalls.
// Canonical 5-class slope palette matching SLOPE_CLASSES (terrain-mesh.js, mesh-worker.js, stream-worker.js, map2d.js)
const SLOPE_RGB = [[86, 160, 90], [214, 206, 90], [232, 150, 60], [208, 64, 52], [128, 50, 140]];
const ELEV_RAMP = [[0, [38, 94, 64]], [0.25, [94, 140, 72]], [0.5, [196, 184, 112]], [0.75, [160, 110, 70]], [1, [240, 236, 230]]];
const ELEV_LUT = Array.from({ length: 256 }, (_, k) => {
  const t = k / 255;
  for (let i = 1; i < ELEV_RAMP.length; i++) if (t <= ELEV_RAMP[i][0]) {
    const [a, ca] = ELEV_RAMP[i - 1], [b, cb] = ELEV_RAMP[i], f = (t - a) / (b - a);
    return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f];
  }
  return ELEV_RAMP[ELEV_RAMP.length - 1][1];
});
const T10 = Math.tan(10 * Math.PI / 180) ** 2, T20 = Math.tan(20 * Math.PI / 180) ** 2, T30 = Math.tan(30 * Math.PI / 180) ** 2;
let oc = null, octx = null;

function ensureCanvas(sz) {
  if (!oc || oc.width !== sz || oc.height !== sz) {
    oc = new OffscreenCanvas(sz, sz);
    octx = oc.getContext('2d', { willReadFrequently: true });
  }
  return octx;
}

function shade(h, sz, res, mode, sun, zRange) {
  const rgba = new Uint8ClampedArray(sz * sz * 4);
  const az = ((sun.az ?? 315) * Math.PI) / 180;
  const alt = ((sun.alt ?? 45) * Math.PI) / 180;
  const ca = Math.cos(alt), sa = Math.sin(alt);
  const lx = Math.sin(az) * ca, ly = Math.cos(az) * ca;
  const mDirs = sun.multi ? [225, 270, 315, 360].map(d => {
    const r = (d * Math.PI) / 180;
    return [Math.sin(r) * ca, Math.cos(r) * ca];
  }) : null;
  const inv2d = 1 / (2 * res);
  const isSlope = mode === 'slope', isElev = mode === 'elev';
  const zmin = zRange ? zRange[0] : 0, invSpan255 = 255 / Math.max(1e-6, zRange ? zRange[1] - zRange[0] : 1000);

  for (let r = 0; r < sz; r++) {
    const r0 = r > 0 ? r - 1 : 0, r1 = r < sz - 1 ? r + 1 : sz - 1;
    const ro = r * sz, ro0 = r0 * sz, ro1 = r1 * sz;
    for (let c = 0; c < sz; c++) {
      const c0 = c > 0 ? c - 1 : 0, c1 = c < sz - 1 ? c + 1 : sz - 1;
      const gx = (h[ro + c1] - h[ro + c0]) * inv2d;
      const gy = (h[ro0 + c] - h[ro1 + c]) * inv2d;
      const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const nx = -gx * inv, ny = -gy * inv, nz = inv;
      let hs;
      if (mDirs) {
        let s = 0;
        for (let d = 0; d < 4; d++) s += Math.max(0, nx * mDirs[d][0] + ny * mDirs[d][1] + nz * sa);
        hs = Math.max(0, Math.min(1, (s * 0.25 - 0.35) * 1.6 + 0.35));
      } else {
        hs = Math.max(0, nx * lx + ny * ly + nz * sa);
      }
      const o = (ro + c) * 4;
      if (isSlope) {
        const g2 = gx * gx + gy * gy;
        const col = SLOPE_RGB[g2 < T10 ? 0 : g2 < T20 ? 1 : g2 < T30 ? 2 : g2 < 1 ? 3 : 4];
        const s0 = 0.7 + 0.45 * hs;
        rgba[o] = Math.min(255, col[0] * s0);
        rgba[o + 1] = Math.min(255, col[1] * s0);
        rgba[o + 2] = Math.min(255, col[2] * s0);
        rgba[o + 3] = 255;
      } else if (isElev) {
        let idx = ((h[ro + c] - zmin) * invSpan255) | 0;
        if (idx < 0) idx = 0; else if (idx > 255) idx = 255;
        const col = ELEV_LUT[idx], s0 = 0.6 + 0.55 * hs;
        rgba[o] = Math.min(255, col[0] * s0);
        rgba[o + 1] = Math.min(255, col[1] * s0);
        rgba[o + 2] = Math.min(255, col[2] * s0);
        rgba[o + 3] = 255;
      } else {
        // Match local LiDAR overview hillshade contrast & warm tint so local/public edges blend cleanly
        const v = Math.max(30, Math.min(248, Math.round(70 + hs * 165)));
        rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = Math.round(v * 0.98); rgba[o + 3] = 255;
      }
    }
  }
  return rgba;
}

const active = new Map();
const demMap = new Map();
const DEM_KEEP = 18;
function keepDem(key, rec) {
  if (!key) return;
  demMap.delete(key);
  demMap.set(key, rec);
  if (demMap.size > DEM_KEEP) demMap.delete(demMap.keys().next().value);
}

self.onmessage = async e => {
  if (e.data.cancel != null) {
    active.get(e.data.cancel)?.abort();
    return;
  }
  const { id, op, key, url, res, mode, sun, zRange, h: inH, sz: inSz } = e.data;
  if (op === 'shade') {
    let rec = inH ? { h: inH, sz: inSz, res } : demMap.get(key);
    if (!rec) { self.postMessage({ id, ok: false, miss: true }); return; }
    if (inH && key) keepDem(key, rec);
    else if (key) keepDem(key, rec);
    const rgba = shade(rec.h, rec.sz, rec.res, mode, sun, zRange);
    self.postMessage({ id, ok: true, sz: rec.sz, rgba }, [rgba.buffer]);
    return;
  }
  const controller = new AbortController();
  active.set(id, controller);
  try {
    const r = await fetch(url, { signal: controller.signal });
    if (!r.ok) { self.postMessage({ id, ok: false }); return; }
    const blob = await r.blob();
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    if (controller.signal.aborted) { bmp.close?.(); return; }
    const srcW = bmp.width, srcH = bmp.height;
    const ctx = ensureCanvas(srcW);
    ctx.drawImage(bmp, 0, 0);
    bmp.close && bmp.close();
    const d = ctx.getImageData(0, 0, srcW, srcH).data;
    const sz = srcW;   // every downloaded height is used: one 512 px tile covers 512 px of map
    const step = srcW / sz;
    const h = new Float32Array(sz * sz);
    for (let j = 0; j < sz; j++) {
      const sr = Math.min(srcH - 1, Math.floor(j * step)) * srcW;
      const dr = j * sz;
      for (let i = 0; i < sz; i++) {
        const idx = (sr + Math.min(srcW - 1, Math.floor(i * step))) * 4;
        h[dr + i] = d[idx] * 256 + d[idx + 1] + d[idx + 2] / 256 - 32768;
      }
    }
    if (key) keepDem(key, { h: h.slice(), sz, res });
    const rgba = shade(h, sz, res, mode, sun, zRange);
    self.postMessage({ id, ok: true, sz, h, rgba }, [h.buffer, rgba.buffer]);
  } catch (err) {
    if (!controller.signal.aborted) self.postMessage({ id, ok: false });
  } finally { active.delete(id); }
};
