import 'sw/load-terrain';   // keeps the start-up order: this file runs right after load-terrain.js
import * as THREE from 'three';
import { $, PHONE, AUTO_VERTS, busy, toast, renderer, scene, kick, T, mesh, set_mesh, vex } from 'sw/core';
import { CHG, SNOWMAT, applyColour } from 'sw/change';
import { imageryUVs, imgFor } from 'sw/imagery';
import { STREAM } from 'sw/autoload';
import { RENDER_BUDGET } from 'sw/loop';
import { LMAP, PUB_LIDAR } from 'sw/controls-ui';

// ---------- terrain analysis ----------
const SUN = { az: 315, alt: 45, multi: false };
let TOD_ON = false;   // day & night mode owns the 3D sun light when true
// Hillshade from stored gradients. Multi: four azimuths (225/270/315/360) blended, as in multi-directional hillshade.
function updateHillshade() {
  const key = `${SUN.az}|${SUN.alt}|${SUN.multi}`;
  if (T.HS && T.hsKey === key) return false;
  if (!T.HS) T.HS = new Uint8Array(T.nx * T.ny);
  const { GX, GY, HS } = T, n = HS.length;
  const alt = SUN.alt * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
  const dirs = SUN.multi ? [225, 270, 315, 360] : [SUN.az];
  // light vectors (x east, y north, z up), pointing toward the sun
  const Ls = dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });
  for (let i = 0; i < n; i++) {
    const gx = GX[i]; if (gx !== gx) { HS[i] = 0; continue; }
    const gy = GY[i], inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
    const nx = -gx * inv, ny = -gy * inv, nz = inv;          // surface normal
    let v = 0;
    for (const L of Ls) { const d = nx * L[0] + ny * L[1] + nz * L[2]; v += d > 0 ? d : 0; }
    v /= Ls.length;
    if (SUN.multi) v = (v - 0.35) * 1.6 + 0.35;   // multi-direction is flatter on average: stretch contrast
    HS[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
  }
  T.hsKey = key;
  return true;
}

// NaN-aware box blur (2 passes ≈ Gaussian), radius in cells
function smooth(H, nx, ny, rad) {
  if (rad < 1) return H;
  const tmp = new Float32Array(nx * ny), out = new Float32Array(nx * ny);
  let src = H;
  for (let pass = 0; pass < 2; pass++) {       // 2 box passes ≈ Gaussian; src → tmp (rows) → out (cols)
    for (let r = 0; r < ny; r++) {
      let sum = 0, cnt = 0; const o = r * nx;
      for (let c = -rad; c < nx; c++) {
        const add = c + rad; if (add < nx) { const v = src[o + add]; if (v === v) { sum += v; cnt++; } }
        const rem = c - rad - 1; if (rem >= 0) { const v = src[o + rem]; if (v === v) { sum -= v; cnt--; } }
        if (c >= 0) tmp[o + c] = cnt ? sum / cnt : NaN;
      }
    }
    for (let c = 0; c < nx; c++) {
      let sum = 0, cnt = 0;
      for (let r = -rad; r < ny; r++) {
        const add = r + rad; if (add < ny) { const v = tmp[add * nx + c]; if (v === v) { sum += v; cnt++; } }
        const rem = r - rad - 1; if (rem >= 0) { const v = tmp[rem * nx + c]; if (v === v) { sum -= v; cnt--; } }
        if (r >= 0) out[r * nx + c] = cnt ? sum / cnt : NaN;
      }
    }
    src = out;                                   // second pass reads out, writes tmp then out (column pass reads tmp only)
  }
  for (let i = 0; i < out.length; i++) if (H[i] !== H[i]) out[i] = NaN;
  return out;
}

// Curvature (1/100 m, ArcGIS sign: + convex crests/scarp edges, − concave gullies/scarp toes)
function getCurvature(scaleM) {
  if (T.curv[scaleM]) return T.curv[scaleM];
  T.curv = {};                                   // keep one scale only
  const { nx, ny, cell } = T;
  const rad = Math.max(1, Math.round(scaleM / cell / 2));
  const B = smooth(T.H, nx, ny, rad), C = new Float32Array(nx * ny);
  const st = Math.max(1, Math.round(scaleM / cell / 2)), k = -100 / (st * cell) ** 2;
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
    const i = r * nx + c, z = B[i];
    if (z !== z || r < st || c < st || r >= ny - st || c >= nx - st) { C[i] = NaN; continue; }
    const l = B[i - st], rr = B[i + st], u = B[i - st * nx], d = B[i + st * nx];
    C[i] = (l === l && rr === rr && u === u && d === d) ? (l + rr + u + d - 4 * z) * k : NaN;
  }
  // robust colour range: 98th percentile of |curvature| from a sample
  const samp = [];
  for (let i = 0; i < C.length; i += Math.max(1, Math.floor(C.length / 50000))) if (C[i] === C[i]) samp.push(Math.abs(C[i]));
  samp.sort((a, b) => a - b);
  const lim = samp.length ? Math.max(1e-3, samp[Math.floor(samp.length * 0.98)]) : 1;
  return (T.curv[scaleM] = { C, lim });
}

