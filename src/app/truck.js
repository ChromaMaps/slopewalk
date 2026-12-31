import 'sw/view';   // keeps the start-up order: this file runs right after view.js
import * as THREE from 'three';
import { CREW } from '../crew.js';
import { $, TOUCH, toast, renderer, scene, SKY, camera, orbit, kick, T, mode, vex } from 'sw/core';
import { heightAt, gradAt } from 'sw/load-terrain';
import { setMode, keys } from 'sw/view';
import { set_heli, heliGroup, heliShadow, wrapPI, HCAM, setHeliView, HELIFX, apStop, apUI } from 'sw/heli';
import { AUTO } from 'sw/autoload';
import { TP } from 'sw/gamepad-touch';
import { TOD } from 'sw/sky';
import { TOW } from 'sw/tow-crew';
import { HEADTRACK } from 'sw/start';

// ======================================================================
//  TRUCK — Phase 1: physics, model, third-person chase camera, controls
// ======================================================================
// Units: metres, kg, seconds. Physics runs on true elevations (vertical exaggeration is 1× while driving).
// Truck frame: origin at centre of gravity, forward = local −Z, right = +X, up = +Y.
// ======================================================================
//  CREW — voxel field crew and vehicles (the same code as the crew lab). Characters for everyone in the room,
//  your own driver / pilot, and the truck, Argo and helicopter models.
// ======================================================================
// CREW module extracted to ./src/crew.js
const PAINT0 = { truck: '#f1f2ee', heli: '#d8453c', argo: '#5c625f' };
const ME = (() => {                                       // my crew member and vehicles (kept in this browser only)
  let o = {}; try { o = JSON.parse(localStorage.getItem('sw.crew') || '{}') || {}; } catch (e) {}
  return { b: o.b === 'f' ? 'f' : 'm', g: ['camera', 'clipboard', 'pack'].includes(o.g) ? o.g : 'none', veh: o.veh === 'argo' ? 'argo' : 'truck', tow: o.tow !== false, sling: o.sling === 'cargo' ? 'cargo' : 'none', paint: Object.assign({}, PAINT0, o.paint || {}) };
})();
const saveMe = () => { try { localStorage.setItem('sw.crew', JSON.stringify(ME)); } catch (e) {} };
const CREWENV = { outfit: 'none', rain: false };          // what everyone wears: rain jackets in the rain, parkas on winter dates

const TRK = {
  mass: 3000, wheelbase: 3.7, track: 1.75, cgH: 0.9,       // ¾-ton pickup (F-250 class)
  wheelR: 0.42, restLen: 0.5, sag: 0.12, bump: 0.36,         // suspension geometry
  mu: 0.65, crr: 0.03, cdA: 1.6,                             // dry gravel/dirt; drag area
  fMax: 11000, pMax: 220000, vMax: 28, vRev: 5,              // 4H: 11 kN at the wheels, 220 kW, 100 km/h
  steerMax: 0.47, steerRate: 2.0,                            // ≈27° lock → ~7.5 m turning radius; rad/s
  hz: 120,                                                   // fixed physics rate
};
TRK.k = TRK.mass * 9.81 / 4 / TRK.sag;                       // spring rate for 0.12 m static sag
TRK.c = 2 * 0.38 * Math.sqrt(TRK.k * TRK.mass / 4);          // ~0.38 damping ratio
TRK.Ip = TRK.mass * (5.9 ** 2 + 1.9 ** 2) / 12;              // pitch inertia (box approx.)
TRK.Ir = TRK.mass * (2.0 ** 2 + 1.9 ** 2) / 12;              // roll inertia
TRK.attachY = -TRK.cgH + TRK.wheelR + TRK.restLen - TRK.sag; // suspension top, in body frame
const WHEELS = [                                             // FL, FR, RL, RR
  new THREE.Vector3(-TRK.track / 2, TRK.attachY, -TRK.wheelbase / 2),
  new THREE.Vector3( TRK.track / 2, TRK.attachY, -TRK.wheelbase / 2),
  new THREE.Vector3(-TRK.track / 2, TRK.attachY,  TRK.wheelbase / 2),
  new THREE.Vector3( TRK.track / 2, TRK.attachY,  TRK.wheelbase / 2),
];
// the Argo shares the truck's physics with its own numbers: lighter, slower, tighter turning, softer short suspension
const TRUCK_P = { ...TRK };
const ARGO_P = { mass: 1100, wheelbase: 1.9, track: 1.44, cgH: 0.6, wheelR: 0.28, restLen: 0.32, sag: 0.07, bump: 0.22, mu: 0.85, crr: 0.055, cdA: 1.0, fMax: 7400, pMax: 52000, vMax: 12, vRev: 4, steerMax: 0.68, steerRate: 2.8 };
let driveKind = 'truck';
function setTrkParams(kind) {
  driveKind = kind === 'argo' ? 'argo' : 'truck';
  Object.assign(TRK, driveKind === 'argo' ? ARGO_P : TRUCK_P);
  const [len, wid, w2] = driveKind === 'argo' ? [3.3, 1.4, 1.6] : [5.9, 1.9, 2.0];
  TRK.k = TRK.mass * 9.81 / 4 / TRK.sag; TRK.c = 2 * 0.38 * Math.sqrt(TRK.k * TRK.mass / 4);
  TRK.Ip = TRK.mass * (len ** 2 + wid ** 2) / 12; TRK.Ir = TRK.mass * (w2 ** 2 + wid ** 2) / 12;
  TRK.attachY = -TRK.cgH + TRK.wheelR + TRK.restLen - TRK.sag;
  WHEELS.forEach((w, i) => w.set((i % 2 ? 1 : -1) * TRK.track / 2, TRK.attachY, (i < 2 ? -1 : 1) * TRK.wheelbase / 2));
}
const G = 9.81;
let truck = null;            // physics state for the current terrain, or null
let driveVexSaved = null;

