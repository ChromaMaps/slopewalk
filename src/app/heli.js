import 'sw/truck';   // keeps the start-up order: this file runs right after truck.js
import * as THREE from 'three';
import { CREW } from '../crew.js';
import { chainRoute, flightLine } from '../patrol.js';
import { $, toast, esc, scene, SKY, camera, orbit, kick, T, mode, vex } from 'sw/core';
import { heightAt, cellVal } from 'sw/load-terrain';
import { TOD_ON } from 'sw/terrain-mesh';
import { SITES } from 'sw/sites-3d';
import { ll } from 'sw/map';
import { setMode, keys, set_readoutStale } from 'sw/view';
import { ME, G, truck, set_driveVexSaved, driveVexSaved, te, tv, tf, tr, groundY, DCAM, _cq2, _ce } from 'sw/truck';
import { AUTO, STREAM } from 'sw/autoload';
import { TOD } from 'sw/sky';
import { WATER } from 'sw/water';
import { WEATHER } from 'sw/weather';
import { AB_INFRA } from 'sw/controls-ui';
import { HEADTRACK } from 'sw/start';

// ======================================================================
//  HELICOPTER — H1 flight, model, camera, HUD · H2 landings, ground effect, rotor wash · H3 cameras, lights, patrol autopilot
// ======================================================================
// Arcade plus: cyclic tilts the body and the tilt accelerates you (a = g·tan(tilt)); drag gives realistic coasting.
// Collective is a climb-rate command, so with no input it holds height. Releasing the cyclic auto-levels.
// Not modelled: blade aerodynamics, torque roll, vortex ring, autorotation. Physics on true elevations (Vert × = 1).
// Body frame like the truck: forward = local −Z, right = +X, up = +Y. Origin ≈ CG, skids HELI.skidH below.
const HELI = {
  skidH: 1.35, rotorR: 5.1,
  tiltMax: 0.5, tiltBoost: 0.62,       // rad: ≈ 250 km/h cruise; boost (Shift / LT / RT, analog) adds thrust and trims drag: ≈ 600 km/h flat out
  power: 1.4,                          // extra thrust once moving (full from 25 m/s), so a hover and a landing stay gentle
  climb: 6, vyDamp: 1.2,               // collective → max ≈ 5 m/s climb / sink in a hover, ×2 at speed and ×3 with boost
  yawMax: 1.2,                         // rad/s
  linDrag: 0.08, quadDrag: 0.0015,     // 1/s, 1/m
  ceiling: 500,                        // m above ground
  spool: 2.4,                          // quick rotor spool-up (~1 s to flying rpm)
  slopeMax: 8,                         // ° — steepest ground the skids can sit on (⚙ setting)
  landVy: 3, landVh: 5,                // m/s — touchdown faster than this is a hard landing / terrain strike
  resetAGL: 6,                         // m — where a hard landing puts you back
  hz: 120,
};
let heli = null;
const clamp1 = v => Math.max(-1, Math.min(1, v));
const heliThrust = (v, bst) => (1 + 0.6 * bst) * (1 + HELI.power * Math.min(1, v / 25));   // × g·tan(tilt)
const heliDrag = (v, bst) => (HELI.linDrag + HELI.quadDrag * v) * (1 - 0.5 * bst);          // 1/s

// ---------- model (light utility helicopter, ≈ 12 m long, 10.2 m rotor) ----------
const heliGroup = new THREE.Group(); heliGroup.visible = false; scene.add(heliGroup);
const heliParts = {};
let heliModel = null;
function buildHeliModel() {
  if (heliModel || !CREW.makeHeli) return;
  heliModel = CREW.makeHeli({ paint: ME.paint.heli });
  heliGroup.add(heliModel.root);
  // night glow around the lights (opacity follows 🌗 darkness)
  const glowTex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const g = c.getContext('2d'), gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, 'rgba(255,255,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 32, 32); return new THREE.CanvasTexture(c);
  })();
  const P = heliModel.parts;
  const glows = [0xff2a2a, 0x2aff5a, 0xffffff, 0xff3020].map((c, i) => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: c, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    sp.position.set(...P.lights[i]); sp.scale.setScalar(1.6); heliGroup.add(sp); return sp;
  });
  Object.assign(heliParts, { rotor: P.rotor, disc: P.disc, tail: P.tail, tailLight: P.tailLight, beacon: P.beacon, glows, controls: P.controls });
}
const heliShadow = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 2, 32, 32, 31);
  gr.addColorStop(0, 'rgba(0,0,0,0.5)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.visible = false; m.renderOrder = 1; scene.add(m); return m;
})();