// Contours: marching squares on a lightly smoothed grid, decimated to ≤ ~1400 cells a side (runs off-thread in MESH_W)
const contourGroup = new THREE.Group();
contourGroup.userData.land = true; scene.add(contourGroup);
let contourReq = 0;
function clearContours() {
  for (const o of [...contourGroup.children]) { contourGroup.remove(o); o.geometry.dispose(); o.material.dispose(); }
}
function applyContourBuffers(minor, major, truncated) {
  clearContours();
  if (truncated) toast('Too many contour lines — try a larger interval.');
  const add = (arr, color, opacity) => {
    if (!arr || !arr.length) return;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(arr, 3).onUpload(dropCPU));
    contourGroup.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity })));
  };
  add(minor, 0x3a2a18, 0.55);
  add(major, 0x2a1608, 0.95);
  contourGroup.scale.y = vex;
  kick();
}
function buildContoursSync(iv, lift) {
  const step = Math.max(1, Math.ceil(Math.max(T.nx, T.ny) / 1400));
  const B = smooth(T.H, T.nx, T.ny, Math.max(1, Math.round(0.5 / T.cell)));
  const gx = Math.floor((T.nx - 1) / step) + 1, gy = Math.floor((T.ny - 1) / step) + 1;
  const G = new Float32Array(gx * gy);
  for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) G[j * gx + i] = B[Math.min(T.ny - 1, j * step) * T.nx + Math.min(T.nx - 1, i * step)];
  const grow = () => ({ a: new Float32Array(1 << 16), n: 0 });
  const put = (buf, v0, v1, v2, v3, v4, v5) => {
    if (buf.n + 6 > buf.a.length) { const b = new Float32Array(buf.a.length * 2); b.set(buf.a); buf.a = b; }
    const a = buf.a; let n = buf.n; a[n++] = v0; a[n++] = v1; a[n++] = v2; a[n++] = v3; a[n++] = v4; a[n++] = v5; buf.n = n;
  };
  const minor = grow(), major = grow(), majorEvery = iv * 5;
  const X = i => T.x0 + (i * step + 0.5) * T.cell - T.cx, Z = j => -(T.y1 - (j * step + 0.5) * T.cell - T.cy);
  let segs = 0, truncated = false;
  outer: for (let j = 0; j < gy - 1; j++) for (let i = 0; i < gx - 1; i++) {
    const a = G[j * gx + i], b = G[j * gx + i + 1], c = G[(j + 1) * gx + i + 1], d = G[(j + 1) * gx + i];
    if (a !== a || b !== b || c !== c || d !== d) continue;
    const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
    for (let L = Math.ceil(lo / iv) * iv; L <= hi; L += iv) {
      const pts = [];
      const cross = (z1, z2, x1, y1, x2, y2) => {
        if ((z1 < L) !== (z2 < L)) { const t = (L - z1) / (z2 - z1); pts.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]); }
      };
      cross(a, b, i, j, i + 1, j); cross(b, c, i + 1, j, i + 1, j + 1);
      cross(c, d, i + 1, j + 1, i, j + 1); cross(d, a, i, j + 1, i, j);
      if (pts.length < 2) continue;
      const arr = Math.abs(L / majorEvery - Math.round(L / majorEvery)) < 1e-6 ? major : minor;
      const y = L - T.z0 + lift;
      const push = (p, q) => { put(arr, X(p[0]), y, Z(p[1]), X(q[0]), y, Z(q[1])); segs++; };
      if (pts.length === 2) push(pts[0], pts[1]);
      else { push(pts[0], pts[1]); push(pts[2], pts[3]); }
    }
    if (segs > 3e6) { truncated = true; break outer; }
  }
  applyContourBuffers(minor.a.slice(0, minor.n), major.a.slice(0, major.n), truncated);
}
async function buildContours() {
  const req = ++contourReq;
  clearContours();
  const iv = parseFloat($('contours').value);
  const myT = T;
  if (!myT || !iv) return;
  const lift = 0.04 + (myT.meshStep || myT.cell) * 0.12;   // just clears the mesh (log depth buffer keeps it visible)
  try {
    const res = await MESH_W.contours(myT, iv, lift);
    if (req !== contourReq || T !== myT) return;
    applyContourBuffers(res.minor, res.major, res.truncated);
  } catch (err) {
    if (req === contourReq && T === myT) buildContoursSync(iv, lift);
  }
}
$('contours').onchange = async () => {
  if (typeof LMAP !== 'undefined' && LMAP && LMAP.on) LMAP.refreshContours?.();
  if (!T) return;
  busy('Drawing contours…'); try { await buildContours(); } finally { busy(null); }
};

