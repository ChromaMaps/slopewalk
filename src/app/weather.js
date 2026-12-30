import 'sw/water';   // keeps the start-up order: this file runs right after water.js
import * as THREE from 'three';
import { $, PERF, swimming, JUMP, toast, renderer, scene, SKY, camera, hemi, sun, kick, T, mesh, mode, vex } from 'sw/core';
import { heightAt, gradAt } from 'sw/load-terrain';
import { TOD_ON } from 'sw/terrain-mesh';
import { SNOWU } from 'sw/change';
import { TRK, driveKind, truck, groundY } from 'sw/truck';
import { set_atmosHook, atmosHook, atmosFog, set_atmosFog, CLOUDS, TOD } from 'sw/sky';
import { WATER } from 'sw/water';
import { wVel } from 'sw/loop';

// ---------- weather (v12c): rain streaks, overcast sky, rain haze, wet ground ----------
// Rain: 9 000 streaks wrapped in a box that follows the camera; all animation happens in the vertex shader (no per-frame CPU work).
// The box grows with height above ground so rain still reads from an orbit view. Intensity drives streak count, wind,
// overcast tint, fog, wet-ground darkening, and (through WATER) which channels show and how fast ponds fill.
const WEATHER = (() => {
  const N = 9000;
  let geo = null, lines = null;
  const U = { uCam: { value: new THREE.Vector3() }, uDrift: { value: new THREE.Vector3() }, uDir: { value: new THREE.Vector3(0, -1, 0) },
              uSize: { value: 60 }, uH: { value: 54 }, uLen: { value: 1 } };
  const mat = new THREE.LineBasicMaterial({ color: 0xb8c6d2, transparent: true, opacity: 0.5, depthWrite: false });
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aEnd; varying float vEnd; varying float vFade; uniform vec3 uCam, uDrift, uDir; uniform float uSize, uH, uLen;')
      .replace('#include <begin_vertex>', `vec3 transformed;
        { float S = uSize, Hh = uH; vec3 w;
          w.x = uCam.x + mod(position.x * S + uDrift.x - uCam.x, S) - 0.5 * S;
          w.z = uCam.z + mod(position.z * S + uDrift.z - uCam.z, S) - 0.5 * S;
          w.y = uCam.y - 0.7 * Hh + mod(position.y * Hh + uDrift.y - uCam.y, Hh);
          vec2 d = abs(w.xz - uCam.xz) / S;
          vFade = (1.0 - smoothstep(0.32, 0.5, max(d.x, d.y))) * smoothstep(0.0, 0.12, (w.y - (uCam.y - 0.7 * Hh)) / Hh);
          w -= uDir * uLen * aEnd;
          transformed = w; vEnd = aEnd; }`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vEnd; varying float vFade;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse, opacity * vFade * (1.0 - 0.85 * vEnd) );');
  };
  mat.customProgramCacheKey = () => 'sw-rain';
  function ensureLines() {
    if (lines) return lines;
    const seed = new Float32Array(N * 6), endA = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const x = Math.random(), y = Math.random(), z = Math.random();
      seed.set([x, y, z, x, y, z], i * 6); endA[i * 2 + 1] = 1;
    }
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(seed, 3));
    geo.setAttribute('aEnd', new THREE.BufferAttribute(endA, 1));
    geo.setDrawRange(0, 0);
    lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false; lines.renderOrder = 4; lines.visible = false;
    scene.add(lines);
    return lines;
  }
  const SIZES = [30, 60, 120, 240, 480];
  const RAIN_RGB = new THREE.Color(0xb8c6d2), grey = new THREE.Color();
  let on = false, r = 0.5, wet = 0, wetShown = -1, wetMat = null;
  const label = v => v < 0.03 ? 'Dry' : v < 0.25 ? 'Light' : v < 0.55 ? 'Moderate' : v < 0.85 ? 'Heavy' : 'Downpour';

  // overcast: pull the sky toward a matching grey, dim the sun more than the sky light
  set_atmosHook(() => {
    const k = Math.max(on ? Math.pow(r, 0.7) * 0.85 : 0, CLOUDS * 0.8);
    if (k) {
      const l = SKY.r * 0.3 + SKY.g * 0.59 + SKY.b * 0.11;
      grey.setRGB(l * 0.9, l * 0.95, l);
      SKY.lerp(grey, k); renderer.setClearColor(SKY);
      sun.intensity *= 1 - 0.85 * k;
      hemi.intensity *= 1 - 0.3 * k;
    }
    atmosFog();
  });
  // rain haze: pull the walk / fly / drive fog in (orbit has no fog)
  set_atmosFog(() => {
    const f = scene.fog; if (!f) return;
    if (!f.base) f.base = [f.near, f.far];
    const k = on ? r : 0;
    f.color.copy(SKY); f.near = f.base[0] * (1 - 0.8 * k); f.far = f.base[1] * (1 - 0.7 * k);
  });
  function setOn(v, quiet) {
    if (v && !T) { toast('Load terrain first', 1500); return; }
    on = v; if (v && r > 0.02) ensureLines().visible = true; else if (lines) lines.visible = false;
    $('rainBtn').classList.toggle('on', v); $('rainGrp').classList.toggle('hidden', !v);
    WATER.setRain(v ? r : 0);
    if (v) {
      if (r > 0.02) WATER.startRain(); WATER.ensureOn();
      if (!quiet) toast('Water & rain: flow lines and ponds from the terrain. Slide the rain up and smaller channels light up and ponds fill. Screening visual, not a runoff model.', 5000);
    } else WATER.off();
    TOD.reapply();
  }
  $('rainBtn').onclick = e => { e.currentTarget.blur(); setOn(!on); };
  $('rain').oninput = e => { const was = r; r = +e.target.value / 100; $('rainV').textContent = label(r); if (on) { if (r > 0.02) ensureLines().visible = true; else if (lines) lines.visible = false; if (was <= 0.02 && r > 0.02) WATER.startRain(); WATER.setRain(r); TOD.reapply(); } };
  const drift = new THREE.Vector3();
  return {
    sky(rr, drain) {                                     // the Sky card: rain amount, and whether the drainage (flow lines, ponds) shows with it
      if (rr > 0 && !T) return;
      if (rr <= 0) { if (on) setOn(false, true); return; }
      const was = on && r > 0.02; r = rr; $('rain').value = Math.round(r * 100); $('rainV').textContent = label(r);
      on = true; ensureLines().visible = true; $('rainBtn').classList.add('on'); $('rainGrp').classList.remove('hidden'); WATER.setRain(r);
      if (drain) { if (!was) WATER.startRain(); WATER.ensureOn(); } else WATER.off();
      TOD.reapply();
    },
    get on() { return on; },
    env() { return { on, r: Math.round(r * 100) / 100 }; },
    setEnv(e) {                                          // multiplayer: the host's rain
      const nr = Math.max(0, Math.min(1, isFinite(+e.r) ? +e.r : 0.5));
      if (nr !== r) { r = nr; $('rain').value = Math.round(r * 100); $('rainV').textContent = label(r); if (on) { if (r > 0.02) ensureLines().visible = true; else if (lines) lines.visible = false; WATER.setRain(r); TOD.reapply(); } }
      if (!!e.on !== on) setOn(!!e.on, true);
    },
    frame(dt) {
      // wet ground darkens while it rains and dries slowly after
      if (on || wet > 1e-4) {
        wet += ((on ? r : 0) - wet) * Math.min(1, dt * (on ? 0.12 : 0.025));
        if (!on && wet <= 1e-4) wet = 0;
      }
      if (mesh && (Math.abs(wet - wetShown) > 0.002 || (wet === 0 && wetShown !== 0) || mesh.material !== wetMat)) { mesh.material.color.setScalar(1 - 0.28 * wet); wetShown = wet; wetMat = mesh.material; kick(); }
      if (!on || !T) return;
      if (!geo) ensureLines();
      const g = heightAt(camera.position.x + T.cx, T.cy - camera.position.z);
      const hab = isFinite(g) ? camera.position.y - (g - T.z0) * vex : 100;
      const S = SIZES.find(s => s >= hab * 1.2) || SIZES[SIZES.length - 1], H = S * 0.9;
      const fall = (7 + 3 * r) * Math.max(1, S / 50), ws = (1.5 + 5 * r) * Math.max(1, S / 50);
      const wx = ws * 0.94, wz = ws * 0.34;                                    // steady breeze from the WSW
      U.uSize.value = S; U.uH.value = H; U.uLen.value = S / 50 * (0.6 + 0.8 * r);
      U.uDir.value.set(wx, -fall, wz).normalize();
      drift.x = (drift.x + wx * dt) % S; drift.y = ((drift.y - fall * dt) % H + H) % H; drift.z = (drift.z + wz * dt) % S;
      U.uDrift.value.copy(drift);
      U.uCam.value.copy(camera.position);
      geo.setDrawRange(0, Math.round(N * PERF.rain * (0.15 + 0.85 * r)) * 2);
      const lit = TOD_ON ? Math.max(0.25, Math.min(1, hemi.intensity / 1.2)) : 1;
      mat.color.copy(RAIN_RGB).multiplyScalar(lit);
      mat.opacity = 0.3 + 0.35 * r;
    },
  };
})();

