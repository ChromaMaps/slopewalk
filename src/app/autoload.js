import 'sw/heli';   // keeps the start-up order: this file runs right after heli.js
import * as THREE from 'three';
import { createStream } from '../stream.js?geometry=12';
import { loadPublicChunk } from '../hrdem.js?v=3';
import { $, PHONE, EYE, JUMP, WORK_EPSG, isBusy, toast, renderer, scene, SKY, camera, orbit, kick, T, mesh, mode, vex } from 'sw/core';
import { INDEX, tilesIn, covered } from 'sw/tiles';
import { TILECACHE, loading, loadArea, showTerrainUI, heightAt } from 'sw/load-terrain';
import { SUN, smooth, SLOPE_CLASSES, ELEV_LUT, renderLegend, dropCPU, dropImage } from 'sw/terrain-mesh';
import { SNOWMAT, renderInfo, frameOn } from 'sw/change';
import { SITES, buildOverlay } from 'sw/sites-3d';
import { ll } from 'sw/map';
import { mercPx, fetchImagery } from 'sw/imagery';
import { groundWalker, set_readoutStale } from 'sw/view';
import { truck, set_truck, groundY, poseTruck, DCAM } from 'sw/truck';
import { heli, set_heli, heliGround, poseHeli, AP, apUI } from 'sw/heli';
import { TOD } from 'sw/sky';
import { PHOTOS } from 'sw/photos';
import { INSTR } from 'sw/instruments';
import { AB_INFRA } from 'sw/controls-ui';