// ---------- colour ----------
const ELEV_RAMP = [[0,[38,94,64]],[0.25,[94,140,72]],[0.5,[196,184,112]],[0.75,[160,110,70]],[1,[240,236,230]]];
const SLOPE_CLASSES = [
  [0, 10, [86, 160, 90], '0–10°'],
  [10, 20, [214, 206, 90], '10–20°'],
  [20, 30, [232, 150, 60], '20–30°'],
  [30, 45, [208, 64, 52], '30–45°'],
  [45, 91, [128, 50, 140], '> 45°'],
];
function ramp(t, R) {
  t = Math.min(1, Math.max(0, t));
  for (let i = 1; i < R.length; i++) if (t <= R[i][0]) {
    const [a, ca] = R[i - 1], [b, cb] = R[i], k = (t - a) / (b - a);
    return [ca[0] + (cb[0] - ca[0]) * k, ca[1] + (cb[1] - ca[1]) * k, ca[2] + (cb[2] - ca[2]) * k];
  }
  return R[R.length - 1][1];
}
const ELEV_LUT = Array.from({ length: 256 }, (_, i) => ramp(i / 255, ELEV_RAMP));
let texture = null;
const texKey = kind => `${kind}|${SUN.az}|${SUN.alt}|${SUN.multi}` + (kind === 'curv' ? '|' + $('curvScale').value : '') + (kind === 'chg' && T && T.CH ? `|${CHG.thr}|${CHG.sign}|${CHG.lim}|${CHG.align}|${CHG.smooth}|${CHG.opacity}|${CHG.style}|${CHG.coreg}|${CHG.slopeAware}|${CHG.hErr}|${CHG.minA}|${T.CH.id}` : '');

// ---------- drainage (v12a) ----------
// Runs in a background worker: Priority-Flood pit fill → D8 flow direction → flow accumulation.
// Depressions ≥ POND_MIN deep are kept as ponds; shallower pits are treated as LiDAR noise and filled.
// Wetness = topographic wetness index TWI = ln(a / tanβ), a = upslope area per unit contour width (m), β = local slope.
const POND_MIN = 0.3;          // m
const D8X = [1, 1, 0, -1, -1, -1, 0, 1], D8Y = [0, 1, 1, 1, 0, -1, -1, -1];   // same order as the worker (row +1 = south)
const CHANNEL_M2 = 5000;       // contributing area that counts as a channel
const DRAIN = (() => {
  let job = null, url = null;
  // one-area cache: going back to the previous area (same grid) reuses its drainage instead of re-running it
  let last = null;
  const keyOf = t => [t.x0, t.y0, t.x1, t.y1, t.cell, t.nx, t.ny, t.tiles.join('|')].join(',');
  function cancel() { if (job) { job.w.terminate(); job.fail(new Error('cancelled')); job = null; } }
  function run(onProgress) {
    if (!T) return Promise.reject(new Error('no terrain'));
    if (T.DR) return Promise.resolve(T.DR);
    if (last && last.key === keyOf(T)) { T.DR = last.DR; return Promise.resolve(T.DR); }
    if (job && job.T === T) { if (onProgress) job.onps.push(onProgress); return job.p; }
    cancel();
    const myT = T;
    if (!url) url = URL.createObjectURL(new Blob([$('drainSrc').textContent], { type: 'text/javascript' }));
    const w = new Worker(url);
    const j = { T: myT, w, onps: onProgress ? [onProgress] : [] };
    j.p = new Promise((res, rej) => {
      j.fail = rej;
      w.onmessage = e => {
        const m = e.data;
        if (m.progress != null) { for (const f of j.onps) f(m.progress); return; }
        w.terminate(); if (job === j) job = null;
        if (m.error) return rej(new Error(m.error));
        if (T !== myT) return rej(new Error('stale'));
        myT.DR = finish(myT, m); last = { key: keyOf(myT), DR: myT.DR }; res(myT.DR);
      };
      w.onerror = e => { w.terminate(); if (job === j) job = null; rej(new Error(e.message || 'worker failed')); };
    });
    const H = myT.H.slice();                       // copy; the original stays with the terrain
    w.postMessage({ H, nx: myT.nx, ny: myT.ny, cell: myT.cell, pondMin: POND_MIN }, [H.buffer]);
    job = j; return j.p;
  }
  function finish(t, m) {
    const s = [], step = Math.max(1, Math.floor(t.nx * t.ny / 200000));
    for (let i = 0; i < t.nx * t.ny; i += step) { const v = twiAt(t, m, i); if (v === v) s.push(v); }
    s.sort((a, b) => a - b);
    m.lo = s[Math.floor(s.length * 0.02)] ?? 0; m.hi = s[Math.floor(s.length * 0.98)] ?? 1;
    if (!(m.hi > m.lo)) m.hi = m.lo + 1;
    return m;
  }
  function clearCache() { last = null; }
  addEventListener('pagehide', () => { cancel(); last = null; if (url) { URL.revokeObjectURL(url); url = null; } });
  return { run, cancel, clearCache };
})();
function twiAt(t, dr, i) {
  if (dr.dir[i] === 255) return NaN;
  const tb = Math.max(Math.hypot(t.GX[i], t.GY[i]), 0.001);
  return Math.log(dr.A[i] * t.cell / tb);
}
const WET_RAMP = [[0, [214, 196, 158]], [0.35, [178, 196, 140]], [0.6, [96, 176, 160]], [0.8, [58, 136, 196]], [1, [34, 78, 170]]];
const WET_LUT = Array.from({ length: 256 }, (_, k) => {
  const t = k / 255; let a = WET_RAMP[0], b = WET_RAMP[WET_RAMP.length - 1];
  for (let j = 0; j < WET_RAMP.length - 1; j++) if (t >= WET_RAMP[j][0] && t <= WET_RAMP[j + 1][0]) { a = WET_RAMP[j]; b = WET_RAMP[j + 1]; break; }
  const f = (t - a[0]) / (b[0] - a[0] || 1); return a[1].map((v, q) => v + (b[1][q] - v) * f);
});

