import 'sw/controls-ui';   // keeps the start-up order: this file runs right after controls-ui.js
import { $, PHONE, T, kick, overlay, esc, toast } from 'sw/core';
import { ll } from 'sw/map';
import { contourGroup } from 'sw/terrain-mesh';
import { CHG } from 'sw/change';
import { SITES, goSite, siteHidden, setFolderHidden } from 'sw/sites-3d';
import { LAYOUT } from 'sw/layout';
import { PINS } from 'sw/pins';
import { AB_INFRA } from 'sw/controls-ui';

// ======================================================================
//  LAYERS: the panel on the left, like Google Earth or Global Mapper. Hidden until the Layers button in the bar is
//  pressed. One list in four groups; the settings of the selected layer sit under the list. Phones keep the panel
//  that drops from the bar (layout.js). Both read the same rows, LAYOUT.layers.rows().
// ======================================================================
const LAYERS = (() => {
  if (PHONE) return { open: false, toggle() {}, frame() {} };
  const svg = (d, w = 1.6) => `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const EYE = svg('M2 10s3-5.2 8-5.2S18 10 18 10s-3 5.2-8 5.2S2 10 2 10z M10 7.8a2.2 2.2 0 1 0 .01 0z'), SHUT = svg('M2.5 9c2 2.8 4.5 4.2 7.5 4.2S15.5 11.8 17.5 9 M5 12.3l-1.5 2 M10 13.5V16 M15 12.3l1.5 2');
  const SYM = { point: 'M10 3.5a5 5 0 0 1 5 5c0 3.5-5 8-5 8s-5-4.5-5-8a5 5 0 0 1 5-5z', line: 'M2 14l5-7 5 5 6-7', area: 'M4 6l7-3 6 4-2 8-9 1z', grid: 'M2.5 4h15v12h-15z M10 4v12 M2.5 10h15', tri: 'M10 4l6.5 11.5h-13z', photo: 'M2.5 6h3l1.5-2h6l1.5 2h3v10h-15z M10 8.2a2.6 2.6 0 1 0 .01 0z', ground: 'M2 15l5-8 4 5.5 2.5-3.5L18 15z', folder: 'M3 5.5h5l1.5 2H17V15H3z' };
  const el = document.createElement('aside');
  el.id = 'layers'; el.className = 'hidden'; el.setAttribute('aria-label', 'Layers');
  el.innerHTML = `<div class="lyTop"><input type="search" id="lyQ" placeholder="Find a layer or site" aria-label="Find a layer or site" autocomplete="off">
      <button type="button" class="gb" id="lyAdd" aria-haspopup="true" aria-expanded="false">Add</button></div>
    <div id="lyMenu" class="hidden"></div><div id="lyRe"></div>
    <div id="lyList"></div><section id="lySel" aria-label="Selected layer"></section>`;
  document.body.appendChild(el);
  $('lyRe').appendChild($('reopen'));                        // "Reopen last folder" shows itself when the browser needs a click
  const ADD = [['openFolder', 'LiDAR folder'], ['openFiles', 'LiDAR files'], ['openKmz', 'Sites: KMZ, CSV or Excel'], ['phOpen', 'Photo folder'], ['inLoad', 'Instruments CSV']];
  $('lyMenu').innerHTML = ADD.map(([id, t]) => `<button type="button" data-go="${id}">${t}</button>`).join('') + '<p>Or drop files anywhere. They stay on your device.</p>';
  const menu = v => { $('lyMenu').classList.toggle('hidden', !v); $('lyAdd').setAttribute('aria-expanded', v); };
  $('lyAdd').onclick = e => { e.currentTarget.blur(); menu($('lyMenu').classList.contains('hidden')); };
  $('lyMenu').onclick = e => { const b = e.target.closest('[data-go]'); if (b) { menu(false); $(b.dataset.go).click(); } };
  addEventListener('pointerdown', e => { if (!e.target.closest('#lyMenu,#lyAdd')) menu(false); });
  addEventListener('keydown', e => {                          // Esc closes the menu, and only the menu
    if (e.key === 'Escape' && !$('lyMenu').classList.contains('hidden')) { menu(false); e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // Tab moves through the panel here (elsewhere it opens the top-down map), and Space or Enter press a button without also making you jump
  el.addEventListener('keydown', e => { if (e.key === 'Tab' || e.target.closest('button') && (e.key === ' ' || e.key === 'Enter')) e.stopPropagation(); });
  for (const k of ['keydown', 'keyup']) $('lyQ').addEventListener(k, e => e.stopPropagation());   // typing is not driving

  let open = false, sel = 'ground', q = '', sig = '', selSig = '', unfolded = false, lastCont = '2', lastCol = 'hill';
  const base = $('colour'), cont = $('contours'), fades = {};
  const text = s => s.options[s.selectedIndex]?.textContent || '';
  const change = (s, v) => { s.value = v; s.dispatchEvent(new Event('change')); };

  // ---- rows ----
  function groups() {
    const R = LAYOUT.layers.rows(), by = id => R.find(r => r.id === id), ab = AB_INFRA.state, mine = [], out = [];
    const st = by('sites');
    if (st) {
      const F = new Map(); for (const s of SITES) F.set(s.folder || '', (F.get(s.folder || '') || 0) + 1);
      mine.push({ id: 'sites', name: 'Sites', sub: String(SITES.length), sym: 'point', col: st.col, eye: st.eye, folds: F.size > 1 });
      if (F.size > 1 && unfolded) for (const [f, n] of F) mine.push({ id: 'f:' + f, name: f || 'No folder', sub: String(n), sym: 'folder', col: '#9fb0ba', eye: !siteHidden({ folder: f }), kid: true, off: !st.eye });
    }
    if (by('instr')) mine.push({ id: 'instr', name: by('instr').name, sub: by('instr').sub.split(' ')[0], sym: 'tri', col: '#5cc968', eye: by('instr').eye });
    if (by('photos')) mine.push({ id: 'photos', name: 'Photos', sub: by('photos').sub.split(' ')[0], sym: 'photo', col: by('photos').col, eye: by('photos').eye });
    if (PINS.list.length) mine.push({ id: 'pins', name: 'Dropped pins', sub: String(PINS.list.length), sym: 'point', col: '#f2c300', eye: PINS.visible });
    out.push(['My data', mine, 'Nothing here yet. Press Add, or drop a file.']);
    const lid = R.filter(r => r.id.startsWith('ep_') || r.id === 'pri' || r.id === 'cmp').map(r => ({ id: r.id, name: r.name, sub: r.badge === 'Primary' ? 'main' : r.badge ? r.badge.toLowerCase() : r.id === 'cmp' ? 'compare' : '', sym: 'grid', col: r.col, src: r, off: r.muted }));
    if (CHG.files?.length) lid.push({ id: 'change', name: 'Change', sub: '', sym: 'area', col: '#ff9f6b', eye: base.value === 'chg' });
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
    if (!open) return;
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
        const vis = find ? rows.filter(r => has(r.name)) : rows, eyes = rows.filter(r => r.eye !== undefined && !r.kid), on = eyes.filter(r => r.eye).length;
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
    const s = JSON.stringify([sel, r, base.value, cont.value, onMap]);
    if (s === selSig || box.contains(document.activeElement) && document.activeElement.matches('input,select') && selSig.startsWith(`["${sel}"`)) return;
    selSig = s;
    park.append(LAYOUT.layers.change, LAYOUT.layers.infra);
    const src = r.src, isL = !!src, acts = [];
    if (isL) { if (src.zoom) acts.push(act('zoom', 'Go to')); if (src.use) acts.push(act('use', 'Use as main')); acts.push(act('export', 'Export')); if (src.rm) acts.push(act('rm', 'Remove')); }
    if (['sites', 'instr', 'photos'].includes(sel)) acts.push(act('zoom', 'Go to'), act('list', 'Open list'));
    if (sel === 'sites') acts.push(act('export', 'Export'));
    if (['sites', 'instr', 'photos'].includes(sel)) acts.push(act('rm', 'Remove'));
    if (sel === 'pins') acts.push(act('list', 'Open list'), act('export', 'Export KMZ'));
    if (sel.startsWith('f:')) acts.push(act('zoom', 'Go to'));
    const pick = (from, id, label) => `<label class="lyF"><span>${label}</span><select id="${id}">${[...from.options].map(o => `<option value="${o.value}"${o.value === from.value ? ' selected' : ''}>${esc(o.textContent)}</option>`).join('')}</select></label>`;
    box.innerHTML = `<div class="lyHd"><b title="${esc(r.name)}">${esc(sel === 'ground' ? 'Ground colour' : r.name)}</b><span>${r.eye === undefined ? '' : r.eye ? 'Showing' : 'Hidden'}</span></div>` +
      (sel === 'ground' ? pick(base, 'lyCol', 'Colour by') : '') + (sel === 'contours' ? pick(cont, 'lyCont', 'Every') : '') +
      (canFade ? `<label class="lyF"><span>See-through</span><input type="range" id="lyFade" min="0" max="90" step="5" value="${Math.round(fade * 100)}"><output>${Math.round(fade * 100)}%</output></label>` : '') +
      (acts.length ? `<div class="lyActs">${acts.join('')}</div>` : '');
    if (isL || sel === 'change') box.appendChild(LAYOUT.layers.change);
    if (sel === 'pipes' || sel === 'water') { LAYOUT.layers.infra.dataset.for = sel; box.appendChild(LAYOUT.layers.infra); }
    const f = $('lyFade'); if (f) f.style.setProperty('--fill', f.value / 90 * 100 + '%');
  }
  box.addEventListener('change', e => {
    if (e.target.id === 'lyCol') change(base, e.target.value);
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
    if (a === 'zoom' && sel.startsWith('f:')) LAYOUT.layers.fit(SITES.filter(s => (s.folder || '') === sel.slice(2)).flatMap(s => [ll(s.box[0], s.box[1]), ll(s.box[2], s.box[3])]));
    else if (a === 'list') { LAYOUT.show(sel === 'photos' ? 'photos' : 'sites'); const t = { sites: 'sitesSec', pins: 'pinsSec', instr: 'instrSec' }[sel]; if (t) document.querySelector(`.stabs [data-t="${t}"]`)?.click(); }
    else if (a === 'export') $(sel === 'pins' ? 'pinKmz' : sel === 'sites' ? 'convSites' : 'convOpen').click();
    else LAYOUT.layers.act(sel, a);
    setTimeout(() => paint(true), 0);
  });
  $('lyList').addEventListener('click', e => {
    const b = e.target.closest('button'), k = b?.dataset.k; if (!k) return;
    if (e.detail) b.blur();                                   // a mouse click gives the keys back to walking and driving
    const id = k.slice(2);
    if (k === 'fold') unfolded = !unfolded;
    else if (k.startsWith('n:')) sel = id;
    else if (k.startsWith('e:')) { const r = groups().flatMap(g => g[1]).find(x => x.id === id); if (r) setEye(id, !r.eye); }
    else if (k.startsWith('s:')) { const x = SITES[+id]; setEye('sites', true); if (siteHidden(x)) setFolderHidden(x.folder || '', false); goSite(x); }
    else if (k.startsWith('g:')) { const rows = groups().find(g => g[0] === id)[1].filter(r => r.eye !== undefined && !r.kid), any = rows.some(r => r.eye); for (const r of rows) setEye(r.id, !any); }
    paint(true);
  });
  $('lyQ').oninput = e => { q = e.target.value; paint(true); };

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
    if (v) { LAYOUT.layers.paint(true); sig = selSig = ''; paint(true); } else menu(false);
  }
  $('tLidar').setAttribute('aria-expanded', false); $('tLidar').setAttribute('aria-controls', 'layers');
  setInterval(() => { if (open && !document.hidden) paint(); }, 500);
  return { get open() { return open; }, toggle, frame };
})();

export { LAYERS };
