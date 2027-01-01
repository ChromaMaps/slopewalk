import 'sw/honk';   // keeps the start-up order: this file runs right after honk.js
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { CREW } from '../crew.js';
import { $, Q, PHONE, TOUCH, EYE, WORK_EPSG, toast, esc, renderer, scene, camera, orbit, kick, T, mode, vex } from 'sw/core';
import { loading, heightAt } from 'sw/load-terrain';
import { ll, map } from 'sw/map';
import { setMode, groundWalker, pick } from 'sw/view';
import { ME, saveMe, CREWENV, TRK, truck, truckGroup, tf, groundY, DCAM } from 'sw/truck';
import { HELI, heli, heliGroup, wrapPI } from 'sw/heli';
import { STREAM } from 'sw/autoload';
import { SVGI, TOUCHUI, PHONEUI } from 'sw/gamepad-touch';
import { AREA } from 'sw/area-package';
import { HONK } from 'sw/honk';
import { TOD } from 'sw/sky';
import { WEATHER, SNOW } from 'sw/weather';
import { LAYOUT } from 'sw/layout';
import { MYCREW } from 'sw/tow-crew';
import { PINS } from 'sw/pins';
import { AB_INFRA, ID3D } from 'sw/controls-ui';

// ======================================================================
//  MULTIPLAYER (MP1): rooms on the Cloudflare relay — host / join by code or QR, the host's area is shared,
//  everyone appears as a hard-hat walker with a name tag (3D + map), 📍 ping, Bring everyone here.
// ======================================================================
// Positions travel as absolute E / N / elevation (true metres), so they survive area changes and Vert ×.
// Each device runs its own movement; others are drawn ≈150 ms in the past and blended between updates.
const RELAY = (Q.get('relay') || 'wss://slope-walk-relay.josephdtnguyen.workers.dev').replace(/\/$/, '');
const MP = (() => {
  const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => ALPH[b % ALPH.length]).join('');
  let myId = null; try { myId = sessionStorage.getItem('sw.mpid'); } catch (e) {}
  if (!myId) { myId = rid(10); try { sessionStorage.setItem('sw.mpid', myId); } catch (e) {} }
  let myKey = null; try { myKey = sessionStorage.getItem('sw.mpkey'); } catch (e) {}   // private: others see my id, never this
  if (!myKey) { myKey = rid(24); try { sessionStorage.setItem('sw.mpkey', myKey); } catch (e) {} }
  const st = { ws: null, code: '', role: null, want: false, tries: 0, color: '#e0a43a', hostId: null, hostOnline: false,
               players: new Map(), expect: null, sentFor: null, lastCheck: 0, ready: false, last: null, lastHb: 0, pingArmed: false,
               queue: null, placed: false, lastPing: null, env: null, envSent: '', envT: 0, following: false, followAt: null, areaSig: '', locked: false, kickArm: null, presenter: false };
  const avatars = new Map();             // id → { g, lbl, snaps: [{t, E, N, z, y, m}], mk }
  const pingGroup = new THREE.Group(); scene.add(pingGroup);
  const pings = [];
  const active = () => st.want; // Keep room controls consistent through reconnects.
  const writable = () => st.ready && st.ws?.readyState === 1 && st.ws.bufferedAmount < 65536;
  const nameIn = $('mpName');
  try { nameIn.value = localStorage.getItem('sw.mpname') || ''; } catch (e) {}
  nameIn.onchange = () => { try { localStorage.setItem('sw.mpname', nameIn.value.trim()); } catch (e) {} };
  const myName = () => nameIn.value.trim() || (st.role === 'host' ? 'Host' : 'Guest');
  const joinUrl = code => `${location.origin}${location.pathname}?room=${code}${Q.get('relay') ? '&relay=' + encodeURIComponent(Q.get('relay')) : ''}`;
  const ICON = { walk: '🚶', fly: '🕊', drive: '🛻', heli: '🚁', orbit: '👁' };

  // ---------- connection ----------
  function connect(code, role) {
    if (st.want) return;
    ID3D.set(false);
    if (AB_INFRA.identifyArmed) { AB_INFRA.setIdentify(false); map.closePopup(); }
    $('mapId')?.classList.remove('on');
    st.session = {};
    st.code = code; st.role = role; st.want = true; st.placed = false;
    try { sessionStorage.setItem('sw.mproom', JSON.stringify({ code, role, ...(guestOnly && { guestOnly: true }) })); } catch (e) {}
    document.body.classList.add('mp'); document.body.classList.toggle('mp-host', role === 'host'); document.body.classList.toggle('mp-guest', role === 'guest' || guestOnly);
    if (guestOnly) document.body.classList.add('mp-guest-only');
    $('mpStart').classList.add('hidden'); $('mpLive').classList.remove('hidden');
    if (typeof CREW !== 'undefined') CREW.loadAll();
    open();
    TOUCHUI.applyMode(mode);
    if (typeof STREAM !== 'undefined') STREAM.onMPChange();
  }
  function open() {
    clearTimeout(st.retryT);
    st.ready = false;
    status('Connecting…');
    let ws;
    try { ws = new WebSocket(`${RELAY}/room/${st.code}`); } catch (e) { status('Could not reach the relay'); return retry(); }
    ws.binaryType = 'arraybuffer';
    st.ws = ws;
    // Quiet or in a hidden tab, where no frames run: the relay drops sockets it has not heard from.
    st.hbT = setInterval(() => { if (writable() && performance.now() - (st.lastTx || 0) > 20000) send({ t: 'hb' }); }, 5000);
    // Bound both TCP setup and the wait for a welcome after the upgrade.
    st.deadline = setTimeout(() => {
      if (st.ws !== ws || st.ready) return;
      disconnect(); net(false); status('Relay timed out — reconnecting…'); retry();
    }, 15000);
    ws.onopen = () => { if (st.ws !== ws || !st.want) return; send({ t: 'hello', id: myId, key: myKey, name: myName(), role: st.role, ver: 1, have: T && T === st.areaT ? st.areaSig : '' }); };
    ws.onmessage = e => { if (st.ws !== ws || !st.want) return; st.unheard = 0; try { onMsg(e.data); } catch (err) { console.error('mp', err); } };
    ws.onclose = e => { if (st.ws === ws) { disconnect();
      if (st.want && e.code === 4000) { leave(true); toast('You joined this room from another tab or device, so this one left', 5000); return; }   // the relay handed my seat to a newer connection with my id
      if (st.want) { status(e.code === 4029 ? 'Too many joins from this network — trying again shortly…' : st.tries >= 2 ? 'Cannot reach relay — try <b>Test relay</b> below' : 'Connection lost — reconnecting…'); net(false); retry(); } } };
    ws.onerror = () => {};
  }
  function disconnect() {
    clearTimeout(st.deadline); clearInterval(st.hbT);
    const ws = st.ws;
    st.ws = null; st.ready = false; st.packing = null; st.stall = null; st.unheard = 0; st.sending = false;
    clearTimeout(st.areaDeadline);
    st.expect = null;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    if (ws.readyState < 2) try { ws.close(1000); } catch (_) {}
  }
  function retry() {
    if (!st.want) return;
    const d = Math.min(15000, (900 + Math.random() * 200) * 2 ** st.tries++);
    clearTimeout(st.retryT); st.retryT = setTimeout(() => { if (st.want && !st.ws) open(); }, d);
  }
  function net(ok) { $('mpNet').classList.toggle('hidden', ok || !st.want); }
  // phones sleep and switch networks: try again straight away when the page comes back or the network returns
  const nudge = () => { if (st.want && (!st.ws || st.ws.readyState > 1)) { disconnect(); st.tries = 0; open(); } };
  document.addEventListener('visibilitychange', () => { st.unheard = 0; if (document.visibilityState === 'visible') nudge(); });
  addEventListener('online', nudge);
  addEventListener('pageshow', e => { if (e.persisted) nudge(); });
  const send = o => { if (st.ws && st.ws.readyState === 1) { st.ws.send(typeof o === 'string' || o instanceof Uint8Array ? o : JSON.stringify(o)); st.lastTx = performance.now(); if (o.t === 's') st.unheard ||= st.lastTx; } };   // the relay sends every position back to everyone, me too
  function leave(quiet) {
    const prevCode = st.code || qr;
    st.want = false; clearTimeout(st.retryT); net(true);
    try { sessionStorage.removeItem('sw.mproom'); } catch (e) {}
    presenter(false); st.locked = false; $('mpLock').classList.remove('on'); $('mpLock').innerHTML = SVGI.lock + '<span>Lock room</span>'; $('sayPop').classList.add('hidden');
    disconnect();
    clearTimeout(shareT); clearTimeout(st.kickT); clearTimeout(lp); down = null;
    Object.assign(st, { session:null, areaT:null, packed:null, areaSlow:0, sentFor:null, areaSig:'', queue:null, last:null,
      lastPing:null, hostId:null, hostOnline:false, followLast:null, kickArm:null, tries:0,
      lastCheck:0, lastV:0, placed:false, listDirty:false });
    $('mpPlayers').replaceChildren(); $('feed').replaceChildren(); $('mpQR').replaceChildren();
    $('sayIn').value = ''; kick();
    if (!guestOnly && st.emptyNodes) { $('empty').querySelector('.card')?.replaceChildren(...st.emptyNodes); st.emptyNodes = null; }
    for (const id of [...avatars.keys()]) dropAvatar(id);
    for (const p of pings) {
      pingGroup.remove(p.g); p.el.remove(); map.removeLayer(p.mk);
      p.g.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    }
    pings.length = 0;
    const edgeBox = $('mpEdges'); if (edgeBox) edgeBox.innerHTML = '';
    const badge = $('mpBadge'); if (badge) badge.classList.add('hidden');
    $('sayBtn')?.classList.remove('unread');
    st.players.clear(); st.role = null; st.code = '';
    if (guestOnly) {
      document.body.classList.remove('mp', 'mp-host');
      document.body.classList.add('mp-guest', 'mp-guest-only');
      $('mpStart').classList.add('hidden'); $('mpLive').classList.add('hidden'); $('mpQR').classList.add('hidden');
      showGuestWait('You left the room.');
    } else {
      document.body.classList.remove('mp', 'mp-host', 'mp-guest');
      $('mpStart').classList.remove('hidden'); $('mpLive').classList.add('hidden'); $('mpQR').classList.add('hidden');
    }
    armPing(false); TOUCHUI.applyMode(mode);
    stopFollow(); stopGps(true); st.env = null; st.envSent = ''; followBtn(false); st.followNo = false; document.body.classList.remove('mp-envlock');
    if (!quiet) toast('Left the room', 1500);
    if (typeof STREAM !== 'undefined') STREAM.onMPChange();
    if (guestOnly) askName(prevCode, true);
  }
  function status(t) {
    $('mpStat').innerHTML = t;
    const wait = $('mpWait'); if (wait) wait.textContent = $('mpStat').textContent;
  }

  // ---------- messages ----------
  function onMsg(data) {
    if (typeof data !== 'string') return receiveArea(data);
    const m = JSON.parse(data);
    switch (m.t) {
      case 'welcome':
        clearTimeout(st.deadline); st.ready = true; st.tries = 0; net(true);
        st.force = true; setLocked(!!m.locked, false);
        st.color = m.color; st.hostId = m.host; st.hostOnline = m.hostOnline;
        roster(m.players);
        snaps(m.states || {});
        if (st.role === 'host') st.envSent = '';                          // re-send my sky/rain to the room
        else { if (m.env) gotEnv(m.env); if (!m.follow?.on) stopFollow(); else if (!st.followNo) st.followAt = true; }
        if (st.role === 'host' && (st.followOn || m.follow?.on)) { followBtn(true); if (!m.follow?.on) send({ t: 'follow', on: true }); }   // the button says what the room does, also after a reload or an emptied room
        if (st.role === 'host') { if (!m.hasArea || st.sentFor !== T) shareArea(!m.hasArea); }
        else if (!m.hasArea) status(st.hostOnline ? 'Waiting for the host to share an area…' : 'Waiting for the host…');
        break;
      case 'roster':
        st.hostId = m.host; st.hostOnline = m.hostOnline;
        if (st.following && !st.hostOnline) { stopFollow('The host went offline'); st.followAt = 'back'; }   // goes on when the host is back
        if (m.left && m.left !== myId) { const p = st.players.get(m.left); if (p) toast(`${p.name} left`, 1500); dropAvatar(m.left); }
        roster(m.players, true);
        break;
      case 'area':
        st.expect = { name: m.name, size: m.size };
        // Keep controls and heartbeats alive until the binary frame actually arrives.
        clearTimeout(st.areaDeadline);
        if (m.from !== myId) {
          status('Receiving terrain…');
          st.areaDeadline = setTimeout(() => {
            if (!st.expect) return;
            st.areaSlow = Math.min(2, (st.areaSlow || 0) + 1);
            disconnect(); net(false); status('Terrain transfer timed out — reconnecting…'); retry();
          }, 60000 * 2 ** (st.areaSlow || 0));   // it starts from zero again, so a slow Wi-Fi gets more time each round
        }
        break;
      case 'area-ok': st.sending = false; toast('Room ready', 1400); break;
      case 'S': snaps(m.p); break;
      case 'ping': showPing(m); gestureOf(m.from, 'point'); break;
      case 'summon': if (st.role === 'guest') summoned(m); break;
      case 'env': if (st.role === 'guest') gotEnv(m.env); break;
      case 'lock': setLocked(m.on); if (st.role === 'guest') toast(m.on ? 'The host locked the room' : 'The room is open again', 1800); break;
      case 'kicked': leave(true); toast('The host removed you from the room', 5000); break;
      case 'chat': say(m, esc(m.text)); break;
      case 'emo': say(m, m.e, true); gestureOf(m.from, EMO_G[m.e]); break;
      case 'follow': if (st.role === 'guest') { if (m.on) { st.followNo = false; startFollow(true); } else stopFollow('The host stopped Follow me'); } break;
      case 'err': st.sending = false; toast(m.msg, 4000); if (m.fatal) leave(true); break;
    }
  }
  function roster(list, announce) {
    const before = new Set(st.players.keys());
    st.players.clear();
    for (const p of list) st.players.set(p.id, p);
    if (announce) for (const p of list) if (!before.has(p.id) && p.id !== myId) toast(`${p.name} joined`, 1500);
    for (const [id, a] of avatars) if (!st.players.has(id)) dropAvatar(id);
    renderPlayers();
  }
  function renderPlayers() {
    st.listDirty = false;
    const n = st.players.size;
    const badge = $('mpBadge');
    if (badge) { badge.textContent = String(n); badge.classList.toggle('hidden', !active() || n < 1); }
    const roomTxt = `<span class="code">${esc(st.code)}</span> ${n} ${n === 1 ? 'person' : 'people'}`;
    status((st.role === 'host' ? `${roomTxt} · you're hosting` : `${roomTxt}${st.hostOnline ? '' : ' · host offline'}`) + (st.locked ? ' · locked' : ''));
    $('mpPlayers').innerHTML = [...st.players.values()].map(p => {
      const s = avatars.get(p.id)?.snaps.at(-1);
      const isMe = p.id === myId;
      return `<div class="mpP" data-id="${esc(p.id)}"${isMe ? '' : ' title="Go to ' + esc(p.name) + '"'}><i style="background:${esc(p.color)}"></i><span class="nm">${esc(p.name)}${isMe ? ' <em>you</em>' : ''}</span>${p.host ? '<span class="tag">host</span>' : ''}<span class="k">${s ? (s.m === 'watch' ? 'watching' : ({ orbit: 'map', walk: 'walking', fly: 'flying', drive: 'driving', heli: 'flying heli' })[s.m] || '') : ''}</span>${!isMe ? '<span class="goIco" aria-hidden="true">↗</span>' : ''}${st.role === 'host' && !isMe ? `<button class="kick${st.kickArm === p.id ? ' sure' : ''}" data-kick="${esc(p.id)}" title="Remove from the room">${st.kickArm === p.id ? 'Remove?' : '✕'}</button>` : ''}</div>`;
    }).join('');
    for (const el of $('mpPlayers').querySelectorAll('.mpP')) el.onclick = () => goTo(el.dataset.id);
    for (const b of $('mpPlayers').querySelectorAll('.kick')) b.onclick = e => {   // two taps: ✕ then Remove?
      e.stopPropagation();
      const id = b.dataset.kick;
      if (st.kickArm === id) { st.kickArm = null; const n = st.players.get(id)?.name; send({ t: 'kick', id }); toast(`Removed ${n || 'them'}`, 1500); }
      else { st.kickArm = id; clearTimeout(st.kickT); st.kickT = setTimeout(() => { st.kickArm = null; renderPlayers(); }, 3000); }
      renderPlayers();
    };
    if (st.role === 'host') drawQR();
  }

  // ---------- area sharing ----------
  let shareT = 0;
  function onTerrain() {
    for (const a of avatars.values()) takePin(a);
    if (st.areaT !== T) { st.areaT = st.sentFor = st.packed = null; st.areaSig = ''; }
    if (st.role === 'host' && active()) { clearTimeout(shareT); shareT = setTimeout(shareArea, 300); }
  }
  async function shareArea(force) {
    if (st.role !== 'host' || !T || !st.ready || st.ws?.readyState !== 1 || st.packing === T) return;
    if (!writable()) { clearTimeout(shareT); shareT = setTimeout(() => shareArea(force), 500); return; }
    if (!force && st.sentFor === T) return;                     // the room already has this exact area
    const forT = T, ws = st.ws;
    st.packing = T;
    try {
      const p = st.packed?.T === T ? st.packed.p : await AREA.pack('phone');   // the same bytes again after a lost connection, so guests keep what they have
      if (forT !== T || ws !== st.ws || ws.readyState !== 1) return;
      send({ t: 'area', name: p.name, size: p.bytes.byteLength });
      send(p.bytes); st.sending = true;
      st.packed = { T: forT, p }; st.sentFor = forT; st.areaT = forT; st.areaSig = `${p.name.slice(0, 80)}:${p.bytes.byteLength}`;
    } catch (err) { if (ws === st.ws) toast('Could not share the area: ' + err.message, 4000); }
    finally { if (ws === st.ws && st.packing === forT) st.packing = null; }
  }
  async function receiveArea(buf, qsig) {
    if (!st.want) return;
    const session = st.session, current = () => session === st.session;
    const openShared = async () => (await AREA.openBuffer(buf, 'Shared area', false, current)) && current();
    let sig = qsig;
    if (sig === undefined) { clearTimeout(st.areaDeadline); st.areaSlow = 0; sig = st.expect ? `${st.expect.name}:${st.expect.size}` : ''; st.expect = null; }
    if (st.role === 'host') {                                  // I reloaded the page: take my area back from the room
      if (T) return;
      if (loading) { st.queue = { buf, sig }; return; }
      const ok = await openShared();
      if (ok) { st.packed = { T, p: { bytes: new Uint8Array(buf), name: sig.slice(0, sig.lastIndexOf(':')) } }; st.sentFor = T; st.areaT = T; st.areaSig = sig; st.placed = true; }
      return;
    }
    if (loading) { st.queue = { buf, sig }; return; }                                  // newest one wins
    if (sig && T && st.areaT === T && st.areaSig === sig) return renderPlayers();     // the area I am in: the host sent it again after everyone lost the connection
    const prev = selfAbs();
    const ok = await openShared();   // not kept on guests' devices after they leave
    if (!ok) { if (current()) status('Terrain failed to load. Ask the host to share again.'); return; }
    st.areaT = T; st.areaSig = sig;
    if (PHONE) PHONEUI.drawer(false);
    // stay where you were if it's inside the new area, else start next to the host
    const h = avatars.get(st.hostId)?.snaps.at(-1);
    const inside = p => p && p.E > T.x0 + 2 && p.E < T.x1 - 2 && p.N > T.y0 + 2 && p.N < T.y1 - 2;
    if (st.placed && inside(prev) && prev.m !== 'orbit') placeAt(prev.E, prev.N, null, prev.m === 'fly' ? 'fly' : 'walk');
    else if (h && inside(h)) placeNear(h.E, h.N, h.y);
    else placeNear(T.center[0], T.center[1], 0);
    st.placed = true;
    renderPlayers();
    if (st.env) applyEnv();
    if (st.followAt) startFollow(false);
    if (st.queue) { const q = st.queue; st.queue = null; receiveArea(q.buf, q.sig); }
  }
  function placeAt(E, N, faceE, m = 'walk', faceN) {
    if (!T) return;
    if (mode === 'drive' || mode === 'heli') setMode('orbit');
    setMode(m, new THREE.Vector3(E - T.cx, 0, -(N - T.cy)));
    if (m === 'walk' || m === 'fly') { camera.position.set(E - T.cx, camera.position.y, -(N - T.cy)); groundWalker(true, m === 'fly' ? 25 : 0); }
    if (faceE != null) { const y = camera.position.y; camera.lookAt(faceE - T.cx, y, -(faceN - T.cy)); }
    kick();
  }
  function placeNear(E, N, yaw, k) {                          // a spot on a ring around (E, N), different for each player
    let h = 0; for (const c of myId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const a = (k ?? h % 12) * Math.PI / 6 + (yaw || 0), r = 3 + ((h >>> 8) % 3) * 1.5;
    let e = E + Math.sin(a) * r, n = N + Math.cos(a) * r;
    if (!isFinite(heightAt(e, n))) { e = E; n = N; }
    placeAt(e, n, E, 'walk', N);
  }
  function summoned(m) {
    if (!T) return;
    placeNear(m.E, m.N, m.y); toast('Host brought everyone here', 1600);
  }
  function goTo(id) {
    if (id === myId || !T) return;
    const s = avatars.get(id)?.snaps.at(-1);
    if (!s) return toast('No position yet', 1200);
    if (!isFinite(heightAt(s.E, s.N))) return toast('Outside area', 1600);
    placeNear(s.E, s.N, s.y);
    if (typeof LAYOUT !== 'undefined' && LAYOUT.close) LAYOUT.close();
    if (PHONE) PHONEUI.drawer(false);
  }

  // ---------- my state ----------
  const ea = new THREE.Euler();
  function selfAbs() {
    if (!T) return null;
    if (mode === 'drive' && truck) { ea.setFromQuaternion(truckGroup.quaternion, 'YXZ'); return { m: 'drive', E: truck.pos.x + T.cx, N: T.cy - truck.pos.z, z: truck.pos.y - TRK.cgH + T.z0, y: truck.yaw, p: ea.x, r: ea.z }; }
    if (mode === 'heli' && heli) { ea.setFromQuaternion(heliGroup.quaternion, 'YXZ'); return { m: 'heli', E: heli.pos.x + T.cx, N: T.cy - heli.pos.z, z: heli.pos.y - HELI.skidH + T.z0, y: heli.yaw, p: ea.x, r: ea.z }; }
    camera.getWorldDirection(tf);
    const yaw = Math.atan2(tf.x, -tf.z), pitch = Math.asin(Math.max(-1, Math.min(1, tf.y)));
    if (mode === 'orbit') { const t = orbit.target; return { m: 'orbit', E: t.x + T.cx, N: T.cy - t.z, z: t.y / vex + T.z0, y: yaw, p: pitch }; }
    const E = camera.position.x + T.cx, N = T.cy - camera.position.z;
    return { m: mode, E, N, z: (camera.position.y - EYE * vex) / vex + T.z0, y: yaw, p: pitch };
  }
  function sendState(now) {
    if (gpsOn) return;
    if (!writable() || !T || (!st.placed && st.role === 'guest')) return;
    if (!st.force && now - st.lastCheck < 150) return;
    st.lastCheck = now; // Also pace stationary clients, even when no packet is sent.
    if (now - st.lastHb > 2000) { st.force = true; st.lastHb = now; }
    let s = selfAbs(); if (!s) return;
    if (st.following) s = { ...(st.last && st.last.m !== 'orbit' ? st.last : s), m: 'watch' };   // watching the host: my walker steps out of the way
    const l = st.last;
    s.v = MYCREW.profile();
    const profSig = JSON.stringify(s.v);
    const moved = !l || st.force || l.m !== s.m || profSig !== st.lastProf || Math.hypot(s.E - l.E, s.N - l.N) > 0.05 || Math.abs(s.z - l.z) > 0.05 || Math.abs(wrapPI(s.y - l.y)) > 0.03 || Math.abs((s.p || 0) - (l.p || 0)) > 0.03 || Math.abs((s.r || 0) - (l.r || 0)) > 0.03;
    if (moved) {
      const r = v => Math.round(v * 100) / 100;
      const withV = st.force || profSig !== st.lastProf || now - (st.lastV || 0) > 3000;   // profile rides along only when it changed (or every 3 s for late joiners)
      send({ t: 's', m: s.m, E: r(s.E), N: r(s.N), z: r(s.z), y: Math.round(s.y * 1000) / 1000, p: s.p != null ? Math.round(s.p * 1000) / 1000 : undefined, r: s.r != null ? Math.round(s.r * 1000) / 1000 : undefined, v: withV ? s.v : undefined });
      if (withV) st.lastV = now;
      st.last = s; st.lastProf = profSig; st.lastHb = now; st.force = false;
    }
  }

  // ---------- avatars: voxel crew. Body, gear, vehicle and paint ride along with each player's state (v) ----------
  const EMO_G = { '👍': 'thumbs', '👀': 'look', '⚠️': 'point', '❓': 'shrug', '👏': 'clap', '😂': 'laugh' };
  const RING_GEO = new THREE.RingGeometry(0.45, 0.6, 24);
  const hashStr = t => { let h = 7; for (const c of String(t)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % 997 + 1; };
  function makeAvatar(id) {
    const p = st.players.get(id), color = p ? p.color : '#cccccc';
    const g = new THREE.Group(), body = new THREE.Group(); g.add(body);
    const ring = new THREE.Mesh(RING_GEO, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.05; g.add(ring);
    const el = document.createElement('div'); el.className = 'avLbl'; el.style.borderColor = color + '99';
    const lbl = new CSS2DObject(el); lbl.position.y = 2.05; g.add(lbl);
    g.visible = false; scene.add(g);
    const mk = L.circleMarker([0, 0], { radius: 6, color: '#0f1418', weight: 1.5, fillColor: color, fillOpacity: 1, interactive: false });
    const a = { id, g, body, lbl, el, lblKey: '', snaps: [], mk, ring, color, veh: null, ch: null, sig: '', prof: {}, spd: 0, lp: null, mud: 0, board: null, exit: null, wasVeh: undefined, pinSeen: new Set(), hornSeen: null, greeted: false, chatObj: null, chatEl: null, chatT: 0, edgeEl: null };
    avatars.set(id, a); return a;
  }
  function crewOf(a) {                                   // their crew member: rebuilt only when body or colour changes
    const b = a.prof.b === 'f' ? 'f' : 'm', sig = b + a.color;
    if (a.ch && a.sig === sig) return a.ch;
    let par = a.body, pos = null;
    if (a.ch) { par = a.ch.root.parent || a.body; pos = [a.ch.root.position.clone(), a.ch.root.rotation.y]; par.remove(a.ch.root); a.ch.dispose(); }
    a.ch = CREW.makeCharacter({ hat: a.color, seed: hashStr(a.id), body: b, gear: 'none', outfit: CREWENV.outfit });
    if (pos) { a.ch.root.position.copy(pos[0]); a.ch.root.rotation.y = pos[1]; } else a.ch.root.rotation.y = Math.PI;   // the crew faces +Z, the app's forward is −Z
    par.add(a.ch.root); a.sig = sig; a.ch.setMud(a.mud);
    if (!a.greeted) { a.greeted = true; a.ch.gesture('wave'); }
    return a.ch;
  }
  function vehicleFor(a, m) {                            // their truck / Argo / helicopter: our own voxel models, no lights
    const k = m === 'heli' ? 'heli' : a.prof.k === 'argo' ? 'argo' : 'truck';
    if (a.veh && a.veh.k === k) return a.veh;
    if (a.veh) dropVeh(a);
    const v = (k === 'heli' ? CREW.makeHeli : k === 'argo' ? CREW.makeArgo : CREW.makeTruck)({});
    const veh = { m, k, v, g: v.root, lift: k === 'heli' ? CREW.HELI_D.skidH : k === 'argo' ? CREW.ARGO_D.cgH : CREW.TRK_D.cgH, lblY: k === 'heli' ? 3.4 : k === 'argo' ? 2.6 : 3.0 };
    a.g.add(v.root); a.veh = veh; return veh;
  }
  // their trailer: the same no-slip follow, worked out here from their truck's motion (nothing extra is sent)
  const _H = new THREE.Vector3(), _F = new THREE.Vector3(), HITCH_L = new THREE.Vector3(0, -0.32, 3.32);
  function towFor(a, v, dt) {
    if (v.k !== 'truck' || !a.prof.tw) { if (a.trl) { scene.remove(a.trl.tr.root); a.trl.tr.dispose && a.trl.tr.dispose(); a.trl = null; } return; }
    if (!a.trl) { a.trl = { tr: CREW.makeTrailer({}), st: null }; scene.add(a.trl.tr.root); }
    v.g.updateMatrixWorld(true); _H.copy(HITCH_L); v.g.localToWorld(_H); _F.set(0, 0, -1).transformDirection(v.g.matrixWorld);
    const S = a.trl.st = CREW.towStep(a.trl.st, _H, _F), R = CREW.TRAILER_D.half, px = -S.dz, pz = S.dx;
    const gl = groundY(S.x + px * R, S.z + pz * R), gr = groundY(S.x - px * R, S.z - pz * R), g0 = isFinite(gl) ? gl : isFinite(gr) ? gr : 0;
    CREW.poseTrailer(a.trl.tr, S, _H, (isFinite(gl) ? gl : g0) * vex, (isFinite(gr) ? gr : g0) * vex);
    a.trl.tr.update(dt, { speed: a.spd });
  }
  function dropVeh(a) {
    if (a.trl) { scene.remove(a.trl.tr.root); a.trl.tr.dispose && a.trl.tr.dispose(); a.trl = null; }
    if (!a.veh) return;
    if (a.ch && a.ch.root.parent === a.veh.g) { a.body.add(a.ch.root); a.ch.root.position.set(0, 0, 0); a.ch.root.rotation.set(0, Math.PI, 0); }
    a.veh.g.removeFromParent(); a.veh.v && a.veh.v.dispose && a.veh.v.dispose(); a.veh = null; a.exit = null;
  }
  function dropAvatar(id) {
    const a = avatars.get(id); if (!a) return;
    if (a.chatObj) { a.g.remove(a.chatObj); a.chatEl?.remove(); clearTimeout(a.chatT); a.chatObj = null; }
    if (a.edgeEl) { a.edgeEl.remove(); a.edgeEl = null; }
    dropVeh(a); scene.remove(a.g); a.el.remove(); a.ring.material.dispose(); if (a.ch) a.ch.dispose();
    map.removeLayer(a.mk); avatars.delete(id); kick();
  }
  // ---------- live field GPS (local blue dot on map anytime + shares to host LiDAR when in a room) ----------
  let gpsOn = false, gpsWatch = null, gpsLastE = NaN, gpsLastN = NaN, gpsLastTx = 0, gpsWake = null, gpsHeading = 0;
  let gpsSelfDot = null, gpsSelfRing = null, gpsCentered = false;
  function gpsBtnUI(on, acc) {
    const b = $('mpGps'); if (!b) return;
    b.classList.toggle('on', on);
    const sp = b.querySelector('span');
    if (sp) sp.textContent = on ? (acc > 0 ? `GPS ±${Math.round(acc)}m` : 'GPS on') : 'Show / Share GPS';
  }
  async function keepAwake(want) {
    try {
      if (want && 'wakeLock' in navigator && !gpsWake) {
        const lock = await navigator.wakeLock.request('screen');
        if (!gpsOn || gpsWake) { await lock.release(); return; }
        gpsWake = lock;
        lock.addEventListener('release', () => { if (gpsWake === lock) gpsWake = null; });
      } else if (!want && gpsWake) { const lock = gpsWake; gpsWake = null; await lock.release(); }
    } catch (_) {}
  }
  function clearGpsMap() {
    if (gpsSelfDot) { map.removeLayer(gpsSelfDot); gpsSelfDot = null; }
    if (gpsSelfRing) { map.removeLayer(gpsSelfRing); gpsSelfRing = null; }
    gpsCentered = false;
  }
  function stopGps(quiet) {
    if (gpsWatch != null) { try { navigator.geolocation.clearWatch(gpsWatch); } catch (_) {} gpsWatch = null; }
    gpsOn = false; gpsLastE = gpsLastN = NaN; gpsLastTx = 0;
    clearGpsMap();
    keepAwake(false);
    gpsBtnUI(false, 0);
    if (!quiet) toast('GPS turned off', 1400);
  }
  function startGps() {
    if (!navigator.geolocation) return toast('GPS unavailable in this browser', 2200);
    if (gpsWatch != null) return;
    gpsOn = true; gpsCentered = false; gpsBtnUI(true, 0); keepAwake(true);
    toast(active() ? 'Showing & sharing live GPS…' : 'Showing your GPS on map…', 1600);
    const toWork = proj4('EPSG:4326', 'EPSG:' + WORK_EPSG);
    gpsWatch = navigator.geolocation.watchPosition(pos => {
      if (!gpsOn) return;
      const { latitude, longitude, accuracy, heading } = pos.coords;
      const acc = Math.round(accuracy || 0);
      gpsBtnUI(true, acc);
      // Draw / update your own live blue dot + accuracy ring on the 2D map
      const llPos = [latitude, longitude];
      if (!gpsSelfRing) {
        gpsSelfRing = L.circle(llPos, { radius: Math.max(2, accuracy || 5), color: '#2b82f6', weight: 1.5, fillColor: '#2b82f6', fillOpacity: 0.14, interactive: false }).addTo(map);
        gpsSelfDot = L.circleMarker(llPos, { radius: 6.5, color: '#ffffff', weight: 2, fillColor: '#2b82f6', fillOpacity: 1, interactive: true }).addTo(map);
      } else {
        gpsSelfRing.setLatLng(llPos).setRadius(Math.max(2, accuracy || 5));
        gpsSelfDot.setLatLng(llPos);
      }
      const tipTxt = acc > 0 ? `You · GPS ±${acc} m` : 'You · GPS';
      if (!gpsSelfDot.getTooltip()) gpsSelfDot.bindTooltip(tipTxt, { direction: 'top', offset: [0, -8] });
      else gpsSelfDot.setTooltipContent(tipTxt);
      if (!gpsCentered) {
        gpsCentered = true;
        if (map && !map.getBounds().contains(llPos)) map.setView(llPos, Math.max(map.getZoom(), 14));
      }
      // If connected to a multiplayer room, broadcast to everyone (draped onto host's LiDAR)
      if (!writable()) return;
      const [E, N] = toWork.forward([longitude, latitude]);
      if (!Number.isFinite(E) || !Number.isFinite(N)) return;
      const now = performance.now();
      const moved = !Number.isFinite(gpsLastE) || Math.hypot(E - gpsLastE, N - gpsLastN) >= 1.5;
      if (!moved && now - gpsLastTx < 2500) return;
      if (Number.isFinite(heading)) gpsHeading = heading * Math.PI / 180;
      else if (Number.isFinite(gpsLastE) && Math.hypot(E - gpsLastE, N - gpsLastN) >= 1.5) gpsHeading = Math.atan2(E - gpsLastE, N - gpsLastN);
      const r = v => Math.round(v * 100) / 100;
      const prof = MYCREW.profile();
      const withV = now - (st.lastV || 0) > 3000;
      send({ t: 's', m: 'walk', E: r(E), N: r(N), z: 0, y: Math.round(gpsHeading * 1000) / 1000, gps: 1, acc, lat: +latitude.toFixed(6), lon: +longitude.toFixed(6), v: withV ? prof : undefined });
      if (withV) st.lastV = now;
      gpsLastE = E; gpsLastN = N; gpsLastTx = now; st.lastHb = now;
    }, err => {
      const msg = err && err.code === 1 ? 'GPS permission denied' : 'GPS signal unavailable';
      toast(msg, 2400);
      stopGps(true);
    }, { enableHighAccuracy: true, maximumAge: 1500, timeout: 10000 });
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && gpsOn) keepAwake(true); });

  const snaps = p => { for (const [id, s] of Object.entries(p)) if (id !== myId) try { snap(id, s); } catch (err) { console.warn('mp', id, err); } };   // one bad position must not hold up the others
  function snap(id, s) {
    const isGps = !!s.gps;
    const hasLL = isGps && Number.isFinite(s.lat) && Number.isFinite(s.lon);
    if (!st.players.has(id) || (!Number.isFinite(s.E) && !hasLL)) return;
    const a = avatars.get(id) || makeAvatar(id);
    // For live field GPS, reproject exact lat/lon into the viewer's CRS (works across UTM zones) and drape onto local LiDAR ground
    let E = s.E, N = s.N, z = s.z;
    if (hasLL) {
      const [e2, n2] = proj4('EPSG:4326', 'EPSG:' + WORK_EPSG).forward([s.lon, s.lat]);
      if (Number.isFinite(e2) && Number.isFinite(n2)) { E = e2; N = n2; }
    }
    if (isGps && T && Number.isFinite(E) && Number.isFinite(N)) {
      const gz = heightAt(E, N);
      if (isFinite(gz)) z = gz;
    }
    if (!Number.isFinite(E) || !Number.isFinite(N) || !Number.isFinite(z)) return;
    const t = performance.now(), prev = a.snaps.at(-1);
    const nextMode = isGps ? 'walk' : (s.m || 'walk');
    if (prev?.m !== nextMode) st.listDirty = true;
    // After a pause, blend from the held pose for one tick instead of jumping
    // across the entire idle interval. Snap directly on teleports.
    if (prev && (t - prev.t > 350 || Math.abs(E-prev.E) > 80 || Math.abs(N-prev.N) > 80)) {
      a.snaps.length = 0;
      if (prev.m === nextMode && Math.hypot(E-prev.E,N-prev.N,z-prev.z) < 40)
        a.snaps.push({ ...prev, t:t-150 });
      else { a.lp = null; a.spd = 0; }
    }
    a.snaps.push({ t, E, N, z, y: s.y || 0, p: s.p || 0, r: s.r || 0, m: nextMode, gps: isGps ? 1 : 0, acc: isGps ? (s.acc || 0) : 0, lat: hasLL ? s.lat : undefined, lon: hasLL ? s.lon : undefined });
    if (a.snaps.length > 8) a.snaps.shift();
    if (s.v && typeof s.v === 'object') {
      a.prof = s.v;
      takePin(a);
      const hn = Number.isFinite(s.v.hn) ? s.v.hn : 0;     // vehicle horn trigger
      if (a.hornSeen === null) a.hornSeen = hn;            // ignore stale horn counts on join
      else if (hn > a.hornSeen) {
        a.hornSeen = hn;
        if (a.g.visible && T) {
          const d = camera.position.distanceTo(a.g.position);
          if (d < 220) {
            HONK.play(a.g.position, s.v.k === 'argo' ? 'argo' : 'truck', Math.pow(Math.max(0.06, 1 - d / 220), 1.5));
            const el = document.createElement('div'); el.className = 'emoFloat'; el.textContent = '📢';
            const o = new CSS2DObject(el); o.position.y = a.lbl.position.y + 0.85; a.g.add(o);
            setTimeout(() => { a.g.remove(o); el.remove(); }, 1800);
          }
        }
      }
    }
  }
  // Before the area is here its coordinate system is not known, so the pin would get a wrong latitude and longitude: it waits for onTerrain
  function takePin(a) {
    if (!T) return;
    const { pin, pi } = a.prof;                            // pin [seq, E, N, z]: the pin they dropped last
    if (Array.isArray(pin) && pin.length === 4 && pin.every(Number.isFinite) && !a.pinSeen.has(pin[0])) {
      a.pinSeen.add(pin[0]);
      if (a.pinSeen.size > 256) a.pinSeen.delete(a.pinSeen.values().next().value);
      const p = st.players.get(a.id);
      PINS.addRemote(a.id + ':' + pin[0], p ? p.name : 'Guest', a.color, pin[1], pin[2], pin[3]);
      if (a.ch && a.g.visible) a.ch.dropPin(() => {});
    }                                                      // pi [seq, colour, 0, note]: what they set on their latest pin
    if (Array.isArray(pi) && pi.length === 4 && Number.isFinite(pi[0])) PINS.updRemote(a.id + ':' + pi[0], pi[1] | 0, pi[2] | 0, pi[3]);
  }
  function gestureOf(id, g) { const a = avatars.get(id); if (a && a.ch && g) a.ch.gesture(g); }
  let lastMap = 0, lastList = 0, lastAv = 0;
  function frameAvatars(now) {
    const rt = now - 160, dt = Math.min(0.1, Math.max(0, (now - (lastAv || now)) / 1000)); lastAv = now;
    for (const [id, a] of avatars) {
      const S = a.snaps; if (!S.length) { a.g.visible = false; continue; }
      let s0 = S[0], s1 = S[0];
      for (let i = S.length - 1; i >= 0; i--) if (S[i].t <= rt) { s0 = S[i]; s1 = S[Math.min(i + 1, S.length - 1)]; break; }
      const k = s1 === s0 ? 1 : Math.min(1, Math.max(0, (rt - s0.t) / (s1.t - s0.t)));
      const E = s0.E + (s1.E - s0.E) * k, N = s0.N + (s1.N - s0.N) * k, z = s0.z + (s1.z - s0.z) * k, y = s0.y + wrapPI(s1.y - s0.y) * k;
      const pt = s0.p + (s1.p - s0.p) * k, rl = s0.r + (s1.r - s0.r) * k;
      const p = st.players.get(id);
      if (p && p.color && p.color !== a.color) { a.color = p.color; a.mk.setStyle({ fillColor: p.color }); a.ring.material.color.set(p.color); a.el.style.borderColor = p.color + '99'; a.lblKey = ''; }
      // For live GPS users, ALWAYS keep their 2D map dot visible anywhere (even with no 3D LiDAR or outside T bounds)
      if (s1.gps && now - lastMap > 300) {
        const latlng = Number.isFinite(s1.lat) && Number.isFinite(s1.lon) ? [s1.lat, s1.lon] : ll(E, N);
        a.mapE = a.mapN = null; a.mk.setLatLng(latlng);
        const ageS = Math.round((now - s1.t) / 1000);
        const tip = `${p ? p.name : 'Crew'} · GPS${s1.acc > 0 ? ' ±' + s1.acc + 'm' : ''}${ageS >= 10 ? ' · ' + ageS + 's ago' : ''}`;
        if (!a.mk.getTooltip()) a.mk.bindTooltip(tip, { direction: 'top', offset: [0, -8] });
        else a.mk.setTooltipContent(tip);
        if (!map.hasLayer(a.mk)) a.mk.addTo(map);
      }
      const ok = !!T && s1.m !== 'watch' && E > T.x0 && E < T.x1 && N > T.y0 && N < T.y1;
      a.g.visible = ok;
      if (!ok) { if (!s1.gps && map.hasLayer(a.mk)) map.removeLayer(a.mk); if (a.veh || a.trl) dropVeh(a); continue; }
      a.g.position.set(E - T.cx, (z - T.z0) * vex, -(N - T.cy));
      a.body.rotation.y = -y;
      if (a.lp && dt > 0) { const sp = Math.hypot(E - a.lp[0], N - a.lp[1]) / dt; a.spd += (Math.min(8, sp) - a.spd) * Math.min(1, dt * 5); }
      if (!a.lp) a.lp = [E, N];
      else { a.lp[0] = E; a.lp[1] = N; }
      const m = s1.m, inVeh = m === 'drive' || m === 'heli';
      const d = camera.position.distanceTo(a.g.position), far = d > (PHONE ? 45 : 90);
      if (!CREW.makeCharacter || (inVeh && (!CREW.makeTruck || !CREW.makeHeli))) { CREW.loadAll(); continue; }
      const ch = crewOf(a);
      if (ch.outfit !== CREWENV.outfit) ch.setOutfit(CREWENV.outfit);
      // mud builds up riding the Argo and walking in the rain, and dries off slowly
      const muck = inVeh ? (a.veh && a.veh.k === 'argo' ? 0.06 * Math.min(1, a.spd / 3) : 0) : (m === 'walk' && CREWENV.rain ? 0.02 * Math.min(1, a.spd) : 0);
      a.mud = Math.max(0, Math.min(1, a.mud + (muck - 0.004) * dt)); ch.setMud(a.mud);
      if (inVeh) {
        a.poseDt = 0; a.poseMode = m;
        if (a.exit) dropVeh(a);
        const v = vehicleFor(a, m);
        if (a.prof.pk && v.v.paint !== String(a.prof.pk).toLowerCase()) v.v.setPaint(a.prof.pk);
        v.g.visible = true; v.g.position.y = v.lift; v.g.rotation.set(pt, -y, rl, 'YXZ');
        if (v.k === 'heli') v.v.parts.rotor.rotation.y = -now * 0.04;          // always spinning: parked helis send no rotor speed
        else v.v.update(dt, { speed: a.spd, wheels: true });
        towFor(a, v, dt);
        if (ch.root.parent !== v.g) { v.g.add(ch.root); a.board = { u: a.wasVeh === false ? 0 : 1 }; }   // climb in only if we saw them on foot
        a.board.u = Math.min(1, a.board.u + dt / 0.55);
        const P = CREW.boardPose(v.v, 0, a.board.u); ch.root.position.set(P.x, P.y, P.z); ch.root.rotation.set(0, P.yaw, 0);
        ch.update(dt, { action: 'sit', sit: P.sit, speed: a.board.u < 0.5 ? P.speed : 0, ride: v.k, role: 'drive', far });
        a.g.scale.setScalar(Math.max(1, d / 400));
        a.lbl.position.y = v.lblY + 1;
      } else {
        if (a.veh && !a.exit && a.wasVeh) { scene.attach(a.veh.g); a.exit = { u: 1 }; }   // stepping out: the vehicle stays put while they climb down
        else if (a.veh && !a.exit) dropVeh(a);
        if (a.exit) {
          a.exit.u -= dt / 0.5; const P = CREW.boardPose(a.veh.v, 0, Math.max(0, a.exit.u));
          ch.root.position.set(P.x, P.y, P.z); ch.root.rotation.set(0, P.yaw, 0);
          ch.update(dt, { action: 'sit', sit: P.sit, speed: P.speed, ride: a.veh.k, role: 'drive', far });
          if (a.exit.u <= 0) dropVeh(a);
        } else {
          // Keep root motion smooth while sampling distant skeletons less often.
          a.poseDt = (a.poseDt || 0) + dt;
          if (!far || a.poseDt >= 0.05 || a.poseMode !== m) {
            ch.update(a.poseDt, { speed: m === 'walk' || m === 'fly' ? a.spd : 0, action: m === 'fly' ? 'fly' : a.prof.ph ? 'photo' : 'idle', far });
            a.poseDt = 0; a.poseMode = m;
          }
        }
        // stay readable from far away (orbit): grow with distance, ≥ 1:1 up close
        a.g.scale.setScalar(Math.max(1, d / 90));
        a.lbl.position.y = 2.05;
      }
      a.wasVeh = inVeh;
      a.ring.visible = m !== 'heli';
      if (s1.gps && s1.acc > 0) a.ring.scale.setScalar(Math.max(1, Math.min(18, s1.acc) / 0.6));
      else a.ring.scale.setScalar(1);
      const distTxt = d >= 25 ? (d >= 1000 ? (d / 1000).toFixed(1) + 'km' : (d >= 50 ? Math.round(d / 5) * 5 : Math.round(d)) + 'm') : '';
      let gpsTxt = '';
      if (s1.gps) {
        const ageS = Math.round((now - s1.t) / 1000);
        gpsTxt = ageS >= 10 ? `GPS · ${ageS}s ago` : (s1.acc > 0 ? `GPS ±${s1.acc}m` : 'GPS');
      }
      const nm = `${s1.gps ? '📡 ' : (ICON[m] && m !== 'walk' ? ICON[m] + ' ' : '')}${p ? p.name : '…'}`;
      const lk = nm + '|' + distTxt + '|' + gpsTxt + '|' + a.color;
      if (a.lblKey !== lk) {
        a.lblKey = lk;
        a.el.innerHTML = `<i style="background:${esc(a.color)}"></i><span>${esc(nm)}</span>${gpsTxt ? `<span class="dist">· ${gpsTxt}</span>` : ''}${distTxt ? `<span class="dist">· ${distTxt}</span>` : ''}`;
      }
      a.body.visible = (m === 'walk' || m === 'fly' || m === 'orbit') && !a.exit;
      if (!s1.gps && now - lastMap > 300 && (!map.hasLayer(a.mk) || a.mapE !== E || a.mapN !== N)) {
        a.mapE = E; a.mapN = N; if (a.mk.getTooltip()) a.mk.unbindTooltip();
        a.mk.setLatLng(ll(E, N)); if (!map.hasLayer(a.mk)) a.mk.addTo(map); }
    }
    if (now - lastMap > 300) lastMap = now;
    if (st.ready && st.listDirty && now - lastList > 250) { lastList = now; renderPlayers(); }
  }

  // ---------- off-screen teammate edge indicators (~15 Hz) ----------
  let lastEdge = 0;
  const _ev = new THREE.Vector3(), _ec = new THREE.Vector3();
  function focusAvatar(a) {
    if (!a || !a.g.visible || !T) return;
    if (mode === 'walk' || mode === 'fly') camera.lookAt(a.g.position.x, a.g.position.y + 1.4, a.g.position.z);
    else if (mode === 'orbit') { orbit.target.copy(a.g.position); orbit.update(); }
    else if (mode === 'drive' && truck) DCAM.yawOff = wrapPI(Math.atan2(a.g.position.x - truck.pos.x, -(a.g.position.z - truck.pos.z)) - truck.yaw);
    kick();
  }
  function frameEdges(now) {
    if (!avatars.size || now - lastEdge < 65) return;
    lastEdge = now;
    const box = $('mpEdges');
    if (!box || !T || document.body.classList.contains('bigmap') || st.presenter) {
      for (const a of avatars.values()) if (a.edgeEl) a.edgeEl.style.display = 'none';
      return;
    }
    const W = innerWidth, H = innerHeight, cx = W * 0.5, cy = H * 0.5;
    const mx = PHONE ? 62 : 68, mt = PHONE ? 68 : 66, mb = PHONE ? 74 : 40;
    for (const [id, a] of avatars) {
      if (!a.g.visible) { if (a.edgeEl) a.edgeEl.style.display = 'none'; continue; }
      _ev.set(a.g.position.x, a.g.position.y + 1.5, a.g.position.z);
      _ec.copy(_ev).applyMatrix4(camera.matrixWorldInverse);
      const behind = _ec.z > 0;
      _ev.project(camera);
      if (!behind && Math.abs(_ev.x) <= 0.96 && Math.abs(_ev.y) <= 0.94 && _ev.z <= 1) {
        if (a.edgeEl) a.edgeEl.style.display = 'none';
        continue;
      }
      let vx, vy;
      if (behind) {
        vx = _ec.x; vy = -_ec.y;
        if (Math.hypot(vx, vy) < 1e-4) { vx = 0; vy = 1; }
      } else {
        vx = (0.5 + 0.5 * _ev.x) * W - cx;
        vy = (0.5 - 0.5 * _ev.y) * H - cy;
      }
      const tx = vx > 1e-4 ? (W - mx - cx) / vx : vx < -1e-4 ? (mx - cx) / vx : Infinity;
      const ty = vy > 1e-4 ? (H - mb - cy) / vy : vy < -1e-4 ? (mt - cy) / vy : Infinity;
      const t = Math.min(tx, ty);
      const px = Math.max(mx, Math.min(W - mx, cx + vx * t));
      const py = Math.max(mt, Math.min(H - mb, cy + vy * t));
      const ang = Math.atan2(vy, vx) * 180 / Math.PI;
      const d = camera.position.distanceTo(a.g.position);
      const distTxt = d >= 1000 ? (d / 1000).toFixed(1) + 'km' : (d >= 50 ? Math.round(d / 5) * 5 : Math.round(d)) + 'm';
      const p = st.players.get(id), shortName = (p ? p.name : '?').slice(0, 10);
      if (!a.edgeEl) {
        const el = document.createElement('button');
        el.type = 'button'; el.className = 'mpEdge';
        el.innerHTML = '<span class="arr">➤</span><i class="dot"></i><span class="nm"></span><span class="dist"></span>';
        el.onclick = e => { e.stopPropagation(); e.currentTarget.blur(); focusAvatar(a); };
        box.appendChild(el); a.edgeEl = el;
      }
      const el = a.edgeEl;
      el.style.display = 'inline-flex';
      el.style.left = px.toFixed(0) + 'px';
      el.style.top = py.toFixed(0) + 'px';
      el.style.borderColor = a.color + '88';
      el.children[0].style.transform = `rotate(${ang.toFixed(0)}deg)`;
      el.children[1].style.background = a.color;
      if (el.children[2].textContent !== shortName) el.children[2].textContent = shortName;
      if (el.children[3].textContent !== distTxt) el.children[3].textContent = distTxt;
    }
  }

  // ---------- shared sky & rain (host decides) ----------
  function envNow() { return { tod: TOD.env(), rain: WEATHER.env(), snow: SNOW.env() }; }
  function frameEnv(now) {
    if (!writable() || st.role !== 'host' || now - st.envT < 1000) return;
    st.envT = now;
    const e = envNow(), j = JSON.stringify(e);
    if (j !== st.envSent) { send({ t: 'env', env: e }); st.envSent = j; }
  }
  function gotEnv(e) { st.env = e; document.body.classList.add('mp-envlock'); if (T) applyEnv(); }
  function applyEnv() {
    const e = st.env; if (!e || !T) return;
    try { if (e.rain) WEATHER.setEnv(e.rain); if (e.snow) SNOW.setEnv(e.snow); if (e.tod) TOD.setEnv(e.tod); } catch (err) { console.warn('env', err); }
  }

  // ---------- follow me ----------
  const FOLLOW_DIST = { walk: 14, fly: 22, orbit: 30, drive: 26, heli: 55 };
  function startFollow(announce) {
    if (st.role !== 'guest') return;
    if (!T || !st.placed) { st.followAt = true; return; }             // start once I have the area
    const a = avatars.get(st.hostId), s = a?.snaps.at(-1);
    if (!a || !s) { st.followAt = true; return; }
    st.followAt = null; st.following = true; st.followLast = null;
    if (mode !== 'orbit') setMode('orbit');
    const host = st.players.get(st.hostId);
    $('followTxt').innerHTML = SVGI.eye + ` Following ${esc(host ? host.name : 'the host')}`;
    $('followBar').classList.remove('hidden');
    if (announce) toast(`Following ${host ? host.name : 'host'}`, 1800);
  }
  function stopFollow(msg) {
    st.followAt = null;
    if (!st.following) return;
    st.following = false; $('followBar').classList.add('hidden');
    if (msg) toast(msg, 2000);
  }
  const fv = new THREE.Vector3();
  function frameFollow() {
    if (st.followAt === 'back' && mode !== 'orbit') { st.followAt = null; st.followNo = true; }
    if (st.followAt && st.placed && avatars.get(st.hostId)?.snaps.length) startFollow(false);
    if (!st.following) return;
    if (mode !== 'orbit') { st.followNo = true; return stopFollow(); }  // I picked another mode myself: stays off until the host starts it again
    const a = avatars.get(st.hostId); if (!a || !a.g.visible) return;
    const s = a.snaps.at(-1);
    fv.copy(a.g.position); fv.y += (s.m === 'heli' ? HELI.skidH : s.m === 'drive' ? 1.2 : 1.0);
    if (!st.followLast) {                                               // first frame: sit behind and above the host
      const dist = FOLLOW_DIST[s.m] || 20, y = s.y || 0;
      camera.position.set(fv.x - Math.sin(y) * dist, fv.y + dist * 0.55, fv.z + Math.cos(y) * dist);
      st.followLast = fv.clone();
    } else camera.position.add(tf.subVectors(fv, st.followLast));      // carry my viewpoint along with the host
    st.followLast.copy(fv);
    orbit.target.copy(fv); orbit.update();
  }
  $('followStop').onclick = e => { e.currentTarget.blur(); st.followNo = true; stopFollow(); };
  function followBtn(on) { st.followOn = on; $('mpFollow').classList.toggle('on', on); $('mpFollow').innerHTML = SVGI.eye + `<span>${on ? 'Stop follow' : 'Follow me'}</span>`; }
  $('mpFollow').onclick = e => {
    e.currentTarget.blur();
    followBtn(!st.followOn);
    send({ t: 'follow', on: st.followOn });
    toast(st.followOn ? 'Everyone is following you' : 'Follow me off', 1800);
  };

  // ---------- lock, messages, reactions, presenter ----------
  function setLocked(v, refresh = true) {
    st.locked = !!v;
    $('mpLock').classList.toggle('on', st.locked); $('mpLock').innerHTML = (st.locked ? SVGI.unlock : SVGI.lock) + `<span>${st.locked ? 'Unlock room' : 'Lock room'}</span>`;
    if (refresh) renderPlayers();
  }
  function feedLine(html) {
    const f = $('feed'), el = document.createElement('div'); el.className = 'ln'; el.innerHTML = html;
    f.appendChild(el);
    while (f.children.length > (st.presenter ? 8 : 5)) f.firstChild.remove();
    setTimeout(() => el.classList.add('fade'), st.presenter ? 16000 : 9000);
    setTimeout(() => el.remove(), st.presenter ? 17000 : 10000);
  }
  function say(m, html, isEmo) {
    const who = `<b style="color:${esc(m.color || '#fff')}">${esc(m.name || '?')}</b>`;
    feedLine(isEmo ? `${who} ${html}` : `${who}: ${html}`);
    const a = m.from === myId ? null : avatars.get(m.from);
    if (isEmo) {                                                       // float it over their walker / vehicle
      if (a && a.g.visible) {
        const el = document.createElement('div'); el.className = 'emoFloat'; el.textContent = m.e;
        const o = new CSS2DObject(el); o.position.y = a.lbl.position.y + 0.9; a.g.add(o);
        setTimeout(() => { a.g.remove(o); el.remove(); }, 3000);
      }
    } else if (m.from !== myId) {
      navigator.vibrate?.(10);
      if ($('sayPop').classList.contains('hidden')) $('sayBtn')?.classList.add('unread');
      if (a && a.g.visible && m.text) {                                // floating 3D speech bubble above speaker
        if (a.chatObj) { a.g.remove(a.chatObj); a.chatEl?.remove(); clearTimeout(a.chatT); }
        const el = document.createElement('div'); el.className = 'chatBubble'; el.style.borderColor = a.color + 'aa'; el.textContent = m.text;
        const o = new CSS2DObject(el); o.position.y = a.lbl.position.y + 0.72; a.g.add(o);
        a.chatObj = o; a.chatEl = el;
        a.chatT = setTimeout(() => { if (a.chatObj === o) { a.g.remove(o); el.remove(); a.chatObj = null; a.chatEl = null; } }, 4800);
      }
    }
    kick();
  }
  function openSay(v = $('sayPop').classList.contains('hidden')) {
    $('sayPop').classList.toggle('hidden', !v);
    $('sayBtn').classList.toggle('on', v);
    if (v) $('sayBtn')?.classList.remove('unread');
    if (v && !TOUCH) setTimeout(() => $('sayIn').focus(), 30);
    if (!v) $('sayIn').blur();
  }
  function sendSay() {
    const t = $('sayIn').value.trim(); if (!t) return openSay(false);
    send({ t: 'chat', text: t }); $('sayIn').value = ''; openSay(false);
  }
  function presenter(v) {
    st.presenter = !!v && st.role === 'host';
    document.body.classList.toggle('presenter', st.presenter);
    $('mpPresent').classList.toggle('on', st.presenter);
    if (st.presenter) { $('mpQR').classList.remove('hidden'); drawQR(); }
    dispatchEvent(new Event('resize'));
  }
  $('sayBtn').onclick = e => { e.currentTarget.blur(); openSay(); };
  for (const b of $('sayPop').querySelectorAll('[data-e]')) b.onclick = () => { send({ t: 'emo', e: b.dataset.e }); openSay(false); };
  $('saySend').onclick = sendSay;
  $('sayIn').addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') sendSay(); if (e.key === 'Escape') openSay(false); });
  $('mpLock').onclick = e => { e.currentTarget.blur(); send({ t: 'lock', on: !st.locked }); };
  $('mpPresent').onclick = e => { e.currentTarget.blur(); presenter(!st.presenter); };
  $('presX').onclick = () => presenter(false);
  addEventListener('keydown', e => {
    if (!active() || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
    if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); if (document.pointerLockElement) document.exitPointerLock(); openSay(true); }
    if (e.key === 'Escape' && st.presenter) presenter(false);
  });

  // ---------- ping ----------
  function armPing(v) { st.pingArmed = v; $('pingBtn').classList.toggle('on', v); $('mpPing').classList.toggle('on', v); }
  function pingHere() {                                       // walk / fly / vehicles: what you are looking at; orbit: arm a click
    if (!active() || !T) return;
    if (mode === 'orbit') { armPing(!st.pingArmed); if (st.pingArmed) toast(TOUCH ? 'Tap the terrain to ping' : 'Click the terrain to ping', 1800); return; }
    const hit = pick(null);
    if (!hit) return toast('Aim at the terrain to ping', 1500);
    pingAt(hit.x + T.cx, T.cy - hit.z);
  }
  function pingAt(E, N) {
    const z = heightAt(E, N); if (!isFinite(z)) return;
    send({ t: 'ping', E: Math.round(E * 100) / 100, N: Math.round(N * 100) / 100, z: Math.round(z * 100) / 100 });
    armPing(false); navigator.vibrate?.(15);
  }
  const PING_LIFE = 9;                                   // seconds; a new ping from the same person replaces their last one
  function showPing(m) {
    if (!T || !ll(m.E, m.N).every(Number.isFinite)) return;
    const color = new THREE.Color(m.color || '#ff5a5a');
    const g = new THREE.Group();
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 60, 10, 1, true).translate(0, 30, 0),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.15;
    const ring2 = new THREE.Mesh(new THREE.RingGeometry(0.88, 1, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.65, depthWrite: false, side: THREE.DoubleSide }));
    ring2.rotation.x = -Math.PI / 2; ring2.position.y = 0.16;
    for (let i = pings.length - 1; i >= 0; i--) if (pings[i].from === (m.from || m.name)) pings[i].t0 = performance.now() - PING_LIFE * 1000 - 1;   // retire their previous ping
    const el = document.createElement('div'); el.className = 'pingLbl'; el.style.background = (m.color || '#ff5a5a') + 'dd'; el.innerHTML = SVGI.pin + `<span>${esc(m.name)}</span>`;
    const lbl = new CSS2DObject(el); lbl.position.y = 8;
    g.add(beam, ring, ring2, lbl);
    g.position.set(m.E - T.cx, (m.z - T.z0) * vex, -(m.N - T.cy));
    pingGroup.add(g);
    const mk = L.circleMarker(ll(m.E, m.N), { radius: 9, color: '#fff', weight: 2, fillColor: m.color || '#ff5a5a', fillOpacity: 1 })
      .bindTooltip(esc(m.name), { className: 'sw', permanent: true, direction: 'top', offset: [0, -8] }).addTo(map);
    pings.push({ g, el, mk, t0: performance.now(), ring, ring2, beam, from: m.from || m.name });
    st.lastPing = m;
    if (m.from !== myId) toast(`${m.name} pinged`, 1600);
    kick();
  }
  function framePings(now) {
    for (let i = pings.length - 1; i >= 0; i--) {
      const p = pings[i], age = (now - p.t0) / 1000;
      if (age > PING_LIFE) {
        pingGroup.remove(p.g); p.el.remove(); map.removeLayer(p.mk);
        p.g.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
        pings.splice(i, 1); kick(); continue;
      }
      const d = camera.position.distanceTo(p.g.position);
      const reduced = document.documentElement.dataset.motion === 'reduced';
      const pop = (!reduced && age < 0.55) ? (1 - Math.exp(-9 * age) * Math.cos(14 * age)) : 1;
      p.g.scale.set(Math.max(1, d / 60) * pop, Math.max(1, d / 300) * pop, Math.max(1, d / 60) * pop);
      const phase1 = ((age * 1.5) % 3) / 3;
      p.ring.scale.setScalar(1 + phase1 * 3.2);
      p.ring.material.opacity = 0.9 * (1 - phase1) * (1 - phase1);
      if (p.ring2) {
        p.ring2.visible = !reduced;
        const phase2 = (((age + 1.0) * 1.5) % 3) / 3;
        p.ring2.scale.setScalar(1 + phase2 * 3.2);
        p.ring2.material.opacity = 0.65 * (1 - phase2) * (1 - phase2);
      }
      const fade = age > PING_LIFE - 3 ? Math.max(0, (PING_LIFE - age) / 3) : 1;
      p.beam.material.opacity = 0.5 * fade; p.el.style.opacity = fade;
    }
    pingGroup.scale.y = 1;
  }
  function lookAtPing() {
    const m = st.lastPing; if (!m || !T) return;
    const x = m.E - T.cx, y = (m.z - T.z0) * vex, z = -(m.N - T.cy);
    if (mode === 'orbit') { orbit.target.set(x, y, z); orbit.update(); }
    else if (mode === 'walk' || mode === 'fly') camera.lookAt(x, y + 1, z);
    kick();
  }

  // ---------- QR / presenter card ----------
  let qrFor = '', qrLibP = null;
  function loadQRLib() {
    if (typeof window.qrcode === 'function') return Promise.resolve(true);
    return qrLibP ||= new Promise(ok => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
      s.onload = () => ok(typeof window.qrcode === 'function');
      s.onerror = () => { qrLibP = null; ok(false); };
      document.head.appendChild(s);
    });
  }
  function drawQR() {
    if (st.role !== 'host' || $('mpQR').classList.contains('hidden')) return;
    const url = joinUrl(st.code), cnt = $('mpQR').querySelector('.qrN');
    if (qrFor === url && cnt) { const t = `${st.players.size} in room`; if (cnt.textContent !== t) cnt.textContent = t; return; }   // same link: keep the card (and a tap on Copy link) as is
    qrFor = url;
    let svg = '';
    if (typeof window.qrcode === 'function') {
      try { const q = window.qrcode(0, 'M'); q.addData(url); q.make(); svg = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch (e) { svg = ''; }
    } else {
      loadQRLib().then(ok => { if (ok && st.role === 'host' && !$('mpQR').classList.contains('hidden')) { qrFor = ''; drawQR(); } });
    }
    $('mpQR').innerHTML = `<button class="x" id="mpQRx" title="Hide">✕</button><div class="k">Scan to join</div>${svg}
      <div class="code">${esc(st.code)}</div><button type="button" id="mpCopyLink" class="mpCopyBtn">Copy link</button><div class="k qrN" style="margin-top:6px">${st.players.size} in room</div>`;
    $('mpQRx').onclick = () => $('mpQR').classList.add('hidden');
    $('mpCopyLink').onclick = async e => {
      e.currentTarget.blur();
      if (PHONE && navigator.share) { try { await navigator.share({ title: 'SlopeWalk', url }); return; } catch (err) { if (err.name === 'AbortError') return; } }
      try { await navigator.clipboard.writeText(url); toast('Link copied', 1400); }
      catch (err) { toast('Room code: ' + st.code, 2000); }
    };
  }

  // ---------- Phase C: Free one-click relay diagnostics (HTTPS + WebSocket probe) ----------
  let diagBusy = false, diagReport = '';
  async function runRelayDiag() {
    if (diagBusy) return;
    diagBusy = true;
    const btn = $('mpTest'), box = $('mpDiag'), httpEl = $('mpDiagHttp'), wsEl = $('mpDiagWs'), hintEl = $('mpDiagHint'), hostEl = $('mpDiagHost');
    if (btn) { btn.disabled = true; btn.textContent = 'Testing…'; }
    if (box) box.classList.remove('hidden');
    const httpBase = RELAY.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
    let relayHost = RELAY;
    try { relayHost = new URL(httpBase).host; } catch (e) {}
    if (hostEl) hostEl.textContent = relayHost;
    if (httpEl) { httpEl.className = 'mpDWait'; httpEl.textContent = 'Checking…'; }
    if (wsEl) { wsEl.className = 'mpDWait'; wsEl.textContent = 'Waiting…'; }
    if (hintEl) hintEl.textContent = '';

    // 1. HTTPS /health probe
    const httpRes = { ok: false, status: 0, ms: 0, err: '' };
    const t0 = performance.now();
    try {
      const ac = new AbortController();
      const tm = setTimeout(() => ac.abort(), 6000);
      const r = await fetch(`${httpBase}/health`, { method: 'GET', mode: 'cors', cache: 'no-store', signal: ac.signal });
      clearTimeout(tm);
      httpRes.ms = Math.round(performance.now() - t0);
      httpRes.status = r.status;
      const body = await r.json().catch(() => null);
      httpRes.ok = !!(r.ok && body && body.ok);
      if (!httpRes.ok) httpRes.err = `HTTP ${r.status}`;
    } catch (err) {
      httpRes.ms = Math.round(performance.now() - t0);
      httpRes.err = err.name === 'AbortError' ? 'Timed out (6 s)' : String(err.message || err);
    }
    if (httpEl) {
      httpEl.className = httpRes.ok ? 'mpDOk' : 'mpDFail';
      httpEl.textContent = httpRes.ok ? `OK · ${httpRes.ms} ms` : `Blocked (${httpRes.err})`;
    }

    // 2. WebSocket upgrade probe (unique DIAGxxxx room, closed immediately before hello)
    if (wsEl) { wsEl.className = 'mpDWait'; wsEl.textContent = 'Checking…'; }
    const wsRes = { ok: false, code: 0, ms: 0, err: '' };
    const t1 = performance.now();
    await new Promise(resolve => {
      let done = false, sock = null;
      const finish = () => { if (done) return; done = true; clearTimeout(tm); wsRes.ms = Math.round(performance.now() - t1); resolve(); };
      const tm = setTimeout(() => { wsRes.err = 'Timed out (6 s)'; try { sock && sock.close(); } catch (e) {} finish(); }, 6000);
      try {
        sock = new WebSocket(`${RELAY}/room/DIAG${rid(4)}`);
        sock.onopen = () => { wsRes.ok = true; try { sock.close(1000, 'diag'); } catch (e) {} finish(); };
        sock.onerror = () => { if (!wsRes.ok && !wsRes.err) wsRes.err = 'Upgrade failed'; };
        sock.onclose = e => { wsRes.code = e.code || 0; if (!wsRes.ok && !wsRes.err) wsRes.err = `Closed (${e.code || 'err'})`; finish(); };
      } catch (err) {
        wsRes.err = String(err.message || err); finish();
      }
    });
    if (wsEl) {
      wsEl.className = wsRes.ok ? 'mpDOk' : 'mpDFail';
      wsEl.textContent = wsRes.ok ? `OK · ${wsRes.ms} ms` : `Failed (${wsRes.err})`;
    }

    // 3. Concise plain-English diagnosis
    const origin = location.origin || '(local file)';
    const knownOrigin = /^https:\/\/(chromamaps|jojocode1)\.github\.io$/i.test(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
    let diagnosis = '';
    if (!navigator.onLine) {
      diagnosis = 'Offline. Reconnect and run Test relay again.';
    } else if (httpRes.ok && wsRes.ok) {
      diagnosis = 'Relay reachable. Multiplayer is ready on this network.';
    } else if (httpRes.ok && !wsRes.ok) {
      diagnosis = knownOrigin
        ? 'HTTPS works, but WebSockets are blocked by a firewall or proxy. Try a mobile hotspot or ask IT to allow wss:// to *.workers.dev.'
        : `HTTPS works, but WebSocket was rejected for ${origin} or blocked by a proxy.`;
    } else {
      diagnosis = `Cannot reach ${relayHost}. Network firewall or DNS is blocking *.workers.dev. Try a mobile hotspot or a custom relay domain.`;
    }
    if (hintEl) hintEl.textContent = diagnosis;
    if (hostEl) hostEl.title = relayHost;

    diagReport = [
      `SlopeWalk Relay Diagnostics (${new Date().toISOString()})`,
      `Page origin : ${origin}`,
      `Relay URL   : ${RELAY}`,
      `Online      : ${navigator.onLine}`,
      `HTTPS /health: ${httpRes.ok ? `OK (${httpRes.ms} ms)` : `FAIL (${httpRes.err || httpRes.status})`}`,
      `WebSocket   : ${wsRes.ok ? `OK (${wsRes.ms} ms)` : `FAIL (${wsRes.err}${wsRes.code ? ', code ' + wsRes.code : ''})`}`,
      `Diagnosis   : ${diagnosis}`,
    ].join('\n');

    if (btn) { btn.disabled = false; btn.textContent = 'Test relay'; }
    diagBusy = false;
  }
  if ($('mpTest')) $('mpTest').onclick = e => { e.currentTarget.blur(); runRelayDiag(); };
  if ($('mpDiagCopy')) $('mpDiagCopy').onclick = async e => {
    e.currentTarget.blur();
    if (!diagReport) return;
    try { await navigator.clipboard.writeText(diagReport); toast('Diagnostics copied', 1400); }
    catch (err) { toast('Copy failed — select text manually', 1800); }
  };

  // ---------- UI wiring ----------
  $('mpHost').onclick = () => {
    if (!T) return toast('Load an area first', 1500);
    connect(rid(4), 'host');
    $('mpQR').classList.remove('hidden'); drawQR();
    if (PHONE) PHONEUI.drawer(false);
  };
  $('mpJoin').onclick = () => {
    const c = $('mpCode').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (c.length < 4) return toast('Enter the 4-letter room code', 1500);
    askName(c);
  };
  $('mpCode').addEventListener('keydown', e => { if (e.key === 'Enter') $('mpJoin').click(); });
  $('mpLeave').onclick = () => leave();
  $('mpShowQR').onclick = () => { $('mpQR').classList.toggle('hidden'); drawQR(); };
  $('mpSummon').onclick = () => {
    const s = selfAbs(); if (!s) return;
    let { E, N, z } = s;
    if (s.m === 'orbit') { z = heightAt(E, N); }
    send({ t: 'summon', E, N, z, y: s.y }); toast('Bringing everyone here…', 1500);
  };
  $('mpPing').onclick = e => { e.currentTarget.blur(); pingHere(); };
  $('mpGps').onclick = e => { e.currentTarget.blur(); gpsOn ? stopGps(false) : startGps(); };
  $('pingBtn').onclick = e => { e.currentTarget.blur(); pingHere(); };
  addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || !active()) return;
    if (e.code === 'KeyG' && !e.repeat) { if (e.shiftKey) lookAtPing(); else pingHere(); }
  });
  // orbit + armed: click terrain = ping (a click, not a drag); touch: long-press terrain = ping
  let down = null, lp = 0;
  renderer.domElement.addEventListener('pointerdown', e => {
    down = [e.clientX, e.clientY, performance.now()];
    if (e.pointerType === 'touch' && active() && mode === 'orbit') {
      clearTimeout(lp); const x = e.clientX, y = e.clientY;
      lp = setTimeout(() => { if (down && Math.hypot(down[0] - x, down[1] - y) < 12) { const r = renderer.domElement.getBoundingClientRect(), h = pick(x - r.left, y - r.top); if (h) pingAt(h.x + T.cx, T.cy - h.z); down = null; } }, 550);
    }
  });
  renderer.domElement.addEventListener('pointermove', e => { if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 12) clearTimeout(lp); });
  renderer.domElement.addEventListener('pointerup', e => {
    clearTimeout(lp);
    if (!st.pingArmed || mode !== 'orbit' || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
    const r = renderer.domElement.getBoundingClientRect(), h = pick(e.clientX - r.left, e.clientY - r.top);
    if (h) pingAt(h.x + T.cx, T.cy - h.z);
  });

  // Clean minimal waiting card for phone/web guests (replaces desktop LiDAR instructions; never reveals main page)
  function showGuestWait(msg) {
    const empty = $('empty'), c = empty?.querySelector('.card');
    if (c && (guestOnly || !T)) {
      if (!st.emptyNodes) st.emptyNodes = Array.from(c.childNodes);
      const wait = $('mpWait');
      if (wait) wait.textContent = msg;
      else c.innerHTML = `<h1 class="mpGuestHdr">SlopeWalk</h1><p id="mpWait" style="color:var(--acc);margin-top:8px">${esc(msg)}</p>`;
      if (guestOnly && !st.want) empty.classList.remove('hidden');
    }
  }
  // name prompt (join by code / QR link; when allowCodeEdit is true, guest can rejoin or enter another room code)
  function askName(code, allowCodeEdit = false) {
    $('mpDlg')?.remove();
    const dlg = document.createElement('div'); dlg.id = 'mpDlg';
    dlg.innerHTML = `<div class="card"><h2>${allowCodeEdit ? 'Join a room' : `Join room <span class="code">${esc(code)}</span>`}</h2>
      ${allowCodeEdit ? `<input type="text" id="mpDlgCode" maxlength="8" placeholder="Room code" autocomplete="off" style="text-transform:uppercase;letter-spacing:.12em;text-align:center" value="${esc(code || '')}">` : ''}
      <input type="text" id="mpDlgName" maxlength="24" placeholder="Your name" autocomplete="nickname" value="${esc(nameIn.value)}">
      <div class="mpSex" role="group" aria-label="Character"><button type="button" data-b="m" class="${ME.b === 'm' ? 'on' : ''}">Male</button><button type="button" data-b="f" class="${ME.b === 'f' ? 'on' : ''}">Female</button></div>
      <button class="primary" id="mpDlgGo">${allowCodeEdit && code ? 'Rejoin' : 'Join'}</button></div>`;
    document.body.appendChild(dlg);
    dlg.querySelectorAll('.mpSex button').forEach(b => b.onclick = () => {
      ME.b = b.dataset.b; saveMe();
      dlg.querySelectorAll('.mpSex button').forEach(x => x.classList.toggle('on', x === b));
      document.querySelectorAll('#meBody button').forEach(x => x.classList.toggle('on', x.dataset.v === ME.b));
    });
    const inp = $('mpDlgName'), codeInp = $('mpDlgCode');
    setTimeout(() => (allowCodeEdit && !code && codeInp ? codeInp : inp).focus(), 50);
    const go = () => {
      const targetCode = codeInp ? codeInp.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : code;
      if (targetCode.length < 4) { toast('Enter the 4-letter room code', 1500); codeInp?.focus(); return; }
      const n = inp.value.trim(); if (!n) { inp.focus(); return; }
      nameIn.value = n; nameIn.onchange(); dlg.remove();
      if (PHONE) PHONEUI.drawer(false);
      showGuestWait(`Joining room ${targetCode}…`);
      connect(targetCode, 'guest');
    };
    $('mpDlgGo').onclick = go;
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    codeInp?.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    if (!guestOnly) dlg.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); dlg.remove(); } });   // a guest from a link has nowhere else to go
  }
  const qr = (Q.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  let back = null; try { back = JSON.parse(sessionStorage.getItem('sw.mproom') || 'null'); } catch (e) {}
  let savedGuestOnly = false; try { savedGuestOnly = sessionStorage.getItem('sw.mpGuestOnly') === '1'; } catch (e) {}
  const guestOnly = qr.length >= 4 || !!(back && back.guestOnly) || savedGuestOnly;
  if (guestOnly) {
    try { sessionStorage.setItem('sw.mpGuestOnly', '1'); } catch (e) {}
    document.documentElement.classList.add('mp-guest-lock');
    document.body.classList.remove('bigmap');
    document.body.classList.add('mp-guest', 'mp-guest-only');
    showGuestWait(qr ? `Room ${qr}` : 'Enter a room code to join');
    document.body.classList.add('mp-guest-ready');
    // Trap browser Back button / swipe-back on phones so guests never flash or exit to the main tool
    try { history.pushState({ mpGuest: 1 }, ''); } catch (e) {}
    addEventListener('popstate', () => {
      try { history.pushState({ mpGuest: 1 }, ''); } catch (e) {}
      document.documentElement.classList.add('mp-guest-lock');
      document.body.classList.remove('bigmap');
      document.body.classList.add('mp-guest', 'mp-guest-only', 'mp-guest-ready');
      if (!st.want) {
        showGuestWait('Enter a room code to join');
        if (!$('mpDlg')) askName(qr || '', true);
      }
    });
    addEventListener('pageshow', () => {
      document.documentElement.classList.add('mp-guest-lock');
      document.body.classList.remove('bigmap');
      document.body.classList.add('mp-guest', 'mp-guest-only', 'mp-guest-ready');
    });
  }
  if (back && back.code && nameIn.value.trim() && (!qr || qr === back.code)) {   // page reloaded mid-session: straight back in
    setTimeout(() => {
      if (back.role === 'guest') showGuestWait(`Rejoining room ${back.code}…`);
      connect(back.code, back.role);
    }, 300);
  } else if (qr.length >= 4) setTimeout(() => askName(qr), 300);
  else if (guestOnly) setTimeout(() => askName('', true), 300);
  addEventListener('beforeunload', () => { st.want = false; });

  return {
    get active() { return active(); },
    get animating() { return avatars.size > 0 || pings.length > 0; },
    get role() { return st.role; }, get color() { return st.color; }, force() { st.force = true; },
    _say: (t) => send({ t: 'chat', text: t }), _emo: (e) => send({ t: 'emo', e }), get _locked() { return st.locked; }, get _feed() { return [...$('feed').children].map(x => x.textContent); },
    _drop() { if (!st.ws) return; disconnect(); net(false); status('Connection lost — reconnecting…'); retry(); }, get _code() { return st.code; }, get _players() { return [...st.players.values()].map(p => p.name); }, get _avatars() { return [...avatars.entries()].map(([id, a]) => ({ id, vis: a.g.visible, x: a.g.position.x, z: a.g.position.z, n: a.snaps.length })); }, get _pings() { return pings.length; }, get _follow() { return st.following; }, _env: () => envNow(), get _veh() { return [...avatars.values()].map(a => a.veh ? a.veh.m + ':' + a.veh.g.visible + ':' + (a.veh.g.position.y).toFixed(2) : 'none'); }, get _crew() { return [...avatars.values()].map(a => a.ch ? { kind: a.ch.kind, gear: a.ch.gear, outfit: a.ch.outfit, k: a.veh ? a.veh.k : null, seated: !!(a.veh && a.ch.root.parent === a.veh.g), busy: a.ch.busy, mud: +a.mud.toFixed(2), trl: !!(a.trl && a.trl.tr.root.visible) } : null); },
    onTerrain, pingHere, _pingAt: (E, N) => pingAt(E, N),
    frame(now) { if (st.queue && !loading) { const q = st.queue; st.queue = null; receiveArea(q.buf, q.sig); }   // an area that arrived while something else was loading
      if (!active() && !avatars.size) return;
      // Large terrain transfers can take seconds. Reconnect only if the send queue stops draining.
      if (st.ready && st.ws?.bufferedAmount >= 65536) {
        const bytes = st.ws.bufferedAmount;
        if (!st.stall || bytes < st.stall.bytes) st.stall = { bytes, since:now };
        else if (now - st.stall.since > 30000) { disconnect(); net(false); retry(); }
      } else st.stall = null;
      // A phone that changed networks can hold a dead socket that looks open for many minutes
      // (an area still going out slowly holds my positions back: more time)
      if (st.ready && st.unheard && !st.expect && now - st.unheard > (st.sending ? 150000 : 20000)) { disconnect(); net(false); status('Connection lost — reconnecting…'); retry(); }
      sendState(now); frameEnv(now);
      if (document.body.classList.contains('bigmap')) {
        if (now - lastMap > 300) { frameAvatars(now); framePings(now); }
        frameEdges(now); return;
      }
      frameAvatars(now); frameFollow(); frameEdges(now); framePings(now); },
    hostCanShare() { $('mpHost').disabled = !T; },
  };
})();

export { MP };