// ---------- off-thread 3D mesh & hillshade/colour worker (Performance Pack 1) ----------
const MESH_W = (() => {
  let w = null, reqSeq = 0, gidSeq = 0, sentGid = 0, broken = false;
  const pend = new Map();
  function ensure() {
    if (broken) return null;
    if (!w) {
      try {
        w = new Worker(new URL('./src/mesh-worker.js?v=4', location.href));
        w.onmessage = e => {
          const m = e.data, p = pend.get(m.reqId);
          if (!p) return;
          pend.delete(m.reqId);
          if (m.error) p.rej(new Error(m.error)); else p.res(m);
        };
        w.onerror = e => {
          broken = true;
          for (const p of pend.values()) p.rej(new Error('mesh-worker failed'));
          pend.clear();
          try { w.terminate(); } catch (_) {}
          w = null;
        };
      } catch (err) { broken = true; return null; }
    }
    return w;
  }
  function syncGrid(t) {
    const wk = ensure(); if (!wk || !t) return null;
    if (!t._gid) t._gid = ++gidSeq;
    if (sentGid !== t._gid) {
      // Send only H (cuts structured-clone payload 3x; worker derives GX/GY from H off-thread)
      wk.postMessage({
        op: 'setGrid', gridId: t._gid, nx: t.nx, ny: t.ny, cell: t.cell,
        x0: t.x0, y1: t.y1, cx: t.cx, cy: t.cy, z0: t.z0, zmin: t.zmin, zmax: t.zmax,
        H: t.H,
      });
      sentGid = t._gid;
    }
    return wk;
  }
  function call(t, msg) {
    const wk = syncGrid(t);
    if (!wk) return Promise.reject(new Error('no-worker'));
    const reqId = ++reqSeq;
    return new Promise((res, rej) => {
      pend.set(reqId, { res, rej });
      wk.postMessage({ ...msg, reqId, gridId: t._gid });
    });
  }
  addEventListener('pagehide', () => {
    for (const p of pend.values()) p.rej(new Error('unload'));
    pend.clear();
    if (w) { try { w.terminate(); } catch (_) {} w = null; sentGid = 0; }   // after the Back button a new worker needs the grid again
  });
  return {
    mesh: (t, step, texKind, sun, curvScale) => call(t, { op: 'mesh', step, texKind, sun, curvScale }),
    tex: (t, kind, sun, curvScale) => call(t, { op: 'tex', kind, sun, curvScale }),
    contours: (t, iv, lift) => call(t, { op: 'contours', iv, lift }),
    canTex: k => k === 'hill' || k === 'slope' || k === 'elev' || k === 'curv',
  };
})();

