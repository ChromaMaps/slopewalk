import 'sw/layout';   // keeps the start-up order: this file runs right after layout.js
import * as THREE from 'three';
import { CREW } from '../crew.js';
import { swimPose } from '../swim.js';
import { $, EYE, swimming, JUMP, toast, renderer, scene, camera, plc, kick, T, mode, vex } from 'sw/core';
import { TOD_ON } from 'sw/terrain-mesh';
import { HELP, setMode, markModes } from 'sw/view';
import {
  ME, saveMe, CREWENV, TRK, driveKind, truck, set_truck, truckGroup, truckModel, buildTruckModel, truckShadow, groundY,
  spawnTruck, poseTruck, DCAM, towCam, DCAM_VIEWS
} from 'sw/truck';
import { HELI, heli, heliGroup, heliModel, wrapPI, HCAM } from 'sw/heli';
import { PAD } from 'sw/gamepad-touch';
import { HONK } from 'sw/honk';
import { MP } from 'sw/multiplayer';
import { TOD } from 'sw/sky';
import { WEATHER, SNOW } from 'sw/weather';
import { LAYOUT } from 'sw/layout';
import { PINS } from 'sw/pins';
import { PHOTOS } from 'sw/photos';
import { TAPE } from 'sw/tape-walks';
import { SIM } from 'sw/sim';
import { SLING, RADIO } from 'sw/start';

