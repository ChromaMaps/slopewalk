// ======================================================================
//  Alberta Public Infrastructure (src/ab-infra.js)
//  AER Pipelines (chunked PMTiles via Terraform's GitHub Pages archive)
//  + Government of Alberta Base Hydrography (watercourses)
//  + Automatic Pipeline–Watercourse Crossing detection (2D Canvas + 3D terrain drape)
//  Substance colors & crossing styling matched directly to Terraform.
// ======================================================================
import { readRange } from './read-range.js';

const PIPELINES_MANIFEST = 'https://chromamaps.github.io/terraform/data/pipelines.json';
const AB_HYDRO = 'https://geospatial.alberta.ca/titan/rest/services/environment/base_water_feature/MapServer';

// Alberta bounding box (WGS84)
const inAlbertaBox = (w, s, e, n) => !(e < -120.1 || w > -109.9 || n < 48.9 || s > 60.1);

// Exact Terraform substance color palette
export const PIPE_SUB_COLORS = [
  [/sour/i, '#b07a10', 0xb07a10, 'Sour Gas'],
  [/natural gas|fuel gas|misc.*gas|gas/i, '#e8c547', 0xe8c547, 'Natural Gas'],
  [/crude|oil$|^oil/i, '#8b5a3c', 0x8b5a3c, 'Crude Oil'],
  [/effluent|multi/i, '#8e5aa8', 0x8e5aa8, 'Effluent / Multi'],
  [/salt water|produced water/i, '#2f6f8f', 0x2f6f8f, 'Produced Water'],
  [/water/i, '#3a8fd6', 0x3a8fd6, 'Water'],
  [/hvp|lvp|ngl|condensate|product/i, '#d9622b', 0xd9622b, 'HVP / NGL'],
];
export function pipeColorHex(p) {
  const s = p?.sub || '';
  for (const [re, hex] of PIPE_SUB_COLORS) if (re.test(s)) return hex;
  return '#e8793a';
}
function pipeColorInt(p) {
  const s = p?.sub || '';
  for (const [re, , num] of PIPE_SUB_COLORS) if (re.test(s)) return num;
  return 0xe8793a;
}