// Upload RGBA Uint8Array directly as a Three.js DataTexture (skips 2D <canvas> + putImageData copy)
function makeDataTexture(px, nx, ny, key) {
  const tex = new THREE.DataTexture(px, nx, ny, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.flipY = false;
  tex.needsUpdate = true;
  tex.userData.kind = key;
  tex.onUpdate = () => { tex.image = { data: null, width: nx, height: ny }; tex.onUpdate = null; };
  return tex;
}

function makeTexture(kind) {
  updateHillshade();
  const { nx, ny, H, GX, GY, HS, zmin, zmax } = T;
  const t10 = Math.tan(10 * Math.PI / 180) ** 2, t20 = Math.tan(20 * Math.PI / 180) ** 2, t30 = Math.tan(30 * Math.PI / 180) ** 2, t45 = 1;
  const CV = kind === 'curv' ? getCurvature(+$('curvScale').value) : null;
  const CHd = kind === 'chg' && T.CH ? CHG.view() : null, cThr = CHG.thr, cLim = CHG.lim, cSg = CHG.sign;
  const DRn = kind === 'wet' ? T.DR : null, chA = CHANNEL_M2 / (T.cell * T.cell), cellLen = T.cell;
  const px = new Uint8Array(nx * ny * 4);
  const span = Math.max(1e-6, zmax - zmin);
  for (let i = 0; i < nx * ny; i++) {
    const z = H[i], o = i * 4;
    if (z !== z) { px[o + 3] = 0; continue; }
    const hs = HS[i] / 255;
    let r, g, b;
    if (kind === 'hill' || (kind === 'chg' && !CHd) || (kind === 'wet' && !DRn)) { const v = 75 + 180 * hs; r = v; g = v * 0.99; b = v * 0.96; }
    else if (kind === 'chg') {
      // diverging over a pale hillshade: red = ground gained (fill, deposit, bulge), blue = ground lost (cut, erosion, slumping out)
      const d = CHd[i] * cSg, v = 70 + 170 * hs, ad = Math.abs(d), op = CHG.opacity ?? 0.9;
      r = v; g = v * 0.99; b = v * 0.97;
      if (op > 0.001) {
        if (d === d && CHG.style === 'class') {
          const k = chgClass(ad, cLim);
          if (k >= 0 && ad > cThr) { const c = (d < 0 ? CHG_RGB.loss : CHG_RGB.gain)[k], f = 0.82 + 0.26 * hs; r += (c[0] * f - r) * op; g += (c[1] * f - g) * op; b += (c[2] * f - b) * op; }
        } else if (d === d && ad > cThr * 0.5) {
          // a = how strongly the change shows: fades in from half the noise floor, full by the floor + 20 % of the range
          const a = Math.min(1, (ad - cThr * 0.5) / Math.max(1e-3, cThr * 0.5 + 0.2 * (cLim - cThr))) * op, t = Math.min(1, ad / cLim);
          const c = d < 0 ? CHG_LOSS(t) : CHG_GAIN(t), k = 0.72 + 0.4 * hs;
          r += (c[0] * k - r) * a; g += (c[1] * k - g) * a; b += (c[2] * k - b) * a;
        }
      }
    }
    else if (kind === 'elev') { const c = ELEV_LUT[Math.max(0, Math.min(255, ((z - zmin) / span * 255) | 0))], k = 0.6 + 0.55 * hs; r = c[0] * k; g = c[1] * k; b = c[2] * k; }
    else if (kind === 'curv') {
      // diverging: blue (concave) – pale (flat) – red (convex), over hillshade
      const v = CV.C[i], t = v === v ? Math.max(-1, Math.min(1, v / CV.lim)) : 0, k = 0.62 + 0.5 * hs;
      const c = t >= 0 ? [236 - 30 * t, 228 - 150 * t, 214 - 170 * t] : [236 + 180 * t, 228 + 90 * t, 214 + 10 * t];
      r = c[0] * k; g = c[1] * k; b = c[2] * k;
    }
    else if (kind === 'wet') {
      const d = DRn.D[i], k = 0.66 + 0.48 * hs;
      if (d > 0) { const t = Math.min(1, d / 2); r = 70 - 40 * t; g = 140 - 70 * t; b = 225 - 45 * t; }
      else if (DRn.A[i] >= chA) { r = 30 * k; g = 112 * k; b = 236 * k; }
      else {
        const tb = Math.max(Math.sqrt(GX[i] * GX[i] + GY[i] * GY[i]), 0.001);
        const t = (Math.log(DRn.A[i] * cellLen / tb) - DRn.lo) / (DRn.hi - DRn.lo);
        const c = WET_LUT[t <= 0 ? 0 : t >= 1 ? 255 : (t * 255) | 0]; r = c[0] * k; g = c[1] * k; b = c[2] * k;
      }
    }
    else { const g2 = GX[i] * GX[i] + GY[i] * GY[i]; const cls = g2 < t10 ? 0 : g2 < t20 ? 1 : g2 < t30 ? 2 : g2 < t45 ? 3 : 4;
           const c = SLOPE_CLASSES[cls][2], k = 0.7 + 0.45 * hs; r = c[0] * k; g = c[1] * k; b = c[2] * k; }
    px[o] = r > 255 ? 255 : r; px[o + 1] = g > 255 ? 255 : g; px[o + 2] = b > 255 ? 255 : b; px[o + 3] = 255;
  }
  return makeDataTexture(px, nx, ny, texKey(kind));
}
function renderLegend(kind) {
  const L = $('legend');
  if (kind !== 'chg') { L.classList.remove('chMin'); L.style.left = L.style.top = L.style.right = L.style.bottom = ''; L.style.pointerEvents = ''; if (typeof CHG !== 'undefined' && CHG.clearProbe) CHG.clearProbe(); }
  if (kind === 'slope') {
    L.innerHTML = '<div class="k" style="margin-bottom:4px">Slope angle</div>' +
      SLOPE_CLASSES.map(c => `<div class="lr"><i style="background:rgb(${c[2]})"></i>${c[3]}</div>`).join('');
    L.style.display = 'block';
  } else if (kind === 'elev') {
    const [lo, hi] = typeof STREAM !== 'undefined' && STREAM && STREAM.active ? STREAM.elevationRange
      : T ? [T.zmin, T.zmax]
      : (typeof LMAP !== 'undefined' && LMAP && LMAP.on ? LMAP.elevRange : (typeof PUB_LIDAR !== 'undefined' && PUB_LIDAR ? PUB_LIDAR.elevRange : [0, 1000]));
    L.innerHTML = `<div class="k" style="margin-bottom:4px">Elevation (m)</div>
      <div style="width:150px;height:10px;border-radius:3px;background:linear-gradient(90deg,${ELEV_RAMP.map(r => `rgb(${r[1]})`).join(',')})"></div>
      <div style="display:flex;justify-content:space-between;font-size:11px" class="k"><span>${lo.toFixed(1)}</span><span>${hi.toFixed(1)}</span></div>`;
    L.style.display = 'block';
  } else if (kind === 'curv') {
    const c = T?.curv?.[+$('curvScale').value];
    L.innerHTML = `<div class="k" style="margin-bottom:4px">Curvature (${$('curvScale').selectedOptions[0].text})</div>
      <div style="width:170px;height:10px;border-radius:3px;background:linear-gradient(90deg,rgb(56,138,224),rgb(236,228,214),rgb(206,78,44))"></div>
      <div style="display:flex;justify-content:space-between;font-size:11px" class="k"><span>concave</span><span>flat</span><span>convex</span></div>
      <div class="k" style="font-size:11px;margin-top:4px">Gullies, scarp toes · crests, scarp edges${c ? ` · ±${c.lim.toFixed(2)}` : ''}</div>`;
    L.style.display = 'block';
  } else if (kind === 'wet') {
    const d = T?.DR;
    L.innerHTML = !d ? `<div class="k" style="margin-bottom:4px">Wetness (drainage)</div>
      <div style="width:170px;height:6px;border-radius:3px;background:var(--line);overflow:hidden"><div id="drainBar" style="height:100%;width:0;background:var(--acc)"></div></div>
      <div class="k" style="font-size:11px;margin-top:4px" id="drainPct">Computing flow paths…</div>`
      : `<div class="k" style="margin-bottom:4px">Wetness (TWI)</div>
      <div style="width:170px;height:10px;border-radius:3px;background:linear-gradient(90deg,${WET_RAMP.map(r => `rgb(${r[1]})`).join(',')})"></div>
      <div style="display:flex;justify-content:space-between;font-size:11px" class="k"><span>dry</span><span>wet</span></div>
      <div class="lr"><i style="background:rgb(30,112,236)"></i>Channel (drains ≥ ${CHANNEL_M2.toLocaleString()} m²)</div>
      <div class="lr"><i style="background:rgb(50,105,200)"></i>Pond ≥ ${POND_MIN} m deep (${d.ponds})</div>
      <div class="k" style="font-size:11px;margin-top:4px;max-width:200px">Screening: where water goes and gathers. Not flow rates. Berms without culverts show as false ponds.</div>`;
    L.style.display = 'block';
  } else if (kind === 'chg' && !CHG.files.length && !PHONE) {
    L.innerHTML = ''; L.style.display = 'none';
  } else if (kind === 'chg') {
    if (CHG.hold && L.querySelector('#chThr')) return;      // its slider is being dragged: a new panel would take it away
    const had = L.contains(document.activeElement) && document.activeElement.id;
    L.innerHTML = CHG.legend(); L.style.display = 'block'; CHG.wire();
    if (had) $(had)?.focus({ preventScroll: true });
  } else if (kind === 'img') {
    L.innerHTML = '<div class="k">Imagery © Esri, Maxar, Earthstar Geographics</div>';
    L.style.display = 'block';
  } else L.style.display = 'none';
}

// ---------- mesh ----------
// After a buffer/texture is on the GPU, the CPU copy is dead weight: release it (three.js-recommended pattern)
function dropCPU() { this.array = null; }
function dropImage(tex) { tex.onUpdate = () => { const img = tex.image; const w = img?.width || 0, h = img?.height || 0; if (img && img.tagName === 'CANVAS') { img.width = 0; img.height = 0; } tex.image = { width: w, height: h }; tex.onUpdate = null; }; return tex; }

function setMeshUv1(attr) {
  if (!mesh) return;
  const tiles = mesh.userData?.tiles;
  if (tiles && tiles.length) {
    for (const tm of tiles) tm.geometry.setAttribute('uv1', attr);
  } else if (mesh.geometry) {
    mesh.geometry.setAttribute('uv1', attr);
  }
  mesh.userData.hasUv1 = true;
}

function disposeMesh() {
  if (!mesh) return;
  const tiles = mesh.userData?.tiles;
  if (tiles && tiles.length) {
    for (const tm of tiles) {
      const ud = tm.userData || {};
      if (ud.motionIdx && tm.geometry.index !== ud.motionIdx) {
        const tmp = new THREE.BufferGeometry(); tmp.setIndex(ud.motionIdx); tmp.dispose();
      }
      if (ud.fullIdx && tm.geometry.index !== ud.fullIdx) {
        const tmp = new THREE.BufferGeometry(); tmp.setIndex(ud.fullIdx); tmp.dispose();
      }
      tm.geometry.dispose();
    }
    scene.remove(mesh);
    mesh.material.dispose();
  } else {
    const ud = mesh.userData || {};
    if (ud.motionIdx && mesh.geometry.index !== ud.motionIdx) {
      const tmp = new THREE.BufferGeometry(); tmp.setIndex(ud.motionIdx); tmp.dispose();
    }
    if (ud.fullIdx && mesh.geometry.index !== ud.fullIdx) {
      const tmp = new THREE.BufferGeometry(); tmp.setIndex(ud.fullIdx); tmp.dispose();
    }
    scene.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose();
  }
  set_mesh(null);
  if (typeof RENDER_BUDGET !== 'undefined') RENDER_BUDGET.onMeshChanged();
}

function meshStepFor(t) {
  const d = $('detail').value;
  return d === 'auto' ? Math.max(1, Math.ceil(Math.sqrt(t.valid / AUTO_VERTS)))
                      : Math.max(1, Math.round(parseFloat(d) / t.cell));
}

function installMesh(res, kind) {
  disposeMesh();
  const posAttr = new THREE.BufferAttribute(res.pos, 3).onUpload(dropCPU);
  const normAttr = new THREE.BufferAttribute(res.norm, 3).onUpload(dropCPU);
  const uvAttr = new THREE.BufferAttribute(res.uv, 2).onUpload(dropCPU);
  T.meshStep = res.step * T.cell;
  T.meshGrid = { vx: res.vx, vy: res.vy, step: res.step };
  if (res.texKind === 'curv' && res.curvLim != null) {
    const sc = +$('curvScale').value;
    T.curv = { [sc]: { C: res.curvC || (T.curv[sc] && T.curv[sc].C) || null, lim: res.curvLim } };
  }
  if (texture) texture.dispose();
  const baseKind = kind === 'img' || (kind === 'wet' && !T.DR) ? 'hill' : kind;
  texture = res.rgba && res.texKind === baseKind
    ? makeDataTexture(res.rgba, res.nx, res.ny, texKey(baseKind))
    : makeTexture(baseKind);
  const mat = SNOWMAT(new THREE.MeshLambertMaterial({ map: texture, side: THREE.FrontSide }));
  const rawTiles = res.tiles && res.tiles.length ? res.tiles : [{ idx: res.idx, motionIdx: res.motionIdx, box: res.box }];
  const tileMeshes = [];
  let hasMotion = false;
  for (const t of rawTiles) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', posAttr);
    g.setAttribute('normal', normAttr);
    g.setAttribute('uv', uvAttr);
    const fullIdx = new THREE.BufferAttribute(t.idx, 1).onUpload(dropCPU);
    const motionIdx = t.motionIdx ? new THREE.BufferAttribute(t.motionIdx, 1).onUpload(dropCPU) : null;
    if (motionIdx) hasMotion = true;
    g.setIndex(fullIdx);
    if (t.box) {
      const [minX, minY, minZ, maxX, maxY, maxZ] = t.box;
      g.boundingBox = new THREE.Box3(new THREE.Vector3(minX, minY, minZ), new THREE.Vector3(maxX, maxY, maxZ));
      g.boundingSphere = new THREE.Sphere();
      g.boundingBox.getBoundingSphere(g.boundingSphere);
    } else {
      g.computeBoundingBox(); g.computeBoundingSphere();
    }
    const tm = new THREE.Mesh(g, mat);
    tm.userData.fullIdx = fullIdx;
    tm.userData.motionIdx = motionIdx;
    tileMeshes.push(tm);
  }
  let root;
  if (tileMeshes.length === 1) {
    root = tileMeshes[0];
  } else {
    root = new THREE.Group();
    for (const tm of tileMeshes) root.add(tm);
    root.material = mat;
    root.geometry = tileMeshes[0].geometry;
  }
  root.userData.tiles = tileMeshes;
  root.userData.hasMotion = hasMotion;
  root.userData.setMotionIdx = on => {
    for (const tm of tileMeshes) {
      if (tm.userData.motionIdx && tm.userData.fullIdx) {
        tm.geometry.setIndex(on ? tm.userData.motionIdx : tm.userData.fullIdx);
      }
    }
  };
  set_mesh(root);
  mesh.scale.y = vex;
  scene.add(mesh);
  if (imgFor === T && T.imgMeta) setMeshUv1(new THREE.BufferAttribute(imageryUVs(T.imgMeta), 2).onUpload(dropCPU));
  T.meshDeferred = false;
  applyColour($('colour').value);                               // it may have been changed while the mesh was built
}

