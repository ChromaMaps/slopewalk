import 'sw/tiles';   // keeps the start-up order: this file runs right after tiles.js
import * as THREE from 'three';
import { readKml } from '../site-geom.js?v=6';
import { readText, utf8Kml, kmlDoc } from '../read-text.js?v=3';
import { toCsv } from '../table.js?v=3';
import { loadPublicDem, nrcanDown } from '../hrdem.js?v=4';
const VECTOR = /\.(shp|dxf|zip)$/i, BESIDE = /\.(dbf|shx|cpg|prj|sbn|sbx|qix|qmd|qpj)$/i;
const openZips = async (files, z, known) => files.some(f => /\.zip$/i.test(f.name) && !/\.slopewalk\.zip$/i.test(f.name)) ? (await import('../vector-files.js?v=2')).openZips(files, z, known) : files;
import {
  $, TILE_CONCURRENCY, PERF, MAX_TILES, MAX_AREA_TILES, MAX_GRID, defineEPSG, WORK_EPSG, busy, tick, toast, esc, kv, T,
  set_T
} from 'sw/core';
import {
  INDEX, set_INDEX, DEM_RE, walkHandle, runPool, readRastersFast, readHeader, isElevation, elevationCrs, withPrj, prjCodes,
  nameOfFiles, indexEntries, EPOCHS, tilesIn, openDirHandle
} from 'sw/tiles';
import { buildContours, DRAIN, buildMeshAsync } from 'sw/terrain-mesh';
import { CHG, renderInfo, frameOn } from 'sw/change';
import { loadKmz, setWorkCRS, markCoverage, buildOverlay } from 'sw/sites-3d';
import { ll, drawCoverage, drawMini, showLoadedOnMap } from 'sw/map';
import { imgTex, set_imgTex, set_imgFor, set_imgPending } from 'sw/imagery';
import { setMode } from 'sw/view';
import { onNewTerrainForTruck } from 'sw/truck';
import { STREAM } from 'sw/autoload';
import { MP } from 'sw/multiplayer';
import { TOD } from 'sw/sky';
import { WATER } from 'sw/water';
import { PHOTOS, PHOTO_RE } from 'sw/photos';
import { INSTR } from 'sw/instruments';
import { CHG2D, AB_INFRA, SITES_UI } from 'sw/controls-ui';
import { PACK } from 'sw/package';
import { RADIO } from 'sw/start';

// ======================================================================
//  LOADING TERRAIN
// ======================================================================
// ---------- A3: tile cache ----------
// LRU of decoded rasters, keyed by tile (path + size + modified time) and overview level. A cached tile is kept whole,
// so any later window over it (the next auto-load, going back, a different area size at the same level) needs no disk
// read or decode. buildGrid only reads parts inside the load box, so whole tiles mosaic exactly like cropped ones.
// Tiles too big for the budget fall back to the old cropped, uncached read.
const TILECACHE = (() => {
  const map = new Map();               // key -> { data, W, H, bytes }   (Map order = least recently used first)
  let budget = PERF.cacheMB * 2 ** 20, bytes = 0, hits = 0, misses = 0;
  try { const v = localStorage.getItem('sw.tileCache'); if (v != null && ['0', '128', '256', '512', '1024'].includes(v)) budget = +v * 2 ** 20; } catch (e) {}
  const trim = () => { for (const [k, e] of map) { if (bytes <= budget) break; map.delete(k); bytes -= e.bytes; } };
  return {
    get budget() { return budget; },
    setBudgetMB(mb) { budget = mb * 2 ** 20; trim(); try { localStorage.setItem('sw.tileCache', String(mb)); } catch (e) {} if (typeof STREAM !== 'undefined') STREAM.syncCacheBudget(mb); },
    fits(b) { return budget > 0 && b <= budget / 3; },   // one tile may use at most a third of the cache
    get(k) { const e = map.get(k); if (!e) { misses++; return null; } map.delete(k); map.set(k, e); hits++; return e; },
    findTile(baseKey, wantCell) {
      let best = null;
      const pref = baseKey + '|';
      for (const [k, e] of map) {
        if (!k.startsWith(pref) || !e.w) continue;
        if (e.rx <= Math.max(wantCell * 1.05, (e.native || 0) * 1.01) && (!best || e.rx > best.rx)) best = { key: k, entry: e };
      }
      if (!best) return null;
      map.delete(best.key); map.set(best.key, best.entry); hits++;
      return best.entry;
    },
    put(k, e) { if (!this.fits(e.bytes)) return; const o = map.get(k); if (o) { map.delete(k); bytes -= o.bytes; } map.set(k, e); bytes += e.bytes; trim(); },
    clear() { map.clear(); bytes = 0; try { if (DRAIN && DRAIN.clearCache) DRAIN.clearCache(); } catch (e) {} try { if (STREAM) STREAM.clearCache(); } catch (e) {} },
    resetStats() { hits = 0; misses = 0; },
    get stats() { return { n: map.size, mb: bytes / 2 ** 20, hits, misses }; },
  };
})();
$('tileCache').value = String(TILECACHE.budget / 2 ** 20);
$('tileCache').onchange = e => { TILECACHE.setBudgetMB(+e.target.value); renderInfo(); };

// Lightweight GeoTIFF header/IFD metadata cache so repeat window/tier reads skip main-thread GeoTIFF.fromBlob IFD seeks
const TIFF_META = new Map();
const TIFF_META_MAX = 96;
function putTiffMeta(k, v) {
  TIFF_META.delete(k); TIFF_META.set(k, v);
  if (TIFF_META.size > TIFF_META_MAX) TIFF_META.delete(TIFF_META.keys().next().value);
}

