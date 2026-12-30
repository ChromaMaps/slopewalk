import * as THREE from 'three';
import { CREW } from './crew.js';
import { $, toast, esc, renderer, scene, camera, plc, kick, T, mode, vex } from 'sw/core';
import { heightAt } from 'sw/load-terrain';
import { ME, CREWENV } from 'sw/truck';
import { PAD } from 'sw/gamepad-touch';
import { LAYOUT } from 'sw/layout';
import { INSTR } from 'sw/instruments';

// ======================================================================
//  SIM: field work at an instrument, as a little animation. Walk up to a standpipe or an SI casing.
//  E at a standpipe: water level. The crew member holds the tape reel at the waist and cranks the tape down; at 3 m
//  it hits water (red light, beep), then winds it back up.
//  E at an SI: reading. The probe goes in with both hands, wheels in the grooves, is lowered hand over hand to 5 m,
//  settles, then is pulled up 0.5 m at a time with a glance at the tablet each time; the cable coils on the ground.
//  I at an SI: SAA install (~1 min): SAA reel on a sawhorse, fed down the casing, compression test, green cap, then
//  the station goes up in quick cartoon cuts (smoke puff, crew with a hammer, part pops in). The SI becomes an SAA
//  station for the rest of the session. V looks down the pipe, drag orbits, Esc leaves (skips the install).
//  Nothing here is a real measurement.
// ======================================================================
const SIM = (() => {
  const S = { on: false };
  const g = new THREE.Group(); g.visible = false; scene.add(g);
  const M = c => new THREE.MeshStandardMaterial({ color: c, roughness: .6, metalness: 0 });
  const MET = new THREE.MeshStandardMaterial({ color: 0xc9ced2, roughness: .3, metalness: .85 });
  const mats = { blue: M(0x1f4fc4), black: M(0x17191b), white: M(0xf2f2ec), red: M(0xc62828), alu: new THREE.MeshStandardMaterial({ color: 0xd5d9dc, roughness: .35, metalness: .7 }), grey: M(0x6c7378), pvc: M(0xf1f1ea), cable: M(0x121314), yellow: M(0xf2c200) };
  const cyl = (r, h, m, seg = 16) => new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), m);
  const UNIT = new THREE.CylinderGeometry(1, 1, 1, 8).translate(0, .5, 0), YUP = new THREE.Vector3(0, 1, 0), tmp = new THREE.Vector3();
  function seg(mesh, a, b, r) { tmp.subVectors(b, a); const L = tmp.length(); mesh.position.copy(a); mesh.quaternion.setFromUnitVectors(YUP, L > 1e-6 ? tmp.clone().normalize() : YUP); mesh.scale.set(r, Math.max(L, 1e-4), r); }
  const rope = (m, r) => { const x = new THREE.Mesh(UNIT, m); x.userData.r = r; return x; };
  const hash = s => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; };

  // ---- models ----
  function frameTube(pts, r, m) { return new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p)), false, 'catmullrom', .2), 40, r, 6, false), m); }
  // water level tape reel (blue flanges, white tape, black tubular frame with a carry loop); the reel axis is X
  function wlReel() {
    const r = new THREE.Group(), hub = new THREE.Group(); hub.position.y = .25; r.add(hub);
    for (const x of [-.065, .065]) { const f = cyl(.17, .012, mats.blue, 28); f.rotation.z = Math.PI / 2; f.position.x = x; hub.add(f); }
    const tape = cyl(.115, .118, mats.white, 24); tape.rotation.z = Math.PI / 2; hub.add(tape);
    const cap = cyl(.06, .03, mats.black, 16); cap.rotation.z = Math.PI / 2; cap.position.x = -.085; hub.add(cap);
    const led = new THREE.Mesh(new THREE.SphereGeometry(.012, 10, 8), new THREE.MeshBasicMaterial({ color: 0x3a0b0b })); led.position.set(-.1, .03, 0); hub.add(led);
    const gc = document.createElement('canvas'); gc.width = gc.height = 64; const gx = gc.getContext('2d'), gr = gx.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.25, 'rgba(255,80,60,.8)'); gr.addColorStop(1, 'rgba(255,0,0,0)'); gx.fillStyle = gr; gx.fillRect(0, 0, 64, 64);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(gc), color: 0xff2a1a, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending })); glow.scale.setScalar(.09); glow.position.copy(led.position); hub.add(glow);
    for (const x of [-.09, .09]) {                                   // side frames: foot, upright, round over the top into the handle
      r.add(frameTube([[x, .012, -.16], [x, .012, .14], [x, .02, .15]], .009, mats.black));
      r.add(frameTube([[x, .012, -.1], [x, .2, -.07], [x, .25, 0], [x, .4, .06], [x, .47, .16]], .009, mats.black));
    }
    const hd = cyl(.012, .2, mats.black, 10); hd.rotation.z = Math.PI / 2; hd.position.set(0, .47, .16); r.add(hd);
    const ax = cyl(.008, .2, mats.grey, 8); ax.rotation.z = Math.PI / 2; hub.add(ax);
    const crank = new THREE.Group(); crank.position.x = .082; hub.add(crank);                       // hand crank on the side
    const arm = new THREE.Mesh(new THREE.BoxGeometry(.014, .12, .024), mats.black); arm.position.y = -.06; crank.add(arm);
    const knob = cyl(.012, .05, mats.black, 10); knob.rotation.z = Math.PI / 2; knob.position.set(.03, -.115, 0); crank.add(knob);
    r.userData = { hub, led, glow, knob, out: new THREE.Vector3(0, .36, .02) };
    return r;
  }
  // SI cable reel (bigger, grey frame, black cable) and the probe: stainless body with two wheel carriages
  function siReel() {
    const r = new THREE.Group(), hub = new THREE.Group(); hub.position.y = .34; r.add(hub);
    for (const x of [-.11, .11]) { const f = cyl(.26, .014, mats.grey, 30); f.rotation.z = Math.PI / 2; f.position.x = x; hub.add(f); }
    const cab = cyl(.2, .21, mats.cable, 26); cab.rotation.z = Math.PI / 2; hub.add(cab);
    const hc = cyl(.07, .06, mats.yellow, 16); hc.rotation.z = Math.PI / 2; hc.position.x = -.14; hub.add(hc);
    for (const x of [-.15, .15]) r.add(frameTube([[x, .012, -.22], [x, .02, -.1], [x, .34, 0], [x, .02, .1], [x, .012, .22]], .012, mats.black));
    const hd = cyl(.014, .3, mats.black, 10); hd.rotation.z = Math.PI / 2; hd.position.set(0, .62, 0); r.add(hd);
    for (const x of [-.15, .15]) r.add(frameTube([[x, .34, 0], [x, .5, 0], [x, .62, 0]], .012, mats.black));
    r.userData = { hub, out: new THREE.Vector3(0, .5, -.12) };          // cable leaves the top of the drum on the casing side: a straight run, nothing to tangle
    return r;
  }
  function siProbe() {
    const p = new THREE.Group(), body = cyl(.0125, .62, MET, 14); body.position.y = .34; p.add(body);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(.0125, 10, 8), MET); tip.position.y = .03; p.add(tip);
    const con = cyl(.009, .07, mats.black, 10); con.position.y = .68; p.add(con);
    // Distinct A+ fixed-wheel reference side (red marker band on +X upper carriage so the 180° A0 -> A180 flip is unmistakable)
    const aMark = new THREE.Mesh(new THREE.BoxGeometry(.016, .036, .016), mats.red); aMark.position.set(.014, .56, 0); p.add(aMark);
    for (const y of [.12, .56]) {                                     // wheel carriage: sprung arms, a wheel each side, in the grooves
      const arm = new THREE.Mesh(new THREE.BoxGeometry(.07, .012, .012), MET); arm.position.y = y; p.add(arm);
      for (const s of [-1, 1]) {
        const w = cyl(.011, .008, (s === 1 && y > .5) ? mats.red : mats.alu, 12);
        w.rotation.z = Math.PI / 2; w.position.set(s * .036, y, 0); p.add(w);
      }
    }
    return p;
  }
  function wlProbe() { const p = new THREE.Group(), b = cyl(.008, .15, MET, 12); b.position.y = .075; p.add(b); const t = cyl(.004, .02, mats.black, 8); t.position.y = .005; p.add(t); return p; }
  // inside the pipe, for the view down it: SI uses a real depth-tested dark throat inside the hollow casing (no X-ray cross-section bleed)
  function interior(r, depth, kind) {
    const isSi = kind === 'si';
    const G = new THREE.Group(), geo = new THREE.CylinderGeometry(r, r, depth, 22, 48, true).translate(0, -depth / 2, 0), col = [];
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const d = -pos.getY(i);
      const k = isSi ? (.012 + .26 * Math.exp(-d / .15)) : (.03 + .97 * Math.exp(-d / .9));
      const base = isSi ? [.56, .58, .56] : [.85, .85, .8];
      col.push(base[0] * k, base[1] * k, base[2] * k);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const ov = m => isSi ? m : Object.assign(m, { depthTest: false, depthWrite: false });
    const wall = new THREE.Mesh(geo, ov(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
    if (!isSi) wall.renderOrder = 20;
    G.add(wall);
    if (isSi) for (let k = 0; k < 4; k++) {                  // four subtle dark grooves fading quickly into the dark tunnel
      const a = k * Math.PI / 2 + Math.PI / 4, gGeo = new THREE.BoxGeometry(.0045, .36, .0045).translate(Math.cos(a) * r * .95, -.18, Math.sin(a) * r * .95);
      G.add(new THREE.Mesh(gGeo, new THREE.MeshBasicMaterial({ color: 0x0b0d0e })));
    }
    const bot = new THREE.Mesh(new THREE.CircleGeometry(r, 22).rotateX(-Math.PI / 2), ov(new THREE.MeshBasicMaterial({ color: 0x030405 })));
    bot.position.y = -depth; if (!isSi) bot.renderOrder = 21; G.add(bot);
    return G;
  }

  // SAA install props
  const WOOD = M(0xb0874f), GALVM = new THREE.MeshStandardMaterial({ color: 0xa9b0b4, roughness: .45, metalness: .7 }), SAAC = M(0x2b2f33);
  function horse() {
    const s = new THREE.Group(), beam = new THREE.Mesh(new THREE.BoxGeometry(.09, .08, .7), WOOD); beam.position.y = .72; s.add(beam);
    for (const z of [-.28, .28]) for (const x of [-1, 1]) { const l = new THREE.Mesh(new THREE.BoxGeometry(.06, .8, .06), WOOD); l.position.set(x * .17, .36, z); l.rotation.z = x * .32; s.add(l); }
    return s;
  }
  function sawhorse() {                                     // two sawhorses, a steel pole across them, the SAA box reel on the pole
    const s = new THREE.Group();
    for (const x of [-.75, .75]) { const h = horse(); h.position.x = x; s.add(h); }   // beams run across the pole, so the pole rests on both
    const hub = new THREE.Group(); hub.position.y = .82; s.add(hub);
    const pole = cyl(.025, 1.9, GALVM, 10); pole.rotation.z = Math.PI / 2; s.add(pole); pole.position.y = .82;
    const PLY = M(0x26292c);                                // the SAA ships on a dark plastic box reel
    for (const x of [-.19, .19]) { const pl = new THREE.Mesh(new THREE.BoxGeometry(.03, .7, .7), PLY); pl.position.x = x; hub.add(pl); }   // the two square sides
    const coil = cyl(.3, .35, SAAC, 28); coil.rotation.z = Math.PI / 2; hub.add(coil);
    for (const a of [0, 1, 2, 3]) { const sp = new THREE.Mesh(new THREE.BoxGeometry(.38, .04, .04), PLY); sp.position.set(0, Math.cos(a * Math.PI / 2) * .31, Math.sin(a * Math.PI / 2) * .31); hub.add(sp); }
    s.userData = { hub, out: new THREE.Vector3(0, 1.12, .05) };
    return s;
  }
  function hammer() { const h = new THREE.Group(), hd = new THREE.Mesh(new THREE.BoxGeometry(.05, .05, .13), mats.grey); hd.position.set(0, -.22, .04); h.add(new THREE.Mesh(new THREE.BoxGeometry(.025, .3, .025).translate(0, -.1, 0), WOOD), hd); h.position.copy(HAND); return h; }
  // SAA station parts for the build (laid out like the station model: pole beside the casing, panel and enclosure on it)
  function saaParts() {
    const P = new THREE.Group(), PX = .8, part = (m, x, y, z) => { m.position.set(x, y, z); m.userData.home = m.scale.clone(); m.scale.setScalar(.001); P.add(m); return m; };
    const pole = part(cyl(.03, 3, GALVM, 12), PX, 1.5, 0);
    const enc = part(new THREE.Mesh(new THREE.BoxGeometry(.4, .5, .2), M(0xf3f3ef)), PX - .27, 1.35, -.16);
    const bat = part(new THREE.Mesh(new THREE.BoxGeometry(.32, .22, .2), mats.black), PX - .27, .9, -.16);
    const arm = new THREE.Group(), pan = new THREE.Mesh(new THREE.BoxGeometry(.62, .03, .5), M(0x1b2b4a)), fr = new THREE.Mesh(new THREE.BoxGeometry(.66, .02, .54), GALVM);
    pan.position.y = .015; arm.add(fr, pan); arm.rotation.x = .9; part(arm, PX, 2.55, .25);
    const ant = part(cyl(.012, .75, mats.grey, 8), PX, 3.4, 0);
    bat.visible = ant.visible = false;
    return { P, steps: [pole, arm, enc] };                  // pole, solar panel, enclosure, done
  }
  // smoke puffs: soft white sprites that swell and fade
  const PUFF = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 2, 32, 32, 31); gr.addColorStop(0, 'rgba(255,255,255,.95)'); gr.addColorStop(.6, 'rgba(240,240,236,.6)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = gr; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c); })();
  const puffs = [];
  function puff(p, n = 9, size = .6) {
    for (let i = 0; i < n; i++) { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: PUFF, transparent: true, depthWrite: false })); s.position.set(p.x + (Math.random() - .5) * size, p.y + Math.random() * size * .8, p.z + (Math.random() - .5) * size); s.userData = { t: 0, life: .7 + Math.random() * .5, v: new THREE.Vector3((Math.random() - .5) * .8, .5 + Math.random() * .6, (Math.random() - .5) * .8), s0: size * (.4 + Math.random() * .4) }; g.add(s); puffs.push(s); }
    tone(180, .08, 'triangle', .05);
  }
  function stepPuffs(dt) { for (let i = puffs.length - 1; i >= 0; i--) { const s = puffs[i], u = s.userData; u.t += dt; const k = u.t / u.life; s.position.addScaledVector(u.v, dt); s.scale.setScalar(u.s0 * (1 + k * 1.6)); s.material.opacity = Math.max(0, 1 - k); if (k >= 1) { g.remove(s); s.material.dispose(); puffs.splice(i, 1); } } }

  // ---- state ----
  let st = null, view = 'crew', speed = 1, camYaw = 0, camPitch = .5, camDist = 2.4, saved = null;
  const ui = document.createElement('div'); ui.id = 'simUi'; ui.className = 'hidden';
  ui.style.cssText = 'position:fixed;left:50%;bottom:64px;transform:translateX(-50%);z-index:40;display:inline-flex;align-items:center;gap:8px;background:rgba(14,20,25,.84);border:1px solid rgba(255,255,255,.16);border-radius:999px;padding:5px 12px;color:#e6ecef;font:12px/1.4 system-ui;backdrop-filter:blur(8px);white-space:nowrap';
  document.body.appendChild(ui);
  function cycleSpeed() { speed = speed === 1 ? 2 : speed === 2 ? 4 : 1; caption(); kick(); }
  ui.onclick = e => { const b = e.target.closest('button[data-spd]'); if (b) { b.blur(); cycleSpeed(); } };
  const hint = document.createElement('div'); hint.id = 'simHint'; hint.className = 'hidden'; // styled in CSS: a small card beside the instrument with one row per action
  document.body.appendChild(hint);
  hint.onclick = e => { const b = e.target.closest('button'); if (!b || !hintO) return; b.blur(); start(hintO, b.dataset.k); };
  let ac = null, osc = null, gain = null;
  function audio() {
    if (!ac) { ac = new (window.AudioContext || window.webkitAudioContext)(); osc = ac.createOscillator(); gain = ac.createGain(); osc.type = 'square'; osc.frequency.value = 2900; gain.gain.value = 0; osc.connect(gain).connect(ac.destination); osc.start(); }
    else if (ac.state === 'suspended') ac.resume().catch(() => {});
    return ac;
  }
  addEventListener('pagehide', () => { if (ac) { try { ac.close(); } catch (e) {} ac = osc = gain = null; } });
  function beep(v) { try { if (v) audio(); if (gain) gain.gain.setTargetAtTime(v ? .035 : 0, ac.currentTime, .01); } catch (e) { } }
  function tone(f, d, type = 'square', vol = .06) { try { const a = audio(), o = a.createOscillator(), gg = a.createGain(); o.type = type; o.frequency.value = f; gg.gain.setValueAtTime(vol, a.currentTime); gg.gain.exponentialRampToValueAtTime(.0001, a.currentTime + d); o.connect(gg).connect(a.destination); o.start(); o.stop(a.currentTime + d + .02); } catch (e) { } }
  const lbl = o => o.items.map(x => x.n).filter((v, i, a) => a.indexOf(v) === i).join(' · ');
  const kindOf = o => o.main === 'Water level' ? 'wl' : o.main === 'SI' ? 'si' : null;
  function nearest() {
    if (!T || mode !== 'walk') return null;
    let best = null, bd = 2.4;
    for (const o of INSTR.stations) { if (!o.m || !o.m.root.visible || !kindOf(o)) continue; const d = Math.hypot(o.m.root.position.x - camera.position.x, o.m.root.position.z - camera.position.z); if (d < bd) { bd = d; best = o; } }
    return best;
  }
  const gyAt = (P, x, z) => { const h = heightAt(P.x + x + T.cx, T.cy - (P.z + z)); return isFinite(h) ? (h - T.z0) * vex - P.y : 0; };
  const rotY = (x, z, a) => [x * Math.cos(a) + z * Math.sin(a), -x * Math.sin(a) + z * Math.cos(a)];
  const HAND = new THREE.Vector3(0, -.66, .05);
  function tablet() {
    // vertical portrait rugged field smartphone (matches real RST/DGSI mobile SI reader)
    const t = new THREE.Group(), body = new THREE.Mesh(new THREE.BoxGeometry(.108, .016, .192), M(0x1f2428)); t.add(body);
    for (const x of [-1, 1]) for (const z of [-1, 1]) { const c = new THREE.Mesh(new THREE.BoxGeometry(.024, .021, .028), M(0x30363c)); c.position.set(x * .048, 0, z * .088); t.add(c); }
    const cv = document.createElement('canvas'); cv.width = 160; cv.height = 264; const x = cv.getContext('2d');
    x.fillStyle = '#0c161e'; x.fillRect(0, 0, 160, 264);
    x.fillStyle = '#1b6db0'; x.fillRect(0, 0, 160, 28);
    x.fillStyle = '#fff'; x.font = 'bold 13px system-ui'; x.fillText('SI Reader', 10, 19);
    x.fillStyle = '#7ce8ff'; x.font = 'bold 10px monospace'; x.fillText('BT ●', 124, 18);
    // portrait vertical borehole deflection curve
    x.strokeStyle = 'rgba(255,255,255,.16)'; x.strokeRect(10, 36, 140, 112);
    x.beginPath(); x.moveTo(80, 36); x.lineTo(80, 148); x.stroke();
    x.strokeStyle = '#4fd1c5'; x.lineWidth = 2.5; x.beginPath();
    for (let i = 0; i <= 10; i++) { const y = 42 + i * 10, vx = 80 + Math.sin(i * .55) * 14 + (i > 5 ? (i - 5) * 5 : 0); i ? x.lineTo(vx, y) : x.moveTo(vx, y); }
    x.stroke();
    x.fillStyle = '#9bb2c2'; x.font = 'bold 10px monospace'; x.fillText('DEPTH   A0    B0', 12, 164);
    x.fillStyle = '#d6e6f0'; x.font = '10px monospace';
    for (let i = 0; i < 5; i++) x.fillText(`${(5 - i * .5).toFixed(1)}m  ${String(18 + i * 11).padStart(4)}  ${String(-6 + i * 3).padStart(4)}`, 12, 180 + i * 13);
    x.fillStyle = '#24a85a'; x.fillRect(16, 240, 128, 16);
    x.fillStyle = '#fff'; x.font = 'bold 10px system-ui'; x.textAlign = 'center'; x.fillText('RECORD 0.5 m', 80, 252);
    const sc = new THREE.Mesh(new THREE.PlaneGeometry(.094, .166), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv) }));
    sc.rotation.x = -Math.PI / 2; sc.position.y = .0085; t.add(sc);
    t.position.set(.04, -.64, .09); t.rotation.set(-.42, Math.PI, 0); return t;
  }
  // anodized red circular slotted cable-hold puck (RST/DGSI style) with chamfered silver center bore & V-slot
  function makeRedPuck() {
    const p = new THREE.Group();
    const redAnod = new THREE.MeshStandardMaterial({ color: 0xc91e28, roughness: .28, metalness: .55, side: THREE.DoubleSide });
    const slotA = .92;   // ~53 deg V-slot cutout
    const shape = new THREE.Shape();
    const R = .068, rIn = .012;
    shape.absarc(0, 0, R, slotA / 2, Math.PI * 2 - slotA / 2, false);
    shape.lineTo(Math.cos(Math.PI * 2 - slotA / 2) * rIn, Math.sin(Math.PI * 2 - slotA / 2) * rIn);
    shape.absarc(0, 0, rIn, Math.PI * 2 - slotA / 2, slotA / 2, true);
    shape.closePath();
    const discGeo = new THREE.ExtrudeGeometry(shape, { depth: .022, bevelEnabled: true, bevelThickness: .004, bevelSize: .003, bevelSegments: 2, curveSegments: 24 });
    discGeo.rotateX(Math.PI / 2); discGeo.translate(0, .026, 0);
    p.add(new THREE.Mesh(discGeo, redAnod));
    const colGeo = new THREE.CylinderGeometry(.020, .014, .026, 18, 1, true, slotA / 2, Math.PI * 2 - slotA);
    colGeo.rotateY(Math.PI / 2);
    const colM = new THREE.Mesh(colGeo, MET); colM.position.y = .014; p.add(colM);
    return p;
  }


  // kind: 'wl' | 'si' (read the SI) | 'saa' (install an SAA in the SI casing)
  function start(o, kind) {
    kind = kind || kindOf(o); const P = o.m.root.position.clone(), seed = hash(lbl(o));
    plc.unlock(); LAYOUT.close?.(); hint.classList.add('hidden');
    saved = { pos: camera.position.clone(), quat: camera.quaternion.clone(), fov: camera.fov, near: camera.near };
    o.m.root.children.forEach(c => { if (!c.isCSS2DObject) { c.userData.simHid = c.visible; c.visible = false; } });
    while (g.children.length) g.remove(g.children[0]); puffs.length = 0;
    g.position.copy(P); g.visible = true;
    const ang = Math.atan2(camera.position.x - P.x, camera.position.z - P.z), th = ang + Math.PI;
    const wl = kind === 'wl', top = wl ? .84 : .9, rad = wl ? .055 : .085;
    if (wl) {
      const casing = cyl(rad, top, mats.pvc, 18); casing.position.y = top / 2; g.add(casing);
    } else {
      // true hollow open-top SI casing so peering into the mouth looks cleanly down into the dark bore (no X-ray bleed)
      const casingWall = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, top, 20, 1, true), mats.red);
      casingWall.position.y = top / 2; g.add(casingWall);
      const casingTop = new THREE.Mesh(new THREE.RingGeometry(.038, rad, 20).rotateX(-Math.PI / 2), mats.red);
      casingTop.position.y = top; g.add(casingTop);
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(.048, .048, .05, 20, 1, true), new THREE.MeshStandardMaterial({ color: 0xd5d9dc, roughness: .35, metalness: .7, side: THREE.DoubleSide }));
      rim.position.y = top + .005; g.add(rim);
      const lip = new THREE.Mesh(new THREE.RingGeometry(.038, .050, 20).rotateX(-Math.PI / 2), mats.alu);
      lip.position.y = top + .03; g.add(lip);
    }
    const hole = new THREE.Mesh(new THREE.CircleGeometry(rad * .82, 18).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x050607 }));
    hole.position.y = top + .001; hole.visible = wl; g.add(hole);
    const [kx, kz] = rotY(-.45, -.15, th), capOff = wl ? cyl(.064, .07, mats.pvc, 14) : cyl(.102, .12, mats.alu, 16);
    capOff.rotation.x = Math.PI / 2; capOff.position.set(kx, gyAt(P, kx, kz) + (wl ? .064 : .102), kz); g.add(capOff);
    const ch = CREW.makeCharacter({ hat: CREW.HATS[0], seed: 7, body: ME.b, gear: 'none', outfit: CREWENV.outfit });
    // water level: the tape straight ahead at arm's length; SI / SAA: right hand over the casing
    const [ox, oz] = wl ? rotY(.05, .72, th) : rotY(.2, .42, th), cx = -ox, cz = -oz;
    ch.root.position.set(cx, gyAt(P, cx, cz), cz); ch.root.rotation.y = th; g.add(ch.root);
    const s = { o, kind, P, top, rad, ch, wl, ang, th, cx, cz, d: 0, t: 0, phase: 'go', lit: false, seed, coilBuilt: -1, look: 0, pull: 0 };
    s.line = rope(wl ? mats.white : kind === 'saa' ? SAAC : mats.cable, wl ? .004 : kind === 'saa' ? .012 : .005); s.line2 = rope(s.line.material, s.line.userData.r); g.add(s.line, s.line2);
    if (wl) {
      s.reel = wlReel(); s.reel.rotation.y = th; g.add(s.reel);
      const [rx, rz] = rotY(0, .4, th); s.reel.position.set(cx + rx, ch.root.position.y + .5, cz + rz);   // held in front, at the waist
      s.wat = 3.0; s.phase = 'lower';
    } else if (kind === 'si') {
      s.reel = siReel(); s.reel.rotation.y = th; g.add(s.reel); const [rx, rz] = rotY(.2, 1.15, th); s.reel.position.set(cx + rx, gyAt(P, cx + rx, cz + rz), cz + rz);   // straight ahead, just past the casing
      s.probe = siProbe(); s.probe.rotation.y = Math.PI / 4; g.add(s.probe);
      // red slotted cable-hold puck: rests beside cap during gravity lower, then seats onto casing rim for 0.5 m survey pull-ups
      s.puck = makeRedPuck(); s.puck.rotation.y = th + Math.PI / 2;
      const [px0, pz0] = rotY(-.32, -.24, th);
      s.puckRest = new THREE.Vector3(px0, gyAt(P, px0, pz0) + .002, pz0);
      s.puckOn = new THREE.Vector3(0, top + .030, 0);
      s.puck.position.copy(s.puckRest); g.add(s.puck);
      // subtle matte gold-yellow 0.5 m cable ferrule (seats cleanly into the red puck slot at each reading stop)
      s.ferrule = cyl(.0072, .018, M(0xc79e18), 12); s.ferrule.visible = false; g.add(s.ferrule);
      const [qx, qz] = rotY(.6, .3, th); s.coil = new THREE.Group(); s.coil.position.set(cx + qx, gyAt(P, cx + qx, cz + qz), cz + qz); g.add(s.coil);
      s.tab = tablet(); ch.armL.add(s.tab); s.bottom = 5; s.d = -.38; s.phase = 'insert';
    } else {
      const [rx, rz] = rotY(0, 1.25, th); s.horse = sawhorse(); s.horse.rotation.y = th + Math.PI; s.horse.position.set(rx, gyAt(P, rx, rz), rz); g.add(s.horse);   // 1.25 m beyond the casing, reel feeding off the top towards it
      s.build = saaParts(); s.build.P.rotation.y = Math.PI; g.add(s.build.P); s.ham = hammer(); s.ham.visible = false; ch.armR.add(s.ham);
      s.capRing = cyl(.1, .06, mats.alu, 16); s.capRing.position.y = top + .03; s.capRing.visible = false; g.add(s.capRing);
      s.green = new THREE.Group(); s.green.add(cyl(.095, .1, M(0x2f8f3a), 16)); s.green.position.y = top + .9; s.green.visible = false; g.add(s.green);
      s.phase = 'saa'; s.step = -1;
      puff(new THREE.Vector3(rx, gyAt(P, rx, rz) + .6, rz), 12, 1);
    }
    // inside the pipe: SI has a real depth-tested dark recessed tunnel inside the casing (always visible down the mouth, zero X-ray)
    const iR = wl ? .046 : .037, dep = wl ? 5 : .78;
    s.inside = interior(iR, dep, wl ? 'wl' : 'si'); s.inside.position.y = wl ? top : top + .028; s.inside.visible = !wl; g.add(s.inside);
    s.inRope = rope(wl ? new THREE.MeshBasicMaterial({ color: 0xf4f4ee, depthTest: false }) : mats.cable, wl ? .003 : .0045);
    if (wl) s.inRope.renderOrder = 23;
    s.inRope.visible = false; g.add(s.inRope);
    s.inMarks = [];
    if (kind === 'si') {
      const mkM = new THREE.MeshStandardMaterial({ color: 0xb58d18, roughness: .75, metalness: .05 });
      for (let i = 0; i < 3; i++) { const m = cyl(.0054, .014, mkM, 10); m.visible = false; g.add(m); s.inMarks.push(m); }
    }
    s.inProbe = wl ? wlProbe() : siProbe(); s.inProbe.rotation.y = Math.PI / 4;
    if (wl) s.inProbe.traverse(m => { if (m.material) { m.material = m.material.clone(); m.material.depthTest = false; m.renderOrder = 25; } });
    s.inProbe.visible = false; g.add(s.inProbe);
    if (wl) { s.water = new THREE.Mesh(new THREE.CircleGeometry(iR, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x2b5d78, transparent: true, opacity: .9, depthTest: false })); s.water.renderOrder = 22; s.water.position.y = top - s.wat; s.water.visible = false; g.add(s.water); }
    st = s; speed = 1;
    camYaw = ang + (kind === 'saa' ? 1.9 : 2.3); camPitch = kind === 'saa' ? .42 : .36; camDist = kind === 'saa' ? 5.2 : 3.1; view = 'crew';
    S.on = true; ui.classList.remove('hidden'); $('cross').style.display = 'none'; $('help').style.visibility = 'hidden'; caption(); kick();
  }
  function stop() {
    if (!st) return; beep(false);
    if (ac && ac.state === 'running') ac.suspend().catch(() => {});
    if (!st.swapped) st.o.m.root.children.forEach(c => { if (!c.isCSS2DObject && 'simHid' in c.userData) { c.visible = c.userData.simHid; delete c.userData.simHid; } });
    if (st.tab) { st.tab.removeFromParent(); g.add(st.tab); }
    if (st.ham) { st.ham.removeFromParent(); g.add(st.ham); }
    st.ch.dispose && st.ch.dispose(); st.ch.root.removeFromParent();       // the crew's materials are shared: never dispose them here
    const keep = new Set([...Object.values(mats), MET, WOOD, GALVM, SAAC]);
    g.traverse(m => { if (m.geometry && m.geometry !== UNIT) m.geometry.dispose(); for (const x of [].concat(m.material || [])) if (!keep.has(x)) { x.map && x.map !== PUFF && x.map.dispose(); x.dispose(); } });
    while (g.children.length) g.remove(g.children[0]); puffs.length = 0; g.visible = false;
    camera.position.copy(saved.pos); camera.quaternion.copy(saved.quat); camera.fov = saved.fov; camera.near = saved.near; camera.updateProjectionMatrix();
    st = null; S.on = false; ui.classList.add('hidden'); $('cross').style.display = mode === 'walk' || mode === 'fly' ? 'block' : 'none'; $('help').style.visibility = ''; kick();
  }
  // the SI becomes an SAA station (this session only): swap the model, keep its label
  function swapToSAA() {
    const o = st.o, old = o.m.root, par = old.parent, lb = o.lbl; if (!par) return;
    const m = CREW.makeInstrument('SAA'); m.root.userData.st = o; m.root.position.copy(old.position); m.root.rotation.y = Math.PI;
    par.remove(old); CREW.disposeObj(old); par.add(m.root); if (lb) { m.root.add(lb); lb.position.y = 3.95; }
    o.m = m; o.main = 'SAA'; o.items.push({ n: o.items[0].n, t: 'SAA', raw: 'SAA (simulated install)' }); st.swapped = true;
  }
  const STEP = { saa0: 'Setting up: casing cap on, SAA reel on the sawhorse', saa1: 'Feeding the SAA down the casing', saa2: 'Compression test', saa3: 'Green cap on', saa4: 'Building the station' };
  function caption() {
    if (!st) return;
    const step = st.kind === 'saa' && STEP[st.cap] ? `<b>${STEP[st.cap]}</b> · `
      : st.kind === 'si' ? `<b>${st.phase === 'turn' ? 'Rotating probe 180° (A0 → A180)' : (st.pass === 2 ? 'Pass 2 · A180' : 'Pass 1 · A0')}</b> · ` : '';
    const spdBtn = `<button type="button" data-spd style="border:1px solid rgba(255,255,255,.22);background:${speed > 1 ? 'rgba(79,209,197,.26)' : 'rgba(255,255,255,.08)'};color:${speed > 1 ? '#4fd1c5' : '#e6ecef'};border-radius:999px;padding:1px 9px;font:600 11px system-ui;cursor:pointer" title="Speed up simulation (F)">${speed}× speed</button>`;
    ui.innerHTML = `<span>${step}<span style="opacity:.75">${st.kind === 'saa' ? '' : `<b>V</b> ${view === 'pov' ? 'crew view' : 'look down the pipe'} · `}<b>F</b> speed · <b>drag</b> orbit · <b>Esc</b> ${st.kind === 'saa' ? 'skip' : 'leave'}</span></span>${spdBtn}`;
  }
  // ---- keys / mouse ----
  let hintO = null;
  addEventListener('keydown', e => {
    if (e.target.closest?.('input,textarea,select')) return;
    if (!S.on) {
      if (mode !== 'walk' || e.repeat) return;
      if (e.code === 'KeyE') { const o = nearest(); if (o) { e.preventDefault(); e.stopImmediatePropagation(); start(o, kindOf(o) === 'si' ? 'si' : 'wl'); } }
      else if (e.code === 'KeyI' && hintO && kindOf(hintO) === 'si') { e.preventDefault(); e.stopImmediatePropagation(); start(hintO, 'saa'); }
      return;
    }
    const c = e.code; if (['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyE', 'KeyV', 'Enter', 'Escape', 'KeyC', 'KeyT', 'KeyF', 'KeyG', 'KeyI'].includes(c)) { e.preventDefault(); e.stopImmediatePropagation(); }
    if (c === 'Escape') { if (st.kind === 'saa' && !st.swapped) { swapToSAA(); } return stop(); }
    if (c === 'KeyF' && !e.repeat) { cycleSpeed(); return; }
    if (c === 'KeyV' && !e.repeat && st.kind !== 'saa') { view = view === 'pov' ? 'crew' : 'pov'; caption(); kick(); }
  }, true);
  let drag = null;
  renderer.domElement.addEventListener('pointerdown', e => { if (!S.on) return; drag = [e.clientX, e.clientY]; e.stopImmediatePropagation(); }, true);
  addEventListener('pointermove', e => { if (!S.on || !drag) return; camYaw -= (e.clientX - drag[0]) * .006; camPitch = Math.max(.08, Math.min(1.35, camPitch + (e.clientY - drag[1]) * .005)); drag = [e.clientX, e.clientY]; kick(); });
  addEventListener('pointerup', () => { drag = null; });
  addEventListener('pointercancel', () => { drag = null; });
  addEventListener('blur', () => { drag = null; });
  addEventListener('pagehide', () => { try { if (ac) { ac.close(); ac = null; osc = null; gain = null; } } catch (e) {} });
  renderer.domElement.addEventListener('wheel', e => { if (!S.on) return; e.preventDefault(); e.stopImmediatePropagation(); camDist = Math.max(1.1, Math.min(9, camDist * (e.deltaY > 0 ? 1.1 : .9))); kick(); }, { capture: true, passive: false });
  const A = new THREE.Vector3(), B = new THREE.Vector3(), HW = new THREE.Vector3();
  // a cable hanging between two points: a soft dip in the middle (tube rebuilt each frame, a few hundred vertices)
  function sag(m, a, b, dip) {
    const mid = a.clone().add(b).multiplyScalar(.5); mid.y = Math.min(a.y, b.y) - dip * Math.min(1, a.distanceTo(b) / 1.5);
    const c = new THREE.QuadraticBezierCurve3(a.clone(), mid, b.clone());
    if (m.geometry !== UNIT) m.geometry.dispose(); m.geometry = new THREE.TubeGeometry(c, 18, m.userData.r, 5, false);
    m.position.set(0, 0, 0); m.quaternion.identity(); m.scale.set(1, 1, 1);
  }
  // smooth multi-point curved cable (natural arch over probe/pulley and straight down into the casing)
  function splineCord(m, pts) {
    const c = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', .45);
    if (m.geometry !== UNIT) m.geometry.dispose();
    m.geometry = new THREE.TubeGeometry(c, 32, m.userData.r, 6, false);
    m.position.set(0, 0, 0); m.quaternion.identity(); m.scale.set(1, 1, 1);
  }
  const handIn = arm => g.worldToLocal(arm.localToWorld(HW.copy(HAND))).clone();
  const sm = (a, b, k) => a + (b - a) * Math.max(0, Math.min(1, k));
  function moveCrew(x, z, face) { const s = st; s.ch.root.position.set(x, gyAt(s.P, x, z), z); s.ch.root.rotation.y = face; }

  // ---- per frame ----
  let hintT = 0;
  function frame(dt) {
    if (!S.on) {
      if ((hintT -= dt) > 0) return; hintT = .2;
      const o = INSTR.stations.length ? nearest() : null;
      if (o !== hintO) {
        hintO = o; hint.classList.toggle('hidden', !o);
        const pad = PAD.idx != null;
        if (o) hint.innerHTML = `<div class="hd"><b>${esc(lbl(o))}</b><span>${kindOf(o) === 'wl' ? 'Standpipe' : 'SI'}</span></div>` + (kindOf(o) === 'wl'
          ? `<button type="button" data-k="wl" class="act"><kbd>${pad ? 'A' : 'E'}</kbd>Water level</button>`
          : `<button type="button" data-k="si" class="act"><kbd>${pad ? 'A' : 'E'}</kbd>Read SI</button><button type="button" data-k="saa" class="act"><kbd>I</kbd>Install SAA</button>`);
      }
      return;
    }
    if (!T || !st.o.m.root.parent) return stop();
    const sdt = dt * speed;
    const s = st; s.t += sdt; let feed = 0; stepPuffs(sdt);
    const C = s.ch; s.ch.update(sdt, { speed: 0, action: 'idle' });
    if (s.wl) {
      if (s.phase === 'lower') { s.d = Math.min(s.wat, s.d + sdt * 2.6); feed = 1; if (s.d >= s.wat) { s.phase = 'wet'; s.wt = 0; s.lit = true; beep(true); } }
      else if (s.phase === 'wet') { s.wt += sdt; if (s.wt > 1.8) { s.phase = 'up'; s.lit = false; beep(false); } }
      else if (s.phase === 'up') { s.d = Math.max(0, s.d - sdt * 3.2); feed = -1; if (s.d <= 0) { if ((s.end = (s.end || 0) + sdt) > .6) return stop(); } }
      const R = s.reel.userData; R.led.material.color.set(s.lit ? 0xff2a1a : 0x3a0b0b); R.glow.material.opacity = s.lit ? .95 : 0; R.hub.rotation.x = s.d * 6;
      // left hand on the carry handle, right hand turning the crank
      C.armL.rotation.set(-.72, 0, .22); C.head.rotation.x = .38;
      const a = s.d * 6; C.armR.rotation.set(-.95 + .22 * Math.sin(a), 0, -.18 + .12 * Math.cos(a));
      const out = s.reel.localToWorld(A.copy(R.out)).sub(g.position);
      seg(s.line, out, B.set(0, s.top + .015, 0), s.line.userData.r); s.line2.visible = false;
    } else if (s.kind === 'si') siFrame(sdt, s, C);
    else saaFrame(sdt, s, C);
    // view down the pipe
    const pov = view === 'pov' && s.kind !== 'saa', depth = s.wl ? s.d : Math.max(0, s.d);
    s.ch.root.visible = !pov;
    if (s.wl) { s.inside.visible = pov; s.inProbe.visible = pov && depth > 0; }
    else { s.inside.visible = true; s.inProbe.visible = pov && depth > 0 && depth < 0.72; }
    s.inRope.visible = pov; if (s.water) s.water.visible = pov;
    // keep the external cable + red puck + ferrule visible in SI POV too so you clearly see the cable emerging out of the casing!
    if (s.line2 && s.kind === 'si') s.line2.visible = false;
    s.inProbe.position.set(0, s.top - depth - (s.wl ? .15 : .68), 0);
    const cableEnd = s.wl ? (depth > 0 ? Math.min(s.top - .04, s.top - depth) : s.top - .25) : s.top - .72;
    seg(s.inRope, B.set(0, s.top + .055, 0), A.set(0, cableEnd, 0), s.inRope.userData.r);
    if (s.inMarks && s.inMarks.length) {
      const rem = depth % 0.5;
      for (let i = 0; i < s.inMarks.length; i++) {
        const my = s.top + .02 - rem - i * 0.5;
        const showM = pov && depth > 0.1 && my <= s.top + .05 && my >= s.top - .45;
        s.inMarks[i].visible = showM;
        if (showM) s.inMarks[i].position.set(0, my, 0);
      }
    }
    if (s.water) { const sc = s.lit ? 1 + .05 * Math.sin(performance.now() / 80) : 1; s.water.scale.set(sc, 1, sc); }
    const Cc = new THREE.Vector3(g.position.x, g.position.y + s.top, g.position.z);
    if (pov) {
      camera.fov = s.wl ? 44 : 40; camera.near = .02; camera.updateProjectionMatrix();
      if (s.wl) {
        camera.position.set(Cc.x, Cc.y + .28, Cc.z);
        camera.lookAt(Cc.x + .001, Cc.y - 1.5, Cc.z);
      } else {
        const [ox, oz] = rotY(-.075, -.13, s.th);
        camera.position.set(Cc.x + ox, Cc.y + .36, Cc.z + oz);
        camera.lookAt(Cc.x, Cc.y - .04, Cc.z);
      }
    } else {
      camera.fov = saved.fov; camera.near = .05; camera.updateProjectionMatrix();
      const hz = Math.cos(camPitch) * camDist, ly = s.kind === 'saa' ? .8 : .05;
      camera.position.set(Cc.x + Math.sin(camYaw) * hz, Cc.y + ly + Math.sin(camPitch) * camDist, Cc.z + Math.cos(camYaw) * hz);
      camera.lookAt(Cc.x, Cc.y + ly, Cc.z);
    }
    kick();
  }
  // SI: probe in, gravity lower straight down bore (no pulley), place red slotted cable-hold puck on rim, then pull 0.5 m at a time seating cable on puck & reading vertical phone
  function siFrame(dt, s, C) {
    let feed = 0;
    if (s.phase === 'insert') { s.d = Math.min(0, s.d + dt * .3); if (s.d >= 0) s.phase = 'lower'; }
    else if (s.phase === 'lower') { s.d = Math.min(s.bottom, s.d + dt * 1.15); feed = 1; if (s.d >= s.bottom) { s.phase = 'settle'; s.wt = 0; } }
    else if (s.phase === 'settle') { s.wt += dt; if (s.wt > 1.5) { s.phase = 'survey'; s.look = 1; s.wt = 0; } }
    else if (s.phase === 'survey') {
      if (!s.pull) { s.wt += dt; if (s.wt > .9 && s.d > .5 + 1e-6) { s.pull = 1; s.pullFrom = s.d; } }
      else { s.pull = Math.max(0, s.pull - dt / .8); s.d = Math.max(.5, s.pullFrom - .5 * Math.min(1, (1 - s.pull) * 1.3)); if (!s.pull) { s.d = Math.max(.5, +(s.pullFrom - .5).toFixed(1)); s.look = 1; s.wt = 0; tone(1800, .06); if (s.d <= .5 + 1e-6) { s.phase = 'out'; s.wt = 0; } } }
    } else if (s.phase === 'out') { s.d = Math.max(-.38, s.d - dt * .6); if (s.d <= -.38) { s.wt = 0; if ((s.pass || 1) === 1) { s.phase = 'turn'; s.pass = 2; caption(); } else s.phase = 'done'; } }
    else if (s.phase === 'turn') {
      // full 180° flip (A0 -> A180) with smooth ease-in-out and synced POV probe orientation
      s.wt += dt;
      const u = Math.max(0, Math.min(1, (s.wt - .25) / 1.4));
      const ease = u * u * (3 - 2 * u);
      const rot = Math.PI / 4 + Math.PI * ease;
      s.probe.rotation.y = rot;
      if (s.inProbe) s.inProbe.rotation.y = rot;
      if (s.wt > 2.0) { s.probe.rotation.y = Math.PI / 4 + Math.PI; if (s.inProbe) s.inProbe.rotation.y = s.probe.rotation.y; s.phase = 'insert'; s.wt = 0; caption(); }
    }
    else if (s.phase === 'done') { s.wt += dt; if (s.wt > 1.2) return stop(); }
    s.look = Math.max(0, s.look - dt / 1.1);
    s.reel.userData.hub.rotation.x = -Math.min(Math.max(s.d, 0), s.bottom) * 2;   // top of the drum turns toward the casing (−z) as cable pays out
    const pulled = s.pass === 2 || ['survey', 'out', 'done', 'turn'].includes(s.phase) ? s.bottom - Math.max(s.d, 0) : 0;   // the second pass goes back down off the coil
    if (Math.abs(pulled - s.coilBuilt) > .02) { buildCoil(pulled); s.coilBuilt = pulled; }
    const ins = s.d < 0 || s.phase === 'turn', w = Math.sin(s.t * 9);
    const pullU = s.pull ? Math.sin((1 - s.pull) * Math.PI) : 0;
    const puckActive = s.phase === 'settle' || s.phase === 'survey';
    if (s.puck) {
      const tgt = puckActive ? s.puckOn : s.puckRest;
      s.puck.position.lerp(tgt, Math.min(1, dt * 10));
    }
    if (ins) { const k = Math.min(1, -s.d / .38); C.armR.rotation.set(-1.0 - .55 * k, 0, .02); C.armL.rotation.set(-1.0 - .55 * k, 0, -.36); C.head.rotation.x = .4 - .22 * k; }
    else if (feed) { C.armR.rotation.set(-.82 + .14 * w, 0, .06); C.armL.rotation.set(-.76 - .14 * w, 0, -.28); C.head.rotation.x = .42; }   // guiding gravity feed smoothly
    else { C.armR.rotation.set(-.78 - .78 * pullU, 0, .1); C.armL.rotation.set(s.look > 0 ? sm(-.55, -1.16, s.look * 3) : -.55, 0, -.12); C.head.rotation.x = s.look > 0 ? .52 : .32; C.upper.rotation.x = .1 * pullU; }
    s.tab.visible = !ins && !feed;
    const hR = handIn(C.armR), from = pulled > 0 ? coilTop() : s.reel.localToWorld(A.copy(s.reel.userData.out)).sub(g.position);
    s.probe.visible = ins;
    if (s.ferrule) {
      const showF = puckActive && !s.pull;
      s.ferrule.visible = showF;
      if (showF) s.ferrule.position.set(0, s.top + .064, 0);   // 0.5 m cable ferrule seated squarely on top of the red puck!
    }
    if (ins) {
      // keep probe centered straight over the open casing bore; arch the black SI cord cleanly off the top connector toward the reel
      const py = s.top - s.d - .34;
      s.probe.position.set(0, py, 0);
      const pTop = new THREE.Vector3(0, py + .71, 0);
      const dx = from.x - pTop.x, dz = from.z - pTop.z, hd = Math.hypot(dx, dz) || 1;
      const ux = dx / hd, uz = dz / hd;
      splineCord(s.line, [
        pTop,
        new THREE.Vector3(ux * .10, pTop.y + .06, uz * .10),
        new THREE.Vector3(ux * .22, pTop.y - .16, uz * .22),
        new THREE.Vector3(from.x * .62, Math.max(from.y + .18, s.top - .12), from.z * .62),
        from,
      ]);
      s.line2.visible = false;
    } else if (feed) {
      // gravity lower: NO pulley — cable feeds cleanly from reel through worker's guiding hand straight down the open bore
      const rimIn = new THREE.Vector3(0, s.top + .04, 0);
      const deepIn = new THREE.Vector3(0, s.top - .22, 0);
      const midReel = new THREE.Vector3((from.x + hR.x) * .5, Math.min(from.y, hR.y) - .09, (from.z + hR.z) * .5);
      splineCord(s.line, [from, midReel, hR, new THREE.Vector3(hR.x * .25, s.top + .14, hR.z * .25), rimIn, deepIn]);
      s.line2.visible = false;
    } else {
      // survey pull-up with red puck seated on casing rim: cable exits cleanly through red puck's silver slot -> worker's hand (or gently draped when resting on puck!) -> coil/reel
      const puckTop = new THREE.Vector3(0, s.top + .065, 0);
      const deepIn = new THREE.Vector3(0, s.top - .22, 0);
      if (s.pull) {
        const midPull = new THREE.Vector3((from.x + hR.x) * .5, Math.min(from.y, hR.y) - .08, (from.z + hR.z) * .5);
        splineCord(s.line, [from, midPull, hR, new THREE.Vector3(hR.x * .2, s.top + .18, hR.z * .2), puckTop, deepIn]);
      } else {
        // stopped at 0.5 m mark: cable sits right in the red puck slot, curving smoothly down to the coil on the ground
        const dx = from.x, dz = from.z, hd = Math.hypot(dx, dz) || 1;
        splineCord(s.line, [
          from,
          new THREE.Vector3(from.x * .65, Math.max(from.y + .14, s.top - .25), from.z * .65),
          new THREE.Vector3((dx / hd) * .12, s.top + .06, (dz / hd) * .12),
          puckTop,
          deepIn,
        ]);
      }
      s.line2.visible = false;
    }
  }
  // SAA install, about a minute: reel on the sawhorse, feed it down, compression test, green cap, then the station
  // goes up in quick cartoon cuts (puff of smoke, crew somewhere else with a hammer, the part pops in)
  function saaFrame(dt, s, C) {
    const t = s.t, hsP = s.horse.localToWorld(A.copy(s.horse.userData.out)).sub(g.position);
    const cap = t < 4 ? 'saa0' : t < 26 ? 'saa1' : t < 32 ? 'saa2' : t < 36 ? 'saa3' : 'saa4'; if (cap !== s.cap) { s.cap = cap; caption(); }
    s.ham.visible = false; C.upper.rotation.x = 0;
    if (t < 4) { if (t > 1.2 && !s.capRing.visible) { s.capRing.visible = true; tone(600, .05); } C.armR.rotation.set(-.9, 0, .05); C.armL.rotation.set(-.9, 0, -.3); C.head.rotation.x = .4; s.line.visible = s.line2.visible = false; }
    else if (t < 26) {                                     // feed the SAA off the top of the reel, down the casing, hand over hand
      const w = Math.sin(t * 7); s.horse.userData.hub.rotation.x = (t - 4) * .9;   // top of the reel turns toward the casing as the SAA pays off
      C.armR.rotation.set(-.95 + .3 * w, 0, .05); C.armL.rotation.set(-.95 - .3 * w, 0, -.3); C.head.rotation.x = .45;
      const hR = handIn(C.armR); s.line.visible = s.line2.visible = true; seg(s.line, hsP, hR, s.line.userData.r); seg(s.line2, hR, B.set(0, s.top + .03, 0), s.line2.userData.r);
    } else if (t < 32) {                                   // compression: push down on the extension tube, a few presses
      const p = Math.max(0, Math.sin((t - 26) * 3.2)); C.armR.rotation.set(-.55 - .2 * p, 0, .05); C.armL.rotation.set(-.55 - .2 * p, 0, -.25); C.upper.rotation.x = .35 * p; C.head.rotation.x = .5;
      s.line.visible = false; seg(s.line2, B.set(0, s.top + .35 - .08 * p, 0), A.set(0, s.top, 0), .02); s.line2.visible = true;
    } else if (t < 36) {                                   // green cap drops on and twists
      s.line2.visible = false; s.green.visible = true; const u = Math.min(1, (t - 32) / 1.4); s.green.position.y = s.top + .9 - .87 * (u * u); s.green.rotation.y = u * 3; s.capRing.visible = u < .97;   // the cap seats over the collar
      if (u >= 1 && !s.capped) { s.capped = true; tone(420, .08, 'triangle'); } C.armR.rotation.set(-1.1, 0, .05); C.armL.rotation.set(-.4, 0, -.2);
    } else {                                               // the build: one part every ~4.5 s
      const k = Math.min(s.build.steps.length - 1, Math.floor((t - 36) / 4.5)), lt = (t - 36) - k * 4.5;
      if (k !== s.step) {
        if (s.horse.visible) { puff(s.horse.position.clone().setY(s.horse.position.y + .8), 12, 1.2); s.horse.visible = false; }   // the reel goes away first
        s.step = k; const part = s.build.steps[k], wp = new THREE.Vector3(); part.getWorldPosition(wp); wp.sub(g.position);
        const ax = Math.atan2(wp.x, wp.z), stand = [wp.x + Math.sin(ax) * .7, wp.z + Math.cos(ax) * .7];
        puff(new THREE.Vector3(C.root.position.x, C.root.position.y + .9, C.root.position.z), 8, .8);
        moveCrew(stand[0], stand[1], Math.atan2(wp.x - stand[0], wp.z - stand[1])); puff(new THREE.Vector3(stand[0], C.root.position.y + .9, stand[1]), 8, .8);
        s.partY = wp.y;
      }
      const part = s.build.steps[k], swing = lt < 3 ? Math.abs(Math.sin(lt * 7)) : 0;
      s.ham.visible = lt < 3; C.armR.rotation.set(-2.3 + 1.6 * swing, 0, .1); C.armL.rotation.set(-.6, 0, -.2); C.head.rotation.x = s.partY > 1.6 ? -.4 : .2;
      if (lt < 3 && Math.floor(lt * 7 / Math.PI) !== s.hit) { s.hit = Math.floor(lt * 7 / Math.PI); tone(260 + Math.random() * 60, .07, 'square', .05); }
      if (lt > 2.2 && part.scale.x < .01) { puff(part.getWorldPosition(new THREE.Vector3()).sub(g.position), 10, .7); }
      const pk = Math.max(0, Math.min(1, (lt - 2.2) / .5)), bounce = pk < 1 ? pk * (1 + .35 * Math.sin(pk * Math.PI)) : 1;
      part.scale.copy(part.userData.home).multiplyScalar(Math.max(.001, bounce));
      for (let i = 0; i < k; i++) s.build.steps[i].scale.copy(s.build.steps[i].userData.home);
      if (t > 36 + s.build.steps.length * 4.5 + .5 && !s.swapped) {          // done: the real station replaces the parts
        puff(new THREE.Vector3(.4, 1.6, 0), 18, 2); s.build.P.visible = false; s.green.visible = false; s.capRing.visible = false; s.horse.visible = false;
        s.casingHide = true; g.children.forEach(c => { if (c.geometry && c.position.y < 1.2 && c !== C.root && !c.isSprite) c.visible = false; });
        swapToSAA(); toast(`${lbl(s.o)}: SAA installed (simulation)`, 2500); s.endT = t;
      }
      if (s.swapped && t - s.endT > 2.5) return stop();
    }
  }
  // the cable pulled up lies in a neat flat coil: rings of 0.3 m radius, one on top of the other
  const RING = 2 * Math.PI * .3;
  function buildCoil(L) {
    const c = st.coil; while (c.children.length) { const m = c.children.pop(); m.geometry.dispose(); }
    const full = Math.floor(L / RING), part = L / RING - full;
    for (let i = 0; i < full; i++) { const t = new THREE.Mesh(new THREE.TorusGeometry(.3 - (i % 2) * .012, .006, 6, 48).rotateX(Math.PI / 2), mats.cable); t.position.y = .007 + i * .011; c.add(t); }
    if (part > .01) { const t = new THREE.Mesh(new THREE.TorusGeometry(.3 - (full % 2) * .012, .006, 6, 32, part * Math.PI * 2).rotateX(Math.PI / 2), mats.cable); t.position.y = .007 + full * .011; c.add(t); }
    st.coilN = full + part;
  }
  function coilTop() { const n = st.coilN || 0, a = (n % 1) * Math.PI * 2, r = .3 - (Math.floor(n) % 2) * .012; return new THREE.Vector3(st.coil.position.x + Math.cos(a) * r, st.coil.position.y + .007 + Math.floor(n) * .011, st.coil.position.z + Math.sin(a) * r); }
  Object.defineProperty(S, 'st', { get: () => st });
  return Object.assign(S, { frame, start, stop, nearest });
})();

export { SIM };
