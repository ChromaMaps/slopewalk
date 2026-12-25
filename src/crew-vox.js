// Shared voxel geometry, materials, caching, and disposal primitives for CREW (src/crew-vox.js)
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const col = new THREE.Color();
function paintGeo(g, hex) { col.set(hex); const n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; }
function mergeDispose(gs) { const m = mergeGeometries(gs); for (const g of gs) g.dispose(); return m; }
function vox(list) {                                    // [w, h, d, x, y, z, hex] boxes → one geometry with vertex colours
  return mergeDispose(list.map(([w, h, d, x, y, z, hex]) => paintGeo(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex)));
}
const plain = list => mergeDispose(list.map(([w, h, d, x, y, z]) => new THREE.BoxGeometry(w, h, d).translate(x, y, z)));
function strap(A, B, w, t, hex) { const L = A.distanceTo(B); return paintGeo(new THREE.BoxGeometry(w, t, L).applyMatrix4(new THREE.Matrix4().lookAt(A, B, new THREE.Vector3(0, 0, 1))).translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2), hex); }
const bodyMat = new THREE.MeshLambertMaterial({ vertexColors: true }), bodyMatI = bodyMat.clone();   // bodyMatI: instanced meshes (own program)
const screenMat = new THREE.MeshBasicMaterial({ color: '#9fdcff' });
const SHARED = new WeakSet([bodyMat, bodyMatI, screenMat]);
function markShared(v) {
  if (!v || typeof v !== 'object') return;
  if (v.isBufferGeometry || v.isMaterial || v.isTexture) { SHARED.add(v); if (v.map) SHARED.add(v.map); return; }
  SHARED.add(v);
  for (const val of Object.values(v)) if (val && typeof val === 'object' && (val.isBufferGeometry || val.isMaterial || val.isTexture)) markShared(val);
}
const geoCache = new Map(), cached = (k, f) => { if (!geoCache.has(k)) { const v = f(); markShared(v); geoCache.set(k, v); } return geoCache.get(k); };
function rng(s) { return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
export const sm = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
const glassMat = new THREE.MeshLambertMaterial({ color: '#a9cfe0', transparent: true, opacity: .3, depthWrite: false });
const lampMat = new THREE.MeshBasicMaterial({ color: '#fff3cf' }), redMat = new THREE.MeshBasicMaterial({ color: '#d8261d' }), amberMat = new THREE.MeshBasicMaterial({ color: '#ffb020' });
const greenMat = new THREE.MeshBasicMaterial({ color: '#2aff6a' }), scrMat = new THREE.MeshBasicMaterial({ color: '#59c8ff' });
[glassMat, lampMat, redMat, amberMat, greenMat, scrMat].forEach(m => SHARED.add(m));
const mesh = (g, m = bodyMat, shadow = true) => { const o = new THREE.Mesh(g, m); o.castShadow = shadow; o.receiveShadow = true; return o; };
function paintable(list, paintMat) {
  const g = new THREE.Group(), body = list.filter(b => b[6] !== 'P'), paint = list.filter(b => b[6] === 'P');
  const pm = mesh(plain(paint), paintMat); pm.userData.paint = true; g.add(mesh(vox(body)), pm); return g;
}
const lit = (m, list) => mesh(plain(list), m, false);
function disposeObj(root) {
  const seen = new Set();
  root.traverse(o => {
    if (o.geometry && !SHARED.has(o.geometry) && !seen.has(o.geometry)) { seen.add(o.geometry); o.geometry.dispose(); }
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      if (!m || SHARED.has(m) || seen.has(m)) continue;
      seen.add(m);
      if (m.map && m.map.isCanvasTexture && !SHARED.has(m.map) && !m.map.userData?.shared && !seen.has(m.map)) {
        seen.add(m.map);
        if (m.map.image && m.map.image.tagName === 'CANVAS') { m.map.image.width = 0; m.map.image.height = 0; }
        m.map.dispose();
      }
      m.dispose();
    }
  });
}
function vehicle(root, groundY, seats, doors, paintMat, parts, update) {
  return { root, groundY, seats, doors, parts, update, dispose() { disposeObj(root); }, setPaint: c => paintMat.color.set(c), get paint() { return '#' + paintMat.color.getHexString(); }, paintMat };
}
function cyl(r, h, x, y, z, hex, seg = 14, r2 = r) { return paintGeo(new THREE.CylinderGeometry(r, r2, h, seg).translate(x, y, z), hex); }
const tube = (A, B, r, hex) => { const L = A.distanceTo(B), g = new THREE.CylinderGeometry(r, r, L, 6).rotateX(Math.PI / 2); g.applyMatrix4(new THREE.Matrix4().lookAt(A, B, new THREE.Vector3(0, 1, 0))).translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2); return paintGeo(g, hex); };
function canvasTex(w, h, draw) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; }
const decal = (key, w, h, tw, th, draw) => new THREE.Mesh(cached(key + 'G', () => new THREE.PlaneGeometry(w, h)), cached(key + 'M', () => new THREE.MeshLambertMaterial({ map: canvasTex(tw, th, draw) })));

export {
  paintGeo, mergeDispose, vox, plain, strap, cyl, tube, canvasTex, decal,
  bodyMat, bodyMatI, screenMat, glassMat, lampMat, redMat, amberMat, greenMat, scrMat,
  SHARED, markShared, cached, rng, mesh, paintable, lit, disposeObj, vehicle,
};