// Read one tile for the window [wx0,wy0,wx1,wy1] (null = whole tile); uses the built-in overview level when it's
// coarse enough for the requested cell size (much less to decode). Cached tiles come back whole (see TILECACHE).
async function readTileWindow(file, name, win, wantCell, path, opts) {
  const skipCache = !!(opts && opts.noCache);
  const baseKey = `${path || name}|${file.size}|${file.lastModified}`;
  const fastHit = TILECACHE.findTile(baseKey, wantCell);
  if (fastHit) {
    if (win && (fastHit.x1 <= win[0] || fastHit.x0 >= win[2] || fastHit.y1 <= win[1] || fastHit.y0 >= win[3])) return null;
    return { name, epsg: fastHit.epsg, nd: fastHit.nd, rx: fastHit.rx, ry: fastHit.ry, native: fastHit.native || fastHit.rx,
             w: fastHit.w, h: fastHit.h, data: fastHit.data, cached: true, x0: fastHit.x0, x1: fastHit.x1, y1: fastHit.y1, y0: fastHit.y0 };
  }
  if (typeof DEM_ASCII !== 'undefined' && DEM_ASCII.isAsciiDem(name || file.name)) {
    const rec = await DEM_ASCII.readRaster(file, name || file.name, path);
    if (win && (rec.x1 <= win[0] || rec.x0 >= win[2] || rec.y1 <= win[1] || rec.y0 >= win[3])) return null;
    if (!skipCache && TILECACHE.fits(rec.data.byteLength)) {
      TILECACHE.put(`${baseKey}|0`, { data: rec.data, bytes: rec.data.byteLength, w: rec.w, h: rec.h, x0: rec.x0, x1: rec.x1, y1: rec.y1, y0: rec.y0, rx: rec.rx, ry: rec.ry, nd: null, epsg: rec.epsg, native: rec.native });
    }
    // cached: DEM_ASCII keeps this data for the next reader, so nobody may hand its buffer to a worker
    return { name, epsg: rec.epsg, nd: null, rx: rec.rx, ry: rec.ry, native: rec.native, w: rec.w, h: rec.h, data: rec.data, cached: true, x0: rec.x0, x1: rec.x1, y1: rec.y1, y0: rec.y0 };
  }
  let tm = file.lastModified ? TIFF_META.get(baseKey) : null;
  let img = null;
  if (!tm || (wantCell > tm.baseRes * 1.05 && !tm.ovLoaded)) {
    const tiff = await GeoTIFF.fromBlob(file);
    const base = await tiff.getImage();
    const [ox, oy] = base.getOrigin();
    const [rx0] = base.getResolution();
    const baseRes = Math.abs(rx0);
    const geo = base.getGeoKeys() || {};
    const epsg = geo.ProjectedCSTypeGeoKey || null;
    if (!epsg && geo.GeographicTypeGeoKey) throw new Error(name + ': lat/long CRS — needs a projected CRS in metres.');
    const nd = base.getGDALNoData();
    const bpp0 = base.getBytesPerPixel ? base.getBytesPerPixel() : 4;
    const levels = [{ lvl: 0, W: base.getWidth(), H: base.getHeight(), res: baseRes, bpp: bpp0 }];
    let ovLoaded = false;
    if (wantCell > baseRes * 1.05) {
      const n = await tiff.getImageCount();
      for (let i = 1; i < n; i++) {
        const ov = await tiff.getImage(i);
        const r = baseRes * base.getWidth() / ov.getWidth();
        levels.push({ lvl: i, W: ov.getWidth(), H: ov.getHeight(), res: r, bpp: ov.getBytesPerPixel ? ov.getBytesPerPixel() : bpp0 });
      }
      ovLoaded = true;
    }
    tm = { ox, oy, baseRes, epsg, nd, levels, ovLoaded };
    if (file.lastModified) putTiffMeta(baseKey, tm);
    if (levels.length === 1) img = base;
  } else {
    putTiffMeta(baseKey, tm);
  }
  const { ox, oy, baseRes, epsg, nd, levels } = tm;
  let chosen = levels[0];
  if (wantCell > baseRes * 1.05) {
    for (let i = 1; i < levels.length; i++) {
      if (levels[i].res <= wantCell * 1.01 && levels[i].res > chosen.res) chosen = levels[i];
    }
  }
  const { lvl, W, H, res, bpp } = chosen;
  if (lvl !== 0) img = null;
  let c0 = 0, r0 = 0, c1 = W, r1 = H;
  if (win) {
    c0 = Math.max(0, Math.floor((win[0] - ox) / res)); c1 = Math.min(W, Math.ceil((win[2] - ox) / res));
    r0 = Math.max(0, Math.floor((oy - win[3]) / res)); r1 = Math.min(H, Math.ceil((oy - win[1]) / res));
    if (c1 <= c0 || r1 <= r0) return null;
  }
  const meta = { name, epsg, nd, rx: res, ry: res, native: baseRes };
  const key = `${baseKey}|${lvl}`;
  const whole = (data, cached) => ({ ...meta, w: W, h: H, data, cached, x0: ox, x1: ox + W * res, y1: oy, y0: oy - H * res });
  const hit = TILECACHE.get(key);
  if (hit) return whole(hit.data, true);
  const fullBytes = W * H * bpp;
  const winFrac = ((c1 - c0) * (r1 - r0)) / Math.max(1, W * H);
  // Only decode + cache the full tile when allowed and covering >=35% (or small <=8 MB overview);
  // 2D streaming passes noCache:true so it reads only the needed window without evicting active 3D tiles from TILECACHE.
  if (!skipCache && TILECACHE.fits(fullBytes) && (!win || winFrac >= 0.35 || fullBytes <= 8 * 2 ** 20)) {
    const [data] = await readRastersFast(file, lvl, img, { interleave: false }, path);
    TILECACHE.put(key, { data, bytes: data.byteLength, w: W, h: H, x0: ox, x1: ox + W * res, y1: oy, y0: oy - H * res, rx: res, ry: res, nd, epsg, native: baseRes });
    return whole(data, false);
  }
  const maxSide = opts && opts.maxSide > 0 ? opts.maxSide : 0;
  if (skipCache && !win && maxSide && (W > maxSide || H > maxSide)) {
    const sc = Math.min(maxSide / W, maxSide / H);
    const sw = Math.max(8, Math.round(W * sc)), sh = Math.max(8, Math.round(H * sc));
    const [data] = await readRastersFast(file, lvl, img, { width: sw, height: sh, interleave: false }, path);
    return { ...meta, rx: (W * res) / sw, ry: (H * res) / sh, w: sw, h: sh, data, cached: false,
             x0: ox, x1: ox + W * res, y1: oy, y0: oy - H * res };
  }
  const [data] = await readRastersFast(file, lvl, img, { window: [c0, r0, c1, r1], interleave: false }, path);
  return { ...meta, w: c1 - c0, h: r1 - r0, data, cached: false,
           x0: ox + c0 * res, x1: ox + c1 * res, y1: oy - r0 * res, y0: oy - r1 * res };
}

// Build deferred 3D terrain mesh & scene overlays on demand when leaving 2D-fast mode
async function ensure3DMesh() {
  if (!T || !T.meshDeferred || T._meshBuilding) return;
  const myT = T;
  myT._meshBuilding = true;
  busy('Building 3D terrain…');
  try {
    await buildMeshAsync();
    if (T !== myT) return;
    myT.meshDeferred = false;
    showTerrainUI();
    frameOn(myT.center[0], myT.center[1], myT.radius, myT.focusPending);
    buildOverlay();
    buildContours();
    TOD.refresh(); WATER.refresh(); MP.onTerrain();
    try { AB_INFRA.onTerrain(); } catch (e) {}
    if (typeof STREAM !== 'undefined') STREAM.onTerrainLoaded();
    if (typeof RADIO !== 'undefined') RADIO.onTerrainLoaded();
  } finally {
    myT._meshBuilding = false;
    busy(null);
  }
}

