import 'sw/loop';   // keeps the start-up order: this file runs right after loop.js
import { $, PHONE, toast, esc, kv, renderer, camera, overlay, orbit, resize, kick, T, mesh, mode } from 'sw/core';
import { INDEX, set_INDEX, EPOCHS } from 'sw/tiles';
import { ensure3DMesh } from 'sw/load-terrain';
import { SUN, renderLegend } from 'sw/terrain-mesh';
import { CHG, applyColour } from 'sw/change';
import { SITES, siteHidden, siteColor } from 'sw/sites-3d';
import { ll, map, siteLayer, drawCoverage, drawMini, miniFit, PIN, MAP_TOOL, unpickOnMap, siteLabelsActive, setSiteLabelsOn, toggleBig, set_toggleBig, updateCamMarker, flushSitesOnMap, mapPad, mapPadEnd } from 'sw/map';
import { set_placeSun, set_toggleMore, sunChanged, setMode, set_setMode, set_readoutStale } from 'sw/view';
import { driveKind, truck } from 'sw/truck';
import { heli } from 'sw/heli';
import { STREAM } from 'sw/autoload';
import { SVGI } from 'sw/gamepad-touch';
import { MP } from 'sw/multiplayer';
import { sunPos, set_CLOUDS, TOD } from 'sw/sky';
import { WEATHER } from 'sw/weather';
import { fwd } from 'sw/loop';
import { PHOTOS } from 'sw/photos';
import { INSTR } from 'sw/instruments';
import { CTRLUI, PUB_LIDAR, AB_INFRA, ID3D, LMAP, PROF2D, BOX2D, MEAS2D, ZBOX, SITES_UI, SWIPE } from 'sw/controls-ui';
import { LAYERS } from 'sw/layers';

// ======================================================================
//  v16 LAYOUT: one glass bar on top. Every control keeps its id and handlers; this only moves them into
//  panels that drop from the bar. The map opens full screen; a round mini-map follows you on the terrain.
// ======================================================================