// ---------- physics ----------
function nearestGround(x, z) {                       // closest point with LiDAR, searching outward in rings (corridor data is mostly no-data)
  if (isFinite(groundY(x, z))) return [x, z];
  const span = Math.max(T.x1 - T.x0, T.y1 - T.y0);
  for (let r = 4; r < span * 1.5; r *= 1.25) for (let k = 0, n = Math.max(12, Math.round(r / 3)); k < n; k++) {
    const a = k / n * 6.2832, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
    if (isFinite(groundY(px, pz)) && isFinite(groundY(px + 6, pz)) && isFinite(groundY(px - 6, pz)) && isFinite(groundY(px, pz + 6)) && isFinite(groundY(px, pz - 6))) return [px, pz];
  }
  return null;
}
function spawnHeli(x, z, yaw) {
  const q = nearestGround(x, z); if (!q) return null; [x, z] = q;
  const g = groundY(x, z);
  const s = { pos: new THREE.Vector3(x, 0, z), vel: new THREE.Vector3(), yaw, yawRate: 0, pitch: 0, roll: 0,
              rotor: 0, rpm: 0, landed: true, edge: false, ceiling: false, agl: 0, groundZ: g,
              gp: 0, gz: 0, sink: 0, skidSlope: NaN, event: '' };
  const gs = heliGround(s, x, z); s.groundZ = isFinite(gs) ? gs : g; s.pos.y = s.groundZ + HELI.skidH;
  return s;
}
// highest ground under the skid footprint (centre + 4 skid ends); −Infinity if none
const SKID_PTS = [[0, 0], [1.4, 0.95], [1.4, -0.95], [-1.3, 0.95], [-1.3, -0.95]];
const skidHs = new Float64Array(SKID_PTS.length);
function skidHeights(s, x, z) {                    // ground under centre, FR, FL, BR, BL → skidHs; returns the highest
  const fx = Math.sin(s.yaw), fz = -Math.cos(s.yaw), rx = Math.cos(s.yaw), rz = Math.sin(s.yaw);
  let g = -Infinity;
  for (let k = 0; k < SKID_PTS.length; k++) {
    const [f, r] = SKID_PTS[k], h = groundY(x + fx * f + rx * r, z + fz * f + rz * r);
    skidHs[k] = h; if (h > g) g = h;
  }
  return g;
}
function heliGround(s, x, z) { return skidHeights(s, x, z); }
// ground plane under the skids: x-rotation (nose up +), z-rotation (right side up +), slope °, mean height
const _skidAtt = { gp: 0, gz: 0, slope: 0, avg: 0 };
function skidAttitude() {
  const [, fr, fl, br, bl] = skidHs;
  if (!(isFinite(fr) && isFinite(fl) && isFinite(br) && isFinite(bl))) return null;
  const gp = Math.atan(((fr + fl) - (br + bl)) / 2 / 2.7), gz = Math.atan(((fr + br) - (fl + bl)) / 2 / 1.9);
  _skidAtt.gp = gp; _skidAtt.gz = gz; _skidAtt.slope = Math.atan(Math.hypot(Math.tan(gp), Math.tan(gz))) * 57.29578; _skidAtt.avg = (fr + fl + br + bl) / 4;
  return _skidAtt;
}
function hardReset(s, floor, why) {
  s.pos.y = floor + HELI.resetAGL; s.vel.set(0, 0, 0); s.yawRate = 0; s.pitch = 0; s.roll = 0;
  s.landed = false; s.gp = 0; s.gz = 0; s.sink = 0; s.agl = HELI.resetAGL; s.event = why;
}
function stepHeli(s, h, inp) {
  s.rpm += (1 - s.rpm) * Math.min(1, h * HELI.spool);
  const lift = s.rpm > 0.9;
  const parked = s.landed && inp.col <= 0;
  // cyclic → body tilt (eases in; released = auto-level)
  const bst = inp.boostAmt || 0, tmax = HELI.tiltMax + (HELI.tiltBoost - HELI.tiltMax) * bst;
  const tp = parked || !lift ? 0 : -inp.fwd * tmax, tr = parked || !lift ? 0 : inp.right * tmax;
  const kt = Math.min(1, h * 4);
  s.pitch += (tp - s.pitch) * kt; s.roll += (tr - s.roll) * kt;
  // pedals → yaw rate (slower on the ground)
  s.yawRate += ((lift ? inp.yaw : 0) * HELI.yawMax * (s.landed ? 0.4 : 1) - s.yawRate) * Math.min(1, h * 3.5);
  s.yaw += s.yawRate * h;
  // tilt accelerates the helicopter (a = g·tanθ), drag slows it
  const fx = Math.sin(s.yaw), fz = -Math.cos(s.yaw), rx = Math.cos(s.yaw), rz = Math.sin(s.yaw);
  const vh = Math.hypot(s.vel.x, s.vel.z), drag = heliDrag(vh, bst);
  const thrust = heliThrust(vh, bst), aF = G * Math.tan(-s.pitch) * thrust, aR = G * Math.tan(s.roll) * thrust;
  s.vel.x += (fx * aF + rx * aR - s.vel.x * drag) * h;
  s.vel.z += (fz * aF + rz * aR - s.vel.z * drag) * h;
  // collective = climb-rate command (holds height with no input)
  // ground effect: within one rotor diameter the air cushions a descent (sink rate eases off, response firms up)
  const ge = Math.max(0, 1 - s.agl / (2 * HELI.rotorR));
  let col = inp.col;
  if (col < 0) col *= (inp.boost ? 1.6 : 1) * (1 - 0.6 * ge);           // Shift + C: faster descent (too fast to land on)
  // By hand, climb and sink get faster with speed and boost. The extra sink fades out below 60 m, so landings stay the same.
  if (inp.lively) col *= 1 + (Math.min(1, vh / 25) + bst) * (col > 0 ? 1 : Math.max(0, Math.min(1, (s.agl - 20) / 40)));
  const vyRate = (inp.col === 0 ? 3 : 1 + 2 * ge) * HELI.vyDamp;          // stick centred: settle quickly into a hover
  s.vel.y += (lift ? (col * HELI.climb / HELI.vyDamp - s.vel.y) * vyRate : -G) * h;
  // move; soft wall at the edge of the loaded terrain
  let nx = s.pos.x + s.vel.x * h, nz = s.pos.z + s.vel.z * h;
  const vh2 = Math.hypot(s.vel.x, s.vel.z), ahead = 1.5 + vh2 * 0.6;
  // A hole in ground that has loaded (no data under a river) is no edge for a helicopter well above it
  const highStream = s.agl > 15 && STREAM.active;
  const aheadOpen = isFinite(groundY(nx + s.vel.x / (vh2 || 1) * ahead, nz + s.vel.z / (vh2 || 1) * ahead)) || (highStream && STREAM.hasPoint(nx + s.vel.x / (vh2 || 1) * ahead + T.cx, T.cy - (nz + s.vel.z / (vh2 || 1) * ahead)));
  s.edge = vh2 > 0.1 && !aheadOpen;
  if (s.edge) { const k = Math.exp(-h * 5); s.vel.x *= k; s.vel.z *= k; }
  if (!(isFinite(groundY(nx, nz)) || (highStream && STREAM.hasPoint(nx + T.cx, T.cy - nz)))) { nx = s.pos.x; nz = s.pos.z; s.vel.x = 0; s.vel.z = 0; }
  s.pos.x = nx; s.pos.z = nz; s.pos.y += s.vel.y * h;
  // ground contact and ceiling
  const g = skidHeights(s, s.pos.x, s.pos.z);
  if (isFinite(g)) {
    s.groundZ = g;
    const floor = g + HELI.skidH, att = skidAttitude();
    s.skidSlope = att ? att.slope : NaN;
    if (s.pos.y < floor) {
      if (!s.landed) {                                                  // touchdown: judge it
        const vh = Math.hypot(s.vel.x, s.vel.z), lim = HELI.slopeMax;
        const why = vh > HELI.landVh ? (s.vel.y < -0.5 ? `Hard landing: ${(vh * 3.6).toFixed(0)} km/h across the ground` : `Terrain strike at ${(vh * 3.6).toFixed(0)} km/h`)
                  : s.vel.y < -HELI.landVy ? `Hard landing: sinking ${(-s.vel.y).toFixed(1)} m/s`
                  : att && att.slope > lim ? `Tipped over: ${att.slope.toFixed(0)}° slope (limit ${lim}°)` : '';
        if (why) hardReset(s, floor, why); else s.landed = true;
      }
      if (s.landed) { s.pos.y = floor; if (s.vel.y < 0) s.vel.y = 0; }
    } else if (s.landed && s.pos.y > floor + 0.02) {
      if (s.vel.y > 0.05) s.landed = false; else s.pos.y = floor;      // lifting off, or ground dropped while yawing: stay down
    }
    if (s.landed && inp.col <= 0) { const k = Math.exp(-h * 6); s.vel.x *= k; s.vel.z *= k; }   // skids grip
    s.agl = Math.max(0, s.pos.y - floor);
    s.ceiling = s.agl >= HELI.ceiling;
    if (s.ceiling) { s.pos.y = floor + HELI.ceiling; s.agl = HELI.ceiling; if (s.vel.y > 0) s.vel.y = 0; }
    // sitting on a slope: the body takes the ground's attitude and settles onto the lower skid (visual only)
    const kg = Math.min(1, h * 6), on = s.landed && att;
    s.gp += ((on ? att.gp : 0) - s.gp) * kg; s.gz += ((on ? att.gz : 0) - s.gz) * kg;
    s.sink += ((on ? g - att.avg : 0) - s.sink) * kg;
  }
  s.rotor = (s.rotor + s.rpm * 40 * h) % (4 * Math.PI);               // ≈ 380 rpm at full speed
}