// Public HRDEM / MRDEM / global terrain fallback (bridged from Terraform cog-lite)
async function loadPublicArea(lat, lon, R, focus, keep) {
  if (loading) { toast('Still loading — one moment.', 1500); return false; }
  const t0 = performance.now();
  loading = true;
  try {
    busy('Checking public HRDEM…'); await tick();
    const res = await loadPublicDem({
      lat, lon, radius: R,
      targetEpsg: INDEX ? WORK_EPSG : null,
      maxGrid: Math.min(1024, MAX_GRID),
      onStatus: m => busy(m),
    });
    if (!INDEX) {
      defineEPSG(res.epsg);
      setWorkCRS(res.epsg, true);
    }
    busy('Building terrain…'); await tick();
    finishGrid(res.H, res.nx, res.ny, res.cell, res.box, {
      tiles: res.tiles, epsg: res.epsg, native: res.native, srcRes: res.srcRes,
    });
    T.isPublic = true;
    T.publicSource = res.source;
    T.auto = false;
    await buildMeshAsync();
    T.loadMs = performance.now() - t0;
    T.center = [(res.box[0] + res.box[2]) / 2, (res.box[1] + res.box[3]) / 2];
    T.radius = Math.max(res.box[2] - res.box[0], res.box[3] - res.box[1]) / 2;
    T.meshDeferred = false; T.focusPending = false;
    renderInfo();
    if (keep) keep();
    else { showTerrainUI(); frameOn(T.center[0], T.center[1], T.radius, focus); }
    buildOverlay();
    buildContours();
    drawMini();
    showLoadedOnMap();
    TOD.refresh(); WATER.refresh(); MP.onTerrain();
    try { AB_INFRA.onTerrain(); } catch (e) {}
    if (typeof STREAM !== 'undefined') STREAM.onTerrainLoaded();
    if (typeof RADIO !== 'undefined') RADIO.onTerrainLoaded();
    if (nrcanDown()) toast(`NRCan's 1–2 m LiDAR is not answering. Showing ${res.source}.`, 5000);
    else toast(res.source, 2400);
    return true;
  } catch (err) {
    console.error('Public HRDEM load failed:', err);
    toast('Could not load public terrain: ' + err.message, 6000);
    return false;
  } finally {
    busy(null); loading = false;
  }
}

// Load LiDAR around a point (from a site click, the minimap, or "Load around view")
let loading = false, T_cacheLast = null;
async function loadArea(E, N, R, focus, keep, customWin, opts) {
  const fast2D = !!(opts && opts.fast2D);
  const win = customWin ? [Math.min(customWin[0], customWin[2]), Math.min(customWin[1], customWin[3]), Math.max(customWin[0], customWin[2]), Math.max(customWin[1], customWin[3])] : [E - R, N - R, E + R, N + R];
  if (customWin) { E = (win[0] + win[2]) / 2; N = (win[1] + win[3]) / 2; R = Math.max(win[2] - win[0], win[3] - win[1]) / 2; }
  if (!INDEX) {
    if (fast2D) return toast('Open your local LiDAR folder for 2D raster view.');
    const [lat, lon] = ll(E, N);
    return loadPublicArea(lat, lon, R, focus, keep);
  }
  if (loading) { toast('Still loading — one moment.', 1500); return false; }
  let tiles = tilesIn(...win);
  if (!tiles.length) {
    if (fast2D) return toast('No local LiDAR tiles cover this location.');
    const [lat, lon] = ll(E, N);
    return loadPublicArea(lat, lon, R, focus, keep);
  }
  if (tiles.length > MAX_AREA_TILES) {
    toast(`Area needs ${tiles.length} tiles; loading the nearest ${MAX_AREA_TILES}. Use a smaller area.`);
    tiles.sort((a, b) => Math.hypot((a.x0 + a.x1) / 2 - E, (a.y0 + a.y1) / 2 - N) - Math.hypot((b.x0 + b.x1) / 2 - E, (b.y0 + b.y1) / 2 - N));
    tiles = tiles.slice(0, MAX_AREA_TILES);
  }
  const side = Math.max(win[2] - win[0], win[3] - win[1]);
  const wantCell = Math.max(0.5, side / MAX_GRID);
  const t0 = performance.now();
  let noLocalData = false;
  loading = true;
  try {
    const parts = [], bad = [];
    TILECACHE.resetStats();
    let done = 0;
    busy(`Loading LiDAR (0/${tiles.length})…`); await tick();
    const tileConc = TILE_CONCURRENCY;
    await runPool(tiles, tileConc, async tile => {
      try {
        const p = await readTileWindow(await tile.getFile(), tile.name, win, wantCell, tile.path);
        if (p) parts.push(p);
      } catch (err) { console.warn('Skipped', tile.name, err); bad.push(tile.name); }
      done++;
      busy(`Loading LiDAR (${done}/${tiles.length})…`);
    });
    if (!parts.length) throw new Error(bad.length ? `Could not read ${bad.join(', ')}` : 'Tiles were found by name but do not overlap this location.');
    if (bad.length) toast(`Skipped ${bad.length} unreadable tile${bad.length > 1 ? 's' : ''}: ${bad.slice(0, 3).join(', ')}${bad.length > 3 ? '…' : ''}`, 7000);
    busy('Building terrain…'); await tick();
    await buildGrid(parts, win);
    if (!fast2D) await buildMeshAsync();
    const cs = TILECACHE.stats; T_cacheLast = { hits: cs.hits, n: cs.hits + cs.misses };
    T.loadMs = performance.now() - t0;
    T.center = [E, N]; T.radius = R; T.auto = true;      // from the folder index: neighbours can be auto-loaded
    T.meshDeferred = fast2D; T.focusPending = !!focus;
    renderInfo();
    if (fast2D) {
      drawMini();
      showLoadedOnMap();
    } else {
      if (keep) keep();
      else { showTerrainUI(); frameOn(E, N, R, focus); }
      buildOverlay();
      buildContours();
      drawMini();
      showLoadedOnMap();
      TOD.refresh(); WATER.refresh(); MP.onTerrain();
      try { AB_INFRA.onTerrain(); } catch (e) {}
      if (typeof STREAM !== 'undefined') STREAM.onTerrainLoaded();
      if (typeof RADIO !== 'undefined') RADIO.onTerrainLoaded();
    }
    return true;
  } catch (err) {
    if (!fast2D && /No valid elevation cells/.test(err.message || '')) {
      noLocalData = true;
    } else {
      console.error(err); toast('Could not load: ' + err.message, 7000); return false;
    }
  } finally { busy(null); loading = false; }
  if (noLocalData) {
    toast('Local LiDAR has no elevation data here — loading public HRDEM…', 2600);
    const [lat, lon] = ll(E, N);
    return loadPublicArea(lat, lon, R, focus, keep);
  }
  return false;
}

