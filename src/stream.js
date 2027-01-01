// ======================================================================
//  Streaming Chunk Terrain (src/stream.js)
//  Sliding 5x5 (or 3x3) grid of independent square chunks decoded in
//  src/stream-worker.js with 1-cell border overlap & outer-ring LOD skirts.
//  Auto-pauses for Change Detection ('chg'), Wetness ('wet'), or Multiplayer.
// ======================================================================
import * as THREE from 'three';

export function createStream(ctx) {
  const {
    $, PHONE, scene, renderer, orbit, camera, TILECACHE, SNOWMAT, SUN,
    ELEV_LUT, SLOPE_CLASSES, AUTO,
    tilesIn, ll, mercPx, fetchImagery, dropImage, dropCPU, smooth,
    buildOverlay, renderInfo, covered, toast, kick, loadPublicChunk,
    getT, getINDEX, getMesh, getMode, getVex, getTruck, getHeli,
    getSITES, getLoading, getINSTR, getPHOTOS, getWORK_EPSG,
  } = ctx;

  const group = new THREE.Group();
  group.visible = false;
  scene.add(group);

  let enabled = true;
  try { const sv = localStorage.getItem('sw.streamMode'); if (sv === '0') enabled = false; } catch (e) {}
  const sel = $('streamMode'), note = $('streamNote');
  if (sel) sel.value = enabled ? '1' : '0';
  document.body.classList.toggle('streamOn', enabled);

  const POOL_N = PHONE ? 1 : 2;
  const chunks = new Map(), workerKeys = Array.from({ length: POOL_N }, () => new Set());
  const workerMB = mb => (mb > 0 ? Math.max(64, Math.round(mb * 0.5 / POOL_N)) : 0);
  const workers = new Array(POOL_N).fill(null), inflight = new Array(POOL_N).fill(null);
  let epoch = 0, jobSeq = 0, rev = 0, covTimer = 0;
  let S = 250, cell = 0.5, step = 2, coarseStep = 4, farStep = 10, gridR = PHONE ? 1 : 3;
  let gZmin = 0, gZmax = 100, readyCount = 0, fading = false;
  let lastE = NaN, lastN = NaN, velE = 0, velN = 0, lastScan = 0, lastIx = NaN, lastIy = NaN, nudgeAt = -1e9;
  let wasLocked = false, recentring = false;

  const lockReason = () => {
    const k = $('colour').value;
    if (k === 'chg') return 'Change Detection';
    if (k === 'wet') return 'Wetness';
    if (document.body.classList.contains('mp')) return 'Multiplayer room';
    return null;
  };
  const isLocked = () => !!lockReason();
  const streaming = () => { const T = getT(); return enabled && !isLocked() && !!T && ((!!T.auto && !!getINDEX()) || (!!T.isPublic && !!loadPublicChunk)); };

  function updateNote() {
    if (!note) return;
    const r = enabled ? lockReason() : null;
    if (r) { note.textContent = `Paused for ${r} (fixed area)`; note.classList.remove('hidden'); }
    else note.classList.add('hidden');
  }

  function ensureWorker(wi = 0) {
    if (workers[wi]) return workers[wi];
    workerKeys[wi].clear();
    const w = new Worker(new URL('./stream-worker.js?geometry=11', import.meta.url));
    workers[wi] = w;
    w.postMessage({ op: 'budget', mb: workerMB(Math.round(TILECACHE.budget / 2 ** 20)) });
    w.onmessage = e => { if (workers[wi] === w) onWorkerMsg(wi, e.data); };
    w.onerror = err => {
      if (workers[wi] !== w) return;
      console.warn('stream worker error', err);
      killWorker(wi);
      const job = inflight[wi]; inflight[wi] = null;
      if (job && chunks.get(job.key) === job.chunk) failChunk(job.chunk);
      pump();
    };
    return w;
  }
  function postAllWorkers(msg) {
    for (let i = 0; i < POOL_N; i++) if (workers[i]) workers[i].postMessage(msg);
  }
  function clearWorkerKeys() {
    for (let i = 0; i < POOL_N; i++) workerKeys[i].clear();
  }

  function pickCellAndStep() {
    const T = getT();
    const isPub = !!(T && T.isPublic);
    const nat = T ? Math.max(isPub ? 2 : 0.5, T.cell) : 1;
    S = (isPub || nat >= 1.5) ? 500 : 250;
    gridR = PHONE ? 1 : (S >= 500 ? 2 : 3);
    const cands = S === 500 ? [1, 2, 2.5, 5, 10] : [0.5, 1, 2, 2.5, 5];
    cell = cands.find(v => v >= nat * 0.99) || cands[cands.length - 1];
    const N = Math.round(S / cell);
    const d = $('detail').value;
    const targetSegs = PHONE ? 64 : 125;
    const want = d === 'auto' ? Math.max(1, Math.ceil(N / targetSegs)) : Math.max(1, Math.round(parseFloat(d) / cell));
    let best = N;
    for (let s = want; s <= N; s++) if (N % s === 0) { best = s; break; }
    step = best;
    const wantCoarse = Math.min(Math.max(step * 2, 2), Math.max(step, Math.floor(N / 10)));
    let cBest = step;
    for (let s = wantCoarse; s <= N; s++) if (N % s === 0) { cBest = s; break; }
    coarseStep = cBest;
    const wantFar = Math.min(Math.max(cBest * 2, 4), Math.max(cBest, Math.floor(N / 16)));
    let fBest = cBest;
    for (let s = wantFar; s <= N; s++) if (N % s === 0) { fBest = s; break; }
    farStep = fBest;
  }

  // Batch changes without starving overlay updates during sustained travel.
  let vectorTimer = 0, extent = null;
  function coverageChanged() {
    const size = (gridR*2+3)*S;
    const x0 = (lastIx-gridR-1)*S, y0 = (lastIy-gridR-1)*S;
    extent = readyCount ? {x0,y0,x1:x0+size,y1:y0+size} : null;
    if (!vectorTimer) vectorTimer = setTimeout(() => {
      vectorTimer = 0;
      ctx.onCoverage?.();
    }, 450);
  }
  function scheduleOverlaySync() {
    clearTimeout(covTimer);
    covTimer = setTimeout(() => {
      if (!streaming()) return;
      if (getSITES().length) buildOverlay();
      const INSTR = getINSTR();
      if (INSTR && INSTR.place) INSTR.place();
      const PHOTOS = getPHOTOS();
      if (PHOTOS && PHOTOS.syncStream) PHOTOS.syncStream();
    }, 420);
  }

  function focusEN() {
    const T = getT();
    if (!T) return null;
    const mode = getMode(), truck = getTruck(), heli = getHeli();
    const p = mode === 'drive' && truck ? truck.pos : mode === 'heli' && heli ? heli.pos : mode === 'orbit' ? orbit.target : camera.position;
    return [p.x + T.cx, T.cy - p.z];
  }

  function disposeChunk(ch) {
    clearTimeout(ch.retry);
    ch.abort?.abort(); ch.abort = null;
    if (ch.mesh) {
      group.remove(ch.mesh);
      ch.mesh.geometry.dispose();
      ch.mesh.material.dispose();
    }
    if (ch.tex) ch.tex.dispose();
    if (ch.imgTex) ch.imgTex.dispose();
    if (ch.miniCv) { ch.miniCv.width = 0; ch.miniCv.height = 0; ch.miniCv = null; }
    if (ch.state === 'ready') readyCount = Math.max(0, readyCount - 1);
    ch.public = null;
    ch.H = ch.GX = ch.GY = ch.C = ch.mesh = ch.tex = ch.imgTex = ch.imgMeta = null;
  }

  function clearChunks(keepMeshVisible = true) {
    epoch++;
    downloads = 0;
    inflight.fill(null);
    clearTimeout(covTimer);
    clearTimeout(statsTimer); statsTimer = 0;
    clearTimeout(elevTimer); elevTimer = 0;
    clearTimeout(paintTimer); paintTimer = 0; paintQueue.clear();
    for (const ch of chunks.values()) disposeChunk(ch);
    chunks.clear();
    readyCount = 0;
    if (extent) coverageChanged();
    fading = false;
    lastIx = NaN; lastIy = NaN;
    group.visible = false;
    const mesh = getMesh();
    if (keepMeshVisible && mesh) { mesh.visible = true; setBaseOffset(mesh, false); }
  }

  function chunkImageryUVs(ch, img) {
    const G = 16, lat = [], E0 = ch.x0, N1 = ch.y0 + ch.size, dx = ch.size / G, dy = ch.size / G;
    for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) {
      const [la, lo] = ll(E0 + i * dx, N1 - j * dy); lat.push(mercPx(la, lo, img.z));
    }
    const W = img.canvas.width, H = img.canvas.height;
    const baseV = ch.vx * ch.vy, perim = ch.lod > 0 ? (2 * ch.vx + 2 * ch.vy) : 0;
    const uv = new Float32Array((baseV + perim) * 2);
    for (let jj = 0; jj < ch.vy; jj++) {
      const v = Math.min(ch.N, jj * ch.step), Np = N1 - v * ch.cell;
      for (let ii = 0; ii < ch.vx; ii++) {
        const u = Math.min(ch.N, ii * ch.step), Ep = E0 + u * ch.cell, k = jj * ch.vx + ii;
        let fi = (Ep - E0) / dx, fj = (N1 - Np) / dy;
        const i = Math.min(G - 1, Math.max(0, Math.floor(fi))), j = Math.min(G - 1, Math.max(0, Math.floor(fj)));
        fi -= i; fj -= j;
        const a = lat[j * (G + 1) + i], b = lat[j * (G + 1) + i + 1], cc = lat[(j + 1) * (G + 1) + i + 1], d = lat[(j + 1) * (G + 1) + i];
        const px = (a[0] * (1 - fi) + b[0] * fi) * (1 - fj) + (d[0] * (1 - fi) + cc[0] * fi) * fj;
        const py = (a[1] * (1 - fi) + b[1] * fi) * (1 - fj) + (d[1] * (1 - fi) + cc[1] * fi) * fj;
        uv[k * 2] = (px - img.ox) / W; uv[k * 2 + 1] = (py - img.oy) / H;
      }
    }
    if (perim > 0) {
      let sv = baseV;
      const copyEdge = indices => { for (let t = 0; t < indices.length; t++) { const src = indices[t], dst = sv++; uv[dst * 2] = uv[src * 2]; uv[dst * 2 + 1] = uv[src * 2 + 1]; } };
      // Match stream-worker.js outward skirt edge order (top reversed, rgt reversed)
      const top = [], bot = [], lft = [], rgt = [];
      for (let i = ch.vx - 1; i >= 0; i--) top.push(i);
      for (let i = 0; i < ch.vx; i++) bot.push((ch.vy - 1) * ch.vx + i);
      for (let j = 0; j < ch.vy; j++) lft.push(j * ch.vx);
      for (let j = ch.vy - 1; j >= 0; j--) rgt.push(j * ch.vx + (ch.vx - 1));
      copyEdge(top); copyEdge(bot); copyEdge(lft); copyEdge(rgt);
    }
    return uv;
  }

  // Imagery for a full grid is hundreds of tiles. Load two chunks at a time, nearest first,
  // and use coarser imagery on the outer rings.
  const IMG_ZOOM = [19, 17, 16], imgQueue = new Set();
  let imgActive = 0;
  function loadChunkImagery(ch) {
    if (ch.imgLoading || ch.epoch !== epoch || (ch.imgTex && ch.imgLod <= ch.lod)) return;
    imgQueue.add(ch);
    pumpImagery();
  }
  function pumpImagery() {
    while (imgActive < 2 && imgQueue.size) {
      const f = focusEN() || [0, 0];
      let best = null, bestD = Infinity;
      for (const ch of imgQueue) {
        if (ch.epoch !== epoch || !ch.mesh || $('colour').value !== 'img') { imgQueue.delete(ch); continue; }
        const d = Math.hypot(ch.x0 + ch.size / 2 - f[0], ch.y0 + ch.size / 2 - f[1]);
        if (d < bestD) { best = ch; bestD = d; }
      }
      if (!best) return;
      imgQueue.delete(best);
      imgActive++;
      fetchChunkImagery(best).finally(() => { imgActive--; pumpImagery(); });
    }
  }
  async function fetchChunkImagery(ch) {
    ch.imgLoading = true;
    const lod = ch.lod, stale = () => ch.epoch !== epoch || !ch.mesh;
    try {
      const img = await fetchImagery({ x0: ch.x0, y0: ch.y0, x1: ch.x0 + ch.size, y1: ch.y0 + ch.size, cell: ch.cell }, null, stale, IMG_ZOOM[lod] || 16);
      if (!img || stale()) return;
      const tx = dropImage(new THREE.CanvasTexture(img.canvas));
      tx.colorSpace = THREE.SRGBColorSpace; tx.flipY = false; tx.channel = 1;
      tx.anisotropy = renderer.capabilities.getMaxAnisotropy();
      const old = ch.imgTex;
      ch.imgTex = tx; ch.imgLod = lod;
      ch.imgMeta = { z: img.z, ox: img.ox, oy: img.oy, canvas: { width: img.canvas.width, height: img.canvas.height } };
      ch.mesh.geometry.setAttribute('uv1', new THREE.BufferAttribute(chunkImageryUVs(ch, img), 2).onUpload(dropCPU));
      if ($('colour').value === 'img' || ch.mesh.material.map === old) { ch.mesh.material.map = tx; ch.mesh.material.needsUpdate = true; kick(); }
      if (old) old.dispose();
    } catch (e) { console.warn('chunk imagery', ch.key, e); /* keep hillshade fallback */ }
    finally {
      ch.imgLoading = false;
      if (ch.imgTex && !stale() && ch.lod < ch.imgLod && $('colour').value === 'img') loadChunkImagery(ch);
    }
  }

  function paintChunk(ch, kind) {
    if (!ch || ch.state !== 'ready' || !ch.mesh) return;
    if (kind === 'img') {
      loadChunkImagery(ch);
      if (ch.imgTex) { ch.mesh.material.map = ch.imgTex; ch.mesh.material.needsUpdate = true; return; }
    }
    const T = getT();
    const kEff = kind === 'img' ? 'hill' : kind;
    const { N, nx, ny, H, GX, GY } = ch, texW = N + 1, texH = N + 1;
    const rgba = ch.tex?.image?.data; if (!rgba) return;
    if (kEff !== 'curv' && ch.C) { ch.C = null; ch.curvScale = 0; }
    const alt = SUN.alt * Math.PI / 180, sa = Math.sin(alt), ca = Math.cos(alt);
    const dirs = SUN.multi ? [225, 270, 315, 360] : [SUN.az];
    const Ls = dirs.map(a => { const r = a * Math.PI / 180; return [Math.sin(r) * ca, Math.cos(r) * ca, sa]; });
    const t10 = Math.tan(10 * Math.PI / 180) ** 2, t20 = Math.tan(20 * Math.PI / 180) ** 2, t30 = Math.tan(30 * Math.PI / 180) ** 2, t45 = 1;
    const span = Math.max(1e-6, gZmax - gZmin);
    let C = ch.C, cLim = (T && T.curv && T.curv[+$('curvScale').value]?.lim) || 5;
    if (kEff === 'curv') {
      const sc = +$('curvScale').value;
      if (!C || ch.curvScale !== sc) {
        const rad = Math.max(0, Math.round(sc / ch.cell / 2.2)), sm = smooth(H, nx, ny, rad);
        C = new Float32Array(nx * ny).fill(NaN);
        const stC = Math.max(1, Math.round(sc / ch.cell / 3)), d2 = (stC * ch.cell) ** 2;
        for (let r = stC; r < ny - stC; r++) for (let c = stC; c < nx - stC; c++) {
          const i = r * nx + c, z = sm[i]; if (z !== z) continue;
          const a = sm[i - stC], b = sm[i + stC], u = sm[i - stC * nx], d = sm[i + stC * nx];
          if (a !== a || b !== b || u !== u || d !== d) continue;
          C[i] = -100 * (a + b + u + d - 4 * z) / d2;
        }
        ch.C = C; ch.curvScale = sc;
      }
    }
    for (let v = 0; v < texH; v++) {
      const r = v + 1;
      for (let u = 0; u < texW; u++) {
        const c = u + 1, gi = r * nx + c, o = (v * texW + u) * 4, z = H[gi];
        if (z !== z) { rgba[o + 3] = 0; continue; }
        const gx = GX[gi], gy = GY[gi], inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
        const snx = -gx * inv, sny = -gy * inv, snz = inv;
        let hs = 0;
        for (let l = 0; l < Ls.length; l++) { const dot = snx * Ls[l][0] + sny * Ls[l][1] + snz * Ls[l][2]; hs += dot > 0 ? dot : 0; }
        hs /= Ls.length;
        if (SUN.multi) hs = (hs - 0.35) * 1.6 + 0.35;
        hs = hs <= 0 ? 0 : hs >= 1 ? 1 : hs;
        let rr, gg, bb;
        if (kEff === 'hill') { const vv = 75 + 180 * hs; rr = vv; gg = vv * 0.99; bb = vv * 0.96; }
        else if (kEff === 'elev') {
          const lut = ELEV_LUT[Math.max(0, Math.min(255, ((z - gZmin) / span * 255) | 0))], k = 0.6 + 0.55 * hs;
          rr = lut[0] * k; gg = lut[1] * k; bb = lut[2] * k;
        } else if (kEff === 'curv' && C) {
          const cv = C[gi], t = cv === cv ? Math.max(-1, Math.min(1, cv / cLim)) : 0, k = 0.62 + 0.5 * hs;
          const col = t >= 0 ? [236 - 30 * t, 228 - 150 * t, 214 - 170 * t] : [236 + 180 * t, 228 + 90 * t, 214 + 10 * t];
          rr = col[0] * k; gg = col[1] * k; bb = col[2] * k;
        } else {
          const g2 = gx * gx + gy * gy;
          const cls = g2 < t10 ? 0 : g2 < t20 ? 1 : g2 < t30 ? 2 : g2 < t45 ? 3 : 4;
          const col = SLOPE_CLASSES[cls][2], k = 0.7 + 0.45 * hs;
          rr = col[0] * k; gg = col[1] * k; bb = col[2] * k;
        }
        rgba[o] = rr > 255 ? 255 : rr; rgba[o + 1] = gg > 255 ? 255 : gg; rgba[o + 2] = bb > 255 ? 255 : bb; rgba[o + 3] = 255;
      }
    }
    if (kEff === 'elev') ch.elevKey = elevKey();
    ch.tex.needsUpdate = true;
    ch.mesh.material.map = ch.tex;
    ch.mesh.material.needsUpdate = true;
  }

  // Repaint every chunk after a colour or sun change, nearest first, in short slices so the view keeps moving.
  // A chunk waits in the set only once, however many callers ask for it.
  const paintQueue = new Set();
  let paintTimer = 0;
  function repaintAll() {
    for (const ch of chunks.values()) if (ch.state === 'ready' && ch.mesh) paintQueue.add(ch);
    if (paintQueue.size && !paintTimer) paintTimer = setTimeout(paintSlice, 0);
  }
  function paintSlice() {
    paintTimer = 0;
    if (!streaming()) { paintQueue.clear(); return; }
    const f = focusEN() || [0, 0], kind = $('colour').value, start = performance.now();
    const far = ch => Math.hypot(ch.x0 + ch.size / 2 - f[0], ch.y0 + ch.size / 2 - f[1]);
    for (const ch of [...paintQueue].sort((a, b) => far(a) - far(b))) {
      paintQueue.delete(ch);
      paintChunk(ch, kind);
      if (performance.now() - start > 12) break;
    }
    kick();
    if (paintQueue.size) paintTimer = setTimeout(paintSlice, 8);
  }

  // Chunk arrivals may outpace the display. Refresh panel statistics at
  // most ten times per second while still drawing each newly ready mesh.
  let statsTimer = 0;
  function scheduleStats() {
    if (statsTimer) return;
    statsTimer = setTimeout(() => {
      statsTimer = 0;
      if (streaming()) renderInfo();
    }, 100);
  }

  // Elevation colours depend on the range of all chunks seen so far. When a new chunk widens it,
  // repaint the older chunks one at a time, so neighbours match without a long pause.
  let elevTimer = 0;
  const elevKey = () => gZmin + '/' + gZmax;
  function scheduleElevation(delay = 600) {
    if (!elevTimer) elevTimer = setTimeout(repaintElevation, delay);
  }
  function repaintElevation() {
    elevTimer = 0;
    if (!streaming() || $('colour').value !== 'elev') return;
    const key = elevKey();
    for (const ch of chunks.values()) {
      if (ch.state !== 'ready' || ch.elevKey === key) continue;
      paintChunk(ch, 'elev'); kick();
      scheduleElevation(16);
      return;
    }
    ctx.onElevationRange?.();
  }

  // Colour settings that a chunk texture is painted with. The worker paints imagery as hillshade.
  function paintStyle() {
    const k = $('colour').value;
    return [k === 'img' ? 'hill' : k, SUN.az, SUN.alt, SUN.multi, k === 'curv' ? $('curvScale').value : ''].join('/');
  }
  function setBaseOffset(mesh, on) {
    const mat = mesh?.material;
    if (!mat) return;
    if (mat.polygonOffset !== on) {
      mat.polygonOffset = on;
      mat.polygonOffsetFactor = on ? 2 : 0;
      mat.polygonOffsetUnits = on ? 2 : 0;
      mat.needsUpdate = true;
    }
  }
  function syncBaseMeshVisibility() {
    const mesh = getMesh(), T = getT();
    if (!mesh) return;
    const f = focusEN();
    if (!f) return;
    const curIx = Math.floor(f[0] / S), curIy = Math.floor(f[1] / S);
    const cur = chunks.get(`${curIx},${curIy}`);
    let innerReady = !!(cur && cur.state === 'ready' && cur.opacity >= 0.99);
    if (innerReady) {
      for (let dy = -1; dy <= 1 && innerReady; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const c = chunks.get(`${curIx + dx},${curIy + dy}`);
          if (c && c.state !== 'ready' && c.state !== 'empty') { innerReady = false; break; }
        }
      }
    }
    if (innerReady && mesh.visible) { mesh.visible = false; setBaseOffset(mesh, false); kick(); }
    // Back over the loaded area before its chunks have returned: show its own ground meanwhile, not a hole.
    else if (!innerReady && !mesh.visible && (readyCount === 0 || (cur?.state !== 'ready' && f[0] > T.x0 && f[0] < T.x1 && f[1] > T.y0 && f[1] < T.y1))) { mesh.visible = true; setBaseOffset(mesh, readyCount > 0); kick(); }
    else if (mesh.visible) setBaseOffset(mesh, readyCount > 0);
  }

  function onWorkerMsg(wi, d) {
    const job = inflight[wi];
    if (!job || job.id !== d.id) return;
    inflight[wi] = null;
    if (job.epoch !== epoch || !streaming()) { pump(); return; }
    const ch = chunks.get(d.key);
    if (!ch || ch !== job.chunk || ch.epoch !== epoch) { pump(); return; }
    if (d.empty || d.error || !d.idx || !d.idx.length) {
      if (d.error) console.warn('stream chunk error', d.key, d.error);
      if (d.error || job.isPub) failChunk(ch);
      else if (ch.mesh) ch.lodPending = false;
      else ch.state = ch.refill ? 'queued' : 'empty';   // nothing in the folder here, but public heights have arrived
      syncBaseMeshVisibility();
      pump(); return;
    }
    clearTimeout(ch.retry); ch.failures = 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3).onUpload(dropCPU));
    g.setAttribute('normal', new THREE.BufferAttribute(d.norm, 3).onUpload(dropCPU));
    g.setAttribute('uv', new THREE.BufferAttribute(d.uv, 2).onUpload(dropCPU));
    g.setIndex(new THREE.BufferAttribute(d.idx, 1).onUpload(dropCPU));
    // Bounds come from the worker's vertex pass, including the LOD skirt.
    const half = d.size/2;
    g.boundingBox = new THREE.Box3(new THREE.Vector3(-half,d.minY,-half), new THREE.Vector3(half,d.maxY,half));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());

    if (ch.state === 'ready' && ch.mesh && !d.H) {
      ch.mesh.geometry.dispose();
      ch.mesh.geometry = g;
      ch.vx = d.vx; ch.vy = d.vy; ch.step = d.step; ch.lod = d.lod || 0; ch.lodPending = false;
      if (ch.imgMeta) g.setAttribute('uv1', new THREE.BufferAttribute(chunkImageryUVs(ch, ch.imgMeta), 2).onUpload(dropCPU));
      if ($('colour').value === 'img') loadChunkImagery(ch);
      rev++;
      coverageChanged();
      scheduleStats();
      kick();
      pump();
      return;
    }

    // An edge chunk built again with public heights: swap it in place and keep its imagery.
    const old = ch.mesh ? { imgTex: ch.imgTex, imgMeta: ch.imgMeta, imgLod: ch.imgLod, imgLoading: ch.imgLoading } : null;
    if (old) {
      group.remove(ch.mesh);
      ch.mesh.geometry.dispose(); ch.mesh.material.dispose(); ch.tex.dispose();
      if (ch.miniCv) { ch.miniCv.width = 0; ch.miniCv = null; }
      readyCount--;
    }
    const T = getT();
    const texW = d.N + 1, texH = d.N + 1;
    const tex = new THREE.DataTexture(d.rgba, texW, texH, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true; tex.flipY = false;
    tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    tex.needsUpdate = true;

    // 100% opaque chunks with outward-facing skirts (FrontSide backface culling); newly streamed chunks rise fluidly with a soft spring settle
    const mat = SNOWMAT(new THREE.MeshLambertMaterial({ map: tex, side: THREE.FrontSide }));
    const m = new THREE.Mesh(g, mat);
    const fNow = focusEN();
    const chebNow = fNow ? Math.max(Math.abs(ch.ix - Math.floor(fNow[0] / S)), Math.abs(ch.iy - Math.floor(fNow[1] / S))) : 2;
    const baseVis = !!getMesh()?.visible;
    const doAnim = !old && !(baseVis && chebNow === 0);
    const animDrop = (d.lod || 0) >= 1 ? 10 : 5.5;
    const animDur = (d.lod || 0) >= 1 ? 0.52 : 0.38;
    m.position.set(d.cx - T.cx, doAnim ? -animDrop : 0, -(d.cy - T.cy));
    group.add(m);
    group.scale.y = getVex();
    group.visible = true;

    Object.assign(ch, {
      state: 'ready', x0: d.x0, y0: d.y0, size: d.size, cell: d.cell, N: d.N, nx: d.nx, ny: d.ny,
      vx: d.vx, vy: d.vy, step: d.step, lod: d.lod || 0, lodPending: false, cx: d.cx, cy: d.cy,
      H: d.H, GX: d.GX, GY: d.GY, C: d.C || null, curvScale: d.C ? job.curvScale : 0,
      tex, mesh: m, opacity: 1, animT: doAnim ? 0 : 1, animDrop, animDur, imgTex: null, imgMeta: null, imgLoading: false,
    });
    if (!ch.refill) ch.public = null; // Future LODs reuse H/GX/GY.
    if (old) {
      Object.assign(ch, old);
      if (ch.imgMeta) g.setAttribute('uv1', new THREE.BufferAttribute(chunkImageryUVs(ch, ch.imgMeta), 2).onUpload(dropCPU));
      if (ch.imgTex && $('colour').value === 'img') mat.map = ch.imgTex;
    }
    // Colours clamp at the ends of the range, so a widening too small to see is not worth repainting every chunk.
    const slack = (gZmax - gZmin) * 0.002;
    if (d.czmin < gZmin - slack) gZmin = d.czmin;
    if (d.czmax > gZmax + slack) gZmax = d.czmax;
    ch.elevKey = job.elevKey;
    // The colour or sun changed while the worker was painting this chunk.
    if (job.style !== paintStyle()) paintChunk(ch, $('colour').value);
    readyCount++;
    coverageChanged();
    rev++;
    if (doAnim) fading = true;
    if ($('colour').value === 'elev') scheduleElevation();
    if ($('colour').value === 'img') loadChunkImagery(ch);
    scheduleOverlaySync();
    scheduleStats();
    syncBaseMeshVisibility();
    kick();
    pump();
  }

  // A chunk on the edge of the folder: part of it has no local tile under it. Checked every 1/25 of its width.
  function hasGap(x0, y0, tiles) {
    for (let j = 0; j < 25; j++) for (let i = 0; i < 25; i++) {
      const e = x0 + (i + 0.5) * S / 25, n = y0 + (j + 0.5) * S / 25;
      if (!tiles.some(t => e >= t.x0 && e <= t.x1 && n >= t.y0 && n <= t.y1)) return true;
    }
    return false;
  }
  // Low score first: near the camera and where it is heading.
  function score(ch, [E, N], ringed = true) {
    const cx = (ch.ix + 0.5) * S, cy = (ch.iy + 0.5) * S;
    const cheb = Math.max(Math.abs(ch.ix - Math.floor(E / S)), Math.abs(ch.iy - Math.floor(N / S)));
    return (!ringed || cheb <= 1 ? 0 : cheb === 2 ? 1200 : 2800)
      + Math.hypot(cx - E - velE * 6, cy - N - velN * 6) + Math.hypot(cx - E, cy - N) * 0.35;
  }
  // Public heights download apart from the mesh jobs, so local LiDAR never waits for the internet.
  // ch.net is 'want', then 'busy', then null. An edge chunk is built from the folder first and again when they arrive.
  let downloads = 0;
  function fetchPublic() {
    const f = streaming() && focusEN();
    if (!f) return;
    while (downloads < 4) {
      let ch = null, low = Infinity;
      for (const c of chunks.values()) if (c.net === 'want') {
        const sc = score(c, f);
        if (sc < low) { low = sc; ch = c; }
      }
      if (!ch) return;
      downloads++;
      ch.net = 'busy';
      ch.abort = new AbortController();
      const at = epoch, pad = cell * 2;
      const arrived = pub => {
        if (at !== epoch) return;
        downloads--;
        ch.net = null;
        ch.abort = null;
        if (chunks.get(ch.key) === ch) {
          if (pub) {
            ch.public = pub;
            if (ch.state === 'empty') ch.state = 'queued';
            else if (ch.state !== 'queued') ch.refill = true;
          } else if (ch.pub) failChunk(ch);
        }
        fetchPublic();
        pump();
      };
      loadPublicChunk({ x0: ch.ix * S - pad, y0: ch.iy * S - pad, size: S + 2 * pad, cell, epsg: getWORK_EPSG(), signal: ch.abort.signal })
        .then(arrived, err => { if (err?.name !== 'AbortError') console.warn('public terrain', err); arrived(null); });
    }
  }

  function failChunk(ch) {
    ch.lodPending = false;
    ch.public = null;
    if (!ch.mesh) ch.state = 'empty';
    ch.failures = (ch.failures || 0) + 1;
    clearTimeout(ch.retry);
    if (ch.failures > 2) return;
    ch.retry = setTimeout(() => {
      if (chunks.get(ch.key) !== ch || !streaming()) return;
      if (ch.mesh) ch.lodPending = true;
      else { ch.state = 'queued'; if (ch.pub) { ch.net = 'want'; fetchPublic(); } }
      pump();
    }, 800 * ch.failures ** 2);
  }
  function pubSpec(ch, pub) {
    const key = `pub|${getWORK_EPSG()}|${ch.key}|${cell}`;
    return { cached: true, cacheKey: key, baseKey: key, w: pub.w, h: pub.h, x0: pub.x0, x1: pub.x1, y0: pub.y0, y1: pub.y1, rx: pub.rx, ry: pub.ry, nd: null, data: pub.data };
  }
  async function dispatchChunkJob(wi, job, best, isUpgrade, jobLod, jobStep, x0, y0, hitTiles) {
    const jobEpoch = job.epoch, jobId = job.id, T0 = getT(), isPub = job.isPub, pub = best.public;
    try {
      if (isUpgrade) {
        // Clone, never transfer, the live grids. Walking and picking need them during the build.
        ensureWorker(wi).postMessage({
          op: 'chunk', id: jobId, key: best.key, x0, y0, size: S, cell, step: jobStep, lod: jobLod,
          z0: T0.z0, reuse: { H: best.H, GX: best.GX, GY: best.GY },
        });
        return;
      }
      const tileSpecs = [];
      if (isPub) {
        tileSpecs.push(pubSpec(best, pub));
      } else {
        // Later tiles overwrite earlier ones, so the public heights only show where the folder has none.
        if (pub) tileSpecs.push(pubSpec(best, pub));
        // Overlap independent file reads, preserving mosaic order.
        for (let i = 0; i < hitTiles.length; i += 6) {
          const batch = hitTiles.slice(i, i + 6);
          const files = await Promise.all(batch.map(e => e.getFile()));
          if (jobEpoch !== epoch || !streaming()) { if (inflight[wi] && inflight[wi].id === jobId) inflight[wi] = null; return; }
          if (chunks.get(best.key) !== best) { if (inflight[wi] && inflight[wi].id === jobId) inflight[wi] = null; pump(); return; }
          for (let j = 0; j < batch.length; j++) {
            const e = batch[j], file = files[j];
            const baseKey = `${e.path || e.name}|${file.size}|${file.lastModified}`;
            const hit = TILECACHE.findTile(baseKey, cell);
            if (hit) {
              const wKey = baseKey + '|c' + hit.rx;
              if (workerKeys[wi].has(wKey)) tileSpecs.push({ cached: false, cacheKey: wKey, baseKey, name: e.name, file });
              else { workerKeys[wi].add(wKey); tileSpecs.push({ cached: true, cacheKey: wKey, baseKey, w: hit.w, h: hit.h, x0: hit.x0, x1: hit.x1, y0: hit.y0, y1: hit.y1, rx: hit.rx, ry: hit.ry, nd: hit.nd, data: hit.data }); }
            } else tileSpecs.push({ cached: false, cacheKey: baseKey + '|0', baseKey, name: e.name, file });
          }
        }
      }
      const T = getT();
      const w = ensureWorker(wi);
      const kind = $('colour').value;
      const curvLim = (T && T.curv && T.curv[+$('curvScale').value]?.lim) || 5;
      job.style = paintStyle(); job.elevKey = elevKey(); job.curvScale = +$('curvScale').value;
      w.postMessage({
        op: 'chunk', id: jobId, key: best.key, ix: best.ix, iy: best.iy, x0, y0, size: S, cell, step: jobStep, lod: jobLod,
        z0: T.z0, zmin: gZmin, zmax: gZmax, kind, sun: { az: SUN.az, alt: SUN.alt, multi: SUN.multi },
        curvScale: +$('curvScale').value, curvLim, tiles: tileSpecs,
      });
    } catch (err) {
      console.warn('stream prepare', err);
      if (inflight[wi] && inflight[wi].id === jobId) inflight[wi] = null;
      if (chunks.get(best.key) === best) failChunk(best);
      pump();
    }
  }

  // Zero-clone inline LOD upgrade: matches stream-worker.js chunkGeometry() exactly without cloning 3 MB to a worker or occupying a GeoTIFF decode slot.
  function upgradeChunkLod(ch, jobStep, jobLod, z0) {
    const { N, nx, x0, y0, size, cell: c, H, GX, GY } = ch;
    const y1 = y0 + size, cx = x0 + size * 0.5, cy = y0 + size * 0.5;
    const vx = Math.floor(N / jobStep) + 1, vy = Math.floor(N / jobStep) + 1;
    const baseV = vx * vy, perim = jobLod > 0 ? (2 * vx + 2 * vy) : 0;
    const pos = new Float32Array((baseV + perim) * 3), norm = new Float32Array((baseV + perim) * 3), uv = new Float32Array((baseV + perim) * 2), ok = new Uint8Array(baseV);
    const texW = N + 1, texH = N + 1;
    let minY = Infinity, maxY = -Infinity;
    for (let j = 0; j < vy; j++) {
      const v = Math.min(N, j * jobStep), r = v + 1;
      for (let i = 0; i < vx; i++) {
        const u = Math.min(N, i * jobStep), col = u + 1, k = j * vx + i, gi = r * nx + col;
        const z = H[gi];
        pos[k * 3] = (x0 + u * c) - cx;
        pos[k * 3 + 1] = z === z ? z - z0 : 0;
        pos[k * 3 + 2] = -((y1 - v * c) - cy);
        const ly = pos[k * 3 + 1];
        if (ly < minY) minY = ly;
        if (ly > maxY) maxY = ly;
        const gx = GX[gi], gy = GY[gi];
        if (gx === gx && gy === gy) {
          const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
          norm[k * 3] = -gx * inv; norm[k * 3 + 1] = inv; norm[k * 3 + 2] = gy * inv;
        } else { norm[k * 3] = 0; norm[k * 3 + 1] = 1; norm[k * 3 + 2] = 0; }
        uv[k * 2] = (u + 0.5) / texW; uv[k * 2 + 1] = (v + 0.5) / texH;
        ok[k] = z === z ? 1 : 0;
      }
    }
    const maxTris = (vx - 1) * (vy - 1) + (jobLod > 0 ? 2 * (vx - 1) + 2 * (vy - 1) : 0);
    const idx = new Uint32Array(maxTris * 6); let ni = 0;
    for (let j = 0; j < vy - 1; j++) for (let i = 0; i < vx - 1; i++) {
      const a = j * vx + i, b = a + 1, d = a + vx, e = d + 1;
      if (ok[a] && ok[b] && ok[d] && ok[e]) { idx[ni++] = a; idx[ni++] = d; idx[ni++] = b; idx[ni++] = b; idx[ni++] = d; idx[ni++] = e; }
    }
    if (jobLod > 0) {
      const drop = Math.max(1.5, c * jobStep * 0.8);
      minY = Math.fround(minY - drop);
      let sv = baseV;
      const addEdge = indices => {
        const start = sv;
        for (let t = 0; t < indices.length; t++) {
          const src = indices[t], dst = sv++;
          pos[dst * 3] = pos[src * 3]; pos[dst * 3 + 1] = pos[src * 3 + 1] - drop; pos[dst * 3 + 2] = pos[src * 3 + 2];
          norm[dst * 3] = norm[src * 3]; norm[dst * 3 + 1] = norm[src * 3 + 1]; norm[dst * 3 + 2] = norm[src * 3 + 2];
          uv[dst * 2] = uv[src * 2]; uv[dst * 2 + 1] = uv[src * 2 + 1];
        }
        for (let t = 0; t < indices.length - 1; t++) {
          const a = indices[t], b = indices[t + 1], sa = start + t, sb = start + t + 1;
          if (ok[a] && ok[b]) { idx[ni++] = a; idx[ni++] = sa; idx[ni++] = b; idx[ni++] = b; idx[ni++] = sa; idx[ni++] = sb; }
        }
      };
      const top = [], bot = [], lft = [], rgt = [];
      for (let i = vx - 1; i >= 0; i--) top.push(i);
      for (let i = 0; i < vx; i++) bot.push((vy - 1) * vx + i);
      for (let j = 0; j < vy; j++) lft.push(j * vx);
      for (let j = vy - 1; j >= 0; j--) rgt.push(j * vx + (vx - 1));
      addEdge(top); addEdge(bot); addEdge(lft); addEdge(rgt);
    }
    if (!ni) { ch.lodPending = false; return; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).onUpload(dropCPU));
    g.setAttribute('normal', new THREE.BufferAttribute(norm, 3).onUpload(dropCPU));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2).onUpload(dropCPU));
    g.setIndex(new THREE.BufferAttribute(idx.subarray(0, ni), 1).onUpload(dropCPU));
    const half = size / 2;
    g.boundingBox = new THREE.Box3(new THREE.Vector3(-half, minY, -half), new THREE.Vector3(half, maxY, half));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    ch.mesh.geometry.dispose();
    ch.mesh.geometry = g;
    ch.vx = vx; ch.vy = vy; ch.step = jobStep; ch.lod = jobLod; ch.lodPending = false;
    if (ch.imgMeta) g.setAttribute('uv1', new THREE.BufferAttribute(chunkImageryUVs(ch, ch.imgMeta), 2).onUpload(dropCPU));
    if ($('colour').value === 'img') loadChunkImagery(ch);
    rev++;
    coverageChanged();
    scheduleStats();
    kick();
  }

  function pump() {
    if (!streaming()) return;
    const f = focusEN(); if (!f) return;
    const [E, N] = f, curIx = Math.floor(E / S), curIy = Math.floor(N / S);
    const T0 = getT();
    // Process one ready LOD upgrade inline per pump (0-clone, ~1 ms) without consuming GeoTIFF worker slots
    if (T0) {
      let up = null, upSc = Infinity;
      for (const ch of chunks.values()) {
        if (ch.state !== 'ready' || !ch.lodPending || !ch.mesh || !ch.H || ch.refill) continue;
        if (inflight.some(j => j && j.chunk === ch)) continue;
        const cheb = Math.max(Math.abs(ch.ix - curIx), Math.abs(ch.iy - curIy));
        const wantLod = cheb <= 1 ? 0 : cheb === 2 ? 1 : 2;
        if (ch.lod <= wantLod) { ch.lodPending = false; continue; }
        const sc = score(ch, f, false);
        if (sc < upSc) { upSc = sc; up = { ch, wantLod }; }
      }
      if (up) {
        const jobStep = up.wantLod === 0 ? step : up.wantLod === 1 ? coarseStep : farStep;
        upgradeChunkLod(up.ch, jobStep, up.wantLod, T0.z0);
        for (const c of chunks.values()) if (c.state === 'ready' && c.lodPending && c.mesh && c.H && !c.refill) { requestAnimationFrame(pump); break; }
      }
    }
    const free = [];
    for (let i = 0; i < POOL_N; i++) if (!inflight[i]) free.push(i);
    if (!free.length) return;

    while (free.length && streaming()) {
      let best = null, bestScore = Infinity;
      for (const ch of chunks.values()) {
        if (inflight.some(j => j && j.chunk === ch)) continue;
        const wantLoad = ch.state === 'queued' && (!ch.pub || ch.public);
        const wantFill = ch.state === 'ready' && ch.refill;
        if (!wantLoad && !wantFill) continue;
        const cheb = Math.max(Math.abs(ch.ix - curIx), Math.abs(ch.iy - curIy));
        const sc = cheb === 0 && wantLoad ? -1e9 : score(ch, f, true);
        if (sc < bestScore) { bestScore = sc; best = ch; }
      }
      if (!best) return;
      const cheb = Math.max(Math.abs(best.ix - curIx), Math.abs(best.iy - curIy));
      const jobLod = cheb <= 1 ? 0 : cheb === 2 ? 1 : 2;
      const jobStep = jobLod === 0 ? step : jobLod === 1 ? coarseStep : farStep;
      const x0 = best.ix * S, y0 = best.iy * S;
      const padWin = [x0 - cell * 2, y0 - cell * 2, x0 + S + cell * 2, y0 + S + cell * 2];
      const isPub = !!best.pub;
      const hitTiles = isPub ? [] : tilesIn(...padWin);
      if (!isPub && !hitTiles.length) {
        best.state = 'empty';
        syncBaseMeshVisibility();
        continue;
      }
      if (hitTiles.length && !getINDEX() && loadPublicChunk && !best.edgeSeen) {
        best.edgeSeen = true;
        if (hasGap(x0, y0, hitTiles)) { best.net = 'want'; fetchPublic(); }
      }
      best.refill = false;
      if (!best.mesh) best.state = 'loading';

      // Spatial 1 km affinity keeps adjacent chunks over the same GeoTIFF hitting the same worker's cache
      const pref = POOL_N > 1 ? ((Math.floor(best.ix / 4) + Math.floor(best.iy / 4)) & 1) : 0;
      const wi = free.includes(pref) ? pref : free[0];
      free.splice(free.indexOf(wi), 1);

      const job = { id: ++jobSeq, key: best.key, chunk: best, isPub, epoch };
      inflight[wi] = job;
      dispatchChunkJob(wi, job, best, false, jobLod, jobStep, x0, y0, hitTiles);
    }
  }

  function scanGrid(force) {
    if (!streaming()) return;
    const f = focusEN(); if (!f) return;
    const [E, N] = f, curIx = Math.floor(E / S), curIy = Math.floor(N / S);
    const keepR = gridR + 1;
    let changed = false;

    if (force || curIx !== lastIx || curIy !== lastIy) {
      lastIx = curIx; lastIy = curIy;
      for (const [k, ch] of chunks) {
        if (Math.max(Math.abs(ch.ix - curIx), Math.abs(ch.iy - curIy)) > keepR) {
          disposeChunk(ch); chunks.delete(k); rev++; changed = true;
        }
      }
      for (let dy = -gridR; dy <= gridR; dy++) {
        for (let dx = -gridR; dx <= gridR; dx++) {
          const ix = curIx + dx, iy = curIy + dy, k = `${ix},${iy}`;
          const cheb = Math.max(Math.abs(dx), Math.abs(dy));
          const wantLod = cheb <= 1 ? 0 : cheb === 2 ? 1 : 2;
          const existing = chunks.get(k);
          if (existing) {
            if (existing.state === 'ready' && existing.lod > wantLod && !existing.lodPending) {
              existing.lodPending = true; changed = true;
            }
            continue;
          }
          const x0 = ix * S, y0 = iy * S;
          // Local LiDAR wins. Public HRDEM fills chunks the open folder doesn't cover.
          const local = tilesIn(x0, y0, x0 + S, y0 + S).length > 0, pub = !local && !getINDEX() && !!loadPublicChunk;
          const hasCov = local || pub;
          chunks.set(k, { ix, iy, key: k, epoch, pub, net: pub ? 'want' : null, state: hasCov ? 'queued' : 'empty', lod: wantLod });
          if (hasCov) { rev++; changed = true; }
        }
      }
    }
    if (changed && extent) coverageChanged();
    syncBaseMeshVisibility();
    if (changed || force) { fetchPublic(); pump(); if (changed) { scheduleOverlaySync(); renderInfo(); } }
  }

  const SPRING_END = 1 - Math.exp(-4.8) * Math.cos(4.8);
  function frame(dt) {
    if (!streaming()) return;
    let anySettle = false;
    const stepDt = Math.min(dt, 0.05);
    for (const ch of chunks.values()) {
      if (ch.state === 'ready' && ch.mesh && ch.animT < 1) {
        const u = Math.min(1, ch.animT + stepDt / (ch.animDur || 0.42));
        ch.animT = u;
        if (u >= 1) {
          ch.mesh.position.y = 0;
        } else {
          // Damped harmonic spring: fluid rise with a gentle ~4% overshoot bounce, settling cleanly to 0
          const s = (1 - Math.exp(-4.8 * u) * Math.cos(4.8 * u)) + (1 - SPRING_END) * u * u;
          ch.mesh.position.y = ch.animDrop * (s - 1);
          anySettle = true;
        }
      }
    }
    fading = anySettle;
    if (anySettle) kick();
    const now = performance.now();
    if (now - lastScan < 180) return;
    const dtScan = Math.max(0.05, (now - lastScan) / 1000);
    lastScan = now;
    const f = focusEN();
    if (f) {
      if (isFinite(lastE)) {
        const vx = (f[0] - lastE) / dtScan, vy = (f[1] - lastN) / dtScan;
        velE = velE * 0.65 + vx * 0.35; velN = velN * 0.65 + vy * 0.35;
      }
      lastE = f[0]; lastN = f[1];
    }
    scanGrid(false);
  }

  function chunkSampleH(ch, E, N) {
    const fc = (E - ch.x0) / ch.cell + 1, fr = (ch.y0 + ch.size - N) / ch.cell + 1;
    const c = Math.floor(fc), r = Math.floor(fr);
    if (c < 0 || r < 0 || c >= ch.nx - 1 || r >= ch.ny - 1) return NaN;
    const tx = fc - c, ty = fr - r, H = ch.H, i = r * ch.nx + c;
    const a = H[i], b = H[i + 1], d = H[i + ch.nx], e = H[i + ch.nx + 1];
    if (a !== a || b !== b || d !== d || e !== e) return H[Math.round(fr) * ch.nx + Math.round(fc)];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
  }

  function heightAtChunk(E, N) {
    const ch = chunks.get(`${Math.floor(E / S)},${Math.floor(N / S)}`);
    if (!ch || ch.state !== 'ready') return NaN;
    return chunkSampleH(ch, E, N);
  }

  function cellValChunk(field, E, N) {
    const ch = chunks.get(`${Math.floor(E / S)},${Math.floor(N / S)}`);
    if (!ch || ch.state !== 'ready') return NaN;
    const arr = ch[field]; if (!arr) return NaN;
    const c = Math.max(0, Math.min(ch.nx - 1, Math.round((E - ch.x0) / ch.cell + 1)));
    const r = Math.max(0, Math.min(ch.ny - 1, Math.round((ch.y0 + ch.size - N) / ch.cell + 1)));
    return arr[r * ch.nx + c];
  }

  async function ensureFixedAreaCentered() {
    const T = getT();
    if (!T || !T.auto || !getINDEX() || recentring || getLoading()) return;
    const f = focusEN(); if (!f) return;
    const [E, N] = f;
    const padX = (T.x1 - T.x0) * 0.2, padY = (T.y1 - T.y0) * 0.2;
    const inside = E > T.x0 + padX && E < T.x1 - padX && N > T.y0 + padY && N < T.y1 - padY;
    if (inside || !covered(E, N)) return;
    recentring = true;
    try { await AUTO.recentre(E, N); } finally { recentring = false; }
  }

  function syncLock(announce) {
    const r = lockReason(), locked = !!r;
    updateNote();
    if (enabled && locked) {
      if (!wasLocked) {
        wasLocked = true;
        const hadChunks = readyCount > 0;
        clearChunks(true);
        clearWorkerKeys();
        postAllWorkers({ op: 'clear' });
        if (announce && !document.body.classList.contains('swipeOn')) toast(`Streaming paused for ${r} (fixed area)`, 2400);
        if (hadChunks) ensureFixedAreaCentered();
      }
      renderInfo();
      return true;
    }
    if (wasLocked && !locked) {
      wasLocked = false;
      if (enabled && streaming()) {
        onTerrainLoaded();
        if (announce && !document.body.classList.contains('swipeOn')) toast('Streaming terrain resumed', 1600);
      }
      renderInfo();
    }
    return false;
  }

  function onTerrainLoaded() {
    updateNote();
    clearChunks(true);
    if (!streaming()) return;
    const T = getT();
    gZmin = T.zmin; gZmax = T.zmax;
    pickCellAndStep();
    lastE = NaN; lastN = NaN; velE = 0; velN = 0; lastScan = 0;
    group.scale.y = getVex();
    group.visible = true;
    scanGrid(true);
    renderInfo();
  }

  function killWorker(wi) {
    if (wi != null) {
      workerKeys[wi].clear();
      if (workers[wi]) { workers[wi].terminate(); workers[wi] = null; }
      return;
    }
    for (let i = 0; i < POOL_N; i++) {
      workerKeys[i].clear();
      if (workers[i]) { workers[i].terminate(); workers[i] = null; }
      inflight[i] = null;
    }
  }
  function setEnabled(v) {
    enabled = !!v;
    if (sel) sel.value = enabled ? '1' : '0';
    document.body.classList.toggle('streamOn', enabled);
    try { localStorage.setItem('sw.streamMode', enabled ? '1' : '0'); } catch (e) {}
    updateNote();
    if (!enabled) {
      wasLocked = false;
      const hadChunks = readyCount > 0;
      clearChunks(true);
      killWorker();
      if (hadChunks) ensureFixedAreaCentered();
      renderInfo();
      if (!document.body.classList.contains('swipeOn')) toast('Streaming terrain off (fixed area)', 1500);
      return;
    }
    if (isLocked()) {
      wasLocked = true;
      if (!document.body.classList.contains('swipeOn')) toast(`Streaming enabled — paused while ${lockReason()} is active`, 2400);
      renderInfo();
      return;
    }
    const T = getT();
    if (streaming()) {
      onTerrainLoaded();
      if (!document.body.classList.contains('swipeOn')) toast(`Streaming terrain on (${S} m chunks)`, 1800);
    } else {
      if (!document.body.classList.contains('swipeOn')) toast('Streaming terrain on (open a LiDAR folder to stream)', 2000);
    }
    renderInfo();
  }

  if (sel) sel.onchange = e => setEnabled(e.target.value === '1');
  // A page kept for the Back button resumes as it was, so its worker and current job must survive.
  addEventListener('pagehide', e => { if (!e.persisted) killWorker(); });
  updateNote();

  function bakeChunkMini(ch) {
    const M = 64, c = document.createElement('canvas'); c.width = c.height = M;
    const g = c.getContext('2d'), d = g.createImageData(M, M);
    const { H, nx, N, cell } = ch;
    for (let j = 0; j < M; j++) {
      const r = Math.min(N + 1, 1 + Math.floor((j + 0.5) / M * N));
      for (let i = 0; i < M; i++) {
        const col = Math.min(N + 1, 1 + Math.floor((i + 0.5) / M * N));
        const k = r * nx + col, a = H[k], b = H[k + 1], e = H[k + nx], o = (j * M + i) * 4;
        if (!(a === a && b === b && e === e)) { d.data[o + 3] = 0; continue; }
        const gx = (b - a) / cell, gy = (e - a) / cell;
        const l = Math.max(0, Math.min(1, 0.62 + (-gx * 0.6 + gy * 0.6) * 0.9 - Math.hypot(gx, gy) * 0.15));
        const v = 40 + 170 * l;
        d.data[o] = v; d.data[o + 1] = v + 3; d.data[o + 2] = v + 6; d.data[o + 3] = 255;
      }
    }
    g.putImageData(d, 0, 0);
    return c;
  }
  function drawMiniChunks(ctx, E, N, R, pxPerM) {
    const pad = R * 1.6, bleed = pxPerM ? 0.6 / pxPerM : 0;
    let drew = 0;
    for (const ch of chunks.values()) {
      if (ch.state !== 'ready' || !ch.H) continue;
      if (ch.x0 + ch.size < E - pad || ch.x0 > E + pad || ch.y0 + ch.size < N - pad || ch.y0 > N + pad) continue;
      if (!ch.miniCv) ch.miniCv = bakeChunkMini(ch);
      ctx.drawImage(ch.miniCv, ch.x0 - E, -((ch.y0 + ch.size) - N), ch.size + bleed, ch.size + bleed);
      drew++;
    }
    return drew;
  }

  return {
    group,
    get enabled() { return enabled; },
    get locked() { return isLocked(); },
    get lockReason() { return lockReason(); },
    get streaming() { return streaming(); },
    get active() { return streaming() && readyCount > 0; },
    get fading() { return fading; },
    get extent() { return extent; },
    get rev() { return rev; },
    get elevationRange() { return [gZmin, gZmax]; },
    drawMiniChunks,
    get stats() {
      let hi = 0, lo = 0, tot = 0;
      for (const c of chunks.values()) { if (c.state === 'empty') continue; tot++; if (c.state === 'ready') { if (c.lod > 0) lo++; else hi++; } }
      let filling = 0;                           // chunks still waiting for public heights
      for (const c of chunks.values()) if (c.net || c.refill) filling++;
      return { ready: readyCount, hi, lo, total: tot, filling, size: S, cell, step, coarseStep };
    },
    hasPoint(E, N) {
      const ch = chunks.get(`${Math.floor(E / S)},${Math.floor(N / S)}`);
      return !!(ch && ch.state === 'ready');
    },
    chunksForMap() {
      const out = [];
      for (const c of chunks.values()) if (c.state !== 'empty') out.push({ x0: c.ix * S, y0: c.iy * S, size: S, state: c.state, lod: c.lod || 0 });
      return out;
    },
    setEnabled,
    frame,
    heightAt: heightAtChunk,
    // Sample the actual triangles of the active level of detail.
    surfaceAt(E,N) {
      const ch = chunks.get(Math.floor(E/S)+','+Math.floor(N/S));
      if (ch?.state !== 'ready') return NaN;
      const stride = ch.step, w = ch.cell*stride;
      const x = (E-ch.x0)/w, y = (ch.y0+S-N)/w;
      const i = Math.min(ch.vx-2, Math.floor(x)), j = Math.min(ch.vy-2, Math.floor(y));
      const k = (j*stride+1)*ch.nx+i*stride+1, down = ch.nx*stride;
      const a = ch.H[k], b = ch.H[k+stride], c = ch.H[k+down], d = ch.H[k+down+stride];
      const u = x-i, v = y-j;
      return u+v <= 1 ? a+u*(b-a)+v*(c-a) : d+(1-u)*(c-d)+(1-v)*(b-d);
    },
    cellVal: cellValChunk,
    onTerrainLoaded,
    onColourChange(kind) {
      if (syncLock(true)) return;
      if (streaming() && readyCount > 0) repaintAll();
    },
    recolorAll() {
      if (!streaming() || readyCount === 0) return;
      repaintAll();
    },
    onDetail() { if (streaming()) onTerrainLoaded(); },
    onVex() { group.scale.y = getVex(); },
    onMPChange() { syncLock(false); },
    syncCacheBudget(mb) { postAllWorkers({ op: 'budget', mb: workerMB(mb) }); },
    clearCache() { clearChunks(true); clearWorkerKeys(); postAllWorkers({ op: 'clear' }); },
    nudge(E, N) {
      scanGrid(true);
    },
  };
}