// ---------- loader: a little isometric block terrain. While tiles load, blocks drop in one by one (progress); with no count
// it ripples; once everything is in, the finished mini terrain breathes gently. ----------
const BUSYCV = (() => {
  let raf = 0, t0 = 0, prog = null;
  const N = 6, order = [], drop = new Float32Array(N * N), land = new Float32Array(N * N);
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) order.push([i, j]);
  order.sort((a, b) => (a[0] + a[1]) - (b[0] + b[1]) || a[0] - b[0]);                      // back corner first
  const target = (i, j) => Math.max(0, Math.min(4, Math.round(2.2 + 1.6 * Math.sin(i * 0.9 + 0.4) * Math.cos(j * 0.7 - 0.3) - 0.25 * (i + j) / 2 + (i === 2 && j === 3 ? 1 : 0))));
  function draw(now) {
    const c = $('busyCv'); if (!c) return; const g = c.getContext('2d'), W = c.width, H = c.height, t = (now - t0) / 1000;
    g.clearRect(0, 0, W, H);
    const s = 26, ox = W / 2, oy = 78, hs = 13;
    const iso = (x, y, z) => [ox + (x - y) * s * 0.866, oy + (x + y) * s * 0.5 - z];
    const filled = prog == null ? -1 : Math.round(prog * N * N);
    // soft shadow under the board
    const sh = g.createRadialGradient(ox, oy + N * s * 0.5 + 16, 10, ox, oy + N * s * 0.5 + 16, N * s * 0.95);
    sh.addColorStop(0, 'rgba(0,0,0,.35)'); sh.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = sh; g.fillRect(0, 0, W, H);
    order.forEach(([i, j], k) => { const idx = i * N + j;
      let z, alpha = 1;
      if (prog == null) { const w = Math.sin(t * 1.6 + i * 0.7) + Math.sin(t * 1.1 + j * 0.9 + 1.3) + Math.sin(t * 0.7 + (i + j) * 0.5); z = Math.max(0, Math.min(4, Math.round(w + 1.6))) * hs; }
      else if (k < filled) {                                   // dropped in: falls from above, small bounce, then breathes at its height
        if (!land[idx]) land[idx] = now; const u = Math.min(1, (now - land[idx]) / 380), e = u < 1 ? 1 - Math.pow(1 - u, 3) : 1;
        const base = target(i, j) * hs, breathe = prog >= 1 ? Math.sin(t * 1.4 + i * 0.6 + j * 0.4) * 2.5 : 0;
        z = base + (1 - e) * 120 + breathe; alpha = 0.35 + 0.65 * e;
      } else { z = 0; alpha = 0.18; land[idx] = 0; }
      const p0 = iso(i, j, z), p1 = iso(i + 1, j, z), p2 = iso(i + 1, j + 1, z), p3 = iso(i, j + 1, z), b1 = iso(i + 1, j, 0), b2 = iso(i + 1, j + 1, 0), b3 = iso(i, j + 1, 0);
      const poly = (pts, fill) => { g.beginPath(); g.moveTo(...pts[0]); for (const q of pts.slice(1)) g.lineTo(...q); g.closePath(); g.fillStyle = fill; g.fill(); g.strokeStyle = `rgba(30,40,46,${0.55 * alpha})`; g.lineWidth = 1; g.stroke(); };
      g.globalAlpha = alpha;
      if (z > 0.5) { poly([p1, p2, b2, b1], '#aeb8bd'); poly([p3, p2, b2, b3], '#c9d1d5'); }
      poly([p0, p1, p2, p3], z > 0.5 || prog == null ? '#f2f5f6' : 'rgba(242,245,246,.5)');
      g.globalAlpha = 1;
    });
    raf = requestAnimationFrame(draw);
  }
  return { start() { if (!raf) { t0 = performance.now(); land.fill(0); raf = requestAnimationFrame(draw); } }, stop() { cancelAnimationFrame(raf); raf = 0; prog = null; },
           progress(p) { prog = p == null ? (prog != null ? prog : null) : Math.max(prog || 0, p); } };
})();
// slider fill (the steel part of the track) follows the value on every range input without global MutationObserver/polling
const syncRangeFill = el => { const lo = +el.min || 0, hi = +el.max || 100, pct = ((+el.value - lo) / (hi - lo || 1) * 100) + '%'; if (el._lastFill === pct) return; el._lastFill = pct; el.style.setProperty('--fill', pct); };
const syncRangesIn = (root = document) => root.querySelectorAll('input[type=range]').forEach(syncRangeFill);
(() => {
  syncRangesIn();
  addEventListener('input', e => { if (e.target.type === 'range') syncRangeFill(e.target); }, true);
  addEventListener('change', e => { if (e.target.type === 'range') syncRangeFill(e.target); }, true);
})();
const LAYOUT = (() => {
  const body = document.body, h = (tag, attrs = {}, html = '') => { const e = document.createElement(tag); for (const k in attrs) e.setAttribute(k, attrs[k]); e.innerHTML = html; return e; };
  const ICO = {
    identify: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="8.5" cy="8.5" r="6.4"/><path d="M13 13l5 5M8.5 8v4M8.5 5v1.5"/></svg>',
    layers: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M10 3l7.5 4-7.5 4-7.5-4z M2.5 10.5l7.5 4 7.5-4 M2.5 14l7.5 4 7.5-4"/></svg>',
    folder: '<svg viewBox="0 0 20 20"><path d="M2 5h6l2 2h8v9H2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    map: '<svg viewBox="0 0 20 20"><path d="M2 5l5-2 6 2 5-2v12l-5 2-6-2-5 2z M7 3v12 M13 5v12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
    view: '<svg viewBox="0 0 20 20"><path d="M2 15l5-7 4 5 3-4 4 6z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="14" cy="5" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    rain: '<svg viewBox="0 0 20 20"><path d="M5 11a3.5 3.5 0 0 1 .5-7 4.5 4.5 0 0 1 8.6 1.4A3 3 0 0 1 14.5 11z M6 14l-1 3 M10 14l-1 3 M14 14l-1 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pin: '<svg viewBox="0 0 20 20"><path d="M10 18s6-5.5 6-10a6 6 0 0 0-12 0c0 4.5 6 10 6 10z" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="10" cy="8" r="2" fill="currentColor"/></svg>',
    people: '<svg viewBox="0 0 20 20"><circle cx="7" cy="7" r="2.6" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="14" cy="8" r="2.1" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M2 17c.5-3 2.5-4.5 5-4.5s4.5 1.5 5 4.5 M12 12.6c2.6-.3 4.6 1 5.2 4.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    cam: '<svg viewBox="0 0 20 20"><path d="M3 6h3l1.5-2h5L14 6h3v10H3z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="10" cy="11" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    figure: '<svg viewBox="0 0 20 20"><path d="M3 6V3.500h2.500M14.500 3.500H17V6M17 14v2.500h-2.500M5.500 16.500H3V14 M5.500 13l3-4.500 2 2.500 1.500-2 2.500 4z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    crew: '<svg viewBox="0 0 20 20"><path d="M3.5 12.5a6.5 6.5 0 0 1 13 0 M2 12.5h16v2H2z M10 6v-1.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    ctrl: '<svg viewBox="0 0 20 20"><path d="M5.5 6.5h9a3.8 3.8 0 0 1 3.7 3l.6 3a2.2 2.2 0 0 1-3.7 2l-1.8-1.8H6.7L4.9 14.5a2.2 2.2 0 0 1-3.7-2l.6-3a3.8 3.8 0 0 1 3.7-3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M6.5 8.8v2.8M5.1 10.2h2.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="13.2" cy="9.4" r=".9" fill="currentColor"/><circle cx="14.7" cy="10.9" r=".9" fill="currentColor"/></svg>',
    gear: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="3" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M10 1v3M10 16v3M1 10h3M16 10h3M3.6 3.6l2.1 2.1M14.3 14.3l2.1 2.1M3.6 16.4l2.1-2.1M14.3 5.7l2.1-2.1" stroke="currentColor" stroke-width="1.7"/></svg>',
  };
  const top = h('header', { id: 'top' });
  const brand = h('a', { class: 'brand', href: 'landing.html', title: 'Back to the landing page' }, '<svg width="20" height="20" viewBox="0 0 30 30" aria-hidden="true"><path d="M2 24 L10 12 L15 18 L21 8 L28 24 Z" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/></svg>SlopeWalk');
  brand.onclick = e => { if (MP.active && !confirm('Leave the room and go to the landing page?')) e.preventDefault(); };
  top.appendChild(brand);
  const btn = (id, ico, text, title) => { const b = h('button', { id, class: 'gb', type: 'button', title: title || text, 'aria-label': text }, ICO[ico] + `<span class="t">${text}</span>`); top.appendChild(b); return b; };
  const bL = btn('tLidar', 'layers', 'Layers', 'Show or hide the layers panel');
  const bM = btn('tMap', 'map', 'Map', 'Map (M)');
  const top2d = h('div', { id: 'top2d', class: 'top2d' });
  if (!PHONE) top.appendChild(top2d);
  const identify3 = btn('tIdentify3', 'identify', 'Identify', 'Identify pipelines, watercourses and KMZ features in 3D (I)');
  identify3.setAttribute('aria-pressed', 'false');
  identify3.onclick = e => { e.currentTarget.blur(); ID3D.toggle(); };
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Mode' });
  document.querySelectorAll('#bar [data-mode]').forEach(b => { seg.appendChild(b); b.addEventListener('click', () => b.blur()); });
  top.appendChild(seg);
  // vehicles in one menu: Truck / Argo / Heli under a single "Vehicle" mode button
  const vb = h('button', { type: 'button', class: 'vbtn', title: 'Truck, Argo or helicopter' }, 'Vehicle ▾'), vm = h('div', { id: 'vmenu', class: 'hidden' });
  const vehs = [...seg.querySelectorAll('[data-mode=drive],[data-mode=heli]')]; vehs.forEach(b => vm.appendChild(b)); seg.appendChild(vb); document.body.appendChild(vm);
  const vClose = () => vm.classList.add('hidden');
  vb.onclick = e => { e.currentTarget.blur(); if (!vm.classList.contains('hidden')) return vClose(); const r = vb.getBoundingClientRect(); vm.classList.remove('hidden'); vm.style.left = Math.max(8, Math.min(r.left, innerWidth - vm.offsetWidth - 8)) + 'px'; vm.style.top = (r.bottom + 6) + 'px'; };
  vehs.forEach(b => b.addEventListener('click', () => setTimeout(vClose, 0)));
  addEventListener('pointerdown', e => { if (!vm.classList.contains('hidden') && !e.target.closest('#vmenu,.vbtn')) vClose(); });
  const vUpd = () => {
    const on = mode === 'drive' || mode === 'heli';
    const kind = mode === 'heli' ? 'heli' : mode === 'drive' && driveKind === 'argo' ? 'argo' : 'truck';
    const name = on ? ({heli:'Heli',argo:'Argo',truck:'Truck'})[kind] : 'Vehicle';
    if (vb.dataset.current !== name) {
      vb.dataset.current = name;
      vb.classList.toggle('on',on);
      vb.style.background = ''; vb.style.color = '';
      vb.setAttribute('aria-label',name+' menu');
      if (PHONE) vb.innerHTML = SVGI[kind] + '<span aria-hidden="true" style="font-size:10px">▾</span>';
      else vb.textContent = name+' ▾';
    }
    vehs.forEach(b => b.classList.toggle('on', b.dataset.mode === mode && (!b.dataset.veh || b.dataset.veh === driveKind)));
  };
  setTimeout(vUpd, 0); setInterval(() => { if (!document.hidden) vUpd(); }, 500);
  const bV = btn('tView', 'view', 'View');
  const bSw = h('button', { type: 'button', id: 'tSwipe', class: 'gb', title: 'Split-screen comparison slider', 'aria-pressed': 'false' }, '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18M8 8l-4 4 4 4M16 8l4 4-4 4"/></svg><span class="t">Swipe</span>');
  bSw.onclick = e => { e.currentTarget.blur(); SWIPE.toggle(); };
  top.appendChild(bSw);
  const bS = btn('tSites', 'pin', 'Sites');
  const bPh = btn('tPhotos', 'cam', 'Photos', 'Photos from a folder, placed on the terrain by their GPS');
  if (!PHONE) btn('tFigure', 'figure', 'Figure', 'Freeze the 3D view or the map, mark it up and put it on a page');
  const bC = btn('tCrew', 'crew', 'Crew', 'Your character, gear, camera and vehicles');
  const bP = btn('tMp', 'people', 'Multiplayer');
  bP.appendChild(h('span', { id: 'mpBadge', class: 'mpBadge hidden' }));
  top.appendChild(h('div', { class: 'sp' }));
  const fold = h('button', { type: 'button', id: 'barFold', class: 'gb', title: 'Fold the bar away' }, '‹');
  const setFold = v => { if (!PHONE) v = false; body.classList.toggle('barMin', v); try { localStorage.setItem('sw.barMin', v ? '1' : '0'); } catch (e) { } };
  fold.onclick = e => { e.currentTarget.blur(); setFold(true); };
  const unfold = h('button', { type: 'button', id: 'barOpen', class: 'gb', title: 'Show the bar', 'aria-label': 'Show the bar' }, '<svg width="16" height="12" viewBox="0 0 16 12" aria-hidden="true"><path d="M1 1h14M1 6h14M1 11h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span>›</span>');
  unfold.onclick = e => { e.currentTarget.blur(); setFold(false); }; if (PHONE) top.insertBefore(unfold, top.firstChild);
  try { if (PHONE && localStorage.getItem('sw.barMin') === '1') setFold(true); } catch (e) { }
  for (const id of ['pinBtn', 'pingBtn', 'sayBtn']) { const b = $(id); b.classList.add('gb'); top.appendChild(b); }
  const bF = btn('tFull', 'gear', 'Full screen', 'Full screen');
  const fsSet = () => { const on = !!document.fullscreenElement; bF.innerHTML = (on ? SVGI.unfull : SVGI.full) + `<span class="t">${on ? 'Exit full screen' : 'Full screen'}</span>`; bF.title = on ? 'Exit full screen' : 'Full screen'; };
  fsSet(); bF.classList.toggle('hidden', !(document.fullscreenEnabled || document.webkitFullscreenEnabled));
  bF.onclick = e => { e.currentTarget.blur(); const d = document; if (d.fullscreenElement) d.exitFullscreen(); else (d.documentElement.requestFullscreen || d.documentElement.webkitRequestFullscreen).call(d.documentElement, { navigationUI: 'hide' })?.catch?.(() => {}); };
  document.addEventListener('fullscreenchange', () => { fsSet(); setTimeout(resize, 60); });
  const bG = btn('tSet', 'gear', 'Settings');
  if (PHONE) top.appendChild(fold);
  document.body.appendChild(top);
  top.addEventListener('wheel', e => { if (top.scrollWidth > top.clientWidth) top.scrollLeft += e.deltaX || e.deltaY; }, { passive: true });      // a narrow window: the wheel brings the rest of the bar
  // panels
  const panels = {};
  const pnl = (key, b, title) => { const p = h('div', { class: 'pnl', id: 'p_' + key, role: 'dialog', 'aria-label': title }, `<h4>${title}</h4>`); document.body.appendChild(p); panels[key] = { p, b }; return p; };
  let sitesVisible = true;
  function setSitesVisible(v) {
    sitesVisible = !!v;
    if (sitesVisible) { if (!map.hasLayer(siteLayer)) siteLayer.addTo(map); }
    else if (map.hasLayer(siteLayer)) map.removeLayer(siteLayer);
    if (typeof overlay !== 'undefined') overlay.visible = sitesVisible;
    kick();
  }
  const cmp = h('div', { class: 'sec', id: 'cmpSec' });
  const abSec = h('div', { class: 'sec', id: 'abSec' });
  const cmpGo = kind => { if (!T && !INDEX) return toast('Load or drop a primary LiDAR first, then compare', 1800); LAYOUT.close?.(); CHG.pick(kind); };
  const fitLatLngs = pts => {
    if (!pts.length) return;
    if (!document.body.classList.contains('bigmap')) toggleBig(true);
    setTimeout(() => {
      map.invalidateSize(false);
      const b = L.latLngBounds(pts);
      if (b.isValid()) map.fitBounds(b, { paddingTopLeft: mapPad(), paddingBottomRight: mapPadEnd(), maxZoom: 16 });
    }, 60);
  };
  const clearPrimaryLidar = () => {
    set_INDEX(null);
    try { kv.del('dir'); } catch (e) {}
    $('reopen').classList.add('hidden');
    $('idxStat').textContent = 'No local folder · Public HRDEM ready (click map)';
    drawCoverage(); drawMini();
    if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh();
    toast('Primary LiDAR folder removed', 1400);
  };
  // What is loaded, one row per layer: shown by the unified Layers panel (layers.js)
  const layerRows = () => {
    const chgHas = !!(CHG.files && CHG.files.length);
    let phN = 0, phVis = true, inN = 0, inVis = true;
    try { phN = PHOTOS.list.length; phVis = PHOTOS.visible; } catch (e) {}
    try { inN = INSTR.stations.length; inVis = INSTR.visible; } catch (e) {}
    const rows = [];
    if (EPOCHS.list.length) {
      for (const ep of EPOCHS.list) {
        const isPri = ep.id === EPOCHS.primaryId;
        const isCmp = ep.id === EPOCHS.compareId;
        const hasAsc = ep.entries.some(t => /\.(asc|xyz)$/i.test(t.name));
        const role = isPri ? 'Primary' : isCmp ? 'Compare' : 'Standby';
        const col = isPri ? '#4fd1c5' : isCmp ? '#e8603c' : '#7b8e99';
        rows.push({
          id: 'ep_' + ep.id, epId: ep.id, col, name: ep.label,
          badge: role, badgeCls: isPri ? 'pri' : isCmp ? 'cmp' : 'stby',
          sub: `${ep.entries.length} tile${ep.entries.length === 1 ? '' : 's'} · ${hasAsc ? 'local DEM' : 'local GeoTIFF'}`,
          use: !isPri, zoom: !!(ep.index || isPri || (isCmp && CHG.hdr?.length)), rm: true
        });
      }
    } else if (T && T.isPublic) {
      rows.push({ id: 'pri', col: '#4fd1c5', name: T.publicSource || 'Public HRDEM 1–2 m', sub: 'Active Canada terrain', zoom: true });
    } else {
      rows.push({ id: 'pri', col: '#5b6c75', name: 'Public HRDEM 1–2 m', sub: 'Ready · click map or drop LiDAR', muted: true });
    }
    if (!EPOCHS.list.length && chgHas) {
      rows.push({ id: 'cmp', col: '#e8603c', name: CHG.name || 'Comparison LiDAR', sub: `${CHG.files.length} tile${CHG.files.length === 1 ? '' : 's'} · change pair`, zoom: !!(CHG.hdr?.length || INDEX || T), rm: true });
    }
    if (SITES.length) {
      rows.push({ id: 'sites', col: '#3aa0e0', name: 'Sites', sub: `${SITES.length} item${SITES.length === 1 ? '' : 's'} · KMZ / CSV`, eye: sitesVisible, zoom: true, rm: true });
    }
    if (inN) {
      const cnt = INSTR.stations.reduce((a, o) => a + o.items.length, 0);
      rows.push({ id: 'instr', col: '#3aa846', name: INSTR.name || 'Instruments', sub: `${cnt} at ${inN} station${inN === 1 ? '' : 's'}`, eye: inVis, zoom: true, rm: true });
    }
    if (phN) {
      rows.push({ id: 'photos', col: '#f6c453', name: 'Photos', sub: `${phN} geotagged JPEG${phN === 1 ? '' : 's'}`, eye: phVis, zoom: true, rm: true });
    }
    return rows;
  };
  let lastCmpSig = '', lastAbSig = '';
  const paintLayers = (force = false) => {
    const chgHas = !!(CHG.files && CHG.files.length);
    const chgOn = $('colour').value === 'chg';
    let abSig = '';
    try {
      const s = AB_INFRA.state;
      abSig = [s.pipes ? 1 : 0, s.hydro ? 1 : 0, s.fillWater ? 1 : 0, s.st, s.sub, s.co, s.pipeCount, s.hydroCount, s.busy ? 1 : 0, s.note, s.statuses.length, s.substances.length, s.operators.length, s.mbVisible, s.mbSource].join(',');
    } catch (e) {}
    const epSig = EPOCHS.list.map(e => `${e.id}:${e.label}:${e.entries.length}`).join(',');
    const cmpSig = [epSig, CHG.savedName || '', EPOCHS.primaryId || '', EPOCHS.compareId || '', INDEX?.label || INDEX?.name || '', T?.isPublic ? 1 : 0, chgHas ? CHG.name : '', chgHas ? CHG.files.length : 0, CHG.sign, chgOn ? 1 : 0].join('|');
    const cmpFocused = cmp.contains(document.activeElement) && document.activeElement.matches('select,input');
    if ((force || cmpSig !== lastCmpSig) && !cmpFocused) {
      lastCmpSig = cmpSig;
      if (EPOCHS.list.length >= 2) {
        const pId = EPOCHS.primaryId, cId = EPOCHS.compareId || EPOCHS.list.find(e => e.id !== pId)?.id;
        const newerId = CHG.sign > 0 ? pId : cId;
        const baseId = CHG.sign > 0 ? cId : pId;
        const optsHtml = selId => EPOCHS.list.map(e => `<option value="${e.id}"${e.id === selId ? ' selected' : ''}>${esc(e.label)}</option>`).join('');
        cmp.innerHTML = `<div class="chgStrip">` +
          `<div class="chgHd"><span>Change Detection</span><span class="chgCnt">${EPOCHS.list.length} LiDAR sets</span></div>` +
          `<div class="chgPick">` +
          `<label><span>Newer</span><select id="chgNewer">${optsHtml(newerId)}</select></label>` +
          `<label><span>Older</span><select id="chgBase">${optsHtml(baseId)}</select></label>` +
          `</div>` +
          `<div class="row">` +
          `<button type="button" id="cmpToggle" class="${chgOn ? 'on' : ''}">${chgOn ? 'Change ON' : 'Show change'}</button>` +
          `<button type="button" id="cmpSwap" title="Swap newer and baseline">⇄ Swap</button>` +
          (PHONE ? `<button type="button" id="cmpAdd" title="Add another year of LiDAR">+ LiDAR</button>` : '') +
          `</div></div>`;
        const q = id => cmp.querySelector('#' + id);
        const applySel = async which => {
          let nId = +q('chgNewer').value, bId = +q('chgBase').value;
          if (nId === bId) {
            // Auto-swap when picking the other dropdown's currently selected LiDAR set
            if (which === 'newer') bId = newerId; else nId = baseId;
            if (nId === bId) { const alt = EPOCHS.list.find(e => e.id !== nId)?.id; if (alt != null) { if (which === 'newer') bId = alt; else nId = alt; } else return; }
          }
          if ((nId === baseId && bId === newerId)) {
            CHG.sign = -CHG.sign;
            if (mesh) applyColour('chg');
            else { renderLegend('chg'); if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh(); }
          } else {
            await EPOCHS.setPair(nId, bId);
          }
          paintLayers(true);
        };
        q('chgNewer').onchange = () => applySel('newer');
        q('chgBase').onchange = () => applySel('base');
        q('cmpToggle').onclick = e => {
          e.currentTarget.blur();
          if (!T && !document.body.classList.contains('lidarMap')) return toast('Load an area or open 2D LiDAR first', 1600);
          const next = $('colour').value === 'chg' ? 'hill' : 'chg';
          if (next === 'chg' && typeof SWIPE !== 'undefined' && SWIPE.on) SWIPE.setOn(false);
          $('colour').value = next;
          $('colour').dispatchEvent(new Event('change'));
          paintLayers(true);
          LAYERS?.refresh?.();
        };
        q('cmpSwap').onclick = e => {
          e.currentTarget.blur();
          CHG.sign = -CHG.sign;
          if (mesh) applyColour('chg');
          else { renderLegend('chg'); if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh(); }
          paintLayers(true);
        };
        if (PHONE) q('cmpAdd').onclick = e => { e.currentTarget.blur(); cmpGo('dir'); };
      } else if (chgHas) {
        const pLabel = INDEX?.label || INDEX?.name || (T?.isPublic ? 'Public HRDEM' : 'Primary');
        const cLabel = CHG.name || 'Comparison';
        const newer = CHG.sign > 0 ? pLabel : cLabel;
        const older = CHG.sign > 0 ? cLabel : pLabel;
        cmp.innerHTML = `<div class="chgStrip">` +
          `<div class="chgHd"><span>Change Detection</span><span class="chgPair" title="${esc(newer)} minus ${esc(older)}"><b>${esc(newer)}</b> − ${esc(older)}</span></div>` +
          `<div class="row">` +
          `<button type="button" id="cmpToggle" class="${chgOn ? 'on' : ''}">${chgOn ? 'Change ON' : 'Show change'}</button>` +
          `<button type="button" id="cmpSwap" title="Swap newer and baseline">⇄ Swap</button>` +
          `</div></div>`;
        const q = id => cmp.querySelector('#' + id);
        q('cmpToggle').onclick = e => {
          e.currentTarget.blur();
          if (!T && !document.body.classList.contains('lidarMap')) return toast('Load an area or open 2D LiDAR first', 1600);
          const next = $('colour').value === 'chg' ? 'hill' : 'chg';
          if (next === 'chg' && typeof SWIPE !== 'undefined' && SWIPE.on) SWIPE.setOn(false);
          $('colour').value = next;
          $('colour').dispatchEvent(new Event('change'));
          paintLayers(true);
          LAYERS?.refresh?.();
        };
        q('cmpSwap').onclick = e => {
          e.currentTarget.blur();
          CHG.sign = -CHG.sign;
          if (mesh) applyColour('chg');
          else { renderLegend('chg'); if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh(); }
          paintLayers(true);
        };
      } else {
        cmp.innerHTML = !PHONE ? (CHG.savedName ? `<div class="row"><button type="button" id="cmpAgain">Reopen “${esc(CHG.savedName)}” to see change</button></div>` : '') : `<div class="row"><button type="button" id="cmpFolder">+ 2nd LiDAR folder</button><button type="button" id="cmpFiles">Files</button></div>` +
          (CHG.savedName ? `<div class="row"><button type="button" id="cmpAgain">Reopen “${esc(CHG.savedName)}”</button></div>` : '') +
          `<div class="stat">To see change, add a second LiDAR folder, or drop it anywhere.</div>`;
        const q = id => cmp.querySelector('#' + id);
        if (PHONE) q('cmpFolder').onclick = e => { e.currentTarget.blur(); cmpGo('dir'); };
        if (q('cmpAgain')) q('cmpAgain').onclick = e => { e.currentTarget.blur(); CHG.reopen(); };
        if (PHONE) q('cmpFiles').onclick = e => { e.currentTarget.blur(); cmpGo('files'); };
      }
    }
    // Alberta Public Infrastructure (AER Pipelines + AB Watercourses & Filled Channels)
    let abS = null;
    try { abS = AB_INFRA.state; } catch (e) {}
    if (abS && (force || abSig !== lastAbSig)) {
      const abFocused = document.activeElement?.id === 'abCo' || (abSec.contains(document.activeElement) && document.activeElement.matches('select'));
      if (!abFocused) {
        lastAbSig = abSig;
        const stOpts = '<option value="">All statuses</option>' + abS.statuses.map(v => `<option value="${esc(v)}"${abS.st.toLowerCase() === v.toLowerCase() ? ' selected' : ''}>${esc(v)}</option>`).join('');
        const subOpts = '<option value="">All substances</option>' + abS.substances.map(v => `<option value="${esc(v)}"${abS.sub === v ? ' selected' : ''}>${esc(v)}</option>`).join('');
        const opOpts = abS.operators.map(v => `<option value="${esc(v)}"></option>`).join('');
        abSec.innerHTML = `<div class="abCard">` +
          `<div class="abHd"><span>Public Infra (AB · BC · SK · MB)</span>${abS.busy ? '<span class="abBusy">Loading…</span>' : ''}</div>` +
          `<div class="abBtns">` +
          `<button type="button" id="abPipesBtn" class="${abS.pipes ? 'on' : ''}"><i></i>Pipelines${abS.pipes && abS.pipeCount ? ` <span>${abS.pipeCount}</span>` : ''}</button>` +
          `<button type="button" id="abHydroBtn" class="${abS.hydro ? 'on' : ''}"><i></i>Watercourses${abS.hydro && abS.hydroCount ? ` <span>${abS.hydroCount}</span>` : ''}</button>` +
          (abS.hydro ? `<button type="button" id="abFillBtn" class="${abS.fillWater ? 'on' : ''}" title="Fill river polygons &amp; snap creek channels into LiDAR gullies"><i></i>Fill water</button>` : '') +
          `</div>` +
          (abS.pipes ? `<div class="abFilt"><select id="abSt">${stOpts}</select><select id="abSub">${subOpts}</select></div>` +
            (abS.mbVisible ? `<div class="abFilt"><select id="mbSource" aria-label="Manitoba pipeline source" style="width:100%;grid-column:1/-1">${[['both','MB · Both sources'],['ref','MB · Reference (2021)'],['osm','MB · OpenStreetMap']].map(([v,t]) => `<option value="${v}"${abS.mbSource === v ? ' selected' : ''}>${t}</option>`).join('')}</select></div>` +
              (abS.st && abS.st !== 'Unknown' ? '<div class="abNote">Choose All statuses to see unverified lines.</div>' : '') : '') +
            `<div class="abCoRow"><input type="search" id="abCo" list="abOps" placeholder="Filter operator or owner…" value="${esc(abS.co)}"><datalist id="abOps">${opOpts}</datalist></div>` +
            `<div class="abLeg"><span><i style="background:#e8c547"></i>Gas</span><span><i style="background:#b07a10"></i>Sour</span><span><i style="background:#8b5a3c"></i>Oil</span><span><i style="background:#d9622b"></i>HVP/NGL</span><span><i style="background:#3a8fd6"></i>Water</span><span><i style="background:#8e5aa8"></i>Effluent</span></div>` : '') +
          (abS.note ? `<div class="abNote">${esc(abS.note).replace('© OpenStreetMap contributors', '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener" style="color:inherit">© OpenStreetMap contributors</a>')}</div>` : '') +
          `</div>`;
        const qa = id => abSec.querySelector('#' + id);
        qa('abPipesBtn').onclick = e => { e.currentTarget.blur(); AB_INFRA.setPipes(!abS.pipes); paintLayers(true); };
        qa('abHydroBtn').onclick = e => { e.currentTarget.blur(); AB_INFRA.setHydro(!abS.hydro); paintLayers(true); };
        if (qa('abFillBtn')) qa('abFillBtn').onclick = e => { e.currentTarget.blur(); AB_INFRA.setFillWater(!abS.fillWater); paintLayers(true); };
        if (qa('mbSource')) qa('mbSource').onchange = e => { AB_INFRA.setMbSource(e.target.value); paintLayers(true); };
        if (qa('abSt')) qa('abSt').onchange = () => { AB_INFRA.setFilter(qa('abSt').value, qa('abSub').value, qa('abCo')?.value || ''); paintLayers(true); };
        if (qa('abSub')) qa('abSub').onchange = () => { AB_INFRA.setFilter(qa('abSt').value, qa('abSub').value, qa('abCo')?.value || ''); paintLayers(true); };
        if (qa('abCo')) {
          qa('abCo').oninput = () => { AB_INFRA.setFilter(undefined, undefined, qa('abCo').value.trim()); };
          qa('abCo').onkeydown = e => e.stopPropagation();
          qa('abCo').onkeyup = e => e.stopPropagation();
        }
      }
    }
  };
  async function layerAct(id, act) {
    const epId = id && id.startsWith('ep_') ? +id.slice(3) : null;
    if (act === 'use' && epId) {
      const ep = EPOCHS.byId(epId);
      if (ep) {
        if (!await EPOCHS.activatePrimary(ep, true)) return;
        paintLayers(true);
        toast(`Primary set to “${ep.label}”`, 1600);
      }
    } else if (act === 'eye') {
      if (id === 'sites') setSitesVisible(!sitesVisible);
      else if (id === 'instr' && typeof INSTR !== 'undefined') INSTR.setVisible(!INSTR.visible);
      else if (id === 'photos' && typeof PHOTOS !== 'undefined') PHOTOS.setVisible(!PHOTOS.visible);
      paintLayers(true);
    } else if (act === 'zoom') {
      if (epId) {
        const ep = EPOCHS.byId(epId);
        if (ep?.index) fitLatLngs([ll(ep.index.bounds.x0, ep.index.bounds.y0), ll(ep.index.bounds.x1, ep.index.bounds.y1)]);
        else if (epId === EPOCHS.compareId && CHG.hdr?.length) fitLatLngs(CHG.hdr.flatMap(t => [ll(t.x0, t.y0), ll(t.x1, t.y1)]));
        else if (INDEX) fitLatLngs([ll(INDEX.bounds.x0, INDEX.bounds.y0), ll(INDEX.bounds.x1, INDEX.bounds.y1)]);
      } else if (id === 'pri') {
        if (INDEX) fitLatLngs([ll(INDEX.bounds.x0, INDEX.bounds.y0), ll(INDEX.bounds.x1, INDEX.bounds.y1)]);
        else if (T) fitLatLngs([ll(T.x0, T.y0), ll(T.x1, T.y1)]);
      } else if (id === 'cmp') {
        if (CHG.hdr && CHG.hdr.length) fitLatLngs(CHG.hdr.flatMap(t => [ll(t.x0, t.y0), ll(t.x1, t.y1)]));
        else if (INDEX) fitLatLngs([ll(INDEX.bounds.x0, INDEX.bounds.y0), ll(INDEX.bounds.x1, INDEX.bounds.y1)]);
        else if (T) fitLatLngs([ll(T.x0, T.y0), ll(T.x1, T.y1)]);
      } else if (id === 'sites' && SITES.length) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < SITES.length; i++) { const b = SITES[i].box; if (!b) continue; if (b[0] < x0) x0 = b[0]; if (b[1] < y0) y0 = b[1]; if (b[2] > x1) x1 = b[2]; if (b[3] > y1) y1 = b[3]; }
        if (x0 <= x1) fitLatLngs([ll(x0, y0), ll(x1, y1)]);
      } else if (id === 'instr' && typeof INSTR !== 'undefined' && INSTR.stations.length) {
        fitLatLngs(INSTR.stations.map(o => [o.lat, o.lon]));
      } else if (id === 'photos' && typeof PHOTOS !== 'undefined' && PHOTOS.list.length) {
        fitLatLngs(PHOTOS.list.filter(r => isFinite(r.lat) && isFinite(r.lon)).map(r => [r.lat, r.lon]));
      }
    } else if (act === 'rm') {
      if (epId) await EPOCHS.remove(epId);
      else if (id === 'pri') clearPrimaryLidar();
      else if (id === 'cmp') {
        CHG.files = []; CHG.name = ''; if (CHG.hdr) CHG.hdr.length = 0;
        if (T) T.CH = null;
        if ($('colour').value === 'chg') { $('colour').value = 'hill'; $('colour').dispatchEvent(new Event('change')); }
        toast('Comparison LiDAR removed', 1200);
      } else if (id === 'sites') $('clearKmz')?.click();
      else if (id === 'instr') $('inClr')?.click();
      else if (id === 'photos' && typeof PHOTOS !== 'undefined') PHOTOS.clear();
      paintLayers(true);
    }
  }
  setTimeout(() => paintLayers(true), 0);
  setInterval(() => { if (!document.hidden && body.classList.contains('lyOpen')) paintLayers(); }, 700);
  const pV = pnl('view', bV, 'View');
  pV.appendChild($('colour').parentElement); pV.appendChild($('sunGrp'));
  for (const id of ['contours', 'vex', 'detail']) pV.appendChild($(id).closest('.group'));
  const row = (btnId, label) => { const r = h('div', { class: 'prow' }); const b = $(btnId); b.classList.add('gb'); r.appendChild(b); r.appendChild(h('span', { class: 'k' }, label)); return r; };
  pV.appendChild(h('hr')); pV.appendChild(h('h4', { style: 'margin-top:4px' }, 'Sky'));
  // ---- "Sky" card (View panel): time of day and weather as two simple steppers, like a game menu ----
  {
    const DOT = '<defs><pattern id="skDots" width="3" height="3" patternUnits="userSpaceOnUse"><circle cx="1.5" cy="1.5" r="1.05" fill="currentColor"/></pattern></defs>';
    const CLOUD = 'M14 36a9 9 0 0 1 1.5-17.9A12 12 0 0 1 38 20a8 8 0 0 1 .5 16z';
    const ICO = {
      night: `<path d="M31 10a15 15 0 1 0 9 26A12 12 0 0 1 31 10z" fill="url(#skDots)"/>`,
      dawn: `<path d="M10 34a14 14 0 0 1 28 0z" fill="url(#skDots)"/><path d="M4 36h40" stroke="currentColor" stroke-width="1.2" stroke-dasharray="1 2.4" opacity=".7"/>`,
      morning: `<circle cx="24" cy="27" r="10" fill="url(#skDots)"/><path d="M6 40h36" stroke="currentColor" stroke-width="1.2" stroke-dasharray="1 2.4" opacity=".5"/>`,
      day: `<circle cx="24" cy="22" r="11" fill="url(#skDots)"/>`,
      sunset: `<path d="M9 37a15 15 0 0 1 30 0z" fill="url(#skDots)" opacity=".85"/><path d="M4 38h40" stroke="currentColor" stroke-width="1.2" stroke-dasharray="1 2.4" opacity=".7"/>`,
      clear: `<circle cx="24" cy="22" r="11" fill="url(#skDots)"/>`,
      cloudy: `<path d="${CLOUD}" fill="url(#skDots)"/>`,
      rain: `<path d="${CLOUD}" fill="url(#skDots)" transform="translate(0,-5)"/><path d="M17 37l-2 5M25 37l-2 5M33 37l-2 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="1.5 2"/>`,
      storm: `<path d="${CLOUD}" fill="url(#skDots)" transform="translate(0,-6)"/><path d="M14 35l-3 8M21 35l-3 8M28 35l-3 8M35 35l-3 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`,
      snow: `<path d="${CLOUD}" fill="url(#skDots)" transform="translate(0,-5)"/><g fill="currentColor"><circle cx="17" cy="38" r="1.4"/><circle cx="25" cy="41" r="1.4"/><circle cx="33" cy="38" r="1.4"/></g>`,
      blizzard: `<path d="${CLOUD}" fill="url(#skDots)" transform="translate(0,-6)"/><g fill="currentColor"><circle cx="13" cy="36" r="1.4"/><circle cx="20" cy="40" r="1.4"/><circle cx="27" cy="36" r="1.4"/><circle cx="34" cy="40" r="1.4"/><circle cx="17" cy="44" r="1.4"/><circle cx="30" cy="44" r="1.4"/></g>`,
    };
    const TIMES = [['night', 'Night'], ['dawn', 'Sunrise'], ['morning', 'Morning'], ['day', 'Daytime'], ['sunset', 'Sunset']];
    const WX = [['clear', 'Clear skies'], ['cloudy', 'Cloudy'], ['rain', 'Gentle rain'], ['storm', 'Downpour'], ['snow', 'Light snow'], ['blizzard', 'Snowstorm']];
    const card = h('div', { class: 'skyCard' }, `
      <div class="skCol" data-c="t"><div class="k">Time of day</div><svg class="skIco" viewBox="0 0 48 48"></svg><div class="skNav"><button type="button" data-d="-1" aria-label="Earlier"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M8.5 3 4.5 7l4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button><span class="skLbl"></span><button type="button" data-d="1" aria-label="Later"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5.5 3l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div></div>
      <div class="skCol" data-c="w"><div class="k">Weather</div><svg class="skIco" viewBox="0 0 48 48"></svg><div class="skNav"><button type="button" data-d="-1" aria-label="Previous"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M8.5 3 4.5 7l4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button><span class="skLbl"></span><button type="button" data-d="1" aria-label="Next"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5.5 3l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div></div>`);
    let ti = 3, wi = 0; const drain = true;                  // rain always shows the drainage (flow lines, ponds)
    const TC = { night: '#b9c4ff', dawn: '#ffb3a8', morning: '#ffd27a', day: '#ffdf5e', sunset: '#ff9a5c' }, WC = { clear: '#ffdf5e', cloudy: '#dfe6ec', rain: '#7cc4ff', storm: '#5aa0ff', snow: '#e8f4ff', blizzard: '#cfe6ff' };
    // the times come from the real sun for this site and date
    function sunTimes() {
      if (!T) return { rise: 420, set: 1080, noon: 750 };
      const [lat, lon] = ll(T.cx, T.cy), [y, m, d] = ($('todDate').value || '').split('-').map(Number), base = y ? [y, m - 1, d] : [new Date().getFullYear(), new Date().getMonth(), new Date().getDate()];
      let rise = null, set = null, noon = 720, best = -99;
      for (let mm = 0; mm < 1440; mm += 10) { const a = sunPos(new Date(base[0], base[1], base[2], Math.floor(mm / 60), mm % 60), lat, lon).alt; if (a > best) { best = a; noon = mm; } if (a > 0 && rise == null) rise = mm; if (a > 0) set = mm; }
      return { rise: rise ?? 480, set: set ?? 960, noon };
    }
    function minuteFor(k) { const s = sunTimes(); return { night: (s.set + 180) % 1440, dawn: s.rise + 10, morning: Math.min(s.noon - 60, s.rise + 120), day: s.noon, sunset: Math.max(s.rise + 60, s.set - 20) }[k]; }
    function setTime(i) {
      ti = (i + TIMES.length) % TIMES.length;
      if (TIMES[ti][0] === 'day') { if (TOD.on) $('todBtn').click(); paint(); return; }   // Daytime is the plain, even light (time of day off)
      if (!TOD.on) $('todBtn').click();
      const mm = Math.round(minuteFor(TIMES[ti][0]) / 5) * 5; $('tod').value = mm; $('tod').dispatchEvent(new Event('input')); paint();
    }
    function setWx(i, quiet) {
      wi = (i + WX.length) % WX.length; const k = WX[wi][0];
      WEATHER.sky(k === 'rain' ? .3 : k === 'storm' ? .9 : 0, drain);
      set_CLOUDS(k === 'cloudy' ? .85 : k === 'snow' || k === 'blizzard' ? .5 : 0);
      const snowOn = k === 'snow' || k === 'blizzard';
      if ($('snowBtn').classList.contains('on') !== snowOn) $('snowBtn').click();
      if (snowOn) { const f = $('snowFall'), c = $('snowCover'); f.value = k === 'snow' ? 20 : 85; c.value = k === 'snow' ? 30 : 95; f.dispatchEvent(new Event('input')); c.dispatchEvent(new Event('input')); }
      TOD.reapply(); paint(); if (!quiet) kick();
    }
    function paint() {
      const t = card.querySelector('[data-c=t]'), w = card.querySelector('[data-c=w]');
      const dots = (id, k) => DOT.replace('skDots', id) + ICO[k].replaceAll('#skDots', '#' + id);   // each icon has its own dot pattern, so the dots take that icon's colour
      t.querySelector('.skIco').innerHTML = dots('skDotsT', TIMES[ti][0]); t.querySelector('.skLbl').textContent = TIMES[ti][1];
      w.querySelector('.skIco').innerHTML = dots('skDotsW', WX[wi][0]); w.querySelector('.skLbl').textContent = WX[wi][1];
      t.dataset.t = TIMES[ti][0]; t.querySelector('.skIco').style.color = TC[TIMES[ti][0]]; w.querySelector('.skIco').style.color = WC[WX[wi][0]];
    }
    card.addEventListener('click', e => {
      const b = e.target.closest('button[data-d]'); if (!b) return; b.blur();
      const col = b.closest('.skCol').dataset.c, d = +b.dataset.d;
      if (col === 't') setTime(ti + d); else setWx(wi + d);
    });
    paint();
    pV.appendChild(card);
    // the old switches and sliders stay, folded away: flow lines and ponds, exact time and date, snow cover
    const more = h('div', { class: 'hidden' });       // the old switches stay in the page (the card drives them) but out of sight
    more.append(row('rainBtn', 'Water &amp; rain'), $('rainGrp'), row('snowBtn', 'Snow'), $('snowGrp'), row('todBtn', 'Day &amp; night'), $('todGrp'));
    pV.appendChild(more);
  }
  const pS = pnl('sites', bS, 'Sites'); pS.appendChild($('sitesSec'));
  {   // fold the long lists away (sites, pins, instruments) and keep just the tabs and filters
    const hd = pS.querySelector('h4'); hd.style.cssText = 'display:flex;align-items:center;justify-content:space-between';
    const fb = h('button', { type: 'button', class: 'listFold', title: 'Hide the list', 'aria-label': 'Hide the list' }, '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 9l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Hide list</span>');
    const setF = v => { pS.classList.toggle('listMin', v); fb.querySelector('span').textContent = v ? 'Show list' : 'Hide list'; fb.title = v ? 'Show the list' : 'Hide the list'; try { localStorage.setItem('sw.listMin', v ? '1' : ''); } catch (e) { } };
    fb.onclick = e => { e.currentTarget.blur(); setF(!pS.classList.contains('listMin')); }; hd.appendChild(fb);
    try { if (localStorage.getItem('sw.listMin')) setF(true); } catch (e) { }
  }
  const pP = pnl('mp', bP, 'Multiplayer'); pP.appendChild($('mpSec'));
  pnl('photos', bPh, 'Photos');                                    // filled by PHOTOS
  pnl('crew', bC, 'Crew');                                         // filled by MYCREW
  const pG = pnl('set', bG, 'Settings');
  { const r = h('div', { class: 'prow' }), b = h('button', { type: 'button', class: 'gb' }, ICO.crew + '<span class="t">Crew &amp; vehicles</span>'), b2 = h('button', { type: 'button', class: 'gb' }, ICO.ctrl + '<span class="t">Controls</span>'); r.appendChild(b); r.appendChild(b2); pG.appendChild(r);
    b2.onclick = e => { e.currentTarget.blur(); show('set'); CTRLUI.open(); };
    b.onclick = e => { e.currentTarget.blur(); show('set'); show('crew'); }; }
  for (const g of [...$('more').children]) if (!['fxRow', 'sunSlot'].includes(g.id)) pG.appendChild(g);
  // things that float under the bar: patrol autopilot (heli)
  const fp = h('div', { id: 'fpanel' }); if (PHONE) pG.insertBefore($('patrolGrp'), pG.children[1]); else fp.appendChild($('patrolGrp')); document.body.appendChild(fp);
  // the old sun placement / ⚙ panel no longer exist
  set_placeSun(() => {}); set_toggleMore(() => {});
  const sm0 = setMode;                                     // guests walk, drive and fly the helicopter — no free-fly camera
  set_setMode((m, ...a) => sm0(m, ...a));
  let open = null;
  function show(key) {
    if (open) { panels[open].p.classList.remove('on'); panels[open].b.classList.remove('open'); }
    open = open === key ? null : key;
    if (!open) return;
    if (PHONE && LAYERS.open) LAYERS.toggle(false);
    const { p, b } = panels[key]; p.classList.add('on'); b.classList.add('open');
    syncRangesIn(p);
    if (!PHONE) { const r = b.getBoundingClientRect(), w = p.offsetWidth; p.style.left = Math.max(10, Math.min(innerWidth - w - 10, r.left + r.width / 2 - w / 2)) + 'px'; }
  }
  const close = () => { if (open) show(open); };
  // Keep the QR card clear of an open panel: beside it where there is room, otherwise whichever opened last wins.
  function placeQR(last) {
    const qr = $('mpQR'), p = document.querySelector('.pnl.on');
    qr.style.left = qr.style.transform = '';
    if (qr.classList.contains('hidden') || !p || body.classList.contains('presenter')) return;
    const a = qr.getBoundingClientRect(), b = p.getBoundingClientRect(), gap = 12;
    if (a.right + gap <= b.left || a.left >= b.right + gap || a.top >= b.bottom || a.bottom <= b.top) return;
    const left = b.left - gap - a.width >= 10 ? b.left - gap - a.width : b.right + gap + a.width <= innerWidth - 10 ? b.right + gap : null;
    if (left !== null) { qr.style.left = left + 'px'; qr.style.transform = 'none'; }
    else if (last === qr) close();
    else qr.classList.add('hidden');
  }
  const qrWatch = new MutationObserver(m => placeQR(m.at(-1).target));
  for (const el of [$('mpQR'), ...Object.values(panels).map(x => x.p)]) qrWatch.observe(el, { attributes: true, attributeFilter: ['class'] });
  addEventListener('resize', () => placeQR(null));
  bL.onclick = e => { e.currentTarget.blur(); close(); vClose(); LAYERS.toggle(); };
  for (const k in panels) panels[k].b.onclick = e => { e.currentTarget.blur(); show(k); };
  panels.crew.b0 = panels.crew.b;
  const crewAnchor = () => { panels.crew.b = body.classList.contains('mp-guest') ? panels.crew.b0 : bG; };
  const show0 = show; show = k => { if (k === 'crew') crewAnchor(); show0(k); };
  addEventListener('pointerdown', e => { if (open && !e.target.closest('.pnl,#top')) close(); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && open) { close(); e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  // loading from a panel → close it so you see the result
  $('siteList').addEventListener('click', () => setTimeout(close, 50));
  // ---------- full-screen map ----------
  const ov = h('div', { id: 'mapOv' }); const head = h('div', { id: 'mapHead' });
  const sBox = h('div', { class: 'box searchBox' }); if (PHONE) { $('go').placeholder = 'Address, place or coords…'; }
  sBox.appendChild($('goRow')); sBox.appendChild($('goRes')); head.appendChild(sBox);
  const aBox = h('div', { class: 'box areaBox' }, '<label class="k">Area</label>');
  aBox.appendChild($('radius')); aBox.appendChild($('loadHere')); head.appendChild(aBox);
  // the LiDAR map (2D) uses the same header as the satellite map: switch, search, area size, close
  function head2d(v) { if (v) { head.classList.add('in2d'); document.body.appendChild(head); } else { head.classList.remove('in2d'); ov.appendChild(head); } }
  ov.appendChild($('mapWrap')); ov.appendChild(head); document.body.appendChild(ov);
  let mapPref = 'sat';   // always start fresh sessions on fast Satellite; remembers Sat vs LiDAR within this session for M key
  const tb0 = toggleBig;
  set_toggleBig(on => {
    if (body.classList.contains('mp-guest')) return;
    const was = body.classList.contains('bigmap'), next = on ?? !was;
    if (was && !next && !T) { bM.classList.add('open'); return; }   // stay on 2D map until a 3D area is loaded
    if (was && !next && typeof LMAP !== 'undefined' && LMAP.on) { mapPref = 'lidar'; }
    tb0(next);
    const o = body.classList.contains('bigmap'); bM.classList.toggle('open', o); if (o) close();
    if (was && !o) { set_readoutStale(true); ensure3DMesh(); try { AB_INFRA.flush3D(); } catch (e) {} }
    if (o && !was) {
      flushSitesOnMap();
      map.invalidateSize(false);
      if (T) {   // open on the current area (or live streamed position in Explore mode) without a fly-in
        let lb;
        if (STREAM && STREAM.active) {
          const veh = mode === 'drive' && truck ? truck : mode === 'heli' && heli ? heli : null;
          const pp = veh ? veh.pos : mode === 'orbit' ? orbit.target : camera.position;
          const E = pp.x + T.cx, N = T.cy - pp.z, r = Math.max(300, +$('radius').value || 500);
          lb = L.latLngBounds([ll(E - r, N - r), ll(E + r, N + r)]);
        } else {
          lb = L.latLngBounds([ll(T.x0, T.y0), ll(T.x1, T.y1)]);
        }
        const vb = map.getBounds();
        const frac = ((lb.getEast() - lb.getWest()) * (lb.getNorth() - lb.getSouth())) / Math.max(1e-12, (vb.getEast() - vb.getWest()) * (vb.getNorth() - vb.getSouth()));
        if (!vb.pad(-0.1).contains(lb.getCenter()) || frac < 0.04) map.fitBounds(lb.pad(0.9), { animate: false });
      }
      const wantLid = mapPref === 'lidar' && !MP.active;
      if (wantLid && !LMAP.on) LMAP.setOn(true, true);
      PIN.here(); LMAP.photos(); updateCamMarker(performance.now(), true); sw();
      setTimeout(() => { if (!body.classList.contains('bigmap')) return; map.invalidateSize(false); if (LMAP && LMAP.updateScale) LMAP.updateScale(); PIN.here(); LMAP.photos(); sw(); }, 220);
    }
  });
  function openMap(kind) {
    kind = kind || mapPref;                                    // the Map button & M key reopen whichever map you used last
    const lid = kind === 'lidar' && !MP.active;
    if (kind === 'lidar' && !lid) toast('The LiDAR map is off in a room', 1600);
    if (kind === 'sat' || lid) mapPref = lid ? 'lidar' : 'sat';
    if (!body.classList.contains('bigmap')) toggleBig(true);
    else { LMAP.photos(); if (lid !== LMAP.on) LMAP.setOn(lid); }
    sw();
  }
  const mapOpen = () => body.classList.contains('bigmap');
  bM.onclick = e => {
    e.currentTarget.blur();
    if (body.classList.contains('bigmap')) {
      if (!T) { toast('Use Open 3D on the map to load a 3D area first', 2000); return; }
      toggleBig(false);
    } else openMap();
  };
  const swHtml = '<button type="button" data-k="sat">Satellite</button><button type="button" data-k="lidar">LiDAR</button>';
  const sw1 = h('div', { class: 'mswitch', title: 'Satellite map or the LiDAR from above' }, swHtml);
  if (PHONE) head.insertBefore(sw1, head.firstChild); else top2d.appendChild(sw1);
  // Global Mapper-style map navigation & pointer toolbar (visible in both Satellite & 2D LiDAR)
  const mapNav = h('div', { id: 'mapNav', role: 'toolbar', 'aria-label': 'Map tools', title: 'Map pointer, zoom & view tools' },
    '<button type="button" class="nbtn on" id="mapPan" aria-pressed="true" title="Pan map &amp; select sites (Esc)"><svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3.5l10 6.5-4.6 1.2-2.2 4.3z"/></svg>Pan</button>' +
    '<button type="button" class="nbtn pri3d" id="map3d" aria-pressed="false" title="Click anywhere to place a 3D area pin, or double-click to open in 3D (O)"><svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M10 2.5L17 6.5v7L10 17.5 3 13.5v-7z M10 10.5L17 6.5 M10 10.5L3 6.5 M10 10.5v7"/></svg>Open 3D</button>' +
    '<span class="nsep" aria-hidden="true"></span>' +
    '<button type="button" class="nbtn" id="mapZBox" aria-pressed="false" title="Drag a box to zoom in (Z · hold Shift to keep armed)"><svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8.5" cy="8.5" r="5.5"/><path d="M12.8 12.8L17 17M8.5 6v5M6 8.5h5"/></svg>Zoom</button>' +
    '<button type="button" class="nbtn" id="mapFit" title="Zoom to full LiDAR &amp; sites extent (Home)"><svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4"/><rect x="7" y="7" width="6" height="6" rx="1"/></svg>Fit</button>' +
    '<button type="button" class="nbtn" id="mapBack" disabled title="Previous map view (Backspace)"><svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M15 10H5M9.5 5.5L5 10l4.5 4.5"/></svg></button>' +
    '<button type="button" class="nbtn" id="lidLbl" aria-pressed="false" title="Toggle map place names">Labels</button>' +
    '<button type="button" class="nbtn" id="mapId" aria-pressed="false" title="Identify pipelines, watercourses &amp; KMZ features (I)"><svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10" cy="10" r="7"/><path d="M10 9v4M10 6.5h.01"/></svg>Identify</button>');
  if (PHONE) head.insertBefore(mapNav, sw1.nextSibling); else top2d.appendChild(mapNav);
  // Bottom-right readout: UTM / Lat-Lon toggle
  try { window.__swCoordFmt = localStorage.getItem('sw.coordFmt') === 'll' ? 'll' : 'utm'; } catch (e) { window.__swCoordFmt = 'utm'; }
  const coordB = $('rCoordBtn');
  if (coordB) {
    const syncCoordB = () => { coordB.textContent = window.__swCoordFmt === 'll' ? 'Lat/Lon' : 'UTM'; };
    syncCoordB();
    coordB.onclick = e => {
      e.currentTarget.blur();
      window.__swCoordFmt = window.__swCoordFmt === 'll' ? 'utm' : 'll';
      try { localStorage.setItem('sw.coordFmt', window.__swCoordFmt); } catch (er) {}
      syncCoordB();
      set_readoutStale?.(true);
      dispatchEvent(new Event('sw-coordfmt'));
    };
  }
  MAP_TOOL.onChange(() => sw());
  mapNav.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || b.disabled) return; b.blur();
    if (b.id === 'mapPan') {
      MAP_TOOL.set('pan', true);
      try { AB_INFRA.setIdentify(false); } catch (er) {}
      if (typeof ZBOX !== 'undefined' && ZBOX.armed) ZBOX.cancel();
      if (typeof PROF2D !== 'undefined' && PROF2D.armed) PROF2D.cancel();
      if (typeof MEAS2D !== 'undefined' && MEAS2D.armed) MEAS2D.cancel();
      if (typeof CHG !== 'undefined' && CHG.armed) CHG.arm(false);
      sw();
    }
    else if (b.id === 'map3d') { MAP_TOOL.set(MAP_TOOL.isOpen3D ? 'pan' : 'open3d'); sw(); }
    else if (b.id === 'mapZBox' && typeof ZBOX !== 'undefined') { MAP_TOOL.set('pan', true); try { AB_INFRA.setIdentify(false); } catch (er) {} ZBOX.toggle(); sw(); }
    else if (b.id === 'lidLbl') {
      try { PUB_LIDAR.setLabels(!PUB_LIDAR.labels); } catch (er) {}
      sw();
    }
    else if (b.id === 'mapId' && !MP.active) {
      try {
        const next = !AB_INFRA.identifyArmed;
        if (next) {
          MAP_TOOL.set('pan', true);
          if (typeof ZBOX !== 'undefined') ZBOX.cancel();
          if (typeof PROF2D !== 'undefined') PROF2D.cancel();
          if (typeof MEAS2D !== 'undefined') MEAS2D.cancel();
          MAP_TOOL.alone('id');
          if (typeof PIN !== 'undefined') PIN.hide();
          toast('Click any pipeline, watercourse or KMZ feature to identify (Esc to exit)', 2400);
        }
        AB_INFRA.setIdentify(next);
      } catch (er) {}
      sw();
    }
    else if (b.id === 'mapFit') {
      if (!INDEX && !SITES.length) return toast('No LiDAR or sites loaded yet', 1600);
      if (typeof ZBOX !== 'undefined') ZBOX.pushView(true);
      miniFit(false); sw();
    } else if (b.id === 'mapBack' && typeof ZBOX !== 'undefined') { ZBOX.back(); sw(); }
  });
  // Dedicated 2D LiDAR mini-toolbar (only visible in 2D LiDAR mode): layer switcher, LiDAR/Sat blend, Change opacity, Sun, Profile, Measure
  const lidTools = h('div', { id: 'lidTools', title: '2D LiDAR layer & Change Detection tools' },
    '<div class="lseg"><button type="button" data-c="hill">Hillshade</button><button type="button" data-c="slope">Slope</button><button type="button" data-c="elev">Elev</button><button type="button" data-c="chg">Change</button></div>' +
    '<label class="lop" id="lidBlendW" title="Blend 2D LiDAR over Satellite imagery"><span>LiDAR</span><input type="range" id="lidBlend" min="0.15" max="1" step="0.05" value="1"></label>' +
    '<label class="lop hidden" id="lidOpW" title="Blend Change Detection colours over LiDAR hillshade"><span>Change</span><input type="range" id="lidOp" min="0" max="1" step="0.05" value="0.9"></label>' +
    '<button type="button" class="lbtn" id="lidSwipe" title="Split-screen comparison slider" aria-pressed="false">Swipe</button>' +
    '<button type="button" class="lbtn" id="lidSun" title="Adjust 2D LiDAR sun angle &amp; multi-direction hillshade">Sun</button>' +
    '<button type="button" class="lbtn" id="lidProf" title="Click two points anywhere on the 2D LiDAR map to plot an elevation &amp; Change profile">Profile</button>' +
    '<button type="button" class="lbtn" id="lidMeas" title="Click two points on the 2D LiDAR map to measure distance, bearing, elevation &amp; grade">Measure</button>');
  if (PHONE) head.insertBefore(lidTools, mapNav.nextSibling); else head.insertBefore(lidTools, head.firstChild);
  // Global Mapper-style compact 2D Sun Angle & Multi-Direction Hillshade popover
  const lidSunPop = h('div', { id: 'lidSunPop', class: 'hidden' },
    '<div class="shd"><span>Hillshade lighting</span><button type="button" id="lsMulti" class="lbtn" style="padding:2px 9px;font-size:11px">Multi-dir</button></div>' +
    '<div class="srow"><span>Azimuth</span><input type="range" id="lsAz" min="0" max="360" step="5" value="315"><span class="sv" id="lsAzV">315°</span></div>' +
    '<div class="srow"><span>Altitude</span><input type="range" id="lsAlt" min="10" max="80" step="5" value="45"><span class="sv" id="lsAltV">45°</span></div>' +
    '<div class="sdirs"><button type="button" data-az="315">NW</button><button type="button" data-az="45">NE</button><button type="button" data-az="135">SE</button><button type="button" data-az="225">SW</button></div>' +
    '<p class="snote" id="lsNote"></p>');
  document.body.appendChild(lidSunPop);
  function syncLidSun() {
    const az = lidSunPop.querySelector('#lsAz'), alt = lidSunPop.querySelector('#lsAlt'), m = lidSunPop.querySelector('#lsMulti');
    if (az) { az.value = String(SUN.az); az.disabled = SUN.multi; syncRangeFill(az); }
    if (alt) { alt.value = String(SUN.alt); syncRangeFill(alt); }
    const av = lidSunPop.querySelector('#lsAzV'); if (av) av.textContent = SUN.az + '°';
    const lv = lidSunPop.querySelector('#lsAltV'); if (lv) lv.textContent = SUN.alt + '°';
    if (m) m.classList.toggle('on', SUN.multi);
    for (const b of lidSunPop.querySelectorAll('.sdirs button')) b.classList.toggle('on', !SUN.multi && Math.abs(+b.dataset.az - SUN.az) <= 5);
    const note = lidSunPop.querySelector('#lsNote');
    if (note) {
      const custom = SUN.multi || Math.abs(SUN.az - 315) > 5 || Math.abs(SUN.alt - 45) > 5;
      if (PUB_LIDAR && PUB_LIDAR.on) {
        note.textContent = custom
          ? (INDEX ? 'Local LiDAR updates live; public areas switch from NRCan 1–2 m WMS to live Mapterhorn shading.' : 'Custom lighting uses Mapterhorn DEM (reset to NW 315° / 45° for NRCan 1–2 m HRDEM WMS).')
          : (INDEX ? 'Local LiDAR: full detail · Outside: NRCan 1–2 m HRDEM WMS.' : 'Public HRDEM: NRCan 1–2 m WMS (default NW sun).');
      } else {
        note.textContent = INDEX ? 'Shading your local LiDAR live.' : '';
      }
      note.classList.toggle('hidden', !note.textContent);
    }
  }
  window.syncLidSun = syncLidSun;
  lidSunPop.querySelector('#lsAz').oninput = e => { SUN.az = +e.target.value; $('sunAz').value = String(SUN.az); sunChanged(); };
  lidSunPop.querySelector('#lsAlt').oninput = e => { SUN.alt = +e.target.value; $('sunAlt').value = String(SUN.alt); sunChanged(); };
  lidSunPop.querySelector('#lsMulti').onclick = e => { e.currentTarget.blur(); SUN.multi = !SUN.multi; sunChanged(); };
  lidSunPop.querySelector('.sdirs').onclick = e => {
    const b = e.target.closest('button[data-az]'); if (!b) return; b.blur();
    SUN.multi = false; SUN.az = +b.dataset.az; $('sunAz').value = String(SUN.az); sunChanged();
  };
  addEventListener('pointerdown', e => {
    if (!lidSunPop.classList.contains('hidden') && !e.target.closest('#lidSunPop,#lidSun')) {
      lidSunPop.classList.add('hidden');
      const sb = lidTools.querySelector('#lidSun'); if (sb) sb.classList.remove('on');
    }
  });
  let opT = 0;
  lidTools.querySelector('#lidBlend').addEventListener('input', e => {
    if (typeof LMAP !== 'undefined' && LMAP.setAlpha) LMAP.setAlpha(+e.target.value);
  });
  lidTools.querySelector('#lidOp').addEventListener('input', e => {
    CHG.opacity = +e.target.value;
    clearTimeout(opT);
    opT = setTimeout(() => {
      if (T && $('colour').value === 'chg') applyColour('chg');
      else if (typeof LMAP !== 'undefined' && LMAP.on && $('colour').value === 'chg') LMAP.refresh();
    }, 45);
  });
  // Compact 2D Change Detection popover (Newer / Older, Swap, Blend, Min change, Scale)
  const lidChgPop = h('div', { id: 'lidChgPop', class: 'hidden' },
    '<div class="shd"><span>Change Detection</span><button type="button" id="lcSwap" class="lbtn" style="padding:2px 9px;font-size:11px">⇄ Swap</button></div>' +
    '<div class="srow" id="lcPairN"><span>Newer</span><select id="lcNewer"></select></div>' +
    '<div class="srow" id="lcPairO"><span>Older</span><select id="lcOlder"></select></div>' +
    '<div class="srow"><span>Blend</span><input type="range" id="lcOp" min="0" max="1" step="0.05" value="0.9"><span class="sv" id="lcOpV">90%</span></div>' +
    '<div class="srow"><span>Min Δ</span><select id="lcThr"><option value="0.05">±0.05 m</option><option value="0.15">±0.15 m</option><option value="0.3">±0.30 m</option><option value="0.5">±0.50 m</option></select></div>' +
    '<div class="srow"><span>Scale</span><select id="lcLim"><option value="1">±1 m</option><option value="2">±2 m</option><option value="5">±5 m</option><option value="10">±10 m</option></select></div>');
  document.body.appendChild(lidChgPop);
  function syncLidChg() {
    const has2 = EPOCHS.list.length >= 2;
    lidChgPop.querySelector('#lcPairN').classList.toggle('hidden', !has2);
    lidChgPop.querySelector('#lcPairO').classList.toggle('hidden', !has2);
    if (has2) {
      const pId = EPOCHS.primaryId, cId = EPOCHS.compareId || EPOCHS.list.find(e => e.id !== pId)?.id;
      const nId = CHG.sign > 0 ? pId : cId, bId = CHG.sign > 0 ? cId : pId;
      const opts = s => EPOCHS.list.map(e => `<option value="${e.id}"${e.id === s ? ' selected' : ''}>${esc(e.label)}</option>`).join('');
      lidChgPop.querySelector('#lcNewer').innerHTML = opts(nId);
      lidChgPop.querySelector('#lcOlder').innerHTML = opts(bId);
    }
    const op = lidChgPop.querySelector('#lcOp'); op.value = String(CHG.opacity ?? 0.9); syncRangeFill(op);
    lidChgPop.querySelector('#lcOpV').textContent = Math.round((CHG.opacity ?? 0.9) * 100) + '%';
    for (const [id, v, d] of [['#lcThr', CHG.thr ?? 0.15, 2], ['#lcLim', CHG.lim ?? 2, 0]]) {          // a value of its own, such as one worked out from the data, is added to the list
      const s = lidChgPop.querySelector(id), k = String(v); if (![...s.options].some(o => o.value === k)) { const o = new Option(`±${d ? v.toFixed(d) : v} m`, k); s.add(o, [...s.options].find(x => +x.value > v) || null); } s.value = k;
    }
  }
  const applyChgSettings = () => {
    if (mesh) applyColour('chg');
    else { renderLegend('chg'); if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh(); }
    paintLayers(true); sw();
  };
  const applyChgPair = async which => {
    const pId = EPOCHS.primaryId, cId = EPOCHS.compareId || EPOCHS.list.find(e => e.id !== pId)?.id;
    const prevN = CHG.sign > 0 ? pId : cId, prevB = CHG.sign > 0 ? cId : pId;
    let nId = +lidChgPop.querySelector('#lcNewer').value, bId = +lidChgPop.querySelector('#lcOlder').value;
    if (nId === bId) {
      if (which === 'newer') bId = prevN; else nId = prevB;
      if (nId === bId) { const alt = EPOCHS.list.find(e => e.id !== nId)?.id; if (alt != null) { if (which === 'newer') bId = alt; else nId = alt; } else return; }
    }
    if (nId === prevB && bId === prevN) {
      CHG.sign = -CHG.sign;
    } else {
      await EPOCHS.setPair(nId, bId);
    }
    syncLidChg(); applyChgSettings();
  };
  lidChgPop.querySelector('#lcNewer').onchange = () => applyChgPair('newer');
  lidChgPop.querySelector('#lcOlder').onchange = () => applyChgPair('base');
  lidChgPop.querySelector('#lcSwap').onclick = e => { e.currentTarget.blur(); CHG.sign = -CHG.sign; syncLidChg(); applyChgSettings(); };
  lidChgPop.querySelector('#lcOp').oninput = e => {
    CHG.opacity = +e.target.value; syncRangeFill(e.target);
    lidChgPop.querySelector('#lcOpV').textContent = Math.round(CHG.opacity * 100) + '%';
    clearTimeout(opT);
    opT = setTimeout(() => applyChgSettings(), 45);
  };
  lidChgPop.querySelector('#lcThr').onchange = e => { CHG.thrBy = true; CHG.thr = +e.target.value; applyChgSettings(); };
  lidChgPop.querySelector('#lcLim').onchange = e => { CHG.limBy = true; CHG.lim = +e.target.value; applyChgSettings(); };
  addEventListener('pointerdown', e => {
    if (!lidChgPop.classList.contains('hidden') && !e.target.closest('#lidChgPop,#lidTools .lseg button[data-c="chg"]')) lidChgPop.classList.add('hidden');
  });
  function openLidChgPop(btnEl) {
    syncLidChg();
    lidChgPop.classList.remove('hidden');
    const r = btnEl.getBoundingClientRect();
    lidChgPop.style.left = Math.max(132, Math.min(innerWidth - 132, r.left + r.width / 2)) + 'px';
    lidChgPop.style.top = (r.bottom + 8) + 'px';
  }

  lidTools.addEventListener('click', async e => {
    const lb = e.target.closest('.lseg button');
    if (lb) {
      lb.blur();
      const k = lb.dataset.c;
      if (SWIPE.on) SWIPE.setOn(false);
      if (k === 'chg') {
        const hasPair = EPOCHS.list.length >= 2 || !!CHG.files?.length;
        if (!hasPair) return;
        const alreadyOn = $('colour').value === 'chg';
        if (alreadyOn) {
          if (lidChgPop.classList.contains('hidden')) openLidChgPop(lb); else lidChgPop.classList.add('hidden');
          return;
        }
        if (!CHG.files?.length && EPOCHS.list.length >= 2) {
          const pId = EPOCHS.primaryId, cId = EPOCHS.compareId || EPOCHS.list.find(x => x.id !== pId)?.id;
          if (pId && cId) await EPOCHS.setPair(CHG.sign > 0 ? pId : cId, CHG.sign > 0 ? cId : pId);
        }
        $('colour').value = 'chg';
        if (T) { await applyColour('chg'); if (LMAP.on) { LMAP.refresh(); drawMini(); } }
        else { renderLegend('chg'); if (LMAP.on) LMAP.refresh(); }
        openLidChgPop(lb);
        PIN.refresh(); sw();
        return;
      }
      lidChgPop.classList.add('hidden');
      $('colour').value = k;
      if (T) {
        await applyColour(k);
        if (LMAP.on) { LMAP.refresh(); drawMini(); }
      } else {
        renderLegend(k);
        if (LMAP.on) LMAP.refresh();
      }
      PIN.refresh(); sw();
      return;
    }
    if (e.target.closest('#lidSwipe')) { e.target.closest('#lidSwipe').blur(); SWIPE.toggle(); sw(); return; }
    if (e.target.closest('#lidSun')) {
      const sb = e.target.closest('#lidSun'); sb.blur();
      const willOpen = lidSunPop.classList.contains('hidden');
      lidSunPop.classList.toggle('hidden', !willOpen);
      sb.classList.toggle('on', willOpen);
      if (willOpen) {
        syncLidSun();
        const r = sb.getBoundingClientRect();
        lidSunPop.style.left = Math.max(126, Math.min(innerWidth - 126, r.left + r.width / 2)) + 'px';
        lidSunPop.style.top = (r.bottom + 8) + 'px';
      }
      return;
    }
    if (e.target.closest('#lidProf')) { e.target.blur(); MAP_TOOL.set('pan', true); if (typeof PROF2D !== 'undefined') PROF2D.toggle(); sw(); return; }
    if (e.target.closest('#lidMeas')) { e.target.blur(); MAP_TOOL.set('pan', true); if (typeof MEAS2D !== 'undefined') MEAS2D.toggle(); sw(); return; }
  });
  function sw() {
    bM.classList.toggle('open', mapOpen());
    if (!body.classList.contains('bigmap')) return;
    const k = LMAP.on ? 'lidar' : 'sat';
    for (const b of document.querySelectorAll('.mswitch button')) { b.classList.toggle('on', b.dataset.k === k); if (b.dataset.k !== 'sat') { const off = MP.active; b.classList.toggle('dim', off); b.title = off ? 'Off in a room' : (INDEX ? 'Local LiDAR hillshade' : 'Public LiDAR (HRDEM 1–2 m + Mapterhorn)'); } }
    const col = $('colour').value, isChg = col === 'chg', hasChgPair = EPOCHS.list.length >= 2 || !!CHG.files?.length;
    for (const b of lidTools.querySelectorAll('.lseg button')) {
      b.classList.toggle('on', b.dataset.c === col || (b.dataset.c === 'hill' && !['slope', 'elev', 'chg'].includes(col)));
      if (b.dataset.c === 'chg') { b.disabled = !hasChgPair; b.classList.toggle('ready', hasChgPair && !isChg); }
    }
    lidTools.querySelector('#lidBlendW').classList.toggle('hidden', isChg);
    const blIn = lidTools.querySelector('#lidBlend'); if (document.activeElement !== blIn && typeof LMAP !== 'undefined') { blIn.value = String(LMAP.alpha ?? 1); syncRangeFill(blIn); }
    lidTools.querySelector('#lidOpW').classList.toggle('hidden', !isChg);
    const opIn = lidTools.querySelector('#lidOp'); if (document.activeElement !== opIn) { opIn.value = String(CHG.opacity ?? 0.9); syncRangeFill(opIn); }
    const sb = lidTools.querySelector('#lidSun'); if (sb) sb.classList.toggle('on', !lidSunPop.classList.contains('hidden'));
    const swb = lidTools.querySelector('#lidSwipe'); if (swb) { swb.classList.toggle('on', SWIPE.on); swb.setAttribute('aria-pressed', String(SWIPE.on)); }
    const zOn = typeof ZBOX !== 'undefined' && ZBOX.armed;
    const idOn = (() => { try { return !!AB_INFRA.identifyArmed; } catch (e) { return false; } })();
    const profOn = typeof PROF2D !== 'undefined' && PROF2D.armed;
    const measOn = typeof MEAS2D !== 'undefined' && MEAS2D.armed;
    const is3d = MAP_TOOL.isOpen3D;
    const panOn = !is3d && !zOn && !idOn && !profOn && !measOn;
    const pb = mapNav.querySelector('#mapPan'); if (pb) { pb.classList.toggle('on', panOn); pb.setAttribute('aria-pressed', String(panOn)); }
    const b3 = mapNav.querySelector('#map3d'); if (b3) { b3.classList.toggle('on', is3d); b3.setAttribute('aria-pressed', String(is3d)); }
    const lb2 = mapNav.querySelector('#lidLbl'); if (lb2) { const lblOn = (() => { try { return !!PUB_LIDAR.labels; } catch (e) { return false; } })(); lb2.classList.toggle('on', lblOn); lb2.setAttribute('aria-pressed', String(lblOn)); }
    const idb = mapNav.querySelector('#mapId'); if (idb) { idb.classList.toggle('on', idOn); idb.setAttribute('aria-pressed', String(idOn)); }
    const zb = mapNav.querySelector('#mapZBox'); if (zb) { zb.classList.toggle('on', zOn); zb.setAttribute('aria-pressed', String(zOn)); }
    const bb = mapNav.querySelector('#mapBack'); if (bb) bb.disabled = !(typeof ZBOX !== 'undefined' && ZBOX.canBack);
    lidTools.querySelector('#lidProf').classList.toggle('on', profOn);
    lidTools.querySelector('#lidMeas').classList.toggle('on', measOn);
  }
  addEventListener('click', e => { const b = e.target.closest('.mswitch button'); if (!b || b.disabled) return; b.blur(); openMap(b.dataset.k); });
  setInterval(() => { if (!document.hidden) sw(); }, 600);
  addEventListener('keydown', e => {
    if (body.classList.contains('bigmap') && !e.target.closest('input,textarea,select,[contenteditable]')) {
      if ((e.code === 'KeyO' || e.code === 'Digit3') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); MAP_TOOL.set(MAP_TOOL.isOpen3D ? 'pan' : 'open3d'); sw(); return; }
      if ((e.code === 'KeyZ' && !e.ctrlKey && !e.metaKey && !e.altKey) && typeof ZBOX !== 'undefined') { e.preventDefault(); MAP_TOOL.set('pan', true); ZBOX.toggle(); sw(); return; }
      if (!MP.active && e.code === 'KeyI' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); mapNav.querySelector('#mapId')?.click(); return; }
      if (e.key === 'Home') { e.preventDefault(); if (INDEX || SITES.length) { if (typeof ZBOX !== 'undefined') ZBOX.pushView(true); miniFit(false); sw(); } return; }
      if ((e.key === 'Backspace' || (e.altKey && e.key === 'ArrowLeft')) && typeof ZBOX !== 'undefined' && ZBOX.canBack) { e.preventDefault(); ZBOX.back(); sw(); return; }
    }
    if (e.key === 'Enter' && body.classList.contains('bigmap') && !e.target.closest('input') && typeof MEAS2D !== 'undefined' && MEAS2D.armed) {
      e.preventDefault(); MEAS2D.finish(); sw(); return;
    }
    if (e.key === 'Escape' && body.classList.contains('bigmap') && !e.target.closest('input,textarea,select')) {
      if (!lidChgPop.classList.contains('hidden')) { lidChgPop.classList.add('hidden'); return; }
      if (!lidSunPop.classList.contains('hidden')) { lidSunPop.classList.add('hidden'); const sb = lidTools.querySelector('#lidSun'); if (sb) sb.classList.remove('on'); return; }
      if (typeof SITES_UI !== 'undefined' && (SITES_UI.busy || SITES_UI.editing)) { if (SITES_UI.busy) SITES_UI.cancelModes(); else SITES_UI.closeEditor(); return; }
      if (typeof ZBOX !== 'undefined' && ZBOX.armed) { ZBOX.cancel(); sw(); return; }
      try { if (AB_INFRA.identifyArmed) { AB_INFRA.setIdentify(false); sw(); return; } } catch (er) {}
      if (typeof CHG !== 'undefined' && CHG.armed) { CHG.arm(false); return; }
      if (typeof PROF2D !== 'undefined' && (PROF2D.armed || PROF2D.open)) { PROF2D.cancel(); sw(); return; }
      if (typeof MEAS2D !== 'undefined' && (MEAS2D.armed || MEAS2D.open)) { if (MEAS2D.armed && MEAS2D.count > 1) MEAS2D.finish(); else MEAS2D.cancel(); sw(); return; }
      if (typeof BOX2D !== 'undefined' && (BOX2D.armed || BOX2D.hasBox)) { BOX2D.cancel(); sw(); return; }
      if (unpickOnMap(true)) return;
      if (MAP_TOOL.isOpen3D) { MAP_TOOL.set('pan', true); sw(); return; }
      if (T) toggleBig(false);
    }
  });
  setTimeout(() => map.invalidateSize(), 60);
  // ---------- tile info: collapsible, remembered ----------
  const info = $('info'), hd = h('div', { id: 'infoHd', title: 'Show / hide tile info' }, 'Tile info <b>▾</b>');
  info.insertBefore(hd, info.firstChild);
  const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  $('read').appendChild(info); info.classList.remove('min');
  body.classList.toggle('readMore', lsGet('sw.readMore') === '1');
  const rmb = () => { $('rMoreB').textContent = body.classList.contains('readMore') ? 'Less ▴' : 'More ▾'; }; rmb();
  $('rMoreB').onclick = e => { e.currentTarget.blur(); body.classList.toggle('readMore'); lsSet('sw.readMore', body.classList.contains('readMore') ? '1' : '0'); rmb(); };
  hd.onclick = () => { info.classList.toggle('min'); lsSet('sw.infoMin', info.classList.contains('min') ? '1' : '0'); };
  // ---------- start card ----------
  const card = $('empty').querySelector('.card');
  card.innerHTML = '<h1>SlopeWalk</h1><p><b>1.</b> <b>Load LiDAR</b> from the bar and pick your DEM folder. Tiles are indexed by name and read only where you look.</p>' +
    '<p><b>2.</b> Open <b>Map</b> and click where you want to go, or load a KMZ under <b>Sites</b>.</p><p style="font-size:12px">Your tiles are read in your browser and never leave your computer.</p>';
  // ---------- round mini-map ----------
  const mini = h('div', { id: 'mini', title: 'Open the map' }, '<canvas width="336" height="336"></canvas><span class="n">N</span>');
  document.body.appendChild(mini); mini.onclick = () => openMap();
  const cv = mini.querySelector('canvas'), cx = cv.getContext('2d'), nEl = mini.querySelector('.n');
  let miniH = 168;
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(es => { const h2 = es[0]?.contentRect?.height; if (h2 > 0) miniH = h2; }).observe(mini);
  let lastProbe = -Infinity, miniRev = -1, miniLen = -1, miniCX = NaN, miniCY = NaN, miniSites = [];
  let img = null, imgFor = null, last = 0, lastSig = ''; const extra = [];
  function bake() {                                     // hillshade of the loaded area, once per terrain
    const S = 256, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d'), d = g.createImageData(S, S);
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const col = Math.min(T.nx - 2, Math.floor((i + 0.5) / S * T.nx)), r = Math.min(T.ny - 2, Math.floor((j + 0.5) / S * T.ny)), k = r * T.nx + col;
      const a = T.H[k], b = T.H[k + 1], e = T.H[k + T.nx], o = (j * S + i) * 4;
      if (!(a === a && b === b && e === e)) { d.data[o + 3] = 0; continue; }
      const gx = (b - a) / T.cell, gy = (e - a) / T.cell, l = Math.max(0, Math.min(1, 0.62 + (-gx * 0.6 + gy * 0.6) * 0.9 - Math.hypot(gx, gy) * 0.15));
      const v = 40 + 170 * l; d.data[o] = v; d.data[o + 1] = v + 3; d.data[o + 2] = v + 6; d.data[o + 3] = 255;
    }
    g.putImageData(d, 0, 0); return c;
  }
  const R_M = () => Math.min(400, Math.max(120, (T.x1 - T.x0) * 0.35));   // metres from centre to rim
  function draw(now) {
    body.classList.toggle('hasT', !!T);
    if (!T || body.classList.contains('bigmap') || (imgFor === T && now-lastProbe < 90)) return;
    lastProbe = now;
    let fresh = false; if (imgFor !== T) { img = bake(); imgFor = T; fresh = true; }
    const W = cv.width, k = W / 2 / R_M();
    const veh = mode === 'drive' && truck ? truck : mode === 'heli' && heli ? heli : null;
    const pp = veh ? veh.pos : mode === 'orbit' ? orbit.target : camera.position;
    camera.getWorldDirection(fwd);
    const hd = veh ? veh.yaw : mode === 'orbit' ? Math.atan2(fwd.x, -fwd.z) : Math.atan2(fwd.x, -fwd.z);
    const E = pp.x + T.cx, N = T.cy - pp.z;
    const sActive = !!(STREAM && STREAM.active);
    const sig = `${E.toFixed(1)},${N.toFixed(1)},${hd.toFixed(3)},${sActive ? STREAM.rev : 0},${MP.active ? Math.round(now / 250) : 0}`;
    if (!fresh && sig === lastSig && now - last < 1000) return; lastSig = sig; last = now;
    cx.setTransform(1, 0, 0, 1, 0, 0); cx.fillStyle = '#0c1114'; cx.fillRect(0, 0, W, W);
    cx.translate(W / 2, W / 2); cx.rotate(-hd); cx.scale(k, k);
    cx.drawImage(img, T.x0 - E, -(T.y1 - N), T.x1 - T.x0, T.y1 - T.y0);       // map metres: +x east, +y south
    if (sActive) {
      STREAM.drawMiniChunks(cx, E, N, R_M(), k);
    } else {
      cx.strokeStyle = 'rgba(224,164,58,.85)'; cx.lineWidth = 2 / k; cx.strokeRect(T.x0 - E, -(T.y1 - N), T.x1 - T.x0, T.y1 - T.y0);
    }
    const dot = (e, n, r, fill, ring) => { cx.beginPath(); cx.arc(e - E, -(n - N), r / k, 0, 7); cx.fillStyle = fill; cx.fill(); if (ring) { cx.lineWidth = 1.5 / k; cx.strokeStyle = ring; cx.stroke(); } };
    if (sitesVisible && SITES.length) {
      const rm = R_M(), reach = rm * 1.5;
      if (SITES_UI.rev !== miniRev || SITES.length !== miniLen || !(Math.abs(E - miniCX) < 400 && Math.abs(N - miniCY) < 400)) {
        miniRev = SITES_UI.rev; miniLen = SITES.length; miniCX = E; miniCY = N;
        const pad = reach + 500; miniSites = [];
        for (let i = 0; i < SITES.length; i++) {
          const s = SITES[i]; if (!s.box || siteHidden(s)) continue;
          const e = (s.box[0] + s.box[2]) / 2, n = (s.box[1] + s.box[3]) / 2;
          if (Math.abs(e - E) < pad && Math.abs(n - N) < pad) miniSites.push(s);
        }
      }
      for (let i = 0; i < miniSites.length; i++) {
        const s = miniSites[i]; if (siteHidden(s)) continue;
        const e = (s.box[0] + s.box[2]) / 2, n = (s.box[1] + s.box[3]) / 2;
        if (Math.abs(e - E) < reach && Math.abs(n - N) < reach) dot(e, n, 5, siteColor(s) || '#3aa0e0', '#fff');
      }
    }
    try { for (const a of MP._avatars) if (a.vis) dot(a.x + T.cx, T.cy - a.z, 6, '#ffffff', '#0009'); } catch (e) {}
    for (const d of extra) for (const q of d()) dot(q[0], q[1], q[2], q[3], q[4]);
    cx.setTransform(1, 0, 0, 1, 0, 0);
    // you: an arrow pointing up (the map turns, you don't)
    cx.translate(W / 2, W / 2); cx.scale(1.7, 1.7); cx.beginPath(); cx.moveTo(0, -16); cx.lineTo(11, 12); cx.lineTo(0, 6); cx.lineTo(-11, 12); cx.closePath();
    cx.fillStyle = '#e0a43a'; cx.strokeStyle = '#fff'; cx.lineWidth = 3; cx.fill(); cx.stroke(); cx.setTransform(1, 0, 0, 1, 0, 0);
    nEl.style.transformOrigin = `50% ${miniH / 2 - 5}px`; nEl.style.transform = `translateX(-50%) rotate(${-hd}rad)`;
  }
  return { layers: { rows: layerRows, act: layerAct, paint: paintLayers, fit: fitLatLngs, change: cmp, infra: abSec }, draw, head2d: v => head2d(v), show: k => show(k), close, dots: f => extra.push(f), openMap: k => openMap(k), sw: () => sw() };
})();



