import 'sw/controls-ui';   // keeps the start-up order: this file runs right after controls-ui.js
import { $, PHONE, T, WORK_EPSG, kick, renderer, orbit, esc, toast, busy, tick } from 'sw/core';
import { ll, map, sitesChangedOnMap, refreshSiteLabelsOnMap, setSiteLabelsOn } from 'sw/map';
import { pick } from 'sw/view';
import { contourGroup } from 'sw/terrain-mesh';
import { CHG } from 'sw/change';
import { SITES, goSite, siteHidden, siteColor, groupSites, SETS, SET_COLORS, putSet, freeName, hideSets, hideFolder, fadeSet, styleSet3D, recolorSet, groupOf, groupBy } from 'sw/sites-3d';
import { LAYOUT } from 'sw/layout';
import { PINS } from 'sw/pins';
import { AB_INFRA, SITES_UI, LMAP, PUB_LIDAR, SWIPE } from 'sw/controls-ui';
import { INDEX, EPOCHS } from 'sw/tiles';
import { INSTR } from 'sw/instruments';
import { PHOTOS } from 'sw/photos';
import { CONVERT } from 'sw/start';
import { ATTR } from 'sw/attr';
import { SYNC } from 'sw/sync';
import { SHAPES } from 'sw/shapes';
import { PACK } from 'sw/package';
import { FIGURE } from 'sw/figure';
import { openAny } from 'sw/load-terrain';

