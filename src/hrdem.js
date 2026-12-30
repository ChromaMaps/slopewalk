// Public HRDEM / MRDEM / global terrain fallback for Slope Walk (bridged from Terraform's cog-lite).
// Data: Natural Resources Canada, CanElevation Series (HRDEM Mosaic 1–2 m, MRDEM-30), Open Government Licence – Canada;
// global fallback via Mapterhorn (Copernicus GLO-30 / national lidar).
import { Cog } from './cog-lite.js?v=2.5.1';

const STAC = 'https://datacube.services.geo.ca/stac/api';
const MRDEM_DTM = 'https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-dtm.tif';
const MAPTERHORN = 'https://tiles.mapterhorn.com';

const stacCache = new Map();
const cogCache = new Map();
const mtCache = new Map();

function lruSet(map, key, val, max = 48) {
  map.delete(key);
  map.set(key, val);
  if (map.size > max) map.delete(map.keys().next().value);
  return val;
}

function ensure3979() {
  if (!proj4.defs('EPSG:3979')) {
    proj4.defs('EPSG:3979', '+proj=lcc +lat_0=49 +lon_0=-95 +lat_1=49 +lat_2=77 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');
  }
}

export const inCanada = (lat, lon) => lat > 41 && lat < 84 && lon > -142 && lon < -52;

export function utmEpsgFor(lat, lon) {
  const z = Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
  const inNA = lat > 14 && lon < -50 && lon > -172;
  if (inNA && z <= 23) return 26900 + z;
  return (lat < 0 ? 32700 : 32600) + z;
}

function ensureEpsg(code) {
  const k = 'EPSG:' + code;
  if (proj4.defs(k)) return k;
  const z = code % 100;
  let def = null;
  if (code >= 26901 && code <= 26923) def = `+proj=utm +zone=${z} +datum=NAD83 +units=m +no_defs`;
  else if (code >= 32601 && code <= 32660) def = `+proj=utm +zone=${z} +datum=WGS84 +units=m +no_defs`;
  else if (code >= 32701 && code <= 32760) def = `+proj=utm +zone=${z} +south +datum=WGS84 +units=m +no_defs`;
  if (def) proj4.defs(k, def);
  return k;
}

// After a failed or timed-out search, skip the catalogue for a while. Otherwise every area and every
// streamed chunk waits out the full timeout again before it falls back to the 30 m model.
const STAC_REST = 60000;
let stacDownUntil = 0;
export const nrcanDown = () => performance.now() < stacDownUntil;

function stacJson(url) {
  if (stacCache.has(url)) return stacCache.get(url);
  if (nrcanDown()) return Promise.reject(new Error('NRCan did not answer a moment ago'));
  const p = fetch(url, { signal: AbortSignal.timeout(15000) }).then(r => {
    if (!r.ok) throw new Error(`NRCan STAC HTTP ${r.status}`);
    return r.json();
  });
  p.then(() => { stacDownUntil = 0; }, () => { stacDownUntil = performance.now() + STAC_REST; });
  p.catch(() => { if (stacCache.get(url) === p) stacCache.delete(url); });
  return lruSet(stacCache, url, p, 48);
}