// ======================================================================
//  TOW: a deck trailer with the Argo strapped on, on the truck's hitch ball. The trailer's axle can't slide sideways,
//  so it follows the hitch like a real one: cuts inside on turns, swings the other way when reversing, and jackknifes
//  past ~80°. Its weight goes into the truck physics (TOW.load).
// ======================================================================
// amber beacons on the truck light bar and the Argo: steady by day; at night they strobe and throw a glow
const BEACON = (() => {
  const tex = (() => { const c = document.createElement('canvas'); c.width = c.height = 32; const g = c.getContext('2d'), gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.3, 'rgba(255,255,255,.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 32, 32); const t = new THREE.CanvasTexture(c); t.userData.shared = true; return t; })();
  const S = new WeakMap();
  function sprites(m) {
    let a = S.get(m);
    if (!a) { a = m.parts.beacon.at.map(p => { const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: 0xffa020, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending })); sp.position.set(...p); sp.scale.setScalar(1.5); sp.visible = false; m.root.add(sp); return sp; }); S.set(m, a); }
    return a;
  }
  function apply(m, t) {
    if (!m || !m.parts || !m.parts.beacon) return;
    const night = TOD_ON ? TOD.night : 0, on = night > 0.12, b = m.parts.beacon, sp = sprites(m), n = sp.length;
    let any = false;
    sp.forEach((x, i) => { const ph = (t * 1.8 + (n > 1 ? (i < n / 2 ? 0 : .5) : 0)) % 1, f = on && (ph < .09 || (ph > .16 && ph < .25)); any = any || f; x.visible = f; x.material.opacity = f ? Math.min(1, .35 + night) : 0; });
    b.mat.color.setHex(!on ? 0xffb020 : any ? 0xffd070 : 0x4a2e06);
  }
  return { frame() { const t = performance.now() / 1000; if (truckGroup.visible) apply(truckModel, t); apply(TOW.parkTruck, t + .3); } };
})();
const TOW = (() => {
  const HITCH = new THREE.Vector3(0, -0.32, 3.32), H = new THREE.Vector3(), F = new THREE.Vector3();
  let tr = null, st = null, lastT = 0, jackToast = 0;
  const on = () => ME.tow && driveKind === 'truck' && !!truck && truckGroup.visible;
  // ---- unload / load: the ramp folds down and the Argo rolls off backwards; drive it back up the ramp to load it ----
  // park: the truck and empty trailer left where they stopped while I drive the Argo. anim: { dir 1 unload | -1 load, t }
  let park = null, anim = null, btnState = '';
  const RAMP_T = 0.9, ROLL_T = 2.6, cl = x => Math.min(1, Math.max(0, x)), rampBtn = $('rampBtn');
  const footW = new THREE.Vector3(), tmpF = new THREE.Vector3();
  function rampFoot() { tr.root.updateMatrixWorld(); tr.cargoAt(1); tr.argo.root.updateMatrixWorld(); tr.argo.root.getWorldPosition(footW); tmpF.set(0, 0, -1).transformDirection(tr.argo.root.matrixWorld); return footW; }
  function canUnload() { return mode === 'drive' && on() && tr && tr.argo && !park && !anim && truck && Math.abs(truck.v) < 0.6 && !truck.airborne && !T_.jacked; }
  function rampDist() {
    if (!park || mode !== 'drive' || driveKind !== 'argo' || !truck || !tr) return Infinity;
    const f = rampFoot(); return Math.hypot(truck.pos.x - f.x, truck.pos.z - f.z);
  }
  const nearRamp = (d = 7) => !anim && rampDist() < d;
  function unload() {
    if (!canUnload()) return toast(!truck || mode !== 'drive' || !on() ? 'Drive the truck with the trailer on to unload the Argo' : 'Stop the truck first (and straighten the trailer)', 2000);
    anim = { dir: 1, t: 0 }; tr.argo.setPaint(ME.paint.argo); kick();
  }
  // loading: drive up near the ramp foot (any angle) and it takes over: lines the Argo up, climbs the ramp, ramp folds up
  const APP_T = 1.3;
  function load() {
    if (!park || anim) return;
    if (!nearRamp()) return toast('Drive the Argo to the trailer ramp', 1800);
    const f = rampFoot().clone(), yawR = Math.atan2(tmpF.x, -tmpF.z);
    anim = { dir: -1, t: -APP_T, from: { x: truck.pos.x, z: truck.pos.z, yaw: truck.yaw }, to: { x: f.x, z: f.z, yaw: yawR } }; kick();
  }
  function swapToTrailer() {
    T_.hideActive = true; truckGroup.visible = false; truckShadow.visible = false;
    tr.argo.root.visible = true; tr.argo.setPaint(ME.paint.argo); tr.cargoAt(1);
  }
  function finishUnload() {
    anim = null;
    const tm = CREW.makeTruck({ paint: ME.paint.truck }), g0 = groundY(truck.pos.x, truck.pos.z);
    tm.root.position.copy(truckGroup.position); tm.root.quaternion.copy(truckGroup.quaternion); scene.add(tm.root);
    tr.argo.root.updateMatrixWorld(true); const p = tr.argo.root.getWorldPosition(new THREE.Vector3()), f = new THREE.Vector3(0, 0, -1).transformDirection(tr.argo.root.matrixWorld);
    park = { T, tm, y0: truckGroup.position.y, g0: isFinite(g0) ? g0 : 0, s: { x: truck.pos.x, z: truck.pos.z, yaw: truck.yaw }, st: { ...st }, H: H.clone() };
    tr.argo.root.visible = false;
    MYCREW.setVehicle('argo', true);
    const a = spawnTruck(p.x, p.z, Math.atan2(f.x, -f.z)); if (a) { a.T = T; set_truck(a); poseTruck(a); }
    DCAM.dist = DCAM_VIEWS[DCAM.view].dist; toast('Argo unloaded — drive back to the ramp foot and press U to load it', 3200); MP.force?.(); kick();
  }
  function finishLoad() {
    anim = null; T_.hideActive = false;
    const P = park; park = null;
    if (P) { scene.remove(P.tm.root); if (P.tm.dispose) P.tm.dispose(); }
    if (tr && tr.argo) { tr.argo.root.visible = true; tr.cargoAt(0); tr.setRamp(0); }
    if (!P || P.T !== T) return;
    MYCREW.setVehicle('truck', true);
    const t = spawnTruck(P.s.x, P.s.z, P.s.yaw); if (t) { t.T = T; set_truck(t); poseTruck(t); }
    st = P.st; towCam(); toast('Argo loaded and strapped down', 1800); MP.force?.(); kick();
  }
  function parkedFrame(dt) {
    if (park.T !== T) return finishLoad();
    const vs = mode === 'drive' ? 1 : vex, gH = groundY(park.H.x, park.H.z), hb = isFinite(gH) ? gH : park.g0;
    park.tm.root.position.y = (park.y0 - park.g0) + park.g0 * vs; park.tm.root.visible = true; tr.root.visible = true;
    H.copy(park.H); H.y = (park.H.y - hb) + hb * vs;
    const s0 = park.st, px = -s0.dz, pz = s0.dx, R = CREW.TRAILER_D.half;
    const gl = groundY(s0.x + px * R, s0.z + pz * R), gr = groundY(s0.x - px * R, s0.z - pz * R), g = isFinite(gl) ? gl : isFinite(gr) ? gr : hb;
    CREW.poseTrailer(tr, s0, H, (isFinite(gl) ? gl : g) * vs, (isFinite(gr) ? gr : g) * vs);
    tr.setRamp(1);
    if (!anim && driveKind === 'argo' && mode === 'drive' && truck) {          // auto-load: roll up close to the ramp foot (once you've driven away from it)
      const d = rampDist(); if (d > 8) park.armed = true; else if (park.armed && d < 5 && Math.abs(truck.v) < 12) load();
    }
    if (anim) {
      anim.t += dt; const t = anim.t;
      if (t < 0) {                                                               // line up: ease the Argo onto the foot of the ramp
        const u = (x => x * x * (3 - 2 * x))(cl((t + APP_T) / APP_T)), A = anim.from, B = anim.to;
        let dy = B.yaw - A.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        if (truck) { truck.pos.x = A.x + (B.x - A.x) * u; truck.pos.z = A.z + (B.z - A.z) * u; truck.yaw = A.yaw + dy * u; truck.v = 0; poseTruck(truck); }
      } else {
        if (!anim.swapped) { anim.swapped = true; swapToTrailer(); }
        tr.cargoAt(1 - cl(t / ROLL_T)); tr.setRamp(1 - cl((t - ROLL_T) / RAMP_T));
        if (t >= ROLL_T + RAMP_T) finishLoad();
      }
    }
  }
  function button() {
    const k = anim ? '' : canUnload() ? 'unload' : park && mode === 'drive' && driveKind === 'argo' ? (nearRamp() ? 'load' : '') : '';
    if (k === btnState) return; btnState = k;
    rampBtn.classList.toggle('hidden', !k);
    if (k) rampBtn.innerHTML = (k === 'load' ? 'Load Argo' : 'Unload Argo') + ' <span class="k">U</span>';
  }
  rampBtn.onclick = () => { rampBtn.blur(); park ? load() : unload(); };
  addEventListener('keydown', e => { if (e.code !== 'KeyU' || e.repeat || mode !== 'drive' || e.target.closest?.('input,textarea,select')) return; if (park) load(); else unload(); });
  function frame(dt) {
    button();
    if (park) return parkedFrame(dt);
    if (!on()) { if (tr) tr.root.visible = false; st = null; T_.jacked = false; anim = null; return; }
    if (!CREW.makeTrailer) { CREW.loadGround(); return; }
    if (!tr) { tr = CREW.makeTrailer({ argoPaint: ME.paint.argo }); scene.add(tr.root); }
    tr.root.visible = true;
    truckGroup.updateMatrixWorld(); H.copy(HITCH); truckGroup.localToWorld(H); F.set(0, 0, -1).transformDirection(truckGroup.matrixWorld);
    if (st && Math.hypot(H.x - st.x, H.z - st.z) > CREW.TRAILER_D.L * 2) st = null;    // truck respawned / reset: start straight behind
    st = CREW.towStep(st, H, F);
    const vs = mode === 'drive' ? 1 : vex, px = -st.dz, pz = st.dx, R = CREW.TRAILER_D.half;   // left / right of the axle
    const gl = groundY(st.x + px * R, st.z + pz * R), gr = groundY(st.x - px * R, st.z - pz * R);
    const g0 = isFinite(gl) ? gl : isFinite(gr) ? gr : H.y / vs - 0.6;
    CREW.poseTrailer(tr, st, H, (isFinite(gl) ? gl : g0) * vs, (isFinite(gr) ? gr : g0) * vs);
    tr.update(dt, { speed: mode === 'drive' && truck ? truck.v : 0 });
    if (anim) {
      anim.t += dt; const t = anim.t;
      tr.setRamp(cl(t / RAMP_T)); tr.cargoAt(cl((t - RAMP_T) / ROLL_T));
      if (t >= RAMP_T + ROLL_T) finishUnload();
    }
    T_.jacked = mode === 'drive' && st.jack;
  }
  const T_ = { frame, jacked: false, hideActive: false, get parkTruck() { return park && park.tm; }, rampDist, get armed() { return park && park.armed; }, unload, loadArgo: load, finishLoad, get busy() { return !!anim; }, get parked() { return !!park; },
    load: () => (on() && !park ? 1700 : 0), reset() { st = null; }, setArgoPaint(c) { if (tr && tr.argo) tr.argo.setPaint(c); }, get trailer() { return tr; }, get state() { return st; },
    set(v) { ME.tow = !!v; saveMe(); st = null; if (!v && park) { const P = park; park = null; scene.remove(P.tm.root); if (P.tm.dispose) P.tm.dispose(); if (tr && tr.argo) { tr.argo.root.visible = true; tr.cargoAt(0); tr.setRamp(0); } } if (mode === 'drive') towCam(); MP.force?.(); kick(); } };
  return T_;
})();