// ---------- model ----------
const truckGroup = new THREE.Group();
truckGroup.visible = false;
scene.add(truckGroup);
const wheelSteer = [], wheelSpin = [];
let truckModel = null;
function buildTruckModel(kind) {                         // voxel pickup or Argo; wheels sit in the body frame where the suspension poses them
  if (truckModel) { truckGroup.remove(truckModel.root); if (truckModel.dispose) truckModel.dispose(); truckModel = null; }
  setTrkParams(kind);
  if (!CREW.makeTruck || !CREW.makeArgo) return;
  truckModel = driveKind === 'argo' ? CREW.makeArgo({ paint: ME.paint.argo }) : CREW.makeTruck({ paint: ME.paint.truck });
  wheelSteer.length = 0; wheelSpin.length = 0;
  if (driveKind === 'argo') for (let i = 0; i < 4; i++) { const st = new THREE.Group(), sp = new THREE.Group(); st.add(sp); truckModel.root.add(st); wheelSteer.push(st); wheelSpin.push(sp); }   // the tracks run by speed
  else { wheelSteer.push(...truckModel.parts.steer); wheelSpin.push(...truckModel.parts.spin); }
  truckGroup.add(truckModel.root);
  if (truckModel.parts.glass && DCAM) truckModel.parts.glass.opacity = DCAM.view === 'cab' ? 0.06 : 0.3;
}
setTrkParams(ME.veh);
// soft ground shadow under the truck (helps judge height and slope)
const shadowTex = (() => {
  const c = document.createElement('canvas'); c.width = 64; c.height = 128;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 64, 4, 32, 64, 62);
  gr.addColorStop(0, 'rgba(0,0,0,0.55)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.save(); g.scale(1, 2); g.beginPath(); g.arc(32, 32, 31, 0, 7); g.restore(); g.fill();
  return new THREE.CanvasTexture(c);
})();
const truckShadow = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 6.6), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
truckShadow.rotation.x = -Math.PI / 2; truckShadow.visible = false; truckShadow.renderOrder = 1;
scene.add(truckShadow);

// ---------- helpers ----------
const tq = new THREE.Quaternion(), tqi = new THREE.Quaternion(), te = new THREE.Euler(0, 0, 0, 'YXZ');
const tv = new THREE.Vector3(), tf = new THREE.Vector3(), tr = new THREE.Vector3();
const groundY = (x, z) => heightAt(x + T.cx, T.cy - z) - T.z0;           // world-space ground height (vex = 1)
function bodyQuat(s, out) { te.set(s.pitch, -s.yaw, s.roll, 'YXZ'); return out.setFromEuler(te); }

