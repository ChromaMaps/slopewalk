import 'sw/pins';   // keeps the start-up order: this file runs right after pins.js
import * as THREE from 'three';
import { $, PHONE, TOUCH, tick, toast, esc, renderer, scene, camera, orbit, plc, kick, kv, T, mode, vex } from 'sw/core';
import { heightAt, inTerrain } from 'sw/load-terrain';
import { utm, flyToLL } from 'sw/map';
import { SITES } from 'sw/sites-3d';
import { truck, groundY } from 'sw/truck';
import { heli } from 'sw/heli';
import { PAD } from 'sw/gamepad-touch';
import { LAYOUT } from 'sw/layout';
import { LMAP } from 'sw/controls-ui';
import { MYCREW } from 'sw/tow-crew';

// ======================================================================
//  PHOTOS: link a folder of JPEGs; each photo with GPS becomes a glass bubble on the terrain (or in the air,
//  where its altitude is well above the ground). Bubbles bob, drift apart, and get nudged by you.
//  Click one to open the photo. Files are read in the browser and never uploaded.
// ======================================================================
const PHOTO_RE = /\.(jpe?g|png|webp)$/i;
const PHOTOS = (() => {
  const P = $('p_photos');
  P.insertAdjacentHTML('beforeend', `
    <div class="row"><button class="primary" id="phOpen">Link photo folder</button><button id="phShow" class="hidden">Hide bubbles</button></div>
    <div class="stat" id="phStat">Geotagged photos. Year and site subfolders are read. Stays on your device.</div>
    <div class="group hidden" id="phYearsG"><label>Years</label><div class="seg" role="group" aria-label="Years shown" id="phYears"></div></div>
    <div class="group" title="Photo altitudes can use a different height datum from the LiDAR. Shift them here if aerial bubbles sit too high or low."><label>Altitude shift</label>
      <input type="range" id="phAlt" min="-40" max="40" step="1" value="0"><span id="phAltV">0 m</span></div>
    <div class="group"><label>Open photos</label><div class="seg" role="group" aria-label="How photos open" id="phStyle"><button type="button" data-s="bloom" class="on">Bloom</button><button type="button" data-s="flip">Flip</button></div></div>
    <div id="phList"></div>`);
  const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true; inp.setAttribute('webkitdirectory', ''); inp.className = 'hidden'; document.body.appendChild(inp);
  document.body.insertAdjacentHTML('beforeend', `<div id="phView" class="hidden" role="dialog" aria-label="Photo">
      <button class="gb x" id="phX" title="Close (Esc / B)">✕</button><div class="side"><button class="gb" id="phSight" title="Show where this photo looks on the terrain (S)"><svg class="ico" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17L3 5a11 11 0 0 1 14 0z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="10" cy="17" r="1.6" fill="currentColor"/></svg><span class="t">Sightline</span></button>${PHONE ? '' : `<button class="gb" id="phMark" title="Draw callouts, arrows and areas on this photo (M)"><svg class="ico" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 16l1-4L14 3l3 3-9 9z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="t">Mark up</span></button>`}</div><button class="gb nav l" id="phPrev" title="Previous (←)">‹</button><button class="gb nav r" id="phNext" title="Next (→)">›</button>
      <img id="phImg" alt=""><div class="cap" id="phCap"></div>
      <div id="phReel" aria-label="Photos on this terrain"><div id="phReelS"></div><div id="phReelN"><b id="phReelC"></b><span id="phReelH"></span></div></div></div>
    <div id="phRing"></div><div id="phHint" class="hidden">Click to open photo</div><div id="phTag" class="hidden"></div>`);
  let list = [], shown = true, altShift = 0, cur = -1, url = null, style = 'bloom';
  try { style = localStorage.getItem('sw.phStyle') || 'bloom'; } catch (e) {}
  const segSet = () => document.querySelectorAll('#phStyle button').forEach(b => b.classList.toggle('on', b.dataset.s === style));
  segSet(); $('phStyle').onclick = e => { const b = e.target.closest('button'); if (!b) return; style = b.dataset.s; segSet(); try { localStorage.setItem('sw.phStyle', style); } catch (err) {} };
  const group = new THREE.Group(); scene.add(group);
  // ground knot where the string meets the ground: a soft shadow with a small white bead (always faces you, so it can't sink into slopes)
  const pinMat = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 8, 32, 32, 31); gr.addColorStop(0, 'rgba(0,0,0,.35)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#f4f8fa'; g.beginPath(); g.arc(32, 32, 6, 0, 7); g.fill();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false }); })();
  const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'], compass = d => DIRS[Math.round(((d % 360) + 360) % 360 / 45) % 8];

  // ---------- EXIF (GPS + date + orientation) from the first 256 KB ----------
  async function exif(file) {
    if (file.type && file.type !== 'image/jpeg' && !/\.jpe?g$/i.test(file.name)) return null;
    const b = new DataView(await file.slice(0, 262144).arrayBuffer());
    if (b.byteLength < 4 || b.getUint16(0) !== 0xFFD8) return null;
    let o = 2;
    while (o + 4 < b.byteLength) {
      const m = b.getUint16(o), len = b.getUint16(o + 2);
      if (m === 0xFFE1 && b.getUint32(o + 4) === 0x45786966) return tiff(b, o + 10);
      if ((m & 0xFF00) !== 0xFF00 || m === 0xFFDA) break;
      o += 2 + len;
    }
    return null;
  }
  function tiff(b, t) {
    const le = b.getUint16(t) === 0x4949, u16 = o => b.getUint16(o, le), u32 = o => b.getUint32(o, le);
    const rat = o => { const d = u32(o + 4); return d ? u32(o) / d : NaN; };
    const ifd = off => { const out = {}; if (off <= 0 || t + off + 2 > b.byteLength) return out; const n = u16(t + off);
      for (let i = 0; i < n; i++) { const e = t + off + 2 + i * 12; if (e + 12 > b.byteLength) break;
        const tag = u16(e), type = u16(e + 2), cnt = u32(e + 4), vo = (type === 5 || type === 10 || (type === 2 && cnt > 4) || (type === 3 && cnt > 2) || (type === 4 && cnt > 1)) ? t + u32(e + 8) : e + 8;
        try {
          if (type === 5) out[tag] = Array.from({ length: cnt }, (_, k) => rat(vo + k * 8));
          else if (type === 2) out[tag] = String.fromCharCode(...Array.from({ length: Math.max(0, cnt - 1) }, (_, k) => b.getUint8(vo + k)));
          else if (type === 3) out[tag] = u16(vo); else if (type === 4) out[tag] = u32(vo); else if (type === 1 || type === 7) out[tag] = b.getUint8(vo);
        } catch (err) {} }
      return out; };
    const i0 = ifd(u32(t + 4)), g = ifd(i0[0x8825] || 0), x = ifd(i0[0x8769] || 0);
    const dms = a => a && a.length === 3 ? a[0] + a[1] / 60 + a[2] / 3600 : NaN;
    let lat = dms(g[2]), lon = dms(g[4]);
    if (g[1] === 'S') lat = -lat; if (g[3] === 'W') lon = -lon;
    const alt = g[6] ? g[6][0] * (g[5] === 1 ? -1 : 1) : NaN, dir = g[17] ? g[17][0] : NaN;
    return { lat, lon, alt, dir, date: x[0x9003] || i0[0x0132] || '', orient: i0[0x0112] || 1 };
  }

  // ---------- bubble texture: the photo in a circle under a shared glass highlight ----------
  const BUBBLE_S = 256;
  let glassOverlay = null;
  function getGlassOverlay() {
    if (glassOverlay) return glassOverlay;
    const S = BUBBLE_S, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
    g.save(); g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 6, 0, 7); g.clip();
    // glass, no outline: the edge darkens like a lens, a faint soap-film tint, a soft top-left highlight and a small low reflection
    let gr = g.createRadialGradient(S / 2, S / 2, S * 0.3, S / 2, S / 2, S / 2 - 6); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.8, 'rgba(8,16,22,.18)'); gr.addColorStop(1, 'rgba(8,16,22,.55)'); g.fillStyle = gr; g.fillRect(0, 0, S, S);
    if (g.createConicGradient) { const cg = g.createConicGradient(0.6, S / 2, S / 2); for (const [k, col] of [[0, '#7fd4ff'], [0.25, '#c69bff'], [0.5, '#ffd28a'], [0.75, '#9bffcf'], [1, '#7fd4ff']]) cg.addColorStop(k, col);
      g.globalAlpha = 0.16; g.globalCompositeOperation = 'screen'; g.fillStyle = cg; g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 6, 0, 7); g.arc(S / 2, S / 2, S / 2 - 22, 0, 7, true); g.fill(); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; }
    gr = g.createRadialGradient(S * 0.34, S * 0.28, 2, S * 0.34, S * 0.28, S * 0.36); gr.addColorStop(0, 'rgba(255,255,255,.7)'); gr.addColorStop(0.35, 'rgba(255,255,255,.16)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, S, S);
    gr = g.createRadialGradient(S * 0.68, S * 0.76, 1, S * 0.68, S * 0.76, S * 0.12); gr.addColorStop(0, 'rgba(255,255,255,.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, S, S);
    g.restore();
    return (glassOverlay = c);
  }
  async function bubbleTex(rec) {
    const S = BUBBLE_S, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
    try {
      const bm = await createImageBitmap(rec.file, { resizeWidth: 320, resizeQuality: 'medium', imageOrientation: 'from-image' });
      const k = Math.max(S / bm.width, S / bm.height), w = bm.width * k, h = bm.height * k;
      g.save(); g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 6, 0, 7); g.clip(); g.drawImage(bm, (S - w) / 2, (S - h) / 2, w, h); bm.close && bm.close();
      g.restore();
    } catch (e) { g.save(); g.fillStyle = '#33424b'; g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 6, 0, 7); g.fill(); g.restore(); }
    g.drawImage(getGlassOverlay(), 0, 0);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    rec.thumb = c; return tex;
  }

  // ---------- load a folder or dropped JPEG files ----------
  // Photos are added to the ones already there; the same file twice counts once. A photo without a location waits in the
  // Layers panel until it is dragged onto the ground. Where it was put is remembered on this device.
  const HOME = 'Geotagged photos. Year and site subfolders are read. Stays on your device.', NOWHERE = 'No location';
  const keyOf = f => f.name + '|' + f.size + '|' + f.lastModified, located = r => isFinite(r.lat) && isFinite(r.lon);
  let spots = {}; try { spots = JSON.parse(localStorage.getItem('sw.phSpots')) || {}; } catch (e) {}
  const keepSpots = () => { const k = Object.keys(spots); for (const x of k.slice(0, Math.max(0, k.length - 3000))) delete spots[x]; try { localStorage.setItem('sw.phSpots', JSON.stringify(spots)); } catch (e) {} };
  let nextId = 0;
  // Marks drawn on a photo are kept on this device under the photo's own key, never in the photo. src/mark-editor.js draws them.
  const MARK = 'marks:', marksP = kv.startsWith(MARK), loadEditor = () => import('../mark-editor.js?v=12'); let editor = null, marking = false, markFail = false;
  async function keepMarks(r, m) {
    r.marks = m.length ? m : null; r.shot = null; const k = keyOf(r.file), all = await marksP; if (m.length) all.set(k, m); else all.delete(k);
    try { await kv.keep(MARK + k, m.length ? m : null); } catch (e) { if (!markFail) toast('This browser cannot keep the marks. Save the picture before you close the page.', 6000); markFail = true; }
  }
  // The open photo with its marks, for the viewer. The original file stays as it is.
  async function shotOf(r) {
    if (!r.marks) return r.file; if (r.shot) return r.shot;
    const u = URL.createObjectURL(r.file); try { const E = await loadEditor(); return r.shot = await E.flatten(await E.loadImage(u), r.marks, { most: 2400, quality: .9 }); } catch (e) { console.warn('Marks', e); return r.file; } finally { URL.revokeObjectURL(u); }
  }
  // Names within 300 m of a photo, the closest first: ready to use as labels
  async function namesNear(r) {
    if (!located(r)) return []; const far = 300, ky = 111320, kx = ky * Math.cos(r.lat * Math.PI / 180), box = [r.lon - far / kx, r.lat - far / ky, r.lon + far / kx, r.lat + far / ky], best = new Map();
    const say = (name, d) => { if (name && name !== '(unnamed)' && d <= far && !(best.get(name) <= d)) best.set(name, d); }, xy = p => [(p[0] - r.lon) * kx, (p[1] - r.lat) * ky];
    const line = P => { let d = P.length ? Math.hypot(...P[0]) : Infinity; for (let i = 1; i < P.length; i++) { const [a, b] = [P[i - 1], P[i]], dx = b[0] - a[0], dy = b[1] - a[1], q = dx * dx + dy * dy, t = q ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / q)) : 0; d = Math.min(d, Math.hypot(a[0] + t * dx, a[1] + t * dy)); } return d; };
    for (const s of SITES) for (const g of s.geoms) say(s.name, g.flat && g.near ? Math.min(Infinity, ...g.near(box).map(([a, b]) => line(Array.from({ length: b - a + 1 }, (_, i) => xy(g.at(a + i)))))) : line([...g.lonlat, ...(g.type === 'poly' ? [g.lonlat[0]] : [])].map(xy)));
    try { const { INSTR } = await import('sw/instruments'); for (const o of INSTR.stations) for (const x of o.items) say(x.n, line([xy([o.lon, o.lat])])); } catch (e) {}
    return [...best].sort((a, b) => a[1] - b[1]).slice(0, 12).map(b => b[0]);
  }
  // The page of a photo: the location map where it has a place, and what is known about it
  async function pageOf(r, im, marks) {
    const [{ open }, { FIG }, title] = await Promise.all([import('../figure-page.js?v=14'), import('../figure-core.js?v=13'), kv.get('title:' + keyOf(r.file))]), had = await FIG.photoOf(keyOf(r.file)), facts = []; if (!editor) return;
    if (isFinite(r.dir)) facts.push(['Looking', `${compass(r.dir)}, ${Math.round(r.dir) % 360}°`]); if (r.date) facts.push(['Taken', r.date.slice(0, 16).replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3')]);
    if (located(r)) { const [E, N] = utm(r.lat, r.lon); facts.push(['Position' + (r.hand ? ', placed by hand' : ', from the phone or drone'), `${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}`]); const z = heightAt(E, N); if (isFinite(z)) facts.push(['Ground elevation', `${z.toFixed(1)} m, from LiDAR`]); }
    open({ image: im, marks, title: had?.title || title || '', setTitle: t => { kv.set('title:' + keyOf(r.file), t); FIG.photoSet(keyOf(r.file), { title: t }); }, setNo: t => FIG.photoSet(keyOf(r.file), { no: t }), facts, map: located(r) ? FIG.around(r.lat, r.lon, r.dir, 300) : null, page: had?.page || FIG.paper(), setPage: p => FIG.paper(p), ...(had && { kept: had.kept, no: had.no }),
      add: o => FIG.addPhoto({ ...o, key: keyOf(r.file), file: r.file, marks, facts, at: located(r) ? { lat: r.lat, lon: r.lon, dir: isFinite(r.dir) ? r.dir : null } : { lat: null, lon: null, dir: null } }), kv, toast, esc, back: () => document.getElementById('markUp')?.focus() });
  }
  const cleanMarks = async m => { try { return (await import('../marks.js?v=6')).clean(m); } catch (e) { console.warn('Marks', e); return []; } };
  async function markUp(r) {
    if (PHONE || marking || !r) return; marking = true; const u = URL.createObjectURL(r.file); let changed = false;
    try {
      const [E, near] = await Promise.all([loadEditor(), namesNear(r)]);
      editor = await E.open({ name: r.name, src: u, marks: r.marks, near, toast, esc, more: [{ text: 'PDF page', title: 'Put it on a page with your title block', go: (im, m) => pageOf(r, im, m) }], save: m => { changed = true; keepMarks(r, m); }, done: () => {
        URL.revokeObjectURL(u); editor = null; marking = false; if (changed) { rev++; markDots(); if (list[cur] === r) open(cur); } } });
    } catch (e) { console.warn('Mark up', e); URL.revokeObjectURL(u); editor = null; marking = false; toast(`Could not open ${r.name}: ${e.message}`, 4000); }
  }
  // The open photo is known by its place in the list, so that follows every change
  function setList(L) { const c = cur >= 0 ? list[cur] : null; list = L.sort((a, b) => (a.date || a.name).localeCompare(b.date || b.name)); if (c) { const k = list.indexOf(c); if (k < 0) shutNow(); else cur = k; } }
  function sayCount() {
    const n = list.length, no = list.filter(r => !located(r)).length;
    $('phStat').innerHTML = n ? `<b>${n}</b> photo${n === 1 ? '' : 's'}` + (no ? ` · ${no} without a location` : '') + ' · read in your browser, never uploaded' : HOME;
    $('phShow').classList.toggle('hidden', !n);
  }
  async function loadPhotoFiles(rawFiles) {
    const all = [...rawFiles], files = all.filter(f => PHOTO_RE.test(f.name)), heic = all.filter(f => /\.hei[cf]$/i.test(f.name)).length;
    if (!files.length) { if (heic) toast(`${heic} HEIC photo${heic === 1 ? '' : 's'} skipped: save ${heic === 1 ? 'it' : 'them'} as JPEG first`, 5000); else $('phStat').textContent = 'No photos in that folder.'; return; }
    const run = linkGen, have = new Set(list.map(r => keyOf(r.file))), added = []; let n = 0; reading++;
    try {
      await pool(files, 6, async f => {                 // a few reads in flight at once: slow storage (phones, synced folders) costs one wait, not one per photo
        const key = keyOf(f);
        if (have.has(key)) { const old = f._marks && list.find(q => keyOf(q.file) === key); if (old && !old.marks) await keepMarks(old, await cleanMarks(f._marks)); return; }      // your own marks on it stay
        have.add(key);
        let x = null; try { x = await exif(f); } catch (err) {}
        if (run !== linkGen) return;
        const r = { id: ++nextId, file: f, name: f.name, alt: NaN, dir: NaN, date: '', orient: 1, ...x };
        if (!located(r) || (r.lat === 0 && r.lon === 0)) { r.lat = r.lon = NaN; if (f._at) spots[key] ||= f._at; if (spots[key]) { [r.lat, r.lon] = spots[key]; r.alt = NaN; r.hand = true; } }
        r.marks = (await marksP).get(key) || null; if (!r.marks && f._marks) { const m = await cleanMarks(f._marks); if (m.length) await keepMarks(r, m); }
        if (run !== linkGen) return;
        added.push(Object.assign(r, where(f, r))); if (++n % 25 === 0) $('phStat').textContent = `Reading… ${n} of ${files.length}`;
      });
    } finally { reading--; }
    if (run !== linkGen) return;                        // the photos were cleared meanwhile
    const now = new Set(list.map(r => keyOf(r.file)));  // two drops at once can hold the same file
    const fresh = added.filter(r => !now.has(keyOf(r.file))), no = fresh.filter(r => !located(r)).length;
    setList([...list, ...fresh]); buildYears(); sayCount();
    toast(!fresh.length ? 'Those photos are already here' : `Added ${fresh.length} photo${fresh.length === 1 ? '' : 's'}` + (no ? `. ${no} without a location: ${PHONE ? 'see the list' : 'drag them from the Layers panel onto the ground'}` : !T ? '. Load LiDAR around them to see the bubbles' : '') + (heic ? `. ${heic} HEIC skipped: save as JPEG` : ''), no || heic ? 6500 : 3500);
    if (fresh.length) await refresh();
  }
  // Brings the bubbles up to date: only what changed when the terrain is the same
  // rev: goes up whenever dots on the 2D map must be drawn again
  let rev = 0;
  async function refresh() { rev++; if (document.body.classList.contains('bigmap')) LMAP.photos(); if (T && placedFor === T) { await syncStream(); renderList(); } else await place(); kick(); }
  const bubble = r => { r.base = null; r.o = new THREE.Vector3(); r.v = new THREE.Vector3(); r.ph = Math.random() * 6.28; r.wob = 0.05; r.hov = 0; r.pop = 0; };
  function moveTo(r, lat, lon) {                        // null: off the map again
    const key = keyOf(r.file); delete spots[key];
    if (lat == null) { r.lat = r.lon = NaN; r.hand = false; } else { r.lat = lat; r.lon = lon; r.hand = true; spots[key] = [+lat.toFixed(7), +lon.toFixed(7)]; }
    keepSpots(); dropBubbles([r]); r.E = r.N = NaN; r.in = false; r.base = null; Object.assign(r, where(r.file, r));
    buildYears(); sayCount(); return refresh();
  }
  function removePhotos(gone) {                         // returns the way back
    const out = new Set(gone); dropBubbles(gone); for (const r of gone) r.in = false;
    setList(list.filter(r => !out.has(r))); buildYears(); sayCount(); refresh();
    return () => { const now = new Set(list.map(r => keyOf(r.file))); setList([...list, ...gone.filter(r => !now.has(keyOf(r.file)))]); buildYears(); sayCount(); return refresh(); };
  }
  inp.onchange = e => { const fs = [...e.target.files]; e.target.value = ''; loadPhotoFiles(fs); };
  $('phOpen').onclick = e => { e.currentTarget.blur(); inp.click(); };
  // f._path: the path of a file in a dropped folder. A photo without a location is in a group of its own.
  // top/2024/Site A/IMG.jpg → year 2024, site "Site A". A year folder anywhere in the path counts; otherwise the photo's own date.
  function where(f, x) {
    if (!located(x)) return { year: '', site: '', grp: NOWHERE };
    const dirs = (f._path || f.webkitRelativePath || '').split('/').slice(1, -1), yi = dirs.findIndex(d => /^(19|20)\d\d$/.test(d));
    const year = yi >= 0 ? dirs[yi] : (/^\d{4}/.test(x.date || '') ? x.date.slice(0, 4) : 'Undated');
    const site = dirs.filter((d, i) => i !== yi).join(' / ');
    return { year, site, grp: year + (site ? ' · ' + site : '') };
  }
  // years: one chip each (only when there's more than one); a hidden year drops its bubbles but stays in the list
  const hideYears = new Set(), hideGroups = new Set(), open_ = new Set();
  const shows = r => located(r) && !hideYears.has(r.year) && !hideGroups.has(r.grp);
  function buildYears() {
    const ys = [...new Set(list.filter(located).map(r => r.year))].sort().reverse();
    $('phYearsG').classList.toggle('hidden', ys.length < 2);
    $('phYears').innerHTML = ys.map(y => `<button type="button" data-y="${esc(y)}" class="${hideYears.has(y) ? '' : 'on'}">${esc(y)}</button>`).join('');
  }
  $('phYears').onclick = e => { const b = e.target.closest('button'); if (!b) return; b.blur(); const y = b.dataset.y;
    if (hideYears.has(y)) hideYears.delete(y); else hideYears.add(y); buildYears(); refresh(); };
  $('phShow').onclick = e => { e.currentTarget.blur(); setVisible(!shown); };
  $('phAlt').oninput = e => { altShift = +e.target.value; $('phAltV').textContent = (altShift > 0 ? '+' : '') + altShift + ' m'; for (const r of list) r.base = null; kick(); };

  function clear() {
    gen++; linkGen++;                                              // cancel any placement still decoding
    dropBubbles(list);
    group.clear(); list = []; $('phList').innerHTML = ''; $('phYearsG').classList.add('hidden');
  }
  async function pool(items, n, fn) {                  // run fn over items, at most n at a time
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const j = i++; await fn(items[j], j); } }));
  }
  // bubbles for the photos over the loaded terrain; the list shows all of them
  let placedFor = null;
  let linkGen = 0, reading = 0;                         // reading: folders being read now. linkGen changes when the photos are cleared
  let gen = 0;                                          // each placement run has a number; an older run that wakes up late throws its work away
  function zeroTex(tex) {
    if (!tex) return;
    if (tex.image && tex.image.tagName === 'CANVAS') { tex.image.width = 0; tex.image.height = 0; }
    tex.dispose();
  }
  function dropBubbles(L) { for (const r of L) {
    if (r.sp) { group.remove(r.sp); zeroTex(r.sp.material.map); r.sp.material.dispose(); r.sp = null; }
    if (r.thumb) { r.thumb.width = 0; r.thumb.height = 0; r.thumb = null; }
    if (r.line) { group.remove(r.line); r.line.geometry.dispose(); r.line.material.dispose(); r.line = null; }
    if (r.pin) { group.remove(r.pin); r.pin = null; }                                     // shared material
    if (r.lab) { group.remove(r.lab); zeroTex(r.lab.material.map); r.lab.material.dispose(); r.lab = null; r.labFor = null; } } }
  async function place() {
    const my = ++gen, L = list;
    placedFor = T;
    dropBubbles(L);
    for (const r of list) {
      if (located(r)) [r.E, r.N] = utm(r.lat, r.lon); r.in = shows(r) && inTerrain(r.E, r.N);
      bubble(r);
    }
    renderList();
    const nIn = list.filter(r => r.in).length;
    if (nIn > 150) toast(`${nIn} photos on this terrain. Turn off some years in Photos to keep it smooth.`, 4500);
    let k = 0, stale = false;
    await pool(list.filter(r => r.in), 3, async r => {
      if (stale) return;
      const tex = await bubbleTex(r);
      if (my !== gen || L !== list) { zeroTex(tex); r.thumb = null; stale = true; return; }  // superseded by a newer link / area while the photo was decoding
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
      r.sp = new THREE.Sprite(mat); r.sp.renderOrder = 5; r.sp.userData.rec = r; group.add(r.sp);
      r.pin = new THREE.Sprite(pinMat); r.pin.renderOrder = 4; r.pin.visible = false; group.add(r.pin);
      listThumb(r);
      if (++k % 8 === 0) { kick(); await tick(); if (my !== gen || L !== list) stale = true; }
    });
    if (!stale) kick();
  }
  // the list: one row per folder (year · site), opened by a click; rows inside only exist while open, so thousands of photos stay light
  function renderList() {
    const G = new Map(); list.forEach((r, i) => { if (!G.has(r.grp)) G.set(r.grp, []); G.get(r.grp).push(i); });
    const keys = [...G.keys()].sort((a, b) => b.localeCompare(a)), one = keys.length === 1;
    $('phList').innerHTML = keys.map(k => { const ix = G.get(k), here = ix.filter(i => list[i].in).length, op = one || open_.has(k) || (!open_.size && here > 0 && here < 60);
      if (op) open_.add(k);
      return (one ? '' : `<div class="grp${op ? ' open' : ''}" data-g="${esc(k)}"><span class="ch">›</span><span>${esc(k)}</span><span class="n">${ix.length}${here ? ` · ${here} here` : ''}</span></div>`) +
        (op ? ix.map(i => { const r = list[i]; return `<div class="it${r.in ? '' : ' out'}" data-i="${i}"><canvas width="76" height="76"></canvas><div style="min-width:0"><div class="t">${esc(r.name)}</div>
      <div class="s">${r.date ? esc(r.date.slice(0, 16).replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3')) + ' · ' : ''}${r.in ? 'on this terrain' : !located(r) ? 'no location' : shows(r) ? 'outside the loaded area' : 'hidden'}</div></div></div>`; }).join('') : '');
    }).join('');
    for (const c of $('phList').querySelectorAll('.it canvas')) {
      const r = list[+c.parentElement.dataset.i];
      if (r && r.thumb) c.getContext('2d').drawImage(r.thumb, 0, 0, 76, 76);
    }
  }
  function listThumb(r) { const c = $('phList').querySelector(`[data-i="${list.indexOf(r)}"] canvas`); if (c && r.thumb) c.getContext('2d').drawImage(r.thumb, 0, 0, 76, 76); }
  $('phList').addEventListener('click', async e => {
    const g = e.target.closest('.grp'); if (g) { const k = g.dataset.g; if (open_.has(k)) open_.delete(k); else open_.add(k); if (!open_.size) open_.add('\u0000'); renderList(); return; }
    const it = e.target.closest('.it'); if (!it) return; const r = list[+it.dataset.i];
    LAYOUT.close(); go(r);
  });
  async function go(r) {                                // shows the photo, or takes you to where it is
    if (r.in || !located(r)) return open(list.indexOf(r));
    if (!shows(r)) { hideYears.delete(r.year); hideGroups.delete(r.grp); buildYears(); }
    if (typeof flyToLL === 'function') await flyToLL(r.lat, r.lon, r.name);
  }

  // ---------- height: on the ground, or in the air when the photo was taken well above it ----------
  function baseY(r) {
    const g = heightAt(r.E, r.N); if (!isFinite(g)) return null;
    const a = r.alt + altShift; r.aerial = isFinite(a) && a - g > 12;
    r.agl = isFinite(a) ? a - g : NaN;
    return { ground: g, z: r.aerial ? a : g + 2.4 };
  }
  // ---------- bubble physics ----------
  // Each bubble floats on a soft spring around its photo spot and wanders a little (buoyant drift). Neighbours bounce off each
  // other, you (walking, flying, the truck) push it away, the helicopter's downwash blows it outward, and it never sinks into
  // the ground. Every bump adds to a jelly wobble that rings down; hovering swells it slightly, clicking pops it.
  const tmp = new THREE.Vector3(), home = new THREE.Vector3(), pusher = new THREE.Vector3();
  let activeT = 0, hovered = null, onScreen = 0; const frus = new THREE.Frustum(), pm = new THREE.Matrix4();
  function push(r, from, radius, strength, up) {                 // radial shove away from a point, falls off to 0 at radius
    const dx = r.sp.position.x - from.x, dy = r.sp.position.y - from.y, dz = r.sp.position.z - from.z, d = Math.hypot(dx, dy, dz);
    if (d >= radius) return false;
    const k = (1 - d / radius) * strength, n = d > 1e-3 ? 1 / d : 0;
    r.v.x += (n ? dx * n : Math.cos(r.ph)) * k; r.v.y += (n ? dy * n : 0) * k * 0.4 + up * k; r.v.z += (n ? dz * n : Math.sin(r.ph)) * k;
    r.wob = Math.min(0.09, r.wob + k * 0.002); return true;
  }
  function textSprite(txt) {
    const c = document.createElement('canvas'); c.width = 200; c.height = 64; const g = c.getContext('2d');
    g.fillStyle = 'rgba(15,20,24,.7)'; g.beginPath(); g.roundRect(4, 6, 192, 52, 26); g.fill(); g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 2; g.stroke();
    g.fillStyle = '#f4f8fa'; g.font = '600 26px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, 100, 33);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false, depthTest: false })); sp.renderOrder = 6; return sp;
  }
  // the hover tag over a bubble: name, date, which way it faces, how far away
  let tagHidden = true, tagDistEl = null;
  function tagFor(r) {
    if (!r || cur >= 0) { if (!tagHidden) { $('phTag').classList.add('hidden'); tagHidden = true; } return; }
    const el = $('phTag'), b = bubbleOnScreen(r);
    if (!b) { if (!tagHidden) { el.classList.add('hidden'); tagHidden = true; } return; }
    if (el.dataset.i !== String(r.id)) {
      el.dataset.i = String(r.id);
      const dt = r.date ? r.date.slice(0, 10).replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3') : '';
      el.innerHTML = `<div><b>${esc(r.name)}</b></div><div class="s">${[dt, isFinite(r.dir) ? 'facing ' + compass(r.dir) + ' ' + Math.round(r.dir) + '°' : '', '<span class="m"></span>'].filter(Boolean).join(' · ')}</div>`;
      tagDistEl = el.querySelector('.m');
    }
    if (tagDistEl) tagDistEl.textContent = Math.round(Math.hypot(camera.position.x - (r.E - T.cx), camera.position.z - (T.cy - r.N))) + ' m';
    el.style.left = b.x + 'px'; el.style.top = (b.y - b.r - 8) + 'px'; el.classList.remove('hidden'); tagHidden = false;
  }
  const activeRecs = [], activeSprites = [], _grid = new Map();
  function bouncePair(r, q, dt) {
    const A = r.sp.position, B = q.sp.position, dx = A.x - B.x, dy = A.y - B.y, dz = A.z - B.z, m = (r.size + q.size) * 0.5;
    if (dx >= m || dx <= -m || dz >= m || dz <= -m) return;
    const dd = Math.hypot(dx, dy, dz);
    if (dd < m) {
      const k = (m - dd) / m * 60 * dt, n = dd > 1e-3 ? 1 / dd : 0;
      const fx = (n ? dx * n : Math.cos(r.ph)) * k, fy = dy * n * k * 0.5, fz = (n ? dz * n : Math.sin(r.ph)) * k;
      r.v.x += fx; r.v.y += fy; r.v.z += fz; r.wob = Math.min(0.08, r.wob + k * 0.004);
      q.v.x -= fx; q.v.y -= fy; q.v.z -= fz; q.wob = Math.min(0.08, q.wob + k * 0.004);
    }
  }
  function frame(dt) {
    if (placedFor !== T && list.length && !reading) { place(); return; }
    if (!T || !shown || !group.children.length) { activeT = 0; $('phTag').classList.add('hidden'); return; }
    dt = Math.min(dt, 0.05);
    const t = performance.now() / 1000, cam = camera.position;
    activeRecs.length = 0;
    for (let i = 0; i < list.length; i++) if (list[i].sp) activeRecs.push(list[i]);
    const R = activeRecs;
    let near = false; onScreen = 0; frus.setFromProjectionMatrix(pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    // neighbours bounce apart: O(N) spatial hash when > 24 bubbles, symmetric half-loop otherwise
    const rn = R.length;
    if (rn > 1) {
      if (rn <= 24) {
        for (let i = 0; i < rn; i++) if (R[i].size) for (let j = i + 1; j < rn; j++) if (R[j].size) bouncePair(R[i], R[j], dt);
      } else {
        let maxS = 4; for (let i = 0; i < rn; i++) if (R[i].size > maxS) maxS = R[i].size;
        const cell = Math.max(8, maxS * 1.1), invC = 1 / cell;
        _grid.clear();
        for (let i = 0; i < rn; i++) {
          const r = R[i]; if (!r.size) continue;
          const cx = Math.floor(r.sp.position.x * invC), cz = Math.floor(r.sp.position.z * invC);
          const key = cx * 73856093 ^ cz * 19349663;
          let b = _grid.get(key); if (!b) { b = []; _grid.set(key, b); }
          b.push(r); r._cx = cx; r._cz = cz;
        }
        for (let i = 0; i < rn; i++) {
          const r = R[i]; if (!r.size) continue;
          const cx = r._cx, cz = r._cz;
          for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) {
            const b = _grid.get((cx + ox) * 73856093 ^ (cz + oz) * 19349663);
            if (!b) continue;
            for (let k = 0; k < b.length; k++) { const q = b[k]; if (q.id > r.id) bouncePair(r, q, dt); }
          }
        }
      }
    }
    for (const r of R) {
      if (!r.base) r.base = baseY(r); if (!r.base) continue;
      home.set(r.E - T.cx, (r.base.z - T.z0) * vex, T.cy - r.N);
      const d = cam.distanceTo(r.sp.position);
      const size = Math.max(2.6, Math.min(4.5, d * 0.12), d * 0.035); r.size = size;   // grows with distance so far ones stay readable; never smaller than 2.6 m up close (you nudge it away before it fills the view)
      // buoyant drift: a slow wandering target around home
      const wx = Math.sin(t * 0.23 + r.ph) + 0.5 * Math.sin(t * 0.51 + r.ph * 2.1), wz = Math.cos(t * 0.19 + r.ph * 1.3) + 0.5 * Math.sin(t * 0.43 + r.ph);
      const tx = wx * size * 0.12, tz = wz * size * 0.12, ty = Math.sin(t * 0.9 + r.ph) * size * 0.07 + size * 0.5;
      r.v.x += (tx - r.o.x) * 5 * dt; r.v.y += (ty - r.o.y) * 5 * dt; r.v.z += (tz - r.o.z) * 5 * dt;
      // you, your vehicle, the rotor wash
      if (push(r, cam, size * 3.5, 90 * dt, 0.15)) near = true;
      if (mode === 'drive' && truck) { pusher.copy(truck.pos); pusher.y += 1.5; if (push(r, pusher, size + 4, 120 * dt, 0.3)) near = true; }
      if (mode === 'heli' && heli && !heli.landed) {
        const hx = r.sp.position.x - heli.pos.x, hz = r.sp.position.z - heli.pos.z, hd = Math.hypot(hx, hz), below = heli.pos.y - r.sp.position.y;
        if (hd < 30 && below > -4 && below < 45) { const k = (1 - hd / 30) * (1 - Math.max(0, below) / 45) * 160 * dt * (heli.rpm || 1), n = hd > 0.1 ? 1 / hd : 0;
          r.v.x += (n ? hx * n : 1) * k; r.v.z += (n ? hz * n : 0) * k; r.v.y -= k * 0.25; r.wob = Math.min(0.09, r.wob + k * 0.003); near = true; }
      }
      // integrate, with air drag; stay above the ground
      r.v.multiplyScalar(Math.exp(-dt * 2.2)); r.o.addScaledVector(r.v, dt);
      const px = home.x + r.o.x, pz = home.z + r.o.z, gy = groundY(px, pz) * vex, minY = (isFinite(gy) ? gy : home.y) + size * 0.5 + 0.2;
      let py = home.y + r.o.y; if (py < minY) { py = minY; r.o.y = minY - home.y; if (r.v.y < 0) { r.wob = Math.min(0.08, r.wob - r.v.y * 0.01); r.v.y *= -0.45; } }
      r.sp.position.set(px, py, pz); if (d < 2500 && frus.containsPoint(r.sp.position)) onScreen++;
      // jelly wobble + hover swell + click pop
      r.wob *= Math.exp(-dt * 2.2); r.wob = Math.max(r.wob, 0.012 + Math.min(0.04, r.v.length() * 0.004));
      r.hov += ((hovered === r ? 1 : 0) - r.hov) * Math.min(1, dt * 8); r.pop *= Math.exp(-dt * 6);
      const ws = r.wob * Math.sin(t * 8.5 + r.ph), sc = size * (1 + 0.08 * r.hov + 0.18 * r.pop);
      r.sp.scale.set(sc * (1 + ws), sc * (1 - ws * 0.8), 1);
      // Aerial photos get a straight dashed drop line and a height tag; ground photos float free (allocate line lazily only for aerial).
      const fade = Math.max(0, Math.min(1, 1 - (d - 160) / 340)), showLine = r.aerial && fade > 0.02;
      const gx0 = home.x, gz0 = home.z, gY = (r.base.ground - T.z0) * vex, topY = py - sc * 0.5;
      if (showLine) {
        if (!r.line) {
          r.line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(Array.from({ length: 12 }, () => new THREE.Vector3())), new THREE.LineDashedMaterial({ color: 0xf4f8fa, transparent: true, depthWrite: false, dashSize: 2.2, gapSize: 1.8 }));
          r.line.frustumCulled = false; group.add(r.line);
        }
        r.line.visible = true;
        const pa = r.line.geometry.attributes.position;
        for (let i = 0; i < 12; i++) { const u = i / 11; pa.setXYZ(i, px + (gx0 - px) * u, topY + (gY - topY) * u, pz + (gz0 - pz) * u); }
        pa.needsUpdate = true;
        r.line.computeLineDistances();
        r.line.material.opacity = 0.8 * fade;
      } else if (r.line) r.line.visible = false;
      const ps = Math.max(0.6, size * 0.12); r.pin.scale.set(ps, ps, 1); r.pin.position.set(gx0, gY + ps * 0.35, gz0); r.pin.visible = r.aerial && d < 400;
      if (r.aerial) {
        const tag = Math.round(r.agl) + ' m up';
        if (r.labFor !== tag) { if (r.lab) { group.remove(r.lab); zeroTex(r.lab.material.map); r.lab.material.dispose(); } r.lab = textSprite(tag); r.labFor = tag; group.add(r.lab); }
        const lw = size * 0.7; r.lab.scale.set(lw, lw * 0.32, 1); r.lab.position.set(gx0, gY + (topY - gY) * 0.45, gz0); r.lab.material.opacity = fade; r.lab.visible = fade > 0.02;
      } else if (r.lab) { group.remove(r.lab); zeroTex(r.lab.material.map); r.lab.material.dispose(); r.lab = null; r.labFor = null; }
    }
    activeT = near ? t + 2 : activeT;
    // walk / fly: aim at a bubble with the crosshair when pointer-locked or using a gamepad
    if (aimMode() && (plc.isLocked || PAD.idx != null)) { const h = hit(null); hovered = h; $('phHint').classList.toggle('hidden', !h || cur >= 0); $('phHint').textContent = PAD.idx != null ? 'A or click: open photo' : 'Click or Enter: open photo'; } else $('phHint').classList.add('hidden');
    tagFor(hovered && hovered.sp ? hovered : null);
  }
  // ---------- picking ----------
  const rc = new THREE.Raycaster(), v2 = new THREE.Vector2(), projV = new THREE.Vector3();
  function hit(e) { return MYCREW.fromView(() => hitNow(e)); }
  function hitNow(e) {
    if (!group.visible || !group.children.length) return null;
    const cv = renderer.domElement, w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return null;
    const mx = e ? (e.target === cv ? e.offsetX : e.clientX) : w * 0.5, my = e ? (e.target === cv ? e.offsetY : e.clientY) : h * 0.5;
    v2.set(mx / w * 2 - 1, -(my / h) * 2 + 1);
    const wide = mode === 'orbit' || mode === 'fly';
    const span = T ? Math.hypot(T.x1 - T.x0, T.y1 - T.y0) : 2000;
    const maxDist = wide ? Math.max(4000, span * 3) : 1200;
    activeRecs.length = 0; activeSprites.length = 0;
    for (let i = 0; i < list.length; i++) { const r = list[i]; if (r.sp) { activeRecs.push(r); activeSprites.push(r.sp); } }
    rc.setFromCamera(v2, camera); rc.camera = camera;
    const hs = rc.intersectObjects(activeSprites, false);
    if (hs.length && hs[0].distance < maxDist) return hs[0].object.userData.rec;
    // screen-space tolerance so zoomed-out bubbles remain easy to hover/click in Orbit and Fly
    const tanHalf = Math.tan(THREE.MathUtils.degToRad((camera.fov || 55) * 0.5)), halfH = h * 0.5, minR = wide ? 18 : 12;
    let best = null, bestD = Infinity;
    for (let i = 0; i < activeRecs.length; i++) {
      const r = activeRecs[i];
      const d = camera.position.distanceTo(r.sp.position);
      if (d > maxDist || d < 0.01) continue;
      projV.copy(r.sp.position).project(camera);
      if (projV.z < -1 || projV.z > 1) continue;
      const sx = (projV.x + 1) * 0.5 * w, sy = (1 - projV.y) * 0.5 * h;
      const radPx = (r.sp.scale.x * 0.5 * halfH) / (d * tanHalf), hitR = Math.max(radPx * 1.15, minR);
      if (Math.hypot(sx - mx, sy - my) <= hitR && d < bestD) { best = r; bestD = d; }
    }
    return best;
  }
  let down = null, lastMoveT = 0;
  renderer.domElement.addEventListener('pointermove', e => {
    if (plc.isLocked || e.buttons || !group.visible || !group.children.length) return;
    const now = performance.now(); if (now - lastMoveT < 35) return; lastMoveT = now;
    const r = hit(e); if (r !== hovered) { hovered = r; renderer.domElement.style.cursor = r ? 'pointer' : ''; if (r) r.wob = Math.min(0.08, r.wob + 0.04); }
  });
  renderer.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; }, true);
  const aimMode = () => mode === 'walk' || mode === 'fly';
  renderer.domElement.addEventListener('click', e => {
    if (plc.isLocked || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const r = hit(e); if (r) { e.stopImmediatePropagation(); open(list.indexOf(r)); }
  }, true);
  document.addEventListener('click', e => { if (!plc.isLocked) return; const r = hit(null); if (r) { e.stopImmediatePropagation(); relock = true; plc.unlock(); open(list.indexOf(r)); } }, true);
  addEventListener('keydown', e => { if (e.key !== 'Enter' || cur >= 0 || !aimMode() || e.target.closest('input,textarea,select')) return; const r = hit(null); if (r) { e.preventDefault(); e.stopImmediatePropagation(); plc.unlock(); open(list.indexOf(r)); } }, true);   // before the room's Enter, which opens the message box
  function aimOpen() { if (cur >= 0 || !aimMode()) return false; const r = hit(null); if (!r) return false; plc.unlock(); open(list.indexOf(r)); return true; }
  let relock = false;                                   // closing a photo with a click puts you straight back into mouse-look

  // ---------- viewer ----------
  const ins = () => list.map((r, i) => r.in ? i : -1).filter(i => i >= 0);
  // where a bubble is on screen right now (centre + radius in px), or null if it's behind you / not placed
  const bsV = new THREE.Vector3(), bsE = new THREE.Vector3(), bsR = new THREE.Vector3();
  function bubbleOnScreen(r) {
    if (!r || !r.sp || !group.visible) return null;
    const cv = renderer.domElement, cw = cv.clientWidth, ch = cv.clientHeight;
    if (!cw || !ch) return null;
    bsV.copy(r.sp.position).project(camera);
    if (bsV.z > 1 || Math.abs(bsV.x) > 1.2 || Math.abs(bsV.y) > 1.2) return null;
    bsR.setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(r.sp.scale.x * 0.5);
    bsE.copy(r.sp.position).add(bsR).project(camera);
    const x = (bsV.x + 1) / 2 * cw, y = (1 - bsV.y) / 2 * ch;
    return { x, y, r: Math.max(8, Math.abs((bsE.x - bsV.x) / 2 * cw)) };
  }
  addEventListener('pagehide', () => { if (url) { URL.revokeObjectURL(url); url = null; } });
  const isReduced = () => document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  function ring(b) {                                    // soap-film ring that pops outward from the bubble
    if (!b || isReduced()) return; const el = $('phRing');
    el.style.left = (b.x - b.r) + 'px'; el.style.top = (b.y - b.r) + 'px'; el.style.width = el.style.height = b.r * 2 + 'px';
    el.animate([{ opacity: 0.9, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(2.6)' }], { duration: 520, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
  let anim = null;
  function bloom(b, out) {                              // the photo grows out of the bubble as an expanding circle (or shrinks back into it)
    const img = $('phImg'); if (anim) anim.cancel();
    const x = b ? b.x : innerWidth / 2, y = b ? b.y : innerHeight * 0.46, r0 = b ? b.r : 30;
    const big = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 20;
    const ir = img.getBoundingClientRect(), cx = x - ir.left, cy = y - ir.top;     // clip-path is in the image's own box
    const from = `circle(${r0}px at ${cx}px ${cy}px)`, to = `circle(${big}px at ${cx}px ${cy}px)`;
    if (isReduced()) return Promise.resolve();
    anim = img.animate(out ? [{ clipPath: to, filter: 'blur(0)' }, { clipPath: from, filter: 'blur(2px)' }] : [{ clipPath: from, filter: 'blur(3px) saturate(1.4)' }, { clipPath: to, filter: 'blur(0) saturate(1)' }],
      { duration: out ? 420 : 640, easing: out ? 'cubic-bezier(.5,0,.75,0)' : 'cubic-bezier(.16,1,.3,1)', fill: 'forwards' });
    return anim.finished.catch(() => {});
  }
  function caption(r) {
    const bits = [`<b>${esc(r.name)}</b>`];
    if (r.date) bits.push(`<span class="k">${esc(r.date.replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3'))}</span>`);
    bits.push(`<span class="k">${located(r) ? r.lat.toFixed(5) + ', ' + r.lon.toFixed(5) + (r.hand ? ' (placed by hand)' : '') : 'no location'}</span>`);
    if (isFinite(r.alt)) bits.push(`<span class="k">${r.alt.toFixed(0)} m${isFinite(r.agl) ? ` · ${r.agl > 12 ? r.agl.toFixed(0) + ' m above ground' : 'on the ground'}` : ''}</span>`);
    if (isFinite(r.dir)) bits.push(`<span class="k">facing ${r.dir.toFixed(0)}°</span>`);
    if (PAD.idx != null) bits.push('<span class="k">B close · ◀ ▶ photos · X sightline</span>');
    $('phCap').innerHTML = bits.join(' · ');
  }
  // ---------- reel: every shown photo on this terrain in time order. Thumbs load as they scroll into view. ----------
  let reelList = [], reelT = 0;
  const reelIO = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { reelIO.unobserve(e.target); reelThumb(e.target); } }, { root: $('phReelS'), rootMargin: '0px 200px' });
  function buildReel() {
    reelList = list[cur] && !list[cur].in ? list.filter(q => !q.in && q.grp === list[cur].grp) : list.filter(q => q.in);
    reelIO.disconnect();
    $('phReelS').innerHTML = reelList.map(q => `<button type="button" data-i="${list.indexOf(q)}" class="${q.marks ? 'mk' : ''}" aria-label="${esc(q.name)}${q.marks ? ', marked' : ''}" title="${esc(q.name)}">${q.thumbUrl ? `<img src="${q.thumbUrl}" alt="">` : ''}</button>`).join('');
    if (!PHONE) for (const b of $('phReelS').children) if (!b.firstChild) reelIO.observe(b);
  }
  function markDots() { for (const b of $('phReelS').children) b.classList.toggle('mk', !!list[+b.dataset.i]?.marks); }
  async function reelThumb(b) {
    const q = list[+b.dataset.i]; if (!q || b.firstChild) return;
    try { await thumbOf(q);
      if (b.isConnected && !b.firstChild) b.innerHTML = `<img src="${q.thumbUrl}" alt="">`; } catch (e) {}
  }
  async function thumbOf(q) {
    if (!q.thumbUrl) {
      const bm = await createImageBitmap(q.file, { resizeWidth: 160, resizeQuality: 'low', imageOrientation: 'from-image' });
      const c = document.createElement('canvas'), m = Math.min(bm.width, bm.height); c.width = c.height = 128;
      c.getContext('2d').drawImage(bm, (bm.width - m) / 2, (bm.height - m) / 2, m, m, 0, 0, 128, 128);
      bm.close && bm.close();
      q.thumbUrl = c.toDataURL('image/jpeg', 0.72);
      c.width = c.height = 0;
    }
    return q.thumbUrl;
  }
  function markReel() {
    const S = $('phReelS'), k = reelList.indexOf(list[cur]);
    let cb = null; for (const b of S.children) { const on = +b.dataset.i === cur; b.classList.toggle('cur', on); if (on) cb = b; }
    if (cb) S.scrollTo({ left: cb.offsetLeft - S.clientWidth / 2 + 32, behavior: isReduced() ? 'auto' : 'smooth' });
    $('phReelC').textContent = reelList.length ? `${k + 1} / ${reelList.length}` : '';
    $('phReelH').textContent = PAD.idx != null ? 'D-pad ◀ ▶' : TOUCH ? 'swipe or ‹ ›' : '← → to step';
  }
  function wakeReel(ms = 2500) { const el = $('phReel'); el.classList.remove('idle'); clearTimeout(reelT); if (!el.matches(':hover')) reelT = setTimeout(() => el.classList.add('idle'), ms); }
  $('phReelS').addEventListener('click', e => { const b = e.target.closest('button'); if (b) open(+b.dataset.i); });
  $('phReel').addEventListener('pointerenter', () => { clearTimeout(reelT); $('phReel').classList.remove('idle'); });
  $('phReel').addEventListener('pointerleave', () => wakeReel());
  $('phView').addEventListener('pointermove', () => wakeReel());
  // stepping in orbit: the view behind the photo glides to that photo's pin, so closing it leaves you looking at the spot
  function glideTo(r) {
    if (mode !== 'orbit' || !T || !r || !r.in || pip) return;
    if (!r.base) r.base = baseY(r); if (!r.base) return;
    const q1 = new THREE.Vector3(r.E - T.cx, (r.base.ground - T.z0) * vex, T.cy - r.N);
    camTw = { t0: performance.now(), p0: camera.position.clone(), q0: orbit.target.clone(), p1: camera.position.clone().add(q1.clone().sub(orbit.target)), q1 };
  }
  // ---------- flip: the bubble turns over like a card while it travels to the middle and grows into the photo ----------
  function flip(b, out) {
    const img = $('phImg'); if (anim) anim.cancel(); if (isReduced()) return Promise.resolve();
    const fr = img.getBoundingClientRect(), m = Math.min(fr.width, fr.height);
    const x = b ? b.x : innerWidth / 2, y = b ? b.y : innerHeight * 0.43, rr = b ? b.r : 30;
    const dx = x - (fr.left + fr.width / 2), dy = y - (fr.top + fr.height / 2), sc = (rr * 2) / m;
    const A = { transform: `translate(-50%,-50%) translate(${dx}px,${dy}px) perspective(900px) rotateY(180deg) scale(${sc})`, clipPath: `circle(${m / 2}px at 50% 50%)`, filter: 'brightness(.7)' };
    const B = { transform: 'translate(-50%,-50%) perspective(900px) rotateY(0deg) scale(1)', clipPath: `circle(${Math.hypot(fr.width, fr.height)}px at 50% 50%)`, filter: 'brightness(1)' };
    anim = img.animate(out ? [B, A] : [A, { offset: 0.55, transform: `translate(-50%,-50%) translate(${dx * 0.35}px,${dy * 0.35}px) perspective(900px) rotateY(80deg) scale(${(sc + 1) / 2})`, clipPath: `circle(${m / 2}px at 50% 50%)`, filter: 'brightness(.85)' }, B],
      { duration: out ? 460 : 820, easing: out ? 'cubic-bezier(.5,0,.75,0)' : 'cubic-bezier(.2,.8,.2,1)', fill: out ? 'forwards' : 'none' });
    return anim.finished.catch(() => {});
  }
  // ---------- sightline: a teal fan on the terrain showing what the photo covers (needs a heading) ----------
  const sightG = new THREE.Group(); scene.add(sightG);
  const sightFill = new THREE.MeshBasicMaterial({ color: 0x4fd1c5, transparent: true, opacity: 0.26, depthWrite: false, side: THREE.DoubleSide });
  const sightLine = new THREE.LineBasicMaterial({ color: 0x9ff3ea, transparent: true, opacity: 0.9, depthWrite: false });
  function clearSight() { for (const o of [...sightG.children]) { sightG.remove(o); o.geometry.dispose(); } }
  function drawSight(r) {
    clearSight(); if (!T || !r || !r.in || !isFinite(r.dir)) return;
    if (!r.base) r.base = baseY(r); if (!r.base) return;
    const hf = 66 * Math.PI / 180, L = r.aerial ? Math.min(320, Math.max(90, r.agl * 3)) : 90, A = 14, R = 7;
    const ox = r.E - T.cx, oz = T.cy - r.N, h0 = r.dir * Math.PI / 180;
    const pt = (rad, a) => { const ang = h0 + a, x = ox + Math.sin(ang) * rad, z = oz - Math.cos(ang) * rad, g = groundY(x, z); return isFinite(g) ? new THREE.Vector3(x, g * vex + 0.6, z) : null; };
    const pos = [], edge = [];
    for (let i = 0; i < R; i++) for (let j = 0; j < A; j++) {
      const r0 = L * i / R, r1 = L * (i + 1) / R, a0 = -hf / 2 + hf * j / A, a1 = -hf / 2 + hf * (j + 1) / A;
      const p00 = pt(r0, a0), p01 = pt(r0, a1), p10 = pt(r1, a0), p11 = pt(r1, a1); if (!p00 || !p01 || !p10 || !p11) continue;
      pos.push(...p00.toArray(), ...p10.toArray(), ...p11.toArray(), ...p00.toArray(), ...p11.toArray(), ...p01.toArray());
    }
    const gm = new THREE.BufferGeometry(); gm.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); const mesh = new THREE.Mesh(gm, sightFill); mesh.renderOrder = 4; sightG.add(mesh);
    for (const a of [-hf / 2, hf / 2]) for (let i = 0; i < R; i++) { const p0 = pt(L * i / R, a), p1 = pt(L * (i + 1) / R, a); if (p0 && p1) edge.push(p0, p1); }
    for (let j = 0; j < A; j++) { const p0 = pt(L, -hf / 2 + hf * j / A), p1 = pt(L, -hf / 2 + hf * (j + 1) / A); if (p0 && p1) edge.push(p0, p1); }
    if (r.aerial) { const eye = new THREE.Vector3(ox, (r.base.z - T.z0) * vex, oz); for (const a of [-hf / 2, 0, hf / 2]) { const p1 = pt(L, a); if (p1) edge.push(eye, p1); } }
    const lg = new THREE.BufferGeometry().setFromPoints(edge); sightG.add(new THREE.LineSegments(lg, sightLine));
    kick();
  }
  let pip = false, camTw = null;
  function setPip(on) {
    const r = list[cur]; pip = on && !!r && isFinite(r.dir) && !!T && r.in;
    $('phView').classList.toggle('pip', pip); $('phSight').classList.toggle('open', pip);
    if (pip) {
      drawSight(r);
      if (mode === 'orbit') {                           // ease the orbit view to look over the photo spot, from behind its heading
        const h0 = r.dir * Math.PI / 180, tx = r.E - T.cx, tz = T.cy - r.N, ty = (r.base.ground - T.z0) * vex, back = r.aerial ? 220 : 120;
        camTw = { t0: performance.now(), p0: camera.position.clone(), q0: orbit.target.clone(),
                  p1: new THREE.Vector3(tx - Math.sin(h0) * back, ty + back * 0.8, tz + Math.cos(h0) * back), q1: new THREE.Vector3(tx + Math.sin(h0) * 40, ty, tz - Math.cos(h0) * 40) };
      }
    } else clearSight();
    kick();
  }
  if ($('phMark')) $('phMark').onclick = e => { e.currentTarget.blur(); markUp(list[cur]); };
  $('phSight').onclick = e => { e.currentTarget.blur(); setPip(!pip); };
  function camStep() {
    if (!camTw) return; const u = Math.min(1, (performance.now() - camTw.t0) / 1200), e = u * u * (3 - 2 * u);
    camera.position.lerpVectors(camTw.p0, camTw.p1, e); orbit.target.lerpVectors(camTw.q0, camTw.q1, e); orbit.update(); kick();
    if (u >= 1) camTw = null;
  }
  // ---------- open / close ----------
  let openGen = 0, coming = null, closing = 0;          // coming: the address of a picture still loading
  async function open(i) {
    const r = list[i]; if (!r) return;
    const my = ++openGen;
    const was = cur; cur = i; r.pop = 1; r.wob = 0.08;
    if (!r.base && T && r.in) r.base = baseY(r);
    const shot = await shotOf(r); if (my !== openGen) return;
    const u = URL.createObjectURL(shot), img = $('phImg');
    if (coming) URL.revokeObjectURL(coming); coming = u;                                   // stepped on before it was there: its load event never comes
    await new Promise(res => { img.onload = img.onerror = res; img.src = u; img.alt = r.name; });
    if (my !== openGen) { if (coming === u) { URL.revokeObjectURL(u); coming = null; } return; }
    coming = null; if (url) URL.revokeObjectURL(url); url = u;
    caption(r); $('phSight').disabled = !(isFinite(r.dir) && T && r.in);
    if (was < 0 || !reelList.includes(r)) buildReel();
    markReel(); wakeReel(was < 0 ? 4500 : 2500); if (was >= 0) glideTo(r);
    $('phTag').classList.add('hidden');
    if (pip) setPip(true);
    const v = $('phView');
    if (was < 0) {
      const b = bubbleOnScreen(r); v.classList.remove('hidden'); img.style.animation = 'none'; void img.offsetWidth; img.style.animation = '';
      ring(b); requestAnimationFrame(() => v.classList.add('on'));
      if (style === 'flip') flip(b, false); else bloom(b, false);
    } else if (!isReduced() && !pip) {                       // stepping: slide across
      img.animate([{ opacity: 0, transform: 'translate(-50%,-50%) translateX(' + (i > was ? 40 : -40) + 'px)' }, { opacity: 1, transform: 'translate(-50%,-50%)' }], { duration: 360, easing: 'cubic-bezier(.16,1,.3,1)' });
    }
  }
  async function close() {
    if (cur < 0) return; const r = list[cur], v = $('phView'), my = ++openGen;
    if (pip) { setPip(false); }
    cur = -1; closing = my; v.classList.remove('on');      // closed from now on: a step or a late picture must not bring it back half open
    await (style === 'flip' ? flip(bubbleOnScreen(r), true) : bloom(bubbleOnScreen(r), true));
    if (closing === my) closing = 0; if (my !== openGen) return;                           // another photo was opened meanwhile
    v.classList.add('hidden'); if (anim) { anim.cancel(); anim = null; }
    if (url) { URL.revokeObjectURL(url); url = null; } $('phImg').removeAttribute('src'); reelList = []; reelIO.disconnect(); $('phReelS').innerHTML = ''; clearTimeout(reelT);
    if (r) { r.pop = 0.6; r.wob = 0.08; }
  }
  function shutNow() { openGen++; if (pip) setPip(false); const v = $('phView'); v.classList.remove('on'); v.classList.add('hidden'); if (anim) { anim.cancel(); anim = null; } if (url) { URL.revokeObjectURL(url); url = null; } cur = -1; reelList = []; }   // its photo was removed
  const step = d => { const L = reelList.length ? reelList : list.filter(q => q.in); if (!L.length) return; const k = L.indexOf(list[cur]); open(list.indexOf(L[(k + d + L.length) % L.length])); };
  let sw = null;
  $('phImg').addEventListener('touchstart', e => { sw = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  $('phImg').addEventListener('touchend', e => { if (!sw || pip) return; const t = e.changedTouches[0], dx = t.clientX - sw[0], dy = t.clientY - sw[1]; sw = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { swiped = performance.now(); step(dx < 0 ? 1 : -1); } }, { passive: true });
  let swiped = 0;
  const closeClick = () => { if (relock && aimMode() && !TOUCH && !plc.isLocked) try { plc.lock(); } catch (err) {} relock = false; close(); };   // a click is a gesture: re-take the mouse
  $('phX').onclick = closeClick; $('phPrev').onclick = () => step(-1); $('phNext').onclick = () => step(1);
  $('phView').addEventListener('click', e => { if (performance.now() - swiped < 400) return; if (!pip && (e.target.id === 'phView' || e.target.id === 'phImg')) closeClick(); else if (pip && e.target.id === 'phImg') setPip(false); });
  addEventListener('keydown', e => { if (marking) { if (document.getElementById('figPage')) return; if (editor && !e.target.closest?.('#markUp')) { editor.key(e); e.stopImmediatePropagation(); } return; } if (cur < 0) { if (closing && e.key === 'Escape') e.stopImmediatePropagation(); return; } wakeReel();
    if (e.key === 'Escape') { if (pip) setPip(false); else close(); e.stopImmediatePropagation(); }
    else if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1);
    else if ((e.key === 'm' || e.key === 'M') && !PHONE && !e.ctrlKey && !e.metaKey) { markUp(list[cur]); e.stopImmediatePropagation(); }
    else if (e.key === 's' || e.key === 'S') { setPip(!pip); e.stopImmediatePropagation(); } }, true);
  // controller while a photo is open: B back (sightline → photo → terrain), ◀ ▶ / LB RB step, X sightline. Nothing else moves.
  function padView(p) {
    if (marking) { if (p.pressed(1)) editor?.close(); return true; }
    if (cur < 0) return false;
    if (p.pressed(14) || p.pressed(15) || p.pressed(4) || p.pressed(5)) wakeReel();
    if (p.pressed(1)) { if (pip) setPip(false); else close(); }
    else if (p.pressed(14) || p.pressed(4)) step(-1);
    else if (p.pressed(15) || p.pressed(5)) step(1);
    else if (p.pressed(2)) setPip(!pip);
    return true;
  }
  async function syncStream() {
    if (!T || !list.length || reading) return;
    const my = gen, L = list, addList = [], dropList = [];
    for (const r of list) {
      if (!isFinite(r.E) && located(r)) [r.E, r.N] = utm(r.lat, r.lon);
      const want = shows(r) && inTerrain(r.E, r.N);
      r.in = want;
      if (want && !r.sp) { if (!r.o) bubble(r); r.base = null; addList.push(r); }
      else if (!want && r.sp) dropList.push(r);
    }
    if (dropList.length) dropBubbles(dropList);
    if (addList.length || dropList.length) renderList();
    if (!addList.length) return;
    await pool(addList, 3, async r => {
      if (my !== gen || L !== list || !r.in || r.sp) return;
      const tex = await bubbleTex(r);
      if (my !== gen || L !== list || !r.in || r.sp) { zeroTex(tex); r.thumb = null; return; }
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
      r.sp = new THREE.Sprite(mat); r.sp.renderOrder = 5; r.sp.userData.rec = r; group.add(r.sp);
      r.pin = new THREE.Sprite(pinMat); r.pin.renderOrder = 4; r.pin.visible = false; group.add(r.pin);
      listThumb(r);
      kick();
    });
  }
  const setVisible = v => { shown = !!v; rev++; if (document.body.classList.contains('bigmap')) LMAP.photos(); group.visible = shown; $('phShow').textContent = shown ? 'Hide bubbles' : 'Show bubbles'; kick(); };
  const clearAll = () => { clear(); rev++; if (document.body.classList.contains('bigmap')) LMAP.photos(); buildYears(); sayCount(); kick(); toast('Photos cleared', 1200); };
  LAYOUT.dots(() => shown ? list.filter(r => r.in).map(r => [r.E, r.N, 4, r.aerial ? '#bfe3ff' : '#ffffff', '#0009']) : []);
  return { frame, syncStream, markUp, namesNear, loadFiles: loadPhotoFiles, located, moveTo, remove: removePhotos, go, thumb: thumbOf, NOWHERE,
    hidden: r => !shows(r), yearHidden: y => hideYears.has(y), groupHidden: g => hideGroups.has(g),
    hideYear: (y, v) => { hideYears[v ? 'add' : 'delete'](y); buildYears(); return refresh(); }, hideGroup: (g, v) => { hideGroups[v ? 'add' : 'delete'](g); return refresh(); }, get visible() { return shown; }, get rev() { return rev; }, setVisible, clear: clearAll, get active() { return performance.now() / 1000 < activeT || (shown && onScreen > 0 && !!T); }, get list() { return list; }, open, exif, aimOpen, padView, camStep, get viewing() { return cur >= 0; } };
})();

export { PHOTOS, PHOTO_RE };
