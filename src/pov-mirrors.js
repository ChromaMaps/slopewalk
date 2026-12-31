// Real-time working Truck mirrors, backup cam & Heli belly landing cam PIP
import * as THREE from 'three';
import { CREW } from './crew.js';

export function createMirrors(ctx) {
  const { scene, camera, renderer, DCAM, HCAM, kick, toast, truckGroup, heliGroup, getT, getMode, getDriveKind, getTruck, getTruckModel, getHeli, getHeliModel, getSlingActive } = ctx;

  // ---- MIRRORS: Real-time working Truck mirrors, backup cam & Heli belly landing cam PIP ----
  const MIRRORS = (() => {
    const vCam = new THREE.PerspectiveCamera(48, 1, 0.15, 2500);
    const vPos = new THREE.Vector3(), vQuat = new THREE.Quaternion(), vEul = new THREE.Euler(0, 0, 0, 'YXZ');
    let rtRear = null, rtMirL = null, rtMirR = null, rtBack = null, rtBelly = null;
    let boundTruck = null, boundHeli = null, tick = 0, warmT = false, warmH = false;
    let backMode = 'auto', revHold = 0;
    let bellyMode = 'auto';

    function makeRT(w, h, flipX) {
      const rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true, stencilBuffer: false });
      rt.texture.minFilter = THREE.LinearFilter; rt.texture.magFilter = THREE.LinearFilter;
      if (flipX) { rt.texture.wrapS = THREE.RepeatWrapping; rt.texture.repeat.x = -1; rt.texture.offset.x = 1; }
      return rt;
    }
    function ensureTruckRTs(m) {
      if (!rtRear) {
        rtRear = makeRT(256, 96, true);
        rtMirL = makeRT(160, 224, true);
        rtMirR = makeRT(160, 224, true);
        rtBack = makeRT(448, 252, true);
      }
      if (boundTruck !== m) {
        boundTruck = m; warmT = false;
        m.rear.material.map = rtRear.texture; m.rear.material.color.setHex(0xffffff); m.rear.material.needsUpdate = true;
        m.left.material.map = rtMirL.texture; m.left.material.color.setHex(0xffffff); m.left.material.needsUpdate = true;
        m.right.material.map = rtMirR.texture; m.right.material.color.setHex(0xffffff); m.right.material.needsUpdate = true;
        m.back.material.map = rtBack.texture; m.back.material.color.setHex(0xffffff); m.back.material.needsUpdate = true;
      }
    }
    function ensureHeliRT(pip) {
      if (!rtBelly) rtBelly = makeRT(256, 256, false);
      if (boundHeli !== pip) {
        boundHeli = pip; warmH = false;
        pip.mesh.material.map = rtBelly.texture; pip.mesh.material.color.setHex(0xffffff); pip.mesh.material.needsUpdate = true;
      }
    }
    function snapCam(group, lx, ly, lz, rx, ry, rz, fov, aspect, rt) {
      vCam.fov = fov; vCam.aspect = aspect; vCam.updateProjectionMatrix();
      vPos.set(lx, ly, lz); group.localToWorld(vPos); vCam.position.copy(vPos);
      vEul.set(rx, ry, rz, 'YXZ'); vQuat.setFromEuler(vEul);
      vCam.quaternion.copy(group.quaternion).multiply(vQuat);
      vCam.updateMatrixWorld();
      renderer.setRenderTarget(rt);
      renderer.render(scene, vCam);
    }
    function render() {
      const T = getT();
      if (!T) return;
      tick++;
      const mode = getMode(), driveKind = getDriveKind();
      const truck = getTruck(), truckModel = getTruckModel();
      const heli = getHeli(), heliModel = getHeliModel();
      const inTruckCab = mode === 'drive' && DCAM.view === 'cab' && driveKind === 'truck' && truck && truckModel && truckModel.parts && truckModel.parts.mirrors;
      const inHeliCockpit = mode === 'heli' && HCAM.view === 'cockpit' && heli && heliModel && heliModel.parts && heliModel.parts.bellyPip;
      if (!inTruckCab) {
        if (truckModel && truckModel.parts && truckModel.parts.mirrors) {
          truckModel.parts.mirrors.back.visible = false;
          truckModel.parts.mirrors.backHud.visible = false;
        }
        warmT = false;
      }
      if (!inHeliCockpit) {
        if (heliModel && heliModel.parts && heliModel.parts.bellyPip) {
          heliModel.parts.bellyPip.mesh.visible = false;
          heliModel.parts.bellyPip.hud.visible = false;
        }
        warmH = false;
      }
      if (!inTruckCab && !inHeliCockpit) return;

      const prevRT = renderer.getRenderTarget();
      const prevAuto = scene.matrixWorldAutoUpdate;
      scene.updateMatrixWorld();
      scene.matrixWorldAutoUpdate = false;
      try {
        if (inTruckCab) {
          const m = truckModel.parts.mirrors;
          ensureTruckRTs(m);
          const now = performance.now();
          if (truck.v < -0.25) revHold = now + 700;
          else if (truck.v > 0.15) revHold = 0;
          const reversing = truck.v < -0.25 || now < revHold;
          const wantBack = backMode === 'on' || (backMode === 'auto' && reversing);
          m.rear.visible = m.left.visible = m.right.visible = m.back.visible = m.backHud.visible = false;
          const doA = !warmT || (tick & 1) === 0;
          const doB = !warmT || (tick & 1) === 1;
          if (doA) {
            snapCam(truckGroup, 0, 2.02 - CREW.TRK_D.cgH, 0.62, -0.10, Math.PI, 0, 48, 256 / 96, rtRear);
            if (wantBack) snapCam(truckGroup, 0, 1.52 - CREW.TRK_D.cgH, 2.94, -0.38, Math.PI, 0, 74, 448 / 252, rtBack);
          }
          if (doB) {
            snapCam(truckGroup, -1.18, 1.74 - CREW.TRK_D.cgH, -0.94, -0.08, Math.PI - 0.08, 0, 44, 160 / 224, rtMirL);
            snapCam(truckGroup, 1.18, 1.74 - CREW.TRK_D.cgH, -0.94, -0.08, Math.PI + 0.08, 0, 44, 160 / 224, rtMirR);
          }
          m.rear.visible = m.left.visible = m.right.visible = true;
          m.back.visible = wantBack; m.backHud.visible = wantBack;
          warmT = true;
        } else if (inHeliCockpit) {
          const pip = heliModel.parts.bellyPip;
          ensureHeliRT(pip);
          const slingAgl = getSlingActive() ? 45 : 35;
          const wantBelly = bellyMode === 'on' || (bellyMode === 'auto' && (heli.landed || heli.agl < slingAgl || heli.vel.y < -1.5));
          if (wantBelly && (!warmH || (tick & 1) === 0)) {
            pip.mesh.visible = pip.hud.visible = false;
            snapCam(heliGroup, 0, 0.84 - CREW.HELI_D.skidH, -0.35, -1.38, 0, 0, 78, 1, rtBelly);
            warmH = true;
          }
          pip.mesh.visible = wantBelly; pip.hud.visible = wantBelly;
        }
      } catch (err) {
        console.warn('MIRRORS render error', err);
      } finally {
        scene.matrixWorldAutoUpdate = prevAuto;
        renderer.setRenderTarget(prevRT);
      }
    }
    function toggle() {
      const mode = getMode(), driveKind = getDriveKind(), heli = getHeli();
      if (mode === 'drive' && driveKind === 'truck') {
        backMode = backMode === 'on' ? 'auto' : 'on';
        warmT = false; kick();
        toast(backMode === 'on' ? 'Rear / Trailer camera: On (B)' : 'Rear camera: Auto in Reverse (B)', 1600);
      } else if (mode === 'heli') {
        const slingAgl = getSlingActive() ? 45 : 35;
        const showing = bellyMode === 'on' || (bellyMode === 'auto' && heli && (heli.landed || heli.agl < slingAgl || heli.vel.y < -1.5));
        bellyMode = showing ? 'off' : 'on';
        warmH = false; kick();
        toast(bellyMode === 'on' ? 'MFD: Belly landing camera (B)' : 'MFD: Moving map (B)', 1600);
      }
    }
    function reset() {
      for (const rt of [rtRear, rtMirL, rtMirR, rtBack, rtBelly]) if (rt) try { rt.dispose(); } catch (e) {}
      rtRear = rtMirL = rtMirR = rtBack = rtBelly = null; boundTruck = boundHeli = null; warmT = warmH = false;
    }
    addEventListener('pagehide', reset);
    return { render, toggle, reset, get backMode() { return backMode; }, get bellyMode() { return bellyMode; } };
  })();
  return MIRRORS;
}