function spawnTruck(x, z, yaw) {
  let g = groundY(x, z);
  if (!isFinite(g)) { x = 0; z = 0; g = groundY(0, 0); if (!isFinite(g)) return null; }
  // start already sitting on the slope: pitch/roll from the ground under the wheels
  const fx = Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = Math.sin(yaw), L = TRK.wheelbase, W = TRK.track;
  const hF = groundY(x + fx * L / 2, z + fz * L / 2), hB = groundY(x - fx * L / 2, z - fz * L / 2);
  const hR = groundY(x + rx * W / 2, z + rz * W / 2), hL = groundY(x - rx * W / 2, z - rz * W / 2);
  const pitch = isFinite(hF - hB) ? Math.atan2(hF - hB, L) : 0, roll = isFinite(hR - hL) ? Math.atan2(hR - hL, W) : 0;
  return { pos: new THREE.Vector3(x, g + TRK.cgH + 0.05, z), vy: 0, yaw, pitch, roll, wp: 0, wr: 0, v: 0, steer: 0,
           spin: 0, comp: [TRK.sag, TRK.sag, TRK.sag, TRK.sag], contact: [true, true, true, true], N: TRK.mass * G, Nf: TRK.mass * G * Math.cos(pitch),
           acc: 0, wheelspin: false, airborne: false, blocked: false, rolled: false };
}