// Manual: open/drop CSV, KMZ, KML or GeoTIFFs anywhere on the page (3D view or 2D map)
$('openFiles').onclick = () => $('fileIn').click();
$('fileIn').onchange = async e => {
  const fs = [...e.target.files]; e.target.value = '';
  if (!fs.length) return;
  const opened = await openZips(fs, JSZip, DEM_RE);
  if (INDEX && typeof CHG !== 'undefined') {
    if (await CHG.loadFiles(opened, { keepColour: true })) toast(`Added ${opened.length} LiDAR file${opened.length === 1 ? '' : 's'}`, 2400);
  } else {
    loadFiles(opened);
  }
};
let dragDepth = 0;
const hasDropFiles = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
addEventListener('dragenter', e => { if (!hasDropFiles(e)) return; e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); }, true);
addEventListener('dragover', e => { if (!hasDropFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; document.body.classList.add('dragging'); }, true);
addEventListener('dragleave', e => { if (!hasDropFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); }, true);
const isPhoto = n => PHOTO_RE.test(n) || /\.hei[cf]$/i.test(n);      // HEIC gets a clear message
async function handleDropSiteOrInstr(file, append, handle) {
  const isKmz = /\.kmz$/i.test(file.name), isKml = /\.kml$/i.test(file.name), isCsv = /\.(csv|tsv|txt|xls[xm])$/i.test(file.name);
  const instrRe = /\b(saa|shape\s*accel|inclinometer|standpipe|water\s*level|piezometer|vwp|survey\s*pin|saa[-_\s]?\d|si[-_\s]?\d|wl[-_\s]?\d)\b/i;
  if (isCsv) {
    let doc = null;
    try {
      busy('Reading ' + file.name + '…'); await tick();
      const { openTable } = await import('../site-file.js?v=4');
      doc = await openTable(file, JSZip);
      if (INSTR.fitsRows(doc.rows)) {
        busy(null);
        INSTR.build(doc.kind === 'csv' ? doc.raw : toCsv(doc.rows), file.name);
        return;
      }
    } catch (_) {}
    busy(null);
    if (typeof SITES_UI !== 'undefined' && SITES_UI) return SITES_UI.loadFile(file, { append, handle, ...(doc && { doc }) });
    return loadKmz(file);
  }
  let kml = null;
  if ((isKmz || isKml) && typeof INSTR !== 'undefined') {
    try {
      busy('Reading ' + file.name + '…'); await tick();
      kml = await readKml(await utf8Kml(file), JSZip);
      const kmlTxt = kml?.text;
      if (kmlTxt) {
        const doc = kmlDoc(kmlTxt);
        const pms = [...doc.getElementsByTagNameNS('*', 'Placemark')];
        const instrRows = [];
        let nonInstrCount = 0;
        for (const pm of pms) {
          const nm = (pm.getElementsByTagNameNS('*', 'name')[0]?.textContent || '').trim();
          const desc = (pm.getElementsByTagNameNS('*', 'description')[0]?.textContent || '').replace(/<[^>]+>/g, ' ').trim();
          let folder = '';
          for (let p = pm.parentElement; p; p = p.parentElement) if (p.localName === 'Folder') { folder += ' ' + (p.children[0]?.localName === 'name' ? p.children[0].textContent : ''); }
          const ptEl = pm.getElementsByTagNameNS('*', 'Point')[0];
          const hasPolyOrLine = !!(pm.getElementsByTagNameNS('*', 'Polygon')[0] || pm.getElementsByTagNameNS('*', 'LineString')[0]);
          const hay = `${nm} ${desc.length < 40 ? desc : ''} ${folder}`;      // a longer note may only mention one
          if (ptEl && !hasPolyOrLine && instrRe.test(hay)) {
            const c = (ptEl.getElementsByTagNameNS('*', 'coordinates')[0]?.textContent || '').trim().split(/\s+/)[0]?.split(',').map(Number);
            if (c && c.length >= 2 && isFinite(c[0]) && isFinite(c[1])) {
              const kind = /saa|shape\s*accel/i.test(hay) ? 'SAA' : /water\s*level|standpipe|wl[-_\s]?\d/i.test(hay) ? 'Water level' : /survey\s*pin/i.test(hay) ? 'Survey Pin' : /vwp|piezo/i.test(hay) ? 'VWP' : 'SI';
              const q = s => '"' + String(s).replace(/"/g, '""') + '"';
              instrRows.push(`${q(nm || kind)},${c[0]},${c[1]},${q(kind)}`);
              continue;
            }
          }
          nonInstrCount++;
        }
        if (instrRows.length) INSTR.build('name,longitude,latitude,type\n' + instrRows.join('\n'), file.name);
        if (!nonInstrCount && instrRows.length) { busy(null); return; }
      }
    } catch (_) {}
    busy(null);
  }
  if (typeof SITES_UI !== 'undefined' && SITES_UI) return SITES_UI.loadFile(file, { append, handle, ...(kml && { kml }) });
  return loadKmz(file);
}
async function walkWebkitEntry(entry, prefix, out) {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej));
    out.push({ name: file.name, path: prefix + file.name, file, getFile: async () => file });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    while (true) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const ch of batch) await walkWebkitEntry(ch, prefix + entry.name + '/', out);
    }
  }
}
addEventListener('drop', async e => {
  if (!hasDropFiles(e)) return;
  e.preventDefault(); e.stopPropagation();
  dragDepth = 0; document.body.classList.remove('dragging');
  const items = [...(e.dataTransfer.items || [])];
  let plainFiles = [...(e.dataTransfer.files || [])];

  const dirHandles = [], webkitDirs = [], handles = new Map();      // handles: file name → handle, to reopen a package later and to save edits back into a table
  // The browser empties the drop as soon as this function waits for anything, so everything is asked for first
  const asked = items.filter(it => it.kind === 'file').map(it => ({ entry: it.webkitGetAsEntry?.(), handle: it.getAsFileSystemHandle?.().catch(() => null) }));
  for (const a of asked) {
    const h = await a.handle;
    if (h?.kind === 'directory') dirHandles.push(h); else if (h) handles.set(h.name, h); else if (a.entry?.isDirectory) webkitDirs.push(a.entry);
  }

  await takeDrop(dirHandles, webkitDirs, plainFiles, handles);
}, true);
// The File menu of the Layers panel: the same as a drop, picked in a window
async function openAny(what) {
  try {
    if (what === 'folder') { if (!window.showDirectoryPicker) return $('openFolder').click(); return await takeDrop([await showDirectoryPicker({ id: 'slopewalk-open' })], [], [], new Map()); }
    if (window.showOpenFilePicker) { const hs = await showOpenFilePicker({ id: 'slopewalk-open', multiple: true }); return await takeDrop([], [], await Promise.all(hs.map(h => h.getFile())), new Map(hs.map(h => [h.name, h]))); }
  } catch (e) { if (e.name === 'AbortError') return; if (e.name !== 'SecurityError') return toast('Could not open: ' + e.message, 5000); }
  const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.onchange = () => takeDrop([], [], [...i.files], new Map()); i.click();
}
async function takeDrop(dirHandles, webkitDirs, plainFiles, handles) {
  // 1) Folders first (modern FileSystemDirectoryHandle, with webkitGetAsEntry fallback)
  for (const dir of dirHandles) {
    const tifEntries = [];
    await walkHandle(dir, '', tifEntries);
    if (tifEntries.length) {
      if (!INDEX) {
        await openDirHandle(dir);
      } else if (typeof CHG !== 'undefined') {
        kv.set('cmpDir', dir).catch(() => {});
        if (!await CHG.openHandle(dir, { keepColour: true })) continue;
        toast(EPOCHS.list.length >= 3 ? `Added “${dir.name}” (${EPOCHS.list.length} LiDAR sets)` : `Added “${dir.name}” (ready for Change / Swipe)`, 2600);
      }
      continue;
    }
    // Check if dropped folder holds JPEG field photos
    const jpgs = [], shapes = [], lists = [];
    const walkJpg = async (d, at) => {
      for await (const [n, h] of d.entries()) {
        if (h.kind === 'directory') await walkJpg(h, at + n + '/');
        else if (isPhoto(n)) { const f = await h.getFile(); f._path = at + n; jpgs.push(f); }      // the path holds the year and the site
        else if (/\.(shp|dbf|prj|cpg|dxf)$/i.test(n)) shapes.push(await h.getFile());
        else if (/\.(km[lz]|csv|tsv|xls[xm])$/i.test(n) && !/^[~.]/.test(n)) lists.push(h);
      }
    };
    try { await walkJpg(dir, dir.name + '/'); } catch (_) {}
    if (shapes.some(f => VECTOR.test(f.name))) { await SITES_UI.loadVectors(shapes, { append: true }); if (!jpgs.length) continue; }
    if (jpgs.length && typeof PHOTOS !== 'undefined' && PHOTOS.loadFiles) {
      await PHOTOS.loadFiles(jpgs);
      continue;
    }
    if (lists.length) { for (const h of lists.slice(0, 30)) await handleDropSiteOrInstr(await h.getFile(), true, h); if (lists.length > 30) toast(`“${dir.name}” holds ${lists.length} site files. The first 30 were added.`, 5000); continue; }      // a folder of site lists: each is a layer
    toast(`Nothing SlopeWalk can open was found in “${dir.name}”`, 2600);
  }

  for (const ent of webkitDirs) {
    busy(`Scanning “${ent.name}”…`); await tick();
    const allEnt = [];
    try { await walkWebkitEntry(ent, '', allEnt); } catch (_) {}
    busy(null);
    const tifs = allEnt.filter(x => DEM_RE.test(x.name));
    withPrj(tifs, allEnt);
    if (tifs.length) {
      if (!INDEX) {
        try { await indexEntries(tifs, ent.name); }
        catch (err) { busy(null); toast(err.message, 8500); return; }
      }
      else if (typeof CHG !== 'undefined') {
        if (!await CHG.takeEntries(tifs, ent.name, { keepColour: true })) continue;
        toast(EPOCHS.list.length >= 3 ? `Added “${ent.name}” (${EPOCHS.list.length} LiDAR sets)` : `Added “${ent.name}” (ready for Change / Swipe)`, 2600);
      }
      continue;
    }
    const shapes = allEnt.map(x => x.file).filter(f => /\.(shp|dbf|prj|cpg|dxf)$/i.test(f.name)); if (shapes.some(f => VECTOR.test(f.name))) await SITES_UI.loadVectors(shapes, { append: true });
    const jpgs = allEnt.filter(x => isPhoto(x.name)).map(x => { x.file._path = x.path; return x.file; });
    if (jpgs.length && typeof PHOTOS !== 'undefined' && PHOTOS.loadFiles) {
      await PHOTOS.loadFiles(jpgs);
      continue;
    }
  }
  // Files dropped together with a folder are read too. The browser lists the folders among them.
  plainFiles = await openZips(plainFiles, JSZip, /\.(tiff?|asc|xyz|km[lz]|csv|tsv|xls[xm]|jpe?g)$/i);
  for (const d of [...dirHandles, ...webkitDirs]) { const k = plainFiles.findIndex(f => f.name === d.name); if (k >= 0) plainFiles.splice(k, 1); }

  for (const f of plainFiles) if (PACK.RE.test(f.name)) await PACK.open(f, handles.get(f.name));
  // 2) Dropped individual/multiple files: KMZ/KML/CSV, GeoTIFFs (1st = Primary, 2nd = auto Change Detection), or JPEGs
  const siteFiles = plainFiles.filter(f => /\.(km[lz]|csv|tsv|txt|xls[xm]?)$/i.test(f.name));
  if (siteFiles.length) {
    for (let i = 0; i < siteFiles.length; i++) await handleDropSiteOrInstr(siteFiles[i], true, handles.get(siteFiles[i].name));
  }
  const vec = plainFiles.filter(f => VECTOR.test(f.name)), beside = plainFiles.filter(f => BESIDE.test(f.name) && (vec.length || !/\.prj$/i.test(f.name)));
  if (vec.length || beside.length) await SITES_UI.loadVectors([...vec, ...beside], { append: true });
  const tifs = withPrj(plainFiles.filter(f => DEM_RE.test(f.name)), plainFiles);
  if (tifs.length) {
    if (!INDEX) await loadFiles(tifs);
    else if (typeof CHG !== 'undefined') {
      if (!await CHG.loadFiles([...tifs, ...tifs._prjs], { keepColour: true })) return;
      toast(`Added ${tifs.length} LiDAR tile${tifs.length > 1 ? 's' : ''} (ready for Change / Swipe)`, 2600);
    }
  }
  const jpgs = plainFiles.filter(f => isPhoto(f.name));
  if (jpgs.length && typeof PHOTOS !== 'undefined' && PHOTOS.loadFiles) {
    await PHOTOS.loadFiles(jpgs);
  }
  const other = plainFiles.filter(f => !PACK.RE.test(f.name) && !siteFiles.includes(f) && !vec.includes(f) && !beside.includes(f) && !(vec.length && /\.xml$/i.test(f.name)) && !DEM_RE.test(f.name) && !isPhoto(f.name) && !(tifs.length && /\.(prj|tfw|xml|ovr)$/i.test(f.name)));
  if (other.length) toast(`Cannot open ${other.length === 1 ? `“${other[0].name}”` : `${other.length} of these files`}. SlopeWalk reads GeoTIFF, ASC, XYZ, KMZ, KML, shapefiles, DXF, CSV, Excel, JPEG and .swp files.${other.some(f => /\.dwg$/i.test(f.name)) ? ' Save a DWG as DXF first.' : ''}`, 6000);
}
async function loadFiles(files) {
  if (loading) return toast('Still loading — one moment.', 1500);
  const projections = files._prjs || files.filter(f => /\.prj$/i.test(f.name));
  files = files.filter(f => DEM_RE.test(f.name));
  if (!files.length) return toast('Choose at least one elevation file.');
  if (files.length <= MAX_TILES) {                             // pictures among the tiles are left out
    const bad = new Map(); await Promise.all(files.map(f => isElevation(f).catch(err => bad.set(f, err))));
    if (bad.size) { const [err] = bad.values(); toast(err.message, 7000); files = files.filter(f => !bad.has(f)); if (!files.length) return; }
  }
  // Too many to open as one area: index them, as with a folder, and open areas from the map
  if (files.length > MAX_TILES) {
    try { await indexEntries(withPrj(files.map(f => ({ name: f.name, path: f.webkitRelativePath || f.name, file: f, getFile: async () => f })), projections), nameOfFiles(files)); }
    catch (err) { busy(null); toast(err.message, 8500); }
    return;
  }
  if (loading) return toast('Still loading — one moment.', 1500);
  const t0 = performance.now();
  loading = true;
  try {
    const parts = [], bad = [];
    let box = null;
    const codes = await prjCodes({_prjs: projections});
    let hb = [Infinity, Infinity, -Infinity, -Infinity];
    await runPool(files, 8, async f => {
      try { const h = await readHeader({ getFile: async () => f }); if (h.epsg) codes.push(h.epsg); hb = [Math.min(hb[0], h.x0), Math.min(hb[1], h.y0), Math.max(hb[2], h.x1), Math.max(hb[3], h.y1)]; } catch (e) {}
    });
    elevationCrs(codes);
    const wantCell = isFinite(hb[0]) ? Math.max(0.5, Math.max(hb[2] - hb[0], hb[3] - hb[1]) / MAX_GRID) : 0.5;
    let done = 0;
    busy(`Reading LiDAR (0/${files.length})…`); await tick();
    const tileConc = TILE_CONCURRENCY;
    await runPool(files, tileConc, async f => {
      try { const p = await readTileWindow(f, f.name, null, wantCell); if (p) { p.file = f; parts.push(p); } }
      catch (err) { console.warn('Skipped', f.name, err); bad.push([f.name, err]); }
      done++;
      busy(`Reading LiDAR (${done}/${files.length})…`);
    });
    if (!parts.length) throw bad[0]?.[1] || Error('No readable LiDAR tiles.');
    const epsg = elevationCrs([...codes, ...parts.map(p => p.epsg)]);
    if (epsg) setWorkCRS(epsg, true);
    else toast('No CRS found. Assuming EPSG:' + WORK_EPSG + '. Verify the coordinates before use.', 7000);
    box = [Math.min(...parts.map(p => p.x0)), Math.min(...parts.map(p => p.y0)), Math.max(...parts.map(p => p.x1)), Math.max(...parts.map(p => p.y1))];
    // Register single/multi-file loads into INDEX + EPOCHS so Layers & Multi-Epoch Change work identically to folder drops
    const idxTiles = parts.map(p => {
      const f = p.file;
      return { name: p.name, path: f.webkitRelativePath || p.name, getFile: async () => f, x0: p.x0, y0: p.y0, x1: p.x1, y1: p.y1 };
    });
    const grid = new Map();
    idxTiles._prjs = projections;
    for (const t of idxTiles) for (let e = Math.floor(t.x0 / 1000); e < Math.ceil(t.x1 / 1000); e++)
      for (let n = Math.floor(t.y0 / 1000); n < Math.ceil(t.y1 / 1000); n++) {
        const k = e + ',' + n; (grid.get(k) || grid.set(k, []).get(k)).push(t);
      }
    TILECACHE.clear();
    if (typeof CHG2D !== 'undefined') CHG2D?.clear();
    const lbl = nameOfFiles(files);
    set_INDEX({ label: lbl, epsg: WORK_EPSG, tiles: idxTiles, bounds: { x0: box[0], y0: box[1], x1: box[2], y1: box[3] }, grid });
    if (typeof EPOCHS !== 'undefined') EPOCHS.registerPrimary(INDEX, idxTiles);
    $('idxStat').innerHTML = `<b>${idxTiles.length.toLocaleString()}</b> tile${idxTiles.length === 1 ? '' : 's'} · ${esc(lbl)} · EPSG:${WORK_EPSG}`;
    markCoverage(); drawCoverage();
    busy('Building terrain…'); await tick();
    await buildGrid(parts, box);
    await buildMeshAsync();
    T.loadMs = performance.now() - t0;
    T.center = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]; T.radius = Math.max(box[2] - box[0], box[3] - box[1]) / 2;
    renderInfo(); showTerrainUI();
    frameOn(T.center[0], T.center[1], T.radius);
    if (bad.length) toast(`Skipped ${bad.length} unreadable tile${bad.length > 1 ? 's' : ''}: ${bad.slice(0, 3).map(b => b[0]).join(', ')}${bad.length > 3 ? '…' : ''}`, 7000);
    buildOverlay(); buildContours(); drawMini(); showLoadedOnMap(); TOD.refresh(); WATER.refresh(); MP.onTerrain();
    try { AB_INFRA.onTerrain(); } catch (e) {}
    if (typeof STREAM !== 'undefined') STREAM.onTerrainLoaded();
    if (typeof RADIO !== 'undefined') RADIO.onTerrainLoaded();
  } catch (err) { console.error(err); toast('Could not load: ' + err.message, 7000); }
  finally { busy(null); loading = false; }
}

