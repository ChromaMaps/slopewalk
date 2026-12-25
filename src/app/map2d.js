import 'sw/instruments';   // keeps the start-up order: this file runs right after instruments.js
import * as THREE from 'three';
import { $, PHONE, EYE, tick, toast, kv, renderer, scene, SKY, camera, hemi, sun, orbit, kick, T, mode, vex } from 'sw/core';
import { INDEX, runPool, readRastersFast, LIDAR_FILES, tilesIn } from 'sw/tiles';
import { loadArea, heightAt } from 'sw/load-terrain';
import { SUN, SLOPE_CLASSES } from 'sw/terrain-mesh';
import { ll, toggleBig } from 'sw/map';
import { setMode } from 'sw/view';
import { truck } from 'sw/truck';
import { heli } from 'sw/heli';
import { MP } from 'sw/multiplayer';
import { atmosHook, set_atmosHook, TOD } from 'sw/sky';
import { LAYOUT } from 'sw/layout';
import { LMAP } from 'sw/controls-ui';

// ======================================================================
//  MAP2D: the 2D map view (Tab or the 2D button), like Global Mapper — straight down, north up, near-orthographic,
//  flat-lit so the colour layer (hillshade, slope, change…) reads true; contours, sites, pins, instruments and the
//  tape all work on it. The LiDAR tiles around the loaded square are outlined; "Load this view" loads where you are.
//  Switching swoops the camera up into the map and back down into the game. The game is always the default.
//  Not in a multiplayer room.
// ======================================================================
const MAP2D = (() => {
  let on = false, saved = null, tw = null, foot = null, footFor = null, wantBack = false;
  const btn = document.createElement('button'); btn.id = 'map2dBtn'; btn.type = 'button'; btn.title = '2D map (Tab)'; btn.setAttribute('aria-label', '2D map');
  btn.textContent = '2D'; const lbl = v => { btn.textContent = v ? '3D' : '2D'; btn.title = v ? 'Back to 3D (Tab)' : '2D map (Tab)'; frame.d = 0; LAYOUT.sw?.(); LAYOUT.head2d?.(v); };
  addEventListener('resize', () => { frame.d = 0; });
  const ob = document.querySelector('[data-mode="orbit"]'); ob.parentElement.insertBefore(btn, ob);
  const ui = document.createElement('div'); ui.id = 'm2d'; ui.className = 'hidden';
  ui.innerHTML = `<div class="sb"><div id="m2dBar"></div><span id="m2dLen"></span></div><div class="n" title="North">N<i></i></div>
    <span id="m2dOv"></span><button type="button" class="x hidden" id="m2dX">✕</button>`;
  const chip = document.createElement('div'); chip.id = 'm2dChip'; chip.className = 'hidden';
  chip.innerHTML = `<button type="button" id="m2dGo">Load</button><select id="m2dR" title="Size"></select><button type="button" id="m2dNo" title="Cancel">✕</button>`;
  document.body.appendChild(chip);
  const pin2 = document.createElement('div'); pin2.id = 'm2dPin'; pin2.className = 'hidden';
  pin2.innerHTML = '<svg width="30" height="40" viewBox="0 0 30 40"><path d="M15 39s13-12.6 13-23A13 13 0 0 0 2 16c0 10.4 13 23 13 23z" fill="#fff" stroke="#1d2a31" stroke-width="1.2"/><circle cx="15" cy="15.5" r="4.6" fill="#1d2a31"/></svg>';
  document.body.appendChild(pin2);
  document.body.appendChild(ui);
  const ORB = ['enableRotate', 'minPolarAngle', 'maxPolarAngle', 'minAzimuthAngle', 'maxAzimuthAngle', 'screenSpacePanning', 'zoomToCursor', 'maxDistance', 'minDistance'];
  function playerPos() {
    if (mode === 'drive' && truck) return new THREE.Vector3(truck.pos.x, truck.pos.y, truck.pos.z);
    if (mode === 'heli' && heli) return new THREE.Vector3(heli.pos.x, heli.pos.y, heli.pos.z);
    if (mode === 'orbit') return orbit.target.clone();
    return camera.position.clone().setY(camera.position.y - EYE * vex);
  }
  const VIEW_FOV = 14, tanH = () => Math.tan(VIEW_FOV / 2 * Math.PI / 180);
  function tween(p1, q1, dur, done, f1) { tw = { t: 0, s: performance.now(), dur, p0: camera.position.clone(), q0: camera.quaternion.clone(), p1, q1, done, f0: camera.fov, f1: f1 || camera.fov }; orbit.enabled = false; kick(); }
  const downQ = () => new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2 + 0.001, 0, 0, 'YXZ'));
  function mapControls() {                                   // straight down, north up, drag pans, wheel zooms to the cursor
    Object.assign(orbit, { enableRotate: false, minPolarAngle: 0.001, maxPolarAngle: 0.001, minAzimuthAngle: 0, maxAzimuthAngle: 0, screenSpacePanning: true, zoomToCursor: true, minDistance: 20, maxDistance: 40000 });
    orbit.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }; orbit.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
  }
  function enter(at) {
    if (on || tw) return;
    if (!T) return toast('Load an area first', 1400);
    if (MP.active) return toast("The 2D map isn't available in a multiplayer room", 2000);
    let P = playerPos();
    if (at && at[0] > T.x0 - 3000 && at[0] < T.x1 + 3000 && at[1] > T.y0 - 3000 && at[1] < T.y1 + 3000) { const g = heightAt(at[0], at[1]); P = new THREE.Vector3(at[0] - T.cx, isFinite(g) ? (g - T.z0) * vex : P.y, T.cy - at[1]); }
    saved = { mode, pos: camera.position.clone(), quat: camera.quaternion.clone(), fov: camera.fov, near: camera.near, far: camera.far, target: orbit.target.clone(), player: P.clone(), orb: Object.fromEntries(ORB.map(k => [k, orbit[k]])), mb: { ...orbit.mouseButtons }, tc: { ...orbit.touches } };
    if (mode !== 'orbit') { setMode('orbit'); camera.position.copy(saved.pos); camera.quaternion.copy(saved.quat); }   // swoop up from exactly where I was
    on = true; document.body.classList.add('map2d'); btn.classList.add('on'); ui.classList.remove('hidden');
    mapControls();
    const d = 220 / tanH();                                    // ~440 m tall view to start
    camera.near = Math.max(1, d * 0.02); camera.far = d * 40; camera.updateProjectionMatrix();
    orbit.target.set(P.x, P.y, P.z);
    tween(new THREE.Vector3(P.x, P.y + d, P.z + d * 0.001), downQ(), 1.1, () => { camera.fov = VIEW_FOV; camera.updateProjectionMatrix(); orbit.enabled = true; orbit.update(); }, VIEW_FOV);
    lbl(true); OV.build();
    $('help').innerHTML = '<b>Drag</b> pan · <b>Wheel</b> zoom · <b>Click</b> drop a pin · click the pin to load · <b>Tab</b> 3D';
    flat(true); drawFoot(); kick();
  }
  // flat light while in the map (the colour layer carries its own hillshade); put the game's light back after
  let L0 = null; const MAPBG = new THREE.Color(0x1b2024);
  function flat(v) {
    if (v) { if (!L0) L0 = { s: sun.intensity, h: hemi.intensity, hc: hemi.color.clone(), hg: hemi.groundColor.clone(), fog: scene.fog }; sun.intensity = 0; hemi.intensity = 2.2; hemi.color.set(0xffffff); hemi.groundColor.set(0xffffff); scene.fog = null; L0.bg = scene.background; scene.background = MAPBG; }
    else if (L0) { sun.intensity = L0.s; hemi.intensity = L0.h; hemi.color.copy(L0.hc); hemi.groundColor.copy(L0.hg); scene.background = L0.bg || SKY; L0 = null; TOD.reapply(); }
  }
  function restore() {
    for (const k of ORB) orbit[k] = saved.orb[k]; orbit.mouseButtons = saved.mb; orbit.touches = saved.tc;
    camera.fov = saved.fov; camera.updateProjectionMatrix();
    on = false; document.body.classList.remove('map2d'); btn.classList.remove('on'); ui.classList.add('hidden'); lbl(false);
    if (foot) foot.visible = false; if (OV.g) OV.g.visible = false; hideGhost(); document.body.classList.remove('m2dHot'); flat(false); orbit.enabled = mode === 'orbit';
  }
  // back to the game: swoop down; if you moved the map you land walking at its centre, otherwise where you were
  function exit(quick) {
    if (!on || tw) return; const S = saved, tgt = orbit.target.clone(), moved = tgt.distanceTo(S.player) > 40;
    if (quick) return restore();
    const land = moved ? tgt : S.player, g = heightAt(land.x + T.cx, T.cy - land.z), gy = isFinite(g) ? (g - T.z0) * vex : land.y;
    const p1 = moved || S.mode !== 'orbit' ? new THREE.Vector3(land.x, gy + 12, land.z + 14) : S.pos;
    const q1 = moved || S.mode !== 'orbit' ? new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.7, 0, 0, 'YXZ')) : S.quat;
    if (OV.g) OV.g.visible = false;
    tween(p1, q1, 1.0, () => {
      restore();
      if (moved) setMode('walk', new THREE.Vector3(land.x, gy, land.z));
      else if (S.mode === 'orbit') { camera.position.copy(S.pos); camera.quaternion.copy(S.quat); orbit.target.copy(S.target); camera.near = S.near; camera.far = S.far; camera.updateProjectionMatrix(); orbit.update(); }
      else { setMode(S.mode, S.mode === 'walk' || S.mode === 'fly' ? new THREE.Vector3(S.player.x, gy, S.player.z) : undefined); if (S.mode === 'walk' || S.mode === 'fly') { camera.position.copy(S.pos); camera.quaternion.copy(S.quat); } }
      kick();
    }, S.fov);
  }
  const toggle = () => { if (on) return exit(true); const b = document.body.classList.contains('bigmap'); if (b && LMAP.on) toggleBig(false); else LAYOUT.openMap('lidar'); };
  btn.onclick = e => { e.currentTarget.blur(); toggle(); };
  addEventListener('keydown', e => { if (e.key !== 'Tab' || e.target.closest?.('input,textarea,select') || e.altKey || e.ctrlKey) return; e.preventDefault(); toggle(); });
  document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { if (on) restore(); }, true));   // picking a game mode leaves the map
  // The loaded area is the white box: drag it (or double-click the map) to put a cyan box over another part of the
  // LiDAR, pick its size, Load here. You stay in the map over the new area.
  let ghost = null, gC = null, gR = 0;
  function boxY() { return (T.zmax - T.z0) * vex + 1.5; }
  function groundAt(cx, cy) {                               // screen → map E/N on the box's plane (straight-down view: no parallax to speak of)
    const r = renderer.domElement.getBoundingClientRect(), v = new THREE.Vector2((cx - r.left) / r.width * 2 - 1, -(cy - r.top) / r.height * 2 + 1), ray = new THREE.Raycaster();
    ray.setFromCamera(v, camera); const y = boxY(), t = (y - ray.ray.origin.y) / ray.ray.direction.y; if (!(t > 0)) return null;
    const p = ray.ray.at(t, new THREE.Vector3()); return [p.x + T.cx, T.cy - p.z];
  }
  function showGhost(E, N, R) {
    gC = [E, N]; gR = R; const y = boxY(), P = [[E - R, N - R], [E + R, N - R], [E + R, N + R], [E - R, N + R], [E - R, N - R]].map(([e, n]) => new THREE.Vector3(e - T.cx, y + .5, T.cy - n));
    if (!ghost) { ghost = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false })); ghost.renderOrder = 30; scene.add(ghost); }
    ghost.geometry.setFromPoints(P); ghost.visible = true;
    $('m2dR').innerHTML = [...$('radius').options].map(o => `<option value="${o.value}"${+o.value === R ? ' selected' : ''}>${o.textContent}</option>`).join('');
    pin2.classList.remove('hidden'); kick();
  }
  function hideGhost() { if (ghost) ghost.visible = false; gC = null; chip.classList.add('hidden'); pin2.classList.add('hidden'); kick(); }
  const inBox = (E, N, c, R) => Math.abs(E - c[0]) <= R && Math.abs(N - c[1]) <= R;
  let downAt = null;
  renderer.domElement.addEventListener('pointerdown', e => { downAt = on && e.button === 0 ? [e.clientX, e.clientY, performance.now()] : null; });
  renderer.domElement.addEventListener('pointerup', e => {
    if (!on || tw || !downAt) return; const [x, y, t0] = downAt; downAt = null;
    if (Math.hypot(e.clientX - x, e.clientY - y) > 5 || performance.now() - t0 > 600) return;      // a pan, not a click
    const p = groundAt(e.clientX, e.clientY); if (!p) return;
    showGhost(p[0], p[1], +$('radius').value);
  });
  renderer.domElement.addEventListener('dblclick', e => { if (!on || tw) return; const p = groundAt(e.clientX, e.clientY); if (p) { showGhost(p[0], p[1], +$('radius').value); loadGhost(); } });
  $('m2dR').onchange = e => { $('radius').value = e.target.value; $('radius').onchange(); };    // one size for everything
  $('m2dX').onclick = e => { e.currentTarget.blur(); exit(); };
  function syncR() { if (gC) showGhost(gC[0], gC[1], +$('radius').value); }
  function center() { const E = orbit.target.x + T.cx, N = T.cy - orbit.target.z, mpp = 2 * camera.position.distanceTo(orbit.target) * tanH() / renderer.domElement.clientHeight, lat = ll(E, N)[0];
    return [E, N, Math.max(3, Math.min(19, Math.round(Math.log2(156543 * Math.cos(lat * Math.PI / 180) / mpp))))]; }
  $('m2dNo').onclick = e => { e.currentTarget.blur(); hideGhost(); };
  pin2.onclick = () => loadGhost();
  async function loadAt(E, N) { showGhost(E, N, +$('radius').value); return loadGhost(); }
  async function loadGhost() {
    if (!INDEX) return toast('Open the LiDAR folder first', 1600); if (!gC) return;
    const [E, N] = gC, R = +$('radius').value;
    if (!tilesIn(E - R, N - R, E + R, N + R).length) return toast('No LiDAR under the box', 1800);
    const tz = camera.position.distanceTo(orbit.target); $('radius').value = R; hideGhost(); wantBack = true; const S = saved; restore();
    const ok = await loadArea(E, N, R); wantBack = false;
    if (ok !== false && T) { saved = S; if (mode !== 'orbit') setMode('orbit'); enter2(E, N, tz); }
  }
  function enter2(E, N, dist) {                              // after a load: straight back into the map over the same spot
    const x = E - T.cx, z = T.cy - N, g = heightAt(E, N), y = isFinite(g) ? (g - T.z0) * vex : 0;
    saved.player = new THREE.Vector3(x, y, z); saved.mode = 'orbit'; saved.pos = new THREE.Vector3(x - 60, y + 80, z + 60); saved.quat = camera.quaternion.clone(); saved.target = new THREE.Vector3(x, y, z);
    on = true; document.body.classList.add('map2d'); btn.classList.add('on'); ui.classList.remove('hidden');
    mapControls();
    camera.fov = VIEW_FOV; camera.near = Math.max(1, dist * 0.02); camera.far = dist * 40; camera.updateProjectionMatrix();
    orbit.target.set(x, y, z); camera.position.set(x, y + dist, z + dist * 0.001); orbit.enabled = true; orbit.update();
    $('help').innerHTML = '<b>Drag</b> pan · <b>Wheel</b> zoom · <b>Click</b> drop a pin · click the pin to load · <b>Tab</b> 3D'; flat(true); drawFoot(); lbl(true); OV.build(); kick();
  }

  // The whole LiDAR set as a low-res hillshade under the loaded square, so the 2D map shows everything you have, not
  // just what's loaded. Built once per folder from each tile's coarsest overview (nearest tiles first, in the
  // background), a 32×32 height mesh per tile so it lines up in perspective; the loaded mesh always draws on top.
  const OV = { g: null, idx: null, done: new Set(), run: false, anchor: null };
  OV.build = async () => {
    if (!INDEX || !T) return;
    if (OV.idx !== INDEX) { if (OV.g) { OV.g.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { o.material.map && o.material.map.dispose(); o.material.dispose(); } }); scene.remove(OV.g); } OV.g = null; OV.idx = INDEX; OV.done = new Set(); }
    if (!OV.g) { OV.g = new THREE.Group(); OV.g.renderOrder = -2; OV.anchor = [T.cx, T.cy, T.z0]; scene.add(OV.g); }
    OV.place(); OV.g.visible = true;
    if (OV.run) return; OV.run = true; const myI = INDEX;
    try {
      const cx = (T.x0 + T.x1) / 2, cy = (T.y0 + T.y1) / 2, R = PHONE ? 4000 : 8000, CAP = PHONE ? 40 : 160;   // each tile costs a decode of its smallest overview
      const list = tilesIn(cx - R, cy - R, cx + R, cy + R).filter(t => !OV.done.has(t)).sort((a, b) => Math.hypot((a.x0 + a.x1) / 2 - cx, (a.y0 + a.y1) / 2 - cy) - Math.hypot((b.x0 + b.x1) / 2 - cx, (b.y0 + b.y1) / 2 - cy)).slice(0, Math.max(0, CAP - OV.done.size));
      for (let i = 0; i < list.length; i++) {
        if (INDEX !== myI || !OV.g || !on) break;                  // only while the map is open: no background decoding in the game
        if (on) $('m2dOv').textContent = `Overview ${i + 1}/${list.length}`;
        OV.done.add(list[i]); try { await OV.tile(list[i]); } catch (e) { console.warn('overview', list[i].name, e); }
        if (i % 2 === 1) await tick();
      }
    } finally { OV.run = false; $('m2dOv').textContent = ''; }
  };
  OV.place = () => { if (!OV.g || !T) return; const [ax, ay, az] = OV.anchor; OV.g.position.set(ax - T.cx, (az - T.z0) * vex, T.cy - ay); OV.g.scale.set(1, vex, 1); };
  // a tile's smallest overview as a little hillshade picture (+ its heights); per-epoch LRU maps so switching epochs stays instant
  const OVR_EPOCHS = new Map(), OVR_MAX = PHONE ? 120 : 600, OVR_EPOCH_MAX = PHONE ? 1 : 3;
  function freeOvRec(r) {
    if (!r) return;
    if (r.cv) { r.cv.width = 0; r.cv.height = 0; }
    if (r.slopeCv) { r.slopeCv.width = 0; r.slopeCv.height = 0; r.slopeCv = null; }
  }
  function freeOvMap(m) {
    for (const p of m.values()) p.then(freeOvRec).catch(() => {});
    m.clear();
  }
  function getOVR() {
    const key = INDEX ? `${INDEX.label}|${INDEX.tiles.length}|${INDEX.bounds.x0}|${INDEX.bounds.y0}` : '';
    let m = OVR_EPOCHS.get(key);
    if (m) { OVR_EPOCHS.delete(key); OVR_EPOCHS.set(key, m); return m; }
    m = new Map();
    OVR_EPOCHS.set(key, m);
    while (OVR_EPOCHS.size > OVR_EPOCH_MAX) {
      const oldK = OVR_EPOCHS.keys().next().value, oldM = OVR_EPOCHS.get(oldK);
      OVR_EPOCHS.delete(oldK);
      freeOvMap(oldM);
    }
    return m;
  }
  const OV_IDB_MAX = 2500;     // about 25 KB each
  let ovIdbKeysP = null, ovIdbFlushT = 0;
  async function ovIdbPut(k, val) {
    try {
      if (!ovIdbKeysP) ovIdbKeysP = kv.get('ovv1:keys').then(a => {
        // 'ovv1:' heights could be misread from uncompressed files: drop them
        const all = Array.isArray(a) ? a : [];
        for (const old of all) if (old.startsWith('ovv1:')) kv.del(old);
        return all.filter(x => !x.startsWith('ovv1:'));
      });
      const keys = await ovIdbKeysP;
      const i = keys.indexOf(k); if (i >= 0) keys.splice(i, 1);
      keys.push(k);
      while (keys.length > OV_IDB_MAX) { const old = keys.shift(); kv.del(old); }
      await kv.set(k, val);
      clearTimeout(ovIdbFlushT);
      ovIdbFlushT = setTimeout(() => { kv.set('ovv1:keys', keys); }, 400);
    } catch (e) {}
  }
  // Pack overview elevations to compact Int16 (0.02 m vertical precision, ~2x smaller IndexedDB footprint); fall back to Float32 if relief > 600 m
  function packOvData(d, ok) {
    let zmin = Infinity, zmax = -Infinity;
    for (let i = 0; i < d.length; i++) { const v = d[i]; if (ok(v)) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; } }
    if (!isFinite(zmin) || zmax - zmin > 600) return { d };
    const z0 = (zmin + zmax) * 0.5, q = new Int16Array(d.length);
    for (let i = 0; i < d.length; i++) {
      const v = d[i];
      q[i] = ok(v) ? Math.max(-32767, Math.min(32767, Math.round((v - z0) * 50))) : -32768;
    }
    return { q, z0 };
  }
  function unpackOvData(cached) {
    if (cached.q && cached.q.length) {
      const q = cached.q, z0 = cached.z0 || 0, d = new Float32Array(q.length);
      for (let i = 0; i < q.length; i++) d[i] = q[i] === -32768 ? NaN : z0 + q[i] * 0.02;
      return d;
    }
    return cached.d || null;
  }
  // Background Web Worker for overview hillshade and slope shading (supports live 2D Sun azimuth, altitude & multi-direction hillshade)
  const sunKey = () => `${SUN.az}|${SUN.alt}|${SUN.multi ? 1 : 0}`;
  const sunVecs = () => {
    const alt = SUN.alt * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
    const dirs = SUN.multi ? [225, 270, 315, 360] : [SUN.az];
    return dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });
  };
  let ovWPool = null, ovWLoad = [], ovWSeq = 0;
  const ovWPending = new Map();
  const OV_W_MAX = PHONE ? 1 : Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) >> 1));
  function getOvWorker() {
    if (ovWPool === false) return null;
    if (!ovWPool) {
      try {
        const src = `
        const SL_COL = ${JSON.stringify(SLOPE_CLASSES.map(c => c[2]))};
        const T10 = Math.tan(10*Math.PI/180)**2, T20 = Math.tan(20*Math.PI/180)**2, T30 = Math.tan(30*Math.PI/180)**2;
        self.onmessage = e => {
          const { id, mode, d, sw, sh, cx, cy, nd, sun } = e.data;
          const px = new Uint8ClampedArray(sw * sh * 4);
          const alt = ((sun && sun.alt) || 45) * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
          const multi = !!(sun && sun.multi);
          const dirs = multi ? [225, 270, 315, 360] : [sun && sun.az != null ? sun.az : 315];
          const Ls = dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });
          const nL = Ls.length;
          const ok = v => v !== nd && v > -1000 && v === v;
          for (let r = 0; r < sh; r++) {
            const rU = r > 0 ? r - 1 : 0, rD = r < sh - 1 ? r + 1 : sh - 1;
            const iy = (r > 0 && r < sh - 1) ? 0.5 / cy : 1 / cy;
            for (let c = 0; c < sw; c++) {
              const i = r * sw + c, v = d[i]; if (!ok(v)) continue;
              const cL = c > 0 ? c - 1 : 0, cR = c < sw - 1 ? c + 1 : sw - 1;
              const xL = d[r * sw + cL], xR = d[r * sw + cR], yU = d[rU * sw + c], yD = d[rD * sw + c];
              const ix = (c > 0 && c < sw - 1) ? 0.5 / cx : 1 / cx;
              const dx = ((ok(xR) ? xR : v) - (ok(xL) ? xL : v)) * ix;
              const dy = ((ok(yU) ? yU : v) - (ok(yD) ? yD : v)) * iy;
              const g2 = dx * dx + dy * dy, inv = 1 / Math.sqrt(g2 + 1), nx = -dx * inv, ny = -dy * inv, nz = inv;
              let hs = 0;
              for (let j = 0; j < nL; j++) { const L = Ls[j], dot = nx * L[0] + ny * L[1] + nz * L[2]; if (dot > 0) hs += dot; }
              hs /= nL;
              if (multi) hs = Math.max(0, Math.min(1, (hs - 0.35) * 1.6 + 0.35));
              const o = i * 4;
              if (mode === 'slope') {
                const cls = g2 < T10 ? 0 : g2 < T20 ? 1 : g2 < T30 ? 2 : g2 < 1 ? 3 : 4;
                const col = SL_COL[cls], k = 0.7 + 0.45 * hs;
                px[o] = Math.min(255, col[0] * k); px[o + 1] = Math.min(255, col[1] * k); px[o + 2] = Math.min(255, col[2] * k); px[o + 3] = 255;
              } else {
                const k = 70 + 165 * hs;
                px[o] = k; px[o + 1] = k; px[o + 2] = k * 0.98; px[o + 3] = 255;
              }
            }
          }
          self.postMessage({ id, buf: px.buffer }, [px.buffer]);
        };`;
        const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
        ovWLoad = new Array(OV_W_MAX).fill(0);
        ovWPool = Array.from({ length: OV_W_MAX }, (_, idx) => {
          const w = new Worker(url);
          w.onmessage = ev => {
            const { id, buf } = ev.data, rec = ovWPending.get(id);
            if (rec) { ovWPending.delete(id); ovWLoad[rec.idx]--; rec.res(buf); }
          };
          w.onerror = () => {
            for (const x of ovWPool || []) try { x.terminate(); } catch (e) {}
            ovWPool = false;
            for (const rec of ovWPending.values()) rec.res(null);
            ovWPending.clear();
          };
          return w;
        });
        URL.revokeObjectURL(url);
      } catch (e) { ovWPool = false; }
    }
    if (!ovWPool) return null;
    let best = 0;
    for (let i = 1; i < ovWPool.length; i++) if (ovWLoad[i] < ovWLoad[best]) best = i;
    return { w: ovWPool[best], idx: best };
  }
  addEventListener('pagehide', e => { if (e.persisted) return; if (Array.isArray(ovWPool)) for (const w of ovWPool) try { w.terminate(); } catch (err) {} ovWPool = null; });
  function shadeInWorker(payload, transfer = false) {
    const slot = getOvWorker();
    if (!slot) return Promise.resolve(null);
    return new Promise(res => {
      const id = ++ovWSeq;
      ovWPending.set(id, { res, idx: slot.idx });
      ovWLoad[slot.idx]++;
      const msg = { id, sun: { az: SUN.az, alt: SUN.alt, multi: SUN.multi }, ...payload };
      if (transfer && payload.d && payload.d.buffer) slot.w.postMessage(msg, [payload.d.buffer]);
      else slot.w.postMessage(msg);
    });
  }
  function buildOvHill(d, sw, sh, cx, cy, ok, reuseCv) {
    const cv = reuseCv && reuseCv.width === sw && reuseCv.height === sh ? reuseCv : document.createElement('canvas');
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
    const ctx = cv.getContext('2d'), im = ctx.createImageData(sw, sh), Ls = sunVecs(), nL = Ls.length;
    for (let r = 0; r < sh; r++) for (let c = 0; c < sw; c++) {
      const i = r * sw + c, v = d[i]; if (!ok(v)) continue;
      const g = (cc, rr) => { cc = Math.min(sw - 1, Math.max(0, cc)); rr = Math.min(sh - 1, Math.max(0, rr)); const x = d[rr * sw + cc]; return ok(x) ? x : v; };
      const dx = (g(c + 1, r) - g(c - 1, r)) / (2 * cx), dy = (g(c, r - 1) - g(c, r + 1)) / (2 * cy), inv = 1 / Math.hypot(dx, dy, 1);
      const nx = -dx * inv, ny = -dy * inv, nz = inv;
      let sh2 = 0; for (let j = 0; j < nL; j++) { const L = Ls[j], dot = nx * L[0] + ny * L[1] + nz * L[2]; if (dot > 0) sh2 += dot; }
      sh2 /= nL; if (SUN.multi) sh2 = Math.max(0, Math.min(1, (sh2 - 0.35) * 1.6 + 0.35));
      const k = 70 + 165 * sh2;
      im.data.set([k, k, k * 0.98, 255], i * 4);
    }
    ctx.putImageData(im, 0, 0);
    return cv;
  }
  async function buildOvHillAsync(d, sw, sh, cx, cy, nd, ok, reuseCv) {
    const buf = await shadeInWorker({ mode: 'hill', d, sw, sh, cx, cy, nd });
    if (!buf) return buildOvHill(d, sw, sh, cx, cy, ok, reuseCv);
    const cv = reuseCv && reuseCv.width === sw && reuseCv.height === sh ? reuseCv : document.createElement('canvas');
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf), sw, sh), 0, 0);
    return cv;
  }
  async function ovReshadeHill(rec) {
    const sk = sunKey();
    if (!rec || rec.sunKey === sk) return rec ? rec.cv : null;
    rec.cv = await buildOvHillAsync(rec.d, rec.sw, rec.sh, rec.cx, rec.cy, rec.nd, rec.ok, rec.cv);
    rec.sunKey = sk;
    return rec.cv;
  }
  async function ovPreShadeSlope(rec) {
    const sk = sunKey();
    if (!rec || (rec.slopeCv && rec.slopeCv.width > 0 && rec.slopeSunKey === sk)) return rec ? rec.slopeCv : null;
    const buf = await shadeInWorker({ mode: 'slope', d: rec.d, sw: rec.sw, sh: rec.sh, cx: rec.cx, cy: rec.cy, nd: rec.nd });
    if (!buf) return ovSlope(rec);
    const cv = rec.slopeCv && rec.slopeCv.width === rec.sw && rec.slopeCv.height === rec.sh ? rec.slopeCv : document.createElement('canvas');
    if (cv.width !== rec.sw || cv.height !== rec.sh) { cv.width = rec.sw; cv.height = rec.sh; }
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf), rec.sw, rec.sh), 0, 0);
    rec.slopeCv = cv; rec.slopeSunKey = sk;
    return cv;
  }
  // Direct file.slice() sampler for uncompressed single-band GeoTIFFs (Compression === 1): reads ~1% of file with zero decompression (<3 ms/tile)
  async function readUncompressedOv(file, img, fd, iw, ih, sw, sh, isTiled) {
    const comp = fd.Compression == null ? 1 : fd.Compression;
    if (comp !== 1) return null;
    const spp = fd.SamplesPerPixel || 1;
    if (spp !== 1) return null;
    // These tags can be a number, an array or a typed array
    const bps = (fd.BitsPerSample?.[0] ?? fd.BitsPerSample) || 32;
    const sf = (fd.SampleFormat?.[0] ?? fd.SampleFormat) || 1;
    const bpp = bps >> 3;
    if (![2, 4, 8].includes(bpp)) return null;
    const le = img.littleEndian !== false;
    const at = isTiled ? fd.TileOffsets : fd.StripOffsets;
    if (at && LIDAR_FILES.ok) {
      try {
        return await LIDAR_FILES.ask({ file, p: { iw, ih, sw, sh, bpp, sf, le, offsets: Float64Array.from(at, Number), rps: fd.RowsPerStrip || ih, tw: isTiled ? fd.TileWidth : 0, th: isTiled ? fd.TileLength : 0 } });
      } catch (e) { console.warn('overview worker', e); }
    }
    const readVal = (dv, off) => {
      if (sf === 3) return bpp === 4 ? dv.getFloat32(off, le) : bpp === 8 ? dv.getFloat64(off, le) : NaN;
      if (sf === 2) return bpp === 2 ? dv.getInt16(off, le) : bpp === 4 ? dv.getInt32(off, le) : NaN;
      return bpp === 2 ? dv.getUint16(off, le) : bpp === 4 ? dv.getUint32(off, le) : NaN;
    };
    const out = new Float32Array(sw * sh);
    if (!isTiled && fd.StripOffsets) {
      const rps = fd.RowsPerStrip || ih, offsets = fd.StripOffsets;
      const rows = Array.from({ length: sh }, (_, r) => r);
      await runPool(rows, 8, async r => {
        const sr = Math.min(ih - 1, Math.floor((r + 0.5) * ih / sh));
        const si = Math.floor(sr / rps), rowIn = sr - si * rps;
        const base = Number(offsets[si]) + rowIn * iw * bpp;
        const dv = new DataView(await file.slice(base, base + iw * bpp).arrayBuffer());
        for (let c = 0; c < sw; c++) {
          const sc = Math.min(iw - 1, Math.floor((c + 0.5) * iw / sw));
          out[r * sw + c] = readVal(dv, sc * bpp);
        }
      });
      return out;
    }
    if (isTiled && fd.TileOffsets && fd.TileWidth && fd.TileLength) {
      const tw = fd.TileWidth, th = fd.TileLength, offsets = fd.TileOffsets, tx = Math.ceil(iw / tw);
      const rows = Array.from({ length: sh }, (_, r) => r);
      await runPool(rows, 6, async r => {
        const sr = Math.min(ih - 1, Math.floor((r + 0.5) * ih / sh));
        const tj = Math.floor(sr / th), rowIn = sr - tj * th;
        const byTile = new Map();
        for (let c = 0; c < sw; c++) {
          const sc = Math.min(iw - 1, Math.floor((c + 0.5) * iw / sw));
          const ti = Math.floor(sc / tw);
          (byTile.get(ti) || byTile.set(ti, []).get(ti)).push([c, sc - ti * tw]);
        }
        for (const [ti, cols] of byTile) {
          const base = Number(offsets[tj * tx + ti]) + rowIn * tw * bpp;
          const dv = new DataView(await file.slice(base, base + tw * bpp).arrayBuffer());
          for (const [c, colIn] of cols) out[r * sw + c] = readVal(dv, colIn * bpp);
        }
      });
      return out;
    }
    return null;
  }
  // Decode compact overview heights (shared by primary ovRaster & comparison ovHeightsCmp, with IndexedDB + non-COG fast paths)
  // Stored overviews only save decoding time. Browser storage can stall, so after 1.5 s without
  // an answer read the LiDAR files instead, and stop asking storage until the page is reloaded.
  let ovStoreStalled = false;
  function storedOverview(key) {
    if (ovStoreStalled) return null;
    let timer;
    const late = new Promise(res => { timer = setTimeout(() => { ovStoreStalled = true; res(null); }, 1500); });
    return Promise.race([kv.get(key), late]).finally(() => clearTimeout(timer));
  }
  async function decodeOvHeights(t, keyPref) {
    const w = t.x1 - t.x0, h = t.y1 - t.y0;
    const file = await t.getFile();
    const idbKey = keyPref + JSON.stringify([t.path || t.name, file.size, file.lastModified, t.x0, t.y0, w, h]);
    const cached = file.lastModified ? await storedOverview(idbKey) : null;
    if (cached && (cached.q || cached.d) && cached.sw && cached.sh) {
      const d = unpackOvData(cached);
      if (d) {
        const nd = cached.nd, ok = v => v !== nd && v > -1000 && v === v;
        return { d, sw: cached.sw, sh: cached.sh, cx: cached.cx, cy: cached.cy, nd, ok };
      }
    }
    if (typeof DEM_ASCII !== 'undefined' && DEM_ASCII.isAsciiDem(t.name || file.name)) {
      const rec = await DEM_ASCII.readRaster(file, t.name || file.name);
      const S = 112;
      const sw = Math.max(8, Math.min(rec.w, Math.round(S * Math.min(1, w / h))));
      const sh = Math.max(8, Math.min(rec.h, Math.round(S * Math.min(1, h / w))));
      const d = new Float32Array(sw * sh);
      for (let r = 0; r < sh; r++) {
        const sr = Math.min(rec.h - 1, Math.floor((r + 0.5) * rec.h / sh));
        for (let c = 0; c < sw; c++) {
          const sc = Math.min(rec.w - 1, Math.floor((c + 0.5) * rec.w / sw));
          d[r * sw + c] = rec.data[sr * rec.w + sc];
        }
      }
      const ok = v => v > -1000 && v === v, cx = w / sw, cy = h / sh;
      ovIdbPut(idbKey, { ...packOvData(d, ok), sw, sh, cx, cy, nd: null });
      return { d, sw, sh, cx, cy, nd: null, ok };
    }
    const tiff = await GeoTIFF.fromBlob(file), n = await tiff.getImageCount(), img = await tiff.getImage(n - 1);
    let nd = img.getGDALNoData();
    if (nd == null && n > 1) { try { nd = (await tiff.getImage(0)).getGDALNoData(); } catch (e) {} }
    const iw = img.getWidth(), ih = img.getHeight(), fd = img.fileDirectory || {};
    const rps = fd.RowsPerStrip || ih, isTiled = !!(img.isTiled || fd.TileWidth);
    const bigRaw = n === 1 && file.size > 12 * 2 ** 20 && iw * ih > 250000;
    const sparseRows = bigRaw && !isTiled && rps <= ih / 16;
    const tw = fd.TileWidth || 256, th = fd.TileLength || 256;
    const ntx = isTiled ? Math.ceil(iw / tw) : 0, nty = isTiled ? Math.ceil(ih / th) : 0;
    const sparseTiled = bigRaw && isTiled && ntx * nty >= 36;
    let S = sparseRows ? 48 : 112;
    let sw = Math.max(8, Math.round(S * Math.min(1, w / h))), sh = Math.max(8, Math.round(S * Math.min(1, h / w)));
    let d = null;
    // Fast path 1: large uncompressed GeoTIFF direct slice (zero decompression, ~1% of file bytes)
    if (bigRaw && (fd.Compression == null || fd.Compression === 1)) {
      try { d = await readUncompressedOv(file, img, fd, iw, ih, sw, sh, isTiled); } catch (e) { d = null; }
    }
    // Fast path 2: large compressed strip GeoTIFF without pyramids -> read sh single-row strips (~3% of file bytes)
    if (!d && sparseRows) {
      try {
        const out = new Float32Array(sw * sh);
        const rows = Array.from({ length: sh }, (_, r) => r);
        await runPool(rows, 2, async r => {
          const srcRow = Math.min(ih - 1, Math.floor((r + 0.5) * ih / sh));
          const [row] = await readRastersFast(file, n - 1, img, { window: [0, srcRow, iw, srcRow + 1], width: sw, height: 1, resampleMethod: 'nearest', interleave: false });
          if (!row || row.length !== sw) throw new Error('row width mismatch');
          out.set(row, r * sw);
        });
        d = out;
      } catch (e) { d = null; }
    }
    // Fast path 3: large compressed tiled GeoTIFF without pyramids -> decode sparse subset of internal tiles
    if (!d && sparseTiled) {
      try {
        const stride = Math.max(2, Math.round(Math.sqrt((ntx * nty) / 36)));
        const xs = [], ys = [];
        for (let ti = 0; ti < ntx; ti += stride) xs.push(ti);
        if (xs[xs.length - 1] !== ntx - 1) xs.push(ntx - 1);
        for (let tj = 0; tj < nty; tj += stride) ys.push(tj);
        if (ys[ys.length - 1] !== nty - 1) ys.push(nty - 1);
        const gw = xs.length * 2, gh = ys.length * 2;
        const out = new Float32Array(gw * gh);
        const jobs = [];
        for (let j = 0; j < ys.length; j++) for (let i = 0; i < xs.length; i++) jobs.push([i, j, xs[i], ys[j]]);
        await runPool(jobs, 2, async ([i, j, ti, tj]) => {
          const wx0 = ti * tw, wy0 = tj * th, wx1 = Math.min(iw, wx0 + tw), wy1 = Math.min(ih, wy0 + th);
          const [blk] = await readRastersFast(file, n - 1, img, { window: [wx0, wy0, wx1, wy1], width: 2, height: 2, resampleMethod: 'nearest', interleave: false });
          if (!blk || blk.length < 4) throw new Error('tile blk mismatch');
          out[(j * 2) * gw + i * 2] = blk[0]; out[(j * 2) * gw + i * 2 + 1] = blk[1];
          out[(j * 2 + 1) * gw + i * 2] = blk[2]; out[(j * 2 + 1) * gw + i * 2 + 1] = blk[3];
        });
        sw = gw; sh = gh; d = out;
      } catch (e) { d = null; }
    }
    if (!d) {
      const [raw] = await readRastersFast(file, n - 1, img, { width: sw, height: sh, resampleMethod: 'nearest', interleave: false });
      d = raw instanceof Float32Array ? raw : Float32Array.from(raw);
    }
    const ok = v => v !== nd && v > -1000 && v === v, cx = w / sw, cy = h / sh;
    ovIdbPut(idbKey, { ...packOvData(d, ok), sw, sh, cx, cy, nd });
    return { d, sw, sh, cx, cy, nd, ok };
  }
  async function ovRaster(t) {
    const OVR = getOVR(), tk = t.path || t.name || t;
    if (OVR.has(tk)) { const hit = OVR.get(tk); OVR.delete(tk); OVR.set(tk, hit); return hit; }
    const p = (async () => {
      const h = await decodeOvHeights(t, 'ovv2:');
      const sk = sunKey();
      const cv = await buildOvHillAsync(h.d, h.sw, h.sh, h.cx, h.cy, h.nd, h.ok);
      return { cv, slopeCv: null, sunKey: sk, slopeSunKey: '', d: h.d, sw: h.sw, sh: h.sh, cx: h.cx, cy: h.cy, nd: h.nd, ok: h.ok };
    })();
    OVR.set(tk, p); p.catch(() => OVR.delete(tk));
    while (OVR.size > OVR_MAX) {
      const oldK = OVR.keys().next().value, oldP = OVR.get(oldK);
      OVR.delete(oldK);
      oldP.then(freeOvRec).catch(() => {});
    }
    return p;
  }
  const _ovT10 = Math.tan(10 * Math.PI / 180) ** 2, _ovT20 = Math.tan(20 * Math.PI / 180) ** 2, _ovT30 = Math.tan(30 * Math.PI / 180) ** 2;
  function ovSlope(rec) {
    if (!rec) return null;
    const sk = sunKey();
    if (rec.slopeCv && rec.slopeCv.width > 0 && rec.slopeSunKey === sk) return rec.slopeCv;
    const { d, sw, sh, cx, cy, ok } = rec;
    const cv = rec.slopeCv && rec.slopeCv.width === sw && rec.slopeCv.height === sh ? rec.slopeCv : document.createElement('canvas');
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
    const ctx = cv.getContext('2d'), im = ctx.createImageData(sw, sh), px = im.data, Ls = sunVecs(), nL = Ls.length;
    for (let r = 0; r < sh; r++) for (let c = 0; c < sw; c++) {
      const i = r * sw + c, v = d[i]; if (!ok(v)) continue;
      const g = (cc, rr) => { cc = Math.min(sw - 1, Math.max(0, cc)); rr = Math.min(sh - 1, Math.max(0, rr)); const x = d[rr * sw + cc]; return ok(x) ? x : v; };
      const dx = (g(c + 1, r) - g(c - 1, r)) / (2 * cx), dy = (g(c, r - 1) - g(c, r + 1)) / (2 * cy);
      const g2 = dx * dx + dy * dy, inv = 1 / Math.sqrt(g2 + 1), nx = -dx * inv, ny = -dy * inv, nz = inv;
      let sh2 = 0; for (let j = 0; j < nL; j++) { const L = Ls[j], dot = nx * L[0] + ny * L[1] + nz * L[2]; if (dot > 0) sh2 += dot; }
      sh2 /= nL; if (SUN.multi) sh2 = Math.max(0, Math.min(1, (sh2 - 0.35) * 1.6 + 0.35));
      const cls = g2 < _ovT10 ? 0 : g2 < _ovT20 ? 1 : g2 < _ovT30 ? 2 : g2 < 1 ? 3 : 4;
      const col = SLOPE_CLASSES[cls][2], k = 0.7 + 0.45 * sh2, o = i * 4;
      px[o] = Math.min(255, col[0] * k); px[o + 1] = Math.min(255, col[1] * k); px[o + 2] = Math.min(255, col[2] * k); px[o + 3] = 255;
    }
    ctx.putImageData(im, 0, 0);
    rec.slopeCv = cv; rec.slopeSunKey = sk;
    return cv;
  }
  OV.tile = async t => {
    const { cv, d, sw, sh, ok } = await ovRaster(t), w = t.x1 - t.x0, h = t.y1 - t.y0;
    const G = 32, geo = new THREE.PlaneGeometry(w, h, G, G); geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position, [ax, ay, az] = OV.anchor; let zs = 0, zn = 0;
    for (const v of d) if (ok(v)) { zs += v; zn++; } const zm = zn ? zs / zn : az;
    for (let k = 0; k < pos.count; k++) {
      const u = (pos.getX(k) + w / 2) / w, q = (pos.getZ(k) + h / 2) / h, v = d[Math.min(sh - 1, Math.floor(q * sh)) * sw + Math.min(sw - 1, Math.floor(u * sw))];
      pos.setY(k, (ok(v) ? v : zm) - az - 0.5);
    }
    geo.translate((t.x0 + t.x1) / 2 - ax, 0, ay - (t.y0 + t.y1) / 2); geo.computeBoundingSphere();
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = THREE.LinearFilter;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: false, alphaTest: 0.5, depthWrite: false, depthTest: false, fog: false });   // drawn first, under everything: the loaded terrain always covers it
    const m = new THREE.Mesh(geo, mat); m.renderOrder = -2; m.raycast = () => {}; OV.g.add(m); kick();
  };
  // LiDAR tiles around the loaded square, outlined (the loaded square brighter)
  const _m2v = new THREE.Vector3();
  function drawFoot() {
    if (!T || !INDEX) return; if (footFor === T && foot) { foot.visible = true; return; }
    if (foot) {
      foot.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
      scene.remove(foot);
    }
    const y = (T.zmin - T.z0) * vex, pts = [], R = 12000, cx = (T.x0 + T.x1) / 2, cy = (T.y0 + T.y1) / 2;
    const P = (E, N) => pts.push(new THREE.Vector3(E - T.cx, y, T.cy - N));
    for (const t of tilesIn(cx - R, cy - R, cx + R, cy + R)) { P(t.x0, t.y0); P(t.x1, t.y0); P(t.x1, t.y0); P(t.x1, t.y1); P(t.x1, t.y1); P(t.x0, t.y1); P(t.x0, t.y1); P(t.x0, t.y0); }
    foot = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x5f6f78, transparent: true, opacity: .8 })); foot.renderOrder = -1;
    const sq = [[T.x0, T.y0], [T.x1, T.y0], [T.x1, T.y1], [T.x0, T.y1], [T.x0, T.y0]].map(([E, N]) => new THREE.Vector3(E - T.cx, (T.zmax - T.z0) * vex + 1, T.cy - N));
    { const L = new THREE.Line(new THREE.BufferGeometry().setFromPoints(sq), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false })); L.renderOrder = 29; foot.add(L); }
    scene.add(foot); footFor = T;
  }
  const nice = m => { const p = 10 ** Math.floor(Math.log10(m)), f = m / p; return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * p; };
  function frame(dt) {
    if (tw) {
      tw.t = (performance.now() - tw.s) / 1000; const u = Math.min(1, tw.t / tw.dur), k = u < .5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;   // ease in-out cubic, no jump on a slow frame
      camera.position.lerpVectors(tw.p0, tw.p1, k); camera.quaternion.slerpQuaternions(tw.q0, tw.q1, Math.min(1, k * 1.15));
      // field of view eased in log space so the zoom feels even; ends exactly on the map's narrow view (no pop at the end)
      camera.fov = Math.exp(Math.log(tw.f0) + (Math.log(tw.f1) - Math.log(tw.f0)) * k); camera.updateProjectionMatrix();
      if (u >= 1) { const d = tw.done; tw = null; d && d(); } kick(); return;
    }
    if (!on) return;
    if (MP.active) { toast('Back to 3D: multiplayer room', 1600); return exit(true); }
    if (T !== footFor) { drawFoot(); OV.build(); }
    if (gC) {
      const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight;
      _m2v.set(gC[0] - T.cx, boxY(), T.cy - gC[1]).project(camera);
      pin2.style.left = ((_m2v.x + 1) * 0.5 * w) + 'px'; pin2.style.top = ((1 - _m2v.y) * 0.5 * h) + 'px';
    }
    OV.place();
    const dist = camera.position.distanceTo(orbit.target);
    if (Math.abs(dist - (frame.d || 0)) > dist * 1e-3) { frame.d = dist;
      const h = 2 * dist * tanH(), mpp = h / renderer.domElement.clientHeight, L = nice(mpp * 120);
      $('m2dBar').style.width = Math.round(L / mpp) + 'px'; $('m2dLen').textContent = L >= 1000 ? L / 1000 + ' km' : L + ' m';
      camera.near = Math.max(1, dist * 0.02); camera.far = dist * 40; camera.updateProjectionMatrix(); }
  }
  // flat light in the map: the colour layer already carries its hillshade
  const hk = atmosHook; set_atmosHook(() => { hk(); if (on && L0) { L0.s = sun.intensity; L0.h = hemi.intensity; sun.intensity = 0; hemi.intensity = 2.2; scene.background = MAPBG; } });   // time of day changing under the map
  return { frame, enter, exit, toggle, syncR, center, loadAt, ovRaster, ovSlope, ovPreShadeSlope, ovReshadeHill, shadeInWorker, sunKey, panTo: (E, N) => { orbit.target.set(E - T.cx, orbit.target.y, T.cy - N); camera.position.x = orbit.target.x; camera.position.z = orbit.target.z + .001; kick(); }, get on() { return on; }, get busy() { return !!tw || wantBack; } };
})();

export { MAP2D };
