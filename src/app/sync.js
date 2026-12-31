import 'sw/attr';   // keeps the start-up order: this file runs right after attr.js
import { PHONE, kv, toast } from 'sw/core';
import { SITES, SETS } from 'sw/sites-3d';
import { SITES_UI } from 'sw/controls-ui';
import { LAYERS } from 'sw/layers';
import { ATTR } from 'sw/attr';

// ======================================================================
//  SYNC: a layer of sites and the CSV, Excel, KML or KMZ file it came from, kept the same in both directions. It starts when the user
//  presses Sync with file in the table: from then on edits go into the file about a second later, and what someone saves in
//  the file comes back here. Before the first write the file is kept in memory, so it can be put back. A file that was not
//  dropped, such as one from an older browser, has no way back to the disk; its layer works as before.
// ======================================================================
const SYNC = (() => {
  const none = { rev: 0, link() {}, restore() {}, state: () => null, press() {}, hint() {} };
  if (PHONE || typeof FileSystemFileHandle === 'undefined') return none;
  let sf = null, sfP = null, syncRev = 0;
  const loadSf = () => sfP ||= import('../site-file.js?v=4').then(m => sf = m);
  const L = new Map();                                         // set → { handle, pick, stamp, on, now: what the file held when it was last read, say, tone, ask }
  const sitesOf = k => SITES.filter(s => s.set === k.id), stampOf = f => f.size + ':' + f.lastModified, name = l => l.handle.name;
  const rowsOf = k => new Map(sitesOf(k).filter(s => s.row).map(s => [s.row, s]));      // which site stood for which row
  const tell = (l, say, tone = '') => { if (l.say === say && l.tone === tone) return; l.say = say; l.tone = tone; syncRev++; ATTR.refresh(); LAYERS.refresh?.(); };
  const keep = () => kv.set('siteFiles', Object.fromEntries([...L].filter(([k, l]) => SETS.includes(k) && !l.differ).map(([k, l]) => [k.file, { kind: l.kind || 'table', handle: l.handle, pick: l.pick, stamp: l.stamp, on: l.on, pending: !!l.pending, plain: !!l.plain, sig: l.sig, count: l.count }])));

  const JSZIP_LIB = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
  let sfWorker = null, sfBroken = false, sfSeq = 0, sfIdleT = 0;
  const sfJobs = new Map();
  const stopSfWorker = () => { clearTimeout(sfIdleT); sfIdleT = 0; if (sfWorker) { sfWorker.terminate(); sfWorker = null; } };
  addEventListener('pagehide', e => { if (!e.persisted) stopSfWorker(); });
  async function writeFast(doc, edits, base) {
    if (doc.kind !== 'xlsx' || !(doc.bytes?.byteLength > 5e5) || sfBroken || typeof Worker === 'undefined') return sf.writeTable(doc, edits, JSZip);
    try {
      clearTimeout(sfIdleT); sfIdleT = 0;
      if (!sfWorker) {
        sfWorker = new Worker(new URL('../site-file-worker.js?v=2', import.meta.url));
        sfWorker.onmessage = ({ data }) => {
          const j = sfJobs.get(data.id); sfJobs.delete(data.id);
          if (j) data.retry ? j.done(null) : data.error ? j.fail(new Error(data.error)) : j.done(data.out);
          if (!sfJobs.size) { clearTimeout(sfIdleT); sfIdleT = setTimeout(() => { if (!sfJobs.size) stopSfWorker(); }, 45000); }
        };
        sfWorker.onerror = () => { sfBroken = true; stopSfWorker(); for (const j of sfJobs.values()) j.done(null); sfJobs.clear(); };
      }
      const known = new Map();
      for (const n of edits.cells.keys()) { const r = base.get(n)?.raw; if (r) known.set(n, [...r]); }
      const slim = { kind: 'xlsx', bytes: doc.bytes, sheet: { path: doc.sheet.path }, dates: doc.dates, d1904: doc.d1904, lastN: doc.rows.at(-1)?.n, known };
      const out = await new Promise((done, fail) => { sfJobs.set(++sfSeq, { done, fail }); sfWorker.postMessage({ id: sfSeq, doc: slim, edits, lib: JSZIP_LIB }); });
      if (out) return out;
    } catch (e) { sfBroken = true; }
    return sf.writeTable(doc, edits, JSZip);
  }
  async function patchNow(now, blob, ch, kept, spots) {
    const { doc, parsed, cfg, base } = now;
    const keptSet = new Set(kept.map(([r, c]) => r + ':' + c));
    if (doc.kind === 'xlsx') doc.bytes = await blob.arrayBuffer();
    else doc.raw = await blob.text();
    for (const [n, m] of ch.edits.cells) {
      const b = base.get(n); if (!b?.raw) continue;
      for (const [c, v] of m) if (!keptSet.has(n + ':' + c)) b.raw[c] = v;
    }
    const coreMap = Object.fromEntries(sf.CORE.map(([f, k]) => [f, cfg[k]]));
    const colOf = fl => fl.startsWith('d:') ? parsed.headers.indexOf(fl.slice(2)) : (coreMap[fl] ?? -1);
    for (const [s, fl, v] of ch.sent) {
      const b = base.get(s.row), col = colOf(fl);
      if (b && !(col >= 0 && keptSet.has(s.row + ':' + col))) sf.setField(b, fl, v);
    }
    const posCols = [cfg.xCol, cfg.yCol, parsed.pairCol].filter(c => c >= 0);
    for (const [s, p] of spots) {                               // where they were when the cells were written: a site can have moved since
      if (!s.row || !ch.edits.cells.has(s.row)) continue;
      const b = base.get(s.row);
      if (b && !posCols.some(c => keptSet.has(s.row + ':' + c))) b.geoms[0].lonlat[0] = [...p];
    }
    return now;
  }

  const isKml = l => l.kind === 'kml' || l.kind === 'kmz';
  function kmlSig(list) {
    const out = [];
    for (const s of list) {
      const dk = s.data ? Object.keys(s.data).sort().map(k => k + '=' + (s.data[k] ?? '')).join('\u001f') : '';
      const gs = (s.geoms || []).map(g => {
        const pts = g.flat ? Array.from({ length: g.count }, (_, i) => g.at(i)) : (g.lonlat || []);
        const p = pts.map(c => c[0].toFixed(6) + ',' + c[1].toFixed(6)).join(';');
        const h = (g.holes || []).map(r => r.map(c => c[0].toFixed(6) + ',' + c[1].toFixed(6)).join(';')).join('|');
        return g.type + ':' + p + (h ? '#' + h : '');
      }).join('/');
      out.push([s.name || '', s.folder || '', s.desc || '', s.color || '', dk, gs].join('\u001e'));
    }
    return out.join('\u001d');
  }
  // What the layer held when it last matched its file, so that later edits are known after a reload
  const hashOf = t => { let h = 2166136261; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619); return (h >>> 0) + ':' + t.length; };
  const mark = (l, sig, count, rev) => { l.sig = hashOf(sig); l.count = count; l.sigAt = rev; keep(); };
  const edited = (l, list) => !!(l.pending || l.sig && hashOf(kmlSig(list)) !== l.sig);
  function link(k, { kind = 'table', handle, doc, parsed, cfg, base, pick, stamp }) {
    k.file = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const mine = sitesOf(k);
    if (kind === 'kml' || kind === 'kmz') {
      L.set(k, { kind, handle, stamp, on: false, nowSig: kmlSig(mine), lastCount: mine.length, say: '', tone: '' });
    } else {
      L.set(k, { kind: 'table', handle, pick, stamp, on: false, now: { doc, parsed, cfg, base }, objs: rowsOf(k), say: '', tone: '' });
    }
    syncRev++; SITES_UI.saveMeta(); keep(); ATTR.refresh(); LAYERS.refresh?.();
  }
  // After a reload. The browser may want a click before the file can be used again.
  async function restore() {
    const saved = await kv.get('siteFiles'); if (!saved) return;
    for (const k of SETS) {
      const s = k.file && saved[k.file]; if (!s?.handle?.getFile || L.has(k)) continue;
      const l = { kind: s.kind || 'table', handle: s.handle, pick: s.pick, stamp: s.stamp, on: s.on, pending: s.pending, plain: s.plain, sig: s.sig, count: s.count, now: null, nowSig: '', lastCount: sitesOf(k).length, say: '', tone: '' }; L.set(k, l);
      if (!l.on) continue;
      let p = 'prompt'; try { p = await l.handle.queryPermission({ mode: 'readwrite' }); } catch (e) { /* asked again on the click */ }
      if (p !== 'granted') { l.wait = true; tell(l, `Reconnect ${name(l)}`, 'ask'); } else await step(k, l);
    }
    ATTR.refresh();
  }

  // What a KML from Google Earth or a GIS can hold and SlopeWalk does not keep. Its own files hold none of it.
  async function holdsMore(f) {
    let text = '', extra = false;
    if (/\.kmz$/i.test(f.name)) { const z = await JSZip.loadAsync(f), all = Object.values(z.files).filter(e => !e.dir), doc = all.find(e => /\.kml$/i.test(e.name)); extra = all.length > 1; text = doc ? await doc.async('string') : ''; } else text = await f.text();
    if (/<Data name="epsg">/.test(text) && /<Style id="s0">/.test(text)) return false;
    return extra || /<(?:\w+:)?(?:Style|StyleMap|\w*Overlay|NetworkLink|Model|Track|LookAt|Camera|Region|TimeSpan|TimeStamp)[\s>]/.test(text);
  }
  async function stepKml(k, l, force = false) {
    if (l.busy || !l.on || l.wait || l.ask && !force) return; l.busy = true;
    try {
      const f = await l.handle.getFile(), stamp = stampOf(f);
      if (stamp === l.stamp && l.sigRev === SITES_UI.rev && l.nowSig) return;      // looked at already
      const mine = () => sitesOf(k);
      const list0 = mine(), cur0 = kmlSig(list0);
      if (!l.nowSig) {
        const dirty = list0.length > 0 && edited(l, list0);
        if (dirty && stamp === l.stamp) { l.nowSig = '\u0000'; l.lastCount = l.count ?? list0.length; }      // still to be written
        else if (stamp === l.stamp || !list0.length) { l.nowSig = cur0; l.lastCount = list0.length; }
        else if (dirty) { l.next = { fresh: await SITES_UI.readKmlFile(f), stamp }; l.ask = 'both'; return tell(l, `${name(l)} was changed, and so was this layer`, 'ask'); }
        else { l.nowSig = cur0; l.lastCount = list0.length; }
      }
      if (stamp !== l.stamp) {
        const fresh = await SITES_UI.readKmlFile(f);
        if (cur0 !== l.nowSig && !force) { l.next = { fresh, stamp }; l.ask = 'both'; return tell(l, `${name(l)} was changed, and so was this layer`, 'ask'); }
        for (const s of fresh) s.set = k.id;
        SITES_UI.replaceAll([...SITES.filter(s => s.set !== k.id), ...fresh]);
        l.stamp = stamp; l.nowSig = kmlSig(fresh); l.lastCount = fresh.length; l.pending = false; l.rev = l.sigRev = SITES_UI.rev; mark(l, l.nowSig, fresh.length, SITES_UI.rev);
        toast(`Updated from ${name(l)}`, 1800);
        return tell(l, `Synced with ${name(l)}`, 'ok');
      }
      const list = mine(), curSig = kmlSig(list), rev = SITES_UI.rev;
      if (curSig === l.nowSig) { l.sigRev = rev; if (l.pending || l.sigAt !== rev) { l.pending = false; mark(l, curSig, list.length, rev); } return tell(l, `Synced with ${name(l)}`, 'ok'); }
      const gone = Math.max(0, (l.lastCount || 0) - list.length); l.pending = true; keep();
      if (gone > Math.max(5, (l.lastCount || 0) * .2) && !force) { l.ask = 'rows'; l.gone = gone; return tell(l, `Also delete ${gone.toLocaleString()} features in the file?`, 'ask'); }
      if (!l.plain && await holdsMore(f)) { l.ask = 'plain'; return tell(l, `Save in ${name(l)}?`, 'ask'); }
      l.plain = true; tell(l, 'Saving…');
      const blob = await SITES_UI.writeKmlBlob(list, name(l), l.kind);
      if (stampOf(await l.handle.getFile()) !== l.stamp) { l.again = true; return; }
      l.first ||= { blob: new Blob([await f.arrayBuffer()]) };
      let w; try { w = await l.handle.createWritable(); await w.write(blob); await w.close(); } catch (e) { await w?.abort?.().catch(() => {}); if (!/NotAllowed|Quota|NotFound|Security/.test(e.name)) l.shut = true; throw e; }
      l.stamp = stampOf(await l.handle.getFile()); l.nowSig = curSig; l.lastCount = list.length; l.pending = false; l.sigRev = rev;      // edits made while it was writing are still to come
      mark(l, curSig, list.length, rev);
      tell(l, `Synced with ${name(l)}`, 'ok');
    } catch (e) {
      const open = l.shut; l.shut = false; l.sigRev = -1; l.late = Date.now() + (open ? 4000 : 15000);
      if (e.name === 'NotAllowedError') { l.wait = true; tell(l, `Reconnect ${name(l)}`, 'ask'); }
      else { if (!open) console.warn('site file', e); tell(l, open ? `Close ${name(l)} in other app to save` : e.name === 'NotFoundError' ? `${name(l)} was moved or deleted` : `Not synced: ${e.message}`, 'bad'); }
    } finally { l.busy = false; }
    if (l.again) { l.again = false; await stepKml(k, l, force); }
  }

  // ---- one round: take what is new in the file, then write what is new here ----
  const copy = s => ({ ...s, data: { ...s.data }, geoms: s.geoms.map(g => ({ ...g, lonlat: g.lonlat?.map(p => [...p]) })) });
  async function step(k, l, force = false) {
    if (isKml(l)) return stepKml(k, l, force);
    if (l.busy || !l.on || l.wait || l.ask && !force) return; l.busy = true;
    try {
      await loadSf();
      const f = await l.handle.getFile(), stamp = stampOf(f), mine = () => sitesOf(k);
      if (l.now && stamp === l.stamp && l.sigRev === SITES_UI.rev) return;      // looked at already
      if (!l.now || stamp !== l.stamp) {
        const now = await SITES_UI.readSiteTable(f, l.pick);
        if (!l.now) {                                          // first look since the page was opened
          const as = new Map(mine().filter(s => s.row).map(s => [s.row, copy(s)]));
          if (stamp === l.stamp || !as.size) l.now = now;
          else if (edited(l, mine())) { l.next = { now, stamp }; l.ask = 'both'; return tell(l, `${name(l)} was changed, and so was this table`, 'ask'); }
          else l.now = { ...now, base: as };                   // nothing was waiting here, so all differences are news from the file
        }
        if (l.now !== now) news(k, l, now); l.now = now; l.stamp = stamp;
      }
      const rev = SITES_UI.rev, list = mine(), { doc, parsed, cfg, base } = l.now, ch = sf.changesFor(list, base, parsed, cfg, SITES_UI.placeIn(l.now));
      if (!ch) { l.sigRev = rev; l.objs = rowsOf(k); if (l.pending || l.sigAt !== rev) { l.pending = false; mark(l, kmlSig(list), list.length, rev); } return tell(l, `Synced with ${name(l)}`, 'ok'); }
      const gone = ch.edits.del.size; l.pending = true; keep();
      if (gone > Math.max(5, base.size * .2) && !force) { l.ask = 'rows'; l.gone = gone; return tell(l, `Also delete ${gone.toLocaleString()} rows in the file?`, 'ask'); }
      const spots = new Map(); for (const s of list) { const p = s.geoms[0]?.lonlat?.[0]; if (p) spots.set(s, [p[0], p[1]]); }
      tell(l, 'Saving…');
      const { blob, rows, kept } = await writeFast(doc, ch.edits, base);
      const cellOnly = base.size > 3000 && !ch.edits.heads.size && !ch.edits.del.size && !ch.edits.add.length;
      const check = cellOnly ? null : await SITES_UI.readSiteTable(new File([blob], name(l)), again(l.pick, ch, parsed));
      if (!cellOnly && check.base.size < base.size - gone + rows.length - 1) throw new Error('the new file did not read back the same, so nothing was written');
      if (stampOf(await l.handle.getFile()) !== l.stamp) { l.again = true; return; }      // saved by someone else in the meantime: merge first
      l.first ||= { blob: new Blob([doc.bytes || await (await l.handle.getFile()).arrayBuffer()]) };
      let w; try { w = await l.handle.createWritable(); await w.write(blob); await w.close(); } catch (e) { await w?.abort?.().catch(() => {}); if (!/NotAllowed|Quota|NotFound|Security/.test(e.name)) l.shut = true; throw e; }
      const nextNow = cellOnly ? await patchNow(l.now, blob, ch, kept, spots) : check;
      l.stamp = stampOf(await l.handle.getFile()); l.now = nextNow; l.pick = again(l.pick, ch, parsed);
      // Rows that went: their sites start as new ones if Undo brings them back. In a CSV the rows below move up.
      if (gone) { const del = [...ch.edits.del].sort((a, b) => a - b); for (const n of del) { const s = l.objs?.get(n); if (s && !list.includes(s)) delete s.row; } if (doc.kind === 'csv') for (const s of list) if (s.row) s.row -= del.filter(n => n < s.row).length; }
      ch.fresh.forEach((s, i) => { if (SITES.includes(s)) s.row = rows[i]; });
      // What the file made of it, such as 5.0 that became 5, or a formula that was left alone
      let moved = false; for (const [s, fl, v] of ch.sent) { const b = nextNow.base.get(s.row), now = b && sf.field(b, fl); if (b && now !== v && sf.field(s, fl) === v) { sf.setField(s, fl, now); moved = true; } }
      for (const s of list) { const b = nextNow.base.get(s.row), p = s.geoms[0]?.lonlat?.[0], o = spots.get(s), q = b?.geoms[0].lonlat[0]; if (q && p && o && p[0] === o[0] && p[1] === o[1] && (p[0] !== q[0] || p[1] !== q[1]) && Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-5) s.geoms[0].lonlat[0] = [...q]; }
      const untouched = SITES_UI.rev === rev;      // nothing was edited while it was writing
      l.objs = rowsOf(k); l.pending = false; if (moved) SITES_UI.renamed(k.id); else SITES_UI.saveSoon(k.id); l.rev = SITES_UI.rev;
      if (untouched) mark(l, kmlSig(mine()), mine().length, SITES_UI.rev); else keep();
      tell(l, `Synced with ${name(l)}`, 'ok');
      if (kept.length) toast(kept.length === 1 ? 'That cell is a formula or merged in Excel, so it was put back' : `${kept.length} cells are formulas or merged in Excel, so they were put back`, 3500);
      if (ch.lost && !l.told) { l.told = true; toast('Lines and polygons stay in SlopeWalk: a table file holds only points', 3500); }
    } catch (e) {
      const open = l.shut; l.shut = false; l.sigRev = -1; l.late = Date.now() + (open ? 4000 : 15000);
      if (e.name === 'NotAllowedError') { l.wait = true; tell(l, `Reconnect ${name(l)}`, 'ask'); }
      else { if (!open) console.warn('site file', e); tell(l, open ? `Close ${name(l)} in Excel to save` : e.name === 'NotFoundError' ? `${name(l)} was moved or deleted` : `Not synced: ${e.message}`, 'bad'); }
    } finally { l.busy = false; }
    if (l.again) { l.again = false; await step(k, l, force); }
  }
  // The columns are found by name, so a renamed one is followed
  const again = (pick, ch, parsed) => ({ ...pick, cols: Object.fromEntries(Object.entries(pick.cols).map(([k, h]) => { const c = parsed.headers.indexOf(h); return [k, h !== null && ch.edits.heads.has(c) ? ch.edits.heads.get(c) : h ?? (k === 'descCol' ? [...ch.edits.heads.values()].find(v => v === 'Notes') : k === 'folderCol' ? [...ch.edits.heads.values()].find(v => v === 'Folder') : null) ?? null]; })) });
  function news(k, l, now) {
    const list = sitesOf(k), n = sf.takeNews(list, l.now.base, now.base, sf.fieldsOf(l.now, now)), fresh = n.added.map(b => { const s = copy(b); delete s.raw; s.set = k.id; return s; });
    if (n.removed.length || fresh.length) { const out = new Set(n.removed); SITES_UI.replaceAll([...SITES.filter(s => !out.has(s)), ...fresh]); }
    else if (n.moved) SITES_UI.moved(); else if (n.changed) SITES_UI.renamed();
    if (n.both) toast(`${n.both} ${n.both === 1 ? 'cell was' : 'cells were'} changed here and in the file. The values from here were kept.`, 5000);
    else if (n.changed || n.moved || fresh.length || n.removed.length) toast(`Updated from ${name(l)}`, 1800);
  }

  // ---- the button in the table ----
  async function attach(k) {
    if (!k || typeof window.showOpenFilePicker !== 'function') return;
    let handle;
    try {
      [handle] = await window.showOpenFilePicker({ id: 'slopewalk-sync', types: [{ description: 'CSV, Excel, KML or KMZ', accept: { 'text/csv': ['.csv', '.tsv'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx', '.xlsm'], 'application/vnd.google-earth.kml+xml': ['.kml'], 'application/vnd.google-earth.kmz': ['.kmz'] } }] });
    } catch (e) { if (e.name !== 'AbortError') toast('Could not pick file: ' + e.message, 3500); return; }
    try {
      const f = await handle.getFile(), stamp = stampOf(f);
      if (/\.km[lz]$/i.test(f.name)) {
        const fresh = await SITES_UI.readKmlFile(f), same = kmlSig(fresh) === kmlSig(sitesOf(k));
        link(k, { kind: /\.kmz$/i.test(f.name) ? 'kmz' : 'kml', handle, stamp });
        if (!same) { const l = L.get(k); l.next = { fresh, stamp }; l.ask = 'both'; l.differ = true; tell(l, `${name(l)} and this layer differ`, 'ask'); }
      } else {
        const now = await SITES_UI.readSiteTable(f, null), mine = sitesOf(k), used = new Set(), named = new Map();
        for (const b of now.base.values()) { const a = named.get(b.name); if (a) a.push(b); else named.set(b.name, [b]); }
        // Match existing unlinked sites to rows in the picked file so edits update rows instead of duplicating them
        for (const s of mine) {
          if (s.row && now.base.has(s.row) && !used.has(s.row)) { used.add(s.row); continue; }
          const p = s.geoms?.[0]?.lonlat?.[0];
          const hit = named.get(s.name)?.find(b => !used.has(b.row) && (!p || !b.geoms?.[0]?.lonlat?.[0] || Math.hypot(p[0] - b.geoms[0].lonlat[0][0], p[1] - b.geoms[0].lonlat[0][1]) < 1e-4));
          if (hit) { s.row = hit.row; used.add(hit.row); }
        }
        link(k, { kind: 'table', handle, doc: now.doc, parsed: now.parsed, cfg: now.cfg, base: now.base, pick: now.pick, stamp });
        if (used.size < now.base.size) { const l = L.get(k); l.next = { now, stamp }; l.ask = 'both'; l.differ = true; tell(l, `${name(l)} and this layer differ`, 'ask'); }      // never delete the rows of a file that was only just picked
      }
      const l = L.get(k); if (l) await allow(k, l);
    } catch (e) { toast('Could not link file: ' + e.message, 5000); }
  }
  async function allow(k, l) {
    let p = 'denied'; try { p = await l.handle.requestPermission({ mode: 'readwrite' }); } catch (e) { console.warn('file access', e); }
    if (p !== 'granted') return toast(`SlopeWalk may not change ${name(l)} until you allow it`, 3000);
    l.on = true; l.wait = false; l.late = 0; l.sigRev = -1; syncRev++; await step(k, l); keep(); LAYERS.refresh?.();
  }
  function press(k, at) {
    const l = L.get(k); if (!l) return void attach(k);
    if (!l.on || l.wait) return void allow(k, l);
    const off = () => { if (l.differ) { L.delete(k); syncRev++; keep(); ATTR.refresh(); return LAYERS.refresh?.(); } l.on = false; l.ask = ''; syncRev++; tell(l, ''); keep(); }, go = (now, base) => { l.ask = ''; l.differ = false; l.now = base ? { ...now, base } : now; l.stamp = l.next.stamp; return now; };
    if (l.ask === 'rows') return LAYERS.menu([{ note: `${l.gone.toLocaleString()} rows are gone here` }, { t: 'Delete them in the file too', red: 1, go: () => { l.ask = ''; step(k, l, true); } }, { t: 'Stop syncing', go: off }], at, true);
    if (l.ask === 'plain') return LAYERS.menu([{ note: 'Icons, line styles and pictures in this file would be lost' }, { t: 'Save, and lose them', red: 1, go: () => { l.ask = ''; l.plain = true; stepKml(k, l); } }, { t: 'Stop syncing', go: off }], at, true);
    if (l.ask === 'both') return LAYERS.menu([{ note: l.differ ? 'The file and this layer are not the same' : 'Both were changed while SlopeWalk was closed' }, { t: 'Use the file', go: async () => {
      if (isKml(l)) { const { fresh, stamp } = l.next; for (const s of fresh) s.set = k.id; l.ask = ''; l.differ = false; SITES_UI.replaceAll([...SITES.filter(s => s.set !== k.id), ...fresh]); l.stamp = stamp; l.nowSig = kmlSig(fresh); l.lastCount = fresh.length; l.pending = false; l.rev = SITES_UI.rev; mark(l, l.nowSig, fresh.length, l.rev); tell(l, `Synced with ${name(l)}`, 'ok'); return; }
      await loadSf(); const { now } = l.next, was = new Map(sitesOf(k).filter(s => s.row).map(s => [s.row, copy(s)])); go(now, was); news(k, l, now); l.now = now; step(k, l);
    } }, { t: 'Use this table', go: () => {
      if (isKml(l)) { l.ask = ''; l.differ = false; l.stamp = l.next.stamp; l.nowSig = '\u0000'; stepKml(k, l, true); return; }
      go(l.next.now); step(k, l);
    } }, { t: 'Stop syncing', go: off }], at, true);
    LAYERS.menu([{ note: l.say }, { t: 'Sync now', go: () => { l.late = 0; step(k, l); } }, ...(l.first ? [{ t: 'Put the original file back', go: () => back(k, l) }] : []), { t: 'Stop syncing', go: off }], at, true);
  }
  async function back(k, l) {                                  // the file as it was before the first write
    if (l.busy) return;
    try { const w = await l.handle.createWritable(); await w.write(l.first.blob); await w.close(); l.first = null; l.on = false; l.stamp = ''; tell(l, ''); keep(); toast(`${name(l)} is as it was. Syncing is off.`, 3000); }
    catch (e) { toast('Could not put it back: ' + e.message, 5000); }
  }
  const state = id => {
    const k = SETS.find(x => x.id === id); if (!k) return null;
    const l = L.get(k);
    if (l) return { on: l.on, linked: true, name: name(l), say: l.on ? l.say || 'Syncing…' : 'Sync: Off', tone: l.on ? l.tone : '' };
    if (typeof window.showOpenFilePicker === 'function') return { on: false, linked: false, name: '', say: 'Link file', tone: 'unlinked' };
    return null;
  };

  // The first edit of a layer that is not linked yet: say once where the edit went
  const hint = id => { const l = L.get(SETS.find(x => x.id === id)); if (l && !l.on && !l.hinted) { l.hinted = true; toast(`Saved in SlopeWalk. To save edits in ${name(l)} too, click Sync: Off.`, 5000); } };

  let look = 0;
  setInterval(() => {
    if (document.hidden) return; const peek = ++look % 4 === 0;      // edits here: after a second. The file: every three seconds
    for (const [k, l] of L) if (l.on && !l.wait && (!l.ask || l.ask === 'rows' && l.rev !== SITES_UI.rev) && !l.busy && SETS.includes(k) && Date.now() > (l.late || 0) && (peek || l.rev !== SITES_UI.rev)) { if (l.rev !== SITES_UI.rev) { if (l.seen !== SITES_UI.rev) { l.seen = SITES_UI.rev; l.since = Date.now(); continue; } if (l.now?.base.size > 5000 && Date.now() - l.since < 6000) continue; }      // a long list waits until the typing stops
      l.rev = SITES_UI.rev; if (l.ask) l.ask = ''; step(k, l); }      // rows that were gone can be back: look again
  }, 750);
  return { get rev() { return syncRev; }, link, restore, state, press, hint };
})();

export { SYNC };