// The mosaics are cut into tiles about 500 km wide, so search a whole 0.25 degree square once and test
// each tile's outline here. Otherwise every streamed chunk waits for its own search with the same answer.
const STAC_CELL = 0.25;
const stacCellUrl = (collection, ll) => {
  const box = ll.map((v, i) => (i < 2 ? Math.floor : Math.ceil)(v / STAC_CELL) * STAC_CELL);
  return `${STAC}/search?collections=${collection}&bbox=${box.map(v => v.toFixed(6)).join(',')}&limit=20`;
};
async function findHrdemTiles(collection, ll) {
  const json = await stacJson(stacCellUrl(collection, ll));
  return (json.features || []).filter(f => f.assets && f.assets.dtm && touches(f, ll)).map(f => ({
    id: f.id,
    href: f.assets.dtm.href,
  }));
}
// True when the tile's outline reaches into the box [west, south, east, north].
export function touches(f, [w, s, e, n]) {
  const b = f.bbox, g = f.geometry;
  if (b?.length === 4 && (b[0] > e || b[2] < w || b[1] > n || b[3] < s)) return false;
  const rings = g?.type === 'Polygon' ? [g.coordinates[0]] : g?.type === 'MultiPolygon' ? g.coordinates.map(p => p[0]) : null;
  if (!rings) return true;
  const inside = (x, y, r) => {
    let hit = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++)
      if (r[i][1] > y !== r[j][1] > y && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) hit = !hit;
    return hit;
  };
  // An edge crosses the box when a part of it survives clipping to all four sides.
  const crosses = ([ax, ay], [bx, by]) => {
    let t0 = 0, t1 = 1;
    for (const [p, q] of [[ax - bx, ax - w], [bx - ax, e - ax], [ay - by, ay - s], [by - ay, n - ay]]) {
      if (p === 0) { if (q < 0) return false; }
      else if (p < 0) t0 = Math.max(t0, q / p); else t1 = Math.min(t1, q / p);
    }
    return t0 <= t1;
  };
  return rings.some(r => inside(w, s, r) || r.some((p, i) => i && crosses(r[i - 1], p)));
}

// Start both catalogues together on a cold cell, but skip 2 m when 1 m is already cached for this 0.25° cell.
async function bestHrdem(ll) {
  if (stacCache.has(stacCellUrl('hrdem-mosaic-1m', ll))) {
    const tiles = await findHrdemTiles('hrdem-mosaic-1m', ll).catch(() => []);
    if (tiles.length) return { tiles, native: 1 };
    return { tiles: await findHrdemTiles('hrdem-mosaic-2m', ll).catch(() => []), native: 2 };
  }
  const fine = findHrdemTiles('hrdem-mosaic-1m', ll).catch(() => []);
  const coarse = findHrdemTiles('hrdem-mosaic-2m', ll).catch(() => []);
  const tiles = await fine;
  return tiles.length ? {tiles, native: 1} : {tiles: await coarse, native: 2};
}

function openCog(href) {
  if (cogCache.has(href)) return cogCache.get(href);
  const p = Cog.open(href).then(c => ({
    read: async (cell, box, prog = {}) => {
      const l = c.pick(cell);
      const x0 = Math.floor((box[0] - c.ox) / l.res);
      const x1 = Math.ceil((box[2] - c.ox) / l.res);
      const y0 = Math.floor((c.oy - box[3]) / l.res);
      const y1 = Math.ceil((c.oy - box[1]) / l.res);
      const r = await c.read(l, x0, y0, x1, y1, prog);
      return {
        data: r.data, w: r.w, h: r.h, res: l.res,
        wx: c.ox + Math.max(0, x0) * l.res,
        wy: c.oy - Math.max(0, y0) * l.res,
      };
    },
  }));
  p.catch(() => { if (cogCache.get(href) === p) cogCache.delete(href); });
  return lruSet(cogCache, href, p, 16);
}

