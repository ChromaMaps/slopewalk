import 'sw/core';   // keeps the start-up order: this file runs right after core.js
import { $, PHONE, TILE_CONCURRENCY, defineEPSG, WORK_EPSG, isBusy, busy, tick, toast, esc, kv, T, mesh } from 'sw/core';
import { TILECACHE, loadArea, loading } from 'sw/load-terrain';
import { renderLegend } from 'sw/terrain-mesh';
import { CHG, applyColour } from 'sw/change';
import { setWorkCRS, markCoverage } from 'sw/sites-3d';
import { map, utm, drawCoverage, drawMini, miniFit, toggleBig } from 'sw/map';
import { CHG2D, LMAP } from 'sw/controls-ui';
import { PACK } from 'sw/package';

// ======================================================================
//  TILE INDEX (folder)
// ======================================================================
// Each entry: { name, path, getFile(), x0,y0,x1,y1 (m) }
let INDEX = null;
const DEM_RE = /\.(tiff?|asc|xyz)$/i;
async function walkHandle(dir, prefix, out) {
  const subs = [];
  for await (const [name, h] of dir.entries()) {
    if (h.kind === 'directory') subs.push([h, prefix + name + '/']);
    else if (DEM_RE.test(name)) out.push({ name, path: prefix + name, getFile: () => h.getFile() });
    else if (/\.prj$/i.test(name)) (out._prjs ||= []).push(h);
  }
  if (subs.length) await Promise.all(subs.map(([h, p]) => walkHandle(h, p, out)));
}

async function runPool(items, concurrency, fn) {
  let next = 0;
  const n = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) { const idx = next++; await fn(items[idx], idx); }
  }));
}
// A few workers that take { id, ... } and answer { id, out } or { id, error }.
// idleMs > 0 terminates idle workers after quiet periods and respawns them lazily on next ask().
function workerPool(url, size, idleMs = 0) {
  const jobs = new Map(), pool = [], load = [];
  let n = 0, ok = typeof Worker !== 'undefined', idleT = 0;
  const terminateAll = () => { clearTimeout(idleT); idleT = 0; for (const w of pool) w?.terminate(); pool.length = 0; load.length = 0; };
  const armIdle = () => {
    if (!idleMs || jobs.size) return;
    clearTimeout(idleT);
    idleT = setTimeout(() => { if (!jobs.size) terminateAll(); }, idleMs);
  };
  const fail = () => { ok = false; for (const j of jobs.values()) j.rej(Error('Worker unavailable')); jobs.clear(); terminateAll(); };
  addEventListener('pagehide', e => { if (!e.persisted) terminateAll(); });
  function ask(message) {
    if (!ok) return Promise.reject(Error('Worker unavailable'));
    clearTimeout(idleT); idleT = 0;
    let k = 0;
    for (let i = 0; i < size; i++) if ((load[i] || 0) < (load[k] || 0)) k = i;
    try {
      if (!pool[k]) {
        pool[k] = new Worker(new URL(url, location.href));
        pool[k].onmessage = ({ data }) => { const j = jobs.get(data.id); if (!j) return; jobs.delete(data.id); load[j.k]--; if (data.error) j.rej(Error(data.error)); else j.res(data.out); armIdle(); };
        pool[k].onerror = fail;
      }
      return new Promise((res, rej) => { const id = ++n; jobs.set(id, { res, rej, k }); load[k] = (load[k] || 0) + 1; pool[k].postMessage({ id, ...message }); });
    } catch (e) { fail(); return Promise.reject(e); }
  }
  return { ask, size, get ok() { return ok; } };
}
// Decodes one image or compact overview of a GeoTIFF in a worker, or here if that fails
const TIFF_POOL = workerPool('./src/tiff-worker.js?v=4', TILE_CONCURRENCY, 60000);
// path tells apart two folders with the same tile names
async function readRastersFast(file, level, img, opts, path) {
  if (TIFF_POOL.ok) {
    try { return [await TIFF_POOL.ask({ file, level, opts, path })]; }
    catch (err) { console.warn('LiDAR worker, reading on the page instead:', err); }
  }
  const target = img || await (await GeoTIFF.fromBlob(file)).getImage(level);
  return target.readRasters(opts);
}
async function readOverviewFast(file, w, h, path) {
  if (!TIFF_POOL.ok) return null;
  try { return await TIFF_POOL.ask({ file, overview: true, w, h, path }); }
  catch (err) { return null; }
}

