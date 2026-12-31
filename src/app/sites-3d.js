import 'sw/change';   // keeps the start-up order: this file runs right after change.js
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SiteLine } from '../site-geom.js?v=6';
import { kmlDoc } from '../read-text.js?v=3';
const VECTOR = /\.(shp|dxf|zip)$/i, BESIDE = /\.(dbf|shx|cpg|prj|sbn|sbx|qix|qmd|qpj)$/i;
const openZips = async (files, z, known) => files.some(f => /\.zip$/i.test(f.name) && !/\.slopewalk\.zip$/i.test(f.name)) ? (await import('../vector-files.js?v=2')).openZips(files, z, known) : files;
import { $, defineEPSG, WORK_EPSG, set_WORK_EPSG, set_toLL, toast, esc, overlay, camera, kick, dirty, set_dirty, T, mode, vex } from 'sw/core';
import { INDEX, tilesIn, covered } from 'sw/tiles';
import { loadPublicArea, loadArea, heightAt, toWorld } from 'sw/load-terrain';
import { dropCPU } from 'sw/terrain-mesh';
import { frameOn } from 'sw/change';
import { LAYERS } from 'sw/layers';
import { ATTR } from 'sw/attr';
import { LAYOUT } from 'sw/layout';
import { ll, utm, drawMini, miniFit, toggleBig, sitesChangedOnMap, lightOnMap, styleSetOnMap } from 'sw/map';
import { setMode } from 'sw/view';
import { apStop, apUI } from 'sw/heli';
import { STREAM } from 'sw/autoload';
import { AB_INFRA, ID3D, SITES_UI } from 'sw/controls-ui';

// ======================================================================
//  KMZ / KML SITES
// ======================================================================
let SITES = [];
let selected = null;
const PICKED = new Set();                                      // rows selected in the attribute table
const sitePicked = s => s === selected || PICKED.has(s);
function pickSites(list) {
  if (!list.length && !PICKED.size) return;
  const was = new Set(PICKED); if (list.length && selected) { was.add(selected); selected = null; }
  PICKED.clear(); for (const s of list) PICKED.add(s);
  for (const s of list) if (!was.delete(s)) was.add(s);       // only the ones that changed
  lightSites(); kick(); lightOnMap(was);
}

