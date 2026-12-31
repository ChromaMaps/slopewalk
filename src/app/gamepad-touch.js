import 'sw/autoload';   // keeps the start-up order: this file runs right after autoload.js
import * as THREE from 'three';
import { CTRL, $, PHONE, TOUCH, JUMP_V, swimming, JUMP, isBusy, toast, renderer, camera, orbit, queueResize, kick, T, mode, vex } from 'sw/core';
import { INDEX } from 'sw/tiles';
import { heightAt } from 'sw/load-terrain';
import { SUN } from 'sw/terrain-mesh';
import { SITES, selected, goSite } from 'sw/sites-3d';
import { map, toggleBig } from 'sw/map';
import { toggleMore, sunChanged, HELP, HELP_PAD, setMode, pick } from 'sw/view';
import { DCAM, cycleDriveCam, nearTruck, resetTruck } from 'sw/truck';
import { heli, HCAM, nearHeli, resetHeli, apUI } from 'sw/heli';
import { HONK } from 'sw/honk';
import { MP } from 'sw/multiplayer';
import { lampToggle } from 'sw/sky';
import { fwd, right } from 'sw/loop';
import { PINS } from 'sw/pins';
import { PHOTOS } from 'sw/photos';
import { TAPE } from 'sw/tape-walks';
import { SIM } from 'sw/sim';

// ======================================================================
//  XBOX / STANDARD GAMEPAD
// ======================================================================
// Standard mapping: axes 0/1 left stick, 2/3 right stick.
// Buttons: 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT, 7 RT, 8 View, 9 Menu, 10 LS, 11 RS, 12–15 D-pad U/D/L/R
const PAD = { idx: null, prev: new Uint8Array(32), cur: new Uint8Array(32), lastUse: 0 };
const DEAD = 0.15;
const dz = v => { const D = CTRL.get().dead ?? DEAD; return Math.abs(v) < D ? 0 : (v - Math.sign(v) * D) / (1 - D); };
const COLOURS = ['img', 'hill', 'slope', 'curv', 'elev', 'wet'];
addEventListener('gamepadconnected', e => {
  PAD.idx = e.gamepad.index;
  $('help').innerHTML = HELP_PAD[mode];
  toast(`Controller connected — A: walk · B: orbit · X: colour · Y: map · LB/RB: sun · D-pad ◀▶: sites`, 6000);
});
addEventListener('gamepaddisconnected', e => { if (PAD.idx === e.gamepad.index) { PAD.idx = null; $('help').innerHTML = HELP[mode]; toast('Controller disconnected'); } });

function readPad() {
  if (PAD.idx == null || !navigator.getGamepads) return null;
  const gp = navigator.getGamepads()[PAD.idx];
  if (!gp || !gp.connected) return null;
  const mp = i => CTRL.padBtn(i);                                // your button layout (Settings → Controls)
  const btn = i => gp.buttons[mp(i)] ? gp.buttons[mp(i)].value : 0;
  const down = i => !!(gp.buttons[mp(i)] && gp.buttons[mp(i)].pressed);
  const prev = PAD.prev;
  const pressed = i => down(i) && !prev[mp(i)];                  // rising edge vs last frame
  let any = false;
  for (let i = 0; i < gp.buttons.length && i < 32; i++) { const b = gp.buttons[i].pressed ? 1 : 0; PAD.cur[i] = b; any = any || !!b; }
  const st = { lx: dz(gp.axes[0] || 0), ly: dz(gp.axes[1] || 0), rx: dz(gp.axes[2] || 0), ry: dz(gp.axes[3] || 0),
               lt: btn(6), rt: btn(7), down, pressed };
  { const c = CTRL.get(); if (c.swapSticks) { [st.lx, st.rx] = [st.rx, st.lx]; [st.ly, st.ry] = [st.ry, st.ly]; } st.rx *= c.padSens; st.ry *= c.padSens * (c.padInvY ? -1 : 1); }
  PAD.prev = PAD.cur; PAD.cur = prev;                            // swap buffers; `pressed` keeps the old frame
  if (st.lx || st.ly || st.rx || st.ry || st.lt > 0.1 || st.rt > 0.1 || any) PAD.lastUse = performance.now();
  return st;
}

