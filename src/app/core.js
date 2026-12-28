import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { map } from 'sw/map';
import { RENDER_BUDGET } from 'sw/loop';
import { BUSYCV } from 'sw/layout';

// STREAM, PROF2D, BOX2D, MEAS2D, ZBOX, HI2D, CHG2D, SITES_UI, HEADTRACK, MIRRORS, SLING and RADIO are declared with var in the files that make them, on purpose: earlier callbacks and startup hooks may look at them before they are set, which let and const forbid.
// ======================================================================
//  CONTROLS: your own keys, mouse and controller settings (Settings → Controls). Saved in this browser.
//  Keys: a remapped key is translated, before anything else sees it, into the key the app expects, so every part of
//  the app follows the new binding; the old key for that action stops doing it (unless it's bound to something else).
// ======================================================================
const CTRL = (() => {
  const DEF = { mouseSens: 1, invY: false, orbitPan: 'left', footMouse: 'drag', zoom: 1, padSens: 1, padInvY: false, dead: 0.15, swapSticks: false, keys: {}, pad: {} };
  let c = DEF; try { c = Object.assign({}, DEF, JSON.parse(localStorage.getItem('sw.ctrl') || '{}')); } catch (e) { }
  c.keys = c.keys || {}; c.pad = c.pad || {};
  let P2L = {}, BLOCK = new Set();
  function rebuild() {
    P2L = {}; BLOCK = new Set();
    for (const [lg, ph] of Object.entries(c.keys)) if (ph && ph !== lg) { P2L[ph] = lg; BLOCK.add(lg); }
    for (const ph in P2L) BLOCK.delete(ph);
  }
  rebuild();
  const keyFor = code => code.startsWith('Key') ? code.slice(3).toLowerCase() : code.startsWith('Digit') ? code.slice(5) : code === 'Space' ? ' ' : /^(Shift|Control|Alt|Meta)(Left|Right)$/.test(code) ? code.replace(/(Left|Right)$/, '') : code;
  for (const t of ['keydown', 'keyup']) addEventListener(t, e => {
    if (e.__sw || !e.code) return;
    if (document.getElementById('ctrlDlg') && !document.getElementById('ctrlDlg').classList.contains('hidden')) return;   // choosing a key: let the dialog see the real one
    if (e.target && e.target.closest && e.target.closest('input,textarea,select,[contenteditable]')) return;
    const lg = P2L[e.code];
    if (lg) {
      e.stopImmediatePropagation(); e.preventDefault();
      const ev = new KeyboardEvent(t, { code: lg, key: keyFor(lg), shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat, bubbles: true, cancelable: true });
      ev.__sw = true; (e.target || document.body).dispatchEvent(ev);
    } else if (BLOCK.has(e.code)) e.stopImmediatePropagation();
  }, true);
  const save = () => { try { localStorage.setItem('sw.ctrl', JSON.stringify(c)); } catch (e) { } rebuild(); C.apply?.(); };
  const C = { get: () => c, set(k, v) { c[k] = v; save(); }, bind(lg, ph) { for (const k in c.keys) if (c.keys[k] === ph && k !== lg) delete c.keys[k]; if (ph === lg) delete c.keys[lg]; else c.keys[lg] = ph; save(); },
    bindPad(lg, ph) { if (ph === lg) delete c.pad[lg]; else c.pad[lg] = ph; save(); }, padBtn: i => c.pad[i] != null ? c.pad[i] : i,
    reset() { c = JSON.parse(JSON.stringify(DEF)); save(); }, keyOf: lg => c.keys[lg] || lg };
  return C;
})();

const $ = id => document.getElementById(id);
// ---------- MP0a: phone / touch detection and performance profile ----------
// PHONE: small touch screen (or ?mobile=1 to test on a laptop) → drawer layout, on-screen controls, lighter rendering.
// TOUCH: any coarse pointer (phones and tablets) → on-screen controls; tablets keep the desktop layout.
const Q = new URLSearchParams(location.search);
const COARSE = matchMedia('(pointer: coarse)').matches;
const PHONE = Q.get('mobile') === '1' || (Q.get('mobile') !== '0' && (COARSE || 'ontouchstart' in window) && Math.min(innerWidth, innerHeight, screen.width, screen.height) <= 600);
const TOUCH = PHONE || COARSE;
const TILE_CONCURRENCY = Math.min(PHONE ? 2 : 6, Math.max(2, (navigator.hardwareConcurrency || 4) - 2));
const PERF = PHONE
  ? { autoVerts: 3.0e5, maxGrid: 1600, imgMax: 2048, pixelRatio: 1.5, antialias: false, spot: false, rain: 0.4, flowSeg: 60000, pondMax: 120000, cacheMB: 128 }
  : { autoVerts: 1.0e6, maxGrid: 2500, imgMax: 4096, pixelRatio: 2,   antialias: true,  spot: true,  rain: 1,   flowSeg: 150000, pondMax: 300000, cacheMB: 512 };
