import 'sw/imagery';   // keeps the start-up order: this file runs right after imagery.js
import * as THREE from 'three';
import {
  CTRL, $, PHONE, TOUCH, EYE, JUMP_V, set_swimming, swimming, JUMP, busy, toast, renderer, scene, SKY, camera, sun,
  overlay, orbit, plc, vw, vh, resize, kick, T, mesh, mode, set_mode, vex, set_vex
} from 'sw/core';
import { heightAt, gradAt, cellVal } from 'sw/load-terrain';
import { SUN, TOD_ON, contourGroup, buildContours, CHANNEL_M2, twiAt, renderLegend, buildMeshAsync } from 'sw/terrain-mesh';
import { CHG, applyColour, renderInfo } from 'sw/change';
import { ll, toggleBig } from 'sw/map';
import { driveKind, truck, poseTruck, cycleDriveCam, set_dDrag, enterDrive, leaveDrive, nearTruck, resetTruck, driveReadout } from 'sw/truck';
import { heli, poseHeli, enterHeli, leaveHeli, nearHeli, resetHeli, heliReadout, apUI } from 'sw/heli';
import { STREAM } from 'sw/autoload';
import { PAD, euler, onModeUI } from 'sw/gamepad-touch';
import { HONK } from 'sw/honk';
import { TOD, lampToggle } from 'sw/sky';
import { WATER } from 'sw/water';
import { walkDt } from 'sw/loop';
import { LAYOUT } from 'sw/layout';
import { MYCREW } from 'sw/tow-crew';
import { TAPE } from 'sw/tape-walks';
import { SIM } from 'sw/sim';
import { AB_INFRA, LMAP } from 'sw/controls-ui';
import { HEADTRACK, MIRRORS, SLING, RADIO } from 'sw/start';

// ======================================================================
//  VIEW CONTROLS
// ======================================================================
if ($('hideSide')) $('hideSide').onclick = () => { document.body.classList.add('noside'); $('showSide')?.classList.remove('hidden'); resize(); };
if ($('showSide')) $('showSide').onclick = () => { document.body.classList.remove('noside'); $('showSide')?.classList.add('hidden'); resize(); };
$('curvScale').onchange = async () => { if (mesh && $('colour').value === 'curv') { busy('Computing curvature…'); try { await applyColour('curv'); if (typeof STREAM !== 'undefined') STREAM.recolorAll(); } finally { busy(null); } } };
// Top bar: View + Colour always; Sun sits in the bar for Hillshade, otherwise inside ⚙ (it still shades the other colour modes)
function placeSun() {
  if (PHONE) { $('sunSlot').appendChild($('sunGrp')); return; }
  if ($('colour').value === 'hill') $('bar').insertBefore($('sunGrp'), $('gearBtn').parentElement);
  else $('sunSlot').appendChild($('sunGrp'));
}
function toggleMore(open) {
  const o = open ?? $('more').classList.contains('hidden');
  $('more').classList.toggle('hidden', !o); $('gearBtn').classList.toggle('on', o);
}
$('gearBtn').onclick = e => { e.stopPropagation(); e.currentTarget.blur(); toggleMore(); };
$('gearBtn').parentElement.addEventListener('pointerdown', e => e.stopPropagation());   // button + panel
addEventListener('pointerdown', () => { if (!$('more').classList.contains('hidden')) toggleMore(false); });
placeSun();
$('colour').onchange = async () => {
  readoutStale = true;
  $('curvScale').classList.toggle('hidden', $('colour').value !== 'curv');
  placeSun();
  if (!T) { renderLegend($('colour').value); if (typeof LMAP !== 'undefined' && LMAP.on) LMAP.refresh(); return; }
  const k = $('colour').value;
  if (k === 'img') return applyColour(k);
  busy('Recolouring…'); try { await applyColour(k); } finally { busy(null); }
};
// Sun: sliders update live (debounced); 3D light follows so imagery mode shades the same way
function syncSunLight() {
  if (TOD_ON) return;   // day/night owns the 3D light
  const az = SUN.az * Math.PI / 180, alt = SUN.alt * Math.PI / 180;
  sun.position.set(Math.sin(az) * Math.cos(alt), Math.sin(alt), -Math.cos(az) * Math.cos(alt));
}
let sunT = 0;
function sunChanged() {
  $('sunAzV').textContent = SUN.az + '°'; $('sunAltV').textContent = SUN.alt + '°';
  $('multi').classList.toggle('on', SUN.multi);
  $('sunAz').disabled = SUN.multi;
  if (window.syncLidSun) window.syncLidSun();
  syncSunLight();
  clearTimeout(sunT);
  sunT = setTimeout(() => {
    if (T && $('colour').value !== 'img') {
      applyColour($('colour').value);
      if (typeof STREAM !== 'undefined') STREAM.recolorAll();
    }
    if (typeof LMAP !== 'undefined' && LMAP.on) {
      LMAP.refresh();
    }
  }, 85);
}
$('sunAz').oninput = e => { SUN.az = +e.target.value; sunChanged(); };
$('sunAlt').oninput = e => { SUN.alt = +e.target.value; sunChanged(); };
$('multi').onclick = () => { SUN.multi = !SUN.multi; sunChanged(); };
syncSunLight();
$('detail').onchange = async () => { if (!T) return; busy('Rebuilding mesh…'); try { await buildMeshAsync(); if (!T) return; buildContours(); WATER.refresh(); if (typeof STREAM !== 'undefined') STREAM.onDetail(); AB_INFRA.onCoverage(); renderInfo(); } finally { busy(null); } };
$('vex').oninput = e => {
  if ((mode === 'drive' || mode === 'heli') && !e.internal) { e.target.value = 1; toast('Vertical exaggeration stays 1× in the truck or helicopter', 1500); return; }
  const old = vex; set_vex(parseFloat(e.target.value)); $('vexv').textContent = vex.toFixed(1);
  if (!mesh) return;
  mesh.scale.y = vex; overlay.scale.y = vex; contourGroup.scale.y = vex; WATER.group.scale.y = vex; if (typeof STREAM !== 'undefined') STREAM.onVex();
  AB_INFRA.redraw();
  readoutStale = true; kick();
  if (truck && truck.T === T && mode !== 'drive') poseTruck(truck);   // parked vehicles follow the exaggerated ground
  if (heli && heli.T === T && mode !== 'heli') poseHeli(heli);
  orbit.target.y *= vex / old;
  if (mode !== 'orbit') groundWalker(true);
};
document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { b.blur(); if (b.dataset.veh && b.dataset.veh !== driveKind) MYCREW.setVehicle(b.dataset.veh, true); setMode(b.dataset.mode); });   // blur: Space/Enter must drive, not re-click

