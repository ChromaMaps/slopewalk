import 'sw/map';   // keeps the start-up order: this file runs right after map.js
import * as THREE from 'three';
import { $, PHONE, PERF, toast, renderer, kick, T, mesh } from 'sw/core';
import { runPool } from 'sw/tiles';
import { dropCPU, dropImage, setMeshUv1, setMap } from 'sw/terrain-mesh';
import { renderInfo } from 'sw/change';
import { ll } from 'sw/map';

// ======================================================================
//  IMAGERY DRAPE (Esri World Imagery, reprojected onto the UTM terrain)
// ======================================================================
const IMG_MAX_PX = PERF.imgMax;
const mercPx = (lat, lon, z) => {
  const n = 256 * 2 ** z, s = Math.sin(lat * Math.PI / 180);
  return [(lon + 180) / 360 * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
};
// Shared LRU cache + in-flight dedup for decoded Esri imagery tiles (reused across nearby 3D loads & streamed chunks)
const IMG_TILE_CACHE = new Map(), IMG_INFLIGHT = new Map(), IMG_TILE_MAX = PHONE ? 64 : 160;
addEventListener('pagehide', () => { IMG_TILE_CACHE.clear(); IMG_INFLIGHT.clear(); });
// 6.5 s timeout + async decoding so one stalled edge server never hangs the imagery drape
const loadImg = url => {
  const hit = IMG_TILE_CACHE.get(url);
  if (hit) { IMG_TILE_CACHE.delete(url); IMG_TILE_CACHE.set(url, hit); return Promise.resolve(hit); }
  const inflight = IMG_INFLIGHT.get(url);
  if (inflight) return inflight;
  const p = new Promise((res, rej) => {
    const im = new Image(), to = setTimeout(() => { im.src = ''; rej(new Error('tile timeout')); }, 6500);
    im.crossOrigin = 'anonymous';
    im.decoding = 'async';
    im.onload = () => {
      clearTimeout(to);
      IMG_TILE_CACHE.set(url, im);
      if (IMG_TILE_CACHE.size > IMG_TILE_MAX) IMG_TILE_CACHE.delete(IMG_TILE_CACHE.keys().next().value);
      res(im);
    };
    im.onerror = () => { clearTimeout(to); rej(new Error('tile failed')); };
    im.src = url;
  }).finally(() => { if (IMG_INFLIGHT.get(url) === p) IMG_INFLIGHT.delete(url); });
  IMG_INFLIGHT.set(url, p);
  return p;
};

async function fetchImageryAtZoom(latN, latS, lonW, lonE, z, baseCv, baseMeta, stale = () => false) {
  const [px0, py0] = mercPx(latN, lonW, z), [px1, py1] = mercPx(latS, lonE, z);
  const tx0 = Math.floor(px0 / 256), ty0 = Math.floor(py0 / 256), tx1 = Math.floor(px1 / 256), ty1 = Math.floor(py1 / 256);
  const cv = document.createElement('canvas');
  cv.width = (tx1 - tx0 + 1) * 256; cv.height = (ty1 - ty0 + 1) * 256;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#6b6f66'; ctx.fillRect(0, 0, cv.width, cv.height);
  // Pre-fill with upscaled coarse preview so any failed high-res tile still shows real imagery
  if (baseCv && baseCv.width > 0 && baseCv.height > 0 && baseMeta) {
    const sc = 2 ** (z - baseMeta.z);
    const dx = baseMeta.ox * sc - tx0 * 256, dy = baseMeta.oy * sc - ty0 * 256;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(baseCv, dx, dy, baseCv.width * sc, baseCv.height * sc);
  }
  const coords = [];
  for (let y = ty0; y <= ty1; y++) for (let x = tx0; x <= tx1; x++) coords.push([x, y]);
  let failed = 0;
  const ESRI_CORS = 'https://services.arcgisonline.com/ArcGIS/rest/services/';
  await runPool(coords, 12, async ([x, y]) => {
    if (stale()) return;
    try {
      const im = await loadImg(`${ESRI_CORS}World_Imagery/MapServer/tile/${z}/${y}/${x}`);
      if (!stale()) ctx.drawImage(im, (x - tx0) * 256, (y - ty0) * 256);
    } catch (e) { failed++; }
  });
  if (stale()) { cv.width = 0; cv.height = 0; return null; }
  if (failed === coords.length) { cv.width = 0; cv.height = 0; throw new Error('imagery tiles unavailable'); }
  return { canvas: cv, z, ox: tx0 * 256, oy: ty0 * 256, failed, n: coords.length };
}

// `stale` says when the caller no longer wants the result. Streamed chunks pass their own test:
// their box is never the active terrain T, so the default would always discard their imagery.
async function fetchImagery(t, onPreview, stale = () => T !== t, maxZ = 19) {
  const corners = [ll(t.x0, t.y0), ll(t.x1, t.y0), ll(t.x1, t.y1), ll(t.x0, t.y1)];
  const lats = corners.map(c => c[0]), lons = corners.map(c => c[1]);
  const latN = Math.max(...lats), latS = Math.min(...lats), lonW = Math.min(...lons), lonE = Math.max(...lons);
  // finest zoom (≤19) that keeps the mosaic under IMG_MAX_PX and close to the DEM grid resolution
  let z = maxZ;
  for (; z > 10; z--) {
    const [x0, y0] = mercPx(latN, lonW, z), [x1, y1] = mercPx(latS, lonE, z);
    const mpp = (t.x1 - t.x0) / (x1 - x0);
    if (x1 - x0 <= IMG_MAX_PX && y1 - y0 <= IMG_MAX_PX && mpp >= Math.min(t.cell, 0.3) * 0.6) break;
  }
  const [px0, py0] = mercPx(latN, lonW, z), [px1, py1] = mercPx(latS, lonE, z);
  const fullN = (Math.floor(px1 / 256) - Math.floor(px0 / 256) + 1) * (Math.floor(py1 / 256) - Math.floor(py0 / 256) + 1);
  // Stage 1: instant coarse preview (~4-9 tiles, <0.4 s) whenever full-res needs >12 tiles
  let prev = null;
  if (onPreview && z >= 14 && fullN > 12) {
    const zPrev = Math.max(12, z - 2);
    try {
      prev = await fetchImageryAtZoom(latN, latS, lonW, lonE, zPrev, null, null, stale);
      if (!prev || stale()) { if (prev?.canvas) { prev.canvas.width = 0; prev.canvas.height = 0; } return null; }
      onPreview(prev);
    } catch (e) { prev = null; }
  }
  if (stale()) return null;
  return fetchImageryAtZoom(latN, latS, lonW, lonE, z, prev && prev.canvas, prev, stale);
}

// per-vertex UVs into the mercator mosaic, via a coarse projected lattice (bilinear) — fast and sub-pixel accurate.
// Vertex positions are recomputed from the mesh lattice (the CPU copy of positions is released after upload).
function imageryUVs(img) {
  const G = 24, G1 = G + 1, E0 = T.x0, N1 = T.y1, dx = (T.x1 - T.x0) / G, dy = (T.y1 - T.y0) / G;
  const invDx = 1 / dx, invDy = 1 / dy;
  const latX = new Float64Array(G1 * G1), latY = new Float64Array(G1 * G1);
  for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) {
    const [la, lo] = ll(E0 + i * dx, N1 - j * dy);
    const [px, py] = mercPx(la, lo, img.z);
    const idx = j * G1 + i;
    latX[idx] = px; latY[idx] = py;
  }
  const { vx, vy, step } = T.meshGrid, invW = 1 / img.canvas.width, invH = 1 / img.canvas.height;
  const ox = img.ox, oy = img.oy, cell = T.cell, nx1 = T.nx - 1, ny1 = T.ny - 1;
  const uv = new Float32Array(vx * vy * 2);
  for (let jj = 0; jj < vy; jj++) {
    const r = jj * step < ny1 ? jj * step : ny1;
    let fj = (r + 0.5) * cell * invDy;
    const j = fj >= G ? G - 1 : fj < 0 ? 0 : fj | 0;
    fj -= j; const omj = 1 - fj, row0 = j * G1, row1 = row0 + G1, kRow = jj * vx;
    for (let ii = 0; ii < vx; ii++) {
      const c = ii * step < nx1 ? ii * step : nx1;
      let fi = (c + 0.5) * cell * invDx;
      const i = fi >= G ? G - 1 : fi < 0 ? 0 : fi | 0;
      fi -= i; const omi = 1 - fi;
      const i00 = row0 + i, i10 = i00 + 1, i01 = row1 + i, i11 = i01 + 1;
      const px = (latX[i00] * omi + latX[i10] * fi) * omj + (latX[i01] * omi + latX[i11] * fi) * fj;
      const py = (latY[i00] * omi + latY[i10] * fi) * omj + (latY[i01] * omi + latY[i11] * fi) * fj;
      const o = (kRow + ii) * 2;
      uv[o] = (px - ox) * invW; uv[o + 1] = (py - oy) * invH;
    }
  }
  return uv;
}

