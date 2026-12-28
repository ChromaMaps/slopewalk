import * as THREE from 'three';
import { $, WORK_EPSG, toast, esc, kv, renderer, scene, camera, overlay, orbit, kick, T, mesh, mode, vex } from 'sw/core';
import { INDEX } from 'sw/tiles';
import { heightAt, inTerrain, loadArea } from 'sw/load-terrain';
import { SITES, SETS, siteHidden, siteColor, groupSites } from 'sw/sites-3d';
import { ll, utm, toggleBig } from 'sw/map';
import { setMode } from 'sw/view';
import { contourGroup } from 'sw/terrain-mesh';
import { STREAM } from 'sw/autoload';
import { RENDER_BUDGET } from 'sw/loop';
import { LAYOUT } from 'sw/layout';
import { PHOTOS } from 'sw/photos';
import { INSTR } from 'sw/instruments';
import { LOOK, clean, draw, nameSize, stationSize } from './marks.js?v=2';
import { anchor, follow, toPicture, hidden, spread, bearing, lookFrom } from './figure-geom.js?v=1';

// ======================================================================
//  FIGURES from the 3D view. Move the scene inside a frame, freeze it, mark it up, put it on a page.
//  While the scene moves, marks stay on their ground (src/figure-geom.js) and stations show as borehole symbols instead of
//  3D models. A frozen view is a picture plus the camera it was taken with; both are kept in this browser.
// ======================================================================
const FIG = (() => {
  const RATIO = 744 / 476, KEY = 'fig:', PIC = 'figpic:', BLUE = '#1f6fb8', WIDE = 3100, MOST = 150;
  const el = document.createElement('div'); el.id = 'figBar'; el.className = 'hidden'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Figure from the 3D view');
  el.innerHTML = `<div class="muSide"><div class="fgHd"><b>Figure</b><button type="button" data-x="close" aria-label="Close">✕</button></div><p class="muHint">Move the scene until it looks right in the frame. Then freeze it to add marks.</p>
      <button type="button" class="gb fgGo" data-x="freeze">Freeze</button><div class="fgSta"></div><p class="fgNote" role="status"></p><div class="fgList"></div></div><div class="fgFrame"><canvas></canvas></div>`;
  document.body.appendChild(el); const q = s => el.querySelector(s), frame = q('.fgFrame'), ink = frame.firstChild;
  let on = false, stage = '', cur = null, ties = [], list = [], editor = null, busy = false, hook = null;
  const idle = () => ({ id: '', title: '', marks: [], shot: null, gone: [], names: {} });      // names: where a name was moved to, from its station. gone: stations taken off this figure
  const ready = kv.startsWith(KEY).then(m => { list = [...m].map(([id, f]) => ({ id, ...f })).filter(f => f.shot && Array.isArray(f.marks)).sort((a, b) => b.t - a.t); });
  const cell = () => T?.cell || 1, height = (E, N) => heightAt(E, N);

  // ---- stations: the instruments, and point layers that hold boreholes or instruments ----
  const HOLE = /^\s*(?:BH|TH|SI|SAA|VW|VWP|PZ|MW|SP|DH|CPT|WL|TP|GT|SAAV?)[-_ ]?\d/i, WORD = /borehole|inclinometer|piezometer|standpipe|instrument|monitoring well/i;
  let pick = {}; try { pick = JSON.parse(localStorage.getItem('sw.figSta')) || {}; } catch (e) {}
  function layers() {
    const out = []; if (INSTR.stations.length && INSTR.visible) out.push({ id: 'instr', name: INSTR.name || 'Instruments', on: pick.instr !== false, pts: INSTR.stations.map(o => ({ id: 'i:' + o.items[0].n + '|' + o.lat.toFixed(5), n: [...new Set(o.items.map(x => x.n))].join(', '), E: o.E, N: o.N })) });
    const by = groupSites();
    for (const k of SETS) { const l = (by.get(k.id) || []).filter(s => s.kind === 'point' && !siteHidden(s)); if (!l.length) continue; const few = l.slice(0, 200), like = WORD.test(k.name) || few.filter(s => HOLE.test(s.name) || WORD.test(s.name)).length > few.length / 2, key = 'k:' + k.name; out.push({ id: key, set: k.id, name: k.name, on: pick[key] ?? like, pts: l.map(s => ({ id: `s:${k.name}|${s.name}|${Math.round(s.E)}|${Math.round(s.N)}`, n: s.name, E: s.E, N: s.N })) }); }
    return out;
  }
  let L = [];
  const drawnAsHoles = () => new Set(L.filter(l => l.on && l.set).map(l => l.set));

  // ---- what is in the picture: land, lines and sky. Vehicles, people, photos, pins and other props are left out. ----
  function strip() {
    const off = [], hide = o => { if (o.visible) { o.visible = false; off.push(o); } }, sets = drawnAsHoles();
    for (const o of scene.children) if (!(o.isLight || o.isCamera || o === overlay || o === mesh || o === STREAM?.group || o.userData.land)) hide(o);
    for (const o of overlay.children) if (o.isInstancedMesh && sets.has(o.userData.set)) hide(o);
    return () => { for (const o of off) o.visible = true; };
  }

  // ---- the frame on the screen ----
  let F = { x: 0, y: 0, w: 1, h: 1 };
  function fit() {
    const v = renderer.domElement.getBoundingClientRect(), left = innerWidth > 760 ? 284 : 12, W = innerWidth - left - 24, H = innerHeight - 48, w = Math.max(120, Math.min(W, H * RATIO)), h = w / RATIO, x = left + 12 + (W - w) / 2, y = 24 + (H - h) / 2;
    Object.assign(frame.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' }); F = { x: x - v.left, y: y - v.top, w, h, vw: v.width, vh: v.height }; const d = Math.min(2, devicePixelRatio || 1); ink.width = Math.round(w * d); ink.height = Math.round(h * d); seenAt = ''; kick();
  }
  const cam = new THREE.PerspectiveCamera();
  function shotNow() {                                                         // the camera of the part inside the frame
    cam.copy(camera, false); cam.setViewOffset(F.vw, F.vh, F.x, F.y, F.w, F.h); cam.updateProjectionMatrix(); camera.updateMatrixWorld(); cam.matrixWorld.copy(camera.matrixWorld); const V = camera.matrixWorld.clone().invert();
    return { P: [...cam.projectionMatrix.elements], W: [...camera.matrixWorld.elements], V: [...V.elements], o: [T.cx, T.cy, T.z0, vex] };
  }
  // Station marks for a view, with names that stay clear of each other. A name that was moved keeps its place beside its station.
  const NAME = { ...LOOK, c: BLUE, b: 'boxed', e: 'white', s: 0 };
  function stations(shot, W, H, g, others = []) {                              // others: marks whose labels and tips the names stay clear of
    const u = Math.max(W, H) / 1000, inn = []; let away = 0, more = 0;
    for (const l of L) if (l.on) for (const p of l.pts) {
      if (cur.gone.includes(p.id) || inn.some(i => i.id === p.id)) continue; const z = heightAt(p.E, p.N); if (!(z === z)) continue; const at = toPicture(shot, [p.E, p.N, z]); if (!at || at[0] < .005 || at[0] > .995 || at[1] < .005 || at[1] > .995) continue;
      if (inn.length >= MOST) { more++; continue; } if (hidden(shot, [p.E, p.N, z], height, cell())) { away++; continue; }
      const m = { t: 'sta', ...NAME, ...(cur.names[p.id]?.look), text: cur.names[p.id]?.text || String(p.n).slice(0, 80), id: p.id, pts: [at, at] }; inn.push(m);
    }
    const free = [], took = others.filter(m => m.t === 'call' || m.t === 'text').flatMap(m => { const b = nameSize(g, m, u), p = m.pts.at(-1), t = m.pts[0]; return [[p[0] * W - b.w / 2, p[1] * H - b.h / 2, b.w, b.h], [t[0] * W - 12 * u, t[1] * H - 12 * u, 24 * u, 24 * u]]; }); for (const m of inn) { const b = nameSize(g, m, u), o = cur.names[m.id]?.off; if (o) { m.pts = [m.pts[0], [m.pts[0][0] + o[0], m.pts[0][1] + o[1]]]; took.push([m.pts[1][0] * W - b.w / 2, m.pts[1][1] * H - b.h / 2, b.w, b.h]); } else free.push({ m, x: m.pts[0][0] * W, y: m.pts[0][1] * H, w: b.w, h: b.h }); }
    if (free.length) { const r = stationSize(0, u), done = inn.filter(m => !free.some(f => f.m === m)).map(m => [m.pts[0][0] * W - r, m.pts[0][1] * H - r, 2 * r, 2 * r]); spread(free, W, H, r, free[0].h, [...took, ...done]).forEach((p, i) => { free[i].m.pts = [free[i].m.pts[0], [p[0] / W, p[1] / H]]; }); }
    return { marks: inn, away, more };
  }

  // ---- while the scene moves ----
  let seenAt = '', raf = 0, live = null;
  function tick() {
    raf = requestAnimationFrame(tick); if (!T || stage !== 'move') return; const at = [...camera.matrixWorld.elements.map(v => v.toFixed(4)), vex, T.cx, T.cy, ink.width, L.map(l => l.id + l.on).join()].join(); if (at === seenAt) return; seenAt = at;
    const s = shotNow(), g = ink.getContext('2d'); g.clearRect(0, 0, ink.width, ink.height); const r = follow(ties, s, height, cell()), st = stations(s, ink.width, ink.height, g, r.marks); live = { s, st, r }; draw(g, [...r.marks.filter(m => m.t !== 'blur'), ...st.marks], ink.width, ink.height); say(st, r);
  }
  const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  function say(st, r) { q('.fgNote').textContent = [st.away && `${many(st.away, 'station')} behind the ground, left out.`, st.more && `Only the first ${MOST} stations are drawn.`, r.away.length && `${many(r.away.length, 'mark')} out of this view.`].filter(Boolean).join(' '); }

  // ---- freeze ----
  async function capture() {
    for (let i = 0; i < 40 && (RENDER_BUDGET.settling || STREAM?.fading); i++) { kick(); await new Promise(ok => setTimeout(ok, 50)); }
    const gl = renderer.getContext(), W = Math.min(WIDE, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_VIEWPORT_DIMS)[0]), H = Math.round(W / RATIO), c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); if (!g || gl.isContextLost()) throw new Error('the graphics card is not ready');
    const shot = shotNow(), size = renderer.getSize(new THREE.Vector2()), ratio = renderer.getPixelRatio(), auto = renderer.autoClear, thin = Math.max(1, W / (F.w * ratio)), back = strip(), lines = [], h0 = [scene.onBeforeRender, scene.onAfterRender]; scene.onBeforeRender = scene.onAfterRender = () => {};
    try {
      renderer.setPixelRatio(1); renderer.setSize(W, H, false); cam.position.copy(camera.position); cam.quaternion.copy(camera.quaternion); cam.matrixAutoUpdate = true; cam.layers.set(0); renderer.render(scene, cam);
      // Lines are one pixel wide whatever the size, so they are drawn again around themselves: site and pipeline lines about 0.5 mm wide on paper, contours as thin as on the screen
      { const thinOnes = new Set(contourGroup.children); scene.traverseVisible(o => { if (o.isLine) { lines.push(o); o.layers.enable(thinOnes.has(o) ? 8 : 7); } }); if (lines.length) { renderer.autoClear = false; const bg = scene.background, k = F.w / W; scene.background = null; for (const [layer, r] of [[7, Math.max(thin, W * .0018) / 2], [8, thin / 2]]) { if (r < .7) continue; cam.layers.set(layer); for (const q of r > 1.6 ? [r / 2, r] : [r]) for (let i = 0; i < 8; i++) { cam.setViewOffset(F.vw, F.vh, F.x + Math.cos(i * Math.PI / 4) * q * k, F.y + Math.sin(i * Math.PI / 4) * q * k, F.w, F.h); cam.updateProjectionMatrix(); renderer.render(scene, cam); } } scene.background = bg; } }
      g.drawImage(renderer.domElement, 0, 0);
    } finally { for (const o of lines) { o.layers.disable(7); o.layers.disable(8); } cam.layers.set(0); renderer.autoClear = auto; renderer.setPixelRatio(ratio); renderer.setSize(size.x, size.y); [scene.onBeforeRender, scene.onAfterRender] = h0; back(); kick(); }
    const blob = await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('the browser ran out of memory')), 'image/jpeg', .93)); return { shot, blob, W, H, g };
  }
  async function freeze() {
    if (busy || !T) return; busy = true; const b = q('[data-x=freeze]'); b.disabled = true; b.textContent = 'Freezing…'; await new Promise(ok => setTimeout(ok, 30));
    try {
      const { shot, blob, W, H, g } = await capture(), r = follow(ties, shot, height, cell()), st = stations(shot, W, H, g, r.marks), E = lookFrom(shot), z = heightAt(E[0], E[1]), [lat, lon] = ll(E[0], E[1]);
      const mid = aim(shot), c = $('colour'), img = c.value === 'img';
      cur.shot = shot; cur.away = r.away; cur.marks = [...r.marks, ...st.marks]; cur.at = { E: E[0], N: E[1], z: E[2], lat, lon, dir: bearing(shot), up: Number.isFinite(z) ? E[2] - z : null, vex, epsg: +(T.epsg || WORK_EPSG), target: mid, land: INDEX?.label || (T.isPublic ? 'Canada HRDEM' : ''), colour: c.selectedOptions[0]?.textContent || '', img };
      if (!cur.id) { cur.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6); list.unshift(cur); } cur.t = Date.now(); cur.blob = blob;
      try { await kv.keep(PIC + cur.id, blob); } catch (e) { toast('This browser cannot keep the figure. Save it before you close the page.', 6000); } store(); say(st, r);
      const left = [st.away && `${many(st.away, 'station')} behind the ground left out`, r.away.length && `${many(r.away.length, 'mark')} out of this view`].filter(Boolean).join('. '); if (left) toast(left + '.', 4500);
      await edit();
    } catch (e) { console.error(e); toast('Could not freeze the view: ' + e.message, 5000); }
    finally { busy = false; b.disabled = !T; b.textContent = 'Freeze'; }
  }
  const aim = s => { for (const y of [.5, .6, .7, .8]) { const w = anchor([{ t: 'text', pts: [[.5, y]] }], s, height, cell())[0]; if (w.at) return w.at[0]; } return null; };
  function store() { const { id, title, marks, shot, at, t, gone, names, away } = cur; cur.t = t || Date.now(); kv.keep(KEY + id, { title, marks, shot, at, t: cur.t, gone, names, away: away || [] }).catch(() => {}); }

  // ---- mark up ----
  function took(marks) {                                                       // what was done to stations in the editor is remembered for the next freeze
    const was = cur.marks.filter(m => m.t === 'sta'), now = new Map(marks.filter(m => m.t === 'sta').map(m => [m.id, m]));
    for (const m of was) { const n = now.get(m.id); if (!n) { if (!cur.gone.includes(m.id)) cur.gone.push(m.id); continue; } cur.gone = cur.gone.filter(x => x !== m.id); if (JSON.stringify(n) !== JSON.stringify(m)) { const { t, id, pts, text, ...look } = n; cur.names[m.id] = { text, look, off: [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]] }; } }
    for (const id of now.keys()) cur.gone = cur.gone.filter(x => x !== id); cur.marks = marks; store();
  }
  async function edit() {
    const f = cur; setStage('edit'); const blob = f.blob || await kv.get(PIC + f.id); if (!(blob instanceof Blob)) { toast('The picture of this figure is gone from this browser. Move the view and freeze it again.', 5000); setStage('move'); return; }
    const u = URL.createObjectURL(blob), E = await import('./mark-editor.js?v=2'), near = f.at?.target ? await PHOTOS.namesNear(Object.fromEntries(ll(f.at.target[0], f.at.target[1]).map((v, i) => [['lat', 'lon'][i], v]))) : []; let next = 'move';
    f.marks = clean(f.marks); editor = await E.open({ name: titled(f), src: u, marks: f.marks, near, toast, esc, save: took,
      more: [{ text: 'Move view', title: 'Back to the 3D scene. The marks stay on their ground.', go: () => { next = 'back'; editor.close(); } }, { text: 'PDF page', title: 'Put it on a page with your title block', go: (im, m) => page(im, m) }],
      done: () => { URL.revokeObjectURL(u); editor = null; delete f.blob; if (next === 'back') moveOn(); else close(); } });
  }
  function moveOn() {                                                          // back into the scene, where this view was taken
    const f = cur; if (!T || !f.shot || !sameGround(f)) { reach(f); return; } ties = [...anchor(f.marks.filter(m => m.t !== 'sta'), f.shot, height, cell()), ...(f.away || [])]; setStage('move');
  }
  const sameGround = f => +(T.epsg || WORK_EPSG) === f.at.epsg && inTerrain(...(f.at.target || [f.at.E, f.at.N]));
  async function reach(f) {                                                    // its ground is not loaded: load it, then stand where the picture was taken
    const [e, n] = f.at.target || [f.at.E, f.at.N]; if (!INDEX && !T || +(WORK_EPSG) !== f.at.epsg) { toast('Open the LiDAR of this figure first. Then its view can be moved.', 5000); setStage('move'); cur = idle(); ties = []; return; }
    setStage('move'); if (!await loadArea(e, n, Math.max(+$('radius').value || 300, 200)) || !inTerrain(e, n)) { toast('The ground of this figure could not be loaded.', 4500); cur = idle(); ties = []; return; } toggleBig(false); setMode('orbit'); stand(f); moveOn();
  }
  function stand(f) { const a = f.at, t = a.target || [a.E, a.N, a.z - 10], v = (E, N, z) => new THREE.Vector3(E - T.cx, (z - T.z0) * vex, T.cy - N); camera.position.copy(v(a.E, a.N, a.z)); orbit.target.copy(v(...t)); orbit.update(); camera.updateMatrixWorld(); kick(); }

  // ---- the page ----
  async function page(im, marks) {
    const f = cur, a = f.at, { open } = await import('./figure-page.js?v=1'), far = a.target ? Math.hypot(a.target[0] - a.E, a.target[1] - a.N) : 200, mid = a.target ? ll((a.target[0] + a.E) / 2, (a.target[1] + a.N) / 2) : [a.lat, a.lon], span = [200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000].find(s => s >= far * 2.4) || 20000;
    const lit = a.vex && Math.abs(a.vex - 1) > .01 ? ` Heights stretched ${a.vex} times.` : '';
    open({ image: im, marks, title: f.title, setTitle: t => { f.title = t; store(); }, map: around(a.lat, a.lon, a.dir, span, mid), kv, toast, esc, note: `Not to scale. Looking ${Math.round(a.dir) % 360}°${a.up > 0 ? ` from ${Math.round(a.up)} m above the ground` : ''}.${lit}${a.land ? ` LiDAR: ${a.land}.` : ''}${a.img ? ' Imagery: Esri, Maxar.' : ''}`, back: () => document.getElementById('markUp')?.focus() });
  }
  q('.fgSta').onchange = e => { const i = e.target.dataset.l; if (i === undefined) return; L[i].on = e.target.checked; pick[L[i].id] = e.target.checked; try { localStorage.setItem('sw.figSta', JSON.stringify(pick)); } catch (err) {} seenAt = ''; kick(); };

  // ---- the panel ----
  const titled = f => f.title || `Looking ${['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(f.at.dir / 45) % 8]}`;
  function show() {
    q('.fgSta').innerHTML = L.length ? `<h4>Show as boreholes</h4>${L.map((l, i) => `<label title="${esc(l.name)}"><input type="checkbox" data-l="${i}"${l.on ? ' checked' : ''}><span>${esc(l.name)}</span><small>${l.pts.length}</small></label>`).join('')}` : ''; q('[data-x=freeze]').disabled = !T;
    q('.muHint').textContent = T ? 'Move the scene until it looks right in the frame. Then freeze it to add marks.' : 'Load LiDAR to make a figure of it.';
    q('.fgList').innerHTML = list.length ? `<h4>Saved figures</h4>${list.map(f => `<div class="${f === cur ? 'on' : ''}"><button type="button" data-f="${f.id}" title="Open"><span>${esc(titled(f))}</span><small>${new Date(f.t).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</small></button><button type="button" data-d="${f.id}" aria-label="Delete ${esc(f.title || 'figure')}" title="Delete">✕</button></div>`).join('')}` : '';
  }
  function setStage(s) { stage = s; el.classList.toggle('hidden', s !== 'move'); document.body.classList.toggle('figOn', !!s); if (s === 'move') { L = layers(); show(); fit(); } seenAt = ''; kick(); }
  async function toggle() {
    if (on) return close(); if (document.body.classList.contains('mp-guest')) return toast('Only the host can make figures in a room', 2500); await ready; on = true; if (document.body.classList.contains('bigmap') && T) toggleBig(false); LAYOUT.close?.(); if (T && mode !== 'orbit') setMode('orbit');
    cur = idle(); ties = []; const h0 = [scene.onBeforeRender, scene.onAfterRender]; let back = null; scene.onBeforeRender = () => { if (stage === 'move') { back?.(); back = strip(); } }; scene.onAfterRender = () => { back?.(); back = null; };
    hook = () => { back?.(); [scene.onBeforeRender, scene.onAfterRender] = h0; }; setStage('move'); if (!raf) tick(); $('tFigure').classList.add('open');
  }
  function close() { if (!on) return; on = false; cancelAnimationFrame(raf); raf = 0; hook?.(); hook = null; setStage(''); cur = null; ties = []; $('tFigure').classList.remove('open'); kick(); }
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || busy) return; const { x, f, d } = b.dataset; b.blur(); if (x === 'close') close(); else if (x === 'freeze') freeze();
    else if (f) { cur = list.find(l => l.id === f); cur.gone ||= []; cur.names ||= {}; edit(); }
    else if (d) { const k = list.findIndex(l => l.id === d), was = list[k]; if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Delete?'; b.classList.add('sure'); setTimeout(() => { if (b.isConnected) { b.dataset.sure = ''; b.textContent = '✕'; b.classList.remove('sure'); } }, 3500); return; } list.splice(k, 1); kv.del(KEY + d); kv.del(PIC + d); if (was === cur) { cur = idle(); ties = []; seenAt = ''; } show(); }
  });
  addEventListener('resize', () => { if (stage === 'move') setTimeout(fit, 60); });
  addEventListener('keydown', e => { if (!on) return; if (stage === 'move' && e.key === 'Escape') { close(); e.stopImmediatePropagation(); } else if (document.getElementById('figPage')) return; else if (editor && !e.target.closest?.('#markUp')) { editor.key(e); e.stopImmediatePropagation(); } }, true);

  // ---- a location map around a place, also for photos ----
  function around(lat, lon, dir, span, mid = [lat, lon]) {
    const ky = 111320, kx = ky * Math.cos(lat * Math.PI / 180), r = span * .75, b = [mid[1] - r / kx, mid[0] - r / ky, mid[1] + r / kx, mid[0] + r / ky], lines = [], points = [], out = p => p[0] < b[0] || p[0] > b[2] || p[1] < b[1] || p[1] > b[3];
    for (const s of SITES) { if (siteHidden(s) || lines.length > 300) continue; for (const g of s.geoms) { if (g.type === 'point') continue; const color = siteColor(s) || (g.type === 'line' ? '#e8603c' : '#1f9e92'); if (g.flat && g.near) for (const [i, j] of g.near(b)) lines.push({ color, pts: Array.from({ length: j - i + 1 }, (_, k) => g.at(i + k)) }); else if (g.lonlat.some(p => !out(p)) || g.lonlat.length < 400) lines.push({ color, pts: g.type === 'line' ? g.lonlat : [...g.lonlat, g.lonlat[0]] }); } }
    for (const l of layers()) if (l.on) for (const p of l.pts) { const [a, o] = ll(p.E, p.N); if (!out([o, a]) && points.length < 200) points.push([o, a]); }
    return { lat, lon, dir, span, mid, lines, points };
  }
  return { get on() { return on; }, toggle, close, around, get cur() { return cur; }, get live() { return live; }, get list() { return list; }, get stage() { return stage; } };
})();

export { FIG };
