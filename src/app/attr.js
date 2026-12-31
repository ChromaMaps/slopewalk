import 'sw/layers';   // keeps the start-up order: this file runs right after layers.js
import { $, PHONE, T, esc, toast, orbit } from 'sw/core';
import { ll, map, refreshSiteLabelsOnMap, setSiteLabelsOn } from 'sw/map';
import { pick } from 'sw/view';
import { SITES, SETS, goSite, pickSites, siteHidden, groupOf, groupBy } from 'sw/sites-3d';
import { LAYOUT } from 'sw/layout';
import { SITES_UI } from 'sw/controls-ui';
import { LAYERS } from 'sw/layers';
import { SYNC } from 'sw/sync';
import { numOf, angleOf } from '../table.js?v=3';
import { isOwn } from '../own-data.js?v=1';

// ======================================================================
//  ATTR: the attribute table of a layer of sites, along the bottom of the screen. One row for each site, one column for
//  each attribute. Edits are kept with the sites on this device and go into exports, and into the file once Sync is on (sync.js).
//  Only the rows in view are in the page, so long tables stay quick. Not on phones.
// ======================================================================
const ATTR = (() => {
  if (PHONE) return { open: false, show() {}, follow() {}, refresh() {}, find() {}, choices: () => [], labelChoices: () => [], title: () => '', take: () => false };
  const RH = 32, NUM = 52, CORE = /^(name|folder|kind|notes|description|latitude|longitude|easting|northing|epsg|elevation_m|color)$/i;
  const el = document.createElement('section');
  el.id = 'attr'; el.className = 'hidden'; el.setAttribute('aria-label', 'Attribute table');
  el.innerHTML = `<div class="atSize" title="Drag to change the height"></div>
    <div class="atTop"><b></b><span class="atN" role="status"></span><button type="button" class="atS" data-b="sync" hidden><i></i><span></span></button><button type="button" data-b="out">Export</button><button type="button" class="atX" data-b="x" aria-label="Close the table">✕</button></div>
    <div class="atTop two"><select id="atBy" aria-label="Group by" title="Group by"></select><select id="atIn" aria-label="Show group" title="Show one group"></select><select id="atLbl" aria-label="2D map labels" title="2D map labels"></select><input type="search" id="atQ" placeholder="Filter rows" aria-label="Filter rows" autocomplete="off"><button type="button" data-b="selOnly" title="Show only selected rows" hidden>Selected</button>
      <span class="atB"><button type="button" data-b="go">Go to</button><button type="button" data-b="del">Delete rows</button><button type="button" data-b="undo">Undo</button></span>
      <span class="atB"><button type="button" data-b="row">Add row</button><button type="button" data-b="col">Add column</button></span></div>
    <div class="atFind hidden"><input type="text" id="atFindIn" placeholder="Find" autocomplete="off"><input type="text" id="atRepIn" placeholder="Replace with" autocomplete="off"><select id="atFindSc" aria-label="Replace scope"><option value="all">All rows</option><option value="sel">Selected rows</option><option value="col">This column</option></select><button type="button" data-b="repAll">Replace all</button><button type="button" class="atX" data-b="findX" aria-label="Close find and replace">✕</button></div>
    <div class="atG" role="grid" tabindex="0" aria-label="Sites"><div class="atH" role="row"></div><div class="atR"></div></div>`;
  document.body.appendChild(el);
  const G = el.querySelector('.atG'), H = el.querySelector('.atH'), R = el.querySelector('.atR'), FBar = el.querySelector('.atFind'), btn = k => el.querySelector(`[data-b="${k}"]`);
  let open = false, id = '', folder = null, list = [], rows = [], cols = [], allCols = [], sort = null, q = '', rev = -1, editing = null, naming = '', anchor = 0, anchorC = 0, pickT = 0, last = [-1, -1, 0];
  let act = [0, 0], rng = null, selOnly = false, fillEnd = -1, freezeFirst = true; // rng: { r0, r1, c0, c1, rowsOnly }
  const SEL = new Set(), stack = [], widths = new Map(), hiddenCols = new Map(), colFilters = new Map(), colOrder = new Map();
  let hay = new WeakMap();                                     // the text of a row, for the filter
  const fillHandle = document.createElement('span'); fillHandle.className = 'atFill'; fillHandle.title = 'Drag down to fill (Alt+drag to number)';
  const filtPop = document.createElement('div'); filtPop.id = 'atFiltPop'; filtPop.className = 'hidden'; document.body.appendChild(filtPop);

  // ---- cells ----
  const point = s => s.kind === 'point' && s.geoms.length === 1 && s.geoms[0].lonlat?.length === 1;
  const BASE = [{ k: 'name', t: 'Name' }, { k: 'folder', t: 'Folder' }, { k: 'kind', t: 'Shape', ro: true }, { k: 'desc', t: 'Notes' }];
  const POS = [{ k: 'lat', t: 'Latitude', pos: true }, { k: 'lon', t: 'Longitude', pos: true }, { k: 'E', t: 'Easting', pos: true }, { k: 'N', t: 'Northing', pos: true }];
  function read(s, c) {
    if (c.data) return String(s.data?.[c.data] ?? '');
    if (c.k === 'kind') return s.kind === 'point' ? 'Point' : s.kind === 'line' ? 'Line' : 'Polygon';
    if (!c.pos) return s[c.k] || '';
    if (!point(s)) return '';
    const [lon, lat] = s.geoms[0].lonlat[0];
    return c.k === 'lat' ? lat.toFixed(6) : c.k === 'lon' ? lon.toFixed(6) : Number.isFinite(s[c.k]) ? s[c.k].toFixed(2) : '';
  }
  const locked = (s, c) => c.ro || c.pos && !point(s);
  // Writes one cell and returns the way back, or null when the value cannot be used
  function write(s, c, v) {
    if (locked(s, c)) return null;
    v = String(v).trim();
    if (c.data) {
      const had = s.data && c.data in s.data, old = s.data?.[c.data], oldId = s.id;
      (s.data ||= {})[c.data] = v; if (/^site.?id$|^id$/i.test(c.data)) s.id = v;
      return () => { if (had) s.data[c.data] = old; else delete s.data[c.data]; s.id = oldId; };
    }
    if (!c.pos) { const old = s[c.k]; s[c.k] = c.k === 'name' ? v || '(unnamed)' : v; return () => { s[c.k] = old; }; }
    const at = s.geoms[0].lonlat, old = at[0]; let [lon, lat] = old;
    if (c.k === 'lat') lat = angleOf(v); else if (c.k === 'lon') lon = angleOf(v);
    else { const n = numOf(v); if (!Number.isFinite(n)) return null; [lat, lon] = ll(c.k === 'E' ? n : s.E, c.k === 'N' ? n : s.N); }
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
    at[0] = [lon, lat]; return () => { at[0] = old; };
  }
  // Several cells at once are one step for Undo
  function apply(cells) {
    const back = []; let bad = 0, kind = 0;
    for (const { s, c, v } of cells) {
      if (locked(s, c)) { bad++; continue; }
      if (read(s, c) === String(v).trim()) continue;
      const b = write(s, c, v); if (!b) { bad++; continue; }
      back.push(b); hay.delete(s); kind = Math.max(kind, c.pos ? 2 : c.k === 'name' || c.k === 'folder' ? 1 : 0);
      if (c.pos) settle(s);
    }
    if (back.length) { remember(() => { for (const b of back.reverse()) b(); return kind; }); store(kind); }
    if (bad) toast(cells.length === 1 ? (cells[0].c.pos && point(cells[0].s) ? 'That is not a valid position' : 'This cell cannot be edited') : `${bad} cell${bad === 1 ? '' : 's'} skipped: not a valid position, or cannot be edited`, 2600);
    return back.length;
  }
  function settle(s) { const [lon, lat] = s.geoms[0].lonlat[0]; [s.E, s.N] = SITES_UI.toPlane(lat, lon); }      // the next cell of the same row needs the new position
  // 0: an attribute, 1: a name or folder, 2: a position
  function store(kind) { if (kind < 2 && layer()?.by) groupLost(); if (kind === 2) SITES_UI.moved(id); else if (kind === 1) { if (layer()?.off.size) SITES_UI.changed(); else SITES_UI.renamed(id); } else { SITES_UI.saveSoon(id); if (layer()?.labels) refreshSiteLabelsOnMap(id); } rev = SITES_UI.rev; SYNC.hint(id); }
  function groupLost() { const k = layer(), c = k.by.slice(2); if (k.by !== 'folder' && !SITES.some(s => s.set === id && s.data && c in s.data)) { groupBy(k, ''); folder = null; } }      // its column is gone
  function remember(back) { stack.push({ id, folder, back }); if (stack.length > 100) stack.shift(); }
  function undo() {
    const u = stack.pop(); if (!u) return;
    last = [-1, -1, 0];
    const kind = u.back(); hay = new WeakMap(); if (kind !== undefined) store(kind);
    if (u.id !== id || u.folder !== folder) { id = u.id; folder = u.folder; q = $('atQ').value = ''; }
    build(true); toast('Undone', 1000);
  }

  // ---- rows and columns in view ----
  const layer = () => SETS.find(k => k.id === id), every = () => SITES.filter(s => s.set === id);
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  function build(keep) {
    rev = SITES_UI.rev;
    list = SITES.filter(s => s.set === id && (folder === null || groupOf(s) === folder));
    const keys = []; let pts = false; const seen = new Set();
    for (const s of list) { pts ||= point(s); for (const k in s.data) if (!seen.has(k) && isOwn(k, s.data)) { seen.add(k); keys.push(k); } }
    const dirs = layer()?.by === 'folder' || SITES.some(s => s.set === id && s.folder);      // no empty Folder column
    const was = cols; allCols = [...BASE.filter(c => c.k === 'folder' ? dirs : c.k !== 'kind' || list.some(s => s.kind !== 'point')), ...keys.map(k => ({ k: 'd:' + k, t: /^(name|folder|notes)$/i.test(k) ? k + ' (file)' : k, data: k })), ...(pts ? POS : [])];
    arrange(was);
    for (const c of cols) { const w = id + c.k; if (!widths.has(w)) { let n = c.t.length + 2; for (const s of list.slice(0, 60)) n = Math.max(n, read(s, c).length); widths.set(w, Math.max(76, Math.min(260, Math.round(n * 7.9 + 26)))); } }
    view(keep);
  }
  // The columns in the user's order, without the hidden ones. The active cell and the selected block stay with their columns.
  function arrange(was) {
    const ord = colOrder.get(id), hid = hiddenCols.get(id);
    if (ord) { const rank = new Map(ord.map((k, i) => [k, i])); allCols.sort((a, b) => (rank.get(a.k) ?? 1e6) - (rank.get(b.k) ?? 1e6)); }
    cols = hid?.size ? allCols.filter(c => !hid.has(c.k)) : allCols;
    if (!cols.length && allCols.length) cols = [allCols[0]];
    const to = new Map(cols.map((c, i) => [c.k, i])), at = i => to.get(was[i]?.k);
    act[1] = at(act[1]) ?? act[1]; anchorC = at(anchorC) ?? anchorC;
    if (rng?.rowsOnly) rng.c1 = cols.length - 1;
    else if (rng) block('c0', 'c1', was.slice(rng.c0, rng.c1 + 1).map(c => to.get(c.k)).filter(i => i !== undefined));
  }
  // Where the selected block is after a move. Cells that no longer lie side by side are not a block any more: the rows stay selected.
  function block(a, b, at) {
    let lo = Infinity, hi = -1; for (const i of at) { if (i < lo) lo = i; if (i > hi) hi = i; }
    if (at.length && hi - lo + 1 === at.length) { rng[a] = lo; rng[b] = hi; } else rng = null;
  }
  function view(keep) {
    const find = q.trim().toLowerCase();
    const cf = colFilters.get(id), activeF = cf && cf.size ? [...cf.entries()].map(([ck, set]) => [cols.find(c => c.k === ck), set]).filter(x => x[0]) : null;
    if (selOnly && !SEL.size) selOnly = false;
    const actS = rows[act[0]], ancS = rows[anchor], held = rng && new Set(rows.slice(rng.r0, rng.r1 + 1));
    rows = list.filter(s => {
      if (selOnly && !SEL.has(s)) return false;
      if (activeF) for (let i = 0; i < activeF.length; i++) if (!activeF[i][1].has(read(s, activeF[i][0]))) return false;
      if (!find) return true;
      let t = hay.get(s); if (t === undefined) hay.set(s, t = cols.map(c => read(s, c)).join('\n').toLowerCase());
      return t.includes(find);
    });
    const c = sort && cols.find(c => c.k === sort.k);
    if (c) {
      const numCol = !!c.pos;
      const v = new Map();
      for (let i = 0; i < rows.length; i++) {
        const s = rows[i], t = read(s, c);
        v.set(s, [t, numCol ? (t ? Number(t) : NaN) : numOf(t)]);
      }
      rows.sort((a, b) => { const [x, m] = v.get(a), [y, n] = v.get(b); if (!x || !y) return !x - !y; return (Number.isFinite(m) && Number.isFinite(n) ? m - n : order.compare(x, y)) * sort.dir; });      // empty cells stay last
    }
    // Sorting and filtering move the rows: what is selected goes along, so that Delete clears the cells that were picked
    if (actS && rows[act[0]] !== actS) { const i = rows.indexOf(actS); if (i >= 0) act[0] = i; }
    if (ancS && rows[anchor] !== ancS) { const i = rows.indexOf(ancS); if (i >= 0) anchor = i; }
    if (held) { const at = []; rows.forEach((s, i) => { if (held.has(s)) at.push(i); }); block('r0', 'r1', at); }
    const now = new Set(rows); let cut = false; for (const s of [...SEL]) if (!now.has(s)) { SEL.delete(s); cut = true; }
    if (cut) light();
    act = [Math.max(0, Math.min(act[0], rows.length - 1)), Math.min(act[1], cols.length - 1)];
    if (rng) { rng.r0 = Math.min(rng.r0, rows.length - 1); rng.r1 = Math.min(rng.r1, rows.length - 1); rng.c0 = Math.min(rng.c0, cols.length - 1); rng.c1 = Math.min(rng.c1, cols.length - 1); if (rng.r0 < 0 || rng.c0 < 0) rng = null; }
    if (!keep) G.scrollTop = 0;
    last = [-1, -1, 0];
    head(); draw(true);
  }
  const width = c => widths.get(id + c.k), wide = () => NUM + cols.reduce((n, c) => n + width(c), 0);
  const fmtStat = v => Math.abs(v) >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 1 }) : Number(v.toFixed(2)).toString();
  function selStats() {
    if (!isCellRange() && SEL.size < 2) return '';
    let cnt = 0, sum = 0, min = Infinity, max = -Infinity, seen = 0;
    const CAP = 5000;
    const addV = (s, col) => {
      if (!s || !col || seen >= CAP) return;
      seen++;
      const t = read(s, col).trim(); if (!t) return;
      const v = col.pos ? Number(t) : numOf(t);
      if (!Number.isFinite(v)) return;
      cnt++; sum += v; if (v < min) min = v; if (v > max) max = v;
    };
    if (isCellRange()) {
      for (let i = rng.r0; i <= rng.r1 && seen < CAP; i++) for (let j = rng.c0; j <= rng.c1 && seen < CAP; j++) addV(rows[i], cols[j]);
    } else {
      const col = cols[act[1]];
      for (let i = 0; i < rows.length && seen < CAP; i++) if (SEL.has(rows[i])) addV(rows[i], col);
    }
    return cnt >= 2 ? ` · Avg ${fmtStat(sum / cnt)} · Min ${fmtStat(min)} · Max ${fmtStat(max)} · Sum ${fmtStat(sum)}${seen >= CAP ? '+' : ''}` : '';
  }
  function syncBar() {
    const k = layer(), n = rows.length, all = list.length, two = v => v.toLocaleString();
    el.querySelector('.atTop b').textContent = k ? k.name : 'Removed layer'; groupBar(k);
    el.querySelector('.atN').textContent = (n === all ? `${two(all)} row${all === 1 ? '' : 's'}` : `${two(n)} of ${two(all)} rows`) + (SEL.size ? ` · ${two(SEL.size)} selected` : '') + selStats();
    btn('go').hidden = btn('del').hidden = !SEL.size; btn('undo').hidden = !stack.length; btn('row').hidden = btn('col').hidden = !k; btn('out').hidden = !n;
    const sb = btn('selOnly'); if (sb) { sb.hidden = !SEL.size && !selOnly; sb.classList.toggle('on', selOnly); sb.textContent = selOnly ? `Selected (${two(SEL.size)})` : 'Selected'; }
  }
  const pinnedFirst = () => freezeFirst && cols.length > 0;
  function head() {
    const n = rows.length, cf = colFilters.get(id), pin0 = pinnedFirst();
    syncBar();
    H.style.width = R.style.width = wide() + 'px'; R.style.height = n * RH + 'px'; G.setAttribute('aria-rowcount', n + 1);
    H.innerHTML = `<div class="atC num" style="width:${NUM}px"></div>` + cols.map((c, i) => `<div class="atC${pin0 && i === 0 ? ' pin' : ''}${cf?.has(c.k) ? ' flt' : ''}" role="columnheader" data-c="${i}" style="width:${width(c)}px" aria-sort="${sort?.k === c.k ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}" title="${esc(c.t)}">` +
      (naming === c.k ? `<input id="atNew" value="${esc(c.data)}" aria-label="Column name" autocomplete="off">` : `<span>${esc(c.t)}</span>${sort?.k === c.k ? `<em>${sort.dir > 0 ? '▲' : '▼'}</em>` : ''}`) + '<i></i></div>').join('') +
      (naming === '+' ? '<div class="atC" style="width:170px"><input id="atNew" placeholder="Column name" aria-label="Column name" autocomplete="off"></div>' : '');
    if (naming) nameBox();
  }
  // Group by, the group shown, and the link with the file
  let barSig = '';
  const title = by => by === 'name' ? 'Name' : by === 'desc' ? 'Notes' : by === 'folder' ? 'Folder' : by.slice(2);
  // Every table header available to use as a 2D map label (all columns, including unique IDs & numeric fields)
  const lblMap = new WeakMap();
  function labelChoices(k) {
    if (!k) return [];
    const hit = lblMap.get(k);
    if (hit && hit.rev === SITES_UI.rev && hit.len === SITES.length) return hit.out;
    const out = [], seen = new Set();
    let hasFolder = false, hasDesc = false;
    for (let i = 0; i < SITES.length; i++) {
      const s = SITES[i];
      if (s.set !== k.id) continue;
      if (!hasFolder && s.folder) hasFolder = true;
      if (!hasDesc && s.desc) hasDesc = true;
      const d = s.data;
      if (!d) continue;
      for (const c in d) if (!seen.has(c) && isOwn(c, d)) { seen.add(c); out.push('d:' + c); }
    }
    if (hasFolder) out.unshift('folder');
    if (hasDesc) out.push('desc');
    if (k.labels && k.labels !== 'name' && !out.includes(k.labels)) out.push(k.labels);
    lblMap.set(k, { rev: SITES_UI.rev, len: SITES.length, out });
    return out;
  }
  // What a layer can be grouped by: the folders of its file, and columns in which values come back
  const askedMap = new WeakMap();
  function choices(k) {
    const hit = askedMap.get(k);
    if (hit && hit.rev === SITES_UI.rev && hit.len === SITES.length) return hit.out;
    const out = choicesOf(k);
    askedMap.set(k, { rev: SITES_UI.rev, len: SITES.length, out });
    return out;
  }
  function choicesOf(k) {
    const out = [], seen = new Map();
    let count = 0, hasFolder = false;
    for (let i = 0; i < SITES.length; i++) {
      const s = SITES[i];
      if (s.set !== k.id) continue;
      count++;
      if (!hasFolder && s.folder) hasFolder = true;
      const d = s.data;
      if (!d) continue;
      for (const c in d) {
        if (!isOwn(c, d)) continue;
        let m = seen.get(c); if (!m) seen.set(c, m = new Set());
        if (m.size <= 200) { const raw = d[c]; const v = typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim(); if (v) m.add(v); }
      }
    }
    const most = Math.max(2, count * .7);
    if (hasFolder) out.push('folder');
    const few = [...seen].filter(([c, m]) => m.size && m.size <= 200 && m.size < most && ![...m].every(v => Number.isFinite(numOf(v)) && v.includes('.'))).map(e => e[0]);
    const first = c => /type|categor|class|hazard|status|priority|group|region|area|rank/i.test(c) ? 0 : 1; out.push(...few.sort((a, b) => first(a) - first(b)).slice(0, 40).map(c => 'd:' + c));
    if (k.by && !out.includes(k.by)) out.push(k.by); return out;
  }
  function groupBar(k) {
    const B = $('atBy'), I = $('atIn'), y = k && SYNC.state(id), sync = btn('sync');
    sync.hidden = !y; if (y) { sync.className = 'atS ' + y.tone; sync.lastChild.textContent = y.say; sync.title = !y.linked ? 'Pick a CSV, Excel, KML or KMZ file on disk to enable 2-way sync' : y.on ? y.say : `Turn on 2-way sync with ${y.name}`; }
    const L = $('atLbl');
    const s = JSON.stringify([id, k?.by, k?.labels, folder, SITES_UI.rev]); if (s === barSig) return; barSig = s; const opts = k ? choices(k) : [];
    B.hidden = !opts.length; I.hidden = !k?.by; if (opts.length) B.innerHTML = '<option value="">Not grouped</option>' + opts.map(o => `<option value="${esc(o)}"${o === k.by ? ' selected' : ''}>By ${esc(title(o))}</option>`).join('');
    if (L) {
      L.hidden = !k;
      if (k) {
        const lOpts = labelChoices(k);
        L.innerHTML = `<option value=""${!k.labels ? ' selected' : ''}>Labels: Off</option><option value="name"${k.labels === 'name' ? ' selected' : ''}>Label: Name</option>` + lOpts.map(o => `<option value="${esc(o)}"${o === k.labels ? ' selected' : ''}>Label: ${esc(title(o))}</option>`).join('');
      }
    }
    if (k?.by) { const n = new Map(); for (const x of SITES) if (x.set === id) { const g = groupOf(x, k); n.set(g, (n.get(g) || 0) + 1); } I.innerHTML = '<option value="*">All groups</option>' + [...n].sort((a, b) => order.compare(a[0], b[0])).map(([g, c]) => `<option value="=${esc(g)}"${g === folder ? ' selected' : ''}>${esc(g || 'Blank')} (${c.toLocaleString()})</option>`).join(''); }
  }
  let from = -1, to = -1, poolCols = -1;
  const poolMap = new Map();
  function clearPool() { poolMap.clear(); poolCols = -1; from = to = -1; }
  function makeRow() {
    const row = document.createElement('div');
    row.className = 'atL'; row.setAttribute('role', 'row');
    const num = document.createElement('div');
    num.className = 'atC num'; num.style.width = NUM + 'px'; num.title = 'Double-click to go there';
    row.appendChild(num);
    const cells = new Array(cols.length);
    for (let j = 0; j < cols.length; j++) {
      const cell = document.createElement('div');
      cell.className = 'atC'; cell.setAttribute('role', 'gridcell'); cell.dataset.c = j;
      cell.style.width = width(cols[j]) + 'px';
      row.appendChild(cell); cells[j] = cell;
    }
    row._num = num; row._cells = cells;
    return row;
  }
  function inRng(i, j) { return !!rng && !rng.rowsOnly && i >= rng.r0 && i <= rng.r1 && j >= rng.c0 && j <= rng.c1; }
  function inFill(i, j) { return fillEnd >= 0 && rng && i > rng.r1 && i <= fillEnd && j >= rng.c0 && j <= rng.c1; }
  function patchRowState(node, i) {
    const s = rows[i], sel = SEL.has(s), off = siteHidden(s);
    node.classList.toggle('sel', sel); node.classList.toggle('off', off);
    node.setAttribute('aria-selected', sel);
    const isActRow = i === act[0], cells = node._cells;
    for (let j = 0; j < cells.length; j++) {
      const cell = cells[j];
      cell.classList.toggle('act', isActRow && j === act[1]);
      cell.classList.toggle('rng', inRng(i, j));
      cell.classList.toggle('fillTgt', inFill(i, j));
    }
  }
  function fillRow(node, i) {
    const s = rows[i];
    node.dataset.r = i;
    node.setAttribute('aria-rowindex', i + 2);
    node.style.top = (i * RH) + 'px';
    node._num.textContent = i + 1;
    const sel = SEL.has(s), off = siteHidden(s), isActRow = i === act[0], cells = node._cells, pin0 = pinnedFirst();
    node.className = 'atL' + (sel ? ' sel' : '') + (off ? ' off' : '');
    node.setAttribute('aria-selected', sel);
    for (let j = 0; j < cols.length; j++) {
      const c = cols[j], cell = cells[j], v = read(s, c);
      cell.className = 'atC' + (pin0 && j === 0 ? ' pin' : '') + (locked(s, c) ? ' ro' : '') + (isActRow && j === act[1] ? ' act' : '') + (inRng(i, j) ? ' rng' : '') + (inFill(i, j) ? ' fillTgt' : '');
      cell.style.width = width(c) + 'px';
      cell.textContent = v.length > 200 ? v.slice(0, 200) : v;
      if (v.length > 24) cell.title = v.slice(0, 700); else if (cell.title) cell.removeAttribute('title');
    }
  }
  function placeFillHandle() {
    fillHandle.remove();
    if (editing || !rows.length || !cols.length) return;
    const r = rng && !rng.rowsOnly ? rng.r1 : act[0], c = rng && !rng.rowsOnly ? rng.c1 : act[1];
    const cell = poolMap.get(r)?._cells[c];
    if (cell && rows[r] && cols[c] && !locked(rows[r], cols[c])) cell.appendChild(fillHandle);
  }
  function draw(full = false) {
    if (editing) return;
    if (!rows.length) {
      clearPool();
      R.innerHTML = `<p class="atNone">${list.length ? 'No row has that text.' : layer() ? 'No rows.' : 'This layer was removed.'}</p>`;
      return;
    }
    const nFrom = Math.max(0, Math.floor(G.scrollTop / RH) - 4), nTo = Math.min(rows.length, Math.ceil((G.scrollTop + (G.clientHeight || 300)) / RH) + 4);
    if (poolCols !== cols.length || !poolMap.size) {
      R.textContent = ''; poolMap.clear(); poolCols = cols.length; full = true;
    }
    const free = [];
    for (const [idx, node] of poolMap) {
      if (idx < nFrom || idx >= nTo) { poolMap.delete(idx); free.push(node); }
    }
    let frag = null;
    for (let i = nFrom; i < nTo; i++) {
      let node = poolMap.get(i);
      if (node) {
        if (full) fillRow(node, i);
        else patchRowState(node, i);
      } else {
        node = free.pop();
        if (!node) { node = makeRow(); (frag ||= document.createDocumentFragment()).appendChild(node); }
        poolMap.set(i, node);
        fillRow(node, i);
      }
    }
    if (frag) R.appendChild(frag);
    for (let i = 0; i < free.length; i++) free[i].remove();
    from = nFrom; to = nTo;
    placeFillHandle();
  }
  G.addEventListener('scroll', () => { if (Math.floor(G.scrollTop / RH) < from + 1 && from || Math.ceil((G.scrollTop + G.clientHeight) / RH) > to - 1 && to < rows.length) draw(false); });

  // ---- selecting: the same rows light up on the map and in 3D ----
  function light() { clearTimeout(pickT); pickT = setTimeout(() => pickSites(open ? [...SEL] : []), 40); }
  function setRange(rA, cA, rB, cB, rowsOnly = false) {
    const r0 = Math.max(0, Math.min(rows.length - 1, Math.min(rA, rB))), r1 = Math.max(0, Math.min(rows.length - 1, Math.max(rA, rB)));
    const c0 = rowsOnly ? 0 : Math.max(0, Math.min(cols.length - 1, Math.min(cA, cB))), c1 = rowsOnly ? cols.length - 1 : Math.max(0, Math.min(cols.length - 1, Math.max(cA, cB)));
    rng = { r0, r1, c0, c1, rowsOnly };
    SEL.clear(); for (let k = r0; k <= r1; k++) if (rows[k]) SEL.add(rows[k]);
    light();
  }
  function select(i, how, j = act[1], rowsOnly = false) {       // how: undefined, 'add' (Ctrl) or 'to' (Shift)
    const s = rows[i]; if (!s) return;
    if (how === 'to') { setRange(anchor, anchorC, i, j, rowsOnly || !!rng?.rowsOnly); }
    else if (how === 'add') { if (!SEL.delete(s)) SEL.add(s); anchor = i; anchorC = j; rng = null; light(); }
    else { anchor = i; anchorC = j; setRange(i, j, i, j, rowsOnly); }
  }
  function move(r, c, how, rowsOnly = false) {
    act = [Math.max(0, Math.min(rows.length - 1, r)), Math.max(0, Math.min(cols.length - 1, c))];
    if (how !== false) select(act[0], how, act[1], rowsOnly);
    else if (!rng?.rowsOnly) { anchor = act[0]; anchorC = act[1]; rng = { r0: act[0], r1: act[0], c0: act[1], c1: act[1], rowsOnly: false }; }
    show1(); syncBar(); draw(false);
  }
  function isCellRange() { return !!rng && !rng.rowsOnly && (rng.r1 > rng.r0 || rng.c1 > rng.c0); }
  function parseSeries(v1, v2 = null) {
    const m1 = String(v1 ?? '').match(/^(.*?)(\d+)$/);
    if (!m1) return null;
    const pre = m1[1], pad = m1[2].length, n1 = parseInt(m1[2], 10);
    if (v2 !== null) {
      const m2 = String(v2 ?? '').match(/^(.*?)(\d+)$/);
      if (!m2 || m2[1] !== pre) return null;
      return { pre, pad: Math.max(pad, m2[2].length), start: n1, step: parseInt(m2[2], 10) - n1 };
    }
    return { pre, pad, start: n1, step: 1 };
  }
  const fmtSeries = (ser, k) => ser.pre + String(Math.max(0, ser.start + ser.step * k)).padStart(ser.pad, '0');
  function numberSeries() {
    const col = cols[act[1]]; if (!col) return;
    const picked = rng && !rng.rowsOnly && rng.r1 > rng.r0 ? rows.slice(rng.r0, rng.r1 + 1) : SEL.size > 1 ? rows.filter(s => SEL.has(s)) : rows.slice(act[0]);
    if (picked.length < 2) return toast('Select 2 or more rows to number', 1600);
    const v0 = read(picked[0], col).trim(), v1 = read(picked[1], col).trim();
    const ser = parseSeries(v0, v1) || parseSeries(v0) || { pre: '', pad: 1, start: 1, step: 1 };
    const cells = [];
    for (let i = 0; i < picked.length; i++) if (!locked(picked[i], col)) cells.push({ s: picked[i], c: col, v: fmtSeries(ser, i) });
    const n = apply(cells);
    if (n) toast(`Numbered ${n} cell${n === 1 ? '' : 's'}`, 1400);
    syncBar(); draw(true);
  }
  function fillDown(toRow = -1, forceSeries = false) {
    const cells = [];
    if (toRow > (rng ? rng.r1 : act[0])) {
      const r0 = rng && !rng.rowsOnly ? rng.r0 : act[0], r1 = rng && !rng.rowsOnly ? rng.r1 : act[0], c0 = rng && !rng.rowsOnly ? rng.c0 : act[1], c1 = rng && !rng.rowsOnly ? rng.c1 : act[1];
      for (let j = c0; j <= c1; j++) {
        const col = cols[j]; if (!col) continue;
        const v0 = read(rows[r0], col);
        const ser = r1 > r0 ? parseSeries(v0, read(rows[r0 + 1], col)) : forceSeries ? parseSeries(v0) : null;
        for (let i = r1 + 1; i <= toRow; i++) {
          if (!rows[i] || locked(rows[i], col)) continue;
          cells.push({ s: rows[i], c: col, v: ser ? fmtSeries(ser, i - r0) : read(rows[r0 + ((i - r0) % (r1 - r0 + 1))], col) });
        }
      }
      if (cells.length) setRange(r0, c0, toRow, c1, false);
    } else if (rng && rng.r1 > rng.r0) {
      const c0 = rng.rowsOnly ? act[1] : rng.c0, c1 = rng.rowsOnly ? act[1] : rng.c1;
      for (let j = c0; j <= c1; j++) {
        const col = cols[j]; if (!col) continue;
        const val = read(rows[rng.r0], col);
        for (let i = rng.r0 + 1; i <= rng.r1; i++) if (rows[i] && !locked(rows[i], col)) cells.push({ s: rows[i], c: col, v: val });
      }
    } else if (SEL.size > 1) {
      const col = cols[act[1]], picked = rows.filter(s => SEL.has(s));
      if (col && picked.length > 1) {
        const val = read(picked[0], col);
        for (let i = 1; i < picked.length; i++) if (!locked(picked[i], col)) cells.push({ s: picked[i], c: col, v: val });
      }
    } else if (act[0] > 0) {
      const col = cols[act[1]], s = rows[act[0]];
      if (col && s && !locked(s, col)) cells.push({ s, c: col, v: read(rows[act[0] - 1], col) });
    }
    const n = apply(cells);
    if (n) toast(`Filled ${n} cell${n === 1 ? '' : 's'}`, 1400);
    syncBar(); draw(true);
  }
  // ---- Find & Replace (Ctrl+H) ----
  function openFind(show = true) {
    FBar.classList.toggle('hidden', !show);
    if (show) { const inp = $('atFindIn'); inp.focus(); inp.select(); }
    else G.focus({ preventScroll: true });
  }
  function runReplaceAll() {
    const needle = $('atFindIn').value; if (!needle) return toast('Enter text to find', 1500);
    const rep = $('atRepIn').value, sc = $('atFindSc').value;
    const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    const targetRows = sc === 'sel' && SEL.size ? rows.filter(s => SEL.has(s)) : rows;
    const targetCols = sc === 'col' && cols[act[1]] ? [cols[act[1]]] : cols;
    const cells = [];
    for (const s of targetRows) for (const col of targetCols) {
      if (locked(s, col)) continue;
      const cur = read(s, col);
      if (!cur || !re.test(cur)) continue;
      re.lastIndex = 0;
      const next = cur.replace(re, () => rep);
      if (next !== cur) cells.push({ s, c: col, v: next });
    }
    const n = apply(cells);
    toast(n ? `Replaced in ${n} cell${n === 1 ? '' : 's'}` : 'No matches found', 1800);
    syncBar(); draw(true);
  }
  // ---- Column Filter popover (Excel AutoFilter) ----
  function openColFilter(c, at) {
    const counts = new Map();
    for (const s of list) { const v = read(s, c); counts.set(v, (counts.get(v) || 0) + 1); }
    const vals = [...counts.entries()].sort((a, b) => !a[0] - !b[0] || order.compare(a[0], b[0])), MANY = 400;
    const cf = colFilters.get(id), cur = cf?.get(c.k);
    const checked = new Set(cur ? [...cur] : vals.map(x => x[0]));
    filtPop.innerHTML = `<div class="afHd"><b>Filter: ${esc(c.t)}</b></div>` +
      `<input type="search" class="afQ" placeholder="Search values" autocomplete="off">` +
      `<div class="afBar"><button type="button" data-af="all">All</button><button type="button" data-af="none">None</button></div>` +
      `<div class="afList"></div>` +
      `<div class="afFt"><button type="button" data-af="clr">Clear</button><button type="button" class="pri" data-af="ok">Apply</button></div>`;
    const listEl = filtPop.querySelector('.afList'), qEl = filtPop.querySelector('.afQ');
    const renderVals = () => {
      const f = qEl.value.trim().toLowerCase();
      let n = 0;
      listEl.innerHTML = vals.map(([v, cnt], idx) =>
        (!f || v.toLowerCase().includes(f)) && ++n <= MANY
          ? `<label><input type="checkbox" data-i="${idx}"${checked.has(v) ? ' checked' : ''}><span>${esc(v || '(Blank)')}</span><em>${cnt}</em></label>`
          : ''
      ).join('') + (n > MANY ? `<p class="atNone">${(n - MANY).toLocaleString()} more. Search to find them.</p>` : '');
    };
    renderVals();
    qEl.oninput = renderVals;
    filtPop.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); filtPop.classList.add('hidden'); G.focus({ preventScroll: true }); } };
    listEl.onchange = e => { if (e.target.type !== 'checkbox') return; const v = vals[+e.target.dataset.i]?.[0]; if (v === undefined) return; if (e.target.checked) checked.add(v); else checked.delete(v); };
    filtPop.onclick = e => {
      const a = e.target.closest('[data-af]')?.dataset.af; if (!a) return;
      if (a === 'all') { for (const [v] of vals) checked.add(v); renderVals(); }
      else if (a === 'none') { checked.clear(); renderVals(); }
      else if (a === 'clr') { cf?.delete(c.k); filtPop.classList.add('hidden'); view(false); }
      else if (a === 'ok') {
        if (checked.size >= vals.length) cf?.delete(c.k);
        else { let m = cf; if (!m) colFilters.set(id, m = new Map()); m.set(c.k, new Set(checked)); }
        filtPop.classList.add('hidden'); view(false);
      }
    };
    filtPop.classList.remove('hidden');
    filtPop.style.left = Math.max(10, Math.min(innerWidth - 250, at.left)) + 'px';
    filtPop.style.top = Math.max(10, Math.min(innerHeight - 310, at.top - 290)) + 'px';
    qEl.focus();
  }
  addEventListener('pointerdown', e => { if (!filtPop.classList.contains('hidden') && !e.target.closest('#atFiltPop')) filtPop.classList.add('hidden'); });
  function clearCells() {
    const cells = [];
    if (rng && !rng.rowsOnly) {
      for (let i = rng.r0; i <= rng.r1; i++) for (let j = rng.c0; j <= rng.c1; j++) {
        const s = rows[i], col = cols[j]; if (s && col && !locked(s, col)) cells.push({ s, c: col, v: '' });
      }
    } else if (SEL.size > 1) {
      const col = cols[act[1]];
      if (col) for (const s of rows) if (SEL.has(s) && !locked(s, col)) cells.push({ s, c: col, v: '' });
    } else {
      const s = rows[act[0]], col = cols[act[1]];
      if (s && col && !locked(s, col)) cells.push({ s, c: col, v: '' });
    }
    const n = apply(cells);
    if (n) toast(`Cleared ${n} cell${n === 1 ? '' : 's'}`, 1400);
    syncBar(); draw(true);
  }
  function pasteText(txt) {
    const grid = String(txt || '').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map(l => l.split('\t'));
    const cells = [];
    if (grid.length === 1 && grid[0].length === 1 && (isCellRange() || SEL.size > 1)) {
      if (rng && !rng.rowsOnly) {
        for (let i = rng.r0; i <= rng.r1; i++) for (let j = rng.c0; j <= rng.c1; j++) if (rows[i] && cols[j]) cells.push({ s: rows[i], c: cols[j], v: grid[0][0] });
      } else {
        for (const s of rows) if (SEL.has(s)) cells.push({ s, c: cols[act[1]], v: grid[0][0] });
      }
    } else {
      const r0 = rng && !rng.rowsOnly ? rng.r0 : act[0], c0 = rng && !rng.rowsOnly ? rng.c0 : act[1];
      grid.forEach((l, i) => l.forEach((v, j) => { const s = rows[r0 + i], k = cols[c0 + j]; if (s && k) cells.push({ s, c: k, v }); }));
    }
    const n = apply(cells); if (n) toast(`Pasted ${n} cell${n === 1 ? '' : 's'}`, 1400); syncBar(); draw(true);
  }
  function show1() {                                           // the active cell in view
    const y = act[0] * RH, h = G.clientHeight - RH; if (y < G.scrollTop) G.scrollTop = y; else if (y + RH > G.scrollTop + h) G.scrollTop = y + RH - h;
    let x = 0; for (let i = 0; i < act[1]; i++) x += width(cols[i]); const w = width(cols[act[1]] || cols[0]);
    if (x < G.scrollLeft) G.scrollLeft = x; else if (x + w + NUM > G.scrollLeft + G.clientWidth) G.scrollLeft = x + w + NUM - G.clientWidth;
  }

  // ---- editing ----
  function edit(first) {
    const s = rows[act[0]], c = cols[act[1]]; if (!s || editing) return;
    if (locked(s, c)) return toast(c.pos ? 'Only points have one position' : 'This cell cannot be edited', 1800);
    last = [-1, -1, 0];
    show1(); draw(false);
    const cell = poolMap.get(act[0])?._cells[act[1]]; if (!cell) return;
    const old = read(s, c), long = !c.pos && (old.includes('\n') || old.length > 60);      // long text gets a box of its own, and keeps its lines
    const inp = document.createElement(long ? 'textarea' : 'input'); inp.className = 'atE' + (long ? ' big' : ''); inp.autocomplete = 'off'; inp.setAttribute('aria-label', c.t); inp.value = first ?? old;
    if (long) {
      const a = cell.getBoundingClientRect(), b = el.getBoundingClientRect(), w = Math.min(Math.max(a.width, 420), b.width - 20), h = Math.min(150, b.height - 20);
      inp.title = 'Enter saves, Shift+Enter starts a new line'; inp.style.cssText = `width:${w}px;height:${h}px;left:${Math.max(8, Math.min(a.left - b.left, b.width - w - 10))}px;top:${Math.max(8, Math.min(a.top - b.top, b.height - h - 10))}px`; el.appendChild(inp);
    } else { cell.textContent = ''; cell.appendChild(inp); }
    editing = { s, c, inp, was: first === undefined ? inp.value : null }; inp.focus(); if (first === undefined && !long) inp.select();
    inp.onblur = () => finish(true);
  }
  function finish(keep) { if (!editing) return false; const { s, c, inp, was } = editing; editing = null; last = [-1, -1, 0]; let ok = true; if (inp.classList.contains('big')) inp.remove(); if (keep && inp.value !== was && inp.value !== read(s, c)) ok = apply([{ s, c, v: inp.value }]) > 0; syncBar(); draw(true); return ok; }

  // ---- columns ----
  function nameBox() {
    const inp = $('atNew'), was = naming; inp.focus(); inp.select();
    const end = keep => {
      if (naming !== was) return; const v = inp.value.trim(), old = was === '+' ? '' : was.slice(2); naming = '';
      if (keep && v && v !== old) {
        if (CORE.test(v) || every().some(s => s.data && v in s.data)) toast(`There is already a column called “${v}”`, 2400);
        else if (was === '+') { const L = every(); for (const s of L) (s.data ||= {})[v] = ''; remember(() => { for (const s of L) delete s.data[v]; return 0; }); store(0); build(true); act[1] = cols.findIndex(c => c.data === v); show1(); }
        else { swap(old, v); widths.set(id + 'd:' + v, widths.get(id + was)); if (sort?.k === was) sort.k = 'd:' + v; }
      }
      build(true); G.focus({ preventScroll: true });
    };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); };
    inp.onblur = () => end(true);
  }
  // Rename or delete a column: in the whole layer, also while one group of it is shown. The order of the columns stays.
  function swap(old, now) {
    const L = every(), id0 = id, was = L.map(s => [s, s.data]), cf = colFilters.get(id), f = cf?.get('d:' + old); if (f) { cf.delete('d:' + old); if (now) cf.set('d:' + now, f); }
    const ord = colOrder.get(id), place = ord ? ord.indexOf('d:' + old) : -1; if (now && place >= 0) ord[place] = 'd:' + now;      // it keeps its place
    for (const s of L) if (s.data) s.data = Object.fromEntries(Object.entries(s.data).flatMap(([k, v]) => k !== old ? [[k, v]] : now ? [[now, v]] : []));
    const k = layer(), by = k.by, lbl = k.labels;
    if (now && by === 'd:' + old) k.by = 'd:' + now;      // the same groups: their order, and which are hidden, stay
    if (lbl === 'd:' + old) { k.labels = now ? 'd:' + now : ''; refreshSiteLabelsOnMap(k.id); }
    hay = new WeakMap(); remember(() => { for (const [s, d] of was) s.data = d; k.by = by; if (now && place >= 0) colOrder.set(id0, colOrder.get(id0).map(x => x === 'd:' + now ? 'd:' + old : x)); if (f) { if (now) cf.delete('d:' + now); cf.set('d:' + old, f); } if (k.labels !== lbl) { k.labels = lbl; refreshSiteLabelsOnMap(k.id); } return 0; }); store(0);
  }
  function order1(k, dir) { sort = dir ? { k, dir } : null; view(); }

  // ---- rows ----
  function addRow() {
    const k = layer(); if (!k) return;
    let at; if (document.body.classList.contains('bigmap')) { const c = map.getCenter(); at = [c.lat, c.lng]; }
    else { const h = T && (pick(null, null) || orbit.target); if (h) at = ll(h.x + T.cx, T.cy - h.z); }
    if (!at) return toast('Load an area or open the map first', 2000);
    const s = { i: SITES.length, name: `Site ${list.length + 1}`, id: '', desc: '', data: Object.fromEntries(cols.filter(c => c.data).map(c => [c.data, ''])), folder: layer().by === 'folder' && folder || '', color: '', set: id, kind: 'point', geoms: [{ type: 'point', lonlat: [[at[1], at[0]]] }] };
    const by = k.by; if (folder && by.startsWith('d:')) s.data[by.slice(2)] = folder;
    SITES.push(s); SITES_UI.moved(id); remember(() => { LAYERS.takeOut([s]); });
    q = $('atQ').value = ''; selOnly = false; colFilters.delete(id); build(true); const i = rows.indexOf(s); if (i >= 0) { move(i, 0); G.focus({ preventScroll: true }); }
    toast('Added in the middle of the view', 1800);
  }
  function delRows() {
    const gone = [...SEL]; if (!gone.length) return;
    const back = LAYERS.takeOut(gone); remember(() => { back(); }); SEL.clear(); light(); build(true);
    toast(`Deleted ${gone.length} row${gone.length === 1 ? '' : 's'}`, 1600);
  }
  const chosen = () => SEL.size > 1 ? rows.filter(s => SEL.has(s)) : rows;
  const fit = L => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < L.length; i++) { const b = L[i].box; if (!b) continue; if (b[0] < x0) x0 = b[0]; if (b[1] < y0) y0 = b[1]; if (b[2] > x1) x1 = b[2]; if (b[3] > y1) y1 = b[3]; }
    if (x0 <= x1) LAYOUT.layers.fit([ll(x0, y0), ll(x1, y1)]);
  };

  // ---- mouse ----
  el.addEventListener('click', e => { if (!e.target.closest('.atTop,.atFind')) return;
    const b = e.target.closest('[data-b]'); if (!b) return; const k = b.dataset.b;
    if (e.detail) b.blur(); finish(true);
    if (k === 'x') toggle(false); else if (k === 'go') fit([...SEL]); else if (k === 'del') { delRows(); G.focus({ preventScroll: true }); } else if (k === 'undo') { undo(); G.focus({ preventScroll: true }); } else if (k === 'row') addRow(); else if (k === 'sync') SYNC.press(layer(), b.getBoundingClientRect());
    else if (k === 'selOnly') { selOnly = !selOnly; view(false); }
    else if (k === 'repAll') runReplaceAll();
    else if (k === 'findX') openFind(false);
    else if (k === 'col') { naming = '+'; head(); G.scrollLeft = 1e6; $('atNew')?.focus(); }
    else if (k === 'out') { const L = chosen(), some = L.length < list.length; LAYERS.exportMenu({ list: L, name: (layer()?.name || 'Sites') + (folder ? ' ' + folder : '') }, b.getBoundingClientRect(), some ? `${L.length.toLocaleString()} ${SEL.size > 1 ? 'selected' : 'filtered'} rows` : ''); }
  });
  $('atBy').onchange = e => { const k = layer(), was = [...SEL]; if (!k) return; groupBy(k, e.target.value); folder = null; e.target.blur(); SITES_UI.metaChanged(false); build(); LAYERS.refresh(); for (const s of was) SEL.add(s); light(); syncBar(); draw(true); };
  $('atIn').onchange = e => { const v = e.target.value; e.target.blur(); show(id, v === '*' ? null : v.slice(1)); };
  function setLayerLabel(mode) {
    const k = layer(); if (!k) return;
    k.labels = mode || '';
    k.labelsOff = !k.labels;
    if (k.labels) setSiteLabelsOn(true);
    else refreshSiteLabelsOnMap(k.id);
    SITES_UI.metaChanged(false);
    barSig = ''; groupBar(k);
  }
  $('atLbl').onchange = e => { const v = e.target.value; e.target.blur(); setLayerLabel(v); };
  let qTimer = 0;
  $('atQ').oninput = e => {
    q = e.target.value;
    clearTimeout(qTimer);
    if (list.length > 1000) qTimer = setTimeout(() => view(), 80);
    else view();
  };
  // Click-and-drag cell/row range selection + auto-fill handle drag
  let dragDid = false;
  R.addEventListener('mousedown', e => {
    if (e.button !== 0 || e.target.closest('.atE')) return;
    if (e.target === fillHandle) {
      e.preventDefault(); e.stopPropagation();
      fillEnd = rng && !rng.rowsOnly ? rng.r1 : act[0];
      if (!rng || rng.rowsOnly) setRange(act[0], act[1], act[0], act[1], false);
      const onMv = m => {
        const rEl = document.elementFromPoint(m.clientX, m.clientY)?.closest?.('.atL');
        if (!rEl) return;
        const ri = +rEl.dataset.r;
        if (ri !== fillEnd) { fillEnd = Math.max(rng.r1, ri); draw(false); }
      };
      const onUp = m => {
        removeEventListener('mousemove', onMv); removeEventListener('mouseup', onUp);
        const end = fillEnd; fillEnd = -1;
        if (end > rng.r1) fillDown(end, !!(m.altKey || m.ctrlKey)); else draw(false);
      };
      addEventListener('mousemove', onMv); addEventListener('mouseup', onUp);
      return;
    }
    if (e.shiftKey || e.detail > 1) e.preventDefault();
    if (e.shiftKey || e.ctrlKey || e.metaKey || e.detail > 1) return;
    const rEl = e.target.closest('.atL'); if (!rEl) return;
    const i = +rEl.dataset.r, cEl = e.target.closest('[data-c]'), j = cEl ? +cEl.dataset.c : -1, isNum = j < 0;
    dragDid = false;
    anchor = i; anchorC = isNum ? 0 : j; act = [i, isNum ? act[1] : j];
    const onMv = m => {
      const hit = document.elementFromPoint(m.clientX, m.clientY);
      const hr = hit?.closest?.('.atL'); if (!hr) return;
      const ri = +hr.dataset.r, hc = hit.closest('[data-c]'), ci = hc ? +hc.dataset.c : anchorC;
      if (ri !== anchor || (!isNum && ci !== anchorC)) dragDid = true;
      if (!dragDid) return;
      act = [ri, isNum ? act[1] : ci];
      setRange(anchor, anchorC, ri, isNum ? cols.length - 1 : ci, isNum);
      syncBar(); draw(false);
    };
    const onUp = () => {
      removeEventListener('mousemove', onMv); removeEventListener('mouseup', onUp);
      if (dragDid) { G.focus({ preventScroll: true }); setTimeout(() => { dragDid = false; }, 0); }
    };
    addEventListener('mousemove', onMv); addEventListener('mouseup', onUp);
  });
  R.addEventListener('click', e => {
    if (dragDid || e.target === fillHandle || e.target.closest('.atE')) return; if (editing) finish(true);
    const r = e.target.closest('.atL'); if (!r) return; const i = +r.dataset.r, c = e.target.closest('[data-c]'), j = c ? +c.dataset.c : -1;
    const mod = e.shiftKey || e.ctrlKey || e.metaKey;
    const twice = !mod && last[0] === i && last[1] === j && e.timeStamp - last[2] < 450;
    last = mod || twice ? [-1, -1, 0] : [i, j, e.timeStamp];
    G.focus({ preventScroll: true });
    if (twice) {
      if (j < 0) return void goSite(rows[i]);
      if (act[0] !== i || act[1] !== j) move(i, j);
      return edit();
    }
    move(i, j < 0 ? act[1] : j, e.shiftKey ? 'to' : e.ctrlKey || e.metaKey ? 'add' : undefined, j < 0);
  });
  R.addEventListener('contextmenu', e => {
    const r = e.target.closest('.atL'); if (!r || e.target.closest('.atE')) return; e.preventDefault(); finish(true);
    const i = +r.dataset.r, c = e.target.closest('[data-c]'), j = c ? +c.dataset.c : act[1];
    if (!SEL.has(rows[i])) move(i, j, undefined, !c); else { act = [i, j]; draw(false); }
    const n = SEL.size, one = rows[i];
    LAYERS.menu([
      { t: 'Edit', key: 'F2', off: locked(one, cols[act[1]]), go: () => edit() },
      { t: 'Fill down', key: 'Ctrl D', go: () => fillDown() },
      { t: 'Number series', go: numberSeries },
      { t: 'Find & replace', key: 'Ctrl H', go: () => openFind(true) },
      { t: 'Copy', key: 'Ctrl C', go: () => navigator.clipboard?.writeText(copyText()).catch(() => {}) },
      { t: 'Paste', key: 'Ctrl V', go: () => navigator.clipboard?.readText().then(pasteText).catch(() => toast('Press Ctrl+V to paste', 1600)) },
      { t: 'Clear cells', key: 'Del', go: clearCells },
      { hr: 1 },
      { t: 'Go to', go: () => n > 1 ? fit([...SEL]) : goSite(one) },
      { t: n > 1 ? `Delete ${n} rows` : 'Delete row', red: 1, go: delRows }
    ], { left: e.clientX, top: e.clientY });
  });
  let colDragDid = false;
  H.addEventListener('click', e => { if (colDragDid) { colDragDid = false; return; } const h = e.target.closest('[data-c]'); if (!h || e.target.closest('i,input')) return; finish(true); const k = cols[+h.dataset.c].k; order1(k, sort?.k !== k ? 1 : sort.dir > 0 ? -1 : 0); });
  H.addEventListener('contextmenu', e => {
    const h = e.target.closest('[data-c]'); if (!h || e.target.closest('input')) return; e.preventDefault(); finish(true); const c = cols[+h.dataset.c];
    const k = layer(), lblMode = c.k === 'name' || c.k === 'folder' || c.k === 'desc' || c.data ? c.k : '';
    const isLbl = !!(k && lblMode && k.labels === lblMode);
    const cf = colFilters.get(id), hasF = !!cf?.has(c.k), hid = hiddenCols.get(id);
    const r = h.getBoundingClientRect();
    LAYERS.menu([
      { t: 'Sort up', on: sort?.k === c.k && sort.dir > 0, go: () => order1(c.k, 1) },
      { t: 'Sort down', on: sort?.k === c.k && sort.dir < 0, go: () => order1(c.k, -1) },
      ...(sort ? [{ t: 'File order', go: () => order1() }] : []),
      { hr: 1 },
      { t: hasF ? 'Edit filter' : 'Filter column', on: hasF, go: () => openColFilter(c, { left: r.left, top: r.top }) },
      ...(hasF ? [{ t: 'Clear column filter', go: () => { cf.delete(c.k); view(false); } }] : []),
      ...(cf?.size > 1 ? [{ t: 'Clear all filters', go: () => { cf.clear(); view(false); } }] : []),
      { hr: 1 },
      ...(c === cols[0] ? [{ t: `Freeze ${c.t} column`, on: freezeFirst, go: () => { freezeFirst = !freezeFirst; head(); draw(true); } }] : []),
      ...(cols.length > 1 ? [{ t: 'Hide column', go: () => { let s = hid; if (!s) hiddenCols.set(id, s = new Set()); s.add(c.k); build(true); } }] : []),
      ...(hid?.size ? [{ t: `Show hidden (${hid.size})`, go: () => { hid.clear(); build(true); } }] : []),
      ...(lblMode ? [{ hr: 1 }, { t: 'Use as 2D map label', on: isLbl, go: () => setLayerLabel(isLbl ? '' : lblMode) }] : []),
      ...(c.data ? [{ hr: 1 }, { t: 'Rename', go: () => { naming = c.k; head(); } }, { t: 'Delete column', red: 1, go: () => { swap(c.data, ''); if (sort?.k === c.k) sort = null; build(true); toast(`Deleted “${c.data}”`, 1600); } }] : [])
    ], { left: e.clientX, top: e.clientY });
  });
  const drag = (e, step, done) => { e.preventDefault(); const mv = x => step(x), up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); done?.(); }; addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up); };
  H.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('input')) return;
    if (e.target.tagName === 'I') {
      const hdr = e.target.parentNode, ci = +hdr.dataset.c, c = cols[ci], x = e.clientX, w = width(c);
      let raf = 0, pending = w;
      const flushW = () => {
        raf = 0;
        const nw = pending, px = nw + 'px';
        H.style.width = R.style.width = wide() + 'px';
        hdr.style.width = px;
        for (const node of poolMap.values()) node._cells[ci].style.width = px;
      };
      drag(e, m => {
        pending = Math.max(48, Math.min(700, w + m.clientX - x));
        widths.set(id + c.k, pending);
        if (!raf) raf = requestAnimationFrame(flushW);
      }, () => { if (raf) { cancelAnimationFrame(raf); flushW(); } });
      return;
    }
    const hdr = e.target.closest('[data-c]'); if (!hdr || cols.length < 2) return;
    const fromCi = +hdr.dataset.c, startX = e.clientX;
    let moving = false, dropIdx = -1, dropSide = '', hdrY = 0;
    const clearDrop = () => { for (const n of H.querySelectorAll('.atDropL,.atDropR,.atDrag')) n.classList.remove('atDropL', 'atDropR', 'atDrag'); };
    const onMv = m => {
      if (!moving && Math.abs(m.clientX - startX) < 6) return;
      if (!moving) {
        moving = true; colDragDid = true;
        if (editing) finish(true);
        hdrY = hdr.getBoundingClientRect().top + 10;
        hdr.classList.add('atDrag');
      }
      const hit = document.elementFromPoint(m.clientX, hdrY)?.closest?.('.atH [data-c]');
      for (const n of H.querySelectorAll('.atDropL,.atDropR')) n.classList.remove('atDropL', 'atDropR');
      if (!hit) { dropIdx = -1; return; }
      const ti = +hit.dataset.c;
      if (ti === fromCi) { dropIdx = -1; return; }
      const r = hit.getBoundingClientRect();
      dropSide = m.clientX < r.left + r.width * 0.5 ? 'L' : 'R';
      dropIdx = ti;
      hit.classList.add(dropSide === 'L' ? 'atDropL' : 'atDropR');
    };
    const onUp = u => {
      removeEventListener('pointermove', onMv); removeEventListener('pointerup', onUp); removeEventListener('pointercancel', onUp);
      clearDrop();
      if (!moving) return;
      setTimeout(() => { colDragDid = false; }, 0);
      if (dropIdx < 0 || dropIdx === fromCi || u.type === 'pointercancel') return;
      const key = cols[fromCi]?.k, near = cols[dropIdx]?.k, keys = allCols.map(c => c.k).filter(k => k !== key); if (!key || !near) return;
      keys.splice(keys.indexOf(near) + (dropSide === 'L' ? 0 : 1), 0, key);
      colOrder.set(id, keys); arrange(cols.slice());
      clearPool(); head(); draw(true);
    };
    addEventListener('pointermove', onMv); addEventListener('pointerup', onUp); addEventListener('pointercancel', onUp);
  });
  let tall = 300; try { tall = +localStorage.getItem('sw.attrH') || 300; } catch (e) {}
  const size = () => { const h = Math.max(190, Math.min(innerHeight - 230, tall)); el.style.height = h + 'px'; document.body.style.setProperty('--at', open ? h + 10 + 'px' : '0px'); };
  el.querySelector('.atSize').addEventListener('pointerdown', e => { const y = e.clientY, h = el.offsetHeight; drag(e, m => { tall = h + y - m.clientY; size(); draw(false); }, () => { tall = el.offsetHeight; try { localStorage.setItem('sw.attrH', tall); } catch (e) {} }); });
  addEventListener('resize', () => { if (open) { size(); draw(false); } });

  // ---- keys: only while the table has the focus, and then nothing else hears them ----
  const copyText = () => {
    if (isCellRange()) {
      const out = [];
      for (let i = rng.r0; i <= rng.r1; i++) {
        const line = [];
        for (let j = rng.c0; j <= rng.c1; j++) line.push(read(rows[i], cols[j]).replace(/[\t\r\n]+/g, ' '));
        out.push(line.join('\t'));
      }
      return out.join('\n');
    }
    return SEL.size > 1 ? rows.filter(s => SEL.has(s)).map(s => cols.map(c => read(s, c).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n') : rows[act[0]] ? read(rows[act[0]], cols[act[1]]) : '';
  };
  el.addEventListener('keydown', e => {
    if (e.target.id === 'atNew') return;
    e.stopPropagation(); if (e.target.tagName === 'SELECT') return;
    if (e.target.id === 'atQ') { if (e.key === 'Escape' && q) { q = e.target.value = ''; view(); } else if (e.key === 'ArrowDown') { e.preventDefault(); G.focus(); if (rows.length) move(0, act[1]); } return; }
    if (e.target.closest('.atFind')) { if (e.key === 'Escape') { e.preventDefault(); openFind(false); } else if (e.key === 'Enter') { e.preventDefault(); runReplaceAll(); } return; }
    if (editing) {
      const [r, c] = act;
      if (e.key === 'Enter' && e.shiftKey && editing.inp.tagName === 'TEXTAREA') return;
      if (e.key === 'Enter') { e.preventDefault(); finish(true); G.focus({ preventScroll: true }); move(r + (e.shiftKey ? -1 : 1), c); }
      else if (e.key === 'Tab') { e.preventDefault(); finish(true); G.focus({ preventScroll: true }); move(r, c + (e.shiftKey ? -1 : 1)); }
      else if (e.key === 'Escape') { finish(false); G.focus({ preventScroll: true }); }
      return;
    }
    if (!G.contains(e.target) || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    const [r, c] = act, ctrl = e.ctrlKey || e.metaKey, page = Math.max(1, Math.floor(G.clientHeight / RH) - 2), to = { ArrowUp: [r - 1, c], ArrowDown: [r + 1, c], ArrowLeft: [r, c - 1], ArrowRight: [r, c + 1], PageUp: [r - page, c], PageDown: [r + page, c], Home: ctrl ? [0, 0] : [r, 0], End: ctrl ? [rows.length - 1, c] : [r, cols.length - 1] }[e.key];
    if (to) { last = [-1, -1, 0]; move(...to, e.shiftKey ? 'to' : to[0] === r ? false : undefined); }
    else if (e.key === 'Enter' || e.key === 'F2') edit();
    else if (e.key === 'Backspace' || e.key === 'Delete') clearCells();
    else if (ctrl && e.key.toLowerCase() === 'd') fillDown();
    else if (ctrl && e.key.toLowerCase() === 'h') openFind(FBar.classList.contains('hidden'));
    else if (ctrl && e.key.toLowerCase() === 'z') undo();
    else if (ctrl && e.key.toLowerCase() === 'a') { for (const s of rows) SEL.add(s); rng = rows.length ? { r0: 0, r1: rows.length - 1, c0: 0, c1: cols.length - 1, rowsOnly: true } : null; light(); syncBar(); draw(false); }
    else if (e.key === 'Escape') { if (!SEL.size && !selOnly) return; SEL.clear(); rng = null; if (selOnly) { selOnly = false; view(true); } else { light(); syncBar(); draw(false); } }
    else if (e.key.length === 1 && !ctrl && !e.altKey) { if (rows[r] && cols[c] && !locked(rows[r], cols[c])) edit(e.key); }
    else return;
    e.preventDefault();
  });
  G.addEventListener('copy', e => { if (editing || e.target.closest?.('input')) return; e.preventDefault(); e.clipboardData.setData('text/plain', copyText()); });
  G.addEventListener('cut', e => { if (editing || e.target.closest?.('input')) return; e.preventDefault(); e.clipboardData.setData('text/plain', copyText()); clearCells(); });
  // Paste a block from Excel, starting at the active cell. One value goes into every selected cell/row.
  G.addEventListener('paste', e => {
    if (editing || e.target.closest?.('input')) return; e.preventDefault();
    pasteText(e.clipboardData.getData('text/plain'));
  });

  // ---- open and close ----
  let pollT = 0;
  function toggle(v) {
    if (!v) { clearInterval(pollT); pollT = 0; finish(true); naming = ''; FBar.classList.add('hidden'); filtPop.classList.add('hidden'); }
    else if (!pollT) pollT = setInterval(() => {
      if (!open || document.hidden || editing || naming || SITES_UI.rev === rev) return;
      hay = new WeakMap(); if (!layer()) return toggle(false); build(true);
    }, 400);
    last = [-1, -1, 0];
    open = v; el.classList.toggle('hidden', !v); document.body.classList.toggle('atOpen', v); size();
    if (!v) { SEL.clear(); rng = null; selOnly = false; light(); list = rows = []; clearPool(); R.innerHTML = ''; }
  }
  function show(k, f = null, focus = true) {                                 // a layer, or one folder of it
    if (SITES_UI?.editing) SITES_UI.closeEditor();
    finish(true); const same = open && k === id && f === folder; id = k; folder = f;
    if (!same) { SEL.clear(); rng = null; selOnly = false; sort = null; q = $('atQ').value = ''; act = [0, 0]; G.scrollLeft = 0; }
    if (!open) toggle(true); build(same); if (focus) G.focus({ preventScroll: true });
  }
  // Poly Select sync: select a batch of sites in the Attribute Table (switches to primary hit layer & opens table if needed)
  function selectSites(sites) {
    if (!sites?.length) return;
    const bySet = new Map();
    for (const s of sites) bySet.set(s.set, (bySet.get(s.set) || 0) + 1);
    const targetId = open && bySet.has(id) ? id : [...bySet.entries()].sort((a, b) => b[1] - a[1])[0][0];
    if (!open || id !== targetId || folder !== null) { id = targetId; folder = null; sort = null; q = $('atQ').value = ''; selOnly = false; if (!open) toggle(true); build(false); }
    SEL.clear(); rng = null;
    const hitSet = new Set(sites);
    let first = -1;
    for (let i = 0; i < rows.length; i++) if (hitSet.has(rows[i])) { SEL.add(rows[i]); if (first < 0) first = i; }
    if (first >= 0) { act = [first, act[1]]; anchor = first; anchorC = act[1]; show1(); }
    syncBar(); draw(false);
  }
  // A click on a site, on the map or in 3D, picks its row while the table is open. Returns false when there is no table.
  function take(s, e) {
    if (!open) return false;
    finish(true);
    if (s.set !== id || folder !== null && groupOf(s) !== folder) { id = s.set; folder = null; SEL.clear(); rng = null; selOnly = false; sort = null; act = [0, 0]; q = $('atQ').value = ''; build(); }
    if (!rows.includes(s)) { q = $('atQ').value = ''; selOnly = false; view(); }
    move(rows.indexOf(s), act[1], e && (e.ctrlKey || e.metaKey || e.shiftKey) ? 'add' : undefined); return true;
  }
  return { get open() { return open; }, choices, labelChoices, title, refresh: () => { if (open) groupBar(layer()); }, find: (s, focus) => { show(s.set, null, focus); take(s); }, get id() { return id; }, show, take, selectSites, follow: (k, f) => { if (open && (k !== id || f !== folder)) { show(k, f, false); return true; } }, close: () => toggle(false) };
})();

export { ATTR };
