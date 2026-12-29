import 'sw/shapes';   // keeps the start-up order: this file runs right after shapes.js
import { $, PHONE, WORK_EPSG, defineEPSG, busy, tick, toast, esc, kv, T } from 'sw/core';
import { INDEX, EPOCHS, indexEntries, verifiedHeaders, runPool, workerPool } from 'sw/tiles';
import { CHG } from 'sw/change';
import { SITES, siteHidden, selected, PICKED } from 'sw/sites-3d';
import { map, miniFit } from 'sw/map';
import { PHOTOS } from 'sw/photos';
import { SITES_UI } from 'sw/controls-ui';

// ======================================================================
//  PACK: LiDAR, sites and photos in one .swp package file (also opens legacy .slopewalk files). Saving is in the menu of a LiDAR layer; dropping the file anywhere
//  opens it. Tiles are read straight out of the file, only where you look, as with a folder. The format is in
//  src/package-core.js (lazy-loaded on first use). Everything stays on the device.
// ======================================================================
const PACK = (() => {
  const RE = /\.(swp|slopewalk)(\.zip)?$/i, mb = n => n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${(n / 1e9).toFixed(2)} GB`;
  const plural = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;
  const safeName = (name, or = 'LiDAR') => String(name).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 90) || or;
  let coreP = null, opsP = null, runP = null;
  const loadCore = () => coreP ||= import('../package-core.js?v=3');
  const loadOps = () => opsP ||= import('../shape-ops.js');
  const loadRun = () => runP ||= import('../export-run.js?v=2');

  // ---- open ----
  let opening = false;
  async function open(file, handle) {
    if (opening) return toast('Still opening the last package', 1600);
    opening = true; busy(`Opening “${file.name}”…`); await tick();
    try {
      const { FORMAT, VERSION, MANIFEST, openZip } = await loadCore();
      const z = await openZip(file); if (!z.files.has(MANIFEST)) throw new Error('it was not saved by SlopeWalk');
      const m = JSON.parse(await (await z.get(MANIFEST)).text());
      if (m.format !== FORMAT || !Array.isArray(m.lidar)) throw new Error('it was not saved by SlopeWalk');
      if (m.version > VERSION) throw new Error('a newer SlopeWalk saved it. Refresh this page, then try again.');
      const did = [], key = `${file.name}|${file.size}|${file.lastModified}`;
      const n = await lidar(m, z, file, key); if (n) did.push(plural(n, 'LiDAR layer'));
      if (Array.isArray(m.sites) && m.sites.length) { await SITES_UI.ready; const k = SITES_UI.unpack(m.sites); if (k) did.push(plural(k, 'sites layer')); }
      if (Array.isArray(m.photos) && m.photos.length) { const k = await photos(m.photos, z); if (k) did.push(plural(k, 'photo')); }
      if (Array.isArray(m.figures) && m.figures.length) { const k = await figures(m.figures, z); if (k) did.push(plural(k, 'figure')); }
      if (!INDEX) miniFit();
      if (handle) { kv.set('dir', handle).catch(() => {}); $('reopen').classList.add('hidden'); }
      toast(did.length ? `Opened ${file.name}: ${did.join(', ')}` : `Everything in ${file.name} is already open`, 3600);
      return true;
    } catch (err) { console.warn('Package', err); toast(`Could not open “${file.name}”: ${err instanceof SyntaxError ? 'it is damaged' : err.message}`, 7000); return false; }
    finally { busy(null); opening = false; }
  }
  // The main set first; a second one is ready to compare; more wait in the list. The colours stay as they are.
  async function lidar(m, z, file, key) {
    let n = 0;
    for (const s of [...m.lidar].sort((a, b) => !!b.main - !!a.main)) {
      const id = `${key}|${s.dir}`, name = String(s.name || 'LiDAR'); if (EPOCHS.list.some(e => e.pack === id)) continue;
      if (!Array.isArray(s?.tiles)) throw new Error('its list of LiDAR tiles is damaged');
      const entries = s.tiles.map(t => { if (!z.files.has(t)) throw new Error(`“${t}” is missing in it`); return { name: t.split('/').pop(), path: `${key}/${t}`, getFile: async () => new File([await z.get(t)], t, { lastModified: file.lastModified || 1 }) }; });
      if (!entries.length) continue;
      const before = new Set(EPOCHS.list), col = $('colour').value;
      if (!INDEX) await indexEntries(entries, name);
      else if (!CHG.files.length) {
        if (!await CHG.takeEntries(entries, name, s.newer === undefined ? undefined : { signOverride: s.newer ? -1 : 1 })) continue;
        if ($('colour').value !== col) { $('colour').value = col; $('colour').dispatchEvent(new Event('change')); }
      } else EPOCHS.add(entries, name);
      for (const e of EPOCHS.list) if (!before.has(e)) e.pack = id;
      n++;
    }
    return n;
  }
  async function photos(list, z) {
    const had = PHOTOS.list.length, files = [];
    for (const p of list) { const f = new File([await z.get(p.file)], p.file.split('/').pop(), { type: 'image/jpeg', lastModified: p.time }); f._path = p.path; f._at = p.at; f._marks = p.marks; files.push(f); }
    await PHOTOS.loadFiles(files); return PHOTOS.list.length - had;
  }

  // Figures come after the ones that are here. The same figure is kept once; one that was changed since comes in beside it.
  async function figures(list, z) {
    const { tidy } = await import('../figure-geom.js?v=6'), had = await kv.startsWith('fig:'); let n = 0, last = Math.max(0, had.size, ...[...had.values()].map(f => f.n || 0));
    for (const g of list) {
      const f = tidy(g); if (!f || !/^[\w-]{4,60}$/.test(g.id) || !z.files.has(g.file)) continue; let id = g.id; if (had.has(id)) { if (had.get(id).t === f.t) continue; id = `${id.slice(0, 40)}-${f.t.toString(36)}`; if (had.has(id)) continue; }
      const pic = new Blob([await (await z.get(g.file)).arrayBuffer()], { type: 'image/jpeg' }); await kv.keep('figpic:' + id, pic); f.n = ++last; await kv.keep('fig:' + id, f); had.set(id, f); n++;
    }
    if (n) dispatchEvent(new Event('sw:figures')); return n;
  }

  // ---- save ----
  // Tiles are made by a few workers; where a worker cannot run, on the page.
  let pool = null;
  const poolN = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
  async function tile(job) {
    pool ||= workerPool('./src/package-worker.js?v=3', poolN);
    if (pool.ok) try { return (await pool.ask({ job })).tile; } catch (err) { if (!/Worker unavailable/.test(err.message)) throw err; }
    const { makeTile } = await loadCore();
    return makeTile(job, { GeoTIFF, rasterOf: async (img, f, win) => (await img.readRasters({ ...(win && { window: win }), interleave: false }))[0] });
  }
  const rings = g => [g.lonlat, ...(g.holes || [])];
  // The rings in another coordinate system, with points between the corners so that long edges stay where they are
  function project(area, epsg) {
    defineEPSG(epsg); const f = proj4('EPSG:4326', 'EPSG:' + epsg);
    return area.map(r => r.flatMap((a, i) => { const b = r[(i + 1) % r.length]; return Array.from({ length: 8 }, (_, k) => f.forward([a[0] + (b[0] - a[0]) * k / 8, a[1] + (b[1] - a[1]) * k / 8])); }));
  }
  async function write(o, sink, step, stopped) {
    const { FORMAT, VERSION, MANIFEST, Writer, safe, place } = await loadCore();
    let dead = false;                                          // after an error the other tiles stop too
    const w = new Writer(sink), man = { format: FORMAT, version: VERSION, name: o.name, saved: new Date().toISOString(), heights: o.small ? 'rounded to 1 cm' : 'exact', lidar: [], sites: [], photos: [], figures: [] }, halt = () => { if (dead || stopped()) throw Object.assign(new Error('stopped'), { stopped: true }); };
    const area = o.area && rings(o.area), jobs = [];
    for (const ep of o.sets) {
      step(`Checking ${ep.label}…`); const { headers, epsg } = await verifiedHeaders(ep.entries, ep.src ?? ep.label), dir = safe(ep.label), set = { name: ep.label, dir, main: ep.id === EPOCHS.primaryId, tiles: [] }, cache = new Map();
      if (ep.id === EPOCHS.compareId) set.newer = CHG.sign < 0;
      while (man.lidar.some(s => s.dir.toLowerCase() === set.dir.toLowerCase())) set.dir += ' 2';
      man.lidar.push(set);
      headers.forEach((h, i) => {
        if (!h) return; const code = +(h.epsg || epsg || WORK_EPSG); let r = null;
        if (area) {
          r = cache.get(code) || cache.set(code, project(area, code)).get(code);
          const w = place(h, r); if (w === 'out') return; if (w === 'in') r = null;
        }
        jobs.push({ set, entry: ep.entries[i], rings: r, epsg: code });
      });
      halt();
    }
    let done = 0, line = Promise.resolve();
    await runPool(jobs, pool?.size || poolN, async j => {
      halt(); step(`LiDAR tile ${Math.min(done + 1, jobs.length).toLocaleString()} of ${jobs.length.toLocaleString()}`, done / Math.max(1, jobs.length) * .92);
      const file = await j.entry.getFile(), asc = DEM_ASCII.isAsciiDem(j.entry.name), t = await tile({ file: asc ? null : file, raster: asc ? await DEM_ASCII.readRaster(file, j.entry.name, j.entry.path) : null, rings: j.rings, small: o.small, epsg: j.epsg });
      halt(); done++; if (!t) return;
      // One part at a time goes into the file, whichever tile is ready first
      line = line.then(async () => { j.set.tiles.push(await w.add(`LiDAR/${j.set.dir}/${safe(j.entry.name.replace(/\.[^.]+$/, ''), 'tile')}.tif`, t.blob, { crc: t.crc })); }); await line;
    }).catch(err => { dead = true; throw err; });
    man.lidar = man.lidar.filter(s => s.tiles.length); for (const s of man.lidar) s.tiles.sort();
    if (o.sets.length && !man.lidar.length) throw new Error('there is no LiDAR in that area');
    if (o.sites) {
      halt(); step('Sites and drawings…', .93); const ops = o.area ? await loadOps() : null;
      const setOk = o.siteSetId ? s => s.set === o.siteSetId : () => true;
      const keep = s => setOk(s) && (!o.area || ops.cropShapes(s.geoms, o.area).length > 0), list = SITES.filter(keep);
      man.sites = SITES_UI.pack(keep);
      if (list.length) try { const { runExport } = await loadRun(); const [k] = await runExport(SITES_UI.exporter.job('kmz', +WORK_EPSG, list, o.name), { proj4, JSZip, defineEPSG }); await w.add('Sites and drawings.kmz', k.blob); } catch (err) { console.warn('KMZ in the package', err); }
    }
    if (o.photos) {
      const ops = area ? await loadOps() : null;
      const list = PHOTOS.list.filter(p => !area || !PHOTOS.located(p) || ops.inside([p.lon, p.lat], area)); let i = 0;
      for (const p of list) {
        halt(); step(`Photo ${++i} of ${list.length}`, .94 + .05 * i / list.length); const path = p.file._path || p.file.webkitRelativePath || p.name;
        man.photos.push({ file: await w.add('Photos/' + path.split('/').map(x => safe(x, 'photo')).join('/'), p.file), path, time: p.file.lastModified, ...(p.hand && { at: [p.lat, p.lon] }), ...(p.marks && { marks: p.marks }) });
      }
    }
    if (o.figs) {
      const ops = area ? await loadOps() : null; let i = 0;
      for (const [id, f] of [...o.figs].sort((a, b) => (a[1].n ?? 1e9) - (b[1].n ?? 1e9) || a[1].t - b[1].t)) {
        halt(); if (area && !(Number.isFinite(f.at?.lat) && ops.inside([f.at.lon, f.at.lat], area))) continue; const pic = await kv.get('figpic:' + id); if (!(pic instanceof Blob)) continue;
        step(`Figure ${++i}`, .985); man.figures.push({ ...f, id, file: await w.add(`Figures/${String(i).padStart(2, '0')} ${safe(f.title || 'Figure', 'Figure')}.jpg`, pic) });
      }
    }
    step('Finishing…', .99); await w.add('How to open.txt', `Drop this file onto SlopeWalk to open it.\r\nIn other programs: change the end of its name to .zip and unpack it. Inside are GeoTIFFs${man.sites.length ? ', a KMZ' : ''}${man.photos.length ? ' and photos' : ''}${man.figures.length ? ', and the pictures of the figures without their marks' : ''}.\r\n`);
    await w.add(MANIFEST, JSON.stringify(man), { squeeze: true }); await w.end(); return { size: w.at, tiles: man.lidar.reduce((n, s) => n + s.tiles.length, 0) };
  }

  // ---- crop: a LiDAR set with only what lies inside an area ----
  // Tiles inside stay the files they are. Tiles on the edge become trimmed copies, in memory; the files never change.
  let crops = 0;
  async function crop(ep, area, step) {
    const { place } = await loadCore();
    const { headers, epsg } = await verifiedHeaders(ep.entries, ep.src ?? ep.label), ring = rings(area), cache = new Map(), out = [], jobs = [], tag = `crop${++crops}/`, now = Date.now(); let all = true;
    headers.forEach((h, i) => {
      if (!h) return; const e = ep.entries[i], code = +(h.epsg || epsg || WORK_EPSG), r = cache.get(code) || cache.set(code, project(ring, code)).get(code), w = place(h, r);
      if (w !== 'in') all = false; if (w === 'out') return;
      const k = out.push(w === 'in' ? e : null) - 1; if (w === 'edge') jobs.push({ e, k, r, code });
    });
    let n = 0;
    await runPool(jobs, pool?.size || poolN, async ({ e, k, r, code }) => {
      const file = await e.getFile(), asc = DEM_ASCII.isAsciiDem(e.name), t = await tile({ file: asc ? null : file, raster: asc ? await DEM_ASCII.readRaster(file, e.name, e.path) : null, rings: r, small: false, epsg: code });
      step?.(++n, jobs.length); if (!t) return; const name = e.name.replace(/\.[^.]+$/, '') + '.tif', f = new File([t.blob], name, { type: 'image/tiff', lastModified: now });
      out[k] = { name, path: tag + (e.path || e.name), getFile: async () => f };
    });
    return { entries: out.filter(Boolean), was: ep.entries.length, all };
  }

  // ---- the window ----
  let dlg = null;
  const polygons = () => { const l = SITES.filter(s => !siteHidden(s) && s.geoms.length === 1 && s.kind !== 'line' && s.kind !== 'point'); const pick = [...PICKED, selected].find(s => l.includes(s)); return { list: [...(pick ? [pick] : []), ...l.filter(s => s !== pick)].slice(0, 40), pick }; };
  function box(kind) {                                         // the loaded area, or what the map shows
    if (kind === 'view') { const b = map.getBounds(); return [[b.getWest(), b.getSouth()], [b.getEast(), b.getSouth()], [b.getEast(), b.getNorth()], [b.getWest(), b.getNorth()]]; }
    const f = proj4('EPSG:' + (T.epsg || WORK_EPSG), 'EPSG:4326'); return [[T.x0, T.y0], [T.x1, T.y0], [T.x1, T.y1], [T.x0, T.y1]].map(p => f.forward(p));
  }
  function ask(id) {
    const isObj = id && typeof id === 'object';
    const siteSetId = isObj ? (id.setId || '') : '';
    const epId = isObj ? id.epId : id;
    if (dlg || (!EPOCHS.list.length && !SITES.length && !PHOTOS.list.length)) return;
    loadCore();
    const { list, pick } = polygons(), main = EPOCHS.byId(epId) || EPOCHS.byId(EPOCHS.primaryId) || EPOCHS.list[0], photo = PHOTOS.list.reduce((n, p) => n + p.file.size, 0), big = document.body.classList.contains('bigmap');
    const defName = isObj && id.name ? id.name : main ? main.label.replace(/\.(tiff?|asc|xyz)$/i, '') : 'SlopeWalk';
    const siteCount = siteSetId ? SITES.filter(s => s.set === siteSetId).length : SITES.length;
    const siteLabel = siteSetId && isObj && id.name ? id.name : 'Sites and drawings';
    const row = (k, name, sub, on = true) => `<label class="pkRow"><input type="checkbox" data-w="${k}"${on ? ' checked' : ''}><span>${esc(name)}</span><small>${sub}</small></label>`;
    dlg = document.createElement('div'); dlg.id = 'packDlg'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-label', 'Save as package');
    dlg.innerHTML = `<form class="card"><div class="hd"><b>Save as package</b><button type="button" data-a="x" aria-label="Close">✕</button></div>
      <p>One file you can drop back onto SlopeWalk. No folder to pick.</p>
      <div class="pkForm"><label for="pkName">Name</label><input type="text" id="pkName" value="${esc(safeName(String(defName || '').replace(/\.(csv|tsv|txt|xls[xm]?|km[lz]|shp|dxf)$/i, ''), 'SlopeWalk'))}" autocomplete="off">
        <span>Include</span><div class="pkList">${EPOCHS.list.map(e => row(e.id, e.label, plural(e.entries.length, 'tile'), !siteSetId)).join('')}${siteCount ? row('sites', siteLabel, siteCount.toLocaleString(), true) : ''}${PHOTOS.list.length ? row('photos', 'Photos', `${PHOTOS.list.length.toLocaleString()}, ${mb(photo)}`, !siteSetId) : ''}</div>
        <label for="pkArea">Area</label><select id="pkArea"><option value="all">Everything</option>${big ? '<option value="view">What the map shows now</option>' : ''}${T ? '<option value="box">The loaded area</option>' : ''}${list.map((s, i) => `<option value="${i}"${s === pick ? ' selected' : ''}>Inside “${esc(s.name.slice(0, 40))}”</option>`).join('')}</select>
        ${EPOCHS.list.length ? '<label for="pkZ">Heights</label><select id="pkZ"><option value="exact">Exact</option><option value="small">Rounded to 1 cm, smaller file</option></select>' : ''}</div>
      <div class="pkBar hidden"><i></i></div><div class="ft"><span class="stat" role="status">Made on your device. Nothing is uploaded.</span><button type="submit" class="pri">Save</button></div></form>`;
    document.body.appendChild(dlg);
    const q = s => dlg.querySelector(s), say = q('.stat'), go = q('.pri'), me = dlg; let run = false, stop = false, figs = null;
    if (!siteSetId) kv.startsWith('fig:').then(m => { if (m.size && dlg === me && !run) { figs = m; q('.pkList').insertAdjacentHTML('beforeend', row('figs', 'Figures', m.size.toLocaleString())); sync(); } }).catch(() => {});
    const shut = () => { if (run) { stop = true; say.textContent = 'Stopping…'; } else { me.remove(); dlg = null; } };
    const want = k => !!q(`[data-w="${k}"]`)?.checked, sync = () => { const any = EPOCHS.list.some(e => want(e.id)) || want('sites') || want('photos') || want('figs'); go.disabled = !run && !any; if (!run) say.textContent = go.disabled ? 'Tick at least one item.' : 'Made on your device. Nothing is uploaded.'; };
    dlg.addEventListener('change', sync); q('[data-a=x]').onclick = shut; dlg.addEventListener('pointerdown', e => { if (e.target === dlg && !run) shut(); });
    dlg.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') shut(); }); dlg.addEventListener('keyup', e => e.stopPropagation());
    q('form').onsubmit = async e => {
      e.preventDefault(); if (run) return shut(); if (go.disabled) return;
      const name = safeName($('pkName').value.replace(RE, ''), 'SlopeWalk'), a = $('pkArea').value, o = { name, sets: EPOCHS.list.filter(x => want(x.id)), sites: want('sites'), siteSetId, photos: want('photos'), figs: want('figs') ? figs : null, small: $('pkZ')?.value === 'small',
        area: a === 'all' ? null : a === 'view' || a === 'box' ? { type: 'poly', lonlat: box(a) } : list[+a].geoms[0] };
      let handle = null, out = null; const parts = [];
      if (window.showSaveFilePicker) try { handle = await showSaveFilePicker({ id: 'slopewalk-pack', suggestedName: name + '.swp', types: [{ description: 'SlopeWalk package (.swp)', accept: { 'application/octet-stream': ['.swp', '.slopewalk'] } }] }); }
        catch (err) { if (err.name === 'AbortError') return; console.warn('Save picker', err); }
      run = true; go.textContent = 'Stop'; go.classList.remove('pri'); for (const x of dlg.querySelectorAll('input,select')) x.disabled = true; q('.pkBar').classList.remove('hidden');
      try {
        if (handle) out = await handle.createWritable();
        const r = await write(o, out || { write: async b => { parts.push(b); } }, (t, k) => { if (!stop) say.textContent = t; if (k !== undefined) q('.pkBar i').style.width = `${Math.round(k * 100)}%`; }, () => stop);
        if (out) await out.close(); else (await loadRun()).saveBlob(new Blob(parts, { type: 'application/octet-stream' }), name + '.swp');
        run = false; shut(); toast(`Saved ${handle?.name || name + '.swp'}, ${mb(r.size)}. Drop it onto SlopeWalk to open it.`, 5000);
      } catch (err) {
        await out?.abort?.().catch(() => {}); await unmade(handle); run = false; if (err.stopped || stop) { shut(); toast('Stopped. Nothing was saved.', 2200); return; }
        console.error(err); go.textContent = 'Save'; go.classList.add('pri'); for (const x of dlg.querySelectorAll('input,select')) x.disabled = false; q('.pkBar').classList.add('hidden');
        say.textContent = 'Could not save: ' + (err.name === 'QuotaExceededError' ? 'the disk is full' : err.message);
      }
    };
    $('pkName').focus(); $('pkName').select();
  }
  const inp = document.createElement('input'); inp.type = 'file'; inp.id = 'packIn'; inp.className = 'hidden'; inp.multiple = true; if (!PHONE) inp.accept = '.swp,.slopewalk'; document.body.appendChild(inp);
  inp.onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; for (const f of fs) await open(f); };
  async function pick() {                                      // with the file's handle, it can be reopened next time
    if (window.showOpenFilePicker) try { const [h] = await showOpenFilePicker({ id: 'slopewalk-pack', types: [{ description: 'SlopeWalk package (.swp)', accept: { 'application/octet-stream': ['.swp', '.slopewalk'] } }] }); return open(await h.getFile(), h); }
      catch (err) { if (err.name === 'AbortError') return; console.warn('Open picker', err); }
    inp.click();
  }
  // Picking a name makes an empty file at once. If nothing was saved, that file goes again; a file with anything in it is never touched.
  async function unmade(handle) { try { if (handle?.remove && !(await handle.getFile()).size) await handle.remove(); } catch (e) { console.warn('Empty file', e); } }
  return { RE, open, ask, pick, crop, unmade, get busy() { return opening || !!dlg; } };
})();

export { PACK };
