// Slope Walk off-thread 3D mesh + hillshade/colour texture worker (Performance Pack 1)
// Holds one active terrain grid (H, GX, GY) in worker RAM so Detail/Sun/Colour changes transfer zero input bytes.
'use strict';

const ELEV_RAMP = [[0, [38, 94, 64]], [0.25, [94, 140, 72]], [0.5, [196, 184, 112]], [0.75, [160, 110, 70]], [1, [240, 236, 230]]];
const ELEV_LUT = Array.from({ length: 256 }, (_, k) => {
  const t = k / 255;
  for (let i = 1; i < ELEV_RAMP.length; i++) if (t <= ELEV_RAMP[i][0]) {
    const [a, ca] = ELEV_RAMP[i - 1], [b, cb] = ELEV_RAMP[i], f = (t - a) / (b - a);
    return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f];
  }
  return ELEV_RAMP[ELEV_RAMP.length - 1][1];
});
const SLOPE_RGB = [[86, 160, 90], [214, 206, 90], [232, 150, 60], [208, 64, 52], [128, 50, 140]];
const T10 = Math.tan(10 * Math.PI / 180) ** 2;
const T20 = Math.tan(20 * Math.PI / 180) ** 2;
const T30 = Math.tan(30 * Math.PI / 180) ** 2;

let G = null;   // { gridId, nx, ny, cell, x0, y1, cx, cy, z0, zmin, zmax, H, GX, GY, HS, hsKey, curv }

function smoothGrid(H, nx, ny, rad) {
  if (rad < 1) return H;
  const tmp = new Float32Array(nx * ny), out = new Float32Array(nx * ny);
  let src = H;
  for (let pass = 0; pass < 2; pass++) {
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
    src = out;
  }
  for (let i = 0; i < out.length; i++) if (H[i] !== H[i]) out[i] = NaN;
  return out;
}

function ensureCurv(scaleM) {
  if (G.curv && G.curv.scale === scaleM) return { ...G.curv, fresh: false };
  const { nx, ny, cell, H } = G;
  const rad = Math.max(1, Math.round(scaleM / cell / 2));
  const B = smoothGrid(H, nx, ny, rad), C = new Float32Array(nx * ny);
  const st = Math.max(1, Math.round(scaleM / cell / 2)), k = -100 / (st * cell) ** 2;
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
    const i = r * nx + c, z = B[i];
    if (z !== z || r < st || c < st || r >= ny - st || c >= nx - st) { C[i] = NaN; continue; }
    const l = B[i - st], rr = B[i + st], u = B[i - st * nx], d = B[i + st * nx];
    C[i] = (l === l && rr === rr && u === u && d === d) ? (l + rr + u + d - 4 * z) * k : NaN;
  }
  const samp = [];
  const stride = Math.max(1, Math.floor(C.length / 50000));
  for (let i = 0; i < C.length; i += stride) if (C[i] === C[i]) samp.push(Math.abs(C[i]));
  samp.sort((a, b) => a - b);
  const lim = samp.length ? Math.max(1e-3, samp[Math.floor(samp.length * 0.98)]) : 1;
  G.curv = { scale: scaleM, C, lim };
  return { ...G.curv, fresh: true };
}