async function buildMeshAsync() {
  const myT = T; if (!myT) return;
  const step = meshStepFor(myT);
  const kind = $('colour').value;
  const baseKind = kind === 'img' || (kind === 'wet' && !myT.DR) ? 'hill' : kind;
  const curvScale = baseKind === 'curv' ? +$('curvScale').value : 0;
  try {
    const res = await MESH_W.mesh(myT, step, MESH_W.canTex(baseKind) ? baseKind : null, { az: SUN.az, alt: SUN.alt, multi: SUN.multi }, curvScale);
    if (T !== myT) return;
    installMesh(res, kind);
  } catch (err) {
    if (T === myT) buildMesh();
  }
}

function buildMesh() {
  disposeMesh();
  const { nx, ny, cell, H } = T;
  const step = meshStepFor(T);
  const vx = Math.floor((nx - 1) / step) + 1, vy = Math.floor((ny - 1) / step) + 1;
  T.meshStep = step * cell;
  const pos = new Float32Array(vx * vy * 3), uv = new Float32Array(vx * vy * 2), ok = new Uint8Array(vx * vy);
  for (let j = 0; j < vy; j++) for (let i = 0; i < vx; i++) {
    const r = Math.min(ny - 1, j * step), c = Math.min(nx - 1, i * step), k = j * vx + i;
    const z = H[r * nx + c];
    pos[k * 3] = T.x0 + (c + 0.5) * cell - T.cx;
    pos[k * 3 + 1] = z === z ? z - T.z0 : 0;
    pos[k * 3 + 2] = -(T.y1 - (r + 0.5) * cell - T.cy);
    uv[k * 2] = (c + 0.5) / nx; uv[k * 2 + 1] = (r + 0.5) / ny;
    ok[k] = z === z ? 1 : 0;
  }
  const idx = new Uint32Array((vx - 1) * (vy - 1) * 6); let n = 0;
  for (let j = 0; j < vy - 1; j++) for (let i = 0; i < vx - 1; i++) {
    const a = j * vx + i, b = a + 1, c = a + vx, e = c + 1;
    if (ok[a] && ok[b] && ok[c] && ok[e]) { idx[n++] = a; idx[n++] = c; idx[n++] = b; idx[n++] = b; idx[n++] = c; idx[n++] = e; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2).onUpload(dropCPU));
  const fullIdx = new THREE.BufferAttribute(idx.slice(0, n), 1).onUpload(dropCPU);
  g.setIndex(fullIdx);
  g.computeVertexNormals();
  g.computeBoundingSphere(); g.computeBoundingBox();
  g.attributes.position.onUpload(dropCPU); g.attributes.normal.onUpload(dropCPU);
  T.meshGrid = { vx, vy, step };
  if (texture) texture.dispose();
  const kind = $('colour').value;
  texture = makeTexture(kind === 'img' || (kind === 'wet' && !T.DR) ? 'hill' : kind);
  set_mesh(new THREE.Mesh(g, SNOWMAT(new THREE.MeshLambertMaterial({ map: texture, side: THREE.FrontSide }))));
  mesh.userData.fullIdx = fullIdx;
  mesh.userData.tiles = [mesh];
  mesh.userData.hasMotion = false;
  mesh.scale.y = vex;
  scene.add(mesh);
  // mesh rebuilt on the same terrain (Detail change): re-project imagery UVs
  if (imgFor === T && T.imgMeta) setMeshUv1(new THREE.BufferAttribute(imageryUVs(T.imgMeta), 2).onUpload(dropCPU));
  T.meshDeferred = false;
  applyColour(kind);
}

