import 'sw/layers';   // keeps the start-up order: this file runs right after layers.js
import { $, PHONE, T, esc, toast, orbit } from 'sw/core';
import { ll, map, refreshSiteLabelsOnMap, setSiteLabelsOn } from 'sw/map';
import { pick } from 'sw/view';
import { SITES, SETS, goSite, pickSites, siteHidden, groupOf, groupBy } from 'sw/sites-3d';
import { LAYOUT } from 'sw/layout';
import { SITES_UI } from 'sw/controls-ui';
import { LAYERS } from 'sw/layers';
import { SYNC } from 'sw/sync';
import { numOf, angleOf } from '../table.js?v=2';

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
    <div class="atTop two"><select id="atBy" aria-label="Group by" title="Group by"></select><select id="atIn" aria-label="Show group" title="Show one group"></select><select id="atLbl" aria-label="2D map labels" title="2D map labels"></select><input type="search" id="atQ" placeholder="Filter rows" aria-label="Filter rows" autocomplete="off">
      <span class="atB"><button type="button" data-b="go">Go to</button><button type="button" data-b="del">Delete rows</button><button type="button" data-b="undo">Undo</button></span>
      <span class="atB"><button type="button" data-b="row">Add row</button><button type="button" data-b="col">Add column</button></span></div>
    <div class="atG" role="grid" tabindex="0" aria-label="Sites"><div class="atH" role="row"></div><div class="atR"></div></div>`;
  document.body.appendChild(el);
  const G = el.querySelector('.atG'), H = el.querySelector('.atH'), R = el.querySelector('.atR'), btn = k => el.querySelector(`[data-b="${k}"]`);
  let open = false, id = '', folder = null, list = [], rows = [], cols = [], sort = null, q = '', rev = -1, editing = null, naming = '', anchor = 0, pickT = 0, last = [-1, -1, 0];
  let act = [0, 0];                                            // the active cell: row and column in view
  const SEL = new Set(), stack = [], widths = new Map();
  let hay = new WeakMap();                                     // the text of a row, for the filter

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
  const layer = () => SETS.find(k => k.id === id);
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  function build(keep) {
    rev = SITES_UI.rev;
    list = SITES.filter(s => s.set === id && (folder === null || groupOf(s) === folder));
    const keys = []; let pts = false; const seen = new Set();
    for (const s of list) { pts ||= point(s); for (const k in s.data) if (!seen.has(k)) { seen.add(k); if (!CORE.test(k)) keys.push(k); } }
    const dirs = layer()?.by === 'folder' || SITES.some(s => s.set === id && s.folder);      // no empty Folder column
    cols = [...BASE.filter(c => c.k === 'folder' ? dirs : c.k !== 'kind' || list.some(s => s.kind !== 'point')), ...keys.map(k => ({ k: 'd:' + k, t: k, data: k })), ...(pts ? POS : [])];
    for (const c of cols) { const w = id + c.k; if (!widths.has(w)) { let n = c.t.length + 2; for (const s of list.slice(0, 60)) n = Math.max(n, read(s, c).length); widths.set(w, Math.max(76, Math.min(260, Math.round(n * 7.9 + 26)))); } }
    view(keep);
  }
  function view(keep) {
    const find = q.trim().toLowerCase();
    rows = !find ? [...list] : list.filter(s => { let t = hay.get(s); if (t === undefined) hay.set(s, t = cols.map(c => read(s, c)).join('\n').toLowerCase()); return t.includes(find); });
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
    const now = new Set(rows); let cut = false; for (const s of [...SEL]) if (!now.has(s)) { SEL.delete(s); cut = true; }
    if (cut) light();
    act = [Math.max(0, Math.min(act[0], rows.length - 1)), Math.min(act[1], cols.length - 1)];
    if (!keep) G.scrollTop = 0;
    last = [-1, -1, 0];
    head(); draw(true);
  }
  const width = c => widths.get(id + c.k), wide = () => NUM + cols.reduce((n, c) => n + width(c), 0);
  function syncBar() {
    const k = layer(), n = rows.length, all = list.length, two = v => v.toLocaleString();
    el.querySelector('.atTop b').textContent = k ? k.name : 'Removed layer'; groupBar(k);
    el.querySelector('.atN').textContent = (n === all ? `${two(all)} row${all === 1 ? '' : 's'}` : `${two(n)} of ${two(all)} rows`) + (SEL.size ? ` · ${two(SEL.size)} selected` : '');
    btn('go').hidden = btn('del').hidden = !SEL.size; btn('undo').hidden = !stack.length; btn('row').hidden = btn('col').hidden = !k; btn('out').hidden = !n;
  }
  function head() {
    const n = rows.length;
    syncBar();
    H.style.width = R.style.width = wide() + 'px'; R.style.height = n * RH + 'px'; G.setAttribute('aria-rowcount', n + 1);
    H.innerHTML = `<div class="atC num" style="width:${NUM}px"></div>` + cols.map((c, i) => `<div class="atC" role="columnheader" data-c="${i}" style="width:${width(c)}px" aria-sort="${sort?.k === c.k ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}" title="${esc(c.t)}">` +
      (naming === c.k ? `<input id="atNew" value="${esc(c.t)}" aria-label="Column name" autocomplete="off">` : `<span>${esc(c.t)}</span>${sort?.k === c.k ? `<em>${sort.dir > 0 ? '▲' : '▼'}</em>` : ''}`) + '<i></i></div>').join('') +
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
      for (const c in d) if (!seen.has(c) && !CORE.test(c)) { seen.add(c); out.push('d:' + c); }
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
        let m = seen.get(c); if (!m) seen.set(c, m = new Set());
        if (m.size <= 200) { const raw = d[c]; const v = typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim(); if (v) m.add(v); }
      }
    }
    const most = Math.max(2, count * .7);
    if (hasFolder) out.push('folder');
    const few = [...seen].filter(([c, m]) => !CORE.test(c) && m.size && m.size <= 200 && m.size < most && ![...m].every(v => Number.isFinite(numOf(v)) && v.includes('.'))).map(e => e[0]);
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
  function patchRowState(node, i) {
    const s = rows[i], sel = SEL.has(s), off = siteHidden(s);
    node.classList.toggle('sel', sel); node.classList.toggle('off', off);
    node.setAttribute('aria-selected', sel);
    const isActRow = i === act[0], cells = node._cells;
    for (let j = 0; j < cells.length; j++) cells[j].classList.toggle('act', isActRow && j === act[1]);
  }
  function fillRow(node, i) {
    const s = rows[i];
    node.dataset.r = i;
    node.setAttribute('aria-rowindex', i + 2);
    node.style.top = (i * RH) + 'px';
    node._num.textContent = i + 1;
    const sel = SEL.has(s), off = siteHidden(s), isActRow = i === act[0], cells = node._cells;
    node.className = 'atL' + (sel ? ' sel' : '') + (off ? ' off' : '');
    node.setAttribute('aria-selected', sel);
    for (let j = 0; j < cols.length; j++) {
      const c = cols[j], cell = cells[j], v = read(s, c);
      cell.className = 'atC' + (locked(s, c) ? ' ro' : '') + (isActRow && j === act[1] ? ' act' : '');
      cell.style.width = width(c) + 'px';
      cell.textContent = v.length > 200 ? v.slice(0, 200) : v;
      if (v.length > 24) cell.title = v.slice(0, 700); else if (cell.title) cell.removeAttribute('title');
    }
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
  }
  G.addEventListener('scroll', () => { if (Math.floor(G.scrollTop / RH) < from + 1 && from || Math.ceil((G.scrollTop + G.clientHeight) / RH) > to - 1 && to < rows.length) draw(false); });

  // ---- selecting: the same rows light up on the map and in 3D ----
  function light() { clearTimeout(pickT); pickT = setTimeout(() => pickSites(open ? [...SEL] : []), 40); }
  function select(i, how) {                                    // how: undefined, 'add' (Ctrl) or 'to' (Shift)
    const s = rows[i]; if (!s) return;
    if (how === 'to') { SEL.clear(); for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) SEL.add(rows[k]); }
    else if (how === 'add') { if (!SEL.delete(s)) SEL.add(s); anchor = i; }
    else { SEL.clear(); SEL.add(s); anchor = i; }
    light();
  }
  function move(r, c, how) {
    act = [Math.max(0, Math.min(rows.length - 1, r)), Math.max(0, Math.min(cols.length - 1, c))];
    if (how !== false) select(act[0], how);
    show1(); syncBar(); draw(false);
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
        if (CORE.test(v) || list.some(s => s.data && v in s.data)) toast(`There is already a column called “${v}”`, 2400);
        else if (was === '+') { const L = [...list]; for (const s of L) (s.data ||= {})[v] = ''; remember(() => { for (const s of L) delete s.data[v]; return 0; }); store(0); build(true); act[1] = cols.findIndex(c => c.data === v); show1(); }
        else { swap(old, v); widths.set(id + 'd:' + v, widths.get(id + was)); if (sort?.k === was) sort.k = 'd:' + v; }
      }
      build(true); G.focus({ preventScroll: true });
    };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); };
    inp.onblur = () => end(true);
  }
  // Rename or delete a column. The order of the columns stays.
  function swap(old, now) {
    const was = list.map(s => [s, s.data]);
    for (const s of list) if (s.data) s.data = Object.fromEntries(Object.entries(s.data).flatMap(([k, v]) => k !== old ? [[k, v]] : now ? [[now, v]] : []));
    const k = layer(), by = k.by, lbl = k.labels;
    if (now && by === 'd:' + old) groupBy(k, 'd:' + now);
    if (lbl === 'd:' + old) { k.labels = now ? 'd:' + now : ''; refreshSiteLabelsOnMap(k.id); }
    hay = new WeakMap(); remember(() => { for (const [s, d] of was) s.data = d; if (k.by !== by) groupBy(k, by); if (k.labels !== lbl) { k.labels = lbl; refreshSiteLabelsOnMap(k.id); } return 0; }); store(0);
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
    q = $('atQ').value = ''; build(true); const i = rows.indexOf(s); if (i >= 0) { move(i, 0); G.focus({ preventScroll: true }); }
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
  el.addEventListener('click', e => { if (!e.target.closest('.atTop')) return;
    const b = e.target.closest('[data-b]'); if (!b) return; const k = b.dataset.b;
    if (e.detail) b.blur(); finish(true);
    if (k === 'x') toggle(false); else if (k === 'go') fit([...SEL]); else if (k === 'del') delRows(); else if (k === 'undo') undo(); else if (k === 'row') addRow(); else if (k === 'sync') SYNC.press(layer(), b.getBoundingClientRect());
    else if (k === 'col') { naming = '+'; head(); G.scrollLeft = 1e6; $('atNew')?.focus(); }
    else if (k === 'out') { const L = chosen(), some = L.length < list.length; LAYERS.exportMenu({ list: L, name: (layer()?.name || 'Sites') + (folder ? ' ' + folder : '') }, b.getBoundingClientRect(), some ? `${L.length.toLocaleString()} ${SEL.size > 1 ? 'selected' : 'filtered'} rows` : ''); }
  });
  $('atBy').onchange = e => { const k = layer(), was = [...SEL]; if (!k) return; groupBy(k, e.target.value); folder = null; e.target.blur(); SITES_UI.metaChanged(false); build(); for (const s of was) SEL.add(s); light(); syncBar(); draw(true); };
  $('atIn').onchange = e => { const v = e.target.value; e.target.blur(); show(id, v === '*' ? null : v.slice(1)); };
  function setLayerLabel(mode) {
    const k = layer(); if (!k) return;
    k.labels = mode || '';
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
  R.addEventListener('mousedown', e => { if (e.target.closest('.atE')) return; if (e.shiftKey || e.detail > 1) e.preventDefault(); });
  R.addEventListener('click', e => {
    if (e.target.closest('.atE')) return; if (editing) finish(true);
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
    move(i, j < 0 ? act[1] : j, e.shiftKey ? 'to' : e.ctrlKey || e.metaKey ? 'add' : undefined);
  });
  R.addEventListener('contextmenu', e => {
    const r = e.target.closest('.atL'); if (!r || e.target.closest('.atE')) return; e.preventDefault(); finish(true);
    const i = +r.dataset.r, c = e.target.closest('[data-c]'); if (!SEL.has(rows[i])) move(i, c ? +c.dataset.c : act[1]); else { act = [i, c ? +c.dataset.c : act[1]]; draw(false); }
    const n = SEL.size, one = rows[i];
    LAYERS.menu([{ t: 'Edit', key: 'F2', off: locked(one, cols[act[1]]), go: () => edit() }, { t: 'Copy', key: 'Ctrl C', go: () => navigator.clipboard?.writeText(copyText()).catch(() => {}) }, { t: 'Go to', go: () => n > 1 ? fit([...SEL]) : goSite(one) }, { hr: 1 }, { t: n > 1 ? `Delete ${n} rows` : 'Delete row', key: 'Delete', red: 1, go: delRows }], { left: e.clientX, top: e.clientY });
  });
  H.addEventListener('click', e => { const h = e.target.closest('[data-c]'); if (!h || e.target.closest('i,input')) return; finish(true); const k = cols[+h.dataset.c].k; order1(k, sort?.k !== k ? 1 : sort.dir > 0 ? -1 : 0); });
  H.addEventListener('contextmenu', e => {
    const h = e.target.closest('[data-c]'); if (!h || e.target.closest('input')) return; e.preventDefault(); finish(true); const c = cols[+h.dataset.c];
    const k = layer(), lblMode = c.k === 'name' || c.k === 'folder' || c.k === 'desc' || c.data ? c.k : '';
    const isLbl = !!(k && lblMode && k.labels === lblMode);
    LAYERS.menu([{ t: 'Sort up', on: sort?.k === c.k && sort.dir > 0, go: () => order1(c.k, 1) }, { t: 'Sort down', on: sort?.k === c.k && sort.dir < 0, go: () => order1(c.k, -1) }, ...(sort ? [{ t: 'File order', go: () => order1() }] : []),
      ...(lblMode ? [{ hr: 1 }, { t: 'Use as 2D map label', on: isLbl, go: () => setLayerLabel(isLbl ? '' : lblMode) }] : []),
      ...(c.data ? [{ hr: 1 }, { t: 'Rename', go: () => { naming = c.k; head(); } }, { t: 'Delete column', red: 1, go: () => { swap(c.data, ''); if (sort?.k === c.k) sort = null; build(true); toast(`Deleted “${c.data}”`, 1600); } }] : [])], { left: e.clientX, top: e.clientY });
  });
  const drag = (e, step, done) => { e.preventDefault(); const mv = x => step(x), up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); done?.(); }; addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up); };
  H.addEventListener('pointerdown', e => {
    if (e.target.tagName !== 'I') return;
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
  });
  let tall = 300; try { tall = +localStorage.getItem('sw.attrH') || 300; } catch (e) {}
  const size = () => { const h = Math.max(190, Math.min(innerHeight - 230, tall)); el.style.height = h + 'px'; document.body.style.setProperty('--at', open ? h + 10 + 'px' : '0px'); };
  el.querySelector('.atSize').addEventListener('pointerdown', e => { const y = e.clientY, h = el.offsetHeight; drag(e, m => { tall = h + y - m.clientY; size(); draw(false); }, () => { tall = el.offsetHeight; try { localStorage.setItem('sw.attrH', tall); } catch (e) {} }); });
  addEventListener('resize', () => { if (open) { size(); draw(false); } });

  // ---- keys: only while the table has the focus, and then nothing else hears them ----
  const copyText = () => SEL.size > 1 ? rows.filter(s => SEL.has(s)).map(s => cols.map(c => read(s, c).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n') : rows[act[0]] ? read(rows[act[0]], cols[act[1]]) : '';
  el.addEventListener('keydown', e => {
    if (e.target.id === 'atNew') return;
    e.stopPropagation(); if (e.target.tagName === 'SELECT') return;
    if (e.target.id === 'atQ') { if (e.key === 'Escape' && q) { q = e.target.value = ''; view(); } else if (e.key === 'ArrowDown') { e.preventDefault(); G.focus(); if (rows.length) move(0, act[1]); } return; }
    if (editing) {
      const [r, c] = act;
      if (e.key === 'Enter' && e.shiftKey && editing.inp.tagName === 'TEXTAREA') return;
      if (e.key === 'Enter') { e.preventDefault(); finish(true); G.focus({ preventScroll: true }); move(r + (e.shiftKey ? -1 : 1), c); }
      else if (e.key === 'Tab') { e.preventDefault(); finish(true); G.focus({ preventScroll: true }); move(r, c + (e.shiftKey ? -1 : 1)); }
      else if (e.key === 'Escape') { finish(false); G.focus({ preventScroll: true }); }
      return;
    }
    if (e.target !== G) return;
    const [r, c] = act, ctrl = e.ctrlKey || e.metaKey, page = Math.max(1, Math.floor(G.clientHeight / RH) - 2), to = { ArrowUp: [r - 1, c], ArrowDown: [r + 1, c], ArrowLeft: [r, c - 1], ArrowRight: [r, c + 1], PageUp: [r - page, c], PageDown: [r + page, c], Home: ctrl ? [0, 0] : [r, 0], End: ctrl ? [rows.length - 1, c] : [r, cols.length - 1] }[e.key];
    if (to) { last = [-1, -1, 0]; move(...to, e.shiftKey && to[0] !== r ? 'to' : to[0] === r ? false : undefined); }
    else if (e.key === 'Enter' || e.key === 'F2') edit();
    else if (e.key === 'Delete') { if (SEL.size) delRows(); }
    else if (ctrl && e.key.toLowerCase() === 'z') undo();
    else if (ctrl && e.key.toLowerCase() === 'a') { for (const s of rows) SEL.add(s); light(); syncBar(); draw(false); }
    else if (e.key === 'Escape') { if (!SEL.size) return; SEL.clear(); light(); syncBar(); draw(false); }
    else if (e.key.length === 1 && !ctrl && !e.altKey) { if (rows[r] && cols[c] && !locked(rows[r], cols[c])) edit(e.key); }
    else return;
    e.preventDefault();
  });
  G.addEventListener('copy', e => { if (editing || e.target.closest?.('input')) return; e.preventDefault(); e.clipboardData.setData('text/plain', copyText()); });
  // Paste a block from Excel, starting at the active cell. One value goes into every selected row.
  G.addEventListener('paste', e => {
    if (editing || e.target.closest?.('input')) return; e.preventDefault();
    const grid = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map(l => l.split('\t')), [r, c] = act, cells = [];
    if (grid.length === 1 && grid[0].length === 1 && SEL.size > 1) for (const s of rows) { if (SEL.has(s)) cells.push({ s, c: cols[c], v: grid[0][0] }); }
    else grid.forEach((l, i) => l.forEach((v, j) => { const s = rows[r + i], k = cols[c + j]; if (s && k) cells.push({ s, c: k, v }); }));
    const n = apply(cells); if (n) toast(`Pasted ${n} cell${n === 1 ? '' : 's'}`, 1400); syncBar(); draw(true);
  });

  // ---- open and close ----
  function toggle(v) {
    if (!v) { finish(true); naming = ''; }
    last = [-1, -1, 0];
    open = v; el.classList.toggle('hidden', !v); document.body.classList.toggle('atOpen', v); size();
    if (!v) { SEL.clear(); light(); list = rows = []; clearPool(); R.innerHTML = ''; }
  }
  function show(k, f = null) {                                 // a layer, or one folder of it
    finish(true); const same = open && k === id && f === folder; id = k; folder = f;
    if (!same) { SEL.clear(); light(); sort = null; q = $('atQ').value = ''; act = [0, 0]; G.scrollLeft = 0; }
    if (!open) toggle(true); build(same); G.focus({ preventScroll: true });
  }
  // A click on a site, on the map or in 3D, picks its row while the table is open. Returns false when there is no table.
  function take(s, e) {
    if (!open) return false;
    finish(true);
    if (s.set !== id || folder !== null && groupOf(s) !== folder) { id = s.set; folder = null; SEL.clear(); sort = null; act = [0, 0]; q = $('atQ').value = ''; build(); }
    if (!rows.includes(s)) { q = $('atQ').value = ''; view(); }
    move(rows.indexOf(s), act[1], e && (e.ctrlKey || e.metaKey || e.shiftKey) ? 'add' : undefined); return true;
  }
  setInterval(() => {                                          // changed somewhere else: the site card, the Layers panel, Undo
    if (!open || document.hidden || editing || naming || SITES_UI.rev === rev) return;
    hay = new WeakMap(); if (!layer() && !stack.length) return toggle(false); build(true);
  }, 400);
  return { get open() { return open; }, choices, labelChoices, title, refresh: () => { if (open) groupBar(layer()); }, find: s => { show(s.set); take(s); }, get id() { return id; }, show, take, follow: (k, f) => { if (open && (k !== id || f !== folder)) { show(k, f); return true; } }, close: () => toggle(false) };
})();

export { ATTR };
