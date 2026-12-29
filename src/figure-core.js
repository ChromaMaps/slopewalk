import * as THREE from 'three';
import { $, WORK_EPSG, defineEPSG, toast, esc, kv, renderer, scene, camera, overlay, orbit, kick, T, mesh, mode, vex } from 'sw/core';
import { INDEX } from 'sw/tiles';
import { heightAt, inTerrain, loadArea } from 'sw/load-terrain';
import { CHG } from 'sw/change';
import { SITES, SETS, siteHidden, siteColor, groupSites, geoBox } from 'sw/sites-3d';
import { ll, utm, map, toggleBig } from 'sw/map';
import { setMode } from 'sw/view';
import { contourGroup } from 'sw/terrain-mesh';
import { STREAM } from 'sw/autoload';
import { RENDER_BUDGET } from 'sw/loop';
import { LAYOUT } from 'sw/layout';
import { PHOTOS } from 'sw/photos';
import { INSTR } from 'sw/instruments';
import { LMAP, AB_INFRA, PROF2D } from 'sw/controls-ui';
import { LOOK, clean, draw, nameSize, stationSize, photoSize, unit } from './marks.js?v=6';
import { anchor, follow, toPicture, toGround, hidden, spread, bearing, lookFrom, sheetOf, pictureOf, SMALLEST, PAPERS, MARGINS, setSlide } from './figure-geom.js?v=6';
import { VEX, REACH, along, heightOn, depthOf, plot, drawSection, crossingsOf, spotOn, bends, check, bestBase, pipeTop } from './figure-section.js?v=2';

