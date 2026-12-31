import 'sw/tape-walks';   // keeps the start-up order: this file runs right after tape-walks.js
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { CREW } from '../crew.js';
import { numOf } from '../table.js?v=3';
import { readText, readDelimited } from '../read-text.js?v=3';
import { $, WORK_EPSG, toast, esc, renderer, scene, camera, orbit, plc, kick, T, mode, vex } from 'sw/core';
import { INDEX } from 'sw/tiles';
import { loadArea, heightAt, inTerrain } from 'sw/load-terrain';
import { ll, utm, map, toggleBig, flyToLL, toolTook } from 'sw/map';
import { setMode } from 'sw/view';
import { LAYOUT } from 'sw/layout';
import { MYCREW } from 'sw/tow-crew';
import { TAPE } from 'sw/tape-walks';
import { SIM } from 'sw/sim';

// ======================================================================
//  INSTR: monitoring instruments from a CSV (name, longitude, latitude, description = type). Rows at the same spot
//  are one station (an SAA with its SI): it shows the main instrument (SAA › SI › standpipe › survey pin) with every
//  name on its label. VWP / pneumatic rows are skipped (they sit in SI casings). Click an SAA station to open its enclosure. Kept in this browser.
// ======================================================================
const INSTR = (() => {
  const COL = { 'SAA': '#3aa846', 'SI': '#e53935', 'Water level': '#1e88e5', 'Survey Pin': '#ff7a1a' };
  const RANK = ['SAA', 'SI', 'Water level', 'Survey Pin'];
  const norm = t => { const x = String(t || '').toLowerCase(); return x.startsWith('saa') ? 'SAA' : x === 'si' || x.includes('inclin') ? 'SI' : x.includes('water') || x.includes('standpipe') ? 'Water level' : x.includes('vwp') || x.includes('piezo') || x.includes('pneum') ? 'VWP' : x.includes('survey') ? 'Survey Pin' : 'SI'; };
  const KEY = 'sw.instr', group = new THREE.Group(); scene.add(group);
  let st = [], src = '', name = '', filt = 'all', q = '', shown = true;
  const sec = document.createElement('div'); sec.className = 'sec'; sec.id = 'instrSec';
  sec.innerHTML = `<h3>Instruments</h3><div class="row"><button id="inLoad">Load CSV</button><button id="inClr" class="hidden">Clear</button></div>
    <div class="stat" id="inStat">CSV: name, longitude, latitude, type.</div><div class="ichips" id="inChips"></div>
    <input type="search" id="inQ" placeholder="Search instruments…" class="hidden"><div id="inList"></div>`;
  ($('p_sites') || document.body).appendChild(sec);
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.csv,.txt'; inp.className = 'hidden'; document.body.appendChild(inp);
  // Whether a table is a list of instruments: most rows are named or typed as one. A note that mentions a piezometer does not count.
  const IS = /\b(saa|shape\s*accel\w*|inclinometer|standpipe|water\s*level|piezometer|pneumatic|vwp|survey\s*pin|saa[-_\s]?\d+|si[-_\s]?\d+|wl[-_\s]?\d+)\b|^si$/i;
  const one = (...cells) => cells.some(v => { const t = String(v || '').trim(); return t.length < 40 && IS.test(t); });
  function fitsRows(rows) {
    if (!rows || rows.length < 2) return false;
    const h = rows[0], at = re => h.findIndex(v => re.test(String(v || '').toLowerCase())), t = at(/^(type|kind|instrument)/), n = at(/^(name|id|site)/), d = at(/^desc/);
    if (t < 0 && d < 0) return false;
    const lim = Math.min(rows.length, 201); let hit = 0;
    for (let i = 1; i < lim; i++) { const r = rows[i]; if (one(r[t], r[n], r[d])) hit++; }
    return hit > (lim - 1) / 2;
  }
  function fits(txt) { return fitsRows(readDelimited(txt)); }
  function parse(txt) {
    const rows = readDelimited(txt), h = rows.shift().map(v => v.trim().toLowerCase()), col = re => h.findIndex(v => re.test(v));
    const cN = col(/^(name|id|instrument|site)/), cLo = col(/^(lon|lng|long)/), cLa = col(/^lat/), cT = col(/^(desc|type|kind|instrument type)/), cE = col(/^(e|east|easting|x)$/), cNo = col(/^(n|north|northing|y)$/);
    if (!((cLo >= 0 && cLa >= 0) || (cE >= 0 && cNo >= 0))) throw new Error('needs longitude / latitude (or easting / northing) columns');
    const by = new Map();
    for (const r of rows) {
      let lat = numOf(r[cLa]), lon = numOf(r[cLo]); if (!(cLo >= 0 && cLa >= 0)) [lat, lon] = ll(numOf(r[cE]), numOf(r[cNo]));
      if (!isFinite(lat) || !isFinite(lon)) continue;
      if (cT >= 0 && /vwp|piezo|pneum/i.test(r[cT])) continue;            // VWPs sit in SI casings: left out so they don't double up
      const k = lat.toFixed(5) + ',' + lon.toFixed(5), t = norm(cT >= 0 ? r[cT] : ''), n = (cN >= 0 ? r[cN] : '').trim() || '?', raw = (cT >= 0 ? r[cT] : t).trim();
      let o = by.get(k); if (!o) by.set(k, o = { lat, lon, items: [] });
      if (!o.items.some(x => x.n === n && x.t === t)) o.items.push({ n, t, raw });
    }
    return [...by.values()].map(o => { o.main = RANK.find(t => o.items.some(x => x.t === t)) || 'SI'; return o; });
  }
  function clear() { for (const o of st) { if (o.m) { group.remove(o.m.root); CREW.disposeObj(o.m.root); } if (o.lbl) o.lbl.element.remove(); if (o.mk) map.removeLayer(o.mk); } st = []; }
  function build(text, nm, quiet) {
    let list; try { list = parse(text); } catch (e) { return toast('Instruments: ' + e.message, 3500); }
    clear(); name = nm; src = text; st = list;
    for (const o of st) {
      [o.E, o.N] = utm(o.lat, o.lon);
      o.mk = L.circleMarker([o.lat, o.lon], { radius: 4.5, color: '#0f1418', weight: 1, fillColor: COL[o.main], fillOpacity: 1 }).bindTooltip(() => esc(o.items.map(x => `${x.n} · ${x.raw}`).join('\n')).replace(/\n/g, '<br>'));
      if (shown) o.mk.addTo(map);
      o.mk.on('click', e => { L.DomEvent.stopPropagation(e); if (!toolTook(e)) go(o); });
    }
    try { localStorage.setItem(KEY, JSON.stringify({ name: nm, text })); } catch (e) { }
    place(); render(); if (!quiet) toast(`${st.reduce((a, o) => a + o.items.length, 0)} instruments at ${st.length} stations`, 2200);
  }
  inp.onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) build(await readText(f), f.name); };
  $('inLoad').onclick = e => { e.currentTarget.blur(); inp.click(); };
  $('inClr').onclick = e => { e.currentTarget.blur(); clear(); name = ''; try { localStorage.removeItem(KEY); } catch (er) { } render(); kick(); };
  $('inQ').oninput = e => { q = e.target.value.trim().toLowerCase(); render(); };
  $('inChips').onclick = e => { const b = e.target.closest('button'); if (!b) return; b.blur(); filt = b.dataset.f; render(); };
  const label = o => o.items.map(x => x.n).filter((v, i, a) => a.indexOf(v) === i);
  function render() {
    const n = st.reduce((a, o) => a + o.items.length, 0);
    $('inClr').classList.toggle('hidden', !st.length); $('inQ').classList.toggle('hidden', !st.length);
    $('inStat').textContent = st.length ? `${name} · ${n} instruments · ${st.length} stations` : 'CSV: name, longitude, latitude, type.';
    const cnt = t => st.filter(o => o.items.some(x => x.t === t)).length;
    $('inChips').innerHTML = !st.length ? '' : [['all', 'All', st.length], ...RANK.filter(cnt).map(t => [t, t, cnt(t)])].map(([f, l, c]) => `<button type="button" data-f="${f}" class="${filt === f ? 'on' : ''}">${f !== 'all' ? `<i style="background:${COL[f]}"></i>` : ''}${l} <span>${c}</span></button>`).join('');
    const rows = st.filter(o => (filt === 'all' || o.items.some(x => x.t === filt)) && (!q || o.items.some(x => x.n.toLowerCase().includes(q) || x.raw.toLowerCase().includes(q))));
    $('inList').innerHTML = rows.slice(0, 300).map(o => `<div class="pn" data-i="${st.indexOf(o)}"><i style="background:${COL[o.main]}"></i><div class="t"><div><b>${esc(label(o).join(', '))}</b></div><div class="s">${esc([...new Set(o.items.map(x => x.raw))].join(' · '))}${o.in ? ' · here' : ''}</div></div></div>`).join('');
  }
  $('inList').onclick = e => { const r = e.target.closest('.pn'); if (r) go(st[+r.dataset.i]); };
  function go(o) {
    const inT = inTerrain(o.E, o.N);
    LAYOUT.close?.(); if (document.body.classList.contains('bigmap')) toggleBig(false);
    if (inT) return focus(o);
    if (!INDEX) return flyToLL(o.lat, o.lon, label(o)[0]);
    loadArea(o.E, o.N, +$('radius').value).then(ok => { if (ok) focus(o); });
  }
  function focus(o) {
    if (!T) return; const z = heightAt(o.E, o.N); if (!isFinite(z)) return;
    if (mode !== 'orbit') setMode('orbit');
    const p = new THREE.Vector3(o.E - T.cx, (z - T.z0) * vex + 1, T.cy - o.N);
    orbit.target.copy(p); camera.position.set(p.x + 6, p.y + 5, p.z + 9); orbit.update(); kick();
    toast(o.items.map(x => `${x.n} (${x.raw})`).join(' · ') + (o.main === 'SAA' ? ' · click the enclosure to open it' : ''), 3000);
  }
  // models only for stations in the loaded area; labels with the names
  let crs = 0;                                        // the coordinate system of o.E and o.N. Kept instruments are read before the LiDAR says which one it uses
  function place() {
    if (crs !== WORK_EPSG) { crs = WORK_EPSG; for (const o of st) [o.E, o.N] = utm(o.lat, o.lon); }
    for (const o of st) {
      const inT = inTerrain(o.E, o.N); o.in = inT;
      if (!inT) { if (o.m) o.m.root.visible = false; if (o.lbl) o.lbl.visible = false; continue; }
      if (!o.m) {
        if (!CREW.makeInstrument) { CREW.loadActors().then(place); return; }
        o.m = CREW.makeInstrument(o.main); o.m.root.userData.st = o; group.add(o.m.root);
        o.m.root.rotation.y = o.main === 'SAA' ? Math.PI : ((o.E * 7.13 + o.N * 3.71) % 6.283);         // SAA panel faces south
        const el = document.createElement('div'); el.className = 'iLbl'; el.innerHTML = `<i style="background:${COL[o.main]}"></i>${esc(label(o).join(' · '))}`;
        o.lbl = new CSS2DObject(el); o.m.root.add(o.lbl); o.lbl.position.y = o.main === 'SAA' ? 3.95 : 1.4;
      }
      const z = heightAt(o.E, o.N); o.m.root.visible = isFinite(z);
      o.m.root.position.set(o.E - T.cx, ((isFinite(z) ? z : T.z0) - T.z0) * vex, T.cy - o.N);
    }
    render(); kick();
  }
  // click a station (mouse in orbit, the crosshair on foot): the SAA opens or closes; others say what they are
  const ray = new THREE.Raycaster(), nd = new THREE.Vector2(); let down = null;
  renderer.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
  document.addEventListener('click', e => MYCREW.fromView(() => {
    if (!st.length || !shown || !T || SIM.on || (typeof TAPE !== 'undefined' && TAPE.on)) return;
    const locked = plc.isLocked; if (!locked && (e.target !== renderer.domElement || (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6))) return;
    const r = renderer.domElement.getBoundingClientRect(); nd.set(locked ? 0 : (e.clientX - r.left) / r.width * 2 - 1, locked ? 0 : -(e.clientY - r.top) / r.height * 2 + 1);
    ray.setFromCamera(nd, camera); ray.far = mode === 'orbit' ? 5000 : 40;
    const roots = st.filter(o => o.m && o.m.root.visible).map(o => o.m.root); if (!roots.length) return;
    const h = ray.intersectObjects(roots, true)[0]; let o = null;
    if (h) { let n = h.object; while (n && !n.userData.st) n = n.parent; o = n && n.userData.st; }
    if (!o) {                                                        // near miss: the closest station within ~28 px of the click
      const px = locked ? [r.width / 2, r.height / 2] : [e.clientX - r.left, e.clientY - r.top], v = new THREE.Vector3(); let bd = 28;
      for (const x of st) { if (!x.m || !x.m.root.visible) continue; v.copy(x.m.root.position); v.y += 1; if (mode !== 'orbit' && v.distanceTo(camera.position) > 40) continue; v.project(camera); if (v.z > 1) continue;
        const d = Math.hypot((v.x + 1) / 2 * r.width - px[0], (1 - v.y) / 2 * r.height - px[1]); if (d < bd) { bd = d; o = x; } }
    }
    if (!o) return; e.stopImmediatePropagation();
    if (o.main === 'SAA') { o.m.toggle(); toast(`${label(o).join(' · ')}: enclosure ${o.m.open ? 'open' : 'closed'}`, 1400); }
    else toast(o.items.map(x => `${x.n} (${x.raw})`).join(' · '), 2200);
    kick();
  }), true);
  let lastT = null;
  function frame(dt) {
    if (!st.length) return;
    if (T !== lastT) { lastT = T; place(); }
    let any = false;
    for (const o of st) if (o.m && o.m.root.visible) {
      if (o.m.update(dt)) any = true;
      if (shown) {
        const d = camera.position.distanceTo(o.m.root.position);
        o.lbl.visible = d < (mode === 'orbit' ? 400 : 120);
      }
    }
    if (any) kick();
  }
  function setVisible(v) {
    shown = !!v; group.visible = shown;
    for (const o of st) {
      if (o.mk) { if (shown) { if (!map.hasLayer(o.mk)) o.mk.addTo(map); } else if (map.hasLayer(o.mk)) map.removeLayer(o.mk); }
      if (o.lbl && !shown) o.lbl.visible = false;
    }
    kick();
  }
  try { const s0 = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s0 && s0.text) setTimeout(() => build(s0.text, s0.name, true), 0); } catch (e) { }
  return { frame, build, parse, fits, fitsRows, go, get stations() { return st; }, get name() { return name; }, get source() { return src; }, get visible() { return shown; }, setVisible, refresh: place, place };
})();

export { INSTR };
