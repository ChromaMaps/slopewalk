// Helicopter long-line sling load (Geotech Cargo net) + pendulum physics
import * as THREE from 'three';
import { CREW } from './crew.js';

export function createSling(ctx) {
  const { $, scene, ME, saveMe, kick, toast, groundY, wrapPI, heliGroup, getT, getMode, getVex, getHeli } = ctx;

  // ---- SLING: Helicopter long-line sling load (Geotech Cargo net) ----
  const SLING = (() => {
    const LINE_LEN = 12;
    const HOOK_LOC = new THREE.Vector3(0, 0.88 - CREW.HELI_D.skidH, 0.05);
    const root = new THREE.Group(); root.visible = false; scene.add(root);
    const cable = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.028, 1, 6),
      new THREE.MeshLambertMaterial({ color: '#e6b822' })
    );
    cable.visible = false; scene.add(cable);
    const hookDot = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.14, 0.14),
      new THREE.MeshLambertMaterial({ color: '#ff6a1a' })
    );
    hookDot.visible = false; scene.add(hookDot);

    let curKind = 'none', loadMesh = null, topOff = 1.90, halfH = 0.05;
    let hooked = true, placedT = null;
    const pos = new THREE.Vector3(), vel = new THREE.Vector3(), H = new THREE.Vector3(), Ltop = new THREE.Vector3();
    const dir = new THREE.Vector3(), mid = new THREE.Vector3(), UP_V = new THREE.Vector3(0, 1, 0), tmpQ = new THREE.Quaternion(), tmpQ2 = new THREE.Quaternion();
    let yaw = 0, loadAgl = 0;

    function makeBridle(rx, rz, y0, yTop) {
      const out = [], A = new THREE.Vector3(0, yTop, 0);
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const B = new THREE.Vector3(sx * rx, y0, sz * rz), L = A.distanceTo(B);
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, L, 5), new THREE.MeshLambertMaterial({ color: '#f2c300' }));
        m.position.copy(A).add(B).multiplyScalar(0.5);
        m.quaternion.setFromUnitVectors(UP_V, dir.copy(A).sub(B).normalize());
        out.push(m);
      }
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.10, 0.026, 6, 12), new THREE.MeshLambertMaterial({ color: '#9aa3a8' }));
      ring.position.set(0, yTop + 0.06, 0);
      out.push(ring);
      const shackle = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.14, 8), new THREE.MeshLambertMaterial({ color: '#ff6a1a' }));
      shackle.position.set(0, yTop + 0.15, 0);
      out.push(shackle);
      return out;
    }

    function buildLoad(kind) {
      if (kind !== 'cargo') { root.visible = cable.visible = hookDot.visible = false; return; }
      if (loadMesh) return;
      const g = new THREE.Group();
      g.add(new THREE.Mesh(CREW.vox([
        [1.55, .10, 1.35, 0, .05, 0, '#d8661f'],
        [.76, .42, .52, -.30, .31, -.22, '#e8b923'], [.78, .06, .54, -.30, .54, -.22, '#c99c14'],
        [.56, .34, .44, .38, .27, -.18, '#2b3136'], [.34, .46, .24, .36, .33, .30, '#2e78b8'],
        [1.45, .16, .18, -.02, .22, .36, '#b7c0c6'], [1.35, .14, .16, -.02, .38, .34, '#e06224'],
        ...[-.74, 0, .74].map(x => [.05, .62, 1.32, x, .36, 0, '#e86a1f']),
        ...[-.64, 0, .64].map(z => [1.52, .62, .05, 0, .36, z, '#e86a1f']),
      ]), CREW.bodyMat));
      makeBridle(0.72, 0.62, 0.62, 1.85).forEach(m => g.add(m));
      topOff = 2.02; halfH = 0.05;
      loadMesh = g; root.add(g);
    }

    function resetUnderHeli() {
      const heli = getHeli(), T = getT();
      if (!heli || !T) return;
      heliGroup.updateMatrixWorld();
      H.copy(HOOK_LOC); heliGroup.localToWorld(H);
      const vScale = getMode() === 'heli' ? 1 : getVex();
      const g = groundY(H.x, H.z);
      const floor = isFinite(g) ? g * vScale + halfH : H.y - LINE_LEN - topOff;
      pos.set(H.x, Math.max(floor, H.y - LINE_LEN - topOff), H.z);
      vel.set(0, 0, 0);
      yaw = heli.yaw;
      hooked = true; placedT = T;
    }

    function setKind(k) {
      const nk = k === 'cargo' ? 'cargo' : 'none';
      ME.sling = nk; saveMe();
      curKind = nk;
      buildLoad(nk);
      if (nk === 'cargo') {
        resetUnderHeli();
        toast('Heli sling: Cargo net (press U to release/hook)', 2400);
      } else {
        toast('Heli sling removed', 1400);
      }
      kick();
    }

    function toggleHook(forceDrop) {
      const heli = getHeli(), T = getT();
      if (curKind === 'none' || !heli || !T) return toast('Select a Heli sling load in Crew first', 1800);
      if (hooked) {
        if (loadAgl > 2.5 && !forceDrop) return toast(`Load is ${loadAgl.toFixed(1)} m up — descend to set it down, or Shift+U to drop`, 2400);
        hooked = false;
        toast('Sling load released — hover over it and press U to re-hook', 2400);
      } else {
        heliGroup.updateMatrixWorld();
        H.copy(HOOK_LOC); heliGroup.localToWorld(H);
        const hd = Math.hypot(H.x - pos.x, H.z - pos.z), vd = H.y - (pos.y + topOff);
        if (hd > 10 || vd < -1 || vd > LINE_LEN + 8) return toast(`Hover closer to the load (${Math.round(hd)} m away) to hook on`, 2000);
        hooked = true; vel.set(0, 0, 0);
        toast('Sling load hooked — climb smoothly', 1800);
      }
      kick();
    }

    function frame(dt) {
      const heli = getHeli(), T = getT();
      if (curKind !== ME.sling) { curKind = ME.sling; buildLoad(curKind); if (curKind !== 'none') resetUnderHeli(); }
      if (curKind === 'none' || !loadMesh || !heli || !heliGroup.visible || !T) {
        root.visible = cable.visible = hookDot.visible = false;
        return;
      }
      if (placedT !== T) resetUnderHeli();
      const h = Math.min(dt, 0.05);
      const vScale = getMode() === 'heli' ? 1 : getVex();
      heliGroup.updateMatrixWorld();
      H.copy(HOOK_LOC); heliGroup.localToWorld(H);
      hookDot.position.copy(H); hookDot.visible = true;

      const g = groundY(pos.x, pos.z);
      const floor = isFinite(g) ? g * vScale + halfH : -1e6;

      if (hooked) {
        vel.y -= 9.81 * h;
        const damp = Math.exp(-h * 0.55);
        vel.x *= damp; vel.z *= damp; vel.y *= Math.exp(-h * 0.8);
        pos.addScaledVector(vel, h);
        // constrain total distance from heli belly hook H to cargo base along the rigid bridle + cable
        const totalLen = LINE_LEN + topOff;
        dir.copy(pos).sub(H);
        const dist = dir.length();
        if (dist > totalLen && dist > 1e-4) {
          dir.divideScalar(dist);
          pos.addScaledVector(dir, -(dist - totalLen));
          const vn = vel.dot(dir);
          if (vn > 0) vel.addScaledVector(dir, -vn * 1.15);
        }
        const g2 = groundY(pos.x, pos.z);
        const fl2 = isFinite(g2) ? g2 * vScale + halfH : -1e6;
        if (pos.y <= fl2) {
          pos.y = fl2;
          if (vel.y < 0) vel.y = 0;
          const fr = Math.exp(-h * 9);
          vel.x *= fr; vel.z *= fr;
          loadAgl = 0;
        } else {
          loadAgl = pos.y - fl2;
          yaw += wrapPI(heli.yaw - yaw) * Math.min(1, h * 1.4);
        }
      } else {
        const dropFloor = isFinite(g) ? floor : pos.y;
        if (pos.y > dropFloor) {
          vel.y -= 9.81 * h;
          pos.addScaledVector(vel, h);
          if (pos.y <= dropFloor) { pos.y = dropFloor; vel.set(0, 0, 0); }
        } else {
          pos.y = dropFloor; vel.set(0, 0, 0);
        }
        loadAgl = Math.max(0, pos.y - dropFloor);
        cable.visible = false;
      }

      // orient the load FIRST so we can attach the cable to the exact rotated world position of the bridle ring/shackle
      root.position.copy(pos);
      if (hooked && loadAgl > 0.2) {
        dir.copy(H).sub(pos);
        if (dir.lengthSq() > 1e-6) dir.normalize(); else dir.copy(UP_V);
        tmpQ.setFromUnitVectors(UP_V, dir);
        root.quaternion.copy(tmpQ).multiply(tmpQ2.setFromAxisAngle(UP_V, -yaw));
      } else {
        root.quaternion.setFromAxisAngle(UP_V, -yaw);
      }
      if (hooked) {
        Ltop.set(0, topOff, 0).applyQuaternion(root.quaternion).add(pos);
        dir.copy(Ltop).sub(H);
        const cLen = dir.length();
        if (cLen > 0.1) {
          mid.copy(H).add(Ltop).multiplyScalar(0.5);
          cable.position.copy(mid);
          cable.scale.set(1, cLen, 1);
          cable.quaternion.setFromUnitVectors(UP_V, dir.divideScalar(cLen));
          cable.visible = true;
        } else cable.visible = false;
      }
      root.visible = true;
    }

    return {
      frame, setKind, toggleHook,
      get active() { return curKind !== 'none'; },
      get kind() { return curKind; },
      get hooked() { return hooked; },
      get loadAgl() { return loadAgl; },
    };
  })();
  return SLING;
}