const euler = new THREE.Euler(0, 0, 0, 'YXZ');
function padButtons(p) {
  if (!T || isBusy) return;
  if (SIM.on) { if (p.pressed(1)) SIM.stop(); return; }                             // field work at an instrument: B leaves, nothing else moves
  if (mode === 'drive') {
    if (p.pressed(0)) { setMode('walk'); return; }                                 // A: get out
    if (p.pressed(3)) cycleDriveCam();                                              // Y: camera (B = handbrake, held)
    if (p.pressed(13)) resetTruck();                                                // D-pad ▼: reset
  } else if (mode === 'heli') {
    if (p.pressed(0) && heli && heli.landed) { setMode('walk'); return; }          // A: get out (landed)
    if (p.pressed(1)) { setMode('orbit'); return; }                                 // B: orbit
    if (p.pressed(3)) cycleDriveCam();                                              // Y: camera
    if (p.pressed(13)) resetHeli();                                                 // D-pad ▼: set down
    if (p.pressed(2)) lampToggle();                                                 // X: searchlight
    if (p.pressed(12)) apUI.toggle();                                               // D-pad ▲: patrol autopilot
  } else {
  // A: walk from orbit; get in the truck when next to it; in walk/fly: snapshot reading
  if (p.pressed(0) && PHOTOS.aimOpen()) return;                                   // A on a photo bubble: open it
  if (p.pressed(0) && PAD.idx != null && mode === 'walk') { const o = SIM.nearest(); if (o) { SIM.start(o); return; } }   // the hint beside the instrument says A
  if (p.pressed(0) && mode === 'walk' && nearHeli()) { setMode('heli'); return; }
  if (p.pressed(0) && mode === 'walk' && nearTruck()) { setMode('drive'); return; }
  const snap = () => { const t = $('rSlope').textContent, r = $('rRest').innerText.split('\n')[0]; toast(`Reading: ${t} · ${r}`, 5000); };
  if (p.pressed(0)) {
    if (mode === 'orbit') setMode('walk');
    else if (mode === 'walk') { if (!swimming && !JUMP.air) { JUMP.air = true; JUMP.vy = JUMP_V; } }
    else snap();
  }
  if (p.pressed(2) && (mode === 'walk' || mode === 'fly') && !document.body.classList.contains('mp')) PINS.dropMine();          // X: drop a pin
  if (p.pressed(1) && mode !== 'orbit') setMode('orbit');                          // B
  if (p.pressed(2) && mode === 'orbit') {                                          // X: cycle colour (walk / fly: pin)
    const i = (COLOURS.indexOf($('colour').value) + 1) % COLOURS.length;
    $('colour').value = COLOURS[i]; $('colour').onchange();
    toast('Colour: ' + $('colour').selectedOptions[0].text, 1500);
  }
  if (p.pressed(3)) toggleBig();                                                    // Y: map
  }
  if (p.pressed(4) || p.pressed(5)) {                                               // LB/RB: sun azimuth
    if (SUN.multi) { SUN.multi = false; }
    SUN.az = ((SUN.az + (p.pressed(5) ? 15 : -15)) % 360 + 360) % 360; $('sunAz').value = SUN.az; sunChanged();
  }
  if (p.pressed(8)) {                                                               // View: cycle contours
    const o = $('contours'), i = (o.selectedIndex + 1) % o.options.length; o.selectedIndex = i; o.onchange();
  }
  if (p.pressed(9)) ($('tLidar') || (document.body.classList.contains('noside') ? $('showSide') : $('hideSide')))?.click();   // Menu: Layers panel
  if (p.pressed(10) && (mode === 'walk' || mode === 'fly')) setMode(mode === 'walk' ? 'fly' : 'walk'); // LS click: walk ↔ fly
  if (p.pressed(11) && (mode === 'walk' || mode === 'fly')) { euler.setFromQuaternion(camera.quaternion); euler.x = 0; camera.quaternion.setFromEuler(euler); } // RS: level view
  if (p.pressed(14) || p.pressed(15)) {                                             // D-pad ◀▶: prev/next site
    const list = SITES.filter(x => x.covered !== false);
    if (list.length) {
      const i = list.indexOf(selected), n = i < 0 ? 0 : (i + (p.pressed(15) ? 1 : list.length - 1)) % list.length;
      goSite(list[n]);
    }
  }
}