// ---------- patrol autopilot (logic) ----------
// Flies a KMZ line or an AER pipeline at a set height above ground and speed. Pure pursuit on the path (look-ahead ∝ speed), speed eased
// for sharp turns, rising terrain ahead (climb ≤ 4 m/s) and the end of the line. Any flight input hands control back.
const wrapPI = a => Math.atan2(Math.sin(a), Math.cos(a));
// [[E,N],…] → a line to fly in the current world frame, or null if < 50 m. With streaming on, that is the whole line, since
// the ground loads on the way. Otherwise it is the longest stretch over loaded ground.
function apBuildPath(en) {
  const f = flightLine(en); if (!f) return null;
  let a = 0, b = f.x.length;
  const x = f.x.map(E => E - T.cx), z = f.y.map(N => T.cy - N);
  if (!STREAM.streaming) {
    let best = 0;
    for (let i = 0, from = -1; i <= x.length; i++) {
      if (i < x.length && isFinite(groundY(x[i], z[i]))) { if (from < 0) from = i; }
      else if (from >= 0) { if (i - from > best) { best = i - from; a = from; b = i; } from = -1; }
    }
    if (!best) return null;
  }
  const cum = f.cum.slice(a, b).map(v => v - f.cum[a]), len = cum[cum.length - 1];
  return len >= 50 ? { x: x.slice(a, b), z: z.slice(a, b), cum, len } : null;
}
function apReverse(p) {
  const n = p.x.length, x = new Float64Array(n), z = new Float64Array(n), cum = new Float64Array(n);
  for (let i = 0; i < n; i++) { x[i] = p.x[n - 1 - i]; z[i] = p.z[n - 1 - i]; if (i) cum[i] = cum[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]); }
  return { x, z, cum, len: cum[n - 1] };
}
function apPoint(p, s) {                         // point and unit direction at arc length s (clamped)
  s = Math.max(0, Math.min(p.len, s));
  let lo = 0, hi = p.x.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p.cum[m] <= s) lo = m; else hi = m; }
  const L = p.cum[hi] - p.cum[lo] || 1, t = (s - p.cum[lo]) / L, dx = (p.x[hi] - p.x[lo]) / L, dz = (p.z[hi] - p.z[lo]) / L;
  return { x: p.x[lo] + (p.x[hi] - p.x[lo]) * t, z: p.z[lo] + (p.z[hi] - p.z[lo]) * t, dx, dz };
}
const _apOut = { fwd: 0, right: 0, col: 0, yaw: 0, boost: false, boostAmt: 0 };
const _apProj = { s: 0, d2: Infinity, cross: 0 };
function apProject(p, x, z, s0 = 0, s1 = Infinity, out = null) {   // nearest point on the path between arc lengths s0..s1
  const best = out || { s: 0, d2: Infinity, cross: 0 };
  best.s = 0; best.d2 = Infinity; best.cross = 0;
  let lo = 0, hi = p.x.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p.cum[m] < s0) lo = m; else hi = m; }
  for (let i = lo; i < p.x.length - 1; i++) {
    if (p.cum[i] > s1) break;
    if (p.cum[i + 1] < s0) continue;
    const ax = p.x[i], az = p.z[i], ex = p.x[i + 1] - ax, ez = p.z[i + 1] - az, L2 = ex * ex + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / L2)), qx = ax + ex * t, qz = az + ez * t;
    const d2 = (x - qx) ** 2 + (z - qz) ** 2;
    if (d2 < best.d2) { const L = Math.sqrt(L2); best.s = p.cum[i] + t * L; best.d2 = d2; best.cross = ((x - qx) * -ez + (z - qz) * ex) / L; }
  }
  return best;
}
// start a patrol: join at the nearest point, fly the direction closest to the current heading
function apStart(s, path, agl, kmh) {
  let pr = apProject(path, s.pos.x, s.pos.z);
  const d = apPoint(path, pr.s), hx = Math.sin(s.yaw), hz = -Math.cos(s.yaw);
  if (d.dx * hx + d.dz * hz < 0 && pr.s > 1) { path = apReverse(path); pr = apProject(path, s.pos.x, s.pos.z); }
  if (path.len - pr.s < 30) { path = apReverse(path); pr = apProject(path, s.pos.x, s.pos.z); }   // at the far end: fly back
  return { path, s: pr.s, cross: Math.sqrt(pr.d2), agl, vset: kmh / 3.6, done: false };
}
// ap.vmax: fastest safe speed for bends, climbs and ground that has not loaded yet. ap.top: highest ground just ahead.
function apLook(s, ap, v) {
  const p = ap.path;
  let vmax = Infinity, top = groundY(s.pos.x, s.pos.z);
  // slow for bends ahead, early enough to brake gently: at most 5 m/s² sideways, and within the turn rate
  for (let d = 0; d <= Math.max(60, v * 7); d += 20) {
    const q = apPoint(p, ap.s + d), r = apPoint(p, ap.s + d + 60);
    const bend = Math.abs(wrapPI(Math.atan2(r.dx, -r.dz) - Math.atan2(q.dx, -q.dz))) / 60;
    if (bend < 1e-4) continue;
    const vb = Math.max(6, Math.min(Math.sqrt(5 / bend), HELI.yawMax * 0.6 / bend));
    vmax = Math.min(vmax, Math.sqrt(vb * vb + 2 * 2.5 * d));
  }
  // slow only where a climb of 4 m/s would not keep half the set height over rising ground
  const far = Math.max(150, v * 8), lead = Math.max(40, v * 4);
  for (let d = 10; d <= far; d += 10) {
    const q = apPoint(p, ap.s + d), g = groundY(q.x, q.z);
    if (!isFinite(g)) continue;
    const rise = g + HELI.skidH + ap.agl * 0.5 - s.pos.y;
    if (rise > 0) vmax = Math.min(vmax, Math.max(3, 4 * d / rise));
    if (d <= lead && !(top >= g)) top = g;
  }
  // streaming: ease off early when the ground ahead is late, rather than stop at its edge
  if (STREAM.streaming) for (let d = 0; d <= v * 14; d += 40) {
    const q = apPoint(p, ap.s + d);
    if (!STREAM.hasPoint(q.x + T.cx, T.cy - q.z)) { vmax = Math.min(vmax, Math.sqrt(2 * 3 * Math.max(0, d - 60))); break; }
  }
  ap.vmax = vmax; ap.top = top;
}
function apControl(s, ap) {
  const p = ap.path;
  const pr = apProject(p, s.pos.x, s.pos.z, ap.s - 20, ap.s + 250, _apProj);
  if (pr.d2 < Infinity && pr.s > ap.s) ap.s = pr.s;
  ap.cross = pr.d2 < Infinity ? pr.cross : 0;
  const fx = Math.sin(s.yaw), fz = -Math.cos(s.yaw), rx = Math.cos(s.yaw), rz = Math.sin(s.yaw);
  const vf = s.vel.x * fx + s.vel.z * fz, vr = s.vel.x * rx + s.vel.z * rz, v = Math.max(0, vf);
  const remain = p.len - ap.s;
  // heading: pure pursuit
  // Far off the line, aim further along it, to merge at a shallow angle
  const tgt = apPoint(p, ap.s + Math.max(25, Math.min(120, v * 2.5), Math.min(900, 2.5 * Math.abs(ap.cross))));
  const err = wrapPI(Math.atan2(tgt.x - s.pos.x, -(tgt.z - s.pos.z)) - s.yaw);
  // Look at the line ahead ten times a second, not on each of the 120 physics steps
  const h = 1 / HELI.hz;
  ap.look = (ap.look || 0) - h;
  if (ap.look <= 0) { ap.look = 0.1; apLook(s, ap, v); }
  // speed: the set speed, eased for heading error, the end of the line and what lies ahead. The command itself changes gradually.
  let want = Math.min(ap.vset * Math.max(0.25, Math.cos(Math.min(Math.abs(err), 1.4))), ap.vmax);
  want = Math.min(want, Math.sqrt(2 * 1.2 * Math.max(0, remain - 2)) * (ap.vset > 34 ? 1.6 : 1));
  ap.vcmd ??= v;
  ap.vcmd += Math.max(-4 * h, Math.min(2.5 * h, want - ap.vcmd));
  const vset = ap.vcmd;
  // height: AGL over the highest ground just ahead, eased so that single bumps do not jerk the machine
  let col = 0;
  if (isFinite(ap.top)) {
    const to = ap.top + HELI.skidH + ap.agl;
    ap.alt ??= s.pos.y;
    ap.alt += (to - ap.alt) * (1 - Math.exp(-h / (to > ap.alt ? 0.7 : 2.5)));
    col = clamp1((ap.alt - s.pos.y) * 0.35);
  }
  // past ~120 km/h the autopilot uses boost (more thrust, less drag, more tilt)
  const bst = Math.min(1, Math.max(0, (vset - 31) / 22)), tmax = HELI.tiltMax + (HELI.tiltBoost - HELI.tiltMax) * bst;
  const ff = Math.atan(heliDrag(vset, bst) * vset / (G * heliThrust(v, bst))) / tmax, gain = 0.12 / (1 + HELI.power * Math.min(1, v / 25));
  const fwd = clamp1(ff + (vset - vf) * gain);
  if (remain < 3 && Math.hypot(s.vel.x, s.vel.z) < 1) ap.done = true;
  _apOut.fwd = ap.done ? 0 : fwd; _apOut.right = clamp1(-vr * gain); _apOut.col = col;
  _apOut.yaw = clamp1(err * 2 - s.yawRate * 0.3); _apOut.boost = false; _apOut.boostAmt = ap.done ? 0 : bst;
  return _apOut;
}

