import 'sw/photos';   // keeps the start-up order: this file runs right after photos.js
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { CREW } from '../crew.js';
import { saveBlob } from '../export-run.js?v=2';
import { $, toast, esc, renderer, scene, camera, orbit, plc, kick, T, mode, vex } from 'sw/core';
import { INDEX } from 'sw/tiles';
import { loadArea, heightAt } from 'sw/load-terrain';
import { ll, utm, map, toggleBig } from 'sw/map';
import { setMode, pick, mouse } from 'sw/view';
import { ME, CREWENV, truck } from 'sw/truck';
import { heli } from 'sw/heli';
import { LAYOUT } from 'sw/layout';
import { MYCREW } from 'sw/tow-crew';

// ======================================================================
//  TAPE: a measuring tape. Click two points on the ground in any view ("Add point" continues as a path), or pull it out in walk mode: it's anchored at your
//  feet, the free end follows you as you walk, T (or the button) pins a point, Esc / Done ends. Readout: slope and
//  horizontal distance, Δh, grade and angle of the last leg, and totals (along the tape, horizontal, on the ground).
// ======================================================================
const TAPE = (() => {
  const pts = [], group = new THREE.Group(); group.renderOrder = 5; scene.add(group);
  let on = false, path = false, live = null, dirty = true, hoverT = 0, down = null;
  const yel = new THREE.MeshBasicMaterial({ color: 0xffd23f }), ghost = new THREE.LineBasicMaterial({ color: 0xffd23f, transparent: true, opacity: .35, depthTest: false });
  const postG = CREW.vox([[0.06, 0.5, 0.06, 0, 0.25, 0, '#ffd23f'], [0.14, 0.04, 0.14, 0, 0.02, 0, '#1f2326']]), cyl = new THREE.CylinderGeometry(1, 1, 1, 6).rotateX(Math.PI / 2);
  const btn = document.createElement('button'); btn.id = 'tapeBtn'; btn.type = 'button'; btn.className = 'gb'; btn.title = 'Measuring tape: click points on the ground, or pull it out and walk (T)';
  btn.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="12" r="6"/><circle cx="9" cy="12" r="1.6"/><path d="M15 15h6v3h-6M17 15v1.5M19 15v1.5"/></svg>';
  $('pinBtn').before(btn);
  const box = document.createElement('div'); box.id = 'tapeBox'; box.className = 'hidden';
  box.innerHTML = `<div class="hd"><b>Tape</b><span id="tpHint"></span></div><div id="tpRead"></div>
    <div class="ft"><button type="button" id="tpAdd">Add point <span class="k">T</span></button><button type="button" id="tpUndo">Undo</button><button type="button" id="tpClr">Clear</button><button type="button" id="tpDone">Done</button></div>`;
  document.body.appendChild(box);
  const walking = () => mode === 'walk' || mode === 'drive' || mode === 'heli';                 // the free end follows me
  function here() {
    let x, z;
    if (mode === 'drive' && truck) { x = truck.pos.x; z = truck.pos.z; } else if (mode === 'heli' && heli) { x = heli.pos.x; z = heli.pos.z; } else { x = camera.position.x; z = camera.position.z; }
    const E = x + T.cx, N = T.cy - z, h = heightAt(E, N); return isFinite(h) ? { E, N, z: h } : null;
  }
  const fromWorld = v => { const E = v.x + T.cx, N = T.cy - v.z, h = heightAt(E, N); return isFinite(h) ? { E, N, z: h } : null; };
  const W = (p, o = 0.12) => new THREE.Vector3(p.E - T.cx, (p.z - T.z0) * vex + o, T.cy - p.N);
  function add(p) { if (!p) return toast('No ground there', 1200); if (pts.length && Math.hypot(p.E - pts.at(-1).E, p.N - pts.at(-1).N) < 0.05) return; pts.push(p); dirty = true; navigator.vibrate?.(8); if (mode === 'walk') MYCREW.ch?.tapeMark?.(); if (!path && pts.length === 2) stop(); kick(); }
  function start() {
    if (!T) return toast('Load an area first', 1400);
    clear(); on = true; path = false; box.classList.remove('hidden'); btn.classList.add('on');
    if (walking()) { add(here()); $('tpHint').textContent = 'walk, then T sets the end'; }
    else $('tpHint').textContent = 'click two points';
    dirty = true; kick();
  }
  function stop() { if (!on) return; on = path = false; live = null; btn.classList.remove('on'); dirty = true; if (pts.length < 2) close(); else $('tpHint').textContent = 'done · T or the tape button starts a new one'; kick(); }
  function close() { clear(); box.classList.add('hidden'); }
  function clear() { pts.length = 0; live = null; dirty = true; }
  btn.onclick = e => { btn.blur(); on ? stop() : start(); };
  // two points finish a measurement; "Add point" carries on from the last one as a path
  $('tpAdd').onclick = e => {
    e.currentTarget.blur();
    if (!on && pts.length < 2) return start();
    path = true;
    if (!on) { on = true; btn.classList.add('on'); $('tpHint').textContent = walking() ? 'walk, T adds a point · Esc ends' : 'click to add points · Esc ends'; dirty = true; kick(); return; }
    add(walking() ? here() : live);
  };
  $('tpUndo').onclick = e => { e.currentTarget.blur(); pts.pop(); dirty = true; kick(); };
  $('tpClr').onclick = e => { e.currentTarget.blur(); const w = on; clear(); if (w && walking()) add(here()); kick(); };
  $('tpDone').onclick = e => { e.currentTarget.blur(); on ? stop() : close(); };
  addEventListener('keydown', e => {
    if (e.target.closest?.('input,textarea,select') || e.repeat) return;
    if (e.code === 'KeyT') { if (document.body.classList.contains('mp')) return; if (!on) start(); else add(walking() ? here() : live); }
    else if (e.key === 'Escape' && on) stop();
    else if (e.key === 'Backspace' && on && pts.length) { pts.pop(); dirty = true; kick(); }
  });
  // point and click: a click (not a drag) on the ground; while the mouse is locked in walk / fly, the crosshair
  const cv = renderer.domElement;
  cv.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY, performance.now()]; });
  document.addEventListener('click', e => {
    if (!on || !T) return;
    const locked = plc.isLocked;
    if (!locked && e.target !== cv) return;
    if (!locked && down && (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6 || performance.now() - down[2] > 500)) return;
    const r = cv.getBoundingClientRect(), v = locked ? pick() : pick(e.clientX - r.left, e.clientY - r.top);
    if (!v) return;
    e.stopImmediatePropagation(); add(fromWorld(v));
  }, true);
  // ---- measure ----
  const leg = (a, b) => { const h = Math.hypot(b.E - a.E, b.N - a.N), dz = b.z - a.z; return { h, d: Math.hypot(h, dz), dz }; };
  function ground(a, b) { const { h } = leg(a, b), n = Math.max(1, Math.ceil(h / 0.5)); let s = 0, z0 = a.z;
    for (let i = 1; i <= n; i++) { const t = i / n, z = heightAt(a.E + (b.E - a.E) * t, a.N + (b.N - a.N) * t), zz = isFinite(z) ? z : z0; s += Math.hypot(h / n, zz - z0); z0 = zz; } return s; }
  const f1 = v => v.toFixed(Math.abs(v) < 100 ? 2 : 1), sg = v => (v >= 0 ? '+' : '−') + f1(Math.abs(v));
  function readout() {
    const all = live ? [...pts, live] : pts;
    if (all.length < 2) { $('tpRead').innerHTML = `<div class="s">${pts.length ? 'Anchored. ' : ''}${on ? (walking() ? 'Walk away from the anchor.' : 'Click a start point.') : ''}</div>`; return; }
    const a = all.at(-2), b = all.at(-1), L = leg(a, b), deg = Math.atan2(L.dz, L.h) * 57.29578;
    let D = 0, H = 0, G = 0; for (let i = 1; i < all.length; i++) { const l = leg(all[i - 1], all[i]); D += l.d; H += l.h; G += ground(all[i - 1], all[i]); }
    $('tpRead').innerHTML = `<div class="big">${f1(L.d)} m</div>
      <div class="g"><span>Horizontal</span><b>${f1(L.h)} m</b><span>Δh</span><b>${sg(L.dz)} m</b><span>Grade</span><b>${L.h > .01 ? sg(L.dz / L.h * 100).replace(/\.\d+$/, '') : '—'} %</b><span>Angle</span><b>${L.h > .01 ? sg(deg).replace(/(\.\d)\d$/, '$1') : '—'}°</b></div>` +
      (all.length > 2 ? `<div class="g tot"><span>Total tape</span><b>${f1(D)} m</b><span>Horizontal</span><b>${f1(H)} m</b><span>On ground</span><b>${f1(G)} m</b><span>Δh start→end</span><b>${sg(all.at(-1).z - all[0].z)} m</b></div>`
        : `<div class="g tot"><span>On ground</span><b>${f1(G)} m</b></div>`);
  }
  // ---- draw: a taut yellow blade between points, a ghost line through the hill where it's hidden, posts and leg labels ----
  const labels = [];
  function draw() {
    for (const o of [...group.children]) { group.remove(o); if (o.geometry && o.geometry !== postG && o.geometry !== cyl) o.geometry.dispose(); }
    labels.forEach(l => l.element.remove()); labels.length = 0;
    if (!T) return;
    const all = live ? [...pts, live] : pts, V = all.map(p => W(p)), sc = Math.max(1, camera.position.distanceTo(V[0] || camera.position) / 60);
    for (const p of pts) { const m = new THREE.Mesh(postG, CREW.bodyMat); m.position.copy(W(p, 0)); m.scale.setScalar(sc); group.add(m); }
    if (V.length > 1) { const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints(V), ghost); ln.renderOrder = 6; group.add(ln); }
    for (let i = 1; i < V.length; i++) {
      const a = V[i - 1], b = V[i], m = new THREE.Mesh(cyl, yel), l = a.distanceTo(b); if (l < 1e-3) continue;
      m.position.copy(a).lerp(b, .5); m.lookAt(b); m.scale.set(.03 * sc, .03 * sc, l); group.add(m);
      const el = document.createElement('div'); el.className = 'tapeL'; el.textContent = f1(leg(all[i - 1], all[i]).d) + ' m';
      const o = new CSS2DObject(el); o.position.copy(m.position); o.position.y += .35 * sc; group.add(o); labels.push(o);
    }
  }
  let lastKey = '';
  function frame() {
    if (!pts.length && !live) { if (group.children.length) draw(); return; }
    if (on && T) {
      if (walking()) live = here();
      else if (!plc.isLocked && mouse && performance.now() - hoverT > 90) { hoverT = performance.now(); const v = pick(mouse[0], mouse[1]); live = v && pts.length ? fromWorld(v) : null; }
      else if (plc.isLocked && performance.now() - hoverT > 90) { hoverT = performance.now(); const v = pick(); live = v && pts.length ? fromWorld(v) : null; }
    }
    const key = vex + (live ? ',' + live.E.toFixed(2) + ',' + live.N.toFixed(2) : '');      // Vert × too: the tape stays on the ground
    if (dirty || key !== lastKey) { dirty = false; lastKey = key; draw(); readout(); }
  }
  return { frame, start, stop, add, get on() { return on; }, get pts() { return pts; }, get live() { return live; }, reset() { on = false; btn.classList.remove('on'); close(); } };
})();
// ======================================================================
//  WALKS: record a real walk in the field with the phone's GPS (kept on the phone, export as GPX), or import a
//  GPX / KML / CSV track, then play it back here: a crew member walks the route at the real pace (or faster) over the
//  LiDAR, the route draped on the ground and on the map, with the camera following.
// ======================================================================
const WALKS = (() => {
  const KEY = 'sw.walks', list = [];
  try { for (const w of JSON.parse(localStorage.getItem(KEY) || '[]')) list.push(w); } catch (e) { }   // prepared (E / N) once the map projection is known, in render()
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(list.filter(w => w.keep).map(w => ({ name: w.name, date: w.date, keep: true, pts: w.pts.map(({ lat, lon, ele, t }) => ({ lat, lon, ele, t })) })))); } catch (e) { toast('Phone storage is full: export the walk as GPX', 3000); } };
  const sec = document.createElement('div'); sec.className = 'sec'; sec.id = 'walksSec';
  sec.innerHTML = `<h3>Walks <span class="k" id="wkN"></span></h3>
    <div class="row"><button id="wkImp">Import route (KML / GPX / CSV)</button></div>
    <div class="stat" id="wkStat">A crew member walks the route.</div><div id="wkList"></div>`;
  ($('p_sites') || document.body).appendChild(sec);
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.gpx,.kml,.csv,.txt'; inp.multiple = true; inp.className = 'hidden'; document.body.appendChild(inp);
  // ---- geometry ----
  function prep(w) {                                          // E/N in the working CRS, cumulative time (s) and distance
    const P = w.pts; let d = 0;
    for (let i = 0; i < P.length; i++) { const p = P[i]; [p.E, p.N] = utm(p.lat, p.lon); if (i) d += Math.hypot(p.E - P[i - 1].E, p.N - P[i - 1].N); p.d = d; }
    if (!P.every(p => isFinite(p.t)) || P.at(-1).t - P[0].t <= 0) P.forEach(p => { p.t = p.d / 1.2 * 1000; });   // no timing: a steady 1.2 m/s
    const t0 = P[0].t; P.forEach(p => { p.s = (p.t - t0) / 1000; });
    w.len = d; w.dur = P.at(-1).s; return w;
  }
  const fmtT = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
  const fmtD = d => d < 1000 ? d.toFixed(0) + ' m' : (d / 1000).toFixed(2) + ' km';
  function render() {
    $('wkN').textContent = list.length ? `(${list.length})` : '';
    $('wkList').innerHTML = list.map((w, i) => `<div class="pn" data-i="${i}"><i style="background:#9be15d"></i><div class="t"><div><b>${esc(w.name)}</b></div>
      <div class="s">${fmtD(w.len)} · ${fmtT(w.dur)} · ${w.pts.length} pts${w.date ? ' · ' + esc(w.date) : ''}</div></div>
      <button type="button" data-a="play" title="Play this walk over the LiDAR">▶</button><button type="button" data-a="gpx" title="Export GPX">GPX</button><button type="button" data-a="del" title="Remove">✕</button></div>`).join('');
  }
  function addWalk(w, keep) { if (!w.pts || w.pts.length < 2) return toast(`${w.name}: needs at least 2 points`, 2000); w.keep = !!keep; list.unshift(prep(w)); persist(); render(); return w; }
  function drape(pts, step = 1) {                            // E/N points → world points following the ground
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[i + 1]; const n = b ? Math.max(1, Math.ceil(Math.hypot(b.E - a.E, b.N - a.N) / step)) : 1;
      for (let k = 0; k < n; k++) { const f = k / n, E = b ? a.E + (b.E - a.E) * f : a.E, N = b ? a.N + (b.N - a.N) * f : a.N, z = heightAt(E, N);
        out.push(new THREE.Vector3(E - T.cx, ((isFinite(z) ? z : T.z0) - T.z0) * vex + .15, T.cy - N)); }
    }
    return out;
  }
  // ---- import ----
  $('wkImp').onclick = e => { e.currentTarget.blur(); inp.click(); };
  inp.onchange = async e => { for (const f of e.target.files) { try { const w = parse(f.name, await f.text()); if (w) { addWalk(w, true); toast(`Imported ${w.name} · ${fmtD(w.len)}`, 2000); } } catch (err) { toast(`${f.name}: ${err.message}`, 3500); } } e.target.value = ''; };
  function parse(name, txt) {
    const base = name.replace(/\.[^.]+$/, '');
    if (/\.gpx$/i.test(name) || /<gpx[\s>]/.test(txt)) {
      const x = new DOMParser().parseFromString(txt, 'application/xml'), pts = [...x.querySelectorAll('trkpt, rtept')].map(n => ({ lat: +n.getAttribute('lat'), lon: +n.getAttribute('lon'),
        ele: n.querySelector('ele') ? +n.querySelector('ele').textContent : null, t: n.querySelector('time') ? Date.parse(n.querySelector('time').textContent) : NaN }));
      return { name: x.querySelector('trk > name, metadata > name')?.textContent || base, pts, date: pts[0] && isFinite(pts[0].t) ? new Date(pts[0].t).toISOString().slice(0, 10) : '' };
    }
    if (/\.kml$/i.test(name) || /<kml[\s>]/.test(txt)) {
      const x = new DOMParser().parseFromString(txt, 'application/xml'), tr = x.getElementsByTagName('gx:Track')[0];
      let pts = [];
      if (tr) { const wh = [...tr.getElementsByTagName('when')].map(n => Date.parse(n.textContent)), co = [...tr.getElementsByTagName('gx:coord')].map(n => n.textContent.trim().split(/\s+/).map(Number));
        pts = co.map((c, i) => ({ lon: c[0], lat: c[1], ele: c[2], t: wh[i] })); }
      else { const ls = [...x.getElementsByTagName('LineString')].map(l => l.getElementsByTagName('coordinates')[0]?.textContent || '').sort((a, b) => b.length - a.length)[0] || '';
        pts = ls.trim().split(/\s+/).map(c => c.split(',').map(Number)).filter(c => isFinite(c[0]) && isFinite(c[1])).map(c => ({ lon: c[0], lat: c[1], ele: c[2], t: NaN })); }
      return { name: x.getElementsByTagName('name')[0]?.textContent || base, pts, date: '' };
    }
    // CSV: a header with lat / lon (or easting / northing in the working CRS), optional time
    const rows = txt.split(/\r?\n/).filter(l => l.trim()).map(l => l.split(/[,;\t]/).map(v => v.trim().replace(/^"|"$/g, '')));
    const h = rows.shift().map(v => v.toLowerCase()), col = re => h.findIndex(v => re.test(v));
    const la = col(/^lat/), lo = col(/^(lon|lng|long)/), ee = col(/^(e|east|easting|x)$/), nn = col(/^(n|north|northing|y)$/), ti = col(/time|date/), el = col(/^(ele|elev|alt|z)/);
    if (!((la >= 0 && lo >= 0) || (ee >= 0 && nn >= 0))) throw new Error('needs lat/lon or easting/northing columns');
    const pts = rows.map(r => { let lat = +r[la], lon = +r[lo]; if (!(la >= 0 && lo >= 0)) [lat, lon] = ll(+r[ee], +r[nn]); return { lat, lon, ele: el >= 0 ? +r[el] : null, t: ti >= 0 ? Date.parse(r[ti]) : NaN }; }).filter(p => isFinite(p.lat) && isFinite(p.lon));
    return { name: base, pts, date: '' };
  }
  function gpx(w) {
    const xe = t => String(t).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="SlopeWalk" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${xe(w.name)}</name><trkseg>\n` +
      w.pts.map(p => `<trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">${isFinite(p.ele) && p.ele != null ? `<ele>${(+p.ele).toFixed(1)}</ele>` : ''}${isFinite(p.t) && p.t > 1e11 ? `<time>${new Date(p.t).toISOString()}</time>` : ''}</trkpt>`).join('\n') + '\n</trkseg></trk></gpx>\n';
  }
  $('wkList').addEventListener('click', e => {
    const r = e.target.closest('.pn'), b = e.target.closest('button'); if (!r || !b) return; b.blur(); const w = list[+r.dataset.i]; if (!w) return;
    if (b.dataset.a === 'play') play(w);
    if (b.dataset.a === 'gpx') saveBlob(new Blob([gpx(w)], { type: 'application/gpx+xml' }), (w.name.replace(/[^\w.\- ]+/g, '_') || 'route') + '.gpx');
    if (b.dataset.a === 'del' && confirm(`Remove ${w.name}?`)) { if (P && P.w === w) stop(); list.splice(list.indexOf(w), 1); persist(); render(); }
  });
  // ---- playback ----
  const bar = document.createElement('div'); bar.id = 'wkBar'; bar.className = 'hidden';
  bar.innerHTML = `<button type="button" id="wbPlay" title="Play / pause">❚❚</button><span id="wbName"></span>
    <select id="wbSpd" title="Speed"><option value="1" selected>1×</option><option value="2">2×</option><option value="5">5×</option><option value="10">10×</option></select><button type="button" id="wbX" title="Stop">✕</button>`;
  document.body.appendChild(bar);
  let P = null;                                               // { w, s, playing, ch, line, mk, follow, last }
  const lineMat = new THREE.LineBasicMaterial({ color: 0x9be15d, transparent: true, opacity: .95 }), lineGhost = new THREE.LineBasicMaterial({ color: 0x9be15d, transparent: true, opacity: .3, depthTest: false });
  async function play(w) {
    stop();
    const P0 = w.pts, xs = P0.map(p => p.E), ys = P0.map(p => p.N), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const inT = () => T && x0 > T.x0 && x1 < T.x1 && y0 > T.y0 && y1 < T.y1;
    if (!inT()) {
      if (!INDEX) return toast('Open the LiDAR folder for this site first', 2400);
      const R = Math.min(1500, Math.max(250, Math.max(x1 - x0, y1 - y0) / 2 + 80));
      if (!(await loadArea((x0 + x1) / 2, (y0 + y1) / 2, R, true))) return;
      if (!T) return;
    }
    if (document.body.classList.contains('bigmap')) toggleBig(false);
    LAYOUT.close?.();
    if (!CREW.makeCharacter) await CREW.loadActors();
    stop();                                                   // a second click on play while that loaded
    P = { w, vex, s: 0, playing: true, follow: true, ch: CREW.makeCharacter({ hat: '#9be15d', seed: 31, body: ME.b, gear: 'none', outfit: CREWENV.outfit }) };
    scene.add(P.ch.root);
    const V = drape(P0, 1.5);
    P.line = new THREE.Group(); const g = new THREE.BufferGeometry().setFromPoints(V); P.line.add(new THREE.Line(g, lineMat), new THREE.Line(g, lineGhost)); scene.add(P.line);
    P.mk = L.polyline(P0.map(p => [p.lat, p.lon]), { color: '#9be15d', weight: 3, opacity: .9 }).addTo(map);
    $('wbName').textContent = w.name; bar.classList.remove('hidden'); $('wbPlay').textContent = '❚❚';
    setMode('orbit');
    const p = at(0); orbit.target.set(p.x, p.y, p.z); camera.position.set(p.x - 18, p.y + 16, p.z + 22); orbit.update();
    kick();
  }
  function stop() {
    if (!P) return; scene.remove(P.ch.root); P.ch.dispose?.(); scene.remove(P.line); P.line.children[0].geometry.dispose(); map.removeLayer(P.mk); P = null; bar.classList.add('hidden'); kick();
  }
  const tmp = new THREE.Vector3(), prev = new THREE.Vector3();
  function at(sec) {                                        // position on the route at time sec (world), with heading
    const A = P.w.pts; let lo = 0, hi = A.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (A[m].s <= sec) lo = m; else hi = m; }
    const a = A[lo], b = A[hi], f = b.s > a.s ? Math.min(1, Math.max(0, (sec - a.s) / (b.s - a.s))) : 0, E = a.E + (b.E - a.E) * f, N = a.N + (b.N - a.N) * f, z = heightAt(E, N);
    tmp.set(E - T.cx, ((isFinite(z) ? z : T.z0) - T.z0) * vex, T.cy - N); tmp.yaw = Math.atan2(b.E - a.E, b.N - a.N); tmp.v = b.s > a.s ? Math.hypot(b.E - a.E, b.N - a.N) / (b.s - a.s) : 0; return tmp;
  }
  $('wbPlay').onclick = e => { e.currentTarget.blur(); if (!P) return; if (P.s >= P.w.dur) P.s = 0; P.playing = !P.playing; $('wbPlay').textContent = P.playing ? '❚❚' : '▶'; kick(); };
  $('wbX').onclick = e => { e.currentTarget.blur(); stop(); };
  function frame(dt) {
    if (!P || !T) return;
    P.line.scale.y = vex / P.vex;
    const spd = +$('wbSpd').value;
    if (P.playing) { P.s = Math.min(P.w.dur, P.s + dt * spd); if (P.s >= P.w.dur) { P.playing = false; $('wbPlay').textContent = '▶'; } }
    const p = at(P.s), r = P.ch.root;
    prev.copy(r.position); r.position.copy(p);
    let dy = -p.yaw - r.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); if (p.v > 0.05) r.rotation.y += dy * Math.min(1, dt * 8);   // body forward is −Z; the route's yaw is from north
    P.ch.update(dt, { speed: P.playing ? Math.min(6, p.v * spd ** 0.5) : 0, action: 'idle' });
    if (P.follow && mode === 'orbit') { tmp.copy(p).sub(orbit.target); orbit.target.add(tmp); camera.position.add(tmp); }
    if (P.playing) kick();
  }
  list.forEach(prep); render();
  return { frame, play, stop, parse, addWalk, gpx, get list() { return list; }, get playing() { return P; } };
})();

export { TAPE, WALKS };
