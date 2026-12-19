// ======================================================================
//  Hybrid Public LiDAR 2D Map Layer (src/public-lidar2d.js)
//  Instant base: Mapterhorn CDN Terrarium WebP tiles shaded live on client (Hillshade / Multi-dir / Slope)
//  High-res overlay (z >= 10, Hillshade mode): NRCan CanElevation HRDEM 1-2 m bare-earth WMS (dtm-hillshade)
// ======================================================================
export function createPublicLidar2D({ map, L, $, getSun }) {
  const MAPTERHORN = 'https://tiles.mapterhorn.com';
  const NRCAN_WMS = 'https://datacube.services.geo.ca/ows/elevation';
  const ESRI_REF = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
  const SLOPE_RGB = [[102, 168, 92], [176, 198, 86], [234, 198, 72], [232, 134, 62], [204, 64, 58]];

  let on = false, alpha = 1, lidarActive = false;
  let showLabels = true;
  try { const v = localStorage.getItem('sw.lidLabels'); if (v === '0') showLabels = false; } catch (e) {}
  // LRU cache of decoded elevation Float32Arrays (key: "z/x/y", value: { h, sz, res })
  const demCache = new Map();
  const DEM_MAX = 96;
  const activeTiles = new Map(); // key -> { canvas, z, x, y }

  function putDem(k, v) {
    demCache.delete(k);
    demCache.set(k, v);
    while (demCache.size > DEM_MAX) demCache.delete(demCache.keys().next().value);
  }

  const tileResM = (z, y) => {
    const n = Math.PI - (2 * Math.PI * (y + 0.5)) / (1 << z);
    const lat = Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return (156543.03392 * Math.cos(lat)) / (1 << z);
  };

  function shadeCanvas(cv, rec) {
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
    const inv2d = 1 / (2 * res * (sz / w));
    const scale = sz / w;

    for (let j = 0; j < ht; j++) {
      const r = Math.min(sz - 1, Math.floor(j * scale));
      const r0 = r > 0 ? r - 1 : 0, r1 = r < sz - 1 ? r + 1 : sz - 1;
      for (let i = 0; i < w; i++) {
        const c = Math.min(sz - 1, Math.floor(i * scale));
        const c0 = c > 0 ? c - 1 : 0, c1 = c < sz - 1 ? c + 1 : sz - 1;
        const zL = h[r * sz + c0], zR = h[r * sz + c1];
        const zU = h[r0 * sz + c], zD = h[r1 * sz + c];
        const gx = (zR - zL) * inv2d;
        const gy = (zU - zD) * inv2d;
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
          const deg = Math.atan(Math.hypot(gx, gy)) * 57.29578;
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
  }

  const MapterhornLayer = L.GridLayer.extend({
    createTile(coords, done) {
      const cv = document.createElement('canvas');
      cv.width = 256; cv.height = 256;
      const z = coords.z, x = coords.x, y = coords.y;
      const key = `${z}/${x}/${y}`;
      activeTiles.set(key, { cv, z, x, y });
      const hit = demCache.get(key);
      if (hit) {
        shadeCanvas(cv, hit);
        setTimeout(() => done(null, cv), 0);
        return cv;
      }
      const ctrl = new AbortController();
      cv._abort = ctrl;
      fetch(`${MAPTERHORN}/${key}.webp`, { signal: ctrl.signal })
        .then(r => (r.ok ? r.blob() : null))
        .then(b => (b ? createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }) : null))
        .then(bmp => {
          if (!bmp || ctrl.signal.aborted) { done(null, cv); return; }
          const sz = bmp.width;
          const tmp = document.createElement('canvas');
          tmp.width = sz; tmp.height = sz;
          const tctx = tmp.getContext('2d', { willReadFrequently: true });
          tctx.drawImage(bmp, 0, 0);
          bmp.close && bmp.close();
          const d = tctx.getImageData(0, 0, sz, sz).data;
          const h = new Float32Array(sz * sz);
          for (let i = 0, j = 0; i < h.length; i++, j += 4) {
            h[i] = d[j] * 256 + d[j + 1] + d[j + 2] / 256 - 32768;
          }
          const rec = { h, sz, res: tileResM(z, y) };
          putDem(key, rec);
          if (!ctrl.signal.aborted) shadeCanvas(cv, rec);
          done(null, cv);
        })
        .catch(() => done(null, cv));
      return cv;
    },
  });

  // Dedicated Leaflet pane above satellite tilePane (200) and below overlays (400),
  // so body.lidarMap:not(.lidarBlend) hiding .leaflet-tile-pane never hides Public LiDAR!
  const PANE = 'pubLidarPane';
  if (!map.getPane(PANE)) {
    const p = map.createPane(PANE);
    p.style.zIndex = '250';
    p.style.pointerEvents = 'none';
  }

  const baseLayer = new MapterhornLayer({
    pane: PANE,
    tileSize: 256,
    maxNativeZoom: 12,
    maxZoom: 18,
    minZoom: 2,
    updateWhenZooming: false,
    keepBuffer: 2,
    zIndex: 1,
  });
  baseLayer.on('tileunload', e => {
    if (e.tile && e.tile._abort) e.tile._abort.abort();
    if (e.coords) activeTiles.delete(`${e.coords.z}/${e.coords.x}/${e.coords.y}`);
  });

  // High-res NRCan HRDEM 1-2 m bare-earth hillshade WMS overlay (z >= 10, transparent outside coverage)
  const wmsLayer = L.tileLayer.wms(NRCAN_WMS, {
    pane: PANE,
    layers: 'dtm-hillshade',
    format: 'image/png',
    transparent: true,
    version: '1.3.0',
    minZoom: 10,
    maxZoom: 18,
    tileSize: 512,
    updateWhenIdle: true,
    zIndex: 2,
    attribution: 'NRCan HRDEM · Mapterhorn',
  });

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
    keepBuffer: 2,
    updateWhenZooming: false,
    opacity: 0.92,
  });

  function syncLabels() {
    const want = lidarActive && showLabels;
    if (want) { if (!map.hasLayer(refLayer)) refLayer.addTo(map); }
    else if (map.hasLayer(refLayer)) map.removeLayer(refLayer);
  }

  function syncLayers() {
    const isSlope = $('colour')?.value === 'slope';
    if (on) {
      if (!map.hasLayer(baseLayer)) baseLayer.addTo(map);
      baseLayer.setOpacity(alpha);
      if (!isSlope) {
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

  function refresh() {
    if (!on) return;
    syncLayers();
    for (const [key, entry] of activeTiles) {
      const rec = demCache.get(key);
      if (rec && entry.cv) shadeCanvas(entry.cv, rec);
    }
  }

  // Instant elevation/slope hover sample from cached Mapterhorn tiles when no local LiDAR loaded
  function sampleLatLng(lat, lon) {
    if (!on) return null;
    const z = Math.min(12, Math.max(2, Math.round(map.getZoom())));
    const n = 1 << z;
    const xf = ((lon + 180) / 360) * n;
    const latR = (lat * Math.PI) / 180;
    const yf = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n;
    const tx = Math.floor(xf), ty = Math.floor(yf);
    const rec = demCache.get(`${z}/${tx}/${ty}`);
    if (!rec) return null;
    const { h, sz, res } = rec;
    const c = Math.max(0, Math.min(sz - 1, Math.floor((xf - tx) * sz)));
    const r = Math.max(0, Math.min(sz - 1, Math.floor((yf - ty) * sz)));
    const elev = h[r * sz + c];
    if (!Number.isFinite(elev)) return null;
    const c0 = Math.max(0, c - 1), c1 = Math.min(sz - 1, c + 1);
    const r0 = Math.max(0, r - 1), r1 = Math.min(sz - 1, r + 1);
    const stepM = res * (256 / sz);
    const gx = (h[r * sz + c1] - h[r * sz + c0]) / ((c1 - c0 || 1) * stepM);
    const gy = (h[r0 * sz + c] - h[r1 * sz + c]) / ((r1 - r0 || 1) * stepM);
    const slope = Math.atan(Math.hypot(gx, gy)) * 57.29578;
    const aspect = slope > 0.5 ? (Math.atan2(-gx, -gy) * 180 / Math.PI + 360) % 360 : NaN;
    return { z: elev, slope, aspect, hiRes: false, cell: stepM, public: true };
  }

  function setOn(v) {
    on = !!v;
    syncLayers();
  }

  function setAlpha(v) {
    alpha = Math.max(0.15, Math.min(1, +v || 1));
    if (on) {
      baseLayer.setOpacity(alpha);
      if (map.hasLayer(wmsLayer)) wmsLayer.setOpacity(alpha);
    }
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

  return { setOn, setLidarActive, setLabels, setAlpha, refresh, sampleLatLng, get on() { return on; }, get labels() { return showLabels; } };
}