// ---------- physics step ----------
function stepTruck(s, h, inp) {
  const q = bodyQuat(s, tq); tqi.copy(q).invert();
  let Fy = 0, tauX = 0, tauZ = 0, N = 0, contacts = 0;
  for (let i = 0; i < 4; i++) {
    tv.copy(WHEELS[i]).applyQuaternion(q).add(s.pos);                     // suspension top, world
    const g = groundY(tv.x, tv.z);
    let F = 0, x = -1;
    if (isFinite(g)) {
      x = TRK.restLen - (tv.y - (g + TRK.wheelR));                       // compression (vertical approx.)
      if (x > 0) {
        const xd = (x - Math.max(0, s.comp[i])) / h;
        F = TRK.k * x + TRK.c * xd * (xd < 0 ? 1.8 : 1);                  // shocks resist rebound more than bump
        if (x > TRK.bump) F += 10 * TRK.k * (x - TRK.bump) + 3 * TRK.c * Math.max(0, xd);   // damped bump stop
        F = Math.max(0, F);
      }
    }
    s.comp[i] = x; s.contact[i] = x > 0;
    if (F > 0) {
      contacts++; N += F; Fy += F;
      tf.set(0, F, 0).applyQuaternion(tqi);                              // force in body frame
      const r = WHEELS[i];                                               // torque = r × F (body frame)
      tauX += r.y * tf.z - r.z * tf.y;
      tauZ += r.x * tf.y - r.y * tf.x;
    }
  }
  // heave, pitch, roll
  s.vy += (Fy / TRK.mass - G) * h;
  s.wp += (tauX / TRK.Ip - 1.2 * s.wp) * h;
  s.wr += (tauZ / TRK.Ir - 1.2 * s.wr) * h;
  s.pitch += s.wp * h; s.roll += s.wr * h;
  s.pos.y += s.vy * h;
  s.N = N; s.airborne = contacts === 0;
  s.Nf += (N - s.Nf) * Math.min(1, h * 20);                                // ~50 ms low-pass of tyre load

  // steering: speed-sensitive Ackermann lock (nimble UTV/quad feel for Argo, heavier for truck)
  const target = inp.steer * TRK.steerMax / (1 + Math.abs(s.v) / (driveKind === 'argo' ? 10 : 15));
  const sRate = TRK.steerRate;
  s.steer += Math.max(-sRate * h, Math.min(sRate * h, target - s.steer));

  // longitudinal forces along the body (4×4: all wheels drive)
  const v = s.v, sgn = Math.sign(v), grip = TRK.mu * (s.airborne ? 0 : s.Nf);
  let Fdrive = 0, Fbrake = 0;
  s.wheelspin = false;
  if (!s.airborne) {
    if (inp.throttle > 0 && v > -0.3) {
      Fdrive = v < TRK.vMax ? inp.throttle * Math.min(TRK.fMax, TRK.pMax / Math.max(Math.abs(v), 1)) : 0;
    } else if (inp.brake > 0 && v <= 0.4 && inp.throttle === 0) {        // brake held at standstill = reverse
      Fdrive = v > -TRK.vRev ? -inp.brake * TRK.fMax * 0.6 : 0;
    }
    if (Math.abs(Fdrive) > grip) { s.wheelspin = true; Fdrive = Math.sign(Fdrive) * grip; }
    if (inp.brake > 0 && v > 0.4) Fbrake = -inp.brake * grip;
    if (inp.throttle > 0 && v < -0.3) Fbrake = inp.throttle * grip;     // gas while rolling back = brake
    if (inp.handbrake) Fbrake = -sgn * grip * 0.8;
  }
  const mT = TOW.load(), MT = TRK.mass + mT;                                // towing: trailer + Argo ≈ 1.7 t more to pull up hills and get rolling
  if (mT && Fdrive > 0 && v > 25) Fdrive = 0;                              // 90 km/h towing limit
  if (TOW.jacked && v < -0.2) Fbrake = grip;                               // jackknifed: can't keep backing up
  const Fgrav = -MT * G * Math.sin(s.pitch);                               // nose-up slope pulls back
  const Frr = s.airborne ? 0 : -sgn * (TRK.crr * N + 0.015 * mT * G);
  const Fdrag = -0.6 * (TRK.cdA + (mT ? 1.2 : 0)) * v * Math.abs(v);
  let vNew = v + (Fdrive + Fgrav + Frr + Fdrag) / MT * h;
  // brakes can stop the truck but never push it backwards (the trailer's surge brakes take most of their own weight)
  if (Fbrake) { const dv = Fbrake * (1 + 0.55 * mT / TRK.mass) / MT * h; vNew = Math.abs(dv) >= Math.abs(vNew) && Math.sign(dv) !== Math.sign(vNew) ? 0 : vNew + dv; }
  // parked: no input and the slope is within grip → hold still (automatic park brake)
  if (!s.airborne && Math.abs(vNew) < 0.05 && !inp.throttle && !inp.brake && Math.abs(Fgrav) < grip * (1 + mT / TRK.mass)) vNew = 0;
  s.acc = (vNew - v) / h; s.v = vNew;

  // yaw: Ackermann steering (tight UTV/quad turning radius for Argo, longer wheelbase for truck)
  const vh = s.v * Math.cos(s.pitch);
  if (!s.airborne) s.yaw += vh * Math.tan(s.steer) / TRK.wheelbase * h;

  // move; stop at no-data / loaded-area edge (check ahead of the bumper)
  const fx = Math.sin(s.yaw), fz = -Math.cos(s.yaw);
  const nx = s.pos.x + fx * vh * h, nz = s.pos.z + fz * vh * h, look = 3.2 * Math.sign(vh || 1);
  s.blocked = !isFinite(groundY(nx + fx * look, nz + fz * look));
  if (s.blocked) { s.v = 0; } else { s.pos.x = nx; s.pos.z = nz; }

  // never sink through the ground (e.g. after a big drop)
  const gc = groundY(s.pos.x, s.pos.z);
  if (isFinite(gc) && s.pos.y < gc + 0.35) { s.pos.y = gc + 0.35; if (s.vy < 0) s.vy = 0; }
  s.spin += s.v / TRK.wheelR * h;
  if (Math.abs(s.roll) > 1.15 || Math.abs(s.pitch) > 1.15) s.rolled = true;
}