class ChunkedSource {
  constructor(key, parts) {
    this.key = key;
    this.parts = [];
    let start = 0;
    for (const p of parts) {
      this.parts.push({ url: p.url, start, end: start + p.size });
      start += p.size;
    }
    this.total = start;
  }
  static async open(manifestUrl) {
    const r = await fetch(manifestUrl, { signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error(`AER pipelines manifest HTTP ${r.status}`);
    const m = await r.json();
    const base = new URL(manifestUrl);
    return new ChunkedSource(manifestUrl, m.parts.map(p => ({ url: new URL(p.url, base).href, size: p.size })));
  }
  getKey() { return this.key; }
  async getBytes(offset, length, signal) {
    if (!length || offset >= this.total) return { data: new ArrayBuffer(0) };
    const end = Math.min(offset + length, this.total);
    const out = new Uint8Array(Math.max(0, end - offset));
    await Promise.all(this.parts.filter(p => p.end > offset && p.start < end).map(async p => {
      const a = Math.max(offset, p.start) - p.start;
      const b = Math.min(end, p.end) - p.start;
      const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000);
      const r = await fetch(p.url, { headers: { Range: `bytes=${a}-${b - 1}` }, signal: sig });
      const buf = await readRange(r, a, b - a);
      out.set(new Uint8Array(buf), p.start + a - offset);
    }));
    return { data: out.buffer };
  }
}

// Segment intersection helper (2D)
function segHit(ax, ay, bx, by, cx, cy, dx, dy) {
  const rx = bx - ax, ry = by - ay;
  const sx = dx - cx, sy = dy - cy;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((cx - ax) * sy - (cy - ay) * sx) / den;
  const u = ((cx - ax) * ry - (cy - ay) * rx) / den;
  return (t >= 0 && t <= 1 && u >= 0 && u <= 1) ? t : null;
}

export function createAlbertaInfra({ map, L, THREE, scene, utm, ll, heightAt, esc, toast, loadArea, toggleBig, kick, getT, getVex }) {
  // Dedicated panes above Satellite + 2D LiDAR (250) & Ref Labels (350), below popups/markers
  const ensurePane = (name, z) => {
    let p = map.getPane(name);
    if (!p) { p = map.createPane(name); p.style.zIndex = String(z); }
    return p;
  };
  ensurePane('abHydroPane', 360);
  ensurePane('abPipePane', 370);
  ensurePane('abCrossPane', 380);

  const hydroRenderer = L.canvas({ pane: 'abHydroPane', padding: 0.3 });
  const pipeRenderer = L.canvas({ pane: 'abPipePane', padding: 0.3 });
  const hydroGroup = L.layerGroup();
  const pipeGroup = L.layerGroup();
  const crossGroup = L.layerGroup();

  // 3D drape group
  const group3D = new THREE.Group();
  scene.add(group3D);

  const state = {
    pipes: false,
    hydro: false,
    crossings: true,
    st: '',
    sub: '',
    statuses: [],
    substances: [],
    pipeCount: 0,
    hydroCount: 0,
    crossCount: 0,
    busy: false,
    note: '',
  };

  let depsPromise = null;
  let pmPromise = null;
  let pmHeader = null;
  const tileCache = new Map();
  const hydroCache = new Map();
  let lastPipes = [];   // [{ coords: [[lon,lat],...], props, bbox }]
  let lastHydro = [];   // [{ coords: [[lon,lat],...], name, ftype, inter, bbox }]
  let lastCross = [];   // [{ lat, lon, pipe, water }]
  let updateTimer = 0, runGen = 0;

  function lruPut(m, k, v, max) {
    m.delete(k); m.set(k, v);
    while (m.size > max) m.delete(m.keys().next().value);
  }

  async function loadDeps() {
    if (!depsPromise) {
      depsPromise = Promise.all([
        import('https://cdn.jsdelivr.net/npm/pmtiles@4.3.0/+esm'),
        import('https://cdn.jsdelivr.net/npm/@mapbox/vector-tile@2.0.3/+esm'),
        import('https://cdn.jsdelivr.net/npm/pbf@4.0.1/+esm'),
      ]).then(([pm, vt, pbf]) => ({ PMTiles: pm.PMTiles, VectorTile: vt.VectorTile, Pbf: pbf.default || pbf }));
    }
    return depsPromise;
  }

  async function getPMTiles() {
    if (!pmPromise) {
      pmPromise = (async () => {
        const { PMTiles } = await loadDeps();
        const src = await ChunkedSource.open(PIPELINES_MANIFEST);
        const pm = new PMTiles(src);
        pmHeader = await pm.getHeader();
        try {
          const meta = await pm.getMetadata();
          const attrs = meta?.tilestats?.layers?.[0]?.attributes || [];
          state.statuses = (attrs.find(a => a.attribute === 'st')?.values || []).filter(Boolean).sort();
          state.substances = (attrs.find(a => a.attribute === 'sub')?.values || []).filter(Boolean).sort();
        } catch (e) {}
        return pm;
      })().catch(err => { pmPromise = null; throw err; });
    }
    return pmPromise;
  }

  function tileCoordsFor(w, s, e, n, z) {
    const N = 1 << z;
    const tx = lon => Math.max(0, Math.min(N - 1, Math.floor(((lon + 180) / 360) * N)));
    const ty = lat => {
      const rad = Math.max(-85, Math.min(85, lat)) * Math.PI / 180;
      return Math.max(0, Math.min(N - 1, Math.floor((0.5 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / (2 * Math.PI)) * N)));
    };
    const x0 = tx(w), x1 = tx(e), y0 = ty(n), y1 = ty(s);
    const out = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push([z, x, y]);
    return out;
  }

  async function fetchPipeTile(pm, z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (tileCache.has(key)) return tileCache.get(key);
    const { VectorTile, Pbf } = await loadDeps();
    const p = (async () => {
      const r = await pm.getZxy(z, x, y).catch(() => null);
      if (!r || !r.data) return [];
      const vt = new VectorTile(new Pbf(new Uint8Array(r.data)));
      const feats = [];
      for (const layer of Object.values(vt.layers)) {
        for (let k = 0; k < layer.length; k++) {
          const f = layer.feature(k);
          if (f.type !== 2) continue;
          const gj = f.toGeoJSON(x, y, z);
          const g = gj.geometry;
          if (!g) continue;
          const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
          for (const coords of lines) {
            if (coords.length < 2) continue;
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const [lo, la] of coords) {
              if (lo < x0) x0 = lo; if (lo > x1) x1 = lo;
              if (la < y0) y0 = la; if (la > y1) y1 = la;
            }
            feats.push({ coords, props: gj.properties || {}, bbox: [x0, y0, x1, y1] });
          }
        }
      }
      return feats;
    })();
    lruPut(tileCache, key, p, 96);
    return p;
  }

