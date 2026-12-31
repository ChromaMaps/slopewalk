import 'sw/tow-crew';   // keeps the start-up order: this file runs right after tow-crew.js
import * as THREE from 'three';
import { CREW } from '../crew.js';
import { Zip } from '../zip.js';
import { saveBlob } from '../export-run.js?v=2';
import { $, WORK_EPSG, toast, esc, renderer, scene, camera, orbit, plc, kick, T, mode, vex } from 'sw/core';
import { heightAt, inTerrain } from 'sw/load-terrain';
import { ll, map, flyToLL, toolTook } from 'sw/map';
import { mouse } from 'sw/view';
import { truck, tf } from 'sw/truck';
import { heli } from 'sw/heli';
import { MP } from 'sw/multiplayer';
import { MYCREW } from 'sw/tow-crew';
import { PHOTOS } from 'sw/photos';
import { TAPE } from 'sw/tape-walks';

// ======================================================================
//  PINS: drop a pin where you stand (F or the flag button). Each pin keeps easting / northing, lat / lon, ground
//  elevation, who and when, and a note; it shows as a survey flag on the terrain and a dot on the map. Pins from the
//  room arrive with each player's state. Export as CSV or KMZ from Sites. Kept only in this tab — export to keep them.
// ======================================================================
const PINS = (() => {
  // inspection types: each has its own flag colour. '' = a plain survey pin (my room colour)
  const TYPES = [['', 'Pin', '#f2c300'], ['crack', 'Crack', '#e53935'], ['scarp', 'Scarp', '#8e44ad'], ['seepage', 'Seepage', '#1e88e5'],
    ['erosion', 'Erosion', '#f57c00'], ['bulge', 'Bulge', '#2e9e4f'], ['debris', 'Debris', '#8d6e63']];
  const TI = k => Math.max(0, TYPES.findIndex(t => t[0] === k));
  const list = [], group = new THREE.Group(); scene.add(group);
  // Sleek floating rotating diamond (octahedron) + subtle ground anchor dot (replaces survey pole)
  const gemG = new THREE.OctahedronGeometry(0.32, 0); gemG.scale(0.86, 1.38, 0.86);
  const gemEdgeG = new THREE.EdgesGeometry(gemG);
  const gemEdgeMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.72 });
  const baseDotG = new THREE.CircleGeometry(0.16, 20); baseDotG.rotateX(-Math.PI / 2);
  const baseDotMat = new THREE.MeshBasicMaterial({ color: 0x0b1116, transparent: true, opacity: 0.42, depthWrite: false });
  const ripG = new THREE.RingGeometry(0.18, 0.34, 32); ripG.rotateX(-Math.PI / 2);
  let n = 0, mySeq = 0, lastMine = null, lastEdit = null, lastType = '';
  const sec = document.createElement('div'); sec.className = 'sec'; sec.id = 'pinsSec';
  sec.innerHTML = `<h3>Inspection pins <span class="k" id="pinN"></span></h3>
    <div class="row"><button id="pinCsv" disabled>Report CSV</button><button id="pinKmz" disabled>Export KMZ</button><button id="pinClr" disabled>Clear</button></div>
    <div class="stat">F or the flag drops a pin. Click one to edit. Export to keep.</div><div id="pinList"></div>`;
  ($('p_sites') || document.body).appendChild(sec);
  const colorOf = p => p.type ? TYPES[TI(p.type)][2] : p.pc;
  const pid = p => 'P-' + String(p.n).padStart(2, '0');
  const label = p => pid(p) + (p.type ? ' · ' + TYPES[TI(p.type)][1] : '');
  function add(o) {
    const p = { n: ++n, key: o.key || 'me:' + n, mine: !o.key, seq: o.seq || 0, E: o.E, N: o.N, z: o.z, by: o.by, pc: o.color, type: o.type || '', note: o.note || '', photo: null, t: new Date().toISOString() };
    [p.lat, p.lon] = ll(p.E, p.N);
    const g = new THREE.Group();
    const gemMat = new THREE.MeshStandardMaterial({ color: colorOf(p), roughness: 0.28, metalness: 0.18, flatShading: true });
    const gem = new THREE.Mesh(gemG, gemMat); gem.position.y = 0.82;
    gem.add(new THREE.LineSegments(gemEdgeG, gemEdgeMat));
    const dot = new THREE.Mesh(baseDotG, baseDotMat); dot.position.y = 0.04;
    g.add(dot, gem); group.add(g); p.obj = g; p.gem = gem;
    if (o.animate && document.documentElement.dataset.motion !== 'reduced') {
      p.dropT = performance.now();
      const rip = new THREE.Mesh(ripG, new THREE.MeshBasicMaterial({ color: colorOf(p), transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }));
      rip.visible = false; group.add(rip); p.rip = rip;
    }
    p.mk = L.circleMarker([p.lat, p.lon], { radius: 5.5, color: '#0f1418', weight: 1.5, fillColor: colorOf(p), fillOpacity: 1 }).bindTooltip(() => esc(label(p) + ' · ' + p.by)).addTo(map);
    p.mk.on('click', e => { if (!toolTook(e)) openCard(p); });
    list.push(p); if (!shown) setVisible(true); render(); kick(); return p;
  }
  let shown = true;
  function setVisible(v) {
    shown = !!v; group.visible = shown;
    for (const p of list) { if (shown) p.mk.addTo(map); else p.mk.remove(); }
    kick();
  }
  function restyle(p) { const c = colorOf(p); (p.gem || p.obj.children[1]).material.color.set(c); if (p.rip) p.rip.material.color.set(c); p.mk.setStyle({ fillColor: c }); }
  function dropMine() {
    if (!T) return;
    let x, zz;
    if (mode === 'drive' && truck) { x = truck.pos.x; zz = truck.pos.z; }
    else if (mode === 'heli' && heli) { x = heli.pos.x; zz = heli.pos.z; }
    else if (mode === 'orbit') { x = orbit.target.x; zz = orbit.target.z; }
    else { camera.getWorldDirection(tf); const l = Math.hypot(tf.x, tf.z) || 1; x = camera.position.x + tf.x / l * 1.2; zz = camera.position.z + tf.z / l * 1.2; }
    const E = x + T.cx, N = T.cy - zz, z = heightAt(E, N);
    if (!isFinite(z)) return toast('No ground here to pin', 1500);
    const me = $('mpName').value.trim() || 'Me';
    const p = add({ E, N, z, by: MP.active ? me : 'Me', color: (MP.active && MP.color) || '#f2c300', type: lastType, seq: mySeq + 1, animate: true });
    MYCREW.pinAnim(); mySeq++; p.seq = mySeq; lastMine = [mySeq, Math.round(E * 100) / 100, Math.round(N * 100) / 100, Math.round(z * 100) / 100]; share(p);
    navigator.vibrate?.(12); openCard(p, true);
  }
  function share(p) { if (!p.mine) return; lastEdit = [p.seq, TI(p.type), 0, p.note.slice(0, 80)]; MP.force?.(); }
  function addRemote(key, by, color, E, N, z) { if (list.some(p => p.key === key)) return; add({ key, by, color, E, N, z }); }
  function updRemote(key, ti, _, note) {                    // a teammate set the type / note on their pin
    const p = list.find(q => q.key === key); if (!p || p === cur) return;
    const type = (TYPES[ti] || TYPES[0])[0], nt = String(note || '').slice(0, 80);
    if (p.type === type && p.note === nt) return;
    p.type = type; p.note = nt; restyle(p); render(); kick();
  }
  function remove(p) { if (cur === p) closeCard(); setPhoto(p, null); group.remove(p.obj); p.obj.children[1].material.dispose(); if (p.rip) { group.remove(p.rip); p.rip.material.dispose(); p.rip = null; } map.removeLayer(p.mk); list.splice(list.indexOf(p), 1); render(); kick(); }
  // Removes every pin and returns the way back (Layers panel). Pins keep their markers and photos until then.
  function removeAll() {
    closeCard(); const was = list.splice(0);
    for (const p of was) { group.remove(p.obj); if (p.rip) { group.remove(p.rip); p.rip.material.dispose(); p.rip = null; p.dropT = 0; } map.removeLayer(p.mk); }
    render(); kick();
    return () => {
      const back = was.filter(p => !list.some(q => q.key === p.key));
      for (const p of back) { group.add(p.obj); if (shown) p.mk.addTo(map); }
      list.unshift(...back); render(); kick();
    };
  }
  function render() {
    $('pinN').textContent = list.length ? `(${list.length})` : '';
    for (const id of ['pinCsv', 'pinKmz', 'pinClr']) $(id).disabled = !list.length;
    $('pinList').innerHTML = list.map(p => `<div class="pn" data-n="${p.n}"><i style="background:${esc(colorOf(p))}"></i><div class="t"><div><b>${esc(label(p))}</b> · ${esc(p.by)}${p.photo ? ' · 📷' : ''}</div>
      <div class="s">${p.note ? esc(p.note) + ' · ' : ''}E ${p.E.toFixed(1)} N ${p.N.toFixed(1)} · ${p.z.toFixed(1)} m</div></div><button type="button" title="Remove this pin">✕</button></div>`).join('');
  }
  $('pinList').addEventListener('click', e => { const r = e.target.closest('.pn'); if (!r) return; const p = list.find(q => q.n === +r.dataset.n); if (!p) return;
    if (e.target.closest('button')) return remove(p);
    openCard(p); if (typeof flyToLL === 'function' && !T) flyToLL(p.lat, p.lon, pid(p)); });
  $('pinClr').onclick = () => { if (confirm(`Remove all ${list.length} pins?`)) [...list].forEach(remove); };

  // ---- the pin card: type, description, photo ----
  const card = document.createElement('div'); card.id = 'pinCard'; card.className = 'hidden';
  card.innerHTML = `<div class="hd"><b id="pcT"></b><span id="pcPos"></span><button id="pcX" title="Close (Esc)">✕</button></div>
    <div class="ty" id="pcTypes">${TYPES.map(t => `<button type="button" data-t="${t[0]}"><i style="background:${t[2]}"></i>${t[1]}</button>`).join('')}</div>
    <textarea id="pcNote" rows="2" placeholder="Description (what, size, trend)"></textarea>
    <div class="ph"><img id="pcImg" alt=""><span id="pcPh">No photo</span><button type="button" id="pcNear">Nearest linked</button><button type="button" id="pcAtt">Attach</button><button type="button" id="pcRm" title="Unlink photo">✕</button>
      <input type="file" id="pcFile" accept="image/*" capture="environment" hidden></div>
    <div class="ft"><button type="button" id="pcDel">Delete pin</button><button type="button" id="pcDone">Done</button></div>`;
  document.body.appendChild(card);
  let cur = null;
  function fillCard() {
    const p = cur; $('pcT').textContent = label(p); $('pcPos').textContent = `${p.by} · E ${p.E.toFixed(1)} N ${p.N.toFixed(1)} · ${p.z.toFixed(1)} m`;
    card.querySelectorAll('#pcTypes button').forEach(b => b.classList.toggle('on', b.dataset.t === p.type));
    if (document.activeElement !== $('pcNote')) $('pcNote').value = p.note;
    $('pcPh').textContent = p.photo ? p.photo.name + (p.photo.d != null ? ` · ${Math.round(p.photo.d)} m away` : '') : 'No photo';
    $('pcRm').classList.toggle('hidden', !p.photo); $('pcImg').classList.toggle('hidden', !p.photo); if (p.photo) $('pcImg').src = p.photo.url;
    card.style.setProperty('--tc', colorOf(p));
  }
  function openCard(p, fresh) {
    cur = p; if (typeof plc !== 'undefined' && plc.isLocked) plc.unlock();
    card.classList.remove('hidden'); fillCard();
    if (fresh) toast(`${pid(p)} dropped · pick a type`, 1400);
  }
  function closeCard() { if (!cur) return; const p = cur; cur = null; card.classList.add('hidden'); $('pcNote').blur(); share(p); render(); }
  function changed() { restyle(cur); fillCard(); render(); share(cur); kick(); }
  card.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || !cur) return; b.blur();
    if (b.dataset.t != null) { cur.type = b.dataset.t; if (cur.mine) lastType = cur.type; return changed(); }
    if (b.id === 'pcX' || b.id === 'pcDone') return closeCard();
    if (b.id === 'pcDel') return remove(cur);
    if (b.id === 'pcRm') { setPhoto(cur, null); return changed(); }
    if (b.id === 'pcAtt') return $('pcFile').click();
    if (b.id === 'pcNear') return nearest();
  });
  $('pcNote').addEventListener('input', () => {
    if (!cur) return;
    cur.note = $('pcNote').value;
    const sub = $('pinList').querySelector(`.pn[data-n="${cur.n}"] .s`);
    if (sub) sub.textContent = `${cur.note ? cur.note + ' · ' : ''}E ${cur.E.toFixed(1)} N ${cur.N.toFixed(1)} · ${cur.z.toFixed(1)} m`;
  });
  card.addEventListener('keydown', e => {
    e.stopPropagation();                                                   // typing must not walk / drive
    if (e.key === 'Escape') closeCard();
    if (e.key === 'Enter' && e.target.id === 'pcNote' && !e.shiftKey) { e.preventDefault(); closeCard(); }
  });
  card.addEventListener('keyup', e => e.stopPropagation());
  addEventListener('keydown', e => { if (e.key === 'Escape' && cur && !e.target.closest('input,textarea,select')) closeCard(); });
  function setPhoto(p, ph) { if (p.photo && p.photo.own) URL.revokeObjectURL(p.photo.url); p.photo = ph; }
  $('pcFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (!f || !cur) return; setPhoto(cur, { file: f, name: f.name, url: URL.createObjectURL(f), own: true }); changed(); };
  function nearest() {
    const ph = (typeof PHOTOS !== 'undefined' && PHOTOS.list) || [], p = cur, k = Math.cos(p.lat * Math.PI / 180);
    let best = null, bd = 100;
    for (const q of ph) { if (!isFinite(q.lat) || !isFinite(q.lon)) continue; const d = Math.hypot((q.lat - p.lat) * 111320, (q.lon - p.lon) * 111320 * k); if (d < bd) { bd = d; best = q; } }
    if (!best) return toast(ph.length ? 'No linked photo within 100 m of this pin' : 'Link a photo folder in Photos first, or attach one', 2200);
    setPhoto(p, { file: best.file, name: best.name, url: URL.createObjectURL(best.file), own: true, d: bd }); changed();
  }

  // ---- export: a report table (CSV) and a KMZ with each pin styled by type and its photo inside ----
  const stamp = () => { const d = new Date(), z = v => String(v).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`; };
  const local = iso => { const d = new Date(iso), z = v => String(v).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };
  const q = v => { const t = String(v ?? ''); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  const phName = p => p.photo ? `${pid(p)}_${p.photo.name.replace(/[^\w.\-]+/g, '_')}` : '';
  function csv() {
    const rows = [['ID', 'Type', 'Description', 'Latitude', 'Longitude', 'Easting', 'Northing', 'EPSG', 'Elevation (m)', 'Date/time (local)', 'Observer', 'Photo']];
    for (const p of list) rows.push([pid(p), p.type ? TYPES[TI(p.type)][1] : '', p.note, p.lat.toFixed(7), p.lon.toFixed(7), p.E.toFixed(2), p.N.toFixed(2), WORK_EPSG, p.z.toFixed(2), local(p.t), p.by, p.photo ? p.photo.name : '']);
    return '﻿' + rows.map(r => r.map(q).join(',')).join('\r\n') + '\r\n';
  }
  const xe = t => String(t).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
  function kml() {
    const kc = h => { const c = h.replace('#', ''); return 'ff' + c.slice(4, 6) + c.slice(2, 4) + c.slice(0, 2); };
    const cols = [...new Set(list.map(colorOf))];
    const D = (k, v) => `<Data name="${k}"><value>${xe(v)}</value></Data>`;
    return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>SlopeWalk inspection ${stamp()}</name>\n` +
      cols.map((c, i) => `<Style id="c${i}"><IconStyle><color>${kc(c)}</color><scale>1.1</scale><Icon><href>http://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon></IconStyle></Style>`).join('\n') + '\n' +
      list.map(p => `<Placemark><name>${xe(label(p))}</name><description><![CDATA[${xe(p.note)}${p.photo ? `<br><img src="files/${phName(p)}" width="480">` : ''}]]></description><styleUrl>#c${cols.indexOf(colorOf(p))}</styleUrl><TimeStamp><when>${p.t}</when></TimeStamp>` +
        `<ExtendedData>${D('type', p.type ? TYPES[TI(p.type)][1] : '')}${D('observer', p.by)}${D('easting', p.E.toFixed(2))}${D('northing', p.N.toFixed(2))}${D('epsg', WORK_EPSG)}${D('elevation_m', p.z.toFixed(2))}${D('photo', p.photo ? p.photo.name : '')}</ExtendedData>` +
        `<Point><altitudeMode>clampToGround</altitudeMode><coordinates>${p.lon.toFixed(7)},${p.lat.toFixed(7)},${p.z.toFixed(2)}</coordinates></Point></Placemark>`).join('\n') + '\n</Document></kml>\n';
  }
  async function kmz() {
    const more = [];
    for (const p of list) if (p.photo) try { more.push(['files/' + phName(p), new Uint8Array(await p.photo.file.arrayBuffer())]); } catch (e) { }
    const z = new Zip(JSZip); z.file('doc.kml', kml()); for (const f of more) z.file(...f);
    return z.blob('application/vnd.google-earth.kmz', false);
  }
  $('pinCsv').onclick = e => { e.currentTarget.blur(); saveBlob(new Blob([csv()], { type: 'text/csv;charset=utf-8' }), `slope-walk-inspection_${stamp()}.csv`); };
  $('pinKmz').onclick = async e => { e.currentTarget.blur(); saveBlob(await kmz(), `slope-walk-inspection_${stamp()}.kmz`); };
  $('pinBtn').onclick = e => { e.currentTarget.blur(); dropMine(); };
  addEventListener('keydown', e => { if (e.code !== 'KeyF' || e.repeat || e.target.closest?.('input,textarea,select') || !T || document.body.classList.contains('mp')) return; dropMine(); });
  // ---- hover a pin (mouse in orbit, the crosshair on foot) to see it; click (or Enter) to edit ----
  let hot = null, hotT = 0, downAt = null; const pv = new THREE.Vector3();
  function hover() { MYCREW.fromView(hoverNow); }
  function hoverNow() {
    if (document.body.classList.contains('bigmap')) return;
    if (performance.now() - hotT < 90) return; hotT = performance.now();
    let best = null, bd = Infinity; const locked = plc.isLocked, cv = renderer.domElement, cw = cv.clientWidth, ch = cv.clientHeight;
    if (!cw || !ch) return;
    const aim = mode === 'orbit' ? (mouse ? [mouse[0], mouse[1]] : null) : (locked || mode === 'drive' || mode === 'heli') ? [cw / 2, ch / 2] : (mouse ? [mouse[0], mouse[1]] : null);
    if (aim && !cur && !(typeof TAPE !== 'undefined' && TAPE.on)) for (const p of list) {
      if (!p.obj.visible) continue; pv.copy(p.obj.position); pv.y += 1.1 * p.obj.scale.y;
      const dist = camera.position.distanceTo(pv); if (mode !== 'orbit' && dist > 80) continue;
      pv.project(camera); if (pv.z > 1) continue;
      const x = (pv.x + 1) / 2 * cw, y = (1 - pv.y) / 2 * ch, d = Math.hypot(x - aim[0], y - aim[1]);
      if (d < (mode === 'orbit' ? 24 : 40) && d < bd) { bd = d; best = p; best._sx = x; best._sy = y; }
    }
    if (best !== hot) { hot = best; cv.style.cursor = hot && !locked ? 'pointer' : ''; }     // no pop-up: the pointer shows it's clickable
  }
  addEventListener('pagehide', () => { for (const p of list) if (p.photo && p.photo.own) URL.revokeObjectURL(p.photo.url); });
  renderer.domElement.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; });
  document.addEventListener('click', e => {
    if (!hot || cur) return;
    if (!plc.isLocked && (e.target !== renderer.domElement || (downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 6))) return;
    e.stopImmediatePropagation(); const p = hot; hot = null; openCard(p);
  }, true);
  addEventListener('keydown', e => { if (e.key !== 'Enter' || !hot || cur || e.target.closest?.('input,textarea,select')) return; e.preventDefault(); e.stopImmediatePropagation(); const p = hot; hot = null; openCard(p); }, true);
  function frame() {
    if (!list.length || !T) { if (hot) hot = null; return; }
    hover();
    if (cur && mode === 'walk' && document.activeElement !== $('pcNote') && Math.hypot(camera.position.x - (cur.E - T.cx), camera.position.z - (T.cy - cur.N)) > 10) closeCard();   // walked on: put the card away
    const now = performance.now(), reduced = document.documentElement.dataset.motion === 'reduced';
    for (const p of list) {
      const inA = inTerrain(p.E, p.N); p.obj.visible = inA; if (!inA) { if (p.rip) p.rip.visible = false; continue; }
      const bx = p.E - T.cx, by = (p.z - T.z0) * vex, bz = T.cy - p.N;
      const sc = Math.max(1, camera.position.distanceTo(p.obj.position.set(bx, by, bz)) / 40);   // stays visible from orbit height
      if (p.gem) {
        if (!reduced) {
          p.gem.rotation.y = (now * 0.0014 + p.n * 1.1) % (Math.PI * 2);
          p.gem.position.y = 0.82 + Math.sin(now * 0.0028 + p.n * 1.3) * 0.09;
          kick();
        } else {
          p.gem.rotation.y = 0.4;
          p.gem.position.y = 0.82;
        }
      }
      if (p.dropT && !reduced) {
        const age = (now - p.dropT) / 1000;
        if (age < 0.72) {
          // Underdamped spring drop + squash/rebound
          const damp = Math.exp(-8.5 * age), bounce = Math.abs(Math.cos(13.5 * age)) * damp;
          const lift = age < 0.12 ? (1 - age / 0.12) * 1.45 * sc : bounce * 0.42 * sc;
          const sq = age > 0.10 ? 1 + Math.sin(18 * (age - 0.10)) * Math.exp(-9 * (age - 0.10)) * 0.14 : 1;
          p.obj.position.y = by + lift;
          p.obj.scale.set(sc * (2 - sq), sc * sq, sc * (2 - sq));
          if (p.rip) {
            const rt = Math.max(0, (age - 0.08) / 0.62);
            p.rip.visible = rt > 0 && rt < 1;
            p.rip.position.set(bx, by + 0.12, bz);
            p.rip.scale.setScalar(sc * (0.6 + rt * 5.2));
            p.rip.material.opacity = 0.85 * (1 - rt) * (1 - rt);
          }
          kick();
        } else {
          p.dropT = 0; p.obj.scale.setScalar(sc);
          if (p.rip) { group.remove(p.rip); p.rip.material.dispose(); p.rip = null; }
        }
      } else {
        if (p.rip) { group.remove(p.rip); p.rip.material.dispose(); p.rip = null; p.dropT = 0; }
        p.obj.scale.setScalar(sc);
      }
    }
  }
  return { get visible() { return shown; }, setVisible, removeAll, frame, dropMine, addRemote, updRemote, csv, kml, kmz, openCard, closeCard, TYPES, get card() { return cur; }, get list() { return list; }, get lastMine() { return lastMine; }, get lastEdit() { return lastEdit; } };
})();

export { PINS };