async function readCogWindow(href, box, cell, prog) {
  const cog = await openCog(href);
  const w = await cog.read(cell, box, prog);
  if (!w.w || !w.h) return null;
  const { data, w: W, h: H, res, wx, wy } = w;
  return {
    sample(x, y) {
      const fx = (x - wx) / res - 0.5, fy = (wy - y) / res - 0.5;
      const c = Math.floor(fx), r = Math.floor(fy);
      if (c < 0 || r < 0 || c >= W - 1 || r >= H - 1) {
        const ci = Math.round(fx), ri = Math.round(fy);
        return ci >= 0 && ri >= 0 && ci < W && ri < H ? data[ri * W + ci] : NaN;
      }
      const tx = fx - c, ty = fy - r, i = r * W + c;
      const a = data[i], b = data[i + 1], d = data[i + W], e = data[i + W + 1];
      if (a !== a || b !== b || d !== d || e !== e) {
        const ci = Math.round(fx), ri = Math.round(fy);
        return data[ri * W + ci];
      }
      return (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
    },
  };
}

// Fast 33x33 control-grid reprojection (<0.1 mm error over 5 km, ~20x faster than per-cell proj4)
function warpGrid(x0, y1, nx, ny, cell, fn, C = 32) {
  const ctl = new Float64Array((C + 1) * (C + 1) * 2);
  const out = new Float64Array(nx * ny * 2);
  const ex = (nx - 1) * cell, ey = (ny - 1) * cell;
  const e0 = x0 + cell * 0.5, n0 = y1 - cell * 0.5;
  for (let b = 0; b <= C; b++) for (let a = 0; a <= C; a++) {
    const [x, y] = fn(e0 + a / C * ex, n0 - b / C * ey);
    const k = 2 * (b * (C + 1) + a);
    ctl[k] = x; ctl[k + 1] = y;
  }
  // Column indices and interpolation weights repeat on every row.
  const cols = new Uint32Array(nx), weights = new Float64Array(nx);
  for (let i = 0; i < nx; i++) {
    const fx = nx > 1 ? i / (nx - 1) * C : 0;
    cols[i] = Math.min(C - 1, Math.floor(fx));
    weights[i] = fx - cols[i];
  }
  for (let j = 0; j < ny; j++) {
    const fy = ny > 1 ? j / (ny - 1) * C : 0;
    const b = Math.min(C - 1, Math.floor(fy)), ty = fy - b;
    for (let i = 0; i < nx; i++) {
      const a = cols[i], tx = weights[i];
      const k0 = 2 * (b * (C + 1) + a), k1 = k0 + 2 * (C + 1), o = 2 * (j * nx + i);
      out[o] = (ctl[k0] * (1 - tx) + ctl[k0 + 2] * tx) * (1 - ty) + (ctl[k1] * (1 - tx) + ctl[k1 + 2] * tx) * ty;
      out[o + 1] = (ctl[k0 + 1] * (1 - tx) + ctl[k0 + 3] * tx) * (1 - ty) + (ctl[k1 + 1] * (1 - tx) + ctl[k1 + 3] * tx) * ty;
    }
  }
  return out;
}

function sampleInto(out, xy, samplers, onlyNaN = false) {
  let hit = 0;
  for (let k = 0; k < out.length; k++) {
    if (onlyNaN && out[k] === out[k]) continue;
    const x = xy[2 * k], y = xy[2 * k + 1];
    for (let s = 0; s < samplers.length; s++) {
      const v = samplers[s].sample(x, y);
      if (v === v) { out[k] = v; hit++; break; }
    }
  }
  return hit;
}

// Mapterhorn Terrarium WebP tiles (backup & global Copernicus 30m / lidar)
const mercRes = (lat, z) => 156543.034 * Math.cos(lat * Math.PI / 180) / (2 ** z) / 2;

let mtCtx = null;
function getMtCtx(size) {
  if (!mtCtx || mtCtx.canvas.width !== size) {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : Object.assign(document.createElement('canvas'), { width: size, height: size });
    mtCtx = c.getContext('2d', { willReadFrequently: true });
  }
  return mtCtx;
}

async function fetchMtTile(z, x, y, signal = null) {
  const key = `${z}/${x}/${y}`;
  if (mtCache.has(key)) return mtCache.get(key);
  if (signal?.aborted) return null;
  const p = (async () => {
    const sig = signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([AbortSignal.timeout(12000), signal]) : (signal || AbortSignal.timeout(12000));
    const r = await fetch(`${MAPTERHORN}/${key}.webp`, { signal: sig });
    if (!r.ok) return null;
    const blob = await r.blob();
    if (signal?.aborted) return null;
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const size = bmp.width;
    if (size !== 512 || bmp.height !== 512) { bmp.close(); return null; }
    const ctx = getMtCtx(size);
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const d = ctx.getImageData(0, 0, size, size).data;
    const out = new Float32Array(size * size);
    for (let i = 0; i < out.length; i++) out[i] = d[4 * i] * 256 + d[4 * i + 1] + d[4 * i + 2] / 256 - 32768;
    return { z: out, w: size };
  })().catch(() => null);
  p.then(v => { if (!v && mtCache.get(key) === p) mtCache.delete(key); });
  return lruSet(mtCache, key, p, 64);
}

async function fillFromMapterhorn(crsStr, x0, y1, nx, ny, cell, H, zoom, onlyNaN = true, signal = null) {
  if (signal?.aborted) return 0;
  const size = 512, W = (2 ** zoom) * size;
  const toLL = proj4(crsStr, 'EPSG:4326');
  const pxxy = warpGrid(x0, y1, nx, ny, cell, (e, n) => {
    const [lon, lat] = toLL.forward([e, n]);
    const s = Math.sin(lat * Math.PI / 180);
    return [(lon + 180) / 360 * W, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * W];
  });
  let mx0 = Infinity, mx1 = -Infinity, my0 = Infinity, my1 = -Infinity;
  for (let k = 0; k < nx * ny; k++) {
    const px = pxxy[2 * k], py = pxxy[2 * k + 1];
    if (px < mx0) mx0 = px; if (px > mx1) mx1 = px;
    if (py < my0) my0 = py; if (py > my1) my1 = py;
  }
  const tx0 = Math.floor((mx0 - 1) / size), tx1 = Math.floor((mx1 + 1) / size);
  const ty0 = Math.floor((my0 - 1) / size), ty1 = Math.floor((my1 + 1) / size);
  if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 49) return 0;
  const jobs = [], tiles = new Map();
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) jobs.push([tx, ty]);
  await Promise.all(jobs.map(async ([tx, ty]) => { const t = await fetchMtTile(zoom, tx, ty, signal); if (t) tiles.set(`${tx}/${ty}`, t); }));
  if (signal?.aborted || !tiles.size) return 0;
  const at = (px, py) => {
    const tx = Math.floor(px / size), ty = Math.floor(py / size), t = tiles.get(`${tx}/${ty}`);
    return t ? t.z[(py - ty * size) * size + (px - tx * size)] : NaN;
  };
  let filled = 0;
  for (let k = 0; k < nx * ny; k++) {
    if (onlyNaN && H[k] === H[k]) continue;
    const fx = pxxy[2 * k] - 0.5, fy = pxxy[2 * k + 1] - 0.5;
    const i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j;
    const v = (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
    if (v === v && v > -500) { H[k] = v; filled++; }
  }
  return filled;
}