// ---------- pose, camera ----------
function poseHeli(s) {
  if (!heliModel) buildHeliModel();
  if (!heliModel) return;
  heliGroup.visible = true;
  const vScale = mode === 'heli' ? 1 : vex;                           // parked heli follows exaggerated terrain
  const g = s.groundZ;
  heliGroup.position.set(s.pos.x, (isFinite(g) ? (s.pos.y - g) + g * vScale : s.pos.y) - s.sink, s.pos.z);
  te.set(s.pitch + s.gp, -s.yaw, -s.roll + s.gz, 'YXZ'); heliGroup.quaternion.setFromEuler(te);
  heliParts.rotor.rotation.y = -s.rotor;
  heliParts.tail.rotation.x = s.rotor * 4.5;
  heliParts.disc.material.opacity = 0.16 * Math.min(1, Math.max(0, (s.rpm - 0.3) / 0.6));
  if (heliParts.controls) {
    const c = heliParts.controls;
    const cx = Math.max(-.32, Math.min(.32, s.pitch * 1.1)), cz = Math.max(-.32, Math.min(.32, -s.roll * 1.1));
    c.cyclic.rotation.x = cx; c.cyclic.rotation.z = cz;
    if (c.cyclicCo) { c.cyclicCo.rotation.x = cx; c.cyclicCo.rotation.z = cz; }
    c.collective.rotation.x = s.landed ? -.06 : Math.max(-.04, Math.min(.38, .10 + s.vel.y * .025));
    const py = Math.max(-.07, Math.min(.07, s.yawRate * .05));
    c.pedalL.position.z = -1.32 + py; c.pedalR.position.z = -1.32 - py;
    c.pedalCL.position.z = -1.32 + py; c.pedalCR.position.z = -1.32 - py;
  }
  // beacon flashes with the rotor running; tail strobe double-flashes; glow shows at night
  const tms = performance.now() / 1000, run = s.rpm > 0.3, night = TOD_ON ? TOD.night : 0;
  const bOn = run && tms % 1.1 < 0.12, sOn = run && (tms % 1.6 < 0.06 || (tms % 1.6 > 0.16 && tms % 1.6 < 0.22));
  heliParts.beacon.visible = bOn || !run;
  heliParts.tailLight.material.color.setHex(sOn ? 0xffffff : 0x9a9a9a);
  const gl = heliParts.glows;
  for (let i = 0; i < gl.length; i++) {
    const o = run ? night * (i < 2 ? 0.9 : i === 2 ? (sOn ? 1 : 0.35) : (bOn ? 1 : 0)) : 0;
    gl[i].material.opacity = o; gl[i].visible = o > 0.005;
  }
  const gc = groundY(s.pos.x, s.pos.z);
  heliShadow.visible = isFinite(gc);
  if (isFinite(gc)) {
    const air = Math.max(0, s.pos.y - HELI.skidH - gc);
    heliShadow.position.set(s.pos.x, gc * vScale + 0.06, s.pos.z);
    heliShadow.scale.setScalar(7 + Math.min(8, air * 0.15));
    heliShadow.material.opacity = Math.max(0.08, 1 - air / 60);
  }
}
const HCAM_VIEWS = { chase: { pitch: 0.22, dist: 22 }, high: { pitch: 0.85, dist: 60 }, cockpit: { pitch: 0.14, dist: 0 }, pilot: { pitch: 0.12, dist: 2.7 }, belly: { pitch: 0, dist: 0 } };
const HCAM = { view: 'chase', order: ['chase', 'high', 'cockpit', 'pilot', 'belly'],
               names: { chase: 'chase', high: 'high', cockpit: 'cockpit', pilot: 'pilot', belly: 'belly' } };