// ======================================================================
//  LAYERS: unified panel on the left (desktop) / drawer (phone), like Google Earth or Global Mapper. Hidden until the
//  Layers button in the bar is pressed. One list in four groups; the settings of the selected layer sit under the list.
// ======================================================================
const LAYERS = (() => {
  const svg = (d, w = 1.6) => `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const EYE = svg('M2 10s3-5.2 8-5.2S18 10 18 10s-3 5.2-8 5.2S2 10 2 10z M10 7.8a2.2 2.2 0 1 0 .01 0z'), SHUT = svg('M2.5 9c2 2.8 4.5 4.2 7.5 4.2S15.5 11.8 17.5 9 M5 12.3l-1.5 2 M10 13.5V16 M15 12.3l1.5 2');
  const EDIT_IC = svg('M4 16l1.2-4L13.5 3.7l2.8 2.8L8 14.8z', 1.6), DEL_IC = svg('M4.5 6h11 M8 6V4.5h4V6 M6.5 6l.8 10h5.4l.8-10', 1.6);
  const SYM = { point: 'M10 3.5a5 5 0 0 1 5 5c0 3.5-5 8-5 8s-5-4.5-5-8a5 5 0 0 1 5-5z', line: 'M2 14l5-7 5 5 6-7', area: 'M4 6l7-3 6 4-2 8-9 1z', grid: 'M2.5 4h15v12h-15z M10 4v12 M2.5 10h15', tri: 'M10 4l6.5 11.5h-13z', photo: 'M2.5 6h3l1.5-2h6l1.5 2h3v10h-15z M10 8.2a2.6 2.6 0 1 0 .01 0z', ground: 'M2 15l5-8 4 5.5 2.5-3.5L18 15z', folder: 'M3 5.5h5l1.5 2H17V15H3z', tag: 'M3.5 10.5l6.5-6.5h6.5v6.5l-6.5 6.5z M13.2 6.8h.01', figure: 'M3 4.5h14v11H3z M3 12.5h14 M11 12.5v3' };
  const el = document.createElement('aside');
  el.id = 'layers'; el.className = 'hidden'; el.setAttribute('aria-label', 'Layers');
  el.innerHTML = `<div class="lyTop"><input type="search" id="lyQ" placeholder="Find a layer or site" aria-label="Find a layer or site" autocomplete="off">
      <button type="button" class="gb" id="lyFile" aria-haspopup="true" aria-expanded="false">File</button>${PHONE ? '<button type="button" class="gb" id="lyClose" aria-label="Close layers">✕</button>' : ''}</div>
    <div id="lyMenu" class="hidden"><button type="button" data-go="files">Open files</button><button type="button" data-go="folder">Open folder</button><hr><p>Export</p><button type="button" id="lyOut"></button>${PHONE ? '<button type="button" data-go="convert">Convert &amp; export</button>' : ''}</div><div id="lyRe"></div>
    <div id="lyList"></div><div id="lyUndo" class="hidden" role="status"><span></span><button type="button">Undo</button></div><section id="lySel" aria-label="Selected layer"></section>`;
  document.body.appendChild(el);
  if (PHONE) $('lyClose').onclick = e => { e.currentTarget.blur(); toggle(false); };
  $('lyRe').appendChild($('reopen'));                        // "Reopen last folder" shows itself when the browser needs a click
  // File: open, for when dragging is awkward, and export. mapmaker.js puts the georeferenced PDF here, shapes.js puts Draw beside it.
  const menu = v => {
    $('lyMenu').classList.toggle('hidden', !v); $('lyFile').setAttribute('aria-expanded', v); if (!v) return;
    const r = rowOf(sel), ok = r && able(r).formats, o = $('lyOut'); o.disabled = !ok; o.textContent = ok ? `Layer: ${r.name.length > 24 ? r.name.slice(0, 23) + '…' : r.name}` : 'Layer: select one first';
  };
  $('lyFile').onclick = e => { e.currentTarget.blur(); menu($('lyMenu').classList.contains('hidden')); };
  $('lyMenu').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; menu(false); if (b.dataset.go === 'convert') { toggle(false); CONVERT.open(); } else if (b.dataset.go) openAny(b.dataset.go); else if (b.id === 'lyOut') popup(formats(sel), $('lyFile').getBoundingClientRect()); });
  addEventListener('pointerdown', e => { if (!e.target.closest('#lyMenu,#lyFile')) menu(false); });
  addEventListener('keydown', e => {                          // Esc closes the menu, and only the menu
    if (e.key === 'Escape' && !$('lyMenu').classList.contains('hidden')) { menu(false); e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // Tab moves through the panel here (elsewhere it opens the top-down map), and Space or Enter press a button without also making you jump
  el.addEventListener('keydown', e => { if (e.key === 'Tab' || e.target.closest('button') && (e.key === ' ' || e.key === 'Enter')) e.stopPropagation(); });
  for (const k of ['keydown', 'keyup']) $('lyQ').addEventListener(k, e => e.stopPropagation());   // typing is not driving

  let open = false, sel = 'ground', q = '', sig = '', selSig = '', selSigId = '', fastSig = '', opened = new Set(), clicked = 0, lastCont = '2', lastCol = 'hill';
  let lastBg = 'hrdem', live = false, naming = '';      // live: the panel was the last thing used, so Delete and F2 are meant for it
  const base = $('colour'), bg = $('lidBg'), cont = $('contours'), fades = {};
  const text = s => s.options[s.selectedIndex]?.textContent || '';
  const change = (s, v) => { s.value = v; s.dispatchEvent(new Event('change')); };

  // A long name keeps its end: photos and files often differ only there
  const nameOf = n => `<span class="nm" title="${esc(n)}">` + (n.length > 24 ? `<span>${esc(n.slice(0, -12))}</span><span>${esc(n.slice(-12))}</span>` : esc(n)) + '</span>';

  // ---- rows ----
  const KIND = { point: '#3aa0e0', line: '#e8603c', area: '#4fd1c5', poly: '#4fd1c5' }, order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const uids = new WeakMap(), byUid = new Map(); let uidN = 0;
  const uid = s => { let n = uids.get(s); if (!n) uids.set(s, n = ++uidN); if (!byUid.has(n)) byUid.set(n, s); return n; };      // a site that Undo brings back is known again
  let gsRev = -1, gsLen = -1, gsRef = null, gsMap = new Map(), gsSym = new Map(), gsAll = new Set(), gsGroups = new Map();
  function siteCache() {
    const rev = SITES_UI.rev, len = SITES.length;
    if (rev === gsRev && len === gsLen && gsRef === SITES) return;
    gsRev = rev; gsLen = len; gsRef = SITES; gsMap = groupSites(); gsSym = new Map(); gsAll = new Set(SITES); gsGroups.clear();
    if (byUid.size) for (const [id, s] of byUid) if (!gsAll.has(s)) byUid.delete(id);
    for (const [sid, list] of gsMap) {
      let pt = 0, ln = 0;
      for (let i = 0; i < list.length; i++) { const k = list[i].kind; if (k === 'point') pt++; else if (k === 'line') ln++; }
      gsSym.set(sid, pt * 2 >= list.length ? 'point' : ln * 2 >= list.length ? 'line' : 'area');
    }
  }
  function orderedGroupsOf(k, list) {
    const ordKey = Array.isArray(k.groupOrder) && k.groupOrder.length ? k.groupOrder.join('\0') : '';
    const cacheKey = `${k.id}\x1f${k.by}\x1f${ordKey}`;
    const hit = gsGroups.get(cacheKey);
    if (hit) return hit;
    const F = new Map();
    for (let i = 0; i < list.length; i++) { const x = list[i], g = groupOf(x, k), m = F.get(g); if (m) m.push(x); else F.set(g, [x]); }
    const baseEntries = k.by === 'folder' ? [...F] : [...F].sort((a, b) => !a[0] - !b[0] || order.compare(a[0], b[0]));
    let orderedEntries = baseEntries;
    if (ordKey) {
      const rank = new Map(k.groupOrder.map((nm, idx) => [nm, idx]));
      orderedEntries = [...baseEntries].sort((a, b) => (rank.has(a[0]) ? rank.get(a[0]) : 1e9) - (rank.has(b[0]) ? rank.get(b[0]) : 1e9));
    }
    gsGroups.set(cacheKey, orderedEntries);
    return orderedEntries;
  }
  function groups() {
    const R = LAYOUT.layers.rows(), by = id => R.find(r => r.id === id), ab = AB_INFRA.state, mine = [], out = [];
    siteCache();
    const bySet = gsMap;
    const dirs = new Set(), put = (k, d) => {                   // one row for each file, its groups and sites below it
      const list = bySet.get(k.id) || [], id = 'k:' + k.id, sym = gsSym.get(k.id) || 'point';
      const sy = typeof SYNC !== 'undefined' && SYNC.state?.(k.id);
      mine.push({ id, name: k.name, sub: list.length.toLocaleString(), sym, col: k.color || KIND[sym], eye: !k.hide, folds: true, kid: d, drag: true, ...(sy?.on && { sync: sy.tone || 'ok', syncSay: sy.say }) });
      if (!opened.has(id)) return; if (!k.by) return sites(list, d + 1, k.hide);
      const orderedEntries = orderedGroupsOf(k, list);
      const subSym = k.by === 'folder' ? 'folder' : 'tag';
      for (const [f, l] of orderedEntries) {
        const g = `f:${k.id}/${f}`, shut = k.off.has(f);
        mine.push({ id: g, name: f || (k.by === 'folder' ? 'No folder' : 'Blank'), sub: l.length.toLocaleString(), sym: subSym, col: '#9fb0ba', eye: !shut, kid: d + 1, off: k.hide, folds: true, drag: orderedEntries.length > 1 });
        if (opened.has(g)) sites(l, d + 2, k.hide || shut);
      }
    }, sites = (l, kid, off) => {
      for (const s of l.slice(0, MOST)) mine.push({ id: 'x:' + uid(s), name: s.name, sub: '', sym: SYM[s.kind] ? s.kind : 'area', col: siteColor(s) || KIND[s.kind] || KIND.area, kid, off });
      if (l.length > MOST) mine.push({ id: 'more', more: `${(l.length - MOST).toLocaleString()} more. Open the table to see them all.`, kid });
    };
    for (const k of SETS) {
      if (!k.dir) { put(k, 0); continue; } if (dirs.has(k.dir)) continue; dirs.add(k.dir);
      const L = SETS.filter(x => x.dir === k.dir), id = 'd:' + k.dir; mine.push({ id, name: k.dir, sub: String(L.length), sym: 'folder', col: '#e6c37a', eye: L.some(x => !x.hide), folds: true, drag: true });
      if (opened.has(id) || q.trim()) for (const x of L) put(x, 1);
    }
    if (by('instr')) mine.push({ id: 'instr', name: by('instr').name, sub: by('instr').sub.split(' ')[0], sym: 'tri', col: '#5cc968', eye: by('instr').eye });
    if (PHOTOS.list.length) photoRows(mine);
    if (PINS.list.length) mine.push({ id: 'pins', name: 'Dropped pins', sub: String(PINS.list.length), sym: 'point', col: '#f2c300', eye: PINS.visible });
    out.push(['My data', mine, 'Drop files or folders anywhere on the page.']);
    if (!PHONE && typeof FIGURE !== 'undefined') {
      const figs = FIGURE.items.map(f => ({ id: 'fig:' + f.id, name: f.label, sub: f.sub, sym: 'figure', col: '#4fd1c5', drag: FIGURE.items.length > 1 }));
      out.push(['Figures', figs, 'No figures yet. Click + New to capture a view.']);
    }
    const lid = R.filter(r => r.id.startsWith('ep_') || r.id === 'pri' || r.id === 'cmp').map(r => ({ id: r.id, name: r.name, sub: r.badge === 'Primary' ? 'main' : '', sym: 'grid', col: r.col, src: r, off: r.muted, drag: r.id.startsWith('ep_') && EPOCHS.list.length > 1 }));
    if (CHG.files?.length || EPOCHS.list.length >= 2) lid.push({ id: 'change', name: 'Change Detection', sub: pairOf(), sym: 'area', col: '#4fd1c5', eye: base.value === 'chg' });
    if (INDEX) lid.push({ id: 'outside', name: 'Public HRDEM', sub: bg.value === 'none' ? '' : text(bg), sym: 'grid', col: '#9fb0ba', eye: bg.value !== 'none' });
    out.push(['LiDAR', lid]);
    out.push(['Ground', [{ id: 'ground', name: text(base), sub: 'colour', sym: 'ground', col: '#c3ccd1' }, { id: 'contours', name: 'Contours', sub: cont.value === '0' ? '' : text(cont), sym: 'line', col: '#c3ccd1', eye: cont.value !== '0' }]]);
    out.push(['Public maps', [{ id: 'pipes', name: 'Pipelines', sub: ab.pipes && ab.pipeCount ? String(ab.pipeCount) : '', sym: 'line', col: '#e8c547', eye: ab.pipes }, { id: 'water', name: 'Watercourses', sub: ab.hydro && ab.hydroCount ? String(ab.hydroCount) : '', sym: 'line', col: '#5aa9ee', eye: ab.hydro }]]);
    return out;
  }
  function pairOf() {                                          // 2019 to 2023: the two LiDAR sets that are compared
    const a = EPOCHS.byId(EPOCHS.primaryId), b = EPOCHS.byId(EPOCHS.compareId) || EPOCHS.list.find(e => e.id !== EPOCHS.primaryId);
    if (!a || !b) return '';
    const [n, o] = CHG.sign > 0 ? [a, b] : [b, a];
    if (n.year && o.year && n.year !== o.year) return `${o.year} → ${n.year}`;
    return `${n.label} − ${o.label}`;
  }
  // Photos: year, then site, then the photos. The ones without a location come first, to be placed.
  const MOST = 200;
  function photoRows(mine) {
    const L = PHOTOS.list, Y = new Map(), lost = [];
    for (const p of L) {
      if (!PHOTOS.located(p)) { lost.push(p); continue; }
      let y = Y.get(p.year); if (!y) Y.set(p.year, y = new Map());
      const g = y.get(p.grp); if (g) g.push(p); else y.set(p.grp, [p]);
    }
    const shown = PHOTOS.visible, ph = (list, kid, off, drag) => {
      for (const p of list.slice(0, MOST)) mine.push({ id: 'p:' + p.id, name: p.name, sub: p.hand ? 'placed' : '', sym: 'photo', col: '#cbb98a', kid, off, drag: drag || p.hand });
      if (list.length > MOST) mine.push({ id: 'more', more: `${list.length - MOST} more. Find one by its name.`, kid });
    };
    mine.push({ id: 'photos', name: 'Photos', sub: String(L.length), sym: 'photo', col: '#f6c453', eye: shown, folds: true });
    if (!opened.has('photos')) return;
    if (lost.length) { mine.push({ id: 'h:' + PHOTOS.NOWHERE, name: PHOTOS.NOWHERE, sub: String(lost.length), sym: 'folder', col: '#ffb87a', kid: 1, folds: true }); if (opened.has('h:' + PHOTOS.NOWHERE)) ph(lost, 2, false, true); }
    for (const [y, G] of [...Y].sort((a, b) => b[0].localeCompare(a[0]))) {
      const id = 'y:' + y, off = PHOTOS.yearHidden(y);
      mine.push({ id, name: y, sub: String([...G.values()].reduce((n, g) => n + g.length, 0)), sym: 'folder', col: '#9fb0ba', eye: !off, kid: 1, off: !shown, folds: true });
      if (!opened.has(id)) continue;
      const one = G.size === 1 && !G.values().next().value[0].site;      // no site folders: the photos sit right under the year
      for (const [g, list] of [...G].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (one) { ph(list, 2, off || !shown); continue; }
        const hid = PHOTOS.groupHidden(g);
        mine.push({ id: 'h:' + g, name: list[0].site || 'No site', sub: String(list.length), sym: 'folder', col: '#9fb0ba', eye: !hid, kid: 2, off: off || !shown, folds: true });
        if (opened.has('h:' + g)) ph(list, 3, off || hid || !shown);
      }
    }
  }
  function eyeOf(id) {
    if (id.startsWith('k:')) { const k = setOfRow(id); return k ? !k.hide : undefined; }
    if (isDir(id)) { const L = setsIn(id); return L.length ? L.some(x => !x.hide) : undefined; }
    if (fold(id)) { const [k, f] = parts(id), K = SETS.find(x => x.id === k); return K ? !K.off.has(f) : undefined; }
    return groups().flatMap(g => g[1]).find(r => r.id === id)?.eye;
  }
  function setEye(id, v, knownNow) {
    const now = knownNow !== undefined ? knownNow : eyeOf(id);
    if (now === undefined || now === v) return;
    if (id.startsWith('k:')) hideSets([id.slice(2)], !v);
    else if (isDir(id)) hideSets(setsIn(id).map(k => k.id), !v);
    else if (fold(id)) hideFolder(...parts(id), !v);
    else if (id.startsWith('y:')) PHOTOS.hideYear(id.slice(2), !v);
    else if (id.startsWith('h:')) PHOTOS.hideGroup(id.slice(2), !v);
    else if (id === 'pins') PINS.setVisible(v);
    else if (id === 'outside') { if (!v) lastBg = bg.value; change(bg, v ? lastBg : 'none'); }
    else if (id === 'pipes') { AB_INFRA.setPipes(v); LAYOUT.layers.paint(); }
    else if (id === 'water') { AB_INFRA.setHydro(v); LAYOUT.layers.paint(); }
    else if (id === 'change') {
      if (v && !T && !document.body.classList.contains('lidarMap')) return toast('Load an area first', 1600);
      if (v && SWIPE?.on) SWIPE.setOn(false);
      if (v && !CHG.files?.length && EPOCHS.list.length >= 2) {
        const pId = EPOCHS.primaryId, cId = EPOCHS.compareId || EPOCHS.list.find(e => e.id !== pId)?.id;
        if (pId && cId) EPOCHS.setPair(CHG.sign > 0 ? pId : cId, CHG.sign > 0 ? cId : pId).then(() => change(base, 'chg'));
        return;
      }
      change(base, v ? 'chg' : lastCol);
    }
    else if (id === 'contours') { if (!v) lastCont = cont.value; change(cont, v ? lastCont : '0'); if (v && !T && !LMAP.on) toast('Contours show in 3D or 2D LiDAR view', 1800); }
    else LAYOUT.layers.act(id, 'eye');
  }
  function paint(force, poll = false) {
    if (!open || naming || carry) return;
    if (base.value !== 'chg') lastCol = base.value;             // Change off goes back to the colour you had
    const ab = AB_INFRA.state;
    const syRev = typeof SYNC !== 'undefined' ? SYNC.rev : 0;
    const figRev = typeof FIGURE !== 'undefined' ? FIGURE.rev : 0;
    const fk = `${sel}|${q}|${opened.size}|${SITES_UI.rev}|${SITES.length}|${SETS.length}|${EPOCHS.list.length}|${EPOCHS.primaryId}|${EPOCHS.compareId}|${PHOTOS.list.length}|${PHOTOS.visible}|${PINS.list.length}|${PINS.visible}|${INSTR.stations.length}|${INSTR.visible}|${INSTR.name}|${base.value}|${cont.value}|${bg.value}|${ab.pipes}|${ab.pipeCount}|${ab.hydro}|${ab.hydroCount}|${CHG.files?.length || 0}|${CHG.sign}|${LMAP.on}|${PUB_LIDAR.on}|${PUB_LIDAR.wmsActive}|${document.body.classList.contains('bigmap')}|${!!INDEX}|${syRev}|${figRev}`;
    if (poll && !force && fk === fastSig) return;
    fastSig = fk;
    const G = groups(), s = JSON.stringify([G, sel, q, [...opened], q.trim() ? SITES_UI.rev : 0, q.trim() ? PHOTOS.list.length : 0]);
    if (!G.some(g => g[1].some(r => r.id === sel))) sel = 'ground';
    if (force || s !== sig) {
      sig = s;
      const held = document.activeElement?.closest?.('#lyList button')?.dataset.k, find = q.trim().toLowerCase(), has = t => t.toLowerCase().includes(find);
      const row = r => r.more ? `<p class="lyNone kid${r.kid}">${r.more}</p>` : `<div class="lyRow${r.id === sel ? ' sel' : ''}${r.eye === false || r.off ? ' off' : ''}${r.kid ? ' kid kid' + r.kid : ''}${r.drag && !find ? ' drag' : ''}">` +
        (r.drag && !find ? '<span class="lyGrip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>' : '') +
        (r.folds ? `<button type="button" class="lyFold" data-k="o:${esc(r.id)}" aria-expanded="${opened.has(r.id)}" aria-label="Open ${esc(r.name)}">${svg(opened.has(r.id) ? 'M5 8l5 5 5-5' : 'M8 5l5 5-5 5', 1.9)}</button>` : '') +
        `<button type="button" class="lyName" data-k="n:${esc(r.id)}" aria-pressed="${r.id === sel}"><i style="color:${r.col}">${svg(SYM[r.sym], 1.8)}</i>${nameOf(r.name)}${r.sync ? `<span class="lySync ${r.sync}" title="${esc(r.syncSay || 'Synced')}"></span>` : ''}<span class="sb">${esc(r.sub)}</span></button>` +
        (r.id.startsWith('fig:') ? `<span class="lyFigActs"><button type="button" class="lyEye" data-k="fe:${esc(r.id.slice(4))}" title="Edit / Preview" aria-label="Edit ${esc(r.name)}">${EDIT_IC}</button><button type="button" class="lyEye lyDel" data-k="fd:${esc(r.id.slice(4))}" title="Delete" aria-label="Delete ${esc(r.name)}">${DEL_IC}</button></span>` : '') +
        (r.eye === undefined ? '' : `<button type="button" class="lyEye" data-k="e:${esc(r.id)}" aria-pressed="${!!r.eye}" aria-label="Show ${esc(r.name)}" title="${r.eye ? 'Hide' : 'Show'}">${r.eye ? EYE : SHUT}</button>`) + '</div>';
      let html = '';
      for (const [name, rows, empty] of G) {
        const vis = find ? rows.filter(r => !r.more && has(r.name + ' ' + (r.sub || '') + (r.id.startsWith('k:') ? ' sites' : ''))) : rows, eyes = rows.filter(r => r.eye !== undefined && !r.kid && r.id !== 'outside'), on = eyes.filter(r => r.eye).length;
        if (find && !vis.length) continue;
        const headBtn = name === 'Figures' ? `<span class="lyGrpBtns">${PHOTOS.list.length ? '<button type="button" data-k="f:photos" title="Add loaded photos (4-up)" aria-label="Add photos">+ Photos</button>' : ''}<button type="button" data-k="f:new" title="Capture a new figure" aria-label="New figure">+ New</button></span>` : eyes.length > 1 ? `<button type="button" data-k="g:${name}" title="${on ? 'Hide' : 'Show'} all" aria-label="${on ? 'Hide' : 'Show'} all in ${name}">${on} of ${eyes.length}</button>` : '';
        html += `<div class="lyGrp"><h3>${name}</h3>${headBtn}</div>` + (vis.length ? vis.map(row).join('') : `<p class="lyNone">${empty}</p>`);
      }
      if (find) {
        const hit = SITES.filter(x => has(x.name + ' ' + (x.id || ''))).slice(0, 8);
        if (hit.length) html += '<div class="lyGrp"><h3>Go to a site</h3></div>' + hit.map(x => `<div class="lyRow"><button type="button" class="lyName" data-k="s:${SITES.indexOf(x)}"><i style="color:${siteColor(x) || '#3aa0e0'}">${svg(SYM.point, 1.8)}</i><span class="nm">${esc(x.name)}</span><span class="sb">${esc(groupOf(x))}</span></button></div>`).join('');
        const pic = PHOTOS.list.filter(x => has(x.name)).slice(0, 8);
        if (pic.length) html += '<div class="lyGrp"><h3>Go to a photo</h3></div>' + pic.map(x => `<div class="lyRow"><button type="button" class="lyName" data-k="v:${x.id}"><i style="color:#f6c453">${svg(SYM.photo, 1.8)}</i><span class="nm">${esc(x.name)}</span><span class="sb">${esc(x.grp)}</span></button></div>`).join('');
        if (!html) html = '<p class="lyNone">No layer, site or photo has that name.</p>';
      }
      $('lyList').innerHTML = html;
      if (held) [...$('lyList').querySelectorAll('button')].find(b => b.dataset.k === held)?.focus();
    }
    detail(G);
  }

  // ---- settings of the selected layer ----
  const box = $('lySel'), park = document.createElement('div');           // change and pipeline settings are existing blocks, moved in when needed
  const act = (k, t, cls = '') => `<button type="button" data-a="${k}" class="${cls}">${t}</button>`;
  // The attributes of one site, the filled ones
  function facts(s) {
    const L = [...(s.desc ? [['Notes', s.desc]] : []), ...Object.entries(s.data || {}).filter(e => String(e[1] ?? '').trim())].slice(0, 12);
    return L.length ? `<dl class="lyDl">${L.map(([k, v]) => `<dt title="${esc(k)}">${esc(k)}</dt><dd>${esc(String(v).slice(0, 160))}</dd>`).join('')}</dl>` : '';
  }
  function detail(G) {
    const r = G.flatMap(g => g[1]).find(x => x.id === sel); if (!r) return;
    const set = setOfRow(sel), pho = photoOf(sel), fig = figOf(sel), fade = set ? 1 - set.fade : sel === 'change' ? 1 - (CHG.opacity ?? .9) : 1 - (fades[sel] ?? 1), onMap = document.body.classList.contains('bigmap'),
      canFade = !!set || sel === 'change' || sel === 'contours' || (!onMap && ['pipes', 'water'].includes(sel));
    const one = siteOf(sel), s = JSON.stringify([sel, r, base.value, cont.value, bg.value, onMap, LMAP.on, PUB_LIDAR.on, PUB_LIDAR.wmsActive, set?.by, set?.labels, set?.lineWidth, set?.fillOpacity, one && SITES_UI.rev, !!LAYOUT.layers.change.textContent.trim(), fig && FIGURE.rev]);
    if (s === selSig || box.contains(document.activeElement) && document.activeElement.matches('input,select') && selSigId === sel) return;
    selSig = s; selSigId = sel; const by = set ? ATTR.choices(set) : [], lbls = set ? ATTR.labelChoices(set) : [];
    const hasShapes = !!set && SITES.some(x => x.set === set.id && x.kind !== 'point');
    const hasPolys = !!set && SITES.some(x => x.set === set.id && x.kind === 'poly');
    const lwVal = set?.lineWidth ?? 2, foVal = Math.round((set?.fillOpacity ?? 0.18) * 100);
    park.append(LAYOUT.layers.change, LAYOUT.layers.infra);
    const isL = !!r.src, can = able(r), acts = [];
    if (can.show) acts.push(act('show', fig ? 'Preview & Edit' : 'Open'));
    if (can.zoom) acts.push(act('zoom', 'Go to')); if (can.here) acts.push(act('here', 'Place in view')); if (can.table) acts.push(act('table', 'Table')); else if (can.list) acts.push(act('list', 'Open list')); if (can.use) acts.push(act('use', 'Use as main'));
    if (isDir(sel)) acts.push(act('ungroup', 'Ungroup'));
    if (can.formats) acts.push(act('export', 'Export')); if (can.rm && !set) acts.push(act('rm', 'Remove'));
    const in2dLidar = onMap && LMAP.on;
    const pick = (from, id, label, filter) => `<label class="lyF"><span>${label}</span><select id="${id}">${[...from.options].filter(o => !filter || filter(o)).map(o => `<option value="${o.value}"${o.value === from.value ? ' selected' : ''}>${esc(o.textContent)}</option>`).join('')}</select></label>`;
    const col2dOk = o => ['hill', 'slope', 'elev', 'chg'].includes(o.value);
    const groundNote = sel === 'ground' && onMap ? (
      LMAP.on && PUB_LIDAR.on && !PUB_LIDAR.wmsActive
        ? '<p class="lyNote">Public areas are shaded live from Mapterhorn elevation tiles. Default NW Hillshade uses NRCan 1–2 m HRDEM WMS.</p>'
        : LMAP.on && INDEX
          ? '<p class="lyNote">Local LiDAR renders at full detail on top; Public HRDEM fills areas without local LiDAR.</p>'
          : ''
    ) : '';
    const contNote = sel === 'contours' && onMap && !LMAP.on && cont.value !== '0'
      ? '<p class="lyNote">Switch the map to <b>LiDAR</b> (or open 3D) to view contour lines.</p>'
      : '';
    const instrNote = sel === 'instr' && INSTR.stations.length ? (() => {
      const counts = new Map();
      for (const o of INSTR.stations) for (const it of o.items) counts.set(it.t, (counts.get(it.t) || 0) + 1);
      const total = INSTR.stations.reduce((a, o) => a + o.items.length, 0);
      return `<p class="lyNote">${total} instruments at ${INSTR.stations.length} stations · ${[...counts.entries()].map(([k, n]) => `${esc(k)} ${n}`).join(' · ')}</p>`;
    })() : '';
    box.innerHTML = `<div class="lyHd"><b title="${esc(r.name)}">${esc(sel === 'ground' ? 'Ground colour' : r.name)}</b><span>${r.eye === undefined ? '' : r.eye ? 'Showing' : 'Hidden'}</span></div>` +
      (sel === 'ground' ? pick(base, 'lyCol', 'Colour by', in2dLidar ? col2dOk : null) + groundNote : '') + (sel === 'outside' ? '<p class="lyNote">Fills areas without local LiDAR on the 2D map (NRCan 1–2 m HRDEM + Mapterhorn).</p>' : '') + (sel === 'contours' ? pick(cont, 'lyCont', 'Every') + contNote : '') +
      instrNote +
      (canFade ? `<label class="lyF"><span>Opacity</span><input type="range" id="lyFade" min="10" max="100" step="5" value="${Math.round((1 - fade) * 100)}"><output>${Math.round((1 - fade) * 100)}%</output></label>` : '') +
      (hasShapes ? `<label class="lyF"><span>Line</span><input type="range" id="lyLine" min="0" max="6" step="0.5" value="${lwVal}"><output>${lwVal ? lwVal + ' px' : 'Off'}</output></label>` : '') +
      (hasPolys ? `<label class="lyF"><span>Fill</span><input type="range" id="lyFill" min="0" max="80" step="5" value="${foVal}"><output>${foVal ? foVal + '%' : 'Off'}</output></label>` : '') +
      (set ? `<div class="lyF"><span>Colour</span><div class="lyCols" role="group" aria-label="Colour">${SET_COLORS.map((c, i) => `<button type="button" data-c="${c}" class="${c === set.color ? 'on' : ''}" style="--c:${c || 'conic-gradient(#3aa0e0 33%,#e8603c 0 66%,#4fd1c5 0)'}" title="${COLOR_NAMES[i]}" aria-label="${COLOR_NAMES[i]}"></button>`).join('')}</div></div>` : '') +
      (one ? facts(one) : '') +
      (pho ? `<div class="lyPh"><img alt=""><p>${esc([pho.date && pho.date.slice(0, 16).replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3'), PHOTOS.located(pho) ? (pho.hand ? 'Placed by hand' : '') : 'No location. Drag it onto the ground or the map.'].filter(Boolean).join(' · '))}</p></div>` : '') +
      (fig ? `<div class="lyPh"><img alt=""><p>${esc(fig.sub)}</p></div>` : '') +
      (acts.length ? `<div class="lyActs">${acts.join('')}</div>` : '');
    if (sel === 'change' || sel === 'pipes' || sel === 'water') LAYOUT.layers.paint();
    if (sel === 'change' && LAYOUT.layers.change.textContent.trim()) box.appendChild(LAYOUT.layers.change);
    if (sel === 'pipes' || sel === 'water') { LAYOUT.layers.infra.dataset.for = sel; box.appendChild(LAYOUT.layers.infra); }
    if (pho) { const im = box.querySelector('.lyPh img'); PHOTOS.thumb(pho).then(u => { im.src = u; }, () => im.remove()); }
    if (fig) { const im = box.querySelector('.lyPh img'), fid = fig.id; FIGURE.thumb(fid).then(u => { if (!u || !im.isConnected) { if (u) URL.revokeObjectURL(u); im.remove(); return; } im.onload = () => URL.revokeObjectURL(u); im.onerror = () => { URL.revokeObjectURL(u); im.remove(); }; im.src = u; }, () => im.remove()); }
    const f = $('lyFade'); if (f) f.style.setProperty('--fill', (f.value - 10) / 90 * 100 + '%');
    const fl = $('lyLine'); if (fl) fl.style.setProperty('--fill', (fl.value / 6) * 100 + '%');
    const ff = $('lyFill'); if (ff) ff.style.setProperty('--fill', (ff.value / 80) * 100 + '%');
  }
  box.addEventListener('change', e => {
    if (e.target.id === 'lyBy') { const k = setOfRow(sel), v = e.target.value; e.target.blur(); return regroup(k, v); }
    if (e.target.id === 'lyLbl') { const k = setOfRow(sel), v = e.target.value; e.target.blur(); return labelSet(k, v); }
    if (e.target.id === 'lyCol') { if (e.target.value === 'chg' && SWIPE?.on) SWIPE.setOn(false); change(base, e.target.value); }
    else if (e.target.id === 'lyBg') change(bg, e.target.value);
    else if (e.target.id === 'lyCont') change(cont, e.target.value);
    else if ((e.target.id === 'lyFade' || e.target.id === 'lyLine' || e.target.id === 'lyFill') && setOfRow(sel)) { SITES_UI.saveMeta(); }
    else if (e.target.id === 'lyFade' && sel === 'change') { CHG.opacity = e.target.value / 100; if (base.value === 'chg') change(base, 'chg'); }
    else return;
    e.target.blur(); selSig = ''; paint();
  });
  box.addEventListener('input', e => {
    if (e.target.id === 'lyLine') {
      const v = +e.target.value, set = setOfRow(sel);
      e.target.nextElementSibling.textContent = v ? v + ' px' : 'Off';
      e.target.style.setProperty('--fill', (v / 6) * 100 + '%');
      if (set) { set.lineWidth = v; styleSet3D(set.id); }
      return;
    }
    if (e.target.id === 'lyFill') {
      const v = +e.target.value, set = setOfRow(sel);
      e.target.nextElementSibling.textContent = v ? v + '%' : 'Off';
      e.target.style.setProperty('--fill', (v / 80) * 100 + '%');
      if (set) { set.fillOpacity = v / 100; styleSet3D(set.id); }
      return;
    }
    if (e.target.id !== 'lyFade') return;
    e.target.nextElementSibling.textContent = e.target.value + '%';
    e.target.style.setProperty('--fill', (e.target.value - 10) / 90 * 100 + '%');
    const set = setOfRow(sel);
    if (set) { set.fade = e.target.value / 100; fadeSet(set.id); }
    else if (sel !== 'change') {
      fades[sel] = e.target.value / 100;
      if (sel === 'contours' && LMAP.setContourAlpha) LMAP.setContourAlpha(fades[sel]);
      apply(sel, true);
    }
  });
  box.addEventListener('click', e => {
    const c = e.target.closest('[data-c]'); if (c) { c.blur(); return paintSet(setOfRow(sel), c.dataset.c); }
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    if (a === 'export') return popup(formats(sel), e.target.getBoundingClientRect(), true);
    run(sel, a);
  });
  $('lyList').addEventListener('click', e => {
    const b = e.target.closest('button'), k = b?.dataset.k; if (!k) return;
    if (e.detail) b.blur();                                   // a mouse click gives the keys back to walking and driving
    const id = k.slice(2);
    if (k.startsWith('o:')) opened[opened.has(id) ? 'delete' : 'add'](id);
    else if (k === 'f:new') { FIGURE.open(); return; }
    else if (k === 'f:photos') { FIGURE.addPhotos(); return; }
    else if (k.startsWith('fe:')) { FIGURE.preview(k.slice(3)); return; }
    else if (k.startsWith('fd:')) { remove('fig:' + k.slice(3)); return; }
    else if (k.startsWith('v:')) { const p = PHOTOS.list.find(x => x.id === +id); if (p) PHOTOS.go(p); }
    else if (k.startsWith('n:')) {                             // the second click of a double-click opens a photo/figure, or goes to a site
      if (sel === id && e.timeStamp - clicked < 450) { if (photoOf(id) || figOf(id)) run(id, 'show'); else if (siteOf(id)) run(id, 'zoom'); }
      sel = id; clicked = e.timeStamp;
      if (siteOf(id) && ATTR.open) ATTR.find(siteOf(id), false);
      else if (isSites(id)) ATTR.follow(...(fold(id) ? parts(id) : [id.slice(2), null]));      // an open table shows the layer you pick. The keys stay with the panel: Delete removes the layer
    }
    else if (k.startsWith('e:')) { const was = b.getAttribute('aria-pressed') === 'true'; setEye(id, !was, was); }
    else if (k.startsWith('s:')) { const x = SITES[+id]; if (siteHidden(x)) { setEye('k:' + x.set, true); hideFolder(x.set, groupOf(x), false); } goSite(x); }
    else if (k.startsWith('g:')) { const ks = (rows, v) => hideSets(rows.flatMap(r => r.id.startsWith('k:') ? [r.id.slice(2)] : isDir(r.id) ? setsIn(r.id).map(k => k.id) : []), v); const rows = groups().find(g => g[0] === id)[1].filter(r => r.eye !== undefined && !r.kid && r.id !== 'outside'), any = rows.some(r => r.eye); ks(rows, any); for (const r of rows) if (!r.id.startsWith('k:') && !isDir(r.id)) setEye(r.id, !any); }
    paint();
  });
  $('lyQ').oninput = e => { q = e.target.value; paint(); };

  // ---- what can be done with a layer. The buttons under the list, the right-click menu and the keys all use these. ----
  const rowOf = id => groups().flatMap(g => g[1]).find(r => r.id === id), main = r => r.src && r.src.badge !== 'Compare' && r.src.badge !== 'Standby' && r.id !== 'cmp';
  // Row names: k:layer of sites, d:folder of layers, f:layer/group, x:one site, y:year and h:folder of photos, p:one photo, ep_ and pri and cmp: LiDAR
  const COLOR_NAMES = ['By type', 'Orange', 'Purple', 'Green', 'Yellow', 'Red', 'Cyan', 'Pink'];
  function setOfRow(id) { return id.startsWith('k:') ? SETS.find(k => k.id === id.slice(2)) : null; }
  function photoOf(id) { return id.startsWith('p:') ? PHOTOS.list.find(p => p.id === +id.slice(2)) : null; }
  function figOf(id) { return id.startsWith('fig:') && typeof FIGURE !== 'undefined' ? FIGURE.items.find(f => f.id === id.slice(4)) || null : null; }
  function siteOf(id) { if (!id.startsWith('x:')) return null; siteCache(); const s = byUid.get(+id.slice(2)); return s && gsAll.has(s) ? s : null; }
  const isDir = id => id.startsWith('d:'), setsIn = id => SETS.filter(k => k.dir === id.slice(2));
  function fold(id) { return id.startsWith('f:'); }
  function parts(id) { const i = id.indexOf('/'); return [id.slice(2, i), id.slice(i + 1)]; }
  const isSites = id => id.startsWith('k:') || fold(id), isPhotos = id => id === 'photos' || /^[yhp]:/.test(id);
  const sitesOf = id => {
    const one = siteOf(id); if (one) return [one];
    siteCache();
    if (isDir(id)) { const out = []; for (const k of setsIn(id)) { const l = gsMap.get(k.id); if (l) for (let i = 0; i < l.length; i++) out.push(l[i]); } return out; }
    if (!fold(id)) return gsMap.get(id.slice(2)) || [];
    const [k, f] = parts(id), l = gsMap.get(k) || []; return l.filter(s => groupOf(s) === f);
  };
  const photosOf = id => PHOTOS.list.filter(p => id === 'photos' || id === 'y:' + p.year && PHOTOS.located(p) || id === 'h:' + p.grp || id === 'p:' + p.id);
  function able(r) {
    const id = r.id, s = r.src, ph = photoOf(id), fg = figOf(id), fi = fg ? FIGURE.items.indexOf(fg) : -1, at = isPhotos(id) && photosOf(id).some(PHOTOS.located), k = SETS.indexOf(setOfRow(id)), one = !!siteOf(id), dir = isDir(id);
    return { zoom: s ? !!s.zoom : id === 'instr' || isSites(id) || one || dir || at, list: id === 'instr' || id === 'photos' || id === 'pins' || k >= 0, table: !PHONE && (isSites(id) || one), use: !!s?.use, name: isSites(id) || one || dir || id.startsWith('ep_') || !!fg,
      show: !!ph || !!fg, here: !!ph && !PHOTOS.located(ph), off: !!ph?.hand, up: k > 0 || fi > 0, down: k >= 0 && k < SETS.length - 1 || fi >= 0 && fi < FIGURE.items.length - 1, color: k >= 0,
      formats: isSites(id) || id === 'pins' || !!s && main(r), rm: s ? !!s.rm : id === 'instr' || id === 'pins' || isSites(id) || one || dir || isPhotos(id) || !!fg };
  }
  function run(id, a) {
    const ph = photoOf(id), fg = figOf(id);
    if (a === 'zoom' && PHONE) toggle(false);
    if (a === 'zoom' && siteOf(id) && !document.body.classList.contains('bigmap')) goSite(siteOf(id));
    else if (a === 'zoom' && (isSites(id) || isDir(id) || siteOf(id))) {
      const L = sitesOf(id); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < L.length; i++) { const b = L[i].box; if (!b) continue; if (b[0] < x0) x0 = b[0]; if (b[1] < y0) y0 = b[1]; if (b[2] > x1) x1 = b[2]; if (b[3] > y1) y1 = b[3]; }
      if (x0 <= x1) LAYOUT.layers.fit([ll(x0, y0), ll(x1, y1)]);
    }
    else if (a === 'zoom' && isPhotos(id)) LAYOUT.layers.fit(photosOf(id).filter(PHOTOS.located).map(p => [p.lat, p.lon]));
    else if (a === 'table') openTable(id);
    else if (a === 'show') { if (fg) FIGURE.preview(fg.id); else PHOTOS.open(PHOTOS.list.indexOf(ph)); }
    else if (a === 'figPreview') FIGURE.preview(fg?.id || '');
    else if (a === 'figPdf') FIGURE.saveAll();
    else if (a === 'figPptx') FIGURE.toSlides();
    else if (a === 'here') placeHere(ph);
    else if (a === 'off') { PHOTOS.moveTo(ph, null); reveal(ph); }
    else if (a === 'list') { LAYOUT.show(id === 'photos' ? 'photos' : 'sites'); const t = { pins: 'pinsSec', instr: 'instrSec' }[id] || (id !== 'photos' && 'sitesSec'); if (t) document.querySelector(`.stabs [data-t="${t}"]`)?.click(); }
    else if (a === 'rm') remove(id);
    else if (a === 'name') rename(id);
    else if (a === 'ungroup' && isDir(id)) { for (const k of setsIn(id)) k.dir = ''; sel = 'ground'; tidy(); }
    else LAYOUT.layers.act(id, a);
    setTimeout(() => paint(), 0);
  }
  function openTable(id) { if (siteOf(id)) return ATTR.find(siteOf(id)); ATTR.show(...(fold(id) ? parts(id) : [id.slice(2), null])); }
  function paintSet(k, c) { k.color = c; recolorSet(k.id); SITES_UI.metaChanged(false); selSig = ''; paint(); }
  // Layers in the same folder stay next to each other, so that the list and the order on the map agree
  function tidy(reorder = true) { const done = new Set(), L = SETS.flatMap(k => !k.dir ? [k] : done.has(k.dir) ? [] : (done.add(k.dir), SETS.filter(x => x.dir === k.dir))); SETS.splice(0, SETS.length, ...L); if (reorder) sitesChangedOnMap(); SITES_UI.metaChanged(false); selSig = ''; paint(); }
  function moveSets(list, dir, next) {                         // into a folder ('' for none), before the layer next, or last
    for (const k of list) { SETS.splice(SETS.indexOf(k), 1); if (dir !== null) k.dir = dir; }
    let at = next ? SETS.indexOf(next) : -1; if (at < 0) { at = dir ? SETS.findLastIndex(k => k.dir === dir) + 1 : SETS.length; if (dir && !at) at = SETS.length; }
    SETS.splice(at, 0, ...list); if (dir) opened.add('d:' + dir); tidy();
  }
  function moveSet(id, to) { const k = SETS.find(x => x.id === id), other = SETS[to]; if (other && other.dir !== k.dir) k.dir = other.dir || ''; SETS.splice(SETS.indexOf(k), 1); SETS.splice(to, 0, k); tidy(); }
  function newGroup(k) { let n = 'New group', i = 2; while (SETS.some(x => x.dir === n)) n = `New group ${i++}`; k.dir = n; opened.add('d:' + n); tidy(); sel = 'd:' + n; paint(); rename(sel); }
  function regroup(k, by) { groupBy(k, by); SITES_UI.metaChanged(false); if (by) opened.add('k:' + k.id); selSig = ''; paint(); }
  function labelSet(k, mode) {
    if (!k) return;
    k.labels = mode || '';
    k.labelsOff = !k.labels;
    if (k.labels) setSiteLabelsOn(true);
    else refreshSiteLabelsOnMap(k.id);
    SITES_UI.metaChanged(false);
    selSig = ''; paint();
  }
  function placeHere(p) {                                      // the middle of what you are looking at
    const put = (lat, lon) => { PHOTOS.moveTo(p, lat, lon).then(() => paint()); reveal(p); };
    if (document.body.classList.contains('bigmap')) { const c = map.getCenter(); return put(c.lat, c.lng); }
    const h = T && (pick(null, null) || orbit.target); if (!h) return toast('Load an area or open the map first', 1800);
    put(...ll(h.x + T.cx, T.cy - h.z));
  }
  const VEC = [['xlsx', 'Excel'], ['csv', 'CSV'], ['kmz', 'KMZ, Google Earth'], ['kml', 'KML'], ['shp', 'Shapefile'], ['geojson', 'GeoJSON'], ['dxf', 'DXF, CAD']];
  const RAS = [['tif', 'GeoTIFF elevation'], ['asc', 'ASCII grid'], ['xyz', 'XYZ points'], ['shade', 'Hillshade GeoTIFF'], ['kmz', 'Hillshade KMZ']];
  function formats(id) {
    if (id === 'pins') return [{ t: 'KMZ, Google Earth', go: () => $('pinKmz').click() }, { t: 'Report CSV', go: () => $('pinCsv').click() }];
    const vec = isSites(id), out = (vec ? VEC : RAS).map(([fmt, t]) => ({ t, off: !vec && !T, go: () => save(id, fmt) }));
    if (fold(id)) return out;
    if (id.startsWith('ep_')) out.unshift({ t: 'SlopeWalk package', go: () => PACK.ask(+id.slice(3)) }, { hr: 1 });
    if (!vec) out.unshift({ note: T ? 'The loaded area' : 'Load an area first' });
    return [...out, { hr: 1 }, { t: vec ? 'More options' : 'More options and other files', go: () => vec ? CONVERT.open('sites', scope(id)) : CONVERT.open(T ? 'area' : 'file') }];
  }
  const scope = id => ({ list: sitesOf(id), name: fold(id) ? parts(id)[1] || 'Blank' : setOfRow(id).name });
  async function save(id, fmt, some) {                         // some: { list, name }, a part of the sites
    const vec = !!some || isSites(id);
    busy('Exporting…'); await tick();
    try {
      const made = await CONVERT.run({ what: vec ? 'sites' : 'area', fmt, epsg: vec ? +WORK_EPSG : +T.epsg || +WORK_EPSG, cell: 0, ...(vec && (some || scope(id))) });
      toast(made.length > 2 ? `Saved ${made.length} files` : 'Saved ' + made.join(', '), 2600);
    } catch (e) { console.error(e); toast('Could not export: ' + e.message, 6000); }
    finally { busy(null); }
  }

  // Removing never asks: Undo stays for a while instead, and holds the last thing removed.
  let undo = null, undoT = 0;
  const undoEl = $('lyUndo');
  function offer(what, back) {
    undo = back; clearTimeout(undoT); undoEl.classList.toggle('hidden', !back);
    if (back) { undoEl.firstChild.textContent = 'Removed ' + what; undoT = setTimeout(() => offer(), 20000); }
  }
  async function takeBack() { const u = undo; offer(); if (u) { await u(); toast('Put back', 1200); paint(); } }
  undoEl.lastChild.onclick = e => { e.currentTarget.blur(); takeBack(); };
  function dropSites(gone, what, id) { offer(what, takeOut(gone, id)); }
  function takeOut(gone, id = '') {                            // removes sites and returns the way back
    const was = SITES, sets = [...SETS], out = new Set(gone), [k, f] = fold(id) ? parts(id) : [], off = k && SETS.find(x => x.id === k)?.off, hid = off?.delete(f);
    SITES_UI.replaceAll(was.filter(s => !out.has(s)));
    return () => {                                            // back in their old places, next to anything added or removed since
      const now = new Set(SITES), old = new Set(was), need = new Set(gone.map(s => s.set));
      sets.forEach((x, i) => { if (need.has(x.id)) putSet(x, i); });
      if (hid) off.add(f);
      SITES_UI.replaceAll([...was.filter(s => out.has(s) || now.has(s)), ...SITES.filter(s => !old.has(s))]);
    };
  }
  async function remove(id) {
    const r = rowOf(id); if (!r || !able(r).rm) return;
    if (isSites(id) || isDir(id) || siteOf(id)) { if (SITES_UI?.editing) SITES_UI.closeEditor(); dropSites(sitesOf(id), r.name, id); }
    else if (figOf(id)) { const back = await FIGURE.remove(id.slice(4)); offer(r.name, back); }
    else if (isPhotos(id)) { const g = photosOf(id); offer(id === 'photos' ? 'the photos' : r.name, PHOTOS.remove(g)); }
    else if (id === 'pins') offer('the pins', PINS.removeAll());
    else if (id === 'instr') { const t = INSTR.source, n = INSTR.name, v = INSTR.visible; LAYOUT.layers.act(id, 'rm'); offer(r.name, () => { INSTR.build(t, n, true); if (!v) INSTR.setVisible(false); }); }
else if (id.startsWith('ep_')) {
      const n = +id.slice(3), ep = EPOCHS.byId(n), at = EPOCHS.list.indexOf(ep), was = { primary: EPOCHS.primaryId, compare: EPOCHS.compareId, sign: CHG.sign, chg: base.value === 'chg' };
      await EPOCHS.remove(n); SWIPE?.sync?.(); offer(r.name, async () => { await EPOCHS.restore(ep, at, was); SWIPE?.sync?.(); });
    } else LAYOUT.layers.act(id, 'rm');
    paint();
  }
  function rename(id) {
    const r = rowOf(id); if (!r || !able(r).name) return;
    if (!document.contains(el.querySelector(`[data-k="n:${CSS.escape(id)}"]`))) return;
    const nm = el.querySelector(`[data-k="n:${CSS.escape(id)}"]`), inp = document.createElement('input'), fg = figOf(id);
    naming = id; inp.type = 'text'; inp.id = 'lyNew'; inp.value = fg ? fg.title : fold(id) ? parts(id)[1] : r.name; if (fg) inp.placeholder = fg.sub; inp.setAttribute('aria-label', 'New name'); inp.autocomplete = 'off';
    nm.replaceWith(inp); inp.focus(); inp.select();
    const end = keep => {
      if (!naming) return; naming = ''; const v = inp.value.trim();
      if (keep && fg) {
        if (v !== fg.title) FIGURE.rename(fg.id, v).then(() => { selSig = ''; paint(true); });
      } else if (keep && v && v !== r.name) {
        if (id.startsWith('ep_')) { EPOCHS.rename(+id.slice(3), v); SWIPE?.sync?.(); }
        else if (siteOf(id)) { const s = siteOf(id); s.name = v; SITES_UI.renamed(s.set); }
        else if (isDir(id)) { for (const k of setsIn(id)) k.dir = v.slice(0, 80); opened.delete(id); opened.add('d:' + v.slice(0, 80)); sel = 'd:' + v.slice(0, 80); tidy(false); }
        else if (!fold(id)) { const k = setOfRow(id); k.name = freeName(v, k); SITES_UI.metaChanged(false); }
        else {
          const [k, f] = parts(id), K = SETS.find(x => x.id === k), off = K?.off, col = K?.by.slice(2);
          if (v === f) ;
          else if (SITES.some(s => s.set === k && groupOf(s) === v)) toast(`There is already a group called “${v}”`, 2400);
          else { const mine = sitesOf(id); if (off.delete(f)) off.add(v); if (Array.isArray(K.groupOrder)) { const oi = K.groupOrder.indexOf(f); if (oi >= 0) K.groupOrder[oi] = v; } for (const s of mine) if (K.by === 'folder') s.folder = v; else (s.data ||= {})[col] = v; SITES_UI.renamed(k); SITES_UI.saveSites([k]); if (opened.delete(id)) opened.add(`f:${k}/${v}`); sel = `f:${k}/${v}`; }
        }
      }
      LAYOUT.layers.paint(true); selSig = ''; paint(document.contains(inp));
    };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); };
    inp.onkeyup = e => e.stopPropagation(); inp.onblur = () => end(true);
  }

  // ---- dragging: a layer, a group, a sub-group inside a layer, LiDAR up or down, or a photo onto the ground or the map ----
  let carry = null;
  $('lyList').addEventListener('pointerdown', e => {
    if (q.trim()) return;
    const row = e.target.closest('.lyRow.drag'), id = row?.querySelector('[data-k^="n:"]')?.dataset.k.slice(2);
    if (!id || e.button || e.target.closest('.lyEye,.lyFold')) return;
    if (e.pointerType === 'touch' && !e.target.closest('.lyGrip')) return;
    if (e.pointerType === 'touch') e.preventDefault();
    const from = [e.clientX, e.clientY], ph = photoOf(id), fg = !!figOf(id), ep = id.startsWith('ep_'), dir = isDir(id), sub = fold(id), ghost = document.createElement('div'), mark = document.createElement('div');
    let to = null;                                             // what the drop would do
    ghost.className = 'lyGhost'; ghost.textContent = row.querySelector('.nm').textContent; mark.className = 'lyMark';
    const key = r => r.querySelector('[data-k^="n:"]').dataset.k.slice(2), rows = ok => [...$('lyList').querySelectorAll('.lyRow')].filter(r => r.querySelector('[data-k^="n:"]') && ok(key(r)));
    const last = r => { while (r.nextElementSibling?.matches('.kid,.lyNone[class*="kid"]') && depth(r.nextElementSibling) > depth(first)) r = r.nextElementSibling; return r; }; let first = null;
    const depth = r => +(/kid(\d)/.exec(r.className)?.[1] || 0), into = r => { $('lyList').querySelector('.into')?.classList.remove('into'); r?.classList.add('into'); };
    const subSetId = sub ? parts(id)[0] : '';
    const aim = y => {                                         // the nearest gap between rows, or a group under the pointer
      const R = rows(fg ? k => k.startsWith('fig:') : ep ? k => k.startsWith('ep_') : sub ? k => fold(k) && parts(k)[0] === subSetId : k => k.startsWith('k:') || isDir(k)); if (!R.length) return null;
      const box = r => { first = r; const a = r.getBoundingClientRect(), b = last(r).getBoundingClientRect(); return { top: a.top, bot: a.bottom, end: isDir(key(r)) && !dir ? a.bottom : b.bottom }; };
      for (const r of R) {
        const b = box(r), k = key(r); if (dir && !isDir(k) && setOfRow(k).dir) continue;      // a group does not go into a group
        if (!sub && !fg && isDir(k) && !dir && y > b.top + 9 && y <= b.bot) return { into: r, dir: k.slice(2) };
        if (y < (b.top + b.end) / 2) return { before: r, k }; if (y <= b.end) { first = r; return { after: last(r), k }; }
      }
      first = R.at(-1); return { after: last(first), k: key(first), end: true };
    };
    const move = e => {
      if (!carry) { if (Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 6) return; carry = id; document.body.append(ghost); document.body.classList.add('lyCarry'); }
      ghost.style.transform = `translate(${e.clientX + 12}px,${e.clientY + 8}px)`; if (ph) return;
      const L = $('lyList').getBoundingClientRect(); if (e.clientY < L.top + 26) $('lyList').scrollTop -= 12; else if (e.clientY > L.bottom - 26) $('lyList').scrollTop += 12;
      to = document.elementFromPoint(e.clientX, e.clientY)?.closest('#lyList') ? aim(e.clientY) : null; into(to?.into);
      if (to?.before) to.before.before(mark); else if (to?.after) to.after.after(mark); else mark.remove();
      mark.classList.toggle('in', !!to && !to.into && !dir && !ep && !fg && !sub && !isDir(to.k) && !!setOfRow(to.k)?.dir && !to.end);
    };
    const stop = () => { removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', stop, true); removeEventListener('keydown', esc_, true); ghost.remove(); mark.remove(); into(null); document.body.classList.remove('lyCarry'); carry = null; };
    const esc_ = e => { if (e.key === 'Escape' && carry) { e.stopImmediatePropagation(); e.preventDefault(); stop(); } };
    const land = () => {
      if (!to) return;
      if (fg) { const L = FIGURE.items, a = L.findIndex(x => 'fig:' + x.id === id), b = L.findIndex(x => 'fig:' + x.id === to.k); if (a < 0 || b < 0 || a === b) return; const dst = b + (to.before ? 0 : 1); FIGURE.reorder(id.slice(4), dst > a ? dst - 1 : dst).then(() => paint(true)); return; }
      if (ep) { const E = EPOCHS.list, a = E.find(x => 'ep_' + x.id === id), b = E.find(x => 'ep_' + x.id === to.k); if (a === b) return; E.splice(E.indexOf(a), 1); E.splice(E.indexOf(b) + (to.before ? 0 : 1), 0, a); LAYOUT.layers.paint(true); return; }
      if (sub) {
        const [sid, srcName] = parts(id), dstName = parts(to.k)[1];
        if (srcName === dstName) return;
        const K = SETS.find(x => x.id === sid); if (!K) return;
        const curNames = rows(k => fold(k) && parts(k)[0] === sid).map(r => parts(key(r))[1]);
        const fromIdx = curNames.indexOf(srcName);
        if (fromIdx < 0) return;
        curNames.splice(fromIdx, 1);
        const dstIdx = curNames.indexOf(dstName);
        if (dstIdx < 0) return;
        curNames.splice(dstIdx + (to.before ? 0 : 1), 0, srcName);
        K.groupOrder = curNames;
        SITES_UI.metaChanged(false);
        return;
      }
      const mine = dir ? setsIn(id) : [setOfRow(id)]; if (to.into) { if (mine[0].dir !== to.dir) moveSets(mine, to.dir); return; }
      const other = isDir(to.k) ? setsIn(to.k) : [setOfRow(to.k)], at = dir ? null : to.end || isDir(to.k) ? '' : other[0].dir || ''; if (mine.includes(other[0])) { if (at === '' && mine[0].dir) moveSets(mine, ''); return; }
      const rest = SETS.filter(k => !mine.includes(k)), i = to.before ? rest.indexOf(other[0]) : rest.indexOf(other.at(-1)) + 1; moveSets(mine, at, rest[i]); if (!rest[i]) return;
    };
    const up = e => {
      const did = carry; stop(); if (!did) return;
      const eat = x => { x.stopPropagation(); x.preventDefault(); }; addEventListener('click', eat, true); setTimeout(() => removeEventListener('click', eat, true), 0);      // the end of a drag is not a click
      if (!ph) { land(); return paint(); }
      const t = document.elementFromPoint(e.clientX, e.clientY); let where = null;
      if (t?.closest('#map')) { const p = map.mouseEventToLatLng(e); where = [p.lat, p.lng]; }
      else if (t === renderer.domElement || t?.closest('#view')) { const h = pick(e.clientX, e.clientY); if (h) where = ll(h.x + T.cx, T.cy - h.z); else toast('Drop it on the ground', 1600); }
      if (where) { sel = 'p:' + ph.id; PHOTOS.moveTo(ph, ...where).then(() => paint()); reveal(ph); toast(`Placed ${ph.name}`, 1600); }
      paint();
    };
    addEventListener('pointermove', move, true); addEventListener('pointerup', up, true); addEventListener('pointercancel', stop, true); addEventListener('keydown', esc_, true);
  });
  function reveal(p) { for (const k of ['photos', 'y:' + p.year, 'h:' + p.grp]) opened.add(k); }

  // ---- right-click menu ----
  const ctx = [];                                              // the open menus: the first, then its submenu
  const shut = (from = 0) => { for (const m of ctx.splice(from)) m.remove(); };
  function popup(items, at, up = false, level = 0) {
    shut(level);
    const m = document.createElement('div'); m.className = 'lyCtx'; m.setAttribute('role', 'menu');
    items.forEach((it, i) => {
      if (it.hr) return m.appendChild(document.createElement('hr'));
      if (it.note) { const p = document.createElement('p'); p.textContent = it.note; return m.appendChild(p); }
      const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', it.on === undefined ? 'menuitem' : 'menuitemradio'); if (it.on !== undefined) b.setAttribute('aria-checked', it.on);
      b.disabled = !!it.off; b.className = (it.red ? 'red' : '') + (it.on ? ' on' : ''); b.innerHTML = `${it.dot !== undefined ? `<i style="background:${it.dot || 'conic-gradient(#3aa0e0 33%,#e8603c 0 66%,#4fd1c5 0)'}"></i>` : ''}<span>${esc(it.t)}</span><kbd>${it.sub ? svg('M8 5l5 5-5 5', 1.9) : it.on ? svg('M4 10.5l4 4 8-9', 1.9) : it.key || ''}</kbd>`;
      if (it.sub) b.setAttribute('aria-haspopup', 'true');
      const enter = () => { if (it.sub) { popup(it.sub(), b.getBoundingClientRect(), false, level + 1); b.classList.add('open'); } else shut(level + 1); };
      b.onpointerenter = e => { if (e.pointerType === 'mouse') { m.querySelector('.open')?.classList.remove('open'); enter(); } };
      b.onclick = () => { if (it.sub) { enter(); ctx[level + 1]?.querySelector('button:not(:disabled)')?.focus(); } else { shut(); it.go(); setTimeout(() => paint(), 0); } };
      m.appendChild(b);
    });
    document.body.appendChild(m); ctx[level] = m;
    const w = m.offsetWidth, h = m.offsetHeight, H = innerHeight - 8, W = innerWidth - 8;
    let x = level ? at.right - 2 : at.left, y = up ? at.top - h - 6 : level ? at.top - 7 : at.top;
    if (x + w > W) x = level ? at.left - w + 2 : W - w;
    m.style.left = Math.max(8, x) + 'px'; m.style.top = Math.max(8, Math.min(y, H - h)) + 'px';
    if (!level) m.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    return m;
  }
  function menuFor(id) {
    const r = rowOf(id), can = able(r), radio = (from, set) => [...from.options].map(o => ({ t: o.textContent, on: o.value === from.value, go: () => set(o.value) })), m = [];
    if (r.eye !== undefined) m.push({ t: r.eye ? 'Hide' : 'Show', go: () => setEye(id, !r.eye) });
    if (can.show) m.push({ t: 'Open', go: () => run(id, 'show') });
    if (photoOf(id) && !PHONE) m.push({ t: 'Mark up', go: () => PHOTOS.markUp(photoOf(id)) });
    if (figOf(id)) {
      const fi = FIGURE.items.indexOf(figOf(id));
      m.push({ t: 'Rename', key: 'F2', go: () => rename(id) });
      if (fi > 0) m.push({ t: 'Move up', go: () => FIGURE.reorder(id.slice(4), fi - 1).then(() => paint(true)) });
      if (fi >= 0 && fi < FIGURE.items.length - 1) m.push({ t: 'Move down', go: () => FIGURE.reorder(id.slice(4), fi + 1).then(() => paint(true)) });
      m.push({ hr: 1 }, { t: 'Preview & Edit', go: () => FIGURE.preview(id.slice(4)) }, { t: 'New figure', go: () => FIGURE.open() }, ...(PHOTOS.list.length ? [{ t: 'Add loaded photos (4-up)', go: () => FIGURE.addPhotos() }] : []));
      m.push({ hr: 1 }, { t: 'Remove', key: 'Delete', red: 1, go: () => remove(id) });
      return m;
    }
    if (can.zoom) m.push({ t: 'Go to', go: () => run(id, 'zoom') });
    if (can.here) m.push({ t: 'Place in view', go: () => run(id, 'here') });
    if (can.off) m.push({ t: 'Take off the map', go: () => run(id, 'off') });
    if (can.table) m.push({ t: 'Attribute table', go: () => run(id, 'table') });
    if (can.list) m.push({ t: 'Open list', go: () => run(id, 'list') });
    if (can.use) m.push({ t: 'Use as main', go: () => run(id, 'use') });
    if (can.name) m.push({ t: 'Rename', key: 'F2', go: () => rename(id) });
    if (can.color) m.push({ t: 'Colour', sub: () => SET_COLORS.map((c, i) => ({ t: COLOR_NAMES[i], on: c === setOfRow(id).color, dot: c, go: () => paintSet(setOfRow(id), c) })) });
    if (isSites(id) && !fold(id)) {
      const k = setOfRow(id), by = ATTR.choices(k), lbls = ATTR.labelChoices(k), dirs = [...new Set(SETS.map(x => x.dir).filter(Boolean))];
      m.push({ t: 'Group by', sub: () => [{ t: 'Not grouped', on: !k.by, go: () => regroup(k, '') }, ...by.map(o => ({ t: ATTR.title(o), on: o === k.by, go: () => regroup(k, o) }))] });
      m.push({ t: 'Labels', sub: () => [{ t: 'Off', on: !k.labels, go: () => labelSet(k, '') }, { t: 'Name', on: k.labels === 'name', go: () => labelSet(k, 'name') }, ...lbls.map(o => ({ t: ATTR.title(o), on: o === k.labels, go: () => labelSet(k, o) }))] });
      m.push({ t: 'Move to group', sub: () => [...dirs.map(d => ({ t: d, on: d === k.dir, go: () => moveSets([k], d) })), ...(k.dir ? [{ t: 'Out of the group', go: () => moveSets([k], '') }] : []), { t: 'New group', go: () => newGroup(k) }] });
    }
    if (isDir(id)) m.push({ t: 'Ungroup', go: () => { for (const k of setsIn(id)) k.dir = ''; sel = 'ground'; tidy(); } });
    if (can.up) m.push({ t: 'Move up', go: () => moveSet(id.slice(2), SETS.indexOf(setOfRow(id)) - 1) });
    if (can.down) m.push({ t: 'Move down', go: () => moveSet(id.slice(2), SETS.indexOf(setOfRow(id)) + 1) });
    if (id === 'ground') m.push({ t: 'Colour by', sub: () => {
      const in2d = document.body.classList.contains('bigmap') && LMAP.on;
      const items = radio(base, v => change(base, v));
      if (!in2d) return items;
      const ok = new Set(['Hillshade', 'Slope angle', 'Elevation', 'Change detections']);
      return items.filter(it => ok.has(it.t));
    } });
    if (id === 'contours') m.push({ t: 'Every', sub: () => radio(cont, v => change(cont, v)) });
    if (can.color && !PHONE) {
      const setId = id.slice(2), k = setOfRow(id), others = SETS.filter(x => x.id !== setId);
      m.push({ hr: 1 },
        { t: 'Draw in this layer', sub: () => [['point', 'Point'], ['line', 'Line'], ['area', 'Polygon']].map(([d, t]) => ({ t, go: () => SHAPES.start(d, setId) })) },
        { t: 'Create buffer', go: () => SHAPES.buffer(sitesOf(id), k?.name || '') },
        ...(others.length ? [{ t: 'Copy attributes from', sub: () => others.map(o => ({ t: o.name, go: () => SHAPES.copyAttrsFrom(sitesOf(id), SITES.filter(s => s.set === o.id), o.name) })) }] : []),
        { t: 'Crop to a polygon', go: () => SHAPES.start('crop', setId) });
    }
    if (id.startsWith('ep_')) m.push({ hr: 1 }, ...(!PHONE ? [{ t: 'Crop to a polygon', go: () => SHAPES.start('crop', id) }] : []), { t: 'Save as package (.swp)', go: () => PACK.ask(+id.slice(3)) });
    else if ((isSites(id) || isDir(id) || id === 'photos') && !PHONE) m.push({ hr: 1 }, { t: 'Save as package (.swp)', go: () => PACK.ask(id.startsWith('k:') ? { setId: id.slice(2), name: setOfRow(id)?.name || '' } : {}) });
    if (can.formats) m.push({ hr: 1 }, { t: 'Export', sub: () => formats(id) });
    if (can.rm) m.push({ hr: 1 }, { t: 'Remove', key: 'Delete', red: 1, go: () => remove(id) });
    return m[0]?.hr ? m.slice(1) : m;
  }
  el.addEventListener('contextmenu', e => {
    if (e.target.closest('input,select')) return;
    e.preventDefault();
    const id = e.target.closest('.lyRow')?.querySelector('[data-k^="n:"]')?.dataset.k.slice(2); if (!id) return shut();
    sel = id; paint();
    const b = el.querySelector(`[data-k="n:${CSS.escape(id)}"]`).getBoundingClientRect(), key = !e.clientX && !e.clientY || e.button !== 2;   // the menu key has no pointer
    popup(menuFor(id), key ? { left: b.left + 40, top: b.bottom } : { left: e.clientX, top: e.clientY });
  });
  addEventListener('pointerdown', e => { const inside = e.target.closest?.('.lyCtx'); if (!inside) shut(); live = !!(inside || el.contains(e.target)); }, true);
  addEventListener('contextmenu', e => { if (e.target.closest?.('.lyCtx')) e.preventDefault(); });
  addEventListener('blur', () => shut()); addEventListener('resize', () => shut());
  addEventListener('keydown', e => {
    if (ctx.length) {                                         // arrows, Enter and Esc work the menu; nothing else hears them
      const lv = ctx.length - 1, m = ctx.find(x => x.contains(document.activeElement)) || ctx[lv], bs = [...m.querySelectorAll('button:not(:disabled)')], i = bs.indexOf(document.activeElement), at = ctx.indexOf(m);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') bs[(i + (e.key === 'ArrowDown' ? 1 : bs.length - 1) + (i < 0 && e.key === 'ArrowUp' ? 1 : 0)) % bs.length]?.focus();
      else if (e.key === 'ArrowRight' && document.activeElement.getAttribute('aria-haspopup')) document.activeElement.click();
      else if (e.key === 'ArrowLeft' && at > 0) { shut(at); ctx[at - 1].querySelector('.open')?.focus(); }
      else if (e.key === 'Escape') { if (at > 0) { shut(at); ctx[at - 1].querySelector('.open')?.focus(); } else shut(); }
      else if (e.key === 'Tab') shut();
      else if (e.key !== 'Enter' && e.key !== ' ') return;
      else { e.stopImmediatePropagation(); return; }
      e.preventDefault(); e.stopImmediatePropagation(); return;
    }
    const f = document.activeElement, here = el.contains(f);
    if (!open || !(here || live && (!f || f === document.body)) || e.repeat || f?.closest?.('input,textarea,select') ||      // the table and dialogs have keys of their own
      !(e.key === 'Delete' || e.key === 'F2' || undo && e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key !== 'Delete' && e.key !== 'F2') return void takeBack();
    const k = here && f.dataset.k, id = k && /^[ne]:/.test(k) ? k.slice(2) : sel;
    if (e.key === 'F2') return rename(id);
    const r = rowOf(id); if (r && able(r).rm) remove(id); else if (r) toast(r.eye === undefined ? 'This layer always stays' : `${r.name} can be hidden, not removed`, 2000);
  }, true);

  // ---- change detection needs a second LiDAR set ----
  function compare() {
    toggle(true); const r = groups().find(g => g[0] === 'LiDAR')?.[1]?.find(x => x.src && main(x)); if (r) sel = r.id; selSig = ''; paint(true);
    toast(INDEX || T ? 'Drop a second LiDAR folder of the same place to see change' : 'Drop your LiDAR folder first, then a second one of the same place', 3600);
  }
  addEventListener('change', e => {
    if (e.target !== base) return;
    if (base.value === 'chg' && !CHG.files?.length) { e.stopImmediatePropagation(); base.value = lastCol; compare(); }
    else if (base.value !== 'chg') lastCol = base.value;
  }, true);

  // ---- see-through in the 3D view. Layers are rebuilt as the ground changes, so new parts are faded when they appear. ----
  const HOLD = { contours: [contourGroup], ...AB_INFRA.groups }, seen = {};
  function apply(id, all) {
    const a = fades[id] ?? 1;
    for (const g of HOLD[id]) g.traverse(o => {
      if (o.isCSS2DObject) { o.element.style.opacity = a < 1 ? a : ''; return; }
      for (const m of o.material ? [o.material].flat() : []) {
        const u = m.userData; if (u.lyA === a && !all) continue;
        u.ly0 ??= [m.opacity, m.transparent]; u.lyA = a;
        m.opacity = u.ly0[0] * a; const tr = u.ly0[1] || a < 1; if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true; }
      }
    });
    kick();
  }
  function frame() {
    for (const id in fades) {
      const now = HOLD[id].map(g => g.children.length + ':' + (g.children.at(-1)?.uuid || '')).join();
      if (seen[id] !== now) { seen[id] = now; if (fades[id] < 1) apply(id); }
    }
  }

  function toggle(v = !open) {
    open = v; el.classList.toggle('hidden', !v); document.body.classList.toggle('lyOpen', v);
    const b = $('tLidar'); b.classList.toggle('open', v); b.setAttribute('aria-expanded', v);
    if (v) { LAYOUT.layers.paint(true); sig = selSig = fastSig = ''; paint(true); } else { menu(false); shut(); live = false; }
  }
  $('tLidar').setAttribute('aria-expanded', false); $('tLidar').setAttribute('aria-controls', 'layers');
  addEventListener('sw:figui', () => { if (open) paint(true); });
  setInterval(() => { if (open && !document.hidden) paint(false, true); }, 500);
  if (!PHONE && !document.body.classList.contains('mp-guest') && !document.body.classList.contains('presenter')) {
    open = true; el.classList.remove('hidden'); document.body.classList.add('lyOpen');
    const b = $('tLidar'); b.classList.add('open'); b.setAttribute('aria-expanded', 'true');
    queueMicrotask(() => { if (open) { LAYOUT.layers.paint(true); sig = selSig = fastSig = ''; paint(true); } });
  }
  return { get open() { return open; }, toggle, frame, compare, menu: popup, takeOut, dropSites, refresh: () => { if (open) paint(true); },
    exportMenu: (some, at, note) => popup([...(note ? [{ note }] : []), ...VEC.map(([fmt, t]) => ({ t, go: () => save('', fmt, some) }))], at, true),
    get target() { return !open ? '' : sel.startsWith('k:') ? sel.slice(2) : fold(sel) ? parts(sel)[0] : ''; } };       // the layer new sites go to
})();

export { LAYERS };