  async function fetchHydro(w, s, e, n) {
    // Quantize bbox to ~0.02 deg (~1.5-2 km) for clean caching
    const q = v => Math.round(v * 50) / 50;
    const qw = q(w) - 0.01, qs = q(s) - 0.01, qe = q(e) + 0.01, qn = q(n) + 0.01;
    const key = `${qw.toFixed(2)},${qs.toFixed(2)},${qe.toFixed(2)},${qn.toFixed(2)}`;
    if (hydroCache.has(key)) return hydroCache.get(key);
    const env = `${qw},${qs},${qe},${qn}`;
    const p = (async () => {
      const layers = [72, 77, 107, 108];
      const res = await Promise.all(layers.map(id =>
        fetch(`${AB_HYDRO}/${id}/query?where=1%3D1&geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outSR=4326&outFields=FEATURE_TYPE,NAME&returnGeometry=true&geometryPrecision=6&f=geojson`, { signal: AbortSignal.timeout(12000) })
          .then(r => (r.ok ? r.json() : { features: [] }))
          .then(j => (j.features || []).map(f => ({ ...f, _lid: id })))
          .catch(() => [])
      ));
      const out = [];
      for (const f of res.flat()) {
        const g = f.geometry; if (!g) continue;
        const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
        const name = f.properties?.NAME || '';
        const ftype = f.properties?.FEATURE_TYPE || '';
        const inter = /intermittent|indefinite|seasonal/i.test(ftype) || f._lid === 77;
        for (const coords of lines) {
          if (coords.length < 2) continue;
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (const [lo, la] of coords) {
            if (lo < x0) x0 = lo; if (lo > x1) x1 = lo;
            if (la < y0) y0 = la; if (la > y1) y1 = la;
          }
          out.push({ coords, name, ftype, inter, bbox: [x0, y0, x1, y1] });
        }
      }
      return out;
    })();
    lruPut(hydroCache, key, p, 32);
    return p;
  }

  function matchesFilter(pr) {
    if (state.st && pr?.st !== state.st) return false;
    if (state.sub && pr?.sub !== state.sub) return false;
    return true;
  }

  function formatPipePopup(pr) {
    const lic = `${pr.lic || '?'}-${pr.line || '?'}`;
    const rows = [
      pr.co && `<b>Operator:</b> ${esc(pr.co)}`,
      pr.sub && `<b>Substance:</b> ${esc(pr.sub)}`,
      pr.st && `<b>Status:</b> ${esc(pr.st)}`,
      pr.od && `<b>OD:</b> ${esc(pr.od)} mm`,
      pr.maop && `<b>MAOP:</b> ${esc(pr.maop)} kPa`,
      pr.mat && `<b>Material:</b> ${esc(pr.mat)}`,
    ].filter(Boolean);
    return `<div style="min-width:170px;line-height:1.4"><b>AER Licence ${esc(lic)}</b><br>${rows.join('<br>')}</div>`;
  }

  function computeCrossings(pipes, streams) {
    const out = [];
    for (const p of pipes) {
      const pb = p.bbox;
      for (const s of streams) {
        const sb = s.bbox;
        if (pb[2] < sb[0] || pb[0] > sb[2] || pb[3] < sb[1] || pb[1] > sb[3]) continue;
        const pc = p.coords, sc = s.coords;
        for (let i = 0; i < pc.length - 1; i++) {
          const ax = pc[i][0], ay = pc[i][1], bx = pc[i + 1][0], by = pc[i + 1][1];
          const px0 = ax < bx ? ax : bx, px1 = ax > bx ? ax : bx;
          const py0 = ay < by ? ay : by, py1 = ay > by ? ay : by;
          if (px1 < sb[0] || px0 > sb[2] || py1 < sb[1] || py0 > sb[3]) continue;
          for (let j = 0; j < sc.length - 1; j++) {
            const cx = sc[j][0], cy = sc[j][1], dx = sc[j + 1][0], dy = sc[j + 1][1];
            const t = segHit(ax, ay, bx, by, cx, cy, dx, dy);
            if (t !== null) {
              const lon = ax + (bx - ax) * t;
              const lat = ay + (by - ay) * t;
              // Dedupe crossings within ~12 m for same pipeline licence
              const pKey = `${p.props?.lic || '?'}-${p.props?.line || '?'}`;
              if (!out.some(o => o.pKey === pKey && Math.abs(o.lat - lat) < 0.00012 && Math.abs(o.lon - lon) < 0.0002)) {
                out.push({ lat, lon, pKey, pipe: p.props || {}, water: s.name || s.ftype || 'Watercourse' });
              }
            }
          }
        }
      }
    }
    return out;
  }

