import 'sw/terrain-mesh';   // keeps the start-up order: this file runs right after terrain-mesh.js
import * as THREE from 'three';
import { $, defineEPSG, sameCrs, WORK_EPSG, busy, tick, toast, esc, kv, renderer, camera, orbit, kick, T, mesh, vex } from 'sw/core';
import { INDEX, DEM_RE, walkHandle, runPool, withPrj, verifiedHeaders, EPOCHS, tilesIn, nameOfFiles } from 'sw/tiles';
import { TILECACHE, readTileWindow, T_cacheLast, heightAt } from 'sw/load-terrain';
import {
  SUN, texture, set_texture, texKey, DRAIN, MESH_W, makeDataTexture, makeTexture, renderLegend, colourReq, set_colourReq,
  setMap, CHG_GAIN, CHG_LOSS, CHG_CLS, CHG_B0
} from 'sw/terrain-mesh';
import { ll, map, MAP_TOOL } from 'sw/map';
import { imgTex, imgFor, ensureImagery } from 'sw/imagery';
import { pick, set_readoutStale } from 'sw/view';
import { STREAM } from 'sw/autoload';
import { CHG2D, LMAP, SWIPE } from 'sw/controls-ui';

// ======================================================================
//  CHG: change detection. Pick a second LiDAR set (GeoTIFF tiles from another year); it is read for the loaded area,
//  resampled onto the same grid and differenced: newer minus older. Red = ground gained, blue = ground lost.
//  Volumes count only cells past the threshold (default ±0.15 m, about LiDAR vertical noise).
// ======================================================================
const CHG = (() => {
  const inF = document.createElement('input'); inF.type = 'file'; inF.multiple = true; inF.accept = '.tif,.tiff,.asc,.xyz,.prj'; inF.className = 'hidden';
  const inD = document.createElement('input'); inD.id = 'chgDir'; inD.type = 'file'; inD.multiple = true; inD.setAttribute('webkitdirectory', ''); inD.className = 'hidden';
  document.body.append(inF, inD);

  const C = { files: [], name: '', thr: 0.15, sign: 1, id: 0, lim: 2, align: true, smooth: 0, hdr: [], idxFor: null, slopeAware: true, minA: 20, hErr: 0.3, style: 'class', coreg: true, opacity: 0.9 };
  const pathOf = f => f.path || f.webkitRelativePath || f.name;
  const fileOf = f => f.getFile ? f.getFile() : Promise.resolve(f);
  let savedDir = null;
  kv.get('cmpDir').then(d => { if (d && d.kind === 'directory') savedDir = d; }).catch(() => {});
  let comparisonPick = 0;
  async function takeEntries(entries, label, opts) {
    if (!entries.length) return toast('No elevation tiles in that selection', 2000);
    const pick = ++comparisonPick;
    let checked;
    if (!opts?.fromEpochs || opts.epoch) {
      busy('Checking comparison tile coordinates…');
      try {
        if (opts?.epoch?.dirHandle) {
          entries = [];
          await walkHandle(opts.epoch.dirHandle, '', entries);
        }
        checked = await verifiedHeaders(entries, label || entries[0].name);
      }
      catch (err) { if (pick === comparisonPick) toast(err.message, 8500); return false; }
      finally { if (pick === comparisonPick) busy(null); }
      if (pick !== comparisonPick) return false;
    }
    if (typeof EPOCHS !== 'undefined') { await EPOCHS.fingerprint(entries); if (pick !== comparisonPick) return false; }
    if (opts?.epoch) {
      opts.epoch.entries = entries;
      opts.epoch.index = null;
    }
    C.files = entries; C.hdr = []; C.idxFor = null; cmpGrid = null;
    C.revision = (C.revision || 0) + 1;
    if (checked) {
      C.hdr = checked.headers.map(h => h && ({...h, epsg: h.epsg || checked.epsg}));
      C.idxFor = entries;
      buildCmpGrid();
    }
    C.name = label || nameOfFiles(entries);
    if (!(opts && opts.fromEpochs) && typeof EPOCHS !== 'undefined') EPOCHS.registerCompare(entries, C.name, opts && opts.dirHandle);
    const yr = t => { const m = String(t || '').match(/(?:^|\D)((?:19|20)\d{2})(?:\D|$)/); return m ? +m[1] : null; };
    const yA = yr(INDEX && INDEX.label), yB = yr(C.name) || yr(entries.slice(0, 8).map(pathOf).join(' '));
    C.years = yA && yB && yA !== yB ? [yA, yB] : null;
    const told = !!opts && (opts.signOverride === 1 || opts.signOverride === -1);
    if (told) C.sign = opts.signOverride;
    else if (C.years) C.sign = yA > yB ? 1 : -1;
    C.signFor = told || C.years ? pairKey() : null; C.thrBy = false;
    if (T) T.CH = null;
    if (typeof CHG2D !== 'undefined' && CHG2D) CHG2D.clear();
    if (!(opts && opts.keepColour)) $('colour').value = 'chg';
    if ($('colour').value === 'chg' && !opts?.reloads && !(opts?.keepColour && SWIPE?.on)) {        // reloads: a new area, with its own colouring, follows
      if (mesh) applyColour('chg');
      else { renderLegend('chg'); if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh(); }
    } else if (typeof LMAP !== 'undefined' && LMAP.on) {
      LMAP.refresh();
    }
    return true;
  }
  // The pair that the sign was settled for. A pair keeps its sign, also when the person swapped it, until one of the two changes.
  const pairKey = () => `${INDEX?.label}|${C.revision || 0}`;
  function take(list, opts) {
    const fs = [...list].filter(f => DEM_RE.test(f.name));
    if (!fs.length) return toast('No GeoTIFFs in that selection', 2000);
    const dir = (fs[0].webkitRelativePath || '').split('/')[0];
    return takeEntries(withPrj(fs.map(f => ({ name: f.name, path: f.webkitRelativePath || f.name, getFile: async () => f })), list), dir, opts);
  }
  async function openCmpHandle(dir, opts) {
    busy('Listing comparison folder…'); await tick();
    try {
      const entries = [];
      await walkHandle(dir, '', entries);
      busy(null);
      return await takeEntries(entries, dir.name, { dirHandle: dir, ...opts });
    } catch (err) { busy(null); toast('Could not open comparison folder: ' + err.message, 5000); }
  }
  async function pickDir() {
    if (window.showDirectoryPicker) {
      try {
        const dir = await showDirectoryPicker({ id: 'slopewalk-cmp', mode: 'read' });
        savedDir = dir;
        kv.set('cmpDir', dir).catch(() => {});
        await openCmpHandle(dir);
        return;
      } catch (err) { if (err.name === 'AbortError') return; console.warn('cmp picker fallback', err); }
    }
    inD.click();
  }
  async function reopenSaved() {
    if (!savedDir) return pickDir();
    try {
      if ((await savedDir.queryPermission({ mode: 'read' })) !== 'granted' &&
          (await savedDir.requestPermission({ mode: 'read' })) !== 'granted') return;
      await openCmpHandle(savedDir);
    } catch (err) { toast('Could not reopen comparison folder: ' + err.message, 5000); }
  }
  inF.onchange = e => { take(e.target.files); e.target.value = ''; };
  inD.onchange = e => { take(e.target.files); e.target.value = ''; };
  // Spatial 1 km grid for O(1) Year B tile overlap queries (same-CRS indexed in grid, other-CRS checked separately)
  let cmpGrid = null, cmpOther = [], cmpGridEpsg = null;
  function buildCmpGrid() {
    cmpGrid = new Map(); cmpOther = []; cmpGridEpsg = String(WORK_EPSG);
    for (let i = 0; i < C.hdr.length; i++) {
      const h = C.hdr[i]; if (!h) continue;
      if (h.epsg && !sameCrs(h.epsg, cmpGridEpsg)) { cmpOther.push(i); continue; }
      for (let e = Math.floor(h.x0 / 1000); e < Math.ceil(h.x1 / 1000); e++)
        for (let n = Math.floor(h.y0 / 1000); n < Math.ceil(h.y1 / 1000); n++) {
          const k = e + ',' + n; (cmpGrid.get(k) || cmpGrid.set(k, []).get(k)).push(i);
        }
    }
  }
  function hitsIn(x0, y0, x1, y1) {
    if (!cmpGrid || cmpGridEpsg !== String(WORK_EPSG)) buildCmpGrid();
    const out = new Set(cmpOther);
    for (let e = Math.floor(x0 / 1000); e <= Math.floor((x1 - 1e-6) / 1000); e++)
      for (let n = Math.floor(y0 / 1000); n <= Math.floor((y1 - 1e-6) / 1000); n++)
        for (const i of cmpGrid.get(e + ',' + n) || []) out.add(i);
    return [...out];
  }
  // Compare epochs may differ from one another. Each epoch must be internally consistent.
  async function indexCmpFiles() {
    const fs = C.files;
    if (!fs.length || (C.idxFor === fs && C.hdr.length === fs.length)) return;
    let checked;
    try { checked = await verifiedHeaders(fs, C.name); }
    catch (err) {
      if (fs === C.files) {
        C.hdr = []; cmpGrid = null;
        toast(err.message, 8500);
      }
      return false;
    }
    if (fs !== C.files) return false;
    const {headers, epsg} = checked;
    C.hdr = headers.map(h => h && ({...h, epsg: h.epsg || epsg}));

    C.idxFor = fs;
    buildCmpGrid();
  }
  // Background Web Worker for Change Detection co-registration + filters (median smoothing & minA despeckle)
  let chgW = null, chgWSeq = 0, viewReqId = 0;
  const chgWPend = new Map();
  function getChgWorker() {
    if (chgW === false) return null;
    if (!chgW) {
      try {
        const src = `
        function solve3(S, y) {
          const [a,b,c,d,e,f,g,h,k] = S, det = a*(e*k-f*h) - b*(d*k-f*g) + c*(d*h-e*g);
          if (Math.abs(det) < 1e-12) return null;
          const inv = [e*k-f*h, c*h-b*k, b*f-c*e, f*g-d*k, a*k-c*g, c*d-a*f, d*h-e*g, b*g-a*h, a*e-b*d].map(v => v / det);
          return [0,1,2].map(r => inv[r*3]*y[0] + inv[r*3+1]*y[1] + inv[r*3+2]*y[2]);
        }
        function runCoreg(A, B, D0, nx, ny, cell) {
          const N = nx * ny;
          const bil = (Bs, x, y) => {
            const c0 = Math.floor(x), r0 = Math.floor(y);
            if (c0 < 0 || r0 < 0 || c0 >= nx - 1 || r0 >= ny - 1) return NaN;
            const u = x - c0, w = y - r0, i = r0 * nx + c0, a = Bs[i], b = Bs[i + 1], c = Bs[i + nx], d = Bs[i + nx + 1];
            if (a === a && b === b && c === c && d === d) return (a * (1 - u) + b * u) * (1 - w) + (c * (1 - u) + d * u) * w;
            return Bs[Math.round(y) * nx + Math.round(x)];
          };
          const step = Math.max(1, Math.round(Math.sqrt(N / 250000)));
          const nmadAt = (sc, sr) => {
            const v = [], zero = sc === 0 && sr === 0, inc = step * 3;
            for (let i = 0; i < N; i += inc) {
              if (!(D0[i] === D0[i])) continue;
              let d;
              if (zero) d = D0[i];
              else { const a = A[i]; if (!(a === a)) continue; const r = (i / nx) | 0, c = i - r * nx, bv = bil(B, c + sc, r + sr); if (!(bv === bv)) continue; d = a - bv; }
              v.push(d);
            }
            if (v.length < 200) return null;
            v.sort((x, y) => x - y);
            const m = v[v.length >> 1];
            const a = v.map(x => Math.abs(x - m)).sort((x, y) => x - y);
            return { m, s: 1.4826 * a[a.length >> 1] };
          };
          let sc = 0, sr = 0; const n0 = nmadAt(0, 0); if (!n0 || !(n0.s > 0)) return null;
          const t3 = Math.tan(3 * Math.PI / 180) * cell, t45 = cell;
          for (let it = 0; it < 4; it++) {
            const st = it === 0 ? n0 : nmadAt(sc, sr); if (!st || !(st.s > 0)) break;
            const lim = Math.max(0.3, 3 * st.s), zero = sc === 0 && sr === 0;
            let S = [0,0,0,0,0,0,0,0,0], y = [0,0,0], m = 0;
            for (let r = 1; r < ny - 1; r += step) for (let c = 1; c < nx - 1; c += step) {
              const i = r * nx + c; if (!(D0[i] === D0[i])) continue;
              let d, gc, gr;
              if (zero) {
                d = D0[i]; if (Math.abs(d - st.m) > lim) continue;
                gc = (B[i + 1] - B[i - 1]) * 0.5; gr = (B[i + nx] - B[i - nx]) * 0.5;
              } else {
                const a = A[i]; if (!(a === a)) continue;
                const v0 = bil(B, c + sc, r + sr); if (!(v0 === v0)) continue;
                d = a - v0; if (Math.abs(d - st.m) > lim) continue;
                gc = (bil(B, c + 1 + sc, r + sr) - bil(B, c - 1 + sc, r + sr)) * 0.5;
                gr = (bil(B, c + sc, r + 1 + sr) - bil(B, c + sc, r - 1 + sr)) * 0.5;
              }
              const g = Math.hypot(gc, gr); if (!(g > t3 && g < t45)) continue;
              const x = [gc, gr, 1]; for (let a = 0; a < 3; a++) { y[a] += x[a] * d; for (let b = 0; b < 3; b++) S[a * 3 + b] += x[a] * x[b]; } m++;
            }
            if (m < 500) break;
            const sol = solve3(S, y); if (!sol) break;
            sc += sol[0]; sr += sol[1]; if (Math.hypot(sc, sr) > 4) return null;
            if (Math.hypot(sol[0], sol[1]) < 0.01) break;
          }
          const E = sc * cell, Nn = -sr * cell;
          if (Math.hypot(E, Nn) < 0.05) return null;
          const n1 = nmadAt(sc, sr);
          if (!n1 || n1.s > n0.s * 0.97) return null;
          const Dn = new Float32Array(N).fill(NaN);
          for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
            const i = r * nx + c;
            if (!(D0[i] === D0[i])) continue;
            const a = A[i]; if (!(a === a)) continue;
            const v = bil(B, c + sc, r + sr);
            if (v === v) Dn[i] = a - v;
          }
          return { D: Dn, med: n1.m, E, N: Nn, before: n0.s, after: n1.s };
        }
        function runView(D, GX, GY, nx, ny, cell, off, R, thr, hErr, slopeAware, minA) {
          const N = D.length, V = new Float32Array(N);
          if (!R) for (let i = 0; i < N; i++) V[i] = D[i] - off;
          else {
            const w = new Float64Array((2 * R + 1) ** 2);
            for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
              const i = r * nx + c; if (!(D[i] === D[i])) { V[i] = NaN; continue; }
              let k = 0;
              for (let dr = -R; dr <= R; dr++) {
                const rr = r + dr; if (rr < 0 || rr >= ny) continue; const o = rr * nx;
                for (let dc = -R; dc <= R; dc++) {
                  const cc = c + dc; if (cc < 0 || cc >= nx) continue;
                  const v = D[o + cc]; if (v === v) { let j = k++; while (j > 0 && w[j - 1] > v) { w[j] = w[j - 1]; j--; } w[j] = v; }
                }
              }
              V[i] = w[k >> 1] - off;
            }
          }
          const t2 = thr * thr, h2 = hErr * hErr;
          for (let i = 0; i < N; i++) {
            const v = V[i]; if (!(v === v)) continue;
            const L2 = slopeAware ? t2 + h2 * (GX[i] * GX[i] + GY[i] * GY[i]) : t2;
            if (v * v < L2) V[i] = 0;
          }
          if (minA > 0) {
            const minN = Math.max(4, Math.round(minA / (cell * cell))), lab = new Int32Array(N), q = new Int32Array(N);
            let id = 0;
            for (let i0 = 0; i0 < N; i0++) {
              const v0 = V[i0]; if (!(v0 === v0) || v0 === 0 || lab[i0]) continue;
              const sg = v0 > 0; id++; let h = 0, t = 0; q[t++] = i0; lab[i0] = id;
              while (h < t) {
                const i = q[h++], r = (i / nx) | 0, c = i - r * nx;
                for (let n = 0; n < 4; n++) {
                  const j = n === 0 ? (c > 0 ? i - 1 : -1) : n === 1 ? (c < nx - 1 ? i + 1 : -1) : n === 2 ? (r > 0 ? i - nx : -1) : (r < ny - 1 ? i + nx : -1);
                  if (j < 0 || lab[j]) continue;
                  const v = V[j]; if (v === v && v !== 0 && (v > 0) === sg) { lab[j] = id; q[t++] = j; }
                }
              }
              if (t < minN) for (let k = 0; k < t; k++) V[q[k]] = 0;
            }
          }
          return V;
        }
        const W_GAIN = t => [250 - 70 * t, 205 - 185 * t, 170 - 150 * t];
        const W_LOSS = t => [175 - 165 * t, 205 - 140 * t, 250 - 70 * t];
        const W_RGB = {
          gain: [[240,213,173],[225,170,139],[210,128,104],[194,85,69],[179,43,35],[164,0,0]],
          loss: [[204,255,255],[170,212,238],[136,170,220],[102,128,203],[68,85,186],[34,43,168]],
        };
        const W_B0 = 0.10;
        function wClass(ad, lim) { if (ad < W_B0) return -1; if (ad >= lim) return 5; return Math.min(4, Math.floor((ad - W_B0) / Math.max(1e-6, (lim - W_B0) / 5))); }
        function runViewRgba(msg) {
          const { D, GX, GY, nx, ny, cell, off, R, thr, hErr, slopeAware, minA, sign, lim, style, sun } = msg;
          const V = runView(D, GX, GY, nx, ny, cell, off, R, thr, hErr, slopeAware, minA);
          const N = nx * ny, px = new Uint8ClampedArray(N * 4);
          const alt = ((sun && sun.alt) || 45) * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
          const multi = !!(sun && sun.multi);
          const dirs = multi ? [225, 270, 315, 360] : [sun && sun.az != null ? sun.az : 315];
          const Ls = dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });
          const nL = Ls.length, isClass = style === 'class', halfThr = thr * 0.5;
          const rampDen = Math.max(1e-3, halfThr + 0.2 * (lim - thr));
          for (let i = 0; i < N; i++) {
            const d = V[i] * sign;
            if (!(d === d)) continue;
            const ad = Math.abs(d);
            let c, af = 1, kClass = -1;
            if (isClass) {
              if (ad <= thr) continue;
              kClass = wClass(ad, lim);
              if (kClass < 0) continue;
              c = (d < 0 ? W_RGB.loss : W_RGB.gain)[kClass];
            } else {
              if (ad <= halfThr) continue;
              af = Math.min(1, (ad - halfThr) / rampDen);
              const t = Math.min(1, ad / lim);
              c = d < 0 ? W_LOSS(t) : W_GAIN(t);
            }
            const gx = GX[i];
            if (!(gx === gx)) continue;
            const gy = GY[i], inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
            const nxv = -gx * inv, nyv = -gy * inv;
            let hs = 0;
            for (let k = 0; k < nL; k++) { const dot = nxv * Ls[k][0] + nyv * Ls[k][1] + inv * Ls[k][2]; if (dot > 0) hs += dot; }
            hs /= nL;
            if (multi) hs = (hs - 0.35) * 1.6 + 0.35;
            hs = hs <= 0 ? 0 : hs >= 1 ? 1 : hs;
            const f = isClass ? (0.82 + 0.26 * hs) : (0.72 + 0.4 * hs);
            const r = c[0] * f, gr = c[1] * f, b = c[2] * f, o = i * 4;
            px[o] = r > 255 ? 255 : r < 0 ? 0 : r;
            px[o + 1] = gr > 255 ? 255 : gr < 0 ? 0 : gr;
            px[o + 2] = b > 255 ? 255 : b < 0 ? 0 : b;
            px[o + 3] = Math.round(af * 255);
          }
          return px;
        }
        self.onmessage = e => {
          const msg = e.data;
          if (msg.op === 'coreg') {
            const res = runCoreg(msg.A, msg.B, msg.D0, msg.nx, msg.ny, msg.cell);
            if (res) self.postMessage({ id: msg.id, res }, [res.D.buffer]);
            else self.postMessage({ id: msg.id, res: null });
          } else if (msg.op === 'view') {
            const V = runView(msg.D, msg.GX, msg.GY, msg.nx, msg.ny, msg.cell, msg.off, msg.R, msg.thr, msg.hErr, msg.slopeAware, msg.minA);
            self.postMessage({ id: msg.id, V }, [V.buffer]);
          } else if (msg.op === 'viewRgba') {
            const px = runViewRgba(msg);
            self.postMessage({ id: msg.id, buf: px.buffer }, [px.buffer]);
          }
        };`;
        const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
        chgW = new Worker(url);
        URL.revokeObjectURL(url);
        chgW.onmessage = ev => {
          const cb = chgWPend.get(ev.data.id);
          if (cb) { chgWPend.delete(ev.data.id); cb(ev.data); }
        };
        chgW.onerror = () => {
          try { chgW.terminate(); } catch (e) {}
          chgW = false;
          for (const cb of chgWPend.values()) cb(null);
          chgWPend.clear();
        };
      } catch (e) { chgW = false; }
    }
    return chgW || null;
  }
  addEventListener('pagehide', e => { if (e.persisted) return; try { chgW && chgW.terminate && chgW.terminate(); } catch (e) {} chgW = null; });
  async function coregAsync(A, B, D0, nx, ny, cell, transferAB = false) {
    const w = getChgWorker();
    if (!w) return coreg(A, B, D0, nx, ny, cell);
    const out = await new Promise(res => {
      const id = ++chgWSeq;
      chgWPend.set(id, res);
      if (transferAB) w.postMessage({ id, op: 'coreg', A, B, D0, nx, ny, cell }, [A.buffer, B.buffer]);
      else w.postMessage({ id, op: 'coreg', A, B, D0, nx, ny, cell });
    });
    if (!out) return transferAB ? null : coreg(A, B, D0, nx, ny, cell);
    if (out.res) console.info('coreg: shift', out.res.E.toFixed(2), 'm E,', out.res.N.toFixed(2), 'm N; NMAD', out.res.before.toFixed(3), '→', out.res.after.toFixed(3));
    return out.res;
  }
  async function prepareView() {
    const H = T && T.CH; if (!H) return null;
    const key = `${C.align}|${C.smooth}|${C.thr}|${C.slopeAware}|${C.minA}|${C.hErr}|${C.coreg}`;
    if (H.vk === key && H.V) return H.V;
    const w = getChgWorker();
    if (!w) return view();
    const myT = T, myReq = ++viewReqId;
    if (H.DA) { H.D = C.coreg ? H.DA : H.D0; H.med = C.coreg ? H.medA : H.med0; }
    const off = C.align ? H.med : 0, { nx, ny, cell, GX, GY } = T;
    const out = await new Promise(res => {
      const id = ++chgWSeq;
      chgWPend.set(id, res);
      w.postMessage({ id, op: 'view', D: H.D, GX, GY, nx, ny, cell, off, R: C.smooth | 0, thr: C.thr, hErr: C.hErr, slopeAware: C.slopeAware, minA: C.minA });
    });
    if (T !== myT || T.CH !== H || myReq !== viewReqId) return H.V || null;
    if (!out || !out.V) return view();
    H.vk = key; H.V = out.V; return H.V;
  }
  async function runViewAsync(D, GX, GY, nx, ny, cell, off) {
    const w = getChgWorker();
    if (w) {
      const out = await new Promise(res => {
        const id = ++chgWSeq;
        chgWPend.set(id, res);
        w.postMessage({ id, op: 'view', D, GX, GY, nx, ny, cell, off, R: C.smooth | 0, thr: C.thr, hErr: C.hErr, slopeAware: C.slopeAware, minA: C.minA });
      });
      if (out && out.V) return out.V;
    }
    const N = D.length, V = new Float32Array(N), R = C.smooth | 0;
    if (!R) for (let i = 0; i < N; i++) V[i] = D[i] - off;
    else {
      const win = new Float64Array((2 * R + 1) ** 2);
      for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
        const i = r * nx + c; if (!(D[i] === D[i])) { V[i] = NaN; continue; }
        let k = 0;
        for (let dr = -R; dr <= R; dr++) {
          const rr = r + dr; if (rr < 0 || rr >= ny) continue; const o = rr * nx;
          for (let dc = -R; dc <= R; dc++) {
            const cc = c + dc; if (cc < 0 || cc >= nx) continue;
            const v = D[o + cc]; if (v === v) { let j = k++; while (j > 0 && win[j - 1] > v) { win[j] = win[j - 1]; j--; } win[j] = v; }
          }
        }
        V[i] = win[k >> 1] - off;
      }
    }
    const t2 = C.thr * C.thr, h2 = C.hErr * C.hErr;
    for (let i = 0; i < N; i++) {
      const v = V[i]; if (!(v === v)) continue;
      const L2 = C.slopeAware ? t2 + h2 * (GX[i] * GX[i] + GY[i] * GY[i]) : t2;
      if (v * v < L2) V[i] = 0;
    }
    if (C.minA > 0) {
      const minN = Math.max(4, Math.round(C.minA / (cell * cell))), lab = new Int32Array(N), q = new Int32Array(N);
      let id = 0;
      for (let i0 = 0; i0 < N; i0++) {
        const v0 = V[i0]; if (!(v0 === v0) || v0 === 0 || lab[i0]) continue;
        const sg = v0 > 0; id++; let h = 0, t = 0; q[t++] = i0; lab[i0] = id;
        while (h < t) {
          const i = q[h++], r = (i / nx) | 0, c = i - r * nx;
          for (let n = 0; n < 4; n++) {
            const j = n === 0 ? (c > 0 ? i - 1 : -1) : n === 1 ? (c < nx - 1 ? i + 1 : -1) : n === 2 ? (r > 0 ? i - nx : -1) : (r < ny - 1 ? i + nx : -1);
            if (j < 0 || lab[j]) continue;
            const v = V[j]; if (v === v && v !== 0 && (v > 0) === sg) { lab[j] = id; q[t++] = j; }
          }
        }
        if (t < minN) for (let k = 0; k < t; k++) V[q[k]] = 0;
      }
    }
    return V;
  }
  async function runViewRgbaAsync(D, GX, GY, nx, ny, cell, off, transfer = false) {
    const w = getChgWorker();
    if (!w) return null;
    const msg = {
      id: ++chgWSeq, op: 'viewRgba', D, GX, GY, nx, ny, cell, off,
      R: C.smooth | 0, thr: C.thr, hErr: C.hErr, slopeAware: C.slopeAware, minA: C.minA,
      sign: C.sign, lim: C.lim, style: C.style, opacity: C.opacity ?? 0.9,
      sun: { az: SUN.az, alt: SUN.alt, multi: SUN.multi },
    };
    const out = await new Promise(res => {
      chgWPend.set(msg.id, res);
      if (transfer) w.postMessage(msg, [D.buffer, GX.buffer, GY.buffer]);
      else w.postMessage(msg);
    });
    return out && out.buf ? out.buf : null;
  }
  // Both epochs are read at native resolution (not the overview the 3D mesh may use) and averaged into each grid cell
  // the same way, so decimation and overview resampling never show up as false striped change.
  let job = null;
  function compute() {                                                         // the same comparison is not made twice at once
    if (job && job.T === T && job.files === C.files && job.rev === C.revision) return job.p;
    const j = job = { T, files: C.files, rev: C.revision }; j.p = computeNow().finally(() => { if (job === j) job = null; }); return j.p;
  }
  async function computeNow() {
    if (!T || !C.files.length) return;
    const myF = C.files, myR = C.revision, stale = () => T !== myT || C.files !== myF || C.revision !== myR;      // another area or another second set by now
    const myT = T, win = [T.x0, T.y0, T.x1, T.y1], { nx, ny, cell } = T, N = nx * ny;
    const span = Math.max(win[2] - win[0], win[3] - win[1]);
    const want = (span / 0.25) ** 2 > 4e7 ? cell : 1e-6;          // native resolution so both years average identically
    const SA = new Float64Array(N), CA = new Uint16Array(N);
    const SB = new Float64Array(N), CB = new Uint16Array(N);
    let usedB = 0, usedA = 0; const epsgs = new Set();
    function acc(t, S, Cn) {
      if (t.rx > cell * 1.01) return accProj(t, null, S, Cn);       // pixels coarser than the grid: sample every cell, don't leave gaps
      // about the grid's size but not on the same lattice (e.g. 2022 pixels offset 0.3 m from 2025's): binning would shift the surface by up
      // to a cell, which reads as change that follows the slope. Sample it bilinearly at the cell centres instead.
      const fx = ((t.x0 - win[0]) / cell) % 1, fy = ((win[3] - t.y1) / cell) % 1, off = v => Math.min(Math.abs(v), 1 - Math.abs(v));
      if (t.rx > cell * 0.6 && (Math.abs(t.rx - cell) > cell * 0.01 || off(fx) > 0.02 || off(fy) > 0.02)) return accProj(t, null, S, Cn);
      const ndv = t.nd == null ? null : Number(t.nd);
      const c0 = Math.max(0, Math.floor((win[0] - t.x0) / t.rx)), c1 = Math.min(t.w, Math.ceil((win[2] - t.x0) / t.rx));   // tile columns inside the window
      const r0 = Math.max(0, Math.floor((t.y1 - win[3]) / t.ry)), r1 = Math.min(t.h, Math.ceil((t.y1 - win[1]) / t.ry));
      for (let r = r0; r < r1; r++) {
        const yy = t.y1 - (r + 0.5) * t.ry, gr = Math.floor((win[3] - yy) / cell); if (gr < 0 || gr >= ny) continue;
        for (let c = c0; c < c1; c++) {
          const v = t.data[r * t.w + c]; if (v === ndv || !(v > -1000)) continue;
          const gc = Math.floor((t.x0 + (c + 0.5) * t.rx - win[0]) / cell); if (gc < 0 || gc >= nx) continue;
          const i = gr * nx + gc; S[i] += v; Cn[i]++;
        }
      }
    }
    // a comparison set in another CRS (10TM vs UTM, NAD83 vs CSRS…): read the window that covers the area in its CRS and
    // sample it bilinearly at every cell centre, reprojected. Per row, the transform is interpolated from its two ends.
    function accProj(t, fwd, S, Cn) {
      const ndv = t.nd == null ? null : Number(t.nd), val = (c, r) => { if (c < 0 || r < 0 || c >= t.w || r >= t.h) return NaN; const v = t.data[r * t.w + c]; return v === ndv || !(v > -1000) ? NaN : v; };
      const id = { forward: p => p }, F = fwd || id;
      // same CRS: only the cells over this tile
      const ra = fwd ? 0 : Math.max(0, Math.floor((win[3] - t.y1) / cell)), rb = fwd ? ny : Math.min(ny, Math.ceil((win[3] - t.y0) / cell));
      const ca = fwd ? 0 : Math.max(0, Math.floor((t.x0 - win[0]) / cell)), cb = fwd ? nx : Math.min(nx, Math.ceil((t.x1 - win[0]) / cell));
      for (let r = ra; r < rb; r++) {
        const N0 = win[3] - (r + 0.5) * cell, a = F.forward([win[0] + 0.5 * cell, N0]), b2 = F.forward([win[0] + (nx - 0.5) * cell, N0]);
        for (let c = ca; c < cb; c++) {
          const f = nx > 1 ? c / (nx - 1) : 0, X = a[0] + (b2[0] - a[0]) * f, Y = a[1] + (b2[1] - a[1]) * f;
          if (X < t.x0 || X >= t.x1 || Y <= t.y0 || Y > t.y1) continue;        // cell centre on this tile only (no double count at seams)
          // bilinear; within half a pixel of the tile edge the 2×2 block is clamped inside, i.e. linear extrapolation
          const fc = (X - t.x0) / t.rx - 0.5, fr = (t.y1 - Y) / t.ry - 0.5, c0 = Math.min(Math.max(Math.floor(fc), 0), t.w - 2), r0 = Math.min(Math.max(Math.floor(fr), 0), t.h - 2), u = fc - c0, w = fr - r0;
          const v00 = val(c0, r0), v10 = val(c0 + 1, r0), v01 = val(c0, r0 + 1), v11 = val(c0 + 1, r0 + 1);
          let v = (v00 * (1 - u) + v10 * u) * (1 - w) + (v01 * (1 - u) + v11 * u) * w;
          if (!(v === v)) { const nn = val(Math.round(fc), Math.round(fr)); if (!(nn === nn)) continue; v = nn; }
          const i = r * nx + c; S[i] += v; Cn[i]++;
        }
      }
    }
    const reproj = new Map();
    const fwdFor = ep => { if (!ep || sameCrs(ep, WORK_EPSG) || !defineEPSG(ep)) return null; if (!reproj.has(ep)) reproj.set(ep, proj4('EPSG:' + WORK_EPSG, 'EPSG:' + ep)); return reproj.get(ep); };
    const winIn = fwd => { const P = [[win[0], win[1]], [win[2], win[1]], [win[0], win[3]], [win[2], win[3]]].map(p => fwd.forward(p)); return [Math.min(...P.map(p => p[0])) - 5, Math.min(...P.map(p => p[1])) - 5, Math.max(...P.map(p => p[0])) + 5, Math.max(...P.map(p => p[1])) + 5]; };
    try {
      if (await indexCmpFiles() === false) return;
      if (stale()) return;
      const cur = tilesIn(win[0], win[1], win[2], win[3]);
      const hitsB = [];
      for (const i of hitsIn(win[0], win[1], win[2], win[3])) {
        const f = C.files[i], h = C.hdr[i];
        if (!h) continue;
        const fwd = fwdFor(h.epsg), wnd = fwd ? winIn(fwd) : win;
        if (h.x1 < wnd[0] || h.x0 > wnd[2] || h.y1 < wnd[1] || h.y0 > wnd[3]) continue;
        hitsB.push({ f, fwd, wnd });
      }
      // Decode Year A and Year B simultaneously in one unified 6-way concurrent pool
      const jobs = [
        ...cur.map(tile => ({ side: 'A', tile })),
        ...hitsB.map(item => ({ side: 'B', ...item })),
      ];
      let done = 0;
      if (jobs.length) {
        busy(`Comparing tiles (0/${jobs.length})…`); await tick();
        await runPool(jobs, 6, async job => {
          if (stale()) return;
          if (job.side === 'A') {
            try {
              const t = await readTileWindow(await job.tile.getFile(), job.tile.name, win, want, job.tile.path);
              if (t && !stale()) { acc(t, SA, CA); usedA++; }
            } catch (e) { console.warn('compare: current', e); }
          } else {
            try {
              const t = await readTileWindow(await fileOf(job.f), job.f.name, job.wnd, want, 'cmp/' + pathOf(job.f));
              if (t && !stale()) {
                usedB++; if (t.epsg) epsgs.add(t.epsg);
                const fwd = job.fwd || fwdFor(t.epsg);
                if (fwd) accProj(t, fwd, SB, CB); else acc(t, SB, CB);
              }
            } catch (e) { console.warn('compare skip', job.f.name, e); }
          }
          done++;
          busy(`Comparing tiles (${done}/${jobs.length})…`);
        });
      }
    } finally { busy(null); }
    if (stale()) return;
    if (!usedB) { toast('The comparison set does not cover this area', 3000); return; }
    const D = new Float32Array(N).fill(NaN), A = new Float32Array(N).fill(NaN), B = new Float32Array(N).fill(NaN), smp = []; let n = 0;
    for (let i = 0; i < N; i++) {
      const a = usedA ? (CA[i] ? SA[i] / CA[i] : NaN) : T.H[i];
      A[i] = a; if (CB[i]) B[i] = SB[i] / CB[i];
      if (!CB[i] || !(a === a)) continue;
      const d = a - B[i]; D[i] = d; n++; if ((i & 3) === 0) smp.push(d);
    }
    smp.sort((x, y) => x - y);
    const med = smp.length ? smp[smp.length >> 1] : 0;
    const ep = [...epsgs].join(', '), mism = !!ep && [...epsgs].some(e => !sameCrs(e, WORK_EPSG) && !defineEPSG(e));   // only a CRS we can't reproject is a problem now
    T.CH = { D, D0: D, B, med, med0: med, id: ++C.id, cover: n / N, ep, mism, S: null };
    busy('Lining up the two flights…'); await tick();
    if (stale() || !T.CH) { busy(null); return; }
    try { const cr = await coregAsync(A, B, D, nx, ny, cell); if (cr && !stale() && T.CH) { Object.assign(T.CH, { DA: cr.D, shift: cr, medA: cr.med }); if (C.coreg) { T.CH.D = cr.D; T.CH.med = cr.med; } } } catch (e) { console.warn('coreg', e); } finally { busy(null); }
    if (stale() || !T.CH) return;
    const ab = smp.map(d => Math.abs(d - (C.align ? med : 0))).sort((x, y) => x - y), p98 = ab[Math.floor(ab.length * 0.98)] || 1;
    if (!C.limBy) C.lim = 2;                                      // default range ±2 m, unless the person chose one
    // noise floor (level of detection): robust spread of the differences on gentle ground (MAD, real change mostly falls
    // outside it), 95% two-sided; kept between 5 and 50 cm. The user can still move the slider.
    { const fl = [], Dd = T.CH.D, med = T.CH.med; for (let i = 0; i < N; i += 7) { const d = Dd[i]; if (!(d === d)) continue; const gx = T.GX[i], gy = T.GY[i]; if (gx * gx + gy * gy < 0.04) fl.push(Math.abs(d - med)); }
      fl.sort((x, y) => x - y); const mad = fl.length > 50 ? fl[fl.length >> 1] : 0.1, lod = 1.96 * 1.4826 * mad;
      if (!C.thrBy) C.thr = Math.min(0.5, Math.max(0.05, Math.round(lod * 20) / 20)); T.CH.lod = lod; T.CH.sig = 1.4826 * mad; }
    console.info('change: 98th percentile |Δ|', p98.toFixed(2), 'm');
    if (mism) toast(`Comparison CRS (EPSG ${ep}) is unknown here, so it can't be lined up — differences will be wrong`, 6000);
    else if (reproj.size) toast(`Comparison is in EPSG ${[...reproj.keys()].join(', ')}: reprojected to EPSG ${WORK_EPSG}`, 3000);
    // which is newer? a year in the folder / file names decides the sign so red is always ground gained over time
    const yr = t => { const m = String(t || '').match(/(?:^|\D)((?:19|20)\d{2})(?:\D|$)/); return m ? +m[1] : null; };
    const yA = yr(INDEX && INDEX.label) || yr((T.tiles || []).join(' ')), yB = yr(C.name) || yr(C.files.map(pathOf).join(' '));
    C.years = yA && yB && yA !== yB ? [yA, yB] : null;
    if (C.years && C.signFor !== pairKey()) C.sign = yA > yB ? 1 : -1;
    C.signFor = pairKey();
    const mOff = T.CH.med;
    if (Math.abs(mOff) > 0.08) toast(C.align
      ? `Auto-removed ${mOff >= 0 ? '+' : '−'}${Math.abs(mOff).toFixed(2)} m vertical flight offset (toggle under Noise filters)`
      : `The two sets differ by ${mOff >= 0 ? '+' : '−'}${Math.abs(mOff).toFixed(2)} m overall (median). Showing raw difference; tick "Remove offset" if it's a datum shift`, 4500);
  }
  // The difference as shown: offset removed (if ticked) → median 3×3 / 5×5 (if on) → level of detection: below the noise
  // floor counts as no change. On steep ground a small horizontal mismatch between flights reads as a big vertical one
  // (Δz ≈ Δxy·tanθ), so the floor rises with slope (slope-aware) → despeckle: blobs of change smaller than minA m² go.
  // Co-registration (Nuth & Kääb style): a small sideways offset between flights shows up as change that follows the
  // slope direction (blue on faces one way, red the other). On ground that hasn't moved, the difference is ≈ ∇B·s + dz, so
  // a least-squares fit gives the shift s; the older surface is resampled by s and fitted again (4 rounds). Kept only if
  // it makes stable ground quieter.
  function coreg(A, B, D0, nx, ny, cell) {
    const N = nx * ny, bil = (Bs, x, y) => { const c0 = Math.floor(x), r0 = Math.floor(y); if (c0 < 0 || r0 < 0 || c0 >= nx - 1 || r0 >= ny - 1) return NaN;
      const u = x - c0, w = y - r0, i = r0 * nx + c0, a = Bs[i], b = Bs[i + 1], c = Bs[i + nx], d = Bs[i + nx + 1];
      if (a === a && b === b && c === c && d === d) return (a * (1 - u) + b * u) * (1 - w) + (c * (1 - u) + d * u) * w;
      return Bs[Math.round(y) * nx + Math.round(x)]; };
    const step = Math.max(1, Math.round(Math.sqrt(N / 250000)));
    // Evaluate NMAD on a subsampled stride directly from shifted B (avoids 4x full-grid resamples & 8x Float32Array allocations)
    const nmadAt = (sc, sr) => {
      const v = [], zero = sc === 0 && sr === 0, inc = step * 3;
      for (let i = 0; i < N; i += inc) {
        if (!(D0[i] === D0[i])) continue;
        let d;
        if (zero) d = D0[i];
        else { const a = A[i]; if (!(a === a)) continue; const r = (i / nx) | 0, c = i - r * nx, bv = bil(B, c + sc, r + sr); if (!(bv === bv)) continue; d = a - bv; }
        v.push(d);
      }
      if (v.length < 200) return null;
      v.sort((x, y) => x - y);
      const m = v[v.length >> 1];
      const a = v.map(x => Math.abs(x - m)).sort((x, y) => x - y);
      return { m, s: 1.4826 * a[a.length >> 1] };
    };
    let sc = 0, sr = 0; const n0 = nmadAt(0, 0); if (!n0 || !(n0.s > 0)) return null;
    const t3 = Math.tan(3 * Math.PI / 180) * cell, t45 = cell;          // gradient per cell between 3° and 45°
    for (let it = 0; it < 4; it++) {
      const st = it === 0 ? n0 : nmadAt(sc, sr); if (!st || !(st.s > 0)) break;
      const lim = Math.max(0.3, 3 * st.s), zero = sc === 0 && sr === 0;
      let S = [0, 0, 0, 0, 0, 0, 0, 0, 0], y = [0, 0, 0], m = 0;
      for (let r = 1; r < ny - 1; r += step) for (let c = 1; c < nx - 1; c += step) {
        const i = r * nx + c; if (!(D0[i] === D0[i])) continue;
        let d, gc, gr;
        if (zero) {
          d = D0[i]; if (Math.abs(d - st.m) > lim) continue;
          gc = (B[i + 1] - B[i - 1]) * 0.5; gr = (B[i + nx] - B[i - nx]) * 0.5;
        } else {
          const a = A[i]; if (!(a === a)) continue;
          const v0 = bil(B, c + sc, r + sr); if (!(v0 === v0)) continue;
          d = a - v0; if (Math.abs(d - st.m) > lim) continue;
          gc = (bil(B, c + 1 + sc, r + sr) - bil(B, c - 1 + sc, r + sr)) * 0.5;
          gr = (bil(B, c + sc, r + 1 + sr) - bil(B, c + sc, r - 1 + sr)) * 0.5;
        }
        const g = Math.hypot(gc, gr); if (!(g > t3 && g < t45)) continue;
        const x = [gc, gr, 1]; for (let a = 0; a < 3; a++) { y[a] += x[a] * d; for (let b = 0; b < 3; b++) S[a * 3 + b] += x[a] * x[b]; } m++;
      }
      if (m < 500) break;
      const sol = solve3(S, y); if (!sol) break;
      sc += sol[0]; sr += sol[1]; if (Math.hypot(sc, sr) > 4) return null;      // more than 4 cells: not a simple offset
      if (Math.hypot(sol[0], sol[1]) < 0.01) break;
    }
    const E = sc * cell, Nn = -sr * cell;
    if (Math.hypot(E, Nn) < 0.05) return null;
    const n1 = nmadAt(sc, sr);
    console.info('coreg: shift', E.toFixed(2), 'm E,', Nn.toFixed(2), 'm N; NMAD', n0.s.toFixed(3), '→', n1 && n1.s.toFixed(3));
    if (!n1 || n1.s > n0.s * 0.97) return null;
    // Single full-grid resample only when a meaningful shift improved NMAD
    const Dn = new Float32Array(N).fill(NaN);
    for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
      const i = r * nx + c;
      if (!(D0[i] === D0[i])) continue;
      const a = A[i]; if (!(a === a)) continue;
      const v = bil(B, c + sc, r + sr);
      if (v === v) Dn[i] = a - v;
    }
    return { D: Dn, med: n1.m, E, N: Nn, before: n0.s, after: n1.s };
  }
  function solve3(S, y) {
    const [a, b, c, d, e, f, g, h, k] = S, det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g); if (Math.abs(det) < 1e-12) return null;
    const inv = [e * k - f * h, c * h - b * k, b * f - c * e, f * g - d * k, a * k - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map(v => v / det);
    return [0, 1, 2].map(r => inv[r * 3] * y[0] + inv[r * 3 + 1] * y[1] + inv[r * 3 + 2] * y[2]);
  }
  function view() {
    const H = T.CH; if (!H) return null;
    const key = `${C.align}|${C.smooth}|${C.thr}|${C.slopeAware}|${C.minA}|${C.hErr}|${C.coreg}`; if (H.vk === key) return H.V;
    if (H.DA) { H.D = C.coreg ? H.DA : H.D0; H.med = C.coreg ? H.medA : H.med0; }
    const off = C.align ? H.med : 0, { nx, ny } = T, D = H.D, N = D.length, V = new Float32Array(N), R = C.smooth | 0;
    if (!R) for (let i = 0; i < N; i++) V[i] = D[i] - off;
    else { const w = new Float64Array((2 * R + 1) ** 2);              // insertion sort into a reused buffer: no allocation per cell
      for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) { const i = r * nx + c; if (!(D[i] === D[i])) { V[i] = NaN; continue; } let k = 0;
        for (let dr = -R; dr <= R; dr++) { const rr = r + dr; if (rr < 0 || rr >= ny) continue; const o = rr * nx;
          for (let dc = -R; dc <= R; dc++) { const cc = c + dc; if (cc < 0 || cc >= nx) continue; const v = D[o + cc]; if (v === v) { let j = k++; while (j > 0 && w[j - 1] > v) { w[j] = w[j - 1]; j--; } w[j] = v; } } }
        V[i] = w[k >> 1] - off; } }
    const t2 = C.thr * C.thr, h2 = C.hErr * C.hErr, GX = T.GX, GY = T.GY;
    for (let i = 0; i < N; i++) { const v = V[i]; if (!(v === v)) continue; const L2 = C.slopeAware ? t2 + h2 * (GX[i] * GX[i] + GY[i] * GY[i]) : t2; if (v * v < L2) V[i] = 0; }
    if (C.minA > 0) {                                        // connected same-sign patches (4-neighbour) smaller than minA → 0
      const minN = Math.max(4, Math.round(C.minA / (T.cell * T.cell))), lab = new Int32Array(N), q = new Int32Array(N); let id = 0;
      for (let i0 = 0; i0 < N; i0++) { const v0 = V[i0]; if (!(v0 === v0) || v0 === 0 || lab[i0]) continue; const sg = v0 > 0; id++; let h = 0, t = 0; q[t++] = i0; lab[i0] = id;
        while (h < t) { const i = q[h++], r = (i / nx) | 0, c = i - r * nx;
          for (let n = 0; n < 4; n++) { const j = n === 0 ? (c > 0 ? i - 1 : -1) : n === 1 ? (c < nx - 1 ? i + 1 : -1) : n === 2 ? (r > 0 ? i - nx : -1) : (r < ny - 1 ? i + nx : -1);
            if (j < 0 || lab[j]) continue; const v = V[j]; if (v === v && v !== 0 && (v > 0) === sg) { lab[j] = id; q[t++] = j; } } }
        if (t < minN) for (let k = 0; k < t; k++) V[q[k]] = 0; }
    }
    H.vk = key; H.V = V; return V;
  }
  function stats() {
    const D = view(), a = T.cell * T.cell; let cut = 0, fill = 0, ac = 0, af = 0;
    for (let i = 0; i < D.length; i++) { const d = D[i] * C.sign; if (!(d === d) || d === 0) continue; if (d < 0) { cut -= d * a; ac += a; } else { fill += d * a; af += a; } }
    return { cut, fill, ac, af };
  }
  const CRSN = { 2956: 'NAD83(CSRS) / UTM 12N', 2955: 'NAD83(CSRS) / UTM 11N', 26912: 'NAD83 / UTM 12N', 26911: 'NAD83 / UTM 11N', 3400: 'NAD83 / Alberta 10TM (Forest)', 3401: 'NAD83 / Alberta 10TM (Resource)', 3402: 'NAD83(CSRS) / Alberta 10TM (Forest)', 3403: 'NAD83(CSRS) / Alberta 10TM (Resource)', 22812: 'NAD83(CSRS)v2 / UTM 12N', 22811: 'NAD83(CSRS)v2 / UTM 11N', 32612: 'WGS 84 / UTM 12N', 32611: 'WGS 84 / UTM 11N' };
  const crs = e => e ? `EPSG ${e}${CRSN[e] ? ' · ' + CRSN[e] : ''}` : 'unknown';
  const fm = v => v >= 1e4 ? Math.round(v).toLocaleString() : v.toFixed(v < 10 ? 1 : 0);
  function legend() {
    if (!C.files.length) {                               // phones only: a computer asks for the second set in the Layers panel
      return `<div class="k" style="margin-bottom:4px">Change detection</div><div style="max-width:230px;font-size:12px">Pick the other year's LiDAR folder to compare across the corridor.</div>
        <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap"><button type="button" id="chD">Choose folder</button>${savedDir ? `<button type="button" id="chRe">Reopen “${esc(savedDir.name)}”</button>` : ''}<button type="button" id="chF" class="lnk">or files</button></div>`;
    }
    const hasT = !!(T && T.CH);
    const st = hasT ? stats() : null, H = hasT ? T.CH : null, L = C.lim, grad = [...[1, .66, .33].map(t => CHG_LOSS(t)), [235, 235, 230], ...[.33, .66, 1].map(t => CHG_GAIN(t))].map(c => `rgb(${c.map(Math.round)})`).join(',');
    const curN = esc((INDEX && INDEX.label) || 'Loaded LiDAR'), cmpN = esc(C.name);
    // the first minus the second (sign > 0: loaded minus comparison): from the years in the names, unless they were swapped
    const [yL, yC] = C.years || [null, null];
    const newer = C.sign > 0 ? { y: yL, n: curN, w: 'loaded' } : { y: yC, n: cmpN, w: 'comparison' }, older = C.sign > 0 ? { y: yC, n: cmpN, w: 'comparison' } : { y: yL, n: curN, w: 'loaded' };
    const nm = o => o.y ? `<b>${o.y}</b>` : `<b>${o.n}</b>`, sub = o => `<span class="k">${o.y ? o.n + ' · ' : ''}${o.w}</span>`;
    const filtOn = C.thr > 0 || C.slopeAware || C.smooth || C.minA || C.align;
    return `<div class="chgDrag" title="Drag to move"><span class="chgGrip">⋮⋮</span><span style="font-size:13.5px">${nm(newer)} <span class="k">vs</span> ${nm(older)}</span><button type="button" class="chgMin" id="chMin" title="Collapse / expand">${C.min ? '▸' : '▾'}</button></div>
      <div class="chgBody">
      <div style="font-size:11px;line-height:1.35;margin-bottom:6px">${nm(newer)} ${sub(newer)}<br>${nm(older)} ${sub(older)}</div>
      ${C.style === 'class' ? `<div style="display:flex;width:210px;height:10px;border-radius:3px;overflow:hidden">${[...CHG_CLS.loss].reverse().map(c => `<i style="flex:1;background:${c}"></i>`).join('')}<i style="flex:1;background:#fff"></i>${CHG_CLS.gain.map(c => `<i style="flex:1;background:${c}"></i>`).join('')}</div>
      <div style="display:flex;justify-content:space-between;font-size:11px;width:210px" class="k"><span>−${L} m lost</span><span>±${CHG_B0.toFixed(2)}</span><span>+${L} m gained</span></div>`
      : `<div style="width:210px;height:10px;border-radius:3px;background:linear-gradient(90deg,${grad})"></div>
      <div style="display:flex;justify-content:space-between;font-size:11px;width:210px" class="k"><span>−${L} m lost</span><span>0</span><span>+${L} m gained</span></div>`}
      ${H && H.mism ? '<div style="font-size:11px;color:#ff9c94;margin-top:3px"><b>CRS differs</b></div>' : ''}
      ${!hasT ? `<div class="k" style="font-size:11px;margin-top:4px">Streaming tile-by-tile · click any spot to open in 3D &amp; volumes</div>` : ''}
      <div class="row" style="gap:6px;margin-top:6px;align-items:center;font-size:12px"><span class="k">Colour range ±</span><select id="chLim">${[0.5, 1, 1.5, 2, 3, 5, 10].map(v => `<option${v === L ? ' selected' : ''}>${v}</option>`).join('')}</select><span class="k">m</span><select id="chSty" title="Colour classes like the usual LiDAR change legend, or a smooth ramp"><option value="class"${C.style === 'class' ? ' selected' : ''}>Classes</option><option value="smooth"${C.style === 'smooth' ? ' selected' : ''}>Smooth</option></select></div>
      ${H && H.shift ? `<label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-top:4px" title="The flights are offset sideways; lining them up removes change that only follows the slope direction"><input type="checkbox" id="chCo" ${C.coreg ? 'checked' : ''}>Line up the flights (${Math.abs(H.shift.E).toFixed(2)} m ${H.shift.E >= 0 ? 'E' : 'W'}, ${Math.abs(H.shift.N).toFixed(2)} m ${H.shift.N >= 0 ? 'N' : 'S'})</label>` : `<label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-top:4px" title="Auto-align sideways flight offset per tile"><input type="checkbox" id="chCo" ${C.coreg ? 'checked' : ''}>Line up flights (per tile)</label>`}
      ${hasT ? `<details id="chVol" style="font-size:12px;margin-top:6px"${C.openV ? ' open' : ''}><summary style="cursor:pointer" class="k">Volumes · ${(H.cover * 100).toFixed(0)}% overlap</summary>
        <div class="lr" style="font-size:11.5px;margin-top:4px"><i style="background:rgb(10,65,180)"></i>Lost ${fm(st.cut)} m³ over ${fm(st.ac)} m²</div>
        <div class="lr" style="font-size:11.5px"><i style="background:rgb(180,20,20)"></i>Gained ${fm(st.fill)} m³ over ${fm(st.af)} m²</div>
        <div class="k" style="font-size:11px;margin-top:2px">Net ${st.fill - st.cut >= 0 ? '+' : '−'}${fm(Math.abs(st.fill - st.cut))} m³</div>
      </details>` : ''}
      <details id="chFil" style="font-size:12px;margin-top:4px"${C.openF ? ' open' : ''}><summary style="cursor:pointer" class="k">Noise filters${filtOn ? ' · on' : ''}</summary>
        <div class="row" style="gap:6px;align-items:center;margin-top:4px"><span class="k" title="Smaller changes count as none${H && H.lod ? ` (set from the data: ±${H.lod.toFixed(2)} m)` : ''}">Ignore changes under ±</span><input type="range" id="chThr" min="0" max="0.5" step="0.05" value="${C.thr}" style="width:64px"><span id="chThrV">${C.thr.toFixed(2)}</span><span class="k">m</span></div>
        <div class="row" style="gap:6px;align-items:center"><label style="display:flex;gap:6px;align-items:center" title="A small sideways offset between the flights looks like a big height change on steep ground"><input type="checkbox" id="chSl" ${C.slopeAware ? 'checked' : ''}>More on steep slopes</label><span class="k">±</span><select id="chHe">${[0.1, 0.15, 0.3, 0.5].map(v => `<option${v === C.hErr ? ' selected' : ''}>${v}</option>`).join('')}</select><span class="k">m</span></div>
        <div class="row" style="gap:6px;align-items:center"><span class="k">Ignore patches under</span><select id="chMa">${[0, 5, 20, 50, 100].map(v => `<option${v === C.minA ? ' selected' : ''}>${v}</option>`).join('')}</select><span class="k">m²</span></div>
        <div class="row" style="gap:6px;align-items:center"><span class="k">Smooth</span><select id="chSm">${[[0, 'Off'], [1, '3×3 median'], [2, '5×5 median']].map(([v, l]) => `<option value="${v}"${v === C.smooth ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
        <label style="display:flex;gap:6px;align-items:center" title="Removes median vertical flight offset automatically"><input type="checkbox" id="chAl" ${C.align ? 'checked' : ''}>Remove overall offset${H ? ` (${H.med >= 0 ? '+' : '−'}${Math.abs(H.med).toFixed(2)} m)` : ' (per tile)'}</label>
      </details>
      ${hasT ? `<details style="font-size:11px;margin-top:2px" class="k"><summary style="cursor:pointer">Projection</summary>${curN}: ${crs(WORK_EPSG)}<br>${cmpN}: ${H.ep ? H.ep.split(', ').map(crs).join('; ') : 'not in the file'}${H.ep && H.ep.split(', ').some(e => !sameCrs(e, WORK_EPSG)) ? (H.mism ? '<br><b style="color:#ff9c94">Not lined up (unknown CRS)</b>' : '<br>Reprojected to match') : '<br>Same CRS'} · heights as stored</details>` : ''}
      <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap"><button type="button" id="chPr" class="${armed ? 'on' : ''}" title="Click any point on the 3D terrain or 2D map to inspect both years' elevations">${armed ? 'Info (click map)' : 'Info'}</button>${C.years ? '' : `<button type="button" id="chSw" title="No year in the names: say which is newer">Swap newer ⇄</button>`}<button type="button" id="chD" class="lnk" title="Switch comparison LiDAR folder">Change folder</button></div>
      </div>`;
  }

  // Probe: raw elevations of both sets at one Easting/Northing, read from the native rasters (no averaging), next to
  // what the change map shows in that cell. For checking against Global Mapper point picks.
  function samp(t, X, Y) {
    const ndv = t.nd == null ? null : Number(t.nd), val = (c, r) => { if (c < 0 || r < 0 || c >= t.w || r >= t.h) return NaN; const v = t.data[r * t.w + c]; return v === ndv || !(v > -1000) ? NaN : v; };
    const near = val(Math.floor((X - t.x0) / t.rx), Math.floor((t.y1 - Y) / t.ry));
    const fc = (X - t.x0) / t.rx - 0.5, fr = (t.y1 - Y) / t.ry - 0.5, c0 = Math.floor(fc), r0 = Math.floor(fr), u = fc - c0, w = fr - r0;
    const bil = (val(c0, r0) * (1 - u) + val(c0 + 1, r0) * u) * (1 - w) + (val(c0, r0 + 1) * (1 - u) + val(c0 + 1, r0 + 1) * u) * w;
    return { near, bil: bil === bil ? bil : near, res: t.rx, epsg: t.epsg };
  }
  async function probe(E, N) {
    if (await indexCmpFiles() === false) return null;
    const box = [E - 3, N - 3, E + 3, N + 3], out = { E, N, A: null, B: null };
    for (const e of tilesIn(...box)) { try { const t = await readTileWindow(await e.getFile(), e.name, box, 1e-6, e.path); if (!t) continue; const s = samp(t, E, N); if (s.near === s.near) { out.A = { ...s, file: e.name }; break; } } catch (err) { console.warn(err); } }
    for (let i = 0; i < C.files.length; i++) {
      const f = C.files[i], h = C.hdr[i]; if (!h) continue;
      let X = E, Y = N, ep = h.epsg; if (ep && !sameCrs(ep, WORK_EPSG) && defineEPSG(ep)) [X, Y] = proj4('EPSG:' + WORK_EPSG, 'EPSG:' + ep).forward([E, N]);
      if (X < h.x0 || X > h.x1 || Y < h.y0 || Y > h.y1) continue;
      try { const t = await readTileWindow(await fileOf(f), f.name, [X - 3, Y - 3, X + 3, Y + 3], 1e-6, 'cmp/' + pathOf(f)); if (!t) continue; const s = samp(t, X, Y); if (s.near === s.near) { out.B = { ...s, file: f.name, X, Y }; break; } } catch (err) { console.warn(err); }
    }
    const c = T ? Math.floor((E - T.x0) / T.cell) : -1, r = T ? Math.floor((T.y1 - N) / T.cell) : -1, i = T ? r * T.nx + c : -1, ok = !!T?.CH && c >= 0 && r >= 0 && c < T.nx && r < T.ny, on2D = ok ? null : CHG2D?.sampleAtXY?.(E, N);      // outside the 3D area: what the 2D map shows
    out.cellRaw = ok ? T.CH.D[i] * C.sign : NaN; out.cellShown = ok ? view()[i] * C.sign : on2D ? on2D.shown : NaN; out.cell = ok ? T.cell : on2D ? on2D.cell : null;
    out.dNear = out.A && out.B ? (out.A.near - out.B.near) * C.sign : NaN; out.dBil = out.A && out.B ? (out.A.bil - out.B.bil) * C.sign : NaN;
    out.corr = [C.align && ok ? `offset ${T.CH.med >= 0 ? '−' : '+'}${Math.abs(T.CH.med).toFixed(3)} m removed` : null, C.smooth ? (C.smooth === 2 ? '5×5' : '3×3') + ' median' : null, 'noise floor ±' + C.thr.toFixed(2) + ' m' + (C.slopeAware ? ' (higher on slopes)' : ''), C.minA ? 'patches < ' + C.minA + ' m² hidden' : null].filter(Boolean).join(', ') || 'none (raw)';
    console.info('change probe', out); return out;
  }
  let armed = false, probeMk = null;
  function clearProbeMk() { if (probeMk && typeof map !== 'undefined') { map.removeLayer(probeMk); probeMk = null; } }
  function clearProbe() { clearProbeMk(); const el = $('chProbe'); if (el) el.remove(); if (armed) arm(false); }
  function showProbe(o) {
    let el = $('chProbe'); if (!el) { el = document.createElement('div'); el.id = 'chProbe'; el.style.cssText = 'position:fixed;right:14px;bottom:90px;z-index:60;background:rgba(18,22,28,.94);color:#e8ecef;border:1px solid #3a4450;border-radius:10px;padding:10px 12px;font:12px/1.5 system-ui;max-width:330px;box-shadow:0 10px 28px rgba(0,0,0,.45)'; document.body.append(el); }
    clearProbeMk();
    if (typeof map !== 'undefined' && typeof ll === 'function') {
      probeMk = L.circleMarker(ll(o.E, o.N), { radius: 6, color: '#ffffff', weight: 2, fillColor: '#4fd1c5', fillOpacity: 1, interactive: false }).addTo(map);
    }
    const f = v => v === v && v != null ? v.toFixed(3) : '–', yr = C.years ? (C.sign > 0 ? C.years : [C.years[1], C.years[0]]) : null;      // the first minus the second
    const nA = C.years ? C.years[0] : 'Loaded', nB = C.years ? C.years[1] : esc(C.name);
    const row = (n, s) => s ? `<div><b>${n}</b> ${f(s.bil)} m <span style="opacity:.6">(nearest ${f(s.near)} · ${s.res.toFixed(2)} m px · EPSG ${s.epsg || '?'} · ${esc(s.file)})</span></div>` : `<div><b>${n}</b> no data here</div>`;
    el.innerHTML = `<div style="display:flex;justify-content:space-between"><b>Probe · E ${o.E.toFixed(2)} N ${o.N.toFixed(2)}</b><span id="chPx" style="cursor:pointer;opacity:.7">✕</span></div>
      ${row(nA, o.A)}${row(nB, o.B)}
      <div style="margin-top:4px">Δ point (${yr ? yr[0] + ' − ' + yr[1] : 'sign as legend'}): <b>${f(o.dBil)} m</b> bilinear · ${f(o.dNear)} nearest</div>
      ${o.cell ? `<div>Map cell (${o.cell.toFixed(2)} m, averaged): ${o.cellRaw === o.cellRaw ? `${f(o.cellRaw)} raw · ` : ''}${f(o.cellShown)} shown</div>` : ''}
      <div style="opacity:.7">Correction: ${o.corr}</div>`;
    el.querySelector('#chPx').onclick = () => { clearProbeMk(); el.remove(); };
  }
  function setCursor(c) { renderer.domElement.style.cursor = c; if (typeof map !== 'undefined' && map.getContainer) map.getContainer().style.cursor = c; }
  function syncPrBtn() {
    const bp = $('legend')?.querySelector('#chPr');
    if (bp) { bp.classList.toggle('on', armed); bp.textContent = armed ? 'Info (click map)' : 'Info'; }
  }
  function arm(force) {
    armed = force !== undefined ? !!force : !armed;
    if (armed) { MAP_TOOL.set('pan', true); MAP_TOOL.alone('chg'); }
    setCursor(armed ? 'crosshair' : '');
    syncPrBtn();
    if (armed) toast('Click any point on the 3D terrain or 2D LiDAR map to inspect both years', 2200);
    else if (force === undefined) toast('Point info off', 1200);
  }
  async function probeAt(E, N) {
    armed = false; setCursor(''); syncPrBtn();
    busy('Reading point info…'); try { const o = await probe(E, N); if (o) showProbe(o); } finally { busy(null); }
  }
  renderer.domElement.addEventListener('pointerdown', async e => {
    if (!armed || e.button !== 0) return; const h = pick(e.clientX, e.clientY); if (!h) return;
    e.stopImmediatePropagation();
    await probeAt(h.x + T.cx, T.cy - h.z);
  }, true);
  addEventListener('keydown', e => { if (e.key === 'Escape' && armed && !document.body.classList.contains('bigmap')) { arm(false); e.preventDefault(); } });      // on the 2D map: layout.js
  let thrT = 0, legPos = null;
  function wireDrag(el, handle, onMove) {
    if (!handle || handle._dragWired) return;
    handle._dragWired = true;
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest('button,input,select')) return;
      e.preventDefault(); e.stopPropagation();
      const r = el.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
      const move = ev => {
        const w = el.offsetWidth, h = el.offsetHeight;
        const x = Math.max(8, Math.min(innerWidth - w - 8, ev.clientX - ox));
        const y = Math.max(8, Math.min(innerHeight - h - 8, ev.clientY - oy));
        el.style.left = x + 'px'; el.style.top = y + 'px'; el.style.right = 'auto'; el.style.bottom = 'auto';
        if (onMove) onMove(x, y);
      };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
      addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
    });
  }
  function wire() {
    const L = $('legend'); L.style.pointerEvents = 'auto';
    L.classList.toggle('chMin', !!C.min);
    if (legPos) { L.style.left = Math.min(innerWidth - 160, Math.max(8, legPos[0])) + 'px'; L.style.top = Math.min(innerHeight - 60, Math.max(8, legPos[1])) + 'px'; L.style.right = 'auto'; L.style.bottom = 'auto'; }
    wireDrag(L, L.querySelector('.chgDrag'), (x, y) => { legPos = [x, y]; });
    const b = id => L.querySelector('#' + id);
    if (b('chMin')) b('chMin').onclick = e => { e.stopPropagation(); C.min = !C.min; L.classList.toggle('chMin', C.min); b('chMin').textContent = C.min ? '▸' : '▾'; };
    if (b('chF')) b('chF').onclick = () => inF.click();
    if (b('chD')) b('chD').onclick = () => pickDir();
    if (b('chRe')) b('chRe').onclick = () => reopenSaved();
    if (b('chPr')) b('chPr').onclick = () => arm();
    if (b('chVol')) b('chVol').ontoggle = e => { C.openV = e.target.open; };
    if (b('chFil')) b('chFil').ontoggle = e => { C.openF = e.target.open; };
    if (b('chSw')) b('chSw').onclick = () => { C.sign = -C.sign; if (mesh) applyColour('chg'); else { renderLegend('chg'); if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh(); } };
    if (b('chThr')) b('chThr').onpointerdown = () => { C.hold = true; const up = () => { removeEventListener('pointerup', up); removeEventListener('pointercancel', up); C.hold = false; clearTimeout(thrT); thrT = setTimeout(() => applyColour('chg'), 60); }; addEventListener('pointerup', up); addEventListener('pointercancel', up); };
    if (b('chThr')) b('chThr').oninput = e => { C.thrBy = true; C.thr = +e.target.value; b('chThrV').textContent = C.thr.toFixed(2); clearTimeout(thrT); thrT = setTimeout(() => applyColour('chg'), 120); };
    if (b('chLim')) b('chLim').onchange = e => { C.limBy = true; C.lim = +e.target.value; applyColour('chg'); };
    if (b('chAl')) b('chAl').onchange = e => { C.align = e.target.checked; applyColour('chg'); };
    if (b('chSty')) b('chSty').onchange = e => { C.style = e.target.value; applyColour('chg'); };
    if (b('chCo')) b('chCo').onchange = e => { C.coreg = e.target.checked; applyColour('chg'); };
    if (b('chSm')) b('chSm').onchange = e => { C.smooth = +e.target.value; applyColour('chg'); };
    if (b('chSl')) b('chSl').onchange = e => { C.slopeAware = e.target.checked; applyColour('chg'); };
    if (b('chHe')) b('chHe').onchange = e => { C.hErr = +e.target.value; applyColour('chg'); };
    if (b('chMa')) b('chMa').onchange = e => { C.minA = +e.target.value; applyColour('chg'); };
  }
  // the crosshair / cursor readout: change at that spot
  function at(E, N) { if (!T || !T.CH || $('colour').value !== 'chg') return NaN; const c = Math.floor((E - T.x0) / T.cell), r = Math.floor((T.y1 - N) / T.cell); if (c < 0 || r < 0 || c >= T.nx || r >= T.ny) return NaN; return view()[r * T.nx + c] * C.sign; }
  Object.defineProperty(C, 'savedName', { get: () => savedDir?.name || '' });      // the second set of last time, to reopen
  Object.defineProperty(C, 'armed', { get: () => armed });                     // Object.assign would copy the value of now, not the getter
  return Object.assign(C, { reopen: reopenSaved, compute, ensureIndexed: indexCmpFiles, hitsIn, prepareView, coregAsync, runViewAsync, runViewRgbaAsync, fileOf, pathOf, legend, wire, at, stats, view, probe, probeAt, arm, clearProbe, pick: k => (k === 'dir' ? pickDir() : inF.click()), reopenSaved, openHandle: openCmpHandle, loadFiles: take, takeEntries });
})();
// snow cover on the terrain: settles where the ground is gentle (from the true, unexaggerated normal), thins out on
// steep faces, with a broken edge; it covers the colour map but the lighting still shows the relief
const SNOWU = { uSnow: { value: 0 } };
function SNOWMAT(m) {
  m.onBeforeCompile = sh => {
    sh.uniforms.uSnow = SNOWU.uSnow;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vNy; varying vec2 vWxz;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNy = abs(normal.y); vWxz = (modelMatrix * vec4(position, 1.0)).xz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uSnow; varying float vNy; varying vec2 vWxz;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        if (uSnow > 0.001) {
          float n = sin(vWxz.x * .37 + sin(vWxz.y * .21) * 2.) * .5 + sin(vWxz.y * .53 + vWxz.x * .17) * .3 + sin((vWxz.x + vWxz.y) * 1.7) * .2;
          float flat_ = smoothstep(.56 + .1 * n, .84, vNy);                                  // ~35° and gentler hold snow
          float a = clamp(uSnow * 1.35 * flat_ - (1. - uSnow) * .35 + n * .12 * (1. - uSnow), 0., 1.);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.93, .95, .99), a * .94);
        }`);
  };
  m.customProgramCacheKey = () => 'sw-terrain-snow';
  return m;
}
async function applyColour(kind) {
  if (kind === 'chg' && typeof SWIPE !== 'undefined' && SWIPE?.on) SWIPE.setOn(false);
  if (!T) { renderLegend(kind); if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh(); return; }
  if (T.meshDeferred || !mesh) {
    const req = set_colourReq(colourReq + 1), myT = T;
    if (kind === 'chg' && !T.CH && CHG.files.length) { await CHG.compute(); if (req !== colourReq || T !== myT) return; }
    if (kind === 'chg' && T.CH) { await CHG.prepareView(); if (req !== colourReq || T !== myT) return; }
    renderLegend(kind);
    if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh();
    return;
  }
  if (typeof STREAM !== 'undefined') STREAM.onColourChange(kind);
  const req = set_colourReq(colourReq + 1), m = mesh;
  if (kind === 'img') {
    const hasUv1 = !!(m.userData?.hasUv1 || m.geometry?.attributes?.uv1);
    if (!(imgFor === T && imgTex && hasUv1)) {
      if (texture.userData.kind !== texKey('hill')) { texture.dispose(); set_texture(makeTexture('hill')); }
      setMap(texture);
    }
    renderLegend('img');
    const ok = await ensureImagery();
    if (req !== colourReq || mesh !== m) return;
    if (ok && (m.userData?.hasUv1 || m.geometry?.attributes?.uv1)) setMap(imgTex);
    kick();
    return;
  }
  if (kind === 'wet' && !T.DR) {
    const myT = T;
    if (texture.userData.kind !== texKey('hill')) { const old = texture; set_texture(makeTexture('hill')); old.dispose(); }
    setMap(texture); renderLegend('wet');
    try {
      await DRAIN.run(p => { const b = $('drainBar'); if (b) { b.style.width = (p * 100).toFixed(0) + '%'; $('drainPct').textContent = `Computing flow paths… ${(p * 100).toFixed(0)}%`; } });
    } catch (err) {
      if (!/cancelled|stale/.test(err.message)) { console.error(err); toast('Drainage failed: ' + err.message, 6000); }
      return;
    }
    if (req !== colourReq || mesh !== m || T !== myT) return;
    renderInfo();
    busy('Colouring wetness…'); await tick();
    try { const old = texture; set_texture(makeTexture('wet')); setMap(texture); old.dispose(); renderLegend('wet'); } finally { busy(null); }
    if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh();
    return;
  }
  if (kind === 'chg' && !T.CH && CHG.files.length) { const myT = T; await CHG.compute(); if (req !== colourReq || T !== myT) return; }
  if (kind === 'chg' && T.CH) { const myT = T; await CHG.prepareView(); if (req !== colourReq || T !== myT) return; }
  const wantKey = texKey(kind);
  if (texture.userData.kind !== wantKey) {
    if (MESH_W.canTex(kind)) {
      const myT = T;
      const curvScale = kind === 'curv' ? +$('curvScale').value : 0;
      try {
        const res = await MESH_W.tex(myT, kind, { az: SUN.az, alt: SUN.alt, multi: SUN.multi }, curvScale);
        if (req !== colourReq || mesh !== m || T !== myT) return;
        if (kind === 'curv' && res.curvLim != null) {
          const prev = myT.curv[curvScale];
          myT.curv = { [curvScale]: { C: res.curvC || (prev && prev.C) || null, lim: res.curvLim } };
        }
        const old = texture; set_texture(makeDataTexture(res.rgba, res.nx, res.ny, wantKey)); setMap(texture); old.dispose();
      } catch (err) {
        if (req !== colourReq || mesh !== m || T !== myT) return;
        const old = texture; set_texture(makeTexture(kind)); setMap(texture); old.dispose();
      }
    } else {
      const old = texture; set_texture(makeTexture(kind)); setMap(texture); old.dispose();
    }
  } else setMap(texture);
  renderLegend(kind);
  if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh();
}