// ---------- pose the model ----------
function poseTruck(s) {
  truckGroup.visible = !TOW.hideActive;
  truckShadow.scale.set(driveKind === 'argo' ? 0.8 : 1, driveKind === 'argo' ? 0.6 : 1, 1);
  const vScale = mode === 'drive' ? 1 : vex;                              // parked truck follows exaggerated terrain
  const g = groundY(s.pos.x, s.pos.z);
  truckGroup.position.set(s.pos.x, isFinite(g) ? (s.pos.y - g) + g * vScale : s.pos.y, s.pos.z);
  bodyQuat(s, truckGroup.quaternion);
  if (wheelSteer.length === 4) for (let i = 0; i < 4; i++) {
    const len = TRK.restLen - Math.min(TRK.bump + 0.05, Math.max(-0.05, s.comp[i] > 0 ? s.comp[i] : -0.05));
    wheelSteer[i].position.y = TRK.attachY - len;
    wheelSteer[i].rotation.y = i < 2 ? -s.steer : 0;
    wheelSpin[i].rotation.x = -s.spin;
  }
  if (isFinite(g)) {
    truckShadow.visible = true;
    truckShadow.position.set(s.pos.x, g * vScale + 0.06, s.pos.z);
    truckShadow.rotation.set(-Math.PI / 2, 0, s.yaw);
    const air = Math.max(0, s.pos.y - g - TRK.cgH);
    truckShadow.material.opacity = Math.max(0.15, 1 - air / 6);
  }
}