const HELP = {
  orbit: '<b>Drag</b> pan · <b>Right-drag</b> rotate · <b>Wheel</b> zoom · <b>Double-click</b> walk here',
  walk: '<b>WASD</b> move · <b>Drag</b> look · <b>Wheel</b> zoom · <b>Space</b> jump · <b>V</b> view · <b>F</b> pin · <b>T</b> tape',
  fly: '<b>WASD</b> move · <b>Drag</b> look · <b>Wheel</b> zoom · <b>Space/C</b> up/down · <b>Shift</b> fast · <b>V</b> view',
  heli: '<b>WASD</b> move · <b>Q/E</b> turn · <b>Space/C</b> up/down · <b>V</b> view · <b>B</b> belly cam · <b>U</b> sling · <b>E</b> exit',
  drive: '<b>W/S</b> gas/brake · <b>A/D</b> steer · <b>Space</b> handbrake · <b>V</b> view · <b>B</b> rear cam · <b>R</b> radio · <b>E</b> exit',
  argo: '<b>W/S</b> gas/brake · <b>A/D</b> steer · <b>Space</b> handbrake · <b>V</b> view · <b>E</b> exit',
};
const HELP_PAD = {
  orbit: '<svg class="ico" viewBox="0 0 24 16" aria-hidden="true"><path d="M6 2h12a5 5 0 0 1 4.6 7l-1.4 3.4a2.6 2.6 0 0 1-4.3.7L15 11H9l-1.9 2.1a2.6 2.6 0 0 1-4.3-.7L1.4 9A5 5 0 0 1 6 2z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M6.5 5.5v3M5 7h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="16.5" cy="6" r="1" fill="currentColor"/><circle cx="18.5" cy="8" r="1" fill="currentColor"/></svg> <b>Left stick</b> pan · <b>Right stick</b> rotate · <b>LT/RT</b> zoom · <b>A</b> walk · <b>◀▶</b> sites · <b>Y</b> map',
  walk: '<svg class="ico" viewBox="0 0 24 16" aria-hidden="true"><path d="M6 2h12a5 5 0 0 1 4.6 7l-1.4 3.4a2.6 2.6 0 0 1-4.3.7L15 11H9l-1.9 2.1a2.6 2.6 0 0 1-4.3-.7L1.4 9A5 5 0 0 1 6 2z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M6.5 5.5v3M5 7h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="16.5" cy="6" r="1" fill="currentColor"/><circle cx="18.5" cy="8" r="1" fill="currentColor"/></svg> <b>Left stick</b> run · <b>Right stick</b> look · <b>LT</b> sprint · <b>A</b> jump · <b>X</b> drop pin · <b>▲</b> fly · <b>B</b> orbit',
  fly: '<svg class="ico" viewBox="0 0 24 16" aria-hidden="true"><path d="M6 2h12a5 5 0 0 1 4.6 7l-1.4 3.4a2.6 2.6 0 0 1-4.3.7L15 11H9l-1.9 2.1a2.6 2.6 0 0 1-4.3-.7L1.4 9A5 5 0 0 1 6 2z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M6.5 5.5v3M5 7h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="16.5" cy="6" r="1" fill="currentColor"/><circle cx="18.5" cy="8" r="1" fill="currentColor"/></svg> <b>Left stick</b> move · <b>Right stick</b> look · <b>▲▼</b> up/down · <b>LT</b> fast · <b>LS</b> walk · <b>B</b> orbit',
  heli: '<svg class="ico" viewBox="0 0 24 16" aria-hidden="true"><path d="M6 2h12a5 5 0 0 1 4.6 7l-1.4 3.4a2.6 2.6 0 0 1-4.3.7L15 11H9l-1.9 2.1a2.6 2.6 0 0 1-4.3-.7L1.4 9A5 5 0 0 1 6 2z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M6.5 5.5v3M5 7h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="16.5" cy="6" r="1" fill="currentColor"/><circle cx="18.5" cy="8" r="1" fill="currentColor"/></svg> <b>Left stick</b> climb / turn · <b>Right stick</b> fly · <b>LT / RT</b> boost · <b>Y</b> camera · <b>X</b> searchlight · <b>▲</b> patrol · <b>A</b> get out (landed) · <b>▼</b> set down · <b>B</b> orbit',
  drive: '<svg class="ico" viewBox="0 0 24 16" aria-hidden="true"><path d="M6 2h12a5 5 0 0 1 4.6 7l-1.4 3.4a2.6 2.6 0 0 1-4.3.7L15 11H9l-1.9 2.1a2.6 2.6 0 0 1-4.3-.7L1.4 9A5 5 0 0 1 6 2z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M6.5 5.5v3M5 7h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="16.5" cy="6" r="1" fill="currentColor"/><circle cx="18.5" cy="8" r="1" fill="currentColor"/></svg> <b>RT/LT</b> gas / brake–reverse · <b>Left stick</b> steer · <b>Right stick</b> look · <b>B</b> handbrake · <b>Y</b> camera · <b>A</b> get out · <b>▼</b> reset',
};
function setMode(m, at, reset) {
  if ((m === 'drive' || m === 'heli') && !T) return;
  if (SIM.on) SIM.stop();                                    // field work ends first: it holds the camera and hides the station
  const was = mode, prev = reset ? 'orbit' : mode; set_mode(m);
  onModeUI(m);
  set_swimming(false);
  JUMP.vy = 0; JUMP.air = false;
  markModes(m);
  const helpKey = m === 'drive' && driveKind === 'argo' && PAD.idx == null ? 'argo' : m;
  $('help').innerHTML = (PAD.idx != null ? HELP_PAD : HELP)[helpKey].replace(document.body.classList.contains('mp') ? ' · <b>F</b> pin · <b>T</b> tape' : '\u0000', '');   // rooms have no pins or tape
  syncAim();
  if (m !== 'heli') $('patrolGrp').classList.add('hidden');
  $('readTitle').textContent = titleFor(m);
  orbit.enabled = m === 'orbit';
  if (!T) return;
  if (was === 'drive' && m !== 'drive') leaveDrive(reset ? null : m);
  if (was === 'heli' && m !== 'heli') leaveHeli(reset ? null : m);
  if (m === 'drive') { plc.unlock(); enterDrive(prev, at); return; }
  if (m === 'heli') { plc.unlock(); enterHeli(prev, at); return; }
  if (m === 'orbit') {
    plc.unlock(); scene.fog = null;
    if (prev === 'drive' || prev === 'heli') {
      const span = Math.max(T.x1 - T.x0, T.y1 - T.y0);
      camera.near = 0.5; camera.far = span * 10; camera.updateProjectionMatrix();
    } else if (prev !== 'orbit') {
      const p = camera.position.clone(), span = Math.max(T.x1 - T.x0, T.y1 - T.y0);
      orbit.target.set(p.x, p.y - (prev === 'walk' ? EYE * vex : 0), p.z);
      camera.position.set(p.x - 60, p.y + 80, p.z + 60);
      camera.near = 0.5; camera.far = span * 10; camera.updateProjectionMatrix();
    }
  } else {
    camera.near = 0.2; camera.far = 8000; camera.updateProjectionMatrix();
    const spanF = Math.max(T.x1 - T.x0, T.y1 - T.y0);
    scene.fog = new THREE.Fog(SKY, Math.max(1200, spanF * 1.5), Math.max(6000, spanF * 5)); TOD.fogFix();   // haze only far beyond the loaded area
    if (prev === 'drive' || prev === 'heli') groundWalker(true, m === 'fly' ? 25 : 0);
    else if (prev === 'orbit') {
      const tgt = at || orbit.target;
      const dir = new THREE.Vector3().subVectors(tgt, camera.position); dir.y = 0;
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
      dir.normalize();
      camera.position.set(tgt.x, 0, tgt.z);
      if (!isFinite(heightAt(tgt.x + T.cx, T.cy - tgt.z))) camera.position.set(0, 0, 0);
      groundWalker(true, m === 'fly' ? 40 : 0);
      camera.lookAt(camera.position.clone().add(dir));
    }
  }
}
const titleFor = m => m === 'drive' ? (driveKind === 'argo' ? 'Argo' : 'Truck') : m === 'heli' ? 'Helicopter' : m !== 'orbit' && centreAim() ? 'Crosshair' : 'Cursor';
function markModes(m = mode) { document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === m && (!b.dataset.veh || b.dataset.veh === driveKind))); }
function groundWalker(force, extra = 0) {
  const E = camera.position.x + T.cx, N = T.cy - camera.position.z;
  let z = heightAt(E, N); if (!isFinite(z)) z = T.zmin;
  set_swimming(false);
  let waterY = NaN;
  if (mode === 'walk' && !SIM.on) {
    const channel = AB_INFRA.waterHeight(E,N), pond = WATER.pondAt(E,N);
    if (Number.isFinite(channel)) waterY = (channel-T.z0)*vex + .35;
    if (Number.isFinite(pond)) waterY = Math.max(Number.isFinite(waterY) ? waterY : -Infinity, (pond-T.z0+.02)*vex);
    set_swimming(Number.isFinite(waterY) && (!JUMP.air || force));
  }
  const gy = swimming ? waterY + EYE - .80 : (z - T.z0) * vex + EYE;
  if (mode === 'walk' && JUMP.air && !force) {
    if (camera.position.y <= gy) { camera.position.y = gy; JUMP.air = false; JUMP.vy = 0; }   // landed
  } else if (mode === 'walk' && !force) {                     // follow the ground smoothly: 0.5 m LiDAR roughness shouldn't shake the view
    const y = camera.position.y, d = gy - y;
    camera.position.y = d > 1.2 || d < -2.5 ? gy : Math.max(gy - 0.25, y + d * (1 - Math.exp(-walkDt * 16)));
  } else if (mode === 'walk' || (force && mode !== 'fly')) camera.position.y = gy;
  else if (force && extra) camera.position.y = gy + extra;
  else if (mode === 'fly') camera.position.y = Math.max(camera.position.y, gy);
}
// Walk and fly aim with the free cursor, as in Orbit. The crosshair shows only when there is no cursor:
// mouse captured, controller or touch.
const centreAim = () => plc.isLocked || PAD.idx != null || TOUCH;
function syncAim() {
  const show = (mode === 'walk' || mode === 'fly') && centreAim() ? 'block' : 'none';
  if ($('cross').style.display !== show) $('cross').style.display = show;
}
let dragLook = null;
renderer.domElement.addEventListener('pointerdown', e => { if (TOUCH || e.button !== 0 || plc.isLocked || !(mode === 'walk' || mode === 'fly')) return; dragLook = { x: e.clientX, y: e.clientY, moved: false }; });
addEventListener('pointermove', e => {
  if (!dragLook || plc.isLocked) return;
  const dx = e.clientX - dragLook.x, dy = e.clientY - dragLook.y; if (!dragLook.moved && Math.hypot(dx, dy) < 4) return;
  dragLook.moved = true; dragLook.x = e.clientX; dragLook.y = e.clientY;
  // same direction and speed as dragging round the truck
  const ks = CTRL.get().mouseSens; euler.setFromQuaternion(camera.quaternion); euler.y += dx * 0.006 * ks; euler.x = MYCREW.clampLook(euler.x - dy * 0.005 * ks * (CTRL.get().invY ? -1 : 1)); camera.quaternion.setFromEuler(euler); kick();
});
addEventListener('pointerup', () => { if (dragLook) setTimeout(() => { dragLook = null; }, 0); });
addEventListener('pointercancel', () => { dragLook = null; });
renderer.domElement.addEventListener('click', () => { if (!TOUCH && (mode === 'walk' || mode === 'fly') && !plc.isLocked && CTRL.get().footMouse === 'lock' && !(dragLook && dragLook.moved)) plc.lock(); });
renderer.domElement.addEventListener('dblclick', e => {
  if (mode !== 'orbit' || !T || e.pointerType === 'touch' || e.sourceCapabilities?.firesTouchEvents ||
      document.body.classList.contains('id3dOn') || document.body.classList.contains('map2d') || TAPE.on) return;
  const r = renderer.domElement.getBoundingClientRect();
  const hit = pick(e.clientX - r.left, e.clientY - r.top);
  if (hit) setMode('walk', new THREE.Vector3(hit.x, 0, hit.z));
});
// return keyboard to the 3D view after a mouse change on a dropdown / slider (keyboard users keep focus)
let lastPtrDown = 0;
addEventListener('pointerdown', () => { lastPtrDown = performance.now(); }, { capture: true, passive: true });
addEventListener('change', e => {
  const el = e.target;
  if ((el.tagName === 'SELECT' || (el.tagName === 'INPUT' && el.type === 'range')) && performance.now() - lastPtrDown < 15000) el.blur();
}, true);
const keys = {};
addEventListener('keydown', e => {
  if (e.target && e.target.closest && e.target.closest('input,textarea,select,[contenteditable]')) return;
  if (!plc.isLocked) {
    if (e.code === 'KeyM') {
      if (document.body.classList.contains('mp-guest')) return;
      if (typeof MAP2D !== 'undefined' && MAP2D.on) { MAP2D.exit(); return; }
      if (document.body.classList.contains('bigmap')) toggleBig(false);
      else if (typeof LAYOUT !== 'undefined' && LAYOUT.openMap) LAYOUT.openMap();
      else toggleBig(true);
      return;
    }
    if (e.key === '/') { if (document.body.classList.contains('mp-guest')) return; e.preventDefault(); $('go').focus(); return; }
    if (e.key === 'Escape' && !$('more').classList.contains('hidden')) { toggleMore(false); return; }
  }
  keys[e.code] = true; if (e.code === 'Space' && mode !== 'orbit') e.preventDefault();
  if (!e.repeat && T) {
    if (e.code === 'KeyL') lampToggle();                         // all modes (headlamp / headlights)
    else if (e.code === 'KeyH') { if (HEADTRACK && HEADTRACK.enabled) HEADTRACK.recenter(true); else if (mode === 'drive' && typeof HONK !== 'undefined') HONK.trigger(); }
    else if (e.code === 'KeyB' && ((mode === 'drive' && driveKind === 'truck') || mode === 'heli')) { if (MIRRORS) MIRRORS.toggle(); }
    else if (e.code === 'KeyU' && mode === 'heli') { if (SLING) SLING.toggleHook(e.shiftKey); }
    else if ((e.code === 'BracketLeft' || e.code === 'BracketRight') && ((mode === 'drive' && driveKind === 'truck') || (RADIO && RADIO.anywhere))) { if (RADIO) RADIO.step(e.code === 'BracketRight' ? 1 : -1); }
    else if (mode === 'drive') {
      if (e.code === 'KeyV') cycleDriveCam();
      else if (e.code === 'KeyR') { if (e.shiftKey || (truck && truck.rolled)) resetTruck(); else if (driveKind === 'truck' && RADIO) RADIO.cycle(); }
      else if (e.code === 'KeyE') setMode('walk');
    } else if (mode === 'heli' && (e.code === 'KeyE' || e.code === 'KeyV' || e.code === 'KeyR')) {
      if (e.code === 'KeyE') { if (heli && heli.landed) setMode('walk'); }   // in the air, E is yaw right
      else if (e.code === 'KeyV') cycleDriveCam();
      else resetHeli();
    } else if (mode === 'heli' && e.code === 'KeyP') {
      apUI.toggle();
    } else if (mode === 'walk' && e.code === 'Space') {
      if (!swimming && !JUMP.air) { JUMP.air = true; JUMP.vy = JUMP_V; }
    } else if (mode === 'walk' && e.code === 'KeyE') {
      if (nearHeli() && !(nearTruck() && Math.hypot(camera.position.x - truck.pos.x, camera.position.z - truck.pos.z) < Math.hypot(camera.position.x - heli.pos.x, camera.position.z - heli.pos.z))) setMode('heli');
      else if (nearTruck()) setMode('drive');
      else toast((truck && truck.T === T) || (heli && heli.T === T) ? 'Walk up to the truck or helicopter and press E' : 'Press Drive or Heli to get a vehicle', 2000);
    }
  }
});
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; dragLook = null; set_dDrag(null); });