  function paint2D() {
    hydroGroup.clearLayers();
    pipeGroup.clearLayers();
    crossGroup.clearLayers();

    if (state.hydro && lastHydro.length) {
      if (!map.hasLayer(hydroGroup)) hydroGroup.addTo(map);
      for (const s of lastHydro) {
        const lls = s.coords.map(([lo, la]) => [la, lo]);
        const line = L.polyline(lls, {
          renderer: hydroRenderer,
          pane: 'abHydroPane',
          color: s.inter ? '#68b5e8' : '#3a8fd6',
          weight: s.inter ? 1.4 : 2.1,
          opacity: s.inter ? 0.7 : 0.9,
          dashArray: s.inter ? '4 4' : null,
        });
        if (s.name || s.ftype) line.bindTooltip(esc(s.name || s.ftype), { className: 'sw', sticky: true });
        hydroGroup.addLayer(line);
      }
    } else if (map.hasLayer(hydroGroup)) {
      map.removeLayer(hydroGroup);
    }

    const visPipes = state.pipes ? lastPipes.filter(p => matchesFilter(p.props)) : [];
    state.pipeCount = visPipes.length;
    if (state.pipes && visPipes.length) {
      if (!map.hasLayer(pipeGroup)) pipeGroup.addTo(map);
      for (const p of visPipes) {
        const pr = p.props || {};
        const live = !pr.st || /operat/i.test(pr.st);
        const col = pipeColorHex(pr);
        const lls = p.coords.map(([lo, la]) => [la, lo]);
        const line = L.polyline(lls, {
          renderer: pipeRenderer,
          pane: 'abPipePane',
          color: col,
          weight: live ? 2.6 : 1.7,
          opacity: live ? 0.92 : 0.52,
          dashArray: live ? null : '5 4',
        });
        line.bindPopup(() => formatPipePopup(pr));
        line.bindTooltip(`<b>${esc(pr.lic || '?')}-${esc(pr.line || '?')}</b> · ${esc(pr.sub || 'Pipeline')}${pr.co ? `<br><span style="opacity:.75">${esc(pr.co)}</span>` : ''}`, { className: 'sw', sticky: true });
        pipeGroup.addLayer(line);
      }
    } else if (map.hasLayer(pipeGroup)) {
      map.removeLayer(pipeGroup);
    }

    lastCross = (state.pipes && state.hydro && state.crossings && visPipes.length && lastHydro.length)
      ? computeCrossings(visPipes, lastHydro)
      : [];
    state.crossCount = lastCross.length;
    if (lastCross.length) {
      if (!map.hasLayer(crossGroup)) crossGroup.addTo(map);
      for (const c of lastCross) {
        const mk = L.circleMarker([c.lat, c.lon], {
          pane: 'abCrossPane',
          radius: 5.5,
          color: '#ffd24a',
          weight: 2,
          fillColor: '#3a8fd6',
          fillOpacity: 0.95,
        });
        const tip = `<b>Watercourse Crossing</b><br>AER ${esc(c.pKey)} (${esc(c.pipe.sub || 'Pipeline')})<br>× ${esc(c.water)}`;
        mk.bindTooltip(tip, { className: 'sw', direction: 'top', offset: [0, -6] });
        mk.on('click', ev => {
          L.DomEvent.stop(ev);
          const [E, N] = utm(c.lat, c.lon);
          const pop = L.popup({ closeButton: true })
            .setLatLng([c.lat, c.lon])
            .setContent(`<div style="line-height:1.45"><b>Watercourse Crossing</b><br>AER <b>${esc(c.pKey)}</b> · ${esc(c.pipe.sub || 'Pipeline')}${c.pipe.co ? `<br>${esc(c.pipe.co)}` : ''}<br>Watercourse: <b>${esc(c.water)}</b><br><span style="opacity:.7;font-size:11px">${c.lat.toFixed(5)}°, ${c.lon.toFixed(5)}°</span><br><button type="button" class="abGo3d" style="margin-top:6px;padding:4px 10px;border-radius:8px;border:0;background:#4fd1c5;color:#0f1418;font-weight:600;cursor:pointer">Inspect in 3D</button></div>`)
            .openOn(map);
          setTimeout(() => {
            const btn = pop.getElement()?.querySelector('.abGo3d');
            if (btn) btn.onclick = () => { map.closePopup(); toggleBig(false); loadArea(E, N, 500); };
          }, 20);
        });
        crossGroup.addLayer(mk);
      }
    } else if (map.hasLayer(crossGroup)) {
      map.removeLayer(crossGroup);
    }
  }