const PILOT_HEAD = new THREE.Vector3(0.45, 0.78, -0.64), _pv = new THREE.Vector3(), _ph = new THREE.Vector3();
const COCKPIT_EYE = new THREE.Vector3(0.45, 0.78, -0.68);          // true pilot eye position: right seat, clear view of binnacle, chin bubble, cyclic, collective, & overhead console
function setHeliView(v, quiet) {
  HCAM.view = v; Object.assign(DCAM, HCAM_VIEWS[v]); DCAM.yawOff = 0;
  if (heliModel) heliModel.parts.glass.opacity = v === 'cockpit' ? 0.06 : v === 'pilot' ? 0.14 : 0.3;   // see out clearly from inside
  camera.near = v === 'cockpit' || v === 'pilot' ? 0.05 : 0.3; camera.updateProjectionMatrix();
  $('cross').style.display = v === 'belly' ? 'block' : 'none';
}
function heliCamera(s, h, snap) {
  if (HCAM.view === 'pilot') {                                    // in front of the windscreen, looking back at the pilot
    heliGroup.updateMatrixWorld();
    const r = DCAM.dist, a = DCAM.yawOff, pz = Math.max(-0.4, Math.min(1.2, DCAM.pitch));
    _ph.copy(PILOT_HEAD); heliGroup.localToWorld(_ph);
    _pv.set(PILOT_HEAD.x + Math.sin(a) * r * Math.cos(pz), PILOT_HEAD.y + Math.sin(pz) * r, PILOT_HEAD.z - Math.cos(a) * r * Math.cos(pz)); heliGroup.localToWorld(_pv);
    camera.position.copy(_pv); camera.up.set(0, 1, 0); camera.lookAt(_ph);
    return;
  }
  if (HCAM.view === 'cockpit' || HCAM.view === 'belly') {
    heliGroup.updateMatrixWorld();
    if (HCAM.view === 'cockpit') {
      const htOn = HEADTRACK && HEADTRACK.streaming;
      camera.position.copy(COCKPIT_EYE);
      if (htOn) { camera.position.x += HEADTRACK.tx; camera.position.y += HEADTRACK.ty; camera.position.z += HEADTRACK.tz; }
      heliGroup.localToWorld(camera.position);
      if (htOn) {
        // Compose pilot head look directly on top of the 3D helicopter airframe quaternion so looking out left/right/chin windows stays locked to the cockpit
        _ce.set(-DCAM.pitch + HEADTRACK.pitch, -DCAM.yawOff + HEADTRACK.yaw, HEADTRACK.roll, 'YXZ');
        camera.quaternion.copy(heliGroup.quaternion).multiply(_cq2.setFromEuler(_ce));
      } else {
        te.set(s.pitch + s.gp - DCAM.pitch, -(s.yaw + DCAM.yawOff), -s.roll + s.gz, 'YXZ');
        camera.quaternion.setFromEuler(te);
      }
    } else {
      const gb = groundY(s.pos.x, s.pos.z);                          // under the cabin, never below 0.8 m above ground
      camera.position.set(s.pos.x, Math.max(s.pos.y - s.sink - 1.0, isFinite(gb) ? gb + 0.8 : -Infinity), s.pos.z);
      te.set(-Math.PI / 2, -s.yaw, 0, 'YXZ');                        // straight down, heading up the screen
      camera.quaternion.setFromEuler(te);
    }
    return;
  }
  const vh = Math.hypot(s.vel.x, s.vel.z);
  if (!(HEADTRACK && HEADTRACK.streaming) && performance.now() - DCAM.lastInput > 1500 && vh > 2) DCAM.yawOff *= Math.exp(-h * 1.2);   // swing back behind when moving
  const a = s.yaw + DCAM.yawOff, back = Math.cos(DCAM.pitch) * DCAM.dist;
  tv.set(s.pos.x - Math.sin(a) * back, s.pos.y + 1.5 + Math.sin(DCAM.pitch) * DCAM.dist, s.pos.z + Math.cos(a) * back);
  const g = groundY(tv.x, tv.z);
  if (isFinite(g)) tv.y = Math.max(tv.y, g + 2);
  camera.position.lerp(tv, snap ? 1 : 1 - Math.exp(-h * Math.max(5, vh / 14)));   // at speed, no more than 14 m behind its place
  tr.set(s.pos.x, s.pos.y + 0.8, s.pos.z);
  DCAM.look.lerp(tr, snap ? 1 : 1 - Math.exp(-h * Math.max(10, vh / 7)));
  camera.lookAt(DCAM.look);
  if (HEADTRACK && HEADTRACK.streaming) HEADTRACK.applyQuat(camera.quaternion, 0.7);
}

