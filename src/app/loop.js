import 'sw/weather';   // keeps the start-up order: this file runs right after weather.js
import * as THREE from 'three';
import {
  PERF, swimming, JUMP, isBusy, renderer, labels, scene, camera, overlay, orbit, resize, dirty, set_dirty, lastDraw,
  set_lastDraw, kick, T, mesh, mode
} from 'sw/core';
import { heightAt } from 'sw/load-terrain';
import { turnPins } from 'sw/sites-3d';
import { updateCamMarker, toggleBig } from 'sw/map';
import { setMode, groundWalker, keys, updateReadout } from 'sw/view';
import { driveFrame, truckGroup } from 'sw/truck';
import { heliFrame } from 'sw/heli';
import { AUTO, STREAM } from 'sw/autoload';
import { PAD, readPad, euler, padButtons, padOrbit, readTouch, mergePads } from 'sw/gamepad-touch';
import { MP } from 'sw/multiplayer';
import { TOD } from 'sw/sky';
import { WATER } from 'sw/water';
import { WEATHER, SNOW } from 'sw/weather';
import { LAYOUT } from 'sw/layout';
import { MYCREW, TOW } from 'sw/tow-crew';
import { PINS } from 'sw/pins';
import { PHOTOS } from 'sw/photos';
import { TAPE, WALKS } from 'sw/tape-walks';
import { SWIPE } from 'sw/controls-ui';
import { INSTR } from 'sw/instruments';
import { SIM } from 'sw/sim';
import { HEADTRACK, MIRRORS, RADIO } from 'sw/start';
import { LAYERS } from 'sw/layers';
import { MOTION } from 'sw/motion';

// ---------- adaptive motion budget & 2-tier motion index (Performance Pack 1) ----------
const RENDER_BUDGET = (() => {
  let still = Math.min(devicePixelRatio || 1, PERF.pixelRatio);
  let level = 0, recover = 0, lastSwitch = -Infinity;
  let cur = still, slow = 0, verySlow = 0, moveUntil = 0, lastAt = 0, motionIdxOn = false;
  const p0 = new THREE.Vector3(), q0 = new THREE.Quaternion();
  const setRatio = r => {
    if (Math.abs(r - cur) < 0.03) return;
    cur = r;
    renderer.setPixelRatio(cur); // Three also resizes its drawing buffer.
  };
  const setMotionIdx = on => {
    if (!mesh || !mesh.userData?.hasMotion || !mesh.userData.setMotionIdx) { motionIdxOn = false; return; }
    if (on === motionIdxOn) return;
    motionIdxOn = on;
    mesh.userData.setMotionIdx(on);
  };
  return {
    onResize() {
      still = Math.min(devicePixelRatio || 1, PERF.pixelRatio);
      level = recover = slow = verySlow = 0;
      if (cur !== still) { cur = still; renderer.setPixelRatio(cur); }
    },
    onMeshChanged() { motionIdxOn = false; },
    beforeFrame(now) {
      const moved = camera.position.distanceToSquared(p0) > 1e-4 || Math.abs(camera.quaternion.dot(q0)) < 0.999998;
      if (moved) moveUntil = now + 220;
      const isMoving = now < moveUntil;
      const dtMs = lastAt ? now - lastAt : 16;
      if (isMoving) {
        // Wait for sustained pressure. Require more good frames to raise
        // resolution than bad frames to lower it, so short spikes don't resize.
        if (dtMs > 0 && dtMs < 250) {
          slow = Math.min(8,Math.max(0,slow + (dtMs > 36 ? 1 : -1)));
          verySlow = Math.min(6,Math.max(0,verySlow + (dtMs > 65 ? 1 : -1)));
          recover = dtMs < 25 ? recover+1 : 0;
          let next = level;
          if (verySlow >= 3) next = 2;
          else if (slow >= 4) next = Math.max(level,1);
          else if (recover >= 24) next = Math.max(0,level-1);
          if (next !== level && now-lastSwitch >= (next > level ? 350 : 1200)) {
            level = next; recover = 0; lastSwitch = now;
            const target = still * (level === 2 ? .625 : level === 1 ? .8 : 1);
            setRatio(Math.min(still,Math.max(.6,target)));
          }
        }
        const farWide = T && (mode === 'orbit' || mode === 'heli') && camera.position.y > 380;
        setMotionIdx(level > 0 || slow >= 3 || !!farWide);
      } else {
        slow = verySlow = recover = level = 0;
        lastSwitch = -Infinity;
        if (Math.abs(cur - still) >= 0.03) { setRatio(still); kick(); }
        if (motionIdxOn) { setMotionIdx(false); kick(); }
      }
      p0.copy(camera.position); q0.copy(camera.quaternion); lastAt = now;
    },
    get settling() { return motionIdxOn || Math.abs(cur - still) >= 0.03; },
    get state() { return { still, cur, slow, verySlow, motionIdxOn }; },
  };
})();
const has3DLabels = () => labels.domElement.childElementCount > 0 || overlay.children.length > 0 || MP.animating || TAPE.on || (typeof INSTR !== 'undefined' && INSTR.stations.length > 0);

