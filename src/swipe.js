// ======================================================================
//  SWIPE: Split-Screen Comparison Slider (2D & 3D)
//  - Works with 1 LiDAR set (Satellite vs LiDAR / Slope / Elev)
//    OR 2+ LiDAR sets (Older LiDAR vs Newer LiDAR in both 2D & 3D!)
//  - Direct 1:1 cursor tracking coalesced to rAF (GPU transform + inset).
//  - 3D: True dual-surface WebGL scissor render from one camera.
// ======================================================================
export function createSwipe(ctx) {
  const {
    THREE, $, scene, renderer, kick, toast, esc,
    getT, getMesh, getINDEX, EPOCHS, CHG, CHG2D, LMAP, STREAM,
    makeTexture, getSatTex, applyColour, getVex, SUN,
  } = ctx;

  let on = false;
  let sideA = 'sat', sideB = 'hill';
  let x = 0.5;                                // normalized [0.02 .. 0.98]
  let dragging = false, dragOffX = 0;
  let raf = 0, viewW = innerWidth;
  let meshB = null, meshBFor = null, meshBGeoKey = '', meshBTexKey = '';
  const texCache = new Map();                 // kind -> { key, tex }

  // ---- Overlay DOM ----
  const root = document.createElement('div');
  root.id = 'swipeUI';
  root.className = 'hidden';
  root.innerHTML =
    `<div class="swLine" aria-hidden="true"></div>` +
    `<button type="button" class="swKnob" aria-label="Drag comparison slider" title="Drag to compare (Left/Right arrows)">` +
      `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/></svg>` +
    `</button>` +
    `<div class="swPill a"><span>A</span><select id="swSideA" aria-label="Left side layer"></select></div>` +
    `<div class="swPill b"><span>B</span><select id="swSideB" aria-label="Right side layer"></select><button type="button" class="swX" title="Close comparison slider (Esc)" aria-label="Close">✕</button></div>`;
  document.body.appendChild(root);

  const line = root.querySelector('.swLine');
  const knob = root.querySelector('.swKnob');
  const selA = root.querySelector('#swSideA');
  const selB = root.querySelector('#swSideB');
  root.querySelector('.swX').onclick = e => { e.currentTarget.blur(); setOn(false); };

  const hasTwo = () => EPOCHS.list.length >= 2 || !!(CHG && CHG.files && CHG.files.length > 0);
  const in2D = () => document.body.classList.contains('bigmap');

  // Keep slider line & knob ABOVE map/3D canvas and UNDER all HUD toolbars (#top, #mapHead, #layers, #help, #read)
  function syncMount() {
    const host = in2D() ? (document.getElementById('mapOv') || document.body) : document.body;
    if (root.parentElement !== host) host.appendChild(root);
  }

  function epochLabels() {
    if (EPOCHS.list.length >= 2) {
      const p = EPOCHS.byId(EPOCHS.primaryId) || EPOCHS.list[0];
      const c = EPOCHS.byId(EPOCHS.compareId) || EPOCHS.list.find(e => e.id !== p.id);
      const newer = CHG.sign > 0 ? p : c, older = CHG.sign > 0 ? c : p;
      return { older: older?.label || 'Older LiDAR', newer: newer?.label || 'Newer LiDAR' };
    }
    const cur = getINDEX()?.label || 'Loaded LiDAR', cmp = CHG.name || 'Comparison';
    return CHG.sign > 0 ? { older: cmp, newer: cur } : { older: cur, newer: cmp };
  }

  function optionsFor() {
    if (!hasTwo()) return [];
    const { older, newer } = epochLabels();
    return [['older', older], ['newer', newer]];
  }

  function syncPills() {
    const opts = optionsFor();
    const valid = new Set(opts.map(o => o[0]));
    if (!valid.has(sideA)) sideA = 'older';
    if (!valid.has(sideB)) sideB = 'newer';
    const html = cur => opts.map(([k, lbl]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${esc(lbl)}</option>`).join('');
    selA.innerHTML = html(sideA);
    selB.innerHTML = html(sideB);
    updateButtons();
  }

  function updateButtons() {
    const b2 = document.getElementById('lidSwipe');
    if (b2) { b2.classList.toggle('on', on); b2.setAttribute('aria-pressed', String(on)); }
    const b3 = document.getElementById('tSwipe');
    if (b3) { b3.classList.toggle('open', on); b3.classList.toggle('on', on); b3.setAttribute('aria-pressed', String(on)); }
  }

  selA.onchange = () => {
    const prev = sideA;
    sideA = selA.value;
    if (sideA === sideB) sideB = prev;
    syncPills();
    applyMode();
  };
  selB.onchange = () => {
    const prev = sideB;
    sideB = selB.value;
    if (sideB === sideA) sideA = prev;
    syncPills();
    applyMode();
  };

  // ---- Direct 1:1 GPU-Composited Divider ----
  function paintDivider() {
    raf = 0;
    const px = Math.round(x * viewW);
    line.style.transform = `translate3d(${px}px,0,0)`;
    knob.style.transform = `translate3d(${px}px,-50%,0)`;
    if (in2D()) {
      LMAP?.setSwipe?.(on ? x : null, sideA, sideB);
    } else {
      kick();
    }
  }

  function schedulePaint() {
    if (!on || raf) return;
    raf = requestAnimationFrame(paintDivider);
  }

  // Pointer drag on handle knob (direct 1:1 tracking, rAF-coalesced)
  knob.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    knob.setPointerCapture(e.pointerId);
    viewW = Math.max(1, innerWidth);
    dragging = true;
    dragOffX = e.clientX - x * viewW;
    knob.classList.add('drag');
  });
  knob.addEventListener('pointermove', e => {
    if (!dragging) return;
    e.preventDefault(); e.stopPropagation();
    x = Math.max(0.02, Math.min(0.98, (e.clientX - dragOffX) / viewW));
    schedulePaint();
  });
  const endDrag = e => {
    if (!dragging) return;
    dragging = false;
    knob.classList.remove('drag');
    try { knob.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  knob.addEventListener('pointerup', endDrag);
  knob.addEventListener('pointercancel', endDrag);
  knob.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const step = e.shiftKey ? 0.1 : 0.03;
      x = Math.max(0.02, Math.min(0.98, x + (e.key === 'ArrowLeft' ? -step : step)));
      schedulePaint();
    } else if (e.key === 'Escape') {
      setOn(false);
    }
  });

  // ---- 3D Comparison Mesh & Texture Helpers ----
  const SW_SLOPE_TAN2 = [10, 20, 30, 45].map(a => Math.tan(a * Math.PI / 180) ** 2);
  const SW_SLOPE_RGB = [[86, 160, 90], [214, 206, 90], [232, 150, 60], [208, 64, 52], [128, 50, 140]];
  const SW_ELEV_RAMP = [[0, [38, 94, 64]], [0.25, [94, 140, 72]], [0.5, [196, 184, 112]], [0.75, [160, 110, 70]], [1, [240, 236, 230]]];
  const SW_ELEV_LUT = Array.from({ length: 256 }, (_, i) => {
    const t = i / 255;
    for (let j = 1; j < SW_ELEV_RAMP.length; j++) if (t <= SW_ELEV_RAMP[j][0]) {
      const [a, ca] = SW_ELEV_RAMP[j - 1], [b, cb] = SW_ELEV_RAMP[j], k = (t - a) / (b - a);
      return [ca[0] + (cb[0] - ca[0]) * k, ca[1] + (cb[1] - ca[1]) * k, ca[2] + (cb[2] - ca[2]) * k];
    }
    return SW_ELEV_RAMP[SW_ELEV_RAMP.length - 1][1];
  });
  function activeColMode() {
    const v = $('colour')?.value || 'hill';
    return (v === 'slope' || v === 'elev' || v === 'img') ? v : 'hill';
  }

  function disposeMeshB() {
    if (!meshB) return;
    scene.remove(meshB);
    meshB.geometry?.dispose?.();
    if (meshB.material?.map && meshB.material.map !== getSatTex?.()) meshB.material.map.dispose?.();
    meshB.material?.dispose?.();
    meshB = null; meshBFor = null; meshBGeoKey = ''; meshBTexKey = '';
  }

  function clearTexCache() {
    const sat = getSatTex?.();
    for (const entry of texCache.values()) if (entry.tex && entry.tex !== sat) entry.tex.dispose?.();
    texCache.clear();
  }

  function buildMeshBTex(T, B, colMode = 'hill') {
    if (colMode === 'img') {
      const sat = getSatTex?.();
      if (sat) return sat;
    }
    const { nx, ny, cell } = T;
    const tStep = Math.max(1, Math.ceil(Math.max(nx, ny) / 1024));
    const tw = Math.floor((nx - 1) / tStep) + 1, th = Math.floor((ny - 1) / tStep) + 1;
    const px = new Uint8Array(tw * th * 4);
    const alt = SUN.alt * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
    const inv2c = 1 / (2 * cell * tStep);
    const off = CHG.align && T.CH ? T.CH.med : 0;
    const zMin = Number.isFinite(T.min) ? T.min : 0, zSpan = Math.max(1, (Number.isFinite(T.max) ? T.max : zMin + 1) - zMin);
    const ar = SUN.az * Math.PI / 180, lx = Math.sin(ar) * ca, ly = Math.cos(ar) * ca;
    const a0 = 225 * Math.PI / 180, a1 = 270 * Math.PI / 180, a2 = 315 * Math.PI / 180, a3 = 360 * Math.PI / 180;
    const l0x = Math.sin(a0) * ca, l0y = Math.cos(a0) * ca;
    const l1x = Math.sin(a1) * ca, l1y = Math.cos(a1) * ca;
    const l2x = Math.sin(a2) * ca, l2y = Math.cos(a2) * ca;
    const l3x = Math.sin(a3) * ca, l3y = Math.cos(a3) * ca;
    for (let r = 0; r < th; r++) {
      const sr = Math.min(ny - 1, r * tStep);
      const rU = sr >= tStep ? sr - tStep : 0, rD = sr + tStep < ny ? sr + tStep : ny - 1;
      const ro = sr * nx, ruo = rU * nx, rdo = rD * nx, po = r * tw;
      for (let c = 0; c < tw; c++) {
        const sc = Math.min(nx - 1, c * tStep), z = B[ro + sc];
        if (!(z === z)) continue;
        const zL = B[ro + (sc >= tStep ? sc - tStep : 0)], zR = B[ro + (sc + tStep < nx ? sc + tStep : nx - 1)];
        const zU = B[ruo + sc], zD = B[rdo + sc];
        const gxV = (zR === zR && zL === zL) ? (zR - zL) * inv2c : 0;
        const gyV = (zU === zU && zD === zD) ? (zU - zD) * inv2c : 0;
        const g2 = gxV * gxV + gyV * gyV;
        const inv = 1 / Math.sqrt(g2 + 1);
        let hs;
        if (SUN.multi) {
          const nxv = -gxV * inv, nyv = -gyV * inv, iz = inv * sa;
          hs = 0;
          const d0 = nxv * l0x + nyv * l0y + iz; if (d0 > 0) hs += d0;
          const d1 = nxv * l1x + nyv * l1y + iz; if (d1 > 0) hs += d1;
          const d2 = nxv * l2x + nyv * l2y + iz; if (d2 > 0) hs += d2;
          const d3 = nxv * l3x + nyv * l3y + iz; if (d3 > 0) hs += d3;
          hs = (hs * 0.25 - 0.35) * 1.6 + 0.35;
        } else {
          hs = (-gxV * lx - gyV * ly + sa) * inv;
        }
        hs = hs <= 0 ? 0 : hs >= 1 ? 1 : hs;
        const o = (po + c) * 4;
        if (colMode === 'slope') {
          const rgb = SW_SLOPE_RGB[g2 < SW_SLOPE_TAN2[0] ? 0 : g2 < SW_SLOPE_TAN2[1] ? 1 : g2 < SW_SLOPE_TAN2[2] ? 2 : g2 < SW_SLOPE_TAN2[3] ? 3 : 4];
          const f = 0.7 + 0.45 * hs;
          px[o] = Math.min(255, rgb[0] * f); px[o + 1] = Math.min(255, rgb[1] * f); px[o + 2] = Math.min(255, rgb[2] * f); px[o + 3] = 255;
        } else if (colMode === 'elev') {
          const t = Math.max(0, Math.min(1, (z + off - zMin) / zSpan));
          const rgb = SW_ELEV_LUT[Math.round(t * 255)];
          const f = 0.55 + 0.65 * hs;
          px[o] = Math.min(255, rgb[0] * f); px[o + 1] = Math.min(255, rgb[1] * f); px[o + 2] = Math.min(255, rgb[2] * f); px[o + 3] = 255;
        } else {
          const shade = 75 + 180 * hs;
          px[o] = shade; px[o + 1] = shade * 0.99; px[o + 2] = shade * 0.96; px[o + 3] = 255;
        }
      }
    }
    const tex = new THREE.DataTexture(px, tw, th, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.flipY = false;
    tex.needsUpdate = true;
    return tex;
  }

  function buildMeshB(T) {
    const B = T?.CH?.B;
    if (!T || !B) return null;
    const vex = getVex();
    const off = CHG.align && T.CH ? T.CH.med : 0;
    const colMode = activeColMode();
    const geoKey = `${T._gid || T.x0}|${T.CH.id}|${vex}|${CHG.align}`;
    const texKey = `${T._gid || T.x0}|${T.CH.id}|${colMode}|${SUN.az}|${SUN.alt}|${SUN.multi}`;
    if (meshB && meshBFor === T && meshBGeoKey === geoKey) {
      if (meshBTexKey !== texKey) {
        if (meshB.material.map && meshB.material.map !== getSatTex?.()) meshB.material.map.dispose?.();
        meshB.material.map = buildMeshBTex(T, B, colMode);
        meshB.material.needsUpdate = true;
        meshBTexKey = texKey;
      }
      return meshB;
    }
    disposeMeshB();

    const { nx, ny, cell, x0, y1, cx, cy, z0 } = T;
    const step = T.meshGrid?.step || Math.max(1, Math.ceil(Math.max(nx, ny) / 512));
    const gx = Math.floor((nx - 1) / step) + 1, gy = Math.floor((ny - 1) / step) + 1;
    const pos = new Float32Array(gx * gy * 3), uv = new Float32Array(gx * gy * 2);
    const valid = new Uint8Array(gx * gy);
    const invNx = 1 / (nx - 1), invNy = 1 / (ny - 1);
    for (let r = 0; r < gy; r++) {
      const sr = Math.min(ny - 1, r * step);
      const wz = cy - (y1 - sr * cell);
      const vv = sr * invNy, ro = sr * nx, rg = r * gx;
      for (let c = 0; c < gx; c++) {
        const sc = Math.min(nx - 1, c * step);
        const vi = rg + c, z = B[ro + sc];
        pos[vi * 3] = (x0 + sc * cell) - cx;
        pos[vi * 3 + 2] = wz;
        uv[vi * 2] = sc * invNx;
        uv[vi * 2 + 1] = vv;
        if (z === z) { pos[vi * 3 + 1] = (z + off - z0) * vex; valid[vi] = 1; }
      }
    }
    const idx = new Uint32Array((gx - 1) * (gy - 1) * 6);
    let ic = 0;
    for (let r = 0; r < gy - 1; r++) {
      const rg = r * gx;
      for (let c = 0; c < gx - 1; c++) {
        const a = rg + c, b = a + 1, d = a + gx, e = d + 1;
        if (valid[a] && valid[b] && valid[d]) { idx[ic++] = a; idx[ic++] = d; idx[ic++] = b; }
        if (valid[b] && valid[d] && valid[e]) { idx[ic++] = b; idx[ic++] = d; idx[ic++] = e; }
      }
    }
    if (!ic) return null;
    const dropCPU = function () { this.array = null; };
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).onUpload(dropCPU));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2).onUpload(dropCPU));
    geo.setIndex(new THREE.BufferAttribute(ic === idx.length ? idx : idx.subarray(0, ic), 1).onUpload(dropCPU));
    geo.computeVertexNormals();

    const mat = new THREE.MeshLambertMaterial({ map: buildMeshBTex(T, B, colMode), side: THREE.DoubleSide });
    meshB = new THREE.Mesh(geo, mat);
    meshB.visible = false;
    scene.add(meshB);
    meshBFor = T;
    meshBGeoKey = geoKey;
    meshBTexKey = texKey;
    return meshB;
  }

  function texFor3D(kind) {
    const T = getT(); if (!T) return null;
    const k = (kind === 'newer' || kind === 'older') ? activeColMode() : kind;
    if (k === 'sat' || k === 'img') return getSatTex?.() || null;
    const sig = `${T._gid || T.x0}|${k}|${SUN.az}|${SUN.alt}|${SUN.multi}|${CHG.id || 0}|${CHG.sign}|${CHG.opacity}`;
    const hit = texCache.get(k);
    if (hit && hit.key === sig) return hit.tex;
    if (hit) hit.tex?.dispose?.();
    const tex = makeTexture(k);
    if (tex) texCache.set(k, { key: sig, tex });
    return tex;
  }

  async function applyMode() {
    if (!on) return;
    syncMount();
    viewW = Math.max(1, innerWidth);
    if (in2D()) {
      // Ensure 2D LiDAR layer is ON when swiping
      if (LMAP && !LMAP.on) LMAP.setOn(true);
      if ((sideA === 'older' || sideB === 'older' || sideA === 'chg' || sideB === 'chg') && CHG && !CHG.files?.length && EPOCHS.list.length >= 2) {
        const pId = EPOCHS.primaryId, cId = EPOCHS.compareId || EPOCHS.list.find(e => e.id !== pId)?.id;
        if (pId && cId) await EPOCHS.setPair(CHG.sign > 0 ? pId : cId, CHG.sign > 0 ? cId : pId, { keepColour: true });
      }
      LMAP?.setSwipe?.(x, sideA, sideB);
      LMAP?.refresh?.();
    } else {
      const T = getT();
      if (T && (sideA === 'older' || sideB === 'older' || sideA === 'chg' || sideB === 'chg')) {
        if (!CHG.files?.length && EPOCHS.list.length >= 2) {
          const pId = EPOCHS.primaryId, cId = EPOCHS.compareId || EPOCHS.list.find(e => e.id !== pId)?.id;
          if (pId && cId) await EPOCHS.setPair(CHG.sign > 0 ? pId : cId, CHG.sign > 0 ? cId : pId, { keepColour: true });
        }
        if (CHG.files?.length && !T.CH) await CHG.compute();
        if (T.CH?.B) buildMeshB(T);
      }
      kick();
    }
    paintDivider();
  }

  function setOn(next) {
    const want = !!next;
    if (want === on) return;
    if (want && !hasTwo()) return toast('Load a second LiDAR set to compare', 2200);
    if (want && !in2D() && !getT()) return toast('Load a 3D area or open 2D LiDAR first', 1800);
    on = want;
    root.classList.toggle('hidden', !on);
    document.body.classList.toggle('swipeOn', on);
    if (on) {
      x = 0.5; viewW = Math.max(1, innerWidth);
      syncMount();
      // Turn Change Detection colour overlay & popover OFF automatically in Swipe mode
      const chgPop = document.getElementById('lidChgPop'); if (chgPop) chgPop.classList.add('hidden');
      const colEl = $('colour');
      if (colEl && colEl.value === 'chg') {
        colEl.value = 'hill';
        applyColour('hill');
      }
      sideA = 'older';
      sideB = 'newer';
      syncPills();
      applyMode();
    } else {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      dragging = false;
      LMAP?.setSwipe?.(null, null, null);
      disposeMeshB();
      clearTexCache();
      updateButtons();
      kick();
    }
  }

  // Dual-pass WebGL scissor render for 3D split-screen
  const _sz = new THREE.Vector2();
  function render3D(r, sc, cam) {
    if (!on || in2D()) return false;
    const m = getMesh(), T = getT();
    if (!m || !T) return false;

    const useBForA = sideA === 'older' && CHG.sign > 0 || sideA === 'newer' && CHG.sign < 0;
    const useBForB = sideB === 'older' && CHG.sign > 0 || sideB === 'newer' && CHG.sign < 0;
    if ((useBForA || useBForB) && T.CH?.B) buildMeshB(T);

    r.getSize(_sz);
    const W = _sz.x, H = _sz.y;
    const split = Math.max(1, Math.min(W - 1, Math.round(x * W)));
    const origMap = m.material.map, origVis = m.visible;
    const streamGrp = STREAM?.group || null, origStreamVis = streamGrp ? streamGrp.visible : false;

    const curCol = $('colour')?.value || 'hill';
    const matchStream = activeColMode() === curCol;

    const showSide = (kind, useB) => {
      if (useB && meshB) {
        if (streamGrp) streamGrp.visible = false;
        m.visible = false;
        meshB.visible = true;
      } else {
        if (meshB) meshB.visible = false;
        const primaryDefault = (kind === 'newer' || kind === 'older' || kind === 'hill') && origStreamVis && matchStream;
        if (primaryDefault) {
          if (streamGrp) streamGrp.visible = true;
          m.visible = false;
        } else {
          if (streamGrp) streamGrp.visible = false;
          m.visible = true;
          const tex = texFor3D(kind);
          if (tex && m.material.map !== tex) { m.material.map = tex; m.material.needsUpdate = true; }
        }
      }
    };

    r.setScissorTest(true);
    try {
      // Side A (left)
      r.setScissor(0, 0, split, H);
      showSide(sideA, useBForA);
      r.render(sc, cam);

      // Side B (right)
      r.setScissor(split, 0, W - split, H);
      showSide(sideB, useBForB);
      r.render(sc, cam);
    } finally {
      r.setScissorTest(false);
      m.visible = origVis;
      if (streamGrp) streamGrp.visible = origStreamVis;
      if (m.material.map !== origMap) { m.material.map = origMap; m.material.needsUpdate = true; }
      if (meshB) meshB.visible = false;
    }
    return true;
  }

  addEventListener('resize', () => { viewW = Math.max(1, innerWidth); if (on) paintDivider(); });
  addEventListener('keydown', e => {
    if (on && e.key === 'Escape' && !e.defaultPrevented && !e.target.closest('input,textarea,select') && !document.querySelector('.lyCtx,#atFiltPop:not(.hidden),#lidChgPop:not(.hidden),#lidSunPop:not(.hidden),#siteEdCard:not(.hidden)') && !document.body.classList.contains('atOpen')) {
      setOn(false);
    }
  });

  return {
    get on() { return on; },
    get x() { return x; },
    setOn,
    toggle: () => setOn(!on),
    sync: () => { if (on && (!hasTwo() || (!in2D() && !getT()))) setOn(false); else if (on) { syncPills(); applyMode(); } else updateButtons(); },
    render3D,
    invalidate: () => { disposeMeshB(); clearTexCache(); if (on) applyMode(); },
  };
}