// ---------- third-person camera ----------
var DCAM = { yawOff: 0, pitch: 0.3, dist: 13, view: 'chase', lastInput: 0, look: new THREE.Vector3() };
function towCam() { if (DCAM.view !== 'cab' && ME.tow && driveKind === 'truck') { DCAM.dist = Math.max(DCAM.dist, DCAM.view === 'high' ? 40 : 21); DCAM.pitch = Math.max(DCAM.pitch, DCAM.view === 'high' ? 0.9 : 0.34); } }   // towing: back far enough to see truck and trailer
const DCAM_VIEWS = { chase: { pitch: 0.3, dist: 13 }, high: { pitch: 0.9, dist: 34 }, cab: { pitch: 0.06, dist: 0 } };
function cycleDriveCam() {
  if (mode === 'heli') { const o = HCAM.order; return setHeliView(o[(o.indexOf(HCAM.view) + 1) % o.length]); }
  DCAM.view = DCAM.view === 'chase' ? 'cab' : DCAM.view === 'cab' ? 'high' : 'chase';
  Object.assign(DCAM, DCAM_VIEWS[DCAM.view]); DCAM.yawOff = 0; towCam();
  if (truckModel && truckModel.parts.glass) truckModel.parts.glass.opacity = DCAM.view === 'cab' ? 0.06 : 0.3;
  camera.near = DCAM.view === 'cab' ? 0.05 : 0.3; camera.updateProjectionMatrix();
}
const CAB_EYE = new THREE.Vector3(), _cq = new THREE.Quaternion(), _cq2 = new THREE.Quaternion(), _ce = new THREE.Euler(0, 0, 0, 'YXZ');
function driveCamera(s, h, snap) {
  if (DCAM.view === 'cab' && truckModel) {                         // driver's seat: eyes over the wheel / Argo hood; drag looks around the cab
    truckGroup.updateMatrixWorld();
    const htOn = HEADTRACK && HEADTRACK.streaming;
    const st = truckModel.seats[0].p, isArgo = driveKind === 'argo';
    CAB_EYE.set(st.x + (htOn ? HEADTRACK.tx : 0), st.y + (isArgo ? 0.86 : 0.92) + (htOn ? HEADTRACK.ty : 0), st.z + (isArgo ? 0.08 : -0.04) + (htOn ? HEADTRACK.tz : 0));
    truckGroup.localToWorld(CAB_EYE); camera.position.copy(CAB_EYE);
    const basePitch = isArgo ? 0.16 : 0.06;
    if (!htOn && performance.now() - DCAM.lastInput > 2500) { DCAM.yawOff *= Math.exp(-h * 2); DCAM.pitch += (basePitch - DCAM.pitch) * (1 - Math.exp(-h * 2)); }
    bodyQuat(s, _cq);
    _ce.set(-DCAM.pitch + (htOn ? HEADTRACK.pitch : 0), -DCAM.yawOff + (htOn ? HEADTRACK.yaw : 0), htOn ? HEADTRACK.roll : 0, 'YXZ');
    camera.quaternion.copy(_cq).multiply(_cq2.setFromEuler(_ce));
    return;
  }
  // drift back behind the truck after ~1.5 s without camera input while moving
  if (!(HEADTRACK && HEADTRACK.streaming) && performance.now() - DCAM.lastInput > 1500 && Math.abs(s.v) > 1.5) DCAM.yawOff *= Math.exp(-h * 1.5);
  // panning: the view angles ease toward where the mouse put them, and the camera swings round on that arc
  // (instead of cutting a straight line toward it), so dragging round the truck glides
  const ke = snap ? 1 : 1 - Math.exp(-h * 12);
  if (snap || DCAM.sYaw == null) { DCAM.sYaw = DCAM.yawOff; DCAM.sPitch = DCAM.pitch; DCAM.sDist = DCAM.dist; }
  DCAM.sYaw += wrapPI(DCAM.yawOff - DCAM.sYaw) * ke; DCAM.sPitch += (DCAM.pitch - DCAM.sPitch) * ke; DCAM.sDist += (DCAM.dist - DCAM.sDist) * ke;
  if (snap || DCAM.tYaw == null) DCAM.tYaw = s.yaw; DCAM.tYaw += wrapPI(s.yaw - DCAM.tYaw) * (snap ? 1 : 1 - Math.exp(-h * 7));   // the truck's heading, minus the bumps
  const a = DCAM.tYaw + DCAM.sYaw, back = Math.cos(DCAM.sPitch) * DCAM.sDist;
  tv.set(s.pos.x - Math.sin(a) * back, s.pos.y + 1.0 + Math.sin(DCAM.sPitch) * DCAM.sDist, s.pos.z + Math.cos(a) * back);
  const g = groundY(tv.x, tv.z);
  if (isFinite(g)) tv.y = Math.max(tv.y, g + 1.6);                         // never below the ground
  // follow the truck's position closely; the angles above already carry the smoothing
  DCAM.fp = DCAM.fp || new THREE.Vector3(); if (snap || !DCAM.fpOn) { DCAM.fp.copy(s.pos); DCAM.fpOn = true; } DCAM.fp.lerp(s.pos, snap ? 1 : 1 - Math.exp(-h * 9));
  tv.x += DCAM.fp.x - s.pos.x; tv.z += DCAM.fp.z - s.pos.z;
  camera.position.copy(tv);
  tr.set(s.pos.x, s.pos.y + 1.1, s.pos.z);
  DCAM.look.lerp(tr, snap ? 1 : 1 - Math.exp(-h * 10));
  camera.lookAt(DCAM.look);
  if (HEADTRACK && HEADTRACK.streaming) HEADTRACK.applyQuat(camera.quaternion, 0.7);
}
// mouse: drag to look around the truck, wheel to zoom
let dDrag = null;
renderer.domElement.addEventListener('pointerdown', e => { if ((mode === 'drive' || mode === 'heli') && e.button === 0) dDrag = [e.clientX, e.clientY]; });
addEventListener('pointerup', () => { dDrag = null; });
addEventListener('pointercancel', () => { dDrag = null; });
addEventListener('pointermove', e => {
  if (!dDrag || (mode !== 'drive' && mode !== 'heli')) return;
  DCAM.yawOff -= (e.clientX - dDrag[0]) * 0.006;
  const pMin = mode === 'heli' && HCAM.view === 'cockpit' ? -0.7 : mode === 'heli' && HCAM.view === 'pilot' ? -0.4 : mode === 'drive' && DCAM.view === 'cab' ? -0.6 : 0.04;
  DCAM.pitch = Math.min(1.4, Math.max(pMin, DCAM.pitch + (e.clientY - dDrag[1]) * 0.005));
  dDrag = [e.clientX, e.clientY]; DCAM.lastInput = performance.now();
});
renderer.domElement.addEventListener('wheel', e => {
  if (mode !== 'drive' && mode !== 'heli') return;
  e.preventDefault();
  const pv = mode === 'heli' && HCAM.view === 'pilot';
  DCAM.dist = Math.min(pv ? 6 : mode === 'heli' ? 200 : 80, Math.max(pv ? 1.4 : 6, DCAM.dist * (e.deltaY > 0 ? 1.12 : 1 / 1.12)));
}, { passive: false });