// orbit with sticks: left = pan, right = rotate, triggers = zoom
const sph = new THREE.Spherical(), off = new THREE.Vector3();
function padOrbit(p, dt) {
  if (!(p.lx || p.ly || p.rx || p.ry || p.lt > 0.05 || p.rt > 0.05)) return;
  off.subVectors(camera.position, orbit.target); sph.setFromVector3(off);
  sph.theta -= p.rx * dt * 1.8;
  sph.phi = Math.min(orbit.maxPolarAngle, Math.max(0.05, sph.phi + p.ry * dt * 1.4));
  sph.radius = Math.min(orbit.maxDistance, Math.max(5, sph.radius * (1 + (p.lt - p.rt) * dt * 1.5)));
  // pan in the camera's ground frame, speed proportional to distance
  camera.getWorldDirection(fwd); fwd.y = 0; fwd.normalize(); right.crossVectors(fwd, camera.up).normalize();
  const k = sph.radius * dt * 0.9;
  orbit.target.addScaledVector(fwd, -p.ly * k).addScaledVector(right, p.lx * k);
  const E = orbit.target.x + T.cx, N = T.cy - orbit.target.z, z = heightAt(E, N);
  if (isFinite(z)) orbit.target.y = (z - T.z0) * vex;
  off.setFromSpherical(sph); camera.position.copy(orbit.target).add(off); camera.lookAt(orbit.target);
}