function frameRingBounds(crsStr, x0, y0, x1, y1, padLcc = 0) {
  const toLL = proj4(crsStr, 'EPSG:4326');
  const toLcc = proj4(crsStr, 'EPSG:3979');
  const corners = [[x0, y1], [x1, y1], [x1, y0], [x0, y0], [x0, y1]];
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let s = 0; s < 4; s++) {
    const [ax, ay] = corners[s], [bx, by] = corners[s + 1];
    for (let k = 0; k < 8; k++) {
      const t = k / 8, e = ax + (bx - ax) * t, n = ay + (by - ay) * t;
      const [lon, lat] = toLL.forward([e, n]);
      if (lon < minLon) minLon = lon; if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat; if (lat > maxLat) maxLat = lat;
      const [lx, ly] = toLcc.forward([e, n]);
      if (lx < minX) minX = lx; if (lx > maxX) maxX = lx;
      if (ly < minY) minY = ly; if (ly > maxY) maxY = ly;
    }
  }
  return {
    ll: [minLon, minLat, maxLon, maxLat],
    lcc: [minX - padLcc, minY - padLcc, maxX + padLcc, maxY + padLcc],
  };
}

// Silent background pre-warm of NRCan STAC + COG headers when user drops a pin on the 2D map
export function prefetchPublicDem(lat, lon, radius = 500) {
  if (!inCanada(lat, lon)) return;
  try {
    ensure3979();
    const epsg = utmEpsgFor(lat, lon);
    const crsStr = ensureEpsg(epsg);
    const [E, N] = proj4('EPSG:4326', crsStr, [lon, lat]);
    const R = Math.max(150, Math.min(2500, +radius || 500));
    const { ll } = frameRingBounds(crsStr, E - R, N - R, E + R, N + R, 0);
    bestHrdem(ll).then(({tiles: list}) => {
      for (const t of list.slice(0, 4)) openCog(t.href).catch(() => {});
    }).catch(() => {});
  } catch (e) {}
}