// ======================================================================
//  FIGURES from the 3D view or the 2D map. Move it inside a frame, freeze it, mark it up, put it on a page.
//  A frozen 2D map is not a picture of the screen: it is drawn again at the detail of the page, to scale, by the PDF map maker.
//  While the scene moves, marks stay on their ground (src/figure-geom.js) and stations show as borehole symbols instead of
//  3D models. A section comes from the profile on the 2D map; it is drawn, not photographed, and its frame shows the drawing itself.
//  The frame is the picture on the paper: its edges can be dragged, and the panel sets the paper and its margins.
//  A frozen view is a picture plus the camera it was taken with; both are kept in this browser.
// ======================================================================
const FIG = (() => {
  const KEY = 'fig:', PIC = 'figpic:', BLUE = '#1f6fb8', MOST = 150, PT = .0254 / 72;
  const el = document.createElement('div'); el.id = 'figBar'; el.className = 'hidden'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Figure from the 3D view');
  el.innerHTML = `<div class="muSide"><div class="fgHd"><b>Figure</b><button type="button" data-x="close" aria-label="Close">✕</button></div><p class="muHint">Move the scene until it looks right in the frame. Then freeze it to add marks.</p>
      <div class="fgViewSeg" role="group" aria-label="View mode"></div>
      <button type="button" class="gb fgGo" data-x="freeze">Freeze</button><label class="fgScale hidden" for="fgScale"><span>Page scale</span><select id="fgScale"></select></label><div class="fgMore"></div><div class="fgPaper"></div><div class="fgSta"></div><p class="fgNote" role="status"></p><div class="fgList"></div></div><div class="fgBack"></div><div class="fgSheet"></div><div class="fgFrame"><canvas></canvas>${['l', 'r', 't', 'b', 'lt', 'rt', 'lb', 'rb'].map(e => `<i data-e="${e}"></i>`).join('')}</div>`;
  document.body.appendChild(el); const q = s => el.querySelector(s), frame = q('.fgFrame'), ink = frame.firstChild;
  let on = false, flat = false, sec = null, stage = '', cur = null, ties = [], list = [], editor = null, busy = false, hook = null;
  const idle = () => ({ id: '', title: '', no: '', marks: [], shot: null, gone: [], names: {} });      // names: where a name was moved to, from its station. gone: stations taken off this figure
  const read = () => kv.startsWith(KEY).then(m => { list = [...m].map(([id, f]) => (cur?.id === id ? cur : { id, ...f })).filter(f => (f.shot || f.kind === 'photo' || f.kind === 'grid4' || f.kind === 'blank') && Array.isArray(f.marks)).sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9) || a.t - b.t); }); const ready = read();
  const number = f => f.no || String(list.indexOf(f) + 1 || list.length + 1);

  // ---- the paper, and the size of the picture on it in points ----
  const PAPER = 'sw.figPaper'; let P = { paper: 'letter-l', m: 24, w: null, h: null };
  function paper(p) { if (p) try { localStorage.setItem(PAPER, JSON.stringify({ paper: p.paper, m: p.m })); } catch (e) {} let s = null; try { s = JSON.parse(localStorage.getItem(PAPER)); } catch (e) {} return { paper: 'letter-l', m: 24, ...s, w: null, h: null }; }
  const size = () => pictureOf(P), big = () => 744 / Math.max(...size()), sizeOf = f => f.pic || [744, 476];      // big: how much larger marks are drawn, so that they have one size on every paper
  function resize(p) {                                                         // what is said beside a mark keeps its distance on the paper
    const [a, b] = size(); P = p; const [c, d] = size(), kx = a / c, ky = b / d; if (kx === 1 && ky === 1) return;
    ties = ties.map(t => t.off ? { ...t, off: t.off.map(o => [o[0] * kx, o[1] * ky]) } : t);
  }
  const nameK = () => { const [a, b] = sizeOf(cur), [c, d] = size(); return [a / c, b / d]; };                      // names that were moved are kept for the size that was frozen last
  const cell = () => T?.cell || 1, height = (E, N) => heightAt(E, N);

  // ---- stations: the instruments, and point layers that hold boreholes or instruments ----
  const HOLE = /^\s*(?:BH|TH|SI|SAA|VW|VWP|PZ|MW|SP|DH|CPT|WL|TP|GT|SAAV?)[-_ ]?\d/i, WORD = /borehole|inclinometer|piezometer|standpipe|instrument|monitoring well/i;
  let pick = {}; try { pick = JSON.parse(localStorage.getItem('sw.figSta')) || {}; } catch (e) {}
  function layers() {
    const out = []; if (INSTR.stations.length && INSTR.visible) out.push({ id: 'instr', name: INSTR.name || 'Instruments', on: pick.instr !== false, pts: INSTR.stations.map(o => ({ id: 'i:' + o.items[0].n + '|' + o.lat.toFixed(5), n: [...new Set(o.items.map(x => x.n))].join(', '), E: o.E, N: o.N })) });
    const by = groupSites();
    for (const k of SETS) { const l = (by.get(k.id) || []).filter(s => s.kind === 'point' && !siteHidden(s)); if (!l.length) continue; const few = l.slice(0, 200), like = WORD.test(k.name) || few.filter(s => HOLE.test(s.name) || WORD.test(s.name)).length > few.length / 2, key = 'k:' + k.name; out.push({ id: key, set: k.id, name: k.name, on: pick[key] ?? like, pts: l.map(s => ({ id: `s:${k.name}|${s.name}|${Math.round(s.E)}|${Math.round(s.N)}`, n: s.name, E: s.E, N: s.N, depth: depthOf(s.data) })) }); }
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

  // ---- the frame on the screen (centered; drag anywhere on screen to pan map / orbit 3D, drag edges to resize) ----
  let F = { x: 0, y: 0, w: 1, h: 1 };
  function fit() {
    const v = (flat ? map.getContainer() : renderer.domElement).getBoundingClientRect(), left = innerWidth > 760 ? 284 : 12, W = innerWidth - left - 24, H = innerHeight - 48, full = sheetOf(P).F, k = Math.max(.15, Math.min(W / full.w, H / full.h)), [pw, ph] = size(), w = pw * k, h = ph * k, x = left + 12 + (W - w) / 2, y = 24 + (H - h) / 2;
    Object.assign(frame.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    Object.assign(q('.fgSheet').style, { left: left + 12 + (W - full.w * k) / 2 + 'px', top: 24 + (H - full.h * k) / 2 + 'px', width: full.w * k + 'px', height: full.h * k + 'px' });
    q('.fgSheet').classList.toggle('hidden', pw > full.w - 1 && ph > full.h - 1);
    q('.fgFull')?.classList.toggle('hidden', !P.w && !P.h);
    F = { k, x: x - v.left, y: y - v.top, w, h, vw: v.width, vh: v.height }; const d = Math.min(2, devicePixelRatio || 1); ink.width = Math.round(w * d); ink.height = Math.round(h * d); seenAt = ''; kick();
  }
  const cam = new THREE.PerspectiveCamera();
  function shotNow() {                                                         // the camera of the part inside the frame
    cam.copy(camera, false); cam.setViewOffset(F.vw, F.vh, F.x, F.y, F.w, F.h); cam.updateProjectionMatrix(); camera.updateMatrixWorld(); cam.matrixWorld.copy(camera.matrixWorld); const V = camera.matrixWorld.clone().invert();
    return { P: [...cam.projectionMatrix.elements], W: [...camera.matrixWorld.elements], V: [...V.elements], o: [T.cx, T.cy, T.z0, vex] };
  }
  // Station marks for a view, with names that stay clear of each other. A name that was moved keeps its place beside its station.
  const NAME = { ...LOOK, c: BLUE, b: 'boxed', e: 'white', s: 0 };
  function stations(shot, W, H, g, others = [], busy = []) {                              // others: marks whose labels and tips the names stay clear of
    const u = Math.max(W, H) / 1000 * unit.k, nk = nameK(), inn = []; let away = 0, more = 0;
    for (const l of L) if (l.on) for (const p of l.pts) {
      if (cur.gone.includes(p.id) || inn.some(i => i.id === p.id)) continue; const near = sec && onLine(p); if (sec && !near) continue; const z = sec ? near.z : flat ? 0 : heightAt(p.E, p.N); if (!(z === z)) continue; const [E, N] = near ? near.at : flat && shot.epsg !== +WORK_EPSG ? grid(shot.epsg).forward(ll(p.E, p.N).reverse()) : [p.E, p.N], at = toPicture(shot, [E, N, z]); if (!at || at[0] < .005 || at[0] > .995 || at[1] < .005 || at[1] > .995) continue;
      if (inn.length >= MOST) { more++; continue; } if (hidden(shot, [E, N, z], height, cell())) { away++; continue; }
      const m = { t: 'sta', ...NAME, ...(cur.names[p.id]?.look), text: cur.names[p.id]?.text || String(p.n).slice(0, 80), id: p.id, pts: [at, at] }; inn.push(m);
    }
    const free = [], took = others.filter(m => m.t === 'call' || m.t === 'text' || m.t === 'pho').flatMap(m => { if (m.t === 'pho') { const r = photoSize(m.s, u); return [[m.pts[0][0] * W - r, m.pts[0][1] * H - r, 2 * r, 2 * r]]; } const b = nameSize(g, m, u), p = m.pts.at(-1), t = m.pts[0]; return [[p[0] * W - b.w / 2, p[1] * H - b.h / 2, b.w, b.h], [t[0] * W - 12 * u, t[1] * H - 12 * u, 24 * u, 24 * u]]; }); for (const m of inn) { const b = nameSize(g, m, u), o = cur.names[m.id]?.off; if (o) { m.pts = [m.pts[0], [m.pts[0][0] + o[0] * nk[0], m.pts[0][1] + o[1] * nk[1]]]; took.push([m.pts[1][0] * W - b.w / 2, m.pts[1][1] * H - b.h / 2, b.w, b.h]); } else free.push({ m, x: m.pts[0][0] * W, y: m.pts[0][1] * H, w: b.w, h: b.h }); }
    if (free.length) { took.push(...busy.map(b => b.map((v, i) => v * W / size()[0]))); const r = stationSize(0, u), done = inn.filter(m => !free.some(f => f.m === m)).map(m => [m.pts[0][0] * W - r, m.pts[0][1] * H - r, 2 * r, 2 * r]); spread(free, W, H, r, free[0].h, [...took, ...done]).forEach((p, i) => { free[i].m.pts = [free[i].m.pts[0], [p[0] / W, p[1] / H]]; }); }
    return { marks: inn, away, more };
  }

  // ---- photos on the 2D map: a badge where each was taken and an arrow to where it looks ----
  const RED = '#d92d20', auto = m => m.t === 'sta' || m.t === 'pho'; let showPho = null; try { showPho = localStorage.getItem('sw.figPho'); } catch (e) {}      // auto: marks that are made again for each view
  const phoList = () => list.filter(f => f.kind === 'photo' && f.at.lat !== null), phoAll = () => PHOTOS.list.filter(p => PHOTOS.located(p) && !PHOTOS.hidden(p)), phoMode = () => showPho === 'all' && phoAll().length ? 'all' : showPho === 'off' ? 'off' : phoList().length ? 'list' : 'off';
  const letters = n => n < 26 ? String.fromCharCode(97 + n) : letters(Math.floor(n / 26) - 1) + letters(n % 26);
  function photos(shot, W, H) {
    const how = phoMode(); if (how === 'off' || sec || !flat) return []; const f = grid(shot.epsg), u = Math.max(W, H) / 1000 * unit.k, r = photoSize(1, u), out = [], [kx, ky] = nameK(); let n = 0;
    for (const p of how === 'all' ? phoAll().map(p => ({ id: `p:${p.name}|${p.lat.toFixed(6)}|${p.lon.toFixed(6)}`, lat: p.lat, lon: p.lon, dir: p.dir })) : phoList().map(l => ({ id: 'f:' + l.id, lat: l.at.lat, lon: l.at.lon, dir: l.at.dir ?? NaN, text: number(l) }))) {
      const to = (la, lo) => { const q = toPicture(shot, [...f.forward([lo, la]), 0]); return [q[0] * W, q[1] * H]; }, a = to(p.lat, p.lon); if (a[0] < 0 || a[1] < 0 || a[0] > W || a[1] > H || out.length >= 80) continue; const text = p.text || letters(n++); if (cur.gone.includes(p.id)) continue;
      const own = cur.names[p.id]; let d = null; if (own?.off) d = [own.off[0] * kx * W, own.off[1] * ky * H]; else if (Number.isFinite(p.dir)) { const t = p.dir * Math.PI / 180, b = to(p.lat + 50 * Math.cos(t) / 111320, p.lon + 50 * Math.sin(t) / (111320 * Math.cos(p.lat * Math.PI / 180))), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; d = [(b[0] - a[0]) / l * 34 * u, (b[1] - a[1]) / l * 34 * u]; }
      const l = d ? Math.hypot(...d) || 1 : 1, [vx, vy] = d ? [d[0] / l, d[1] / l] : [1, 0], free = q => !out.some(m => Math.hypot(m.pts[0][0] * W - q[0], m.pts[0][1] * H - q[1]) < 2.2 * r), at = [[0, 0], ...[1, 2, 3].flatMap(k => [[k, 0], [0, k], [0, -k], [-k, 0], [k, k], [k, -k]])].map(([p, q]) => [a[0] + (vx * p - vy * q) * 2.3 * r, a[1] + (vy * p + vx * q) * 2.3 * r]).find(free) || a;      // photos from one spot fan out to where they look
      const e = d ? [at[0] + d[0], at[1] + d[1]] : at; out.push({ t: 'pho', ...LOOK, c: RED, ...own?.look, text, id: p.id, pts: [[at[0] / W, at[1] / H], [e[0] / W, e[1] / H]] });
    }
    return out;
  }
  // A photo of the list keeps the number it has now, also on maps that were frozen before the list was sorted
  const fresh = marks => clean(marks).map(m => { const f = m.t === 'pho' && m.id?.startsWith('f:') && list.find(l => 'f:' + l.id === m.id); return f ? { ...m, text: number(f) } : m; });

  // ---- sections of the list, as lines on the map ----
  const cuts = () => list.filter(l => l.kind === 'sec'), cutLL = s => { const g = grid(s.epsg); return (s.p || [s.a, s.b]).map(p => g.inverse([p[0], p[1]])); };
  function drawCuts(D, to, w, h) { for (const { sec: s } of cuts()) { const L = cutLL(s).map(to), a = L[0], b = L.at(-1), l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l < 4 || !L.some((p, i) => { const q = L[i - 1] || p; return Math.max(p[0], q[0]) > 0 && Math.max(p[1], q[1]) > 0 && Math.min(p[0], q[0]) < w && Math.min(p[1], q[1]) < h; })) continue; const x = (b[0] - a[0]) / l, y = (b[1] - a[1]) / l; for (const [c, k] of [['#ffffff', 3.2], ['#14191d', 1.4]]) D.poly([L], { stroke: c, lw: k }); for (const [p, e, t] of [[a, -1, s.letter], [b, 1, s.letter + "'"]]) { const q = [p[0] + x * e * 9, p[1] + y * e * 9]; D.circle(...q, 8, { fill: '#ffffff', stroke: '#14191d', lw: 1.1 }); D.text(q[0], q[1] + 3.2, t, { size: 9, bold: true, align: 'center', color: '#14191d' }); } } }

  // ---- a section: from the profile on the 2D map ----
  const secGrid = () => sec.epsg === +WORK_EPSG ? p => p : (([g, h]) => p => h.forward(g.inverse(p)))([grid(WORK_EPSG), grid(sec.epsg)]);
  function onLine(p) { const at = secGrid()([p.E, p.N]), [d, o] = along(sec, ...at), z = heightOn(sec, d); return d >= 0 && d <= sec.len && Math.abs(o) <= sec.reach && z === z ? { at, d, o, z, depth: p.depth } : null; }
  function secParts() {
    const holes = []; for (const l of L) if (l.on) for (const p of l.pts) { const o = !cur.gone.includes(p.id) && onLine(p); if (o && holes.length < MOST && !holes.some(h => Math.hypot(h.d - o.d, h.o - o.o) < .05)) holes.push(o); }
    const g = secGrid(), back = sec.epsg === +WORK_EPSG ? p => p : (([a, b]) => p => b.forward(a.inverse(p)))([grid(sec.epsg), grid(WORK_EPSG)]), ends = (sec.p || [sec.a, sec.b]).map(p => back([p[0], p[1]])), low = k => ends.reduce((m, p) => Math.min(m, p[k]), Infinity) - 5, high = k => ends.reduce((m, p) => Math.max(m, p[k]), -Infinity) + 5, box = geoBox(low(0), low(1), high(0), high(1)), paths = [];
    for (const s of SITES) if (!siteHidden(s)) for (const l of s.geoms) if (l.type === 'line' && paths.length < 3000) for (const pts of l.flat ? l.near(box).map(([i, j]) => l.slice(i, j)) : [l.pts]) if (pts?.length > 1) paths.push({ name: s.name && s.name !== '(unnamed)' ? s.name.slice(0, 40) : 'Line', color: siteColor(s) || '#e8603c', pts: pts.map(p => g([p[0], p[1]])) });
    for (const l of AB_INFRA.drawnIn(box)) paths.push({ name: l.kind === 'pipe' ? 'Pipeline, public data' : 'Watercourse', color: l.color, pts: l.pts.map(p => g(utm(p[1], p[0]))) }); return { holes, crossings: crossingsOf(sec, paths) };
  }
  let stripImg = null, stripKey = '', stripBusy = false, stripBad = '';
  const stripOf = Q => Q.strip && [...sec.a, ...sec.b, sec.len].map(v => v.toFixed(1)).join() + '|' + [Q.S, Q.strip.w.toFixed(0), Q.strip.h.toFixed(0), LMAP.on ? $('colour').value + (+$('contours').value || 0) : $('basemap').value].join();
  async function makeStrip(Q, key) {                                           // the map along the line, turned so that the line runs from left to right
    if (stripBusy || !Q.strip || stripKey === key || stripBad === key) return; stripBusy = true; const s = sec;
    try {
      if (s.strip && (s.strip.key === key || !INDEX && LMAP.on)) { const im = new Image(); im.src = s.strip.url; await im.decode(); if (s.strip.key === key) stripImg = im; else { const c = document.createElement('canvas'), g = c.getContext('2d'); c.width = im.naturalWidth; c.height = Math.max(1, Math.round(c.width * Q.strip.h / Q.strip.w)); g.fillStyle = '#e6e6e6'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, (c.height - im.naturalHeight) / 2); stripImg = c; } stripKey = key; return; }      // without the LiDAR, the map that was kept: cut at its sides, never stretched
      const [{ MAKER }, PDF] = await Promise.all([import('./mapmaker-core.js?v=3'), import('./geopdf.js?v=5')]), half = Q.strip.h / 2 * Q.m, ux = (s.b[0] - s.a[0]) / s.len, uy = (s.b[1] - s.a[1]) / s.len, cs = s.p ? s.p.flatMap(p => [[p[0] - half, p[1] - half], [p[0] + half, p[1] + half]]) : [[s.a, 1], [s.a, -1], [s.b, 1], [s.b, -1]].map(([p, k]) => [p[0] + uy * half * k, p[1] - ux * half * k]), x0 = Math.min(...cs.map(p => p[0])), x1 = Math.max(...cs.map(p => p[0])), y0 = Math.min(...cs.map(p => p[1])), y1 = Math.max(...cs.map(p => p[1])), f = grid(s.epsg), [lon, lat] = f.inverse([(x0 + x1) / 2, (y0 + y1) / 2]), k = 3.2, res = Math.max(Q.m / k, Math.sqrt((x1 - x0) * (y1 - y0) / 6e6)), W = Math.max(8, Math.round((x1 - x0) / res)), H = Math.max(8, Math.round((y1 - y0) / res));
      const colour = $('colour').value, back = !LMAP.on ? { topo: 'topo', street: 'street' }[$('basemap').value] || 'sat' : colour === 'slope' ? 'slope' : colour === 'chg' && T?.CH ? 'chg' : 'hill', { cv, credits } = await MAKER.ground({ epsg: s.epsg, f, x0, y1, x1, y0, lat, lon }, W, H, back, { stop: false, waits: new Set() });
      const c = document.createElement('canvas'); c.width = Math.round(Q.strip.w * k); c.height = Math.round(Q.strip.h * k); const g = c.getContext('2d'), q = k / Q.m * (x1 - x0) / W, d = (x0 - s.a[0]) * ux + (y1 - s.a[1]) * uy, o = (x0 - s.a[0]) * uy - (y1 - s.a[1]) * ux; if (s.p) bend(g, cv, s, Q, k, half, [x0, y1, (x1 - x0) / W]); else { g.setTransform(q * ux, q * uy, -q * uy, q * ux, d * k / Q.m, (o + half) * k / Q.m); g.imageSmoothingQuality = 'high'; g.drawImage(cv, 0, 0); g.setTransform(1, 0, 0, 1, 0, 0); }
      const at = p => { const [a, b] = along(s, ...p); return [a / Q.m, (b + half) / Q.m]; }, D = PDF.canvasPen(g, k), box = f.inverse([x0, y0]).concat(f.inverse([x1, y1])); for (const l of around(lat, lon, NaN, Math.hypot(x1 - x0, y1 - y0) * 1.4).lines.concat(AB_INFRA.drawnIn(box))) { const E = l.pts.map(v => f.forward(v)), p = s.p ? E.flatMap((v, i) => { const u = E[i - 1], n = u ? Math.min(400, Math.ceil(Math.hypot(v[0] - u[0], v[1] - u[1]) / 4)) : 1; return Array.from({ length: n }, (_, j) => u ? [u[0] + (v[0] - u[0]) * (j + 1) / n, u[1] + (v[1] - u[1]) * (j + 1) / n] : v); }).filter(v => v[0] > x0 - 9 && v[0] < x1 + 9 && v[1] > y0 - 9 && v[1] < y1 + 9).map(at) : E.map(at), runs = []; if (s.p) p.forEach((v, i) => { if (v[1] < -2 || v[1] > Q.strip.h + 2 || v[0] < 0 || v[0] > Q.strip.w) return; const u = p[i - 1], r = runs.at(-1); if (r && u && r.at(-1) === u && Math.hypot(v[0] - u[0], v[1] - u[1]) < 30) r.push(v); else runs.push([v]); }); else runs.push(p); D.poly(runs, { stroke: '#ffffff', lw: 2.2 }); D.poly(runs, { stroke: l.color, lw: 1.2 }); }
      if (sec !== s) return; s.strip = { key, url: c.toDataURL('image/jpeg', .88) }; s.credits = credits; stripImg = c; stripKey = key;
    } catch (e) { console.warn('Map of the section', e); stripBad = key; } finally { stripBusy = false; seenAt = ''; }
  }
  function bend(g, cv, s, Q, k, half, [x0, y1, res]) {                         // the map along a path, column by column
    const { width: w, height: h } = g.canvas, W = cv.width, H = cv.height, from = cv.getContext('2d').getImageData(0, 0, W, H).data, out = g.createImageData(w, h), to = out.data;
    for (let i = 0; i < w; i++) { const d = (i + .5) / k * Q.m, p = spotOn(s, d), a = spotOn(s, Math.max(0, d - 4)), b = spotOn(s, Math.min(s.len, d + 4)), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l; for (let j = 0; j < h; j++) { const o = (j + .5) / k * Q.m - half, x = (p[0] + uy * o - x0) / res - .5, y = (y1 - p[1] + ux * o) / res - .5, c = Math.floor(x), r = Math.floor(y), n = (j * w + i) * 4; to[n + 3] = 255; if (c < 0 || r < 0 || c > W - 2 || r > H - 2) { to[n] = to[n + 1] = to[n + 2] = 230; continue; } const u = x - c, v = y - r, m = (r * W + c) * 4; for (let e = 0; e < 3; e++) to[n + e] = (from[m + e] * (1 - u) + from[m + 4 + e] * u) * (1 - v) + (from[m + W * 4 + e] * (1 - u) + from[m + W * 4 + 4 + e] * u) * v; } }
    g.putImageData(out, 0, 0);
  }
  function paintSection(g, W, H, wait) {                                       // the drawing on a canvas; its place on the picture comes back
    const p = secParts(), Q = plot(sec, size(), p.holes), [w, h] = size(), key = stripOf(Q), k = W / w; if (key && !wait) makeStrip(Q, key); g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H); g.imageSmoothingQuality = 'high'; Q.busy = drawSection(PEN.canvasPen(g, k), sec, Q, [w, h], { ...p, years: sec.years, strip: stripKey === key && stripImg ? (x, y, a, b) => g.drawImage(stripImg, x * k, y * k, a * k, b * k) : null }); return Q;
  }
  // Immediately build a section / pipe profile figure and jump straight to Preview (skip intermediate Make figure page)
  async function makeSecNow(s) {
    if (busy) return; busy = true;
    try {
      PEN ||= await import('./geopdf.js?v=5');
      sec = s; P = paper(); cur = idle(); L = []; stripImg = null; stripKey = stripBad = '';
      unit.k = big();
      const { shot, blob, W, H, g, at, busy: secBusy } = await captureSec();
      const st = stations(shot, W, H, g, [], secBusy);
      cur.kind = 'sec'; cur.sec = sec; cur.shot = shot; cur.away = []; cur.marks = st.marks; cur.at = at;
      cur.id = newId(); cur.n = (list.at(-1)?.n ?? list.length) + 1; list.push(cur);
      cur.pic = size(); cur.page = { ...P }; cur.t = Date.now(); cur.blob = blob;
      try { await kv.keep(PIC + cur.id, blob); } catch (e) {}
      store();
      const frozenId = cur.id; delete cur.blob; sec = null; stripImg = null; stripKey = stripBad = '';
      busy = false;
      await previewAll(frozenId, { initialView: 'swipe' });
    } catch (e) { console.error(e); toast('Could not make the figure: ' + e.message, 5000); sec = null; }
    finally { busy = false; }
  }
  function secMetaOf(f) {
    if (f.kind !== 'sec' || !f.sec) return null;
    const prevSec = sec; sec = f.sec;
    try {
      const Q = plot(f.sec, sizeOf(f), secParts().holes);
      return {
        S: Q.S, scales: Q.scales, vex: Q.vex, tall: Q.tall, reach: f.sec.reach ?? 25, plan: f.sec.plan !== false,
        low: f.sec.low || 0, pipe: f.sec.pipe ? { ...f.sec.pipe } : null,
        cover: f.sec.cover ? { base: f.sec.cover.base, hasSurvey: f.sec.cover.pts?.some(c => c.gs !== null) } : null,
        pubAll: !!f.sec.pub?.every(Boolean),
        notes: f.sec.pipe ? check(f.sec).notes : [],
      };
    } finally { sec = prevSec; }
  }
  async function updateSecInPreview(id, patch, E) {
    const f = list.find(l => l.id === id); if (!f || f.kind !== 'sec' || !f.sec) return null;
    PEN ||= await import('./geopdf.js?v=5');
    const s = f.sec;
    if (patch.S !== undefined) s.S = +patch.S;
    if (patch.vex !== undefined) s.vex = +patch.vex;
    if (patch.reach !== undefined) s.reach = +patch.reach;
    if (patch.plan !== undefined) s.plan = !!patch.plan;
    if (patch.low !== undefined) s.low = +patch.low;
    if (s.pipe) {
      if (patch.dia !== undefined) s.pipe = { ...s.pipe, dia: Math.max(0, Math.min(3000, +patch.dia || 0)) / 1000 };
      if (patch.ref !== undefined) s.pipe = { ...s.pipe, ref: patch.ref };
    }
    if (s.cover && patch.base !== undefined) s.cover = { ...s.cover, base: patch.base };
    const prevSec = sec, prevCur = cur, prevP = P;
    try {
      sec = s; cur = f; P = { ...paper(), ...f.page }; L = []; stripImg = null; stripKey = stripBad = '';
      unit.k = big();
      const { shot, blob, W, H, g, at, busy: secBusy } = await captureSec();
      const userMarks = clean(f.marks).filter(m => !auto(m));
      const st = stations(shot, W, H, g, userMarks, secBusy);
      f.shot = shot; f.at = at; f.marks = [...userMarks, ...st.marks]; f.t = Date.now();
      await kv.keep(PIC + f.id, blob).catch(() => {});
      await keepOne(f); notify();
      return { o: await loadPayload(f, E), secMeta: secMetaOf(f) };
    } finally { sec = prevSec; cur = prevCur; P = prevP; stripImg = null; stripKey = stripBad = ''; }
  }
  async function section() {
    const ends = PROF2D.ends, pts = PROF2D.points; if (!ends || pts.length < 2) return toast('Draw a profile first', 2200); if (document.body.classList.contains('mp-guest')) return toast('Only the host can make figures in a room', 2500); if (on) close(); await ready;
    const [a, b] = ends, len = Math.hypot(b[0] - a[0], b[1] - a[1]), r = v => Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null, local = !!INDEX, old = pts.some(p => Number.isFinite(p.zOld));
    const s = { a, b, len, epsg: +WORK_EPSG, z: pts.map(p => r(p.zNew)), old: old ? pts.map(p => r(p.zOld)) : null, pub: !local ? pts.map(() => 1) : pts.some(p => p.pub) ? pts.map(p => p.pub ? 1 : 0) : null, S: null, vex: null, reach: 25, plan: true, letter: newLetter(), years: old && CHG.years ? (CHG.sign > 0 ? CHG.years : [CHG.years[1], CHG.years[0]]).map(String) : null, land: INDEX?.label || '', strip: null };
    if (!old) {                                                                // finer than the profile on the screen, from the LiDAR that is loaded
      const n = Math.max(pts.length, Math.min(1500, Math.round(len / .5))), z = [], pub = []; for (let i = 0; i < n; i++) { const t = i / (n - 1), E = a[0] + (b[0] - a[0]) * t, N = a[1] + (b[1] - a[1]) * t; let p = LMAP.sampleAt(E, N), far = !local || !p || p.public; if (!p || !Number.isFinite(p.z) || local && p.public) { p = LMAP.publicAt(E, N) || p; far = true; } const v = p && Number.isFinite(p.z) ? p.z : heightOn(s, t * len); z.push(r(v)); pub.push(far ? 1 : 0); }
      s.z = z; s.pub = pub.some(Boolean) ? pub : null;
    }
    await makeSecNow(s);
  }
  let PEN = null;
  const newLetter = () => { const used = new Set(cuts().map(l => l.sec.letter)); return [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find(l => !used.has(l)) || 'Z'; };

  // ---- a pipe profile: a section along the pipe, from the person's files (src/figure-pipe.js) ----
  async function pipe() {
    if (document.body.classList.contains('mp-guest')) return toast('Only the host can make figures in a room', 2500); await ready; const { askPipe, steps } = await import('./figure-pipe.js?v=1'), { openTable } = await import('./site-file.js?v=4');
    const project = (p, zone) => { const e = zone || +WORK_EPSG; if (e === +WORK_EPSG) return p; const [lon, lat] = grid(e).inverse(p); return utm(lat, lon); };
    const routes = pts => { const out = []; for (const s of SITES) if (!siteHidden(s) && out.length < 12) for (const g of s.geoms) { if (g.type !== 'line') continue; const l = (g.flat ? Array.from({ length: g.near([-180, -90, 180, 90]).at(-1)?.[1] + 1 || 0 }, (_, i) => utm(...g.at(i).slice(0, 2).reverse())) : g.pts || []).map(p => [p[0], p[1]]); if (l.length < 2) continue; const c = pts.filter((_, i) => !(i % Math.ceil(pts.length / 30))).map(p => { let m = Infinity; for (let i = 1; i < l.length; i++) { const x = l[i][0] - l[i - 1][0], y = l[i][1] - l[i - 1][1], t = Math.max(0, Math.min(1, ((p.E - l[i - 1][0]) * x + (p.N - l[i - 1][1]) * y) / (x * x + y * y || 1))); m = Math.min(m, Math.hypot(p.E - l[i - 1][0] - x * t, p.N - l[i - 1][1] - y * t)); } return m; }).sort((a, b) => a - b), near = c[c.length >> 1]; if (near < 40) out.push({ name: s.name || 'Line', pts: l, near }); } return out.sort((a, b) => a.near - b.near); };
    askPipe({ esc, toast, openTable: f => openTable(f, JSZip, true), utm, project, routes, go: async (s, name) => {
      const epsg = +WORK_EPSG, n = Math.max(60, Math.min(2000, Math.round(s.len / .25))), E = s.p.map(p => p[0]), N = s.p.map(p => p[1]), low = l => l.reduce((a, b) => Math.min(a, b)) - 3, high = l => l.reduce((a, b) => Math.max(a, b)) + 3, [x0, x1, y0, y1] = [low(E), high(E), low(N), high(N)], z = Array(n).fill(NaN), at = i => spotOn(s, i / (n - 1) * s.len);
      if (INDEX) {                                                             // the heights of the LiDAR files themselves, whatever the map shows
        const { MAKER } = await import('./mapmaker-core.js?v=3'), f = grid(epsg), [lon, lat] = f.inverse([(x0 + x1) / 2, (y0 + y1) / 2]), res = Math.max(.25, Math.sqrt((x1 - x0) * (y1 - y0) / 6e6)), W = Math.ceil((x1 - x0) / res), H = Math.ceil((y1 - y0) / res), g = await MAKER.ground({ epsg, f, x0, y1, x1: x0 + W * res, y0: y1 - H * res, lat, lon }, W, H, 'hill', { stop: false, waits: new Set() });
        if (g.H) for (let i = 0; i < n; i++) { const p = at(i), x = (p[0] - x0) / res - .5, y = (y1 - p[1]) / res - .5, c = Math.max(0, Math.min(W - 2, Math.floor(x))), r = Math.max(0, Math.min(H - 2, Math.floor(y))), u = x - c, v = y - r, k = r * W + c; z[i] = (g.H[k] * (1 - u) + g.H[k + 1] * u) * (1 - v) + (g.H[k + W] * (1 - u) + g.H[k + W + 1] * u) * v; }
      }
      const pub = z.map(v => v === v ? 0 : 1); if (pub.some(Boolean)) { const miss = z.flatMap((v, i) => v === v ? [] : [i]), every = Math.ceil(miss.length / 260); await LMAP.loadElevation(miss.filter((_, i) => !(i % every)).map(at)); for (const i of miss) { const p = at(i), h = (INDEX ? null : LMAP.sampleAt(...p)) || LMAP.publicAt(...p); z[i] = h && Number.isFinite(h.z) ? h.z : NaN; } }
      if (z.filter(v => v === v).length < 2) throw new Error(INDEX ? 'your LiDAR and the public data have no ground along this pipe' : 'there is no ground along this pipe. Open your LiDAR first');
      const { heights, ...rest } = s, out = { ...rest, epsg, z: z.map(v => v === v ? Math.round(v * 1000) / 1000 : null), old: null, pub: pub.some(Boolean) ? pub : null, S: null, vex: null, reach: 25, plan: true, letter: newLetter(), years: null, land: INDEX?.label || '', strip: null, low: 0, pipe: { z: heights?.length ? steps(heights, s.len, n) : null, ref: 'centre', dia: 0, name } }; if (out.cover) out.cover.base = bestBase(out);
      if (!pipeTop(out)?.some(v => v !== null)) throw new Error('the heights of the pipe and the ground are not in the same place'); if (on) close(); await makeSecNow(out);
    } });
  }

  // ---- the 2D map: grid north up, on the paper to scale ----
  const grid = epsg => { defineEPSG(epsg); return proj4('EPSG:4326', 'EPSG:' + epsg); }, up = v => { const p = 10 ** Math.max(0, Math.floor(Math.log10(v)) - 1); return Math.round(v / p) * p; };
  let want = null;                                                             // a scale that was picked: { S, zoom }
  function flatShot() {
    const c = map.containerPointToLatLng([F.x + F.w / 2, F.y + F.h / 2]), mine = +WORK_EPSG, near = mine % 100 > 0 && mine % 100 < 61 && Math.abs(c.lng - ((mine % 100) * 6 - 183)) < 5 && /^(269|326|29|31)/.test(mine) && proj4.defs('EPSG:' + mine)?.projName === 'utm', zone = Math.max(1, Math.min(60, Math.floor((c.lng + 180) / 6) + 1)), epsg = near ? mine : (c.lat < 0 ? 32700 : zone < 24 ? 26900 : 32600) + zone;
    if (!near && !proj4.defs('EPSG:' + epsg)) proj4.defs('EPSG:' + epsg, `+proj=utm +zone=${zone} +datum=${epsg < 30000 ? 'NAD83' : 'WGS84'}${c.lat < 0 ? ' +south' : ''} +units=m +no_defs`);
    const f = grid(epsg), [E, N] = f.forward([c.lng, c.lat]), a = map.containerPointToLatLng([F.x, F.y + F.h / 2]), b = map.containerPointToLatLng([F.x + F.w, F.y + F.h / 2]), p = f.forward([a.lng, a.lat]), q = f.forward([b.lng, b.lat]), [pw, ph] = size(), now = Math.hypot(q[0] - p[0], q[1] - p[1]) / pw / PT;
    if (want && Math.abs(want.zoom - map.getZoom()) > 1e-6) want = null; const S = want?.S || up(now), w = pw * PT * S, h = ph * PT * S;
    return { F: [E - w / 2, N + h / 2, w, h], epsg, S, now, lat: c.lat, lon: c.lng };
  }
  const onScreen = s => { const f = grid(s.epsg); return { epsg: s.epsg, to: (E, N) => { const [lon, lat] = f.inverse([E, N]), p = map.latLngToContainerPoint([lat, lon]); return [(p.x - F.x) / F.w, (p.y - F.y) / F.h]; } }; };
  const zoomTo = z => { const snap = map.options.zoomSnap; map.options.zoomSnap = 0; try { map.setZoomAround(window.L.point(F.x + F.w / 2, F.y + F.h / 2), Math.max(3, Math.min(23, z)), { animate: false }); } finally { map.options.zoomSnap = snap; } };
  function scaleTo(S) { zoomTo(map.getZoom() + Math.log2(flatShot().now / S)); want = { S, zoom: map.getZoom() }; seenAt = ''; }
  const NICE = [250, 500, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 7500, 10000, 15000, 20000, 25000, 50000, 100000];
  let scaleFor = 0;
  function sayScale(S) { if (S === scaleFor) return; scaleFor = S; const k = q('#fgScale'); if (k) { k.innerHTML = [...new Set([S, ...NICE])].sort((a, b) => a - b).map(v => `<option value="${v}">1:${v.toLocaleString('en-CA')}</option>`).join(''); k.value = S; } }
  // Contours of the page's own LiDAR, on a grid of every fourth dot. Each fifth line is heavier, and some of those say their height.
  function contourLines(g, D, Z, W, H, every, u) {
    const s = 4, nx = Math.floor(W / s), ny = Math.floor(H / s), z = new Float32Array(nx * ny); for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { let t = 0; for (let b = 0; b < s; b++) for (let a = 0; a < s; a++) t += Z[(j * s + b) * W + i * s + a]; z[j * nx + i] = t / s / s; }
    const thin = new Path2D(), bold = new Path2D(), said = new Map(), at = v => (v + .5) * s;
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i, c = [z[k], z[k + 1], z[k + nx + 1], z[k + nx]], lo = Math.min(...c), hi = Math.max(...c); if (!(hi > lo) || (hi - lo) / every > 40) continue;
      for (let n = Math.ceil(lo / every); n * every <= hi; n++) {
        const l = n * every, q = []; for (const [a, b, x, y, dx, dy] of [[c[0], c[1], i, j, 1, 0], [c[1], c[2], i + 1, j, 0, 1], [c[2], c[3], i + 1, j + 1, -1, 0], [c[3], c[0], i, j + 1, 0, -1]]) if (a < l !== b < l) { const f = (l - a) / (b - a); q.push(at(x + dx * f), at(y + dy * f)); }
        const main = n % 5 === 0, p = main ? bold : thin; for (let e = 0; e + 3 < q.length; e += 4) { p.moveTo(q[e], q[e + 1]); p.lineTo(q[e + 2], q[e + 3]); }
        if (main && q.length === 4) { const cell = Math.floor(i / nx * 5) + 5 * Math.floor(j / ny * 3), far = Math.abs(i / nx * 5 % 1 - .5) + Math.abs(j / ny * 3 % 1 - .5); if (!(said.get(cell)?.far <= far)) said.set(cell, { far, l, x: q[0], y: q[1] }); }
      }
    }
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.strokeStyle = 'rgba(74,48,24,.75)'; g.lineCap = 'round'; g.lineWidth = .35 * u; g.stroke(thin); g.lineWidth = .8 * u; g.stroke(bold); g.restore();
    for (const { l, x, y } of said.values()) D.text(x / u, y / u + 2, String(+l.toFixed(1)), { size: 6, align: 'center', color: '#4a3018', halo: '#ffffff' });
  }
  async function captureFlat() {
    const [{ MAKER }, PDF] = await Promise.all([import('./mapmaker-core.js?v=3'), import('./geopdf.js?v=5')]), s = flatShot(), [x0, y1, w, h] = s.F, f = grid(s.epsg), [pw, ph] = size(), pg = { W: pw, H: ph, u: 1, m: 0, foot: 0, map: { x: 0, y: 0, w: pw, h: ph } }, G = { pg, wide: true, epsg: s.epsg, f, m: s.S * PT, x0, y1, x1: x0 + w, y0: y1 - h, E: x0 + w / 2, N: y1 - h / 2, lat: s.lat, lon: s.lon };
    const colour = $('colour').value, back = !LMAP.on ? { topo: 'topo', street: 'street' }[$('basemap').value] || 'sat' : colour === 'slope' ? 'slope' : colour === 'chg' && T?.CH ? 'chg' : 'hill', [W, H] = pixels(), { cv, credits, notes, H: Z } = await MAKER.ground(G, W, H, back, { stop: false, waits: new Set() }), g = cv.getContext('2d'), D = PDF.canvasPen(g, W / pw), feats = MAKER.features(G), sets = drawnAsHoles(), xy = p => { const [e, n] = f.forward(p); return [(e - x0) / G.m, (y1 - n) / G.m]; };
    const every = LMAP.on && Z ? +$('contours').value || 0 : 0; if (every) { contourLines(g, D, Z, W, H, every, W / pw); credits.push(`Contours every ${every} m.`); }
    const cs = [[x0, y1], [x0 + w, y1], [x0, y1 - h], [x0 + w, y1 - h]].map(p => f.inverse(p)), lo = cs.map(p => p[0]), la = cs.map(p => p[1]), pub = AB_INFRA.drawnIn([Math.min(...lo), Math.min(...la), Math.max(...lo), Math.max(...la)]), line = (paths, color, close) => { D.poly(paths, { stroke: '#ffffff', lw: 2.6, close }); D.poly(paths, { stroke: color, lw: 1.5, close }); };
    for (const l of pub) line([l.pts.map(xy)], l.color); for (const o of feats.out) if (o.kind === 'area') line(o.paths, o.color, true); for (const o of feats.out) if (o.kind === 'line') line(o.paths, o.color);
    const dots = feats.out.filter(o => o.kind === 'point' && !sets.has(o.set)), named = dots.filter(o => o.name && o.name !== '(unnamed)').slice(0, 150); for (const o of dots) D.circle(...o.at, 2.8, { fill: o.color, stroke: '#ffffff', lw: .9 });
    spread(named.map(o => ({ x: o.at[0], y: o.at[1], w: PDF.textW(o.name, 7, true) + 2 })), pw, ph, 3, 9).forEach(([x, y], i) => D.text(x, y + 2.5, named[i].name, { size: 7, bold: true, align: 'center', halo: '#ffffff' }));
    const said = new Set(); for (const o of feats.out) if (o.kind !== 'point' && o.at && o.name && o.name !== '(unnamed)' && !said.has(o.name) && said.size < 40) { said.add(o.name); D.text(o.at[0], o.at[1] - 4, o.name, { size: 7, bold: true, align: 'center', halo: '#ffffff' }); }
    const legend = feats.sets.flatMap(k => [...k.kinds].filter(([t]) => t !== 'point' || !sets.has(k.id)).map(([t, color]) => [t, color, k.name])).slice(0, 7); if (pub.some(l => l.kind === 'pipe')) legend.push(['line', pub.find(l => l.kind === 'pipe').color, 'Pipelines, public data']); if (pub.some(l => l.kind === 'water')) legend.push(['line', '#3a8fd6', 'Watercourses']);
    drawCuts(D, xy, pw, ph); if (cuts().length) legend.push(['line', '#14191d', 'Section']);
    const blob = await new Promise((ok, no) => cv.toBlob(b => b ? ok(b) : no(new Error('the browser ran out of memory')), 'image/jpeg', .93)), { now, to, ...shot } = s; if (notes.length) toast(notes.join('. ') + '.', 5000);
    return { shot, blob, W, H, g, at: { flat: true, lat: s.lat, lon: s.lon, epsg: s.epsg, S: s.S, back, legend, credits, land: !LMAP.on ? '' : INDEX?.label || '' } };
  }

  // ---- while the scene moves ----
  let seenAt = '', raf = 0, live = null;
  function tick() {
    raf = requestAnimationFrame(tick); if (stage !== 'move' || !sec && !flat && !T) return; const at = sec ? JSON.stringify([sec.S, sec.vex, sec.reach, sec.plan, sec.low, sec.pipe?.ref, sec.pipe?.dia, sec.cover?.base, size(), ink.width, stripKey, L.map(l => l.id + l.on)]) : flat ? [map.getCenter().lat, map.getCenter().lng, map.getZoom(), ink.width, L.map(l => l.id + l.on).join(), phoMode()].join() : [...camera.matrixWorld.elements.map(v => v.toFixed(4)), vex, T.cx, T.cy, ink.width, L.map(l => l.id + l.on).join()].join(); if (at === seenAt) return; seenAt = at;
    unit.k = big(); const g = ink.getContext('2d'), Q = sec && paintSection(g, ink.width, ink.height), page = !sec && flat && flatShot(), s = sec ? Q.shot : flat ? onScreen(page) : shotNow(); if (sec) saySec(Q); else { if (flat) sayScale(page.S); g.clearRect(0, 0, ink.width, ink.height); if (flat && cuts().length) { const k = ink.width / size()[0]; PEN ? drawCuts(PEN.canvasPen(g, k), p => { const q = map.latLngToContainerPoint([p[1], p[0]]); return [(q.x - F.x) / F.k, (q.y - F.y) / F.k]; }, ...size()) : import('./geopdf.js?v=5').then(m => { PEN = m; seenAt = ''; }); } } const r = follow(ties, s, height, cell()), ph = photos(s, ink.width, ink.height), st = stations(s, ink.width, ink.height, g, [...r.marks, ...ph], Q?.busy); st.photos = ph; live = { s, st, r, Q }; draw(g, [...r.marks.filter(m => m.t !== 'blur'), ...st.marks, ...ph], ink.width, ink.height); say(st, r);
  }
  const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  function say(st, r) { q('.fgNote').textContent = [st.away && `${many(st.away, 'station')} behind the ground, left out.`, st.more && `Only the first ${MOST} stations are drawn.`, r.away.length && `${many(r.away.length, 'mark')} out of this view.`].filter(Boolean).join(' '); }

  // ---- freeze ----
  const pixels = (most = 1e9) => { const [w, h] = size(), k = Math.min(3100 / 744, Math.sqrt(9.5e6 / (w * h)), most / w, most / h); return [Math.round(w * k), Math.round(h * k)]; };      // 300 dots an inch on a letter page
  async function capture() {
    for (let i = 0; i < 40 && (RENDER_BUDGET.settling || STREAM?.fading); i++) { kick(); await new Promise(ok => setTimeout(ok, 50)); }
    const gl = renderer.getContext(), [W, H] = pixels(Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS))), c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); if (!g || gl.isContextLost()) throw new Error('the graphics card is not ready');
    const shot = shotNow(), was = renderer.getSize(new THREE.Vector2()), ratio = renderer.getPixelRatio(), auto = renderer.autoClear, thin = Math.max(1, W / (F.w * ratio)), back = strip(), lines = [], h0 = [scene.onBeforeRender, scene.onAfterRender]; scene.onBeforeRender = scene.onAfterRender = () => {};
    try {
      renderer.setPixelRatio(1); renderer.setSize(W, H, false); cam.position.copy(camera.position); cam.quaternion.copy(camera.quaternion); cam.matrixAutoUpdate = true; cam.layers.set(0); renderer.render(scene, cam);
      // Lines are one pixel wide whatever the size, so they are drawn again around themselves: site and pipeline lines about 0.5 mm wide on paper, contours as thin as on the screen
      { const thinOnes = new Set(contourGroup.children); scene.traverseVisible(o => { if (o.isLine) { lines.push(o); o.layers.enable(thinOnes.has(o) ? 8 : 7); } }); if (lines.length) { renderer.autoClear = false; const bg = scene.background, k = F.w / W; scene.background = null; for (const [layer, r] of [[7, Math.max(thin, W / size()[0] * 1.34) / 2], [8, thin / 2]]) { if (r < .7) continue; cam.layers.set(layer); for (const q of r > 1.6 ? [r / 2, r] : [r]) for (let i = 0; i < 8; i++) { cam.setViewOffset(F.vw, F.vh, F.x + Math.cos(i * Math.PI / 4) * q * k, F.y + Math.sin(i * Math.PI / 4) * q * k, F.w, F.h); cam.updateProjectionMatrix(); renderer.render(scene, cam); } } scene.background = bg; } }
      g.drawImage(renderer.domElement, 0, 0);
    } finally { for (const o of lines) { o.layers.disable(7); o.layers.disable(8); } cam.layers.set(0); renderer.autoClear = auto; renderer.setPixelRatio(ratio); renderer.setSize(was.x, was.y); [scene.onBeforeRender, scene.onAfterRender] = h0; back(); kick(); }
    const blob = await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('the browser ran out of memory')), 'image/jpeg', .93)); return { shot, blob, W, H, g };
  }
  async function captureSec() {
    const [W, H] = pixels(), c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true }), s = sec, Q0 = plot(s, size(), secParts().holes), key = stripOf(Q0); for (let i = 0; i < 400 && stripBusy; i++) await new Promise(ok => setTimeout(ok, 50)); if (key) await makeStrip(Q0, key);
    const Q = paintSection(g, W, H, true), blob = await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('the browser ran out of memory')), 'image/jpeg', .94)), [lon, lat] = grid(s.epsg).inverse(spotOn(s, s.len / 2));
    return { shot: Q.shot, blob, W, H, g, busy: Q.busy, at: { sec: true, lat, lon, epsg: s.epsg, S: Q.S, vex: Q.vex, land: s.land, credits: [s.land ? `LiDAR: ${s.land}.` : 'Heights: public data.', ...(s.pipe?.z ? [`Pipe: ${s.pipe.name || '3D centreline'}, heights at its ${s.pipe.ref}.`] : []), ...(s.cover ? [`Cover: ${s.cover.name}, ${{ lidar: s.pub?.every(Boolean) ? 'from public ground data' : 'from LiDAR ground', survey: 'from the heights in the survey', pipe: 'heights of the pipe itself' }[s.cover.base]}.`] : []), `Stations within ${s.reach} m of the line.`, ...(s.plan ? (s.credits || []).filter(t => !/^LiDAR/.test(t)) : [])] } };
  }
  async function freeze() {
    if (busy || !sec && !flat && !T) return; busy = true; let frozenId = ''; const b = q('[data-x=freeze]'); b.disabled = true; b.textContent = 'Freezing…'; await new Promise(ok => setTimeout(ok, 30));
    try {
      unit.k = big(); const { shot, blob, W, H, g, at, busy: secBusy } = await (sec ? captureSec() : flat ? captureFlat() : capture()), r = follow(ties, shot, height, cell()), ph = photos(shot, W, H), st = stations(shot, W, H, g, [...r.marks, ...ph], secBusy); st.marks.push(...ph); if (sec) { cur.kind = 'sec'; cur.sec = sec; } else if (cur.kind === 'blank') delete cur.kind; if (ph.length) at.legend.push(['pho', RED, phoMode() === 'all' ? 'Photo and direction' : 'Photo, by figure number']);
      cur.shot = shot; cur.away = r.away; cur.marks = [...r.marks, ...st.marks];
      if (at) cur.at = at; else { const E = lookFrom(shot), z = heightAt(E[0], E[1]), [lat, lon] = ll(E[0], E[1]);
      const mid = aim(shot), c = $('colour'), img = c.value === 'img';
      cur.at = { E: E[0], N: E[1], z: E[2], lat, lon, dir: bearing(shot), up: Number.isFinite(z) ? E[2] - z : null, vex, epsg: +(T.epsg || WORK_EPSG), target: mid, land: INDEX?.label || (T.isPublic ? 'Canada HRDEM' : ''), colour: c.selectedOptions[0]?.textContent || '', img }; }
      if (!cur.id) { cur.id = newId(); cur.n = (list.at(-1)?.n ?? list.length) + 1; list.push(cur); } { const k = nameK(); for (const n of Object.values(cur.names)) if (n.off) n.off = [n.off[0] * k[0], n.off[1] * k[1]]; } cur.pic = size(); cur.page = P.paper === 'slide' ? { ...P, w: cur.pic[0], h: cur.pic[1] } : { ...P }; cur.t = Date.now(); cur.blob = blob;
      try { await kv.keep(PIC + cur.id, blob); } catch (e) { toast('This browser cannot keep the figure. Save it before you close the page.', 6000); } store(); say(st, r);
      const left = [st.away && `${many(st.away, 'station')} behind the ground left out`, r.away.length && `${many(r.away.length, 'mark')} out of this view`].filter(Boolean).join('. '); if (left) toast(left + '.', 4500);
      frozenId = cur.id; delete cur.blob;
    } catch (e) { console.error(e); toast('Could not freeze the view: ' + e.message, 5000); }
    finally { busy = false; b.disabled = !sec && !flat && !T; b.textContent = sec ? 'Make figure' : 'Freeze'; }
    if (frozenId) { close(); await previewAll(frozenId, { initialView: 'swipe' }); }
  }
  const aim = s => { for (const y of [.5, .6, .7, .8]) { const w = anchor([{ t: 'text', pts: [[.5, y]] }], s, height, cell())[0]; if (w.at) return w.at[0]; } return null; };
  const notify = () => dispatchEvent(new Event('sw:figchanged'));
  function store() { keepOne(cur); notify(); }
  const keepOne = f => { const { id, blob, ...r } = f; f.t ||= Date.now(); return kv.keep(KEY + id, { ...r, t: f.t, away: f.away || [] }).catch(() => {}); };

  // ---- mark up ----
  function took(marks) {
    if (cur.kind === 'photo') { cur.marks = marks; store(); return; }                                                       // what was done to stations in the editor is remembered for the next freeze
    const was = cur.marks.filter(auto), now = new Map(marks.filter(auto).map(m => [m.id, m]));
    for (const m of was) { const n = now.get(m.id); if (!n) { if (!cur.gone.includes(m.id)) cur.gone.push(m.id); continue; } cur.gone = cur.gone.filter(x => x !== m.id); if (JSON.stringify(n) !== JSON.stringify(m)) { const { t, id, pts, text, ...look } = n; cur.names[m.id] = { text, look, off: [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]] }; } }
    for (const id of now.keys()) cur.gone = cur.gone.filter(x => x !== id); cur.marks = marks; store();
  }
  async function edit() { try { await editNow(); } catch (e) { console.warn('Figure', e); noPicture(cur); } }
  function noPicture(f) {                                                      // its marks are still tied to their ground, so the view can be frozen again
    if (f.kind === 'photo') { toast('The picture of this figure is gone from this browser. Open the photo and keep it in figures again.', 6000); cur = idle(); ties = []; setStage('move'); return; }
    toast('The picture of this figure is gone from this browser. Freeze it again: its marks are still there.', 6000); moveOn();
  }
  async function editNow() {
    const f = cur; setStage('edit'); const blob = f.blob || await kv.get(PIC + f.id); if (!(blob instanceof Blob)) return noPicture(f);
    const u = URL.createObjectURL(blob), E = await import('./mark-editor.js?v=8'), near = f.at?.flat || f.at?.sec || f.kind === 'photo' && f.at.lat !== null ? await PHOTOS.namesNear({ lat: f.at.lat, lon: f.at.lon }) : f.at?.target ? await PHOTOS.namesNear(Object.fromEntries(ll(f.at.target[0], f.at.target[1]).map((v, i) => [['lat', 'lon'][i], v]))) : []; let next = 'move';
    f.marks = fresh(f.marks); editor = await E.open({ name: titled(f), src: u, marks: f.marks, near, toast, esc, save: took, size: 744 / Math.max(...sizeOf(f)),
      more: [...(f.kind === 'photo' ? [] : [{ text: f.kind === 'sec' ? f.sec.pipe ? 'Change profile' : 'Change section' : f.at?.flat ? 'Move map' : 'Move view', title: f.kind === 'sec' ? 'Change its scale, stations and paper. The marks stay on their ground.' : `Back to the ${f.at?.flat ? '2D map' : '3D scene'}. The marks stay on their ground.`, go: () => { next = 'back'; editor.close(); } }]), { text: 'PDF page', title: 'Put it on a page with your title block', go: (im, m) => page(im, m) }],
      done: () => { URL.revokeObjectURL(u); editor = null; delete f.blob; if (next === 'back') moveOn(); else close(); } });
  }
  function moveOn() {                                                          // back into the scene, where this view was taken (restores Sat vs LiDAR vs 3D)
    const f = cur; P = { ...paper(), ...f.page }; if (P.paper === 'slide' && PAPERS.slide) P.w = P.h = null;
    if (f.kind === 'blank') { ties = []; turn(document.body.classList.contains('bigmap') || !T); if (flat && !document.body.classList.contains('bigmap')) toggleBig(true); if (!flat && T && mode !== 'orbit') setMode('orbit'); setStage('move'); return; }
    if (f.kind === 'sec') { import('./geopdf.js?v=5').then(m => { PEN = m; ties = [...anchor(f.marks.filter(m => !auto(m)), f.shot), ...(f.away || [])]; sec = { ...f.sec }; turn(true); setStage('move'); }); return; }
    if (f.at.flat) {
      const isLidar = ['hill', 'slope', 'chg'].includes(f.at.back);
      turn(true); if (!document.body.classList.contains('bigmap')) toggleBig(true);
      LMAP.setOn(isLidar, true);
      if (!isLidar && f.at.back && $('basemap')) { $('basemap').value = f.at.back === 'topo' || f.at.back === 'street' ? f.at.back : 'sat'; $('basemap').dispatchEvent(new Event('change')); }
      setStage('move'); const p = flatShot(); if (Math.abs(p.lat - f.at.lat) + Math.abs(p.lon - f.at.lon) > 1e-6 || p.S !== f.at.S) { const c = map.latLngToContainerPoint([f.at.lat, f.at.lon]); map.panBy([c.x - F.x - F.w / 2, c.y - F.y - F.h / 2], { animate: false }); scaleTo(f.at.S); } ties = [...anchor(f.marks.filter(m => !auto(m)), f.shot), ...(f.away || [])]; return;
    }
    turn(false); if (document.body.classList.contains('bigmap') && T) toggleBig(false); if (!T || !f.shot || !sameGround(f)) { reach(f); return; } ties = [...anchor(f.marks.filter(m => !auto(m)), f.shot, height, cell()), ...(f.away || [])]; setStage('move');
  }
  async function switchView(modeTo) {
    if (busy || sec) return;
    if (modeTo === 'sat' || modeTo === 'lidar') {
      const from3d = !flat;
      if (from3d && T) {
        const tgt = orbit?.target || camera.position;
        const [lat, lon] = ll(T.cx + tgt.x, T.cy - tgt.z);
        if (!document.body.classList.contains('bigmap')) toggleBig(true);
        if (Number.isFinite(lat) && Number.isFinite(lon)) map.setView([lat, lon], Math.max(15, map.getZoom()), { animate: false });
      } else if (!document.body.classList.contains('bigmap')) {
        toggleBig(true);
      }
      turn(true);
      LMAP.setOn(modeTo === 'lidar', true);
      if (modeTo === 'sat' && $('basemap')) { $('basemap').value = 'sat'; $('basemap').dispatchEvent(new Event('change')); }
      want = null; show(); fit();
      return;
    }
    if (modeTo === '3d') {
      const c = flat ? map.containerPointToLatLng([F.x + F.w / 2, F.y + F.h / 2]) : null;
      if (!T || (c && !inTerrain(...utm(c.lat, c.lng)))) {
        if (!c) return toast('Load LiDAR to switch to 3D', 3000);
        const [E, N] = utm(c.lat, c.lng);
        const ok = await loadArea(E, N, Math.max(+$('radius').value || 300, 200));
        if (!ok || !T) return toast('Could not load 3D terrain here', 3000);
      }
      turn(false);
      if (document.body.classList.contains('bigmap')) toggleBig(false);
      setMode('orbit');
      show(); fit();
    }
  }
  function turn(v) { flat = v; document.body.classList.toggle('fig2', v); }
  const sameGround = f => +(T.epsg || WORK_EPSG) === f.at.epsg && inTerrain(...(f.at.target || [f.at.E, f.at.N]));
  async function reach(f) {                                                    // its ground is not loaded: load it, then stand where the picture was taken
    const [e, n] = f.at.target || [f.at.E, f.at.N]; if (!INDEX && !T || +(WORK_EPSG) !== f.at.epsg) { toast('Open the LiDAR of this figure first. Then its view can be moved.', 5000); setStage('move'); cur = idle(); ties = []; return; }
    setStage('move'); if (!await loadArea(e, n, Math.max(+$('radius').value || 300, 200)) || !inTerrain(e, n)) { toast('The ground of this figure could not be loaded.', 4500); cur = idle(); ties = []; return; } toggleBig(false); setMode('orbit'); stand(f); moveOn();
  }
  function stand(f) { const a = f.at, t = a.target || [a.E, a.N, a.z - 10], v = (E, N, z) => new THREE.Vector3(E - T.cx, (z - T.z0) * vex, T.cy - N); camera.position.copy(v(a.E, a.N, a.z)); orbit.target.copy(v(...t)); orbit.update(); camera.updateMatrixWorld(); kick(); }

  // ---- the page ----
  function about(f) {                                                          // what its page says, without the picture
    const a = f.at, slide = f.page?.paper === 'slide', o = { title: f.title, no: number(f), page: slide ? { paper: 'letter-l', m: 24, w: sizeOf(f)[0], h: sizeOf(f)[1] } : f.page, pic: sizeOf(f) };
    if (f.kind === 'blank') return { ...o, blank: true };
    if (f.kind === 'grid4') return { ...o, pic: null };
    if (f.kind === 'photo') return { ...o, pic: null, facts: f.facts || [], map: a.lat === null ? null : around(a.lat, a.lon, a.dir ?? NaN, 300) };
    if (f.kind === 'sec') return { ...o, plan: { S: a.S, section: a.vex || 1, pipe: !!f.sec?.pipe, credits: a.credits.join(' ') } };
    if (a.flat) { const [, , w, h] = f.shot.F, span = [1000, 2000, 5000, 10000, 20000, 50000, 100000].find(s => s >= w * 6) || 200000, zone = a.epsg % 100; return { ...o, map: { ...around(a.lat, a.lon, NaN, span), box: [w, h] }, plan: { S: a.S, legend: a.legend, credits: [...a.credits, `Grid north up, UTM zone ${zone}, EPSG:${a.epsg}.`].join(' ') } }; }
    const far = a.target ? Math.hypot(a.target[0] - a.E, a.target[1] - a.N) : 200, mid = a.target ? ll((a.target[0] + a.E) / 2, (a.target[1] + a.N) / 2) : [a.lat, a.lon], span = [200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000].find(s => s >= far * 2.4) || 20000;
    const lit = a.vex && Math.abs(a.vex - 1) > .01 ? ` Heights stretched ${a.vex} times.` : '';
    return { ...o, map: around(a.lat, a.lon, a.dir, span, mid), note: `Not to scale. Looking ${Math.round(a.dir) % 360}°${a.up > 0 ? ` from ${Math.round(a.up)} m above the ground` : ''}.${lit}${a.land ? ` LiDAR: ${a.land}.` : ''}${a.img ? ' Imagery: Esri, Maxar.' : ''}` };
  }
  async function page(im, marks) {
    const f = cur, { open } = await import('./figure-page.js?v=10'); if (document.getElementById('figPage') || !editor) return;
    open({ ...about(f), image: im, marks, setTitle: t => { f.title = t; store(); }, setNo: t => { setNo(f, t); store(); }, setPage: p => { f.page = p; paper(p); store(); }, kv, toast, esc, back: () => document.getElementById('markUp')?.focus() });
  }
  async function hasPicture(f) {
    if (f.kind === 'blank') return true;
    if (f.kind === 'grid4') return !!(f.slots?.length && (await kv.get(PIC + f.slots[0].picId)) instanceof Blob);
    return (f.blob || await kv.get(PIC + f.id)) instanceof Blob;
  }
  async function loadPayload(f, E) {
    if (f.kind === 'blank') return { ...about(f), blank: true, image: null, marks: fresh(f.marks), free: () => {} };
    if (f.kind === 'grid4') {
      const urls = [], slots = [];
      for (const sl of f.slots || []) {
        const b = await kv.get(PIC + sl.picId); if (!(b instanceof Blob)) continue;
        const u = URL.createObjectURL(b); urls.push(u);
        slots.push({ image: await E.loadImage(u), marks: fresh(sl.marks || []), label: sl.label || '' });
      }
      return { ...about(f), slots, free: () => urls.forEach(u => URL.revokeObjectURL(u)) };
    }
    const u = URL.createObjectURL(f.blob || await kv.get(PIC + f.id));
    return { ...about(f), image: await E.loadImage(u), marks: fresh(f.marks), free: () => URL.revokeObjectURL(u) };
  }
  async function addBlank(E) {
    const f = { ...idle(), id: newId(), kind: 'blank', title: '', at: { lat: null, lon: null }, page: { paper: 'letter-l', m: P.m || 24, w: null, h: null }, n: (list.at(-1)?.n ?? list.length) + 1, t: Date.now() };
    list.push(f); await keepOne(f); notify();
    return { id: f.id, num: number(f), title: '', sub: 'Blank page', kind: 'blank', load: () => loadPayload(f, E) };
  }
  async function previewAll(startId = '', { initialView = '' } = {}) {
    if (busy) return; if (on) close(); await ready;
    const [{ openPreview }, E] = await Promise.all([import('./figure-page.js?v=10'), import('./mark-editor.js?v=8')]);
    const found = []; for (const f of list) if (await hasPicture(f)) found.push(f);
    if (!found.length) return toast('No figures with pictures yet', 3000);
    const startAt = Math.max(0, found.findIndex(f => f.id === startId));
    const items = found.map(f => ({
      id: f.id, num: number(f), title: f.title || '', sub: titled(f), kind: f.kind || (f.at?.flat ? 'map' : '3d'),
      secMeta: f.kind === 'sec' ? secMetaOf(f) : null,
      load: () => loadPayload(f, E),
    }));
    openPreview(items, {
      kv, toast, esc, startAt, initialView,
      onReframe: async id => {
        const f = list.find(l => l.id === id); if (!f) return;
        cur = f; cur.gone ||= []; cur.names ||= {};
        if (!on) {
          on = true; sec = null; want = null; P = paper(); LAYOUT.close?.();
          const h0 = [scene.onBeforeRender, scene.onAfterRender]; let back = null; scene.onBeforeRender = () => { if (stage === 'move' && !flat) { back?.(); back = strip(); } }; scene.onAfterRender = () => { back?.(); back = null; };
          hook = () => { back?.(); [scene.onBeforeRender, scene.onAfterRender] = h0; };
          if (!raf) tick(); $('tFigure').classList.add('open');
        }
        moveOn();
      },
      onSecUpdate: (id, patch) => updateSecInPreview(id, patch, E),
      onEditSlots: id => openId(id),
      onAddBlank: () => addBlank(E),
      onAddPhotos: PHOTOS.list.length ? () => pickPhotos({ reopenPreview: true }) : null,
      onPptx: () => toSlides(),
      onMargin: m => { P = { ...P, m }; paper(P); for (const f of list) { f.page = { ...(f.page || { paper: 'letter-l' }), m }; keepOne(f); } },
      onMarks: (id, marks) => { const f = list.find(l => l.id === id); if (!f) return; f.marks = marks; keepOne(f); notify(); },
      onTitle: (id, t) => renameId(id, t),
      onNo: (id, no) => { const f = list.find(l => l.id === id); if (!f) return; setNo(f, no); keepOne(f); if (stage === 'move') show(); notify(); },
    });
  }
  async function allPages() {                                                  // every figure of the list, in its order, in one file
    if (busy) return; await ready; busy = true; const b = q('[data-x=all]'), gone = [], had = b?.textContent || ''; if (b) b.disabled = true;
    try {
      const [{ saveAll }, E] = await Promise.all([import('./figure-page.js?v=10'), import('./mark-editor.js?v=8')]), found = []; for (const f of list) (await hasPicture(f)) ? found.push(f) : gone.push(f); if (!found.length) throw new Error('their pictures are gone from this browser');
      const name = await saveAll(found.map(f => () => loadPayload(f, E)), { kv, step: (n, all) => { if (b) b.textContent = `Page ${n} of ${all}…`; } });
      toast(`Saved ${name}${gone.length ? `. ${many(gone.length, 'figure')} without a picture left out` : ''}`, 4000);
    } catch (e) { console.error(e); toast('Could not save the figures: ' + e.message, 6000); } finally { busy = false; if (b) { b.disabled = false; b.textContent = had; } }
  }
  // Built-in PowerPoint preset (or optional custom template). Window and XML generation in src/figure-pptx.js
  let slides = false;
  async function toSlides() {
    if (busy || slides) return; await ready; slides = true;
    try {
      const [{ openSlides }, { forSlide }, E] = await Promise.all([import('./figure-pptx.js?v=1'), import('./figure-page.js?v=10'), import('./mark-editor.js?v=8')]), found = []; for (const f of list) if (await hasPicture(f)) found.push(f); if (!found.length) throw new Error('their pictures are gone from this browser');
      const loadLogos = async () => Promise.all([0, 1].map(async i => {
        const b = await kv.get('sheetLogo' + i).catch(() => null); if (!(b instanceof Blob)) return null;
        const u = URL.createObjectURL(b); try { const im = await E.loadImage(u), k = Math.min(1, 900 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k)); const g = c.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height); const jb = await new Promise(ok => c.toBlob(ok, 'image/jpeg', .92)); return jb ? { w: c.width, h: c.height, bytes: new Uint8Array(await jb.arrayBuffer()) } : null; } finally { URL.revokeObjectURL(u); }
      }));
      await openSlides({ kv, JSZip, toast, esc, loadLogos, lost: list.length - found.length, figures: found.map(f => async () => { const payload = await loadPayload(f, E); try { return { title: f.title || (f.at?.flat ? 'Map' : titled(f)), no: number(f), ...await forSlide(payload) }; } finally { payload.free?.(); } }), onTemplate: frame => { setSlide(frame); if (stage === 'move') { if (P.paper === 'slide') shape({ ...P, ...(frame ? {} : { paper: 'letter-l' }), w: null, h: null }); show(); fit(); } } });
    } catch (e) { console.error(e); toast('Could not open the PowerPoint export: ' + e.message, 6000); } finally { slides = false; }
  }
  const slideReady = kv.get('sheetPptx').then(t => t?.frame && setSlide(t.frame)).catch(() => {});
  // A marked photo in the list, with a copy of its picture. The same photo is kept once.
  async function addPhoto({ key, file, marks, title, facts, at, page: p, no = '' }) {
    await ready; const E = await import('./mark-editor.js?v=8'), u = URL.createObjectURL(file); let blob; try { blob = await E.flatten(await E.loadImage(u), [], { most: 3100, quality: .92 }); } finally { URL.revokeObjectURL(u); }
    let f = list.find(l => l.kind === 'photo' && l.key === key); const isNew = !f; f ||= { ...idle(), id: newId(), kind: 'photo', key, n: (list.at(-1)?.n ?? list.length) + 1 };
    await kv.keep(PIC + f.id, blob); if (isNew) list.push(f); Object.assign(f, { title, marks: clean(marks), facts, at, page: p, t: Date.now() }); setNo(f, no); await keepOne(f); notify(); return number(f);
  }
  const setNo = (f, t) => { f.no = !t || t === String(list.indexOf(f) + 1) ? '' : t; };
  function photoSet(key, { title, no }) { const f = list.find(l => l.kind === 'photo' && l.key === key); if (!f) return; if (title !== undefined) f.title = title; if (no !== undefined) setNo(f, no); keepOne(f); notify(); }
  async function photoOf(key) { await ready; const f = list.find(l => l.kind === 'photo' && l.key === key); return f ? { kept: number(f), no: number(f), title: f.title, page: f.page } : null; }      // what the list knows of a photo
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // ---- marks of another figure in this view: each goes to the same ground ----
  function borrow(f) {
    const flatF = f.at.flat, here = flat ? flatShot().epsg : +(T?.epsg || WORK_EPSG), given = clean(f.marks).filter(m => !auto(m) && m.t !== 'blur'); if (!given.length) return toast('That figure has no marks of its own', 2600);
    if (!flatF && (!T || !sameGround(f))) return toast('Load the LiDAR of that figure first. Its marks are tied to that ground.', 5000);
    const [a, b] = sizeOf(f), [c, d] = size(), had = new Set(ties.map(t => JSON.stringify([t.m?.t, t.m?.text, t.at]))), from = f.at.epsg; let n = 0, lost = 0;
    const move = from === here ? p => p : (([g, h]) => p => h.forward(g.inverse([p[0], p[1]])))([grid(from), grid(here)]);
    for (let t of anchor(given, f.shot, height, cell())) {
      if (!t.at) { lost++; continue; } let at = t.at.map(p => { if (!p) return null; const [E, N] = move(p), z = flat ? 0 : heightAt(E, N); return z === z ? [E, N, z] : null; }), { off, k, box } = t;
      if (!flat && !box && (t.m.t === 'box' || t.m.t === 'oval')) { const [p, r] = t.m.pts, o = [(p[0] + r[0]) / 2, (p[1] + r[1]) / 2], g = move(toGround(f.shot, o)), z = heightAt(g[0], g[1]); at = z === z ? [[...g.slice(0, 2), z]] : [null]; off = t.m.pts.map(s => [s[0] - o[0], s[1] - o[1]]); k = 0; box = true; }
      if (!at[k]) { lost++; continue; } t = { m: t.m, at, k, box, off: off.map(o => [o[0] * a / c, o[1] * b / d]) }; const key = JSON.stringify([t.m.t, t.m.text, t.at]); if (had.has(key)) continue; ties.push(t); n++;
    }
    seenAt = ''; kick(); toast(n ? `${many(n, 'mark')} copied into this view${lost ? `, ${lost} left out` : ''}` : lost ? 'Their ground is not loaded here' : 'Those marks are already here', 3000);
  }
  q('#fgScale').onchange = e => { e.target.blur(); if (sec) sec.S = +e.target.value; else scaleTo(+e.target.value); };
  // ---- what only a map or a section has ----
  let toldSec = '';
  function saySec(Q) {                                                         // only scales and heights that fit on the paper are offered
    const key = [Q.S, Q.vex, Q.scales, Q.tall].join('|'); if (key === toldSec) return; toldSec = key; const k = q('#fgScale'); k.innerHTML = Q.scales.map(v => `<option value="${v}">1:${v.toLocaleString('en-CA')}</option>`).join(''); k.value = Q.S; const h = q('#fgVex'); if (h) { h.innerHTML = Q.tall.map(v => `<option value="${v}">${v === 1 ? 'True' : `${v} times`}</option>`).join(''); h.value = Q.vex; }
  }
  function showMore() {
    const row = (id, t, opts, v) => `<label for="${id}"><span>${t}</span><select id="${id}">${opts.map(([k, n]) => `<option value="${k}"${String(k) === String(v) ? ' selected' : ''}>${n}</option>`).join('')}</select></label>`, a = phoList().length, b = phoAll().length; toldSec = '';
    q('.fgMore').innerHTML = sec ? row('fgVex', 'Heights', [], '') + row('fgReach', 'Stations within', REACH.map(v => [v, `${v} m`]), sec.reach) + `<label><input type="checkbox" id="fgStrip"${sec.plan ? ' checked' : ''}><span>Map above the section</span></label>${sec.pipe ? pipeRows(row) : ''}` : flat ? (a || b ? row('fgPho', 'Photos', [['off', 'None'], ...(a ? [['list', `In figures, ${a}`]] : []), ...(b ? [['all', `All, ${b}`]] : [])], phoMode()) : '') + '<button type="button" class="fgCut" data-x="cut">Make a section</button>' : ''; if (!sec) q('.fgMore').insertAdjacentHTML('beforeend', '<button type="button" class="fgCut" data-x="pipe">Make a pipe profile</button>'); else if (sec.pipe) sayPipe();
  }
  const pipeRows = row => (sec.cover ? row('fgBase', 'Cover from', [['lidar', sec.pub?.every(Boolean) ? 'Public ground' : 'LiDAR ground'], ...(sec.cover.pts.some(c => c.gs !== null) ? [['survey', 'Survey ground'], ['pipe', 'Survey pipe']] : [])], sec.cover.base) : '') + `<label for="fgDia"><span>Diameter, mm</span><input type="number" id="fgDia" min="0" max="3000" step="1" placeholder="Unknown" value="${sec.pipe.dia ? Math.round(sec.pipe.dia * 1000) : ''}"></label>` + (sec.pipe.z ? row('fgRef', 'Centreline is', [['centre', 'Pipe centre'], ['top', 'Top of pipe']], sec.pipe.ref) : '') + row('fgLow', 'Mark cover under', [[0, 'Off'], ...[.6, .8, .9, 1, 1.2, 1.5].map(v => [v, `${v} m`])], sec.low || 0) + '<ul class="fgChk"></ul>';
  function sayPipe() { const l = q('.fgChk'); if (l) l.innerHTML = check(sec).notes.map(t => `<li>${esc(t)}</li>`).join(''); }
  q('.fgMore').onchange = e => { const t = e.target; if (sec?.pipe) { if (t.id === 'fgBase') sec.cover = { ...sec.cover, base: t.value }; else if (t.id === 'fgDia') sec.pipe = { ...sec.pipe, dia: Math.max(0, Math.min(3000, +t.value || 0)) / 1000 }; else if (t.id === 'fgRef') sec.pipe = { ...sec.pipe, ref: t.value }; else if (t.id === 'fgLow') sec.low = +t.value; sayPipe(); } if (t.id === 'fgPho') { showPho = t.value; try { localStorage.setItem('sw.figPho', showPho); } catch (err) {} } else if (t.id === 'fgVex') sec.vex = +t.value; else if (t.id === 'fgReach') sec.reach = +t.value; else if (t.id === 'fgStrip') sec.plan = t.checked; if (t.tagName === 'SELECT') t.blur(); seenAt = ''; };
  q('.fgSta').onchange = e => { const i = e.target.dataset.l; if (i === undefined) return; L[i].on = e.target.checked; pick[L[i].id] = e.target.checked; try { localStorage.setItem('sw.figSta', JSON.stringify(pick)); } catch (err) {} seenAt = ''; kick(); };

  // ---- the panel ----
  const titled = f => f.title || (f.kind === 'blank' ? 'Blank page' : f.kind === 'grid4' ? `${f.slots?.length || 0} photos (2×2)` : f.kind === 'sec' ? `${f.sec.pipe ? 'Pipe profile' : 'Section'} ${f.sec.letter}-${f.sec.letter}'` : f.kind === 'photo' ? f.facts?.find(x => x[0] === 'Taken')?.[1] || 'Photo' : f.at?.flat ? `Map, 1:${f.at.S.toLocaleString('en-CA')}` : '') || `Looking ${['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round((f.at?.dir || 0) / 45) % 8]}`;
  function show() {
    const vSeg = q('.fgViewSeg');
    if (vSeg) {
      if (sec) { vSeg.innerHTML = ''; vSeg.classList.add('hidden'); }
      else {
        vSeg.classList.remove('hidden');
        const curV = !flat ? '3d' : LMAP.on ? 'lidar' : 'sat';
        vSeg.innerHTML = [['sat', '2D Sat'], ['lidar', '2D LiDAR'], ['3d', '3D']].map(([k, lbl]) => `<button type="button" data-vm="${k}" class="${curV === k ? 'on' : ''}" aria-pressed="${curV === k}">${lbl}</button>`).join('');
      }
    }
    q('.fgSta').innerHTML = ''; q('[data-x=freeze]').disabled = !sec && !flat && !T; q('[data-x=freeze]').textContent = sec ? 'Make figure' : 'Freeze'; q('.fgScale').classList.toggle('hidden', !flat && !sec); showMore(); scaleFor = 0;
    q('.muHint').textContent = flat ? 'Pan and zoom inside the frame, then freeze.' : T ? 'Frame the 3D view, then freeze.' : 'Load LiDAR to capture a 3D figure.';
    q('.fgPaper').innerHTML = '';
    q('.fgList').innerHTML = list.length ? `<button type="button" class="gb fgAll" data-x="preview">${list.length > 1 ? `Preview all ${list.length}` : 'Preview figure'}</button>` : '';
  }
  function setStage(s) { stage = s; shutMenu(); el.classList.toggle('hidden', s !== 'move'); document.body.classList.toggle('figOn', !!s); q('.fgBack').classList.toggle('hidden', !sec); if (s === 'move') { L = []; show(); fit(); } seenAt = ''; kick(); }
  let opening = false;                                                         // a double click opens it once
  async function toggle(line = null) {
    if (opening) return; if (on) return close(); if (document.body.classList.contains('mp-guest')) return toast('Only the host can make figures in a room', 2500); opening = true; try { await ready; await slideReady; } finally { opening = false; } on = true; sec = line; turn(!!line || document.body.classList.contains('bigmap')); want = null; P = paper(); LAYOUT.close?.(); if (!flat && T && mode !== 'orbit') setMode('orbit');
    cur = idle(); ties = []; const h0 = [scene.onBeforeRender, scene.onAfterRender]; let back = null; scene.onBeforeRender = () => { if (stage === 'move' && !flat) { back?.(); back = strip(); } }; scene.onAfterRender = () => { back?.(); back = null; };
    hook = () => { back?.(); [scene.onBeforeRender, scene.onAfterRender] = h0; }; setStage('move'); if (!raf) tick(); $('tFigure').classList.add('open');
  }
  function close() { if (!on || busy) return; on = false; shutMenu(); unit.k = 1; cancelAnimationFrame(raf); raf = 0; hook?.(); hook = null; sec = null; stripImg = null; stripKey = stripBad = ''; setStage(''); turn(false); cur = null; ties = []; $('tFigure').classList.remove('open'); kick(); }
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || busy) return; const { x, f, m, vm } = b.dataset; if (vm) { b.blur(); return switchView(vm); } if (m) return menu(list.find(l => l.id === m), b); b.blur(); if (x === 'close') close(); else if (x === 'freeze') freeze(); else if (x === 'preview') previewAll(cur?.id || ''); else if (x === 'all') allPages(); else if (x === 'pptx') toSlides(); else if (x === 'pickpho') pickPhotos(); else if (x === 'cut') { close(); PROF2D.toggle(true); } else if (x === 'pipe') pipe(); else if (x === 'full') shape({ ...P, w: null, h: null });
    else if (f) { close(); previewAll(f, { initialView: 'swipe' }); }
  });
  // A change of the paper or the frame keeps the scale of a map
  function shape(p) { const S = flat && !sec && flatShot().S, k = F.k; resize(p); fit(); if (flat && !sec && F.k !== k) scaleTo(S); }
  q('.fgPaper').onchange = e => { const k = e.target.dataset.p; if (!k) return; e.target.blur(); const p = { ...P, [k]: k === 'm' ? +e.target.value : e.target.value, w: null, h: null }; paper(p); shape(p); show(); fit(); };
  // ---- the edges of the frame: the picture stays in the middle of the paper, so both sides move ----
  frame.addEventListener('pointerdown', e => {
    const c = e.target.dataset.e; if (!c || busy || e.button) return; e.preventDefault(); e.stopPropagation(); e.target.setPointerCapture(e.pointerId); const r = frame.getBoundingClientRect(), mx = r.x + r.width / 2, my = r.y + r.height / 2, dx = (/[lr]/.exec(c)?.[0] === 'l' ? r.left : r.right) - e.clientX, dy = (/[tb]/.exec(c)?.[0] === 't' ? r.top : r.bottom) - e.clientY, full = sheetOf(P).F, i = e.target;
    const near = (v, least, most) => v > most - 8 / F.k ? null : Math.max(least, Math.round(v));
    i.onpointermove = m => { const p = { ...P }; if (/[lr]/.test(c)) p.w = near(2 * Math.abs(m.clientX + dx - mx) / F.k, SMALLEST[0], full.w); if (/[tb]/.test(c)) p.h = near(2 * Math.abs(m.clientY + dy - my) / F.k, SMALLEST[1], full.h); shape(p); };
    i.onpointerup = i.onpointercancel = () => { i.onpointermove = i.onpointerup = i.onpointercancel = null; };
  });
  frame.addEventListener('dblclick', () => shape({ ...P, w: null, h: null }));

  // ---- the list: menu, names, order ----
  let pop = null; const shutMenu = () => { pop?.remove(); pop = null; };
  function menu(f, from, x, y) {
    shutMenu(); const k = list.indexOf(f), can = !sec && !f.kind && f !== cur, m = pop = document.createElement('div'); m.className = 'lyCtx fgCtx'; m.setAttribute('role', 'menu');
    m.innerHTML = [['open', 'Open'], ['name', 'Rename', '<kbd>F2</kbd>'], ...(can ? [['marks', 'Copy its marks into this view']] : []), ['up', 'Move up', '', k < 1], ['down', 'Move down', '', k > list.length - 2], ['del', 'Delete']].map(([a, t, key = '', off]) => `<button type="button" role="menuitem" data-a="${a}"${off ? ' disabled' : ''}${a === 'del' ? ' class="red"' : ''}><span>${t}</span>${key}</button>`).join('');
    document.body.appendChild(m); const b = from.getBoundingClientRect(), r = m.getBoundingClientRect(); m.style.left = Math.min(innerWidth - r.width - 8, x ?? b.right + 6) + 'px'; m.style.top = Math.max(8, Math.min(innerHeight - r.height - 8, y ?? b.top)) + 'px'; m.querySelector('button').focus();
    m.onclick = e => { const a = e.target.closest('button'); if (!a) return; const w = a.dataset.a; if (w === 'del' && !a.dataset.sure) { a.dataset.sure = '1'; a.firstChild.textContent = 'Delete it for good?'; return; } shutMenu(); if (w === 'open') openOne(f); else if (w === 'name') rename(f); else if (w === 'marks') borrow(f); else if (w === 'del') drop(f); else order(f, k + (w === 'up' ? -1 : 1)); };
    m.onkeydown = e => { const all = [...m.querySelectorAll('button:not(:disabled)')], i = all.indexOf(document.activeElement), d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; e.stopPropagation(); if (d) { e.preventDefault(); all[(i + d + all.length) % all.length].focus(); } };
  }
  addEventListener('pointerdown', e => { if (pop && !pop.contains(e.target)) shutMenu(); }, true);
  function openOne(f) { if (!f) return; if (f.kind === 'grid4') return openGrid4(f); sec = null; cur = f; cur.gone ||= []; cur.names ||= {}; edit(); }
  // ---- 4-up (2×2) photo grid editor + loaded SlopeWalk photo picker ----
  async function openGrid4(f) {
    if (document.getElementById('figGridEd')) return;
    const E = await import('./mark-editor.js?v=8'), urls = [];
    const dlg = document.createElement('div'); dlg.id = 'figGridEd'; dlg.className = 'fgMod'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-label', 'Edit 4-up photo figure');
    const shut = () => { removeEventListener('keydown', key_, true); urls.forEach(u => URL.revokeObjectURL(u)); dlg.remove(); if (stage === 'move') show(); notify(); };
    const key_ = e => { if (e.key === 'Escape' && !document.getElementById('markUp')) { e.preventDefault(); shut(); e.stopImmediatePropagation(); } };
    addEventListener('keydown', key_, true);
    const render = async () => {
      urls.splice(0).forEach(u => URL.revokeObjectURL(u));
      const cells = await Promise.all((f.slots || []).map(async (sl, i) => {
        const b = await kv.get(PIC + sl.picId).catch(() => null), u = b instanceof Blob ? URL.createObjectURL(b) : '';
        if (u) urls.push(u);
        return `<div class="fgSlot" data-i="${i}"><div class="fgSlotImg">${u ? `<img src="${u}" alt="${esc(sl.name || '')}">` : '<span>Missing image</span>'}</div>
          <div class="fgSlotBar"><input type="text" data-lbl="${i}" value="${esc(sl.label || '')}" placeholder="Label (e.g. Figure b.)" maxlength="40">
          <button type="button" data-mk="${i}">Mark up${sl.marks?.length ? ` (${sl.marks.length})` : ''}</button>
          <button type="button" data-mv="${i}:-1" title="Move left"${i === 0 ? ' disabled' : ''}>◀</button>
          <button type="button" data-mv="${i}:1" title="Move right"${i === f.slots.length - 1 ? ' disabled' : ''}>▶</button>
          <button type="button" data-rm="${i}" class="red" title="Remove photo"${f.slots.length <= 1 ? ' disabled' : ''}>✕</button></div></div>`;
      }));
      dlg.innerHTML = `<div class="fgModCard"><div class="hd"><b>Figure ${esc(number(f))} — 4-up Photo Grid</b><div class="fgModBtns"><button type="button" class="gb" data-a="preview">Preview</button><button type="button" data-a="x" aria-label="Close">✕</button></div></div>
        <div class="fgGrid4">${cells.join('')}</div></div>`;
    };
    document.body.appendChild(dlg);
    await render();
    dlg.addEventListener('input', e => { const i = e.target.dataset.lbl; if (i === undefined) return; f.slots[+i].label = e.target.value.trim(); keepOne(f); notify(); });
    dlg.addEventListener('click', async e => {
      if (e.target === dlg) return shut();
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.a === 'x') return shut();
      if (b.dataset.a === 'preview') { shut(); return previewAll(f.id); }
      if (b.dataset.mk !== undefined) {
        const sl = f.slots[+b.dataset.mk], blob = await kv.get(PIC + sl.picId).catch(() => null);
        if (!(blob instanceof Blob)) return toast('Photo image not found', 3000);
        const u = URL.createObjectURL(blob);
        await E.open({ name: sl.label || sl.name || 'Photo', src: u, marks: sl.marks || [], toast, esc, save: m => { sl.marks = m; keepOne(f); notify(); }, done: () => { URL.revokeObjectURL(u); render(); } });
        return;
      }
      if (b.dataset.mv) {
        const [i, d] = b.dataset.mv.split(':').map(Number), j = i + d;
        if (j >= 0 && j < f.slots.length) { [f.slots[i], f.slots[j]] = [f.slots[j], f.slots[i]]; keepOne(f); notify(); render(); }
        return;
      }
      if (b.dataset.rm !== undefined && f.slots.length > 1) {
        const [gone] = f.slots.splice(+b.dataset.rm, 1); kv.del(PIC + gone.picId); keepOne(f); notify(); render();
      }
    });
  }
  async function pickPhotos({ reopenPreview = false } = {}) {
    await ready;
    if (!PHOTOS.list.length) return toast('Load photos into SlopeWalk first (drag a folder of photos onto the page)', 3600);
    if (document.getElementById('figPhoPick')) return;
    const picked = new Set(), urls = [];
    let filter = '', packMode = 'grid4';
    const dlg = document.createElement('div'); dlg.id = 'figPhoPick'; dlg.className = 'fgMod'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-label', 'Add loaded photos to figures');
    dlg.innerHTML = `<div class="fgModCard"><div class="hd"><b>Add loaded photos to Figures</b><button type="button" data-a="x" aria-label="Close">✕</button></div>
      <div class="fgPickTop"><input type="search" id="fgPhoQ" placeholder="Filter photos..." autocomplete="off">
        <select id="fgPhoMode" aria-label="Layout"><option value="grid4">4-up grid (2×2 per page)</option><option value="single">1 per page</option></select>
        <button type="button" class="gb" data-a="all">Select all</button><button type="button" class="gb" data-a="none">Clear</button></div>
      <div class="fgPickGrid"></div>
      <div class="ft"><span class="stat" role="status">Select photos to add</span><button type="button" class="gb pri" data-a="add" disabled>Add to figures</button></div></div>`;
    document.body.appendChild(dlg);
    const pq = s => dlg.querySelector(s), gridEl = pq('.fgPickGrid'), statEl = pq('.stat'), addBtn = pq('[data-a=add]');
    const shut = () => { removeEventListener('keydown', key_, true); dlg.remove(); };
    const key_ = e => { if (e.key === 'Escape') { e.preventDefault(); shut(); e.stopImmediatePropagation(); } };
    addEventListener('keydown', key_, true);
    const visible = () => { const t = filter.trim().toLowerCase(); return t ? PHOTOS.list.filter(p => (p.name + ' ' + (p.grp || '') + ' ' + (p.site || '')).toLowerCase().includes(t)) : PHOTOS.list; };
    const updateStat = () => {
      const n = picked.size, pages = packMode === 'grid4' ? Math.ceil(n / 4) : n;
      statEl.textContent = n ? `${n} photo${n === 1 ? '' : 's'} → ${pages} figure page${pages === 1 ? '' : 's'}` : 'Select photos to add';
      addBtn.disabled = !n;
    };
    const render = () => {
      const vis = visible();
      gridEl.innerHTML = vis.map(p => `<label class="fgPhoItem${picked.has(p.id) ? ' on' : ''}" data-pid="${p.id}"><input type="checkbox"${picked.has(p.id) ? ' checked' : ''}><div class="fgPhoThumb"><img alt=""></div><span title="${esc(p.name)}">${esc(p.name)}</span></label>`).join('');
      for (const p of vis) {
        const im = gridEl.querySelector(`[data-pid="${p.id}"] img`); if (!im) continue;
        PHOTOS.thumb(p).then(u => { if (im.isConnected) im.src = u; }, () => {});
      }
      updateStat();
    };
    render();
    pq('#fgPhoQ').oninput = e => { filter = e.target.value; render(); };
    pq('#fgPhoMode').onchange = e => { packMode = e.target.value; updateStat(); };
    gridEl.addEventListener('change', e => {
      const lbl = e.target.closest('[data-pid]'); if (!lbl) return;
      const pid = +lbl.dataset.pid;
      if (e.target.checked) picked.add(pid); else picked.delete(pid);
      lbl.classList.toggle('on', e.target.checked);
      updateStat();
    });
    dlg.addEventListener('click', async e => {
      if (e.target === dlg) return shut();
      const b = e.target.closest('button'); if (!b) return;
      const a = b.dataset.a;
      if (a === 'x') return shut();
      if (a === 'all') { visible().forEach(p => picked.add(p.id)); render(); return; }
      if (a === 'none') { picked.clear(); render(); return; }
      if (a === 'add' && picked.size) {
        addBtn.disabled = true; statEl.textContent = 'Adding photos…';
        try {
          const E = await import('./mark-editor.js?v=8');
          const chosen = PHOTOS.list.filter(p => picked.has(p.id));
          let letterIdx = list.reduce((acc, f) => acc + (f.kind === 'grid4' ? (f.slots?.length || 0) : 1), 0);
          let firstAddedId = '';
          if (packMode === 'grid4') {
            for (let i = 0; i < chosen.length; i += 4) {
              const chunk = chosen.slice(i, i + 4), slots = [];
              for (const p of chunk) {
                const u = URL.createObjectURL(p.file); let blob;
                try { blob = await E.flatten(await E.loadImage(u), [], { most: 2400, quality: .90 }); } finally { URL.revokeObjectURL(u); }
                const picId = 'g_' + newId();
                await kv.keep(PIC + picId, blob);
                slots.push({ id: newId(), picId, name: p.name, label: `Figure ${letters(letterIdx++)}.`, key: p.key || '', marks: [], lat: PHOTOS.located(p) ? p.lat : null, lon: PHOTOS.located(p) ? p.lon : null, dir: Number.isFinite(p.dir) ? p.dir : null });
              }
              const f = { ...idle(), id: newId(), kind: 'grid4', title: `Site Photos (${slots.map(s => s.label.replace(/^Figure\s+|\.$/g, '')).join('–')})`, slots, at: { lat: null, lon: null }, page: { paper: 'letter-l', m: 24, w: null, h: null }, n: (list.at(-1)?.n ?? list.length) + 1, t: Date.now() };
              list.push(f); await keepOne(f);
              if (!firstAddedId) firstAddedId = f.id;
            }
          } else {
            for (const p of chosen) {
              const facts = [...(p.date ? [['Taken', p.date.slice(0, 16).replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3')]] : []), ...(p.site ? [['Site', p.site]] : [])];
              await addPhoto({ key: p.key || p.name, file: p.file, marks: [], title: p.name.replace(/\.\w+$/, ''), facts, at: { lat: PHOTOS.located(p) ? p.lat : null, lon: PHOTOS.located(p) ? p.lon : null, dir: Number.isFinite(p.dir) ? p.dir : null }, page: { paper: 'letter-l', m: 24, w: null, h: null } });
              if (!firstAddedId) firstAddedId = list.at(-1)?.id || '';
            }
          }
          notify(); if (stage === 'move') show();
          toast(`Added ${chosen.length} photo${chosen.length === 1 ? '' : 's'} to Figures`, 3000);
          shut();
          if (reopenPreview && firstAddedId) previewAll(firstAddedId);
        } catch (err) { console.error(err); toast('Could not add photos: ' + err.message, 5000); addBtn.disabled = false; updateStat(); }
      }
    });
  }
  async function openId(id) {
    if (document.body.classList.contains('mp-guest')) return toast('Only the host can make figures in a room', 2500);
    await ready; await slideReady;
    const f = list.find(l => l.id === id); if (!f) return;
    if (f.kind === 'grid4') return openGrid4(f);
    if (!on) {
      on = true; sec = null; turn(document.body.classList.contains('bigmap')); want = null; P = paper(); LAYOUT.close?.();
      const h0 = [scene.onBeforeRender, scene.onAfterRender]; let back = null; scene.onBeforeRender = () => { if (stage === 'move' && !flat) { back?.(); back = strip(); } }; scene.onAfterRender = () => { back?.(); back = null; };
      hook = () => { back?.(); [scene.onBeforeRender, scene.onAfterRender] = h0; };
      $('tFigure').classList.add('open');
    }
    openOne(f);
  }
  function drop(f) { const i = list.indexOf(f); if (i < 0) return; list.splice(i, 1); kv.del(KEY + f.id); kv.del(PIC + f.id); if (f.kind === 'grid4') for (const sl of f.slots || []) kv.del(PIC + sl.picId); if (f === cur) { cur = idle(); ties = []; seenAt = ''; } if (stage === 'move') { show(); fit(); } notify(); }
  function dropId(id) { const f = list.find(l => l.id === id); if (f) drop(f); }
  async function restoreOne(id, meta) { await ready; if (list.some(l => l.id === id)) return; list.push({ id, ...meta }); list.sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9) || a.t - b.t); if (stage === 'move') { show(); fit(); } notify(); }
  function order(f, to) { const i = list.indexOf(f); if (i < 0) return; list.splice(i, 1); list.splice(Math.max(0, Math.min(list.length, to)), 0, f); list.forEach((l, j) => { if (l.n !== j + 1) { l.n = j + 1; keepOne(l); } }); if (stage === 'move') { show(); fit(); q(`[data-f="${f.id}"]`)?.focus(); } notify(); }
  function orderId(id, to) { const f = list.find(l => l.id === id); if (f) order(f, to); }
  function renameId(id, title) { const f = list.find(l => l.id === id); if (!f) return; f.title = title; keepOne(f); if (stage === 'move') show(); notify(); }
  function rename(f) {
    const b = q(`[data-f="${f.id}"]`), i = document.createElement('input'); if (!b) return; i.type = 'text'; i.className = 'fgName'; i.maxLength = 160; i.value = f.title; i.placeholder = titled(f); i.setAttribute('aria-label', `Name of figure ${number(f)}`); b.replaceWith(i); i.parentNode.draggable = false; i.focus(); i.select(); let done = false;
    const end = keep => { if (done) return; done = true; if (keep && i.value.trim() !== f.title) { f.title = i.value.trim(); keepOne(f); notify(); } const had = document.activeElement === i; b.lastElementChild.textContent = titled(f); if (i.isConnected) { i.parentNode.draggable = true; i.replaceWith(b); } if (had) b.focus(); }; i.onblur = () => end(true); i.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); end(true); } }; i.end = end;
  }
  const rows = q('.fgList'), rowOf = e => e.target.closest?.('[data-r]'); let drag = null;
  rows.addEventListener('contextmenu', e => { const r = rowOf(e); if (!r || busy) return; e.preventDefault(); menu(list.find(l => l.id === r.dataset.r), r, e.clientX, e.clientY); });
  rows.addEventListener('dblclick', e => e.preventDefault()); rows.addEventListener('dragstart', e => { const r = rowOf(e); if (!r) return; drag = r.dataset.r; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); });
  const mark = (r, low) => { for (const o of rows.querySelectorAll('.above,.below')) o.classList.remove('above', 'below'); r?.classList.add(low ? 'below' : 'above'); }, low = (e, r) => { const b = r.getBoundingClientRect(); return e.clientY > b.top + b.height / 2; };
  rows.addEventListener('dragover', e => { const r = rowOf(e); if (!drag || !r) return; e.preventDefault(); e.stopPropagation(); mark(r, low(e, r)); });
  rows.addEventListener('drop', e => { const r = rowOf(e); if (!drag || !r) return; e.preventDefault(); e.stopPropagation(); const f = list.find(l => l.id === drag), t = list.findIndex(l => l.id === r.dataset.r) + (low(e, r) ? 1 : 0), k = list.indexOf(f); drag = null; order(f, t > k ? t - 1 : t); });
  rows.addEventListener('dragend', () => { drag = null; mark(); });
  addEventListener('sw:figures', async () => { await ready; await read(); if (stage === 'move') { show(); fit(); } notify(); });            // a package brought some
  addEventListener('resize', () => { if (stage === 'move') setTimeout(() => shape(P), 60); });
  const OWN = /^(arrow|[wasdqe]$|shift|control|alt|meta|f\d)/i;                  // keys that move the view or belong to the browser. The other shortcuts of the app would change what is behind the frame
  addEventListener('keydown', e => { if (!on || slides || document.getElementById('packDlg') || document.getElementById('figPreview') || document.getElementById('figPhoPick') || document.getElementById('figGridEd')) return; if (e.key === 'Escape' && (busy || stage === 'edit' && !editor)) { e.stopImmediatePropagation(); return; } if (stage === 'move' && e.key === 'Escape') { const i = q('.fgName'); if (pop) shutMenu(); else if (i) i.end(false); else close(); e.stopImmediatePropagation(); } else if (stage === 'move' && e.key === 'F2' && !e.target.matches?.('input') && (e.target.closest?.('[data-r]') || cur?.id)) { e.preventDefault(); e.stopImmediatePropagation(); rename(list.find(l => l.id === (e.target.closest?.('[data-r]')?.dataset.r || cur.id))); } else if (document.getElementById('figPage')) return; else if (editor && !e.target.closest?.('#markUp')) { editor.key(e); e.stopImmediatePropagation(); } else if (!editor && !OWN.test(e.key) && !e.target.closest?.('#figBar, .fgCtx')) { if (!e.ctrlKey && !e.metaKey) e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  el.addEventListener('keydown', e => { if (!OWN.test(e.key) || e.target.matches('input,select')) e.stopPropagation(); });

  // ---- a location map around a place, also for photos ----
  function around(lat, lon, dir, span, mid = [lat, lon]) {
    const ky = 111320, kx = ky * Math.cos(lat * Math.PI / 180), r = span * .75, b = [mid[1] - r / kx, mid[0] - r / ky, mid[1] + r / kx, mid[0] + r / ky], lines = [], points = [], out = p => p[0] < b[0] || p[0] > b[2] || p[1] < b[1] || p[1] > b[3];
    for (const s of SITES) { if (siteHidden(s) || lines.length > 300) continue; for (const g of s.geoms) { if (g.type === 'point') continue; const color = siteColor(s) || (g.type === 'line' ? '#e8603c' : '#1f9e92'); if (g.flat && g.near) for (const [i, j] of g.near(b)) lines.push({ color, pts: Array.from({ length: j - i + 1 }, (_, k) => g.at(i + k)) }); else if (g.lonlat.some(p => !out(p)) || g.lonlat.length < 400) lines.push({ color, pts: g.type === 'line' ? g.lonlat : [...g.lonlat, g.lonlat[0]] }); } }
    for (const l of layers()) if (l.on) for (const p of l.pts) { const [a, o] = ll(p.E, p.N); if (!out([o, a]) && points.length < 200) points.push([o, a]); }
    return { lat, lon, dir, span, mid, lines, points };
  }
  return { get on() { return on; }, toggle: () => toggle(), section, pipe, close, openId, renameId, orderId, dropId, restoreOne, previewAll, allPages, toSlides, pickPhotos, get sec() { return sec; }, around, get cur() { return cur; }, get live() { return live; }, get list() { return list; }, get stage() { return stage; }, get flat() { return flat; }, flatShot, paper, addPhoto, photoOf, photoSet, get size() { return size(); } };
})();

export { FIG };
