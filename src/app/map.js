import 'sw/sites-3d';   // keeps the start-up order: this file runs right after sites-3d.js
import { siteLayers, pointBatch, labelBatch, mercPoint } from '../site-geom.js?v=7';
import { smoothMap } from '../map-smooth.js?v=2';
import { prefetchPublicDem } from '../hrdem.js?v=4';
import { CTRL, $, PHONE, CSRS, zoneOf, WORK_EPSG, toLL, toast, esc, camera, orbit, plc, T, mode } from 'sw/core';
import { INDEX, tilesIn } from 'sw/tiles';
import { loadPublicArea, loading, loadArea } from 'sw/load-terrain';
import { CHG, applyColour } from 'sw/change';
import { LAYERS } from 'sw/layers';
import { ATTR } from 'sw/attr';
import { SHAPES } from 'sw/shapes';
import { MAKER } from 'sw/mapmaker';
import { SITES, selected, set_selected, renderSites, goSite, updateLabelSel, siteHidden, siteColor, sitePicked, PICKED, pickSites, groupSites, SETS, syncLabels3D } from 'sw/sites-3d';
import { truck } from 'sw/truck';
import { heli } from 'sw/heli';
import { fwd } from 'sw/loop';
import { PUB_LIDAR, AB_INFRA, LMAP, PROF2D, BOX2D, MEAS2D, ZBOX, SITES_UI, SWIPE } from 'sw/controls-ui';

// ======================================================================
//  MAP (Leaflet + Esri basemaps)
// ======================================================================
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const ESRI_ATTR = 'Tiles &copy; Esri — Esri, Maxar, Earthstar Geographics, GIS User Community';
const ll = (E, N) => { const [lon, lat] = toLL.forward([E, N]); return [lat, lon]; };
const utm = (lat, lon) => toLL.inverse([lon, lat]);
const map = L.map('map', { preferCanvas: true, zoomControl: false, attributionControl: true, worldCopyJump: false, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 110, wheelDebounceTime: 25 })
  .setView([56.5, -112.5], 6);
smoothMap(map, L, { zoomSpeed: () => CTRL.get().zoom });
L.control.zoom({ position: 'bottomright' }).addTo(map);
map.attributionControl?.getContainer().addEventListener('click', e => { const a = e.target.closest('a'); if (a) { a.target = '_blank'; a.rel = 'noopener'; } });      // the credits open beside the tool, not instead of it
const BASE_OPT = { maxZoom: 19, maxNativeZoom: 19, keepBuffer: 4, updateWhenZooming: false, updateInterval: 100 };
// A basemap hidden behind the LiDAR map keeps the tiles it has but downloads nothing until it shows again.
const BaseLayer = L.TileLayer.extend({
  paused: false,
  _update(center) { if (!this.paused) L.TileLayer.prototype._update.call(this, center); },
  setPaused(v) { if (this.paused === v) return; this.paused = v; if (!v && this._map) this._resetView(); },
});
const BASE = {
  img: [new BaseLayer(ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { ...BASE_OPT, attribution: ESRI_ATTR })],
  topo: [new BaseLayer(ESRI + 'World_Topo_Map/MapServer/tile/{z}/{y}/{x}', { ...BASE_OPT, attribution: 'Tiles &copy; Esri' })],
  street: [new BaseLayer(ESRI + 'World_Street_Map/MapServer/tile/{z}/{y}/{x}', { ...BASE_OPT, attribution: 'Tiles &copy; Esri' })],
};
let baseOn = null, baseShown = null;
function showBase(k) {
  if (k === baseShown) return;
  (BASE[baseShown] || []).forEach(l => map.removeLayer(l));
  baseShown = k;
  (BASE[k] || []).forEach(l => l.addTo(map));
}
// LiDAR map with a folder open: what fills the space around the tiles. The satellite map keeps its own basemap.
const LIDAR_BG = {
  value: (() => { try { const v = localStorage.getItem('sw.lidBg'); return ['hrdem', 'img', 'topo', 'street', 'none'].includes(v) ? v : 'hrdem'; } catch (e) { return 'hrdem'; } })(),
  set(v) { this.value = v; try { localStorage.setItem('sw.lidBg', v); } catch (e) {} this.sync(); LMAP.refresh(); },
  sync() {
    if (typeof LMAP === 'undefined') return;
    const local = LMAP.on && !!INDEX;
    const own = local && this.value !== 'hrdem';
    showBase(own ? this.value : baseOn);
    const hidden = LMAP.on && !own && LMAP.alpha >= 0.99;
    for (const l of BASE[baseShown] || []) l.setPaused(hidden);
    document.body.classList.toggle('lidBase', own);
    document.body.classList.toggle('lidLocal', local);
  },
};
$('lidBg').value = LIDAR_BG.value;
$('lidBg').onchange = e => { e.target.blur(); LIDAR_BG.set(e.target.value); };
function setBase(k) {
  baseOn = BASE[k] ? k : 'img'; showBase(baseOn); $('basemap').value = baseOn; $('mapWrap').classList.toggle('mono', baseOn === 'dark');
  try { PUB_LIDAR.syncLabels(); } catch (e) {}
  try { localStorage.setItem('sw_base3', baseOn); } catch (e) {}
}
setBase((() => { try { return localStorage.getItem('sw_base3'); } catch (e) { return null; } })() || 'img');
$('basemap').onchange = e => setBase(e.target.value);

const covLayer = L.layerGroup().addTo(map);
const siteLayer = L.layerGroup().addTo(map);
const areaLayer = L.layerGroup().addTo(map);
let goMarker = null;
const camMarker = L.marker([0, 0], { interactive: false, zIndexOffset: 1000, icon: L.divIcon({ className: 'youAre', iconSize: [28, 28], iconAnchor: [14, 14],
  html: '<svg class="camIcon" viewBox="0 0 28 28"><g id="camRot"><path d="M14 2 L22 22 L14 17 L6 22 Z" fill="#e0a43a" stroke="#1a1205" stroke-width="1.5"/></g></svg>' }) });

const sqLatLngs = (E, N, R) => [ll(E - R, N - R), ll(E + R, N - R), ll(E + R, N + R), ll(E - R, N + R)];

// LiDAR coverage: merges contiguous horizontal tile runs and collinear outer borders (6-12x fewer polygons & proj4 calls on 3,800+ tiles)
function drawCoverage() {
  covLayer.clearLayers();
  if (!INDEX) return;
  const fill = { stroke: false, fillColor: '#4fd1c5', fillOpacity: 0.16, interactive: false };
  const key = (x, y) => Math.round(x) + ',' + Math.round(y);
  const have = new Set();
  const rows = new Map();
  for (const t of INDEX.tiles) {
    have.add(key(t.x0, t.y0));
    const rk = Math.round(t.y0) + '|' + Math.round(t.y1);
    let arr = rows.get(rk); if (!arr) { arr = []; rows.set(rk, arr); }
    arr.push(t);
  }
  const rings = [];
  for (const arr of rows.values()) {
    arr.sort((a, b) => a.x0 - b.x0);
    let x0 = arr[0].x0, x1 = arr[0].x1, y0 = arr[0].y0, y1 = arr[0].y1;
    const flush = () => {
      rings.push([[ll(x0, y0), ll(x1, y0), ll(x1, y1), ll(x0, y1)]]);
    };
    for (let i = 1; i < arr.length; i++) {
      const t = arr[i];
      if (Math.abs(t.x0 - x1) <= 1.5 && Math.abs(t.y0 - y0) <= 1.5 && Math.abs(t.y1 - y1) <= 1.5) {
        if (t.x1 > x1) x1 = t.x1;
      } else {
        flush();
        x0 = t.x0; x1 = t.x1; y0 = t.y0; y1 = t.y1;
      }
    }
    flush();
  }
  // Collect exposed outer edges and merge collinear horizontal/vertical segments
  const hEdges = new Map(), vEdges = new Map();
  const pushEdge = (map, fixed, a, b) => {
    const k = Math.round(fixed);
    let arr = map.get(k); if (!arr) { arr = []; map.set(k, arr); }
    arr.push([a, b, fixed]);
  };
  for (const t of INDEX.tiles) {
    const w = t.x1 - t.x0, h = t.y1 - t.y0;
    if (!have.has(key(t.x0, t.y0 - h))) pushEdge(hEdges, t.y0, t.x0, t.x1);
    if (!have.has(key(t.x0, t.y1))) pushEdge(hEdges, t.y1, t.x0, t.x1);
    if (!have.has(key(t.x0 - w, t.y0))) pushEdge(vEdges, t.x0, t.y0, t.y1);
    if (!have.has(key(t.x1, t.y0))) pushEdge(vEdges, t.x1, t.y0, t.y1);
  }
  const segs = [];
  for (const arr of hEdges.values()) {
    arr.sort((a, b) => a[0] - b[0]);
    let a = arr[0][0], b = arr[0][1], y = arr[0][2];
    for (let i = 1; i < arr.length; i++) {
      if (Math.abs(arr[i][0] - b) <= 1.5) { if (arr[i][1] > b) b = arr[i][1]; }
      else { segs.push([ll(a, y), ll(b, y)]); a = arr[i][0]; b = arr[i][1]; y = arr[i][2]; }
    }
    segs.push([ll(a, y), ll(b, y)]);
  }
  for (const arr of vEdges.values()) {
    arr.sort((a, b) => a[0] - b[0]);
    let a = arr[0][0], b = arr[0][1], x = arr[0][2];
    for (let i = 1; i < arr.length; i++) {
      if (Math.abs(arr[i][0] - b) <= 1.5) { if (arr[i][1] > b) b = arr[i][1]; }
      else { segs.push([ll(x, a), ll(x, b)]); a = arr[i][0]; b = arr[i][1]; x = arr[i][2]; }
    }
    segs.push([ll(x, a), ll(x, b)]);
  }
  if (rings.length) covLayer.addLayer(L.polygon(rings, fill));
  if (segs.length) covLayer.addLayer(L.polyline(segs, { color: '#4fd1c5', weight: 1.5, opacity: 0.9, interactive: false }));
}