// ======================================================================
//  PHONE / TOUCH (MP0a): drawer layout, on-screen controls
// ======================================================================
// The touch layer produces a virtual gamepad (same shape as readPad()) that is merged with a real controller, so walk /
// fly / drive / heli and all button actions reuse the gamepad code paths. Look-drags are applied directly (like a mouse).
//   Left half: floating joystick (move · steer · heli collective+yaw). Right half: drag to look (heli: second joystick = cyclic).
//   Orbit: the layer is off so OrbitControls gets one-finger rotate / two-finger zoom+pan; double-tap terrain = walk there.
const TP = { lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, hold: new Set(), queued: new Set(), active: false };
const SVGI = {boost: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 2.5 5.5 13.5h6l-1 8 8-11h-6z"/></svg>', argo: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h14M6 7v4M18 7v4M3 11h18l-1 3H4z"/><rect x="3" y="15" width="18" height="5" rx="2.5"/><circle cx="7" cy="17.5" r=".6"/><circle cx="12" cy="17.5" r=".6"/><circle cx="17" cy="17.5" r=".6"/></svg>',orbit: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><ellipse cx="12" cy="12" rx="9.5" ry="4.5" transform="rotate(-25 12 12)"/></svg>',truck: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 15V8h10v7M12 10h5l3 3v2H12"/><circle cx="6.5" cy="16.5" r="1.8"/><circle cx="16.5" cy="16.5" r="1.8"/></svg>',heli: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h18M12 5v3M6 11c0-1.7 2.7-3 6-3s5 1.5 5 4-2 4-5 4H8M17 12h4l1-2M9 16l-1 3M15 16l1 3M6 19h12"/></svg>',walk: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="13" cy="4.5" r="2"/><path d="M11 8.5l-3 3 2 2M11 8.5l3 2 3 1M11 8.5l-1 6-3 6M10 14.5l4 2 1 4.5"/></svg>',jump: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15.5V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4.5 20.5c2.2-1.4 4.7-2 7.5-2s5.3.6 7.5 2"/></svg>',sprint: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6l6 6-6 6M13 6l6 6-6 6"/></svg>',out: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10"/></svg>',gas: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V5M6 11l6-6 6 6"/></svg>',brake: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>',down: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12M7 11l5 5 5-5M5 20h14"/></svg>',up: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V8M7 13l5-5 5 5M5 4h14"/></svg>',pin: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.4"/></svg>',chat: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4z"/></svg>',eye: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/></svg>',gather: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4l5 5M20 4l-5 5M4 20l5-5M20 20l-5-5"/><circle cx="12" cy="12" r="2.6"/></svg>',qr: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2"/></svg>',lock: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',unlock: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/></svg>',screen: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',leave: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9"/></svg>',full: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',unfull: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>',cam: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h4l2-2h6l2 2h4v12H3z"/><circle cx="12" cy="13" r="3.5"/></svg>',patrol: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 18c3-8 13-4 16-12"/><circle cx="4" cy="18" r="1.6"/><circle cx="20" cy="6" r="1.6"/></svg>',reset: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12a7 7 0 1 0 2-5M5 4v4h4"/></svg>',read: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-10 4 6 2-3 6 7z"/></svg>',fly: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 2.5 10.5 13.5"/><path d="M21.5 2.5 14.5 21.5l-4-8-8-4z"/></svg>',horn: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11v2a2 2 0 0 0 2 2h2l5 3V6l-5 3H6a2 2 0 0 0-2 2z"/><path d="M17 9a4 4 0 0 1 0 6M19.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>'};
const TBTN = {   // [icon, label, action, extra class]   action: {press: button} one-shot · {hold: button | 'lt' | 'rt'}
  orbit: [[SVGI.walk, 'Walk', { press: 0 }]],
  walk:  [[SVGI.eye, 'View', { fn: () => window.TPCAM?.toggle() }, 'sm'], [SVGI.boost, 'Sprint', { hold: 'lt' }, 'sp'], [SVGI.jump, 'Jump', { press: 0 }, 'big']],
  fly:   [[SVGI.sprint, 'Fast', { hold: 'lt' }], [SVGI.walk, 'Walk', { press: 10 }], [SVGI.up, 'Up', { hold: 12 }], ['', '', null], ['', '', null], [SVGI.down, 'Down', { hold: 13 }]],
  drive: [[SVGI.horn, 'Horn', { fn: () => typeof HONK !== 'undefined' && HONK.trigger() }, 'sm'], [SVGI.eye, 'View', { fn: () => cycleDriveCam() }, 'sm'], [SVGI.reset, 'Reset', { fn: () => resetTruck() }, 'sm']],   // left stick: gas/reverse + steer; Horn, View & Reset on right
  heli:  [[SVGI.eye, 'View', { fn: () => cycleDriveCam() }, 'sm'], [SVGI.reset, 'Reset', { fn: () => resetHeli() }, 'sm']],
};
const HINTS = { walk: ['move', 'look'], fly: ['move', 'look'], drive: ['drive · steer', 'look'], heli: ['climb · turn', 'fly'] };

function readTouch() {
  if (!TOUCH) return null;
  const q = TP.queued; TP.queued = new Set();
  const any = TP.active || TP.hold.size || q.size;
  if (!any) return null;
  PAD.lastUse = performance.now();
  const h = TP.hold;
  return { lx: TP.lx, ly: TP.ly, rx: TP.rx, ry: TP.ry,
           lt: h.has('lt') ? 1 : TP.lt, rt: h.has('rt') ? 1 : TP.rt,
           down: i => h.has(i), pressed: i => q.has(i) };
}
function mergePads(a, b) {
  if (!a) return b; if (!b) return a;
  const c = v => Math.max(-1, Math.min(1, v));
  return { lx: c(a.lx + b.lx), ly: c(a.ly + b.ly), rx: c(a.rx + b.rx), ry: c(a.ry + b.ry), lt: Math.max(a.lt, b.lt), rt: Math.max(a.rt, b.rt),
           down: i => a.down(i) || b.down(i), pressed: i => a.pressed(i) || b.pressed(i) };
}

const TOUCHUI = (() => {
  const layer = $('touch'), box = $('tbtns');
  const sticks = { L: { el: $('stickL'), id: null, x0: 0, y0: 0 }, R: { el: $('stickR'), id: null, x0: 0, y0: 0 } };
  const looks = new Map();          // pointerId → last [x, y] for look-drags (2 = pinch zoom in drive)
  let pinch0 = 0;
  const RAD = 56;                   // joystick throw (px)

  function build(m) {
    box.innerHTML = '';
    for (const [ic, lab, act, cls] of TBTN[m] || []) {
      if (!act) { box.appendChild(document.createElement('span')); continue; }
      const b = document.createElement('button');
      b.className = 'tb' + (cls ? ' ' + cls : ''); b.innerHTML = `${ic}<small>${lab}</small>`;
      const key = act.hold ?? act.press;
      b.addEventListener('pointerdown', e => {
        e.preventDefault(); e.stopPropagation(); b.setPointerCapture(e.pointerId);
        b.classList.add('down'); navigator.vibrate?.(8);
        if (act.fn) act.fn(); else if (act.hold != null) TP.hold.add(key); else TP.queued.add(key);
        kick();
      });
      const up = e => { b.classList.remove('down'); if (act.hold != null) TP.hold.delete(key); };
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
      b.addEventListener('contextmenu', e => e.preventDefault());
      box.appendChild(b);
    }
    if (false) {                                  // Ping lives in the top bar now
      const b = document.createElement('button'); b.className = 'tb'; b.innerHTML = SVGI.pin + '<small>Ping</small>';
      b.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); navigator.vibrate?.(8); MP.pingHere(); });
      if (m === 'heli' || m === 'orbit') box.appendChild(b); else box.insertBefore(b, box.firstChild);
    }
    const hi = HINTS[m];
    $('hintL').textContent = hi ? hi[0] : ''; $('hintL').style.left = '18%';
    $('hintR').textContent = hi ? hi[1] : ''; $('hintR').style.left = '62%';
  }
  function applyMode(m) {                       // (not setMode: that name is the app's mode switch)
    if (!TOUCH) return;
    resetInput();
    layer.classList.toggle('live', m !== 'orbit' && !!T);
    build(T ? m : '');
  }
  const stickOut = (k, x, y) => {
    const s = sticks[k]; let dx = x - s.x0, dy = y - s.y0; const d = Math.hypot(dx, dy);
    if (d > RAD) { dx *= RAD / d; dy *= RAD / d; }
    s.el.firstChild.style.transform = `translate(${dx}px, ${dy}px)`;
    const fx = dx / RAD, fy = dy / RAD;
    if (k === 'L') { TP.lx = fx; TP.ly = fy; } else { TP.rx = fx; TP.ry = fy; }
  };
  const refreshActive = () => { TP.active = sticks.L.id != null || sticks.R.id != null || looks.size > 0; };

  layer.addEventListener('pointerdown', e => {
    if (mode === 'orbit' || !T) return;
    e.preventDefault(); layer.setPointerCapture(e.pointerId);
    const r = layer.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const left = x < r.width * 0.45;
    const k = left ? 'L' : mode === 'heli' ? 'R' : null;
    if (k && sticks[k].id == null) {
      const s = sticks[k]; s.id = e.pointerId; s.x0 = x; s.y0 = y;
      s.el.style.left = x + 'px'; s.el.style.top = y + 'px'; s.el.classList.add('on'); s.el.firstChild.style.transform = '';
    } else if (!left) looks.set(e.pointerId, [e.clientX, e.clientY]);
    if (looks.size === 2) { const [a, b] = [...looks.values()]; pinch0 = Math.hypot(a[0] - b[0], a[1] - b[1]); }
    refreshActive(); kick();
  });
  layer.addEventListener('pointermove', e => {
    const r = layer.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    for (const k of ['L', 'R']) if (sticks[k].id === e.pointerId) return stickOut(k, x, y);
    const last = looks.get(e.pointerId); if (!last) return;
    const dx = e.clientX - last[0], dy = e.clientY - last[1];
    looks.set(e.pointerId, [e.clientX, e.clientY]);
    if (looks.size === 2 && (mode === 'walk' || mode === 'fly') && window.TPCAM?.on()) {        // pinch: third-person distance
      const [a, b] = [...looks.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch0 > 0) window.TPCAM.zoom(pinch0 / Math.max(d, 1)); pinch0 = d; return;
    }
    if (looks.size === 2 && (mode === 'drive' || mode === 'heli')) {               // pinch: chase distance
      const [a, b] = [...looks.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch0 > 0) DCAM.dist = Math.min(mode === 'heli' ? 200 : 80, Math.max(6, DCAM.dist * pinch0 / Math.max(d, 1)));
      pinch0 = d; return;
    }
    const k = 0.0055 * (PHONE ? 1.15 : 1);
    if (mode === 'walk' || mode === 'fly') {                                       // look like a mouse drag
      euler.setFromQuaternion(camera.quaternion);
      euler.y -= dx * k; euler.x = Math.max(-1.45, Math.min(1.45, euler.x - dy * k));
      camera.quaternion.setFromEuler(euler);
    } else if (mode === 'drive' || mode === 'heli') {
      DCAM.yawOff -= dx * 0.0065;
      const pMin = (mode === 'heli' && HCAM.view === 'cockpit') || (mode === 'drive' && DCAM.view === 'cab') ? -0.65 : 0.04;
      DCAM.pitch = Math.min(1.4, Math.max(pMin, DCAM.pitch + dy * 0.005));
      DCAM.lastInput = performance.now();
    }
    kick();
  });
  const end = e => {
    for (const k of ['L', 'R']) if (sticks[k].id === e.pointerId) {
      sticks[k].id = null; sticks[k].el.classList.remove('on');
      if (k === 'L') { TP.lx = TP.ly = 0; } else { TP.rx = TP.ry = 0; }
    }
    looks.delete(e.pointerId); pinch0 = 0; refreshActive();
  };
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) layer.addEventListener(ev, end);
  layer.addEventListener('contextmenu', e => e.preventDefault());

  // A real double tap must consist of two short, stationary, single touches.
  const canvas = renderer.domElement;
  let lastTap = null, tap = null;
  function resetInput() {
    lastTap = tap = null; pinch0 = 0;
    looks.clear();
    for (const s of Object.values(sticks)) {
      s.id = null; s.el.classList.remove('on');
    }
    TP.hold.clear(); TP.queued.clear(); TP.active = false;
    TP.lx = TP.ly = TP.rx = TP.ry = TP.lt = TP.rt = 0;
    box.querySelectorAll('.down').forEach(b => b.classList.remove('down'));
  }
  function cancelTap() { lastTap = tap = null; }
  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    if (!e.isPrimary || mode !== 'orbit' || !T || document.body.classList.contains('id3dOn') || TAPE.on) return cancelTap();
    tap = {id:e.pointerId, x:e.clientX, y:e.clientY, t:performance.now()};
  });
  const moved = e => Math.hypot(e.clientX-tap.x,e.clientY-tap.y) > 10;
  canvas.addEventListener('pointermove', e => {
    if (tap && tap.id === e.pointerId && moved(e)) cancelTap();
  });
  canvas.addEventListener('pointercancel',cancelTap);
  canvas.addEventListener('pointerup', e => {
    if (!tap || tap.id !== e.pointerId) return;
    const t = performance.now();
    if (mode !== 'orbit' || !T || moved(e) || t-tap.t > 320) return cancelTap();
    tap = null;
    if (lastTap && t-lastTap.t < 380 && Math.hypot(e.clientX-lastTap.x,e.clientY-lastTap.y) < 28) {
      lastTap = null;
      const r = canvas.getBoundingClientRect(), hit = pick(e.clientX-r.left,e.clientY-r.top);
      if (hit) setMode('walk',new THREE.Vector3(hit.x,0,hit.z));
    } else lastTap = {t,x:e.clientX,y:e.clientY};
  });
  addEventListener('blur',resetInput);
  addEventListener('pagehide',resetInput);
  addEventListener('orientationchange',resetInput);
  document.addEventListener('visibilitychange',() => { if (document.hidden) resetInput(); });
  return { applyMode };
})();

