import 'sw/sky';   // keeps the start-up order: this file runs right after sky.js
import * as THREE from 'three';
import { $, PERF, tick, toast, scene, SKY, hemi, kick, T, vex } from 'sw/core';
import { TOD_ON, D8X, D8Y, CHANNEL_M2, DRAIN, dropCPU } from 'sw/terrain-mesh';
import { renderInfo } from 'sw/change';

// ---------- water (v12b/c): animated flow lines + pond surfaces ----------
// Built from the drainage result (T.DR). Flow lines = cells draining ≥ FLOW_MIN_M2 joined to their D8 receiver, drawn as
// ribbons that widen downstream with a shimmer travelling downhill. Only channels ≥ CHANNEL_M2 show in dry weather;
// rain lowers the visible threshold (smaller channels light up) and fills ponds from their deepest point.
// Both layers are pulled slightly toward the camera in the shader so the coarser terrain mesh never hides them.
const FLOW_MIN_M2 = 500;
const WATER = (() => {
  const group = new THREE.Group(); group.userData.land = true; scene.add(group);
  let LOG_CH = Math.log10(CHANNEL_M2);
  const U = { uTime: { value: 0 }, uLight: { value: 1 }, uPhase: { value: 0 }, uPeriod: { value: 30 }, uSky: { value: new THREE.Color() },
              uMinLog: { value: LOG_CH }, uFill: { value: 1 } };
  const DX = D8X, DY = D8Y;
  const MAX_SEG = PERF.flowSeg, MAX_RAIN_SEG = PERF.flowSeg, MAX_POND = PERF.pondMax;
  let pondMax = null;
  let on = false, builtFor = null, builtMG = null, req = 0, speed = 4, rain = 0;
  const pull = bias => `#include <project_vertex>
    { float L_ = length(mvPosition.xyz); mvPosition.xyz *= max(0.5, 1.0 - (${bias} + 0.003 * L_) / max(L_, 1e-3)); gl_Position = projectionMatrix * mvPosition; }`;
  const flowMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  flowMat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aFlow; attribute float aArea; varying vec3 vFlow; varying float vArea;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFlow = aFlow; vArea = aArea;').replace('#include <project_vertex>', pull('0.6'));
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vFlow; varying float vArea; uniform float uLight, uPhase, uPeriod, uMinLog;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', `
        float show = step(uMinLog - 1e-4, vArea);   // hard cut: dry weather matches v12b exactly; rain eases uMinLog down so channels still appear gradually
        if (show < 0.01) discard;
        float s = vFlow.y;
        vec3 col = mix(vec3(0.20, 0.62, 1.0), vec3(0.62, 0.90, 1.0), s);
        float p = fract((vFlow.x + uPhase) / uPeriod);
        float pulse = smoothstep(0.0, 0.12, p) * (1.0 - smoothstep(0.12, 0.55, p));
        col += pulse * (0.35 + 0.35 * s);
        col *= max(uLight, 0.55);
        float edge = 1.0 - smoothstep(0.55, 1.0, abs(vFlow.z));
        vec4 diffuseColor = vec4(col, (0.55 + 0.4 * s) * edge * show);`);
  };
  flowMat.customProgramCacheKey = () => 'sw-flow-c';
  const pondMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false });
  pondMat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aDepth; attribute float aPmax; varying float vDepth; varying float vPmax; varying vec2 vXZ; uniform float uFill;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.y -= (1.0 - uFill) * aPmax; vDepth = aDepth; vPmax = aPmax; vXZ = position.xz;')
      .replace('#include <project_vertex>', pull('0.05'));
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vDepth; varying float vPmax; varying vec2 vXZ; uniform float uTime, uLight, uFill; uniform vec3 uSky;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', `
        if (vDepth <= (1.0 - uFill) * vPmax) discard;          // this cell is still above the water line
        float t = clamp((vDepth - (1.0 - uFill) * vPmax) / 2.0, 0.0, 1.0);
        vec3 col = mix(vec3(0.30, 0.62, 0.74), vec3(0.06, 0.22, 0.46), t);
        float rip = sin(vXZ.x * 0.9 + uTime * 1.3) * sin(vXZ.y * 0.8 - uTime * 1.1) + 0.5 * sin((vXZ.x + vXZ.y) * 2.1 + uTime * 2.3);
        col += 0.05 * rip;
        col = mix(col, uSky, 0.22) * uLight;
        vec4 diffuseColor = vec4(col, 0.6 + 0.3 * t);`);
  };
  pondMat.customProgramCacheKey = () => 'sw-pond-c';

  function clear() {
    for (const o of [...group.children]) { group.remove(o); o.geometry.dispose(); }
    builtFor = null; builtMG = null; pondMax = null;
  }
  // height (m above z0) of whatever is drawn at fractional cell (fc, fr): max of true DEM and the decimated mesh surface
  function surfY(t, fc, fr) {
    const { nx, ny, H } = t;
    const c = Math.max(0, Math.min(nx - 1, Math.round(fc))), r = Math.max(0, Math.min(ny - 1, Math.round(fr)));
    let y = H[r * nx + c];
    const g = t.meshGrid;
    if (g && g.step > 1) {
      const fx = Math.min(fc / g.step, g.vx - 1.000001), fy = Math.min(fr / g.step, g.vy - 1.000001);
      const i = Math.max(0, Math.floor(fx)), j = Math.max(0, Math.floor(fy)), ax = fx - i, ay = fy - j;
      const h = (ii, jj) => H[Math.min(ny - 1, jj * g.step) * nx + Math.min(nx - 1, ii * g.step)];
      const za = h(i, j), zb = h(i + 1, j), zc = h(i, j + 1), ze = h(i + 1, j + 1);
      const m = ax + ay <= 1 ? za + ax * (zb - za) + ay * (zc - za) : ze + (1 - ax) * (zc - ze) + (1 - ay) * (zb - ze);
      if (m > y || y !== y) y = m;
    }
    return y - t.z0;
  }
  function buildFlow(t, dr) {
    const { nx, ny, cell } = t, N = nx * ny, ca = cell * cell;
    // budget: dry-weather channels first, capped exactly as v12b; rain-only channels (down to FLOW_MIN_M2) use what's left
    const count = th => { let n = 0; for (let i = 0; i < N; i++) if (dr.A[i] >= th && dr.dir[i] < 8 && !(dr.D[i] > 0)) n++; return n; };
    let thrCh = CHANNEL_M2 / ca, cntCh;
    while ((cntCh = count(thrCh)) > MAX_SEG) thrCh *= 2;
    let thr = Math.min(FLOW_MIN_M2 / ca, thrCh), cnt;
    while ((cnt = count(thr)) > MAX_SEG + MAX_RAIN_SEG && thr * 2 < thrCh) thr *= 2;
    if (cnt > MAX_SEG + MAX_RAIN_SEG) { thr = thrCh; cnt = cntCh; }
    if (!cnt) return 0;
    // distance downstream to the outlet, for the travelling shimmer
    const Ld = new Float32Array(N).fill(-1), stack = [];
    const len = k => (k & 1 ? Math.SQRT2 : 1) * cell;
    const recv = i => { const d = dr.dir[i], r = (i / nx) | 0; return (r + DY[d]) * nx + (i - r * nx) + DX[d]; };
    for (let i = 0; i < N; i++) {
      if (dr.A[i] < thr || Ld[i] >= 0) continue;
      let j = i; stack.length = 0;
      while (Ld[j] < 0 && dr.dir[j] < 8) { stack.push(j); j = recv(j); }
      let L = Ld[j] >= 0 ? Ld[j] : (Ld[j] = 0);
      for (let q = stack.length - 1; q >= 0; q--) { const k = stack[q]; L += len(dr.dir[k]); Ld[k] = L; }
    }
    const span = Math.max(t.x1 - t.x0, t.y1 - t.y0), wmin = Math.max(cell * 0.9, span / 1200);
    const width = a => Math.min(wmin * 5, wmin * (a * ca < CHANNEL_M2 ? 0.6 : 1 + 1.1 * Math.log10(a * ca / CHANNEL_M2)));
    const strength = a => Math.min(1, Math.max(0, Math.log10(a / thrCh) / 3));                 // same scale as v12b: 0 at the channel threshold
    const pos = new Float32Array(cnt * 18), fl = new Float32Array(cnt * 18), ar = new Float32Array(cnt * 6), idx = new Uint32Array(cnt * 12);
    let v = 0, n = 0;
    const X = c => t.x0 + (c + 0.5) * cell - t.cx, Z = r => -(t.y1 - (r + 0.5) * cell - t.cy);
    for (let i = 0; i < N; i++) {
      if (dr.A[i] < thr || dr.dir[i] >= 8 || dr.D[i] > 0) continue;
      const d = dr.dir[i], r0 = (i / nx) | 0, c0 = i - r0 * nx, r1 = r0 + DY[d], c1 = c0 + DX[d], j = r1 * nx + c1;
      if (r1 < 0 || r1 >= ny || c1 < 0 || c1 >= nx || dr.dir[j] === 255) continue;     // flows off the grid edge
      const w0 = width(dr.A[i]) / 2, w1 = width(dr.A[j]) / 2;
      const dxw = X(c1) - X(c0), dzw = Z(r1) - Z(r0), dl = Math.hypot(dxw, dzw), ux = dxw / dl, uz = dzw / dl, px = -uz, pz = ux;
      const s0 = strength(dr.A[i]), s1 = strength(dr.A[j]), L0 = Ld[i], L1 = Ld[j] >= 0 ? Ld[j] : L0 - len(d);
      const a0 = Math.log10(dr.A[i] * ca);
      const pts = [[c0 - DX[d] * w0 / cell, r0 - DY[d] * w0 / cell, w0, s0, L0 + w0, a0],
                   [(c0 + c1) / 2, (r0 + r1) / 2, (w0 + w1) / 2, (s0 + s1) / 2, (L0 + L1) / 2, a0],
                   [c1 + DX[d] * w1 / cell, r1 + DY[d] * w1 / cell, w1, s1, L1 - w1, a0]];   // one area per segment: no half-lit joints
      const ys = pts.map(q => surfY(t, q[0], q[1]) + 0.05);
      if (!ys.every(Number.isFinite) || !(w0 > 0) || !(w1 > 0)) continue;              // touches nodata: skip (a NaN vertex breaks culling and bounds)
      const base = v; let pk = 0;
      for (const [fc, fr, w, st, L, a] of pts) {
        const cx = t.x0 + (fc + 0.5) * cell - t.cx, cz = -(t.y1 - (fr + 0.5) * cell - t.cy);
        const y = ys[pk++];
        for (const side of [-1, 1]) {
          const o = v * 3;
          pos[o] = cx + px * w * side; pos[o + 1] = y; pos[o + 2] = cz + pz * w * side;
          fl[o] = L; fl[o + 1] = st; fl[o + 2] = side; ar[v] = a;
          v++;
        }
      }
      for (const q of [0, 2]) { const a = base + q, b = a + 1, c = a + 2, e = a + 3; idx[n++] = a; idx[n++] = c; idx[n++] = b; idx[n++] = b; idx[n++] = c; idx[n++] = e; }
    }
    if (!n) return 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, v * 3), 3));
    g.setAttribute('aFlow', new THREE.BufferAttribute(fl.subarray(0, v * 3), 3).onUpload(dropCPU));
    g.setAttribute('aArea', new THREE.BufferAttribute(ar.subarray(0, v), 1).onUpload(dropCPU));
    g.setIndex(new THREE.BufferAttribute(idx.subarray(0, n), 1).onUpload(dropCPU));
    g.computeBoundingSphere(); g.attributes.position.onUpload(dropCPU);
    const m = new THREE.Mesh(g, flowMat); m.renderOrder = 3; m.frustumCulled = false; group.add(m);
    speed = Math.min(12, Math.max(3, Math.sqrt(span) * 0.15));
    U.uPeriod.value = Math.max(15, span / 50);
    return { segs: cntCh, thr: thr * ca, thrCh: thrCh * ca };
  }
  function buildPonds(t, dr) {
    const { nx, ny, cell } = t, N = nx * ny;
    let cnt = 0; for (let i = 0; i < N; i++) if (dr.D[i] > 0) cnt++;
    if (!cnt) return 0;
    // deepest point of each pond (8-connected), so rain can fill every pond from the bottom up
    const Pm = new Float32Array(N), q8 = new Int32Array(cnt), comp = [];
    for (let s0 = 0; s0 < N; s0++) {
      if (!(dr.D[s0] > 0) || Pm[s0] > 0) continue;
      let h = 0, tl = 0, mx = 0; q8[tl++] = s0; Pm[s0] = -1; comp.length = 0;
      while (h < tl) {
        const i = q8[h++], d = dr.D[i]; comp.push(i); if (d > mx) mx = d;
        const r = (i / nx) | 0, c = i - r * nx;
        for (let k = 0; k < 8; k++) {
          const rr = r + DY[k], cc = c + DX[k];
          if (rr < 0 || rr >= ny || cc < 0 || cc >= nx) continue;
          const j = rr * nx + cc; if (Pm[j] !== 0 || !(dr.D[j] > 0)) continue;
          Pm[j] = -1; q8[tl++] = j;
        }
      }
      for (const i of comp) Pm[i] = mx;
    }
    pondMax = Pm;
    const b = cnt > MAX_POND ? Math.ceil(Math.sqrt(cnt / MAX_POND)) : 1;   // merge b×b cells when there are very many
    const est = Math.min(cnt, Math.ceil(nx / b) * Math.ceil(ny / b));
    const pos = new Float32Array(est * 12), dep = new Float32Array(est * 4), pmx = new Float32Array(est * 4), idx = new Uint32Array(est * 6);
    let q = 0;
    const hw = cell * b / 2;
    for (let r = 0; r < ny; r += b) for (let c = 0; c < nx; c += b) {
      let lvl = -Infinity, dmax = 0, pm = 0, any = false;
      for (let rr = r; rr < Math.min(ny, r + b); rr++) for (let cc = c; cc < Math.min(nx, c + b); cc++) {
        const i = rr * nx + cc, d = dr.D[i];
        if (d > 0) { any = true; const L = t.H[i] + d; if (L > lvl) lvl = L; if (d > dmax) dmax = d; if (Pm[i] > pm) pm = Pm[i]; }
      }
      if (!any) continue;
      const cx = t.x0 + (c + b / 2) * cell - t.cx, cz = -(t.y1 - (r + b / 2) * cell - t.cy), y = lvl - t.z0 + 0.02;
      const o = q * 12, vb = q * 4;
      pos.set([cx - hw, y, cz - hw, cx + hw, y, cz - hw, cx - hw, y, cz + hw, cx + hw, y, cz + hw], o);
      dep.fill(dmax, q * 4, q * 4 + 4); pmx.fill(pm, q * 4, q * 4 + 4);
      idx.set([vb, vb + 2, vb + 1, vb + 1, vb + 2, vb + 3], q * 6);
      q++;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, q * 12), 3).onUpload(dropCPU));
    g.setAttribute('aDepth', new THREE.BufferAttribute(dep.subarray(0, q * 4), 1).onUpload(dropCPU));
    g.setAttribute('aPmax', new THREE.BufferAttribute(pmx.subarray(0, q * 4), 1).onUpload(dropCPU));
    g.setIndex(new THREE.BufferAttribute(idx.subarray(0, q * 6), 1).onUpload(dropCPU));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, pondMat); m.renderOrder = 2; m.frustumCulled = false; group.add(m);
    return q;
  }
  const btn = txt => { const t = txt.replace(/[💧🌧]/gu, '').trim(); $('rainBtn').innerHTML = '<svg class="ico" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 11a3.5 3.5 0 0 1 .5-7 4.5 4.5 0 0 1 8.6 1.4A3 3 0 0 1 14.5 11z M6 14l-1 3 M10 14l-1 3 M14 14l-1 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' + (t ? `<span class="pct">${t}</span>` : ''); };     // drainage progress shows on the one water & rain button
  async function build() {
    if (!on || !T) return;
    if (builtFor === T && builtMG === T.meshGrid && group.children.length) return;
    const myT = T, my = ++req;
    btn('💧0%');
    let dr;
    try { dr = await DRAIN.run(p => { if (my === req && on) btn(`💧${(p * 100).toFixed(0)}%`); }); }
    catch (err) { if (my === req) btn('💧'); if (!/cancelled|stale/.test(err.message)) toast('Drainage failed: ' + err.message, 6000); return; }
    if (my !== req || T !== myT || !on) { if (my === req) btn('💧'); return; }
    btn('💧…'); await tick();
    if (my !== req || T !== myT || !on) return;
    clear();
    const f = buildFlow(myT, dr), p = buildPonds(myT, dr);
    builtFor = myT; builtMG = myT.meshGrid; group.scale.y = vex; group.visible = on;
    LOG_CH = Math.log10(f ? f.thrCh : CHANNEL_M2); if (!rain) U.uMinLog.value = LOG_CH;
    btn('💧'); renderInfo(); kick();
    toast(`Water: ${f ? f.segs.toLocaleString() + ' flow segments' : 'no channels'}${f && f.thrCh > CHANNEL_M2 * 1.01 ? ` (≥ ${Math.round(f.thrCh).toLocaleString()} m² shown)` : ''} · ${dr.ponds} pond${dr.ponds === 1 ? '' : 's'}`, 3500);
  }
  function setOn(v) {
    if (!T) { toast('Load terrain first', 1500); return; }
    on = v; $('waterBtn').classList.toggle('on', on); group.visible = on;
    if (on) build(); else { req++; btn('💧'); }
  }
  $('waterBtn').onclick = e => { e.currentTarget.blur(); setOn(!on); };
  return {
    group, clear, surfY,
    pondAt(E,N) {
      if (!on || !pondMax || !T || builtFor !== T || !T.DR) return NaN;
      const c = Math.floor((E-T.x0)/T.cell), r = Math.floor((T.y1-N)/T.cell);
      if (c < 0 || r < 0 || c >= T.nx || r >= T.ny) return NaN;
      const i = r*T.nx+c, depth = T.DR.D[i] - (1-U.uFill.value)*pondMax[i];
      return depth >= .35 ? T.H[i] + depth : NaN;
    },
    get on() { return on; },
    get fill() { return U.uFill.value; },
    ensureOn() { if (!on) setOn(true); },
    off() { if (on) setOn(false); },
    startRain() { U.uFill.value = Math.min(U.uFill.value, 0.3); },          // ponds start low and fill while it rains
    setRain(r) { rain = r; },
    refresh() { if (builtFor !== T || builtMG !== (T && T.meshGrid)) clear(); build(); },
    frame(dt) {
      if (!on && !rain && U.uFill.value <= 0.35 && Math.abs(U.uMinLog.value - LOG_CH) < 1e-4) return;
      // rain: smaller channels appear (threshold falls 5000 → 500 m²), shimmer speeds up, ponds fill; dry spells drain slowly
      const target = Math.max(LOG_CH - rain, Math.log10(FLOW_MIN_M2));
      U.uMinLog.value += (target - U.uMinLog.value) * Math.min(1, dt * 1.5);
      if (rain > 0) U.uFill.value = Math.min(1, U.uFill.value + dt * (0.01 + 0.06 * rain));
      else if (U.uFill.value > 0.35) U.uFill.value = Math.max(0.35, U.uFill.value - dt * 0.004);   // slow drain, never raises
      if (!on || !group.children.length) return;
      U.uTime.value += dt;
      U.uPhase.value = (U.uPhase.value + dt * speed * (1 + 1.5 * rain)) % 1e5;
      U.uLight.value = TOD_ON ? Math.min(1, Math.max(0.12, hemi.intensity / 1.2)) : 1;
      U.uSky.value.copy(SKY);
    },
  };
})();

export { WATER };