function buildContourBuffers(iv, lift) {
  const { nx, ny, cell, x0, y1, cx, cy, z0, H } = G;
  const step = Math.max(1, Math.ceil(Math.max(nx, ny) / 1400));
  const B = smoothGrid(H, nx, ny, Math.max(1, Math.round(0.5 / cell)));
  const gx = Math.floor((nx - 1) / step) + 1, gy = Math.floor((ny - 1) / step) + 1;
  const gr = new Float32Array(gx * gy);
  for (let j = 0; j < gy; j++) {
    const rr = Math.min(ny - 1, j * step) * nx;
    for (let i = 0; i < gx; i++) gr[j * gx + i] = B[rr + Math.min(nx - 1, i * step)];
  }
  const grow = () => ({ a: new Float32Array(1 << 16), n: 0 });
  const put = (buf, v0, v1, v2, v3, v4, v5) => {
    if (buf.n + 6 > buf.a.length) { const b = new Float32Array(buf.a.length * 2); b.set(buf.a); buf.a = b; }
    const a = buf.a; let n = buf.n; a[n++] = v0; a[n++] = v1; a[n++] = v2; a[n++] = v3; a[n++] = v4; a[n++] = v5; buf.n = n;
  };
  const minor = grow(), major = grow(), majorEvery = iv * 5;
  const X = i => x0 + (i * step + 0.5) * cell - cx, Z = j => -(y1 - (j * step + 0.5) * cell - cy);
  let segs = 0, truncated = false;
  outer: for (let j = 0; j < gy - 1; j++) for (let i = 0; i < gx - 1; i++) {
    const a = gr[j * gx + i], b = gr[j * gx + i + 1], c = gr[(j + 1) * gx + i + 1], d = gr[(j + 1) * gx + i];
    if (a !== a || b !== b || c !== c || d !== d) continue;
    const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
    for (let L = Math.ceil(lo / iv) * iv; L <= hi; L += iv) {
      const pts = [];
      const cross = (z1, z2, x1, y1c, x2, y2c) => {
        if ((z1 < L) !== (z2 < L)) { const t = (L - z1) / (z2 - z1); pts.push([x1 + (x2 - x1) * t, y1c + (y2c - y1c) * t]); }
      };
      cross(a, b, i, j, i + 1, j); cross(b, c, i + 1, j, i + 1, j + 1);
      cross(c, d, i + 1, j + 1, i, j + 1); cross(d, a, i, j + 1, i, j);
      if (pts.length < 2) continue;
      const arr = Math.abs(L / majorEvery - Math.round(L / majorEvery)) < 1e-6 ? major : minor;
      const y = L - z0 + lift;
      const push = (p, q) => { put(arr, X(p[0]), y, Z(p[1]), X(q[0]), y, Z(q[1])); segs++; };
      if (pts.length === 2) push(pts[0], pts[1]);
      else { push(pts[0], pts[1]); push(pts[2], pts[3]); }
    }
    if (segs > 3e6) { truncated = true; break outer; }
  }
  return { minor: minor.a.slice(0, minor.n), major: major.a.slice(0, major.n), truncated };
}

function ensureHS(sun) {
  const key = `${sun.az}|${sun.alt}|${sun.multi}`;
  if (G.hsKey === key) return;
  const { GX, GY, HS } = G, n = HS.length;
  const alt = sun.alt * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
  const dirs = sun.multi ? [225, 270, 315, 360] : [sun.az];
  const Ls = dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });
  if (Ls.length === 1) {
    const lx = Ls[0][0], ly = Ls[0][1], lz = Ls[0][2];
    for (let i = 0; i < n; i++) {
      const gx = GX[i];
      if (gx !== gx) { HS[i] = 0; continue; }
      const gy = GY[i], inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const d = (-gx * lx - gy * ly + lz) * inv;
      HS[i] = d <= 0 ? 0 : d >= 1 ? 255 : (d * 255 + 0.5) | 0;
    }
  } else {
    const invN = 1 / Ls.length;
    for (let i = 0; i < n; i++) {
      const gx = GX[i];
      if (gx !== gx) { HS[i] = 0; continue; }
      const gy = GY[i], inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const nx = -gx * inv, ny = -gy * inv, nz = inv;
      let v = 0;
      for (let j = 0; j < Ls.length; j++) {
        const L = Ls[j], d = nx * L[0] + ny * L[1] + nz * L[2];
        if (d > 0) v += d;
      }
      v = (v * invN - 0.35) * 1.6 + 0.35;
      HS[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
    }
  }
  G.hsKey = key;
}