function showTerrainUI() {
  $('empty').classList.add('hidden');
  for (const id of ['bar', 'info', 'read', 'help']) $(id).classList.remove('hidden');
  $('loadHere').disabled = !INDEX;
  setMode('orbit', null, true);
}

// Mosaic parts into one regular grid over box [x0,y0,x1,y1] with exact-centre bilinear resampling (eliminates nearest-neighbour banding on slopes)
async function buildGrid(parts, box) {
  let rested = performance.now();
  // Tiles finish reading in any order. Where they overlap the last one wins, so use a fixed order.
  parts.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  elevationCrs([WORK_EPSG, ...parts.map(p => p.epsg)]);
  const [x0, y0, x1, y1] = box;
  const native = Math.min(...parts.map(t => t.rx));
  const cell = Math.max(native, (x1 - x0) / MAX_GRID, (y1 - y0) / MAX_GRID);
  const nx = Math.max(2, Math.round((x1 - x0) / cell)), ny = Math.max(2, Math.round((y1 - y0) / cell));
  const H = new Float32Array(nx * ny).fill(NaN);
  for (const t of parts) {
    const ndv = t.nd == null ? null : Number(t.nd), data = t.data, tw = t.w, th = t.h;
    const c0 = Math.max(0, Math.floor((t.x0 - x0) / cell)), c1 = Math.min(nx, Math.ceil((t.x1 - x0) / cell));
    const r0 = Math.max(0, Math.floor((y1 - t.y1) / cell)), r1 = Math.min(ny, Math.ceil((y1 - t.y0) / cell));
    if (c1 <= c0 || r1 <= r0) { t.data = null; continue; }
    // Fast path 1: exact 1:1 grid-aligned tile copy (e.g. 1 m tile into 1 m grid, 0.5 m into 0.5 m)
    const sameRes = Math.abs(t.rx - cell) <= cell * 1e-4 && Math.abs(t.ry - cell) <= cell * 1e-4;
    const fx0 = (x0 + (c0 + 0.5) * cell - t.x0) / t.rx - 0.5;
    const fy0 = (t.y1 - (y1 - (r0 + 0.5) * cell)) / t.ry - 0.5;
    const sc0 = Math.round(fx0), sr0 = Math.round(fy0);
    if (sameRes && Math.abs(fx0 - sc0) < 0.01 && Math.abs(fy0 - sr0) < 0.01) {
      const rStart = Math.max(r0, r0 - sr0), rEnd = Math.min(r1, r0 + th - sr0);
      const cStart = Math.max(c0, c0 - sc0), cEnd = Math.min(c1, c0 + tw - sc0);
      const dc = sc0 - c0, dr = sr0 - r0;
      for (let r = rStart; r < rEnd; r++) {
        const sRow = (r + dr) * tw + dc, dRow = r * nx;
        for (let c = cStart; c < cEnd; c++) {
          const v = data[sRow + c];
          if (v !== ndv && v > -1000 && v === v) H[dRow + c] = v;
        }
      }
      t.data = null;
      continue;
    }
    // Coarse grids average four points per cell. Work out each column's and row's place in the tile once.
    const super2 = cell >= t.rx * 1.8, q = cell * 0.25;
    const place = (n, from, at, size) => {
      const first = new Int32Array(n), frac = new Float64Array(n), near = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        const f = at(from + i);
        first[i] = f < -0.5 || f > size - 0.5 ? -1 : Math.max(0, Math.min(size - 2, Math.floor(f)));
        frac[i] = f - first[i];
        near[i] = Math.max(0, Math.min(size - 1, Math.round(f)));
      }
      return { first, frac, near };
    };
    if (!super2) {
      // Fast path 2: hoisted single-sample bilinear interpolation (no inner shift loops or accumulator)
      const C = place(c1 - c0, c0, c => (x0 + (c + 0.5) * cell - t.x0) / t.rx - 0.5, tw);
      const R = place(r1 - r0, r0, r => (t.y1 - (y1 - (r + 0.5) * cell)) / t.ry - 0.5, th);
      const rFirst = R.first, rFrac = R.frac, rNear = R.near;
      const cFirst = C.first, cFrac = C.frac, cNear = C.near;
      for (let r = r0; r < r1; r++) {
        if ((r & 255) === 255 && performance.now() - rested > 40) { await tick(); rested = performance.now(); }
        const j = r - r0, fr = rFirst[j];
        if (fr < 0) continue;
        const w = rFrac[j], wOk = w >= 0 && w <= 1, omw = 1 - w;
        const rowA = fr * tw, rowN = rNear[j] * tw, dRow = r * nx;
        for (let c = c0; c < c1; c++) {
          const i = c - c0, fc = cFirst[i];
          if (fc < 0) continue;
          const u = cFrac[i];
          if (wOk && u >= 0 && u <= 1) {
            const at = rowA + fc, a = data[at], b = data[at + 1], d = data[at + tw], e = data[at + tw + 1];
            if (a !== ndv && b !== ndv && d !== ndv && e !== ndv && a > -1000 && b > -1000 && d > -1000 && e > -1000) {
              H[dRow + c] = (a * (1 - u) + b * u) * omw + (d * (1 - u) + e * u) * w;
              continue;
            }
          }
          const v = data[rowN + cNear[i]];
          if (v !== ndv && v > -1000 && v === v) H[dRow + c] = v;
        }
      }
      t.data = null;
      continue;
    }
    const shifts = [-q, q];
    const cols = shifts.map(d => place(c1 - c0, c0, c => (x0 + (c + 0.5) * cell + d - t.x0) / t.rx - 0.5, tw));
    const rows = shifts.map(d => place(r1 - r0, r0, r => (t.y1 - (y1 - (r + 0.5) * cell + d)) / t.ry - 0.5, th));
    for (let r = r0; r < r1; r++) {
      if ((r & 127) === 127 && performance.now() - rested > 40) { await tick(); rested = performance.now(); }
      for (let c = c0; c < c1; c++) {
        let sum = 0, k = 0;
        for (const R of rows) {
          const j = r - r0, fr = R.first[j]; if (fr < 0) continue;
          const w = R.frac[j], wOk = w >= 0 && w <= 1;
          for (const C of cols) {
            const i = c - c0, fc = C.first[i]; if (fc < 0) continue;
            const u = C.frac[i];
            if (wOk && u >= 0 && u <= 1) {
              const at = fr * tw + fc, a = data[at], b = data[at + 1], d = data[at + tw], e = data[at + tw + 1];
              if (a !== ndv && b !== ndv && d !== ndv && e !== ndv && a > -1000 && b > -1000 && d > -1000 && e > -1000) {
                sum += (a * (1 - u) + b * u) * (1 - w) + (d * (1 - u) + e * u) * w; k++;
                continue;
              }
            }
            const v = data[R.near[j] * tw + C.near[i]];
            if (v !== ndv && v > -1000) { sum += v; k++; }
          }
        }
        if (k) H[r * nx + c] = k === 1 ? sum : sum / k;
      }
    }
    t.data = null;
  }
  const epsgs = [...new Set(parts.map(p => p.epsg))].filter(Boolean);
  finishGrid(H, nx, ny, cell, box, { tiles: parts.map(t => t.name), epsg: epsgs.join(', ') || WORK_EPSG, native: Math.min(...parts.map(p => p.native)), srcRes: native });
}
// Compute full GX/GY gradient arrays lazily on first direct access (DRAIN / CHG / sync fallback);
// single-point queries (hover, truck, snow, ID3D) use O(1) gradAt(E, N) and avoid the 50 MB allocation & stall.
function ensureGradients(t) {
  if (t._GX && t._GY) return;
  const { H, nx, ny, cell } = t;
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
  t._GX = GX; t._GY = GY;
}
// Terrain from a finished height grid (row 0 = north). Used by tile loads and by area packages (no LiDAR needed).
function finishGrid(H, nx, ny, cell, box, meta) {
  const [x0, y0, x1, y1] = box;
  let zmin = Infinity, zmax = -Infinity, valid = 0;
  for (let i = 0; i < H.length; i++) { const v = H[i]; if (v === v) { valid++; if (v < zmin) zmin = v; if (v > zmax) zmax = v; } }
  if (!valid) throw new Error('No valid elevation cells (all nodata?).');

  if (imgTex) { imgTex.dispose(); set_imgTex(null); set_imgFor(null); }
  set_imgPending(null);
  DRAIN.cancel();                 // a drainage job for the old terrain is now useless
  if (typeof CHG !== 'undefined' && CHG.clearProbe) CHG.clearProbe();
  WATER.clear();              // it held a reference to the previous terrain (≈100–250 MB)
  onNewTerrainForTruck();
  const t = { x0, x1, y0, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, cell, nx, ny, H, _GX: null, _GY: null, HS: null, hsKey: '', curv: {}, zmin, zmax, z0: zmin,
        valid, tiles: meta.tiles, epsg: meta.epsg, native: meta.native, srcRes: meta.srcRes };
  Object.defineProperty(t, 'GX', { enumerable: true, configurable: true, get() { ensureGradients(this); return this._GX; } });
  Object.defineProperty(t, 'GY', { enumerable: true, configurable: true, get() { ensureGradients(this); return this._GY; } });
  set_T(t);
}