// Tile headers and overview heights (auto-terminates idle workers after 30 s to save ~40-80 MB RAM)
const LIDAR_FILES = workerPool('./src/overview-worker.js?v=2', PHONE ? 2 : Math.min(8, Math.max(2, (navigator.hardwareConcurrency || 4) - 1)), 30000);
async function readHeader(e) {
  const file = await e.getFile();
  const nm = e.name || file.name || '';
  if (typeof DEM_ASCII !== 'undefined' && DEM_ASCII.isAsciiDem(nm)) {
    const h = await DEM_ASCII.readHeader(file, nm, e.path);
    if (h.scattered) toast(`Gridded scattered XYZ “${nm}” at ${h.cell} m cells`, 3200);
    return h;
  }
  if (LIDAR_FILES.ok) {
    let h = null;
    try { h = await LIDAR_FILES.ask({ file, head: true }); } catch (err) { /* use the full reader */ }
    if (h?.reject === 'packed') throw Object.assign(Error(`“${nm}” is packed with ${h.packed === 50000 ? 'ZSTD' : 'WebP'}, which cannot be read here. Save it with LZW or DEFLATE.`), { plain: true });
    if (h?.reject === 'picture') throw Object.assign(Error(`“${nm}” is a picture, such as a hillshade or a photo. It holds no heights.`), { plain: true });
    if (h) return h;
  }
  await isElevation(file);
  const tiff = await GeoTIFF.fromBlob(file);
  const img = await tiff.getImage();
  const [x0, y0, x1, y1] = img.getBoundingBox(), geo = img.getGeoKeys() || {};
  return { x0, y0, x1, y1, epsg: geo.ProjectedCSTypeGeoKey || (geo.GTModelTypeGeoKey === 2 ? (geo.GeographicTypeGeoKey || 4326) : null) };
}
// A picture (8 bits) is not elevation, and browsers cannot unpack ZSTD. Looks only at the start of a GeoTIFF.
async function isElevation(file) {
  if (!/\.tiff?$/i.test(file.name)) return;
  let bits = 32, packed = 1;
  try {
    const at = async (a, n) => new DataView(await file.slice(a, a + n).arrayBuffer()), h = await at(0, 16), le = h.getUint16(0) === 0x4949, big = h.getUint16(2, le) === 43;
    const ifd = big ? Number(h.getBigUint64(8, le)) : h.getUint32(4, le), v = await at(ifd, 8 + 60 * 20), n = big ? Number(v.getBigUint64(0, le)) : v.getUint16(0, le), size = big ? 20 : 12;
    for (let i = 0, p = big ? 8 : 2; i < n && p + size <= v.byteLength; i++, p += size) {
      const tag = v.getUint16(p, le), count = big ? Number(v.getBigUint64(p + 4, le)) : v.getUint32(p + 4, le), val = p + (big ? 12 : 8);
      if (tag === 259) packed = v.getUint16(val, le);
      if (tag === 258) bits = count <= (big ? 4 : 2) ? v.getUint16(val, le) : (await at(big ? Number(v.getBigUint64(val, le)) : v.getUint32(val, le), 2)).getUint16(0, le);
    }
  } catch (err) { return; }                                    // the reader gives its own message
  const no = text => { throw Object.assign(Error(text), { plain: true }); };
  if (packed === 50000 || packed === 50001) no(`“${file.name}” is packed with ${packed === 50000 ? 'ZSTD' : 'WebP'}, which cannot be read here. Save it with LZW or DEFLATE.`);
  if (bits <= 8) no(`“${file.name}” is a picture, such as a hillshade or a photo. It holds no heights.`);
}
// Verify each tile before indexing. Filenames can encode XY but not a reliable CRS.
function elevationCrs(values) {
  const codes = [...new Set(values.filter(v => v != null && v !== '').map(Number))].sort((a,b) => a-b);
  if (codes.length > 1) throw Error('Mixed LiDAR coordinate systems (' +
    codes.map(c => 'EPSG:' + c).join(', ') + '). Separate the tiles by CRS or reproject them before loading.');
  if (!codes.length) return null;
  const code = codes[0];
  if (!Number.isInteger(code) || code <= 0 || !defineEPSG(code)) throw Error('Unsupported LiDAR CRS EPSG:' + code);
  const def = proj4.defs('EPSG:' + code);
  if (def.projName === 'longlat' || (def.units && def.units !== 'm'))
    throw Error('LiDAR requires projected metre coordinates. Reproject EPSG:' + code + ' before loading.');
  return code;
}
function withPrj(entries, files) {
  entries._prjs = [...files].filter(f => /\.prj$/i.test(f.name));
  return entries;
}
async function prjCodes(entries) {
  const codes = [];
  for (const src of entries._prjs || []) {
    const file = src.getFile ? await src.getFile() : src;
    const code = DEM_ASCII.parsePrjEpsg(await file.text());
    if (code) codes.push(code);
  }
  return codes;
}
async function verifiedHeaders(entries, label) {
  const key = 'crsHeadersV2:' + label + ':' + entries.length;
  let prior = new Map();
  try { prior = new Map((await kv.get(key)) || []); }
  catch { /* Corrupt cache. Rebuild from the files. */ }
  const saved = [], headers = new Array(entries.length); let why = null, anyMiss = false;
  const codes = await prjCodes(entries);
  let count = 0;
  const useWorkerCheck = typeof LIDAR_FILES !== 'undefined' && LIDAR_FILES.ok;
  await runPool(entries, PHONE ? 5 : Math.min(16, Math.max(12, (navigator.hardwareConcurrency || 4) * 2)), async (entry,i) => {
    const name = entry.path || entry.webkitRelativePath || entry.name;
    try {
      const file = entry.getFile ? await entry.getFile() : entry;
      const prev = prior.get(name);
      const valid = h => h && [h.x0,h.y0,h.x1,h.y1].every(Number.isFinite) && h.x1 > h.x0 && h.y1 > h.y0;
      const hit = prev && file.lastModified && file.size === prev.size &&
        file.lastModified === prev.modified && valid(prev.header);
      if (!hit) { anyMiss = true; if (!useWorkerCheck) await isElevation(file); }
      const h = hit ? prev.header : await readHeader({name: entry.name, path: entry.path, getFile: async () => file});
      if (!valid(h)) throw Error('Invalid bounds');
      headers[i] = h;
      saved.push([name, {size:file.size, modified:file.lastModified, header:h}]);
      if (h.epsg != null) codes.push(h.epsg);
    } catch (err) {
      headers[i] = null; if (err.plain) why ||= err;
      console.warn('Unreadable LiDAR tile', name, err);
    }
    if (++count % 32 === 0 && isBusy) busy('Checking tile coordinates ' + count + '/' + entries.length + '…');
  });
  if (!saved.length) throw why || Error('No readable elevation tiles in this selection.');
  const epsg = elevationCrs(codes);
  if (saved.length !== entries.length) toast('Skipped ' + (entries.length - saved.length) + ' unreadable elevation tiles.', 6000);
  if (!epsg) toast('No CRS found. Assuming EPSG:' + WORK_EPSG + '. Verify the coordinates before use.', 7000);
  if (anyMiss || saved.length !== prior.size) kv.set(key, saved);
  return {headers, epsg};
}
// A few files by path, size and date: tells apart folders with the same name and tile count, such as two survey years.
async function fingerprint(entries) {
  const key = e => e.path || e.name, all = [...entries].sort((a, b) => key(a) < key(b) ? -1 : 1), n = Math.min(6, all.length);
  try {
    return entries.fp = await Promise.all(Array.from({ length: n }, async (_, i) => { const e = all[Math.floor(i * all.length / n)], f = await e.getFile(); return `${key(e)}:${f.size}:${f.lastModified}`; }));
  } catch (err) { return undefined; }
}
async function indexEntries(entries, label, opts) {
  busy(`Indexing ${entries.length} tiles…`); await tick();
  const {headers, epsg} = await verifiedHeaders(entries, label);
  const tiles = [];
  headers.forEach((h,i) => { if (h) tiles.push({...entries[i], ...h}); });
  if (epsg) setWorkCRS(epsg);
  const fp = await fingerprint(entries);
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const t of tiles) { b.x0 = Math.min(b.x0, t.x0); b.y0 = Math.min(b.y0, t.y0); b.x1 = Math.max(b.x1, t.x1); b.y1 = Math.max(b.y1, t.y1); }
  // fast lookup by 1 km cell
  const grid = new Map();
  for (const t of tiles) for (let e = Math.floor(t.x0 / 1000); e < Math.ceil(t.x1 / 1000); e++)
    for (let n = Math.floor(t.y0 / 1000); n < Math.ceil(t.y1 / 1000); n++) {
      const k = e + ',' + n; (grid.get(k) || grid.set(k, []).get(k)).push(t);
    }
  INDEX = { label, tiles, fp, bounds: b, grid, epsg: WORK_EPSG, dirHandle: opts?.dirHandle || null };
  if (T) T.CH = null;
  if (typeof CHG2D !== 'undefined') CHG2D?.clear();
  if (!(opts && opts.fromEpochs) && typeof EPOCHS !== 'undefined') EPOCHS.registerPrimary(INDEX, entries, opts && opts.dirHandle);
  TILECACHE.clear();
  $('idxStat').innerHTML = `<b>${tiles.length.toLocaleString()}</b> tiles indexed · ${esc(label)} · EPSG:${WORK_EPSG}`;
  $('loadHere').disabled = !T;
  markCoverage();
  miniFit(true);
  try { if (LMAP.on) LMAP.refresh(); } catch (e) {}
  busy(null);
  if (!T && !(opts && opts.keepView) && !document.body.classList.contains('mp-guest') && new URLSearchParams(location.search).get('nostart') !== '1') toggleBig(true);   // map is already sized & framed before smooth fade-in
  return INDEX;
}