let lineLayer = null;
function siteShape(g, look) {
  const turn = p => p.map(([lon, lat]) => [lat, lon]);
  lineLayer ||= siteLayers(L);
  return g.holes?.length ? L.polygon([g.lonlat, ...g.holes].map(turn), look) : g.flat ? lineLayer(g, look) : (g.type === 'line' ? L.polyline : L.polygon)(turn(g.lonlat), look);
}
// 2D map pointer tool: 'pan' (default — drag pans, double-click zooms, click site selects with Open in 3D button)
// or 'open3d' (explicit tool — click drops 3D area pin, double-click or click site opens 3D immediately).
const MAP_TOOL = (() => {
  let cur = 'pan';
  const listeners = [];
  function sync() {
    const is3d = cur === 'open3d';
    document.body.classList.toggle('open3dMode', is3d);
    if (map.doubleClickZoom) { if (is3d) map.doubleClickZoom.disable(); else map.doubleClickZoom.enable(); }
    const c = map.getContainer();
    if (c && !AB_INFRA?.identifyArmed && !(typeof ZBOX !== 'undefined' && ZBOX?.armed) && !(typeof PROF2D !== 'undefined' && PROF2D?.armed) && !(typeof MEAS2D !== 'undefined' && MEAS2D?.armed) && !(typeof SITES_UI !== 'undefined' && SITES_UI?.busy)) {
      c.style.cursor = is3d ? 'crosshair' : '';
    }
    for (const fn of listeners) try { fn(cur); } catch (e) {}
  }
  function set(next, quiet) {
    const m = next === 'open3d' ? 'open3d' : 'pan';
    if (m === 'open3d') {
      try { AB_INFRA.setIdentify(false); } catch (e) {}
      if (typeof ZBOX !== 'undefined' && ZBOX.armed) ZBOX.cancel();
      if (typeof PROF2D !== 'undefined' && PROF2D.armed) PROF2D.cancel();
      if (typeof MEAS2D !== 'undefined' && MEAS2D.armed) MEAS2D.cancel();
      if (typeof CHG !== 'undefined' && CHG.armed) CHG.arm(false);
      if (typeof SHAPES !== 'undefined' && SHAPES.tool) SHAPES.disarm();
    }
    cur = m;
    sync();
    if (!quiet && cur === 'open3d') toast('Open 3D tool: click anywhere to place a 3D area pin, or double-click to open 3D', 2400);
  }
  // One map tool at a time: switches the others off
  function alone(keep) {
    if (keep !== 'id' && AB_INFRA.identifyArmed) AB_INFRA.setIdentify(false);
    if (keep !== 'chg' && CHG.armed) CHG.arm(false);
    for (const [k, t] of [['prof', PROF2D], ['meas', MEAS2D], ['box', BOX2D], ['zoom', ZBOX]]) if (keep !== k && t?.armed) t.cancel();
    if (SHAPES.tool) SHAPES.disarm();
  }
  return {
    set, alone,
    // True while a click on the map belongs to a tool, so that features and markers must not take it
    get busy() { return !!(AB_INFRA.identifyArmed || CHG.armed || PROF2D?.armed || MEAS2D?.armed || BOX2D?.busy || ZBOX?.busy || SITES_UI?.busy || SHAPES.tool || MAKER.on); },
    onChange(fn) { listeners.push(fn); },
    get mode() { return cur; },
    get isOpen3D() { return cur === 'open3d'; },
  };
})();

// Global site-labels master toggle (works with per-layer k.labels: '' | 'name' | 'folder' | 'd:<col>')
let siteLabelsOn = true;
try { const v = localStorage.getItem('sw.siteLabels'); if (v === '0') siteLabelsOn = false; } catch (e) {}
function labelTextOf(s, mode) {
  if (!mode) return '';
  if (mode === 'name') return s.name || '';
  if (mode === 'folder') return s.folder || '';
  if (mode === 'desc') return s.desc || '';
  if (mode.startsWith('d:')) return String(s.data?.[mode.slice(2)] ?? '').trim();
  return '';
}
function siteLabelsActive() {
  return siteLabelsOn && SETS.some(k => !k.hide && !!k.labels);
}
function setSiteLabelsOn(v) {
  siteLabelsOn = !!v;
  try { localStorage.setItem('sw.siteLabels', siteLabelsOn ? '1' : '0'); } catch (e) {}
  if (siteLabelsOn && SITES.length && !SETS.some(k => !!k.labels)) {
    for (const k of SETS) k.labels = 'name';
    SITES_UI?.metaChanged?.(false);
  }
  refreshSiteLabelsOnMap();
  syncLabels3D();
}

