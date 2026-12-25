// Off-main-thread Mapterhorn Terrarium WebP fetcher + Hillshade/Slope shader (src/pub-lidar-worker.js)
// Keeps 2D map panning & zooming locked at 60 fps with zero main-thread pixel decode stalls.
// Canonical 5-class slope palette matching SLOPE_CLASSES (terrain-mesh.js, mesh-worker.js, stream-worker.js, map2d.js)
const SLOPE_RGB = [[86, 160, 90], [214, 206, 90], [232, 150, 60], [208, 64, 52], [128, 50, 140]];
const T10 = Math.tan(10 * Math.PI / 180) ** 2, T20 = Math.tan(20 * Math.PI / 180) ** 2, T30 = Math.tan(30 * Math.PI / 180) ** 2;
let oc = null, octx = null;

function ensureCanvas(sz) {
  if (!oc || oc.width !== sz || oc.height !== sz) {
    oc = new OffscreenCanvas(sz, sz);
    octx = oc.getContext('2d', { willReadFrequently: true });
  }
  return octx;
}

function shade(h, sz, res, mode, sun) {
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
  const isSlope = mode === 'slope';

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
        hs = s * 0.25;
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
      } else {
        const v = Math.max(24, Math.min(248, Math.round(32 + hs * 212)));
        rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = Math.min(255, v + 3); rgba[o + 3] = 255;
      }
    }
  }
  return rgba;
}

const active = new Map();
self.onmessage = async e => {
  if (e.data.cancel != null) {
    active.get(e.data.cancel)?.abort();
    return;
  }
  const { id, url, res, mode, sun } = e.data;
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
    const rgba = shade(h, sz, res, mode, sun);
    self.postMessage({ id, ok: true, sz, h, rgba }, [h.buffer, rgba.buffer]);
  } catch (err) {
    if (!controller.signal.aborted) self.postMessage({ id, ok: false });
  } finally { active.delete(id); }
};
