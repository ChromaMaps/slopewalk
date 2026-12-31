import 'sw/sim';   // keeps the start-up order: this file runs right after sim.js
import * as THREE from 'three';
import { createLidar2D } from '../lidar2d.js?public=24';
import { createLidar2DHi } from '../lidar2d-hi.js?v=4';
import { createPublicLidar2D } from '../public-lidar2d.js?mobile=12';
import { createChg2D } from '../chg2d.js?v=7';
import { createSwipe } from '../swipe.js?v=9';
import { createSitesTool } from '../sites.js?table=18';
import { lineDistance, sitesAt } from '../site-pick.js';
import {
  CTRL, $, PHONE, defineEPSG, sameCrs, WORK_EPSG, busy, tick, toast, esc, kv, renderer, scene, camera, overlay, orbit, plc, vw, vh,
  kick, T, mesh, mode, vex
} from 'sw/core';
import { INDEX, EPOCHS, tilesIn } from 'sw/tiles';
import { readTileWindow, loading, loadArea, heightAt, gradAt, cellVal } from 'sw/load-terrain';
import { SUN, makeTexture, CHG_GAIN, CHG_LOSS, CHG_RGB, chgClass } from 'sw/terrain-mesh';
import { CHG, applyColour } from 'sw/change';
import {
  SITES, set_SITES, selected, set_selected, sitesChanged, parseKml, SETS, addSet, pruneSets, freeName, siteColor, projectSites, markCoverage, renderSites, goSite,
  geoBox, groundBox, buildOverlay,
  siteHidden
} from 'sw/sites-3d';
import { LAYERS } from 'sw/layers';
import { SYNC } from 'sw/sync';
import { ll, utm, map, LIDAR_BG, covLayer, siteLayer, siteShape, drawMini, miniFit, PIN, MAP_TOOL, toolTook, toggleBig, flyToLL } from 'sw/map';
import { pick } from 'sw/view';
import { truck } from 'sw/truck';
import { heli } from 'sw/heli';
import { STREAM } from 'sw/autoload';
import { MP } from 'sw/multiplayer';
import { WATER } from 'sw/water';
import { MYCREW } from 'sw/tow-crew';
import { PINS } from 'sw/pins';
import { PHOTOS } from 'sw/photos';
import { WALKS } from 'sw/tape-walks';
import { INSTR } from 'sw/instruments';
import { MAP2D } from 'sw/map2d';

