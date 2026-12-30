// ======================================================================
//  Western Canada Public Infrastructure (src/ab-infra.js)
//  AER Pipelines (chunked PMTiles via Terraform's GitHub Pages archive)
//  + Government of Alberta Base Hydrography (watercourses + filled river/lake polygons)
//  + LiDAR Thalweg Snap (slides 3D creeks into the true LiDAR gully bottom)
//  Substance colors & water styling matched directly to Terraform.
// ======================================================================
import { SiteLine, lineBatch } from './site-geom.js?v=6';

const PIPELINES_MANIFEST = 'https://chromamaps.github.io/terraform/data/pipelines.json';
const AB_HYDRO = 'https://geospatial.alberta.ca/titan/rest/services/environment/base_water_feature/MapServer';
const BC_PIPES = 'https://geoweb-ags.bc-er.ca/arcgis/rest/services/PASR/PASR_PL_SEGMENT_LN/MapServer/0/query';
const BC_FWA = 'https://features.hillcrestgeo.ca/fwa/collections';

// AB/BC border: 120°W north of ~53.8°N, then the Continental Divide down to ~114.05°W at 49°N.
// Piecewise approximation + 0.3° margin, so Calgary / Grande Prairie views no longer fire BC queries.
const BC_BORDER = [[49, -114.06], [49.6, -114.7], [50.5, -115.4], [51.4, -116.3], [52.2, -117.4], [52.9, -118.4], [53.6, -119.8], [53.8, -120]];
const bcBorderLon = lat => {
  if (lat <= 49) return -114.06;
  if (lat >= 53.8) return -120;
  for (let i = 1; i < BC_BORDER.length; i++) {
    const [la1, lo1] = BC_BORDER[i];
    if (lat <= la1) { const [la0, lo0] = BC_BORDER[i - 1]; return lo0 + (lo1 - lo0) * (lat - la0) / (la1 - la0); }
  }
  return -120;
};
// westmost / eastmost border longitude across a latitude band (border is monotone west going north)
const borderW = (s, n) => bcBorderLon(Math.max(s, n)), borderE = (s, n) => bcBorderLon(Math.min(s, n));
const inAlbertaBox = (w, s, e, n) => !(e < -120.1 || w > -109.9 || n < 48.9 || s > 60.1) && e > borderW(s, n) - 0.3;
const inBcBox = (w, s, e, n) => !(e < -139.1 || w > -114.0 || n < 48.2 || s > 60.1) && w < borderE(s, n) + 0.3;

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