export async function loadPublicDem({ lat, lon, radius = 500, targetEpsg = null, maxGrid = 1024, onStatus = () => {} }) {
  ensure3979();
  const epsg = targetEpsg && proj4.defs('EPSG:' + targetEpsg) ? +targetEpsg : utmEpsgFor(lat, lon);
  const crsStr = ensureEpsg(epsg);
  const [E, N] = proj4('EPSG:4326', crsStr, [lon, lat]);
  const R = Math.max(150, Math.min(2500, +radius || 500));
  const rawX0 = E - R, rawX1 = E + R, rawY0 = N - R, rawY1 = N + R;
  const side = 2 * R;
  const { ll } = frameRingBounds(crsStr, rawX0, rawY0, rawX1, rawY1, 0);

  const ca = inCanada(lat, lon);
  let tiles = [], native = 30, source = 'Public 30 m';
  if (ca) {
    onStatus('Checking public HRDEM LiDAR…');
    try {
      const best = await bestHrdem(ll);
      if (best.tiles.length) {
        tiles = best.tiles;
        native = best.native;
        source = 'Public HRDEM ' + native + ' m (NRCan)';
      }
    } catch (err) {
      console.warn('NRCan STAC unavailable, falling back to terrain tiles:', err);
    }
  }

  let cell = native;
  while (side / cell > maxGrid * 1.02) cell *= 2;
  // For 30 m fallback, oversample cleanly to 15 m / 10 m grid so 3D mesh & slopes look smooth
  if (!tiles.length && side / cell < 120) cell = Math.max(5, Math.min(15, Math.round(side / 160)));
  const nx = Math.max(2, Math.round(side / cell));
  const ny = Math.max(2, Math.round(side / cell));
  const x0 = E - (nx * cell) / 2;
  const y1 = N + (ny * cell) / 2;
  const box = [x0, y1 - ny * cell, x0 + nx * cell, y1];
  const H = new Float32Array(nx * ny).fill(NaN);

  const toLcc = proj4(crsStr, 'EPSG:3979');
  let xyLcc = null;
  const getXyLcc = () => (xyLcc ||= warpGrid(x0, y1, nx, ny, cell, (e, n) => toLcc.forward([e, n])));

  let gotBytes = 0, totBytes = 0, lastRep = 0;
  const prog = {
    onTotal: n => { totBytes += n; },
    onBytes: n => {
      gotBytes += n;
      const now = performance.now();
      if (now - lastRep > 180) {
        lastRep = now;
        const mb = (gotBytes / 1048576).toFixed(1);
        onStatus(totBytes > 0 ? `Downloading HRDEM (${mb}/${(totBytes / 1048576).toFixed(1)} MB)…` : `Downloading HRDEM (${mb} MB)…`);
      }
    },
  };

  let lidarHits = 0;
  if (tiles.length) {
    onStatus(`Loading ${source}…`);
    const { lcc } = frameRingBounds(crsStr, box[0], box[1], box[2], box[3], cell * 2);
    try {
      const samplers = (await Promise.all(tiles.map(t => readCogWindow(t.href, lcc, cell, prog).catch(() => null)))).filter(Boolean);
      if (samplers.length) lidarHits = sampleInto(H, getXyLcc(), samplers, false);
    } catch (err) {
      console.warn('HRDEM COG read failed:', err);
    }
  }

  // Fill remaining NaN gaps: skip MRDEM-30 network fetch when HRDEM already covers >= 99.5% of cells!
  const hasBigGaps = () => {
    if (lidarHits >= H.length * 0.995) return false;
    for (let i = 0; i < H.length; i++) if (H[i] !== H[i]) return true;
    return false;
  };
  if (hasBigGaps() && ca) {
    onStatus(lidarHits ? 'Filling HRDEM gaps (MRDEM-30)…' : 'Loading public MRDEM-30 (NRCan)…');
    try {
      const { lcc } = frameRingBounds(crsStr, box[0], box[1], box[2], box[3], 90);
      const mr = await readCogWindow(MRDEM_DTM, lcc, 30, prog);
      if (mr) {
        const nFill = sampleInto(H, getXyLcc(), [mr], true);
        if (!lidarHits && nFill > 0) { source = 'Public MRDEM 30 m (NRCan)'; native = 30; }
      }
    } catch (err) {
      console.warn('MRDEM-30 fallback failed:', err);
    }
  }

  if (hasBigGaps()) {
    onStatus('Loading global terrain tiles…');
    // Try finest Mapterhorn zoom first (z15/z14/z13 for lidar areas, z12 Copernicus 30 m everywhere)
    const wantZ = !lidarHits ? (mercRes(lat, 14) > cell * 1.1 ? 15 : 14) : 12;
    let filled = 0, usedZ = 12;
    for (let z = wantZ; z >= 12; z--) {
      filled = await fillFromMapterhorn(crsStr, x0, y1, nx, ny, cell, H, z, true);
      if (filled > 0) { usedZ = z; break; }
    }
    if (!lidarHits && filled > 0) {
      source = usedZ >= 13 ? `Public LiDAR z${usedZ} (Mapterhorn)` : 'Public Copernicus 30 m';
      native = usedZ >= 13 ? Math.max(2, Math.round(mercRes(lat, usedZ))) : 30;
    }
  }

  let valid = 0;
  for (let i = 0; i < H.length; i++) if (H[i] === H[i]) valid++;
  if (!valid) throw new Error('No public elevation data available for this location.');

  return {
    H, nx, ny, cell, box, epsg, native,
    srcRes: tiles.length && lidarHits ? Math.max(native, cell) : native,
    source,
    lidarPct: Math.round(100 * lidarHits / valid),
    tiles: [source],
  };
}