document.documentElement.classList.toggle('phone', PHONE);
document.documentElement.classList.toggle('touch', TOUCH);
const MAX_TILES = 16;          // manual file open
const MAX_AREA_TILES = 36;     // folder/site loads
const MAX_GRID = PERF.maxGrid; // max height-grid cells per side
const AUTO_VERTS = PERF.autoVerts;   // target vertex count for Auto detail
const EYE = 1.7;               // walker eye height (m)
const JUMP_V = 4.4;            // take-off speed (m/s) ≈ 1 m jump
let swimming = false;
const JUMP = { vy: 0, air: false };
// Working CRS: read from the tiles' GeoTIFF header (falls back to NAD83(CSRS) / UTM 12N until a folder is opened).
// KMZ lat/long, the map, and Go-to all project through this.
const DEFAULT_EPSG = 22812;
const CSRS = '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';
const CSRS_UTM = { 3154: 7, 3155: 8, 3156: 9, 3157: 10, 2955: 11, 2956: 12, 2957: 13, 3158: 14, 3159: 15, 3160: 16, 2958: 17, 2959: 18, 2960: 19, 2961: 20, 2962: 21 };
const TM10 = { 3400: ['+datum=NAD83', 500000], 3401: ['+datum=NAD83', 0], 3402: [CSRS, 500000], 3403: [CSRS, 0] };   // Alberta 10TM Forest / Resource
function defineEPSG(code) {
  code = +code; const k = 'EPSG:' + code;
  if (proj4.defs(k)) return true;
  let def = null, z = code % 100;
  if (code >= 26901 && code <= 26923) def = `+proj=utm +zone=${z} +datum=NAD83 +units=m +no_defs`;
  else if (code >= 32601 && code <= 32660) def = `+proj=utm +zone=${z} +datum=WGS84 +units=m +no_defs`;
  else if (code >= 32701 && code <= 32760) def = `+proj=utm +zone=${z} +south +datum=WGS84 +units=m +no_defs`;
  else if (code >= 22807 && code <= 22822) def = `+proj=utm +zone=${z} ${CSRS}`;            // NAD83(CSRS)v2
  else if (CSRS_UTM[code]) def = `+proj=utm +zone=${CSRS_UTM[code]} ${CSRS}`;
  else if (TM10[code]) def = `+proj=tmerc +lat_0=0 +lon_0=-115 +k=0.9992 +x_0=${TM10[code][1]} +y_0=0 ${TM10[code][0]} +units=m +no_defs`;
  if (!def) return false;
  proj4.defs(k, def.includes('+datum') || def.includes('+ellps') ? def : def + ' ' + CSRS);
  return true;
}
const zoneOf = code => { const d = proj4.defs('EPSG:' + code); return d && d.projName === 'utm' ? d.zone : null; };
function crsSig(code) {
  code = +code;
  if (!Number.isInteger(code) || code <= 0 || !defineEPSG(code)) return null;
  const d = proj4.defs('EPSG:' + code);
  if (!d) return null;
  return [
    d.projName || '', d.zone || '', d.utmSouth ? 'S' : 'N', d.datumCode || '',
    d.a || '', d.rf || d.b || '', d.k0 ?? '', d.x0 ?? '', d.y0 ?? '', d.long0 ?? '', d.lat0 ?? '',
    (d.datum_params || []).map(Number).join(','),
  ].join('|');
}
function sameCrs(a, b) {
  if (a == null || b == null) return false;
  if (String(a) === String(b)) return true;
  const sa = crsSig(a), sb = crsSig(b);
  return !!sa && sa === sb;
}
defineEPSG(DEFAULT_EPSG);
let WORK_EPSG = DEFAULT_EPSG;
let toLL = proj4('EPSG:' + DEFAULT_EPSG, 'EPSG:4326');