// ---------- Settings → Controls: mouse, keys, controller ----------
const CTRLUI = (() => {
  const ACTIONS = [['KeyW', 'Forward'], ['KeyS', 'Back'], ['KeyA', 'Left'], ['KeyD', 'Right'], ['Space', 'Jump / up'], ['KeyC', 'Down (fly / heli)'], ['ShiftLeft', 'Run / fast'],
    ['KeyE', 'Interact / get in or out'], ['KeyF', 'Drop a pin'], ['KeyT', 'Measuring tape'], ['KeyV', 'Change view'], ['KeyB', 'Rear / Belly PIP camera'], ['KeyU', 'Truck ramp / Heli sling'], ['KeyR', 'Truck radio (Shift+R reset)'], ['KeyL', 'Lamp / lights'], ['KeyH', 'Recenter head tracking'], ['KeyM', 'Map (2D) ⇄ 3D'], ['Tab', 'LiDAR map (2D) ⇄ 3D'], ['KeyG', 'Ping (in a room)']];
  const PADB = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'L-stick', 'R-stick', 'D-pad ▲', 'D-pad ▼', 'D-pad ◀', 'D-pad ▶'];
  const PADA = [[0, 'Jump · walk · get in/out'], [1, 'Orbit · handbrake'], [2, 'Colour · lights'], [3, 'Map · camera'], [4, 'Sun earlier'], [5, 'Sun later'], [12, 'Patrol (heli)'], [13, 'Reset vehicle']];
  const nice = code => code.replace(/^Key/, '').replace(/^Digit/, '').replace('ShiftLeft', 'Shift').replace('ShiftRight', 'R-Shift').replace('ControlLeft', 'Ctrl').replace('Space', 'Space').replace('Arrow', '');
  const el = document.createElement('div'); el.id = 'ctrlDlg'; el.className = 'hidden';
  document.body.appendChild(el);
  let waitKey = null, waitPad = null, padRaf = 0;
  function render() {
    const c = CTRL.get();
    el.innerHTML = `<div class="cbox"><div class="chd"><b>Controls</b><span class="k">saved in this browser</span><button type="button" class="x" data-x>✕</button></div>
      <div class="ctabs"><button type="button" data-t="m" class="on">Mouse &amp; keys</button><button type="button" data-t="p">Controller</button></div>
      <div class="cpg" data-p="m">
        <div class="crow"><span>Look speed</span><input type="range" min="0.3" max="2.5" step="0.1" value="${c.mouseSens}" data-k="mouseSens"><span class="v">${(+c.mouseSens).toFixed(1)}×</span></div>
        <label class="crow"><span>Invert look up/down</span><input type="checkbox" data-k="invY" ${c.invY ? 'checked' : ''}></label>
        <div class="crow"><span>Orbit: drag to pan with</span><select data-k="orbitPan"><option value="left"${c.orbitPan === 'left' ? ' selected' : ''}>Left button (right rotates)</option><option value="right"${c.orbitPan === 'right' ? ' selected' : ''}>Right button (left rotates)</option></select></div>
        <div class="crow"><span>Walk and fly: look with</span><select data-k="footMouse"><option value="drag"${c.footMouse !== 'lock' ? ' selected' : ''}>Drag, like the truck</option><option value="lock"${c.footMouse === 'lock' ? ' selected' : ''}>Click to capture the mouse</option></select></div>
        <div class="crow"><span>Wheel zoom speed</span><input type="range" min="0.3" max="3" step="0.1" value="${c.zoom}" data-k="zoom"><span class="v">${(+c.zoom).toFixed(1)}×</span></div>
        <div class="csub">Keys <span class="k">click one, then press the new key</span></div>
        <div class="cgrid">${ACTIONS.map(([lg, n]) => `<span>${n}</span><button type="button" class="kb${waitKey === lg ? ' wait' : ''}" data-key="${lg}">${waitKey === lg ? 'Press a key…' : nice(CTRL.keyOf(lg))}</button>`).join('')}</div>
      </div>
      <div class="cpg hidden" data-p="p">
        <div class="crow"><span>Look speed</span><input type="range" min="0.3" max="2.5" step="0.1" value="${c.padSens}" data-k="padSens"><span class="v">${(+c.padSens).toFixed(1)}×</span></div>
        <label class="crow"><span>Invert look up/down</span><input type="checkbox" data-k="padInvY" ${c.padInvY ? 'checked' : ''}></label>
        <div class="crow"><span>Stick dead zone</span><input type="range" min="0.05" max="0.35" step="0.01" value="${c.dead}" data-k="dead"><span class="v">${(+c.dead).toFixed(2)}</span></div>
        <label class="crow"><span>Swap sticks (left looks, right moves)</span><input type="checkbox" data-k="swapSticks" ${c.swapSticks ? 'checked' : ''}></label>
        <div class="csub">Buttons <span class="k">click one, then press the controller button to use instead</span></div>
        <div class="cgrid">${PADA.map(([i, n]) => { const ph = CTRL.get().pad[i]; return `<span>${n}</span><button type="button" class="kb${waitPad === i ? ' wait' : ''}" data-pad="${i}">${waitPad === i ? 'Press a button…' : PADB[ph != null ? ph : i]}</button>`; }).join('')}</div>
        <div class="k" style="margin-top:6px">Sticks: left moves, right looks · triggers: down / up (fly, heli) or gas / brake (truck).</div>
      </div>
      <div class="cft"><button type="button" data-reset>Reset to defaults</button><button type="button" class="primary" data-x>Done</button></div></div>`;
  }
  const open = () => { render(); el.classList.remove('hidden'); };
  const close = () => { waitKey = waitPad = null; cancelAnimationFrame(padRaf); el.classList.add('hidden'); };
  el.addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t) { if (e.target === el) close(); return; } t.blur();
    if (t.dataset.x != null) return close();
    if (t.dataset.reset != null) { CTRL.reset(); render(); return; }
    if (t.dataset.t) { el.querySelectorAll('.ctabs button').forEach(b => b.classList.toggle('on', b === t)); el.querySelectorAll('.cpg').forEach(p => p.classList.toggle('hidden', p.dataset.p !== t.dataset.t)); return; }
    if (t.dataset.key) { waitKey = t.dataset.key; waitPad = null; render(); return; }
    if (t.dataset.pad) { waitPad = +t.dataset.pad; waitKey = null; render(); el.querySelector('[data-t=p]').click(); pollPad(); return; }
  });
  el.addEventListener('input', e => { const k = e.target.dataset.k; if (!k) return; const v = e.target.type === 'checkbox' ? e.target.checked : e.target.tagName === 'SELECT' ? e.target.value : +e.target.value; CTRL.set(k, v); const s = e.target.parentElement.querySelector('.v'); if (s) s.textContent = k === 'dead' ? (+v).toFixed(2) : (+v).toFixed(1) + '×'; });
  el.addEventListener('change', e => { if (e.target.dataset.k) e.target.dispatchEvent(new Event('input', { bubbles: true })); });
  // capture the next key (before the remapper, so the physical key is what gets saved)
  addEventListener('keydown', e => {
    if (el.classList.contains('hidden')) return;
    if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (waitKey || waitPad != null) { waitKey = waitPad = null; render(); } else close(); return; }
    if (!waitKey) { e.stopImmediatePropagation(); return; }      // dialog open: keys don't drive the game
    e.preventDefault(); e.stopImmediatePropagation(); CTRL.bind(waitKey, e.code); waitKey = null; render();
  }, true);
  function pollPad() {
    cancelAnimationFrame(padRaf); const base = (navigator.getGamepads?.() || []).find(g => g && g.connected); if (!base) { toast('Connect a controller and press any button', 2500); }
    const start = (navigator.getGamepads?.() || []).map(g => g ? g.buttons.map(b => b.pressed) : []);
    const f = () => {
      if (waitPad == null) return; const gs = navigator.getGamepads?.() || [];
      for (let gi = 0; gi < gs.length; gi++) { const g = gs[gi]; if (!g) continue; for (let i = 0; i < g.buttons.length && i < 16; i++) if (g.buttons[i].pressed && !(start[gi] && start[gi][i])) { CTRL.bindPad(waitPad, i); waitPad = null; render(); el.querySelector('[data-t=p]').click(); return; } }
      padRaf = requestAnimationFrame(f);
    };
    padRaf = requestAnimationFrame(f);
  }
  return { open };
})();
// live effects of the settings
CTRL.apply = () => {
  const c = CTRL.get();
  if (!matchMedia('(pointer: coarse)').matches) orbit.mouseButtons = c.orbitPan === 'right' ? { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN } : { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
  orbit.zoomSpeed = c.zoom;
};
CTRL.apply();
// pointer-locked mouse look with our speed / invert (instead of PointerLockControls' fixed one)
addEventListener('mousemove', e => {
  if (!plc.isLocked || !(mode === 'walk' || mode === 'fly')) return;
  e.stopImmediatePropagation();
  const c = CTRL.get(), s = 0.002 * c.mouseSens, ey = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(camera.quaternion);
  ey.y -= e.movementX * s; ey.x = Math.max(-1.55, Math.min(1.55, ey.x - e.movementY * s * (c.invY ? -1 : 1)));
  camera.quaternion.setFromEuler(ey); plc.dispatchEvent({ type: 'change' }); kick();
}, true);

// Progressive Zoom-Detail 2D LiDAR (HI2D) -> src/lidar2d-hi.js
var HI2D = createLidar2DHi({
  PHONE, getINDEX: () => INDEX, readTileWindow, MAP2D,
});

// Tile-by-Tile 2D Change Detection (CHG2D) -> src/chg2d.js
var CHG2D = createChg2D({
  PHONE, proj4, defineEPSG, sameCrs, getWORK_EPSG: () => WORK_EPSG, getINDEX: () => INDEX, tilesIn,
  readTileWindow, CHG, SUN, CHG_GAIN, CHG_LOSS, CHG_RGB, chgClass,
});

// Hybrid Public LiDAR 2D layer (Mapterhorn instant shaded base + NRCan HRDEM 1-2 m WMS overlay)
const PUB_LIDAR = createPublicLidar2D({ map, L, $, phone: PHONE, getSun: () => SUN });

// Alberta Public Infrastructure (AER Pipelines + AB Base Hydrography)
let infraFrame, infraExtent;
function infraTerrain() {
  if (!T || +T.epsg !== WORK_EPSG) return null;
  const bounds = STREAM?.extent;
  if (!bounds) { infraFrame = infraExtent = null; return T; }
  if (T.cx !== infraFrame?.cx || T.cy !== infraFrame?.cy || T.z0 !== infraFrame?.z0 || bounds !== infraExtent) {
    infraExtent = bounds;
    infraFrame = { ...bounds, cx: T.cx, cy: T.cy, z0: T.z0, cell: T.cell };
  }
  return infraFrame;
}
const AB_INFRA = (() => {
  let real = null, loadP = null;
  const emptyGroups = { pipes: [], water: [] };
  const idleState = {
    pipes: false, hydro: false, fillWater: true, busy: false,
    pipeCount: 0, hydroCount: 0, note: '', st: 'Operating', sub: '', co: '',
    statuses: [], substances: [], operators: [], mbSource: 'both', mbVisible: false,
  };
  const cfg = () => ({
    map, L, THREE, scene, utm, heightAt, esc, kick, siteShape,
    getSites(E, N, tol) {
      if (!map.hasLayer(siteLayer)) return [];
      const [lat, lon] = ll(E, N);
      return sitesAt(SITES.filter(s => !siteHidden(s)), E, N, tol, [lon, lat], geoBox(E - tol, N - tol, E + tol, N + tol));
    },
    siteParts: g => g.flat && g.type === 'line' ? g.near(geoBox(...groundBox())).map(([a, b]) => g.slice(a, b)) : [g.pts],
    pipeHeight(E, N) {
      if (STREAM.active) {
        const surface = STREAM.surfaceAt(E, N);
        if (Number.isFinite(surface)) return surface;
        if (!mesh?.visible) return NaN;
      }
      const z = heightAt(E, N);
      if (!Number.isFinite(z) || !(T.meshGrid?.step > 1)) return z;
      const y = WATER.surfY(T, (E - T.x0) / T.cell - .5, (T.y1 - N) / T.cell - .5) + T.z0;
      return Number.isFinite(y) ? Math.max(z, y) : z;
    },
    getT: infraTerrain, getINDEX: () => INDEX, hasLocalLidarAt: (E, N) => LMAP?.hasLocalDataAt ? LMAP.hasLocalDataAt(E, N) : null, getLidarRev: () => LMAP?.dataRev || 0, getVex: () => vex, ll: (E, N) => ll(E, N), toolOn: () => MAP_TOOL.busy || MAP_TOOL.isOpen3D,
  });
  let idWant = false;
  function ensure() {
    if (real) return Promise.resolve(real);
    return loadP ||= import('../ab-infra.js?qa=21').then(({ createAlbertaInfra }) => {
      real = createAlbertaInfra(cfg());
      emptyGroups.pipes.push(...real.groups.pipes);
      emptyGroups.water.push(...real.groups.water);
      return real;
    });
  }
  return {
    get state() { return real ? real.state : idleState; },
    groups: emptyGroups,
    get identifyArmed() { return real ? real.identifyArmed : false; },
    preload() { return ensure(); },
    setPipes(v) { if (real) return real.setPipes(v); if (v) ensure().then(r => r.setPipes(true)); },
    setHydro(v) { if (real) return real.setHydro(v); if (v) ensure().then(r => r.setHydro(true)); },
    setFillWater(v) { if (real) return real.setFillWater(v); idleState.fillWater = !!v; },
    setMbSource(v) { if (real) return real.setMbSource(v); if (['both', 'ref', 'osm'].includes(v)) idleState.mbSource = v; },
    setFilter(st, sub, co) { if (real) return real.setFilter(st, sub, co); ensure().then(r => r.setFilter(st, sub, co)); },
    setIdentify(v) { idWant = !!v; if (real) return real.setIdentify(v); if (v) ensure().then(r => { if (idWant) r.setIdentify(true); }); },      // not when another tool was chosen while it loaded
    toggleIdentify(force) { if (real) return real.toggleIdentify(force); if (force !== false) ensure().then(r => r.toggleIdentify(force)); },
    identifyAt(at, extra) { if (real) return real.identifyAt(at, extra); ensure().then(r => r.identifyAt(at, extra)); return 0; },
    identifyAtEN(E, N, tol, ll0, extra, hits) { if (real) return real.identifyAtEN(E, N, tol, ll0, extra, hits); ensure(); return { count: 0, html: '' }; },
    waterHeight(E, N) { return real ? real.waterHeight(E, N) : NaN; },
    patrolLines(E, N, reach) { return real ? real.patrolLines(E, N, reach) : []; },
    drawnIn(box) { return real ? real.drawnIn(box) : []; },
    patrolPieces(lic, co, at) { return ensure().then(r => r.patrolPieces(lic, co, at)); },
    onCoverage() { real?.onCoverage(); },
    redraw() { real?.redraw(); },
    clearIdentify() { real?.clearIdentify(); },
    clearIdentify3D() { real?.clearIdentify3D(); },
    onCrsChange() { real?.onCrsChange(); },
    onTerrain() { real?.onTerrain(); },
    flush3D() { real?.flush3D(); },
    refresh() { real?.refresh(); },
  };
})();

// 3D game-view Identify (I): click terrain (or aim the crosshair in mouse-look) to inspect pipelines & watercourses
const ID3D = (() => {
  let armed = false, down = null;
  const card = document.createElement('div');
  card.id = 'id3d'; card.className = 'hidden';
  card.innerHTML = '<button type="button" class="x" aria-label="Close">✕</button><div class="body"></div>';
  document.body.appendChild(card);
  const body = card.querySelector('.body');
  const cv = renderer.domElement;
  const inMap = () => document.body.classList.contains('bigmap');
  function closeCard() { card.classList.add('hidden'); try { AB_INFRA.clearIdentify3D(); } catch (e) {} }
  card.querySelector('.x').onclick = e => { e.stopPropagation(); closeCard(); };
  function set(v) {
    armed = !!v && !MP.active; down = null;
    $('tIdentify3').setAttribute('aria-pressed', String(armed));
    cv.style.cursor = armed ? 'help' : '';
    document.body.classList.toggle('id3dOn', armed);
    if (!armed) closeCard();
    else {
      AB_INFRA.preload();
      const s = AB_INFRA.state;
      toast(!s.pipes && !s.hydro && !SITES.length ? 'Load a KMZ, or turn on Pipelines or Watercourses in Layers first' : (PHONE ? 'Tap a pipeline, watercourse or KMZ feature. Tap Identify again to exit.' : plc.isLocked ? 'Identify on: aim the crosshair and click (I or Esc to exit)' : 'Identify on: click a pipeline, watercourse or KMZ feature (I or Esc to exit)'), 2600);
    }
  }
  function at(sx, sy, cx, cy) {
    if (!T) return;
    const shifted = MYCREW.tpBefore();
    let hit, d, pin;
    try {
      pin = pinAt(sx, sy);
      hit = pick(sx, sy);
      if (hit) d = camera.position.distanceTo(hit);
    } finally { if (shifted) MYCREW.tpAfter(); }
    if (pin) return site(pin, cx, cy);
    if (!hit) { toast('Click on the terrain', 1400); return; }
    const E = hit.x + T.cx, N = T.cy - hit.z, z = heightAt(E, N);
    const [gx, gy] = gradAt(E, N), slope = Math.atan(Math.hypot(gx, gy)) * 57.29578;
    // 14 px on screen at the hit distance, never below 4 m
    const mpp = 2 * d * Math.tan(camera.fov * Math.PI / 360) / Math.max(1, vh());
    const tolM = Math.max(4, Math.min(250, 14 * mpp));
    const [lat, lng] = ll(E, N);
    show(AB_INFRA.identifyAtEN(E, N, tolM, { lat, lng }, { z, slope }), cx, cy);
  }
  // A site pin stands above its ground point, so it is found on screen, within 12 px of the pin
  function pinAt(sx, sy) {
    if (!overlay.visible) return null;
    const x = sx ?? vw() / 2, y = sy ?? vh() / 2, a = new THREE.Vector3(), b = new THREE.Vector3(), m = new THREE.Matrix4();
    const px = v => { v.project(camera); return [(v.x + 1) / 2 * vw(), (1 - v.y) / 2 * vh()]; };
    let best = null, low = 12;
    camera.updateMatrixWorld(); overlay.updateMatrixWorld();
    for (const o of overlay.children) if (o.isInstancedMesh && o.userData.pinSites) o.userData.pinSites.forEach((s, i) => {
      o.getMatrixAt(i, m); a.setFromMatrixPosition(m); b.copy(a); b.y += o.userData.pinH;
      a.applyMatrix4(o.matrixWorld); b.applyMatrix4(o.matrixWorld);
      const head = o.userData.headR * vh() / (2 * Math.tan(camera.fov * Math.PI / 360) * b.distanceTo(camera.position));      // from close by, the diamond is larger than 12 px
      const p = px(a), q = px(b);
      if (a.z > 1 || b.z > 1) return;
      const d = Math.min(lineDistance(x, y, [p, q]), Math.max(0, Math.hypot(x - q[0], y - q[1]) - head));
      if (d < low) { low = d; best = s; }
    });
    return best;
  }
  function site(s, cx, cy) {
    const g = s.geoms[0], [lat, lng] = ll(s.E, s.N);
    show(AB_INFRA.identifyAtEN(s.E, s.N, 4, { lat, lng }, { z: heightAt(s.E, s.N) }, [{ s, g, d: 0 }]), cx, cy);
  }
  function show(r, cx, cy) {
    if (!r.count) { card.classList.add('hidden'); return; }   // nothing here: stay quiet
    body.innerHTML = r.html;
    card.classList.remove('hidden');
    card.scrollTop = 0;
    const w = card.offsetWidth, h = card.offsetHeight;
    const x = Math.max(8, Math.min(innerWidth - w - 8, cx + 16)), y = Math.max(8, Math.min(innerHeight - h - 8, cy - h / 2));
    card.style.left = x + 'px'; card.style.top = y + 'px';
  }
  // In walk and vehicle modes the touch layer owns pointer capture.
  // Accept a tap on either surface, never a stick drag, pinch or action button.
  const touchLayer = $('touch');
  const cancelPick = () => { down = null; };
  for (const surface of [cv,touchLayer]) {
    surface.addEventListener('pointerdown', e => {
      down = armed && !inMap() && e.button === 0 && e.isPrimary && e.target === surface
        ? {id:e.pointerId,x:e.clientX,y:e.clientY,time:performance.now(),touch:e.pointerType==='touch'} : null;
    },true);
    surface.addEventListener('pointermove', e => {
      if (down && e.pointerId===down.id && Math.hypot(e.clientX-down.x,e.clientY-down.y) > (down.touch ? 10 : 5)) cancelPick();
    },true);
    surface.addEventListener('pointercancel', cancelPick,true);
    surface.addEventListener('pointerup', e => {
      if (!down || down.id!==e.pointerId || (!down.touch && surface!==touchLayer)) return;
      const start = down;
      cancelPick();
      if (!armed || inMap() || performance.now()-start.time > 420 ||
          Math.hypot(e.clientX-start.x,e.clientY-start.y) > 10) return;
      const r = cv.getBoundingClientRect();
      at(e.clientX-r.left,e.clientY-r.top,e.clientX,e.clientY);
    },true);
  }
  addEventListener('blur',cancelPick);
  // capture on document so photo bubbles, pins and pointer-lock don't take the click first
  document.addEventListener('click', e => {
    if (!armed || inMap()) return;
    if (plc.isLocked) {
      e.stopImmediatePropagation();
      at(null, null, innerWidth / 2, innerHeight / 2);
      return;
    }
    if (e.target !== cv) return;
    if (e.pointerType==='touch') { e.stopImmediatePropagation(); return; }
    if (!down || Math.hypot(e.clientX-down.x,e.clientY-down.y)>5) return;
    cancelPick();
    e.stopImmediatePropagation();
    const r = cv.getBoundingClientRect();
    at(e.clientX - r.left, e.clientY - r.top, e.clientX, e.clientY);
  }, true);
  addEventListener('keydown', e => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || inMap()) return;
    if (e.target && e.target.closest && e.target.closest('input,textarea,select,[contenteditable]')) return;
    if (!MP.active && e.code === 'KeyI' && !e.repeat) { e.preventDefault(); set(!armed); }
    else if (e.key === 'Escape' && armed) { set(false); }
  });
  // leaving the 3D view for the 2D map drops the 3D identify
  setInterval(() => { if (armed && inMap()) set(false); }, 500);
  return { get armed() { return armed; }, set, site, toggle() { set(!armed); }, close: closeCard };
})();