// ======================================================================
//  EPOCHS: Multi-epoch LiDAR registry (supports 3+ LiDAR years without reloading).
//  Tracks all loaded LiDAR folders/sets and maps any chosen pair onto INDEX (Primary) + CHG (Compare).
// ======================================================================
const EPOCHS = (() => {
  const list = [];
  let nextId = 1, primaryId = null, compareId = null;
  const parseYear = t => { const m = String(t || '').match(/(?:^|\D)((?:19|20)\d{2})(?:\D|$)/); return m ? +m[1] : null; };
  const byId = id => list.find(e => e.id === id) || null;
  const findSame = (label, count, handle, fp, exclude = null) => list.find(e =>       // src: the name before a rename
    e.id !== exclude && (e.src ?? e.label) === label &&
    ((handle && e.dirHandle === handle) || (fp && e.fp ? fp.some(x => e.fp.includes(x)) : e.entries.length === count))) || null;

  // The main and the compared set trade places: turn the sign as well, so that the newer one stays the newer one
  const flip = (alt, was) => alt.id === was ? { signOverride: -CHG.sign } : {};

  function registerPrimary(idx, entries, dirHandle) {
    const fp = entries.fp || idx.fp;
    let ep = findSame(idx.label, entries.length, dirHandle, fp);
    if (!ep) {
      ep = { id: nextId++, label: idx.label || 'Primary LiDAR', year: parseYear(idx.label), entries, index: idx, dirHandle: dirHandle || null };
      list.push(ep);
    } else {
      ep.index = idx; ep.entries = entries; ep.dirHandle = dirHandle || null;
    }
    if (fp) ep.fp = fp;
    const prevPriId = primaryId;
    primaryId = ep.id;
    if (compareId === primaryId) {
      const alt = byId(prevPriId) || list.find(e => e.id !== primaryId) || null;
      if (alt) {
        compareId = alt.id;
        CHG.takeEntries(alt.entries, alt.label, { fromEpochs: true, epoch: alt, keepColour: true, ...flip(alt, prevPriId) });
      } else {
        compareId = null;
        CHG.files = []; CHG.name = ''; if (CHG.hdr) CHG.hdr.length = 0;
        if (T) T.CH = null;
        try { if (CHG2D) CHG2D.clear(); } catch (e) {}
      }
    }
    return ep;
  }

  function registerCompare(entries, label, dirHandle) {
    const nm = label || nameOfFiles(entries);
    let ep = findSame(nm, entries.length, dirHandle, entries.fp, primaryId);
    if (!ep) {
      ep = { id: nextId++, label: nm, year: parseYear(nm) || parseYear(entries.slice(0, 6).map(e => e.path || e.name).join(' ')), entries, index: null, dirHandle: dirHandle || null };
      list.push(ep);
    } else {
      ep.entries = entries; ep.index = null; ep.dirHandle = dirHandle || null;
    }
    if (entries.fp) ep.fp = entries.fp;
    if (ep.id !== primaryId) compareId = ep.id;
    return ep;
  }

  // One more set in the list, without changing what is shown
  function add(entries, label) { const ep = { id: nextId++, label, year: parseYear(label), entries, index: null, dirHandle: null }; list.push(ep); return ep; }

  // One change of the sets after the other, and never a switch while an area is loading: otherwise the ground of one set gets the name of another
  let turn = Promise.resolve();
  const inTurn = f => { const p = turn.then(f); turn = p.catch(() => {}); return p; };
  const activatePrimary = (ep, reloadTerrain = true) => inTurn(() => activateNow(ep, reloadTerrain));
  const setPair = (newerId, baseId, opts) => inTurn(() => pairNow(newerId, baseId, opts));
  const remove = id => inTurn(() => removeNow(id));
  async function activateNow(ep, reloadTerrain) {
    if (!ep || !list.includes(ep)) return;                       // removed while it waited
    for (let i = 0; loading && i < 600; i++) await new Promise(r => setTimeout(r, 100));
    const prevT = T ? { center: proj4('EPSG:' + T.epsg, 'EPSG:4326', [T.cx,T.cy]).reverse(), r: T.radius } : null;
    // Re-list live directory handles on activation to detect additions and deletions.
    // File inputs are snapshots. Recheck their entries without using an old epoch index.
    try {
      let entries = ep.entries;
      if (ep.dirHandle) {
        entries = [];
        await walkHandle(ep.dirHandle, '', entries);
      }
      const updated = await indexEntries(entries, ep.label, {
        fromEpochs: true, keepView: true, dirHandle: ep.dirHandle
      });
      ep.entries = entries;
      ep.index = updated;
    } catch (err) { busy(null); toast(err.message, 8500); return false; }
    const prevPriId = primaryId;
    primaryId = ep.id;
    if (T) T.CH = null;
    try { if (CHG2D) CHG2D.clear(); } catch (e) {}
    if (compareId === primaryId) {
      const alt = byId(prevPriId) || list.find(e => e.id !== primaryId) || null;
      if (alt) {
        compareId = alt.id;
        await CHG.takeEntries(alt.entries, alt.label, { fromEpochs: true, epoch: alt, keepColour: true, reloads: !!(reloadTerrain && prevT), ...flip(alt, prevPriId) });
      } else {
        compareId = null;
        CHG.files = []; CHG.name = ''; if (CHG.hdr) CHG.hdr.length = 0;
      }
    }
    if (reloadTerrain && prevT && (!T?.isPublic || +T.epsg !== WORK_EPSG)) {
      const [e,n] = utm(...prevT.center);
      if (!await loadArea(e,n,prevT.r)) return false;
    }
    return true;
  }

  async function pairNow(newerId, baseId, opts) {
    const keepColour = !!(opts && opts.keepColour);
    if (newerId === baseId) return toast('Pick two different LiDAR sets to compare', 1800);
    const epN = byId(newerId), epB = byId(baseId);
    if (!epN || !epB) return;
    // Fast path: if either requested epoch is already Primary, never rebuild 3D terrain!
    if (newerId === primaryId) {
      if (compareId !== baseId || !CHG.files?.length) {
        if (await CHG.takeEntries(epB.entries, epB.label, { fromEpochs: true, epoch: epB, signOverride: 1, keepColour })) compareId = baseId;
      } else {
        CHG.sign = 1;
        if (!keepColour) {
          $('colour').value = 'chg';
          if (mesh) applyColour('chg'); else { renderLegend('chg'); if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh(); }
        }
      }
      return;
    }
    if (baseId === primaryId) {
      if (compareId !== newerId || !CHG.files?.length) {
        if (await CHG.takeEntries(epN.entries, epN.label, { fromEpochs: true, epoch: epN, signOverride: -1, keepColour })) compareId = newerId;
      } else {
        CHG.sign = -1;
        if (!keepColour) {
          $('colour').value = 'chg';
          if (mesh) applyColour('chg'); else { renderLegend('chg'); if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh(); }
        }
      }
      return;
    }
    // Neither is currently Primary: promote Newer to Primary, load Baseline into CHG
    if (!await activateNow(epN, true)) return;
    if (await CHG.takeEntries(epB.entries, epB.label, { fromEpochs: true, epoch: epB, signOverride: 1, keepColour })) compareId = epB.id;
  }

  async function removeNow(id) {
    const idx = list.findIndex(e => e.id === id);
    if (idx < 0) return;
    const [removed] = list.splice(idx, 1);
    if (id === compareId) {
      compareId = null;
      const alt = list.find(e => e.id !== primaryId);
      if (alt) {
        compareId = alt.id;
        await CHG.takeEntries(alt.entries, alt.label, { fromEpochs: true, keepColour: true });
      } else {
        CHG.files = []; CHG.name = ''; if (CHG.hdr) CHG.hdr.length = 0;
        if (T) T.CH = null;
        if (typeof CHG2D !== 'undefined' && CHG2D) CHG2D.clear();
        if ($('colour').value === 'chg') { $('colour').value = 'hill'; $('colour').dispatchEvent(new Event('change')); }
      }
    } else if (id === primaryId) {
      primaryId = null;
      const nextPri = list.find(e => e.id !== compareId) || list[0] || null;
      if (nextPri) {
        if (nextPri.id === compareId) {
          compareId = null;
          CHG.files = []; CHG.name = ''; if (CHG.hdr) CHG.hdr.length = 0;
          if (T) T.CH = null;
          if (typeof CHG2D !== 'undefined' && CHG2D) CHG2D.clear();
          if ($('colour').value === 'chg') { $('colour').value = 'hill'; $('colour').dispatchEvent(new Event('change')); }
        }
        await activateNow(nextPri, true);                    // its own ground, not the one of the set that was removed
      } else {
        INDEX = null; TILECACHE.clear();
        try { kv.del('dir'); } catch (e) {}
        $('reopen').classList.add('hidden');
        $('idxStat').textContent = 'No local folder · Public HRDEM ready (click map)';
        drawCoverage(); drawMini();
        if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh();
      }
    }
    toast(`Removed “${removed.label}”`, 1400);
  }

  // Puts back a set that remove() took out: at = its place in the list, was = the main and compared sets before
  async function restore(ep, at, was) {
    if (byId(ep.id)) return;
    list.splice(Math.min(at, list.length), 0, ep);
    const isMain = was.primary === ep.id, other = byId(was.compare), col = $('colour').value;
    if (isMain) {
      if (!await activatePrimary(ep, true)) return;
      if (ep.dirHandle) kv.set('dir', ep.dirHandle).catch(() => {});
      if (compareId === ep.id) compareId = null;
    }
    const cmp = isMain ? other : ep;
    if (cmp && was.compare === cmp.id && await CHG.takeEntries(cmp.entries, cmp.label, { fromEpochs: true, epoch: cmp, signOverride: was.sign })) {
      compareId = cmp.id;
      if (!was.chg && col !== 'chg') { $('colour').value = col; $('colour').dispatchEvent(new Event('change')); }
    }
  }
  // Other tiles for a set, such as a cropped one, or the ones it had before. Shows them wherever the set is in use.
  // win: the area to load again; without it, the part of the loaded area that still has LiDAR. The map stays where it is.
  async function swap(ep, { win, ...to }) {
    if (!byId(ep.id)) return false;
    Object.assign(ep, to, { index: null }); const col = $('colour').value, at = map.getCenter(), zoom = map.getZoom();
    try {
      if (ep.id === primaryId) {
        const old = T && !T.isPublic && [T.x0, T.y0, T.x1, T.y1];
        if (!await activatePrimary(ep, false)) return false;
        if (old) {
          const cut = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])], b = INDEX.bounds, all = [b.x0, b.y0, b.x1, b.y1]; win ||= cut(old, all);
          if (!(win[2] - win[0] > 20 && win[3] - win[1] > 20) || !tilesIn(...win).length) {          // none of it is left: the tile nearest the middle of the rest
            const X = (b.x0 + b.x1) / 2, Y = (b.y0 + b.y1) / 2, d = t => Math.hypot((t.x0 + t.x1) / 2 - X, (t.y0 + t.y1) / 2 - Y), t = INDEX.tiles.reduce((m, t) => d(t) < d(m) ? t : m); win = [t.x0, t.y0, t.x1, t.y1];
          }
          await loadArea(0, 0, 0, false, null, win); if (col === 'chg' && mesh) await applyColour('chg');
        }
      } else if (ep.id === compareId) {
        await CHG.takeEntries(ep.entries, ep.label, { fromEpochs: true, epoch: ep, signOverride: CHG.sign });
        if ($('colour').value !== col) { $('colour').value = col; $('colour').dispatchEvent(new Event('change')); }
      }
    } finally { map.setView(at, zoom, { animate: false }); }
    return true;
  }
  function rename(id, name) {
    const ep = byId(id); if (!ep) return;
    ep.src ??= ep.label; ep.label = name;
    if (id === primaryId && INDEX) INDEX.label = name;
    if (id === compareId) CHG.name = name;
    if ($('colour').value === 'chg') renderLegend('chg');
  }

  return {
    list, byId, add, fingerprint, registerPrimary, registerCompare, activatePrimary, setPair, remove, restore, swap, rename,
    get primaryId() { return primaryId; },
    get compareId() { return compareId; },
  };
})();