// ---------- small helpers ----------
let isBusy = false;
let busyShowT = 0;
function busy(msg) {
  isBusy = !!msg; if (!msg) kick();
  const el = $('busy');
  if (msg) {
    $('busyT').textContent = 'Loading'; el.style.display = 'flex';
    const m = /(\d+)\s*\/\s*(\d+)/.exec(msg); BUSYCV.progress(m ? +m[1] / Math.max(1, +m[2]) : /Building|Opening/.test(msg) ? 1 : null);
    BUSYCV.start(); if (!busyShowT && !el.classList.contains('show')) busyShowT = setTimeout(() => el.classList.add('show'), 180);   // quick loads never flash
  } else { clearTimeout(busyShowT); busyShowT = 0; el.classList.remove('show'); el.style.display = 'none'; BUSYCV.stop(); }
}
const tick = () => new Promise(r => setTimeout(r, 0));
let toastT = 0;
function toast(msg, ms = 4000) {
  const t = $('toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(toastT); toastT = setTimeout(() => t.style.display = 'none', ms);
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// IndexedDB key/value: remembers the folder handle and last KMZ between visits
const kv = (() => {
  let dbp = null;
  function db() {
    if (dbp) return dbp;
    const attempt = new Promise((resolve, reject) => {
      const request = indexedDB.open('slopewalk', 1);
      let blocked = false;
      request.onupgradeneeded = () => request.result.createObjectStore('kv');
      request.onblocked = () => { blocked = true; reject(Error('Close other SlopeWalk tabs and retry.')); };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const conn = request.result;
        if (blocked) { conn.close(); return; }
        const reset = () => { if (dbp === attempt) dbp = null; };
        conn.onversionchange = () => { conn.close(); reset(); };
        conn.onclose = reset;
        resolve(conn);
      };
    });
    dbp = attempt;
    attempt.catch(() => { if (dbp === attempt) dbp = null; });
    return attempt;
  }
  async function run(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction('kv', mode);
      let request;
      tx.oncomplete = () => resolve(request?.result);
      tx.onabort = () => reject(tx.error || Error('Storage transaction aborted.'));
      try { request = fn(tx.objectStore('kv')); }
      catch (err) { try { tx.abort(); } catch {} reject(err); }
    });
  }
  return {
    // Site data must report commit failures. Disposable caches remain best effort.
    readSites: key => run('readonly', s => s.get(key)),
    readSitesBundle: () => run('readonly', store => {
      const out = { v2: null, v1: null, sets: null, kmz: null, chunks: new Map() };
      const req = store.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return;
        const k = cur.key;
        if (k === 'sites_v2') out.v2 = cur.value;
        else if (k === 'sites_v1') out.v1 = cur.value;
        else if (k === 'sites_sets') out.sets = cur.value;
        else if (k === 'kmz') out.kmz = cur.value;
        else if (typeof k === 'string' && k.startsWith('sites_set_')) out.chunks.set(k.slice(10), cur.value);
        cur.continue();
      };
      return { get result() { return out; } };
    }),
    writeSitesMeta: meta => run('readwrite', store => store.put(meta, 'sites_sets')),
    writeSitesV2: ({ meta, putSets, dropSets }) => run('readwrite', store => {
      store.delete('sites_v1');
      store.delete('kmz');
      store.put(meta, 'sites_v2');
      store.put(meta, 'sites_sets');
      for (const id of dropSets || []) store.delete('sites_set_' + id);
      for (const [id, items] of putSets || []) store.put(items, 'sites_set_' + id);
    }),
    writeSites: (record, dropSets = null) => run('readwrite', store => {
      if (record) {
        store.delete('sites_v2');
        for (const id of dropSets || []) store.delete('sites_set_' + id);
        store.put({ name: record.name, sets: record.sets }, 'sites_sets');
        return store.put(record, 'sites_v1');
      }
      const req = store.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return;
        const k = cur.key;
        if (k === 'kmz' || k === 'sites_v1' || k === 'sites_v2' || k === 'sites_sets' || (typeof k === 'string' && k.startsWith('sites_set_'))) cur.delete();
        cur.continue();
      };
      return req;
    }),
    get: k => run('readonly', s => s.get(k)).catch(() => undefined),
    // Every record whose key starts with `start`, as a Map without that start
    startsWith: start => run('readonly', s => {
      const out = new Map(), req = s.openCursor(IDBKeyRange.bound(start, start + '\uffff'));
      req.onsuccess = () => { const c = req.result; if (c) { out.set(c.key.slice(start.length), c.value); c.continue(); } };
      return { get result() { return out; } };
    }).catch(() => new Map()),
    set: (k, v) => run('readwrite', s => s.put(v, k)).catch(() => undefined),
    // For what a person made: unlike set, a failure is reported. null removes the record.
    keep: (k, v) => run('readwrite', s => v == null ? s.delete(k) : s.put(v, k)),
    setMany: (puts, dels) => run('readwrite', s => { for (const k of dels || []) s.delete(k); for (const [k, v] of puts || []) s.put(v, k); }).catch(() => undefined),
    del: k => run('readwrite', s => s.delete(k)).catch(() => undefined),
  };
})();