// ======================================================================
//  MYCREW: my own crew member — climbs into the truck / Argo / helicopter and sits at the wheel or stick where
//  the chase camera sees it. Also the outfits everyone wears (rain / winter), and the "You" + paint settings.
// ======================================================================
const MYCREW = (() => {
  let ch = null, sig = '', inV = null, board = 1, mud = 0, envT = 0;
  let swimFirst = false;
  let tp = false; try { tp = localStorage.getItem('sw.tp') === '1'; } catch (e) {}
  const eye0 = new THREE.Vector3(), tpQ = new THREE.Quaternion(), tpP = new THREE.Vector3(), fw = new THREE.Vector3(), cam3 = new THREE.Vector3();
  let tpSpd = 0, tpHz = 0, tpOn = false, tpWarm = false;
  const look3 = new THREE.Vector3();
  const hat = () => (MP.active && MP.color) || CREW.HATS[0];
  function profile() {
    return { b: ME.b, g: 'none', k: driveKind, pk: String(mode === 'heli' ? ME.paint.heli : ME.paint[driveKind]).toLowerCase(), ph: PHOTOS.viewing ? 1 : 0, pin: PINS.lastMine, pi: PINS.lastEdit, tw: ME.tow && driveKind === 'truck' ? 1 : 0, hn: HONK.seq || undefined };
  }
  function env() {                                       // rain jackets while it rains; parkas and toques when Day & night is set to a winter date
    const w = WEATHER.env(), t = TOD.env(), mo = +String(t.date || '').split('-')[1];
    CREWENV.rain = !!(w.on && w.r > 0.1);
    CREWENV.outfit = CREWENV.rain ? 'rain' : (SNOW.on || (t.on && [11, 12, 1, 2, 3].includes(mo))) ? 'winter' : 'none';
  }
  const _trkUpd = { speed: 0, steer: 0, pitch: 0, roll: 0, hdg: 0, E: 0, N: 0, alt: 0, towing: false, rain: false, radio: null, inCab: false, wheels: false };
  const _chSit = { action: 'sit', sit: 0, speed: 0, ride: 'truck', role: 'drive' };
  const _chFoot = { speed: 0, action: 'idle' };
  function frame(dt) {
    if ((envT -= dt) <= 0) { envT = 1; env(); }
    heliPanel(dt); TOW.frame(dt); if (SLING) SLING.frame(dt); if (RADIO) RADIO.frame(dt); BEACON.frame(); HONK.frame(performance.now());
    if (truckModel && truckGroup.visible) {
      _trkUpd.speed = truck ? truck.v : 0; _trkUpd.steer = truck ? truck.steer / TRK.steerMax : 0;
      _trkUpd.pitch = truck ? truck.pitch : 0; _trkUpd.roll = truck ? truck.roll : 0; _trkUpd.hdg = truck ? truck.yaw * 180 / Math.PI : 0;
      _trkUpd.E = truck && T ? truck.pos.x + T.cx : 0; _trkUpd.N = truck && T ? T.cy - truck.pos.z : 0;
      _trkUpd.alt = truck && T ? (truck.pos.y - TRK.cgH) + T.z0 : 0;
      _trkUpd.towing = !!(ME.tow && driveKind === 'truck' && !TOW.parked); _trkUpd.rain = CREWENV.rain;
      _trkUpd.radio = RADIO ? RADIO.info : null; _trkUpd.inCab = mode === 'drive' && DCAM.view === 'cab';
      truckModel.update(dt, _trkUpd);
    }
    const v = mode === 'drive' && truck && truckGroup.visible ? truckModel : mode === 'heli' && heli && heliGroup.visible ? heliModel : null;
    if (!v && !(tp || (swimming && !swimFirst))) {
      if (ch && ch.root.parent) ch.root.removeFromParent();
      tpOn = false; tpWarm = false; eye0.copy(camera.position);
      swimPose(null);
      return;
    }
    if (!CREW.makeCharacter) { CREW.loadActors(); return; }
    const key = ME.b + hat();
    if (!ch || key !== sig) { if (ch) { ch.root.removeFromParent(); ch.dispose(); } ch = CREW.makeCharacter({ hat: hat(), seed: 7, body: ME.b, gear: 'none', outfit: CREWENV.outfit }); sig = key; inV = null; }
    if (ch.outfit !== CREWENV.outfit) ch.setOutfit(CREWENV.outfit);
    if (v !== inV) {
      ch.root.removeFromParent(); inV = v; tpOn = false;
      if (v) { v.root.add(ch.root); board = (v === heliModel && heli && !heli.landed) || (v === truckModel && truck && Math.abs(truck.v) > 1) ? 1 : 0; }   // already moving (the start flight): no climbing in
    }
    if (!v) {
      onFoot(dt);
      swimPose(swimming && tpOn && mode === 'walk' ? ch : null, dt, tpHz);
      return;
    }
    swimPose(null);
    ch.root.scale.setScalar(1);
    const argoRun = v === truckModel && driveKind === 'argo' && truck ? Math.min(1, Math.abs(truck.v) / 3) : 0;
    mud = Math.max(0, Math.min(1, mud + (argoRun * 0.06 - 0.004) * dt)); ch.setMud(mud);
    ch.root.visible = !(v === heliModel && typeof HCAM !== 'undefined' && HCAM.view === 'cockpit') && !(v === truckModel && mode === 'drive' && DCAM.view === 'cab');   // cockpit / driver cameras sit in my head
    board = Math.min(1, board + dt / 0.55);
    const P = CREW.boardPose(v, 0, board); ch.root.position.set(P.x, P.y, P.z); ch.root.rotation.set(0, P.yaw, 0);
    _chSit.sit = P.sit; _chSit.speed = board < 0.5 ? P.speed : 0; _chSit.ride = v === heliModel ? 'heli' : driveKind;
    ch.update(dt, _chSit);
  }
  // ---- third person on foot (walk / fly): the camera logic stays first-person; only the render steps back behind me ----
  function onFoot(dt) {
    if (!swimming) swimFirst = false;
    const want = (tp || (swimming && !swimFirst)) && (mode === 'walk' || mode === 'fly') && !!T && !SIM.on;
    if (!want) { if (ch.root.parent) ch.root.removeFromParent(); tpOn = false; tpWarm = false; eye0.copy(camera.position); return; }
    if (ch.root.parent !== scene) { scene.add(ch.root); eye0.copy(camera.position); tpSpd = tpHz = 0; }
    ch.root.visible = true; tpOn = true;
    const dx = camera.position.x - eye0.x, dz = camera.position.z - eye0.z, dy = camera.position.y - eye0.y, k = Math.min(1, dt * 6), q = Math.max(dt, 1e-3);
    tpHz += (Math.min(20, Math.hypot(dx, dz) / q) - tpHz) * k; tpSpd += (Math.min(40, Math.hypot(dx, dy / vex, dz) / q) - tpSpd) * k; eye0.copy(camera.position);
    camera.getWorldDirection(fw); const yaw = Math.atan2(fw.x, -fw.z);
    const ahead = mode === 'fly' ? Math.min(1.4, tpHz * 0.14) : 0;               // flying forward leans ahead; vertical hover stays centered
    ch.root.position.set(camera.position.x + Math.sin(yaw) * ahead, camera.position.y - EYE, camera.position.z - Math.cos(yaw) * ahead); ch.root.rotation.set(0, Math.PI - yaw, 0);
    _chFoot.speed = mode === 'fly' ? tpHz : JUMP.air ? 0 : tpHz;
    _chFoot.action = mode === 'fly' ? 'fly' : swimming ? 'swim' : PHOTOS.viewing ? 'photo' : TAPE.on && mode === 'walk' ? 'tape' : 'idle';
    ch.update(dt, _chFoot);
    // camera: behind and over the shoulder; right-drag swings it round me, and it eases back behind once I move
    if (performance.now() - tpInput > 1500 && tpHz > 0.5) { tpYaw *= Math.exp(-dt * 1.6); tpPitch *= Math.exp(-dt * 1.6); }
    // Same rig as the truck: the angles and the distance ease toward where the mouse put them, the camera swings on
    // that arc and always aims at me, so I stay in the middle of the screen.
    const pitch = Math.max(-0.1, Math.min(1.4, -Math.asin(Math.max(-1, Math.min(1, fw.y))) + tpPitch)), back = tpDist * (mode === 'fly' ? 1.8 : 1);
    if (!tpWarm) { sYaw = yaw + tpYaw; sPitch = pitch; sBack = back; tpWarm = true; }
    const ke = 1 - Math.exp(-dt * 12);
    sYaw += wrapPI(yaw + tpYaw - sYaw) * ke; sPitch += (pitch - sPitch) * ke; sBack += (back - sBack) * ke;
    look3.set(ch.root.position.x, ch.root.position.y + 1.35, ch.root.position.z);
    const hz = Math.cos(sPitch) * sBack;
    cam3.set(look3.x - Math.sin(sYaw) * hz, look3.y + Math.sin(sPitch) * sBack, look3.z + Math.cos(sYaw) * hz);
    const gC = groundY(cam3.x, cam3.z); if (isFinite(gC)) cam3.y = Math.max(cam3.y, gC * vex + 0.4);
  }
  let sYaw = 0, sPitch = 0, sBack = 0, inView = false;
  function tpBefore() { if (!tpOn || inView) return false; inView = true; tpP.copy(camera.position); tpQ.copy(camera.quaternion); camera.position.copy(cam3); camera.lookAt(look3); camera.updateMatrixWorld(); return true; }
  function fromView(fn) { const on = tpBefore(); try { return fn(); } finally { if (on) tpAfter(); } }
  // In third person the camera stays above me, so the look angle starts just below level.
  const clampLook = x => Math.max(-1.45, Math.min(tpOn ? 0.1 : 1.45, x));
  function tpAfter() { inView = false; camera.position.copy(tpP); camera.quaternion.copy(tpQ); camera.updateMatrixWorld(); }
  function setTP(v, quiet) {
    if (v && !tpOn) { const e = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(camera.quaternion); if (e.x > -0.2) { e.x = -0.2; camera.quaternion.setFromEuler(e); } }   // look slightly down on me, like the truck camera
    if (swimming) swimFirst = !v; tp = v; try { localStorage.setItem('sw.tp', v ? '1' : '0'); } catch (e) {} document.querySelectorAll('#tpSeg button').forEach(b => b.classList.toggle('on', (b.dataset.v === '1') === tp)); if (!quiet) toast(tp ? 'Third person' : 'First person', 1200); kick(); }
  addEventListener('keydown', e => { if (e.code !== 'KeyV' || e.repeat || e.target.closest?.('input,textarea,select') || !(mode === 'walk' || mode === 'fly')) return; setTP(!tpOn); });
  // ---- the Crew panel: character, gear, camera on foot, vehicles and paint ----
  const PAL = { truck: ['#f1f2ee', '#b9c0c4', '#24292d', '#c8332b', '#2f6fb3', '#3f6b3a'], argo: ['#5c625f', '#4f5b3a', '#c8332b', '#f2c300', '#2f6fb3', '#24292d'], heli: ['#d8453c', '#f1f2ee', '#f2c300', '#2f6fb3', '#ff7a1a', '#2b3136'] };
  const grid = (id, opts, cur, cols) => `<div class="cgrid" id="${id}" role="group" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">${opts.map(([v, l]) => `<button type="button" data-v="${v}" class="${String(v) === String(cur) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const pc = $('p_crew');
  pc.insertAdjacentHTML('beforeend', `
    <div class="crow2"><span class="clab">Character</span>${grid('meBody', [['m', 'Male'], ['f', 'Female']], ME.b, 2)}</div>
    <div class="crow2"><span class="clab">View <kbd>V</kbd></span>${grid('tpSeg', [[0, '1st person'], [1, '3rd person']], tp ? 1 : 0, 2)}</div>
    <div class="clab">Vehicles</div>
    <div class="crow2"><span class="clab">Truck tows</span>${grid('meTow', [[1, 'Argo trailer'], [0, 'Nothing']], ME.tow ? 1 : 0, 2)}</div>
    <div class="crow2"><span class="clab">Heli sling</span>${grid('meSling', [['none', 'None'], ['cargo', 'Cargo net']], ME.sling, 2)}</div>
    ${[['truck', 'Truck'], ['argo', 'Argo'], ['heli', 'Heli']].map(([k, l]) => `<div class="cveh"><button type="button" class="cgo${k === 'heli' ? '' : ''}" data-go="${k}" title="${k === 'heli' ? 'Fly the helicopter' : 'Drive the ' + l}">${l}</button><div class="paintSw" data-k="${k}">${PAL[k].map(h => `<button type="button" data-h="${h}" style="background:${h}" aria-label="${l} paint ${h}" class="${h === ME.paint[k] ? 'on' : ''}"></button>`).join('')}</div></div>`).join('')}
    <div class="cnote">Saved in this browser.</div>`);
  const mark = (id, v) => document.querySelectorAll(`#${id} button`).forEach(b => b.classList.toggle('on', b.dataset.v === String(v)));
  $('meBody').onclick = e => { const b = e.target.closest('button'); if (!b) return; b.blur(); ME.b = b.dataset.v; mark('meBody', ME.b); saveMe(); MP.force?.(); };
  $('meTow').onclick = e => { const b = e.target.closest('button'); if (!b) return; b.blur(); TOW.set(b.dataset.v === '1'); mark('meTow', ME.tow ? 1 : 0); };
  $('meTow').style.flex = '1';
  $('meSling').onclick = e => { const b = e.target.closest('button'); if (!b) return; b.blur(); if (SLING) SLING.setKind(b.dataset.v); mark('meSling', ME.sling); };
  $('meSling').style.flex = '1';
  $('tpSeg').onclick = e => { const b = e.target.closest('button'); if (b) { b.blur(); setTP(b.dataset.v === '1'); } };
  pc.addEventListener('click', e => {
    const go = e.target.closest('[data-go]');
    if (go) { go.blur(); const k = go.dataset.go; if (!T) return toast('Load an area first', 1500); if (k === 'heli') setMode('heli'); else { if (k !== driveKind) setVehicle(k, true); setMode('drive'); } LAYOUT.close?.(); return; }
    const b = e.target.closest('.paintSw button'), w = e.target.closest('.paintSw'); if (!b || !w) return; b.blur();
    const k = w.dataset.k; ME.paint[k] = b.dataset.h; saveMe(); w.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    if (k === 'heli') heliModel?.setPaint(b.dataset.h); else if (k === driveKind) truckModel?.setPaint(b.dataset.h);
    if (k === 'argo') TOW.setArgoPaint(b.dataset.h);
    MP.force?.(); kick();
  });
  function setVehicle(kind, quiet) {
    if (kind === 'truck' && TOW.parked && !TOW.busy) return TOW.finishLoad();
    ME.veh = kind; saveMe();
    const old = truck; buildTruckModel(kind); inV = null;
    if (old && old.T === T) { set_truck(spawnTruck(old.pos.x, old.pos.z, old.yaw)); if (truck) { truck.T = T; poseTruck(truck); } }
    markModes(); if (mode === 'drive') { $('readTitle').textContent = kind === 'argo' ? 'Argo' : 'Truck'; if (PAD.idx == null) $('help').innerHTML = HELP[kind === 'argo' ? 'argo' : 'drive']; }
    if (!quiet) toast(kind === 'argo' ? 'Argo 8×8: slower, turns tight, climbs anything' : 'Pickup truck', 1800); MP.force?.(); kick();
  }
  // ---- third person: wheel zoom, right-drag to orbit around me (eases back behind when I move) ----
  let tpDist = 4.2, tpYaw = 0, tpPitch = 0, tpDrag = null, tpInput = 0;
  window.TPCAM = { on: () => tpOn, toggle: () => setTP(!tpOn), zoom: k => { tpDist = Math.min(30, Math.max(1.6, tpDist * k)); tpInput = performance.now(); kick(); } };   // touch: View button and pinch
  const cv = renderer.domElement, onFootTP = () => tpOn && (mode === 'walk' || mode === 'fly') && !!T;
  // Wheel: out from my eyes to behind me and further back, in again to my eyes. While the mouse is captured the
  // browser sends the wheel to the page, not the 3D view, so listen on the document.
  document.addEventListener('wheel', e => {
    if ((e.target !== cv && !plc.isLocked) || !T || SIM.on || e.ctrlKey || !(mode === 'walk' || mode === 'fly') || document.body.classList.contains('bigmap') || !e.deltaY) return;
    e.preventDefault();
    const k = Math.exp(Math.max(-1, Math.min(1, e.deltaY / 100)) * 0.12);
    if (tpOn) { if (k < 1 && tpDist * k < 1.8) setTP(false, true); else tpDist = Math.min(30, Math.max(1.8, tpDist * k)); }
    else if (k > 1) { tpDist = 2; setTP(true, true); }
    tpInput = performance.now(); kick();
  }, { passive: false });
  cv.addEventListener('contextmenu', e => { if (onFootTP()) e.preventDefault(); });
  cv.addEventListener('pointerdown', e => { if (e.button === 2 && onFootTP()) { tpDrag = [e.clientX, e.clientY]; e.preventDefault(); } });
  addEventListener('pointerup', e => { if (e.button === 2) tpDrag = null; });
  addEventListener('pointercancel', () => { tpDrag = null; });
  addEventListener('blur', () => { tpDrag = null; });
  addEventListener('pointermove', e => { if (!tpDrag) return; tpYaw -= (e.clientX - tpDrag[0]) * 0.006; tpPitch = Math.max(-0.5, Math.min(1.2, tpPitch + (e.clientY - tpDrag[1]) * 0.004)); tpDrag = [e.clientX, e.clientY]; tpInput = performance.now(); kick(); });
  function pinAnim() { if (tpOn && ch) ch.dropPin(() => {}); }
  // ---- heli panel: refresh the glass cockpit ~10× a second while flying ----
  let panT = 0;
  function heliPanel(dt) {
    if (mode !== 'heli' || !heli || !heliModel || (HCAM.view !== 'cockpit' && HCAM.view !== 'pilot') || (panT -= dt) > 0) return; panT = 0.1;
    const s = heli, kt = Math.hypot(s.vel.x, s.vel.z) * 1.944, g = groundY(s.pos.x, s.pos.z), alt = s.pos.y - HELI.skidH;
    heliModel.parts.panel.draw({ pitch: s.pitch, roll: s.roll, kt, alt: alt + T.z0, agl: isFinite(g) ? alt - g : 0, hdg: s.yaw * 180 / Math.PI, vs: s.vel.y,
      nr: Math.round(s.rpm * 100), rpm: s.rpm, landed: s.landed, slope: s.skidSlope, tq: Math.min(110, 18 + kt * 0.45 + Math.max(0, s.vel.y) * 6), E: s.pos.x + T.cx, N: T.cy - s.pos.z });
  }
  return { frame, profile, setVehicle, tpBefore, tpAfter, fromView, clampLook, get behind() { return tpOn; }, setTP, pinAnim, get tp() { return tp; }, get ch() { return ch; } };
})();

export { TOW, MYCREW };