let imgTex = null, imgFor = null, imgPending = null;
async function ensureImagery() {
  if (!T || !mesh) return false;
  if (imgFor === T && imgTex) return true;
  if (imgPending && imgPending.T === T) return imgPending.p;
  const myT = T;
  const applyImg = (img, isFinal) => {
    if (T !== myT || !img) return;
    if (imgTex) {
      if (imgTex.image && imgTex.image.tagName === 'CANVAS') { imgTex.image.width = 0; imgTex.image.height = 0; }
      imgTex.dispose();
    }
    const tex0 = new THREE.CanvasTexture(img.canvas);
    imgTex = isFinal ? dropImage(tex0) : tex0;
    imgTex.colorSpace = THREE.SRGBColorSpace; imgTex.flipY = false; imgTex.channel = 1;
    imgTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    if (isFinal) imgFor = myT;
    myT.imgZ = img.z;
    myT.imgMeta = { z: img.z, ox: img.ox, oy: img.oy, canvas: { width: img.canvas.width, height: img.canvas.height } };
    if (mesh && T === myT) {
      setMeshUv1(new THREE.BufferAttribute(imageryUVs(myT.imgMeta), 2).onUpload(dropCPU));
      if ($('colour').value === 'img') setMap(imgTex);
    }
    if (isFinal && img.failed) toast(`${img.failed} of ${img.n} imagery tiles failed to load.`);
    renderInfo();
    kick();
  };
  const p = (async () => {
    try {
      const img = await fetchImagery(myT, prev => applyImg(prev, false));
      if (T !== myT) return false;
      applyImg(img, true);
      return true;
    } catch (err) {
      console.warn(err);
      if (T === myT) toast('Esri imagery unavailable (offline?) — showing hillshade.');
      if (imgPending && imgPending.T === myT) imgPending = null;   // allow a retry next time Imagery is picked
      return false;
    }
  })();
  imgPending = { T: myT, p };
  return p;
}

// Other files change these through a setter: an import is read-only.
export function set_imgTex(v) { return imgTex = v; }
export function set_imgFor(v) { return imgFor = v; }
export function set_imgPending(v) { return imgPending = v; }

export { mercPx, fetchImagery, imageryUVs, imgTex, imgFor, ensureImagery };
