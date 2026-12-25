import { createLidar2DTools } from './lidar2d-tools.js';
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
    getBackground = () => 'hrdem', syncBackground = () => {},
  } = ctx;

  let PROF2D, BOX2D, MEAS2D, ZBOX;

  // ---- LMAP: LiDAR layer on Leaflet (exact view sync with satellite + full-map Hillshade/Slope + Sat blend + Analyze View) ----
  const LMAP = (() => {
    let on = false, loaded = null, building = false, dirty = false, gatherGen = 0, pane = null, cv = null, gctx = null, phL = null, phFor = null, zooming = false, idxFor = null, shrinkT = 0;
    let paintOrigin = null, paintOriginLL = null, paintZoom = null;
    const PAD = PHONE ? 96 : 192;
    let alpha = 1;
    try { const a0 = parseFloat(localStorage.getItem('sw.lidAlpha')); if (isFinite(a0)) alpha = Math.max(0.15, Math.min(1, a0)); } catch (e) {}
    const srcs = new Map(), SRCS_MAX = PHONE ? 120 : 600;
    const cornersOf = (x0, y0, x1, y1) => ({ nw: ll(x0, y1), ne: ll(x1, y1), sw: ll(x0, y0), se: ll(x1, y0) });
    function freeLoaded() {
      if (loaded && loaded.cv) { loaded.cv.width = 0; loaded.cv.height = 0; }
      loaded = null;
    }
    function putSrc(t, rec) {
      if (srcs.has(t)) srcs.delete(t);
      const entry = { r: rec, ...cornersOf(t.x0, t.y0, t.x1, t.y1) };
      srcs.set(t, entry);
      while (srcs.size > SRCS_MAX) {
        const oldestKey = srcs.keys().next().value;
        srcs.delete(oldestKey);
      }
      return entry;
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
    function syncAlpha() {
      if (cv) cv.style.opacity = on && getINDEX() ? String(alpha) : '0';
      if (PUB_LIDAR) PUB_LIDAR.setAlpha(alpha);
      document.body.classList.toggle('lidarBlend', on && alpha < 0.99);
      syncBackground();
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
    let lastHover = 0;
    map.on('mousemove', e => {
      if (!document.body.classList.contains('bigmap')) return;
      const now = performance.now();
      if (now - lastHover < 65) return;
      lastHover = now;
      const [E, N] = utm(e.latlng.lat, e.latlng.lng);
      const s = sampleAt(E, N);
      const rt = $('readTitle'), rs = $('rSlope'), rr = $('rRest'), rm = $('rMore');
      if (!rt || !rs || !rr || !rm) return;
      const llTxt = `${e.latlng.lat.toFixed(5)}°, ${e.latlng.lng.toFixed(5)}°`;
      if (!s) {
        rt.textContent = on ? '2D LiDAR' : 'Satellite';
        rs.textContent = '–';
        rr.innerHTML = `E ${E.toFixed(1)} · N ${N.toFixed(1)}<br>${llTxt}`;
        rm.innerHTML = '';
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
      rr.innerHTML = `Elev ${exactZ ? '' : '~'}${s.z.toFixed(exactZ ? 2 : 1)} m${chgTxt}<br>E ${E.toFixed(1)} · N ${N.toFixed(1)}`;
      const asp = isFinite(s.aspect) ? `Faces ${DIRS[Math.round(s.aspect / 45) % 8]} (${s.aspect.toFixed(0)}°)` : '';
      const demSrc = s.hiRes ? 'High-res DEM' : s.cell ? `2D LiDAR (${s.cell.toFixed(1)} m)` : 'Overview DEM';
      rm.innerHTML = [llTxt, asp, dcSrc || demSrc].filter(Boolean).join('<br>');
    });
    function mount() {
      if (pane) return;
      pane = map.createPane('lidarPane'); pane.style.zIndex = 251; pane.style.pointerEvents = 'none';
      cv = document.createElement('canvas'); cv.id = 'lmapCv'; cv.className = 'leaflet-zoom-animated'; cv.style.cssText = 'position:absolute;opacity:0;transition:opacity .25s'; pane.appendChild(cv); gctx = cv.getContext('2d');
      map.on('zoomanim', e => {
        if (!on) return;
        zooming = true;
        const sc = map.getZoomScale(e.zoom, paintZoom != null ? paintZoom : map.getZoom());
        const off = map._latLngToNewLayerPoint(paintOriginLL || map.containerPointToLatLng([-PAD, -PAD]), e.zoom, e.center);
        L.DomUtil.setTransform(cv, off, sc);
      });
      map.on('zoomend', () => { zooming = false; redraw(); if (on) covVis(); });
      // Zero-redraw smooth panning: Leaflet GPU-translates lidarPane during drag; only re-composite if panned near overscan edge
      map.on('move', () => {
        if (!on || zooming) return;
        if (map._wheelGliding && paintOriginLL && map.getZoom() !== paintZoom) {
          // Wheel glide: scale the finished picture, and repaint only when it gets too small or too coarse
          const sc = map.getZoomScale(map.getZoom(), paintZoom);
          L.DomUtil.setTransform(cv, map.latLngToLayerPoint(paintOriginLL), sc);
          if (sc < 0.75 || sc > 2.5) redraw();
          return;
        }
        if (!paintOrigin || map.getZoom() !== paintZoom) { redraw(); return; }
        const cur = map.containerPointToLayerPoint([0, 0]);
        if (Math.abs((cur.x - PAD) - paintOrigin.x) > PAD - 24 || Math.abs((cur.y - PAD) - paintOrigin.y) > PAD - 24) redraw();
      });
      map.on('resize viewreset', () => { if (!zooming) redraw(); });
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
      if (idxFor !== INDEX) { srcs.clear(); if (CHG2D) CHG2D.clear(); if (HI2D) HI2D.clear(); idxFor = INDEX; }
      try {
        const curSun = MAP2D.sunKey ? MAP2D.sunKey() : '';
        const kind = $('colour').value === 'img' ? 'hill' : $('colour').value, key = T ? T.x0 + ',' + T.y0 + ',' + T.x1 + ',' + T.y1 + ',' + kind + ',' + curSun + ',' + (kind === 'chg' ? CHG.opacity + ',' : '') + (T.CH ? CHG.view() && T.CH.vk : '') : '';
        if (!T) freeLoaded();
        else if (!loaded || loaded.key !== key) {
          freeLoaded();
          let tx; try { tx = makeTexture(kind); } catch (e) { console.warn('lidar map colour', kind, e); tx = makeTexture('hill'); }
          // makeTexture returns raw pixels ({data,width,height}); drawImage needs a canvas
          const im = tx.image, lcv = document.createElement('canvas');
          lcv.width = im.width; lcv.height = im.height;
          lcv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(im.data.buffer, im.data.byteOffset, im.data.length), im.width, im.height), 0, 0);
          loaded = { key, cv: lcv, ...cornersOf(T.x0, T.y0, T.x1, T.y1) };
          tx.dispose();
        }
        const wantSlope = kind === 'slope' && typeof MAP2D.ovPreShadeSlope === 'function';
        const wantChg = kind === 'chg' && CHG && CHG.files && CHG.files.length > 0 && !!CHG2D;
        if (!wantChg) setChgProg('');
        draw();
        const c = map.getCenter(), [E, N] = utm(c.lat, c.lng), vb = map.getBounds(), cs = [vb.getNorthWest(), vb.getNorthEast(), vb.getSouthWest(), vb.getSouthEast()].map(q => utm(q.lat, q.lng));
        const xs = cs.map(q => q[0]), ys = cs.map(q => q[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const visAll = tilesIn(x0, y0, x1, y1).sort((a, b) => Math.hypot((a.x0 + a.x1) / 2 - E, (a.y0 + a.y1) / 2 - N) - Math.hypot((b.x0 + b.x1) / 2 - E, (b.y0 + b.y1) / 2 - N));
        // Load every tile in view, nearest first, up to what the tile cache can hold.
        const list = visAll.slice(0, SRCS_MAX).filter(t => {
          const s = srcs.get(t);
          if (!s || !s.r.cv.width) return true;   // never loaded, or freed by the overview cache
          // Mark it as recently used in both caches, so loading the rest cannot push it out.
          srcs.delete(t); srcs.set(t, s);
          MAP2D.ovRaster(t).catch(() => {});
          if (wantSlope) return !(s.r && s.r.slopeCv && s.r.slopeCv.width > 0 && s.r.slopeSunKey === curSun);
          return !!(curSun && s.r && s.r.sunKey !== curSun);
        });
        // 6-way concurrent tile overview + off-thread Sun/Slope re-shading with viewport-aware cancellation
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
              }
              if (wantSlope && !(s.r.slopeCv && s.r.slopeCv.width > 0 && s.r.slopeSunKey === curSun)) {
                await MAP2D.ovPreShadeSlope(s.r);
              } else if (!wantSlope && curSun && s.r.sunKey !== curSun && MAP2D.ovReshadeHill) {
                await MAP2D.ovReshadeHill(s.r);
              }
              if (on && myGen === gatherGen) {
                const now = performance.now();
                if (now - lastPaint > 55) { lastPaint = now; redraw(); }
              }
            } catch (e) { console.warn('lidar map tile', tile.name, e); }
          }
        }));
        if (on && myGen === gatherGen) draw();

        // Tile-by-tile 2D Change Detection streaming (Cambio-style): each visible tile aligns & renders independently
        if (wantChg && on && myGen === gatherGen && getINDEX() === INDEX) {
          CHG2D.syncSig();
          if (!CHG.hdr.length) {
            setChgProg('Indexing comparison folder…');
            await CHG.ensureIndexed();
          }
          if (on && myGen === gatherGen && getINDEX() === INDEX && $('colour').value === 'chg') {
            const cap = PHONE ? 16 : 42;
            const cList = visAll.slice(0, cap).filter(t => CHG2D.needsWork(t));
            if (cList.length) {
              let cNext = 0, cDone = 0;
              const cTotal = cList.length, cConc = Math.min(2, cTotal);
              setChgProg(`Change tiles 0 / ${cTotal}…`);
              await Promise.all(Array.from({ length: cConc }, async () => {
                while (on && myGen === gatherGen && cNext < cTotal && getINDEX() === INDEX && $('colour').value === 'chg') {
                  const tile = cList[cNext++];
                  try {
                    await CHG2D.ensureTile(tile);
                  } catch (e) { console.warn('chg2d tile', tile.name, e); }
                  cDone++;
                  if (on && myGen === gatherGen && $('colour').value === 'chg') {
                    setChgProg(cDone < cTotal ? `Change tiles ${cDone} / ${cTotal}…` : '');
                    redraw();
                  }
                }
              }));
              if (myGen === gatherGen) setChgProg('');
            } else {
              setChgProg('');
            }
          }
        } else if (!wantChg && HI2D && on && myGen === gatherGen && getINDEX() === INDEX) {
          // Progressive zoom-detail 2D LiDAR (Hillshade & Slope): sharpens automatically by screen m/px up to native 0.5 m
          const tier = HI2D.tierForMpp(currentMpp());
          if (tier > 0) {
            HI2D.syncIndex();
            const hList = visAll.slice(0, HI2D.capForTier(tier)).filter(t => HI2D.needsWork(t, tier, wantSlope));
            if (hList.length) {
              let hNext = 0, hDone = 0;
              const hTotal = hList.length, hConc = Math.min(2, hTotal);
              const tLbl = HI2D.labelForTier(tier);
              setChgProg(`${tLbl} 0 / ${hTotal}…`, true);
              await Promise.all(Array.from({ length: hConc }, async () => {
                while (on && myGen === gatherGen && hNext < hTotal && getINDEX() === INDEX) {
                  const curCol = $('colour').value;
                  if (curCol === 'chg' && CHG && CHG.files && CHG.files.length > 0) break;
                  const tile = hList[hNext++];
                  try {
                    await HI2D.ensureTile(tile, tier, wantSlope);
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
      if (!on || !cv) return; const sz = map.getSize(), dpr = Math.min(2, devicePixelRatio || 1);
      const cwCss = sz.x + PAD * 2, chCss = sz.y + PAD * 2;
      paintOrigin = map.containerPointToLayerPoint([0, 0]).subtract([PAD, PAD]);
      paintOriginLL = map.layerPointToLatLng(paintOrigin);
      paintZoom = map.getZoom();
      L.DomUtil.setPosition(cv, paintOrigin);
      const bw = Math.round(cwCss * dpr), bh = Math.round(chCss * dpr);
      if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; cv.style.width = cwCss + 'px'; cv.style.height = chCss + 'px'; }
      gctx.setTransform(1, 0, 0, 1, 0, 0); gctx.clearRect(0, 0, cv.width, cv.height); gctx.imageSmoothingEnabled = true;
      const col = $('colour').value;
      const wantSlope = col === 'slope' && typeof MAP2D.ovSlope === 'function';
      const wantChg = col === 'chg' && CHG && CHG.files && CHG.files.length > 0 && !!CHG2D;
      for (const [tile, s] of srcs.entries()) {
        // Skip tiles outside the canvas first: choosing a slope canvas can shade the whole tile.
        const q = screenQuad(s, cwCss, chCss, dpr);
        if (!q) continue;
        const cCv = wantChg ? CHG2D.getCanvas(tile) : null;
        const hiCv = !cCv && HI2D ? HI2D.getCanvas(tile, wantChg ? false : wantSlope) : null;
        const tileCv = cCv || hiCv || (wantSlope ? MAP2D.ovSlope(s.r) : s.r.cv);
        blit(q, tileCv);
      }
      const T0 = getT();
      const skipCoarseLoaded = (wantChg && T0 && T0.cell > 1.8) || (!wantChg && HI2D && HI2D.tierForMpp(currentMpp()) > 0 && T0 && T0.cell > 2.2);
      if (loaded && !skipCoarseLoaded) blit(screenQuad(loaded, cwCss, chCss, dpr), loaded.cv);
      gctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    // Canvas positions of a tile's corners, or null when the tile is outside the canvas.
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
          .on('click', () => { if (r.in) { toggleBig(false); setTimeout(() => PHOTOS.open(i), 120); } else { toggleBig(false); flyToLL(r.lat, r.lon, r.name); } })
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
        shrinkT = setTimeout(() => { if (!on && cv) { cv.width = 0; cv.height = 0; } }, 300);
      }
      if (v) {
        updateScale();
        if (!pub) { draw(); gather().catch(e => console.warn('lidar map', e)); setTimeout(redraw, 300); }
        if (PUB_LIDAR && PUB_LIDAR.on) PUB_LIDAR.refresh();
      }
      if (instant) requestAnimationFrame(() => { if (cv) cv.style.transition = 'opacity .25s'; });
    }
    addEventListener('pagehide', e => { if (e.persisted) return; clearTimeout(shrinkT); clearTimeout(gatherT); freeLoaded(); srcs.clear(); if (cv) { cv.width = 0; cv.height = 0; } });
    return {
      setOn, setAlpha, sampleAt, publicAt, loadElevation, updateScale, photos,
      get alpha() { return alpha; }, get on() { return on; }, get n() { return srcs.size; }, get busy() { return building; },
      refresh: () => {
        freeLoaded();
        if (!on) return;
        const pub = !getINDEX();
        syncBackground();
        if (PUB_LIDAR) { PUB_LIDAR.setLidarActive(on); PUB_LIDAR.setOn(wantPublic()); PUB_LIDAR.refresh(); PUB_LIDAR.recheck(); }
        syncAlpha();
        if (pub) return;
        gatherGen++; scheduleGather(0);
      },
    };
  })();

  ({ PROF2D, BOX2D, MEAS2D, ZBOX } = createLidar2DTools(ctx, LMAP));
  return { LMAP, PROF2D, BOX2D, MEAS2D, ZBOX };
}