// ---------- enter / leave ----------
function enterHeli(prev, at) {
  if (!heliModel) {
    if (CREW.makeHeli) buildHeliModel();
    else Promise.all([CREW.loadHeli(), CREW.loadActors()]).then(() => { buildHeliModel(); if (heli) poseHeli(heli); kick(); });
  }
  if (vex !== 1) { set_driveVexSaved(vex); $('vex').value = 1; $('vex').oninput({ target: $('vex'), internal: true }); toast('Vertical exaggeration set to 1× while flying', 2500); }
  camera.near = 0.3; camera.far = 8000; camera.updateProjectionMatrix();
  const spanF = Math.max(T.x1 - T.x0, T.y1 - T.y0);
  scene.fog = new THREE.Fog(SKY, Math.max(1200, spanF * 1.5), Math.max(6000, spanF * 5)); TOD.fogFix();
  if (!heli || heli.T !== T) {
    camera.getWorldDirection(tf);
    let yaw = Math.atan2(tf.x, -tf.z), x, z;
    if (at) { x = at.x; z = at.z; }
    else if (prev === 'orbit') { x = orbit.target.x; z = orbit.target.z; }
    else if (prev === 'drive' && truck) {                                  // land beside the truck
      yaw = truck.yaw; x = truck.pos.x + Math.cos(yaw) * 9; z = truck.pos.z + Math.sin(yaw) * 9;
      if (!isFinite(groundY(x, z))) { x = truck.pos.x; z = truck.pos.z; }
    } else { x = camera.position.x + tf.x * 10; z = camera.position.z + tf.z * 10; }
    heli = spawnHeli(x, z, yaw);
    if (!heli) { toast('No ground here'); setMode('orbit'); return; }
    heli.T = T;
  }
  setHeliView(HCAM.view, true);
  apUI.refresh();
  lastHeliSig = '';
  poseHeli(heli); heliCamera(heli, 0, true);
}
function leaveHeli(next) {
  if (driveVexSaved != null) { $('vex').value = driveVexSaved; set_driveVexSaved(null); $('vex').oninput({ target: $('vex'), internal: true }); }
  apStop(true);
  if (!heli) return;
  const s = heli;
  if (!s.landed) {                                                         // switching mode in the air: set it down below
    const g = heliGround(s, s.pos.x, s.pos.z);
    if (isFinite(g)) { s.groundZ = g; s.pos.y = g + HELI.skidH; }
    s.landed = true;
    const att = skidAttitude(); if (att) { s.gp = att.gp; s.gz = att.gz; s.sink = g - att.avg; }
  }
  s.vel.set(0, 0, 0); s.yawRate = 0; s.pitch = 0; s.roll = 0; s.rpm = 0; s.agl = 0;
  HELIFX.hide();
  if (next === 'walk' || next === 'fly') {                                 // step out on the left, clear of the skid
    const rx = Math.cos(s.yaw), rz = Math.sin(s.yaw);
    camera.position.set(s.pos.x - rx * 3.5, 0, s.pos.z - rz * 3.5);
    if (!isFinite(groundY(camera.position.x, camera.position.z))) camera.position.set(s.pos.x, 0, s.pos.z);
    te.set(0, -s.yaw, 0, 'YXZ'); camera.quaternion.setFromEuler(te);
  } else if (next === 'orbit') {
    orbit.target.set(s.pos.x, (s.pos.y - HELI.skidH) * vex, s.pos.z);
  }
  poseHeli(s);
}
const nearHeli = (d = 10) => heli && heli.T === T && Math.hypot(camera.position.x - heli.pos.x, camera.position.z - heli.pos.z) < d;
function resetHeli() {
  const s = heli; if (!s) return;
  const g = heliGround(s, s.pos.x, s.pos.z);
  if (isFinite(g)) { s.groundZ = g; s.pos.y = g + HELI.skidH; }
  s.vel.set(0, 0, 0); s.yawRate = 0; s.pitch = 0; s.roll = 0; s.landed = true; s.event = '';
}

// ---------- per frame ----------
const _heliInp = { fwd: 0, right: 0, col: 0, yaw: 0, boost: false, lively: true, boostAmt: 0 };
function heliInput(p) {
  const k = (a, b) => (keys[a] || keys[b] ? 1 : 0);
  _heliInp.fwd = clamp1(k('KeyW', 'ArrowUp') - k('KeyS', 'ArrowDown') + (p ? -p.ry : 0));
  _heliInp.right = clamp1(k('KeyD', 'ArrowRight') - k('KeyA', 'ArrowLeft') + (p ? p.rx : 0));
  _heliInp.col = clamp1((keys.Space ? 1 : 0) - (keys.KeyC ? 1 : 0) + (p ? -p.ly : 0));
  _heliInp.yaw = clamp1((keys.KeyE ? 1 : 0) - (keys.KeyQ ? 1 : 0) + (p ? p.lx : 0));
  _heliInp.boost = !!(keys.ShiftLeft || keys.ShiftRight || (p && Math.max(p.lt, p.rt) > 0.5));
  _heliInp.lively = true;
  _heliInp.boostAmt = Math.max(keys.ShiftLeft || keys.ShiftRight ? 1 : 0, p ? Math.max(p.lt, p.rt) : 0);
  return _heliInp;
}
let heliAcc = 0, lastHeliSig = '';
function heliFrame(dt, p) {
  const s = heli; if (!s) return;
  const user = heliInput(p), h = 1 / HELI.hz;
  if (AP && (user.fwd || user.right || user.col || user.yaw)) apStop(false, 'Autopilot off: you have control');
  heliAcc = Math.min(heliAcc + dt, 0.1);
  while (heliAcc >= h) { stepHeli(s, h, AP ? apControl(s, AP) : user); heliAcc -= h; }
  if (s.event) { toast('⚠ ' + s.event + ' — reset to a hover', 3500); s.event = ''; apStop(true); }
  if (AP && AP.done) apStop(false, 'Patrol complete: hovering at the end of the line');
  apUI.frame(performance.now());
  poseHeli(s);
  heliCamera(s, dt, false);
  HELIFX.frame(s, dt);
  // A2: auto-load ahead of the helicopter (also while the patrol autopilot flies)
  const vh = Math.hypot(s.vel.x, s.vel.z);
  if (vh > 0.5) {
    AUTO.check(s.vel.x, s.vel.z, s.pos.x, s.pos.z, vh * 3);
    if (s.edge) { const k = 2 + vh * 0.6; AUTO.blocked(s.pos.x + s.vel.x / vh * k + T.cx, T.cy - (s.pos.z + s.vel.z / vh * k), s.pos.x, s.pos.z); }
  }
}
function heliReadout(fresh) {
  const s = heli; if (!s) return;
  const E = s.pos.x + T.cx, N = T.cy - s.pos.z, gx = cellVal(T.GX, E, N), gy = cellVal(T.GY, E, N), ge = heightAt(E, N);
  const slope = isFinite(gx) ? Math.atan(Math.hypot(gx, gy)) * 57.29578 : NaN;
  const vh = Math.hypot(s.vel.x, s.vel.z) * 3.6, hdg = ((s.yaw * 180 / Math.PI) % 360 + 360) % 360;
  const sl = s.skidSlope, lim = HELI.slopeMax;
  const skid = isFinite(sl) && (s.landed || s.agl < 15) ? `${s.landed ? 'Landed · ' : ''}<span style="color:${sl > lim ? 'var(--bad,#ff6b5a)' : 'inherit'}">skid slope ${sl.toFixed(1)}° / ${lim}°</span>` : '';
  const flags = [skid, s.edge ? 'Area edge' : '', s.ceiling ? `Ceiling ${HELI.ceiling} m` : ''].filter(Boolean).join(' · ');
  const slopeTxt = `${vh.toFixed(0)} km/h`;
  const apTxt = AP ? `<br><span style="color:var(--warn,#ff9f43)">AP ${esc(AP.short)} · ${((AP.path.len - AP.s) / 1000).toFixed(2)} km to go · ${AP.agl} m AGL · off line ${Math.abs(AP.cross).toFixed(0)} m</span>` : '';
  const restHtml = `Elev ${(s.pos.y / vex + T.z0).toFixed(0)} m · ${s.agl.toFixed(0)} m up<br>E ${E.toFixed(1)} · N ${N.toFixed(1)}` + (flags ? `<br><span style="color:var(--acc)">${flags}</span>` : '') + apTxt;
  const moreHtml = `Climb ${s.vel.y >= 0 ? '+' : ''}${s.vel.y.toFixed(1)} m/s · Heading ${hdg.toFixed(0)}°<br>Ground below ${isFinite(ge) ? ge.toFixed(1) + ' m' : '–'} · slope ${isFinite(slope) ? slope.toFixed(1) + '°' : '–'}`;
  const sig = slopeTxt + '\0' + restHtml + '\0' + moreHtml;
  if (sig === lastHeliSig && !fresh) return;
  lastHeliSig = sig;
  $('rSlope').textContent = slopeTxt;
  $('rRest').innerHTML = restHtml;
  $('rMore').innerHTML = moreHtml;
}