// O(1) central-difference gradient at (E, N) without forcing full-grid GX/GY allocation
function gradAt(E, N) {
  if (!T) return [NaN, NaN];
  if (typeof STREAM !== 'undefined' && STREAM.active) {
    const gx = STREAM.cellVal('GX', E, N), gy = STREAM.cellVal('GY', E, N);
    if (isFinite(gx) && isFinite(gy)) return [gx, gy];
  }
  const c = Math.floor((E - T.x0) / T.cell), r = Math.floor((T.y1 - N) / T.cell);
  if (c < 0 || r < 0 || c >= T.nx || r >= T.ny) return [NaN, NaN];
  const i = r * T.nx + c;
  if (T._GX && T._GY) return [T._GX[i], T._GY[i]];
  const H = T.H, z = H[i];
  if (z !== z) return [NaN, NaN];
  const inv2 = 1 / (2 * T.cell);
  let zl = c > 0 ? H[i - 1] : z, zr = c < T.nx - 1 ? H[i + 1] : z;
  let zu = r > 0 ? H[i - T.nx] : z, zd = r < T.ny - 1 ? H[i + T.nx] : z;
  if (zl !== zl) zl = z; if (zr !== zr) zr = z; if (zu !== zu) zu = z; if (zd !== zd) zd = z;
  return [(zr - zl) * inv2, (zu - zd) * inv2];
}

