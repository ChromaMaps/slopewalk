import 'sw/controls-ui';   // keeps the start-up order: this file runs right after controls-ui.js
import { $, PHONE, T, WORK_EPSG, kick, renderer, orbit, esc, toast, busy, tick } from 'sw/core';
import { ll, map, drawMini } from 'sw/map';
import { pick } from 'sw/view';
import { contourGroup } from 'sw/terrain-mesh';
import { CHG } from 'sw/change';
import { SITES, goSite, siteHidden, siteColor, groupSites, SETS, SET_COLORS, putSet, freeName, hideSets, hideFolder, fadeSet } from 'sw/sites-3d';
import { LAYOUT } from 'sw/layout';
import { PINS } from 'sw/pins';
import { AB_INFRA, SITES_UI } from 'sw/controls-ui';
import { INDEX, EPOCHS } from 'sw/tiles';
import { INSTR } from 'sw/instruments';
import { PHOTOS } from 'sw/photos';
import { CONVERT } from 'sw/start';
import { ATTR } from 'sw/attr';
import { SHAPES } from 'sw/shapes';
import { PACK } from 'sw/package';

// ======================================================================
//  LAYERS: the panel on the left, like Google Earth or Global Mapper. Hidden until the Layers button in the bar is
//  pressed. One list in four groups; the settings of the selected layer sit under the list. Phones keep the panel
//  that drops from the bar (layout.js). Both read the same rows, LAYOUT.layers.rows().
// ======================================================================
const LAYERS = (() => {
  if (PHONE) return { open: false, toggle() {}, frame() {}, compare() {}, add() {}, target: '' };
  const svg = (d, w = 1.6) => `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const EYE = svg('M2 10s3-5.2 8-5.2S18 10 18 10s-3 5.2-8 5.2S2 10 2 10z M10 7.8a2.2 2.2 0 1 0 .01 0z'), SHUT = svg('M2.5 9c2 2.8 4.5 4.2 7.5 4.2S15.5 11.8 17.5 9 M5 12.3l-1.5 2 M10 13.5V16 M15 12.3l1.5 2');
  const SYM = { point: 'M10 3.5a5 5 0 0 1 5 5c0 3.5-5 8-5 8s-5-4.5-5-8a5 5 0 0 1 5-5z', line: 'M2 14l5-7 5 5 6-7', area: 'M4 6l7-3 6 4-2 8-9 1z', grid: 'M2.5 4h15v12h-15z M10 4v12 M2.5 10h15', tri: 'M10 4l6.5 11.5h-13z', photo: 'M2.5 6h3l1.5-2h6l1.5 2h3v10h-15z M10 8.2a2.6 2.6 0 1 0 .01 0z', ground: 'M2 15l5-8 4 5.5 2.5-3.5L18 15z', folder: 'M3 5.5h5l1.5 2H17V15H3z' };
  const el = document.createElement('aside');
  el.id = 'layers'; el.className = 'hidden'; el.setAttribute('aria-label', 'Layers');
  el.innerHTML = `<div class="lyTop"><input type="search" id="lyQ" placeholder="Find a layer or site" aria-label="Find a layer or site" autocomplete="off">
      <button type="button" class="gb" id="lyAdd" aria-haspopup="true" aria-expanded="false">Add</button>
      <button type="button" class="gb" id="lyTool" aria-haspopup="true" aria-expanded="false">Tools</button></div>
    <div id="lyMenu" class="hidden"></div><div id="lyTools" class="hidden"></div><div id="lyRe"></div>
    <div id="lyList"></div><div id="lyUndo" class="hidden" role="status"><span></span><button type="button">Undo</button></div><section id="lySel" aria-label="Selected layer"></section>`;
  document.body.appendChild(el);
  $('lyRe').appendChild($('reopen'));                        // "Reopen last folder" shows itself when the browser needs a click
  const ADD = [['pack', 'SlopeWalk package'], ['openFolder', 'LiDAR folder'], ['openFiles', 'LiDAR files'], ['openKmz', 'Sites: KMZ, SHP, DXF, Excel'], ['phOpen', 'Photo folder'], ['inLoad', 'Instruments CSV']];
  $('lyMenu').innerHTML = ADD.map(([id, t]) => `<button type="button" data-go="${id}">${t}</button>`).join('') + '<p>Or drop files anywhere. They stay on your device.</p>';
  const menu = v => { $('lyMenu').classList.toggle('hidden', !v); $('lyAdd').setAttribute('aria-expanded', v); };
  $('lyAdd').onclick = e => { e.currentTarget.blur(); menu($('lyMenu').classList.contains('hidden')); };
  $('lyMenu').onclick = e => { const b = e.target.closest('[data-go]'); if (b) { menu(false); const id = b.dataset.go; if (id === 'pack') return PACK.pick(); $(id === 'openKmz' && SITES.length ? 'appendSiteBtn' : id).click(); } };   // more sites are added to what is there
  // Tools: Draw and Make map put their buttons here (shapes.js, mapmaker.js), so the map itself stays clear
  const tools = v => { $('lyTools').classList.toggle('hidden', !v); $('lyTool').setAttribute('aria-expanded', v); };
  $('lyTool').onclick = e => { e.currentTarget.blur(); menu(false); tools($('lyTools').classList.contains('hidden')); };
  $('lyTools').addEventListener('click', e => { if (e.target.closest('button')) tools(false); });
  addEventListener('pointerdown', e => { if (!e.target.closest('#lyMenu,#lyAdd')) menu(false); if (!e.target.closest('#lyTools,#lyTool')) tools(false); });
  addEventListener('keydown', e => {                          // Esc closes the menu, and only the menu
    if (e.key === 'Escape' && !($('lyMenu').classList.contains('hidden') && $('lyTools').classList.contains('hidden'))) { menu(false); tools(false); e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // Tab moves through the panel here (elsewhere it opens the top-down map), and Space or Enter press a button without also making you jump
  el.addEventListener('keydown', e => { if (e.key === 'Tab' || e.target.closest('button') && (e.key === ' ' || e.key === 'Enter')) e.stopPropagation(); });
  for (const k of ['keydown', 'keyup']) $('lyQ').addEventListener(k, e => e.stopPropagation());   // typing is not driving

  let open = false, sel = 'ground', q = '', sig = '', selSig = '', opened = new Set(), clicked = 0, lastCont = '2', lastCol = 'hill';
  let lastBg = 'hrdem', live = false, naming = '';      // live: the panel was the last thing used, so Delete and F2 are meant for it
  const base = $('colour'), bg = $('lidBg'), cont = $('contours'), fades = {};
  const text = s => s.options[s.selectedIndex]?.textContent || '';
  const change = (s, v) => { s.value = v; s.dispatchEvent(new Event('change')); };

  // A long name keeps its end: photos and files often differ only there
  const nameOf = n => `<span class="nm" title="${esc(n)}">` + (n.length > 24 ? `<span>${esc(n.slice(0, -12))}</span><span>${esc(n.slice(-12))}</span>` : esc(n)) + '</span>';

  // ---- rows ----
  function groups() {
    const R = LAYOUT.layers.rows(), by = id => R.find(r => r.id === id), ab = AB_INFRA.state, mine = [], out = [];
    const bySet = groupSites();
    for (const k of SETS) {                                    // one row for each file, its folders below it
      const list = bySet.get(k.id) || [], F = new Map(), id = 'k:' + k.id; let pt = 0, ln = 0;
      for (const x of list) { F.set(x.folder || '', (F.get(x.folder || '') || 0) + 1); if (x.kind === 'point') pt++; else if (x.kind === 'line') ln++; }
      const sym = pt * 2 >= list.length ? 'point' : ln * 2 >= list.length ? 'line' : 'area';
      mine.push({ id, name: k.name, sub: String(list.length), sym, col: k.color || { point: '#3aa0e0', line: '#e8603c', area: '#4fd1c5' }[sym], eye: !k.hide, folds: F.size > 1, drag: SETS.length > 1 });
      if (F.size > 1 && opened.has(id)) for (const [f, n] of F) mine.push({ id: `f:${k.id}/${f}`, name: f || 'No folder', sub: String(n), sym: 'folder', col: '#9fb0ba', eye: !k.off.has(f), kid: 1, off: k.hide });
    }
    if (by('instr')) mine.push({ id: 'instr', name: by('instr').name, sub: by('instr').sub.split(' ')[0], sym: 'tri', col: '#5cc968', eye: by('instr').eye });
    if (PHOTOS.list.length) photoRows(mine);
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
  function setEye(id, v) {
    const now = groups().flatMap(g => g[1]).find(r => r.id === id)?.eye;
    if (now === undefined || now === v) return;
    if (id.startsWith('k:')) hideSets([id.slice(2)], !v);
    else if (fold(id)) hideFolder(...parts(id), !v);
    else if (id.startsWith('y:')) PHOTOS.hideYear(id.slice(2), !v);
    else if (id.startsWith('h:')) PHOTOS.hideGroup(id.slice(2), !v);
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
    if (!open || naming || carry) return;
    if (base.value !== 'chg') lastCol = base.value;             // Change off goes back to the colour you had
    const G = groups(), s = JSON.stringify([G, sel, q, [...opened]]);
    if (!G.some(g => g[1].some(r => r.id === sel))) sel = 'ground';
    if (force || s !== sig) {
      sig = s;
      const held = document.activeElement?.closest?.('#lyList button')?.dataset.k, find = q.trim().toLowerCase(), has = t => t.toLowerCase().includes(find);
      const row = r => r.more ? `<p class="lyNone kid${r.kid}">${r.more}</p>` : `<div class="lyRow${r.id === sel ? ' sel' : ''}${r.eye === false || r.off ? ' off' : ''}${r.kid ? ' kid kid' + r.kid : ''}${r.drag ? ' drag' : ''}">` +
        (r.folds ? `<button type="button" class="lyFold" data-k="o:${esc(r.id)}" aria-expanded="${opened.has(r.id)}" aria-label="Open ${esc(r.name)}">${svg(opened.has(r.id) ? 'M5 8l5 5 5-5' : 'M8 5l5 5-5 5', 1.9)}</button>` : '') +
        `<button type="button" class="lyName" data-k="n:${esc(r.id)}" aria-pressed="${r.id === sel}"><i style="color:${r.col}">${svg(SYM[r.sym], 1.8)}</i>${nameOf(r.name)}<span class="sb">${esc(r.sub)}</span></button>` +
        (r.eye === undefined ? '' : `<button type="button" class="lyEye" data-k="e:${esc(r.id)}" aria-pressed="${!!r.eye}" aria-label="Show ${esc(r.name)}" title="${r.eye ? 'Hide' : 'Show'}">${r.eye ? EYE : SHUT}</button>`) + '</div>';
      let html = '';
      for (const [name, rows, empty] of G) {
        const vis = find ? rows.filter(r => !r.more && has(r.name + (r.id.startsWith('k:') ? ' sites' : ''))) : rows, eyes = rows.filter(r => r.eye !== undefined && !r.kid && r.id !== 'outside'), on = eyes.filter(r => r.eye).length;
        if (find && !vis.length) continue;
        html += `<div class="lyGrp"><h3>${name}</h3>${eyes.length > 1 ? `<button type="button" data-k="g:${name}" title="${on ? 'Hide' : 'Show'} all" aria-label="${on ? 'Hide' : 'Show'} all in ${name}">${on} of ${eyes.length}</button>` : ''}</div>` + (vis.length ? vis.map(row).join('') : `<p class="lyNone">${empty}</p>`);
      }
      if (find) {
        const hit = SITES.filter(x => has(x.name + ' ' + (x.id || ''))).slice(0, 8);
        if (hit.length) html += '<div class="lyGrp"><h3>Go to a site</h3></div>' + hit.map(x => `<div class="lyRow"><button type="button" class="lyName" data-k="s:${SITES.indexOf(x)}"><i style="color:${siteColor(x) || '#3aa0e0'}">${svg(SYM.point, 1.8)}</i><span class="nm">${esc(x.name)}</span><span class="sb">${esc(x.folder || '')}</span></button></div>`).join('');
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
  function detail(G) {
    const r = G.flatMap(g => g[1]).find(x => x.id === sel); if (!r) return;
    const set = setOfRow(sel), pho = photoOf(sel), fade = set ? 1 - set.fade : sel === 'change' ? 1 - (CHG.opacity ?? .9) : 1 - (fades[sel] ?? 1), onMap = document.body.classList.contains('bigmap'),
      canFade = !!set || sel === 'change' || !onMap && ['contours', 'pipes', 'water'].includes(sel);   // the flat map draws these itself, always solid
    const s = JSON.stringify([sel, r, base.value, cont.value, bg.value, onMap]);
    if (s === selSig || box.contains(document.activeElement) && document.activeElement.matches('input,select') && selSig.startsWith(`["${sel}"`)) return;
    selSig = s;
    park.append(LAYOUT.layers.change, LAYOUT.layers.infra);
    const isL = !!r.src, can = able(r), acts = [];
    if (can.show) acts.push(act('show', 'Open')); if (can.zoom) acts.push(act('zoom', 'Go to')); if (can.here) acts.push(act('here', 'Place in view')); if (can.table) acts.push(act('table', 'Table')); else if (can.list) acts.push(act('list', 'Open list')); if (can.use) acts.push(act('use', 'Use as main'));
    if (can.formats) acts.push(act('export', 'Export')); if (can.rm) acts.push(act('rm', 'Remove'));
    const pick = (from, id, label) => `<label class="lyF"><span>${label}</span><select id="${id}">${[...from.options].map(o => `<option value="${o.value}"${o.value === from.value ? ' selected' : ''}>${esc(o.textContent)}</option>`).join('')}</select></label>`;
    box.innerHTML = `<div class="lyHd"><b title="${esc(r.name)}">${esc(sel === 'ground' ? 'Ground colour' : r.name)}</b><span>${r.eye === undefined ? '' : r.eye ? 'Showing' : 'Hidden'}</span></div>` +
      (sel === 'ground' ? pick(base, 'lyCol', 'Colour by') : '') + (sel === 'outside' ? pick(bg, 'lyBg', 'Show') + '<p class="lyNote">Fills the space around your LiDAR on the 2D map.</p>' : '') + (sel === 'contours' ? pick(cont, 'lyCont', 'Every') : '') +
      (canFade ? `<label class="lyF"><span>See-through</span><input type="range" id="lyFade" min="0" max="90" step="5" value="${Math.round(fade * 100)}"><output>${Math.round(fade * 100)}%</output></label>` : '') +
      (set ? `<div class="lyF"><span>Colour</span><div class="lyCols" role="group" aria-label="Colour">${SET_COLORS.map((c, i) => `<button type="button" data-c="${c}" class="${c === set.color ? 'on' : ''}" style="--c:${c || 'conic-gradient(#3aa0e0 33%,#e8603c 0 66%,#4fd1c5 0)'}" title="${COLOR_NAMES[i]}" aria-label="${COLOR_NAMES[i]}"></button>`).join('')}</div></div>` : '') +
      (pho ? `<div class="lyPh"><img alt=""><p>${esc([pho.date && pho.date.slice(0, 16).replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3'), PHOTOS.located(pho) ? (pho.hand ? 'Placed by hand' : '') : 'No location. Drag it onto the ground or the map.'].filter(Boolean).join(' · '))}</p></div>` : '') +
      (acts.length ? `<div class="lyActs">${acts.join('')}</div>` : '');
    if (isL || sel === 'change') box.appendChild(LAYOUT.layers.change);
    if (sel === 'pipes' || sel === 'water') { LAYOUT.layers.infra.dataset.for = sel; box.appendChild(LAYOUT.layers.infra); }
    if (pho) { const im = box.querySelector('.lyPh img'); PHOTOS.thumb(pho).then(u => { im.src = u; }, () => im.remove()); }
    const f = $('lyFade'); if (f) f.style.setProperty('--fill', f.value / 90 * 100 + '%');
  }
  box.addEventListener('change', e => {
    if (e.target.id === 'lyCol') change(base, e.target.value);
    else if (e.target.id === 'lyBg') change(bg, e.target.value);
    else if (e.target.id === 'lyCont') change(cont, e.target.value);
    else if (e.target.id === 'lyFade' && setOfRow(sel)) { drawMini(); SITES_UI.saveSites(); }
    else if (e.target.id === 'lyFade' && sel === 'change') { CHG.opacity = 1 - e.target.value / 100; if (base.value === 'chg') change(base, 'chg'); }
    else return;
    e.target.blur(); selSig = ''; paint(true);
  });
  box.addEventListener('input', e => {
    if (e.target.id !== 'lyFade') return;
    e.target.nextElementSibling.textContent = e.target.value + '%';
    const set = setOfRow(sel);
    if (set) { set.fade = 1 - e.target.value / 100; fadeSet(set.id); }
    else if (sel !== 'change') { fades[sel] = 1 - e.target.value / 100; apply(sel, true); }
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
    else if (k.startsWith('v:')) { const p = PHOTOS.list.find(x => x.id === +id); if (p) PHOTOS.go(p); }
    else if (k.startsWith('n:')) {                             // the second click of a double-click opens a photo
      if (photoOf(id) && sel === id && e.timeStamp - clicked < 450) run(id, 'show');
      sel = id; clicked = e.timeStamp;
      if (isSites(id) && ATTR.follow(...(fold(id) ? parts(id) : [id.slice(2), null]))) live = true;      // an open table shows the layer you pick
    }
    else if (k.startsWith('e:')) { const r = groups().flatMap(g => g[1]).find(x => x.id === id); if (r) setEye(id, !r.eye); }
    else if (k.startsWith('s:')) { const x = SITES[+id]; if (siteHidden(x)) { setEye('k:' + x.set, true); hideFolder(x.set, x.folder || '', false); } goSite(x); }
    else if (k.startsWith('g:')) { const ks = (rows, v) => hideSets(rows.filter(r => r.id.startsWith('k:')).map(r => r.id.slice(2)), v); const rows = groups().find(g => g[0] === id)[1].filter(r => r.eye !== undefined && !r.kid && r.id !== 'outside'), any = rows.some(r => r.eye); ks(rows, any); for (const r of rows) if (!r.id.startsWith('k:')) setEye(r.id, !any); }
    paint(true);
  });
  $('lyQ').oninput = e => { q = e.target.value; paint(true); };

  // ---- what can be done with a layer. The buttons under the list, the right-click menu and the keys all use these. ----
  const rowOf = id => groups().flatMap(g => g[1]).find(r => r.id === id), main = r => r.src && r.src.badge !== 'Compare' && r.src.badge !== 'Standby' && r.id !== 'cmp';
  // Row names: k:layer of sites, f:layer/folder, y:year and h:folder of photos, p:one photo, ep_ and pri and cmp: LiDAR
  const COLOR_NAMES = ['By type', 'Orange', 'Purple', 'Green', 'Yellow', 'Red', 'Cyan', 'Pink'];
  function setOfRow(id) { return id.startsWith('k:') ? SETS.find(k => k.id === id.slice(2)) : null; }
  function photoOf(id) { return id.startsWith('p:') ? PHOTOS.list.find(p => p.id === +id.slice(2)) : null; }
  function fold(id) { return id.startsWith('f:'); }
  function parts(id) { const i = id.indexOf('/'); return [id.slice(2, i), id.slice(i + 1)]; }
  const isSites = id => id.startsWith('k:') || fold(id), isPhotos = id => id === 'photos' || /^[yhp]:/.test(id);
  const sitesOf = id => { if (!fold(id)) return SITES.filter(s => s.set === id.slice(2)); const [k, f] = parts(id); return SITES.filter(s => s.set === k && (s.folder || '') === f); };
  const photosOf = id => PHOTOS.list.filter(p => id === 'photos' || id === 'y:' + p.year && PHOTOS.located(p) || id === 'h:' + p.grp || id === 'p:' + p.id);
  function able(r) {
    const id = r.id, s = r.src, ph = photoOf(id), at = isPhotos(id) && photosOf(id).some(PHOTOS.located), k = SETS.indexOf(setOfRow(id));
    return { zoom: s ? !!s.zoom : id === 'instr' || isSites(id) || at, list: id === 'instr' || id === 'photos' || id === 'pins' || k >= 0, table: isSites(id), use: !!s?.use, name: isSites(id) || id.startsWith('ep_'),
      show: !!ph, here: !!ph && !PHOTOS.located(ph), off: !!ph?.hand, up: k > 0, down: k >= 0 && k < SETS.length - 1, color: k >= 0,
      formats: isSites(id) || id === 'pins' || !!s && main(r), rm: s ? !!s.rm : id === 'instr' || id === 'pins' || isSites(id) || isPhotos(id) };
  }
  function run(id, a) {
    const ph = photoOf(id);
    if (a === 'zoom' && isSites(id)) LAYOUT.layers.fit(sitesOf(id).flatMap(s => [ll(s.box[0], s.box[1]), ll(s.box[2], s.box[3])]));
    else if (a === 'zoom' && isPhotos(id)) LAYOUT.layers.fit(photosOf(id).filter(PHOTOS.located).map(p => [p.lat, p.lon]));
    else if (a === 'table') openTable(id);
    else if (a === 'show') PHOTOS.open(PHOTOS.list.indexOf(ph));
    else if (a === 'here') placeHere(ph);
    else if (a === 'off') { PHOTOS.moveTo(ph, null); reveal(ph); }
    else if (a === 'list') { LAYOUT.show(id === 'photos' ? 'photos' : 'sites'); const t = { pins: 'pinsSec', instr: 'instrSec' }[id] || (id !== 'photos' && 'sitesSec'); if (t) document.querySelector(`.stabs [data-t="${t}"]`)?.click(); }
    else if (a === 'rm') remove(id);
    else if (a === 'name') rename(id);
    else LAYOUT.layers.act(id, a);
    setTimeout(() => paint(true), 0);
  }
  function openTable(id) { ATTR.show(...(fold(id) ? parts(id) : [id.slice(2), null])); }
  function paintSet(k, c) { k.color = c; SITES_UI.changed(); selSig = ''; paint(true); }
  function moveSet(id, to) { const k = SETS.find(x => x.id === id); SETS.splice(SETS.indexOf(k), 1); SETS.splice(to, 0, k); SITES_UI.changed(); paint(true); }
  function placeHere(p) {                                      // the middle of what you are looking at
    const put = (lat, lon) => { PHOTOS.moveTo(p, lat, lon).then(() => paint(true)); reveal(p); };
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
  const scope = id => ({ list: sitesOf(id), name: fold(id) ? parts(id)[1] || 'No folder' : setOfRow(id).name });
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
  async function takeBack() { const u = undo; offer(); if (u) { await u(); toast('Put back', 1200); paint(true); } }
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
    if (isSites(id)) dropSites(sitesOf(id), r.name, id);
    else if (isPhotos(id)) { const g = photosOf(id); offer(id === 'photos' ? 'the photos' : r.name, PHOTOS.remove(g)); }
    else if (id === 'pins') offer('the pins', PINS.removeAll());
    else if (id === 'instr') { const t = INSTR.source, n = INSTR.name, v = INSTR.visible; LAYOUT.layers.act(id, 'rm'); offer(r.name, () => { INSTR.build(t, n, true); if (!v) INSTR.setVisible(false); }); }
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
    naming = id; inp.type = 'text'; inp.id = 'lyNew'; inp.value = fold(id) ? parts(id)[1] : r.name; inp.setAttribute('aria-label', 'New name'); inp.autocomplete = 'off';
    nm.replaceWith(inp); inp.focus(); inp.select();
    const end = keep => {
      if (!naming) return; naming = ''; const v = inp.value.trim();
      if (keep && v && v !== r.name) {
        if (id.startsWith('ep_')) EPOCHS.rename(+id.slice(3), v);
        else if (!fold(id)) { const k = setOfRow(id); k.name = freeName(v, k); SITES_UI.changed(); }
        else {
          const [k, f] = parts(id), off = SETS.find(x => x.id === k)?.off;
          if (v === f) ;
          else if (SITES.some(s => s.set === k && (s.folder || '') === v)) toast(`There is already a folder called “${v}”`, 2400);
          else { const mine = sitesOf(id); if (off.delete(f)) off.add(v); for (const s of mine) s.folder = v; SITES_UI.changed(); sel = `f:${k}/${v}`; }
        }
      }
      LAYOUT.layers.paint(true); selSig = ''; paint(true);
    };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); };
    inp.onkeyup = e => e.stopPropagation(); inp.onblur = () => end(true);
  }

  // ---- dragging: a layer of sites to another place in the list, a photo onto the ground or the map ----
  let carry = null;
  $('lyList').addEventListener('pointerdown', e => {
    const row = e.target.closest('.lyRow.drag'), id = row?.querySelector('[data-k^="n:"]')?.dataset.k.slice(2);
    if (!id || e.button || e.pointerType === 'touch' || e.target.closest('.lyEye,.lyFold')) return;
    const from = [e.clientX, e.clientY], set = setOfRow(id), ph = photoOf(id), ghost = document.createElement('div'), mark = document.createElement('div');
    let to = -1;
    ghost.className = 'lyGhost'; ghost.textContent = row.querySelector('.nm').textContent; mark.className = 'lyMark';
    const rows = () => [...$('lyList').querySelectorAll('[data-k^="n:k:"]')].map(b => b.closest('.lyRow'));
    const move = e => {
      if (!carry) { if (Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 6) return; carry = id; document.body.append(ghost); document.body.classList.add('lyCarry'); }
      ghost.style.transform = `translate(${e.clientX + 12}px,${e.clientY + 8}px)`;
      if (set) {
        const R = rows(); to = R.findIndex(x => { const b = x.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; }); if (to < 0) to = R.length;
        const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('#lyList'); if (!over) { to = -1; mark.remove(); }
        else if (to < R.length) R[to].before(mark); else { let l = R.at(-1); while (l.nextElementSibling?.matches('.kid')) l = l.nextElementSibling; l.after(mark); }
      }
    };
    const stop = () => { removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', stop, true); removeEventListener('keydown', esc_, true); ghost.remove(); mark.remove(); document.body.classList.remove('lyCarry'); carry = null; };
    const esc_ = e => { if (e.key === 'Escape' && carry) { e.stopImmediatePropagation(); e.preventDefault(); stop(); } };
    const up = e => {
      const did = carry; stop(); if (!did) return;
      const eat = x => { x.stopPropagation(); x.preventDefault(); }; addEventListener('click', eat, true); setTimeout(() => removeEventListener('click', eat, true), 0);      // the end of a drag is not a click
      if (set) { const at = SETS.indexOf(set); if (to >= 0 && to !== at && to !== at + 1) moveSet(set.id, to > at ? to - 1 : to); return; }
      const t = document.elementFromPoint(e.clientX, e.clientY); let where = null;
      if (t?.closest('#map')) { const p = map.mouseEventToLatLng(e); where = [p.lat, p.lng]; }
      else if (t === renderer.domElement || t?.closest('#view')) { const h = pick(e.clientX, e.clientY); if (h) where = ll(h.x + T.cx, T.cy - h.z); else toast('Drop it on the ground', 1600); }
      if (where) { sel = 'p:' + ph.id; PHOTOS.moveTo(ph, ...where).then(() => paint(true)); reveal(ph); toast(`Placed ${ph.name}`, 1600); }
      paint(true);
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
    if (can.show) m.push({ t: 'Open', go: () => run(id, 'show') });
    if (can.zoom) m.push({ t: 'Go to', go: () => run(id, 'zoom') });
    if (can.here) m.push({ t: 'Place in view', go: () => run(id, 'here') });
    if (can.off) m.push({ t: 'Take off the map', go: () => run(id, 'off') });
    if (can.table) m.push({ t: 'Attribute table', go: () => run(id, 'table') });
    if (can.list) m.push({ t: 'Open list', go: () => run(id, 'list') });
    if (can.use) m.push({ t: 'Use as main', go: () => run(id, 'use') });
    if (can.name) m.push({ t: 'Rename', key: 'F2', go: () => rename(id) });
    if (can.color) m.push({ t: 'Colour', sub: () => SET_COLORS.map((c, i) => ({ t: COLOR_NAMES[i], on: c === setOfRow(id).color, dot: c, go: () => paintSet(setOfRow(id), c) })) });
    if (can.up) m.push({ t: 'Move up', go: () => moveSet(id.slice(2), SETS.indexOf(setOfRow(id)) - 1) });
    if (can.down) m.push({ t: 'Move down', go: () => moveSet(id.slice(2), SETS.indexOf(setOfRow(id)) + 1) });
    if (id === 'ground') m.push({ t: 'Colour by', sub: () => radio(base, v => change(base, v)) });
    if (id === 'contours') m.push({ t: 'Every', sub: () => radio(cont, v => change(cont, v)) });
    if (id === 'outside') m.push({ t: 'Show', sub: () => radio(bg, v => change(bg, v)) });
    if (can.color) m.push({ hr: 1 }, { t: 'Draw in this layer', sub: () => [['point', 'Point'], ['line', 'Line'], ['area', 'Polygon']].map(([k, t]) => ({ t, go: () => SHAPES.start(k, id.slice(2)) })) }, { t: 'Crop to a polygon', go: () => SHAPES.start('crop', id.slice(2)) });
    if (id.startsWith('ep_')) m.push({ hr: 1 }, { t: 'Crop to a polygon', go: () => SHAPES.start('crop', id) }, { t: 'Save as package', go: () => PACK.ask(+id.slice(3)) });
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
    if (!open || !(here || live && (!f || f === document.body)) || e.repeat || f?.closest?.('input,textarea,select') ||      // the table and dialogs have keys of their own
      !(e.key === 'Delete' || e.key === 'F2' || undo && e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey))) return;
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
    if (v) { LAYOUT.layers.paint(true); sig = selSig = ''; paint(true); } else { menu(false); shut(); live = false; }
  }
  $('tLidar').setAttribute('aria-expanded', false); $('tLidar').setAttribute('aria-controls', 'layers');
  setInterval(() => { if (open && !document.hidden) paint(); }, 500);
  return { get open() { return open; }, toggle, frame, compare, add: () => menu(true), menu: popup, takeOut,
    exportMenu: (some, at, note) => popup([...(note ? [{ note }] : []), ...VEC.map(([fmt, t]) => ({ t, go: () => save('', fmt, some) }))], at, true),
    get target() { return !open ? '' : sel.startsWith('k:') ? sel.slice(2) : fold(sel) ? parts(sel)[0] : ''; } };       // the layer new sites go to
})();

export { LAYERS };