// ---------- enter / leave ----------
function enterDrive(prev, at) {
  if (!truckModel) {
    if (CREW.makeTruck) buildTruckModel(driveKind);
    else Promise.all([CREW.loadGround(), CREW.loadActors()]).then(() => { if (!truckModel) buildTruckModel(driveKind); if (truck) poseTruck(truck); kick(); });
  }
  if (vex !== 1) { driveVexSaved = vex; $('vex').value = 1; $('vex').oninput({ target: $('vex'), internal: true }); toast('Vertical exaggeration set to 1× while driving', 2500); }
  camera.near = DCAM.view === 'cab' ? 0.05 : 0.3; camera.far = 8000; camera.updateProjectionMatrix();
  if (truckModel && truckModel.parts.glass) truckModel.parts.glass.opacity = DCAM.view === 'cab' ? 0.06 : 0.3;
  const spanF = Math.max(T.x1 - T.x0, T.y1 - T.y0);
  scene.fog = new THREE.Fog(SKY, Math.max(1200, spanF * 1.5), Math.max(6000, spanF * 5)); TOD.fogFix();
  if (!truck || truck.T !== T || truck.rolled) {
    let x, z, yaw;
    camera.getWorldDirection(tf);
    yaw = Math.atan2(tf.x, -tf.z);
    if (at) { x = at.x; z = at.z; }
    else if (prev === 'orbit') { x = orbit.target.x; z = orbit.target.z; }
    else { x = camera.position.x + tf.x * 6; z = camera.position.z + tf.z * 6; }
    truck = spawnTruck(x, z, yaw);
    if (!truck) { toast('No ground here to place the truck.'); setMode('orbit'); return; }
    truck.T = T;
  }
  Object.assign(DCAM, DCAM_VIEWS[DCAM.view]); DCAM.yawOff = 0; towCam();
  lastDriveSig = '';
  poseTruck(truck); driveCamera(truck, 0, true);
}
function leaveDrive(next) {
  if (driveVexSaved != null) { $('vex').value = driveVexSaved; driveVexSaved = null; $('vex').oninput({ target: $('vex'), internal: true }); }
  if (!truck) return;
  truck.v = 0;                                                             // parks where you left it
  if (next === 'walk' || next === 'fly') {                                 // step out on the driver's side
    const rx = Math.cos(truck.yaw), rz = Math.sin(truck.yaw);
    camera.position.set(truck.pos.x - rx * 2.4, 0, truck.pos.z - rz * 2.4);
    if (!isFinite(groundY(camera.position.x, camera.position.z))) camera.position.set(truck.pos.x, 0, truck.pos.z);
    te.set(0, -truck.yaw, 0, 'YXZ'); camera.quaternion.setFromEuler(te);
  } else if (next === 'orbit') {
    orbit.target.set(truck.pos.x, (truck.pos.y - TRK.cgH) * vex, truck.pos.z);
  }
  poseTruck(truck);
}
function onNewTerrainForTruck() { truck = null; truckGroup.visible = false; truckShadow.visible = false; set_heli(null); heliGroup.visible = false; heliShadow.visible = false; HELIFX.hide(); apStop(true); apUI.invalidate(); }
const nearTruck = (d = 8) => truck && truck.T === T && Math.hypot(camera.position.x - truck.pos.x, camera.position.z - truck.pos.z) < d;

