// ======================================================================
//  Universal CSV / Excel / KML / KMZ Site Importer, Editor & Exporter
// ======================================================================
import { numOf, angleOf, detectColumns } from './table.js?v=3';
import { isOwn, outName } from './own-data.js?v=1';
import { readText, utf8Kml } from './read-text.js?v=3';
import { readKml, packGeom, unpackGeom, validGeom } from './site-geom.js?v=6';

export function createSitesTool(ctx) {
  const {
    $, map, L, proj4, defineEPSG, kv, esc, busy, tick, toast,
    getSITES, setSITES, getSelected, setSelected,
    getWORK_EPSG, getT, getINDEX, getMode, getOrbit, getCamera, getTruck, getHeli,
    getLMAP, heightAt, ll, utm,
    projectSites, markCoverage, renderSites, buildOverlay, drawMini, miniFit, sitesChanged, goSite,
    toggleBig, parseKml, JSZip, SETS, addSet, pruneSets, freeName, siteColor, targetSet, dropSites, linkFile = () => {}, relink = () => {},
  } = ctx;

  const COLORS = [
    ['', 'Default', '#3aa0e0'],
    ['#3aa0e0', 'Blue', '#3aa0e0'],
    ['#4fd1c5', 'Teal', '#4fd1c5'],
    ['#f2c300', 'Yellow', '#f2c300'],
    ['#f57c00', 'Orange', '#f57c00'],
    ['#e53935', 'Red', '#e53935'],
    ['#2e9e4f', 'Green', '#2e9e4f'],
    ['#ab47bc', 'Purple', '#ab47bc'],
  ];

  const sourceName = () => SETS.map(k => k.name).reverse().join(' + ');      // every sites layer, oldest first
  let appendNext = false;
  let cur = null;
  let placing = false;
  let movingSite = null;
  let moveMk = null;
  let ignoreClickUntil = 0;

  // ---- Persistence ----
  function serializeSites() { return getSITES().map(packSite); }
  const SHARD_AT = 2000;                                     // >2000 sites store per-set chunks in IDB; <=2000 keep sites_v1 for compatibility
  function packSite(s) {
    return {
      name: s.name || '(unnamed)',
      id: s.id || '',
      desc: s.desc || '',
      data: s.data || {},
      folder: s.folder || '',
      color: s.color || '',
      set: s.set, ...(s.row && { row: s.row }),
      kind: s.kind || 'point',
      geoms: (s.geoms || []).map(packGeom),
    };
  }
  function packMeta() {
    return {
      v: 2,
      name: sourceName() || 'sites',
      sets: SETS.map(({ id, name, color, fade, by, dir, file, labels, lineWidth, fillOpacity, groupOrder }) => ({
        id, name, color, fade, by,
        ...(dir && { dir }), ...(file && { file }),
        ...(labels && { labels }),
        ...(typeof lineWidth === 'number' && lineWidth !== 2 && { lineWidth }),
        ...(typeof fillOpacity === 'number' && Math.abs(fillOpacity - 0.18) > 0.001 && { fillOpacity }),
        ...(Array.isArray(groupOrder) && groupOrder.length && { groupOrder }),
      })),
    };
  }

  let revision = 0, committed = 0, writing = false, restoreId = 0;
  let dirtyAll = true, storedMode = '', storedSetIds = new Set();
  const dirtySets = new Set();
  const status = $('siteSaveStatus'), retry = $('siteSaveRetry');
  function warnOnExit(event) {
    if (revision === committed) return;
    event.preventDefault();
    event.returnValue = '';
  }
  function showStorage(message, action = null) {
    status.textContent = message;
    status.style.color = action ? '#ffc36f' : '';
    retry.classList.toggle('hidden', !action);
    retry.onclick = action;
  }

  // Serialize writes, coalescing edits made while the transaction is pending.
  // Only the newest successfully committed revision can display "Saved".
  async function flushSites() {
    if (writing || reading) return;
    writing = true;
    try {
      while (committed !== revision) {
        const target = revision, all = getSITES();
        const metaOnly = !dirtyAll && dirtySets.size === 0 && storedMode !== '';
        const modeNow = !all.length ? 'empty' : all.length > SHARD_AT ? 'v2' : 'v1';
        showStorage('Saving sites…');
        if (modeNow === 'empty') {
          dirtyAll = false; dirtySets.clear();
          await kv.writeSites(null);
          storedMode = 'empty'; storedSetIds.clear();
        } else if (metaOnly && storedMode === modeNow) {
          await kv.writeSitesMeta(packMeta());
        } else if (modeNow === 'v2') {
          const curIds = new Set(SETS.map(k => k.id));
          const needAll = dirtyAll || storedMode !== 'v2';
          const want = needAll ? curIds : new Set([...dirtySets].filter(id => curIds.has(id)));
          const drop = [...storedSetIds].filter(id => !curIds.has(id));
          dirtyAll = false; dirtySets.clear();
          const by = new Map();
          if (want.size) {
            for (const s of all) if (want.has(s.set)) {
              let a = by.get(s.set); if (!a) by.set(s.set, a = []);
              a.push(packSite(s));
            }
          }
          await kv.writeSitesV2({ meta: packMeta(), putSets: [...by], dropSets: drop });
          storedMode = 'v2'; storedSetIds = curIds;
        } else {
          const drop = storedMode === 'v2' ? [...storedSetIds] : null;
          dirtyAll = false; dirtySets.clear();
          const meta = packMeta();
          await kv.writeSites({ name: meta.name, items: serializeSites(all), sets: meta.sets }, drop);
          storedMode = 'v1'; storedSetIds = new Set(SETS.map(k => k.id));
        }
        committed = target;
        if (committed === revision) {
          removeEventListener('beforeunload', warnOnExit);
          showStorage(all.length ? 'Saved on this device' : 'Sites cleared on this device');
        }
      }
    } catch (err) {
      dirtyAll = true;
      const reason = err?.name === 'QuotaExceededError' ? 'Storage full. ' : '';
      const message = reason + (getSITES().length
        ? 'Sites not saved. Retry or export a KMZ before closing.'
        : 'Clear not saved. Previous sites may return on reload.');
      showStorage(message, flushSites);
      toast(message, 7500);
      console.warn('Site save failed', err);
    } finally { writing = false; }
  }
  function saveSites(setIds = null) {
    if (Array.isArray(setIds)) { for (const id of setIds) dirtySets.add(id); }
    else dirtyAll = true;
    revision++;
    addEventListener('beforeunload', warnOnExit);
    return flushSites();
  }
  function saveMeta() {
    revision++;
    addEventListener('beforeunload', warnOnExit);
    return flushSites();
  }

  // Edits that follow each other quickly are written once, after a short pause. Leaving the page meanwhile asks first.
  let soon = 0;
  function saveSoon(setId = null) {
    if (setId) dirtySets.add(setId); else dirtyAll = true;
    revision++; addEventListener('beforeunload', warnOnExit); showStorage('Saving sites…'); clearTimeout(soon); soon = setTimeout(flushSites, 700);
  }
  function saveMetaSoon() {
    revision++; addEventListener('beforeunload', warnOnExit); showStorage('Saving sites…'); clearTimeout(soon); soon = setTimeout(flushSites, 250);
  }

  function syncStat() {
    const list = getSITES();
    const nPts = list.filter(s => s.kind === 'point').length;
    const nOther = list.length - nPts;
    const st = $('kmzStat');
    if (st) {
      st.innerHTML = list.length
        ? `<b>${list.length}</b> ${list.length === 1 ? 'feature' : 'features'} · ${nPts} ${nPts === 1 ? 'point' : 'points'}${nOther ? ` · ${nOther} line/poly` : ''} · ${esc(sourceName() || 'sites')}`
        : 'No sites loaded';
    }
    const show = list.length > 0;
    $('sitesAdd')?.classList.toggle('hidden', show);
    for (const id of ['clearKmz', 'sitesExpRow']) {
      const el = $(id);
      if (el) el.classList.toggle('hidden', !show);
    }
  }

  // A file becomes a layer of its own, on top. append false: it takes the place of everything there was.
  function addLayer(items, name, append) {
    setSITES(append ? [...getSITES(), ...items] : items); setSelected(null);
    if (!append) pruneSets();
    const k = addSet(name, items);
    commitAll(true, append ? items : null, append ? [k.id] : null); return k;
  }
  function commitAll(refit = false, subset = null, dirtySetIds = null) {
    pruneSets();
    const list = getSITES();
    list.forEach((s, idx) => { s.i = idx; });
    projectSites(subset || list);
    markCoverage(subset || list);
    syncStat();
    buildOverlay();
    if (refit) miniFit();
    else drawMini();
    sitesChanged();
    saveSites(dirtySetIds);
  }

  // While the saved sites are being read, files wait and nothing is written. A site placed meanwhile joins them.
  let reading = null;
  const restoreSaved = () => reading = readSaved().finally(() => { reading = null; if (revision !== committed) flushSites(); });
  async function readSaved() {
    const ticket = ++restoreId;
    const current = () => ticket === restoreId;
    showStorage('Checking saved sites…');
    try {
      const bundle = kv.readSitesBundle ? await kv.readSitesBundle() : { v1: await kv.readSites('sites_v1'), kmz: await kv.readSites('kmz'), chunks: new Map() };
      if (!current()) return false;
      let saved = null, fromV2 = false;
      if (bundle.v2 && Array.isArray(bundle.v2.sets)) {
        const sets = Array.isArray(bundle.sets?.sets) ? bundle.sets.sets : bundle.v2.sets;
        const items = [];
        for (const k of sets) {
          const part = bundle.chunks.get(k.id);
          if (Array.isArray(part)) for (let i = 0; i < part.length; i++) items.push(part[i]);
        }
        saved = { name: bundle.sets?.name || bundle.v2.name, sets, items };
        fromV2 = true;
      } else if (bundle.v1 != null) {
        if (!Array.isArray(bundle.v1.items)) throw Error('Invalid saved site list');
        saved = { ...bundle.v1, sets: Array.isArray(bundle.sets?.sets) ? bundle.sets.sets : bundle.v1.sets };
      }
      if (saved && Array.isArray(saved.items) && saved.items.length) {
        const list = saved.items.map((o, i) => ({
          i, name: o.name || '(unnamed)', id: o.id || '', desc: o.desc || '',
          data: o.data || {}, folder: o.folder || '', color: o.color || '',
          ...(o.row > 0 && { row: +o.row }), kind: o.kind || (o.geoms && o.geoms[0] ? o.geoms[0].type : 'point'),
          geoms: (o.geoms || []).map(unpackGeom),
        })).filter(s => s.geoms.length && (s.geoms[0]?.flat || s.geoms[0]?.lonlat)?.length);
        if (list.length !== saved.items.length || list.some(s => s.geoms.some(g => !validGeom(g))))
          throw Error('Invalid saved site coordinates');
        if (list.length) {
          const placed = getSITES(), early = placed.length && SETS.find(k => k.name === 'My sites'); if (early) early.name = '';      // the saved layers keep their names
          setSITES([...list, ...placed]);
          // Older saves have one list and no layers
          const had = new Map((Array.isArray(saved.sets) ? saved.sets : []).map(k => [k.id, { ...k, items: [] }])), rest = [];
          saved.items.forEach((o, i) => (had.get(o.set)?.items || rest).push(list[i]));
          for (const k of had.values()) if (k.items.length) addSet(String(k.name), k.items, { color: /^#[0-9a-f]{6}$/i.test(k.color) ? k.color : '', fade: k.fade >= .1 && k.fade <= 1 ? k.fade : 1, by: k.by, dir: k.dir, file: k.file, labels: k.labels, lineWidth: k.lineWidth, fillOpacity: k.fillOpacity, groupOrder: k.groupOrder, last: true });
          if (rest.length) addSet(saved.name || 'Sites', rest, { color: '', last: true });
          if (early) { const home = SETS.find(k => k.name === 'My sites'); early.name = 'My sites'; if (home) for (const s of placed) if (s.set === early.id) s.set = home.id; }
          pruneSets(); getSITES().forEach((s, i) => { s.i = i; });
          if (!placed.length) setSelected(null);
          const sameIds = fromV2 && SETS.length === saved.sets.length && SETS.every((s, idx) => s.id === saved.sets[idx]?.id);
          storedMode = sameIds ? 'v2' : fromV2 ? '' : 'v1';
          storedSetIds = new Set((saved.sets || []).map(k => k.id));
          dirtyAll = placed.length > 0 || !sameIds && fromV2;
          projectSites();
          markCoverage();
          syncStat();
          renderSites();
          buildOverlay();
          miniFit();
          sitesChanged();
          if (revision === committed) showStorage('Saved on this device'); relink();
          // Long lines saved by an earlier version: store them again in the faster form
          if (saved.items.some((o, i) => o.geoms.some((g, j) => !g.flat && list[i].geoms[j].flat))) saveSites();
          return true;
        }
      }
      const k = bundle.kmz;
      if (!current()) return false;
      if (k && k.text && !getSITES().length) {
        parseKml(k.text, k.name);
        syncStat();
        showStorage('Saved on this device');
        return true;
      }
      showStorage('');
    } catch (e) {
      if (current()) {
        const message = 'Could not read saved sites. Retry before editing.';
        showStorage(message, restoreSaved);
        toast(message, 6500);
        console.warn('Site restore failed', e);
      }
    }
    return false;
  }

  function resolveEpsgVal(value, fallback, zoneColumn = false) {
    const s = String(value ?? '').trim().toUpperCase();
    if (!s) return fallback;
    const code = s.match(/^(?:EPSG\s*:?\s*)?(\d{4,5})$/);
    if (code) return Number(code[1]);
    if (/^WGS\s*84$/.test(s)) return 4326;
    if (/^NAD\s*83$/.test(s)) return 4269;
    const zone = s.match(/^(?:(NAD\s*83|WGS\s*84)\s*[/_-]?\s*)?(?:UTM\s*)?(?:ZONE\s*)?(\d{1,2})\s*([NS])?$/);
    if (!zone || (!zoneColumn && !zone[1] && !zone[3] && !/UTM|ZONE/.test(s))) return null;
    const z = Number(zone[2]);
    if (z < 1 || z > 60) return null;
    if (zone[1]?.startsWith('NAD')) return z <= 23 && zone[3] !== 'S' ? 26900 + z : null;
    return (zone[3] === 'S' ? 32700 : 32600) + z;
  }

  function buildSitesFromCsv(parsed, cfg) {
    const { headers, dataRows } = parsed;
    const { crsMode, xCol, yCol, nameCol, folderCol, descCol, colorCol, epsgCol, utmEpsg } = cfg;
    const fallbackEpsg = utmEpsg || getWORK_EPSG();
    const zoneColumn = /^(utm[ _-]*)?zone$/i.test(headers[epsgCol] || '');
    const dual = headers.some(h => /^easting$/i.test(h)) && headers.some(h => /^northing$/i.test(h));
    const projCache = new Map();
    const toWgs = code => {
      if (projCache.has(code)) return projCache.get(code);
      if (!code || !Number.isInteger(code)) return null;
      let entry = null;
      try {
        if (defineEPSG(code)) {
          const def = proj4.defs('EPSG:' + code);
          if (def?.projName !== 'longlat') entry = { fn: proj4('EPSG:' + code, 'EPSG:4326'), utm: def?.projName === 'utm' };
        }
      } catch (e) { entry = null; }
      projCache.set(code, entry);
      return entry;
    };

    const out = [], idKey = headers.find(h => /^site.?id$|^id$/i.test(h));
    let skipped = 0;
    const coreIdx = new Set([nameCol, xCol, yCol, folderCol, descCol, colorCol].filter(i => i >= 0));
    const extraCols = [];
    for (let c = 0; c < headers.length; c++) if (!coreIdx.has(c)) extraCols.push([c, headers[c]]);
    const isLl = crsMode === 'll', read = isLl ? angleOf : numOf, defCode = isLl ? 4326 : fallbackEpsg;
    const hexRe = /^#[0-9a-f]{6}$/i;

    for (let r = 0; r < dataRows.length; r++) {
      const row = dataRows[r];
      let xv = read(row[xCol]);
      const yv = read(row[yCol]);
      if (isLl && cfg.west && xv > 0) xv = -xv;
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) { skipped++; continue; }
      let lon, lat;
      const rawCode = epsgCol >= 0 ? String(row[epsgCol] ?? '').trim() : '';
      const code = rawCode ? resolveEpsgVal(rawCode, defCode, zoneColumn) : defCode;
      if (isLl) {
        // Exported files also include projected coordinates and their EPSG.
        if (code !== 4326 && code !== 4269 && !(dual && toWgs(code))) { skipped++; continue; }
        lon = xv; lat = yv;
        if (Math.abs(lat) > 90 || Math.abs(lon) > 180) { skipped++; continue; }
      } else {
        if (!rawCode && cfg.requireCode) { skipped++; continue; }
        const p = toWgs(code);
        if (!p) { skipped++; continue; }
        if (p.utm && (xv < 100000 || xv > 900000 || yv < 0 || yv > 10000000)) { skipped++; continue; }
        try { [lon, lat] = p.fn.forward([xv, yv]); }
        catch { skipped++; continue; }
        if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) { skipped++; continue; }
      }
      const name = (nameCol >= 0 && row[nameCol]) ? String(row[nameCol]).trim() : `Site ${out.length + 1}`;
      const folder = folderCol >= 0 ? String(row[folderCol] || '').trim() : '';
      const desc = descCol >= 0 ? String(row[descCol] || '').trim() : '';
      let color = colorCol >= 0 ? String(row[colorCol] || '').trim() : '';
      if (color && !hexRe.test(color)) color = '';
      const data = {};
      for (let i = 0; i < extraCols.length; i++) {
        const [c, h] = extraCols[i], val = row[c];
        if (val != null && val !== '') data[h] = val;
      }
      out.push({
        i: out.length, name, id: data[idKey] || '', desc, data, folder, color, ...(row.n && cfg.track && { row: row.n, raw: row }),
        kind: 'point', geoms: [{ type: 'point', lonlat: [[lon, lat]] }],
      });
    }
    // A column that is still empty, such as one to fill in, shows in the table too: the first site carries every column, in the file's order
    if (out.length && parsed.hasHeader) { const d = {}; headers.forEach((h, c) => { if (!coreIdx.has(c) && c < (parsed.width ?? headers.length) && !/^Column \d+$/.test(h)) d[h] = out[0].data[h] ?? ''; }); out[0].data = { ...d, ...out[0].data }; }
    return { out, skipped };
  }
  // ---- the table file itself, for the two-way link (src/app/sync.js) ----
  // cfg: the columns that were used, by name, so that the file can be read the same way again
  const COLS = ['xCol', 'yCol', 'nameCol', 'folderCol', 'descCol', 'colorCol', 'epsgCol'];
  const pickOf = (parsed, cfg) => ({ crsMode: cfg.crsMode, utmEpsg: cfg.utmEpsg, west: !!cfg.west, requireCode: !!cfg.requireCode, cols: Object.fromEntries(COLS.map(k => [k, parsed.headers[cfg[k]] ?? null])) });
  async function readSiteTable(file, pick) {
    const { openTable } = await import('./site-file.js?v=4');
    const doc = await openTable(file, JSZip), parsed = doc.rows.length > 1 && detectColumns(doc.rows); if (!parsed) throw new Error('it no longer has a table with coordinates');
    let cfg = { ...parsed, utmEpsg: getWORK_EPSG(), requireCode: true };
    if (pick) { cfg = { ...cfg, ...pick }; for (const k of COLS) cfg[k] = pick.cols[k] === null ? -1 : parsed.headers.indexOf(pick.cols[k]); if (cfg.xCol < 0 || cfg.yCol < 0) throw new Error(`the column “${pick.cols[cfg.xCol < 0 ? 'xCol' : 'yCol']}” is gone`); }
    const { out } = buildSitesFromCsv(parsed, { ...cfg, track: true }); if (!out.length) throw new Error('it no longer has any coordinates');
    return { doc, parsed, cfg, pick: pickOf(parsed, cfg), base: new Map(out.map(s => [s.row, s])) };
  }
  const short = (v, d) => String(+v.toFixed(d));
  function placeIn({ parsed, cfg, base }) {                    // the cells that hold the position of a site. raw: its row in the file, or null for a new row
    const cell = (r, c) => c >= 0 ? String(r?.[c] ?? '').trim() : '', some = base.values().next().value?.raw, zoneColumn = /^(utm[ _-]*)?zone$/i.test(parsed.headers[cfg.epsgCol] || '');
    const flat = (code, p) => { defineEPSG(code); return proj4('EPSG:4326', 'EPSG:' + code).forward(p); };
    return (s, raw) => {
      const [lon, lat] = s.geoms[0].lonlat[0], like = raw || some, said = cell(like, cfg.epsgCol), out = [];
      if (parsed.pairCol >= 0) return [[parsed.pairCol, parsed.pairLonFirst ? `${short(lon, 7)}, ${short(lat, 7)}` : `${short(lat, 7)}, ${short(lon, 7)}`]];
      if (cfg.crsMode === 'll') {
        out.push([cfg.xCol, short(cfg.west ? -lon : lon, 7)], [cfg.yCol, short(lat, 7)]); const e = numOf(cell(like, parsed.eastCol)), n = numOf(cell(like, parsed.northCol));
        if (e > 1000 && n > 1000) {                            // the file has eastings and northings as well: they follow, in the system they are in now
          const at = [angleOf(cell(like, cfg.xCol)), angleOf(cell(like, cfg.yCol))], z = Math.floor((lon + 180) / 6) + 1; if (cfg.west && at[0] > 0) at[0] = -at[0];
          const code = [resolveEpsgVal(said, 0, zoneColumn), getWORK_EPSG(), 26900 + z, 26899 + z, 26901 + z, 3400, 3401].find(c => { try { const p = c && c !== 4326 && c !== 4269 && flat(c, at); return p && Math.hypot(p[0] - e, p[1] - n) < 5; } catch (x) { return false; } });
          if (code) { const p = flat(code, [lon, lat]); out.push([parsed.eastCol, short(p[0], 3)], [parsed.northCol, short(p[1], 3)]); }
        }
      } else { const p = flat(resolveEpsgVal(said, cfg.utmEpsg || getWORK_EPSG(), zoneColumn), [lon, lat]); out.push([cfg.xCol, short(p[0], 3)], [cfg.yCol, short(p[1], 3)]); }
      if (!raw && said) out.push([cfg.epsgCol, said]); return out;
    };
  }

  function applyImportedSites(out, fname, append, skipped = 0, link = null) {
    if (!out.length) {
      toast('No valid coordinates. Check the X/Y columns, coordinate ranges and EPSG codes.', 4000);
      return false;
    }
    const table = link && new Map(out.map(s => [s.row, { ...s, data: { ...s.data }, geoms: [{ type: 'point', lonlat: [[...s.geoms[0].lonlat[0]]] }] }]));
    for (const s of out) delete s.raw;
    const k = addLayer(out, fname, append); if (link) linkFile(k, { ...link, base: table });
    toast(`${append ? 'Added' : 'Loaded'} ${out.length} site${out.length === 1 ? '' : 's'} from ${fname}${skipped ? ` (${skipped} row${skipped === 1 ? '' : 's'} skipped for invalid coordinates or CRS)` : ''}`, 3200);
    return true;
  }

  // ---- CSV Column Mapper Modal (for unusual / headerless CSVs or manual override) ----
  let mapDlg = null, mapDone = null;
  function openCsvMapper(parsed, fname, defaultAppend, link) {
    mapDone?.();
    const { headers, dataRows } = parsed;
    const opts = (sel, allowNone) =>
      (allowNone ? `<option value="-1"${sel < 0 ? ' selected' : ''}>(none)</option>` : '') +
      headers.map((h, i) => `<option value="${i}"${i === sel ? ' selected' : ''}>${esc(h)}</option>`).join('');

    const workEpsg = getWORK_EPSG();
    const utmZones = [];
    for (let z = 7; z <= 22; z++) utmZones.push([26900 + z, `NAD83 UTM ${z}N (EPSG:${26900 + z})`]);
    if (!utmZones.some(([c]) => c === workEpsg)) utmZones.unshift([workEpsg, `Current CRS (EPSG:${workEpsg})`]);

    mapDlg = document.createElement('div');
    mapDlg.id = 'csvMapDlg';
    mapDlg.innerHTML = `<div class="card">
      <div class="hd"><b>Import table · ${esc(fname)}</b><button type="button" id="cmX" title="Cancel (Esc)">✕</button></div>
      <div class="stat">${dataRows.length} rows detected · match your Name and coordinate columns below.</div>
      <div class="cmGrid">
        <label>Name column</label><select id="cmName">${opts(parsed.nameCol, true)}</select>
        <label>Coordinates</label><select id="cmCrs"><option value="ll"${parsed.crsMode === 'll' ? ' selected' : ''}>Latitude / Longitude (WGS84)</option><option value="utm"${parsed.crsMode === 'utm' ? ' selected' : ''}>UTM Easting / Northing</option></select>
        <label id="cmXLbl">${parsed.crsMode === 'll' ? 'Longitude (X)' : 'Easting (X)'}</label><select id="cmXCol">${opts(parsed.xCol >= 0 ? parsed.xCol : 0, false)}</select>
        <label id="cmYLbl">${parsed.crsMode === 'll' ? 'Latitude (Y)' : 'Northing (Y)'}</label><select id="cmYCol">${opts(parsed.yCol >= 0 ? parsed.yCol : Math.min(1, headers.length - 1), false)}</select>
        <label class="cmUtm">CRS column</label><select id="cmCode" class="cmUtm">${opts(parsed.epsgCol, true)}</select>
        <label class="cmUtm">CRS for missing codes</label><select id="cmEpsg" class="cmUtm">${utmZones.map(([c, l]) => `<option value="${c}"${c === workEpsg ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <label class="cmLl">Longitudes</label><label class="cmLl cmWest"><input type="checkbox" id="cmWest"${parsed.west ? ' checked' : ''}> West of Greenwich, minus sign missing</label>
        <label>Notes / Description</label><select id="cmDesc">${opts(parsed.descCol, true)}</select>
      </div>
      <div class="cmPrev"><table><thead><tr>${headers.slice(0, 6).map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
        dataRows.slice(0, 3).map(r => `<tr>${headers.slice(0, 6).map((_, i) => `<td>${esc((r[i] || '').slice(0, 28))}</td>`).join('')}</tr>`).join('')
      }</tbody></table></div>
      <div class="ft">
        <label class="cmApp"><input type="checkbox" id="cmAppend"${defaultAppend ? ' checked' : ''}> Add to existing sites</label>
        <div class="row" style="gap:6px"><button type="button" id="cmCancel">Cancel</button><button type="button" id="cmGo" class="pri">Import ${dataRows.length} rows</button></div>
      </div>
    </div>`;
    document.body.appendChild(mapDlg);

    const syncCrs = () => {
      const isUtm = mapDlg.querySelector('#cmCrs').value === 'utm';
      mapDlg.querySelector('#cmXLbl').textContent = isUtm ? 'Easting (X)' : 'Longitude (X)';
      mapDlg.querySelector('#cmYLbl').textContent = isUtm ? 'Northing (Y)' : 'Latitude (Y)';
      mapDlg.querySelectorAll('.cmUtm').forEach(el => el.classList.toggle('hidden', !isUtm));
      mapDlg.querySelectorAll('.cmLl').forEach(el => el.classList.toggle('hidden', isUtm));
    };
    syncCrs();
    mapDlg.querySelector('#cmCrs').onchange = syncCrs;
    let done; const closed = new Promise(r => { done = r; }), me = mapDlg, close = mapDone = () => { me.remove(); if (mapDlg === me) mapDlg = mapDone = null; done(); };
    mapDlg.querySelector('#cmX').onclick = close;
    mapDlg.querySelector('#cmCancel').onclick = close;
    mapDlg.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') close(); });
    mapDlg.addEventListener('keyup', e => e.stopPropagation());
    mapDlg.querySelector('#cmGo').onclick = () => {
      const cfg = {
        crsMode: mapDlg.querySelector('#cmCrs').value,
        nameCol: +mapDlg.querySelector('#cmName').value,
        xCol: +mapDlg.querySelector('#cmXCol').value,
        yCol: +mapDlg.querySelector('#cmYCol').value,
        folderCol: parsed.folderCol,
        descCol: +mapDlg.querySelector('#cmDesc').value,
        colorCol: parsed.colorCol,
        epsgCol: mapDlg.querySelector('#cmCrs').value === 'utm' ? +mapDlg.querySelector('#cmCode').value : parsed.epsgCol,
        utmEpsg: +mapDlg.querySelector('#cmEpsg').value,
        west: mapDlg.querySelector('#cmWest').checked,
      };
      if (cfg.xCol === cfg.yCol) return toast('Choose different columns for X and Y.', 3500);
      const append = mapDlg.querySelector('#cmAppend').checked;
      const { out, skipped } = buildSitesFromCsv(parsed, { ...cfg, track: !!link });
      if (applyImportedSites(out, fname, append, skipped, link && { ...link, parsed, cfg, pick: pickOf(parsed, cfg) })) close();
    };
    return closed;                                             // the next file waits until this one is settled
  }

  // ---- shapefiles and DXF drawings: any mix of .shp with the files beside it, .dxf, and .zip files that hold them ----
  const crsName = c => c === 4326 ? 'Latitude / longitude' : c >= 3400 && c <= 3403 ? `Alberta 10TM ${c % 2 ? 'Resource' : 'Forest'}${c > 3401 ? ', CSRS' : ''}` : (d => d?.projName === 'utm' ? `${c >= 26901 && c <= 26923 ? 'NAD83' : c > 32600 && c < 32800 ? 'WGS84' : 'NAD83(CSRS)'} UTM ${d.zone}${d.utmSouth ? 'S' : 'N'}` : 'EPSG:' + c)((defineEPSG(c), proj4.defs('EPSG:' + c)));
  const toLonLat = def => { const f = proj4(def, 'EPSG:4326'); return p => f.forward([p[0], p[1]]); };
  const fits = p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
  function fromPrj(wkt) {                                      // the .prj file. NAD27 needs a shift: this one is good to about 10 m in western Canada
    const old = /North_American_1927|NAD_?1927|NAD27/i.test(wkt), key = 'SW:' + wkt.trim();
    if (!proj4.defs(key)) { proj4.defs(key, wkt.trim()); const d = proj4.defs(key); if (!d) throw new Error('unknown coordinate system'); if (old) { const c = { ...d, nadgrids: undefined, datumCode: undefined, datumName: undefined, datum: undefined, datum_params: ['-7', '162', '188'], a: 6378206.4, b: 6356583.8, ellps: 'clrk66' }; delete c.nadgrids; delete c.datumCode; delete c.datum; proj4.defs(key, c); } }
    return { to: toLonLat(key), old };
  }
  // No .prj: the LiDAR's own system if the file lands on the LiDAR, or else a question. Returns null when it was cancelled.
  async function askCrs(name, mid, geo) {
    const work = +getWORK_EPSG(), I = getINDEX?.()?.bounds, b = I ? [I.x0, I.y0, I.x1, I.y1] : null;
    if (b && mid[0] > b[0] - 2000 && mid[0] < b[2] + 2000 && mid[1] > b[1] - 2000 && mid[1] < b[3] + 2000) { defineEPSG(work); return { to: toLonLat('EPSG:' + work), said: `Placed in ${crsName(work)}, like your LiDAR` }; }
    if (!geo && Math.abs(mid[1]) < 1e6) throw new Error('its coordinates are local to the drawing, so it has no place on the map. Save it in UTM or 10TM.');
    const codes = geo ? [4326] : [...new Set([work, ...Array.from({ length: 16 }, (_, i) => 26907 + i), 3400, 3401])];
    codes.forEach(c => defineEPSG(c)); busy(null); mapDone?.();
    const me = mapDlg = document.createElement('div'); me.id = 'csvMapDlg'; me.setAttribute('role', 'dialog'); me.setAttribute('aria-label', 'Coordinate system');
    me.innerHTML = `<form class="card"><div class="hd"><b>${esc(name)}</b><button type="button" data-a="x" title="Cancel (Esc)" aria-label="Cancel">✕</button></div>
      <div class="stat">This file does not say which coordinate system it uses.</div>
      <div class="cmGrid"><label for="crsPick">Coordinates</label><select id="crsPick">${codes.map(c => `<option value="${c}">${esc(crsName(c))}</option>`).join('')}</select><span></span><span class="stat" id="crsAt" style="margin:0"></span></div>
      <div class="ft"><span></span><div class="row" style="gap:6px"><button type="button" data-a="x">Cancel</button><button class="pri">Add to map</button></div></div></form>`;
    document.body.appendChild(me); const pick = me.querySelector('select'), show = () => { const [lon, lat] = toLonLat('EPSG:' + pick.value)(mid); me.querySelector('#crsAt').textContent = fits([lon, lat]) ? `Its middle lands at ${lat.toFixed(4)}, ${lon.toFixed(4)}` : 'That does not fit this file'; }; show(); pick.onchange = show; pick.focus();
    const code = await new Promise(done => {
      const end = v => { me.remove(); if (mapDlg === me) mapDlg = mapDone = null; done(v); }; mapDone = () => end(null);
      me.querySelectorAll('[data-a=x]').forEach(k => { k.onclick = () => end(null); }); me.querySelector('form').onsubmit = e => { e.preventDefault(); end(+pick.value); };
      me.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') end(null); }); me.addEventListener('keyup', e => e.stopPropagation());
    });
    return code ? { to: toLonLat('EPSG:' + code) } : null;
  }
  async function loadVectors(files, opts = {}) {
    let append = opts.append ?? appendNext, n = 0; appendNext = false; await reading; const say = [];
    const bad = (name, e) => { console.error(name, e); say.push(`Could not read ${name}: ${e.message}`); };
    try {
      const { readShp, readDbf, shpFeatures, readDxf, groups } = await import('./vector-files.js?v=2');
      let list = [...files].filter(f => !/\.zip$/i.test(f.name)), sets = groups(list);
      for (const z of files) if (/\.zip$/i.test(z.name)) try {
        busy('Opening ' + z.name + '…'); await tick(); const zip = await JSZip.loadAsync(z).catch(() => { throw new Error('this is not a zip file, or it is damaged.'); }), inside = [];
        for (const e of Object.values(zip.files)) if (!e.dir && !/(^|\/)(__MACOSX|\.)/.test(e.name) && /\.(shp|dbf|prj|cpg|dxf)$/i.test(e.name)) inside.push(new File([await e.async('blob')], e.name.replace(/^.*\//, '')));
        const found = groups(inside); if (!found.length) throw new Error('there is no shapefile or DXF in it.'); sets.push(...found);
      } catch (e) { bad(z.name, e); }
      if (!sets.length && !say.length) return toast('Pick the .shp file together with the files beside it: .dbf and .prj', 5000);
      for (const g of sets) try {
        busy('Reading ' + g.name + '…'); await tick(); const sites = []; let crs = null, asked = false, skipped = 0;
        for (const p of g.parts) {
          let feats, left = [];
          if (p.dxf) { const head = new Uint8Array(await p.dxf.slice(0, 22).arrayBuffer()); ({ feats, left } = await readDxf(/^AutoCAD Binary/.test(new TextDecoder().decode(head)) ? 'AutoCAD Binary DXF' : await readText(p.dxf))); }
          else feats = shpFeatures(await readShp(await p.shp.arrayBuffer()), p.dbf ? await readDbf(await p.dbf.arrayBuffer(), p.cpg ? await p.cpg.text() : '') : null, p.title);
          if (left.length) say.push(`Left out of ${g.name}: ${left.join(', ')}`); if (!feats.length) continue;
          if (p.prj) try { crs = fromPrj(await readText(p.prj)); if (!fits(crs.to(feats[0].geoms[0].xy[0]))) crs = null; else if (crs.old) say.push('NAD27 shapes may be off by up to 15 m'); } catch (e) { console.warn('prj', e); crs = null; }
          if (!crs) {
            const xs = feats.map(f => f.geoms[0].xy[0][0]).sort((a, b) => a - b), ys = feats.map(f => f.geoms[0].xy[0][1]).sort((a, b) => a - b), k = feats.length >> 1;
            crs = await askCrs(g.name, [xs[k], ys[k]], feats.every(f => f.geoms.every(q => q.xy.every(fits)))); if (!crs) { asked = true; break; } busy('Reading ' + g.name + '…'); await tick(); if (crs.said) say.push(crs.said);
          }
          for (let i = 0; i < feats.length; i++) {
            const f = feats[i], geoms = []; if (i % 3000 === 2999) await new Promise(r => setTimeout(r, 0));
            for (const q of f.geoms) { const lonlat = q.xy.map(crs.to); if (!lonlat.every(fits)) continue; geoms.push(unpackGeom({ type: q.type, lonlat, ...(q.holes && { holes: q.holes.map(h => h.map(crs.to)) }) })); }
            if (!geoms.length) { skipped++; continue; } const id = Object.keys(f.data).find(k => /^site.?id$|^id$/i.test(k));
            sites.push({ i: 0, name: f.name, id: id ? f.data[id] : '', desc: f.desc, data: f.data, folder: f.folder, color: '', kind: geoms[0].type, geoms });
          }
        }
        if (asked) continue; if (!sites.length) throw new Error('it has no shapes that can be placed on the map.');
        addLayer(sites, g.name, append); append = true; n += sites.length; if (skipped) say.push(`${skipped} shapes without a usable place were left out`);
      } catch (e) { bad(g.name, e); }
      if (n) say.unshift(`Added ${n.toLocaleString()} ${n === 1 ? 'shape' : 'shapes'}`);
      if (say.length) toast([...new Set(say)].join('. ').replace(/\.\. /g, '. '), n && say.length === 1 ? 2600 : 7000);
    } finally { busy(null); }
  }

  // ---- Unified file entry point (.csv, .tsv, .txt, .xlsx, .kml, .kmz) ----
  async function loadFile(file, opts = {}) {
    const append = opts.append ?? appendNext;
    appendNext = false; await reading;
    try {
      busy('Reading ' + file.name + '…'); await tick();
      if (/\.xls$/i.test(file.name)) throw new Error('the old .xls format is not supported. In Excel, use Save As and pick .xlsx.');
      const excel = /\.xls[xm]$/i.test(file.name);
      if (excel || /\.(csv|tsv|txt)$/i.test(file.name)) {
        const doc = opts.doc || await (await import('./site-file.js?v=4')).openTable(file, JSZip), { rows, others } = doc, link = opts.handle && { handle: opts.handle, doc, stamp: file.size + ':' + file.lastModified };
        busy(null);
        if (rows.length < 2) { toast('The table needs a header row and at least 1 row of data.', 3500); return; }
        const parsed = detectColumns(rows);
        if (!parsed) { toast('Could not parse columns in ' + file.name, 3500); return; }
        const needsCrs = parsed.crsMode === 'utm' && (parsed.epsgCol < 0 ||
          parsed.dataRows.some(row => !String(row[parsed.epsgCol] ?? '').trim()));
        if (parsed.confident && !needsCrs && !opts.forceMap) {
          const cfg = { ...parsed, utmEpsg: getWORK_EPSG(), requireCode: true }, { out, skipped } = buildSitesFromCsv(parsed, { ...cfg, track: !!link });
          if (out.length) {
            applyImportedSites(out, file.name, append, skipped, link && { ...link, parsed, cfg, pick: pickOf(parsed, cfg) });
            const say = [parsed.note, others.length && `Other sheets with coordinates were not loaded: ${others.join(', ')}.`].filter(Boolean).join(' ');
            if (say) toast(say, 6000);
            return;
          }
        }
        await openCsvMapper(parsed, file.name, append, link);
        return;
      }

      // KML / KMZ
      const { text, big } = opts.kml || await readKml(await utf8Kml(file), JSZip).catch(e => { throw /central directory|zip file/i.test(e.message) ? new Error('this is not a KMZ file, or it is damaged.') : e; });
      let k;
      if (append && getSITES().length) {
        k = addLayer(parseKml(text, file.name, big, true), file.name, true);
      } else {
        parseKml(text, file.name, big);
        syncStat();
        saveSites();
        k = SETS.find(x => x.name === file.name) || SETS[0];
      }
      if (opts.handle && k) linkFile(k, { kind: /\.kmz$/i.test(file.name) ? 'kmz' : 'kml', handle: opts.handle, stamp: file.size + ':' + file.lastModified });
    } catch (err) {
      console.error(err);
      toast('Could not read file: ' + err.message, 6000);
    } finally {
      busy(null);
    }
  }

  // ---- Site Editor Card ----
  const ed = document.createElement('div');
  ed.id = 'siteEdCard';
  ed.className = 'hidden';
  ed.innerHTML = `<div class="hd"><b id="seTitle">Edit site</b><span id="seKind" class="k"></span><button type="button" id="seX" title="Close (Esc)">✕</button></div>
    <div class="seGrid">
      <label>Name</label><input type="text" id="seName" placeholder="Site name">
      <label>Category</label><input type="text" id="seFold" placeholder="Category / group (optional)">
      <label>Color</label><div class="seCols" id="seCols">${COLORS.map(([hex, lbl, sw]) => `<button type="button" data-c="${hex}" title="${lbl}"><i style="background:${sw}"></i></button>`).join('')}</div>
    </div>
    <div id="seCoords">
      <div class="seCoordRow">
        <label>Lat<input type="text" id="seLat" inputmode="decimal"></label>
        <label>Lon<input type="text" id="seLon" inputmode="decimal"></label>
      </div>
      <div class="seCoordRow">
        <label>Easting<input type="text" id="seE" inputmode="decimal"></label>
        <label>Northing<input type="text" id="seN" inputmode="decimal"></label>
        <button type="button" id="seMove" title="Click or drag on the 2D map to relocate">Move</button>
      </div>
    </div>
    <textarea id="seDesc" rows="2" placeholder="Notes / description"></textarea>
    <div id="seExtra" class="seExtra hidden"></div>
    <div class="ft">
      <button type="button" id="seDel" class="danger">Delete</button>
      <div style="display:flex;gap:6px"><button type="button" id="seGo">Go to</button><button type="button" id="seDone" class="pri">Done</button></div>
    </div>`;
  document.body.appendChild(ed);

  function stopMove() {
    if (moveMk) { map.removeLayer(moveMk); moveMk = null; }
    movingSite = null;
    const mb = ed.querySelector('#seMove');
    if (mb) mb.classList.remove('on');
    if (!placing) map.getContainer().style.cursor = '';
  }

  function stopPlace() {
    placing = false;
    const nb = $('addSiteBtn');
    if (nb) nb.classList.remove('on');
    if (!movingSite) map.getContainer().style.cursor = '';
  }

  function fillEditor() {
    if (!cur) return;
    ed.querySelector('#seTitle').textContent = cur.name || 'Edit site';
    ed.querySelector('#seKind').textContent = cur.kind === 'point' ? 'Point' : cur.kind === 'line' ? 'Line' : 'Polygon';
    if (document.activeElement !== ed.querySelector('#seName')) ed.querySelector('#seName').value = cur.name || '';
    if (document.activeElement !== ed.querySelector('#seFold')) ed.querySelector('#seFold').value = cur.folder || '';
    if (document.activeElement !== ed.querySelector('#seDesc')) ed.querySelector('#seDesc').value = cur.desc || '';
    ed.querySelectorAll('#seCols button').forEach(b => b.classList.toggle('on', (b.dataset.c || '') === (cur.color || '')));
    const isPt = cur.kind === 'point' && cur.geoms[0] && cur.geoms[0].lonlat[0];
    ed.querySelector('#seCoords').classList.toggle('hidden', !isPt);
    if (isPt) {
      const [lon, lat] = cur.geoms[0].lonlat[0];
      if (document.activeElement !== ed.querySelector('#seLat')) ed.querySelector('#seLat').value = lat.toFixed(6);
      if (document.activeElement !== ed.querySelector('#seLon')) ed.querySelector('#seLon').value = lon.toFixed(6);
      if (document.activeElement !== ed.querySelector('#seE')) ed.querySelector('#seE').value = isFinite(cur.E) ? cur.E.toFixed(1) : '';
      if (document.activeElement !== ed.querySelector('#seN')) ed.querySelector('#seN').value = isFinite(cur.N) ? cur.N.toFixed(1) : '';
    }
    const ex = ed.querySelector('#seExtra');
    const keys = cur.data ? Object.keys(cur.data).filter(k => cur.data[k] !== '') : [];
    if (keys.length) {
      ex.classList.remove('hidden');
      ex.innerHTML = `<div class="k">Attributes (${keys.length})</div>` +
        keys.slice(0, 8).map(k => `<div><b>${esc(k)}:</b> ${esc(String(cur.data[k]))}</div>`).join('') +
        (keys.length > 8 ? `<div class="k">+${keys.length - 8} more (preserved on export)</div>` : '');
    } else {
      ex.classList.add('hidden');
      ex.innerHTML = '';
    }
  }

  function openEditor(s) {
    if (!s) return;
    stopPlace(); stopMove();
    cur = s;
    setSelected(s);
    ed.classList.remove('hidden');
    fillEditor();
    renderSites();
    drawMini();
  }

  function closeEditor() {
    if (!cur) return;
    stopMove();
    cur = null;
    ed.classList.add('hidden');
  }

  function updatePointLonLat(s, lon, lat) {
    if (!s || s.kind !== 'point' || !Number.isFinite(lon) || !Number.isFinite(lat)) return;
    s.geoms[0].lonlat[0] = [lon, lat];
    commitAll(false);
    if (cur === s) fillEditor();
  }

  function startMoveOnMap() {
    if (!cur || cur.kind !== 'point') return;
    if (movingSite === cur) { stopMove(); return; }
    stopPlace();
    if (!document.body.classList.contains('bigmap')) toggleBig(true);
    movingSite = cur;
    ed.querySelector('#seMove').classList.add('on');
    const [lon, lat] = cur.geoms[0].lonlat[0];
    map.getContainer().style.cursor = 'crosshair';
    moveMk = L.marker([lat, lon], {
      draggable: true,
      icon: L.divIcon({ className: 'seMovePin', iconSize: [22, 22], iconAnchor: [11, 11], html: '<i></i>' }),
    }).addTo(map);
    moveMk.on('drag', ev => {
      const ll0 = ev.target.getLatLng();
      if (getSITES().length < 2000) updatePointLonLat(cur, ll0.lng, ll0.lat);      // a long list would make the drag stutter
    });
    moveMk.on('dragend', ev => { const p = ev.target.getLatLng(); updatePointLonLat(cur, p.lng, p.lat); toast('Site moved', 1400); });
    toast('Drag the pulsing target or click anywhere on the map to move this site', 2800);
  }

  let edDrawT = 0;
  const edRedraw = () => { clearTimeout(edDrawT); edDrawT = setTimeout(() => { renderSites(); buildOverlay(); drawMini(); }, 180); };
  ed.querySelector('#seName').addEventListener('input', e => {
    if (!cur) return;
    cur.name = e.target.value.trim() || '(unnamed)';
    ed.querySelector('#seTitle').textContent = cur.name;
    edRedraw(); saveSoon(cur.set);
  });
  ed.querySelector('#seFold').addEventListener('input', e => {
    if (!cur) return;
    cur.folder = e.target.value.trim();
    edRedraw(); saveSoon(cur.set);
  });
  ed.querySelector('#seDesc').addEventListener('input', e => {
    if (!cur) return;
    cur.desc = e.target.value;
    saveSoon(cur.set);
  });
  ed.querySelector('#seCols').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || !cur) return; b.blur();
    cur.color = b.dataset.c || '';
    fillEditor(); renderSites(); buildOverlay(); drawMini(); saveSoon(cur.set);
  });
  // A box shows a rounded number: while its text is the same, the exact one counts
  const one = (id, read, now, dp) => { const t = ed.querySelector(id).value.trim(); return Number.isFinite(now) && t === now.toFixed(dp) ? now : read(t); };
  const wrong = () => { toast('That is not a valid position', 2200); document.activeElement?.blur?.(); fillEditor(); };
  const applyLLInputs = () => {
    if (!cur || cur.kind !== 'point') return;
    const [lon0, lat0] = cur.geoms[0].lonlat[0], lat = one('#seLat', angleOf, lat0, 6), lon = one('#seLon', angleOf, lon0, 6);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      if (lat === lat0 && lon === lon0) return;
      updatePointLonLat(cur, lon, lat);
      if (moveMk) moveMk.setLatLng([lat, lon]);
    } else wrong();
  };
  const applyENInputs = () => {
    if (!cur || cur.kind !== 'point') return;
    const E = one('#seE', numOf, cur.E, 1), N = one('#seN', numOf, cur.N, 1); if (E === cur.E && N === cur.N) return;
    const [lat, lon] = Number.isFinite(E) && Number.isFinite(N) ? ll(E, N) : [NaN, NaN];
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      updatePointLonLat(cur, lon, lat);
      if (moveMk) moveMk.setLatLng([lat, lon]);
    } else wrong();
  };
  ed.querySelector('#seLat').addEventListener('change', applyLLInputs);
  ed.querySelector('#seLon').addEventListener('change', applyLLInputs);
  ed.querySelector('#seE').addEventListener('change', applyENInputs);
  ed.querySelector('#seN').addEventListener('change', applyENInputs);
  ed.querySelector('#seMove').onclick = e => { e.currentTarget.blur(); startMoveOnMap(); };
  ed.querySelector('#seX').onclick = closeEditor;
  ed.querySelector('#seDone').onclick = closeEditor;
  ed.querySelector('#seGo').onclick = e => {
    e.currentTarget.blur();
    if (!cur) return;
    const s = cur;
    if (document.body.classList.contains('bigmap') && isFinite(s.E) && isFinite(s.N)) {
      map.setView(ll(s.E, s.N), Math.max(map.getZoom(), 15), { animate: true });
    } else {
      goSite(s);
    }
  };
  ed.querySelector('#seDel').onclick = e => {
    e.currentTarget.blur();
    if (!cur) return;
    const s = cur, list = getSITES(), idx = list.indexOf(s);
    closeEditor();
    if (idx >= 0) {
      if (getSelected() === s) setSelected(null);
      dropSites([s], s.name);
      toast(`Deleted “${s.name}”. Undo is in the Layers panel.`, 2600);
    }
  };
  ed.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') closeEditor(); });
  ed.addEventListener('keyup', e => e.stopPropagation());

  // ---- Add New Site ----
  function addPointAt(lon, lat) {
    const list = getSITES();
    const s = {
      i: list.length,
      name: `Site ${list.length + 1}`,
      id: '', desc: '', data: {}, folder: '', color: '',
      kind: 'point', geoms: [{ type: 'point', lonlat: [[lon, lat]] }],
    };
    const k = SETS.find(x => x.id === targetSet()) || SETS.find(x => x.name === 'My sites');      // the layer picked in the panel, or My sites
    if (k) s.set = k.id; else addSet('My sites', [s]);
    list.push(s);
    commitAll(false);
    openEditor(s);
    setTimeout(() => { const ni = ed.querySelector('#seName'); if (ni) { ni.focus(); ni.select(); } }, 30);
    return s;
  }

  function startNewSite() {
    if (placing) { stopPlace(); return; }
    stopMove();
    const T = getT();
    // In 3D with terrain loaded and map closed: drop right at current 3D view/vehicle
    if (!document.body.classList.contains('bigmap') && T) {
      const mode = getMode(), truck = getTruck(), heli = getHeli(), orbit = getOrbit(), cam = getCamera();
      let x = 0, zz = 0;
      if (mode === 'drive' && truck) { x = truck.pos.x; zz = truck.pos.z; }
      else if (mode === 'heli' && heli) { x = heli.pos.x; zz = heli.pos.z; }
      else if (mode === 'orbit' && orbit) { x = orbit.target.x; zz = orbit.target.z; }
      else if (cam) { x = cam.position.x; zz = cam.position.z; }
      const [lat, lon] = ll(x + T.cx, T.cy - zz);
      addPointAt(lon, lat);
      toast('New site placed at 3D view — edit details & export anytime', 2200);
      return;
    }
    if (!document.body.classList.contains('bigmap')) toggleBig(true);
    placing = true;
    const nb = $('addSiteBtn');
    if (nb) nb.classList.add('on');
    map.getContainer().style.cursor = 'crosshair';
    toast('Click anywhere on the map to place a new site (Esc to cancel)', 2600);
  }

  function onMapClick(latlng) {
    if (movingSite && movingSite.kind === 'point') {
      updatePointLonLat(movingSite, latlng.lng, latlng.lat);
      if (moveMk) moveMk.setLatLng(latlng);
      ignoreClickUntil = performance.now() + 250;
      toast('Site relocated', 1400);
      return true;
    }
    if (placing) {
      stopPlace();
      ignoreClickUntil = performance.now() + 250;
      addPointAt(latlng.lng, latlng.lat);
      return true;
    }
    return false;
  }

  // ---- Exporters: CSV & KMZ ----
  const stamp = () => { const d = new Date(), z = v => String(v).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`; };
  const slugOf = n => n.replace(/\.(csv|tsv|txt|xls[xm]?|kml|kmz|shp|dxf)(?=( \(\d+\))?$)/i, '').replace(/[^\w.\-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'sites';
  const baseSlug = () => {
    const [first, ...more] = (sourceName() || 'sites').split(' + ');
    return slugOf(first) + (more.length ? `_and_${more.length}_more` : '');
  };

  function sampleElev(E, N) {
    if (!Number.isFinite(E) || !Number.isFinite(N)) return NaN;
    const z1 = heightAt ? heightAt(E, N) : NaN;
    if (Number.isFinite(z1)) return z1;
    const lmap = getLMAP ? getLMAP() : null;
    const sp = lmap && lmap.sampleAt ? lmap.sampleAt(E, N) : null;
    return sp && Number.isFinite(sp.z) ? sp.z : NaN;
  }

  // Rows for CSV and Excel. Easting and northing follow the chosen coordinate system.
  // Omit the Folder column when no exported site has a folder value (avoids phantom empty columns on CSV round-trips).
  function siteTable(epsg = getWORK_EPSG(), list = getSITES()) {
    const hasFolder = list.some(s => String(s.folder || '').trim() !== '');
    const core = hasFolder
      ? ['Name', 'Folder', 'Kind', 'Description', 'Latitude', 'Longitude', 'Easting', 'Northing', 'EPSG', 'Elevation_m', 'Color']
      : ['Name', 'Kind', 'Description', 'Latitude', 'Longitude', 'Easting', 'Northing', 'EPSG', 'Elevation_m', 'Color'];
    const extraKeys = [], extraSet = new Set();
    for (let i = 0; i < list.length; i++) {
      const d = list[i].data;
      if (!d) continue;
      for (const k in d) {
        if (!extraSet.has(k) && isOwn(k, d)) { extraSet.add(k); extraKeys.push(k); }
      }
    }
    defineEPSG(epsg);
    const plane = proj4.defs('EPSG:' + epsg)?.projName !== 'longlat', to = plane && +epsg !== +getWORK_EPSG() ? proj4('EPSG:4326', 'EPSG:' + epsg) : null;
    const rows = [[...core, ...extraKeys.map(outName)]];
    for (const s of list) {
      const [lat, lon] = s.kind === 'point' && s.geoms[0]?.lonlat?.[0]
        ? [s.geoms[0].lonlat[0][1], s.geoms[0].lonlat[0][0]]
        : Number.isFinite(s.E) && Number.isFinite(s.N)
        ? ll(s.E, s.N)
        : (s.geoms[0] && s.geoms[0].lonlat[0] ? [s.geoms[0].lonlat[0][1], s.geoms[0].lonlat[0][0]] : [NaN, NaN]);
      const z = elevOf(s);
      const [pE, pN] = !plane ? [NaN, NaN] : to && Number.isFinite(lat) ? to.forward([lon, lat]) : [s.E, s.N];
      rows.push([
        s.name || '',
        ...(hasFolder ? [s.folder || ''] : []),
        s.kind || 'point', s.desc || '',
        Number.isFinite(lat) ? lat.toFixed(7) : '',
        Number.isFinite(lon) ? lon.toFixed(7) : '',
        Number.isFinite(pE) ? pE.toFixed(2) : '',
        Number.isFinite(pN) ? pN.toFixed(2) : '',
        epsg,
        Number.isFinite(z) ? z.toFixed(2) : '',
        siteColor(s),
        ...extraKeys.map(k => (s.data && s.data[k] != null) ? s.data[k] : ''),
      ]);
    }
    return { rows, numeric: new Set(hasFolder ? [4, 5, 6, 7, 8, 9] : [3, 4, 5, 6, 7, 8]) };
  }
  // Elevation from the LiDAR under the site, or else the one that came with the file
  function elevOf(s) {
    const z = sampleElev(s.E, s.N); if (Number.isFinite(z)) return z;
    const k = Object.keys(s.data || {}).find(n => /^elevation_m$/i.test(n)), v = k ? parseFloat(s.data[k]) : NaN;
    return Number.isFinite(v) ? v : NaN;
  }
  const flat = p => Float64Array.from({ length: p.length * 2 }, (_, i) => p[i >> 1][i & 1]);
  // Everything the export worker needs, as plain data
  // list and name: a part of the sites, such as one folder. Without them, all sites.
  function exportJob(fmt, epsg = getWORK_EPSG(), list = getSITES(), name = '') {
    const job = { fmt, epsg, workEpsg: getWORK_EPSG(), name: `${name ? slugOf(name) : baseSlug()}_${stamp()}`, title: name || sourceName() || 'SlopeWalk Sites' };
    if (fmt === 'csv' || fmt === 'xlsx') { const { rows, numeric } = siteTable(epsg, list); return { ...job, rows, numeric: [...numeric] }; }
    job.feats = list.map(s => ({
      name: s.name || '', folder: s.folder || '', desc: s.desc || '', color: siteColor(s), kind: s.kind || 'point', data: s.data || {}, E: s.E, N: s.N, z: elevOf(s),
      geoms: s.geoms.filter(g => g.flat ? g.count : g.lonlat.length).map(g => ({ type: g.type === 'point' || g.type === 'line' ? g.type : 'poly', flat: g.flat || flat(g.lonlat), holes: (g.holes || []).map(flat) })),
    })).filter(f => f.geoms.length);
    return job;
  }
  async function exportSites(fmt) {
    const n = getSITES().length;
    if (!n) return toast('No sites to export', 1600);
    busy('Exporting…'); await tick();
    try {
      const { runExport, saveBlob } = await import('./export-run.js?v=2');
      const [f] = await runExport(exportJob(fmt), { proj4, JSZip, defineEPSG });
      saveBlob(f.blob, f.name);
      toast(`Exported ${n} ${n === 1 ? 'site' : 'sites'} → ${f.name}`, 2200);
    } catch (err) { console.error(err); toast('Could not export: ' + err.message, 6000); }
    finally { busy(null); }
  }
  async function readKmlFile(file) {
    const { text, big } = await readKml(await utf8Kml(file), JSZip);
    return parseKml(text, file.name, big, true);
  }
  async function writeKmlBlob(list, name, kind) {
    const job = exportJob('kmz', getWORK_EPSG(), list, name.replace(/\.km[lz]$/i, ''));
    const { kml } = await import('./export-core.js?v=7');
    const xml = kml(job.feats, { title: job.title, epsg: job.epsg });
    if (kind === 'kml') return new Blob([xml], { type: 'application/vnd.google-earth.kml+xml' });
    const { Zip } = await import('./zip.js');
    const z = new Zip(JSZip); z.file('doc.kml', xml);
    return z.blob('application/vnd.google-earth.kmz', false);
  }
  const exportCsv = () => exportSites('csv'), exportKmz = () => exportSites('kmz');

  // Used by the Layers panel: put another list in place (removing and undoing), and rename the list
  function replaceAll(list) {
    closeEditor(); stopPlace();
    setSITES(list); setSelected(null);
    commitAll(false);
  }
  // ---- in and out of a .slopewalk package: plain lists of coordinates, exact ----
  const plainSite = s => ({ name: s.name || '(unnamed)', id: s.id || '', desc: s.desc || '', data: s.data || {}, folder: s.folder || '', color: s.color || '', kind: s.kind || 'point',
    geoms: s.geoms.map(g => ({ type: g.type, lonlat: g.flat ? Array.from({ length: g.count }, (_, i) => g.at(i)) : g.lonlat, ...(g.holes?.length && { holes: g.holes }) })) });
  const pack = keep => SETS.map(k => ({ name: k.name, color: k.color, fade: k.fade, by: k.by, ...(k.dir && { dir: k.dir }), ...(k.labels && { labels: k.labels }), ...(typeof k.lineWidth === 'number' && k.lineWidth !== 2 && { lineWidth: k.lineWidth }), ...(typeof k.fillOpacity === 'number' && Math.abs(k.fillOpacity - 0.18) > 0.001 && { fillOpacity: k.fillOpacity }), ...(Array.isArray(k.groupOrder) && k.groupOrder.length && { groupOrder: k.groupOrder }), hide: k.hide, off: [...k.off], items: getSITES().filter(s => s.set === k.id && keep(s)).map(plainSite) })).filter(k => k.items.length);
  function unpack(sets) {                                      // returns how many layers were new
    const fresh = [];
    for (const k of sets) {
      if (!Array.isArray(k?.items) || !k.items.every(o => Array.isArray(o?.geoms))) throw Error('its sites are damaged');
      const same = SETS.some(x => { const mine = getSITES().filter(s => s.set === x.id); return mine.length === k.items.length && JSON.stringify(mine.map(plainSite)) === JSON.stringify(k.items); }); if (same) continue;
      const items = k.items.map(o => ({ ...plainSite(o), geoms: o.geoms.map(unpackGeom) })); if (items.some(s => !s.geoms.length || s.geoms.some(g => !validGeom(g)))) throw Error('its sites are damaged');
      fresh.push([k, items]);
    }
    if (!fresh.length) return 0;
    closeEditor(); setSITES([...getSITES(), ...fresh.flatMap(f => f[1])]); setSelected(null);
    for (const [k, items] of fresh.reverse()) { const set = addSet(String(k.name || 'Sites'), items, { color: /^#[0-9a-f]{6}$/i.test(k.color) ? k.color : '', fade: k.fade >= .1 && k.fade <= 1 ? k.fade : 1, by: typeof k.by === 'string' ? k.by : undefined, dir: typeof k.dir === 'string' ? k.dir.slice(0, 80) : '', labels: typeof k.labels === 'string' ? k.labels : '', lineWidth: typeof k.lineWidth === 'number' ? k.lineWidth : undefined, fillOpacity: typeof k.fillOpacity === 'number' ? k.fillOpacity : undefined, groupOrder: Array.isArray(k.groupOrder) ? k.groupOrder : null }); set.hide = !!k.hide; for (const f of k.off || []) set.off.add(String(f)); }
    commitAll(false); return fresh.length;
  }
  // A layer got another name, colour, place or see-through: show it everywhere and save
  function changed() { syncStat(); renderSites(); buildOverlay(); drawMini(); saveSites(); }
  function metaChanged(redraw = false) { syncStat(); if (redraw) { renderSites(); buildOverlay(); drawMini(); } saveMeta(); }

  // ---- Wire up Sites panel buttons ----
  if ($('addSiteBtn')) $('addSiteBtn').onclick = e => { e.currentTarget.blur(); startNewSite(); };
  if ($('appendSiteBtn')) $('appendSiteBtn').onclick = e => { e.currentTarget.blur(); appendNext = true; $('kmzIn').click(); };
  if ($('expSiteCsv')) $('expSiteCsv').onclick = e => { e.currentTarget.blur(); exportCsv(); };
  if ($('expSiteKmz')) $('expSiteKmz').onclick = e => { e.currentTarget.blur(); exportKmz(); };

  addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.target.closest('input,textarea,select')) {
      if (placing) { stopPlace(); return; }
      if (movingSite) { stopMove(); return; }
      if (cur) closeEditor();
    }
  });

  return {
    loadFile,
    loadVectors,
    openEditor,
    closeEditor,
    exportCsv,
    exportKmz,
    exporter: { list: getSITES, job: exportJob },
    restoreSaved,
    get ready() { return reading; },
    saveSites,
    saveSoon,
    saveMeta,
    saveMetaSoon,
    syncStat,
    onMapClick,
    cancelModes: () => { stopPlace(); stopMove(); },
    consumeClick: () => performance.now() < ignoreClickUntil,
    replaceAll,
    changed,
    metaChanged,
    pack, unpack, readSiteTable, readKmlFile, writeKmlBlob, placeIn,
    renamed: setId => { renderSites(); buildOverlay(); saveSoon(setId); },
    moved: (setId = null) => commitAll(false, null, setId ? [setId] : null),
    toPlane: (lat, lon) => utm(lat, lon),
    get rev() { return revision; },
    get busy() { return placing || !!movingSite; },
    get editing() { return !!cur; },
  };
}