function renderInfo() {
  kick(); set_readoutStale(true);
  $('mpHost').disabled = !T;
  if (!T) return;
  const w = T.x1 - T.x0, h = T.y1 - T.y0;
  const rows = [
    ['Tiles', T.tiles.length === 1 ? T.tiles[0] : `${T.tiles.length} tiles`],
    ['CRS (EPSG)', T.epsg],
    ['Area', `${(w / 1000).toFixed(2)} × ${(h / 1000).toFixed(2)} km`],
    ['Source res', `${T.srcRes.toFixed(2)} m${T.srcRes > T.native ? ' (overview)' : ''}`],
    ['Grid / mesh', `${T.cell.toFixed(2)} m / ${T.meshStep ? T.meshStep.toFixed(2) : '–'} m`],
    ['Elevation', `${T.zmin.toFixed(1)} – ${T.zmax.toFixed(1)} m`],
    ['Relief', `${(T.zmax - T.zmin).toFixed(1)} m`],
    ['Imagery', T.imgZ ? `Esri z${T.imgZ} (~${(156543.03 * Math.cos(ll(T.cx, T.cy)[0] * Math.PI / 180) / 2 ** T.imgZ).toFixed(2)} m/px)` : '–'],
    ['Load time', T.loadMs ? `${(T.loadMs / 1000).toFixed(1)} s` : '–'],
    ['Tile cache', (() => { const c = TILECACHE.stats; return TILECACHE.budget ? `${c.n} tiles · ${c.mb.toFixed(0)} / ${(TILECACHE.budget / 2 ** 20).toFixed(0)} MB${T_cacheLast && T_cacheLast.n ? ` · last load ${T_cacheLast.hits}/${T_cacheLast.n} cached` : ''}` : 'off'; })()],
    ['Streaming', (() => { if (!STREAM || !STREAM.enabled) return 'off (fixed area)'; if (STREAM.locked) return `paused (${STREAM.lockReason})`; const s = STREAM.stats; return `${s.ready}/${s.total} chunks · ${s.size} m${s.lo ? ` (${s.hi} hi / ${s.lo} lod)` : ''}`; })()],
    ['Drainage', T.DR ? `${T.DR.ponds} pond${T.DR.ponds === 1 ? '' : 's'} · ${(T.DR.ms / 1000).toFixed(1)} s` : '–'],
  ];
  $('infoT').innerHTML = rows.map(r => `<tr><td class="k">${r[0]}</td><td>${esc(r[1])}</td></tr>`).join('');
}

function frameOn(E, N, R, focus) {
  const z = heightAt(E, N);
  const y = (isFinite(z) ? z - T.z0 : (T.zmax - T.z0) / 2) * vex;
  const tgt = new THREE.Vector3(E - T.cx, y, -(N - T.cy));
  const r = Math.max(R, 100);
  orbit.target.copy(tgt);
  camera.position.set(tgt.x - r * 0.55, y + r * (focus ? 0.75 : 0.9), tgt.z + r * 0.95);
  const span = Math.max(T.x1 - T.x0, T.y1 - T.y0);
  camera.near = 0.5; camera.far = span * 10; camera.updateProjectionMatrix();
  orbit.maxDistance = span * 3;
  orbit.update();
}

export { CHG, SNOWU, SNOWMAT, applyColour, renderInfo, frameOn };