// ---------- rotor wash (H2): dust / spray ring under a low helicopter, ripples on ponds ----------
const HELIFX = (() => {
  const N = 260, R = HELI.rotorR;
  const pos = new Float32Array(N * 3), col = new Float32Array(N * 4), P = [];
  for (let i = 0; i < N; i++) P.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, r: 0, g: 0, b: 0 });
  const tex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const g = c.getContext('2d'), gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 32, 32); return new THREE.CanvasTexture(c);
  })();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 4));
  const dust = new THREE.Points(geo, new THREE.PointsMaterial({ size: 3.2, map: tex, vertexColors: true, transparent: true, depthWrite: false }));
  dust.frustumCulled = false; dust.visible = false; dust.renderOrder = 4; scene.add(dust);
  const rings = [];
  for (let i = 0; i < 6; i++) {
    const m = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.visible = false; m.renderOrder = 4; m.userData.age = -1; scene.add(m); rings.push(m);
  }
  let acc = 0, ringT = 0, live = 0, ringLive = 0;
  // pond under the helicopter at full fill (only when 💧 is on): water surface world y, else NaN
  function pondY(x, z) {
    if (!T || !T.DR || !WATER.on || WATER.fill < 0.95) return NaN;
    const c = Math.floor((x + T.cx - T.x0) / T.cell), r = Math.floor((T.y1 - (T.cy - z)) / T.cell);
    if (c < 0 || r < 0 || c >= T.nx || r >= T.ny) return NaN;
    const i = r * T.nx + c, d = T.DR.D[i];
    return d > 0 ? T.H[i] + d - T.z0 : NaN;
  }
  function hide() { dust.visible = false; for (const m of rings) { m.visible = false; m.userData.age = -1; } for (const p of P) p.life = 0; live = 0; ringLive = 0; }
  function frame(s, dt) {
    const k = s.rpm > 0.5 ? s.rpm * Math.max(0, 1 - s.agl / (1.6 * 2 * R)) : 0;   // strongest at the ground, gone by ≈ 16 m
    if (k === 0 && live === 0 && ringLive === 0) return;
    const py = pondY(s.pos.x, s.pos.z), water = isFinite(py);
    // spawn
    acc += dt * k * (water ? 260 : 300 * (WEATHER.on ? 0.35 : 1));
    for (let i = 0; i < N && acc >= 1; i++) {
      const p = P[i]; if (p.life > 0) continue;
      acc -= 1;
      const a = Math.random() * Math.PI * 2, r0 = R * (0.4 + 0.5 * Math.random()), sp = (7 + 6 * Math.random()) * (0.5 + 0.5 * k);
      p.x = s.pos.x + Math.cos(a) * r0; p.z = s.pos.z + Math.sin(a) * r0;
      const gy = water ? py : groundY(p.x, p.z); if (!isFinite(gy)) continue;
      p.y = gy + 0.3; p.vx = Math.cos(a) * sp; p.vz = Math.sin(a) * sp; p.vy = 0.6 + Math.random() * 1.2;
      p.max = p.life = 1.2 + Math.random() * 0.9;
      if (water) { p.r = 0.86; p.g = 0.91; p.b = 0.96; } else { p.r = 0.72; p.g = 0.64; p.b = 0.5; }
    }
    if (acc > 1) acc = 1;
    // update
    const prevLive = live;
    live = 0;
    const damp = Math.exp(-dt * 0.9);
    for (let i = 0; i < N; i++) {
      const p = P[i], o = i * 3, c = i * 4;
      if (p.life <= 0) { col[c + 3] = 0; continue; }
      live++;
      p.life -= dt; p.vx *= damp; p.vz *= damp; p.vy -= dt * 0.8;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const f = Math.max(0, p.life / p.max);
      pos[o] = p.x; pos[o + 1] = p.y; pos[o + 2] = p.z;
      col[c] = p.r; col[c + 1] = p.g; col[c + 2] = p.b; col[c + 3] = 0.5 * Math.min(1, 4 * (1 - f)) * f;
    }
    dust.visible = live > 0;
    if (live || prevLive) { geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true; }
    // ripples: new ring every 0.35 s while low over a pond
    ringT -= dt;
    if (water && s.agl < 1.5 * 2 * R && s.rpm > 0.5 && ringT <= 0) {
      ringT = 0.35;
      const m = rings.find(r => r.userData.age < 0) || rings.reduce((a, b) => a.userData.age > b.userData.age ? a : b);
      m.userData.age = 0; m.position.set(s.pos.x, py + 0.06, s.pos.z); m.visible = true;
    }
    ringLive = 0;
    for (const m of rings) {
      if (m.userData.age < 0) continue;
      m.userData.age += dt;
      const t = m.userData.age / 1.8;
      if (t >= 1) { m.userData.age = -1; m.visible = false; continue; }
      ringLive++;
      m.scale.setScalar(1 + t * R * 1.7); m.material.opacity = 0.55 * (1 - t);
    }
  }
  return { frame, hide };
})();