function rasterizeTex(kind, sun, curvScale) {
  ensureHS(sun);
  const { nx, ny, H, GX, GY, HS, zmin, zmax } = G;
  const n = nx * ny, px = new Uint8Array(n * 4);
  const span = Math.max(1e-6, zmax - zmin), invSpan255 = 255 / span;
  let curvInfo = null;
  if (kind === 'hill') {
    for (let i = 0; i < n; i++) {
      const z = H[i], o = i * 4;
      if (z !== z) continue;
      const v = 75 + 180 * (HS[i] / 255);
      px[o] = v > 255 ? 255 : v;
      px[o + 1] = v * 0.99 > 255 ? 255 : v * 0.99;
      px[o + 2] = v * 0.96 > 255 ? 255 : v * 0.96;
      px[o + 3] = 255;
    }
  } else if (kind === 'elev') {
    for (let i = 0; i < n; i++) {
      const z = H[i], o = i * 4;
      if (z !== z) continue;
      let idx = ((z - zmin) * invSpan255) | 0;
      if (idx < 0) idx = 0; else if (idx > 255) idx = 255;
      const c = ELEV_LUT[idx], k = 0.6 + 0.55 * (HS[i] / 255);
      const r = c[0] * k, g = c[1] * k, b = c[2] * k;
      px[o] = r > 255 ? 255 : r; px[o + 1] = g > 255 ? 255 : g; px[o + 2] = b > 255 ? 255 : b; px[o + 3] = 255;
    }
  } else if (kind === 'curv') {
    curvInfo = ensureCurv(curvScale || 5);
    const C = curvInfo.C, invLim = 1 / curvInfo.lim;
    for (let i = 0; i < n; i++) {
      const z = H[i], o = i * 4;
      if (z !== z) continue;
      const v = C[i];
      let t = v === v ? v * invLim : 0;
      if (t > 1) t = 1; else if (t < -1) t = -1;
      const k = 0.62 + 0.5 * (HS[i] / 255);
      const r = (t >= 0 ? 236 - 30 * t : 236 + 180 * t) * k;
      const g = (t >= 0 ? 228 - 150 * t : 228 + 90 * t) * k;
      const b = (t >= 0 ? 214 - 170 * t : 214 + 10 * t) * k;
      px[o] = r > 255 ? 255 : r < 0 ? 0 : r;
      px[o + 1] = g > 255 ? 255 : g < 0 ? 0 : g;
      px[o + 2] = b > 255 ? 255 : b < 0 ? 0 : b;
      px[o + 3] = 255;
    }
  } else { // slope
    for (let i = 0; i < n; i++) {
      const z = H[i], o = i * 4;
      if (z !== z) continue;
      const gx = GX[i], gy = GY[i], g2 = gx * gx + gy * gy;
      const cls = g2 < T10 ? 0 : g2 < T20 ? 1 : g2 < T30 ? 2 : g2 < 1 ? 3 : 4;
      const c = SLOPE_RGB[cls], k = 0.7 + 0.45 * (HS[i] / 255);
      const r = c[0] * k, g = c[1] * k, b = c[2] * k;
      px[o] = r > 255 ? 255 : r; px[o + 1] = g > 255 ? 255 : g; px[o + 2] = b > 255 ? 255 : b; px[o + 3] = 255;
    }
  }
  return { px, curvInfo };
}

