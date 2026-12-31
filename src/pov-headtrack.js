// On-device Webcam 3-DOF/6-DOF head tracking (MediaPipe Face Landmarker)
import * as THREE from 'three';

export function createHeadtrack(ctx) {
  const { $, camera, DCAM, kick, toast, getMode } = ctx;

  // ---- HEADTRACK: On-device Webcam 3-DOF/6-DOF head tracking (MediaPipe Face Landmarker) ----
  const HEADTRACK = (() => {
    const DEF = { enabled: false, gain: 1.8, roll: 30, lean: 50, dead: 1.5, smooth: 40, invY: false, invP: false, invR: false };
    let cfg = { ...DEF };
    try {
      const raw = JSON.parse(localStorage.getItem('sw.ht') || '{}');
      if (raw && raw.source !== undefined && raw.enabled === undefined) raw.enabled = raw.source === 'webcam';
      cfg = Object.assign({}, DEF, raw);
      cfg.enabled = !!cfg.enabled;
    } catch (e) {}
    const save = () => { try { localStorage.setItem('sw.ht', JSON.stringify(cfg)); } catch (e) {} };

    let connected = false, lastPkt = 0, hz = 0, errMsg = '', pktTimes = [];
    let hasRaw = false, rawY = 0, rawP = 0, rawR = 0, rawTx = 0, rawTy = 0, rawTz = 0;
    let zeroed = false, zeroY = 0, zeroP = 0, zeroR = 0, zeroTx = 0, zeroTy = 0, zeroTz = 0;
    let tgtY = 0, tgtP = 0, tgtR = 0, curY = 0, curP = 0, curR = 0;
    let tgtTx = 0, tgtTy = 0, tgtTz = 0, curTx = 0, curTy = 0, curTz = 0;
    let lastUI = 0;

    let camStream = null, camVid = null, camLandmarker = null, camLoading = false, camLastT = -1, camLastMs = 0;
    const camMat = new THREE.Matrix4(), camPos = new THREE.Vector3(), camQuat = new THREE.Quaternion(), camScale = new THREE.Vector3(), camEul = new THREE.Euler(0, 0, 0, 'YXZ');

    const savedQ = new THREE.Quaternion(), tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(0, 0, 0, 'YXZ');
    const wrapDeg = a => { a = ((a + 180) % 360 + 360) % 360 - 180; return a; };
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const applyDead = (v, dz) => Math.abs(v) <= dz ? 0 : Math.sign(v) * (Math.abs(v) - dz);

    const sel = $('htMode'), box = $('htBox'), stat = $('htStat'), read = $('htRead'), actB = $('htAct');
    const gIn = $('htGain'), gV = $('htGainV'), rIn = $('htRoll'), rV = $('htRollV'), lIn = $('htLean'), lV = $('htLeanV'), dIn = $('htDead'), dV = $('htDeadV'), sIn = $('htSmooth'), sV = $('htSmoothV');
    const iy = $('htInvY'), ip = $('htInvP'), ir = $('htInvR');

    function syncUI() {
      if (sel) sel.value = cfg.enabled ? '1' : '0';
      if (box) box.classList.toggle('hidden', !cfg.enabled);
      if (gIn) { gIn.value = String(cfg.gain); gV.textContent = cfg.gain.toFixed(1) + '×'; }
      if (rIn) { rIn.value = String(cfg.roll); rV.textContent = cfg.roll + '%'; }
      if (lIn) { lIn.value = String(cfg.lean); lV.textContent = cfg.lean + '%'; }
      if (dIn) { dIn.value = String(cfg.dead); dV.textContent = cfg.dead.toFixed(1) + '°'; }
      if (sIn) { sIn.value = String(cfg.smooth); sV.textContent = cfg.smooth + '%'; }
      if (iy) iy.checked = !!cfg.invY;
      if (ip) ip.checked = !!cfg.invP;
      if (ir) ir.checked = !!cfg.invR;
      updateStatus();
    }

    function updateStatus() {
      if (!stat || !read) return;
      const live = isStreaming();
      if (actB) actB.classList.toggle('hidden', !(cfg.enabled && !camStream && !camLoading));
      if (!cfg.enabled) { stat.textContent = 'Off'; stat.style.color = ''; read.textContent = ''; return; }
      if (live) {
        stat.textContent = `Webcam · ${hz ? Math.round(hz) + ' Hz' : 'live'}`;
        stat.style.color = 'var(--acc)';
        read.textContent = `Yaw ${(curY * 180 / Math.PI).toFixed(1)}° · Pitch ${(curP * 180 / Math.PI).toFixed(1)}° · Roll ${(curR * 180 / Math.PI).toFixed(1)}°`;
        return;
      }
      if (errMsg) {
        stat.textContent = 'Unavailable';
        stat.style.color = 'var(--bad,#ff9f6b)';
        read.textContent = errMsg;
        return;
      }
      stat.textContent = camLoading ? 'Loading on-device face model…' : (camStream ? 'Looking for face…' : 'Webcam paused');
      stat.style.color = 'var(--warn,#ffd27a)';
      read.textContent = camStream ? 'Center your face in view · video stays on your PC' : 'Click Start webcam (100% on-device, never uploaded)';
    }

    function isStreaming() { return cfg.enabled && connected && (performance.now() - lastPkt < 2000); }

    function pushSample(yawDeg, pitchDeg, rollDeg, txCm = 0, tyCm = 0, tzCm = 0) {
      rawY = yawDeg; rawP = pitchDeg; rawR = rollDeg;
      rawTx = txCm; rawTy = tyCm; rawTz = tzCm;
      hasRaw = true;
      if (!zeroed) { zeroY = rawY; zeroP = rawP; zeroR = rawR; zeroTx = rawTx; zeroTy = rawTy; zeroTz = rawTz; zeroed = true; }
      const now = performance.now();
      lastPkt = now;
      pktTimes.push(now);
      while (pktTimes.length > 2 && now - pktTimes[0] > 1000) pktTimes.shift();
      if (pktTimes.length >= 2) hz = (pktTimes.length - 1) * 1000 / Math.max(1, now - pktTimes[0]);
      recomputeTarget();
      kick();
    }

    function stopWebcam() {
      if (camStream) {
        try { camStream.getTracks().forEach(t => t.stop()); } catch (e) {}
        camStream = null;
      }
      if (camVid) { try { camVid.pause(); camVid.srcObject = null; } catch (e) {} camVid = null; }
      camLoading = false; camLastT = -1;
      connected = false; lastPkt = 0; errMsg = ''; pktTimes = [];
      curY = curP = curR = tgtY = tgtP = tgtR = 0;
      curTx = curTy = curTz = tgtTx = tgtTy = tgtTz = 0;
      updateStatus();
    }

    async function connectWebcam() {
      if (camStream || camLoading) return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        errMsg = 'Camera API unavailable (needs HTTPS or localhost)';
        updateStatus(); return;
      }
      camLoading = true; errMsg = ''; updateStatus();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 320 }, height: { ideal: 240 }, facingMode: 'user', frameRate: { ideal: 30 } }, audio: false });
        if (!cfg.enabled) { stream.getTracks().forEach(t => t.stop()); camLoading = false; return; }
        const vid = document.createElement('video');
        vid.srcObject = stream; vid.muted = true; vid.playsInline = true;
        camStream = stream; camVid = vid;
        await vid.play();
        if (!camLandmarker) {
          const mp = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
          const vision = await mp.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
          const model = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
          try {
            camLandmarker = await mp.FaceLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: model, delegate: 'GPU' }, runningMode: 'VIDEO', numFaces: 1, outputFacialTransformationMatrixes: true });
          } catch (gpuErr) {
            camLandmarker = await mp.FaceLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: model, delegate: 'CPU' }, runningMode: 'VIDEO', numFaces: 1, outputFacialTransformationMatrixes: true });
          }
        }
        if (!cfg.enabled) { stopWebcam(); return; }
        connected = true; zeroed = false; camLastT = -1;
        toast('Webcam head tracking active (on-device) — press H to center', 2200);
      } catch (err) {
        console.warn('Webcam head tracking error', err);
        stopWebcam();
        errMsg = err.name === 'NotAllowedError' ? 'Camera permission denied' : 'Webcam init failed: ' + String(err.message || err);
      } finally {
        camLoading = false; updateStatus();
      }
    }

    function stepWebcam() {
      if (!cfg.enabled || !camVid || !camLandmarker || camVid.readyState < 2) return;
      if (camVid.currentTime === camLastT) return;
      camLastT = camVid.currentTime;
      try {
        const ts = Math.max(camLastMs + 1, Math.round(performance.now()));
        camLastMs = ts;
        const res = camLandmarker.detectForVideo(camVid, ts);
        const mat = res && res.facialTransformationMatrixes && res.facialTransformationMatrixes[0];
        if (!mat || !mat.data || mat.data.length < 16) return;
        camMat.fromArray(mat.data);
        camMat.decompose(camPos, camQuat, camScale);
        camEul.setFromQuaternion(camQuat, 'YXZ');
        const R2D = 180 / Math.PI;
        pushSample(-camEul.y * R2D, -camEul.x * R2D, camEul.z * R2D, camPos.x, camPos.y, camPos.z);
      } catch (e) {}
    }

    function recomputeTarget() {
      if (!hasRaw) return;
      const dy = applyDead(wrapDeg(rawY - zeroY), cfg.dead);
      const dp = applyDead(wrapDeg(rawP - zeroP), cfg.dead);
      const dr = applyDead(wrapDeg(rawR - zeroR), cfg.dead * 0.5);
      const D2R_L = Math.PI / 180;
      const yDeg = clamp(-dy * cfg.gain * (cfg.invY ? -1 : 1), -155, 155);
      const pDeg = clamp(dp * cfg.gain * (cfg.invP ? -1 : 1), -80, 80);
      const rDeg = clamp(-dr * (cfg.roll / 100) * (cfg.invR ? -1 : 1), -45, 45);
      tgtY = yDeg * D2R_L; tgtP = pDeg * D2R_L; tgtR = rDeg * D2R_L;
      const ls = (cfg.lean / 100) * 0.014;
      const lx = applyDead(-(rawTx - zeroTx), 1.0) * ls;
      const ly = applyDead((rawTy - zeroTy), 1.0) * ls * 0.7;
      const lz = applyDead(-(rawTz - zeroTz), 1.5) * ls * 0.85;
      tgtTx = clamp(lx, -0.16, 0.16);
      tgtTy = clamp(ly, -0.07, 0.08);
      tgtTz = clamp(lz, -0.12, 0.10);
    }

    function recenter(announce) {
      if (hasRaw) { zeroY = rawY; zeroP = rawP; zeroR = rawR; zeroTx = rawTx; zeroTy = rawTy; zeroTz = rawTz; zeroed = true; }
      tgtY = tgtP = tgtR = 0; curY = curP = curR = 0;
      tgtTx = tgtTy = tgtTz = 0; curTx = curTy = curTz = 0;
      const mode = getMode();
      if (mode === 'drive' || mode === 'heli') DCAM.yawOff = 0;
      kick();
      if (announce) toast('Head view recentered (H)', 1200);
    }

    function frame(dt) {
      if (!cfg.enabled) return;
      stepWebcam();
      const live = isStreaming();
      const rate = live ? (4 + (1 - cfg.smooth / 100) * 32) : 6;
      const k = 1 - Math.exp(-Math.min(dt, 0.05) * rate);
      const wy = live ? tgtY : 0, wp = live ? tgtP : 0, wr = live ? tgtR : 0;
      const wx = live ? tgtTx : 0, wty = live ? tgtTy : 0, wz = live ? tgtTz : 0;
      curY += (wy - curY) * k; curP += (wp - curP) * k; curR += (wr - curR) * k;
      curTx += (wx - curTx) * k; curTy += (wty - curTy) * k; curTz += (wz - curTz) * k;
      const now = performance.now();
      if (now - lastUI > 120) { lastUI = now; updateStatus(); }
    }

    function applyQuat(q, scale = 1) {
      tmpE.set(curP * scale, curY * scale, curR * scale, 'YXZ');
      tmpQ.setFromEuler(tmpE);
      q.multiply(tmpQ);
    }

    function beforeRender() {
      const mode = getMode();
      if (!isStreaming() || !(mode === 'walk' || mode === 'fly')) return false;
      savedQ.copy(camera.quaternion);
      applyQuat(camera.quaternion, 1);
      return true;
    }
    function afterRender() { camera.quaternion.copy(savedQ); }

    function setEnabled(on, userAction) {
      stopWebcam();
      cfg.enabled = !!on; save(); zeroed = false; syncUI();
      if (cfg.enabled) { if (userAction) connectWebcam(); else updateStatus(); }
      else if (userAction) toast('Head tracking off', 1200);
    }

    if (sel) sel.onchange = e => setEnabled(e.target.value === '1', true);
    if (actB) actB.onclick = e => { e.currentTarget.blur(); connectWebcam(); };
    if ($('htRecenter')) $('htRecenter').onclick = e => { e.currentTarget.blur(); recenter(true); };
    if (gIn) gIn.oninput = e => { cfg.gain = +e.target.value; gV.textContent = cfg.gain.toFixed(1) + '×'; save(); recomputeTarget(); };
    if (rIn) rIn.oninput = e => { cfg.roll = +e.target.value; rV.textContent = cfg.roll + '%'; save(); recomputeTarget(); };
    if (lIn) lIn.oninput = e => { cfg.lean = +e.target.value; lV.textContent = cfg.lean + '%'; save(); recomputeTarget(); };
    if (dIn) dIn.oninput = e => { cfg.dead = +e.target.value; dV.textContent = cfg.dead.toFixed(1) + '°'; save(); recomputeTarget(); };
    if (sIn) sIn.oninput = e => { cfg.smooth = +e.target.value; sV.textContent = cfg.smooth + '%'; save(); };
    if (iy) iy.onchange = e => { cfg.invY = e.target.checked; save(); recomputeTarget(); };
    if (ip) ip.onchange = e => { cfg.invP = e.target.checked; save(); recomputeTarget(); };
    if (ir) ir.onchange = e => { cfg.invR = e.target.checked; save(); recomputeTarget(); };
    addEventListener('pagehide', () => {
      if (camStream) stopWebcam();
      if (camLandmarker) { try { camLandmarker.close(); } catch (e) {} camLandmarker = null; }
    });

    syncUI();

    return {
      get enabled() { return cfg.enabled; },
      get connected() { return connected; },
      get streaming() { return isStreaming(); },
      get yaw() { return curY; },
      get pitch() { return curP; },
      get roll() { return curR; },
      get tx() { return curTx; },
      get ty() { return curTy; },
      get tz() { return curTz; },
      recenter, frame, applyQuat, beforeRender, afterRender, setEnabled,
    };
  })();
  return HEADTRACK;
}
