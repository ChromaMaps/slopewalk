import 'sw/gamepad-touch';   // keeps the start-up order: this file runs right after gamepad-touch.js
import { Q, defineEPSG, WORK_EPSG, busy, tick, toast, kv, T } from 'sw/core';
import { elevationCrs } from 'sw/tiles';
import { loading, set_loading, showTerrainUI, finishGrid } from 'sw/load-terrain';
import { buildContours, buildMeshAsync } from 'sw/terrain-mesh';
import { renderInfo, frameOn } from 'sw/change';
import { SITES, parseKml, setWorkCRS, geoBox, buildOverlay } from 'sw/sites-3d';
import { drawMini, showLoadedOnMap } from 'sw/map';
import { STREAM } from 'sw/autoload';
import { MP } from 'sw/multiplayer';
import { TOD } from 'sw/sky';
import { WATER } from 'sw/water';
import { AB_INFRA } from 'sw/controls-ui';
import { RADIO } from 'sw/start';

// ======================================================================
//  AREA PACKAGE (MP0b): one small file = height grid + CRS + the sites over it. Phones and guests need no LiDAR.
// ======================================================================
// .swarea = gzip( "SWA1" · u32 header bytes · JSON header · pad to 2 · Uint16 heights )
//   height = zmin + q × scale (m); q = 65535 → nodata; row 0 = north (same layout as T.H)
//   header: { v, name, epsg, box:[x0,y0,x1,y1], cell, nx, ny, zmin, scale, sites (KML text or ''), tiles, created }
const AREA = (() => {
  const MAGIC = 'SWA1', ND = 65535, enc = new TextEncoder();
  const pipe = async (u8, stream) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(stream)).arrayBuffer());
  const canGz = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
  const xml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

  // KMZ features that touch the area (+300 m), re-written as a minimal KML (names, Site ID, folder, geometry)
  function sitesKml(t) {
    const m = 300, inBox = s => s.box && s.box[2] >= t.x0 - m && s.box[0] <= t.x1 + m && s.box[3] >= t.y0 - m && s.box[1] <= t.y1 + m;
    const pick = SITES.filter(inBox);
    if (!pick.length) return '';
    const near = geoBox(t.x0 - m, t.y0 - m, t.x1 + m, t.y1 + m);
    const geom = g => {
      // Long line: send only the stretches near the area
      if (g.flat && g.type === 'line') {
        const runs = g.near(near).map(([a, b]) => ({ type: 'line', lonlat: Array.from({ length: b - a + 1 }, (_, i) => g.at(a + i)) }));
        return runs.length > 1 ? `<MultiGeometry>${runs.map(geom).join('')}</MultiGeometry>` : runs.length ? geom(runs[0]) : '';
      }
      const c = g.lonlat.map(([lo, la]) => `${lo.toFixed(7)},${la.toFixed(7)},0`).join(' ');
      return g.type === 'point' ? `<Point><coordinates>${c}</coordinates></Point>`
           : g.type === 'line' ? `<LineString><coordinates>${c}</coordinates></LineString>`
           : `<Polygon><outerBoundaryIs><LinearRing><coordinates>${c}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
    };
    const folders = new Map();
    for (const s of pick) {
      const g = s.geoms.length > 1 ? `<MultiGeometry>${s.geoms.map(geom).join('')}</MultiGeometry>` : geom(s.geoms[0]);
      if (!g) continue;
      const pm = `<Placemark><name>${xml(s.name)}</name>${s.id ? `<ExtendedData><Data name="SiteID"><value>${xml(s.id)}</value></Data></ExtendedData>` : ''}${g}</Placemark>`;
      (folders.get(s.folder || '') || folders.set(s.folder || '', []).get(s.folder || '')).push(pm);
    }
    const body = [...folders].map(([f, pms]) => f ? `<Folder><name>${xml(f)}</name>${pms.join('')}</Folder>` : pms.join('')).join('');
    return `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>${body}</Document></kml>`;
  }

  async function pack(res) {
    const t = T;
    if (!t || +t.epsg !== WORK_EPSG) throw Error('Reload terrain in the current coordinate system before sharing.');
    // phone: ≥ 1 m cells and ≤ 1000 cells a side (block average of valid cells)
    // Round up so a fractional block never exceeds the receiver's grid budget.
    const k = res === 'phone' ? Math.ceil(Math.max(1, 1/t.cell, t.nx/1000, t.ny/1000)) : 1;
    const nx = Math.floor(t.nx / k), ny = Math.floor(t.ny / k), cell = t.cell * k;
    if (nx < 2 || ny < 2 || nx > 2500 || ny > 2500) throw Error('Choose an area with at least two rows and columns and at most 2500 per side.');
    const H = k === 1 ? t.H : new Float32Array(nx * ny);
    if (k > 1) for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
      let s = 0, n = 0;
      for (let rr = r * k; rr < r * k + k; rr++) for (let cc = c * k; cc < c * k + k; cc++) { const v = t.H[rr * t.nx + cc]; if (v === v) { s += v; n++; } }
      H[r * nx + c] = n ? s / n : NaN;
    }
    let zmin = Infinity, zmax = -Infinity;
    for (let i = 0; i < H.length; i++) { const v = H[i]; if (v === v) { if (v < zmin) zmin = v; if (v > zmax) zmax = v; } }
    if (!Number.isFinite(zmin) || !Number.isFinite(zmax)) throw Error('No valid elevations to share.');
    const scale = Math.max(0.01, (zmax - zmin) / 65534), invScale = 1 / scale; // 1 cm unless relief > 655 m
    const q = new Uint16Array(nx * ny);
    for (let i = 0; i < H.length; i++) { const v = H[i]; q[i] = v === v ? Math.round((v - zmin) * invScale) : ND; }
    const box = [t.x0, t.y1 - ny * cell, t.x0 + nx * cell, t.y1];
    const E = Math.round((box[0] + box[2]) / 2), N = Math.round((box[1] + box[3]) / 2);
    const name = `Area E${E} N${N} (${Math.round(box[2] - box[0])} m)`;
    const head = enc.encode(JSON.stringify({ v: 1, name, epsg: WORK_EPSG, box, cell, nx, ny, zmin, scale,
      sites: res === 'phone' ? '' : sitesKml(t), tiles: t.tiles.length, created: new Date().toISOString() }));
    if (head.length > MAX_HEADER) throw Error('Too much site data in this area.');
    const off = 8 + head.length + ((8 + head.length) & 1);
    const raw = new Uint8Array(off + q.byteLength);
    raw.set(enc.encode(MAGIC), 0); new DataView(raw.buffer).setUint32(4, head.length, true);
    raw.set(head, 8); raw.set(new Uint8Array(q.buffer), off);
    const out = canGz ? await pipe(raw, new CompressionStream('gzip')) : raw;
    return { bytes: out, name, file: `slope-walk_E${E}_N${N}_${Math.round(box[2] - box[0])}m.swarea`, cell, nx, ny };
  }

  // Version 1 uses a uint16 per cell. Bound both the download and the
  // expanded payload before allocating the decoded terrain.
  const MAX_CELLS = 2500 * 2500, MAX_HEADER = 4 * 1024 * 1024;
  const MAX_BYTES = 2 * MAX_CELLS + MAX_HEADER + 65536;
  async function readBounded(stream) {
    const reader = stream.getReader();
    const parts = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) {
          await reader.cancel().catch(() => {});
          throw Error('Area is too large. Choose a smaller area.');
        }
        parts.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let pos = 0;
    for (const part of parts) { bytes.set(part, pos); pos += part.byteLength; }
    return bytes;
  }

  async function unpack(buf) {
    if (!buf || buf.byteLength > MAX_BYTES) throw Error('Invalid or oversized area file.');
    let u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (u8[0] === 0x1f && u8[1] === 0x8b) {
      if (!canGz) throw Error('This browser cannot unzip area files.');
      u8 = await readBounded(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip')));
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    if (u8.length < 8 || decoder.decode(u8.subarray(0, 4)) !== MAGIC) throw Error('Not a SlopeWalk area file.');
    const hl = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(4, true);
    if (!hl || hl > MAX_HEADER || 8 + hl > u8.length) throw Error('Missing or truncated area header.');
    let h;
    try { h = JSON.parse(decoder.decode(u8.subarray(8, 8 + hl))); }
    catch { throw Error('Cannot read the area header.'); }
    if (h?.v !== 1) throw Error('Unsupported area file version.');
    const { nx, ny, cell, box, zmin, scale } = h;
    if (![nx,ny].every(v => Number.isSafeInteger(v) && v >= 2 && v <= 2500) ||
        nx * ny > MAX_CELLS || !Number.isFinite(cell) || cell <= 0)
      throw Error('Invalid terrain grid size or resolution.');
    const off = 8 + hl + (hl & 1), n = nx * ny;
    if (off + 2 * n !== u8.length) throw Error('Area data length does not match the grid.');
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) ||
        box[2] <= box[0] || box[3] <= box[1] ||
        !Number.isFinite(Math.max(nx,ny) * cell) ||
        Math.abs(box[2] - box[0] - nx * cell) > Math.max(1e-5, cell * 1e-5) ||
        Math.abs(box[3] - box[1] - ny * cell) > Math.max(1e-5, cell * 1e-5))
      throw Error('Area bounds do not match the terrain grid.');
    if (!Number.isFinite(zmin) || !Number.isFinite(scale) || scale <= 0 ||
        !Number.isFinite(Math.fround(zmin)) || !Number.isFinite(Math.fround(zmin + 65534 * scale)))
      throw Error('Invalid elevation values or scale.');
    if (!Number.isInteger(h.epsg) || !elevationCrs([h.epsg])) throw Error('Invalid area coordinate system.');
    if (typeof h.name !== 'string' || (h.sites != null && typeof h.sites !== 'string'))
      throw Error('Invalid area name or site data.');
    if (h.sites && new DOMParser().parseFromString(h.sites, 'text/xml').getElementsByTagName('parsererror').length)
      throw Error('The area contains invalid site XML.');
    const q = new DataView(u8.buffer, u8.byteOffset + off, n * 2);
    const H = new Float32Array(n);
    let valid = 0;
    for (let i = 0; i < n; i++) {
      const v = q.getUint16(i * 2, true);
      if (v === ND) H[i] = NaN;
      else { H[i] = zmin + v * scale; valid++; }
    }
    if (!valid) throw Error('Area contains no valid elevations.');
    return { h, H };
  }

  async function openBuffer(buf, label, remember = true, current = () => true) {
    if (loading) return toast('Still loading — one moment.', 1500);
    set_loading(true); const t0 = performance.now();
    try {
      busy('Opening area…'); await tick();
      const { h, H } = await unpack(buf);
      if (!current()) return false;
      if (!defineEPSG(h.epsg)) throw new Error(`Unknown CRS EPSG:${h.epsg}`);
      busy('Building terrain…'); await tick();
      if (!current()) return false;
      setWorkCRS(h.epsg, true);
      finishGrid(H, h.nx, h.ny, h.cell, h.box, { tiles: [h.name], epsg: h.epsg, native: h.cell, srcRes: h.cell });
      await buildMeshAsync();
      if (!current()) return false;
      T.loadMs = performance.now() - t0; T.auto = false; T.pkg = h.name;
      T.center = [(h.box[0] + h.box[2]) / 2, (h.box[1] + h.box[3]) / 2]; T.radius = Math.max(h.box[2] - h.box[0], h.box[3] - h.box[1]) / 2;
      const isGuest = document.body.classList.contains('mp-guest');
      if (h.sites && !isGuest) { try { parseKml(h.sites, label || h.name); } catch (e) { console.warn('area sites', e); } }
      renderInfo(); showTerrainUI();
      frameOn(T.center[0], T.center[1], T.radius);
      if (!isGuest) { buildOverlay(); buildContours(); drawMini(); showLoadedOnMap(); }
      TOD.refresh(); WATER.refresh(); MP.onTerrain();
      try { AB_INFRA.onTerrain(); } catch (e) {}
      if (typeof STREAM !== 'undefined') STREAM.onTerrainLoaded();
      if (typeof RADIO !== 'undefined') RADIO.onTerrainLoaded();
      return true;
    } catch (err) { console.error(err); toast('Could not open area: ' + err.message, 7000); return false; }
    finally { busy(null); set_loading(false); }
  }

  // area files have no UI any more: the package format is how multiplayer sends the host's area to phones
  kv.del('area');                                   // drop the copy older versions kept of the last opened area
  // ?area=<url>: open a hosted package directly (used for demos and, later, by multiplayer)
  const u = Q.get('area');
  if (u) (async () => {
    try { busy('Downloading area…'); const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); const buf = await readBounded(r.body); busy(null); await openBuffer(buf, u.split('/').pop()); }
    catch (err) { busy(null); toast('Could not download area: ' + err.message, 7000); }
  })();
  return { pack, unpack, openBuffer };
})();

export { AREA };