// ---------- snow: flakes drifting down in a box that follows the camera (all in the vertex shader), snow cover ----------
const SNOW = (() => {
  const N = 7000;
  let geo = null, pts = null;
  const U = { uCam: { value: new THREE.Vector3() }, uDrift: { value: new THREE.Vector3() }, uSize: { value: 40 }, uH: { value: 36 }, uT: { value: 0 }, uFl: { value: 1 } };
  const mat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.09, sizeAttenuation: true, transparent: true, opacity: 0.9, depthWrite: false });
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aPh; varying float vFade; uniform vec3 uCam, uDrift; uniform float uSize, uH, uT, uFl;')
      .replace('#include <begin_vertex>', `vec3 transformed;
        { float S = uSize, Hh = uH; vec3 w;
          w.x = uCam.x + mod(position.x * S + uDrift.x - uCam.x, S) - 0.5 * S;
          w.z = uCam.z + mod(position.z * S + uDrift.z - uCam.z, S) - 0.5 * S;
          w.y = uCam.y - 0.7 * Hh + mod(position.y * Hh + uDrift.y - uCam.y, Hh);
          w.x += sin(uT * 0.9 + aPh) * 0.35 * uFl; w.z += cos(uT * 0.7 + aPh * 1.3) * 0.35 * uFl;      // flutter
          vec2 d = abs(w.xz - uCam.xz) / S;
          vFade = (1.0 - smoothstep(0.32, 0.5, max(d.x, d.y))) * smoothstep(0.0, 0.12, (w.y - (uCam.y - 0.7 * Hh)) / Hh);
          transformed = w; }`)
      .replace('gl_PointSize = size;', 'gl_PointSize = size * uFl;').replace('#include <logdepthbuf_vertex>', 'gl_PointSize = clamp(gl_PointSize, 1.0, 5.0);\n#include <logdepthbuf_vertex>');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vFade;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec2 pc = gl_PointCoord - 0.5; if (dot(pc, pc) > 0.25) discard; vec4 diffuseColor = vec4( diffuse, opacity * vFade * (1.0 - smoothstep(0.1, 0.25, dot(pc, pc))) );');
  };
  mat.customProgramCacheKey = () => 'sw-snow';
  function ensurePts() {
    if (pts) return pts;
    const seed = new Float32Array(N * 3), ph = new Float32Array(N);
    for (let i = 0; i < N; i++) { seed.set([Math.random(), Math.random(), Math.random()], i * 3); ph[i] = Math.random() * 6.283; }
    geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(seed, 3)); geo.setAttribute('aPh', new THREE.BufferAttribute(ph, 1)); geo.setDrawRange(0, 0);
    pts = new THREE.Points(geo, mat); pts.frustumCulled = false; pts.renderOrder = 4; pts.visible = false; scene.add(pts);
    return pts;
  }
  const SIZES = [24, 48, 96, 192, 384], drift = new THREE.Vector3();
  let on = false, f = 0.45, cover = 0.6, shown = 0;
  // kicked-up snow: puffs at your boots, spray off the truck / Argo wheels (only where snow lies: gentle ground)
  const KN = 600;
  let kp = null, kv = null, kl = null, kg = null, kpts = null;
  function ensureKpts() {
    if (kpts) return kpts;
    kp = new Float32Array(KN * 3).fill(-1e5); kv = new Float32Array(KN * 3); kl = new Float32Array(KN);
    kg = new THREE.BufferGeometry(); kg.setAttribute('position', new THREE.BufferAttribute(kp, 3).setUsage(THREE.DynamicDrawUsage));
    kpts = new THREE.Points(kg, new THREE.PointsMaterial({ color: 0xf4f7fb, size: 0.16, sizeAttenuation: true, transparent: true, opacity: 0.85, depthWrite: false }));
    kpts.frustumCulled = false; kpts.visible = false; scene.add(kpts);
    return kpts;
  }
  let kNext = 0, kAcc = 0, kLive = 0;
  function emit(x, y, z, vx, vy, vz, spread) {
    if (!kpts) ensureKpts();
    const i = kNext; kNext = (kNext + 1) % KN;
    kp[i * 3] = x + (Math.random() - .5) * spread; kp[i * 3 + 1] = y; kp[i * 3 + 2] = z + (Math.random() - .5) * spread;
    kv[i * 3] = vx + (Math.random() - .5) * 1.2; kv[i * 3 + 1] = vy * (.6 + Math.random() * .8); kv[i * 3 + 2] = vz + (Math.random() - .5) * 1.2; kl[i] = .5 + Math.random() * .5;
  }
  const snowy = (x, z) => { if (!T || shown < .25) return false; const E = x + T.cx, N = T.cy - z, [gx, gy] = gradAt(E, N); return isFinite(gx) && Math.hypot(gx, gy) < .65; };
  function kick_(dt) {
    if (shown < .25 && kLive === 0) { kAcc = 0; return; }
    let rate = 0, src = null;
    if (shown >= .25) {
      if (mode === 'walk' && T) { const sp = Math.hypot(wVel.x, wVel.z); if (sp > .6 && !JUMP.air && !swimming) { rate = 14 * sp; src = 'walk'; } }
      else if (mode === 'drive' && truck && !truck.airborne) { const sp = Math.abs(truck.v); if (sp > 1) { rate = Math.min(260, 26 * sp); src = 'drive'; } }
    }
    if (src) {
      kAcc += rate * dt;
      while (kAcc >= 1) {
        kAcc -= 1;
        if (src === 'walk') {
          const x = camera.position.x - wVel.x * .05, z = camera.position.z - wVel.z * .05; if (!snowy(x, z)) continue;
          emit(x, groundY(x, z) * vex + .05, z, -wVel.x * .15, 1.4, -wVel.z * .15, .35);
        } else {
          const s = truck, fx = Math.sin(s.yaw), fz = -Math.cos(s.yaw), rx = Math.cos(s.yaw), rz = Math.sin(s.yaw), side = Math.random() < .5 ? -1 : 1, back = (driveKind === 'argo' ? .9 : 1.7) * (Math.random() < .5 ? 1 : -1);
          const x = s.pos.x + rx * side * TRK.track * .5 - fx * back, z = s.pos.z + rz * side * TRK.track * .5 - fz * back; if (!snowy(x, z)) continue;
          const v = Math.sign(s.v) * Math.min(9, Math.abs(s.v));
          emit(x, groundY(x, z) + .15, z, -fx * v * .35 + rx * side * 1.2, 1.5 + Math.min(3, Math.abs(s.v) * .25), -fz * v * .35 + rz * side * 1.2, .4);
        }
      }
    } else kAcc = 0;
    if (!kpts) return;
    const prevLive = kLive;
    kLive = 0;
    const dr = Math.exp(-dt * 2.5);
    for (let i = 0; i < KN; i++) {
      if (kl[i] <= 0) continue; kl[i] -= dt;
      if (kl[i] <= 0) { kp[i * 3 + 1] = -1e5; continue; }
      kLive++; kv[i * 3 + 1] -= 6 * dt; kv[i * 3] *= dr; kv[i * 3 + 2] *= dr;
      kp[i * 3] += kv[i * 3] * dt; kp[i * 3 + 1] += kv[i * 3 + 1] * dt; kp[i * 3 + 2] += kv[i * 3 + 2] * dt;
    }
    kpts.visible = kLive > 0; if (kLive || prevLive) { kg.attributes.position.needsUpdate = true; if (kLive) kick(); }
  }
  const label = v => v < 0.03 ? 'None' : v < 0.3 ? 'Light' : v < 0.65 ? 'Moderate' : 'Heavy';
  // snow haze: fog closer and whiter; a little overcast
  const _snowFogC = new THREE.Color(0xdfe6ec), _snowSkyC = new THREE.Color(0xc9d2da);
  const fog0 = atmosFog;
  set_atmosFog(() => {
    fog0(); const fg = scene.fog; if (!fg || !on || f < 0.02) return;
    const k = f; fg.near *= 1 - 0.7 * k; fg.far *= 1 - 0.65 * k; fg.color.lerp(_snowFogC, 0.5 * k);
  });
  const hook0 = atmosHook;
  set_atmosHook(() => { hook0(); if (on && f > 0.02) { sun.intensity *= 1 - 0.45 * f; SKY.lerp(_snowSkyC, 0.55 * f); renderer.setClearColor(SKY); atmosFog(); } });
  let segTimer = 0;
  function setOn(v, quiet) {
    if (v && !T) { toast('Load terrain first', 1500); return; }
    on = v; if (v && f > 0.02) ensurePts().visible = true; else if (pts) pts.visible = false; $('snowBtn').classList.toggle('on', v); $('snowGrp').classList.toggle('hidden', !v);
    if (v && !segTimer) segTimer = setInterval(() => { if (!document.hidden && on) segSync(); }, 1000);
    else if (!v && segTimer) { clearInterval(segTimer); segTimer = 0; }
    if (v && !quiet) toast('Snow on', 1200);
    TOD.reapply(); kick();
  }
  $('snowBtn').onclick = e => { e.currentTarget.blur(); setOn(!on); };
  // the two choices drive the (hidden) sliders, so sharing in a room and saving keep working unchanged
  const segSync = () => { for (const g of document.querySelectorAll('.snSeg')) { const v = +$(g.dataset.for).value, bs = [...g.children]; let best = bs[0]; for (const b of bs) if (Math.abs(+b.dataset.v - v) < Math.abs(+best.dataset.v - v)) best = b; bs.forEach(b => b.classList.toggle('on', b === best)); } };
  for (const g of document.querySelectorAll('.snSeg')) g.onclick = e => { const b = e.target.closest('button'); if (!b) return; b.blur(); const inp = $(g.dataset.for); inp.value = b.dataset.v; inp.dispatchEvent(new Event('input')); segSync(); };
  segSync();
  $('snowFall').oninput = e => { f = +e.target.value / 100; $('snowFallV').textContent = label(f); if (on && f > 0.02) ensurePts().visible = true; else if (pts) pts.visible = false; TOD.reapply(); kick(); };
  $('snowCover').oninput = e => { cover = +e.target.value / 100; $('snowCoverV').textContent = Math.round(cover * 100) + '%'; kick(); };
  return {
    get on() { return on; },
    env() { return { on, f: Math.round(f * 100) / 100, c: Math.round(cover * 100) / 100 }; },
    setEnv(e) {
      const nf = Math.max(0, Math.min(1, +e.f || 0)), nc = Math.max(0, Math.min(1, +e.c || 0));
      if (nf !== f) { f = nf; $('snowFall').value = Math.round(f * 100); $('snowFallV').textContent = label(f); if (on && f > 0.02) ensurePts().visible = true; else if (pts) pts.visible = false; }
      if (nc !== cover) { cover = nc; $('snowCover').value = Math.round(cover * 100); $('snowCoverV').textContent = Math.round(cover * 100) + '%'; }
      if (!!e.on !== on) setOn(!!e.on, true); else TOD.reapply();
    },
    frame(dt) {
      const want = on ? cover : 0;                                          // cover eases in / melts out
      if (Math.abs(want - shown) > 0.001) { shown += (want - shown) * Math.min(1, dt * 1.5); SNOWU.uSnow.value = shown; kick(); }
      kick_(dt);
      if (!on || !T || f < 0.02) return;
      if (!geo) ensurePts();
      const g = heightAt(camera.position.x + T.cx, T.cy - camera.position.z), hab = isFinite(g) ? camera.position.y - (g - T.z0) * vex : 100;
      const S = SIZES.find(x => x >= hab * 1.2) || SIZES[SIZES.length - 1], H = S * 0.9, k = S / 24;
      const fall = (0.9 + 0.5 * f) * Math.max(1, k * 0.8), ws = (0.6 + 1.6 * f) * Math.max(1, k * 0.8);
      drift.x = (drift.x + ws * 0.94 * dt) % S; drift.y = ((drift.y - fall * dt) % H + H) % H; drift.z = (drift.z + ws * 0.34 * dt) % S;
      U.uSize.value = S; U.uH.value = H; U.uDrift.value.copy(drift); U.uCam.value.copy(camera.position); U.uT.value += dt; U.uFl.value = Math.max(1, k * 0.7);
      geo.setDrawRange(0, Math.round(N * (PERF.rain || 1) * (0.12 + 0.88 * f)));
      const lit = TOD_ON ? Math.max(0.25, Math.min(1, hemi.intensity / 1.2)) : 1; mat.color.setScalar(lit);
      kick();
    },
  };
})();

export { WEATHER, SNOW };