// ======================================================================
//  GUEST BAR: sits back until touched. ORBIT: two-finger twist rotates.
// ======================================================================
(() => {
  // guests: the bar wakes when touched, then sits back after a few seconds
  const top = $('top'); let wt = 0;
  const wake = () => { top.classList.add('awake'); clearTimeout(wt); wt = setTimeout(() => top.classList.remove('awake'), 4000); };
  top.addEventListener('pointerdown', wake); top.addEventListener('focusin', wake);
  // orbit on touch: twist two fingers to turn the view (pinch still zooms)
  const el = renderer.domElement; let a0 = null;
  const ang = t => Math.atan2(t[1].clientY - t[0].clientY, t[1].clientX - t[0].clientX);
  el.addEventListener('touchstart', e => { a0 = mode === 'orbit' && e.touches.length === 2 ? ang(e.touches) : null; }, { passive: true });
  el.addEventListener('touchmove', e => {
    if (a0 == null || mode !== 'orbit' || e.touches.length !== 2) return;
    const a = ang(e.touches); let d = a - a0; a0 = a; if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
    const o = camera.position.clone().sub(orbit.target), c = Math.cos(-d), s2 = Math.sin(-d);
    camera.position.set(orbit.target.x + o.x * c - o.z * s2, camera.position.y, orbit.target.z + o.x * s2 + o.z * c); orbit.update(); kick();
  }, { passive: true });
  el.addEventListener('touchend', e => { if (e.touches.length < 2) a0 = null; }, { passive: true });
})();

export { BUSYCV, LAYOUT };