// 2D LiDAR Map Suite (LMAP, PROF2D, BOX2D, MEAS2D, ZBOX) -> src/lidar2d.js
const { LMAP, PROF2D: _PROF2D, BOX2D: _BOX2D, MEAS2D: _MEAS2D, ZBOX: _ZBOX } = createLidar2D({
  $, map, L, PHONE, utm, ll, tilesIn, makeTexture, tick, esc, toggleBig,
  flyToLL: (...a) => flyToLL(...a),
  covLayer, drawMini, heightAt, cellVal,
  loadArea: (...a) => loadArea(...a),
  applyColour, toast, PIN, MAP_TOOL, toolTook, PHOTOS, CHG, CHG2D, HI2D, MAP2D, PUB_LIDAR,
  getT: () => T, getINDEX: () => INDEX, getLoading: () => loading,
  getBackground: () => LIDAR_BG.value, syncBackground: () => LIDAR_BG.sync(),
  onTileData: () => { if (AB_INFRA.state.hydro) AB_INFRA.redraw(); },
});
var PROF2D = _PROF2D, BOX2D = _BOX2D, MEAS2D = _MEAS2D, ZBOX = _ZBOX;

// Liquid Split-Screen Comparison Slider (2D & 3D) -> src/swipe.js
const SWIPE = createSwipe({
  THREE, $, scene, renderer, kick, toast, esc,
  getT: () => T, getMesh: () => mesh, getINDEX: () => INDEX,
  EPOCHS, CHG, CHG2D, LMAP, STREAM, makeTexture,
  getSatTex: () => T?.satTex || null, applyColour, getVex: () => vex, SUN,
});