// Stream a single padded UTM chunk [x0, y0, x0+size, y0+size] for STREAM (3D infinite HRDEM streaming)
export async function loadPublicChunk({ x0, y0, size, cell, epsg, signal = null }) {
  if (signal?.aborted) return null;
  ensure3979();
  const crsStr = ensureEpsg(epsg);
  const nx = Math.max(2, Math.round(size / cell));
  const ny = Math.max(2, Math.round(size / cell));
  const x1 = x0 + nx * cell, y1 = y0 + ny * cell;
  const { ll } = frameRingBounds(crsStr, x0, y0, x1, y1, 0);
  const cLat = (ll[1] + ll[3]) * 0.5, cLon = (ll[0] + ll[2]) * 0.5;
  const ca = inCanada(cLat, cLon);
  const H = new Float32Array(nx * ny).fill(NaN);
  const toLcc = proj4(crsStr, 'EPSG:3979');
  let xyLcc = null;
  const getXyLcc = () => (xyLcc ||= warpGrid(x0, y1, nx, ny, cell, (e, n) => toLcc.forward([e, n])));

  let hits = 0;
  if (ca) {
    try {
      const {tiles} = await bestHrdem(ll);
      if (signal?.aborted) return null;
      if (tiles.length) {
        const { lcc } = frameRingBounds(crsStr, x0, y0, x1, y1, cell * 2);
        const samplers = (await Promise.all(tiles.map(t => readCogWindow(t.href, lcc, cell, { signal }).catch(() => null)))).filter(Boolean);
        if (signal?.aborted) return null;
        if (samplers.length) hits = sampleInto(H, getXyLcc(), samplers, false);
      }
    } catch (e) {}
  }
  if (signal?.aborted) return null;

  if (hits < H.length * 0.995) {
    if (ca) {
      try {
        const { lcc } = frameRingBounds(crsStr, x0, y0, x1, y1, 90);
        const mr = await readCogWindow(MRDEM_DTM, lcc, 30, { signal });
        if (signal?.aborted) return null;
        if (mr) hits += sampleInto(H, getXyLcc(), [mr], true);
      } catch (e) {}
    }
    if (signal?.aborted) return null;
    if (hits < H.length * 0.995) {
      await fillFromMapterhorn(crsStr, x0, y1, nx, ny, cell, H, 12, true, signal);
    }
  }
  if (signal?.aborted) return null;
  return { w: nx, h: ny, x0, x1, y0, y1, rx: cell, ry: cell, nd: null, data: H };
}