// ---------- picking (ray-march the height field) ----------
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
// From the camera you see through, which in third person is behind you
function pick(sx, sy) { return MYCREW.fromView(() => pickRay(sx, sy)); }
function pickRay(sx, sy) {
  if (!T) return null;
  if (sx == null) ndc.set(0, 0); else ndc.set(sx / vw() * 2 - 1, -(sy / vh()) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const o = ray.ray.origin, d = ray.ray.direction;
  const maxY = isFinite(T.zmax) ? (T.zmax - T.z0) * vex + 2 : Infinity;
  if (d.y >= 0 && o.y > maxY) return null;
  const maxT = Math.min(camera.far, 20000), step = Math.max(T.cell, 0.25);
  const ox = o.x + T.cx, oy = o.y, oz = T.cy - o.z, dx = d.x, dy = d.y, dz = -d.z, tz0 = T.z0;
  let t = 0.2, prevAbove = true, prevT = 0, n = 0;
  while (t < maxT && n++ < 6000) {
    const ry = oy + dy * t;
    if (dy > 0 && ry > maxY) return null;
    const h = heightAt(ox + dx * t, oz + dz * t);
    const a = isFinite(h) ? ry > (h - tz0) * vex : null;
    if (a === false && prevAbove) {
      let lo = prevT, hi = t;
      for (let k = 0; k < 20; k++) {
        const m = (lo + hi) * 0.5, hm = heightAt(ox + dx * m, oz + dz * m);
        if (isFinite(hm) && oy + dy * m <= (hm - tz0) * vex) hi = m; else lo = m;
      }
      return new THREE.Vector3(o.x + d.x * hi, oy + dy * hi, o.z + d.z * hi);
    }
    if (a !== null) prevAbove = a;
    prevT = t; t += step * (1 + t / 300);
  }
  return null;
}
let lastPick = 0, mouse = null, readoutStale = true;
renderer.domElement.addEventListener('mousemove', e => { mouse = [e.offsetX, e.offsetY]; });
renderer.domElement.addEventListener('mouseleave', () => { mouse = null; });
const lastCamM = new THREE.Matrix4(); let lastMouse = '';
function updateReadout(now) {
  if (now - lastPick < 80) return; lastPick = now;
  const fresh = readoutStale; if (fresh) $('readTitle').textContent = titleFor(mode);      // the 2D map wrote its own values here
  if (mode === 'drive' || mode === 'heli') { readoutStale = false; return (mode === 'drive' ? driveReadout : heliReadout)(fresh); }
  const mk = mouse ? mouse[0] + ',' + mouse[1] : '';
  if (mk === lastMouse && lastCamM.equals(camera.matrixWorld) && !readoutStale) return;
  lastMouse = mk; lastCamM.copy(camera.matrixWorld); readoutStale = false;
  syncAim();
  const free = mode === 'orbit' || !centreAim();
  if (mode !== 'orbit') $('readTitle').textContent = free ? 'Cursor' : 'Crosshair';
  const hit = free ? (mouse ? pick(mouse[0], mouse[1]) : null) : pick();
  if (!hit) { $('rSlope').textContent = '–'; $('rRest').textContent = free ? 'Move over terrain' : 'Aim at terrain'; $('rMore').innerHTML = ''; return; }
  const E = hit.x + T.cx, N = T.cy - hit.z, z = heightAt(E, N);
  const [gx, gy] = gradAt(E, N), s = Math.atan(Math.hypot(gx, gy)) * 57.29578;
  const dist = mode === 'orbit' ? '' : ` · ${camera.position.distanceTo(hit).toFixed(1)} m away`;
  $('rSlope').textContent = isFinite(s) ? `${s.toFixed(1)}°` : '–';
  let asp = '';
  if (isFinite(gx) && isFinite(s) && s > 0.5) {
    const a = (Math.atan2(-gx, -gy) * 180 / Math.PI + 360) % 360;   // downslope direction
    asp = ` · faces ${['N','NE','E','SE','S','SW','W','NW'][Math.round(a / 45) % 8]} (${a.toFixed(0)}°)`;
  }
  const cv = $('colour').value === 'curv' && T.curv[+$('curvScale').value] ? cellVal(T.curv[+$('curvScale').value].C, E, N) : NaN;
  let wet = '';
  if (T.DR) {
    const c = Math.floor((E - T.x0) / T.cell), r = Math.floor((T.y1 - N) / T.cell);
    if (c >= 0 && r >= 0 && c < T.nx && r < T.ny) {
      const i = r * T.nx + c, a = T.DR.A[i] * T.cell * T.cell, d = T.DR.D[i], tw = twiAt(T, T.DR, i);
      if (isFinite(tw)) wet = `<br>${d > 0 ? `Pond ${d.toFixed(2)} m deep · ` : ''}Drains ${a < 10000 ? Math.round(a).toLocaleString() + ' m²' : (a / 10000).toFixed(a < 1e5 ? 2 : 1) + ' ha'} · TWI ${tw.toFixed(1)}${a >= CHANNEL_M2 && !(d > 0) ? ' · channel' : ''}`;
    }
  }
  const utmTxt = `E ${E.toFixed(1)} · N ${N.toFixed(1)}`;
  const [lat3, lon3] = ll(E, N), llTxt = `${lat3.toFixed(5)}°, ${lon3.toFixed(5)}°`;
  const isLL = window.__swCoordFmt === 'll';
  $('rRest').innerHTML = `Elev ${z.toFixed(2)} m${(dc => isFinite(dc) ? ` · change <b style="color:${dc < 0 ? 'var(--loss,#8fb4ff)' : 'var(--gain,#ff8a7a)'}">${dc >= 0 ? '+' : '−'}${Math.abs(dc).toFixed(2)} m</b>` : '')(CHG.at(E, N))}<br>${isLL ? llTxt : utmTxt}`;
  $('rMore').innerHTML = [isLL ? utmTxt : llTxt, dist && dist.slice(3), asp && asp.slice(3), isFinite(cv) ? `Curvature ${cv.toFixed(2)}` : '', wet && wet.slice(4)].filter(Boolean).join('<br>');
}

// ---------- loop ----------

// Other files change these through a setter: an import is read-only.
export function set_placeSun(v) { return placeSun = v; }
export function set_toggleMore(v) { return toggleMore = v; }
export function set_setMode(v) { return setMode = v; }
export function set_readoutStale(v) { return readoutStale = v; }

export {
  placeSun, toggleMore, syncSunLight, sunChanged, HELP, HELP_PAD, setMode, markModes, groundWalker, keys, pick, mouse,
  updateReadout
};