// ======================================================================
//  AUTO-LOAD NEXT AREA (A1 Walk / Fly · A2 Drive / Heli, vehicles carried across)
// ======================================================================
// Near an edge of the loaded square (within 25 % of its half-width, min 25 m) and moving toward it: if the folder index
// has LiDAR beyond that edge, load a new area (current Area dropdown size) centred on you and put you back exactly
// where you were — same E/N, same height above ground, same view direction, jump state kept. Never in Orbit, and only
// for areas loaded from the folder index (Files… loads have no neighbours to find).
// World axes don't rotate between areas (x = E − cx, z = −(N − cy)), so the view quaternion carries over unchanged.
function relocate(E, N, above, t) {       // E/N + height above ground (world units) → world position in terrain t (= T)
  const g = heightAt(E, N);                // heightAt reads the current terrain: call after T is replaced
  return { x: E - t.cx, y: (isFinite(g) ? g - t.z0 : 0) * vex + above, z: -(N - t.cy) };
}
// A2: carry the truck and helicopter across an auto-load. Before: each vehicle on the current terrain → absolute E/N and
// height above ground (physics state is in true metres, Vert × = 1). After: back into the new terrain's world frame with
// speed, heading, attitude, suspension and rotor state untouched. Vehicles outside the new area are left behind.
function carryOut() {
  const list = [];
  for (const [kind, s] of [['truck', truck], ['heli', heli]]) {
    if (!s || s.T !== T) continue;
    const g = kind === 'heli' ? heliGround(s, s.pos.x, s.pos.z) : groundY(s.pos.x, s.pos.z);
    list.push({ kind, s, E: s.pos.x + T.cx, N: T.cy - s.pos.z, above: isFinite(g) ? s.pos.y - g : NaN, elev: s.pos.y + T.z0, old: s.pos.clone() });
  }
  return { list, ap: AP && AP.key != null ? { key: AP.key, name: AP.name, short: AP.short, en: AP.en, agl: AP.agl, vset: AP.vset } : null };
}
// returns the world-space shift of the vehicle you are in (to move the camera with it), or null
function carryIn(c) {
  let shift = null; const left = [];
  for (const v of c.list) {
    const s = v.s, x = v.E - T.cx, z = -(v.N - T.cy);
    const g = v.kind === 'heli' ? heliGround(s, x, z) : groundY(x, z);
    if (!isFinite(g)) { left.push(v.kind); continue; }
    s.pos.set(x, isFinite(v.above) ? g + v.above : v.elev - T.z0, z); s.T = T;
    if (v.kind === 'truck') { set_truck(s); s.blocked = false; poseTruck(s); }
    else { set_heli(s); s.edge = false; s.groundZ = g; poseHeli(s); }
    if ((v.kind === 'truck' && mode === 'drive') || (v.kind === 'heli' && mode === 'heli')) shift = s.pos.clone().sub(v.old);
  }
  if (left.length) toast(`Parked ${left.join(' and ')} left behind (outside the new area)`, 3000);
  if (c.ap && mode === 'heli' && heli && heli.T === T) apUI.resume(c.ap);
  return shift;
}
const AUTO = (() => {
  let on = true, next = 0, endAt = -1e9;
  try { if (localStorage.getItem('sw.autoLoad') === '0') on = false; } catch (e) {}
  $('autoLoad').value = on ? '1' : '0';
  $('autoLoad').onchange = e => { on = e.target.value === '1'; try { localStorage.setItem('sw.autoLoad', on ? '1' : '0'); } catch (err) {} };
  const live = () => on && T && T.auto && INDEX && !loading && !isBusy && mode !== 'orbit' && !(typeof STREAM !== 'undefined' && STREAM.streaming);
  function endMsg() {
    const t = performance.now();
    if (t - endAt > 12000) { endAt = t; toast('End of LiDAR coverage', 2000); }
  }
  async function recentre(E, N) {
    const m = mode, q = camera.quaternion.clone(), jump = { air: JUMP.air, vy: JUMP.vy };
    const g0 = heightAt(E, N), above = isFinite(g0) ? camera.position.y - (g0 - T.z0) * vex : EYE * vex;
    const R = +$('radius').value, carry = carryOut();
    await loadArea(E, N, R, false, () => {
      if (mode !== m) { showTerrainUI(); frameOn(E, N, R, true); return; }   // mode changed during the load
      if (m === 'drive' || m === 'heli') {                                    // A2: the vehicle (and the camera behind it) carry on
        const d = carryIn(carry);
        if (!d) { showTerrainUI(); frameOn(E, N, R, true); return; }
        camera.position.add(d); DCAM.look.add(d);
        const span = Math.max(T.x1 - T.x0, T.y1 - T.y0);
        orbit.target.copy(m === 'drive' ? truck.pos : heli.pos); orbit.maxDistance = span * 3;
        scene.fog = new THREE.Fog(SKY, Math.max(1200, span * 1.5), Math.max(6000, span * 5)); TOD.fogFix();
        set_readoutStale(true); kick();
        return;
      }
      carryIn(carry);                                                         // parked vehicles still inside the new area
      const p = relocate(E, N, above, T);
      camera.position.set(p.x, p.y, p.z); camera.quaternion.copy(q);
      JUMP.air = jump.air; JUMP.vy = jump.vy;
      const span = Math.max(T.x1 - T.x0, T.y1 - T.y0);
      orbit.target.set(p.x, p.y - (m === 'walk' ? EYE * vex : 0), p.z); orbit.maxDistance = span * 3;
      scene.fog = new THREE.Fog(SKY, Math.max(1200, span * 1.5), Math.max(6000, span * 5)); TOD.fogFix();
      groundWalker(false);
      set_readoutStale(true); kick();
    });
    next = performance.now() + 1500;
  }
  return {
    get on() { return on; },
    recentre,
    // called after each Walk / Fly move with the move vector (world x, z)
    check(dx, dz, px = camera.position.x, pz = camera.position.z, extra = 0) {
      if (!live()) return;
      const t = performance.now(); if (t < next) return;
      const E = px + T.cx, N = T.cy - pz, dE = dx, dN = -dz;
      const h = Math.min(T.x1 - T.x0, T.y1 - T.y0) / 2, mg = Math.max(25, 0.25 * h, Math.min(0.8 * h, extra));   // vehicles: ≈ 3 s ahead
      const beyond = [];
      if (E - T.x0 < mg && dE < 0) beyond.push([T.x0 - 15, N]);
      if (T.x1 - E < mg && dE > 0) beyond.push([T.x1 + 15, N]);
      if (N - T.y0 < mg && dN < 0) beyond.push([E, T.y0 - 15]);
      if (T.y1 - N < mg && dN > 0) beyond.push([E, T.y1 + 15]);
      if (!beyond.length) return;
      next = t + 400;
      if (beyond.some(([e, n]) => covered(e, n))) recentre(E, N);
      else endMsg();
    },
    // a Walk / Fly move ran into nodata (E, N = where it tried to go)
    blocked(E, N, px = camera.position.x, pz = camera.position.z) {
      if (typeof STREAM !== 'undefined' && STREAM.streaming) {
        if (covered(E, N)) STREAM.nudge(E, N);
        else endMsg();
        return;
      }
      const outside = T && (E < T.x0 || E > T.x1 || N < T.y0 || N > T.y1);
      if (outside && live() && performance.now() >= next && covered(E, N)) { next = performance.now() + 400; recentre(px + T.cx, T.cy - pz); }
      else if (T && (mode === 'walk' || mode === 'fly' || (on && mode !== 'orbit'))) endMsg();
    },
  };
})();

// Streaming Chunk Terrain (STREAM + src/stream-worker.js) -> src/stream.js
var STREAM = createStream({
  $, PHONE, scene, renderer, orbit, camera, TILECACHE, SNOWMAT, SUN,
  ELEV_LUT, SLOPE_CLASSES, AUTO,
  tilesIn, ll, mercPx, fetchImagery, dropImage, dropCPU, smooth,
  buildOverlay, renderInfo, covered, toast, kick, loadPublicChunk,
  getT: () => T, getINDEX: () => INDEX, getMesh: () => mesh,
  getMode: () => mode, getVex: () => vex, getTruck: () => truck, getHeli: () => heli,
  getSITES: () => SITES, getLoading: () => loading,
  onCoverage: () => AB_INFRA.onCoverage(),
  onElevationRange: () => renderLegend('elev'),
  getINSTR: () => INSTR, getPHOTOS: () => PHOTOS, getWORK_EPSG: () => WORK_EPSG,
});

export { AUTO, STREAM };