function tilesIn(x0, y0, x1, y1) {
  if (!INDEX) return [];
  const set = new Set();
  for (let e = Math.floor(x0 / 1000); e <= Math.floor((x1 - 1e-6) / 1000); e++)
    for (let n = Math.floor(y0 / 1000); n <= Math.floor((y1 - 1e-6) / 1000); n++)
      for (const t of INDEX.grid.get(e + ',' + n) || [])
        if (t.x0 < x1 && t.x1 > x0 && t.y0 < y1 && t.y1 > y0) set.add(t);
  return [...set];
}
// A name for a set of files: the folder they came from, or the words their names start with ("2022 LiDAR_AA_77" and its neighbours)
function nameOfFiles(files) {
  if (files.length === 1) return files[0].name;
  const from = new Set(files.map(f => (f.webkitRelativePath || f.path || '').split('/').slice(0, -1).pop() || ''));
  if (from.size === 1 && !from.has('')) return [...from][0];
  let a = files[0].name; for (const f of files) while (!f.name.startsWith(a)) a = a.slice(0, -1);
  a = a.replace(/[^\s_\-.]*$/, '').replace(/[\s_\-.]+$/, '');            // whole words only
  return a.length > 2 ? a : `${files.length} files`;
}
const covered = (E, N) => tilesIn(E - 1, N - 1, E + 1, N + 1).length > 0;

