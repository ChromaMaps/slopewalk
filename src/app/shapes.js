import 'sw/sync';   // keeps the start-up order: this file runs right after sync.js
import { $, PHONE, T, esc, toast, busy, tick } from 'sw/core';
import { ll, map, toggleBig, PIN, MAP_TOOL, refreshSiteLabelsOnMap } from 'sw/map';
import { SITES, SETS, selected, siteHidden, siteColor, PICKED, pickSites, addSet, putSet } from 'sw/sites-3d';
import { AB_INFRA, PROF2D, BOX2D, MEAS2D, ZBOX, SITES_UI } from 'sw/controls-ui';
import { CHG } from 'sw/change';
import { LAYERS } from 'sw/layers';
import { ATTR } from 'sw/attr';
import { EPOCHS } from 'sw/tiles';
import { PACK } from 'sw/package';
import { MAKER } from 'sw/mapmaker';
import { unpackGeom } from '../site-geom.js?v=6';

// ======================================================================
//  SHAPES: draw points, lines and areas on the 2D map, and split, combine or crop the ones there are. The Draw button
//  opens the bar. While it is open, a click on a shape selects it. Everything has Undo, and the files themselves never
//  change. The geometry is in src/shape-ops.js (lazy-loaded on first use). Not on phones.
// ======================================================================
const SHAPES = (() => {
  if (PHONE) return { on: false, tool: '', start() {}, close() {}, mapClick() {}, doubleClick() {}, siteClick() {}, menu() {} };
  let ops = null, opsP = null;
  const loadOps = () => opsP ||= import('../shape-ops.js').then(m => { ops = m; if (on) paint(); return m; });
  const box = document.createElement('div'); box.id = 'shapes'; box.className = 'box shFloat';
  const shIco = d => `<svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  box.innerHTML = `    <div class="shBar hidden" role="toolbar" aria-label="Draw and edit shapes">
      <span class="shGrip" title="Drag to move toolbar" aria-hidden="true">⋮⋮</span><button type="button" data-t="flip" title="Switch vertical / horizontal" aria-label="Switch vertical or horizontal">${shIco('<path d="M7 4v12M7 4L4.5 6.5M7 4l2.5 2.5M13 16V4M13 16l-2.5-2.5M13 16l2.5-2.5"/>')}</button><i></i>
      <button type="button" data-t="point" title="Draw point" aria-label="Point">${shIco('<circle cx="10" cy="8.5" r="3"/><path d="M10 17s5-4.7 5-8.5a5 5 0 1 0-10 0C5 12.3 10 17 10 17z"/>')}</button><button type="button" data-t="line" title="Draw line" aria-label="Line">${shIco('<path d="M3.5 15.5l4.5-6 4 3 4.5-7"/><circle cx="3.5" cy="15.5" r="1.4" fill="currentColor"/><circle cx="8" cy="9.5" r="1.4" fill="currentColor"/><circle cx="12" cy="12.5" r="1.4" fill="currentColor"/><circle cx="16.5" cy="5.5" r="1.4" fill="currentColor"/>')}</button><button type="button" data-t="area" title="Draw polygon" aria-label="Polygon">${shIco('<path d="M4 7l6-3.5 6.5 3.5-2 8.5-8.5 1z"/>')}</button><i></i>
      <button type="button" data-t="edit" title="Edit / Move feature" aria-label="Edit or move">${shIco('<path d="M10 3v14M3 10h14M10 3l-2 2M10 3l2 2M10 17l-2-2M10 17l2-2M3 10l2-2M3 10l2 2M17 10l-2-2M17 10l-2 2"/>')}</button><button type="button" data-t="select" title="Select features by polygon" aria-label="Polygon select">${shIco('<path d="M4.5 6.5l5-3 6 3-1.5 6.5-7 1.5z" stroke-dasharray="2.5 2"/><path d="M11.5 11.5l5.5 2.2-2.4.9-.9 2.4z" fill="currentColor" stroke="none"/>')}</button><button type="button" data-t="buffer" title="Create buffer zone around selected" aria-label="Buffer zone">${shIco('<circle cx="10" cy="10" r="7" stroke-dasharray="2.5 2"/><circle cx="10" cy="10" r="3"/>')}</button><button type="button" data-t="split" title="Split line or polygon" aria-label="Split">${shIco('<circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="14" r="2.2"/><path d="M7.8 7.4L16.5 14M7.8 12.6L16.5 6"/>')}</button><button type="button" data-t="combine" title="Combine selected shapes" aria-label="Combine">${shIco('<rect x="3.5" y="4.5" width="8" height="8" rx="1.5"/><rect x="8.5" y="7.5" width="8" height="8" rx="1.5"/>')}</button><button type="button" data-t="crop" title="Crop layer to polygon" aria-label="Crop" aria-haspopup="true">${shIco('<path d="M6 3v11h11M3 6h11v11"/>')}</button><i></i>
      <button type="button" data-t="delete" title="Delete selected" aria-label="Delete">${shIco('<path d="M4.5 6h11M8 6V4.5h4V6M6 6l.7 10h6.6L14 6"/>')}</button><button type="button" data-t="undo" title="Undo (Ctrl+Z)" aria-label="Undo">${shIco('<path d="M6.5 7.5H3.5v-3"/><path d="M4 7.5a6.5 6.5 0 1 1 1 7.2"/>')}</button><button type="button" data-t="done" title="Close Draw bar (Esc)" aria-label="Done">${shIco('<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>')}</button>
      <p class="shHint" role="status"></p></div>`;
  ($('mapOv') || document.body).appendChild(box);
  // Vertical / horizontal toggle + draggable floating dock (defaults vertical on right edge)
  let vert = true; try { if (localStorage.getItem('sw.shVert') === '0') vert = false; } catch (e) {}
  const applyVert = () => { box.classList.toggle('vert', vert); };
  applyVert();
  function clampBox() {
    if (!box.style.left) return;
    const r = box.getBoundingClientRect();
    const x = Math.max(8, Math.min(innerWidth - Math.max(44, r.width) - 8, parseFloat(box.style.left) || 8));
    const y = Math.max(66, Math.min(innerHeight - Math.max(44, r.height) - 8, parseFloat(box.style.top) || 120));
    box.style.left = x + 'px'; box.style.top = y + 'px'; box.style.right = 'auto';
  }
  try {
    const p = JSON.parse(localStorage.getItem('sw.shPos') || 'null');
    if (p && isFinite(p.x) && isFinite(p.y)) { box.style.left = p.x + 'px'; box.style.top = p.y + 'px'; box.style.right = 'auto'; }
  } catch (e) {}
  addEventListener('resize', clampBox);
  const grip = box.querySelector('.shGrip');
  grip.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const r = box.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
    grip.setPointerCapture(e.pointerId);
    const move = ev => {
      const x = Math.max(8, Math.min(innerWidth - r.width - 8, ev.clientX - ox));
      const y = Math.max(66, Math.min(innerHeight - r.height - 8, ev.clientY - oy));
      box.style.left = x + 'px'; box.style.top = y + 'px'; box.style.right = 'auto';
    };
    const up = ev => {
      grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
      try { localStorage.setItem('sw.shPos', JSON.stringify({ x: Math.round(parseFloat(box.style.left)), y: Math.round(parseFloat(box.style.top)) })); } catch (err) {}
    };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
  });
  const openB = document.createElement('button'); openB.type = 'button'; openB.id = 'shOpen'; openB.className = 'gb'; openB.textContent = 'Draw'; openB.title = 'Draw and edit points, lines and polygons'; openB.setAttribute('aria-pressed', 'false'); document.querySelector('#layers .lyTop').appendChild(openB);      // at the top of the Layers panel
  const bar = box.querySelector('.shBar'), hint = box.querySelector('.shHint'), btn = t => bar.querySelector(`[data-t="${t}"]`), pane = map.getContainer();
  let on = false, tool = '', pts = [], cursor = null, goal = null, crop = null, editSite = null;     // goal: the layer new shapes go to; crop: { name, sites }; editSite: site being reshaped/moved
  const undo = [];                                             // ways back, newest last
  const accColor = () => getComputedStyle(document.documentElement).getPropertyValue('--acc').trim() || '#4fd1c5';
  const drawColor = () => target()?.color || accColor();
  const LINE = { color: '#4fd1c5', weight: 2.5, interactive: false }, draft = L.layerGroup(), editLayer = L.layerGroup();
  const path = L.polyline([], LINE), next = L.polyline([], { ...LINE, dashArray: '5 6', weight: 2 }), fill = L.polygon([], { stroke: false, fillColor: '#4fd1c5', fillOpacity: .16, interactive: false });

  // ---- what is selected: the same selection as the attribute table ----
  const live = s => SITES[s.i] === s && !siteHidden(s);
  const picks = () => (PICKED.size ? [...PICKED] : selected ? [selected] : []).filter(live);      // in the order they were clicked
  function choose(list) { if (SITES_UI.editing) SITES_UI.closeEditor(); pickSites(list); }
  function clear() { if (selected) pickSites([selected]); choose([]); }

  // ---- the bar ----
  const others = () => AB_INFRA.identifyArmed || MEAS2D.armed || PROF2D.armed || BOX2D.busy || MAP_TOOL.isOpen3D;
  function quiet() {                                           // one tool at a time
    MAP_TOOL.set('pan', true);
    if (AB_INFRA.identifyArmed) AB_INFRA.setIdentify(false);
    if (CHG.armed) CHG.arm(false);
    for (const t of [MEAS2D, PROF2D, ZBOX, BOX2D]) if (t.armed || t.open || t.hasBox) t.cancel();
    SITES_UI.cancelModes(); PIN.hide();
  }
  let shPoll = 0, shOpenT = 0;
  function toggle(v = !on) {
    clearTimeout(shOpenT); shOpenT = 0;
    const was3d = v && !document.body.classList.contains('bigmap');
    if (was3d) toggleBig(true);
    if (v && !document.body.classList.contains('bigmap')) return;            // a guest in a room has no map
    on = v; document.body.classList.toggle('shOpen', v); openB.setAttribute('aria-pressed', v); bar.classList.toggle('hidden', !v); arm('');
    if (v) {
      loadOps(); MAKER.close(); quiet();
      const showBox = () => { if (!on) return; box.classList.add('on'); requestAnimationFrame(clampBox); };
      if (was3d) shOpenT = setTimeout(showBox, 130); else showBox();
      if (!shPoll) shPoll = setInterval(() => { if (on && !document.hidden) { if (!document.body.classList.contains('bigmap')) toggle(false); else paint(); } }, 400);
    } else { box.classList.remove('on'); clearInterval(shPoll); shPoll = 0; clear(); goal = null; }
  }
  function arm(t) {
    tool = t; pts = []; cursor = null; if (t !== 'crop') crop = null;
    clearEdit();
    pane.classList.toggle('shDraw', !!t && t !== 'edit'); map.removeLayer(draft); draft.clearLayers();
    if (map.doubleClickZoom) { if (t && t !== 'edit') map.doubleClickZoom.disable(); else if (!MAP_TOOL.isOpen3D) map.doubleClickZoom.enable(); }
    if (t && t !== 'edit') { quiet(); if (SITES_UI.editing) SITES_UI.closeEditor(); draft.addTo(map); for (const l of [fill, path, next]) { l.setLatLngs([]); draft.addLayer(l); } }
    if (t === 'edit') { quiet(); if (SITES_UI.editing) SITES_UI.closeEditor(); const p = picks(); if (p.length === 1) startEdit(p[0]); }
    paint();
  }
  const target = () => SETS.find(k => k.id === (goal || LAYERS.target)) || SETS.find(k => k.name === 'Drawings');
  const len = m => m < 1000 ? `${m.toFixed(m < 100 ? 1 : 0)} m` : `${(m / 1000).toFixed(2)} km`, sq = m => m < 10000 ? `${Math.round(m).toLocaleString()} m²` : `${(m / 10000).toFixed(2)} ha`;
  function words() {
    const into = `Goes to the layer “${target()?.name || 'Drawings'}”.`, n = pts.length;
    if (tool === 'edit') {
      if (!editSite || !live(editSite)) return 'Click a point, line or polygon to move it or edit its corners.';
      return editSite.kind === 'point'
        ? `Editing “${short(editSite.name)}”. Drag the handle to move it.`
        : `Editing “${short(editSite.name)}”. Drag corners, drag midpoints to add, right-click a corner to remove, or drag ✥ to move the whole shape.`;
    }
    if (tool === 'point') return `Click where the point goes. ${into}`;
    if (tool === 'line' || tool === 'split') {
      if (n) { const all = cursor ? [...pts, cursor] : pts; return `${ops ? len(ops.size(all)) + '. ' : ''}${n > 1 ? 'Double-click or press Enter to finish.' : 'Click the next corner.'}`; }
      const p = tool === 'split' && picks().length; return tool === 'line' ? `Click to start the line. ${into}` : `Draw a line across ${p ? (p > 1 ? `the ${p} selected shapes` : `“${short(picks()[0].name)}”`) : 'the lines or polygons to split'}.`;
    }
    if (tool) { const all = cursor && n ? [...pts, cursor] : pts; if (n) return `${ops && all.length > 2 ? sq(ops.size(all, true)) + '. ' : ''}${n > 2 ? 'Double-click or press Enter to finish.' : 'Click the next corner.'}`; return tool === 'select' ? 'Draw a polygon around features to select (Shift+Enter to add).' : tool === 'crop' ? `Draw around what to keep of ${crop.name}.` : `Click the corners of the polygon. ${into}`; }
    const p = picks(); return p.length ? `${p.length === 1 ? `“${short(p[0].name)}” is` : p.length + ' are'} selected. Shift+click adds more.` : '';
  }
  const short = n => n.length > 32 ? n.slice(0, 20) + '…' + n.slice(-10) : n;
  let last = '';
  function paint() {
    if (!on) return;
    const n = picks().length, h = words(); if (h !== last) hint.textContent = last = h;
    hint.classList.toggle('empty', !tool && !n);
    for (const b of bar.querySelectorAll('[data-t]')) b.classList.toggle('on', b.dataset.t === tool);
    btn('edit').disabled = !SITES.length; btn('select').disabled = !SITES.length; btn('buffer').disabled = !n; btn('combine').disabled = n < 2; btn('delete').disabled = !n; btn('undo').disabled = !undo.length && !pts.length; btn('split').disabled = !SITES.length; btn('crop').disabled = !SITES.length && !EPOCHS.list.length;
  }
  btn('edit').title = 'Move a point, line or polygon, or drag its corners'; btn('select').title = 'Draw a polygon to select features inside it'; btn('buffer').title = 'Create buffer zone around selected feature(s)'; btn('combine').title = 'Select two or more lines, or polygons, with Shift+click'; btn('split').title = 'Draw a line across lines or polygons'; btn('crop').title = 'Keep only what is inside a polygon'; btn('undo').title = 'Ctrl+Z';
  openB.onclick = e => { e.currentTarget.blur(); toggle(); };
  bar.addEventListener('click', e => {
    const b = e.target.closest('[data-t]'), t = b?.dataset.t; if (!t) return; b.blur();
    if (t === 'flip') { vert = !vert; applyVert(); try { localStorage.setItem('sw.shVert', vert ? '1' : '0'); } catch (err) {} requestAnimationFrame(clampBox); return; }
    if (t === 'done') toggle(false); else if (t === 'undo') takeBack(); else if (t === 'delete') remove(); else if (t === 'buffer') { arm(''); askBuffer(picks()); } else if (t === 'combine') { arm(''); combine(); }
    else if (t === 'crop') { arm(''); askCrop(b.getBoundingClientRect()); } else arm(tool === t ? '' : t);
  });
  for (const t of ['click', 'dblclick', 'wheel', 'pointerdown']) box.addEventListener(t, e => e.stopPropagation());
  // Another map tool takes over
  document.addEventListener('click', e => { if (on && tool && e.target.closest?.('#mapId,#lidProf,#lidMeas')) arm(''); }, true);
  addEventListener('sw:bigmap', e => { if (!e.detail && on) toggle(false); });

  // ---- drawing ----
  const pair = at => [at.lng, at.lat];
  function snap(at) {                                          // to a corner that is already there, so that shapes really touch
    const p = map.latLngToContainerPoint(at), q = map.containerPointToLatLng([p.x + 9, p.y]), near = Math.abs(q.lng - at.lng), k = Math.cos(at.lat * Math.PI / 180);
    let best = null, d = near; const test = (x, y) => { const e = Math.hypot(x - at.lng, (y - at.lat) / k); if (e < d) { d = e; best = [x, y]; } };
    const [E, N] = SITES_UI.toPlane(at.lat, at.lng), m = near * k * 111320 + 1;
    for (const s of SITES) {
      const b = s.box; if (!b || E < b[0] - m || E > b[2] + m || N < b[1] - m || N > b[3] + m || siteHidden(s)) continue;
      for (const g of s.geoms) { if (g.flat) for (let i = 0; i < g.flat.length; i += 2) test(g.flat[i], g.flat[i + 1]); else for (const c of g.lonlat) test(c[0], c[1]); for (const h of g.holes || []) for (const c of h) test(c[0], c[1]); }
    }
    return best || pair(at);
  }
  function add(at) {
    const area = tool === 'area' || tool === 'crop' || tool === 'select';
    if (tool === 'point') return made('point', [pair(at)]);
    if (area && pts.length > 2 && map.latLngToContainerPoint([pts[0][1], pts[0][0]]).distanceTo(map.latLngToContainerPoint(at)) < 10) return finish();
    const p = tool === 'split' || tool === 'crop' || tool === 'select' ? pair(at) : snap(at), l = pts.at(-1);
    if (!l || l[0] !== p[0] || l[1] !== p[1]) pts.push(p);
    show();
  }
  function show() {
    const col = drawColor();
    path.setStyle({ color: col }); next.setStyle({ color: col }); fill.setStyle({ fillColor: col });
    const at = pts.map(([x, y]) => [y, x]), c = cursor && pts.length ? [cursor[1], cursor[0]] : null, area = tool === 'area' || tool === 'crop' || tool === 'select';
    path.setLatLngs(at); next.setLatLngs(c ? (area && at.length > 1 ? [at.at(-1), c, at[0]] : [at.at(-1), c]) : area && at.length > 2 ? [at.at(-1), at[0]] : []); fill.setLatLngs(area ? (c ? [...at, c] : at) : []);
    draft.eachLayer(l => { if (l instanceof L.CircleMarker) draft.removeLayer(l); });
    for (const p of at) draft.addLayer(L.circleMarker(p, { radius: 4, color: '#0d1418', weight: 1.5, fillColor: '#ffffff', fillOpacity: 1, interactive: false }));
    paint();
  }
  let trailRaf = 0;
  function trail() {
    trailRaf = 0;
    if (!tool || !pts.length || !cursor) return;
    const at = pts.map(([x, y]) => [y, x]), c = [cursor[1], cursor[0]], area = tool === 'area' || tool === 'crop' || tool === 'select';
    next.setLatLngs(area && at.length > 1 ? [at.at(-1), c, at[0]] : [at.at(-1), c]);
    if (area) fill.setLatLngs([...at, c]);
    const h = words(); if (h !== last) hint.textContent = last = h;
  }
  map.on('mousemove', e => { if (!tool || !pts.length) return; cursor = pair(e.latlng); if (!trailRaf) trailRaf = requestAnimationFrame(trail); });
  // Fast point-in-polygon + segment intersection for Poly Select (lon/lat)
  function ptInPoly(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function segHit(ax, ay, bx, by, cx, cy, dx, dy) {
    const ccw = (px, py, qx, qy, rx, ry) => (ry - py) * (qx - px) > (qy - py) * (rx - px);
    return ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) && ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy);
  }
  function siteInPoly(s, poly, pBox) {
    if (!far(s, pBox)) return false;
    for (const g of s.geoms) {
      const pts2 = g.lonlat; if (!pts2?.length) continue;
      for (let i = 0; i < pts2.length; i++) if (ptInPoly(pts2[i][0], pts2[i][1], poly)) return true;
      if (g.type !== 'point') {
        if (g.type === 'poly' && ptInPoly(poly[0][0], poly[0][1], pts2) && !(g.holes || []).some(h => h.length > 2 && ptInPoly(poly[0][0], poly[0][1], h))) return true;
        for (let i = 0; i < pts2.length - 1; i++) {
          const [ax, ay] = pts2[i], [bx, by] = pts2[i + 1];
          for (let j = 0, k = poly.length - 1; j < poly.length; k = j++) {
            if (segHit(ax, ay, bx, by, poly[k][0], poly[k][1], poly[j][0], poly[j][1])) return true;
          }
        }
      }
    }
    return false;
  }
  function selectByPoly(poly, addMore) {
    const pBox = boxOf(poly), hits = [];
    for (const s of SITES) if (!siteHidden(s) && siteInPoly(s, poly, pBox)) hits.push(s);
    const out = addMore ? [...new Set([...picks(), ...hits])] : hits;
    choose(out);
    if (out.length) {
      ATTR.selectSites?.(out);
      toast(`Selected ${out.length.toLocaleString()} feature${out.length === 1 ? '' : 's'}`, 1800);
    } else {
      toast('No features inside polygon', 1600);
    }
    paint();
  }
  function finish(addMore = false) {
    const t = tool, p = pts; cursor = null;
    if (!t || !p.length) return;
    if (t === 'line' && p.length > 1) made('line', p);
    else if (t === 'area' && p.length > 2) made('area', [...p, p[0]]);
    else if (t === 'select' && p.length > 2) { arm(''); selectByPoly(p, addMore); }
    else if (t === 'split' && p.length > 1) { arm(''); split(p); }
    else if (t === 'crop' && p.length > 2) { const c = crop; arm(''); cropTo({ type: 'poly', lonlat: [...p, p[0]] }, c); }
    else { show(); toast(t === 'line' || t === 'split' ? 'A line needs two corners' : 'A polygon needs three corners', 1600); }
  }
  const WORD = { point: 'Point', line: 'Line', area: 'Polygon' };
  function made(t, lonlat) {
    const used = new Set(SITES.map(s => s.name)); let n = 1; while (used.has(`${WORD[t]} ${n}`)) n++;
    const type = t === 'area' ? 'poly' : t, s = { name: `${WORD[t]} ${n}`, id: '', desc: '', data: {}, folder: '', color: '', kind: type, geoms: [unpackGeom({ type, lonlat })] }, k = target();
    arm(''); clear(); if (k) { s.set = k.id; k.hide = false; k.off.delete(''); } else addSet('Drawings', [s], { color: accColor() });
    swap(new Map(), [s]); SITES_UI.openEditor(s); paint();
    setTimeout(() => { $('seName').focus(); $('seName').select(); }, 30);
  }

  // ---- changes, each with a way back ----
  // out: Map of a site to the sites that take its place. more: new sites, at the end of the list.
  function swap(out, more = []) {
    const was = SITES, sets = [...SETS], fresh = new Set([...out.values()].flat().concat(more));
    SITES_UI.replaceAll([...was.flatMap(s => out.get(s) || [s]), ...more]);
    undo.push(() => {
      const now = new Set(SITES), old = new Set(was), need = new Set([...out.keys()].map(s => s.set));
      sets.forEach((k, i) => { if (need.has(k.id)) putSet(k, i); });
      SITES_UI.replaceAll([...was.filter(s => out.has(s) || now.has(s)), ...SITES.filter(s => !old.has(s) && !fresh.has(s))]);
    });
    if (undo.length > 30) undo.shift();
  }
  async function takeBack() {
    if (pts.length) { pts.pop(); if (!pts.length) cursor = null; return show(); }
    const u = undo.pop(); if (!u) return;
    arm(''); clear(); if (working) return undo.push(u); working = true; let did; try { did = await u(); } finally { working = false; } toast(did === false ? 'That LiDAR is no longer loaded, so there is nothing to undo' : 'Undone', did === false ? 2600 : 1000); paint();
  }
  const like = (s, geoms, name = s.name) => { const g = geoms.map(unpackGeom); return { ...s, name, data: { ...s.data }, kind: g[0].type, geoms: g }; };
  const origin = new WeakMap();                                // a piece knows the site it came from, so that all of them together get its name back
  // Long work shows the busy sign first. The polygon library can refuse a badly broken shape: then nothing changes.
  let working = false;
  async function work(f) {
    if (working) return; working = true; busy('Working…'); await tick();
    try { await loadOps(); await f(); } catch (e) { console.error(e); toast('This did not work: one of the shapes is broken, for example it crosses itself.', 4500); }
    finally { working = false; busy(null); paint(); }
  }
  function remove() {
    const p = picks(); if (!p.length) return;
    arm(''); clear(); swap(new Map(p.map(s => [s, []]))); toast(`Deleted ${p.length === 1 ? `“${short(p[0].name)}”` : p.length + ' shapes'}`, 1800); paint();
  }
  function split(cut) {
    const p = picks(), out = new Map(); let n = 0;
    const cutBox = boxOf(cut);
    return work(() => {
      for (const s of p.length ? p : SITES) {
        if (siteHidden(s) || !far(s, cutBox)) continue;
        const rest = [], extra = [];
        for (const g of s.geoms) {
          const parts = g.type === 'line' ? ops.splitLine(g.lonlat, cut).map(lonlat => ({ type: 'line', lonlat })) : g.type === 'point' ? [g] : ops.splitArea(g, cut);
          if (parts.length > 1) { rest.push(parts[0]); extra.push(...parts.slice(1)); } else rest.push(g);
        }
        if (!extra.length) continue;
        out.set(s, [rest, ...extra.map(g => [g])].map((g, i) => { const piece = like(s, g, `${s.name} ${i + 1}`), o = origin.get(s) || s; origin.set(piece, o); return piece; })); n += extra.length + 1;
      }
      if (!out.size) return toast('The line has to go right across a line or a polygon', 2600);
      swap(out); choose([...out.values()].flat()); toast(`Split ${out.size === 1 ? 'one shape' : out.size + ' shapes'} into ${n}`, 2200);
    });
  }
  function boxOf(line) {
    let e0 = Infinity, n0 = Infinity, e1 = -Infinity, n1 = -Infinity;
    for (let i = 0; i < line.length; i++) {
      const [e, n] = SITES_UI.toPlane(line[i][1], line[i][0]);
      if (e < e0) e0 = e; if (e > e1) e1 = e; if (n < n0) n0 = n; if (n > n1) n1 = n;
    }
    return [e0, n0, e1, n1];
  }
  function far(s, cutBox) {                                    // is any of the cut near the site?
    const b = s.box, m = 50;
    return !!b && !(cutBox[2] < b[0] - m || cutBox[0] > b[2] + m || cutBox[3] < b[1] - m || cutBox[1] > b[3] + m);
  }
  function combine() {
    const p = picks(), all = p.flatMap(s => s.geoms), kinds = new Set(all.map(g => g.type));
    if (p.length < 2) return toast('Select two or more lines, or polygons, with Shift+click', 2600);
    if (kinds.size > 1 || kinds.has('point')) return toast('Pick only lines, or only polygons', 2600);
    return work(() => {
      const line = kinds.has('line'), geoms = line ? ops.joinLines(all.map(g => g.lonlat)).map(lonlat => ({ type: 'line', lonlat })) : ops.joinAreas(all), [a, ...rest] = p, o = origin.get(a), s = like(a, geoms, o && p.every(x => origin.get(x) === o) ? o.name : a.name);
      swap(new Map([[a, [s]], ...rest.map(r => [r, []])])); choose([s]);
      toast(`Combined ${p.length} ${line ? 'lines' : 'polygons'}${geoms.length > 1 ? `. They do not all touch, so it has ${geoms.length} parts` : ''}. Name and details are from “${short(s.name)}”`, 4200);
    });
  }
  // ---- crop: first which layer, then the area: the selected one, or a new one ----
  function askCrop(at) {
    const p = picks(), area = p.length === 1 && p[0].kind === 'poly' ? p[0] : null, sets = SETS.filter(k => !k.hide && SITES.some(s => s.set === k.id && s !== area && !siteHidden(s))), eps = [...EPOCHS.list], shown = () => SITES.filter(s => !siteHidden(s)), go = (name, sites, lidar) => startCrop({ name, sites, lidar }, area);
    const items = [], many = sets.length && eps.length; if (many) items.push({ note: 'LiDAR' });
    items.push(...eps.slice(0, 8).map(e => ({ t: short(e.label), go: () => go(`“${short(e.label)}”`, null, [e]) })));
    if (eps.length > 1) items.push({ t: 'All LiDAR', go: () => go('the LiDAR', null, eps) });
    if (many) items.push({ note: 'Sites and drawings' });
    items.push(...sets.slice(0, 14).map(k => ({ t: short(k.name), go: () => go(`“${short(k.name)}”`, () => SITES.filter(s => s.set === k.id && !siteHidden(s))) })));
    if (sets.length > 1) items.push({ t: 'All sites shown', go: () => go('the sites', shown) });
    if (many) items.push({ hr: 1 }, { t: 'Everything', go: () => go('everything', shown, eps) });
    if (!items.length) return toast('Nothing to crop yet', 1800);
    LAYERS.menu([{ note: area ? `Keep what is inside “${short(area.name)}”, of:` : 'Crop which layer?' }, ...items], { left: at.left, top: at.bottom + 6, right: at.right });
  }
  function startCrop(what, area) {
    if (area) { const g = area.geoms.filter(g => g.type !== 'line' && g.type !== 'point'); if (g.length === 1) return cropTo(g[0], what, area); toast('That polygon has several parts. Draw one instead.', 2600); }
    crop = what; arm('crop');
  }
  function cropTo(area, what, self) {
    if (what.lidar) return cropLidar(area, what, self);
    return work(() => {
      const list = what.sites().filter(s => s !== self), out = new Map(); let gone = 0, cut = 0;
      for (const s of list) {
        const g = ops.cropShapes(s.geoms, area); if (g === s.geoms) continue;
        if (g.length) { cut++; out.set(s, [like(s, g)]); } else { gone++; out.set(s, []); }
      }
      if (gone === list.length) return toast(`Nothing of ${what.name} is inside that polygon, so nothing changed`, 3200);
      if (!out.size) return toast(`All of ${what.name} is already inside`, 2400);
      clear(); swap(out); toast(`Kept ${(list.length - gone).toLocaleString()} of ${list.length.toLocaleString()}${cut ? `, ${cut.toLocaleString()} cut at the edge` : ''}. Undo brings the rest back`, 4000);
    });
  }

  // LiDAR, and the sites with it when everything is cropped: one step for Undo
  function cropLidar(area, what, self) {
    return work(async () => {
      const plan = [], said = [], win = T && !T.isPublic ? [T.x0, T.y0, T.x1, T.y1] : undefined;
      for (const ep of what.lidar) {
        busy(`Cropping ${ep.label}…`); const c = await PACK.crop(ep, area, (n, all) => busy(`Cropping ${ep.label}: ${n} of ${all}`)); if (c.all) continue;
        if (!c.entries.length) { if (what.lidar.length === 1) return toast(`There is no LiDAR of ${what.name} inside that polygon, so nothing changed`, 3200); said.push(`${short(ep.label)} is not in the polygon and stays whole`); continue; }
        plan.push([ep, { entries: ep.entries, dirHandle: ep.dirHandle, pack: ep.pack, win }, { entries: c.entries, dirHandle: null, pack: null }]); said.push(`${short(ep.label)}: ${c.entries.length} of ${c.was} tiles left`);
      }
      const gone = plan.filter(p => !EPOCHS.byId(p[0].id)).length; if (gone) { if (gone === plan.length && !what.sites) return; for (let i = plan.length; i--;) if (!EPOCHS.byId(plan[i][0].id)) plan.splice(i, 1); said.length = 0; }      // removed while it was being cropped
      const out = new Map(); if (what.sites) for (const s of what.sites()) if (s !== self) { const g = ops.cropShapes(s.geoms, area); if (g !== s.geoms) out.set(s, g.length ? [like(s, g)] : []); }
      if (!plan.length && !out.size) return toast(said[0] || `All of ${what.name} is already inside`, 2600);
      clear(); let sites = null; if (out.size) { swap(out); sites = undo.pop(); }
      const run = async k => { let n = 0; for (const p of plan) if (await EPOCHS.swap(p[0], p[k])) n++; return n; };
      await run(2); undo.push(async () => { busy('Putting it back…'); try { sites?.(); return !!await run(1) || !!sites; } finally { busy(null); } }); if (undo.length > 30) undo.shift();
      toast(`${said.join('. ') || 'Cropped'}. Your files are not changed`, 4500);
    });
  }

  // ---- interactive edit & move for points, lines, and polygons ----
  const vtxIcon = L.divIcon({ className: '', html: '<div class="shVtx"></div>', iconSize: [12, 12], iconAnchor: [6, 6] });
  const midIcon = L.divIcon({ className: '', html: '<div class="shMid"></div>', iconSize: [10, 10], iconAnchor: [5, 5] });
  const moveIcon = L.divIcon({ className: '', html: '<div class="shMove" title="Drag to move whole feature">✥</div>', iconSize: [24, 24], iconAnchor: [12, 12] });
  function clearEdit() { editSite = null; editLayer.clearLayers(); map.removeLayer(editLayer); }
  function cloneGeoms(s) {
    return s.geoms.map(g => {
      const pts = g.flat ? Array.from({ length: g.flat.length / 2 }, (_, i) => [g.flat[i * 2], g.flat[i * 2 + 1]]) : g.lonlat.map(c => [c[0], c[1]]);
      return { type: g.type, lonlat: pts, ...(g.holes?.length ? { holes: g.holes.map(h => h.map(c => [c[0], c[1]])) } : {}) };
    });
  }
  function commitEdit(s, rawGeoms) {
    const updated = like(s, rawGeoms);
    swap(new Map([[s, [updated]]]));
    choose([updated]);
    startEdit(updated);
    paint();
  }
  function startEdit(s) {
    clearEdit();
    if (!s || !live(s) || !s.geoms.length) return;
    editSite = s;
    editLayer.addTo(map);
    const raw = cloneGeoms(s), col = siteColor(s) || accColor();
    const preview = L.layerGroup().addTo(editLayer), preLayers = [];
    for (const g of raw) {
      if (g.type === 'point') { preLayers.push(null); continue; }
      const l = g.type === 'line'
        ? L.polyline([], { color: col, weight: 3, dashArray: '6 4', interactive: false })
        : L.polygon([], { color: col, weight: 2.5, fillColor: col, fillOpacity: .16, interactive: false });
      l.addTo(preview); preLayers.push(l);
    }
    const drawPreview = () => {
      for (let gi = 0; gi < raw.length; gi++) {
        const g = raw[gi], l = preLayers[gi]; if (!l) continue;
        const ll = g.lonlat.map(([x, y]) => [y, x]);
        l.setLatLngs(g.type === 'line' ? ll : [ll, ...(g.holes || []).map(h => h.map(([x, y]) => [y, x]))]);
      }
    };
    drawPreview();
    const subHandles = L.layerGroup().addTo(editLayer);

    // Whole-feature move handle (centroid of all outer vertices)
    let sx = 0, sy = 0, sc = 0;
    for (const g of raw) {
      const lim = g.type === 'poly' && g.lonlat.length > 1 ? g.lonlat.length - 1 : g.lonlat.length;
      for (let i = 0; i < lim; i++) { sx += g.lonlat[i][0]; sy += g.lonlat[i][1]; sc++; }
    }
    if (sc) {
      const c0 = [sy / sc, sx / sc];
      const mm = L.marker(c0, { icon: moveIcon, draggable: true, zIndexOffset: 900 }).addTo(editLayer);
      let startLL = null, origRaw = null;
      mm.on('dragstart', () => { editLayer.removeLayer(subHandles); startLL = mm.getLatLng(); origRaw = raw.map(g => ({ ...g, lonlat: g.lonlat.map(p => [...p]), holes: g.holes?.map(h => h.map(p => [...p])) })); });
      mm.on('drag', () => {
        const cur = mm.getLatLng(), dx = cur.lng - startLL.lng, dy = cur.lat - startLL.lat;
        for (let gi = 0; gi < raw.length; gi++) {
          const g = raw[gi], o = origRaw[gi];
          for (let i = 0; i < g.lonlat.length; i++) { g.lonlat[i][0] = o.lonlat[i][0] + dx; g.lonlat[i][1] = o.lonlat[i][1] + dy; }
          if (g.holes) for (let hi = 0; hi < g.holes.length; hi++) for (let i = 0; i < g.holes[hi].length; i++) { g.holes[hi][i][0] = o.holes[hi][i][0] + dx; g.holes[hi][i][1] = o.holes[hi][i][1] + dy; }
        }
        drawPreview();
      });
      mm.on('dragend', () => commitEdit(s, raw));
    }

    // Vertex & midpoint handles for lines and polygons (skip per-vertex handles on huge > 300-pt geometries; whole-feature move still works)
    let totalPts = 0; for (const g of raw) totalPts += g.lonlat.length;
    if (raw.some(g => g.type !== 'point') && totalPts <= 300) {
      for (let gi = 0; gi < raw.length; gi++) {
        const g = raw[gi]; if (g.type === 'point') continue;
        const isPoly = g.type === 'poly';
        const closed = isPoly && g.lonlat.length > 1 && g.lonlat[0][0] === g.lonlat.at(-1)[0] && g.lonlat[0][1] === g.lonlat.at(-1)[1];
        const n = closed ? g.lonlat.length - 1 : g.lonlat.length;
        for (let i = 0; i < n; i++) {
          const mk = L.marker([g.lonlat[i][1], g.lonlat[i][0]], { icon: vtxIcon, draggable: true, zIndexOffset: 700 }).addTo(subHandles);
          mk.on('drag', () => {
            const p = pair(mk.getLatLng());
            g.lonlat[i] = p;
            if (closed && i === 0) g.lonlat[n] = [...p];
            drawPreview();
          });
          mk.on('dragend', () => commitEdit(s, raw));
          mk.on('contextmenu', ev => {
            L.DomEvent.stop(ev);
            const minPts = isPoly ? 3 : 2;
            if (n <= minPts) return toast(isPoly ? 'A polygon needs at least 3 corners' : 'A line needs at least 2 corners', 1600);
            g.lonlat.splice(i, 1);
            if (closed) g.lonlat[g.lonlat.length - 1] = [...g.lonlat[0]];
            commitEdit(s, raw);
          });
          // Midpoint handle to insert a new corner
          const j = (i + 1) % n;
          if (!isPoly && i === n - 1) continue;
          const midLat = (g.lonlat[i][1] + g.lonlat[j][1]) * 0.5, midLng = (g.lonlat[i][0] + g.lonlat[j][0]) * 0.5;
          const midMk = L.marker([midLat, midLng], { icon: midIcon, draggable: true, zIndexOffset: 500 }).addTo(subHandles);
          let inserted = false;
          midMk.on('drag', () => {
            const p = pair(midMk.getLatLng());
            if (!inserted) { g.lonlat.splice(i + 1, 0, p); inserted = true; }
            else g.lonlat[i + 1] = p;
            drawPreview();
          });
          midMk.on('dragend', () => { if (inserted) commitEdit(s, raw); });
        }
      }
    }
    paint();
  }

  // ---- the map asks first ----
  function mapClick(e) {
    if (!on || !tool && others()) return false;
    if (e.originalEvent?.detail > 1) return true;              // the second half of a double-click
    if (tool === 'edit') { clearEdit(); clear(); paint(); return true; }
    if (tool) add(e.latlng); else { clear(); paint(); }
    return true;
  }
  function siteClick(e, s) {
    if (!on || !tool && others()) return false;
    if (tool === 'edit') { choose([s]); startEdit(s); return true; }
    if (tool) { if (!(e.originalEvent?.detail > 1)) add(e.latlng); return true; }
    const k = e.originalEvent || {}, more = k.shiftKey || k.ctrlKey || k.metaKey;
    if (ATTR.open) { ATTR.take(s, k); setTimeout(paint, 60); return true; }
    const p = picks(); choose(!more ? [s] : p.includes(s) ? p.filter(x => x !== s) : [...p, s]); paint(); return true;
  }
  addEventListener('keydown', e => {
    if (!on || !document.body.classList.contains('bigmap') || document.querySelector('.lyCtx') || e.target.closest?.('input,textarea,select,[contenteditable],#attr,#layers,dialog,[role=dialog]')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') { if (tool) arm(''); else if (SITES_UI.editing || others() || ZBOX.armed) return; else if (picks().length) { clear(); paint(); } else toggle(false); }
    else if (e.key === 'Enter' && tool) finish(e.shiftKey);
    else if (e.key === 'Backspace' && tool) takeBack();
    else if (e.key === 'Delete' && (!tool || tool === 'edit') && picks().length) remove();
    else if (ctrl && e.key.toLowerCase() === 'z' && (undo.length || pts.length)) takeBack();
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);
  // Periodic paint handled while Draw is open via shPoll in toggle()

  // From the menu of a layer in the Layers panel
  function start(t, id) {
    toggle(true); if (!on) return;
    if (id.startsWith('ep_')) { const ep = EPOCHS.byId(+id.slice(3)), p = picks(), a = p.length === 1 && p[0].kind === 'poly' ? p[0] : null; return ep && startCrop({ name: `“${short(ep.label)}”`, lidar: [ep] }, a); }
    const k = SETS.find(x => x.id === id); goal = id;
    const p = picks(), area = p.length === 1 && p[0].kind === 'poly' && p[0].set !== id ? p[0] : null;
    if (t === 'crop') startCrop({ name: `“${short(k.name)}”`, sites: () => SITES.filter(s => s.set === id && !siteHidden(s)) }, area); else arm(t);
  }
  // ---- Global Mapper-style Buffer Zone dialog (distance in m + combine overlapping buffers) ----
  let bufDlg = null;
  function askBuffer(targets, label = '') {
    const list = (targets || []).filter(live);
    if (!list.length) return toast('Select a point, line or polygon first', 1800);
    if (bufDlg) bufDlg.remove();
    const dlg = bufDlg = document.createElement('div'); dlg.id = 'csvMapDlg'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-label', 'Create buffer zone');
    const title = label || (list.length === 1 ? list[0].name : `${list.length} selected features`);
    dlg.innerHTML = `<form class="card"><div class="hd"><b>Create buffer zone</b><button type="button" data-a="x" aria-label="Close">✕</button></div>
      <div class="stat">Buffer around ${esc(short(title))}</div>
      <div class="cmGrid"><label for="bufDist">Distance (m)</label><input type="number" id="bufDist" value="50" min="0.5" max="50000" step="any" required>
      <label for="bufComb">Overlap</label><label style="display:flex;align-items:center;gap:7px;cursor:pointer"><input type="checkbox" id="bufComb" checked><span>Combine overlapping buffers</span></label></div>
      <div class="ft"><span></span><div class="row" style="gap:6px"><button type="button" data-a="x">Cancel</button><button class="pri">Create</button></div></div></form>`;
    document.body.appendChild(dlg);
    const close = () => { dlg.remove(); if (bufDlg === dlg) bufDlg = null; };
    dlg.querySelectorAll('[data-a=x]').forEach(b => { b.onclick = close; });
    dlg.addEventListener('pointerdown', e => { if (e.target === dlg) close(); });
    dlg.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') close(); });
    dlg.addEventListener('keyup', e => e.stopPropagation());
    dlg.querySelector('form').onsubmit = e => {
      e.preventDefault();
      const dist = parseFloat(dlg.querySelector('#bufDist').value), combine = dlg.querySelector('#bufComb').checked;
      if (!(dist > 0)) return toast('Enter a distance greater than 0 m', 1800);
      close();
      work(() => {
        const res = ops.bufferSites(list, dist, combine, (lat, lon) => SITES_UI.toPlane(lat, lon), (E, N) => ll(E, N));
        if (!res.length) return toast('Could not create buffer', 1800);
        const layerName = `Buffer ${dist} m`, created = res.map((r, i) => ({
          name: r.src ? `${r.src.name} (${dist} m)` : `${layerName}${res.length > 1 ? ' ' + (i + 1) : ''}`,
          id: '', desc: `Buffer ${dist} m`, data: r.src?.data ? { ...r.src.data } : {}, folder: r.src?.folder || '', color: '',
          kind: 'poly', geoms: r.geoms.map(unpackGeom),
        }));
        addSet(layerName, created, { color: accColor() });
        swap(new Map(), created);
        choose(created);
        toast(`Created ${created.length} buffer polygon${created.length === 1 ? '' : 's'} (${dist} m)`, 2400);
      });
    };
    const inp = dlg.querySelector('#bufDist'); inp.focus(); inp.select();
  }

  // ---- Spatial Join: copy non-empty attributes from source layer polygons/features into target sites ----
  function copyAttrsFrom(targets, sources, srcName) {
    const visSources = (sources || []).filter(s => !siteHidden(s));
    if (!targets.length || !visSources.length) return toast('Need visible features in both layers', 1800);
    const srcPolys = visSources.filter(s => s.geoms?.some(g => g.type === 'poly'));
    const pool = srcPolys.length ? srcPolys : visSources;
    const before = targets.map(s => ({ s, desc: s.desc, folder: s.folder, data: { ...(s.data || {}) } }));
    let updated = 0;
    const repPoint = s => {
      const g0 = s.geoms?.[0], pts = g0?.lonlat;
      if (!pts?.length) return null;
      if (g0.type === 'point' || pts.length === 1) return pts[0];
      if (g0.type === 'poly' && isFinite(s.E) && isFinite(s.N)) { const [lat, lon] = ll(s.E, s.N); return [lon, lat]; }
      return pts[Math.floor(pts.length / 2)];
    };
    const matchOf = s => {
      const p = repPoint(s);
      if (!p) return null;
      const [E, N] = SITES_UI.toPlane(p[1], p[0]);
      if (srcPolys.length) {
        for (const src of srcPolys) {
          const b = src.box; if (b && (E < b[0] - 1 || E > b[2] + 1 || N < b[1] - 1 || N > b[3] + 1)) continue;
          for (const g of src.geoms) {
            if (g.type !== 'poly' || !(g.lonlat?.length > 2)) continue;
            if (ptInPoly(p[0], p[1], g.lonlat) && !(g.holes || []).some(h => h.length > 2 && ptInPoly(p[0], p[1], h))) return src;
          }
        }
        return null;
      }
      // Fallback: nearest source feature within 25 m
      let best = null, bestD = 25;
      for (const src of pool) {
        const sp = repPoint(src); if (!sp) continue;
        const [se, sn] = SITES_UI.toPlane(sp[1], sp[0]), d = Math.hypot(se - E, sn - N);
        if (d < bestD) { bestD = d; best = src; }
      }
      return best;
    };
    for (const t of targets) {
      const src = matchOf(t); if (!src) continue;
      let hit = false;
      t.data ||= {};
      for (const [k, v] of Object.entries(src.data || {})) {
        if (v === '' || v == null) continue;
        if (t.data[k] === undefined || t.data[k] === '') { t.data[k] = v; hit = true; }
      }
      if (!t.desc && src.desc) { t.desc = src.desc; hit = true; }
      if (!t.folder && src.folder) { t.folder = src.folder; hit = true; }
      if (hit) updated++;
    }
    if (!updated) return toast(`No overlapping features in “${short(srcName)}” had new attributes to copy`, 2600);
    SITES_UI.renamed();
    refreshSiteLabelsOnMap();
    undo.push(() => { for (const b of before) { b.s.desc = b.desc; b.s.folder = b.folder; b.s.data = b.data; } SITES_UI.renamed(); refreshSiteLabelsOnMap(); });
    if (undo.length > 30) undo.shift();
    toast(`Copied attributes from “${short(srcName)}” to ${updated.toLocaleString()} feature${updated === 1 ? '' : 's'}`, 2800);
  }

  return { get on() { return on; }, get tool() { return tool; }, start, buffer: askBuffer, copyAttrsFrom, disarm: () => arm(''), close: () => toggle(false), mapClick, siteClick, doubleClick: e => { if (!on || !tool && others()) return false; if (tool) finish(!!e?.originalEvent?.shiftKey); return true; }, menu: () => { if (!tool) return false; finish(); return true; } };
})();

export { SHAPES };