// Universal CSV / KML / KMZ Site Importer, Editor & Exporter -> src/sites.js
var SITES_UI = createSitesTool({
  $, map, L, proj4, defineEPSG, kv, esc, busy, tick, toast,
  getSITES: () => SITES, setSITES: v => { set_SITES(v); },
  getSelected: () => selected, setSelected: v => { set_selected(v); },
  getWORK_EPSG: () => WORK_EPSG, getT: () => T, getINDEX: () => INDEX,
  getMode: () => mode, getOrbit: () => orbit, getCamera: () => camera,
  getTruck: () => truck, getHeli: () => heli, getLMAP: () => LMAP,
  heightAt, ll, utm,
  projectSites, markCoverage, renderSites, buildOverlay, drawMini, miniFit, sitesChanged, goSite,
  toggleBig, parseKml, JSZip,
  SETS, addSet, pruneSets, freeName, siteColor, targetSet: () => LAYERS.target, dropSites: (gone, what) => LAYERS.dropSites(gone, what), linkFile: (k, l) => SYNC.link(k, l), relink: () => SYNC.restore(),
});
SITES_UI.restoreSaved();

// Sites panel: one tab per kind of thing — Sites (KMZ), Pins, Instruments, Routes — with counts
(() => {
  const p = $('p_sites'); if (!p) return;
  const tabs = [['sitesSec', 'Sites'], ['pinsSec', 'Pins'], ['instrSec', 'Instruments'], ['walksSec', 'Routes']];
  const bar = document.createElement('div'); bar.className = 'stabs'; bar.setAttribute('role', 'tablist');
  bar.innerHTML = tabs.map(([id, l]) => `<button type="button" role="tab" data-t="${id}">${l}<span class="n" id="n_${id}"></span></button>`).join('');
  p.insertBefore(bar, $('sitesSec'));
  let cur = 'sitesSec'; try { cur = localStorage.getItem('sw.stab') || cur; } catch (e) { }
  function show(id) { cur = id; tabs.forEach(([t]) => { $(t).classList.toggle('hidden', t !== id); }); bar.querySelectorAll('button').forEach(b => { const on = b.dataset.t === id; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }); try { localStorage.setItem('sw.stab', id); } catch (e) { } }
  bar.onclick = e => { const b = e.target.closest('button'); if (b) { b.blur(); show(b.dataset.t); } };
  show(tabs.some(t => t[0] === cur) ? cur : 'sitesSec');
  const cnt = { sitesSec: () => SITES.length, pinsSec: () => PINS.list.length, instrSec: () => INSTR.stations.length, walksSec: () => WALKS.list.length };
  setInterval(() => { if (document.hidden) return; for (const [id] of tabs) { const n = cnt[id](); $('n_' + id).textContent = n ? n : ''; } }, 800);
  $('pinBtn').addEventListener('click', () => show('pinsSec'));        // dropping a pin: the Pins tab is the one you'll want next
})();

export { CTRLUI, CHG2D, PUB_LIDAR, AB_INFRA, ID3D, LMAP, PROF2D, BOX2D, MEAS2D, ZBOX, SITES_UI, SWIPE };