  function clear3D() {
    for (const o of [...group3D.children]) {
      group3D.remove(o);
      o.geometry?.dispose?.();
      o.material?.dispose?.();
    }
  }

  function rebuild3D() {
    clear3D();
    const T = getT();
    if (!T || (!state.pipes && !state.hydro)) return;
    const vex = getVex ? getVex() : 1;
    const visPipes = state.pipes ? lastPipes.filter(p => matchesFilter(p.props)) : [];

    // Drape pipelines on 3D ground (0.45 m above terrain)
    if (visPipes.length) {
      const pos = [], col = [];
      const cTmp = new THREE.Color();
      for (const p of visPipes) {
        const live = !p.props?.st || /operat/i.test(p.props.st);
        cTmp.setHex(pipeColorInt(p.props));
        if (!live) cTmp.lerp(new THREE.Color(0xffffff), 0.5);
        for (let i = 0; i < p.coords.length - 1; i++) {
          const [e0, n0] = utm(p.coords[i][1], p.coords[i][0]);
          const [e1, n1] = utm(p.coords[i + 1][1], p.coords[i + 1][0]);
          if (Math.max(e0, e1) < T.x0 || Math.min(e0, e1) > T.x1 || Math.max(n0, n1) < T.y0 || Math.min(n0, n1) > T.y1) continue;
          const steps = Math.max(1, Math.min(80, Math.ceil(Math.hypot(e1 - e0, n1 - n0) / 4)));
          for (let k = 0; k < steps; k++) {
            const ae = e0 + (e1 - e0) * k / steps, an = n0 + (n1 - n0) * k / steps;
            const be = e0 + (e1 - e0) * (k + 1) / steps, bn = n0 + (n1 - n0) * (k + 1) / steps;
            const za = heightAt(ae, an), zb = heightAt(be, bn);
            if (!isFinite(za) || !isFinite(zb)) continue;
            pos.push(ae - T.cx, (za - T.z0) * vex + 0.45, T.cy - an, be - T.cx, (zb - T.z0) * vex + 0.45, T.cy - bn);
            col.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);
          }
        }
      }
      if (pos.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        const m = new THREE.LineBasicMaterial({ vertexColors: true });
        group3D.add(new THREE.LineSegments(g, m));
      }
    }

