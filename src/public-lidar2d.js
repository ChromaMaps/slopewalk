// ======================================================================
//  Hybrid Public LiDAR 2D Map Layer (src/public-lidar2d.js)
//  Instant base: Mapterhorn CDN 512 px Terrarium WebP tiles decoded & shaded in a 2-worker pool (60 fps pan/zoom)
//  High-res overlay (z >= 11, maxNativeZoom 15, Hillshade mode): NRCan CanElevation HRDEM 1-2 m bare-earth WMS
// ======================================================================
export function createPublicLidar2D({ map, L, $, getSun, phone = false }) {
  const MAPTERHORN = 'https://tiles.mapterhorn.com';
  const NRCAN_WMS = 'https://datacube.services.geo.ca/ows/elevation';
  const ESRI_REF = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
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

  let on = false, alpha = 1, lidarActive = false;
  let showLabels = true;
  let elevRange = null;   // [zmin, zmax] synced from LMAP or computed from active public tiles
  const tileListeners = [];
  const notifyTiles = () => { for (const fn of tileListeners) try { fn(); } catch (e) {} };
  try { const v = localStorage.getItem('sw.lidLabels'); if (v === '0') showLabels = false; } catch (e) {}

  // LRU cache of decoded 512x512 elevation Float32Arrays (48 tiles ~ 48 MB max)
  const demCache = new Map();
  const DEM_MAX = phone ? 20 : 48;
  const activeTiles = new Map();
  // Keep recent shaded pixels separately from the elevation grid (at most 12 MiB).
  const shaded = new Map();
  const activeMode = () => { const c = $('colour')?.value; return c === 'slope' ? 'slope' : c === 'elev' ? 'elev' : 'hill'; };
  function autoElevRange() {
    if (elevRange && elevRange[1] > elevRange[0]) return elevRange;
    let lo = Infinity, hi = -Infinity;
    for (const key of activeTiles.keys()) {
      const rec = demCache.get(key);
      if (!rec) continue;
      if (rec.zmin == null) {
        let a = Infinity, b = -Infinity;
        for (let i = 0; i < rec.h.length; i += 16) { const v = rec.h[i]; if (v === v && v > -500) { if (v < a) a = v; if (v > b) b = v; } }
        rec.zmin = a; rec.zmax = b;
      }
      if (rec.zmin < lo) lo = rec.zmin;
      if (rec.zmax > hi) hi = rec.zmax;
    }
    if (!isFinite(lo) || !isFinite(hi) || hi <= lo) return [0, 1000];
    const step = (hi - lo) > 400 ? 50 : (hi - lo) > 100 ? 20 : 10;
    return [Math.floor(lo / step) * step, Math.ceil(hi / step) * step];
  }
  const styleKey = (mode, sun, zr) => [mode, sun.az ?? 315, sun.alt ?? 45, !!sun.multi, mode === 'elev' && zr ? `${zr[0]}-${zr[1]}` : ''].join('/');
  function currentStyle() {
    const m = activeMode();
    return styleKey(m, getSun?.() || {}, m === 'elev' ? autoElevRange() : null);
  }
  function remember(key, style, image) {
    shaded.delete(key);
    shaded.set(key, { style, image });
    if (shaded.size > (phone ? 5 : 12)) shaded.delete(shaded.keys().next().value);
  }

  function putDem(k, v) {
    demCache.delete(k);
    demCache.set(k, v);
    trimDem();
  }
  // Keep visible samples available for cursor queries and sun changes.
  function trimDem() {
    if (demCache.size <= DEM_MAX) return;
    for (const key of demCache.keys()) {
      if (!activeTiles.has(key)) demCache.delete(key);
      if (demCache.size <= DEM_MAX) break;
    }
  }

  const tileResM = (z, y) => {
    const n = Math.PI - (2 * Math.PI * (y + 0.5)) / (1 << z);
    const lat = Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return (156543.03392 * Math.cos(lat)) / (1 << z);
  };

  // Lazy 2-worker pool for off-main-thread WebP decode + Hillshade/Slope shading
  const canWorker = typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
  let workers = null, wRr = 0, jobId = 1;
  const pending = new Map();

  function keyHash(k) {
    let h = 0;
    for (let i = 0; i < k.length; i++) h = ((h << 5) - h + k.charCodeAt(i)) | 0;
    return h < 0 ? -h : h;
  }

  function getWorker(affinityKey = null) {
    if (!canWorker) return null;
    if (!workers) {
      try {
        const nW = Math.min(phone ? 2 : 4, Math.max(2, (navigator.hardwareConcurrency || 4) - 2));
        workers = Array.from({ length: nW }, () => {
          const w = new Worker(new URL('./pub-lidar-worker.js?v=6', import.meta.url));
          w.onmessage = e => {
            const { id, ok, miss, sz, h, rgba } = e.data;
            const cb = pending.get(id);
            if (!cb) return;
            pending.delete(id);
            cb(ok ? { sz, h, rgba } : miss ? { miss: true } : null);
          };
          w.onerror = w.onmessageerror = () => {
            for (const worker of workers || []) worker.terminate();
            workers = [];
            for (const resolve of pending.values()) resolve(null);
            pending.clear();
          };
          return w;
        });
      } catch (e) { workers = []; }
    }
    if (!workers.length) return null;
    return affinityKey != null ? workers[keyHash(affinityKey) % workers.length] : workers[(wRr++) % workers.length];
  }

  function decodeInWorker(url, res, mode, sun, zRange, key = null) {
    const w = getWorker(key);
    if (!w) return null;
    const id = jobId++;
    return {
      id,
      promise: new Promise(resolve => {
        pending.set(id, resolve);
        w.postMessage({ id, key, url, res, mode, sun, zRange });
      }),
      cancel() {
        const cb = pending.get(id);
        if (cb) { pending.delete(id); cb(null); w.postMessage({cancel: id}); }
      },
    };
  }

  // Re-shade a cached DEM tile off-thread (reuses worker-side DEM cache by key affinity when available)
  async function shadeInWorker(key, rec, mode, sun, zRange) {
    const w = getWorker(key);
    if (!w) return null;
    const ask = withH => new Promise(resolve => {
      const id = jobId++;
      pending.set(id, resolve);
      w.postMessage({
        id, op: 'shade', key, mode, sun, zRange,
        ...(withH ? { h: rec.h, sz: rec.sz, res: rec.res } : {}),
      });
    });
    let out = await ask(false);
    if (out && out.miss) out = await ask(true);
    return out && out.rgba ? out : null;
  }

  async function shadeTileAsync(cv, rec, key, entry) {
    const style = currentStyle();
    if (cv._shadeStyle === style) return;
    const hit = shaded.get(key);
    if (hit?.style === style) {
      cv.getContext('2d').putImageData(hit.image, 0, 0);
      cv._shadeStyle = style;
      remember(key, style, hit.image);
      return;
    }
    const mode = activeMode();
    const zRange = mode === 'elev' ? autoElevRange() : null;
    const sun = getSun ? { ...getSun() } : { az: 315, alt: 45, multi: false };
    const out = await shadeInWorker(key, rec, mode, sun, zRange);
    if (entry && activeTiles.get(key) !== entry) return;
    if (style !== currentStyle()) return; // superseded by a newer sun/mode change while worker was running
    if (out && out.rgba) {
      const img = new ImageData(out.rgba, out.sz, out.sz);
      cv.getContext('2d').putImageData(img, 0, 0);
      cv._shadeStyle = style;
      remember(key, style, img);
    } else {
      shadeCanvas(cv, rec, key);
    }
  }

  // Reusable temp canvas for main-thread fallback (only if OffscreenCanvas unavailable)
  let tmpCv = null, tmpCtx = null;

  function shadeCanvas(cv, rec, key) {
    const style = currentStyle();
    if (cv._shadeStyle === style) return;
    const hit = shaded.get(key);
    if (hit?.style === style) {
      cv.getContext('2d').putImageData(hit.image, 0, 0);
      cv._shadeStyle = style;
      remember(key, style, hit.image);
      return;
    }
    const { h, sz, res } = rec;
    const w = cv.width, ht = cv.height;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(w, ht);
    const px = img.data;
    const mode = activeMode();
    const zRange = mode === 'elev' ? autoElevRange() : null;
    const zmin = zRange ? zRange[0] : 0, invSpan255 = 255 / Math.max(1e-6, zRange ? zRange[1] - zRange[0] : 1000);
    const sun = getSun ? getSun() : { az: 315, alt: 45, multi: false };
    const az = ((sun.az ?? 315) * Math.PI) / 180;
    const alt = ((sun.alt ?? 45) * Math.PI) / 180;
    const ca = Math.cos(alt), sa = Math.sin(alt);
    const lx = Math.sin(az) * ca, ly = Math.cos(az) * ca;
    const mDirs = sun.multi ? [225, 270, 315, 360].map(d => {
      const r = (d * Math.PI) / 180;
      return [Math.sin(r) * ca, Math.cos(r) * ca];
    }) : null;
    const inv2d = 1 / (2 * res);
    const scale = sz / w;

    for (let j = 0; j < ht; j++) {
      const r = Math.min(sz - 1, Math.floor(j * scale));
      const r0 = r > 0 ? r - 1 : 0, r1 = r < sz - 1 ? r + 1 : sz - 1;
      const ro = r * sz, ro0 = r0 * sz, ro1 = r1 * sz;
      for (let i = 0; i < w; i++) {
        const c = Math.min(sz - 1, Math.floor(i * scale));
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
        const o = (j * w + i) * 4;
        if (mode === 'slope') {
          const g2 = gx * gx + gy * gy;
          const col = SLOPE_RGB[g2 < T10 ? 0 : g2 < T20 ? 1 : g2 < T30 ? 2 : g2 < 1 ? 3 : 4];
          const shade = 0.7 + 0.45 * hs;
          px[o] = Math.min(255, col[0] * shade);
          px[o + 1] = Math.min(255, col[1] * shade);
          px[o + 2] = Math.min(255, col[2] * shade);
          px[o + 3] = 255;
        } else if (mode === 'elev') {
          let idx = ((h[ro + c] - zmin) * invSpan255) | 0;
          if (idx < 0) idx = 0; else if (idx > 255) idx = 255;
          const col = ELEV_LUT[idx], shade = 0.6 + 0.55 * hs;
          px[o] = Math.min(255, col[0] * shade);
          px[o + 1] = Math.min(255, col[1] * shade);
          px[o + 2] = Math.min(255, col[2] * shade);
          px[o + 3] = 255;
        } else {
          const v = Math.max(30, Math.min(248, Math.round(70 + hs * 165)));
          px[o] = v; px[o + 1] = v; px[o + 2] = Math.round(v * 0.98); px[o + 3] = 255;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    cv._shadeStyle = style;
    remember(key, style, img);
  }

  // Tiles hidden under complete local LiDAR are not downloaded. recheck() loads them if a hole turns up later.
  let isCovered = () => false;
  const tileBounds = (z, x, y) => {
    const n = 1 << z, lat = v => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) * 180) / Math.PI;
    return { w: (x / n) * 360 - 180, e: ((x + 1) / n) * 360 - 180, n: lat(y), s: lat(y + 1) };
  };
  function recheck() {
    for (const [key, entry] of activeTiles) {
      if (!entry.skipped || isCovered(tileBounds(entry.z, entry.x, entry.y))) continue;
      entry.skipped = false;
      baseLayer.loadTile(entry, key, () => {});
    }
    for (const [img, job] of wmsSkipped) {
      if (isCovered(job.bounds)) continue;
      wmsSkipped.delete(img);
      setWms(img, job.url);
    }
  }

  const MapterhornLayer = L.GridLayer.extend({
    createTile(coords, done) {
      const cv = document.createElement('canvas');
      cv.width = 512; cv.height = 512;
      const z = coords.z - 1, x = coords.x, y = coords.y;   // a 512 px tile is one zoom level coarser
      const key = `${z}/${x}/${y}`, entry = { cv, z, x, y, skipped: false };
      activeTiles.set(key, entry);
      if (z < 0) { setTimeout(() => done(null, cv), 0); return cv; }
      if (isCovered(tileBounds(z, x, y))) { entry.skipped = true; setTimeout(() => done(null, cv), 0); return cv; }
      return this.loadTile(entry, key, done);
    },
    loadTile(entry, key, done) {
      const { cv, z, x, y } = entry;
      const hit = demCache.get(key);
      if (hit) {
        putDem(key, hit);
        const style = currentStyle();
        const sh = shaded.get(key);
        if (sh?.style === style) {
          cv.getContext('2d').putImageData(sh.image, 0, 0);
          cv._shadeStyle = style;
          remember(key, style, sh.image);
          setTimeout(() => done(null, cv), 0);
        } else {
          shadeTileAsync(cv, hit, key, entry).then(() => done(null, cv), () => done(null, cv));
        }
        return cv;
      }
      const res = tileResM(z, y);
      const mode = activeMode();
      const zRange = mode === 'elev' ? autoElevRange() : null;
      const sun = getSun ? getSun() : { az: 315, alt: 45, multi: false };
      const url = `${MAPTERHORN}/${key}.webp`;

      // Fast path: worker pool off-main-thread decode + shade
      const job = decodeInWorker(url, res, mode, { ...sun }, zRange, key);
      if (job) {
        const requestedStyle = styleKey(mode, sun, zRange);
        cv._cancel = job.cancel;
        job.promise.then(out => {
          if (activeTiles.get(key)?.cv !== cv) return;
          if (!out) { done(null, cv); return; }
          putDem(key, { h: out.h, sz: out.sz, res });
          const style = requestedStyle;
          if (style !== currentStyle()) {
            shadeTileAsync(cv, demCache.get(key), key, entry).then(() => { notifyTiles(); done(null, cv); });
            return;
          }
          const img = new ImageData(out.rgba, out.sz, out.sz);
          cv.getContext('2d').putImageData(img, 0, 0);
          cv._shadeStyle = style;
          remember(key, style, img);
          notifyTiles();
          done(null, cv);
        });
        return cv;
      }

      // Fallback path: main thread with reusable temp canvas
      const ctrl = new AbortController();
      cv._abort = ctrl;
      fetch(url, { signal: ctrl.signal })
        .then(r => (r.ok ? r.blob() : null))
        .then(b => (b ? createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }) : null))
        .then(bmp => {
          if (!bmp || ctrl.signal.aborted || activeTiles.get(key)?.cv !== cv) {
            bmp?.close?.(); done(null,cv); return;
          }
          const srcW = bmp.width, srcH = bmp.height;
          if (!tmpCv || tmpCv.width !== srcW) { tmpCv = document.createElement('canvas'); tmpCv.width = srcW; tmpCv.height = srcH; tmpCtx = tmpCv.getContext('2d', { willReadFrequently: true }); }
          tmpCtx.drawImage(bmp, 0, 0);
          bmp.close && bmp.close();
          const d = tmpCtx.getImageData(0, 0, srcW, srcH).data;
          const sz = srcW, step = 1;
          const h = new Float32Array(sz * sz);
          for (let j = 0; j < sz; j++) {
            const sr = Math.min(srcH - 1, Math.floor(j * step)) * srcW, dr = j * sz;
            for (let i = 0; i < sz; i++) {
              const idx = (sr + Math.min(srcW - 1, Math.floor(i * step))) * 4;
              h[dr + i] = d[idx] * 256 + d[idx + 1] + d[idx + 2] / 256 - 32768;
            }
          }
          const rec = { h, sz, res };
          putDem(key, rec);
          if (!ctrl.signal.aborted) shadeCanvas(cv, rec, key);
          done(null, cv);
        })
        .catch(() => done(null, cv));
      return cv;
    },
  });

  // Dedicated Leaflet pane above satellite tilePane (200) and below overlays (400)
  const PANE = 'pubLidarPane';
  if (!map.getPane(PANE)) {
    const p = map.createPane(PANE);
    p.style.zIndex = '250';
    p.style.pointerEvents = 'none';
  }

  const baseLayer = new MapterhornLayer({
    pane: PANE,
    tileSize: 512,
    maxNativeZoom: 13,
    maxZoom: 18,
    minZoom: 2,
    updateWhenZooming: false,
    updateWhenIdle: false,
    keepBuffer: phone ? 1 : 2,
    updateInterval: 100,
    zIndex: 1,
  });
  baseLayer.on('tileunload', e => {
    if (e.tile?._abort) e.tile._abort.abort();
    if (e.tile?._cancel) e.tile._cancel();
    if (e.coords) {
      const key = `${e.coords.z - 1}/${e.coords.x}/${e.coords.y}`;
      if (activeTiles.get(key)?.cv === e.tile) activeTiles.delete(key);
      trimDem();
    }
  });

  // High-res NRCan HRDEM 1-2 m bare-earth hillshade WMS overlay:
  // minZoom: 11 avoids slow WMS at wide regional zoom; maxNativeZoom: 15 makes deep zooms (16-18) 0 ms instant!
  // The server draws each picture on request, which is slow. Keep finished ones in browser storage for the next visit.
  const WMS_STORE = 'sw-nrcan-1', WMS_KEEP = 500;
  let store = typeof caches === 'undefined' ? null : caches.open(WMS_STORE).catch(() => null), corsFails = 0, corsDownUntil = 0, saved = 0;
  const wmsSkipped = new Map();
  async function trimStore(c) {
    const keys = await c.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - WMS_KEEP)).map(k => c.delete(k)));
  }
  async function setWms(img, url) {
    const direct = () => { if (!img._gone) img.src = url; };
    try {
      const c = performance.now() >= corsDownUntil && await store;
      if (!c) return direct();
      let r = await c.match(url);
      if (!r) {
        const stop = new AbortController(); img._stop = stop;
        try { r = await fetch(url, { signal: stop.signal }); }
        catch (e) { if (img._gone) return; if (++corsFails >= 3) { corsDownUntil = performance.now() + 60000; corsFails = 0; } return direct(); }
        if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) return direct();
        corsFails = 0;
        c.put(url, r.clone()).then(() => { if (++saved % 50 === 1) return trimStore(c); }).catch(() => {});
      }
      const blob = URL.createObjectURL(await r.blob());
      if (img._gone) return URL.revokeObjectURL(blob);
      img._blob = blob;
      img.src = blob;
    } catch (e) { if (!img._gone) direct(); }
  }
  const NrcanLayer = L.TileLayer.WMS.extend({
    createTile(coords, done) {
      const img = document.createElement('img');
      img.alt = '';
      L.DomEvent.on(img, 'load', () => { if (img._blob) { URL.revokeObjectURL(img._blob); img._blob = null; } this._tileOnLoad(done, img); });
      L.DomEvent.on(img, 'error', L.Util.bind(this._tileOnError, this, done, img));
      const b = this._tileCoordsToBounds(coords), bounds = { w: b.getWest(), e: b.getEast(), n: b.getNorth(), s: b.getSouth() };
      const url = this.getTileUrl(coords);
      if (isCovered(bounds)) { wmsSkipped.set(img, { bounds, url }); setTimeout(() => done(null, img), 0); }
      else setWms(img, url);
      return img;
    },
  });
  const wmsLayer = new NrcanLayer(NRCAN_WMS, {
    pane: PANE,
    layers: 'dtm-hillshade',
    format: 'image/png',
    transparent: true,
    version: '1.3.0',
    minZoom: 11,
    maxNativeZoom: 15,
    maxZoom: 18,
    tileSize: 512,
    updateWhenZooming: false,
    updateWhenIdle: false,
    keepBuffer: phone ? 1 : 2,
    updateInterval: 120,
    zIndex: 2,
    attribution: 'NRCan HRDEM · Mapterhorn',
  });
  wmsLayer.on('tileunload', e => { const t = e.tile; t._gone = true; t._stop?.abort(); wmsSkipped.delete(t); if (t._blob) { URL.revokeObjectURL(t._blob); t._blob = null; } });

  // Crisp provincial/country boundaries + city/place labels above both Public & Local 2D LiDAR (zIndex 350)
  const REF_PANE = 'refOverlayPane';
  if (!map.getPane(REF_PANE)) {
    const rp = map.createPane(REF_PANE);
    rp.style.zIndex = '350';
    rp.style.pointerEvents = 'none';
  }
  const refLayer = L.tileLayer(ESRI_REF, {
    pane: REF_PANE,
    maxZoom: 19,
    maxNativeZoom: 19,
    keepBuffer: phone ? 1 : 3,
    updateWhenZooming: false,
    opacity: 0.92,
  });

  function syncLabels() {
    const base = $('basemap')?.value || 'img';
    const satNeedsRef = !lidarActive && (base === 'img' || base === 'dark');
    const want = showLabels && (lidarActive || satNeedsRef);
    if (want) { if (!map.hasLayer(refLayer)) refLayer.addTo(map); }
    else if (map.hasLayer(refLayer)) map.removeLayer(refLayer);
  }
  syncLabels();

  function isCustomSun() {
    const sun = getSun ? getSun() : { az: 315, alt: 45, multi: false };
    return !!sun.multi || Math.abs((sun.az ?? 315) - 315) > 5 || Math.abs((sun.alt ?? 45) - 45) > 5;
  }

  function syncLayers() {
    const m = activeMode();
    const customSun = isCustomSun();
    if (on) {
      if (!map.hasLayer(baseLayer)) baseLayer.addTo(map);
      baseLayer.setOpacity(alpha);
      // Show NRCan 1-2 m fixed-sun WMS in default Hillshade mode; hide in Slope, Elevation, or custom Sun so live client shading shows!
      if (m === 'hill' && !customSun) {
        if (!map.hasLayer(wmsLayer)) wmsLayer.addTo(map);
        wmsLayer.setOpacity(alpha);
      } else if (map.hasLayer(wmsLayer)) {
        map.removeLayer(wmsLayer);
      }
    } else {
      if (map.hasLayer(baseLayer)) map.removeLayer(baseLayer);
      if (map.hasLayer(wmsLayer)) map.removeLayer(wmsLayer);
    }
    syncLabels();
  }

  let paintFrame = 0, refreshGen = 0;
  function refresh() {
    if (!on) return;
    syncLayers();
    // Coalesce rapid sun/mode changes and run re-shading off-thread across the worker pool.
    if (paintFrame) cancelAnimationFrame(paintFrame);
    const myGen = ++refreshGen;
    paintFrame = requestAnimationFrame(() => {
      paintFrame = 0;
      if (!on || myGen !== refreshGen) return;
      const style = currentStyle();
      const queue = [...activeTiles].filter(([, entry]) => entry.cv._shadeStyle !== style);
      if (!queue.length) return;
      if (canWorker && (!workers || workers.length)) {
        for (const [key, entry] of queue) {
          const rec = demCache.get(key);
          if (rec && activeTiles.get(key) === entry) shadeTileAsync(entry.cv, rec, key, entry);
        }
        return;
      }
      function paintFallback() {
        paintFrame = 0;
        if (!on || myGen !== refreshGen) return;
        const end = performance.now() + (phone ? 3 : 5);
        while (queue.length) {
          const [key, entry] = queue.shift();
          const rec = demCache.get(key);
          if (rec && activeTiles.get(key) === entry) shadeCanvas(entry.cv, rec, key);
          if (performance.now() >= end) break;
        }
        if (queue.length) paintFrame = requestAnimationFrame(paintFallback);
      }
      paintFallback();
    });
  }

  // Tiles fetched for a profile line, which may run outside the view or where the public layer is hidden.
  const lineDem = new Map();
  const tileXY = (lat, lon, z) => {
    const n = 1 << z, r = (lat * Math.PI) / 180;
    return [Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)];
  };
  // Load public elevation under these [lat, lon] points. Resolves true when something new arrived.
  async function loadAt(points) {
    let keys, z = 13;
    do {
      z--;
      keys = new Set(points.map(([lat, lon]) => { const [x, y] = tileXY(lat, lon, z); return `${z}/${x}/${y}`; }));
    } while (keys.size > 24 && z > 4);
    let got = false;
    await Promise.all([...keys].map(async key => {
      if (demCache.has(key) || lineDem.has(key)) return;
      const res = tileResM(z, +key.split('/')[2]);
      const job = decodeInWorker(`${MAPTERHORN}/${key}.webp`, res, 'hill', { az: 315, alt: 45, multi: false });
      const out = job && await job.promise;
      if (!out) return;
      lineDem.set(key, { h: out.h, sz: out.sz, res });
      if (lineDem.size > 64) lineDem.delete(lineDem.keys().next().value);
      got = true;
    }));
    return got;
  }

  function sampleLatLng(lat, lon, anyTile = false) {
    if (!on && !anyTile) return null;
    const zBase = anyTile ? 12 : Math.min(12, Math.max(2, Math.floor(map.getZoom())));
    const tryZ = [zBase, zBase - 1, zBase + 1];
    for (let z = zBase - 2; z >= 2; z--) tryZ.push(z);
    const latR = (lat * Math.PI) / 180;
    const yfNorm = (1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2;
    const xfNorm = (lon + 180) / 360;
    for (const z of tryZ) {
      if (z < 2 || z > 12) continue;
      const n = 1 << z;
      const xf = xfNorm * n, yf = yfNorm * n;
      const tx = Math.floor(xf), ty = Math.floor(yf);
      const rec = demCache.get(`${z}/${tx}/${ty}`) || (anyTile && lineDem.get(`${z}/${tx}/${ty}`));
      if (!rec) continue;
      const { h, sz, res } = rec;
      const u = (xf - tx) * sz - 0.5, v = (yf - ty) * sz - 0.5;
      const c0 = Math.max(0, Math.min(sz - 1, Math.floor(u)));
      const r0 = Math.max(0, Math.min(sz - 1, Math.floor(v)));
      const c1 = Math.min(sz - 1, c0 + 1), r1 = Math.min(sz - 1, r0 + 1);
      const fx = Math.max(0, Math.min(1, u - c0)), fy = Math.max(0, Math.min(1, v - r0));
      const z00 = h[r0 * sz + c0], z10 = h[r0 * sz + c1], z01 = h[r1 * sz + c0], z11 = h[r1 * sz + c1];
      const elev = (z00 * (1 - fx) + z10 * fx) * (1 - fy) + (z01 * (1 - fx) + z11 * fx) * fy;
      if (!Number.isFinite(elev)) continue;
      const cl = Math.max(0, c0 - 1), cr = Math.min(sz - 1, c0 + 1);
      const ru = Math.max(0, r0 - 1), rd = Math.min(sz - 1, r0 + 1);
      const gx = (h[r0 * sz + cr] - h[r0 * sz + cl]) / ((cr - cl || 1) * res);
      const gy = (h[ru * sz + c0] - h[rd * sz + c0]) / ((rd - ru || 1) * res);
      const slope = Math.atan(Math.hypot(gx, gy)) * 57.29578;
      const aspect = slope > 0.5 ? (Math.atan2(-gx, -gy) * 180 / Math.PI + 360) % 360 : NaN;
      return { z: elev, slope, aspect, hiRes: false, cell: res, public: true };
    }
    return null;
  }

  function setOn(v) {
    on = !!v;
    syncLayers();
  }

  function setLidarActive(v) {
    lidarActive = !!v;
    syncLabels();
  }

  function setLabels(v) {
    showLabels = !!v;
    try { localStorage.setItem('sw.lidLabels', showLabels ? '1' : '0'); } catch (e) {}
    syncLabels();
  }

  function setAlpha(v) {
    alpha = Math.max(0.15, Math.min(1, +v || 1));
    if (on) {
      baseLayer.setOpacity(alpha);
      if (map.hasLayer(wmsLayer)) wmsLayer.setOpacity(alpha);
    }
  }

  function setElevRange(lo, hi) {
    if (isFinite(lo) && isFinite(hi) && hi > lo) elevRange = [lo, hi];
    else elevRange = null;
  }

  function getActiveDemTiles() {
    if (!on) return [];
    const out = [];
    for (const [key, entry] of activeTiles) {
      if (entry.skipped) continue;
      const rec = demCache.get(key);
      if (!rec) continue;
      const b = tileBounds(entry.z, entry.x, entry.y);
      out.push({ key, h: rec.h, sz: rec.sz, res: rec.res, nw: [b.n, b.w], ne: [b.n, b.e], sw: [b.s, b.w], se: [b.s, b.e] });
    }
    return out;
  }

  function onTilesChanged(fn) {
    if (typeof fn === 'function') tileListeners.push(fn);
  }

  addEventListener('pagehide', e => {
    if (e.persisted) return;
    if (paintFrame) { cancelAnimationFrame(paintFrame); paintFrame = 0; }
    if (Array.isArray(workers)) { for (const w of workers) try { w.terminate(); } catch (err) {} workers = null; }
    pending.clear();
  });

  return {
    setOn, setLidarActive, setLabels, syncLabels, setAlpha, setElevRange, refresh, recheck,
    setCoverage(fn) { isCovered = fn; }, sampleLatLng, loadAt, getActiveDemTiles, onTilesChanged,
    get on() { return on; }, get labels() { return showLabels; },
    get wmsActive() { return on && activeMode() === 'hill' && !isCustomSun(); },
    get elevRange() { return autoElevRange(); },
  };
}