function buildMeshBuffers(step) {
  const { nx, ny, cell, x0, y1, cx, cy, z0, H } = G;
  const vx = Math.floor((nx - 1) / step) + 1;
  const vy = Math.floor((ny - 1) / step) + 1;
  const vCount = vx * vy;
  const pos = new Float32Array(vCount * 3);
  const uv = new Float32Array(vCount * 2);
  const ok = new Uint8Array(vCount);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let j = 0; j < vy; j++) {
    const r = Math.min(ny - 1, j * step), rOff = r * nx;
    const pz = -(y1 - (r + 0.5) * cell - cy), vCoord = (r + 0.5) / ny;
    for (let i = 0; i < vx; i++) {
      const c = Math.min(nx - 1, i * step), k = j * vx + i;
      const z = H[rOff + c];
      const px = x0 + (c + 0.5) * cell - cx;
      const py = z === z ? z - z0 : 0;
      const o3 = k * 3;
      pos[o3] = px; pos[o3 + 1] = py; pos[o3 + 2] = pz;
      uv[k * 2] = (c + 0.5) / nx; uv[k * 2 + 1] = vCoord;
      if (z === z) {
        ok[k] = 1;
        if (px < minX) minX = px; if (px > maxX) maxX = px;
        if (py < minY) minY = py; if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
      }
    }
  }
  if (!isFinite(minX)) { minX = minY = minZ = 0; maxX = maxY = maxZ = 0; }

  // Partition large grids into a 4x4 set of frustum-culled sub-tiles sharing one vertex buffer (zero extra vertex VRAM, seamless shared edges)
  const quads = (vx - 1) * (vy - 1);
  const mStep = quads > 75000 ? Math.max(2, Math.ceil(Math.sqrt(quads / 55000))) : 0;
  const tx = vx >= 64 ? 4 : 1, ty = vy >= 64 ? 4 : 1;
  const tiles = [];

  // Exact area-weighted smooth vertex normals across the whole terrain (matches THREE.BufferGeometry.computeVertexNormals)
  const norm = new Float32Array(vCount * 3);
  for (let tj = 0; tj < ty; tj++) {
    const j0 = Math.floor(tj * (vy - 1) / ty), j1 = Math.floor((tj + 1) * (vy - 1) / ty);
    for (let ti = 0; ti < tx; ti++) {
      const i0 = Math.floor(ti * (vx - 1) / tx), i1 = Math.floor((ti + 1) * (vx - 1) / tx);
      const tRaw = new Uint32Array((i1 - i0) * (j1 - j0) * 6);
      let tn = 0;
      let tMinX = Infinity, tMinY = Infinity, tMinZ = Infinity;
      let tMaxX = -Infinity, tMaxY = -Infinity, tMaxZ = -Infinity;
      for (let j = j0; j < j1; j++) {
        const row = j * vx;
        for (let i = i0; i < i1; i++) {
          const a = row + i, b = a + 1, c = a + vx, e = c + 1;
          if (ok[a] && ok[b] && ok[c] && ok[e]) {
            tRaw[tn++] = a; tRaw[tn++] = c; tRaw[tn++] = b;
            tRaw[tn++] = b; tRaw[tn++] = c; tRaw[tn++] = e;
          }
        }
      }
      if (!tn) continue;
      const tIdx = tn === tRaw.length ? tRaw : tRaw.slice(0, tn);
      // Accumulate smooth normals & tight tile AABB from this tile's triangles
      for (let t = 0; t < tn; t += 3) {
        const ia = tIdx[t] * 3, ib = tIdx[t + 1] * 3, ic = tIdx[t + 2] * 3;
        const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
        const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
        const cxv = pos[ic], cyv = pos[ic + 1], czv = pos[ic + 2];
        const abx = bx - ax, aby = by - ay, abz = bz - az;
        const acx = cxv - ax, acy = cyv - ay, acz = czv - az;
        const nxv = aby * acz - abz * acy;
        const nyv = abz * acx - abx * acz;
        const nzv = abx * acy - aby * acx;
        norm[ia] += nxv; norm[ia + 1] += nyv; norm[ia + 2] += nzv;
        norm[ib] += nxv; norm[ib + 1] += nyv; norm[ib + 2] += nzv;
        norm[ic] += nxv; norm[ic + 1] += nyv; norm[ic + 2] += nzv;
      }
      for (let j = j0; j <= j1; j++) {
        const row = j * vx;
        for (let i = i0; i <= i1; i++) {
          const k = row + i; if (!ok[k]) continue;
          const o3 = k * 3, px = pos[o3], py = pos[o3 + 1], pz = pos[o3 + 2];
          if (px < tMinX) tMinX = px; if (px > tMaxX) tMaxX = px;
          if (py < tMinY) tMinY = py; if (py > tMaxY) tMaxY = py;
          if (pz < tMinZ) tMinZ = pz; if (pz > tMaxZ) tMaxZ = pz;
        }
      }
      let tMotion = null;
      if (mStep) {
        const mRaw = new Uint32Array(6 * Math.ceil((i1 - i0) / mStep) * Math.ceil((j1 - j0) / mStep));
        let mn = 0;
        for (let j = j0; j < j1; j += mStep) {
          const endJ = Math.min(j1, j + mStep);
          col: for (let i = i0; i < i1; i += mStep) {
            const endI = Math.min(i1, i + mStep);
            for (let jj = j; jj <= endJ; jj++) {
              const rOff = jj * vx;
              for (let ii = i; ii <= endI; ii++) if (!ok[rOff + ii]) continue col;
            }
            const a = j * vx + i, b = j * vx + endI, c = endJ * vx + i, e = endJ * vx + endI;
            mRaw[mn++] = a; mRaw[mn++] = c; mRaw[mn++] = b;
            mRaw[mn++] = b; mRaw[mn++] = c; mRaw[mn++] = e;
          }
        }
        if (mn > 0 && mn < tn * 0.7) tMotion = mn === mRaw.length ? mRaw : mRaw.slice(0, mn);
      }
      tiles.push({ idx: tIdx, motionIdx: tMotion, box: [tMinX, tMinY, tMinZ, tMaxX, tMaxY, tMaxZ] });
    }
  }
  for (let k = 0; k < vCount * 3; k += 3) {
    const x = norm[k], y = norm[k + 1], z = norm[k + 2];
    const len = Math.hypot(x, y, z);
    if (len > 1e-8) { const inv = 1 / len; norm[k] = x * inv; norm[k + 1] = y * inv; norm[k + 2] = z * inv; }
    else { norm[k] = 0; norm[k + 1] = 1; norm[k + 2] = 0; }
  }
  if (!tiles.length) tiles.push({ idx: new Uint32Array(0), motionIdx: null, box: [minX, minY, minZ, maxX, maxY, maxZ] });

  return { vx, vy, step, pos, uv, norm, tiles, box: [minX, minY, minZ, maxX, maxY, maxZ] };
}