// ---------- three setup ----------
const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: PERF.antialias, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });   // mm-level depth at 0.2 m–20 km: lines stay on top of ground
renderer.setPixelRatio(Math.min(devicePixelRatio, PERF.pixelRatio));
renderer.outputColorSpace = THREE.SRGBColorSpace;
view.appendChild(renderer.domElement);
const labels = new CSS2DRenderer();
labels.domElement.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none';
view.appendChild(labels.domElement);

const scene = new THREE.Scene();
const DARK_BG = new THREE.Color(0x0f1418);
const SKY = new THREE.Color(0xbfd3df);
scene.background = DARK_BG;
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 50000);
const hemi = new THREE.HemisphereLight(0xffffff, 0x8a9488, 1.7);
scene.add(hemi);
scene.add(camera);   // so the headlamp (a camera child) is part of the scene
const sun = new THREE.DirectionalLight(0xffffff, 0.7);
sun.position.set(-1, 1.2, -1);
scene.add(sun);
const overlay = new THREE.Group();   // KMZ geometry, scaled with vertical exaggeration
overlay.userData.land = true;        // land: stays in a figure of the 3D view, unlike vehicles, people and pins
scene.add(overlay);

const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
orbit.maxPolarAngle = Math.PI * 0.495;
orbit.screenSpacePanning = false;
if (!matchMedia('(pointer: coarse)').matches) { orbit.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }; orbit.zoomToCursor = true; }   // like Google Earth: grab the ground; Shift/Ctrl+drag also rotates
const plc = new PointerLockControls(camera, document.body);

function vw() { return view.clientWidth; } function vh() { return view.clientHeight; }
function resize() {
  const width = vw(), height = vh();
  if (!width || !height) return;
  const ratio = Math.min(devicePixelRatio || 1,PERF.pixelRatio);
  if (PHONE && resize.width === width && resize.height === height && resize.ratio === ratio) return;
  resize.width = width; resize.height = height; resize.ratio = ratio;
  camera.aspect = width / height; camera.updateProjectionMatrix();
  try { RENDER_BUDGET.onResize(); } catch (e) {}
  renderer.setSize(width, height); labels.setSize(width, height); kick();
  try { map.invalidateSize(); } catch (e) {}
}
// Coalesce mobile browser chrome and rotation events into one resize per frame.
let resizeFrame = 0;
function queueResize() {
  if (!resizeFrame) resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; resize(); });
}
addEventListener('resize', queueResize);

// ---------- render on demand ----------
// Cursor coordinates update independently. Hovering a stationary view should
// not keep the GPU busy. Orbit controls emit change during damping as well.
let dirty = 2, lastDraw = 0;
const kick = () => { dirty = 2; };
orbit.addEventListener('change',kick);
for (const ev of ['pointerdown','pointerup','wheel','keydown','resize','change','input','click'])
  addEventListener(ev,kick,{passive:true,capture:true});
let T = null;        // loaded terrain
let mesh = null;
let mode = 'orbit';
let vex = 1;

// Other files change these through a setter: an import is read-only.
export function set_swimming(v) { return swimming = v; }
export function set_WORK_EPSG(v) { return WORK_EPSG = v; }
export function set_toLL(v) { return toLL = v; }
export function set_dirty(v) { return dirty = v; }
export function set_lastDraw(v) { return lastDraw = v; }
export function set_T(v) { return T = v; }
export function set_mesh(v) { return mesh = v; }
export function set_mode(v) { return mode = v; }
export function set_vex(v) { return vex = v; }

export {
  CTRL, $, Q, PHONE, TOUCH, TILE_CONCURRENCY, PERF, MAX_TILES, MAX_AREA_TILES, MAX_GRID, AUTO_VERTS, EYE, JUMP_V, swimming,
  JUMP, CSRS, defineEPSG, zoneOf, sameCrs, WORK_EPSG, toLL, isBusy, busy, tick, toast, esc, kv, renderer, labels, scene, DARK_BG,
  SKY, camera, hemi, sun, overlay, orbit, plc, vw, vh, resize, queueResize, dirty, lastDraw, kick, T, mesh, mode, vex
};