// Every file of sites is a layer of its own: { id, name, color, fade, hide, off, by, dir, file }. A site knows its layer by s.set.
// The first layer in the list is on top on the map. by: how the layer is grouped, '' for not, 'folder' for the folders of the
// file, or 'd:' and the name of a column. off holds the hidden groups. dir: the folder in the Layers panel that the layer sits
// in. file: the key of the file it is linked to (sync.js). (Used by the Layers panel and src/sites.js.)
const SETS = [], byId = new Map();
const SET_COLORS = ['', '#f57c00', '#ab47bc', '#2e9e4f', '#f2c300', '#e53935', '#00acc1', '#ec407a'];
let setN = 0;
const freeName = (name, not) => { let n = name || 'Sites', i = 2; while (SETS.some(k => k !== not && k.name === n)) n = `${name} (${i++})`; return n; };
function addSet(name, items = [], o = {}) {
  const k = {
    id: 'a' + ++setN, name: freeName(name),
    color: o.color ?? SET_COLORS.find(c => !SETS.some(x => x.color === c)) ?? SET_COLORS[setN % SET_COLORS.length],
    fade: o.fade ?? 1, hide: false, off: new Set(),
    by: o.by ?? (items.some(s => s.folder) ? 'folder' : ''),
    dir: o.dir || '',
    labels: typeof o.labels === 'string' ? o.labels : '',
    lineWidth: typeof o.lineWidth === 'number' && o.lineWidth >= 0 && o.lineWidth <= 8 ? o.lineWidth : 2,
    fillOpacity: typeof o.fillOpacity === 'number' && o.fillOpacity >= 0 && o.fillOpacity <= 0.9 ? o.fillOpacity : 0.18,
    groupOrder: Array.isArray(o.groupOrder) && o.groupOrder.length ? o.groupOrder.map(String) : null,
  };
  if (o.file) k.file = o.file;
  for (const s of items) s.set = k.id;
  if (o.last) SETS.push(k); else SETS.unshift(k);
  byId.set(k.id, k); return k;
}
const setOf = s => byId.get(s.set);
function putSet(k, at) { if (!SETS.includes(k)) SETS.splice(Math.min(at, SETS.length), 0, k); byId.set(k.id, k); }   // back after Undo
function pruneSets() {                                         // a layer goes when its last site does
  const used = new Set(SITES.map(s => s.set));
  for (const k of [...SETS]) if (!used.has(k.id)) { SETS.splice(SETS.indexOf(k), 1); byId.delete(k.id); }
}
const siteColor = s => s.color || setOf(s)?.color || '';
function siteHidden(s) { const k = setOf(s); return !!k && (k.hide || k.off.size > 0 && k.off.has(groupOf(s, k))); }
const groupOf = (s, k = setOf(s)) => { const by = k?.by; return !by ? '' : by === 'folder' ? s.folder || '' : String(s.data?.[by.slice(2)] ?? '').trim(); };
function groupBy(k, by) { if (k.by === by) return; k.by = by; k.groupOrder = null; if (k.off.size) { k.off.clear(); sitesRedrawn(); } }
const sitesRedrawn = () => { buildOverlay(); sitesChangedOnMap(); };
function hideSets(ids, hide) { for (const id of ids) { const k = byId.get(id); if (k) k.hide = hide; } sitesRedrawn(); }
function hideFolder(id, folder, hide) { byId.get(id)?.off[hide ? 'add' : 'delete'](folder); sitesRedrawn(); }
// See-through of one layer in 3D and on the 2D map, without drawing it again
function fadeSet(id) {
  const k = byId.get(id), a = k?.fade ?? 1, fo = k?.fillOpacity ?? 0.18, lw = k?.lineWidth ?? 2;
  for (const o of overlay.children) if (o.userData.set === id) {
    if (o.isCSS2DObject) o.element.style.opacity = a < 1 ? a : '';
    else if (o.userData.isFill) {
      const fa = fo * a;
      o.visible = fa > 0.001;
      o.material.opacity = fa;
    } else if (o.isLineSegments) {
      o.visible = lw > 0;
      const m = o.material; m.opacity = a; if (m.transparent !== a < 1) { m.transparent = a < 1; m.needsUpdate = true; }
    } else { const m = o.material; m.opacity = a; if (m.transparent !== a < 1) { m.transparent = a < 1; m.needsUpdate = true; } }
  }
  styleSetOnMap(id);
  kick();
}
function styleSet3D(id) {
  const k = byId.get(id); if (!k) return;
  const fo = k.fillOpacity ?? 0.18, lw = k.lineWidth ?? 2;
  let hasFillMesh = false;
  for (const o of overlay.children) if (o.userData.set === id) {
    if (o.userData.isFill) hasFillMesh = true;
  }
  if (T && fo > 0.001 && !hasFillMesh && SITES.some(s => s.set === id && s.kind === 'poly')) {
    buildOverlay();
    styleSetOnMap(id);
    return;
  }
  fadeSet(id);
}
// Recolour one layer in place on 2D map and 3D pins/labels (rebuilds 3D only if lines/polys exist in loaded T)
function recolorSet(id) {
  styleSetOnMap(id);
  if (!T) return;
  let needRebuild = false;
  for (const o of overlay.children) if (o.userData.set === id) {
    if (o.isCSS2DObject) { const c = siteColor(o.userData.site); o.element.style.borderColor = c || ''; }
    else if (o.isInstancedMesh && o.userData.pinSites) updatePinColors(o);
    else if (o.isLineSegments || o.userData.isFill) needRebuild = true;
  }
  if (needRebuild) buildOverlay(); else kick();
}
$('openKmz').onclick = async () => {
  if (window.showOpenFilePicker) {
    try {
      const hs = await window.showOpenFilePicker({ id: 'slopewalk-sites', multiple: true, types: [{ description: 'Sites (CSV, Excel, KML, KMZ, Shapefile, DXF)', accept: { 'text/csv': ['.csv', '.tsv'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx', '.xlsm'], 'application/vnd.google-earth.kml+xml': ['.kml'], 'application/vnd.google-earth.kmz': ['.kmz'], 'application/octet-stream': ['.shp', '.dbf', '.prj', '.cpg', '.dxf', '.zip'] } }] });
      const handles = new Map(hs.map(h => [h.name, h]));
      const picked = await Promise.all(hs.map(h => h.getFile()));
      const fs = await openZips(picked, JSZip, /\.(km[lz]|csv|tsv|xls[xm])$/i), vec = fs.filter(f => VECTOR.test(f.name) || BESIDE.test(f.name)), [first, ...rest] = fs.filter(f => !vec.includes(f));
      if (vec.length) { await SITES_UI.loadVectors(vec); if (first) rest.unshift(first); for (const f of rest) await SITES_UI.loadFile(f, { append: true, handle: handles.get(f.name) }); return; }
      if (first) await SITES_UI.loadFile(first, { handle: handles.get(first.name) });
      for (const f of rest) await SITES_UI.loadFile(f, { append: true, handle: handles.get(f.name) });
      return;
    } catch (err) { if (err.name === 'AbortError') return; if (err.name !== 'SecurityError') console.warn('openKmz picker', err); }
  }
  $('kmzIn').click();
};
$('kmzIn').onchange = async e => { const picked = [...e.target.files]; e.target.value = ''; const fs = await openZips(picked, JSZip, /\.(km[lz]|csv|tsv|xls[xm])$/i), vec = fs.filter(f => VECTOR.test(f.name) || BESIDE.test(f.name)), [first, ...rest] = fs.filter(f => !vec.includes(f)); if (vec.length) { await SITES_UI.loadVectors(vec); if (first) rest.unshift(first); for (const f of rest) await SITES_UI.loadFile(f, { append: true }); return; } if (first) await loadKmz(first); for (const f of rest) await SITES_UI.loadFile(f, { append: true }); };
$('clearKmz').onclick = () => { if (SITES_UI) SITES_UI.closeEditor(); SITES = []; selected = null; pruneSets(); SITES_UI?.saveSites(); renderSites(); buildOverlay(); drawMini(); $('kmzStat').textContent = 'No sites loaded'; $('clearKmz').classList.add('hidden'); if ($('sitesExpRow')) $('sitesExpRow').classList.add('hidden'); sitesChanged(); };
// patrol line list follows the KMZ (the dropdown is disabled when empty, so it can't refresh itself on focus)
function sitesChanged() { apStop(false, 'Autopilot off: sites changed'); if (mode === 'heli') apUI.refresh(); else apUI.invalidate(); }
$('q').oninput = renderSites;
$('sitesAdd').onclick = e => { e.currentTarget.blur(); LAYOUT.close?.(); LAYERS.toggle(true); $('lyFile').click(); };

async function loadKmz(file) {
  if (typeof SITES_UI !== 'undefined' && SITES_UI) return SITES_UI.loadFile(file);
}

// Global Mapper, ArcGIS and others write the attributes of a feature as text in its description: <b>Name</b> = value, line by
// line, or a table with two columns. They become columns; what else is there stays the description.
const OWN = /^(name|folder|kind|notes|description|latitude|longitude|easting|northing|epsg|elevation_m|color)$/i;
const plain = t => t.replace(/<[^>]+>/g, ' ').replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, d, x, n) => d || x ? String.fromCodePoint(Math.min(0x10ffff, d ? +d : parseInt(x, 16))) : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', deg: '°' }[n.toLowerCase()] ?? all).replace(/\s+/g, ' ').trim();
function attributesOf(html) {
  for (const form of [/<b>([^<>]{1,80})<\/b>\s*[=:]\s*([\s\S]*?)(?=<br\s*\/?>|<\/?(?:p|div|tr|td|table|ul|li)\b|$)/gi, /<tr[^>]*>\s*<t[dh][^>]*>((?:(?!<\/?t[dhr]\b)[\s\S])*)<\/t[dh]>\s*<t[dh][^>]*>((?:(?!<\/?t[dhr]\b)[\s\S])*)<\/t[dh]>\s*<\/tr>/gi]) {
    const pairs = [], rest = html.replace(form, (all, k, v) => { k = plain(k); if (!k) return all; pairs.push([k, plain(v).replace(/^(-?\d+)\.0{6,}$/, '$1')]); return ' '; });
    if (pairs.length > 1) return { pairs, rest: plain(rest) };
  }
  return { pairs: [], rest: plain(html) };
}

// `big` holds the long coordinate lists that readKml took out of the text; `hold` returns the sites without showing them.
function parseKml(text, fname, big = [], hold = false) {
  const doc = kmlDoc(text);
  const kids = (el, tag) => [...el.children].filter(c => c.localName === tag);
  const first = (el, tag) => el.getElementsByTagNameNS('*', tag)[0];
  const txt = (el, tag) => { const k = kids(el, tag)[0]; return k ? k.textContent.trim() : ''; };
  const parseCoords = s => s.trim().split(/\s+/).map(p => p.split(','))
    .filter(a => a.length >= 2 && a[0] !== '' && a[1] !== '' && Math.abs(+a[0]) <= 180 && Math.abs(+a[1]) <= 90)
    .map(([lon,lat]) => [+lon,+lat]);
  const geomOf = (type, s) => {
    const ref = /^\s*#(\d+)\s*$/.exec(s), b = ref && big[+ref[1]];
    return b ? (b.flat.length ? new SiteLine(type, b.flat, b.rank, b.merc) : { type, lonlat: [] }) : { type, lonlat: parseCoords(s) };
  };
  const out = [];
  const pms = doc.getElementsByTagNameNS('*', 'Placemark');
  for (const pm of pms) {
    const data = {};
    for (const d of pm.getElementsByTagNameNS('*', 'Data')) { const v = first(d, 'value'); if (v) data[d.getAttribute('name')] = v.textContent.trim(); }
    for (const d of pm.getElementsByTagNameNS('*', 'SimpleData')) data[d.getAttribute('name')] = d.textContent.trim();
    const told = attributesOf(txt(pm, 'description')), desc = told.rest;
    let name = txt(pm, 'name');
    for (const [k, v] of told.pairs) {
      if (!v && !(k in data) || k in data || v === name && /name$/i.test(k)) { if (!(k in data) && !v) data[k] = ''; continue; }
      data[OWN.test(k) ? k + ' (file)' : k] = v;            // a column of that name already means something here
    }
    if (!name) { const k = told.pairs.find(([k, v]) => v && /name$/i.test(k)); name = k ? k[1] : '(unnamed)'; }
    const idKey = Object.keys(data).find(k => /^site.?id$|^id$/i.test(k));
    let folder = '';
    for (let p = pm.parentElement; p; p = p.parentElement) if (p.localName === 'Folder') { folder = txt(p, 'name'); break; }
    const geoms = [];
    for (const g of pm.getElementsByTagNameNS('*', 'Point')) { const c = first(g, 'coordinates'); if (c) geoms.push({ type: 'point', lonlat: parseCoords(c.textContent) }); }
    for (const g of pm.getElementsByTagNameNS('*', 'LineString')) { const c = first(g, 'coordinates'); if (c) geoms.push(geomOf('line', c.textContent)); }
    for (const g of pm.getElementsByTagNameNS('*', 'Polygon')) { const ob = first(g, 'outerBoundaryIs') || g; const c = first(ob, 'coordinates'); if (c) {
      const o = geomOf('poly', c.textContent), holes = [...g.getElementsByTagNameNS('*', 'innerBoundaryIs')].map(b => first(b, 'coordinates')).filter(Boolean).map(h => geomOf('poly', h.textContent).lonlat).filter(h => h.length > 2);
      if (holes.length) o.holes = holes;
      geoms.push(o);
    } }
    let keep = geoms.filter(g => g.flat || g.lonlat.length);
    if (!keep.length) continue;
    // A line or an area often comes with one point, which only says where Google Earth puts its label
    const shapes = keep.filter(g => g.type !== 'point');
    if (shapes.length) keep = keep.length - shapes.length === 1 ? shapes : [...shapes, ...keep.filter(g => g.type === 'point')];
    const colRaw = data.color || data.Color || '';
    const color = /^#[0-9a-f]{6}$/i.test(colRaw) ? colRaw : '';
    // label point (set in projectSites): the point itself, the middle vertex of a line, or polygon centroid
    out.push({ i: out.length, name, id: idKey ? data[idKey] : '', desc, data, folder, color, kind: keep[0].type, geoms: keep });
  }
  if (!out.length) throw new Error('No placemarks with coordinates found.');
  if (hold) return out;
  SITES = out; selected = null; pruneSets(); addSet(fname, out, { color: '' });
  projectSites();
  markCoverage();
  if (typeof SITES_UI !== 'undefined' && SITES_UI) SITES_UI.syncStat(fname);
  else {
    const nPts = out.filter(s => s.kind === 'point').length;
    $('kmzStat').innerHTML = `<b>${out.length}</b> features · ${nPts} sites · ${esc(fname)}`;
    $('clearKmz').classList.remove('hidden');
  }
  buildOverlay(); miniFit();
  sitesChanged();
}
function setWorkCRS(code, quiet) {
  code = +code;
  if (!code || code === WORK_EPSG) return;
  if (!defineEPSG(code)) { toast(`Unknown CRS EPSG:${code} — positions may be off. Using EPSG:${WORK_EPSG}.`, 7000); return; }
  set_WORK_EPSG(code); set_toLL(proj4('EPSG:' + code, 'EPSG:4326'));
  AB_INFRA.onCrsChange?.();
  $('id3d')?.classList.add('hidden');
  projectSites();
  if (T && !quiet) toast(`Tiles use EPSG:${code} — reload an area to refresh the 3D view.`, 6000);
}
// KMZ lat/long → working CRS (re-run when the CRS changes; pass a subset for incremental adds)
function projectSites(subset = SITES) {
  const f = proj4('EPSG:4326', 'EPSG:' + WORK_EPSG);
  for (let idx = 0; idx < subset.length; idx++) {
    const s = subset[idx];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const g of s.geoms) {
      if (g.flat) {
        // Long line: its box comes from the rough version, grown by how far that may be off
        g.project(p => f.forward(p));
        for (const [x, y] of g.rough) { x0 = Math.min(x0, x - g.tol); x1 = Math.max(x1, x + g.tol); y0 = Math.min(y0, y - g.tol); y1 = Math.max(y1, y + g.tol); }
        continue;
      }
      g.pts = g.lonlat.map(p => f.forward(p));
      for (const [x, y] of g.pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    const g0 = s.geoms[0];
    if (g0.type === 'point') [s.E, s.N] = g0.pts[0];
    else if (g0.type === 'line') [s.E, s.N] = g0.flat ? f.forward(g0.at(Math.floor(g0.count / 2))) : g0.pts[Math.floor(g0.pts.length / 2)];
    else { let sx = 0, sy = 0; for (let i = 0; i < g0.pts.length; i++) { sx += g0.pts[i][0]; sy += g0.pts[i][1]; } s.E = sx / g0.pts.length; s.N = sy / g0.pts.length; }
    s.box = [x0, y0, x1, y1];
  }
}
// Does a long line cross a LiDAR tile? Walk its rough version, checking each 1 km square of the tile index once.
function lineCovered(pts) {
  const b = INDEX.bounds, empty = new Set();
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[i + 1] || p;
    if (Math.max(p[0], q[0]) < b.x0 || Math.min(p[0], q[0]) > b.x1 || Math.max(p[1], q[1]) < b.y0 || Math.min(p[1], q[1]) > b.y1) continue;
    const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 50));
    for (let k = 0; k < n; k++) {
      const E = p[0] + (q[0] - p[0]) * k / n, N = p[1] + (q[1] - p[1]) * k / n;
      const e = Math.floor(E / 1000), m = Math.floor(N / 1000), key = e + ',' + m;
      if (empty.has(key)) continue;
      if (covered(E, N)) return true;
      if (!tilesIn(e * 1000 - 1, m * 1000 - 1, e * 1000 + 1001, m * 1000 + 1001).length) empty.add(key);
    }
  }
  return false;
}
function markCoverage(subset = SITES) {
  for (let i = 0; i < subset.length; i++) {
    const s = subset[i];
    s.covered = INDEX ? (covered(s.E, s.N) || s.geoms.some(g => g.flat ? lineCovered(g.rough) : g.pts.some(p => covered(p[0], p[1])))) : null;
  }
  renderSites();
}

function renderSites() {
  const q = $('q').value.trim().toLowerCase();
  const list = SITES.filter(s => !q || (s.name + ' ' + s.id + ' ' + s.folder + ' ' + (s.desc || '') + ' ' + (setOf(s)?.name || '')).toLowerCase().includes(q));
  // The first ones are enough to scroll; search finds the rest. Tens of thousands of rows would slow the whole page.
  $('siteList').innerHTML = list.slice(0, 300).map(s => {
    const cov = s.covered === false ? '<span class="badge">no LiDAR</span>' : '';
    const sub = [s.id && s.id !== s.name.split(' ')[0] ? s.id : '', s.folder, SETS.length > 1 ? setOf(s)?.name : '', s.kind !== 'point' ? (s.kind === 'line' ? 'line' : 'polygon') : '']
      .filter(Boolean).join(' · ');
    const col = siteColor(s), dotSty = col ? ` style="background:${esc(col)}"` : '';
    return `<div class="site${selected === s ? ' sel' : ''}${s.covered === false ? ' nocov' : ''}" data-i="${s.i}">
      <span class="dot ${s.kind}"${dotSty}></span><div style="flex:1;min-width:0"><div class="t">${esc(s.name)}${cov}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div><button type="button" class="sEd" data-ed="${s.i}" title="Edit site (name, notes, coords, color)">✎</button></div>`;
  }).join('') + (list.length > 300 ? `<div class="stat">${(list.length - 300).toLocaleString()} more. Search to find them.</div>` : '') || (SITES.length ? '<div class="stat">No matches</div>' : '');
}
$('siteList').onclick = e => {
  const el = e.target.closest('.site'); if (!el) return;
  if (e.target.closest('.sEd')) { if (SITES_UI) SITES_UI.openEditor(SITES[+el.dataset.i]); return; }
  goSite(SITES[+el.dataset.i]);
};

async function goSite(s) {
  selected = s; renderSites(); updateLabelSel();
  // radius: chosen area, grown to fit a line/polygon (capped at 3 km)
  let R = +$('radius').value;
  if (s.kind !== 'point') R = Math.min(1500, Math.max(R, (s.box[2] - s.box[0]) / 2 + 60, (s.box[3] - s.box[1]) / 2 + 60));
  if (!INDEX || s.covered === false) {
    const [lat, lon] = s.kind === 'point'
      ? [s.geoms[0].lonlat[0][1], s.geoms[0].lonlat[0][0]]
      : ll((s.box[0] + s.box[2]) / 2, (s.box[1] + s.box[3]) / 2);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat)>90 || Math.abs(lon)>180) {
      toast('Site has invalid coordinates. Check the site geometry.', 4500);
      return;
    }
    if (document.body.classList.contains('bigmap')) toggleBig(false);
    const ok = await loadPublicArea(lat, lon, R, true);
    if (ok && s.kind === 'point') {
      const [e2, n2] = utm(lat, lon);
      frameOn(e2, n2, R, true);
    }
    return;
  }
  const E = s.kind === 'point' ? s.E : (s.box[0] + s.box[2]) / 2, N = s.kind === 'point' ? s.N : (s.box[1] + s.box[3]) / 2;
  // already loaded and inside? just fly there
  if (T && Number(T.epsg) === WORK_EPSG && T.center && E - R * 0.6 > T.x0 && E + R * 0.6 < T.x1 && N - R * 0.6 > T.y0 && N + R * 0.6 < T.y1) {
    setMode('orbit'); frameOn(s.E, s.N, R * 0.8, true); drawMini(); return;
  }
  const ok = await loadArea(E, N, R, true);
  if (ok && s.kind === 'point') frameOn(s.E, s.N, R, true);
}

// ---------- 3D overlay (pins, lines, polygons, labels) ----------
function clearOverlay() {
  pinMeshes.length = 0;
  for (const o of [...overlay.children]) {
    overlay.remove(o);
    if (o.isInstancedMesh) o.dispose();
    o.traverse(x => { if (x.geometry) x.geometry.dispose(); if (x.material) x.material.dispose(); if (x.isCSS2DObject) x.element.remove(); });
  }
}
// Lon/lat box around a box in the working coordinates (its edges are slightly curved in lon/lat)
function geoBox(x0, y0, x1, y1) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    const [lat, lon] = ll(x0 + (x1 - x0) * i / 4, y0 + (y1 - y0) * j / 4);
    a = Math.min(a, lon); c = Math.max(c, lon); b = Math.min(b, lat); d = Math.max(d, lat);
  }
  const px = (c - a) * 0.02 + 1e-5, py = (d - b) * 0.02 + 1e-5;
  return [a - px, b - py, c + px, d + py];
}
// Where the ground can have a height: the loaded area, plus the chunks around it when streaming
function groundBox() {
  const e = STREAM.active && STREAM.extent;   // moves along with the camera
  return e ? [e.x0, e.y0, e.x1, e.y1] : [T.x0, T.y0, T.x1, T.y1];
}
function drapedPoints(pts, closed, box) {
  const out = [], step = Math.max(2, T.cell * 2);
  const P = closed && (pts[0][0] !== pts.at(-1)[0] || pts[0][1] !== pts.at(-1)[1]) ? [...pts, pts[0]] : pts;
  for (let i = 0; i < P.length - 1; i++) {
    const [a, b] = [P[i], P[i + 1]], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / step));
    // Only the part of the segment over the ground needs heights
    let t0 = 0, t1 = 1;
    for (const ax of [0, 1]) {
      const d = b[ax] - a[ax], lo = box[ax] - a[ax], hi = box[ax + 2] - a[ax];
      if (!d) { if (lo > 0 || hi < 0) t1 = -1; }
      else { t0 = Math.max(t0, Math.min(lo / d, hi / d)); t1 = Math.min(t1, Math.max(lo / d, hi / d)); }
    }
    if (t0 > t1) { if (out.at(-1) !== null) out.push(null); continue; }
    const k0 = Math.max(0, Math.floor(t0 * n)), k1 = Math.min(n, Math.ceil(t1 * n) + 1);
    if (k0 > 0) out.push(null);
    for (let k = k0; k < k1; k++) {
      const t = k / n, E = a[0] + (b[0] - a[0]) * t, N = a[1] + (b[1] - a[1]) * t, z = heightAt(E, N);
      out.push(isFinite(z) ? toWorld(E, N, z + 0.15 + (T.meshStep || T.cell) * 0.15) : null);
    }
  }
  const last = P.at(-1), z = heightAt(last[0], last[1]);
  out.push(isFinite(z) ? toWorld(last[0], last[1], z + 0.15 + (T.meshStep || T.cell) * 0.15) : null);
  // split into runs where terrain exists
  const runs = []; let cur = [];
  for (const p of out) { if (p) cur.push(p); else if (cur.length) { runs.push(cur); cur = []; } }
  if (cur.length > 1) runs.push(cur);
  return runs.filter(r => r.length > 1);
}
function labelText3D(s) {
  const k = setOf(s), m = k?.labels || '';
  if (!m) return s.name || '';
  if (m === 'name') return s.name || '';
  if (m === 'folder') return s.folder || '';
  if (m === 'desc') return s.desc || '';
  if (m.startsWith('d:')) return String(s.data?.[m.slice(2)] ?? '').trim();
  return s.name || '';
}
function show3DLabel(s) {
  const k = setOf(s);
  if (!k) return true;
  let masterOn = true;
  try { if (localStorage.getItem('sw.siteLabels') === '0') masterOn = false; } catch (_) {}
  if (!masterOn) return false;
  if (k.labelsOff || k.labels === 'off') return false;
  if (k.labels) return !!labelText3D(s);
  return s.kind === 'point';
}
function makeLabel(s) {
  const el = document.createElement('div');
  el.className = 'lbl' + (s.kind !== 'point' ? ' ' + s.kind : '') + (sitePicked(s) ? ' sel' : '');
  el.textContent = labelText3D(s);
  if (siteColor(s)) el.style.borderColor = siteColor(s);
  el.onclick = e => { e.stopPropagation(); if (ID3D.armed) ID3D.site(s, e.clientX, e.clientY); else if (!ATTR.take(s, e)) goSite(s); };
  const o = new CSS2DObject(el); o.userData.site = s; o.userData.set = s.set;
  const vis = show3DLabel(s);
  o.visible = vis;
  el.style.display = vis ? '' : 'none';
  return o;
}
function syncLabels3D(setId = null) {
  let changed = false;
  for (const o of overlay.children) {
    if (!o.isCSS2DObject || !o.userData.site) continue;
    if (setId && o.userData.set !== setId) continue;
    const s = o.userData.site, txt = labelText3D(s), vis = show3DLabel(s);
    if (o.element.textContent !== txt) { o.element.textContent = txt; changed = true; }
    if (o.visible !== vis) { o.visible = vis; changed = true; }
    const disp = vis ? '' : 'none';
    if (o.element.style.display !== disp) { o.element.style.display = disp; changed = true; }
  }
  if (changed) kick();
}
// Turning the diamonds. A still orbit view draws nothing, so there they turn at 30 pictures a second and rest 30 s after the last input
const TURN = { value: 0.4 };
const pinMeshes = [];
let turnAt = 0, inputAt = performance.now();
for (const ev of ['pointermove', 'pointerdown', 'wheel', 'keydown', 'touchstart']) addEventListener(ev, () => { inputAt = performance.now(); }, { passive: true, capture: true });
const FRUSTUM = new THREE.Frustum(), SEEN = new THREE.Matrix4();
// True when the diamonds are the only thing that changed: then the names can stay as they are
function turnPins(now) {
  if (!overlay.visible || document.documentElement.dataset.motion === 'reduced' || now - turnAt < 32) return false;
  const dt = Math.min(0.1, (now - turnAt) / 1000); turnAt = now;
  if (mode === 'orbit' && now - inputAt > 30000) return false;
  // Diamonds out of view need no new picture
  FRUSTUM.setFromProjectionMatrix(SEEN.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  if (!pinMeshes.some(o => FRUSTUM.intersectsObject(o))) return false;
  TURN.value = (TURN.value + dt * 1.4) % (Math.PI * 2);
  if (dirty > 0) return false;
  set_dirty(1); return true;                                   // one picture: kick() would draw two
}
// One instanced mesh for the pin bodies. Labels remain separate click targets.
function updatePinColors(pins) {
  const color = new THREE.Color();
  pins.userData.pinSites.forEach((s, i) => {
    pins.setColorAt(i, color.set(sitePicked(s) ? 0x4fd1c5 : (siteColor(s) || 0x3aa0e0)));
  });
  pins.instanceColor.needsUpdate = true;
}
function addSitePins(points, pinH, set) {
  if (!points.length) return;
  const headR = Math.min(0.55, Math.max(0.28, pinH * 0.105));
  const stemH = Math.max(1.2, pinH - headR * 1.15);
  // Dark metallic tapered stake + grounded base disc so the pin sits solidly on the terrain
  const baseDisc = new THREE.CylinderGeometry(headR * 0.95, headR * 1.15, Math.max(0.08, headR * 0.24), 16).translate(0, Math.max(0.04, headR * 0.12), 0);
  const pole = new THREE.CylinderGeometry(headR * 0.16, headR * 0.09, stemH, 10).translate(0, stemH / 2, 0);
  const collar = new THREE.CylinderGeometry(headR * 0.34, headR * 0.22, headR * 0.28, 12).translate(0, stemH, 0);
  const stemGeo = mergeGeometries([baseDisc, pole, collar]);
  baseDisc.dispose(); pole.dispose(); collar.dispose();
  const stems = new THREE.InstancedMesh(stemGeo, new THREE.MeshStandardMaterial({ color: 0x1e2830, roughness: 0.45, metalness: 0.35 }), points.length);
  stems.userData.set = set;
  // The head is a diamond in the colour of its site. It turns in the shader, so thousands of them cost no more than one
  const headGeo = new THREE.OctahedronGeometry(headR * 1.5, 0).scale(0.86, 1.38, 0.86).translate(0, pinH + headR, 0);
  const headMat = new THREE.MeshStandardMaterial({ roughness: 0.28, metalness: 0.18, flatShading: true });
  headMat.onBeforeCompile = sh => {
    sh.uniforms.uTurn = TURN;
    sh.vertexShader = 'uniform float uTurn;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      float turn = uTurn + float(gl_InstanceID) * 1.1, cT = cos(turn), sT = sin(turn);
      transformed.xz = mat2(cT, sT, -sT, cT) * transformed.xz;`);
  };
  headMat.customProgramCacheKey = () => 'siteDiamond';
  const pins = new THREE.InstancedMesh(headGeo, headMat, points.length);
  const transform = new THREE.Matrix4();
  pins.userData.pinH = pinH + headR; pins.userData.headR = headR * 1.25; pins.userData.set = set;      // the middle of the diamond and its size, for Identify
  pins.userData.pinSites = points.map(({ base, site }, i) => {
    transform.makeTranslation(base.x, base.y, base.z);
    stems.setMatrixAt(i, transform);
    pins.setMatrixAt(i, transform);
    return site;
  });
  stems.instanceMatrix.needsUpdate = true;
  pins.instanceMatrix.needsUpdate = true;
  updatePinColors(pins);
  overlay.add(stems, pins); pinMeshes.push(pins);
}
function groupSites() { const m = new Map(); for (const s of SITES) { const l = m.get(s.set); if (l) l.push(s); else m.set(s.set, [s]); } return m; }
function buildOverlay() {
  clearOverlay();
  kick();
  if (!T || !SITES.length || document.body.classList.contains('mp-guest')) return;
  const span = Math.max(T.x1 - T.x0, T.y1 - T.y0), pinH = Math.min(7, Math.max(2.6, span / 220)), headR = Math.min(0.55, Math.max(0.28, pinH * 0.105));
  const box = groundBox(), geo = geoBox(...box), bySet = groupSites();
  for (const [set, list] of bySet) {
  const kSet = byId.get(set), fo = kSet?.fillOpacity ?? 0.18, lw = kSet?.lineWidth ?? 2;
  const pins = [], lineRuns = [], fillPos = [], fillCol = [];
  let vertexCount = 0;
  for (let si = 0; si < list.length; si++) {
    const s = list[si];
    if (siteHidden(s)) continue;
    const sb = s.box;
    if (sb && (sb[2] < box[0] || sb[0] > box[2] || sb[3] < box[1] || sb[1] > box[3])) continue;
    for (const g of s.geoms) {
      if (g.type === 'point') {
        const [E, N] = g.pts[0], z = heightAt(E, N);
        if (!isFinite(z)) continue;
        const base = toWorld(E, N, z);
        pins.push({ base, site: s });
        const lbl = makeLabel(s);
        lbl.position.copy(base); lbl.position.y += pinH + headR * 3.4; lbl.center.set(0.5, 1);      // the name stands on the diamond
        overlay.add(lbl);
      } else {
        const color = new THREE.Color(siteColor(s) || (g.type === 'line' ? 0xe8603c : 0x4fd1c5));
        // Long line: only the stretches near the loaded ground
        const parts = !g.flat ? [g.pts] : g.type === 'poly' ? (g.near(geo).length ? [g.pts] : []) : g.near(geo).map(([a,b]) => g.slice(a,b));
        for (const pts of parts) for (const run of drapedPoints(pts,g.type === 'poly',box)) {
          lineRuns.push({run,color});
          vertexCount += run.length;
        }
        // Draped 3D polygon fill mesh (triangulated in (E, N) plane with terrain heights)
        if (g.type === 'poly' && fo > 0.001 && g.pts && g.pts.length >= 3) {
          const ring = g.pts;
          const nR = (ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]) ? ring.length - 1 : ring.length;
          if (nR >= 3) {
            const contour = [];
            for (let i = 0; i < nR; i++) contour.push(new THREE.Vector2(ring[i][0], ring[i][1]));
            const holes = [];
            if (g.holes && g.holes.length) {
              const fProj = proj4('EPSG:4326', 'EPSG:' + WORK_EPSG);
              for (const h of g.holes) {
                if (h.length < 3) continue;
                const hp = h.map(p => fProj.forward(p));
                const nH = (hp.length > 1 && hp[0][0] === hp.at(-1)[0] && hp[0][1] === hp.at(-1)[1]) ? hp.length - 1 : hp.length;
                if (nH >= 3) holes.push(hp.slice(0, nH).map(p => new THREE.Vector2(p[0], p[1])));
              }
            }
            const faces = THREE.ShapeUtils.triangulateShape(contour, holes);
            const allV = [...contour, ...holes.flat()];
            const lift = 0.14 + (T.meshStep || T.cell) * 0.14;
            let zFallback = T.z0;
            const wPts = allV.map(v2 => {
              const z = heightAt(v2.x, v2.y);
              if (isFinite(z)) { zFallback = z; return toWorld(v2.x, v2.y, z + lift); }
              return null;
            });
            for (let i = 0; i < wPts.length; i++) if (!wPts[i]) wPts[i] = toWorld(allV[i].x, allV[i].y, zFallback + lift);
            for (let i = 0; i < faces.length; i++) {
              const [ia, ib, ic] = faces[i], va = wPts[ia], vb = wPts[ib], vc = wPts[ic];
              fillPos.push(va.x, va.y, va.z, vb.x, vb.y, vb.z, vc.x, vc.y, vc.z);
              fillCol.push(color.r, color.g, color.b, color.r, color.g, color.b, color.r, color.g, color.b);
            }
          }
        }
      }
    }
    if (s.kind !== 'point') {
      let lx = s.E, ly = s.N, z = heightAt(lx, ly);
      if (!isFinite(z) && s.geoms?.[0]?.pts?.length) {
        for (const p of s.geoms[0].pts) { const zp = heightAt(p[0], p[1]); if (isFinite(zp)) { lx = p[0]; ly = p[1]; z = zp; break; } }
      }
      if (isFinite(z)) {
        const lbl = makeLabel(s); lbl.position.copy(toWorld(lx, ly, z + pinH * .4)); overlay.add(lbl);
      }
    }
  }
  addSitePins(pins,pinH,set);
  if (fillPos.length) {
    const fGeo = new THREE.BufferGeometry();
    fGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(fillPos), 3).onUpload(dropCPU));
    fGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(fillCol), 3).onUpload(dropCPU));
    fGeo.computeBoundingSphere();
    const fMat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: fo * (kSet?.fade ?? 1),
      side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    });
    const fillMesh = new THREE.Mesh(fGeo, fMat);
    fillMesh.userData = { set, isFill: true };
    fillMesh.renderOrder = 1;
    overlay.add(fillMesh);
  }
  if (vertexCount) {
    const pos = new Float32Array(vertexCount*3), colors = new Float32Array(pos.length);
    const Index = vertexCount < 65535 ? Uint16Array : Uint32Array;
    const indices = new Index((vertexCount-lineRuns.length)*2);
    let v = 0, j = 0;
    for (const {run,color} of lineRuns) {
      for (let i=0; i<run.length; i++,v++) {
        run[i].toArray(pos,3*v); color.toArray(colors,3*v);
        if (i) { indices[j++] = v-1; indices[j++] = v; }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(pos,3).onUpload(dropCPU));
    geometry.setAttribute('color',new THREE.BufferAttribute(colors,3).onUpload(dropCPU));
    geometry.setIndex(new THREE.BufferAttribute(indices,1).onUpload(dropCPU));
    geometry.computeBoundingSphere();
    const lines = new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({vertexColors:true}));
    lines.userData.set = set;
    lines.visible = lw > 0;
    overlay.add(lines);
  }
  if ((byId.get(set)?.fade ?? 1) < 1) fadeSet(set);
  }
  overlay.scale.y = vex;
}
let prevSel = null;
function updateLabelSel() {
  lightSites();
  kick();
  const ch = [];
  if (prevSel && prevSel !== selected) ch.push(prevSel);
  if (selected) ch.push(selected);
  prevSel = selected;
  if (ch.length) lightOnMap(ch);
}
function lightSites() {
  overlay.traverse(o => {
    if (o.isCSS2DObject) o.element.classList.toggle('sel', sitePicked(o.userData.site));
    if (o.isInstancedMesh && o.userData.pinSites) updatePinColors(o);
  });
}

// Other files change these through a setter: an import is read-only.
export function set_SITES(v) { return SITES = v; }
export function set_selected(v) { return selected = v; }

export {
  SITES, selected, sitesChanged, loadKmz, parseKml, setWorkCRS, projectSites, markCoverage, renderSites, goSite,
  turnPins, clearOverlay, geoBox, groundBox, buildOverlay, updateLabelSel, siteHidden, siteColor, sitePicked, PICKED, pickSites, groupSites, groupOf, groupBy, SETS, SET_COLORS, addSet, putSet, pruneSets, freeName, hideSets, hideFolder, fadeSet, styleSet3D, recolorSet, syncLabels3D
};