const clock = new THREE.Clock();
const fwd = new THREE.Vector3(), right = new THREE.Vector3(), mv = new THREE.Vector3(), wVel = new THREE.Vector3();
// Standing still on foot or in the air, seen through your own eyes: nothing changes, so draw on demand as in Orbit.
// The beacons of a parked truck flash at night.
const seenP = new THREE.Vector3(), seenQ = new THREE.Quaternion();
const atRest = () => (mode === 'walk' || mode === 'fly') && !MYCREW.behind && !TOW.busy && !(TOD.on && TOD.night > 0.12 && truckGroup.visible) &&
  camera.position.distanceToSquared(seenP) < 1e-8 && Math.abs(camera.quaternion.dot(seenQ)) > 1 - 1e-9;
let wUp = 0, walkDt = 0.016, lastMapCam = 0;
function loop(now) {
  requestAnimationFrame(loop);
  MOTION.step(now || 0);                      // also while busy: a message or panel that opens then starts out see-through
  if (isBusy) { clock.getDelta(); return; }   // don't compete with tile decoding
  const dt = Math.min(clock.getDelta(), 0.1);
  if (document.body.classList.contains('bigmap')) {
    const t2 = now || 0;
    if (T && t2 - lastMapCam >= 60) { lastMapCam = t2; updateCamMarker(t2); }
    const pad = readPad(); if (pad && T && pad.pressed(3)) toggleBig(false);      // Y opened the map, and closes it
    MP.frame(t2);
    if (RADIO) RADIO.frame(dt);
    return;
  }
  LAYOUT.draw(now || 0); LAYERS.frame();
  let p = mergePads(readPad(), readTouch());
  PHOTOS.camStep();
  if (p && PHOTOS.padView(p)) p = null;                 // photo open: B closes, D-pad steps; nothing else moves
  if (p) padButtons(p);
  if (T && mode === 'drive') driveFrame(dt, p);
  else if (T && mode === 'heli') heliFrame(dt, p);
  else if (SIM.on) { wVel.set(0, 0, 0); wUp = 0; }
  else if (T && mode !== 'orbit') {
    const fast = keys.ShiftLeft || keys.ShiftRight, slow = mode === 'fly' && (keys.ControlLeft || keys.ControlRight);
    const boost = Math.max(fast ? 1 : 0, p ? p.lt : 0);                            // Shift / LT (analog) = sprint
    const speed = mode === 'walk' ? (swimming ? 1.45 + 1.15 * boost : 5 + 7 * boost)                                   // run 5 m/s, sprint 12
                                  : (slow ? 8 : 90 + 260 * boost);
    if (p && (p.rx || p.ry)) {                                                     // right stick look
      euler.setFromQuaternion(camera.quaternion);
      euler.y -= p.rx * dt * 2.2;
      euler.x = Math.max(-1.45, Math.min(1.45, euler.x - p.ry * dt * 1.7));
      camera.quaternion.setFromEuler(euler);
    }
    camera.getWorldDirection(fwd); const fwdY = mode === 'fly' && !MYCREW.behind ? fwd.y : 0;   // third person flies level, like the helicopter
    fwd.y = 0; fwd.normalize();
    right.crossVectors(fwd, camera.up).normalize();
    mv.set(0, 0, 0);
    if (keys.KeyW || keys.ArrowUp) mv.add(fwd);
    if (keys.KeyS || keys.ArrowDown) mv.sub(fwd);
    if (keys.KeyD || keys.ArrowRight) mv.add(right);
    if (keys.KeyA || keys.ArrowLeft) mv.sub(right);
    if (mv.lengthSq()) mv.normalize();
    if (p) mv.addScaledVector(fwd, -p.ly).addScaledVector(right, p.lx);           // analog: partial tilt = slower
    if (mv.lengthSq() > 1) mv.normalize();
    // ease into and out of movement (no snapping between stop and full speed): quick on foot, floatier in the air
    const ke = 1 - Math.exp(-dt * (mode === 'walk' ? 11 : 4.5));
    wVel.x += (mv.x * speed - wVel.x) * ke; wVel.z += (mv.z * speed - wVel.z) * ke;
    if (mode === 'fly') {                                                            // flying goes where you look (W climbs when you look up)
      const fb = Math.max(-1, Math.min(1, (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0) + (p ? -p.ly : 0)));
      wVel.y = (wVel.y || 0) + (fb * speed * fwdY - (wVel.y || 0)) * ke;
      if (Math.abs(wVel.y) > 1e-3) camera.position.y += wVel.y * dt;
    } else wVel.y = 0;
    mv.set(wVel.x * dt, 0, wVel.z * dt);
    if (mv.lengthSq() > 1e-10) {
      const nx = camera.position.x + mv.x, nz = camera.position.z + mv.z;
      if (isFinite(heightAt(nx + T.cx, T.cy - nz))) { camera.position.x = nx; camera.position.z = nz; }
      else {
        AUTO.blocked(nx + T.cx, T.cy - nz);
        if (isFinite(heightAt(nx + T.cx, T.cy - camera.position.z))) camera.position.x = nx;      // slide along edges
        else if (isFinite(heightAt(camera.position.x + T.cx, T.cy - nz))) camera.position.z = nz;
      }
      AUTO.check(mv.x, mv.z);
    }
    let up = 0;
    if (mode === 'fly') { if (keys.Space) up += 1; if (keys.KeyC) up -= 1; if (p) { if (p.down(12)) up += 1; if (p.down(13)) up -= 1; } }
    else if (p && p.pressed(12)) setMode('fly');                                   // D-pad ▲ in walk: take off
    const vSpd = slow ? 6 : (up < 0 ? (55 + 125 * boost) : (45 + 105 * boost));
    wUp += (up * vSpd - wUp) * (1 - Math.exp(-dt * 6));                            // smooth, controllable climb/dive without rocket-snap
    if (mode === 'fly' && Math.abs(wUp) > 1e-3) camera.position.y += wUp * dt; else if (mode !== 'fly') wUp = 0;
    if (mode === 'walk' && JUMP.air) { JUMP.vy -= 9.81 * dt; camera.position.y += JUMP.vy * dt; }   // real-world 1 m hop at any Vert ×
    walkDt = dt; groundWalker(false);
  } else {
    wVel.set(0, 0, 0); wUp = 0;
    if (T && p) padOrbit(p, dt);
    if (orbit.update()) kick();
  }
  MYCREW.frame(dt); PINS.frame(); turnPins(now || 0); TAPE.frame(); WALKS.frame(dt); INSTR.frame(dt); SIM.frame(dt);
  if (T) { updateReadout(now || 0); }
  TOD.frame(dt); WEATHER.frame(dt); SNOW.frame(dt); PHOTOS.frame(dt); WATER.frame(dt); MP.frame(now || 0);
  if (STREAM) STREAM.frame(dt);
  if (HEADTRACK) HEADTRACK.frame(dt);
  const t = now || 0;
  const animating = SIM.on || (mode !== 'orbit' && !atRest()) || PHOTOS.active || WATER.on || WEATHER.on || TOD.playing || MP.animating || RENDER_BUDGET.settling || (STREAM && STREAM.fading) || (HEADTRACK && HEADTRACK.streaming) || (t - PAD.lastUse < 1500);
  if (!(animating || dirty > 0 || t - lastDraw > 4000)) return;
  if (renderer.getContext().isContextLost()) return;    // graphics reset: wait for the rebuild (see 'graphics reset')
  if (dirty > 0) set_dirty(dirty - 1);
  set_lastDraw(t);
  const tp3 = MYCREW.tpBefore();
  const ht3 = HEADTRACK ? HEADTRACK.beforeRender() : false;
  seenP.copy(camera.position); seenQ.copy(camera.quaternion);
  RENDER_BUDGET.beforeFrame(t);
  if (MIRRORS) MIRRORS.render();
  if (!SWIPE || !SWIPE.render3D(renderer, scene, camera)) renderer.render(scene, camera);
  if (has3DLabels()) {
    // WebGL just updated all world matrices. Reuse them for this label pass.
    const auto = scene.matrixWorldAutoUpdate;
    scene.matrixWorldAutoUpdate = false;
    try { labels.render(scene,camera); }
    finally { scene.matrixWorldAutoUpdate = auto; }
  }
  if (ht3) HEADTRACK.afterRender();
  if (tp3) MYCREW.tpAfter();
}
resize();
requestAnimationFrame(loop);

// Sites restore runs once SITES_UI is initialized below

export { RENDER_BUDGET, fwd, right, wVel, walkDt };