// ---------- patrol autopilot (UI) ----------
let AP = null;
function apStop(quiet, msg) {
  if (!AP) return;
  AP = null; $('apGo').textContent = '▶'; $('apGo').classList.remove('on');
  if (!quiet && msg) toast(msg, 2500);
}
// Lines to patrol: KMZ lines, then AER pipelines by licence. With streaming on, those near the helicopter; the ground
// loads on the way. Otherwise KMZ lines with ≥ 50 m over the loaded terrain.
const AP_REACH = 3000;
function apLines() {
  const out = [];
  if (!T) return out;
  const live = STREAM.streaming, at = heli ? heli.pos : orbit.target, E = at.x + T.cx, N = T.cy - at.z;
  const [x0, y0, x1, y1] = live ? [E - AP_REACH, N - AP_REACH, E + AP_REACH, N + AP_REACH] : [T.x0, T.y0, T.x1, T.y1];
  SITES.forEach(site => {
    const b = site.box; if (!b || b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1) return;
    site.geoms.forEach((g, gi) => {
      if (g.type !== 'line' || !g.pts || g.pts.length < 2) return;
      const en = g.pts;
      let len = 0;
      if (live) {
        let near = false;
        for (let i = 1; i < en.length; i++) {
          const [ax, ay] = en[i - 1], [bx, by] = en[i];
          len += Math.hypot(bx - ax, by - ay);
          near ||= !((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (ay < y0 && by < y0) || (ay > y1 && by > y1));
        }
        if (!near || len < 50) return;
      } else {
        if (g.apT !== T) { g.apT = T; g.apLen = apBuildPath(en)?.len || 0; }   // checked once per loaded area
        if (!(len = g.apLen)) return;
      }
      out.push({ key: site.i + ':' + gi, name: site.name + (site.geoms.length > 1 ? ` #${gi + 1}` : ''), len, en });
    });
  });
  if (heli) for (const l of AB_INFRA.patrolLines(E, N, live ? AP_REACH / 2 : 300).slice(0, 12))
    out.push({ key: 'aer:' + l.key, name: `Licence ${l.lic} · ${l.sub || 'Pipeline'} · ${l.co}`, short: `licence ${l.lic}`, aer: l });
  return out;
}
const apUI = (() => {
  let list = [], html = '', job = 0, nextList = 0;
  function invalidate() { list = []; job++; }
  function refresh() {
    list = apLines();
    const sel = $('apLine'), keep = sel.value;
    const opt = l => `<option value="${esc(l.key)}">${esc(l.name)}${l.len ? ` (${(l.len / 1000).toFixed(1)} km)` : ''}</option>`;
    const kmz = list.filter(l => !l.aer), aer = list.filter(l => l.aer);
    const now = !list.length ? '<option value="">No KMZ lines or AER pipelines here</option>'
      : (kmz.length ? `<optgroup label="KMZ lines">${kmz.map(opt).join('')}</optgroup>` : '') + (aer.length ? `<optgroup label="AER pipelines, nearest first">${aer.map(opt).join('')}</optgroup>` : '');
    if (now !== html) {
      sel.innerHTML = html = now;
      if (list.some(l => l.key === keep)) sel.value = keep;
    }
    sel.disabled = !list.length; $('apGo').disabled = !list.length && !AP;
    $('patrolGrp').classList.toggle('hidden', mode !== 'heli' || (!list.length && !AP));
  }
  // The list follows the helicopter. It is left alone while you are choosing or on patrol.
  function frame(t) {
    if (t < nextList) return;
    nextList = t + 2000;
    if (!AP && document.activeElement !== $('apLine')) refresh();
  }
  function begin(l, agl, kmh, quiet) {
    const path = apBuildPath(l.en);
    if (!path) return false;
    AP = apStart(heli, path, agl, kmh);
    AP.name = l.name; AP.short = l.short || (l.name.length > 26 ? l.name.slice(0, 25) + '…' : l.name); AP.key = l.key; AP.en = l.en;
    $('apGo').textContent = '■'; $('apGo').classList.add('on');
    if (!quiet) {
      const off = AP.cross;
      toast(`Autopilot: ${l.name}, ${((path.len - AP.s) / 1000).toFixed(1)} km at ${agl} m AGL, ${kmh} km/h${off > 30 ? ` (joining the line ${off.toFixed(0)} m away)` : ''}. ${STREAM.streaming ? '' : 'Turn on Streaming terrain to fly the whole line without stops to load. '}Any flight input takes over.`, 5000);
    }
    return true;
  }
  async function toggle() {
    if (AP) return apStop(false, 'Autopilot off');
    if (!heli || mode !== 'heli') return;
    const want = $('apLine').value;
    refresh();
    const l = list.find(x => x.key === want) || list[0];
    if (!l) return toast('Load a KMZ with a line, or turn on Pipelines in Layers, near the helicopter', 3500);
    if (l.aer) {
      const mine = ++job, E = heli.pos.x + T.cx, N = T.cy - heli.pos.z, [lat, lon] = ll(E, N);
      toast(`Finding the whole route of licence ${l.aer.lic}…`, 8000);
      let got;
      try { got = await AB_INFRA.patrolPieces(l.aer.lic, l.aer.co, [lon, lat]); }
      catch (err) { console.warn('patrol route', err); if (mine === job) toast('The pipeline route could not be loaded. Try again.', 3500); return; }
      if (mine !== job || AP || !heli || mode !== 'heli') return;
      l.en = chainRoute(got.pieces, [E, N]);
      if (got.missing) l.name += ' (some parts did not load)';
    }
    if (!begin(l, +$('apAgl').value, +$('apSpd').value)) toast('This line has no loaded ground to fly over', 3000);
  }
  $('apGo').onclick = e => { e.currentTarget.blur(); toggle(); };
  $('apLine').onfocus = refresh;
  for (const id of ['apAgl', 'apSpd']) $(id).onchange = e => {
    e.currentTarget.blur();
    if (AP) { AP.agl = +$('apAgl').value; AP.vset = +$('apSpd').value / 3.6; }
  };
  $('apLine').onchange = e => { e.currentTarget.blur(); if (AP) { apStop(true); toggle(); } };
  function resume(a) {
    refresh();
    if (!heli || !begin(a, a.agl, a.vset * 3.6, true)) return toast('Autopilot off: the patrol line ends in this area', 2500);
    if (list.some(l => l.key === a.key)) $('apLine').value = a.key;
    $('apAgl').value = String(a.agl);
  }
  return { refresh, toggle, invalidate, resume, frame };
})();
// helicopter slope limit (⚙), remembered between sessions
{
  const sel = $('heliSlope');
  let saved = 0; try { saved = +localStorage.getItem('sw.heliSlope'); } catch (e) {}
  if ([5, 8, 10, 12, 15].includes(saved)) sel.value = String(saved);
  HELI.slopeMax = +sel.value;
  sel.onchange = () => { HELI.slopeMax = +sel.value; try { localStorage.setItem('sw.heliSlope', sel.value); } catch (e) {} set_readoutStale(true); };
}

// Other files change these through a setter: an import is read-only.
export function set_heli(v) { return heli = v; }

export {
  HELI, heli, heliGroup, heliModel, heliShadow, nearestGround, heliGround, stepHeli, wrapPI, poseHeli, HCAM, setHeliView,
  enterHeli, leaveHeli, nearHeli, resetHeli, heliFrame, heliReadout, HELIFX, AP, apStop, apUI
};