// world: x = E - cx, z = -(N - cy), y = (elev - z0) * vex
function heightAt(E, N) {
  if (!T) return NaN;
  if (typeof STREAM !== 'undefined' && STREAM.active) { const sh = STREAM.heightAt(E, N); if (isFinite(sh)) return sh; }
  const fc = (E - T.x0) / T.cell - 0.5, fr = (T.y1 - N) / T.cell - 0.5;
  const c = Math.floor(fc), r = Math.floor(fr);
  if (c < 0 || r < 0 || c >= T.nx - 1 || r >= T.ny - 1) return NaN;
  const tx = fc - c, ty = fr - r, H = T.H, i = r * T.nx + c;
  const a = H[i], b = H[i + 1], d = H[i + T.nx], e = H[i + T.nx + 1];
  if (a !== a || b !== b || d !== d || e !== e) return H[Math.round(fr) * T.nx + Math.round(fc)];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
}
function cellVal(arr, E, N) {
  if (typeof STREAM !== 'undefined' && STREAM.active && T) {
    const f = arr === T.GX ? 'GX' : arr === T.GY ? 'GY' : (T.curv && Object.values(T.curv).some(v => v && v.C === arr) ? 'C' : null);
    if (f) { const sv = STREAM.cellVal(f, E, N); if (isFinite(sv)) return sv; }
  }
  const c = Math.floor((E - T.x0) / T.cell), r = Math.floor((T.y1 - N) / T.cell);
  if (c < 0 || r < 0 || c >= T.nx || r >= T.ny) return NaN;
  return arr[r * T.nx + c];
}
function inTerrain(E, N) {
  if (!T) return false;
  if (STREAM && STREAM.active && STREAM.hasPoint(E, N)) return true;
  return E > T.x0 && E < T.x1 && N > T.y0 && N < T.y1;
}
const toWorld = (E, N, z) => new THREE.Vector3(E - T.cx, (z - T.z0), -(N - T.cy));

// Other files change these through a setter: an import is read-only.
export function set_loading(v) { return loading = v; }
export function set_loadArea(v) { return loadArea = v; }

export {
  TILECACHE, readTileWindow, ensure3DMesh, loadPublicArea, loading, T_cacheLast, loadArea, showTerrainUI, finishGrid,
  heightAt, gradAt, cellVal, inTerrain, toWorld, openAny
};
