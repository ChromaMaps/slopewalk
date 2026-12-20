// ======================================================================
//  Alberta Public Infrastructure (src/ab-infra.js)
//  AER Pipelines (chunked PMTiles via Terraform's GitHub Pages archive)
//  + Government of Alberta Base Hydrography (watercourses + filled river/lake polygons)
//  + LiDAR Thalweg Snap (slides 3D creeks into the true LiDAR gully bottom)
//  Substance colors & water styling matched directly to Terraform.
// ======================================================================
import { readRange } from './read-range.js';

const PIPELINES_MANIFEST = 'https://chromamaps.github.io/terraform/data/pipelines.json';
const AB_HYDRO = 'https://geospatial.alberta.ca/titan/rest/services/environment/base_water_feature/MapServer';
const BC_PIPES = 'https://geoweb-ags.bc-er.ca/arcgis/rest/services/PASR/PASR_PL_SEGMENT_LN/MapServer/0/query';
const BC_FWA = 'https://features.hillcrestgeo.ca/fwa/collections';

const inAlbertaBox = (w, s, e, n) => !(e < -120.1 || w > -109.9 || n < 48.9 || s > 60.1);
const inBcBox = (w, s, e, n) => !(e < -139.1 || w > -114.0 || n < 48.2 || s > 60.1);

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

