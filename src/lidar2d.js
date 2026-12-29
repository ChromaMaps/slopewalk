import { createLidar2DTools } from './lidar2d-tools.js?v=5';
// ======================================================================
//  2D LiDAR Map Suite (src/lidar2d.js)
//  Exports createLidar2D(ctx) -> { LMAP, PROF2D, BOX2D, MEAS2D }
//    - LMAP:   2D LiDAR canvas overlay on Leaflet (hillshade, slope, change, blend, hover readout, GIS scale bar)
//    - PROF2D: Works-anywhere 2D cross-section profile (Elevation + Before/After Δz strip)
//    - BOX2D:  Drag-to-draw custom rectangular area loader on 2D LiDAR
//    - MEAS2D: 2D multi-point distance, bearing, elevation & slope-grade ruler
// ======================================================================
export function createLidar2D(ctx) {
  const {
    $, map, L, PHONE, utm, ll, tilesIn, makeTexture, tick, esc, toggleBig,
    flyToLL, covLayer, drawMini, heightAt, cellVal, loadArea, applyColour,
    toast, PIN, PHOTOS, CHG, CHG2D, HI2D, MAP2D, PUB_LIDAR, getT, getINDEX, getLoading,
    getBackground = () => 'hrdem', syncBackground = () => {}, onTileData = null,
  } = ctx;

  let PROF2D, BOX2D, MEAS2D, ZBOX;

  // ---- LMAP: LiDAR layer on Leaflet (exact view sync with satellite + full-map Hillshade/Slope/Elevation/Change + 2D Contours) ----
  const LMAP = (() => {
    let on = false, loaded = null, building = false, dirty = false, gatherGen = 0, pane = null, cv = null, gctx = null, cvA = null, gctxA = null, ctCv = null, ctCtx = null, phL = null, phFor = null, zooming = false, dragging = false, idxFor = null, shrinkT = 0;
    let swipeFrac = null, swipeA = null, swipeB = null, swipeDual = false;
    let cvRectL = 0, cvRectW = 0, cvRectDirty = true;
    let paintOrigin = null, paintOriginLL = null, paintZoom = null;
    let elevRange = [0, 1000], contourAlpha = 1;
    const contourCache = new Map();
    const CONTOUR_CACHE_MAX = PHONE ? 60 : 220;
    const PAD = PHONE ? 96 : 192;
    let alpha = 1;
    try { const a0 = parseFloat(localStorage.getItem('sw.lidAlpha')); if (isFinite(a0)) alpha = Math.max(0.15, Math.min(1, a0)); } catch (e) {}
    const srcs = new Map(), SRCS_MAX = PHONE ? 120 : 600;
    const mercOf = ([lat, lon]) => {
      const s = Math.sin(Math.max(-85.0511287798, Math.min(85.0511287798, lat)) * Math.PI / 180);
      return [lon / 360 + 0.5, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
    };
    const cornersOf = (x0, y0, x1, y1) => {
      const nw = ll(x0, y1), ne = ll(x1, y1), sw = ll(x0, y0), se = ll(x1, y0);
      const m0 = mercOf(nw), m1 = mercOf(ne), m2 = mercOf(sw), m3 = mercOf(se);
      return { nw, ne, sw, se, m: new Float64Array([m0[0], m0[1], m1[0], m1[1], m2[0], m2[1], m3[0], m3[1]]) };
    };
    function freeLoaded() {
      if (loaded && loaded.cv) { loaded.cv.width = 0; loaded.cv.height = 0; }
      loaded = null;
    }
    let dataRev = 0, tileDataT = 0;
    function putSrc(t, rec) {
      if (srcs.has(t)) srcs.delete(t);
      const entry = { r: rec, ...cornersOf(t.x0, t.y0, t.x1, t.y1) };
      srcs.set(t, entry);
      while (srcs.size > SRCS_MAX) {
        const oldestKey = srcs.keys().next().value;
        srcs.delete(oldestKey);
      }
      dataRev++;
      if (onTileData && !tileDataT) tileDataT = setTimeout(() => { tileDataT = 0; onTileData(); }, 120);
      return entry;
    }
    // Fast O(1) check whether local LiDAR has actual non-NoData elevation at (E, N).
    // Returns true (valid cell), false (outside tiles OR decoded NoData), or null (covering tile not decoded yet).
    function hasLocalDataAt(E, N) {
      if (!getINDEX()) return false;
      const cand = tilesIn(E, N, E, N);
      if (!cand.length) return false;
      let pending = false;
      for (let i = 0; i < cand.length; i++) {
        const t = cand[i], hit = srcs.get(t);
        if (!hit || !hit.r || !hit.r.d) { pending = true; continue; }
        const { d, sw, sh, ok } = hit.r;
        const c = Math.max(0, Math.min(sw - 1, Math.floor(((E - t.x0) / Math.max(1e-6, t.x1 - t.x0)) * sw)));
        const r = Math.max(0, Math.min(sh - 1, Math.floor(((t.y1 - N) / Math.max(1e-6, t.y1 - t.y0)) * sh)));
        if (ok(d[r * sw + c])) return true;
      }
      return pending ? null : false;
    }
    // Public HRDEM fills whatever the open folder doesn't cover, holes inside its tiles included.
    function wantPublic() {
      return !getINDEX() || getBackground() === 'hrdem';
    }
    // Local tiles with cells without data, such as a corridor cut out of square tiles. Known once a tile is read.
    const holes = new WeakSet();
    let holeT = 0;
    function noteHoles(t, r) {
      if (!r || !r.d || holes.has(t)) return;
      for (let i = 0; i < r.d.length; i++) if (!r.ok(r.d[i])) {
        holes.add(t);
        if (!holeT) holeT = setTimeout(() => { holeT = 0; if (PUB_LIDAR && PUB_LIDAR.on) PUB_LIDAR.recheck(); }, 60);
        return;
      }
    }
    // True when complete local tiles hide this lat/long box, so its public tile need not be downloaded.
    function coveredByLocal({ w, e, n, s }) {
      if (!getINDEX()) return false;
      const c = [[n, w], [n, e], [s, w], [s, e]].map(([lat, lon]) => utm(lat, lon));
      const xs = c.map(p => p[0]), ys = c.map(p => p[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      if (!(x1 - x0 < 60000)) return false;
      let area = 0;
      for (const t of tilesIn(x0, y0, x1, y1)) {
        if (holes.has(t)) return false;
        area += (Math.min(x1, t.x1) - Math.max(x0, t.x0)) * (Math.min(y1, t.y1) - Math.max(y0, t.y0));
      }
      if (area < (x1 - x0) * (y1 - y0) * 0.999) return false;
      for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) {        // overlapping tiles can hide a gap in the sum
        const E = x0 + (x1 - x0) * i / 4, N = y0 + (y1 - y0) * j / 4;
        if (!tilesIn(E - 0.01, N - 0.01, E + 0.01, N + 0.01).length) return false;
      }
      return true;
    }
    if (PUB_LIDAR) PUB_LIDAR.setCoverage(coveredByLocal);
    function syncPublic() {
      if (!PUB_LIDAR) return;
      syncBackground();
      const want = on && wantPublic();
      if (PUB_LIDAR.on !== want) PUB_LIDAR.setOn(want);
    }
    function applySwipeClip() {
      if (!cv) return;
      if (swipeFrac == null) {
        cv.style.clipPath = '';
        if (ctCv) ctCv.style.clipPath = '';
        if (cvA) { cvA.style.display = 'none'; cvA.style.clipPath = ''; cvA.width = 0; cvA.height = 0; }
        swipeDual = false; cvRectDirty = true;
        return;
      }
      if (cvRectDirty || cvRectW <= 0) {
        const r = cv.getBoundingClientRect();
        cvRectL = r.left; cvRectW = r.width;
        cvRectDirty = false;
      }
      const splitPx = Math.round(swipeFrac * innerWidth);
      const localX = Math.max(0, Math.min(cvRectW, splitPx - cvRectL));
      const rightInset = Math.max(0, cvRectW - localX);
      const clipLeft = `inset(0 ${rightInset}px 0 0)`;
      const clipRight = `inset(0 0 0 ${localX}px)`;
      const dual = swipeA !== 'sat' && swipeB !== 'sat';
      if (dual) {
        if (!cvA && pane) {
          cvA = document.createElement('canvas');
          cvA.className = 'leaflet-zoom-animated';
          cvA.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;will-change:transform,clip-path;';
          pane.insertBefore(cvA, cv);
          gctxA = cvA.getContext('2d');
        }
        if (cvA) {
          if (!swipeDual) { cvA.style.display = ''; cvA.style.opacity = String(alpha); }
          cvA.style.clipPath = clipLeft;
        }
        cv.style.clipPath = clipRight;
        if (ctCv && !swipeDual) ctCv.style.clipPath = '';
      } else {
        if (cvA && swipeDual) { cvA.style.display = 'none'; cvA.style.clipPath = ''; }
        const clip = swipeA === 'sat' ? clipRight : clipLeft;
        cv.style.clipPath = clip;
        if (ctCv) ctCv.style.clipPath = clip;
      }
      swipeDual = dual;
    }
    function setSwipe(frac, a, b) {
      const modeChanged = a !== swipeA || b !== swipeB;
      if (swipeFrac == null && frac != null) cvRectDirty = true;
      swipeFrac = frac; swipeA = a; swipeB = b;
      applySwipeClip();
      if (modeChanged && on) redraw();
    }
    function syncAlpha() {
      if (cv) cv.style.opacity = on && getINDEX() ? String(alpha) : '0';
      if (cvA && swipeDual) cvA.style.opacity = String(alpha);
      if (ctCv) ctCv.style.opacity = on && +($('contours')?.value || 0) > 0 ? String(contourAlpha) : '0';
      if (PUB_LIDAR) PUB_LIDAR.setAlpha(alpha);
      document.body.classList.toggle('lidarBlend', on && alpha < 0.99);
      syncBackground();
    }
    function setContourAlpha(v) {
      contourAlpha = Math.max(0.1, Math.min(1, +v || 1));
      if (ctCv && on && +($('contours')?.value || 0) > 0) ctCv.style.opacity = String(contourAlpha);
    }
    // Cached 2D marching-squares contour extraction in normalized [0..1] tile UV coords.
    // Supports direct Int16Array (q + z0) reads with zero Float32Array unpacking allocation!
    function extractContours2D(d, sw, sh, ok, iv, qArr = null, z0 = 0) {
      const maxDim = PHONE ? 140 : 220;
      const step = Math.max(1, Math.ceil(Math.max(sw, sh) / maxDim));
      const gx = Math.floor((sw - 1) / step) + 1, gy = Math.floor((sh - 1) / step) + 1;
      if (gx < 2 || gy < 2) return { minor: new Float32Array(0), major: new Float32Array(0) };
      const grow = () => ({ a: new Float32Array(2048), n: 0 });
      const put = (b, x0, y0, x1, y1) => {
        if (b.n + 4 > b.a.length) { const na = new Float32Array(b.a.length * 2); na.set(b.a); b.a = na; }
        const a = b.a; let n = b.n; a[n++] = x0; a[n++] = y0; a[n++] = x1; a[n++] = y1; b.n = n;
      };
      const minor = grow(), major = grow(), majorEvery = iv * 5;
      const invW = 1 / Math.max(1, sw - 1), invH = 1 / Math.max(1, sh - 1);
      const useQ = !!(qArr && qArr.length);
      let segs = 0;
      const MAX_SEGS = PHONE ? 6000 : 18000;
      outer: for (let j = 0; j < gy - 1; j++) {
        const r0 = Math.min(sh - 1, j * step), r1 = Math.min(sh - 1, (j + 1) * step);
        const v0 = r0 * invH, v1 = r1 * invH;
        const off0 = r0 * sw, off1 = r1 * sw;
        for (let i = 0; i < gx - 1; i++) {
          const c0 = Math.min(sw - 1, i * step), c1 = Math.min(sw - 1, (i + 1) * step);
          let a, b, c, e;
          if (useQ) {
            const qa = qArr[off0 + c0], qb = qArr[off0 + c1], qc = qArr[off1 + c1], qe = qArr[off1 + c0];
            if (qa === -32768 || qb === -32768 || qc === -32768 || qe === -32768) continue;
            a = z0 + qa * 0.02; b = z0 + qb * 0.02; c = z0 + qc * 0.02; e = z0 + qe * 0.02;
          } else {
            a = d[off0 + c0]; b = d[off0 + c1]; c = d[off1 + c1]; e = d[off1 + c0];
            if (!ok(a) || !ok(b) || !ok(c) || !ok(e)) continue;
          }
          const lo = Math.min(a, b, c, e), hi = Math.max(a, b, c, e);
          const startL = Math.ceil(lo / iv) * iv;
          if (startL > hi) continue;
          if ((hi - startL) / iv > 60) continue;   // skip cliff artifacts/nodata spikes
          const u0 = c0 * invW, u1 = c1 * invW;
          for (let L = startL; L <= hi; L += iv) {
            let p0x, p0y, p1x, p1y, p2x, p2y, p3x, p3y, cnt = 0;
            const add = (x, y) => {
              if (cnt === 0) { p0x = x; p0y = y; }
              else if (cnt === 1) { p1x = x; p1y = y; }
              else if (cnt === 2) { p2x = x; p2y = y; }
              else if (cnt === 3) { p3x = x; p3y = y; }
              cnt++;
            };
            if ((a < L) !== (b < L)) add(u0 + (u1 - u0) * ((L - a) / (b - a)), v0);
            if ((b < L) !== (c < L)) add(u1, v0 + (v1 - v0) * ((L - b) / (c - b)));
            if ((c < L) !== (e < L)) add(u1 + (u0 - u1) * ((L - c) / (e - c)), v1);
            if ((e < L) !== (a < L)) add(u0, v1 + (v0 - v1) * ((L - e) / (a - e)));
            if (cnt < 2) continue;
            const dst = Math.abs(L / majorEvery - Math.round(L / majorEvery)) < 1e-6 ? major : minor;
            put(dst, p0x, p0y, p1x, p1y); segs++;
            if (cnt === 4) { put(dst, p2x, p2y, p3x, p3y); segs++; }
            if (segs >= MAX_SEGS) break outer;
          }
        }
      }
      return { minor: minor.a.subarray(0, minor.n), major: major.a.subarray(0, major.n) };
    }
    function cachedContours(key, d, sw, sh, ok, iv, qArr = null, z0 = 0) {
      const hit = contourCache.get(key);
      if (hit) { contourCache.delete(key); contourCache.set(key, hit); return hit; }
      const segs = extractContours2D(d, sw, sh, ok, iv, qArr, z0);
      contourCache.set(key, segs);
      while (contourCache.size > CONTOUR_CACHE_MAX) contourCache.delete(contourCache.keys().next().value);
      return segs;
    }
    function effectiveContourIv(iv, mpp) {
      // At regional zoom-outs, step up display interval cleanly so contour lines stay crisp rather than solid black
      const minIv = mpp > 300 ? 100 : mpp > 120 ? 50 : mpp > 50 ? 25 : mpp > 18 ? 10 : 0;
      return Math.max(iv, minIv);
    }
    function strokeContours(q, segs, dpr) {
      if (!q || !segs || (!segs.minor.length && !segs.major.length)) return;
      const { a, b, c } = q;
      const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - a.x, vy = c.y - a.y;
      const trace = (arr, color, lw) => {
        if (!arr.length) return;
        ctCtx.beginPath();
        for (let i = 0; i < arr.length; i += 4) {
          const u0 = arr[i], v0 = arr[i + 1], u1 = arr[i + 2], v1 = arr[i + 3];
          ctCtx.moveTo(a.x + ux * u0 + vx * v0, a.y + uy * u0 + vy * v0);
          ctCtx.lineTo(a.x + ux * u1 + vx * v1, a.y + uy * u1 + vy * v1);
        }
        ctCtx.strokeStyle = color;
        ctCtx.lineWidth = lw * dpr;
        ctCtx.stroke();
      };
      trace(segs.minor, 'rgba(42,26,12,0.44)', 0.85);
      trace(segs.major, 'rgba(30,14,6,0.82)', 1.5);
    }
    function computeElevRange(visTiles) {
      let lo = Infinity, hi = -Infinity;
      const T = getT();
      if (T && isFinite(T.zmin) && isFinite(T.zmax)) { lo = T.zmin; hi = T.zmax; }
      for (const t of visTiles || []) {
        const s = srcs.get(t);
        if (s?.r && isFinite(s.r.zmin) && isFinite(s.r.zmax)) {
          if (s.r.zmin < lo) lo = s.r.zmin;
          if (s.r.zmax > hi) hi = s.r.zmax;
        }
      }
      if ((!isFinite(lo) || !isFinite(hi)) && PUB_LIDAR && PUB_LIDAR.on) {
        const pr = PUB_LIDAR.elevRange;
        if (pr && pr[1] > pr[0]) { lo = pr[0]; hi = pr[1]; }
      }
      if (!isFinite(lo) || !isFinite(hi) || hi <= lo) return elevRange;
      const span = hi - lo;
      const snap = span > 500 ? 50 : span > 150 ? 20 : span > 40 ? 10 : 5;
      elevRange = [Math.floor(lo / snap) * snap, Math.ceil(hi / snap) * snap];
      if (elevRange[1] <= elevRange[0]) elevRange[1] = elevRange[0] + snap;
      if (PUB_LIDAR && PUB_LIDAR.setElevRange) PUB_LIDAR.setElevRange(elevRange[0], elevRange[1]);
      return elevRange;
    }
    function setAlpha(v) {
      alpha = Math.max(0.15, Math.min(1, +v || 1));
      try { localStorage.setItem('sw.lidAlpha', String(alpha)); } catch (e) {}
      syncAlpha();
    }

    // Works-anywhere 2D DEM sampler: loaded 3D T (if sharp) -> zoomed HI2D detail (0.5-2 m) -> cached overview DEM
    function sampleAt(E, N) {
      const T = getT();
      if (T && T.cell <= 1.8 && E >= T.x0 && E <= T.x1 && N >= T.y0 && N <= T.y1) {
        const z = heightAt(E, N);
        if (isFinite(z)) {
          const gx = cellVal(T.GX, E, N), gy = cellVal(T.GY, E, N);
          const slope = isFinite(gx) && isFinite(gy) ? Math.atan(Math.hypot(gx, gy)) * 57.29578 : NaN;
          const aspect = isFinite(gx) && isFinite(gy) && slope > 0.5 ? (Math.atan2(-gx, -gy) * 180 / Math.PI + 360) % 360 : NaN;
          return { z, slope, aspect, hiRes: true, cell: T.cell };
        }
      }
      const pubSample = () => {
        if (!PUB_LIDAR || !PUB_LIDAR.on) return null;
        const [lat, lon] = ll(E, N);
        return PUB_LIDAR.sampleLatLng(lat, lon);
      };
      if (!getINDEX()) return pubSample();
      const cand = tilesIn(E - 0.005, N - 0.005, E + 0.005, N + 0.005);   // a point exactly on a tile edge belongs to both tiles
      if (HI2D) {
        for (const t of cand) {
          const hi = HI2D.sampleAt(t, E, N);
          if (hi) return hi;
        }
      }
      if (!cand.length) return pubSample();
      if (!srcs.size) return pubSample();
      for (const t of cand) {
        const hit = srcs.get(t);
        if (!hit || !hit.r || !hit.r.d) continue;
        const { d, sw, sh, cx, cy, ok } = hit.r;
        const u = ((E - t.x0) / Math.max(1e-6, t.x1 - t.x0)) * sw - 0.5;
        const v = ((t.y1 - N) / Math.max(1e-6, t.y1 - t.y0)) * sh - 0.5;
        const c0 = Math.max(0, Math.min(sw - 1, Math.floor(u)));
        const r0 = Math.max(0, Math.min(sh - 1, Math.floor(v)));
        const c1 = Math.min(sw - 1, c0 + 1), r1 = Math.min(sh - 1, r0 + 1);
        const fx = Math.max(0, Math.min(1, u - c0)), fy = Math.max(0, Math.min(1, v - r0));
        const z00 = d[r0 * sw + c0], z10 = d[r0 * sw + c1], z01 = d[r1 * sw + c0], z11 = d[r1 * sw + c1];
        let z = NaN;
        if (ok(z00) && ok(z10) && ok(z01) && ok(z11)) {
          z = (z00 * (1 - fx) + z10 * fx) * (1 - fy) + (z01 * (1 - fx) + z11 * fx) * fy;
        } else {
          const near = d[Math.round(Math.max(0, Math.min(sh - 1, v))) * sw + Math.round(Math.max(0, Math.min(sw - 1, u)))];
          if (ok(near)) z = near;
        }
        if (!isFinite(z)) continue;
        const cr = Math.max(0, Math.min(sh - 1, Math.round(v))), cc = Math.max(0, Math.min(sw - 1, Math.round(u)));
        const val = (cc2, rr2) => {
          const x = d[Math.max(0, Math.min(sh - 1, rr2)) * sw + Math.max(0, Math.min(sw - 1, cc2))];
          return ok(x) ? x : z;
        };
        const dx = (val(cc + 1, cr) - val(cc - 1, cr)) / (2 * cx);
        const dy = (val(cc, cr - 1) - val(cc, cr + 1)) / (2 * cy);
        const slope = Math.atan(Math.hypot(dx, dy)) * 57.29578;
        const aspect = slope > 0.5 ? (Math.atan2(-dx, -dy) * 180 / Math.PI + 360) % 360 : NaN;
        return { z, slope, aspect, hiRes: false };
      }
      return pubSample();
    }
    // Best public elevation already in memory, even where the public layer is hidden.
    function publicAt(E, N) {
      if (!PUB_LIDAR) return null;
      const [lat, lon] = ll(E, N);
      return PUB_LIDAR.sampleLatLng(lat, lon, true);
    }
    // Load the elevation under these [E, N] points: local tiles not in memory yet, then public tiles for what is left.
    async function loadElevation(points) {
      const INDEX = getINDEX();
      let got = false;
      if (INDEX) {
        const need = new Set();
        for (const [E, N] of points) for (const t of tilesIn(E - 0.005, N - 0.005, E + 0.005, N + 0.005)) { const s = srcs.get(t); if (!s || !s.r || !s.r.d) need.add(t); }
        const queue = [...need].slice(0, PHONE ? 24 : 80);
        await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
          for (let t; (t = queue.shift());) {
            try { const r = await MAP2D.ovRaster(t); if (getINDEX() !== INDEX) return; putSrc(t, r); noteHoles(t, r); got = true; } catch (e) { console.warn('profile tile', t.name, e); }
          }
        }));
      }
      const left = points.filter(([E, N]) => { const s = sampleAt(E, N); return !s || s.public; });
      if (left.length && PUB_LIDAR) got = await PUB_LIDAR.loadAt(left.map(([E, N]) => ll(E, N))) || got;
      return got;
    }

    // Dynamic GIS metric scale bar + North arrow (bottom-left on full-screen 2D map)
    const scaleEl = document.createElement('div');
    scaleEl.id = 'lidScale';
    scaleEl.innerHTML = '<span class="scN"><i></i>N</span><span class="scBar" id="lidScBar"></span><span id="lidScLbl">100 m</span>';
    document.body.appendChild(scaleEl);
    const NICE_M = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
    function updateScale() {
      if (!document.body.classList.contains('bigmap')) return;
      const sz = map.getSize();
      if (!sz || sz.x < 60 || sz.y < 60) return;
      const y = sz.y * 0.5, p1 = map.containerPointToLatLng([sz.x * 0.5, y]), p2 = map.containerPointToLatLng([sz.x * 0.5 + 100, y]);
      const mPer100 = map.distance(p1, p2);
      if (!isFinite(mPer100) || mPer100 <= 0) return;
      const mpp = mPer100 / 100;
      let best = NICE_M[NICE_M.length - 1];
      for (const m of NICE_M) { if (m / mpp >= 56 && m / mpp <= 145) { best = m; break; } if (m / mpp > 145) { best = m; break; } }
      const px = Math.max(24, Math.min(160, Math.round(best / mpp)));
      const bEl = $('lidScBar'), lEl = $('lidScLbl');
      if (bEl) bEl.style.width = px + 'px';
      if (lEl) lEl.textContent = best >= 1000 ? `${best / 1000} km` : `${best} m`;
    }
    map.on('zoomend moveend resize', updateScale);

    // Live 2D map hover readout (works in both Satellite and 2D LiDAR modes; shows Elev/Slope over loaded or cached LiDAR)
    const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    let lastHover = 0, lastEv = null;
    function showReadout(latlng) {
      const [E, N] = utm(latlng.lat, latlng.lng);
      const s = sampleAt(E, N);
      const rt = $('readTitle'), rs = $('rSlope'), rr = $('rRest'), rm = $('rMore');
      if (!rt || !rs || !rr || !rm) return;
      const llTxt = `${latlng.lat.toFixed(5)}°, ${latlng.lng.toFixed(5)}°`;
      const utmTxt = `E ${E.toFixed(1)} · N ${N.toFixed(1)}`;
      const isLL = window.__swCoordFmt === 'll';
      const mainCoord = isLL ? llTxt : utmTxt, altCoord = isLL ? utmTxt : llTxt;
      if (!s) {
        rt.textContent = on ? '2D LiDAR' : 'Satellite';
        rs.textContent = '–';
        rr.innerHTML = mainCoord;
        rm.innerHTML = altCoord;
        return;
      }
      const exactZ = s.hiRes || (s.cell && s.cell <= 2.2);
      rt.textContent = on ? (exactZ ? '2D LiDAR' : '2D LiDAR (~)') : 'Satellite';
      rs.textContent = isFinite(s.slope) ? `${s.slope.toFixed(1)}°` : '–';
      const Tcur = getT();
      const isChgMode = $('colour').value === 'chg';
      let dc = NaN, dcSrc = '';
      if (isChgMode) {
        if (s.hiRes && Tcur && Tcur.cell <= 1.8 && CHG && CHG.at) {
          dc = CHG.at(E, N);
          if (isFinite(dc)) dcSrc = 'High-res Change';
        }
        if (!isFinite(dc) && CHG2D && CHG2D.sampleAtXY) {
          const hit = CHG2D.sampleAtXY(E, N);
          if (hit) { dc = hit.shown; dcSrc = `2D Change (~${hit.cell.toFixed(1)} m)`; }
        }
      }
      const chgTxt = isFinite(dc)
        ? (Math.abs(dc) > 0.005
            ? ` · Δ <b style="color:${dc < 0 ? '#8fb4ff' : '#ff8a7a'}">${dc >= 0 ? '+' : '−'}${Math.abs(dc).toFixed(2)} m</b>`
            : ` · <span style="opacity:.65">Δ 0.00 m</span>`)
        : '';
      rr.innerHTML = `Elev ${exactZ ? '' : '~'}${s.z.toFixed(exactZ ? 2 : 1)} m${chgTxt}<br>${mainCoord}`;
      const asp = isFinite(s.aspect) ? `Faces ${DIRS[Math.round(s.aspect / 45) % 8]} (${s.aspect.toFixed(0)}°)` : '';
      const demSrc = s.hiRes ? 'High-res DEM' : s.cell ? `2D LiDAR (${s.cell.toFixed(1)} m)` : 'Overview DEM';
      rm.innerHTML = [altCoord, asp, dcSrc || demSrc].filter(Boolean).join('<br>');
    }
    addEventListener('sw-coordfmt', () => { if (lastEv && document.body.classList.contains('bigmap')) showReadout(lastEv); });
    map.on('mousemove', e => {
      if (!document.body.classList.contains('bigmap') || dragging || zooming) return;
      const now = performance.now();
      if (now - lastHover < 65) return;
      lastHover = now;
      lastEv = e.latlng;
      showReadout(e.latlng);
    });
    function mount() {
      if (pane) return;
      pane = map.createPane('lidarPane'); pane.style.zIndex = 251; pane.style.pointerEvents = 'none';
      cv = document.createElement('canvas'); cv.id = 'lmapCv'; cv.className = 'leaflet-zoom-animated'; cv.style.cssText = 'position:absolute;opacity:0;transition:opacity .25s;will-change:transform,clip-path'; pane.appendChild(cv); gctx = cv.getContext('2d');
      ctCv = document.createElement('canvas'); ctCv.id = 'lmapCt'; ctCv.className = 'leaflet-zoom-animated'; ctCv.style.cssText = 'position:absolute;opacity:0;transition:opacity .2s;pointer-events:none'; pane.appendChild(ctCv); ctCtx = ctCv.getContext('2d');
      if (PUB_LIDAR && PUB_LIDAR.onTilesChanged) PUB_LIDAR.onTilesChanged(() => {
        if (!on) return;
        if (+($('contours')?.value || 0) > 0) redraw();
      });
      map.on('zoomanim', e => {
        if (!on) return;
        zooming = true;
        const sc = map.getZoomScale(e.zoom, paintZoom != null ? paintZoom : map.getZoom());
        const off = map._latLngToNewLayerPoint(paintOriginLL || map.containerPointToLatLng([-PAD, -PAD]), e.zoom, e.center);
        L.DomUtil.setTransform(cv, off, sc);
        if (cvA) L.DomUtil.setTransform(cvA, off, sc);
        L.DomUtil.setTransform(ctCv, off, sc);
      });
      map.on('dragstart', () => {
        dragging = true;
        if (!on) return;
        gatherGen++;
        clearTimeout(gatherT); gatherT = 0;
      });
      map.on('dragend', () => { dragging = false; });
      map.on('zoomend', () => { zooming = false; cvRectDirty = true; redraw(); if (on) covVis(); });
      // Zero-redraw smooth panning: Leaflet GPU-translates lidarPane during drag; only re-composite if panned near overscan edge
      map.on('movestart', () => {
        if (!on || !map._wheelGliding) return;
        gatherGen++;
        clearTimeout(gatherT); gatherT = 0;
      });
      map.on('move', () => {
        if (!on || zooming) return;
        cvRectDirty = true;
        if (map._wheelGliding && paintOriginLL && map.getZoom() !== paintZoom) {
          // Wheel glide: scale the finished picture, and repaint only when it gets too small or too coarse
          const sc = map.getZoomScale(map.getZoom(), paintZoom);
          const pos = map.latLngToLayerPoint(paintOriginLL);
          L.DomUtil.setTransform(cv, pos, sc);
          if (cvA) L.DomUtil.setTransform(cvA, pos, sc);
          L.DomUtil.setTransform(ctCv, pos, sc);
          if (swipeFrac != null) applySwipeClip();
          if (sc < 0.52 || sc > 2.5) redraw();
          return;
        }
        if (swipeFrac != null) applySwipeClip();
        if (!paintOrigin || map.getZoom() !== paintZoom) { redraw(); return; }
        const cur = map.containerPointToLayerPoint([0, 0]);
        if (Math.abs((cur.x - PAD) - paintOrigin.x) > PAD - 24 || Math.abs((cur.y - PAD) - paintOrigin.y) > PAD - 24) redraw();
      });
      map.on('resize viewreset', () => { cvRectDirty = true; if (!zooming) redraw(); });
      map.on('moveend', () => {
        if (!on) return;
        syncPublic();
        const cur = map.containerPointToLayerPoint([0, 0]);      // a short pan stays inside the picture: nothing to paint
        if (!paintOrigin || map.getZoom() !== paintZoom || Math.abs(cur.x - PAD - paintOrigin.x) > PAD - 1 || Math.abs(cur.y - PAD - paintOrigin.y) > PAD - 1) redraw();
        gatherGen++;
        scheduleGather(160);
      });
    }
    let gatherT = 0;
    function scheduleGather(delay) {
      clearTimeout(gatherT);
      if (delay <= 0) { gatherT = 0; if (building) dirty = true; else gather(); return; }
      gatherT = setTimeout(() => { gatherT = 0; if (!on) return; if (building) dirty = true; else gather(); }, delay);
    }
    function currentMpp() {
      const lat = map.getCenter().lat;
      return 156543.03392 * Math.cos(lat * Math.PI / 180) / (2 ** map.getZoom());
    }
    // Non-blocking tile-by-tile 2D Change progress badge (auto-hides when idle)
    const chgProgEl = document.createElement('div');
    chgProgEl.id = 'chgProg';
    chgProgEl.className = 'hidden';
    document.body.appendChild(chgProgEl);
    const setChgProg = (txt, isHi = false) => {
      if (!txt) { chgProgEl.classList.add('hidden'); chgProgEl.classList.remove('hi'); chgProgEl.textContent = ''; }
      else { chgProgEl.textContent = txt; chgProgEl.classList.toggle('hi', isHi); chgProgEl.classList.remove('hidden'); }
    };

    async function gather() {
      const INDEX = getINDEX(), T = getT();
      if (!INDEX) return;
      // A cancelled run may still be finishing. Ask it to start again when it ends.
      if (building) { dirty = true; return; }
      building = true;
      const myGen = ++gatherGen;
      if (idxFor !== INDEX) { srcs.clear(); contourCache.clear(); if (CHG2D) CHG2D.clear(); if (HI2D) HI2D.clear(); idxFor = INDEX; }
      try {
        const curSun = MAP2D.sunKey ? MAP2D.sunKey() : '';
        const kind = $('colour').value === 'img' ? 'hill' : $('colour').value;
        freeLoaded();
        const wantSlope = (kind === 'slope' || (swipeFrac != null && (swipeA === 'slope' || swipeB === 'slope'))) && typeof MAP2D.ovPreShadeSlope === 'function';
        const wantElev = (kind === 'elev' || (swipeFrac != null && (swipeA === 'elev' || swipeB === 'elev'))) && typeof MAP2D.ovPreShadeElev === 'function';
        const hiMode = wantSlope ? 'slope' : wantElev ? 'elev' : 'hill';
        const wantChg = (kind === 'chg' || (swipeFrac != null && (swipeA === 'older' || swipeB === 'older' || swipeA === 'chg' || swipeB === 'chg'))) && CHG && CHG.files && CHG.files.length > 0 && !!CHG2D;
        const chgOldOnly = kind !== 'chg' && swipeFrac != null && swipeA !== 'chg' && swipeB !== 'chg';
        if (!wantChg) setChgProg('');
        draw();
        const c = map.getCenter(), [E, N] = utm(c.lat, c.lng), vb = map.getBounds(), cs = [vb.getNorthWest(), vb.getNorthEast(), vb.getSouthWest(), vb.getSouthEast()].map(q => utm(q.lat, q.lng));
        const xs = cs.map(q => q[0]), ys = cs.map(q => q[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const visAll = tilesIn(x0, y0, x1, y1).sort((a, b) => Math.hypot((a.x0 + a.x1) / 2 - E, (a.y0 + a.y1) / 2 - N) - Math.hypot((b.x0 + b.x1) / 2 - E, (b.y0 + b.y1) / 2 - N));
        let zRng = wantElev ? computeElevRange(visAll) : null;
        let elevKey = zRng ? `${curSun}|${zRng[0]}|${zRng[1]}` : '';
        let elevDirty = false;
        // Load every tile in view, nearest first, up to what the tile cache can hold.
        const list = visAll.slice(0, SRCS_MAX).filter(t => {
          const s = srcs.get(t);
          if (!s || !s.r.cv.width) return true;   // never loaded, or freed by the overview cache
          // Mark it as recently used in both caches, so loading the rest cannot push it out.
          srcs.delete(t); srcs.set(t, s);
          if (MAP2D.ovTouch) MAP2D.ovTouch(t);
          else MAP2D.ovRaster(t).catch(() => {});
          if (wantSlope) return !(s.r && s.r.slopeCv && s.r.slopeCv.width > 0 && s.r.slopeSunKey === curSun);
          if (wantElev) return !(s.r && s.r.elevCv && s.r.elevCv.width > 0 && s.r.elevKey === elevKey);
          return !!(curSun && s.r && s.r.sunKey !== curSun);
        });
        // 6-way concurrent tile overview + off-thread Sun/Slope/Elev re-shading with viewport-aware cancellation
        let next = 0, lastPaint = 0;
        const conc = Math.min(PHONE ? 4 : 6, list.length);
        await Promise.all(Array.from({ length: conc }, async () => {
          while (on && myGen === gatherGen && next < list.length && getINDEX() === INDEX) {
            const tile = list[next++];
            try {
              let s = srcs.get(tile);
              if (!s || !s.r.cv.width) {
                const r = await MAP2D.ovRaster(tile);
                if (getINDEX() !== INDEX) continue;
                s = putSrc(tile, r); noteHoles(tile, r);
                if (wantElev && zRng && isFinite(r.zmin) && isFinite(r.zmax) && (r.zmin < zRng[0] || r.zmax > zRng[1])) elevDirty = true;
              }
              if (wantSlope && !(s.r.slopeCv && s.r.slopeCv.width > 0 && s.r.slopeSunKey === curSun)) {
                await MAP2D.ovPreShadeSlope(s.r);
              } else if (wantElev) {
                if (elevDirty) {
                  elevDirty = false;
                  zRng = computeElevRange(visAll);
                  elevKey = `${curSun}|${zRng[0]}|${zRng[1]}`;
                }
                if (!(s.r.elevCv && s.r.elevCv.width > 0 && s.r.elevKey === elevKey)) {
                  await MAP2D.ovPreShadeElev(s.r, zRng[0], zRng[1]);
                }
              } else if (!wantSlope && curSun && s.r.sunKey !== curSun && MAP2D.ovReshadeHill) {
                await MAP2D.ovReshadeHill(s.r);
              }
              if (on && myGen === gatherGen && !dragging && !map._wheelGliding) {
                const now = performance.now();
                const paintGap = srcs.size > 150 ? 110 : 55;
                if (now - lastPaint > paintGap) { lastPaint = now; redraw(); }
              }
            } catch (e) { console.warn('lidar map tile', tile.name, e); }
          }
        }));
        // If newly decoded tiles expanded the visible elevation range, re-shade older tiles so colours match seamlessly
        if (wantElev && on && myGen === gatherGen && getINDEX() === INDEX) {
          const finalRng = computeElevRange(visAll);
          const finalKey = `${curSun}|${finalRng[0]}|${finalRng[1]}`;
          if (finalKey !== elevKey) {
            zRng = finalRng; elevKey = finalKey;
            await Promise.all(visAll.slice(0, SRCS_MAX).map(t => {
              const s = srcs.get(t);
              if (!s?.r || s.r.elevKey === finalKey) return null;
              return MAP2D.ovPreShadeElev(s.r, finalRng[0], finalRng[1]).catch(() => {});
            }));
            if (PUB_LIDAR && PUB_LIDAR.on) PUB_LIDAR.refresh();
          }
        }
        if (on && myGen === gatherGen) draw();

        // Tile-by-tile 2D Change Detection streaming (Cambio-style): each visible tile aligns & renders independently
        if (wantChg && on && myGen === gatherGen && getINDEX() === INDEX) {
          CHG2D.syncSig();
          if (!CHG.hdr.length) {
            setChgProg('Indexing comparison folder…');
            await CHG.ensureIndexed();
          }
          if (on && myGen === gatherGen && getINDEX() === INDEX && ($('colour').value === 'chg' || swipeFrac != null)) {
            const cap = PHONE ? 16 : 42;
            const cList = visAll.slice(0, cap).filter(t => CHG2D.needsWork(t, { oldOnly: chgOldOnly }));
            if (cList.length) {
              let cNext = 0, cDone = 0;
              const cTotal = cList.length, cConc = Math.min(chgOldOnly ? (PHONE ? 3 : 4) : 2, cTotal), lbl = chgOldOnly ? 'Swipe tiles' : 'Change tiles';
              setChgProg(`${lbl} 0 / ${cTotal}…`);
              await Promise.all(Array.from({ length: cConc }, async () => {
                while (on && myGen === gatherGen && cNext < cTotal && getINDEX() === INDEX && ($('colour').value === 'chg' || swipeFrac != null)) {
                  const tile = cList[cNext++];
                  try {
                    await CHG2D.ensureTile(tile, { oldOnly: chgOldOnly });
                  } catch (e) { console.warn('chg2d tile', tile.name, e); }
                  cDone++;
                  if (on && myGen === gatherGen && ($('colour').value === 'chg' || swipeFrac != null)) {
                    setChgProg(cDone < cTotal ? `${lbl} ${cDone} / ${cTotal}…` : '');
                    redraw();
                  }
                }
              }));
              if (myGen === gatherGen) setChgProg('');
            } else {
              setChgProg('');
            }
          }
        }
        if (HI2D && on && myGen === gatherGen && getINDEX() === INDEX) {
          // Progressive zoom-detail 2D LiDAR (Hillshade, Slope, Elevation, and sharp Hillshade base under Change Detection)
          const tier = HI2D.tierForMpp(currentMpp());
          const hiBaseMode = wantChg ? 'hill' : hiMode;
          if (tier > 0) {
            HI2D.syncIndex();
            const hList = visAll.slice(0, HI2D.capForTier(tier)).filter(t => HI2D.needsWork(t, tier, hiBaseMode, wantChg ? null : zRng));
            if (hList.length) {
              let hNext = 0, hDone = 0;
              const hTotal = hList.length, hConc = Math.min(PHONE ? 2 : 4, hTotal);
              const tLbl = HI2D.labelForTier(tier);
              setChgProg(`${tLbl} 0 / ${hTotal}…`, true);
              await Promise.all(Array.from({ length: hConc }, async () => {
                while (on && myGen === gatherGen && hNext < hTotal && getINDEX() === INDEX) {
                  const tile = hList[hNext++];
                  try {
                    await HI2D.ensureTile(tile, tier, hiBaseMode, wantChg ? null : zRng);
                  } catch (e) { console.warn('hi2d tile', tile.name, e); }
                  hDone++;
                  if (on && myGen === gatherGen) {
                    setChgProg(hDone < hTotal ? `${tLbl} ${hDone} / ${hTotal}…` : '', true);
                    redraw();
                  }
                }
              }));
              if (myGen === gatherGen) setChgProg('');
            }
          }
        }
      } finally { if (myGen === gatherGen) setChgProg(''); building = false; if (dirty && on) { dirty = false; gather(); } }
    }
    function draw() {
      if (!on || !cv) return; const sz = map.getSize();
      const rawDpr = Math.min(2, devicePixelRatio || 1);
      const mppNow = currentMpp();
      const dpr = (srcs.size > 150 && mppNow > 15) ? 1 : rawDpr;
      const cwCss = sz.x + PAD * 2, chCss = sz.y + PAD * 2;
      const topLeftLayer = map.containerPointToLayerPoint([0, 0]);
      paintOrigin = topLeftLayer.subtract([PAD, PAD]);
      paintOriginLL = map.layerPointToLatLng(paintOrigin);
      paintZoom = map.getZoom();
      const pxOrigin = map.getPixelOrigin();
      const mercScale = 256 * Math.pow(2, paintZoom);
      const orgX = pxOrigin.x + topLeftLayer.x - PAD;
      const orgY = pxOrigin.y + topLeftLayer.y - PAD;
      L.DomUtil.setPosition(cv, paintOrigin);
      if (ctCv) L.DomUtil.setPosition(ctCv, paintOrigin);
      const bw = Math.round(cwCss * dpr), bh = Math.round(chCss * dpr);
      if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; cv.style.width = cwCss + 'px'; cv.style.height = chCss + 'px'; }
      gctx.setTransform(1, 0, 0, 1, 0, 0); gctx.clearRect(0, 0, cv.width, cv.height); gctx.imageSmoothingEnabled = true;
      const dualSwipe = swipeFrac != null && swipeA !== 'sat' && swipeB !== 'sat';
      if (dualSwipe && cvA && gctxA) {
        L.DomUtil.setPosition(cvA, paintOrigin);
        if (cvA.width !== bw || cvA.height !== bh) { cvA.width = bw; cvA.height = bh; cvA.style.width = cwCss + 'px'; cvA.style.height = chCss + 'px'; }
        gctxA.setTransform(1, 0, 0, 1, 0, 0); gctxA.clearRect(0, 0, cvA.width, cvA.height); gctxA.imageSmoothingEnabled = true;
      }
      const blitTo = (ctx2, q, src) => {
        if (!q || !src || !src.width || !src.height) return;
        const { a, b, c } = q;
        ctx2.setTransform((b.x - a.x) / src.width, (b.y - a.y) / src.width, (c.x - a.x) / src.height, (c.y - a.y) / src.height, a.x, a.y);
        ctx2.drawImage(src, 0, 0);
      };
      const pickCanvasFor = (tile, s, modeK) => {
        if (modeK === 'older' && CHG2D) return (CHG.sign > 0 ? CHG2D.getOldCanvas?.(tile) : null) || (HI2D ? HI2D.getCanvas(tile, 'hill', null) : null) || s.r.cv;
        if (modeK === 'newer' && CHG2D) return (CHG.sign < 0 ? CHG2D.getOldCanvas?.(tile) : null) || (HI2D ? HI2D.getCanvas(tile, 'hill', null) : null) || s.r.cv;
        const hm = modeK === 'slope' ? 'slope' : modeK === 'elev' ? 'elev' : 'hill';
        const hi = HI2D ? HI2D.getCanvas(tile, hm, modeK === 'elev' ? elevRange : null) : null;
        if (hi) return hi;
        if (modeK === 'slope') return (s.r.slopeCv && s.r.slopeCv.width > 0) ? s.r.slopeCv : (asyncShade ? s.r.cv : MAP2D.ovSlope(s.r));
        if (modeK === 'elev') return (s.r.elevCv && s.r.elevCv.width > 0) ? s.r.elevCv : (asyncShade ? s.r.cv : MAP2D.ovElev(s.r, elevRange[0], elevRange[1]));
        return s.r.cv;
      };
      const col = $('colour').value;
      const wantSlope = col === 'slope' && typeof MAP2D.ovSlope === 'function';
      const wantElev = col === 'elev' && typeof MAP2D.ovElev === 'function';
      const hiMode = wantSlope ? 'slope' : wantElev ? 'elev' : 'hill';
      const wantChg = col === 'chg' && CHG && CHG.files && CHG.files.length > 0 && !!CHG2D;
      const rawIv = +($('contours')?.value || 0);
      const drawCt = rawIv > 0 && !!ctCv;
      const effIv = drawCt ? effectiveContourIv(rawIv, mppNow) : 0;
      if (ctCv) {
        if (drawCt) {
          if (ctCv.width !== bw || ctCv.height !== bh) { ctCv.width = bw; ctCv.height = bh; ctCv.style.width = cwCss + 'px'; ctCv.style.height = chCss + 'px'; }
          ctCtx.setTransform(1, 0, 0, 1, 0, 0); ctCtx.clearRect(0, 0, ctCv.width, ctCv.height);
          ctCv.style.opacity = String(contourAlpha);
        } else {
          ctCv.style.opacity = '0';
          if (ctCv.width) ctCtx.clearRect(0, 0, ctCv.width, ctCv.height);
        }
      }
      const visLocalQuads = [];
      const W = cwCss * dpr, H = chCss * dpr;
      const asyncShade = MAP2D.hasWorker && MAP2D.hasWorker();
      const singleSwipeKind = (swipeFrac != null && !dualSwipe) ? (swipeA === 'sat' ? swipeB : swipeA) : null;
      for (const [tile, s] of srcs.entries()) {
        // Skip tiles outside the canvas first using zero-alloc Web Mercator math.
        const q = screenQuadFast(s, mercScale, orgX, orgY, W, H, dpr, cwCss, chCss);
        if (!q) continue;
        if (dualSwipe && gctxA) {
          blitTo(gctxA, q, pickCanvasFor(tile, s, swipeA));
          if (swipeA === 'chg' && CHG2D) { const cCv = CHG2D.getCanvas(tile), cOp = CHG.opacity ?? 0.9; if (cCv && cOp > 0.001) { gctxA.globalAlpha = cOp; blitTo(gctxA, q, cCv); gctxA.globalAlpha = 1; } }
          blitTo(gctx, q, pickCanvasFor(tile, s, swipeB));
          if (swipeB === 'chg' && CHG2D) { const cCv = CHG2D.getCanvas(tile), cOp = CHG.opacity ?? 0.9; if (cCv && cOp > 0.001) { gctx.globalAlpha = cOp; blitTo(gctx, q, cCv); gctx.globalAlpha = 1; } }
        } else if (singleSwipeKind) {
          blit(q, pickCanvasFor(tile, s, singleSwipeKind));
          if (singleSwipeKind === 'chg' && CHG2D) {
            const cCv = CHG2D.getCanvas(tile), cOp = CHG.opacity ?? 0.9;
            if (cCv && cOp > 0.001) { gctx.globalAlpha = cOp; blit(q, cCv); gctx.globalAlpha = 1; }
          }
        } else {
          const hiCv = HI2D ? HI2D.getCanvas(tile, wantChg ? 'hill' : hiMode, wantElev ? elevRange : null) : null;
          let tileCv = hiCv;
          if (!tileCv) {
            // Never stall the main thread running sync ovSlope/ovElev across 200+ tiles when workers are available:
            // display the latest cached canvas while gather() shades visible tiles off-thread in parallel.
            if (wantSlope) tileCv = (s.r.slopeCv && s.r.slopeCv.width > 0) ? s.r.slopeCv : (asyncShade ? s.r.cv : MAP2D.ovSlope(s.r));
            else if (wantElev) tileCv = (s.r.elevCv && s.r.elevCv.width > 0) ? s.r.elevCv : (asyncShade ? s.r.cv : MAP2D.ovElev(s.r, elevRange[0], elevRange[1]));
            else tileCv = s.r.cv;
          }
          blit(q, tileCv);
          if (wantChg) {
            const cCv = CHG2D.getCanvas(tile);
            const cOp = CHG.opacity ?? 0.9;
            if (cCv && cOp > 0.001) {
              gctx.globalAlpha = cOp;
              blit(q, cCv);
              gctx.globalAlpha = 1;
            }
          }
        }
        if (drawCt) visLocalQuads.push([tile, s, { a: { x: q.a.x, y: q.a.y }, b: { x: q.b.x, y: q.b.y }, c: { x: q.c.x, y: q.c.y } }]);
      }
      gctx.setTransform(1, 0, 0, 1, 0, 0);
      if (gctxA) gctxA.setTransform(1, 0, 0, 1, 0, 0);
      if (swipeFrac != null) { cvRectDirty = true; applySwipeClip(); }

      // Draw crisp 2D contour lines over Public HRDEM / Mapterhorn AND Local LiDAR.
      // Per-frame extraction budget (10 ms) prevents 500 ms zoom-out stalls over 200+ tiles; cached tiles always draw immediately.
      if (drawCt) {
        const ctDeadline = performance.now() + 10;
        let ctMore = false;
        const getCt = (key, d, sw, sh, ok, qArr = null, z0 = 0) => {
          const hit = contourCache.get(key);
          if (hit) { contourCache.delete(key); contourCache.set(key, hit); return hit; }
          if (performance.now() >= ctDeadline) { ctMore = true; return null; }
          return cachedContours(key, d, sw, sh, ok, effIv, qArr, z0);
        };
        if (PUB_LIDAR && PUB_LIDAR.on && PUB_LIDAR.getActiveDemTiles) {
          const okPub = v => v === v && v > -500;
          for (const pt of PUB_LIDAR.getActiveDemTiles()) {
            const q = screenQuad(pt, cwCss, chCss, dpr);
            if (!q) continue;
            const segs = getCt(`pub:${pt.key}|${effIv}`, pt.h, pt.sz, pt.sz, okPub);
            if (segs) strokeContours(q, segs, dpr);
          }
        }
        for (const [tile, s, q] of visLocalQuads) {
          const meta = HI2D && HI2D.getContourMeta ? HI2D.getContourMeta(tile) : null;
          if (meta && (meta.q || meta.d)) {
            const nd = meta.nd;
            const okHi = v => v === v && v !== nd && v > -1000;
            const segs = getCt(`hi:${tile.path || tile.name}|t${meta.tier}|${effIv}`, meta.d, meta.sw, meta.sh, okHi, meta.q, meta.z0);
            if (segs) strokeContours(q, segs, dpr);
          } else if (s.r && s.r.d) {
            const segs = getCt(`ov:${tile.path || tile.name}|${effIv}`, s.r.d, s.r.sw, s.r.sh, s.r.ok);
            if (segs) strokeContours(q, segs, dpr);
          }
        }
        const T0 = getT();
        if (T0 && T0.H && !visLocalQuads.length) {
          const tq = screenQuad(cornersOf(T0.x0, T0.y0, T0.x1, T0.y1), cwCss, chCss, dpr);
          if (tq) {
            const okT = v => v === v && v > -1000;
            const segs = getCt(`T:${T0.x0},${T0.y0},${T0.nx}x${T0.ny},${T0.zmin},${T0.zmax}|${effIv}`, T0.H, T0.nx, T0.ny, okT);
            if (segs) strokeContours(tq, segs, dpr);
          }
        }
        if (ctMore) redraw();
      }
    }
    // Canvas positions of a tile's corners, or null when the tile is outside the canvas.
    const _qScratch = { a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, c: { x: 0, y: 0 } };
    function screenQuadFast(s, mercScale, orgX, orgY, W, H, dpr, cwCss, chCss) {
      const m = s.m;
      if (!m) return screenQuad(s, cwCss, chCss, dpr);
      const ax = (m[0] * mercScale - orgX) * dpr, ay = (m[1] * mercScale - orgY) * dpr;
      const bx = (m[2] * mercScale - orgX) * dpr, by = (m[3] * mercScale - orgY) * dpr;
      const cx = (m[4] * mercScale - orgX) * dpr, cy = (m[5] * mercScale - orgY) * dpr;
      const dx = (m[6] * mercScale - orgX) * dpr, dy = (m[7] * mercScale - orgY) * dpr;
      const maxX = Math.max(ax, bx, cx, dx), minX = Math.min(ax, bx, cx, dx);
      if (maxX < 0 || minX > W) return null;
      const maxY = Math.max(ay, by, cy, dy), minY = Math.min(ay, by, cy, dy);
      if (maxY < 0 || minY > H) return null;
      _qScratch.a.x = ax; _qScratch.a.y = ay;
      _qScratch.b.x = bx; _qScratch.b.y = by;
      _qScratch.c.x = cx; _qScratch.c.y = cy;
      return _qScratch;
    }
    function screenQuad(s, cwCss, chCss, dpr) {
      const pt = latlng => { const q = map.latLngToContainerPoint(latlng); return { x: (q.x + PAD) * dpr, y: (q.y + PAD) * dpr }; };
      const a = pt(s.nw), b = pt(s.ne), c = pt(s.sw), d = pt(s.se);
      const W = cwCss * dpr, H = chCss * dpr;
      if (Math.max(a.x, b.x, c.x, d.x) < 0 || Math.min(a.x, b.x, c.x, d.x) > W || Math.max(a.y, b.y, c.y, d.y) < 0 || Math.min(a.y, b.y, c.y, d.y) > H) return null;
      return { a, b, c };
    }
    function blit(q, tileCv) {
      if (!q || !tileCv || !tileCv.width || !tileCv.height) return;
      const { a, b, c } = q;
      const w = tileCv.width, h = tileCv.height;
      // 0.6 px overlap bleed eliminates hairline subpixel seams between adjacent tiles
      const dx1 = b.x - a.x, dy1 = b.y - a.y, l1 = Math.hypot(dx1, dy1) || 1;
      const dx2 = c.x - a.x, dy2 = c.y - a.y, l2 = Math.hypot(dx2, dy2) || 1;
      const sx = (l1 + 0.6) / l1, sy = (l2 + 0.6) / l2;
      gctx.setTransform((dx1 * sx) / w, (dy1 * sx) / w, (dx2 * sy) / h, (dy2 * sy) / h, a.x, a.y); gctx.drawImage(tileCv, 0, 0);
    }
    function photos() {
      const L0 = (PHOTOS && PHOTOS.list) || [];
      if (phFor === L0 && phL && phL._n === PHOTOS.rev) return;
      if (phL) { map.removeLayer(phL); phL = null; }
      phFor = L0; if (!L0.length || !PHOTOS.visible) return;
      phL = L.layerGroup(); phL._n = PHOTOS.rev;
      L0.forEach((r, i) => {
        if (PHOTOS.hidden(r)) return;
        L.circleMarker([r.lat, r.lon], { radius: 4.5, weight: 2, color: '#fff', fillColor: '#ff9f6b', fillOpacity: 1, pane: 'markerPane' })
          .bindTooltip(esc(r.name), { direction: 'top', offset: [0, -6] })
          .on('click', e => { if (ctx.toolTook?.(e)) return L.DomEvent.stop(e); if (r.in) { toggleBig(false); setTimeout(() => PHOTOS.open(i), 120); } else { toggleBig(false); flyToLL(r.lat, r.lon, r.name); } })
          .addTo(phL);
      });
      phL.addTo(map);
    }
    let mt = 0; const redraw = () => { if (!on) return; cancelAnimationFrame(mt); mt = requestAnimationFrame(draw); };
    function covVis() { const want = !on || map.getZoom() < 11; if (want && !map.hasLayer(covLayer)) covLayer.addTo(map); else if (!want && map.hasLayer(covLayer)) map.removeLayer(covLayer); }
    function setOn(v, instant) {
      mount(); clearTimeout(shrinkT);
      on = v; cv.style.transition = instant ? 'none' : 'opacity .25s'; document.body.classList.toggle('lidarMap', v);
      const pub = v && !getINDEX();
      syncBackground();
      if (PUB_LIDAR) { PUB_LIDAR.setLidarActive(v); PUB_LIDAR.setOn(v && wantPublic()); }
      syncAlpha();
      covVis();
      if (map.boxZoom) { if (v) map.boxZoom.disable(); else map.boxZoom.enable(); }
      drawMini();
      if (PIN) { if (v || document.body.classList.contains('bigmap')) PIN.refresh(); else PIN.hide(); }
      if (!v) {
        gatherGen++;
        clearTimeout(gatherT); gatherT = 0;
        setChgProg('');
        cancelAnimationFrame(mt);
        PROF2D.cancel(); BOX2D.cancel();
        if (ZBOX) ZBOX.cancel(); if (MEAS2D) MEAS2D.cancel();
        freeLoaded();
        shrinkT = setTimeout(() => { if (!on) { if (cv) { cv.width = 0; cv.height = 0; } if (ctCv) { ctCv.width = 0; ctCv.height = 0; } } }, 300);
      }
      if (v) {
        updateScale();
        if (!pub) { draw(); gather().catch(e => console.warn('lidar map', e)); setTimeout(redraw, 300); }
        else { draw(); }
        if (PUB_LIDAR && PUB_LIDAR.on) PUB_LIDAR.refresh();
      }
      if (instant) requestAnimationFrame(() => { if (cv) cv.style.transition = 'opacity .25s'; });
    }
    addEventListener('pagehide', e => { if (e.persisted) return; clearTimeout(shrinkT); clearTimeout(gatherT); freeLoaded(); srcs.clear(); contourCache.clear(); if (cv) { cv.width = 0; cv.height = 0; } if (ctCv) { ctCv.width = 0; ctCv.height = 0; } });
    return {
      setOn, setAlpha, setContourAlpha, setSwipe, sampleAt, hasLocalDataAt, publicAt, loadElevation, updateScale, photos,
      refreshContours: () => { if (!on) return; syncAlpha(); redraw(); },
      get elevRange() { return elevRange; }, get dataRev() { return dataRev; },
      get alpha() { return alpha; }, get on() { return on; }, get n() { return srcs.size; }, get busy() { return building; },
      refresh: () => {
        freeLoaded();
        if (!on) return;
        const pub = !getINDEX();
        if (pub && idxFor) { srcs.clear(); contourCache.clear(); if (CHG2D) CHG2D.clear(); if (HI2D) HI2D.clear(); idxFor = null; dataRev++; }      // the folder is closed: nothing of it stays on the map
        if (pub && PUB_LIDAR && PUB_LIDAR.setElevRange) PUB_LIDAR.setElevRange(null);
        syncBackground();
        if (PUB_LIDAR) { PUB_LIDAR.setLidarActive(on); PUB_LIDAR.setOn(wantPublic()); PUB_LIDAR.refresh(); PUB_LIDAR.recheck(); }
        syncAlpha();
        if (pub) { redraw(); return; }
        gatherGen++; scheduleGather(0);
      },
    };
  })();

  ({ PROF2D, BOX2D, MEAS2D, ZBOX } = createLidar2DTools(ctx, LMAP));
  return { LMAP, PROF2D, BOX2D, MEAS2D, ZBOX };
}
