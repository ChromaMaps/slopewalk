import 'sw/area-package';   // keeps the start-up order: this file runs right after area-package.js
import * as THREE from 'three';
import { scene, kick, T, mode } from 'sw/core';
import { driveKind, truck } from 'sw/truck';
import { MP } from 'sw/multiplayer';

// ======================================================================
//  HONK: lightweight Web Audio vehicle horn + expanding ring (works solo & synced via MYCREW profile)
// ======================================================================
const HONK = (() => {
  let ctx = null, seq = 0, lastAt = 0;
  const ringGeo = new THREE.RingGeometry(0.9, 1.15, 32);
  const rings = [];
  function play(pos, kind = 'truck', gain = 1) {
    if (gain > 0.04) {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          if (!ctx) ctx = new AC();
          if (ctx.state === 'suspended') ctx.resume().catch(() => {});
          const t0 = ctx.currentTime, dur = kind === 'argo' ? 0.22 : 0.30;
          const freqs = kind === 'argo' ? [440, 554.37] : [370, 466.16];
          const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = kind === 'argo' ? 1800 : 1400;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.14 * Math.min(1, gain), t0 + 0.02);
          g.gain.setValueAtTime(0.12 * Math.min(1, gain), t0 + dur - 0.05);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
          lp.connect(g); g.connect(ctx.destination);
          for (const f of freqs) {
            const osc = ctx.createOscillator();
            osc.type = kind === 'argo' ? 'triangle' : 'sawtooth';
            osc.frequency.setValueAtTime(f, t0);
            osc.connect(lp); osc.start(t0); osc.stop(t0 + dur + 0.02);
          }
        }
      } catch (e) {}
    }
    if (pos && T) {
      const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: kind === 'argo' ? 0xf2c300 : 0x4fd1c5, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }));
      m.rotation.x = -Math.PI / 2;
      m.position.set(pos.x, pos.y + 0.6, pos.z);
      scene.add(m);
      rings.push({ m, t0: performance.now() });
      kick();
    }
  }
  function trigger() {
    if (mode !== 'drive' || !truck || !T) return;
    const now = performance.now();
    if (now - lastAt < 450) return;
    lastAt = now; seq++;
    play(truck.pos, driveKind, 1);
    navigator.vibrate?.(12);
    if (typeof MP !== 'undefined' && MP.active) MP.force();
  }
  function frame(now) {
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i], u = (now - r.t0) / 850;
      if (u >= 1) { scene.remove(r.m); r.m.material.dispose(); rings.splice(i, 1); continue; }
      r.m.scale.setScalar(1 + u * 7);
      r.m.material.opacity = 0.85 * (1 - u);
      kick();
    }
  }
  return { play, trigger, frame, get seq() { return seq; } };
})();

export { HONK };
