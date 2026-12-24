import 'sw/controls-ui';   // keeps the start-up order: this file runs right after controls-ui.js
import { $, PHONE, T, WORK_EPSG, kick, overlay, esc, toast, busy, tick } from 'sw/core';
import { ll } from 'sw/map';
import { contourGroup } from 'sw/terrain-mesh';
import { CHG } from 'sw/change';
import { SITES, goSite, siteHidden, setFolderHidden, foldersHidden } from 'sw/sites-3d';
import { LAYOUT } from 'sw/layout';
import { PINS } from 'sw/pins';
import { AB_INFRA, SITES_UI } from 'sw/controls-ui';
import { INDEX, EPOCHS } from 'sw/tiles';
import { INSTR } from 'sw/instruments';
import { PHOTOS } from 'sw/photos';
import { CONVERT } from 'sw/start';

// ======================================================================
//  LAYERS: the panel on the left, like Google Earth or Global Mapper. Hidden until the Layers button in the bar is
//  pressed. One list in four groups; the settings of the selected layer sit under the list. Phones keep the panel
//  that drops from the bar (layout.js). Both read the same rows, LAYOUT.layers.rows().
// ======================================================================
const LAYERS = (() => {
  if (PHONE) return { open: false, toggle() {}, frame() {}, compare() {}, add() {} };
  const svg = (d, w = 1.6) => `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const EYE = svg('M2 10s3-5.2 8-5.2S18 10 18 10s-3 5.2-8 5.2S2 10 2 10z M10 7.8a2.2 2.2 0 1 0 .01 0z'), SHUT = svg('M2.5 9c2 2.8 4.5 4.2 7.5 4.2S15.5 11.8 17.5 9 M5 12.3l-1.5 2 M10 13.5V16 M15 12.3l1.5 2');
  const SYM = { point: 'M10 3.5a5 5 0 0 1 5 5c0 3.5-5 8-5 8s-5-4.5-5-8a5 5 0 0 1 5-5z', line: 'M2 14l5-7 5 5 6-7', area: 'M4 6l7-3 6 4-2 8-9 1z', grid: 'M2.5 4h15v12h-15z M10 4v12 M2.5 10h15', tri: 'M10 4l6.5 11.5h-13z', photo: 'M2.5 6h3l1.5-2h6l1.5 2h3v10h-15z M10 8.2a2.6 2.6 0 1 0 .01 0z', ground: 'M2 15l5-8 4 5.5 2.5-3.5L18 15z', folder: 'M3 5.5h5l1.5 2H17V15H3z' };
  const el = document.createElement('aside');
  el.id = 'layers'; el.className = 'hidden'; el.setAttribute('aria-label', 'Layers');
  el.innerHTML = `<div class="lyTop"><input type="search" id="lyQ" placeholder="Find a layer or site" aria-label="Find a layer or site" autocomplete="off">
      <button type="button" class="gb" id="lyAdd" aria-haspopup="true" aria-expanded="false">Add</button></div>
    <div id="lyMenu" class="hidden"></div><div id="lyRe"></div>
    <div id="lyList"></div><div id="lyUndo" class="hidden" role="status"><span></span><button type="button">Undo</button></div><section id="lySel" aria-label="Selected layer"></section>`;
  document.body.appendChild(el);
  $('lyRe').appendChild($('reopen'));                        // "Reopen last folder" shows itself when the browser needs a click
  const ADD = [['openFolder', 'LiDAR folder'], ['openFiles', 'LiDAR files'], ['openKmz', 'Sites: KMZ, CSV or Excel'], ['phOpen', 'Photo folder'], ['inLoad', 'Instruments CSV']];
  $('lyMenu').innerHTML = ADD.map(([id, t]) => `<button type="button" data-go="${id}">${t}</button>`).join('') + '<p>Or drop files anywhere. They stay on your device.</p>';
  const menu = v => { $('lyMenu').classList.toggle('hidden', !v); $('lyAdd').setAttribute('aria-expanded', v); };
  $('lyAdd').onclick = e => { e.currentTarget.blur(); menu($('lyMenu').classList.contains('hidden')); };
  $('lyMenu').onclick = e => { const b = e.target.closest('[data-go]'); if (b) { menu(false); const id = b.dataset.go; $(id === 'openKmz' && SITES.length ? 'appendSiteBtn' : id).click(); } };   // more sites are added to what is there
  addEventListener('pointerdown', e => { if (!e.target.closest('#lyMenu,#lyAdd')) menu(false); });
  addEventListener('keydown', e => {                          // Esc closes the menu, and only the menu
    if (e.key === 'Escape' && !$('lyMenu').classList.contains('hidden')) { menu(false); e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // Tab moves through the panel here (elsewhere it opens the top-down map), and Space or Enter press a button without also making you jump
  el.addEventListener('keydown', e => { if (e.key === 'Tab' || e.target.closest('button') && (e.key === ' ' || e.key === 'Enter')) e.stopPropagation(); });
  for (const k of ['keydown', 'keyup']) $('lyQ').addEventListener(k, e => e.stopPropagation());   // typing is not driving

  let open = false, sel = 'ground', q = '', sig = '', selSig = '', unfolded = false, lastCont = '2', lastCol = 'hill';
  let lastBg = 'hrdem', live = false, naming = '';      // live: the panel was the last thing used, so Delete and F2 are meant for it
  const base = $('colour'), bg = $('lidBg'), cont = $('contours'), fades = {};
  const text = s => s.options[s.selectedIndex]?.textContent || '';
  const change = (s, v) => { s.value = v; s.dispatchEvent(new Event('change')); };

  // ---- rows ----
  function groups() {
    const R = LAYOUT.layers.rows(), by = id => R.find(r => r.id === id), ab = AB_INFRA.state, mine = [], out = [];
    const st = by('sites');
    if (st) {
      const F = new Map(); for (const s of SITES) F.set(s.folder || '', (F.get(s.folder || '') || 0) + 1);
      const nm = SITES_UI?.name; mine.push({ id: 'sites', name: nm && nm !== 'sites' ? nm : 'Sites', sub: String(SITES.length), sym: 'point', col: st.col, eye: st.eye, folds: F.size > 1 });
      if (F.size > 1 && unfolded) for (const [f, n] of F) mine.push({ id: 'f:' + f, name: f || 'No folder', sub: String(n), sym: 'folder', col: '#9fb0ba', eye: !siteHidden({ folder: f }), kid: true, off: !st.eye });
    }
    if (by('instr')) mine.push({ id: 'instr', name: by('instr').name, sub: by('instr').sub.split(' ')[0], sym: 'tri', col: '#5cc968', eye: by('instr').eye });
    if (by('photos')) mine.push({ id: 'photos', name: 'Photos', sub: by('photos').sub.split(' ')[0], sym: 'photo', col: by('photos').col, eye: by('photos').eye });
    if (PINS.list.length) mine.push({ id: 'pins', name: 'Dropped pins', sub: String(PINS.list.length), sym: 'point', col: '#f2c300', eye: PINS.visible });
    out.push(['My data', mine, 'Nothing here yet. Press Add, or drop a file.']);
    const lid = R.filter(r => r.id.startsWith('ep_') || r.id === 'pri' || r.id === 'cmp').map(r => ({ id: r.id, name: r.name, sub: r.badge === 'Primary' ? 'main' : r.badge ? r.badge.toLowerCase() : r.id === 'cmp' ? 'compare' : '', sym: 'grid', col: r.col, src: r, off: r.muted }));
    if (CHG.files?.length) lid.push({ id: 'change', name: 'Change', sub: '', sym: 'area', col: '#ff9f6b', eye: base.value === 'chg' });
    if (INDEX) lid.push({ id: 'outside', name: 'Outside', sub: bg.value === 'none' ? '' : text(bg), sym: 'grid', col: '#9fb0ba', eye: bg.value !== 'none' });
    out.push(['LiDAR', lid]);
    out.push(['Ground', [{ id: 'ground', name: text(base), sub: 'colour', sym: 'ground', col: '#c3ccd1' }, { id: 'contours', name: 'Contours', sub: cont.value === '0' ? '' : text(cont), sym: 'line', col: '#c3ccd1', eye: cont.value !== '0' }]]);
    out.push(['Public maps', [{ id: 'pipes', name: 'Pipelines', sub: ab.pipes && ab.pipeCount ? String(ab.pipeCount) : '', sym: 'line', col: '#e8c547', eye: ab.pipes }, { id: 'water', name: 'Watercourses', sub: ab.hydro && ab.hydroCount ? String(ab.hydroCount) : '', sym: 'line', col: '#5aa9ee', eye: ab.hydro }]]);
    return out;
  }
  function setEye(id, v) {
    const now = groups().flatMap(g => g[1]).find(r => r.id === id)?.eye;
    if (now === undefined || now === v) return;
    if (id.startsWith('f:')) setFolderHidden(id.slice(2), !v);
    else if (id === 'pins') PINS.setVisible(v);
    else if (id === 'outside') { if (!v) lastBg = bg.value; change(bg, v ? lastBg : 'none'); }
    else if (id === 'pipes') AB_INFRA.setPipes(v);
    else if (id === 'water') AB_INFRA.setHydro(v);
    else if (id === 'change') {
      if (v && !T && !document.body.classList.contains('lidarMap')) return toast('Load an area first', 1600);
      change(base, v ? 'chg' : lastCol);
    }
    else if (id === 'contours') { if (!v) lastCont = cont.value; change(cont, v ? lastCont : '0'); if (v && !T) toast('Contours show once an area is loaded', 1800); }
    else LAYOUT.layers.act(id, 'eye');
  }
  function paint(force) {
    if (!open || naming) return;
    if (base.value !== 'chg') lastCol = base.value;             // Change off goes back to the colour you had
    const G = groups(), s = JSON.stringify([G, sel, q, unfolded]);
    if (!G.some(g => g[1].some(r => r.id === sel))) sel = 'ground';
    if (force || s !== sig) {
      sig = s;
      const held = document.activeElement?.closest?.('#lyList button')?.dataset.k, find = q.trim().toLowerCase(), has = t => t.toLowerCase().includes(find);
      const row = r => `<div class="lyRow${r.id === sel ? ' sel' : ''}${r.eye === false || r.off ? ' off' : ''}${r.kid ? ' kid' : ''}">` +
        (r.folds ? `<button type="button" class="lyFold" data-k="fold" aria-expanded="${unfolded}" aria-label="Folders">${svg(unfolded ? 'M5 8l5 5 5-5' : 'M8 5l5 5-5 5', 1.9)}</button>` : '') +
        `<button type="button" class="lyName" data-k="n:${esc(r.id)}" aria-pressed="${r.id === sel}"><i style="color:${r.col}">${svg(SYM[r.sym], 1.8)}</i><span class="nm" title="${esc(r.name)}">${esc(r.name)}</span><span class="sb">${esc(r.sub)}</span></button>` +
        (r.eye === undefined ? '' : `<button type="button" class="lyEye" data-k="e:${esc(r.id)}" aria-pressed="${!!r.eye}" aria-label="Show ${esc(r.name)}" title="${r.eye ? 'Hide' : 'Show'}">${r.eye ? EYE : SHUT}</button>`) + '</div>';
      let html = '';
      for (const [name, rows, empty] of G) {
        const vis = find ? rows.filter(r => has(r.name + ' ' + r.id)) : rows, eyes = rows.filter(r => r.eye !== undefined && !r.kid && r.id !== 'outside'), on = eyes.filter(r => r.eye).length;
        if (find && !vis.length) continue;
        html += `<div class="lyGrp"><h3>${name}</h3>${eyes.length > 1 ? `<button type="button" data-k="g:${name}" title="${on ? 'Hide' : 'Show'} all" aria-label="${on ? 'Hide' : 'Show'} all in ${name}">${on} of ${eyes.length}</button>` : ''}</div>` + (vis.length ? vis.map(row).join('') : `<p class="lyNone">${empty}</p>`);
      }
      if (find) {
        const hit = SITES.filter(x => has(x.name + ' ' + (x.id || ''))).slice(0, 8);
        if (hit.length) html += '<div class="lyGrp"><h3>Go to a site</h3></div>' + hit.map(x => `<div class="lyRow"><button type="button" class="lyName" data-k="s:${SITES.indexOf(x)}"><i style="color:${x.color || '#3aa0e0'}">${svg(SYM.point, 1.8)}</i><span class="nm">${esc(x.name)}</span><span class="sb">${esc(x.folder || '')}</span></button></div>`).join('');
        if (!html) html = '<p class="lyNone">No layer or site has that name.</p>';
      }
      $('lyList').innerHTML = html;
      if (held) [...$('lyList').querySelectorAll('button')].find(b => b.dataset.k === held)?.focus();
    }
    detail(G);
  }

  // ---- settings of the selected layer ----
  const box = $('lySel'), park = document.createElement('div');           // change and pipeline settings are existing blocks, moved in when needed
  const act = (k, t, cls = '') => `<button type="button" data-a="${k}" class="${cls}">${t}</button>`;
  function detail(G) {
    const r = G.flatMap(g => g[1]).find(x => x.id === sel); if (!r) return;
    const fade = sel === 'change' ? 1 - (CHG.opacity ?? .9) : 1 - (fades[sel] ?? 1), onMap = document.body.classList.contains('bigmap'),
      canFade = sel === 'change' || !onMap && ['sites', 'contours', 'pipes', 'water'].includes(sel);   // the flat map draws these itself, always solid
    const s = JSON.stringify([sel, r, base.value, cont.value, bg.value, onMap]);
    if (s === selSig || box.contains(document.activeElement) && document.activeElement.matches('input,select') && selSig.startsWith(`["${sel}"`)) return;
    selSig = s;
    park.append(LAYOUT.layers.change, LAYOUT.layers.infra);
    const isL = !!r.src, can = able(r), acts = [];
    if (can.zoom) acts.push(act('zoom', 'Go to')); if (can.list) acts.push(act('list', 'Open list')); if (can.use) acts.push(act('use', 'Use as main'));
    if (can.formats) acts.push(act('export', 'Export')); if (can.rm) acts.push(act('rm', 'Remove'));
    const pick = (from, id, label) => `<label class="lyF"><span>${label}</span><select id="${id}">${[...from.options].map(o => `<option value="${o.value}"${o.value === from.value ? ' selected' : ''}>${esc(o.textContent)}</option>`).join('')}</select></label>`;
    box.innerHTML = `<div class="lyHd"><b title="${esc(r.name)}">${esc(sel === 'ground' ? 'Ground colour' : r.name)}</b><span>${r.eye === undefined ? '' : r.eye ? 'Showing' : 'Hidden'}</span></div>` +
      (sel === 'ground' ? pick(base, 'lyCol', 'Colour by') : '') + (sel === 'outside' ? pick(bg, 'lyBg', 'Show') + '<p class="lyNote">Fills the space around your LiDAR on the 2D map.</p>' : '') + (sel === 'contours' ? pick(cont, 'lyCont', 'Every') : '') +
      (canFade ? `<label class="lyF"><span>See-through</span><input type="range" id="lyFade" min="0" max="90" step="5" value="${Math.round(fade * 100)}"><output>${Math.round(fade * 100)}%</output></label>` : '') +
      (acts.length ? `<div class="lyActs">${acts.join('')}</div>` : '');
    if (isL || sel === 'change') box.appendChild(LAYOUT.layers.change);
    if (sel === 'pipes' || sel === 'water') { LAYOUT.layers.infra.dataset.for = sel; box.appendChild(LAYOUT.layers.infra); }
    const f = $('lyFade'); if (f) f.style.setProperty('--fill', f.value / 90 * 100 + '%');
  }
  box.addEventListener('change', e => {
    if (e.target.id === 'lyCol') change(base, e.target.value);
    else if (e.target.id === 'lyBg') change(bg, e.target.value);
    else if (e.target.id === 'lyCont') change(cont, e.target.value);
    else if (e.target.id === 'lyFade' && sel === 'change') { CHG.opacity = 1 - e.target.value / 100; if (base.value === 'chg') change(base, 'chg'); }
    else return;
    e.target.blur(); selSig = ''; paint(true);
  });
  box.addEventListener('input', e => {
    if (e.target.id !== 'lyFade') return;
    e.target.nextElementSibling.textContent = e.target.value + '%';
    if (sel !== 'change') { fades[sel] = 1 - e.target.value / 100; apply(sel, true); }
  });
  box.addEventListener('click', e => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    if (a === 'export') return popup(formats(sel), e.target.getBoundingClientRect(), true);
    run(sel, a);
  });
  $('lyList').addEventListener('click', e => {
    const b = e.target.closest('button'), k = b?.dataset.k; if (!k) return;
    if (e.detail) b.blur();                                   // a mouse click gives the keys back to walking and driving
    const id = k.slice(2);
    if (k === 'fold') unfolded = !unfolded;
    else if (k.startsWith('n:')) sel = id;
    else if (k.startsWith('e:')) { const r = groups().flatMap(g => g[1]).find(x => x.id === id); if (r) setEye(id, !r.eye); }
    else if (k.startsWith('s:')) { const x = SITES[+id]; setEye('sites', true); if (siteHidden(x)) setFolderHidden(x.folder || '', false); goSite(x); }
    else if (k.startsWith('g:')) { const rows = groups().find(g => g[0] === id)[1].filter(r => r.eye !== undefined && !r.kid && r.id !== 'outside'), any = rows.some(r => r.eye); for (const r of rows) setEye(r.id, !any); }
    paint(true);
  });
  $('lyQ').oninput = e => { q = e.target.value; paint(true); };

  // ---- what can be done with a layer. The buttons under the list, the right-click menu and the keys all use these. ----
  const rowOf = id => groups().flatMap(g => g[1]).find(r => r.id === id), file = id => ['sites', 'instr', 'photos'].includes(id), fold = id => id.startsWith('f:');
  const inFolder = id => SITES.filter(s => (s.folder || '') === id.slice(2)), main = r => r.src && r.src.badge !== 'Compare' && r.src.badge !== 'Standby' && r.id !== 'cmp';
  function able(r) {
    const id = r.id, s = r.src;
    return { zoom: s ? !!s.zoom : file(id) || fold(id), list: file(id) || id === 'pins', use: !!s?.use, name: id === 'sites' || fold(id) || id.startsWith('ep_'),
      formats: id === 'sites' || fold(id) || id === 'pins' || !!s && main(r), rm: s ? !!s.rm : file(id) || fold(id) || id === 'pins' };
  }
  function run(id, a) {
    if (a === 'zoom' && fold(id)) LAYOUT.layers.fit(inFolder(id).flatMap(s => [ll(s.box[0], s.box[1]), ll(s.box[2], s.box[3])]));
    else if (a === 'list') { LAYOUT.show(id === 'photos' ? 'photos' : 'sites'); const t = { sites: 'sitesSec', pins: 'pinsSec', instr: 'instrSec' }[id]; if (t) document.querySelector(`.stabs [data-t="${t}"]`)?.click(); }
    else if (a === 'rm') remove(id);
    else if (a === 'name') rename(id);
    else LAYOUT.layers.act(id, a);
    setTimeout(() => paint(true), 0);
  }
  const VEC = [['xlsx', 'Excel'], ['csv', 'CSV'], ['kmz', 'KMZ, Google Earth'], ['kml', 'KML'], ['shp', 'Shapefile'], ['geojson', 'GeoJSON'], ['dxf', 'DXF, CAD']];
  const RAS = [['tif', 'GeoTIFF elevation'], ['asc', 'ASCII grid'], ['xyz', 'XYZ points'], ['shade', 'Hillshade GeoTIFF'], ['kmz', 'Hillshade KMZ']];
  function formats(id) {
    if (id === 'pins') return [{ t: 'KMZ, Google Earth', go: () => $('pinKmz').click() }, { t: 'Report CSV', go: () => $('pinCsv').click() }];
    const vec = id === 'sites' || fold(id), out = (vec ? VEC : RAS).map(([fmt, t]) => ({ t, off: !vec && !T, go: () => save(id, fmt) }));
    if (fold(id)) return out;
    if (!vec) out.unshift({ note: T ? 'The loaded area' : 'Load an area first' });
    return [...out, { hr: 1 }, { t: vec ? 'More options' : 'More options and other files', go: () => CONVERT.open(vec ? 'sites' : T ? 'area' : 'file') }];
  }
  async function save(id, fmt) {
    const vec = id === 'sites' || fold(id);
    busy('Exporting…'); await tick();
    try {
      const made = await CONVERT.run({ what: vec ? 'sites' : 'area', fmt, epsg: vec ? +WORK_EPSG : +T.epsg || +WORK_EPSG, cell: 0, ...(fold(id) && { list: inFolder(id), name: id.slice(2) || 'No folder' }) });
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
  async function takeBack() { const u = undo; offer(); if (u) { await u(); toast('Put back', 1200); paint(true); } }
  undoEl.lastChild.onclick = e => { e.currentTarget.blur(); takeBack(); };
  function dropSites(gone, what) {
    const was = SITES, out = new Set(gone), name = SITES_UI.name, hid = foldersHidden();
    for (const f of new Set(gone.map(s => s.folder || ''))) if (hid.includes(f)) setFolderHidden(f, false);
    SITES_UI.replaceAll(was.filter(s => !out.has(s)), name);
    offer(what, () => {                                       // back in their old places, next to anything added or removed since
      const now = new Set(SITES), old = new Set(was), hidNow = foldersHidden();
      SITES_UI.replaceAll([...was.filter(s => out.has(s) || now.has(s)), ...SITES.filter(s => !old.has(s))], now.size && SITES_UI.name !== name ? `${name} + ${SITES_UI.name}` : name);
      for (const f of new Set([...hid.filter(f => gone.some(s => (s.folder || '') === f)), ...hidNow])) setFolderHidden(f, true);
    });
  }
  async function remove(id) {
    const r = rowOf(id); if (!r || !able(r).rm) return;
    if (id === 'sites') dropSites(SITES, r.name);
    else if (fold(id)) dropSites(inFolder(id), r.name);
    else if (id === 'pins') offer('the pins', PINS.removeAll());
    else if (id === 'instr') { const t = INSTR.source, n = INSTR.name, v = INSTR.visible; LAYOUT.layers.act(id, 'rm'); offer(r.name, () => { INSTR.build(t, n, true); if (!v) INSTR.setVisible(false); }); }
    else if (id === 'photos') { const f = PHOTOS.list.map(p => p.file); LAYOUT.layers.act(id, 'rm'); offer('the photos', () => PHOTOS.loadFiles(f)); }
    else if (id.startsWith('ep_')) {
      const n = +id.slice(3), ep = EPOCHS.byId(n), at = EPOCHS.list.indexOf(ep), was = { primary: EPOCHS.primaryId, compare: EPOCHS.compareId, sign: CHG.sign, chg: base.value === 'chg' };
      await EPOCHS.remove(n); offer(r.name, () => EPOCHS.restore(ep, at, was));
    } else LAYOUT.layers.act(id, 'rm');
    paint(true);
  }
  function rename(id) {
    const r = rowOf(id); if (!r || !able(r).name) return;
    if (!document.contains(el.querySelector(`[data-k="n:${CSS.escape(id)}"]`))) return;
    const nm = el.querySelector(`[data-k="n:${CSS.escape(id)}"]`), inp = document.createElement('input');
    naming = id; inp.type = 'text'; inp.id = 'lyNew'; inp.value = fold(id) ? id.slice(2) : r.name; inp.setAttribute('aria-label', 'New name'); inp.autocomplete = 'off';
    nm.replaceWith(inp); inp.focus(); inp.select();
    const end = keep => {
      if (!naming) return; naming = ''; const v = inp.value.trim();
      if (keep && v && v !== r.name) {
        if (id === 'sites') SITES_UI.rename(v);
        else if (id.startsWith('ep_')) EPOCHS.rename(+id.slice(3), v);
        else if (v !== id.slice(2)) {
          if (SITES.some(s => (s.folder || '') === v)) toast(`There is already a folder called “${v}”`, 2400);
          else {
            const hid = foldersHidden().includes(id.slice(2)), mine = inFolder(id);
            if (hid) setFolderHidden(id.slice(2), false);
            for (const s of mine) s.folder = v;
            SITES_UI.replaceAll(SITES, SITES_UI.name); if (hid) setFolderHidden(v, true); sel = 'f:' + v;
          }
        }
      }
      LAYOUT.layers.paint(true); selSig = ''; paint(true);
    };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); };
    inp.onkeyup = e => e.stopPropagation(); inp.onblur = () => end(true);
  }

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
      b.disabled = !!it.off; b.className = (it.red ? 'red' : '') + (it.on ? ' on' : ''); b.innerHTML = `<span>${esc(it.t)}</span><kbd>${it.sub ? svg('M8 5l5 5-5 5', 1.9) : it.on ? svg('M4 10.5l4 4 8-9', 1.9) : it.key || ''}</kbd>`;
      if (it.sub) b.setAttribute('aria-haspopup', 'true');
      const enter = () => { if (it.sub) { popup(it.sub(), b.getBoundingClientRect(), false, level + 1); b.classList.add('open'); } else shut(level + 1); };
      b.onpointerenter = e => { if (e.pointerType === 'mouse') { m.querySelector('.open')?.classList.remove('open'); enter(); } };
      b.onclick = () => { if (it.sub) { enter(); ctx[level + 1]?.querySelector('button:not(:disabled)')?.focus(); } else { shut(); it.go(); setTimeout(() => paint(true), 0); } };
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
    if (can.zoom) m.push({ t: 'Go to', go: () => run(id, 'zoom') });
    if (can.list) m.push({ t: 'Open list', go: () => run(id, 'list') });
    if (can.use) m.push({ t: 'Use as main', go: () => run(id, 'use') });
    if (can.name) m.push({ t: 'Rename', key: 'F2', go: () => rename(id) });
    if (id === 'ground') m.push({ t: 'Colour by', sub: () => radio(base, v => change(base, v)) });
    if (id === 'contours') m.push({ t: 'Every', sub: () => radio(cont, v => change(cont, v)) });
    if (id === 'outside') m.push({ t: 'Show', sub: () => radio(bg, v => change(bg, v)) });
    if (can.formats) m.push({ hr: 1 }, { t: 'Export', sub: () => formats(id) });
    if (can.rm) m.push({ hr: 1 }, { t: 'Remove', key: 'Delete', red: 1, go: () => remove(id) });
    return m[0]?.hr ? m.slice(1) : m;
  }
  el.addEventListener('contextmenu', e => {
    if (e.target.closest('input,select')) return;
    e.preventDefault();
    const id = e.target.closest('.lyRow')?.querySelector('[data-k^="n:"]')?.dataset.k.slice(2); if (!id) return shut();
    sel = id; paint(true);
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
    if (!open || !(live || here) || e.repeat || f?.closest?.('input,textarea,select') || !(e.key === 'Delete' || e.key === 'F2' || undo && e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key !== 'Delete' && e.key !== 'F2') return void takeBack();
    const k = here && f.dataset.k, id = k && /^[ne]:/.test(k) ? k.slice(2) : sel;
    if (e.key === 'F2') return rename(id);
    const r = rowOf(id); if (r && able(r).rm) remove(id); else if (r) toast(r.eye === undefined ? 'This layer always stays' : `${r.name} can be hidden, not removed`, 2000);
  }, true);

  // ---- change detection needs a second LiDAR set: the panel asks for it, in the settings of the main LiDAR ----
  function compare() {
    toggle(true); const r = groups()[1][1].find(x => x.src && main(x)); if (r) sel = r.id; selSig = ''; paint(true);
    toast(INDEX || T ? 'Add a second LiDAR folder to see change' : 'Add your LiDAR first, then a second folder to compare', 3200);
    const b = $('cmpFolder'); if (b) { b.classList.remove('ask'); void b.offsetWidth; b.classList.add('ask'); }
  }
  addEventListener('change', e => {
    if (e.target !== base) return;
    if (base.value === 'chg' && !CHG.files?.length) { e.stopImmediatePropagation(); base.value = lastCol; compare(); }
    else if (base.value !== 'chg') lastCol = base.value;
  }, true);

  // ---- see-through in the 3D view. Layers are rebuilt as the ground changes, so new parts are faded when they appear. ----
  const HOLD = { sites: [overlay], contours: [contourGroup], ...AB_INFRA.groups }, seen = {};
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
    if (v) { LAYOUT.layers.paint(true); sig = selSig = ''; paint(true); } else { menu(false); shut(); live = false; }
  }
  $('tLidar').setAttribute('aria-expanded', false); $('tLidar').setAttribute('aria-controls', 'layers');
  setInterval(() => { if (open && !document.hidden) paint(); }, 500);
  return { get open() { return open; }, toggle, frame, compare, add: () => menu(true) };
})();

export { LAYERS };