    // Drape Alberta watercourses on 3D ground (0.3 m above terrain)
    if (state.hydro && lastHydro.length) {
      const pos = [];
      for (const s of lastHydro) {
        for (let i = 0; i < s.coords.length - 1; i++) {
          const [e0, n0] = utm(s.coords[i][1], s.coords[i][0]);
          const [e1, n1] = utm(s.coords[i + 1][1], s.coords[i + 1][0]);
          if (Math.max(e0, e1) < T.x0 || Math.min(e0, e1) > T.x1 || Math.max(n0, n1) < T.y0 || Math.min(n0, n1) > T.y1) continue;
          const steps = Math.max(1, Math.min(60, Math.ceil(Math.hypot(e1 - e0, n1 - n0) / 5)));
          for (let k = 0; k < steps; k++) {
            const ae = e0 + (e1 - e0) * k / steps, an = n0 + (n1 - n0) * k / steps;
            const be = e0 + (e1 - e0) * (k + 1) / steps, bn = n0 + (n1 - n0) * (k + 1) / steps;
            const za = heightAt(ae, an), zb = heightAt(be, bn);
            if (!isFinite(za) || !isFinite(zb)) continue;
            pos.push(ae - T.cx, (za - T.z0) * vex + 0.3, T.cy - an, be - T.cx, (zb - T.z0) * vex + 0.3, T.cy - bn);
          }
        }
      }
      if (pos.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        group3D.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x3a8fd6 })));
      }
    }

    // Crossing discs on 3D ground (matched to Terraform: 2.2 m cyan-blue disc with gold ring)
    if (lastCross.length) {
      const pts = [];
      for (const c of lastCross) {
        const [E, N] = utm(c.lat, c.lon);
        if (E < T.x0 || E > T.x1 || N < T.y0 || N > T.y1) continue;
        const z = heightAt(E, N);
        if (isFinite(z)) pts.push([E - T.cx, (z - T.z0) * vex + 0.35, T.cy - N]);
      }
      if (pts.length) {
        const disc = new THREE.CylinderGeometry(2.4, 2.4, 0.55, 16);
        const im = new THREE.InstancedMesh(disc, new THREE.MeshBasicMaterial({ color: 0x3a8fd6 }), pts.length);
        const mtx = new THREE.Matrix4();
        pts.forEach(([x, y, z], i) => { mtx.makeTranslation(x, y, z); im.setMatrixAt(i, mtx); });
        im.instanceMatrix.needsUpdate = true;
        group3D.add(im);
      }
    }
    if (kick) kick();
  }

  async function refresh() {
    if (!state.pipes && !state.hydro) {
      lastPipes = []; lastHydro = []; lastCross = [];
      state.pipeCount = state.hydroCount = state.crossCount = 0; state.note = '';
      paint2D(); clear3D();
      return;
    }
    const gen = ++runGen;
    const b = map.getBounds();
    const w = b.getWest(), s = b.getSouth(), e = b.getEast(), n = b.getNorth();
    const z = map.getZoom();
    if (!inAlbertaBox(w, s, e, n)) {
      lastPipes = []; lastHydro = []; lastCross = [];
      state.pipeCount = state.hydroCount = state.crossCount = 0;
      state.note = 'Pan over Alberta to load AER/AGS data';
      paint2D(); clear3D();
      return;
    }
    state.busy = true;
    state.note = '';
    const notes = [];
    try {
      const tasks = [];
      if (state.pipes) {
        if (z < 8) {
          lastPipes = [];
          notes.push('Zoom in (z ≥ 8) for AER pipelines');
        } else {
          tasks.push((async () => {
            const pm = await getPMTiles();
            const maxZ = pmHeader?.maxZoom || 14;
            const tz = Math.min(maxZ, Math.max(8, Math.floor(z)));
            const coords = tileCoordsFor(w, s, e, n, tz).slice(0, 24);
            const tiles = await Promise.all(coords.map(([zz, x, y]) => fetchPipeTile(pm, zz, x, y)));
            if (gen !== runGen) return;
            lastPipes = tiles.flat();
          })().catch(err => { notes.push('AER tiles unavailable'); console.warn('AB pipes:', err); }));
        }
      } else {
        lastPipes = [];
      }

      if (state.hydro) {
        if (z < 10) {
          lastHydro = [];
          notes.push('Zoom in (z ≥ 10) for watercourses');
        } else {
          tasks.push((async () => {
            const h = await fetchHydro(w, s, e, n);
            if (gen !== runGen) return;
            lastHydro = h;
            state.hydroCount = h.length;
          })().catch(err => { notes.push('AB hydro unavailable'); console.warn('AB hydro:', err); }));
        }
      } else {
        lastHydro = []; state.hydroCount = 0;
      }

      await Promise.all(tasks);
      if (gen !== runGen) return;
      state.note = notes.join(' · ');
      paint2D();
      rebuild3D();
    } finally {
      if (gen === runGen) state.busy = false;
    }
  }

  function schedule(ms = 220) {
    if (!state.pipes && !state.hydro) return;
    clearTimeout(updateTimer);
    updateTimer = setTimeout(refresh, ms);
  }

  map.on('moveend zoomend', () => schedule(240));

  return {
    state,
    setPipes(v) { state.pipes = !!v; refresh(); },
    setHydro(v) { state.hydro = !!v; refresh(); },
    setCrossings(v) { state.crossings = !!v; paint2D(); rebuild3D(); },
    setFilter(st, sub) { state.st = st || ''; state.sub = sub || ''; paint2D(); rebuild3D(); },
    onTerrain() { if (state.pipes || state.hydro) rebuild3D(); },
    refresh,
  };
}