// ---------- per frame ----------
let driveAcc = 0, lastDriveSig = '';
const _driveInp = { throttle: 0, brake: 0, steer: 0, handbrake: false };
function driveFrame(dt, p) {
  const s = truck; if (!s) return;
  const inp = _driveInp;
  inp.throttle = Math.max(keys.KeyW || keys.ArrowUp ? 1 : 0, p ? p.rt : 0, TOUCH && TP.ly < -0.15 ? -TP.ly : 0);   // phones: push the stick up to go
  inp.brake = Math.max(keys.KeyS || keys.ArrowDown ? 1 : 0, p ? p.lt : 0, TOUCH && TP.ly > 0.15 ? TP.ly : 0);      // …and down to brake, then reverse
  inp.steer = Math.max(-1, Math.min(1, (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0) + (p ? p.lx : 0)));
  inp.handbrake = !!(keys.Space || (p && p.down(1)));
  if (s.rolled) { inp.throttle = inp.brake = 0; }
  if (TOW.busy) { inp.throttle = inp.brake = inp.steer = 0; inp.handbrake = true; }
  if (p && (p.rx || p.ry)) {                                               // right stick: look around the truck
    DCAM.yawOff -= p.rx * dt * 2.2; DCAM.pitch = Math.min(1.4, Math.max(0.04, DCAM.pitch + p.ry * dt * 1.3));
    DCAM.lastInput = performance.now();
  }
  const h = 1 / TRK.hz;
  driveAcc = Math.min(driveAcc + dt, 0.1);
  while (driveAcc >= h) { stepTruck(s, h, inp); driveAcc -= h; }
  poseTruck(s);
  driveCamera(s, dt, false);
  // A2: near the edge and heading out → auto-load the next area; nose against nodata → try the area beyond
  const fx = Math.sin(s.yaw), fz = -Math.cos(s.yaw), vh = s.v * Math.cos(s.pitch);
  if (Math.abs(vh) > 0.5) AUTO.check(fx * vh, fz * vh, s.pos.x, s.pos.z, Math.abs(vh) * 3);
  if (s.blocked) { const k = 4 * Math.sign(vh || 1); AUTO.blocked(s.pos.x + fx * k + T.cx, T.cy - (s.pos.z + fz * k), s.pos.x, s.pos.z); }
}
function resetTruck() {
  if (!truck) return;
  const t = spawnTruck(truck.pos.x, truck.pos.z, truck.yaw);
  if (t) { t.T = T; truck = t; lastDriveSig = ''; toast('Truck reset', 1200); }
}
function driveReadout(fresh) {
  const s = truck; if (!s) return;
  const E = s.pos.x + T.cx, N = T.cy - s.pos.z, [gx, gy] = gradAt(E, N);
  const grade = isFinite(gx) ? Math.atan(Math.hypot(gx, gy)) * 57.29578 : NaN;
  const hdg = ((s.yaw * 180 / Math.PI) % 360 + 360) % 360;
  const flags = [s.rolled ? '⚠ Rolled over — press R / ▼ to reset' : '', s.airborne ? 'Airborne' : '', s.wheelspin ? 'Wheelspin' : '',
                 s.blocked ? 'End of loaded area' : ''].filter(Boolean).join(' · ');
  const slopeTxt = `${Math.abs(s.v * 3.6).toFixed(0)} km/h${s.v < -0.2 ? ' R' : ''}`;
  const zg = heightAt(E, N);
  const restHtml = `Elev ${isFinite(zg) ? zg.toFixed(1) + ' m' : '–'}<br>E ${E.toFixed(1)} · N ${N.toFixed(1)}` + (flags ? `<br><span style="color:var(--acc)">${flags}</span>` : '');
  const moreHtml = `Pitch ${(s.pitch * 57.3).toFixed(1)}° · Roll ${(s.roll * 57.3).toFixed(1)}°<br>Ground ${isFinite(grade) ? grade.toFixed(1) + '°' : '–'} · Heading ${hdg.toFixed(0)}°`;
  const sig = slopeTxt + '\0' + restHtml + '\0' + moreHtml;
  if (sig === lastDriveSig && !fresh) return;
  lastDriveSig = sig;
  $('rSlope').textContent = slopeTxt;
  $('rRest').innerHTML = restHtml;
  $('rMore').innerHTML = moreHtml;
}

// Other files change these through a setter: an import is read-only.
export function set_truck(v) { return truck = v; }
export function set_driveVexSaved(v) { return driveVexSaved = v; }
export function set_dDrag(v) { return dDrag = v; }

export {
  ME, saveMe, CREWENV, TRK, driveKind, G, truck, driveVexSaved, truckGroup, truckModel, buildTruckModel, truckShadow, te,
  tv, tf, tr, groundY, spawnTruck, stepTruck, poseTruck, DCAM, towCam, DCAM_VIEWS, cycleDriveCam, _cq2, _ce,
  enterDrive, leaveDrive, onNewTerrainForTruck, nearTruck, driveFrame, resetTruck, driveReadout
};