export function createAlbertaInfra({ map, L, THREE, scene, utm, heightAt, esc, kick, getT, getVex }) {
  const ensurePane = (name, z) => {
    let p = map.getPane(name);
    if (!p) { p = map.createPane(name); p.style.zIndex = String(z); }
    return p;
  };
  ensurePane('abHydroPane', 360);
  ensurePane('abPipePane', 370);

  const hydroRenderer = L.canvas({ pane: 'abHydroPane', padding: 0.3 });
  const pipeRenderer = L.canvas({ pane: 'abPipePane', padding: 0.3 });
  const hydroGroup = L.layerGroup();
  const pipeGroup = L.layerGroup();
  const hiGroup = L.layerGroup().addTo(map);
  let idArmed = false;

  const group3D = new THREE.Group();
  scene.add(group3D);
  // Identify highlight in the 3D scene (drawn over terrain so it is never hidden in a gully)
  const hi3D = new THREE.Group();
  hi3D.renderOrder = 10;
  scene.add(hi3D);
  const utmCache = new WeakMap();
  const enOf = f => {
    let a = utmCache.get(f);
    if (!a) { a = f.coords.map(([lo, la]) => utm(la, lo)); utmCache.set(f, a); }
    return a;
  };

  const state = {
    pipes: false,
    hydro: false,
    fillWater: true,
    st: 'Operating',
    sub: '',
    co: '',
    statuses: ['Operating'],
    substances: [],
    operators: [],
    pipeCount: 0,
    hydroCount: 0,
    busy: false,
    note: '',
  };

  let depsPromise = null;
  let pmPromise = null;
  let pmHeader = null;
  const tileCache = new Map();
  const hydroCache = new Map();
  const bcPipeCache = new Map();
  const bcHydroCache = new Map();
  let lastPipes = [];      // [{ coords: [[lon,lat],...], props }]
  let lastHydroLines = []; // [{ coords: [[lon,lat],...], name, ftype, inter }]
  let lastHydroPolys = []; // [{ rings: [[[lon,lat],...],...], name, ftype }]
  let updateTimer = 0, runGen = 0, dirty3D = false;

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
          const sts = (attrs.find(a => a.attribute === 'st')?.values || []).filter(Boolean).sort();
          if (sts.length) {
            state.statuses = sts;
            const op = sts.find(v => /^operat/i.test(v));
            if (op && /^operat/i.test(state.st)) state.st = op;
          }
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
            feats.push({ coords, props: gj.properties || {} });
          }
        }
      }
      return feats;
    })();
    lruPut(tileCache, key, p, 96);
    return p;
  }

  async function fetchHydro(w, s, e, n) {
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
      const lines = [], polys = [];
      for (const f of res.flat()) {
        const g = f.geometry; if (!g) continue;
        const name = f.properties?.NAME || '';
        const ftype = f.properties?.FEATURE_TYPE || '';
        const inter = /intermittent|indefinite|seasonal/i.test(ftype) || f._lid === 77;
        if (g.type === 'LineString' || g.type === 'MultiLineString') {
          const arr = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
          for (const coords of arr) if (coords.length >= 2) lines.push({ coords, name, ftype, inter });
        } else if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
          const arr = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
          for (const rings of arr) if (rings[0] && rings[0].length >= 3) polys.push({ rings, name, ftype });
        }
      }
      return { lines, polys };
    })();
    lruPut(hydroCache, key, p, 32);
    return p;
  }

  async function fetchBcPipes(w, s, e, n) {
    const q = v => Math.round(v * 25) / 25;
    const qw = q(w) - 0.02, qs = q(s) - 0.02, qe = q(e) + 0.02, qn = q(n) + 0.02;
    const key = `bc|${qw.toFixed(2)},${qs.toFixed(2)},${qe.toFixed(2)},${qn.toFixed(2)}`;
    if (bcPipeCache.has(key)) return bcPipeCache.get(key);
    const env = `${qw},${qs},${qe},${qn}`;
    const p = (async () => {
      const url = `${BC_PIPES}?where=1%3D1&geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outSR=4326&outFields=PROJECT_NUMBER,SEGMENT_NUMBER,LINE_TYPE_DESC,STATUS,PROPONENT,PHYSICAL_PIPE_LENGTH&returnGeometry=true&geometryPrecision=6&resultRecordCount=1200&f=geojson`;
      const r = await fetch(url, { signal: AbortSignal.timeout(14000) });
      if (!r.ok) return [];
      const j = await r.json();
      const out = [];
      for (const f of (j.features || [])) {
        const g = f.geometry; if (!g) continue;
        const pr0 = f.properties || {};
        // Normalize BCER attributes to shared schema (lic, line, co, st, sub, src)
        const rawSt = String(pr0.STATUS || '');
        const props = {
          src: 'BCER',
          lic: pr0.PROJECT_NUMBER || '?',
          line: pr0.SEGMENT_NUMBER != null ? String(pr0.SEGMENT_NUMBER) : '1',
          co: pr0.PROPONENT || '',
          st: /^active$/i.test(rawSt) ? 'Operating' : (rawSt || 'Operating'),
          rawSt,
          sub: pr0.LINE_TYPE_DESC || 'Pipeline',
          lenM: pr0.PHYSICAL_PIPE_LENGTH ? Math.round(pr0.PHYSICAL_PIPE_LENGTH) : null,
        };
        const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
        for (const coords of lines) if (coords.length >= 2) out.push({ coords, props });
      }
      return out;
    })().catch(() => []);
    lruPut(bcPipeCache, key, p, 32);
    return p;
  }

  async function fetchBcHydro(w, s, e, n) {
    const q = v => Math.round(v * 50) / 50;
    const qw = q(w) - 0.01, qs = q(s) - 0.01, qe = q(e) + 0.01, qn = q(n) + 0.01;
    const key = `bcfwa|${qw.toFixed(2)},${qs.toFixed(2)},${qe.toFixed(2)},${qn.toFixed(2)}`;
    if (bcHydroCache.has(key)) return bcHydroCache.get(key);
    const bbox = `${qw},${qs},${qe},${qn}`;
    const p = (async () => {
      const getCol = (col, lim) =>
        fetch(`${BC_FWA}/${col}/items.json?bbox=${bbox}&limit=${lim}`, { signal: AbortSignal.timeout(12000) })
          .then(r => (r.ok ? r.json() : { features: [] }))
          .then(j => j.features || [])
          .catch(() => []);
      const [streams, rivers, lakes] = await Promise.all([
        getCol('whse_basemapping.fwa_stream_networks_sp', 700),
        getCol('whse_basemapping.fwa_rivers_poly', 200),
        getCol('whse_basemapping.fwa_lakes_poly', 200),
      ]);
      const lines = [], polys = [];
      for (const f of streams) {
        const g = f.geometry; if (!g) continue;
        const pr = f.properties || {};
        const name = pr.gnis_name || '';
        const inter = pr.edge_type === 1050;
        const ftype = inter ? 'Intermittent stream (BC FWA)' : 'Stream (BC FWA)';
        const arr = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
        for (const coords of arr) if (coords.length >= 2) lines.push({ coords, name, ftype, inter });
      }
      for (const f of [...rivers, ...lakes]) {
        const g = f.geometry; if (!g) continue;
        const pr = f.properties || {};
        const name = pr.gnis_name_1 || '';
        const ftype = pr.waterbody_type === 'R' ? 'River (BC FWA)' : 'Lake (BC FWA)';
        const arr = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
        for (const rings of arr) if (rings[0] && rings[0].length >= 3) polys.push({ rings, name, ftype });
      }
      return { lines, polys };
    })();
    lruPut(bcHydroCache, key, p, 32);
    return p;
  }

  function matchesFilter(pr) {
    if (state.st && String(pr?.st || '').toLowerCase() !== state.st.toLowerCase()) return false;
    if (state.sub && pr?.sub !== state.sub) return false;
    if (state.co && !String(pr?.co || '').toLowerCase().includes(state.co.toLowerCase())) return false;
    return true;
  }

  function formatPipePopup(pr) {
    const lic = `${pr.lic || '?'}-${pr.line || '?'}`;
    const hdr = pr.src === 'BCER' ? `BCER Project ${esc(lic)}` : `AER Licence ${esc(lic)}`;
    const rows = [
      pr.co && `<b>Operator:</b> ${esc(pr.co)}`,
      pr.sub && `<b>${pr.src === 'BCER' ? 'Type' : 'Substance'}:</b> ${esc(pr.sub)}`,
      (pr.rawSt || pr.st) && `<b>Status:</b> ${esc(pr.rawSt || pr.st)}`,
      pr.od && `<b>OD:</b> ${esc(pr.od)} mm`,
      pr.maop && `<b>MAOP:</b> ${esc(pr.maop)} kPa`,
      pr.mat && `<b>Material:</b> ${esc(pr.mat)}`,
      pr.lenM && `<b>Length:</b> ${pr.lenM.toLocaleString()} m`,
    ].filter(Boolean);
    return `<div style="min-width:170px;line-height:1.4"><b>${hdr}</b><br>${rows.join('<br>')}</div>`;
  }

  function paint2D() {
    hydroGroup.clearLayers();
    pipeGroup.clearLayers();

    if (state.hydro && (lastHydroLines.length || lastHydroPolys.length)) {
      if (!map.hasLayer(hydroGroup)) hydroGroup.addTo(map);
      if (state.fillWater) {
        for (const p of lastHydroPolys) {
          const latlngs = p.rings.map(r => r.map(([lo, la]) => [la, lo]));
          const poly = L.polygon(latlngs, {
            renderer: hydroRenderer,
            pane: 'abHydroPane',
            color: '#3a8fd6',
            weight: 1.2,
            opacity: 0.75,
            fillColor: '#4a8eb8',
            fillOpacity: 0.45,
          });
          if (p.name || p.ftype) poly.bindTooltip(esc(p.name || p.ftype), { className: 'sw', sticky: true });
          hydroGroup.addLayer(poly);
        }
      }
      for (const s of lastHydroLines) {
        const lls = s.coords.map(([lo, la]) => [la, lo]);
        const line = L.polyline(lls, {
          renderer: hydroRenderer,
          pane: 'abHydroPane',
          color: s.inter ? '#68b5e8' : '#3a8fd6',
          weight: s.inter ? 1.4 : (state.fillWater ? 3.0 : 2.0),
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
  }

  function clear3D() {
    for (const o of [...group3D.children]) {
      group3D.remove(o);
      o.geometry?.dispose?.();
      o.material?.dispose?.();
    }
  }

  // Snap a 3D creek polyline (array of [E, N]) perpendicular ±24 m to the lowest LiDAR thalweg
  function snapCreekToThalweg(pts, T) {
    if (pts.length < 2) return pts;
    const raw = pts.map(([E, N], i) => {
      const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(pts.length - 1, i + 1)];
      let dx = next[0] - prev[0], dy = next[1] - prev[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-3) return [E, N];
      const nx = -dy / len, ny = dx / len;
      let bestE = E, bestN = N, bestZ = heightAt(E, N);
      if (!isFinite(bestZ)) return [E, N];
      for (let d = -24; d <= 24; d += 2) {
        const te = E + nx * d, tn = N + ny * d;
        if (te < T.x0 || te > T.x1 || tn < T.y0 || tn > T.y1) continue;
        const z = heightAt(te, tn);
        if (isFinite(z) && z < bestZ - 0.08) { bestZ = z; bestE = te; bestN = tn; }
      }
      return [bestE, bestN];
    });
    // Light 1-pass smoothing so snapped vertices flow smoothly along the gully
    return raw.map((p, i) => {
      if (i === 0 || i === raw.length - 1) return p;
      const a = raw[i - 1], b = raw[i + 1];
      return [a[0] * 0.25 + p[0] * 0.5 + b[0] * 0.25, a[1] * 0.25 + p[1] * 0.5 + b[1] * 0.25];
    });
  }

  function rebuild3D() {
    clear3D();
    const T = getT();
    if (!T || (!state.pipes && !state.hydro)) return;
    const vex = getVex ? getVex() : 1;
    const visPipes = state.pipes ? lastPipes.filter(p => matchesFilter(p.props)) : [];

    // 1) Drape pipelines on 3D ground (0.45 m above terrain)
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
        group3D.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true })));
      }
    }

    // 2) Filled 3D river/lake water polygons (matched to Terraform water look)
    if (state.hydro && state.fillWater && lastHydroPolys.length) {
      const waterMat = new THREE.MeshLambertMaterial({ color: 0x5c94b8, transparent: true, opacity: 0.76, side: THREE.DoubleSide, depthWrite: false });
      const triPos = [];
      for (const poly of lastHydroPolys) {
        const outer = poly.rings[0];
        if (!outer || outer.length < 3) continue;
        const pts2 = [];
        let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
        for (let i = 0; i < outer.length; i++) {
          const [E, N] = utm(outer[i][1], outer[i][0]);
          if (E < minE) minE = E; if (E > maxE) maxE = E;
          if (N < minN) minN = N; if (N > maxN) maxN = N;
          pts2.push(new THREE.Vector2(E - T.cx, T.cy - N));
        }
        if (maxE < T.x0 || minE > T.x1 || maxN < T.y0 || minN > T.y1) continue;
        if (pts2.length > 2 && pts2[0].distanceTo(pts2[pts2.length - 1]) < 0.01) pts2.pop();
        if (pts2.length < 3) continue;
        const holes = poly.rings.slice(1).map(r => {
          const hp = r.map(([lo, la]) => { const [E, N] = utm(la, lo); return new THREE.Vector2(E - T.cx, T.cy - N); });
          if (hp.length > 2 && hp[0].distanceTo(hp[hp.length - 1]) < 0.01) hp.pop();
          return hp;
        }).filter(h => h.length >= 3);
        const faces = THREE.ShapeUtils.triangulateShape(pts2, holes);
        const all = pts2.concat(...holes);
        for (const [ia, ib, ic] of faces) {
          const a = all[ia], b = all[ib], c = all[ic];
          const za = heightAt(a.x + T.cx, T.cy - a.y);
          const zb = heightAt(b.x + T.cx, T.cy - b.y);
          const zc = heightAt(c.x + T.cx, T.cy - c.y);
          if (!isFinite(za) || !isFinite(zb) || !isFinite(zc)) continue;
          triPos.push(
            a.x, (za - T.z0) * vex + 0.35, a.y,
            b.x, (zb - T.z0) * vex + 0.35, b.y,
            c.x, (zc - T.z0) * vex + 0.35, c.y
          );
        }
      }
      if (triPos.length) {
        const wg = new THREE.BufferGeometry();
        wg.setAttribute('position', new THREE.Float32BufferAttribute(triPos, 3));
        wg.computeVertexNormals();
        const wm = new THREE.Mesh(wg, waterMat);
        wm.renderOrder = 2;
        group3D.add(wm);
      }
    }

    // 3) Creek centerlines / filled channel ribbons — snapped to LiDAR thalweg so creeks sit inside the gully!
    if (state.hydro && lastHydroLines.length) {
      const linePos = [];
      const ribPos = [];
      for (const s of lastHydroLines) {
        const dense = [];
        for (let i = 0; i < s.coords.length - 1; i++) {
          const [e0, n0] = utm(s.coords[i][1], s.coords[i][0]);
          const [e1, n1] = utm(s.coords[i + 1][1], s.coords[i + 1][0]);
          if (Math.max(e0, e1) < T.x0 - 30 || Math.min(e0, e1) > T.x1 + 30 || Math.max(n0, n1) < T.y0 - 30 || Math.min(n0, n1) > T.y1 + 30) continue;
          const steps = Math.max(1, Math.min(40, Math.ceil(Math.hypot(e1 - e0, n1 - n0) / 8)));
          for (let k = 0; k < steps; k++) dense.push([e0 + (e1 - e0) * k / steps, n0 + (n1 - n0) * k / steps]);
          if (i === s.coords.length - 2) dense.push([e1, n1]);
        }
        if (dense.length < 2) continue;
        const snapped = snapCreekToThalweg(dense, T);
        const halfW = s.inter ? 1.2 : 2.6;
        for (let i = 0; i < snapped.length - 1; i++) {
          const [ae, an] = snapped[i], [be, bn] = snapped[i + 1];
          const za = heightAt(ae, an), zb = heightAt(be, bn);
          if (!isFinite(za) || !isFinite(zb)) continue;
          if (state.fillWater) {
            const dx = be - ae, dy = bn - an, len = Math.hypot(dx, dy);
            if (len < 0.1) continue;
            const nx = (-dy / len) * halfW, ny = (dx / len) * halfW;
            const ax0 = ae - nx - T.cx, az0 = T.cy - (an - ny);
            const ax1 = ae + nx - T.cx, az1 = T.cy - (an + ny);
            const bx0 = be - nx - T.cx, bz0 = T.cy - (bn - ny);
            const bx1 = be + nx - T.cx, bz1 = T.cy - (bn + ny);
            const ya = (za - T.z0) * vex + 0.35, yb = (zb - T.z0) * vex + 0.35;
            ribPos.push(ax0, ya, az0, ax1, ya, az1, bx1, yb, bz1, ax0, ya, az0, bx1, yb, bz1, bx0, yb, bz0);
          } else {
            linePos.push(ae - T.cx, (za - T.z0) * vex + 0.35, T.cy - an, be - T.cx, (zb - T.z0) * vex + 0.35, T.cy - bn);
          }
        }
      }
      if (ribPos.length) {
        const rg = new THREE.BufferGeometry();
        rg.setAttribute('position', new THREE.Float32BufferAttribute(ribPos, 3));
        rg.computeVertexNormals();
        const rm = new THREE.Mesh(rg, new THREE.MeshLambertMaterial({ color: 0x5c94b8, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false }));
        rm.renderOrder = 2;
        group3D.add(rm);
      }
      if (linePos.length) {
        const lg = new THREE.BufferGeometry();
        lg.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
        group3D.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x3a8fd6 })));
      }
    }
    if (kick) kick();
  }

  function sync3D(force = false) {
    if (!force && document.body.classList.contains('bigmap')) { dirty3D = true; return; }
    dirty3D = false;
    rebuild3D();
  }

  async function refresh() {
    if (!state.pipes && !state.hydro) {
      lastPipes = []; lastHydroLines = []; lastHydroPolys = [];
      state.pipeCount = state.hydroCount = 0; state.note = '';
      paint2D(); clear3D(); clearIdentify3D();
      return;
    }
    const gen = ++runGen;
    const b = map.getBounds();
    const w = b.getWest(), s = b.getSouth(), e = b.getEast(), n = b.getNorth();
    const z = map.getZoom();
    const inAB = inAlbertaBox(w, s, e, n);
    const inBC = inBcBox(w, s, e, n);
    if (!inAB && !inBC) {
      lastPipes = []; lastHydroLines = []; lastHydroPolys = [];
      state.pipeCount = state.hydroCount = 0;
      state.note = 'Pan over Alberta or BC to load public data';
      paint2D(); clear3D();
      return;
    }
    state.busy = true;
    state.note = '';
    const notes = [];
    try {
      const pipeBuckets = [], hydroLineBuckets = [], hydroPolyBuckets = [];
      const tasks = [];
      if (state.pipes) {
        if (z < 8) {
          notes.push('Zoom in (z ≥ 8) for pipelines');
        } else {
          if (inAB) {
            tasks.push((async () => {
              const pm = await getPMTiles();
              const maxZ = pmHeader?.maxZoom || 14;
              const tz = Math.min(maxZ, Math.max(8, Math.floor(z)));
              const coords = tileCoordsFor(w, s, e, n, tz).slice(0, 24);
              const tiles = await Promise.all(coords.map(([zz, x, y]) => fetchPipeTile(pm, zz, x, y)));
              if (gen !== runGen) return;
              pipeBuckets.push(...tiles.flat());
            })().catch(err => { notes.push('AB AER tiles unavailable'); console.warn('AB pipes:', err); }));
          }
          if (inBC) {
            if (z < 9) notes.push('Zoom in (z ≥ 9) for BCER pipelines');
            else {
              tasks.push((async () => {
                const bp = await fetchBcPipes(w, s, e, n);
                if (gen !== runGen) return;
                pipeBuckets.push(...bp);
              })().catch(err => { notes.push('BCER pipes unavailable'); console.warn('BC pipes:', err); }));
            }
          }
        }
      }

      if (state.hydro) {
        if (z < 10) {
          notes.push('Zoom in (z ≥ 10) for watercourses');
        } else {
          if (inAB) {
            tasks.push((async () => {
              const h = await fetchHydro(w, s, e, n);
              if (gen !== runGen) return;
              hydroLineBuckets.push(...h.lines);
              hydroPolyBuckets.push(...h.polys);
            })().catch(err => { notes.push('AB hydro unavailable'); console.warn('AB hydro:', err); }));
          }
          if (inBC) {
            tasks.push((async () => {
              const h = await fetchBcHydro(w, s, e, n);
              if (gen !== runGen) return;
              hydroLineBuckets.push(...h.lines);
              hydroPolyBuckets.push(...h.polys);
            })().catch(err => { notes.push('BC FWA unavailable'); console.warn('BC hydro:', err); }));
          }
        }
      }

      await Promise.all(tasks);
      if (gen !== runGen) return;
      lastPipes = pipeBuckets;
      lastHydroLines = hydroLineBuckets;
      lastHydroPolys = hydroPolyBuckets;
      state.hydroCount = lastHydroLines.length + lastHydroPolys.length;
      const ops = new Set();
      for (const p of lastPipes) if (p.props?.co) ops.add(p.props.co);
      state.operators = [...ops].sort();
      state.note = notes.join(' · ');
      paint2D();
      sync3D();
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

  // Point-to-segment distance in screen pixels for generous 14 px Identify hit-testing
  function distToPolylinePx(pt, coords) {
    let best = Infinity;
    let prev = null;
    for (let i = 0; i < coords.length; i++) {
      const cur = map.latLngToContainerPoint([coords[i][1], coords[i][0]]);
      if (prev) {
        const dx = cur.x - prev.x, dy = cur.y - prev.y;
        const l2 = dx * dx + dy * dy;
        let t = l2 > 0 ? ((pt.x - prev.x) * dx + (pt.y - prev.y) * dy) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(pt.x - (prev.x + t * dx), pt.y - (prev.y + t * dy));
        if (d < best) best = d;
      }
      prev = cur;
    }
    return best;
  }

  function pointInRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if (((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / (yj - yi + 1e-12) + xi)) inside = !inside;
    }
    return inside;
  }

  function clearIdentify() {
    hiGroup.clearLayers();
    map.closePopup();
  }

  function setIdentify(v) {
    idArmed = !!v;
    const c = map.getContainer?.();
    if (c) c.style.cursor = idArmed ? 'help' : '';
    if (!idArmed) hiGroup.clearLayers();
  }

  // Popup rows shared by the 2D map and the 3D game view
  function buildSections(pipeHits, waterHits, tolLabel) {
    const sections = [];
    for (const { p } of pipeHits.slice(0, 6)) {
      const pr = p.props || {};
      const col = pipeColorHex(pr);
      const lic = `${pr.lic || '?'}-${pr.line || '?'}`;
      const hdr = pr.src === 'BCER' ? `BCER Project ${esc(lic)}` : `AER Licence ${esc(lic)}`;
      const meta = [
        pr.co && `<b>Operator:</b> ${esc(pr.co)}`,
        pr.sub && `<b>${pr.src === 'BCER' ? 'Type' : 'Substance'}:</b> ${esc(pr.sub)}`,
        (pr.rawSt || pr.st) && `<b>Status:</b> ${esc(pr.rawSt || pr.st)}`,
        pr.od && `<b>OD:</b> ${esc(pr.od)} mm`,
        pr.maop && `<b>MAOP:</b> ${esc(pr.maop)} kPa`,
        pr.mat && `<b>Material:</b> ${esc(pr.mat)}`,
        pr.lenM && `<b>Length:</b> ${pr.lenM.toLocaleString()} m`,
      ].filter(Boolean).join('<br>');
      sections.push(`<div class="idItem"><div class="idHd"><i style="background:${col}"></i><b>${hdr}</b></div><div class="idMeta">${meta}</div></div>`);
    }
    for (const h of waterHits.slice(0, 4)) {
      const nm = h.kind === 'line' ? (h.s.name || 'Unnamed watercourse') : (h.poly.name || 'Unnamed waterbody');
      const ft = h.kind === 'line' ? (h.s.ftype || (h.s.inter ? 'Intermittent stream' : 'Watercourse')) : (h.poly.ftype || 'River / Lake');
      sections.push(`<div class="idItem"><div class="idHd"><i style="background:#3a8fd6"></i><b>${esc(nm)}</b></div><div class="idMeta">${esc(ft)}</div></div>`);
    }
    if (!sections.length) {
      const hint = (!state.pipes && !state.hydro) ? 'Turn on Pipelines or Watercourses in Layers first.' : `No pipeline or watercourse within ${tolLabel} of click.`;
      sections.push(`<div class="idEmpty">${hint}</div>`);
    }
    return sections;
  }

  // Point-to-polyline distance in UTM metres
  function distToPolylineM(E, N, pts) {
    let best = Infinity;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      let t = l2 > 0 ? ((E - ax) * dx + (N - ay) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(E - (ax + t * dx), N - (ay + t * dy));
      if (d < best) best = d;
    }
    return best;
  }

  function clearIdentify3D() {
    for (const o of [...hi3D.children]) { hi3D.remove(o); o.geometry?.dispose?.(); o.material?.dispose?.(); }
    kick?.();
  }

  // Drape a highlight polyline on the terrain, drawn on top (no depth test)
  function drapeHi(pts, color, lift) {
    const T = getT(); if (!T) return;
    const vex = getVex ? getVex() : 1;
    const pos = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [e0, n0] = pts[i], [e1, n1] = pts[i + 1];
      if (Math.max(e0, e1) < T.x0 || Math.min(e0, e1) > T.x1 || Math.max(n0, n1) < T.y0 || Math.min(n0, n1) > T.y1) continue;
      const steps = Math.max(1, Math.min(120, Math.ceil(Math.hypot(e1 - e0, n1 - n0) / 3)));
      for (let k = 0; k < steps; k++) {
        const ae = e0 + (e1 - e0) * k / steps, an = n0 + (n1 - n0) * k / steps;
        const be = e0 + (e1 - e0) * (k + 1) / steps, bn = n0 + (n1 - n0) * (k + 1) / steps;
        const za = heightAt(ae, an), zb = heightAt(be, bn);
        if (!isFinite(za) || !isFinite(zb)) continue;
        pos.push(ae - T.cx, (za - T.z0) * vex + lift, T.cy - an, be - T.cx, (zb - T.z0) * vex + lift, T.cy - bn);
      }
    }
    if (!pos.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const ln = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }));
    ln.renderOrder = 10;
    hi3D.add(ln);
  }

  // 3D game-view Identify: E/N is the ground point hit by the click ray, tolM the search radius in metres
  function identifyAtEN(E, N, tolM, latlng, extraInfo) {
    clearIdentify3D();
    const pipeHits = [], seenPipe = new Set();
    if (state.pipes) {
      for (const p of lastPipes) {
        if (!matchesFilter(p.props)) continue;
        const d = distToPolylineM(E, N, enOf(p));
        if (d <= tolM) {
          const k = `${p.props?.src || 'AER'}|${p.props?.lic || '?'}|${p.props?.line || '?'}`;
          if (!seenPipe.has(k)) { seenPipe.add(k); pipeHits.push({ d, p }); }
        }
      }
    }
    pipeHits.sort((a, b) => a.d - b.d);
    const waterHits = [], seenWater = new Set();
    if (state.hydro) {
      // creeks are snapped up to 24 m into the LiDAR gully in 3D, so allow a little extra reach
      const tolW = tolM + (state.fillWater ? 12 : 0);
      for (const s of lastHydroLines) {
        const d = distToPolylineM(E, N, enOf(s));
        if (d <= tolW) {
          const k = `L|${s.name || ''}|${s.ftype || ''}`;
          if (!seenWater.has(k)) { seenWater.add(k); waterHits.push({ d, kind: 'line', s }); }
        }
      }
      if (latlng) for (const poly of lastHydroPolys) {
        if (poly.rings[0] && pointInRing(latlng.lng, latlng.lat, poly.rings[0])) {
          const k = `P|${poly.name || ''}|${poly.ftype || ''}`;
          if (!seenWater.has(k)) { seenWater.add(k); waterHits.push({ d: 0, kind: 'poly', poly }); }
        }
      }
    }
    waterHits.sort((a, b) => a.d - b.d);

    for (const h of pipeHits.slice(0, 6)) drapeHi(enOf(h.p), 0xffd24a, 0.9);
    for (const h of waterHits.slice(0, 4)) {
      if (h.kind === 'line') drapeHi(enOf(h.s), 0x7ce8ff, 0.8);
      else for (const r of h.poly.rings) drapeHi(r.map(([lo, la]) => utm(la, lo)), 0x7ce8ff, 0.8);
    }
    kick?.();

    const sections = buildSections(pipeHits, waterHits, `${Math.round(tolM)} m`);
    const elevLine = extraInfo && isFinite(extraInfo.z) ? ` · Elev ${extraInfo.z.toFixed(1)} m${isFinite(extraInfo.slope) ? ` · ${extraInfo.slope.toFixed(1)}°` : ''}` : '';
    const llTxt = latlng ? `${latlng.lat.toFixed(5)}°, ${latlng.lng.toFixed(5)}° · ` : '';
    const foot = `<div class="idFoot">${llTxt}E ${E.toFixed(0)} N ${N.toFixed(0)}${elevLine}</div>`;
    return { count: pipeHits.length + waterHits.length, html: `<div class="idWrap">${sections.join('')}${foot}</div>` };
  }

  function identifyAt(latlng, extraInfo) {
    hiGroup.clearLayers();
    const pt = map.latLngToContainerPoint(latlng);
    const tol = 14;
    const pipeHits = [];
    const seenPipe = new Set();
    if (state.pipes) {
      for (const p of lastPipes) {
        if (!matchesFilter(p.props)) continue;
        const d = distToPolylinePx(pt, p.coords);
        if (d <= tol) {
          const k = `${p.props?.src || 'AER'}|${p.props?.lic || '?'}|${p.props?.line || '?'}`;
          if (!seenPipe.has(k)) { seenPipe.add(k); pipeHits.push({ d, p }); }
        }
      }
    }
    pipeHits.sort((a, b) => a.d - b.d);

    const waterHits = [];
    const seenWater = new Set();
    if (state.hydro) {
      for (const s of lastHydroLines) {
        const d = distToPolylinePx(pt, s.coords);
        if (d <= tol) {
          const k = `L|${s.name || ''}|${s.ftype || ''}`;
          if (!seenWater.has(k)) { seenWater.add(k); waterHits.push({ d, kind: 'line', s }); }
        }
      }
      for (const poly of lastHydroPolys) {
        if (poly.rings[0] && pointInRing(latlng.lng, latlng.lat, poly.rings[0])) {
          const k = `P|${poly.name || ''}|${poly.ftype || ''}`;
          if (!seenWater.has(k)) { seenWater.add(k); waterHits.push({ d: 0, kind: 'poly', poly }); }
        }
      }
    }
    waterHits.sort((a, b) => a.d - b.d);

    // Highlight matched features in bright gold
    for (const h of pipeHits.slice(0, 6)) {
      L.polyline(h.p.coords.map(([lo, la]) => [la, lo]), { pane: 'abPipePane', color: '#ffd24a', weight: 5, opacity: 0.95, interactive: false }).addTo(hiGroup);
    }
    for (const h of waterHits.slice(0, 4)) {
      if (h.kind === 'line') L.polyline(h.s.coords.map(([lo, la]) => [la, lo]), { pane: 'abHydroPane', color: '#7ce8ff', weight: 4.5, opacity: 0.95, interactive: false }).addTo(hiGroup);
      else L.polygon(h.poly.rings.map(r => r.map(([lo, la]) => [la, lo])), { pane: 'abHydroPane', color: '#7ce8ff', weight: 2.5, fillColor: '#7ce8ff', fillOpacity: 0.25, interactive: false }).addTo(hiGroup);
    }

    const [E, N] = utm(latlng.lat, latlng.lng);
    const sections = buildSections(pipeHits, waterHits, '14 px');
    const elevLine = extraInfo && isFinite(extraInfo.z) ? ` · Elev ${extraInfo.z.toFixed(1)} m${isFinite(extraInfo.slope) ? ` · ${extraInfo.slope.toFixed(1)}°` : ''}` : '';
    const foot = `<div class="idFoot">${latlng.lat.toFixed(5)}°, ${latlng.lng.toFixed(5)}° · E ${E.toFixed(0)} N ${N.toFixed(0)}${elevLine}</div>`;
    L.popup({ className: 'idPop', maxWidth: 320, closeButton: true })
      .setLatLng(latlng)
      .setContent(`<div class="idWrap">${sections.join('')}${foot}</div>`)
      .openOn(map);
    return pipeHits.length + waterHits.length;
  }

  return {
    state,
    setPipes(v) { state.pipes = !!v; refresh(); },
    setHydro(v) { state.hydro = !!v; refresh(); },
    setFillWater(v) { state.fillWater = !!v; paint2D(); sync3D(); },
    setFilter(st, sub, co) {
      if (st !== undefined) state.st = st;
      if (sub !== undefined) state.sub = sub;
      if (co !== undefined) state.co = co;
      paint2D(); sync3D();
    },
    get identifyArmed() { return idArmed; },
    setIdentify,
    toggleIdentify(force) { setIdentify(force !== undefined ? force : !idArmed); },
    identifyAt,
    identifyAtEN,
    clearIdentify,
    clearIdentify3D,
    onTerrain() { if (state.pipes || state.hydro) sync3D(true); },
    flush3D() { if (dirty3D) sync3D(true); },
    refresh,
  };
}