// A click on a feature on the map selects it in Pan mode (with an Open in 3D button), opens 3D in Open 3D mode, or shows details while Identify is on
function siteClick(ev, s) {
  L.DomEvent.stop(ev);
  if (claimed(ev) || MAKER.on || SHAPES.siteClick(ev, s) || toolClick(ev)) return;
  if (ATTR.take(s, ev.originalEvent)) return;
  if (MAP_TOOL.isOpen3D) { goSite(s); return; }
  const prev = selected;
  set_selected(s);
  updateLabelSel();
  lightOnMap(prev && prev !== s ? [prev, s] : [s]);
  if (!document.body.classList.contains('bigmap')) renderSites();
  PIN.showSite(s);
}
function siteMenu(ev, s) { L.DomEvent.stop(ev); if (!SHAPES.menu() && SITES_UI) SITES_UI.openEditor(s); }
function identifyOnMap(at) {
  const [E, N] = utm(at.lat, at.lng);
  AB_INFRA.identifyAt(at, LMAP.sampleAt ? LMAP.sampleAt(E, N) : null);
}
// The map redraws at once when it is open, otherwise when it opens next: a large KMZ takes a while.
let sitesStale = false;
let checkPicked = null;                                       // set by PIN: the bar at the bottom names a site that may be gone or renamed
function sitesChangedOnMap() { sitesStale = true; checkPicked?.(); if (document.body.classList.contains('bigmap')) flushSitesOnMap(); }
function flushSitesOnMap() { if (sitesStale) drawSitesOnMap(); }
// Room to leave at the top left when fitting something in view: the bars, and the Layers panel when it is open
function mapPad() { if (PHONE) return [24, 68]; const p = $('layers'); return [p && p.offsetWidth ? p.offsetLeft + p.offsetWidth + 14 : 24, 68]; }
function mapPadEnd() { const p = $('attr'); return [24, p && p.offsetHeight ? p.offsetHeight + 24 : 24]; }                    // and at the bottom: the attribute table
// The look of a site on the map. Selecting some only changes their look; drawing them all again takes long with a big list.
const drawn = new Map();                                      // non-point site → its map layers, with their geometry
const drawnSet = new Map();                                   // setId → [[lyr, g, s], ...] for non-point shapes
const pointBatches = new Map();                               // setId → single batched Canvas layer for all point sites in that set
const shapeLabelBatches = new Map();                          // setId → single batched Canvas label layer for line/poly sites
let ptBatchMaker = null, lblBatchMaker = null;
const pointFill = s => siteColor(s) || (s.covered === false ? '#7a8a94' : '#3aa0e0');
function pointMerc(s) {
  const ll0 = s.geoms?.[0]?.lonlat?.[0];
  if (ll0) {
    const lon = ll0[0], lat = ll0[1];
    if (s._mLon === lon && s._mLat === lat) return [s._mx, s._my];
    const [mx, my] = mercPoint(lon, lat);
    s._mLon = lon; s._mLat = lat; s._mx = mx; s._my = my;
    return [mx, my];
  }
  const [lat, lon] = ll(s.E, s.N);
  return mercPoint(lon, lat);
}
function siteLook(s, g, k) {
  const sel = sitePicked(s), a = sel ? 1 : k?.fade ?? 1, own = siteColor(s);
  const lw = k?.lineWidth ?? (g.type === 'line' ? 3 : 2);
  const fo = k?.fillOpacity ?? 0.18;
  if (g.type === 'line') return { color: sel ? '#7ef9ff' : own || '#e8603c', weight: sel ? Math.max(4, lw + 2) : lw, stroke: sel || lw > 0, opacity: a };
  if (g.type !== 'point') return { color: sel ? '#7ef9ff' : own || '#4fd1c5', weight: sel ? Math.max(3, lw + 1.5) : lw, stroke: sel || lw > 0, opacity: a, fillColor: sel ? '#4fd1c5' : own || '#4fd1c5', fillOpacity: (sel ? Math.max(0.24, fo) : fo) * a };
  return { radius: sel ? 7 : 5.5, color: '#0f1418', weight: 1.5, opacity: a, fillOpacity: a, fillColor: sel ? '#7ef9ff' : own || (s.covered === false ? '#7a8a94' : '#3aa0e0') };
}
function refreshSiteLabelsOnMap(setId = null) {
  syncLabels3D(setId);
  if (!document.body.classList.contains('bigmap') || sitesStale) return sitesChangedOnMap();
  const targets = setId ? SETS.filter(x => x.id === setId) : SETS;
  for (const k of targets) {
    const show = siteLabelsOn && !k.hide && !!k.labels;
    const batch = pointBatches.get(k.id);
    if (batch) batch.setLabels(show, show ? s => labelTextOf(s, k.labels) : null);
    const prevLbl = shapeLabelBatches.get(k.id);
    if (prevLbl) { siteLayer.removeLayer(prevLbl); shapeLabelBatches.delete(k.id); }
    const shapes = drawnSet.get(k.id);
    if (show && shapes && shapes.length) {
      lblBatchMaker ||= labelBatch(L);
      const seen = new Set(), items = [];
      for (const [, , s] of shapes) {
        if (seen.has(s) || siteHidden(s)) continue;
        seen.add(s);
        const lbl = labelTextOf(s, k.labels);
        if (!lbl || !isFinite(s.E) || !isFinite(s.N)) continue;
        const [lat, lon] = ll(s.E, s.N), [mx, my] = mercPoint(lon, lat);
        items.push({ s, mx, my, picked: sitePicked(s), lbl });
      }
      if (items.length) {
        const lb = lblBatchMaker({ opacity: k.fade ?? 1 });
        lb.setItems(items);
        shapeLabelBatches.set(k.id, lb);
        siteLayer.addLayer(lb);
      }
    }
  }
}
function styleSetOnMap(setId) {
  if (!document.body.classList.contains('bigmap') || sitesStale) return sitesChangedOnMap();
  const k = SETS.find(x => x.id === setId);
  if (!k) return;
  const a = k.fade ?? 1;
  const batch = pointBatches.get(setId);
  if (batch) {
    batch.options.opacity = a; batch.options.fillOpacity = a;
    batch.restyle(it => { it.fill = pointFill(it.s); it.picked = sitePicked(it.s); });
  }
  const lb = shapeLabelBatches.get(setId);
  if (lb) { lb.options.opacity = a; lb.redraw(); }
  for (const [lyr, g, s] of drawnSet.get(setId) || []) lyr.setStyle(siteLook(s, g, k));
}
function lightOnMap(list) {
  if (!document.body.classList.contains('bigmap') || sitesStale) return sitesChangedOnMap();
  const sets = new Map(SETS.map(k => [k.id, k])), dirtyBatches = new Set(), dirtyLabels = new Set();
  for (const s of list) {
    if (s.kind === 'point' && pointBatches.has(s.set)) dirtyBatches.add(s.set);
    if (shapeLabelBatches.has(s.set)) dirtyLabels.add(s.set);
    for (const [lyr, g] of drawn.get(s) || []) { lyr.setStyle(siteLook(s, g, sets.get(s.set))); if (sitePicked(s)) lyr.bringToFront(); }
  }
  for (const id of dirtyBatches) {
    const b = pointBatches.get(id);
    if (b) b.restyle(it => { it.picked = sitePicked(it.s); });
  }
  for (const id of dirtyLabels) {
    const lb = shapeLabelBatches.get(id);
    if (lb) { for (const it of lb._items) it.picked = sitePicked(it.s); lb.redraw(); }
  }
}
function drawSitesOnMap() {
  sitesStale = false;
  siteLayer.clearLayers(); drawn.clear(); drawnSet.clear(); pointBatches.clear(); shapeLabelBatches.clear();
  ptBatchMaker ||= pointBatch(L);
  lblBatchMaker ||= labelBatch(L);
  const bySet = groupSites();
  const tipFor = (s, k) => esc(s.name) + (s.folder || SETS.length > 1 ? ` <span style="opacity:.65">· ${esc(s.folder || k.name)}</span>` : '') + `<br><span style="opacity:.6;font-size:10px">${AB_INFRA.identifyArmed ? 'Click for details' : SHAPES.on ? 'Click to select' : MAP_TOOL.isOpen3D ? 'Click to open in 3D' : 'Click to select'} · Right-click to edit</span>`;
  for (const k of [...SETS].reverse()) {           // the top layer is drawn last
    const list = bySet.get(k.id);
    if (!list || k.hide) continue;
    const pts = [], setShapes = [], shapeLblItems = [];
    const showLbl = siteLabelsOn && !!k.labels;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (siteHidden(s)) continue;
      if (s.kind === 'point' && s.geoms.length === 1) {
        const [mx, my] = pointMerc(s);
        pts.push({ s, mx, my, fill: pointFill(s), picked: sitePicked(s), lbl: showLbl ? labelTextOf(s, k.labels) : '' });
        continue;
      }
      const mine = []; drawn.set(s, mine);
      const tipTxt = () => tipFor(s, k);
      for (const g of s.geoms) {
        if (g.type === 'point') continue;
        const lyr = siteShape(g, siteLook(s, g, k)); mine.push([lyr, g]); setShapes.push([lyr, g, s]);
        lyr.bindTooltip(tipTxt, { className: 'sw', sticky: true })
          .on('click', ev => siteClick(ev, s))
          .on('contextmenu', ev => siteMenu(ev, s));
        siteLayer.addLayer(lyr);
      }
      if (showLbl && s.kind !== 'point' && isFinite(s.E) && isFinite(s.N)) {
        const lbl = labelTextOf(s, k.labels);
        if (lbl) {
          const [lat, lon] = ll(s.E, s.N), [mx, my] = mercPoint(lon, lat);
          shapeLblItems.push({ s, mx, my, picked: sitePicked(s), lbl });
        }
      }
      if (s.kind === 'point') {
        const [mx, my] = pointMerc(s);
        pts.push({ s, mx, my, fill: pointFill(s), picked: sitePicked(s), lbl: showLbl ? labelTextOf(s, k.labels) : '' });
      }
    }
    if (setShapes.length) drawnSet.set(k.id, setShapes);
    if (shapeLblItems.length) {
      const lb = lblBatchMaker({ opacity: k.fade ?? 1 });
      lb.setItems(shapeLblItems);
      shapeLabelBatches.set(k.id, lb);
      siteLayer.addLayer(lb);
    }
    if (pts.length) {
      const a = k.fade ?? 1;
      const batch = ptBatchMaker({ opacity: a, fillOpacity: a, showLabels: showLbl }, s => tipFor(s, k));
      batch.setItems(pts);
      batch.on('click', ev => { if (batch.hit) siteClick(ev, batch.hit.s); });
      batch.on('contextmenu', ev => { if (batch.hit) siteMenu(ev, batch.hit.s); });
      pointBatches.set(k.id, batch);
      siteLayer.addLayer(batch);
    }
  }
}

