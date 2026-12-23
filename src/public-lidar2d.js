// ======================================================================
//  Hybrid Public LiDAR 2D Map Layer (src/public-lidar2d.js)
//  Instant base: Mapterhorn CDN 512 px Terrarium WebP tiles decoded & shaded in a 2-worker pool (60 fps pan/zoom)
//  High-res overlay (z >= 11, maxNativeZoom 15, Hillshade mode): NRCan CanElevation HRDEM 1-2 m bare-earth WMS
// ======================================================================
export function createPublicLidar2D({ map, L, $, getSun, phone = false }) {
  const MAPTERHORN = 'https://tiles.mapterhorn.com';
  const NRCAN_WMS = 'https://datacube.services.geo.ca/ows/elevation';
  const ESRI_REF = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
  const SLOPE_RGB = [[102, 168, 92], [176, 198, 86], [234, 198, 72], [232, 134, 62], [204, 64, 58]];

  let on = false, alpha = 1, lidarActive = false;
  let showLabels = true;
  try { const v = localStorage.getItem('sw.lidLabels'); if (v === '0') showLabels = false; } catch (e) {}

  // LRU cache of decoded 512x512 elevation Float32Arrays (48 tiles ~ 48 MB max)
  const demCache = new Map();
  const DEM_MAX = phone ? 20 : 48;
  const activeTiles = new Map();
  // Keep recent shaded pixels separately from the elevation grid (at most 12 MiB).
  const shaded = new Map();
  const styleKey = (mode, sun) => [mode, sun.az ?? 315, sun.alt ?? 45, !!sun.multi].join('/');
  function currentStyle() {
    return styleKey($('colour')?.value === 'slope' ? 'slope' : 'hill', getSun?.() || {});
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

  function getWorker() {
    if (!canWorker) return null;
    if (!workers) {
      try {
        const nW = Math.min(phone ? 2 : 4, Math.max(2, (navigator.hardwareConcurrency || 4) - 2));
        workers = Array.from({ length: nW }, () => {
          const w = new Worker(new URL('./pub-lidar-worker.js?v=3', import.meta.url));
          w.onmessage = e => {
            const { id, ok, sz, h, rgba } = e.data;
            const cb = pending.get(id);
            if (!cb) return;
            pending.delete(id);
            cb(ok ? { sz, h, rgba } : null);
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
    return workers.length ? workers[(wRr++) % workers.length] : null;
  }

  function decodeInWorker(url, res, mode, sun) {
    const w = getWorker();
    if (!w) return null;
    const id = jobId++;
    return {
      id,
      promise: new Promise(resolve => {
        pending.set(id, resolve);
        w.postMessage({ id, url, res, mode, sun });
      }),
      cancel() {
        const cb = pending.get(id);
        if (cb) { pending.delete(id); cb(null); w.postMessage({cancel: id}); }
      },
    };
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
    const mode = ($('colour')?.value === 'slope') ? 'slope' : 'hill';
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
          hs = s * 0.25;
        } else {
          hs = Math.max(0, nx * lx + ny * ly + nz * sa);
        }
        const o = (j * w + i) * 4;
        if (mode === 'slope') {
          const deg = Math.atan(Math.sqrt(gx * gx + gy * gy)) * 57.29578;
          const t = Math.min(3.999, (deg / 45) * 4);
          const k0 = t | 0, f = t - k0;
          const a = SLOPE_RGB[k0], b = SLOPE_RGB[k0 + 1];
          const shade = 0.55 + 0.55 * hs;
          px[o] = Math.min(255, (a[0] + (b[0] - a[0]) * f) * shade);
          px[o + 1] = Math.min(255, (a[1] + (b[1] - a[1]) * f) * shade);
          px[o + 2] = Math.min(255, (a[2] + (b[2] - a[2]) * f) * shade);
          px[o + 3] = 255;
        } else {
          const v = Math.max(24, Math.min(248, Math.round(32 + hs * 212)));
          px[o] = v; px[o + 1] = v; px[o + 2] = Math.min(255, v + 3); px[o + 3] = 255;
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
    loadTile({ cv, z, x, y }, key, done) {
      const hit = demCache.get(key);
      if (hit) {
        putDem(key, hit);
        shadeCanvas(cv, hit, key);
        setTimeout(() => done(null, cv), 0);
        return cv;
      }
      const res = tileResM(z, y);
      const mode = ($('colour')?.value === 'slope') ? 'slope' : 'hill';
      const sun = getSun ? getSun() : { az: 315, alt: 45, multi: false };
      const url = `${MAPTERHORN}/${key}.webp`;

      // Fast path: 2-worker off-main-thread decode + shade
      const job = decodeInWorker(url, res, mode, {...sun});
      if (job) {
        const requestedStyle = styleKey(mode, sun);
        cv._cancel = job.cancel;
        job.promise.then(out => {
          if (activeTiles.get(key)?.cv !== cv) return;
          if (!out) { done(null, cv); return; }
          putDem(key, { h: out.h, sz: out.sz, res });
          const style = requestedStyle;
          if (style !== currentStyle()) shadeCanvas(cv, demCache.get(key), key);
          else {
            const img = new ImageData(out.rgba, out.sz, out.sz);
            cv.getContext('2d').putImageData(img, 0, 0);
            cv._shadeStyle = style;
            remember(key, style, img);
          }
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
  let store = typeof caches === 'undefined' ? null : caches.open(WMS_STORE).catch(() => null), corsOk = true, saved = 0;
  const wmsSkipped = new Map();
  async function trimStore(c) {
    const keys = await c.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - WMS_KEEP)).map(k => c.delete(k)));
  }
  async function setWms(img, url) {
    const direct = () => { if (!img._gone) img.src = url; };
    try {
      const c = corsOk && await store;
      if (!c) return direct();
      let r = await c.match(url);
      if (!r) {
        const stop = new AbortController(); img._stop = stop;
        try { r = await fetch(url, { signal: stop.signal }); }
        catch (e) { if (img._gone) return; corsOk = false; return direct(); }
        if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) return direct();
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

  // Province, state and country borders: thin light lines with a dark edge, readable on imagery and on grey LiDAR.
  // Natural Earth 1:10m is too coarse for close work, so they stop above zoom 12.
  const BORDER_PANE = 'borderPane', BORDER_MAX_Z = 12;
  let borders = null, showBorders = true;
  try { if (localStorage.getItem('sw.borders') === '0') showBorders = false; } catch (e) {}
  if (!map.getPane(BORDER_PANE)) {
    const bp = map.createPane(BORDER_PANE);
    bp.style.zIndex = '345';
    bp.style.pointerEvents = 'none';
  }
  async function loadBorders() {
    if (borders) return;
    borders = L.layerGroup();
    try {
      const d = await (await fetch(new URL('./borders.json', import.meta.url))).json();
      const renderer = L.canvas({ pane: BORDER_PANE, padding: 0.3 });
      const decode = o => { const out = []; let x = 0, y = 0; for (let i = 0; i < o.length; i += 2) { x += o[i]; y += o[i + 1]; out.push([y / d.scale, x / d.scale]); } return out; };
      const add = (lines, o) => L.polyline(lines, { pane: BORDER_PANE, renderer, interactive: false, smoothFactor: 1.2, ...o }).addTo(borders);
      const prov = d.provinces.map(decode), ctry = d.countries.map(decode);
      add(prov, { color: '#0b1216', weight: 3.6, opacity: 0.6 });
      add(ctry, { color: '#0b1216', weight: 4.8, opacity: 0.6 });
      add(prov, { color: '#ffffff', weight: 1.5, opacity: 0.95 });
      add(ctry, { color: '#ffd27a', weight: 2.2, opacity: 0.95 });
    } catch (e) { console.warn('borders', e); borders = null; }
  }
  async function syncBorders() {
    const want = showBorders && map.getZoom() <= BORDER_MAX_Z;
    if (want && !borders) await loadBorders();
    if (!borders) return;
    if (showBorders && map.getZoom() <= BORDER_MAX_Z) { if (!map.hasLayer(borders)) borders.addTo(map); }
    else if (map.hasLayer(borders)) map.removeLayer(borders);
  }
  map.on('zoomend', syncBorders);
  setTimeout(syncBorders, 0);
  function setBorders(v) {
    showBorders = !!v;
    try { localStorage.setItem('sw.borders', showBorders ? '1' : '0'); } catch (e) {}
    syncBorders();
  }

  function syncLabels() {
    const base = $('basemap')?.value || 'img';
    const satNeedsRef = !lidarActive && (base === 'img' || base === 'dark');
    const want = showLabels && (lidarActive || satNeedsRef);
    if (want) { if (!map.hasLayer(refLayer)) refLayer.addTo(map); }
    else if (map.hasLayer(refLayer)) map.removeLayer(refLayer);
  }
  syncLabels();

  function syncLayers() {
    const isSlope = $('colour')?.value === 'slope';
    const sun = getSun ? getSun() : { az: 315, alt: 45, multi: false };
    const customSun = !!sun.multi || Math.abs((sun.az ?? 315) - 315) > 5 || Math.abs((sun.alt ?? 45) - 45) > 5;
    if (on) {
      if (!map.hasLayer(baseLayer)) baseLayer.addTo(map);
      baseLayer.setOpacity(alpha);
      // Show NRCan 1-2 m fixed-sun WMS in default Hillshade mode; hide in Slope or custom Sun mode so live client shading shows!
      if (!isSlope && !customSun) {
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

  let paintFrame = 0;
  function refresh() {
    if (!on) return;
    syncLayers();
    // Coalesce rapid sun changes and yield between expensive groups of tiles.
    if (paintFrame) cancelAnimationFrame(paintFrame);
    const style = currentStyle();
    const queue = [...activeTiles].filter(([, entry]) => entry.cv._shadeStyle !== style);
    function paint() {
      paintFrame = 0;
      if (!on) return;
      const end = performance.now() + (phone ? 3 : 5);
      while (queue.length) {
        const [key, entry] = queue.shift();
        const rec = demCache.get(key);
        if (rec && activeTiles.get(key) === entry) shadeCanvas(entry.cv, rec, key);
        if (performance.now() >= end) break;
      }
      if (queue.length) paintFrame = requestAnimationFrame(paint);
    }
    if (queue.length) paintFrame = requestAnimationFrame(paint);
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

  return { setOn, setLidarActive, setLabels, syncLabels, setAlpha, refresh, recheck, setCoverage(fn) { isCovered = fn; }, sampleLatLng, loadAt, setBorders, get borders() { return showBorders; }, get on() { return on; }, get labels() { return showLabels; } };
}