$('openFolder').onclick = async () => {
  if (window.showDirectoryPicker) {
    try {
      const dir = await showDirectoryPicker({ id: 'slopewalk-lidar', mode: 'read' });
      if (INDEX && typeof CHG !== 'undefined') {
        kv.set('cmpDir', dir).catch(() => {});
        if (await CHG.openHandle(dir, { keepColour: true })) toast(`Added “${dir.name}”`, 2400);
      } else {
        await openDirHandle(dir);
      }
      return;
    } catch (err) { if (err.name === 'AbortError') return; console.warn('picker failed, using fallback', err); }
  }
  $('dirIn').click();
};
$('dirIn').onchange = async e => {
  const picked = [...e.target.files];
  const files = picked.filter(f => DEM_RE.test(f.name));
  e.target.value = '';
  if (!files.length) return toast('No .tif files in that folder.');
  const root = (files[0].webkitRelativePath || '').split('/')[0] || 'folder';
  const entries = withPrj(files.map(f => ({ name: f.name, path: f.webkitRelativePath, getFile: async () => f })), picked);
  if (INDEX && typeof CHG !== 'undefined') {
    if (await CHG.takeEntries(entries, root, { keepColour: true })) toast(`Added “${root}”`, 2400);
    return;
  }
  try { await indexEntries(entries, root); }
  catch (err) { busy(null); toast(err.message, 7000); }
};
async function openDirHandle(dir) {
  busy('Listing folder…'); await tick();
  const entries = []; await walkHandle(dir, '', entries);
  try { await indexEntries(entries, dir.name, { dirHandle: dir }); }
  catch (err) { busy(null); toast(err.message, 8500); return; }
  kv.set('dir', dir);
  $('reopen').classList.add('hidden');
}
// offer to reopen the last folder or package
(async () => {
  const dir = await kv.get('dir');
  if (dir && (dir.kind === 'directory' || dir.kind === 'file')) {
    const b = $('reopen'); b.textContent = `Reopen “${dir.name}”`; b.classList.remove('hidden');
    b.onclick = async () => {
      try {
        if ((await dir.queryPermission({ mode: 'read' })) !== 'granted' &&
            (await dir.requestPermission({ mode: 'read' })) !== 'granted') return;
        if (dir.kind === 'file') await PACK.open(await dir.getFile(), dir); else await openDirHandle(dir);
      } catch (err) { busy(null); toast(`Could not reopen “${dir.name}”: ` + (err.name === 'NotFoundError' ? 'it was moved or deleted' : err.message), 7000); }
    };
  }
})();

// Other files change these through a setter: an import is read-only.
export function set_INDEX(v) { return INDEX = v; }

export {
  INDEX, DEM_RE, walkHandle, runPool, readRastersFast, readOverviewFast, LIDAR_FILES, readHeader, isElevation, elevationCrs, withPrj, prjCodes,
  nameOfFiles, workerPool, verifiedHeaders, indexEntries, EPOCHS, tilesIn, covered, openDirHandle
};