// called whenever sites / loaded area / selection change
function drawMini() {
  sitesChangedOnMap();
  areaLayer.clearLayers();
  if (T && !map.hasLayer(camMarker)) camMarker.addTo(map);
}
// called whenever the folder index or the KMZ changes: redraw and fit the map cleanly without mid-fade jitter
function miniFit(instant = true) {
  drawCoverage(); drawMini();
  map.invalidateSize(false);
  const b = L.latLngBounds([]);
  if (INDEX) { const x = INDEX.bounds; b.extend(ll(x.x0, x.y0)); b.extend(ll(x.x1, x.y1)); }
  if (SITES.length) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < SITES.length; i++) {
      const sb = SITES[i].box; if (!sb) continue;
      if (sb[0] < x0) x0 = sb[0]; if (sb[1] < y0) y0 = sb[1];
      if (sb[2] > x1) x1 = sb[2]; if (sb[3] > y1) y1 = sb[3];
    }
    if (x0 < Infinity) { b.extend(ll(x0, y0)); b.extend(ll(x1, y1)); }
  }
  if (b.isValid()) map.fitBounds(b, { paddingTopLeft: mapPad(), paddingBottomRight: mapPadEnd(), animate: !instant });
}
function showLoadedOnMap() {
  if (!T) return;
  const b = L.latLngBounds([ll(T.x0, T.y0), ll(T.x1, T.y1)]);
  if (!map.getBounds().contains(b) || map.getZoom() < 11) map.fitBounds(b.pad(1.5), { maxZoom: 15 });
}

// (no square follows the pointer: click drops the pin and its square; double-click or Load around view loads)
// Option A clean 2D selection: clicking drops a minimal target dot + slim bottom-center action pill (no white box over the raster).
// Footprint outline appears softly only while dragging the dot, hovering action buttons, or changing area size.
const PIN = (() => {
  const mkIcon = chg => L.divIcon({ className: chg ? 'swDot chg' : 'swDot', iconSize: [16, 16], iconAnchor: [8, 8], html: '<i></i>' });
  const sq = L.polygon([], { color: '#4fd1c5', weight: 1.5, dashArray: '5 5', fill: true, fillColor: '#4fd1c5', fillOpacity: 0.04, interactive: false });
  const bar = document.createElement('div');
  bar.id = 'mapAct'; bar.className = 'hidden';
  document.body.appendChild(bar);
  let mk = null, dragging = false, hovering = false, dragged = 0, szTimer = 0, boxHooks = null, pickedSite = null;
  const covered = (E, N) => { if (!INDEX) return false; const R = +$('radius').value; return tilesIn(E - R, N - R, E + R, N + R).length > 0; };
  const pos = () => { const { lat, lng } = mk.getLatLng(); return utm(lat, lng); };
  const llBox = (lat, lng, R) => {
    const dLat = R / 111320, dLon = R / (111320 * Math.max(0.15, Math.cos(lat * Math.PI / 180)));
    return [[lat - dLat, lng - dLon], [lat - dLat, lng + dLon], [lat + dLat, lng + dLon], [lat + dLat, lng - dLon]];
  };

  function syncFootprint() {
    if (!mk) { if (map.hasLayer(sq)) map.removeLayer(sq); return; }
    const want = dragging || hovering || !!szTimer;
    if (!want) { if (map.hasLayer(sq)) map.removeLayer(sq); return; }
    const { lat, lng } = mk.getLatLng(), [E, N] = utm(lat, lng), R = +$('radius').value, localOk = covered(E, N);
    const col = '#4fd1c5';
    sq.setLatLngs(localOk ? sqLatLngs(E, N, R) : llBox(lat, lng, R)).setStyle({ color: col, fillColor: col, weight: 1.5, dashArray: '5 5', fillOpacity: 0.045 });
    if (!map.hasLayer(sq)) sq.addTo(map);
  }
  function szOptions() {
    return [...$('radius').options].map(o => `<option value="${o.value}"${o.value === $('radius').value ? ' selected' : ''}>${esc(o.textContent)}</option>`).join('');
  }
  function renderBar() {
    if (boxHooks) {
      bar.innerHTML = `<span class="maMeta">${esc(boxHooks.label)}</span>` +
        `<button type="button" class="maPri" data-a="3d">Open in 3D</button>` +
        `<button type="button" class="maX" data-a="x" title="Dismiss (Esc)">✕</button>`;
      bar.classList.remove('hidden');
      return;
    }
    if (pickedSite) {
      const s = pickedSite, k = SETS.find(x => x.id === s.set);
      const sub = s.folder || (SETS.length > 1 && k ? k.name : '');
      bar.innerHTML = `<span class="maMeta" title="${esc(s.name)}">${esc(s.name)}${sub ? ` <small>· ${esc(sub)}</small>` : ''}</span>` +
        `<button type="button" class="maPri" data-a="site3d">Open in 3D</button>` +
        `<button type="button" class="maSec" data-a="siteEd">Edit</button>` +
        (!PHONE ? `<button type="button" class="maSec" data-a="siteTbl">Table</button>` : '') +
        `<button type="button" class="maX" data-a="x" title="Dismiss (Esc)">✕</button>`;
      bar.classList.remove('hidden');
      return;
    }
    if (!mk) { bar.classList.add('hidden'); return; }
    const [E, N] = pos(), localOk = covered(E, N);
    const sz = `<select class="maSz" title="3D area size">${szOptions()}</select>`;
    bar.innerHTML = `<button type="button" class="maPri" data-a="3d">${localOk ? 'Open in 3D' : 'Open in 3D (Public)'}</button>${sz}<button type="button" class="maX" data-a="x" title="Dismiss (Esc)">✕</button>`;
    bar.classList.remove('hidden');
  }
  bar.addEventListener('pointerdown', e => e.stopPropagation());
  bar.addEventListener('mouseenter', () => { hovering = true; syncFootprint(); });
  bar.addEventListener('mouseleave', () => { hovering = false; syncFootprint(); });
  bar.addEventListener('change', e => {
    const sel = e.target.closest('.maSz'); if (!sel) return;
    $('radius').value = sel.value;
    try { localStorage.setItem('sw.radius', sel.value); } catch (err) {}
    clearTimeout(szTimer); szTimer = setTimeout(() => { szTimer = 0; syncFootprint(); }, 1100);
    syncFootprint();
  });
  bar.addEventListener('click', e => {
    e.stopPropagation();
    const b = e.target.closest('button[data-a]'); if (!b) return;
    b.blur();
    const a = b.dataset.a;
    if (boxHooks) {
      const h = boxHooks;
      if (a === '3d') h.on3D();
      else if (a === 'chg') h.onChg();
      else if (a === 'x') h.onClear();
      return;
    }
    if (pickedSite) {
      const s = pickedSite;
      if (a === 'site3d') { hide(); goSite(s); }
      else if (a === 'siteEd') { SITES_UI?.openEditor?.(s); }
      else if (a === 'siteTbl') { ATTR.find(s); }
      else if (a === 'x') hide();
      return;
    }
    if (a === '3d') go();
    else if (a === 'chg') go({ stay2d: true, change: true });
    else if (a === 'x') hide();
  });

  function refresh() {
    if (boxHooks || pickedSite) { renderBar(); return; }
    if (!mk) return;
    mk.setIcon(mkIcon(false));
    renderBar();
    syncFootprint();
    const { lat, lng } = mk.getLatLng(), [pE, pN] = utm(lat, lng);
    if (!covered(pE, pN)) prefetchPublicDem(lat, lng, +$('radius').value);
  }
  async function go(opts = {}) {
    if (!mk || loading) return;
    const stay2d = !!opts.stay2d, change = !!opts.change;
    const { lat, lng } = mk.getLatLng(), [E, N] = utm(lat, lng), localOk = covered(E, N);
    const wasChg = $('colour').value === 'chg';
    hide(); if (goMarker) { map.removeLayer(goMarker); goMarker = null; }
    const wasBig = !stay2d && document.body.classList.contains('bigmap');
    const loadedOk = localOk
      ? await loadArea(E, N, +$('radius').value, false, null, null, stay2d ? { fast2D: true } : undefined)
      : await loadPublicArea(lat, lng, +$('radius').value, false);
    if (!loadedOk) return;
    if (change && !CHG.files.length && !PHONE) LAYERS.compare();
    else if (change) {
      $('colour').value = 'chg';
      if (!CHG.files.length) { toast('Choose a comparison LiDAR folder for Change Detection', 3200); CHG.pick('dir'); }
      else if (stay2d || !wasChg) await applyColour('chg');
    }
    if (wasBig && document.body.classList.contains('bigmap')) {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      toggleBig(false);
    }
    if (stay2d && typeof LMAP !== 'undefined' && LMAP.on) { LMAP.refresh(); drawMini(); hide(); }
  }
  const defaultGo = () => go();
  function openAt(latlng) {
    place(latlng);
    if (mk) defaultGo();
  }
  function showSite(s) {
    if (mk) { map.removeLayer(mk); mk = null; }
    if (map.hasLayer(sq)) map.removeLayer(sq);
    boxHooks = null;
    pickedSite = s || null;
    renderBar();
  }
  function place(latlng, isHere) {
    if (goMarker) { map.removeLayer(goMarker); goMarker = null; }
    if (isHere) { hide(); return; }
    if (typeof BOX2D !== 'undefined' && BOX2D.hasBox) BOX2D.cancel();
    if (typeof MEAS2D !== 'undefined' && MEAS2D.open) MEAS2D.cancel();
    boxHooks = null; pickedSite = null;
    if (!mk) {
      mk = L.marker(latlng, { icon: mkIcon(false), draggable: true, autoPan: true, keyboard: false }).addTo(map);
      mk.on('dragstart', () => { dragging = true; dragged = performance.now(); syncFootprint(); });
      mk.on('drag', () => { syncFootprint(); });
      mk.on('dragend', () => { dragging = false; dragged = performance.now(); renderBar(); syncFootprint(); });
      mk.on('click', e => { L.DomEvent.stopPropagation(e); if (performance.now() - dragged > 250) defaultGo(); });
    } else {
      mk.setLatLng(latlng); mk.setIcon(mkIcon(false));
    }
    renderBar();
    syncFootprint();
    const [pE, pN] = utm(latlng.lat, latlng.lng);
    if (!covered(pE, pN)) prefetchPublicDem(latlng.lat, latlng.lng, +$('radius').value);
  }
  function showBox(w, h, on3D, onChg, onClear) {
    if (mk) { map.removeLayer(mk); mk = null; }
    if (map.hasLayer(sq)) map.removeLayer(sq);
    pickedSite = null;
    boxHooks = { label: `${Math.round(w)} × ${Math.round(h)} m`, on3D, onChg, onClear };
    renderBar();
  }
  function clearBox() {
    if (!boxHooks) return;
    boxHooks = null;
    if (!mk && !pickedSite) bar.classList.add('hidden'); else renderBar();
  }
  function hide() {
    const prevPicked = pickedSite;
    clearTimeout(szTimer); szTimer = 0; dragging = false; hovering = false; boxHooks = null; pickedSite = null;
    if (mk) { map.removeLayer(mk); mk = null; }
    if (map.hasLayer(sq)) map.removeLayer(sq);
    bar.classList.add('hidden');
    if (prevPicked) {
      if (selected === prevPicked) {
        set_selected(null);
        updateLabelSel();
        lightOnMap([prevPicked]);
      }
      if (PICKED.size) pickSites([]);
    }
  }
  // In default Pan mode Leaflet handles double-click zoom; in Open 3D mode double-click opens 3D right at that spot.
  map.on('dblclick', e => {
    if (toolTail) { toolTail = false; return; }
    if (MAKER.on || SHAPES.doubleClick()) return;
    if (typeof AB_INFRA !== 'undefined' && AB_INFRA.identifyArmed) { identifyOnMap(e.latlng); return; }
    if (typeof MEAS2D !== 'undefined' && MEAS2D.armed) { MEAS2D.finish(); return; }
    if ((typeof CHG !== 'undefined' && CHG.armed) || (typeof PROF2D !== 'undefined' && PROF2D.armed) || (typeof BOX2D !== 'undefined' && BOX2D.busy) || (typeof ZBOX !== 'undefined' && ZBOX.busy)) return;
    if (MAP_TOOL.isOpen3D) openAt(e.latlng);
  });
  checkPicked = () => {
    if (!pickedSite) return;
    if (SITES[pickedSite.i] === pickedSite && !siteHidden(pickedSite)) { renderBar(); return; }
    pickedSite = null; if (mk || boxHooks) renderBar(); else bar.classList.add('hidden');
  };
  return { place, openAt, showSite, hide, refresh, showBox, clearBox, here: () => { hide(); }, get active() { return !!(mk || boxHooks || pickedSite); } };
})();
let toolTail = false;   // a click just finished a measurement or profile: the rest of a double-click must not reach the map
// A click goes to the tool that is on, wherever it lands: bare map, a site or a marker. Both say whether they took it.
function claimed(e) {
  if (toolTail && e.originalEvent?.detail > 1) return true;
  toolTail = false;
  return ZBOX.consumeClick() || ZBOX.busy || SITES_UI.onMapClick(e.latlng) || SITES_UI.consumeClick();
}
function toolClick(e) {
  if (INDEX && typeof CHG !== 'undefined' && CHG.armed) {
    const [E, N] = utm(e.latlng.lat, e.latlng.lng);
    CHG.probeAt(E, N);
    return true;
  }
  if (typeof PROF2D !== 'undefined' && PROF2D.armed) {
    PROF2D.onMapClick(e.latlng); toolTail = !PROF2D.armed;
    return true;
  }
  if (typeof AB_INFRA !== 'undefined' && AB_INFRA.identifyArmed) { identifyOnMap(e.latlng); return true; }
  if (typeof MEAS2D !== 'undefined' && MEAS2D.armed) {
    MEAS2D.onMapClick(e.latlng); toolTail = !MEAS2D.armed;
    return true;
  }
  return false;
}
// For markers with a click of their own: true when a tool took the click
function toolTook(e) { return MAP_TOOL.busy && (claimed(e) || MAKER.on || SHAPES.mapClick(e) || toolClick(e)); }
map.on('click', e => {
  if (claimed(e) || BOX2D.consumeClick() || MAKER.on || SHAPES.mapClick(e) || toolClick(e)) return;
  if (MAP_TOOL.isOpen3D) PIN.place(e.latlng);
  else unpickOnMap();
});
// Lets go of the pin and of every selected site. False when there was nothing. Escape does this too, in layout.js.
function unpickOnMap(esc) {
  if (esc && (SHAPES.on || MAKER.on)) return false;            // they use Escape themselves
  if (!PIN.active && !selected && !PICKED.size) return false;
  PIN.hide();
  if (selected) { const prev = selected; set_selected(null); updateLabelSel(); lightOnMap([prev]); }
  if (PICKED.size) pickSites([]);
  return true;
}
map.on('contextmenu', e => {
  if (SHAPES.menu() || MAKER.on || !document.body.classList.contains('bigmap')) return;
  const ev = e.originalEvent;
  if (ev) ev.preventDefault();
  const ll0 = e.latlng;
  const items = [
    { t: 'Open here in 3D', go: () => PIN.openAt(ll0) },
    { t: 'Drop 3D area pin here', go: () => PIN.place(ll0) },
  ];
  if (typeof LMAP !== 'undefined' && LMAP.on) {
    items.push({ hr: 1 });
    if (typeof MEAS2D !== 'undefined') items.push({ t: 'Measure from here', go: () => { MAP_TOOL.set('pan', true); if (!MEAS2D.armed) MEAS2D.toggle(); MEAS2D.onMapClick(ll0); } });
    if (typeof PROF2D !== 'undefined') items.push({ t: 'Elevation profile from here', go: () => { MAP_TOOL.set('pan', true); if (!PROF2D.armed) PROF2D.toggle(); PROF2D.onMapClick(ll0); } });
  }
  if (!document.body.classList.contains('mp')) {
    items.push({ hr: 1 }, { t: 'Identify here', go: () => identifyOnMap(ll0) });
  }
  items.push({ hr: 1 }, {
    t: 'Copy coordinates',
    go: () => {
      const txt = `${ll0.lat.toFixed(6)}, ${ll0.lng.toFixed(6)}`;
      navigator.clipboard?.writeText(txt).then(() => toast('Copied ' + txt, 1600), () => toast(txt, 2400));
    },
  });
  LAYERS.menu(items, { left: ev ? ev.clientX : innerWidth / 2, top: ev ? ev.clientY : innerHeight / 2 });
});
$('radius').onchange = () => { PIN.refresh(); try { localStorage.setItem('sw.radius', $('radius').value); } catch (e) { } };
try { const r0 = localStorage.getItem('sw.radius'); if (r0 && [...$('radius').options].some(o => o.value === r0)) $('radius').value = r0; } catch (e) { }