// Switch terrain colouring. Imagery loads in the background; hillshade shows until it arrives.
// Grid textures use uv channel 0, imagery uses channel 1 ('uv1'), so nothing is re-uploaded on a switch.
let colourReq = 0;
function setMap(tex) { if (mesh.material.map !== tex) { mesh.material.map = tex; mesh.material.needsUpdate = true; } kick(); }
// diverging ramps (light → saturated): red = higher now (gained), blue = lower now (lost)
const CHG_GAIN = t => [250 - 70 * t, 205 - 185 * t, 170 - 150 * t], CHG_LOSS = t => [175 - 165 * t, 205 - 140 * t, 250 - 70 * t];
// classed colours (the usual LiDAR change legend): a neutral band of ±0.10 m, then five equal classes to the range and one beyond it
const CHG_CLS = { gain: ['#f0d5ad', '#e1aa8b', '#d28068', '#c25545', '#b32b23', '#a40000'], loss: ['#ccffff', '#aad4ee', '#88aadc', '#6680cb', '#4455ba', '#222ba8'] };
const CHG_RGB = { gain: CHG_CLS.gain.map(h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16))), loss: CHG_CLS.loss.map(h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16))) };
const CHG_B0 = 0.10;
function chgClass(ad, lim) { if (ad < CHG_B0) return -1; if (ad >= lim) return 5; return Math.min(4, Math.floor((ad - CHG_B0) / Math.max(1e-6, (lim - CHG_B0) / 5))); }

// Other files change these through a setter: an import is read-only.
export function set_TOD_ON(v) { return TOD_ON = v; }
export function set_texture(v) { return texture = v; }
export function set_colourReq(v) { return colourReq = v; }

export {
  SUN, TOD_ON, smooth, contourGroup, buildContours, SLOPE_CLASSES, ELEV_LUT, texture, texKey, D8X, D8Y, CHANNEL_M2, DRAIN,
  twiAt, MESH_W, makeDataTexture, makeTexture, renderLegend, dropCPU, dropImage, setMeshUv1, disposeMesh, buildMeshAsync, colourReq,
  setMap, CHG_GAIN, CHG_LOSS, CHG_CLS, CHG_RGB, CHG_B0, chgClass
};