function computeGradients(H, nx, ny, cell) {
  const GX = new Float32Array(nx * ny), GY = new Float32Array(nx * ny);
  const inv2 = 1 / (2 * cell), cLast = nx - 1;
  for (let r = 0; r < ny; r++) {
    const ro = r * nx, ruo = (r > 0 ? r - 1 : r) * nx, rdo = (r < ny - 1 ? r + 1 : r) * nx;
    {
      const z = H[ro];
      if (z !== z) { GX[ro] = NaN; GY[ro] = NaN; }
      else {
        const zr = cLast > 0 && H[ro + 1] === H[ro + 1] ? H[ro + 1] : z;
        const zu = H[ruo] === H[ruo] ? H[ruo] : z, zd = H[rdo] === H[rdo] ? H[rdo] : z;
        GX[ro] = (zr - z) * inv2; GY[ro] = (zu - zd) * inv2;
      }
    }
    for (let c = 1; c < cLast; c++) {
      const i = ro + c, z = H[i];
      if (z !== z) { GX[i] = NaN; GY[i] = NaN; continue; }
      let zl = H[i - 1], zr = H[i + 1], zu = H[ruo + c], zd = H[rdo + c];
      if (zl !== zl) zl = z; if (zr !== zr) zr = z; if (zu !== zu) zu = z; if (zd !== zd) zd = z;
      GX[i] = (zr - zl) * inv2; GY[i] = (zu - zd) * inv2;
    }
    if (cLast > 0) {
      const i = ro + cLast, z = H[i];
      if (z !== z) { GX[i] = NaN; GY[i] = NaN; }
      else {
        const zl = H[i - 1] === H[i - 1] ? H[i - 1] : z;
        const zu = H[ruo + cLast] === H[ruo + cLast] ? H[ruo + cLast] : z, zd = H[rdo + cLast] === H[rdo + cLast] ? H[rdo + cLast] : z;
        GX[i] = (z - zl) * inv2; GY[i] = (zu - zd) * inv2;
      }
    }
  }
  return { GX, GY };
}