// expand / collapse
function toggleBig(on) {
  document.body.classList.toggle('bigmap', on ?? !document.body.classList.contains('bigmap'));
  const big = document.body.classList.contains('bigmap');
  dispatchEvent(new CustomEvent('sw:bigmap', { detail: big }));
  if (!big) {
    if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.setOn(false);
    if (typeof SHAPES !== 'undefined' && SHAPES.on) SHAPES.close();
    if (typeof MEAS2D !== 'undefined' && MEAS2D.open) MEAS2D.cancel();
    if (typeof PROF2D !== 'undefined' && (PROF2D.armed || PROF2D.open)) PROF2D.cancel();
    if (typeof ZBOX !== 'undefined' && ZBOX.armed) ZBOX.cancel();
    try { if (AB_INFRA.identifyArmed) AB_INFRA.setIdentify(false); } catch (e) {}
    if (typeof SITES_UI !== 'undefined' && SITES_UI.busy) SITES_UI.cancelModes();
    if (typeof PIN !== 'undefined') PIN.hide();
    $('lidChgPop')?.classList.add('hidden');
    $('lidSunPop')?.classList.add('hidden');
    $('lidSun')?.classList.remove('on');
  } else {
    plc.unlock();
    $('id3d')?.classList.add('hidden');
    $('vmenu')?.classList.add('hidden');
    for (const p of document.querySelectorAll('.pnl.on')) p.classList.remove('on');
    for (const b of document.querySelectorAll('#top .gb.open:not(#tLidar):not(#tMap):not(#tSwipe)')) {
      b.classList.remove('open'); b.setAttribute('aria-expanded', 'false');
    }
  }
  $('bigBtn').textContent = big ? '✕' : '⤢';
  map.invalidateSize(false);
  if (typeof LMAP !== 'undefined' && LMAP.updateScale) LMAP.updateScale();
  if (typeof SWIPE !== 'undefined' && SWIPE.on) SWIPE.sync();
}
$('bigBtn').onclick = () => toggleBig();