// The pipeline archive is read in a worker (lazy-spawned on first call, auto-terminated after 45 s idle).
function pipeReader() {
  let worker = null, broken = false, here = null, n = 0, idleT = 0;
  const jobs = new Map();
  const local = () => here ||= import('./pipe-tiles.js?v=5').then(m => m.pipeTiles(PIPELINES_MANIFEST));
  const stopW = () => { clearTimeout(idleT); idleT = 0; if (worker) { worker.terminate(); worker = null; } };
  if (typeof addEventListener === 'function') addEventListener('pagehide', e => { if (!e.persisted) stopW(); });
  const ensureW = () => {
    if (broken) return null;
    if (!worker) {
      try {
        worker = new Worker(new URL('./pipe-worker.js?v=5', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => {
          const j = jobs.get(data.id); jobs.delete(data.id);
          if (j) data.error ? j.fail(Error(data.error)) : j.done(data.out);
          if (!jobs.size) { clearTimeout(idleT); idleT = setTimeout(() => { if (!jobs.size) stopW(); }, 45000); }
        };
        worker.onerror = () => {
          broken = true; stopW();
          for (const j of jobs.values()) local().then(t => t[j.call](...j.args)).then(j.done, j.fail);
          jobs.clear();
        };
      } catch (err) { broken = true; worker = null; }
    }
    return worker;
  };
  return (call, ...args) => {
    clearTimeout(idleT); idleT = 0;
    const w = ensureW();
    if (!w) return local().then(t => t[call](...args));
    return new Promise((done, fail) => { jobs.set(++n, { done, fail, call, args }); w.postMessage({ id: n, manifest: PIPELINES_MANIFEST, call, args }); });
  };
}
// A line from a pipeline tile. Most are only drawn, so its coordinate pairs are made when something asks for them.
class TileLine {
  constructor(geom, props) { this.geom = geom; this.props = props; }
  get coords() { return this.geom.lonlat; }
}

export function createAlbertaInfra({ map, L, THREE, scene, utm, heightAt, pipeHeight = heightAt, esc, kick, getT, getINDEX = () => null, hasLocalLidarAt = null, getLidarRev = () => 0, getVex, ll, getSites = () => [], toolOn = () => false, siteParts, siteShape }) {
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
  const batch = lineBatch(L), lineGeoms = new WeakMap();
  const hiGroup = L.layerGroup().addTo(map);
  let idArmed = false;

  const pipes3D = new THREE.Group(), water3D = new THREE.Group(), channels3D = new THREE.Group();
  for (const g of [pipes3D, water3D, channels3D]) g.userData.land = true;
  scene.add(pipes3D);
  scene.add(water3D);
  scene.add(channels3D);
  // Identify highlight in the 3D scene (drawn over terrain so it is never hidden in a gully)
  const hi3D = new THREE.Group();
  hi3D.renderOrder = 10;
  scene.add(hi3D);
  let utmCache = new WeakMap();
  const enOf = f => {
    let a = utmCache.get(f);
    if (!a) { a = f.coords.map(([lo, la]) => utm(la, lo)); utmCache.set(f, a); }
    return a;
  };
  let bbCache = new WeakMap();
  const bbOf = f => {
    let b = bbCache.get(f);
    if (!b) {
      b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [E, N] of enOf(f)) { if (E < b[0]) b[0] = E; if (N < b[1]) b[1] = N; if (E > b[2]) b[2] = E; if (N > b[3]) b[3] = N; }
      bbCache.set(f, b);
    }
    return b;
  };
  let ringCache = new WeakMap();
  const ringsEN = poly => {
    let r = ringCache.get(poly);
    if (!r) { r = poly.rings.map(ring => ring.map(([lo, la]) => utm(la, lo))); ringCache.set(poly, r); }
    return r;
  };
  let snapCache = new WeakMap();
  let terrainGen = 0;   // bumped on every terrain change, so snapped creeks are redone on new heights
  const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  const state = {
    pipes: false,
    mbSource: 'both',
    mbVisible: false,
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

  let ask = null, archive = null;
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

  async function openPipes() {
    ask ||= pipeReader();
    return archive ||= ask('info').then(info => {
      // Start tile reads at once. These only fill the filter choices.
      ask('filters').then(f => {
        state.statuses = [...new Set([...state.statuses, ...f.statuses])].sort();
        state.substances = [...new Set([...state.substances, ...f.substances])].sort();
      }).catch(() => {});
      return info;
    }).catch(err => { archive = null; throw err; });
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
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      out.push([z, x, y]);
      if (out.length > 24) return out;
    }
    return out;
  }

  async function fetchPipeTile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (tileCache.has(key)) return tileCache.get(key);
    const p = ask('tile', z, x, y).then(({ flat, merc, rank, ends, props }) => {   // failures are not cached (see below)
      let a = 0;
      return ends.map((b, i) => {
        const g = new SiteLine('line', flat.subarray(a, b), rank.subarray(a / 2, b / 2), merc.subarray(a, b));
        a = b;
        return new TileLine(g, props[i]);
      });
    });
    p.catch(() => { if (tileCache.get(key) === p) tileCache.delete(key); });
    lruPut(tileCache, key, p, 96);
    return p;
  }

  // ---- Grid-cell loading -------------------------------------------------
  // Vector services are queried per fixed lat/lon cell, not per view box. Panning then reuses
  // cached cells instead of re-downloading the whole view, and each request stays under the
  // server's record cap. Failed or truncated-by-error cells are never cached.
  // Nested grids reduce overfetch for small terrain windows. Keep the
  // coarser grid when a subdivision would fan out into too many requests.
  function cellSize([w,s,e,n], base) {
    const count = side => (Math.ceil(e / side) - Math.floor(w / side)) *
      (Math.ceil(n / side) - Math.floor(s / side));
    const budget = Math.max(2, count(base));
    let size = base;
    for (let level = 0; level < 2; level++) {
      const half = size / 2;
      if (e - w > half || n - s > half || count(half) > budget) break;
      size = half;
    }
    return size;
  }
  function cellsFor(w, s, e, n, size, max = 24) {
    const out = [];
    const x0 = Math.floor(w / size), x1 = Math.max(x0, Math.ceil(e / size) - 1);
    const y0 = Math.floor(s / size), y1 = Math.max(y0, Math.ceil(n / size) - 1);
    // nearest-to-centre first, so the area in view fills in before the edges
    const cx = (w + e) / (2 * size) - 0.5, cy = (s + n) / (2 * size) - 0.5;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([x, y]);
    out.sort((p, q) => Math.hypot(p[0] - cx, p[1] - cy) - Math.hypot(q[0] - cx, q[1] - cy));
    return out.slice(0, max).map(([x, y]) => ({ key: `${size}|${x}|${y}`, bbox: [+(x * size).toFixed(4), +(y * size).toFixed(4), +((x + 1) * size).toFixed(4), +((y + 1) * size).toFixed(4)] }));
  }
  function cached(cache, key, max, make) {
    if (cache.has(key)) { const v = cache.get(key); lruPut(cache, key, v, max); return v; }
    const p = make().catch(err => { if (cache.get(key) === p) cache.delete(key); throw err; });
    lruPut(cache, key, p, max);
    return p;
  }
  async function getJSON(url, ms) {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    if (data.error) throw Error(data.error.message || "Map service error");
    return data;
  }
  // ArcGIS sets exceededTransferLimit (top level, or under properties for f=geojson)
  const arcTrunc = j => !!(j && (j.exceededTransferLimit || j.properties?.exceededTransferLimit));
  // Merge cells and drop the copies of features that cross a cell edge
  function mergeCells(results, pick, near) {
    const seen = new Set(), out = [];
    for (const r of results) for (const f of pick(r)) {
      if (!near(f)) continue;
      const k = f._id;
      if (k != null) { if (seen.has(k)) continue; seen.add(k); }
      out.push(f);
    }
    return out;
  }
  const featId = (f, tag) => (f.id != null ? `${tag}:${f.id}` : null);

  async function fetchHydroCell(bbox, id) {
    const env = bbox.join(',');
    const base = `${AB_HYDRO}/${id}/query?where=1%3D1&geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outSR=4326&outFields=OBJECTID,FEATURE_TYPE,NAME&orderByFields=OBJECTID&returnGeometry=true&geometryPrecision=5&f=geojson`;
    const lines = [], polys = [];
    // The service caps each answer. Dense cells need more than one page. Without a sort order its pages overlap
    // and miss features. Without OBJECTID features have no id, and one that crosses a cell edge is drawn twice.
    const found = [];
    let trunc = false;
    for (let page = 0; page < 5; page++) {
      let j;
      try {
        j = await getJSON(page ? `${base}&resultOffset=${found.length}` : base, 15000);
        if (!Array.isArray(j.features)) throw Error('Invalid AB water response');
      } catch (err) { if (!page) throw err; trunc = true; break; }   // keep the pages that arrived
      found.push(...j.features);
      trunc = arcTrunc(j);
      if (!trunc || !j.features.length) break;
    }
    for (const f of found) {
      const g = f.geometry; if (!g) continue;
      const name = f.properties?.NAME || '';
      const ftype = f.properties?.FEATURE_TYPE || '';
      const inter = /intermittent|indefinite|seasonal/i.test(ftype) || id === 77;
      const _id = featId(f, `ab${id}`);
      if (g.type === 'LineString' || g.type === 'MultiLineString') {
        const arr = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
        arr.forEach((coords, i) => { if (coords.length >= 2) lines.push({ coords, name, ftype, inter, _id: _id && `${_id}.${i}` }); });
      } else if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
        const arr = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
        arr.forEach((rings, i) => { if (rings[0] && rings[0].length >= 3) polys.push({ rings, name, ftype, _id: _id && `${_id}.${i}` }); });
      }
    }
    return { lines, polys, trunc };
  }

  function bcPipeFeats(j) {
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
      const _id = featId(f, 'bc') || `bc:${props.lic}-${props.line}`;
      const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      lines.forEach((coords, i) => { if (coords.length >= 2) out.push({ coords, props, _id: `${_id}.${i}` }); });
    }
    return out;
  }

  async function fetchBcPipeCell(bbox) {
    const env = bbox.join(',');
    const base = `${BC_PIPES}?where=1%3D1&geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outSR=4326&outFields=PROJECT_NUMBER,SEGMENT_NUMBER,LINE_TYPE_DESC,STATUS,PROPONENT,PHYSICAL_PIPE_LENGTH&returnGeometry=true&geometryPrecision=5&orderByFields=OBJECTID&f=geojson`;
    const out = [];
    let trunc = false;
    // up to 3 pages of 2000; dense NE BC (Montney) cells overflow a single page
    for (let page = 0; page < 3; page++) {
      let j;
      try { j = await getJSON(`${base}&resultOffset=${page * 2000}&resultRecordCount=2000`, 20000); }
      catch (err) { if (page === 0) throw err; trunc = true; break; }   // server without paging: keep page 1
      out.push(...bcPipeFeats(j));
      trunc = arcTrunc(j);
      if (!trunc) break;
    }
    return { feats: out, trunc };
  }

  async function fetchBcHydroCell(bbox, tag) {
    const stream = tag === 'fs', limit = stream ? 3000 : 500;
    const col = stream ? 'fwa_stream_networks_sp' : tag === 'fr' ? 'fwa_rivers_poly' : 'fwa_lakes_poly';
    const props = stream ? 'gnis_name,edge_type' : 'gnis_name_1,waterbody_type';
    const j = await getJSON(BC_FWA + '/whse_basemapping.' + col + '/items.json?bbox=' +
      bbox.join(',') + '&limit=' + limit + '&properties=' + props, 15000);
    if (!Array.isArray(j.features)) throw Error('Invalid BC water response');
    const lines = [], polys = [];
    if (stream) for (const f of j.features) {
      const g = f.geometry; if (!g) continue;
      const pr = f.properties || {};
      const name = pr.gnis_name || '';
      const inter = pr.edge_type === 1050;
      const ftype = inter ? 'Intermittent stream (BC FWA)' : 'Stream (BC FWA)';
      const _id = featId(f, 'fs');
      const arr = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      arr.forEach((coords, i) => { if (coords.length >= 2) lines.push({ coords, name, ftype, inter, _id: _id && `${_id}.${i}` }); });
    }
    else for (const f of j.features) {
      const g = f.geometry; if (!g) continue;
      const pr = f.properties || {};
      const name = pr.gnis_name_1 || '';
      const ftype = pr.waterbody_type === 'R' ? 'River (BC FWA)' : 'Lake (BC FWA)';
      const _id = featId(f, tag);
      const arr = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      arr.forEach((rings, i) => { if (rings[0] && rings[0].length >= 3) polys.push({ rings, name, ftype, _id: _id && `${_id}.${i}` }); });
    }
    return { lines, polys, trunc: j.features.length >= limit };
  }

  // Both provinces expose ArcGIS polylines. Keep layer IDs separate because
  // object IDs repeat across services, and keep all parts of multipart lines.
  const prairieCache = new Map();
  const skRoot = 'https://gis.saskatchewan.ca/arcgis/rest/services/';
  const skPipe = skRoot + 'Economy/Pipelines/MapServer/';
  const mbHydro = 'https://rdmaps.gov.mb.ca/arcgis/rest/services/MapGallery/MG_PETROLEUM_CLIENT/MapServer/21';
  const skFields = 'OBJECTID,LICENCENUMBER,SEGMENTNUMBER,OWNERNAME,SEGMENTSTATUS,SUBSTANCE';
  const textField = v => String(v ?? '').trim();
  function pipeTitle(pr) {
    if (pr.src === 'MBREF') return 'MB Reference · ' + esc(pr.name || 'Feature ' + pr.lic);
    if (pr.src === 'OSM') return 'OSM · ' + esc(pr.name || 'Way ' + pr.lic);
    const label = pr.src === 'BCER' ? 'BCER Project' : pr.src === 'SK' ? 'SK Pipeline' :
      pr.src === 'SKFL' ? 'SK Flowline' : 'AER Licence';
    return label + ' ' + esc(pr.lic || '?') + '-' + esc(pr.line || '?');
  }
  async function prairieCell(url, label, pipes, bbox) {
    const fields = pipes ? skFields : 'OBJECTID,NAMEEN,PERMANENCY';
    const j = await getJSON(url + '/query?where=1%3D1&geometry=' + bbox.join(',') +
      '&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outSR=4326&outFields=' +
      fields + '&returnGeometry=true&geometryPrecision=6&f=json', 15000);
    if (j.error || !Array.isArray(j.features)) throw Error(j.error?.message || 'Invalid ArcGIS response');
    const feats = [];
    for (const f of j.features) {
      const a = f.attributes;
      const rawSt = textField(a.SEGMENTSTATUS);
      const props = pipes && {
        src: label, lic: textField(a.LICENCENUMBER) || String(a.OBJECTID),
        line: textField(a.SEGMENTNUMBER), co: textField(a.OWNERNAME), rawSt,
        st: /^(active|operating|operational|in service|in operation)$/i.test(rawSt) ? 'Operating' : rawSt || 'Unknown',
        sub: textField(a.SUBSTANCE)
      };
      const inter = /intermittent|seasonal/i.test(String(a.PERMANENCY));
      const water = { name: textField(a.NAMEEN), inter,
        ftype: (inter ? 'Intermittent stream' : 'Watercourse') + ' (' + label + ')' };
      (f.geometry?.paths || []).forEach((coords, i) => {
        if (coords.length >= 2) feats.push({ coords, _id: label + ':' + a.OBJECTID + '.' + i,
          ...(pipes ? { props } : water) });
      });
    }
    return { feats, trunc: arcTrunc(j) };
  }

  // Manitoba Reference Pipeline, ArcGIS item 1759643598f24a9cb8144fdfe5d770a3.
  // Southern MB only. NAME is not necessarily an operator or licence number.
  const mbReference = 'https://services2.arcgis.com/QoeQkfdOG126FqSi/ArcGIS/rest/services/ReferencePipeline/FeatureServer/0';
  async function referencePipes(box) {
    const url = mbReference + '/query?where=1%3D1&geometry=' + box.join(',') +
      '&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outSR=4326' +
      '&outFields=OBJECTID,NAME,Substance&returnGeometry=true&geometryPrecision=6&f=json';
    const j = await getJSON(url, 15000);
    if (j.error || !Array.isArray(j.features)) throw Error(j.error?.message || 'Invalid MB response');
    const feats = [];
    for (const f of j.features) {
      const a = f.attributes;
      const props = { src: 'MBREF', lic: String(a.OBJECTID), name: textField(a.NAME),
        sub: textField(a.Substance), st: 'Unknown', co: '' };
      (f.geometry?.paths || []).forEach((coords, i) => {
        if (coords.length >= 2) feats.push({ coords, props, _id: 'mbref:' + props.lic + '.' + i });
      });
    }
    return { feats, trunc: arcTrunc(j) };
  }

  // Share in-flight requests across map refreshes. Retry just once for a
  // transient gateway/network failure, and only while this view is current.
  async function osmForView(box, gen) {
    const key = 'osm:' + box;
    const request = seconds => cached(prairieCache,key,180,()=>mbPipelines(box,seconds));
    try { return await request(12); }
    catch (err) {
      if (gen !== runGen || !(err?.name === 'TimeoutError' || err?.name === 'TypeError' ||
          /^HTTP (500|502|503|504)$/.test(err?.message))) throw err;
      await new Promise(resolve => setTimeout(resolve,1000));
      if (gen !== runGen) return [];
      return request(6);
    }
  }

  async function mbPipelines(box, seconds) {
    const [w,s,e,n] = box;
    const query = '[out:json][timeout:' + seconds + '];way["man_made"="pipeline"](' + [s,w,n,e].join(',') + ');out geom;';
    const j = await getJSON('https://overpass-api.de/api/interpreter?data=' + encodeURIComponent(query), (seconds+2)*1000);
    if (j.remark || !Array.isArray(j.elements)) throw Error(j.remark || 'Invalid Overpass response');
    const feats = [];
    for (const way of j.elements) {
      const t = way.tags || {};
      if (!way.geometry || way.geometry.length < 2) continue;
      const st = t.disused === 'yes' ? 'Disused' : t.abandoned === 'yes' ? 'Abandoned' : 'Unknown';
      feats.push({ _id: 'osm:' + way.id, coords: way.geometry.map(p => [p.lon, p.lat]),
        props: { src: 'OSM', lic: String(way.id), name: t.name || t.ref, co: t.operator || '',
          st, sub: (t.substance || '').replaceAll('_',' ') } });
    }
    return feats;
  }

  let statusChosen = false;
  function matchesFilter(pr) {
    if (state.st && String(pr?.st || '').toLowerCase() !== state.st.toLowerCase()) return false;
    if (state.sub && pr?.sub !== state.sub) return false;
    if (state.co && !String(pr?.co || '').toLowerCase().includes(state.co.toLowerCase())) return false;
    return true;
  }

  function formatPipePopup(pr) {
    const hdr = pipeTitle(pr);
    const rows = [
      pr.co && `<b>${pr.src === 'SK' || pr.src === 'SKFL' ? 'Owner' : 'Operator'}:</b> ${esc(pr.co)}`,
      pr.sub && `<b>${pr.src === 'BCER' ? 'Type' : 'Substance'}:</b> ${esc(pr.sub)}`,
      (pr.rawSt || pr.st) && `<b>Status:</b> ${esc(pr.rawSt || pr.st)}`,
      pr.od && `<b>OD:</b> ${esc(pr.od)} mm`,
      pr.maop && `<b>MAOP:</b> ${esc(pr.maop)} kPa`,
      pr.mat && `<b>Material:</b> ${esc(pr.mat)}`,
      pr.lenM && `<b>Length:</b> ${pr.lenM.toLocaleString()} m`,
    ].filter(Boolean);
    return `<div style="min-width:170px;line-height:1.4"><b>${hdr}</b><br>${rows.join('<br>')}</div>`;
  }

  // Coordinates ready for drawing, worked out once per feature
  const flatten = pairs => { const flat = new Float64Array(pairs.length * 2); pairs.forEach((c, i) => { flat[2 * i] = c[0]; flat[2 * i + 1] = c[1]; }); return flat; };
  function itemOf(f) {
    let item = lineGeoms.get(f);
    if (!item) lineGeoms.set(f, item = { f, parts: f.geom ? [f.geom] : f.rings ? f.rings.map(r => new SiteLine('poly', flatten(r))) : [new SiteLine('line', flatten(f.coords))] });
    return item;
  }
  let previousFill, paintedLines, paintedPolys, paintedHydro, paintedPipes, paintedIdx, paintedRev;
  function inLidarFrame(idx, lon, lat) {
    const b = idx.bounds;
    const [E, N] = utm(lat, lon);
    if (E < b.x0 - 2 || E > b.x1 + 2 || N < b.y0 - 2 || N > b.y1 + 2) return false;
    if (hasLocalLidarAt) {
      const h = hasLocalLidarAt(E, N);
      if (h !== null) return h;
    }
    for (let i = 0; i < idx.tiles.length; i++) {
      const t = idx.tiles[i];
      if (E >= t.x0 - 2 && E <= t.x1 + 2 && N >= t.y0 - 2 && N <= t.y1 + 2) return true;
    }
    return false;
  }
  // Binary-search exact crossing between an inside point and outside point along lon/lat segment
  function edgeCross(idx, a, b, aIn) {
    let lo = 0, hi = 1;
    for (let k = 0; k < 5; k++) {
      const mid = (lo + hi) * 0.5;
      const mIn = inLidarFrame(idx, a[0] + (b[0] - a[0]) * mid, a[1] + (b[1] - a[1]) * mid);
      if (mIn === aIn) lo = mid; else hi = mid;
    }
    const t = aIn ? lo : hi;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  function clipHydroToLidar(lines, polys, idx) {
    if (!idx?.tiles?.length || !utm) return { lines, polys };
    const outLines = [];
    for (const s of lines) {
      const pts = s.coords;
      if (!pts || pts.length < 2) continue;
      let run = null;
      let prev = pts[0], prevIn = inLidarFrame(idx, prev[0], prev[1]);
      if (prevIn) run = [prev];
      for (let i = 1; i < pts.length; i++) {
        const cur = pts[i], curIn = inLidarFrame(idx, cur[0], cur[1]);
        if (prevIn && curIn) {
          // Guard against long straight segments bridging across a corridor U-bend NoData gap
          if (Math.abs(cur[0] - prev[0]) + Math.abs(cur[1] - prev[1]) > 0.001) {
            const mx = (prev[0] + cur[0]) * 0.5, my = (prev[1] + cur[1]) * 0.5;
            if (!inLidarFrame(idx, mx, my)) {
              const mid = [mx, my];
              run.push(edgeCross(idx, prev, mid, true));
              if (run.length >= 2) outLines.push({ ...s, coords: run });
              run = [edgeCross(idx, mid, cur, false), cur];
              prev = cur; prevIn = curIn; continue;
            }
          }
          run.push(cur);
        } else if (prevIn && !curIn) {
          run.push(edgeCross(idx, prev, cur, true));
          if (run.length >= 2) outLines.push({ ...s, coords: run });
          run = null;
        } else if (!prevIn && curIn) {
          run = [edgeCross(idx, prev, cur, false), cur];
        } else if (Math.abs(cur[0] - prev[0]) + Math.abs(cur[1] - prev[1]) > 0.0005) {
          // Both endpoints outside, check midpoint in case a long segment crosses a narrow corridor
          const mx = (prev[0] + cur[0]) * 0.5, my = (prev[1] + cur[1]) * 0.5;
          if (inLidarFrame(idx, mx, my)) {
            const mid = [mx, my];
            outLines.push({ ...s, coords: [edgeCross(idx, prev, mid, false), mid, edgeCross(idx, mid, cur, true)] });
          }
        }
        prev = cur; prevIn = curIn;
      }
      if (run && run.length >= 2) outLines.push({ ...s, coords: run });
    }
    const outPolys = polys.filter(p => p.rings?.some(r => r.some(pt => inLidarFrame(idx, pt[0], pt[1]))));
    return { lines: outLines, polys: outPolys };
  }
  function paint2D() {
    const curIdx = getINDEX(), curRev = getLidarRev();
    if (paintedHydro !== state.hydro || previousFill !== state.fillWater ||
        paintedLines !== lastHydroLines || paintedPolys !== lastHydroPolys || paintedIdx !== curIdx || paintedRev !== curRev) {
      drawWater();
      paintedHydro = state.hydro;
      paintedLines = lastHydroLines;
      paintedPolys = lastHydroPolys;
      paintedIdx = curIdx;
      paintedRev = curRev;
    }
    if (!paintedPipes || paintedPipes.data !== lastPipes || paintedPipes.on !== state.pipes ||
        paintedStatus !== state.st || paintedPipes.sub !== state.sub || paintedPipes.co !== state.co) {
      drawPipes();
      paintedStatus = state.st;
      paintedPipes = {data: lastPipes, on: state.pipes, sub: state.sub, co: state.co};
    }
  }

  // One batch per look. Water: shapes below, then streams, then intermittent streams.
  const waterTip = f => esc(f.name || f.ftype || 'Water');
  const water = [
    batch({ renderer: hydroRenderer, pane: 'abHydroPane', color: '#3a8fd6', weight: 1.2, opacity: 0.75, fill: true, fillColor: '#4a8eb8', fillOpacity: 0.45 }, waterTip),
    batch({ renderer: hydroRenderer, pane: 'abHydroPane', color: '#3a8fd6', weight: 3, opacity: 0.9 }, waterTip),
    batch({ renderer: hydroRenderer, pane: 'abHydroPane', color: '#68b5e8', weight: 1.4, opacity: 0.7, dashArray: '4 4' }, waterTip),
  ];
  for (const b of water) hydroGroup.addLayer(b);
  function drawWater() {
    if (previousFill !== state.fillWater) water[1].setStyle({ weight: state.fillWater ? 3 : 2 });
    previousFill = state.fillWater;
    const clipped = state.hydro ? clipHydroToLidar(lastHydroLines, lastHydroPolys, getINDEX()) : { lines: [], polys: [] };
    water[0].setItems(state.hydro && state.fillWater ? clipped.polys.map(itemOf) : []);
    water[1].setItems(clipped.lines.filter(s => !s.inter).map(itemOf));
    water[2].setItems(clipped.lines.filter(s => s.inter).map(itemOf));
    const any = state.hydro && (clipped.lines.length || clipped.polys.length);
    if (any && !map.hasLayer(hydroGroup)) hydroGroup.addTo(map);
    else if (!any && map.hasLayer(hydroGroup)) map.removeLayer(hydroGroup);
  }

  const pipeBatches = new Map();
  const pipeTip = ({ props: pr = {} }) => `<b>${pipeTitle(pr)}</b> · ${esc(pr.sub || 'Pipeline')}${pr.co ? `<br><span style="opacity:.75">${esc(pr.co)}</span>` : ''}`;
  function drawPipes() {
    const looks = new Map();
    state.pipeCount = 0;
    if (state.pipes) for (const p of lastPipes) {
      if (!matchesFilter(p.props)) continue;
      state.pipeCount++;
      const live = !p.props?.st || /operat/i.test(p.props.st), key = pipeColorHex(p.props) + (live ? '' : ' off');
      (looks.get(key) || looks.set(key, []).get(key)).push(itemOf(p));
    }
    for (const key of looks.keys()) if (!pipeBatches.has(key)) {
      const live = !key.endsWith(' off');
      const b = batch({ renderer: pipeRenderer, pane: 'abPipePane', color: key.slice(0, 7), weight: live ? 2.6 : 1.7, opacity: live ? 0.92 : 0.52, dashArray: live ? null : '5 4' }, pipeTip);
      b.on('click', e => { if (!b.hit || toolOn()) return; L.DomEvent.stop(e); L.popup().setLatLng(e.latlng).setContent(formatPipePopup(b.hit.f.props || {})).openOn(map); });      // with a map tool on, the click goes on to the map
      pipeBatches.set(key, b); pipeGroup.addLayer(b);
    }
    for (const [key, b] of pipeBatches) b.setItems(looks.get(key) || []);
    if (looks.size && !map.hasLayer(pipeGroup)) pipeGroup.addTo(map);
    else if (!looks.size && map.hasLayer(pipeGroup)) map.removeLayer(pipeGroup);
    if (looks.size) for (const [key, b] of pipeBatches) if (!key.endsWith(' off')) b.bringToFront();
  }

  // Keep draped vertices for changes to filters on the same terrain.
  let draped = new WeakMap();
  let rendered = null;
  function clear3D() {
    rendered = null;
    wetCells.clear(); lakes.length = 0;
    draped = new WeakMap();
    snapCache = new WeakMap();
    disposeGroup(pipes3D);
    disposeGroup(water3D);
    disposeGroup(channels3D);
  }
  function disposeGroup(group3D) {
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
        if (d === 0) continue; // centre already sampled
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

  // The triangles of a lake or river depend only on its outline, so make them once. New terrain only moves their heights.
  let triCache = new WeakMap(), triWorker = null, triSeq = 0;
  const triJobs = new Map();
  const BIG_LAKE = 1500;                         // points: about 10 ms of work
  function trianglesOf(poly) {
    let t = triCache.get(poly);
    if (t) return t.faces ? t : null;
    const rings = ringsEN(poly).map(r => {
      const a = r[0], b = r[r.length - 1];
      return r.length > 2 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.01 ? r.slice(0, -1) : r;
    }).filter((r, i) => !i || r.length >= 3);
    t = { all: rings.flat(), sizes: rings.map(r => r.length), faces: null };
    triCache.set(poly, t);
    if (t.sizes[0] < 3) t.faces = [];
    else if (t.all.length < BIG_LAKE || !sendTriangles(t)) triangulateHere(t);
    return t.faces ? t : null;
  }
  // Coordinates from the outline's first point, y down as in the scene.
  const triLocal = t => t.all.map(([E, N]) => [E - t.all[0][0], t.all[0][1] - N]);
  function triangulateHere(t) {
    let k = 0;
    const pts = triLocal(t).map(([x, y]) => new THREE.Vector2(x, y));
    const [outer, ...holes] = t.sizes.map(n => pts.slice(k, k += n));
    t.faces = THREE.ShapeUtils.triangulateShape(outer, holes).flat();
  }
  let triIdleT = 0;
  const stopTriW = () => { clearTimeout(triIdleT); triIdleT = 0; if (triWorker && triWorker !== false) { triWorker.terminate(); triWorker = null; } };
  addEventListener('pagehide', e => { if (!e.persisted) stopTriW(); });
  function sendTriangles(t) {
    if (triWorker === false) return false;
    const done = () => { dirty3D = true; retriangulated = true; sync3D(); };
    clearTimeout(triIdleT); triIdleT = 0;
    try {
      if (!triWorker) {
        triWorker = new Worker(new URL('./tri-worker.js', import.meta.url), { type: 'module' });
        triWorker.onmessage = ({ data }) => {
          const job = triJobs.get(data.id);
          triJobs.delete(data.id);
          if (!job) return;
          if (data.error) triangulateHere(job); else job.faces = data.faces;
          done();
          if (!triJobs.size) { clearTimeout(triIdleT); triIdleT = setTimeout(() => { if (!triJobs.size) stopTriW(); }, 45000); }
        };
        triWorker.onerror = () => {              // no worker here (offline, old browser): do it on the page
          stopTriW(); triWorker = false;
          for (const job of triJobs.values()) triangulateHere(job);
          triJobs.clear();
          done();
        };
      }
      triJobs.set(++triSeq, t);
      const xy = Float64Array.from(triLocal(t).flat());
      triWorker.postMessage({ id: triSeq, xy, sizes: t.sizes }, [xy.buffer]);
      return true;
    } catch (err) { triJobs.delete(triSeq); triWorker = false; return false; }
  }
  let retriangulated = false;
  // Check only the walker's local 32 m bin against draped channel segments.
  const wetCells = new Map(), lakes = [];
  function addWet(ax, ay, bx, by, width, za, zb) {
    const dx = bx-ax, dy = by-ay, len2 = dx*dx+dy*dy;
    if (len2 < .01) return;
    const seg = {ax,ay,dx,dy,len2,width,za,zb};
    for (let x = Math.floor((Math.min(ax,bx)-width)/32); x <= Math.floor((Math.max(ax,bx)+width)/32); x++)
      for (let y = Math.floor((Math.min(ay,by)-width)/32); y <= Math.floor((Math.max(ay,by)+width)/32); y++) {
        const key = x+','+y;
        if (!wetCells.has(key)) wetCells.set(key, []);
        wetCells.get(key).push(seg);
      }
  }
  function waterHeight(E,N) {
    if (!state.hydro || !rendered) return NaN;
    const floor = heightAt(E,N);
    if (!Number.isFinite(floor)) return NaN;
    const bucket = wetCells.get(Math.floor(E/32)+','+Math.floor(N/32));
    if (bucket) for (const s of bucket) {
      const x = E-s.ax, y = N-s.ay;
      const t = Math.max(0,Math.min(1,(x*s.dx+y*s.dy)/s.len2));
      if ((x-t*s.dx)**2+(y-t*s.dy)**2 <= s.width**2)
        return Math.max(floor,s.za+t*(s.zb-s.za));
    }
    for (const lake of lakes) {
      if (E < lake.minE || E > lake.maxE || N < lake.minN || N > lake.maxN) continue;
      if (pointInRing(E,N,lake.rings[0]) && !lake.rings.some((r,i) => i && pointInRing(E,N,r))) return floor;
    }
    return NaN;
  }
  function rebuild3D() {
    const T = getT();
    if (!T || (!state.pipes && !state.hydro)) { clear3D(); return; }
    const vex = getVex ? getVex() : 1;
    const r = rendered;
    const terrainChanged = !r || r.T !== T || r.gen !== terrainGen || r.vex !== vex;
    if (terrainChanged) {
      draped = new WeakMap();
      if (!r || r.T !== T || r.gen !== terrainGen) snapCache = new WeakMap();
    }
    const redoPipes = terrainChanged || r.pipes !== state.pipes || r.features !== lastPipes ||
      r.st !== state.st || r.sub !== state.sub || r.co !== state.co;
    const waterChanged = terrainChanged || r.hydro !== state.hydro || r.fill !== state.fillWater;
    const redoChannels = waterChanged || r.lines !== lastHydroLines;
    const redoPolys = waterChanged || r.polys !== lastHydroPolys || retriangulated;
    if (!redoPipes && !redoChannels && !redoPolys) return;
    if (redoPipes) disposeGroup(pipes3D);
    if (redoChannels) { disposeGroup(channels3D); wetCells.clear(); }
    if (redoPolys) { disposeGroup(water3D); lakes.length = 0; retriangulated = false; }
    const visPipes = redoPipes && state.pipes ? lastPipes.filter(p => matchesFilter(p.props)) : [];

    // 1) Drape pipelines on 3D ground (0.45 m above terrain)
    if (visPipes.length) {
      const batches = [];
      let total = 0;
      const cTmp = new THREE.Color(), white = new THREE.Color(0xffffff);
      for (const p of visPipes) {
        const bb = bbOf(p);
        if (bb[2] < T.x0 || bb[0] > T.x1 || bb[3] < T.y0 || bb[1] > T.y1) continue;
        const live = !p.props?.st || /operat/i.test(p.props.st);
        cTmp.setHex(pipeColorInt(p.props));
        if (!live) cTmp.lerp(white, 0.5);
        let coords = draped.get(p);
        if (!coords) {
          const positions = [];
          const en = enOf(p);
          for (let i = 0; i < en.length - 1; i++) {
            const [e0, n0] = en[i];
            const [e1, n1] = en[i + 1];
            if (Math.max(e0, e1) < T.x0 || Math.min(e0, e1) > T.x1 || Math.max(n0, n1) < T.y0 || Math.min(n0, n1) > T.y1) continue;
            const steps = Math.max(1, Math.min(8192, Math.ceil(Math.hypot(e1 - e0, n1 - n0) / Math.min(3, Math.max(1, T.cell)))));
            let prevZ = pipeHeight(e0, n0);
            for (let k = 0; k < steps; k++) {
              const ae = e0 + (e1 - e0) * k / steps, an = n0 + (n1 - n0) * k / steps;
              const be = e0 + (e1 - e0) * (k + 1) / steps, bn = n0 + (n1 - n0) * (k + 1) / steps;
              const za = prevZ, zb = pipeHeight(be, bn);
              prevZ = zb;
              if (!isFinite(za) || !isFinite(zb)) continue;
              positions.push(ae - T.cx, (za - T.z0) * vex + 0.45, T.cy - an, be - T.cx, (zb - T.z0) * vex + 0.45, T.cy - bn);
            }
          }
          coords = new Float32Array(positions);
          draped.set(p, coords);
        }
        if (!coords.length) continue;
        batches.push({ coords, r: cTmp.r, g: cTmp.g, b: cTmp.b });
        total += coords.length;
      }
      if (total) {
        // Write packed arrays once. BufferAttribute keeps the supplied arrays.
        const pos = new Float32Array(total), col = new Float32Array(total);
        let offset = 0;
        for (const batch of batches) {
          pos.set(batch.coords, offset);
          const end = offset + batch.coords.length;
          while (offset < end) {
            col[offset++] = batch.r;
            col[offset++] = batch.g;
            col[offset++] = batch.b;
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        pipes3D.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true })));
      }
    }

    // 2) Filled 3D river/lake water polygons (matched to Terraform water look)
    if (redoPolys && state.hydro && state.fillWater && lastHydroPolys.length) {
      const triPos = [];
      for (const poly of lastHydroPolys) {
        const outer = poly.rings[0];
        if (!outer || outer.length < 3) continue;
        let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
        const outerEN = ringsEN(poly)[0];
        for (let i = 0; i < outer.length; i++) {
          const [E, N] = outerEN[i];
          if (E < minE) minE = E; if (E > maxE) maxE = E;
          if (N < minN) minN = N; if (N > maxN) maxN = N;
        }
        if (maxE < T.x0 || minE > T.x1 || maxN < T.y0 || minN > T.y1) continue;
        lakes.push({minE,maxE,minN,maxN,rings:ringsEN(poly)});
        const tri = trianglesOf(poly);
        if (!tri) continue;                      // still being made in the worker, which then calls sync3D
        const { all, faces } = tri;
        const heights = all.map(([E, N]) => heightAt(E, N));
        for (let f = 0; f < faces.length; f += 3) {
          const ia = faces[f], ib = faces[f + 1], ic = faces[f + 2];
          const za = heights[ia], zb = heights[ib], zc = heights[ic];
          if (!isFinite(za) || !isFinite(zb) || !isFinite(zc)) continue;
          const a = all[ia], b = all[ib], c = all[ic];
          triPos.push(
            a[0] - T.cx, (za - T.z0) * vex + 0.35, T.cy - a[1],
            b[0] - T.cx, (zb - T.z0) * vex + 0.35, T.cy - b[1],
            c[0] - T.cx, (zc - T.z0) * vex + 0.35, T.cy - c[1]
          );
        }
      }
      if (triPos.length) {
        const wg = new THREE.BufferGeometry();
        wg.setAttribute('position', new THREE.Float32BufferAttribute(triPos, 3));
        wg.computeVertexNormals();
        const waterMat = new THREE.MeshLambertMaterial({ color: 0x5c94b8, transparent: true, opacity: 0.76, side: THREE.DoubleSide, depthWrite: false });
        const wm = new THREE.Mesh(wg, waterMat);
        wm.renderOrder = 2;
        water3D.add(wm);
      }
    }

    // 3) Creek centerlines / filled channel ribbons — snapped to LiDAR thalweg so creeks sit inside the gully!
    if (redoChannels && state.hydro && lastHydroLines.length) {
      const linePos = [];
      const ribPos = [];
      for (const s of lastHydroLines) {
        const bb = bbOf(s);
        if (bb[2] < T.x0 - 30 || bb[0] > T.x1 + 30 || bb[3] < T.y0 - 30 || bb[1] > T.y1 + 30) continue;
        // thalweg snap is ~25 height samples per vertex: keep it per creek until the terrain changes
        let sc = snapCache.get(s);
        if (!sc || sc.T !== T || sc.gen !== terrainGen) {
          const en = enOf(s), runs = [];
          let dense = null;
          for (let i = 0; i < en.length - 1; i++) {
            const [e0, n0] = en[i];
            const [e1, n1] = en[i + 1];
            if (Math.max(e0, e1) < T.x0 - 30 || Math.min(e0, e1) > T.x1 + 30 || Math.max(n0, n1) < T.y0 - 30 || Math.min(n0, n1) > T.y1 + 30) { dense = null; continue; }
            if (!dense) { dense = [[e0,n0]]; runs.push(dense); }
            const steps = Math.max(1, Math.min(40, Math.ceil(Math.hypot(e1 - e0, n1 - n0) / 8)));
            for (let k = 1; k < steps; k++) dense.push([e0 + (e1 - e0) * k / steps, n0 + (n1 - n0) * k / steps]);
            dense.push([e1, n1]);
          }
          const snapped = [];
          for (const run of runs) {
            if (snapped.length) snapped.push([NaN,NaN]);
            for (const p of snapCreekToThalweg(run,T)) snapped.push(p);
          }
          sc = { T, gen: terrainGen, snapped: snapped.length ? snapped : null };
          snapCache.set(s, sc);
        }
        if (!sc.snapped) continue;
        const snapped = sc.snapped;
        const halfW = s.inter ? 1.2 : 2.6;
        const heights = sc.heights ??= snapped.map(([e, n]) => Number.isFinite(e) ? heightAt(e, n) : NaN);
        for (let i = 0; i < snapped.length - 1; i++) {
          const [ae, an] = snapped[i], [be, bn] = snapped[i + 1];
          const za = heights[i], zb = heights[i + 1];
          if (!isFinite(za) || !isFinite(zb)) continue;
          addWet(ae, an, be, bn, halfW, za, zb);
          if (!state.fillWater) {
            linePos.push(ae - T.cx, (za - T.z0) * vex + 0.35, T.cy - an, be - T.cx, (zb - T.z0) * vex + 0.35, T.cy - bn);
          }
        }
        if (state.fillWater) {
          // Split into contiguous valid runs, lightly Chaikin-smooth bends, and build a seamless mitered ribbon (no gaps or double-alpha overlaps)
          let run = [];
          const flushRun = () => {
            // Deduplicate consecutive near-identical vertices so every miter tangent is well-defined (no pinched bends)
            const dedup = [];
            for (let k = 0; k < run.length; k++) {
              const p = run[k], prev = dedup[dedup.length - 1];
              if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= 0.15) dedup.push(p);
            }
            if (dedup.length < 2) { run = []; return; }
            let pts = dedup;
            if (pts.length >= 3) {
              const sm = [pts[0]];
              for (let k = 0; k < pts.length - 1; k++) {
                const a = pts[k], b = pts[k + 1];
                if (k > 0) sm.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25, a[2] * 0.75 + b[2] * 0.25]);
                if (k < pts.length - 2) sm.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75, a[2] * 0.25 + b[2] * 0.75]);
              }
              sm.push(pts[pts.length - 1]);
              pts = sm;
            }
            const m = pts.length;
            const Lx = new Float32Array(m), Lz = new Float32Array(m), Rx = new Float32Array(m), Rz = new Float32Array(m), Ys = new Float32Array(m);
            for (let k = 0; k < m; k++) {
              const p = pts[k];
              let dx1 = 0, dy1 = 0, dx2 = 0, dy2 = 0;
              if (k > 0) {
                const d = Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1]);
                if (d > 1e-4) { dx1 = (p[0] - pts[k - 1][0]) / d; dy1 = (p[1] - pts[k - 1][1]) / d; }
              }
              if (k < m - 1) {
                const d = Math.hypot(pts[k + 1][0] - p[0], pts[k + 1][1] - p[1]);
                if (d > 1e-4) { dx2 = (pts[k + 1][0] - p[0]) / d; dy2 = (pts[k + 1][1] - p[1]) / d; }
              }
              let nx, ny;
              if (k === 0) { nx = -dy2; ny = dx2; }
              else if (k === m - 1) { nx = -dy1; ny = dx1; }
              else {
                const tx = dx1 + dx2, ty = dy1 + dy2, tl = Math.hypot(tx, ty);
                if (tl > 1e-4) {
                  nx = -ty / tl; ny = tx / tl;
                  const dot = nx * (-dy1) + ny * dx1;
                  const scale = 1 / Math.max(0.68, Math.abs(dot));
                  nx *= scale; ny *= scale;
                } else { nx = -dy1; ny = dx1; }
              }
              const e = p[0], n = p[1], z = p[2];
              const wx = nx * halfW, wy = ny * halfW;
              Lx[k] = e - wx - T.cx; Lz[k] = T.cy - (n - wy);
              Rx[k] = e + wx - T.cx; Rz[k] = T.cy - (n + wy);
              Ys[k] = (z - T.z0) * vex + 0.35;
            }
            for (let k = 0; k < m - 1; k++) {
              const ya = Ys[k], yb = Ys[k + 1];
              ribPos.push(
                Lx[k], ya, Lz[k], Rx[k], ya, Rz[k], Rx[k + 1], yb, Rz[k + 1],
                Lx[k], ya, Lz[k], Rx[k + 1], yb, Rz[k + 1], Lx[k + 1], yb, Lz[k + 1]
              );
            }
            run = [];
          };
          for (let i = 0; i < snapped.length; i++) {
            const z = heights[i];
            if (isFinite(z)) run.push([snapped[i][0], snapped[i][1], z]);
            else flushRun();
          }
          flushRun();
        }
      }
      if (ribPos.length) {
        const rg = new THREE.BufferGeometry();
        rg.setAttribute('position', new THREE.Float32BufferAttribute(ribPos, 3));
        rg.computeVertexNormals();
        const rm = new THREE.Mesh(rg, new THREE.MeshLambertMaterial({ color: 0x5c94b8, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false }));
        rm.renderOrder = 2;
        channels3D.add(rm);
      }
      if (linePos.length) {
        const lg = new THREE.BufferGeometry();
        lg.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
        channels3D.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x3a8fd6 })));
      }
    }
    rendered = { T, gen: terrainGen, vex, pipes: state.pipes, hydro: state.hydro,
      st: state.st, sub: state.sub, co: state.co, fill: state.fillWater,
      features: lastPipes, lines: lastHydroLines, polys: lastHydroPolys };
    if (kick) kick();
  }

  function sync3D(force = false) {
    if (!force && document.body.classList.contains('bigmap')) { dirty3D = true; return; }
    dirty3D = false;
    rebuild3D();
  }

  // Compute geographic bounds once per cached feature. Keep a margin for
  // smooth panning and Identify, but avoid projecting entire off-screen cells.
  const geoBounds = new WeakMap();
  function intersects(f, w, s, e, n) {
    let b = f.geom ? f.geom.box : geoBounds.get(f);
    if (!b) {
      b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const p of f.coords || f.rings?.[0] || []) {
        if (p[0] < b[0]) b[0] = p[0];
        if (p[1] < b[1]) b[1] = p[1];
        if (p[0] > b[2]) b[2] = p[0];
        if (p[1] > b[3]) b[3] = p[1];
      }
      geoBounds.set(f, b);
    }
    return b[0] <= e && b[2] >= w && b[1] <= n && b[3] >= s;
  }

  // Sources finish independently. Keep the previous visible subset for
  // pending requests so one slow service cannot blank out its neighbours.
  let sources = new Map();
  function applySources(next, notes) {
    const pipes = [], lines = [], polys = [];
    for (const part of next.values()) {
      for (const f of part.pipes) pipes.push(f);
      for (const f of part.lines) lines.push(f);
      for (const f of part.polys) polys.push(f);
    }
    state.note = [...new Set(notes)].join(' · ');
    const pipeChange = !sameList(lastPipes, pipes);
    const lineChange = !sameList(lastHydroLines, lines);
    const polyChange = !sameList(lastHydroPolys, polys);
    if (pipeChange) {
      lastPipes = pipes;
      const statuses = new Set(state.statuses), substances = new Set(state.substances), ops = new Set();
      for (const {props} of pipes) {
        if (props?.st) statuses.add(props.st);
        if (props?.sub) substances.add(props.sub);
        if (props?.co) ops.add(props.co);
      }
      state.statuses = [...statuses].sort();
      state.substances = [...substances].sort();
      state.operators = [...ops].sort();
    }
    if (lineChange) lastHydroLines = lines;
    if (polyChange) lastHydroPolys = polys;
    state.hydroCount = lines.length + polys.length;
    if (pipeChange || lineChange || polyChange || paintedStatus !== state.st) {
      paint2D();
      sync3D();
    } else if (dirty3D) sync3D();
  }
  let paintedStatus;
  let queryArea;
  async function refresh() {
    clearTimeout(updateTimer);
    const gen = ++runGen;
    state.busy = false;
    if (!state.pipes && !state.hydro) {
      sources.clear(); state.operators = [];
      lastPipes = []; lastHydroLines = []; lastHydroPolys = [];
      state.pipeCount = state.hydroCount = 0; state.note = '';
      paint2D(); clear3D(); clearIdentify3D();
      return;
    }
    let w, s, e, n, z;
    const T3 = getT();
    if (T3 && ll && !document.body.classList.contains('bigmap')) {
      // 3D game view: load only the terrain square (+500 m), whatever the mini-map zoom is
      queryArea = [T3.x0,T3.y0,T3.x1,T3.y1].join('/');
      const pad = 500;
      const c = [ll(T3.x0 - pad, T3.y0 - pad), ll(T3.x1 + pad, T3.y0 - pad), ll(T3.x0 - pad, T3.y1 + pad), ll(T3.x1 + pad, T3.y1 + pad)];
      s = Math.min(...c.map(p => p[0])); n = Math.max(...c.map(p => p[0]));
      w = Math.min(...c.map(p => p[1])); e = Math.max(...c.map(p => p[1]));
      z = 14; // Independent of mini-map zoom.
    } else {
      const b = map.getBounds();
      w = b.getWest(); s = b.getSouth(); e = b.getEast(); n = b.getNorth();
      z = map.getZoom();
    }
    const inAB = inAlbertaBox(w, s, e, n);
    const inBC = inBcBox(w, s, e, n);
    const clip = (west, east) => e > west && w < east && n > 49 && s < 60
      ? [Math.max(west,w), Math.max(49,s), Math.min(east,e), Math.min(60,n)] : null;
    const sk = clip(-110.01, -101.35);
    const mb = clip(-102.01, -88.9);
    state.mbVisible = !!mb;
    // Do not hide unknown statuses behind the AB default. Respect manual selections.
    if (!statusChosen) state.st = sk || mb ? '' : 'Operating';
    if (!inAB && !inBC && !sk && !mb) {
      sources.clear(); state.operators = [];
      lastPipes = []; lastHydroLines = []; lastHydroPolys = [];
      state.pipeCount = state.hydroCount = 0;
      state.note = 'Pan over AB, BC, SK or MB to load public data';
      paint2D(); clear3D();
      return;
    }
    state.busy = true;
    state.note = '';
    const notes = [];
    try {
      const tasks = [], next = new Map();
      const dx = (e - w) * 0.25, dy = (n - s) * 0.25;
      const near = f => intersects(f, w - dx, s - dy, e + dx, n + dy);
      const crop = ({pipes = [], lines = [], polys = []}) =>
        ({pipes: pipes.filter(near), lines: lines.filter(near), polys: polys.filter(near)});
      // One paint per frame, in stable source order even if the network reorders responses.
      let queued = false, finished = false;
      function queuePaint() {
        if (queued || finished || gen !== runGen) return;
        queued = true;
        // Parts arrive in a burst: show them together, a few times a second
        setTimeout(() => requestAnimationFrame(() => {
          queued = false;
          if (!finished && gen === runGen) applySources(next, notes);
        }), 160);
      }
      function load(key, name, request, cropped = false) {
        next.set(key, crop(sources.get(key) || {}));
        // Allow a single early preview on a cold view. Keep existing
        // paths during pans and avoid rebuilding 3D once per tile.
        const preview = data => {
          if (gen !== runGen) return;
          const old = next.get(key);
          if (old.pipes.length || old.lines.length || old.polys.length) return;
          const part = crop(data);
          if (!part.pipes.length && !part.lines.length && !part.polys.length) return;
          next.set(key, part);
          queuePaint();
        };
        tasks.push(request(preview).then(data => {
          if (gen === runGen) next.set(key, cropped ? {pipes: [], lines: [], polys: [], ...data} : crop(data));
        }).catch(err => {
          if (gen !== runGen) return;
          // Preserve overlapping features on transient network failures.
          notes.push(key === 'osm' ? 'MB OpenStreetMap unavailable. Pipeline coverage may be incomplete.' : name + ' unavailable');
          console.warn(name, err);
        }).then(queuePaint));
      }
      // Cache each sublayer independently. Bound network work per service
      // and stop starting new cells when a newer viewport takes over.
      const view = [w,s,e,n];
      function grid(key, name, bounds, base, cache, capacity, concurrency, read, kind, max = 24) {
        load(key, name, async preview => {
          const cells = cellsFor(...bounds, cellSize(bounds, base), max + 1);
          const count = Math.min(max, cells.length);
          let cursor = 0, failed = false, partial = cells.length > max;
          const results = new Array(count);
          async function worker() {
            while (cursor < count && gen === runGen) {
              const i = cursor++, c = cells[i];
              try {
                const result = await cached(cache, key + '|' + c.key, capacity, () => read(c.bbox));
                results[i] = result;
                if (count > 1) preview(kind ? {[kind]: result.feats} : result);
                if (result.trunc) partial = true;
              } catch { failed = true; }
            }
          }
          await Promise.all(Array.from({length: Math.min(count, concurrency)}, worker));
          if (gen !== runGen) return {};
          if (partial) notes.push(name + ': partial, zoom in');
          if (failed) notes.push(name + ': some areas unavailable');
          const ok = results.filter(Boolean);
          // Avoid building large deduplication sets for off-screen geometry.
          if (kind) return {[kind]: mergeCells(ok, r => r.feats, near)};
          return {lines: mergeCells(ok, r => r.lines, near), polys: mergeCells(ok, r => r.polys, near)};
        }, true);
      }
      function prairie(key, url, label, pipes, bounds) {
        const name = label + (pipes ? (label === 'SKFL' ? ' flowlines' : ' pipelines') : ' watercourses');
        grid(key, name, bounds, 0.2, prairieCache, 180, 3,
          box => prairieCell(url, label, pipes, box), pipes ? 'pipes' : 'lines', 16);
      }
      if (state.pipes && z < 8) notes.push('Zoom in (z ≥ 8) for pipelines');
      if (state.pipes && z >= 8 && inAB) {
        load('aer', 'AB AER tiles', async preview => {
          const { maxZoom } = await openPipes();
          if (gen !== runGen) return {};
          let tz = Math.min(maxZoom, Math.floor(z));
          let coords = tileCoordsFor(w, s, e, n, tz);
          // Use a coarser complete tile set rather than dropping the far edge.
          while (coords.length > 24 && tz > 8) coords = tileCoordsFor(w, s, e, n, --tz);
          if (coords.length > 24) notes.push('AB pipelines partial, zoom in');
          const tiles = await Promise.allSettled(coords.slice(0, 24).map(async c => {
            let pipes;
            try { pipes = await fetchPipeTile(...c); }
            catch (err) {
              if (gen !== runGen) return [];
              await new Promise(resolve => setTimeout(resolve, 350));
              if (gen !== runGen) return [];
              pipes = await fetchPipeTile(...c);
            }
            if (coords.length > 1) preview({pipes});
            return pipes;
          }));
          if (tiles.some(t => t.status === 'rejected')) notes.push('Some AB pipeline tiles unavailable');
          return {pipes: tiles.flatMap(t => t.value || [])};
        });
      }
      if (state.pipes && inBC && z >= 8) {
        if (z < 9) notes.push('Zoom in (z ≥ 9) for BCER pipelines');
        else grid('bcer', 'BCER pipelines', view, z >= 11 ? 0.25 : 0.5,
          bcPipeCache, 64, 5, fetchBcPipeCell, 'pipes');
      }
      if (state.hydro && z < 10) notes.push('Zoom in (z ≥ 10) for watercourses');
      if (state.hydro && z >= 10) {
        if (inAB) for (const id of [72,77,107,108]) {
          grid('abWater' + id, 'AB hydro', view, z >= 12 ? 0.25 : 0.5,
            hydroCache, 256, 2, box => fetchHydroCell(box, id));
        }
        if (inBC) for (const tag of ['fs','fr','fl']) {
          grid('bcWater' + tag, 'BC FWA', view, z >= 11 ? 0.25 : 0.5,
            bcHydroCache, 192, 2, box => fetchBcHydroCell(box, tag));
        }
        if (sk) prairie('skWater', skRoot + 'Hydrography/MapServer/123', 'SK', false, sk);
        if (mb) prairie('mbWater', mbHydro, 'MB', false, mb);
      }
      if (sk && state.pipes) {
        if (z < 10) notes.push('Zoom in (z ≥ 10) for SK pipelines');
        else {
          prairie('skPipes', skPipe + '0', 'SK', true, sk);
          prairie('skFlows', skPipe + '1', 'SKFL', true, sk);
        }
      }
      if (mb && state.pipes) {
        if (z < 10 || mb[2]-mb[0] > 2 || mb[3]-mb[1] > 1.5) notes.push('Zoom in for MB pipelines');
        else {
          const box = mb.map((v,i) => (i < 2 ? Math.floor : Math.ceil)(v*20)/20);
          const inRef = e > -101.448 && w < -95.153 && s < 50.206 && n > 49;
          if (state.mbSource !== 'osm') {
            if (inRef) {
              notes.push('MB Reference (2021) · status unknown');
              load('mbRef', 'MB Reference', async () => {
                const r = await cached(prairieCache, 'mbref:' + box, 180, () => referencePipes(box));
                if (r.trunc) notes.push('MB Reference partial, zoom in');
                if (!r.feats.length) notes.push('No reference lines here');
                return {pipes: r.feats};
              });
            } else if (state.mbSource === 'ref') notes.push('Outside southern MB reference coverage. Select OpenStreetMap.');
          }
          if (state.mbSource !== 'ref') {
            load('osm', 'MB OpenStreetMap', async () => {
              const pipes = await osmForView(box, gen);
              if (!pipes.length) notes.push('No OpenStreetMap pipeline lines returned here');
              return {pipes};
            });
            notes.push('© OpenStreetMap contributors · partial coverage');
            if (inRef && state.mbSource === 'both') notes.push('Sources may overlap');
          }

        }
      }
      sources = next;
      if (tasks.length) queuePaint();
      await Promise.all(tasks);
      finished = true;
      if (gen === runGen) applySources(next, notes);
    } finally {
      if (gen === runGen) state.busy = false;
    }
  }

  function schedule(ms = 220) {
    if (!state.pipes && !state.hydro) return;
    clearTimeout(updateTimer);
    updateTimer = setTimeout(refresh, ms);
  }

  map.on('moveend zoomend', event => {
    // Following the camera moves the mini-map but leaves the terrain query fixed.
    if (event.type === 'moveend' && ll && getT() && !document.body.classList.contains('bigmap')) return;
    schedule(90);
  });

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
    if (c) c.style.cursor = idArmed ? 'help' : (document.body.classList.contains('open3dMode') ? 'crosshair' : '');
    if (!idArmed) hiGroup.clearLayers();
  }

  // Popup rows shared by the 2D map and the 3D game view
  function buildSections(pipeHits, waterHits, siteHits = []) {
    const sections = [];
    for (const { s, g } of siteHits.slice(0, 6)) {
      const kind = g.type === 'line' ? 'Line' : g.type === 'poly' ? 'Polygon' : 'Point';
      const rows = [
        s.id && s.id !== s.name && !Object.values(s.data || {}).includes(s.id) && `<b>ID:</b> ${esc(s.id)}`,
        s.folder && `<b>Folder:</b> ${esc(s.folder)}`,
        ...Object.entries(s.data || {}).filter(([k, v]) => String(v ?? '').trim() && !/^color$/i.test(k)).slice(0, 40).map(([k, v]) => `<b>${esc(k)}:</b> ${esc(String(v).slice(0, 300))}`),
        s.desc && esc(s.desc.length > 600 ? s.desc.slice(0, 600) + '…' : s.desc),
      ].filter(Boolean).join('<br>');
      sections.push(`<div class="idItem"><div class="idHd"><i style="background:${esc(s.color || (g.type === 'line' ? '#e8603c' : g.type === 'poly' ? '#4fd1c5' : '#3aa0e0'))}"></i><b>${esc(s.name)}</b></div><div class="idMeta" style="overflow-wrap:anywhere">${kind}${rows ? '<br>' + rows : ''}</div></div>`);
    }
    for (const { p } of pipeHits.slice(0, 6)) {
      const pr = p.props || {};
      const col = pipeColorHex(pr);
      const hdr = pipeTitle(pr);
      const meta = [
        pr.co && `<b>${pr.src === 'SK' || pr.src === 'SKFL' ? 'Owner' : 'Operator'}:</b> ${esc(pr.co)}`,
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
  function identifyAtEN(E, N, tolM, latlng, extraInfo, siteHits = getSites(E, N, tolM)) {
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
        const d = distToPolylineM(E, N, snapCache.get(s)?.snapped || enOf(s));
        if (d <= tolW) {
          const k = `L|${s.name || ''}|${s.ftype || ''}`;
          if (!seenWater.has(k)) { seenWater.add(k); waterHits.push({ d, kind: 'line', s }); }
        }
      }
      if (latlng) for (const poly of lastHydroPolys) {
        if (poly.rings[0] && pointInRing(latlng.lng, latlng.lat, poly.rings[0]) && !poly.rings.some((r,i) => i && pointInRing(latlng.lng, latlng.lat, r))) {
          const k = `P|${poly.name || ''}|${poly.ftype || ''}`;
          if (!seenWater.has(k)) { seenWater.add(k); waterHits.push({ d: 0, kind: 'poly', poly }); }
        }
      }
    }
    waterHits.sort((a, b) => a.d - b.d);

    for (const { s, g } of siteHits.slice(0, 6)) {
      if (g.type === 'point') {
        const r = Math.max(3, tolM * 0.6), [e, n] = g.pts[0];
        drapeHi(Array.from({ length: 33 }, (_, i) => [e + r * Math.cos(i * Math.PI / 16), n + r * Math.sin(i * Math.PI / 16)]), 0xffd24a, 0.9);
      } else for (const pts of siteParts(g)) drapeHi(g.type === 'poly' ? [...pts, pts[0]] : pts, 0xffd24a, 0.9);
    }
    for (const h of pipeHits.slice(0, 6)) drapeHi(enOf(h.p), 0xffd24a, 0.9);
    for (const h of waterHits.slice(0, 4)) {
      if (h.kind === 'line') drapeHi(snapCache.get(h.s)?.snapped || enOf(h.s), 0x7ce8ff, 0.8);
      else for (const r of ringsEN(h.poly)) drapeHi(r, 0x7ce8ff, 0.8);
    }
    kick?.();

    const sections = buildSections(pipeHits, waterHits, siteHits);
    const elevLine = extraInfo && isFinite(extraInfo.z) ? ` · Elev ${extraInfo.z.toFixed(1)} m${isFinite(extraInfo.slope) ? ` · ${extraInfo.slope.toFixed(1)}°` : ''}` : '';
    const llTxt = latlng ? `${latlng.lat.toFixed(5)}°, ${latlng.lng.toFixed(5)}° · ` : '';
    const foot = `<div class="idFoot">${llTxt}E ${E.toFixed(0)} N ${N.toFixed(0)}${elevLine}</div>`;
    return { count: siteHits.length + pipeHits.length + waterHits.length, html: `<div class="idWrap">${sections.join('')}${foot}</div>` };
  }

  function identifyAt(latlng, extraInfo) {
    hiGroup.clearLayers();
    const pt = map.latLngToContainerPoint(latlng);
    const tol = 14;
    const corner = map.containerPointToLatLng([pt.x + tol + 4, pt.y + tol + 4]);
    const dLon = Math.abs(corner.lng - latlng.lng), dLat = Math.abs(corner.lat - latlng.lat);
    const iw = latlng.lng - dLon, ie = latlng.lng + dLon, is = latlng.lat - dLat, in0 = latlng.lat + dLat;
    const pipeHits = [];
    const seenPipe = new Set();
    if (state.pipes) {
      for (const p of lastPipes) {
        if (!matchesFilter(p.props) || !intersects(p, iw, is, ie, in0)) continue;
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
        if (!intersects(s, iw, is, ie, in0)) continue;
        const d = distToPolylinePx(pt, s.coords);
        if (d <= tol) {
          const k = `L|${s.name || ''}|${s.ftype || ''}`;
          if (!seenWater.has(k)) { seenWater.add(k); waterHits.push({ d, kind: 'line', s }); }
        }
      }
      for (const poly of lastHydroPolys) {
        if (!intersects(poly, latlng.lng, latlng.lat, latlng.lng, latlng.lat)) continue;
        if (poly.rings[0] && pointInRing(latlng.lng, latlng.lat, poly.rings[0]) && !poly.rings.some((r,i) => i && pointInRing(latlng.lng, latlng.lat, r))) {
          const k = `P|${poly.name || ''}|${poly.ftype || ''}`;
          if (!seenWater.has(k)) { seenWater.add(k); waterHits.push({ d: 0, kind: 'poly', poly }); }
        }
      }
    }
    waterHits.sort((a, b) => a.d - b.d);

    // The same 14 px in metres, for the loaded KMZ / CSV features
    const [E, N] = utm(latlng.lat, latlng.lng), side = map.containerPointToLatLng([pt.x + tol, pt.y]), [E1, N1] = utm(side.lat, side.lng);
    const siteHits = getSites(E, N, Math.hypot(E1 - E, N1 - N));

    // Highlight matched features in bright gold
    for (const { s, g } of siteHits.slice(0, 6)) {
      const look = { color: '#ffd24a', weight: 5, opacity: 0.95, interactive: false };
      if (g.type === 'point') L.circleMarker([g.lonlat[0][1], g.lonlat[0][0]], { ...look, radius: 10, weight: 3, fill: false }).addTo(hiGroup);
      else siteShape(g, g.type === 'poly' ? { ...look, weight: 3, fillColor: '#ffd24a', fillOpacity: 0.15 } : look).addTo(hiGroup);
    }
    for (const h of pipeHits.slice(0, 6)) {
      L.polyline(h.p.coords.map(([lo, la]) => [la, lo]), { pane: 'abPipePane', color: '#ffd24a', weight: 5, opacity: 0.95, interactive: false }).addTo(hiGroup);
    }
    for (const h of waterHits.slice(0, 4)) {
      if (h.kind === 'line') L.polyline(h.s.coords.map(([lo, la]) => [la, lo]), { pane: 'abHydroPane', color: '#7ce8ff', weight: 4.5, opacity: 0.95, interactive: false }).addTo(hiGroup);
      else L.polygon(h.poly.rings.map(r => r.map(([lo, la]) => [la, lo])), { pane: 'abHydroPane', color: '#7ce8ff', weight: 2.5, fillColor: '#7ce8ff', fillOpacity: 0.25, interactive: false }).addTo(hiGroup);
    }

    if (!siteHits.length && !pipeHits.length && !waterHits.length) { map.closePopup(); return 0; }   // nothing here: stay quiet
    const sections = buildSections(pipeHits, waterHits, siteHits);
    const elevLine = extraInfo && isFinite(extraInfo.z) ? ` · Elev ${extraInfo.z.toFixed(1)} m${isFinite(extraInfo.slope) ? ` · ${extraInfo.slope.toFixed(1)}°` : ''}` : '';
    const foot = `<div class="idFoot">${latlng.lat.toFixed(5)}°, ${latlng.lng.toFixed(5)}° · E ${E.toFixed(0)} N ${N.toFixed(0)}${elevLine}</div>`;
    L.popup({ className: 'idPop', maxWidth: 320, closeButton: true })
      .setLatLng(latlng)
      .setContent(`<div class="idWrap">${sections.join('')}${foot}</div>`)
      .openOn(map);
    return siteHits.length + pipeHits.length + waterHits.length;
  }

  return {
    state,
    groups: { pipes: [pipes3D], water: [water3D, channels3D] },
    setMbSource(value) {
      if (!['both', 'ref', 'osm'].includes(value)) return;
      state.mbSource = value;
      return refresh();
    },
    setPipes(v) { state.pipes = !!v; refresh(); },
    setHydro(v) { state.hydro = !!v; refresh(); },
    setFillWater(v) { state.fillWater = !!v; paint2D(); sync3D(); },
    setFilter(st, sub, co) {
      if (st !== undefined) { statusChosen = true; state.st = st; }
      if (sub !== undefined) state.sub = sub;
      if (co !== undefined) state.co = co;
      paint2D(); sync3D();
    },
    // The public lines drawn on the 2D map inside a lon/lat box, for a figure of it
    drawnIn([x0, y0, x1, y1]) {
      const near = l => l.some(([x, y]) => x > x0 && x < x1 && y > y0 && y < y1), out = [];
      if (state.hydro) { for (const f of lastHydroLines) if (near(f.coords)) out.push({ kind: 'water', color: '#3a8fd6', pts: f.coords }); for (const f of lastHydroPolys) for (const ring of f.rings) if (near(ring)) out.push({ kind: 'water', color: '#3a8fd6', pts: ring }); }
      if (state.pipes) for (const p of lastPipes) if (matchesFilter(p.props) && near(p.coords)) out.push({ kind: 'pipe', color: pipeColorHex(p.props), pts: p.coords });
      return out;
    },
    get identifyArmed() { return idArmed; },
    setIdentify,
    toggleIdentify(force) { setIdentify(force !== undefined ? force : !idArmed); },
    identifyAt,
    identifyAtEN,
    waterHeight,
    // AER licences drawn within `reach` metres of a place, nearest first, for the patrol list
    patrolLines(E, N, reach) {
      if (!state.pipes) return [];
      const found = new Map();
      for (const p of lastPipes) {
        const { lic, co, sub } = p.props || {};
        if (!lic || !co || !matchesFilter(p.props)) continue;
        const b = bbOf(p);
        if (b[0] > E + reach || b[2] < E - reach || b[1] > N + reach || b[3] < N - reach) continue;
        const en = enOf(p), key = lic + '|' + co;
        let d = Infinity;
        for (let i = 1; i < en.length; i++) {
          const [ax, ay] = en[i - 1], dx = en[i][0] - ax, dy = en[i][1] - ay;
          const t = Math.max(0, Math.min(1, ((E - ax) * dx + (N - ay) * dy) / (dx * dx + dy * dy || 1)));
          d = Math.min(d, Math.hypot(E - ax - t * dx, N - ay - t * dy));
        }
        if (d <= reach && !(found.get(key)?.d <= d)) found.set(key, { key, lic: String(lic), co, sub, d });
      }
      return [...found.values()].sort((a, b) => a.d - b.d);
    },
    // Every piece of one licence near [lon, lat], as [[E, N], …] lists
    async patrolPieces(lic, co, at) {
      await openPipes();
      const { flat, ends, missing } = await ask('route', lic, co, at), out = [];
      let a = 0;
      for (const b of ends) {
        const piece = [];
        for (; a < b; a += 2) piece.push(utm(flat[a + 1], flat[a]));
        out.push(piece);
      }
      return { pieces: out, missing };
    },
    onCoverage() {
      if ((!state.pipes && !state.hydro) || document.body.classList.contains('bigmap')) return;
      terrainGen++;
      dirty3D = true;
      const t = getT();
      const area = t && [t.x0,t.y0,t.x1,t.y1].join('/');
      if (area !== queryArea) schedule(30);
      else sync3D();
    },
    redraw() { sync3D(); },
    clearIdentify,
    clearIdentify3D,
    // new terrain square: reload for its area (cells already cached come back instantly)
    onCrsChange() {
      ++runGen;
      clearTimeout(updateTimer);
      state.busy = false;
      utmCache = new WeakMap();
      bbCache = new WeakMap();
      ringCache = new WeakMap();
      triCache = new WeakMap();
      terrainGen++;
      clear3D();
      clearIdentify3D();
      clearIdentify();
      dirty3D = true;
      if (document.body.classList.contains('bigmap')) schedule(60);
    },
    onTerrain() { terrainGen++; if (state.pipes || state.hydro) { if (ll) { dirty3D = true; schedule(60); } else sync3D(true); } },
    // back from the 2D map: re-query for the terrain square, then draw
    flush3D() { if (ll && (state.pipes || state.hydro)) { dirty3D = true; schedule(60); } else if (dirty3D) sync3D(true); },
    refresh,
  };
}