self.onmessage = e => {
  const m = e.data;
  try {
    if (m.op === 'setGrid') {
      let GX = m.GX, GY = m.GY;
      if (!GX || !GY) { const gr = computeGradients(m.H, m.nx, m.ny, m.cell); GX = gr.GX; GY = gr.GY; }
      G = {
        gridId: m.gridId, nx: m.nx, ny: m.ny, cell: m.cell,
        x0: m.x0, y1: m.y1, cx: m.cx, cy: m.cy, z0: m.z0, zmin: m.zmin, zmax: m.zmax,
        H: m.H, GX, GY,
        HS: new Uint8Array(m.nx * m.ny), hsKey: '', curv: null,
      };
      return;
    }
    if (m.op === 'clear') { G = null; return; }
    if (!G || G.gridId !== m.gridId) {
      self.postMessage({ reqId: m.reqId, error: 'grid-mismatch' });
      return;
    }
    if (m.op === 'mesh') {
      const res = buildMeshBuffers(m.step);
      const transfers = [res.pos.buffer, res.uv.buffer, res.norm.buffer];
      for (const t of res.tiles) {
        transfers.push(t.idx.buffer);
        if (t.motionIdx) transfers.push(t.motionIdx.buffer);
      }
      let rgba = null, curvLim = null, curvC = null;
      if (m.texKind && m.sun) {
        const tr = rasterizeTex(m.texKind, m.sun, m.curvScale);
        rgba = tr.px;
        transfers.push(rgba.buffer);
        if (tr.curvInfo) {
          curvLim = tr.curvInfo.lim;
          if (tr.curvInfo.fresh) { curvC = tr.curvInfo.C.slice(); transfers.push(curvC.buffer); }
        }
      }
      self.postMessage({
        reqId: m.reqId, gridId: m.gridId,
        vx: res.vx, vy: res.vy, step: res.step,
        pos: res.pos, uv: res.uv, norm: res.norm, tiles: res.tiles, box: res.box,
        rgba, texKind: m.texKind || null, curvLim, curvC, nx: G.nx, ny: G.ny,
      }, transfers);
      return;
    }
    if (m.op === 'tex') {
      const tr = rasterizeTex(m.kind, m.sun, m.curvScale);
      const transfers = [tr.px.buffer];
      let curvLim = null, curvC = null;
      if (tr.curvInfo) {
        curvLim = tr.curvInfo.lim;
        if (tr.curvInfo.fresh) { curvC = tr.curvInfo.C.slice(); transfers.push(curvC.buffer); }
      }
      self.postMessage({ reqId: m.reqId, gridId: m.gridId, rgba: tr.px, curvLim, curvC, nx: G.nx, ny: G.ny }, transfers);
      return;
    }
    if (m.op === 'contours') {
      const c = buildContourBuffers(m.iv, m.lift);
      self.postMessage({ reqId: m.reqId, gridId: m.gridId, minor: c.minor, major: c.major, truncated: c.truncated }, [c.minor.buffer, c.major.buffer]);
      return;
    }
  } catch (err) {
    self.postMessage({ reqId: m.reqId, error: String(err && err.message || err) });
  }
};