// camera position + heading on the map (5 Hz, only when full-screen map is open)
let lastCam = 0;
function updateCamMarker(now, force) {
  if (!T || (!force && (!document.body.classList.contains('bigmap') || now - lastCam < 200))) return;
  lastCam = now || performance.now();
  const veh = mode === 'drive' && truck ? truck : mode === 'heli' && heli ? heli : null;
  const p = veh ? veh.pos : mode === 'orbit' ? orbit.target : camera.position;

  camera.getWorldDirection(fwd);
  // grid convergence: rotate from grid north to true north so the arrow matches the map
  const E = p.x + T.cx, N = T.cy - p.z, a = ll(E, N), b = ll(E, N + 100);
  camMarker.setLatLng(a);
  const conv = Math.atan2((b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180), b[0] - a[0]);
  const bearing = ((veh ? veh.yaw : Math.atan2(fwd.x, -fwd.z)) + conv) * 180 / Math.PI;
  const el = camMarker.getElement()?.querySelector('#camRot');
  if (el) el.setAttribute('transform', `rotate(${bearing.toFixed(1)} 14 14)`);
}

// ---------- Go to (coordinates, sites, addresses & places with live autocomplete) ----------
function parseDmsHalf(str) {
  const m = str.trim().match(/^([NSEW])?\s*(-?\d{1,3})(?:\s*[°ºd]\s*|\s+)(\d{1,2}(?:\.\d+)?)(?:\s*['′m]\s*(?:(\d{1,2}(?:\.\d+)?)\s*["″s]?)?)?\s*([NSEW])?$/i);
  if (!m) return null;
  const dir = (m[1] || m[5] || '').toUpperCase();
  const deg = Math.abs(+m[2]), min = +m[3], sec = m[4] ? +m[4] : 0;
  if (min >= 60 || sec >= 60) return null;
  let val = deg + min / 60 + sec / 3600;
  if (+m[2] < 0 || dir === 'S' || dir === 'W') val = -val;
  return { val, dir };
}
function parseGo(raw) {
  const q0 = String(raw || '').trim();
  if (!q0) return null;

  // 1. Google / Apple Maps URLs (@lat,lon or ?q=lat,lon or !3dlat!4dlon)
  const um = q0.match(/@(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/)
    || q0.match(/[?&](?:q|ll|query)=(-?\d{1,2}\.\d+)(?:%2C|,)\s*(-?\d{1,3}\.\d+)/i)
    || q0.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/);
  if (um) {
    const lat = +um[1], lon = +um[2];
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon, label: `${lat.toFixed(5)}, ${lon.toFixed(5)}` };
  }

  // 2. DMS / DM coordinates (e.g. 51°10'42"N 115°34'15"W or 51 10 42 N, 115 34 15 W)
  if (/[°º'′"″]/.test(q0) || /\b[NS]\b.*\b[EW]\b|\b[EW]\b.*\b[NS]\b/i.test(q0)) {
    const parts = q0.includes(',') ? q0.split(',').map(s => s.trim()) : q0.split(/(?<=[NSEW"″'′])\s+(?=[NSEW\d-])/i);
    if (parts.length === 2) {
      const a = parseDmsHalf(parts[0]), b = parseDmsHalf(parts[1]);
      if (a && b) {
        let lat = a.val, lon = b.val;
        if (a.dir === 'E' || a.dir === 'W' || b.dir === 'N' || b.dir === 'S') { lat = b.val; lon = a.val; }
        if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon, label: `${lat.toFixed(5)}, ${lon.toFixed(5)}` };
      }
    }
    // Decimal with cardinal letters (e.g. 51.1784 N, 115.5708 W)
    const dm = q0.match(/^([NS])?\s*(-?\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])?[\s,;]+([EW])?\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?$/i);
    if (dm && (dm[1] || dm[3] || dm[4] || dm[6])) {
      const dLat = (dm[1] || dm[3] || '').toUpperCase(), dLon = (dm[4] || dm[6] || '').toUpperCase();
      let lat = +dm[2], lon = +dm[5];
      if (dLat === 'S') lat = -Math.abs(lat); else if (dLat === 'N') lat = Math.abs(lat);
      if (dLon === 'W') lon = -Math.abs(lon); else if (dLon === 'E') lon = Math.abs(lon);
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon, label: `${lat.toFixed(5)}, ${lon.toFixed(5)}` };
    }
  }

  // 3. UTM or decimal lat/long pair — reject street addresses containing non-coordinate words (Ave, St, Rd, NW, etc.)
  let q = q0;
  let zone = null;
  const zm = q.match(/\bzone\s*([1-9]|[1-5]\d|60)\b|(?<![\d.])([1-9]|[1-5]\d|60)\s*[NU]\b/i);
  if (zm) { zone = +(zm[1] || zm[2]); q = q.replace(zm[0], ' '); }
  const leftover = q.replace(/\b(?:utm|easting|northing|lat(?:itude)?|lon(?:g|gitude)?|lng|nad83|wgs84|[neswm])\b/gi, '')
    .replace(/[-+\d.,;:/°º\s]/g, '');
  if (leftover.length > 0) return null;

  const nums = (q.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
  if (nums.length !== 2) return null;
  let [a, b] = nums;
  // UTM easting/northing (either order)
  let E = a, N = b; if (a > 1e6 && b < 1e6) { E = b; N = a; }
  if (E > 1e5 && E < 1e6 && N > 1e6 && N < 1e7) {
    const wz = zoneOf(WORK_EPSG);
    let src = 'EPSG:' + WORK_EPSG;
    if (zone && zone !== wz) src = `+proj=utm +zone=${zone} ${CSRS}`;
    else if (!wz) { zone = zone || 12; src = `+proj=utm +zone=${zone} ${CSRS}`; }      // working CRS isn't UTM (e.g. 10TM)
    const [lon, lat] = proj4(src, 'EPSG:4326').forward([E, N]);
    return { lat, lon, label: `UTM ${zone || wz}N ${E.toFixed(0)} E, ${N.toFixed(0)} N` };
  }
  // lat/long in either order; the value in 40–70 is latitude (Alberta), longitude made west
  if (Math.abs(a) <= 180 && Math.abs(b) <= 180) {
    let lat = a, lon = b;
    const isLat = v => Math.abs(v) >= 40 && Math.abs(v) <= 70;
    if (!isLat(a) && isLat(b)) { lat = b; lon = a; }
    if (Math.abs(lat) > 90) return null;
    // only flip a positive longitude west when no sign was typed and the data is in the western hemisphere
    const west = toLL.forward([T ? T.cx : 500000, T ? T.cy : 6000000])[0] < 0;
    if (lon > 0 && west && !/-/.test(q)) lon = -lon;
    return { lat, lon, label: `${lat.toFixed(5)}, ${lon.toFixed(5)}` };
  }
  return null;
}

const RECENT_KEY = 'sw.recentGo';
const readRecent = () => { try { const a = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(a) ? a.slice(0, 5) : []; } catch (e) { return []; } };
const saveRecent = item => {
  if (!item || !Number.isFinite(item.lat) || !Number.isFinite(item.lon)) return;
  const entry = { title: item.title || item.label, sub: item.sub || '', label: item.label || item.title, lat: item.lat, lon: item.lon, tag: item.tag || 'Place', zoom: item.zoom || 15 };
  const next = [entry, ...readRecent().filter(r => r.label !== entry.label && (Math.abs(r.lat - entry.lat) > 1e-4 || Math.abs(r.lon - entry.lon) > 1e-4))].slice(0, 5);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch (e) {}
};
const clearRecent = () => { try { localStorage.removeItem(RECENT_KEY); } catch (e) {} };

const mapBias = () => {
  try { const c = map.getCenter(); if (Number.isFinite(c?.lat) && Number.isFinite(c?.lng)) return `${c.lng.toFixed(4)},${c.lat.toFixed(4)}`; } catch (e) {}
  return '-113.5,55';
};
const splitLabel = text => {
  const parts = String(text || '').split(',').map(s => s.trim()).filter(Boolean);
  return { title: parts[0] || text || '', sub: parts.slice(1).join(', ') };
};
const friendlyTag = (addrType, type) => {
  if (/PointAddress|Subaddress|StreetAddress|StreetName/i.test(addrType)) return 'Address';
  if (/StreetInt/i.test(addrType)) return 'Intersection';
  if (/Postal/i.test(addrType)) return 'Postal';
  if (/POI/i.test(addrType)) return type && type.length <= 16 ? type : 'Place';
  if (/Locality/i.test(addrType)) return type && type.length <= 14 ? type : 'City';
  return type && type.length <= 14 ? type : 'Place';
};
const zoomFor = (addrType, type) => {
  if (/PointAddress|Subaddress|StreetAddress|StreetInt/i.test(addrType)) return 17;
  if (/StreetName|Postal|POI/i.test(addrType)) return 15;
  if (/National Park|Park|Forest/i.test(type || '')) return 11;
  if (/Subregion|Region|Country/i.test(addrType)) return 9;
  return 13;
};
async function suggestPlaces(q, signal) {
  try {
    const u = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/suggest?f=json&maxSuggestions=6&location=${mapBias()}&text=${encodeURIComponent(q)}`;
    const r = await (await fetch(u, { signal })).json();
    const seen = new Set(), out = [];
    for (const s of r.suggestions || []) {
      const key = (s.text || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const { title, sub } = splitLabel(s.text);
      out.push({ kind: 'suggest', title, sub, label: s.text, text: s.text, magicKey: s.magicKey, tag: s.isCollection ? 'Category' : '' });
    }
    return out;
  } catch (e) { if (e?.name === 'AbortError') throw e; return []; }
}
async function geocode(q, { magicKey = '', signal } = {}) {
  const fields = 'PlaceName,Type,Addr_type,Match_addr,LongLabel,ShortLabel,City,RegionAbbr,Region,Postal,Country';
  try {
    const u = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?f=json&maxLocations=6&outFields=${fields}&location=${mapBias()}&SingleLine=${encodeURIComponent(q)}` + (magicKey ? `&magicKey=${encodeURIComponent(magicKey)}` : '');
    const r = await (await fetch(u, { signal })).json();
    if (r.candidates?.length) {
      const [bLon, bLat] = mapBias().split(',').map(Number);
      const dist2 = c => (c.location.y - bLat) ** 2 + (c.location.x - bLon) ** 2;
      const ranked = [...r.candidates].sort((a, b) => {
        const ds = (b.score || 0) - (a.score || 0);
        return Math.abs(ds) > 2 ? ds : dist2(a) - dist2(b);
      });
      const out = [], seen = new Set();
      for (const c of ranked) {
        const a = c.attributes || {}, addr = a.LongLabel || a.Match_addr || c.address || q;
        const { title: t0, sub: s0 } = splitLabel(addr);
        const title = a.PlaceName || a.ShortLabel || t0;
        const cityReg = [a.City, a.RegionAbbr || a.Region, a.Postal].filter(Boolean).join(', ');
        const sub = (a.PlaceName && s0 && s0 !== title) ? s0 : (cityReg && cityReg.toLowerCase() !== title.toLowerCase() ? cityReg : s0);
        const tag = friendlyTag(a.Addr_type || '', a.Type || '');
        const dedup = `${title.toLowerCase()}|${sub.toLowerCase()}|${tag.toLowerCase()}|${Math.round(c.location.y * 20)},${Math.round(c.location.x * 20)}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        const ex = c.extent && Number.isFinite(c.extent.ymin) && Math.abs(c.extent.ymax - c.extent.ymin) > 0.002 ? c.extent : null;
        out.push({ kind: 'place', lat: c.location.y, lon: c.location.x, title, sub, label: addr, tag, extent: ex, zoom: zoomFor(a.Addr_type || '', a.Type || '') });
      }
      if (out.length) return out;
    }
  } catch (e) { if (e?.name === 'AbortError') throw e; console.warn('Esri geocode failed', e); }
  try {
    const u = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=6&q=${encodeURIComponent(q)}`;
    const r = await (await fetch(u, { signal })).json();
    const out = [], seen = new Set();
    for (const c of r || []) {
      const { title, sub } = splitLabel(c.display_name);
      const dedup = `${title.toLowerCase()}|${Math.round(+c.lat * 500)},${Math.round(+c.lon * 500)}`;
      if (seen.has(dedup)) continue;
      seen.add(dedup);
      const bb = Array.isArray(c.boundingbox) && c.boundingbox.length === 4 ? { ymin: +c.boundingbox[0], ymax: +c.boundingbox[1], xmin: +c.boundingbox[2], xmax: +c.boundingbox[3] } : null;
      const tag = c.type ? c.type.replace(/_/g, ' ').replace(/^\w/, ch => ch.toUpperCase()).slice(0, 14) : 'Place';
      out.push({ kind: 'place', lat: +c.lat, lon: +c.lon, title, sub, label: c.display_name, tag, extent: bb, zoom: /house|building|residential|road/i.test(c.type || '') ? 17 : 13 });
    }
    return out;
  } catch (e) { if (e?.name === 'AbortError') throw e; console.warn('OSM geocode failed', e); }
  return [];
}

function locateOnMap(lat, lon, label, { extent = null, zoom = 16, tag = '' } = {}) {
  if (goMarker) map.removeLayer(goMarker);
  goMarker = L.circleMarker([lat, lon], { radius: 8, color: '#fff', weight: 2.5, fillColor: '#e8603c', fillOpacity: 1 })
    .bindTooltip(esc(label), { className: 'sw', direction: 'top', permanent: false, offset: [0, -10] }).addTo(map);
  const useExtent = extent && !/Address|Intersection|Coords|Site/i.test(tag) && Math.abs(extent.ymax - extent.ymin) > 0.004 && Math.abs(extent.ymax - extent.ymin) < 12;
  if (useExtent) {
    map.fitBounds([[extent.ymin, extent.xmin], [extent.ymax, extent.xmax]], { paddingTopLeft: mapPad(), paddingBottomRight: mapPadEnd(), maxZoom: zoom || 15 });
  } else {
    map.setView([lat, lon], Math.max(map.getZoom(), zoom || 16), { animate: document.documentElement.dataset.motion !== 'reduced' });
  }
  goMarker.openTooltip();
}

async function flyToLL(lat, lon, label) {
  if (goMarker) map.removeLayer(goMarker);
  goMarker = L.circleMarker([lat, lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#e8603c', fillOpacity: 1 })
    .bindTooltip(esc(label), { className: 'sw', direction: 'top', permanent: false, offset: [0, -8] }).addTo(map);
  map.setView([lat, lon], Math.max(map.getZoom(), 15));
  const [E, N] = utm(lat, lon), R = +$('radius').value;
  if (INDEX && tilesIn(E - R, N - R, E + R, N + R).length) {
    if (document.body.classList.contains('bigmap')) toggleBig(false);
    await loadArea(E, N, R, true);
  } else {
    if (document.body.classList.contains('bigmap')) toggleBig(false);
    await loadPublicArea(lat, lon, R, true);
  }
}

const GO_UI = (() => {
  const inp = $('go'), resEl = $('goRes'), clr = $('goClr'), locBtn = $('goLoc');
  let items = [], activeIdx = -1, timer = 0, ac = null;
  const ICO = {
    place: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M10 17.5s5.5-5 5.5-9.2a5.5 5.5 0 1 0-11 0c0 4.2 5.5 9.2 5.5 9.2z"/><circle cx="10" cy="8.3" r="1.9" fill="currentColor" stroke="none"/></svg>',
    suggest: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M10 17.5s5.5-5 5.5-9.2a5.5 5.5 0 1 0-11 0c0 4.2 5.5 9.2 5.5 9.2z"/><circle cx="10" cy="8.3" r="1.9" fill="currentColor" stroke="none"/></svg>',
    coord: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10" cy="10" r="5"/><path d="M10 2.5v3M10 14.5v3M2.5 10h3M14.5 10h3"/></svg>',
    site: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10" cy="10" r="4.2" fill="currentColor"/></svg>',
    recent: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="M10 6.5V10l2.5 1.8"/></svg>',
  };

  const syncClear = () => { if (clr) clr.classList.toggle('hidden', !inp.value); };
  const close = () => {
    clearTimeout(timer);
    if (ac) { ac.abort(); ac = null; }
    items = []; activeIdx = -1;
    resEl.innerHTML = '';
    inp.setAttribute('aria-expanded', 'false');
  };

  function matchSites(q) {
    const ql = q.toLowerCase();
    const out = [];
    for (const s of SITES) {
      const hay = `${s.name || ''} ${s.id || ''} ${s.folder || ''} ${s.desc || ''}`.toLowerCase();
      if (!hay.includes(ql)) continue;
      const setName = SETS.find(k => k.id === s.set)?.name || '';
      const sub = [s.folder, setName].filter(Boolean).join(' · ');
      out.push({ kind: 'site', site: s, title: s.name || s.id, sub, label: s.name || s.id, tag: 'Site' });
      if (out.length >= 4) break;
    }
    return out;
  }

  function render(list, { header = '', status = '', showClearRecent = false } = {}) {
    items = list;
    activeIdx = list.length ? 0 : -1;
    if (!list.length && !status) { resEl.innerHTML = ''; inp.setAttribute('aria-expanded', 'false'); return; }
    const in2d = document.body.classList.contains('bigmap');
    const hd = header ? `<div class="goHd"><span>${esc(header)}</span>${showClearRecent ? '<button type="button" class="goClrRec">Clear</button>' : ''}</div>` : '';
    const rows = list.map((it, i) => {
      const ic = ICO[it.kind] || ICO.place;
      const can3d = in2d && it.kind !== 'site';
      return `<div class="r${i === activeIdx ? ' act' : ''}" role="option" data-i="${i}">` +
        `<span class="goRIco">${ic}</span>` +
        `<span class="goRTxt"><b>${esc(it.title || it.label)}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span>` +
        (it.tag ? `<span class="goTag">${esc(it.tag)}</span>` : '') +
        (can3d ? '<button type="button" class="go3d" data-go3d="1" title="Open in 3D view">3D</button>' : '') +
        `</div>`;
    }).join('');
    resEl.innerHTML = hd + rows + (status ? `<div class="stat">${esc(status)}</div>` : '');
    inp.setAttribute('aria-expanded', 'true');
  }

  function highlight(nextIdx) {
    if (!items.length) return;
    activeIdx = (nextIdx + items.length) % items.length;
    resEl.querySelectorAll('.r').forEach((n, i) => {
      n.classList.toggle('act', i === activeIdx);
      if (i === activeIdx) n.scrollIntoView({ block: 'nearest' });
    });
  }

  async function pick(item, force3D = false) {
    if (!item) return;
    if (item.kind === 'site') {
      close();
      inp.value = item.title; syncClear();
      goSite(item.site);
      return;
    }
    if (item.kind === 'suggest') {
      inp.value = item.title || item.text; syncClear();
      render([], { status: 'Locating…' });
      const resolved = await geocode(item.text, { magicKey: item.magicKey });
      if (!resolved.length) { render([], { status: 'Could not locate that address.' }); return; }
      return pick(resolved[0], force3D);
    }
    close();
    inp.value = item.title || item.label; syncClear();
    saveRecent(item);
    if (!force3D && document.body.classList.contains('bigmap')) {
      locateOnMap(item.lat, item.lon, item.label || item.title, { extent: item.extent, zoom: item.zoom, tag: item.tag });
    } else {
      await flyToLL(item.lat, item.lon, item.label || item.title);
    }
  }

  async function liveSearch() {
    const q = inp.value.trim();
    syncClear();
    if (!q) { showRecent(); return; }
    const local = [];
    const c = parseGo(q);
    if (c) {
      let sub = `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`;
      if (sub === c.label) {
        try { const [e, n] = utm(c.lat, c.lon); sub = `UTM ${Math.round(e)} E, ${Math.round(n)} N`; } catch (_) { sub = 'Coordinates'; }
      }
      local.push({ kind: 'coord', lat: c.lat, lon: c.lon, title: c.label, sub, label: c.label, tag: 'Coords', zoom: 16 });
    }
    if (!c && q.length >= 2) local.push(...matchSites(q));
    if (c) { render(local); return; }
    if (q.length < 2) { render(local); return; }
    if (local.length) render(local, { status: 'Searching places…' });
    if (ac) ac.abort();
    ac = new AbortController();
    const { signal } = ac;
    try {
      const sug = await suggestPlaces(q, signal);
      if (signal.aborted) return;
      const combined = [...local, ...sug];
      if (combined.length) render(combined);
      else render([], { status: 'Press Go or Enter to search addresses & places' });
    } catch (e) {
      if (e?.name !== 'AbortError' && !local.length) render([], { status: 'Press Enter to search' });
    }
  }

  function showRecent() {
    const rec = readRecent().map(r => ({ ...r, kind: 'recent' }));
    if (rec.length) render(rec, { header: 'Recent', showClearRecent: true });
    else close();
  }

  async function submit() {
    clearTimeout(timer);
    if (ac) { ac.abort(); ac = null; }
    const q = inp.value.trim();
    if (!q) { showRecent(); return; }
    const c = parseGo(q);
    if (c) return pick({ kind: 'coord', lat: c.lat, lon: c.lon, title: c.label, sub: '', label: c.label, tag: 'Coords', zoom: 16 });
    const siteHits = matchSites(q);
    if (siteHits.length === 1 && !q.includes(' ') && siteHits[0].title.toLowerCase() === q.toLowerCase()) return pick(siteHits[0]);
    render(siteHits, { status: 'Searching addresses & places…' });
    ac = new AbortController();
    const { signal } = ac;
    try {
      const places = await geocode(q, { signal });
      if (signal.aborted) return;
      const combined = [...siteHits, ...places];
      if (!combined.length) { render([], { status: 'No address or place found. Try street, city, postal code, lat/lon, DMS, or UTM.' }); return; }
      if (combined.length === 1) return pick(combined[0]);
      render(combined);
    } catch (e) { if (e?.name !== 'AbortError') render([], { status: 'Search unavailable right now.' }); }
  }

  function locateMe() {
    if (!navigator.geolocation) return toast('Location is not available in this browser', 2400);
    if (locBtn) locBtn.classList.add('busy');
    navigator.geolocation.getCurrentPosition(pos => {
      if (locBtn) locBtn.classList.remove('busy');
      const { latitude: lat, longitude: lon } = pos.coords;
      pick({ kind: 'coord', lat, lon, title: 'My location', sub: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, label: `My location (${lat.toFixed(5)}, ${lon.toFixed(5)})`, tag: 'GPS', zoom: 16 });
    }, err => {
      if (locBtn) locBtn.classList.remove('busy');
      toast(err.code === 1 ? 'Location permission denied' : 'Could not determine your location', 2600);
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
  }

  inp.addEventListener('input', () => {
    syncClear();
    clearTimeout(timer);
    if (!inp.value.trim()) { showRecent(); return; }
    timer = setTimeout(liveSearch, 200);
  });
  inp.addEventListener('focus', () => {
    if (!inp.value.trim()) showRecent();
    else if (!items.length) liveSearch();
  });
  inp.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (items.length) highlight(activeIdx + 1); else liveSearch(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (items.length) highlight(activeIdx - 1); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); inp.blur(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIdx >= 0 && items[activeIdx] && items[activeIdx].kind !== 'recent') pick(items[activeIdx]);
      else submit();
    }
  });
  resEl.addEventListener('pointerdown', e => {
    // Prevent input blur before click fires
    e.preventDefault();
  });
  resEl.addEventListener('click', e => {
    if (e.target.closest('.goClrRec')) { clearRecent(); close(); return; }
    const row = e.target.closest('.r');
    if (!row) return;
    const item = items[+row.dataset.i];
    const want3d = !!e.target.closest('[data-go3d]');
    pick(item, want3d);
  });
  if (clr) clr.addEventListener('click', () => { inp.value = ''; syncClear(); inp.focus(); showRecent(); });
  if (locBtn) locBtn.addEventListener('click', e => { e.currentTarget.blur(); locateMe(); });
  $('goBtn').onclick = () => { $('goBtn').blur(); submit(); };
  addEventListener('pointerdown', e => { if (resEl.innerHTML && !e.target.closest('#goRow, #goRes')) close(); });
  syncClear();
  return { submit, close };
})();

$('loadHere').onclick = () => {
  if (!T) return;
  const p = mode === 'orbit' ? orbit.target : camera.position;
  loadArea(p.x + T.cx, T.cy - p.z, +$('radius').value);
};

// Other files change these through a setter: an import is read-only.
export function set_toggleBig(v) { return toggleBig = v; }

export {
  ll, utm, map, LIDAR_BG, covLayer, siteLayer, drawCoverage, siteShape, drawMini, sitesChangedOnMap, lightOnMap, styleSetOnMap, refreshSiteLabelsOnMap, flushSitesOnMap, mapPad, mapPadEnd, miniFit, showLoadedOnMap, PIN, MAP_TOOL, toolTook, unpickOnMap, siteLabelsActive, setSiteLabelsOn, toggleBig,
  updateCamMarker, parseGo, flyToLL
};