// ---------- phone layout: drawer, compact bar, everything else in ⚙ ----------
const PHONEUI = (() => {
  if (!PHONE) return { placeSun: () => false, drawer: () => {} };
  const body = document.body;
  const drawer = open => { body.classList.toggle('drawer', open ?? !body.classList.contains('drawer')); setTimeout(() => map.invalidateSize(), 250); };
  $('menuBtn').onclick = e => { e.currentTarget.blur(); toggleMore(false); drawer(); };
  $('scrim').addEventListener('pointerdown', e => { e.preventDefault(); drawer(false); });
  if ($('hideSide')) { $('hideSide').onclick = () => drawer(false); $('hideSide').textContent = '✕'; }
  // compact bar: mode icons; colour + effects + sun live in ⚙
  const ICON = { orbit: SVGI.orbit, walk: SVGI.walk, fly: SVGI.fly, drive: SVGI.truck, heli: SVGI.heli, argo: SVGI.argo };
  document.querySelectorAll('[data-mode]').forEach(b => { b.title = b.textContent; b.setAttribute('aria-label', b.textContent); b.innerHTML = ICON[b.dataset.veh === 'argo' ? 'argo' : b.dataset.mode]; });
  const more = $('more'), fx = $('fxRow');
  more.insertBefore($('colour').parentElement, more.firstChild);
  for (const id of ['rainBtn', 'todBtn']) fx.appendChild($(id));
  for (const id of ['rainGrp', 'todGrp', 'patrolGrp']) more.insertBefore($(id), $('sunSlot'));
  $('phoneRow').classList.remove('hidden');
  $('infoBtn').onclick = e => { e.currentTarget.blur(); body.classList.toggle('showinfo'); e.currentTarget.classList.toggle('on', body.classList.contains('showinfo')); };
  const fsOk = !!document.documentElement.requestFullscreen;
  $('fsBtn').classList.toggle('hidden', !fsOk);
  $('fsBtn').onclick = e => { e.currentTarget.blur(); if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {}); };
  let settleTimer = 0;
  addEventListener('resize', () => {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(queueResize, 150);
  });
  // tap a site / load an area from the drawer → close it so you see the result
  $('siteList').addEventListener('click', () => drawer(false));
  map.on('click', () => { if (INDEX) setTimeout(() => drawer(false), 50); });
  $('goBtn').addEventListener('click', () => setTimeout(() => drawer(false), 50));
  $('go').addEventListener('keydown', e => { if (e.key === 'Enter') setTimeout(() => drawer(false), 50); });
  $('empty').querySelector('.card').insertAdjacentHTML('beforeend', '<p style="margin-top:14px"><button class="primary" id="emptyMenu">☰ Open menu</button></p>');
  $('emptyMenu').onclick = () => drawer(true);
  function hintLandscape() {}
  return { placeSun: () => { $('sunSlot').appendChild($('sunGrp')); return true; }, drawer, hintLandscape };
})();
function onModeUI(m) {
  document.body.classList.remove('mv-orbit', 'mv-walk', 'mv-fly', 'mv-drive', 'mv-heli'); document.body.classList.add('mv-' + m);
  TOUCHUI.applyMode(m);
  if (PHONE) PHONEUI.hintLandscape(m);
}

export { PAD, readPad, euler, padButtons, padOrbit, TP, SVGI, readTouch, mergePads, TOUCHUI, PHONEUI, onModeUI };
