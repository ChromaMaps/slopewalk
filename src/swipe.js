// ======================================================================
//  SWIPE: Liquid Split-Screen Comparison Slider (2D & 3D)
//  - Works with 1 LiDAR set (Satellite vs LiDAR / Slope / Elev)
//    OR 2+ LiDAR sets (Older LiDAR vs Newer LiDAR in both 2D & 3D!)
//  - Underdamped spring physics + flick momentum + soft edge bounce +
//    velocity-reactive liquid Bézier divider curve & knob squash/stretch.
//  - 2D: GPU-composited CSS clip-path (60-120 fps, 0 ms/frame).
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
  let x = 0.5, v = 0, target = 0.5;          // handle normalized [0.02 .. 0.98]
  let edgeX = 0.5, edgeV = 0;                // top/bottom endpoints lag behind handle for bendy elastic drag
  let dragging = false, dragOffX = 0, lastPtrX = 0, lastPtrT = 0, ptrVel = 0;
  let handleY = 0.5;                          // normalized vertical handle position
  let raf = 0, lastT = 0;
  let meshB = null, meshBFor = null, meshBKey = '';
  const texCache = new Map();                 // kind -> { key, tex }

  // ---- Overlay DOM ----
  const root = document.createElement('div');
  root.id = 'swipeUI';
  root.className = 'hidden';
  root.innerHTML =
    `<svg class="swSvg" preserveAspectRatio="none"><path class="swPath" d=""/></svg>` +
    `<button type="button" class="swKnob" aria-label="Drag comparison slider" title="Drag to compare (Left/Right arrows)">` +
      `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/></svg>` +
    `</button>` +
    `<div class="swPill a"><span>A</span><select id="swSideA" aria-label="Left side layer"></select></div>` +
    `<div class="swPill b"><span>B</span><select id="swSideB" aria-label="Right side layer"></select><button type="button" class="swX" title="Close comparison slider (Esc)" aria-label="Close">✕</button></div>`;
  document.body.appendChild(root);

  const svg = root.querySelector('.swSvg');
  const mainPath = root.querySelector('.swPath');
  const knob = root.querySelector('.swKnob');
  const selA = root.querySelector('#swSideA');
  const selB = root.querySelector('#swSideB');
  root.querySelector('.swX').onclick = e => { e.currentTarget.blur(); setOn(false); };

  const hasTwo = () => EPOCHS.list.length >= 2 || !!(CHG && CHG.files && CHG.files.length > 0);
  const in2D = () => document.body.classList.contains('bigmap');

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
    const two = hasTwo();
    const opts = [];
    if (two) {
      const { older, newer } = epochLabels();
      opts.push(['older', older], ['newer', newer]);
    }
    opts.push(['sat', 'Satellite']);
    if (!two) opts.push(['hill', 'Hillshade']);
    opts.push(['slope', 'Slope'], ['elev', 'Elevation']);
    if (two) opts.push(['chg', 'Change']);
    return opts;
  }

  function syncPills() {
    const opts = optionsFor();
    const valid = new Set(opts.map(o => o[0]));
    if (!valid.has(sideA)) sideA = hasTwo() ? 'older' : 'sat';
    if (!valid.has(sideB)) sideB = hasTwo() ? 'newer' : 'hill';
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

  // ---- Bendy Top & Bottom Liquid Spring Physics ----
  function paintDivider() {
    const W = innerWidth, H = innerHeight;
    const px = x * W, py = handleY * H;
    // In 2D, CSS polygon clip-path matches the exact bendy curve pixel-for-pixel; in 3D, WebGL scissor is strictly vertical so keep line straight & locked!
    const useCurve = in2D();
    const ex = useCurve ? Math.max(2, Math.min(W - 2, edgeX * W)) : px;
    const lag = Math.abs(ex - px);
    let d;
    if (!useCurve || lag < 0.35) {
      d = `M ${px.toFixed(1)},0 L ${px.toFixed(1)},${H}`;
    } else {
      // Smooth S/C-curve: handle pulls ahead while top & bottom ends trail behind elastically
      const cy1 = (py * 0.58).toFixed(1), cy2 = (py * 0.42).toFixed(1);
      const cy3 = (py + (H - py) * 0.42).toFixed(1), cy4 = (py + (H - py) * 0.58).toFixed(1);
      d = `M ${ex.toFixed(1)},0 C ${ex.toFixed(1)},${cy1} ${px.toFixed(1)},${cy2} ${px.toFixed(1)},${py.toFixed(1)} C ${px.toFixed(1)},${cy3} ${ex.toFixed(1)},${cy4} ${ex.toFixed(1)},${H}`;
    }
    mainPath.setAttribute('d', d);

    // Keep knob a crisp circle (subtle lift on drag, no ugly oval squash)
    const sc = dragging ? 1.07 : 1;
    knob.style.transform = `translate3d(${px.toFixed(1)}px,${py.toFixed(1)}px,0) translate(-50%,-50%) scale(${sc})`;

    if (useCurve) {
      LMAP?.setSwipe?.(on ? x : null, sideA, sideB, edgeX, handleY);
    } else {
      kick();
    }
  }

  function stepSpring(now) {
    raf = 0;
    if (!on) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - (lastT || now)) / 1000));
    lastT = now;

    if (dragging) {
      // Stiff, silky spring chasing the pointer
      const k = 320, c = 26;
      const a = (target - x) * k - v * c;
      v += a * dt;
      x += v * dt;
    } else {
      // Released: glide with fluid friction + soft elastic edge bounce
      const friction = Math.exp(-7.5 * dt);
      v *= friction;
      x += v * dt;
      if (x < 0.02) { x = 0.02; v = Math.abs(v) * 0.35; }
      else if (x > 0.98) { x = 0.98; v = -Math.abs(v) * 0.35; }
      target = x;
    }

    // Secondary softer spring for top & bottom edges so they bend & trail behind the handle
    const ek = 115, ec = 14.5;
    edgeV += ((x - edgeX) * ek - edgeV * ec) * dt;
    edgeX += edgeV * dt;
    // Clamp max visual bend so extreme flicks stay graceful (~55 px max)
    const maxLag = 55 / Math.max(320, innerWidth);
    if (edgeX - x > maxLag) edgeX = x + maxLag;
    else if (x - edgeX > maxLag) edgeX = x - maxLag;

    paintDivider();

    const edgeSettled = Math.abs(edgeX - x) < 0.0005 && Math.abs(edgeV) < 0.0008;
    const settled = !dragging && Math.abs(v) < 0.0008 && edgeSettled;
    const caught = dragging && Math.abs(target - x) < 0.0005 && Math.abs(v) < 0.0008 && edgeSettled;
    if (!settled && !caught) {
      raf = requestAnimationFrame(stepSpring);
    } else if (!dragging) {
      v = 0; edgeV = 0; edgeX = x;
      paintDivider();
    }
  }

  function wake() {
    if (!on) return;
    if (!raf) { lastT = performance.now(); raf = requestAnimationFrame(stepSpring); }
  }

  // Pointer drag on handle knob (and anywhere along a slim invisible hit strip)
  knob.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    knob.setPointerCapture(e.pointerId);
    dragging = true;
    dragOffX = e.clientX - x * innerWidth;
    lastPtrX = e.clientX; lastPtrT = performance.now(); ptrVel = 0;
    knob.classList.add('drag');
    wake();
  });
  knob.addEventListener('pointermove', e => {
    if (!dragging) return;
    e.preventDefault(); e.stopPropagation();
    const now = performance.now(), dt = Math.max(1, now - lastPtrT) / 1000;
    const instV = (e.clientX - lastPtrX) / Math.max(1, innerWidth) / dt;
    ptrVel = ptrVel * 0.55 + instV * 0.45;
    lastPtrX = e.clientX; lastPtrT = now;
    target = Math.max(0.02, Math.min(0.98, (e.clientX - dragOffX) / Math.max(1, innerWidth)));
    handleY = Math.max(0.14, Math.min(0.86, e.clientY / Math.max(1, innerHeight)));
    wake();
  });
  const endDrag = e => {
    if (!dragging) return;
    dragging = false;
    knob.classList.remove('drag');
    try { knob.releasePointerCapture(e.pointerId); } catch (_) {}
    // Carry flick momentum on release!
    v = Math.max(-2.8, Math.min(2.8, ptrVel * 0.65));
    wake();
  };
  knob.addEventListener('pointerup', endDrag);
  knob.addEventListener('pointercancel', endDrag);
  knob.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const step = e.shiftKey ? 0.1 : 0.03;
      target = x = Math.max(0.02, Math.min(0.98, x + (e.key === 'ArrowLeft' ? -step : step)));
      v = (e.key === 'ArrowLeft' ? -0.45 : 0.45);
      wake();
    } else if (e.key === 'Escape') {
      setOn(false);
    }
  });

  // ---- 3D Comparison Mesh & Texture Helpers ----
  function disposeMeshB() {
    if (!meshB) return;
    scene.remove(meshB);
    meshB.geometry?.dispose?.();
    meshB.material?.map?.dispose?.();
    meshB.material?.dispose?.();
    meshB = null; meshBFor = null; meshBKey = '';
  }

  function clearTexCache() {
    for (const entry of texCache.values()) entry.tex?.dispose?.();
    texCache.clear();
  }

  function buildMeshB(T) {
    const B = T?.CH?.B;
    if (!T || !B) return null;
    const vex = getVex();
    const off = CHG.align && T.CH ? T.CH.med : 0;
    const key = `${T._gid || T.x0}|${T.CH.id}|${vex}|${CHG.align}|${SUN.az}|${SUN.alt}|${SUN.multi}`;
    if (meshB && meshBFor === T && meshBKey === key) return meshB;
    disposeMeshB();

    const { nx, ny, cell, x0, y1, cx, cy, z0 } = T;
    const step = T.meshGrid?.step || Math.max(1, Math.ceil(Math.max(nx, ny) / 512));
    const gx = Math.floor((nx - 1) / step) + 1, gy = Math.floor((ny - 1) / step) + 1;
    const pos = new Float32Array(gx * gy * 3), uv = new Float32Array(gx * gy * 2);
    const valid = new Uint8Array(gx * gy);
    for (let r = 0; r < gy; r++) {
      const sr = Math.min(ny - 1, r * step);
      const wz = cy - (y1 - sr * cell);
      const vv = sr / (ny - 1);
      for (let c = 0; c < gx; c++) {
        const sc = Math.min(nx - 1, c * step);
        const vi = r * gx + c;
        const z = B[sr * nx + sc];
        const wx = (x0 + sc * cell) - cx;
        pos[vi * 3] = wx;
        pos[vi * 3 + 2] = wz;
        uv[vi * 2] = sc / (nx - 1);
        uv[vi * 2 + 1] = vv;
        if (z === z) {
          pos[vi * 3 + 1] = (z + off - z0) * vex;
          valid[vi] = 1;
        } else {
          pos[vi * 3 + 1] = 0;
        }
      }
    }
    const idx = [];
    for (let r = 0; r < gy - 1; r++) {
      for (let c = 0; c < gx - 1; c++) {
        const a = r * gx + c, b = a + 1, d = a + gx, e = d + 1;
        if (valid[a] && valid[b] && valid[d]) idx.push(a, d, b);
        if (valid[b] && valid[d] && valid[e]) idx.push(b, d, e);
      }
    }
    if (!idx.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();

    // Crisp hillshade DataTexture from B heights
    const px = new Uint8Array(nx * ny * 4);
    const alt = SUN.alt * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
    const dirs = SUN.multi ? [225, 270, 315, 360] : [SUN.az];
    const Ls = dirs.map(a => { const ar = a * Math.PI / 180; return [Math.sin(ar) * ca, Math.cos(ar) * ca, sa]; });
    const inv2c = 1 / (2 * cell);
    for (let r = 0; r < ny; r++) {
      const rU = r > 0 ? r - 1 : 0, rD = r < ny - 1 ? r + 1 : ny - 1;
      for (let c = 0; c < nx; c++) {
        const i = r * nx + c, z = B[i], o = i * 4;
        if (!(z === z)) continue;
        const zL = B[r * nx + (c > 0 ? c - 1 : 0)], zR = B[r * nx + (c < nx - 1 ? c + 1 : nx - 1)];
        const zU = B[rU * nx + c], zD = B[rD * nx + c];
        const gxV = (zR === zR && zL === zL) ? (zR - zL) * inv2c : 0;
        const gyV = (zU === zU && zD === zD) ? (zU - zD) * inv2c : 0;
        const inv = 1 / Math.sqrt(gxV * gxV + gyV * gyV + 1);
        const nxv = -gxV * inv, nyv = -gyV * inv;
        let hs = 0;
        for (let k = 0; k < Ls.length; k++) { const dot = nxv * Ls[k][0] + nyv * Ls[k][1] + inv * Ls[k][2]; if (dot > 0) hs += dot; }
        hs /= Ls.length;
        if (SUN.multi) hs = (hs - 0.35) * 1.6 + 0.35;
        hs = hs <= 0 ? 0 : hs >= 1 ? 1 : hs;
        const shade = 75 + 180 * hs;
        px[o] = shade; px[o + 1] = shade * 0.99; px[o + 2] = shade * 0.96; px[o + 3] = 255;
      }
    }
    const tex = new THREE.DataTexture(px, nx, ny, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.flipY = false;
    tex.needsUpdate = true;

    const mat = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide });
    meshB = new THREE.Mesh(geo, mat);
    meshB.visible = false;
    scene.add(meshB);
    meshBFor = T;
    meshBKey = key;
    return meshB;
  }

  function texFor3D(kind) {
    const T = getT(); if (!T) return null;
    if (kind === 'sat') return getSatTex?.() || null;
    const k = kind === 'newer' ? 'hill' : kind;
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
    if (in2D()) {
      // Ensure 2D LiDAR layer is ON when swiping
      if (LMAP && !LMAP.on) LMAP.setOn(true);
      if ((sideA === 'older' || sideB === 'older' || sideA === 'chg' || sideB === 'chg') && CHG && !CHG.files?.length && EPOCHS.list.length >= 2) {
        const pId = EPOCHS.primaryId, cId = EPOCHS.compareId || EPOCHS.list.find(e => e.id !== pId)?.id;
        if (pId && cId) await EPOCHS.setPair(CHG.sign > 0 ? pId : cId, CHG.sign > 0 ? cId : pId, { keepColour: true });
      }
      LMAP?.setSwipe?.(x, sideA, sideB, edgeX, handleY);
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
    if (want && !in2D() && !getT()) return toast('Load a 3D area or open 2D LiDAR first', 1800);
    on = want;
    root.classList.toggle('hidden', !on);
    document.body.classList.toggle('swipeOn', on);
    if (on) {
      x = 0.5; target = 0.5; v = 0; edgeX = 0.5; edgeV = 0; handleY = 0.5;
      // Turn Change Detection colour overlay & popover OFF automatically in Swipe mode
      const chgPop = document.getElementById('lidChgPop'); if (chgPop) chgPop.classList.add('hidden');
      const colEl = $('colour');
      if (colEl && colEl.value === 'chg') {
        colEl.value = 'hill';
        applyColour('hill');
      }
      sideA = hasTwo() ? 'older' : 'sat';
      sideB = hasTwo() ? 'newer' : 'hill';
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

    const showSide = (kind, useB) => {
      if (useB && meshB) {
        if (streamGrp) streamGrp.visible = false;
        m.visible = false;
        meshB.visible = true;
      } else {
        if (meshB) meshB.visible = false;
        const primaryDefault = (kind === 'newer' || kind === 'hill') && origStreamVis;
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

  addEventListener('resize', () => { if (on) paintDivider(); });
  addEventListener('keydown', e => {
    if (on && e.key === 'Escape' && !e.target.closest('input,textarea,select')) {
      setOn(false);
    }
  });

  return {
    get on() { return on; },
    get x() { return x; },
    setOn,
    toggle: () => setOn(!on),
    sync: () => { if (on) { syncPills(); applyMode(); } else updateButtons(); },
    render3D,
    invalidate: () => { disposeMeshB(); clearTexCache(); if (on) applyMode(); },
  };
}
