// ======================================================================
//  Convert & export (src/convert.js)
//    LiDAR terrain: GeoTIFF, ASC, XYZ, hillshade GeoTIFF, Google Earth overlay
//    Sites:         Excel, CSV, KMZ, KML, GeoJSON, Shapefile, DXF
//  Everything is written in the browser. Nothing is uploaded.
// ======================================================================
const ND = -9999;

// ---- coordinate systems ----
export function wktOf(def, code) {
  const csrs = !def.datumCode || /none/i.test(def.datumCode), wgs = /wgs/i.test(def.datumCode || '');
  const gcs = wgs || code === 4326
    ? 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]'
    : `GEOGCS["GCS_North_American_1983${csrs ? '_CSRS' : ''}",DATUM["D_North_American_1983${csrs ? '_CSRS' : ''}",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]`;
  if (def.projName === 'longlat') return gcs;
  const utm = def.projName === 'utm', deg = r => +(r * 180 / Math.PI).toFixed(9);
  const p = utm ? { fe: 500000, fn: def.utmSouth ? 10000000 : 0, cm: def.zone * 6 - 183, k: 0.9996, lat: 0 } : { fe: def.x0 || 0, fn: def.y0 || 0, cm: deg(def.long0 || 0), k: def.k0 ?? def.k ?? 1, lat: deg(def.lat0 || 0) };
  const name = utm ? `${wgs ? 'WGS_1984' : csrs ? 'NAD_1983_CSRS' : 'NAD_1983'}_UTM_Zone_${def.zone}${def.utmSouth ? 'S' : 'N'}` : `EPSG_${code}`;
  return `PROJCS["${name}",${gcs},PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",${p.fe}],PARAMETER["False_Northing",${p.fn}],PARAMETER["Central_Meridian",${p.cm}],PARAMETER["Scale_Factor",${p.k}],PARAMETER["Latitude_Of_Origin",${p.lat}],UNIT["Meter",1.0]]`;
}

// ---- grids: { nx, ny, x0, y1, cx, cy, data (NaN = no data), epsg }, row 0 is the north edge ----
function sampler(g) {
  const { nx, ny, x0, y1, cx, cy, data } = g;
  return (x, y) => {
    const u = (x - x0) / cx - 0.5, v = (y1 - y) / cy - 0.5;
    if (u < -0.5 || v < -0.5 || u > nx - 0.5 || v > ny - 0.5) return NaN;
    const c = Math.max(0, Math.min(nx - 2, Math.floor(u))), r = Math.max(0, Math.min(ny - 2, Math.floor(v))), i = r * nx + c;
    const fu = u - c, fv = v - r;                                     // extends the slope over the outer half cell
    const z = (data[i] * (1 - fu) + data[i + 1] * fu) * (1 - fv) + (data[i + nx] * (1 - fu) + data[i + nx + 1] * fu) * fv;
    return z === z ? z : data[Math.max(0, Math.min(ny - 1, Math.round(v))) * nx + Math.max(0, Math.min(nx - 1, Math.round(u)))];
  };
}
// Resample to another coordinate system and cell size. toSrc and toDst convert single points.
export function warp(g, { epsg, cell, toDst, toSrc, geographic, maxCells = 64e6 }) {
  const x1 = g.x0 + g.nx * g.cx, y0 = g.y1 - g.ny * g.cy, edge = [];
  for (let i = 0; i <= 24; i++) { const f = i / 24, X = g.x0 + (x1 - g.x0) * f, Y = y0 + (g.y1 - y0) * f; edge.push(toDst(X, y0), toDst(X, g.y1), toDst(g.x0, Y), toDst(x1, Y)); }
  const xs = edge.map(p => p[0]), ys = edge.map(p => p[1]);
  let X0 = Math.min(...xs), X1 = Math.max(...xs), Y0 = Math.min(...ys), Y1 = Math.max(...ys), dx = cell, dy = cell;
  if (geographic) { dy = cell / 111320; dx = dy / Math.cos((Y0 + Y1) * Math.PI / 360); }
  else { X0 = Math.floor(X0 / cell) * cell; Y1 = Math.ceil(Y1 / cell) * cell; }
  const nx = Math.max(2, Math.ceil((X1 - X0) / dx - 1e-6)), ny = Math.max(2, Math.ceil((Y1 - Y0) / dy - 1e-6));
  if (nx * ny > maxCells) throw new Error('The result is too large. Pick a bigger cell size.');
  const out = new Float32Array(nx * ny), at = sampler(g), S = 16, bw = Math.ceil(nx / S) + 1;
  // exact conversion on a 16-cell lattice, linear in between
  let top = null;
  const line = r => { const a = new Float64Array(bw * 2); for (let k = 0; k < bw; k++) { const p = toSrc(X0 + (k * S + 0.5) * dx, Y1 - (r + 0.5) * dy); a[k * 2] = p[0]; a[k * 2 + 1] = p[1]; } return a; };
  for (let r0 = 0; r0 < ny; r0 += S) {
    top = top || line(r0); const bot = line(r0 + S);
    for (let r = r0; r < Math.min(ny, r0 + S); r++) {
      const fr = (r - r0) / S;
      for (let c = 0; c < nx; c++) {
        const k = (c / S) | 0, fc = (c - k * S) / S, j = k * 2;
        const mix = o => (top[j + o] * (1 - fc) + top[j + 2 + o] * fc) * (1 - fr) + (bot[j + o] * (1 - fc) + bot[j + 2 + o] * fc) * fr;
        out[r * nx + c] = at(mix(0), mix(1));
      }
    }
    top = bot;
  }
  return { nx, ny, x0: X0, y1: Y1, cx: dx, cy: dy, data: out, epsg };
}
export function hillshade(g, { az = 315, alt = 45 } = {}, geographic = false) {
  const { nx, ny, data } = g, out = new Uint8Array(nx * ny);
  const mx = geographic ? g.cx * 111320 * Math.cos((g.y1 - g.ny * g.cy / 2) * Math.PI / 180) : g.cx, my = geographic ? g.cy * 111320 : g.cy;
  const a = az * Math.PI / 180, e = alt * Math.PI / 180, lx = Math.sin(a) * Math.cos(e), ly = Math.cos(a) * Math.cos(e), lz = Math.sin(e);
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
    const i = r * nx + c, z = data[i]; if (!(z === z)) continue;
    const or = (v, w) => v === v ? v : w;
    const w = c ? or(data[i - 1], z) : z, x = c < nx - 1 ? or(data[i + 1], z) : z, n = r ? or(data[i - nx], z) : z, s = r < ny - 1 ? or(data[i + nx], z) : z;
    const gx = (x - w) / ((c && c < nx - 1 ? 2 : 1) * mx), gy = (n - s) / ((r && r < ny - 1 ? 2 : 1) * my);
    out[i] = Math.max(1, Math.min(255, Math.round(32 + 212 * Math.max(0, (-gx * lx - gy * ly + lz) / Math.sqrt(gx * gx + gy * gy + 1)))));
  }
  return out;
}

const deflate = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
// One band, deflated strips, georeferenced by EPSG code
export async function geotiff(g, { byte = null, geographic = false } = {}) {
  const { nx, ny } = g, bpp = byte ? 1 : 4, rows = Math.max(1, Math.min(ny, Math.floor(262144 / (nx * bpp)) || 1)), strips = [];
  for (let r = 0; r < ny; r += rows) {
    const n = Math.min(rows, ny - r) * nx;
    let raw;
    if (byte) raw = byte.subarray(r * nx, r * nx + n);
    else { const f = new Float32Array(n); for (let i = 0; i < n; i++) { const z = g.data[r * nx + i]; f[i] = z === z ? z : ND; } raw = new Uint8Array(f.buffer); }
    strips.push(await deflate(raw));
  }
  const keys = geographic ? [1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, g.epsg] : [1, 1, 0, 4, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, g.epsg, 3076, 0, 1, 9001];
  const nd = byte ? '0' : String(ND), size = { 2: 1, 3: 2, 4: 4, 12: 8 };
  const tags = [[256, 4, [nx]], [257, 4, [ny]], [258, 3, [bpp * 8]], [259, 3, [8]], [262, 3, [1]], [273, 4, strips.map(() => 0)], [277, 3, [1]], [278, 4, [rows]], [279, 4, strips.map(s => s.length)], [284, 3, [1]],
    [339, 3, [byte ? 1 : 3]], [33550, 12, [g.cx, g.cy, 0]], [33922, 12, [0, 0, 0, g.x0, g.y1, 0]], [34735, 3, keys], [42113, 2, [...nd + '\0'].map(c => c.charCodeAt(0))]];
  let extra = 8 + 2 + tags.length * 12 + 4;
  for (const t of tags) { const n = t[2].length * size[t[1]]; if (n > 4) { extra += extra % 2; t[3] = extra; extra += n; } }
  extra += (8 - extra % 8) % 8;
  let off = extra; for (let i = 0; i < strips.length; i++) { tags[5][2][i] = off; off += strips[i].length; }
  if (off > 4e9) throw new Error('The result is over 4 GB. Pick a bigger cell size.');
  const dv = new DataView(new ArrayBuffer(extra));
  dv.setUint16(0, 0x4949); dv.setUint16(2, 42, true); dv.setUint32(4, 8, true); dv.setUint16(8, tags.length, true);
  const put = (type, at, v) => type === 2 ? dv.setUint8(at, v) : type === 3 ? dv.setUint16(at, v, true) : type === 4 ? dv.setUint32(at, v, true) : dv.setFloat64(at, v, true);
  tags.forEach(([tag, type, vals, where], k) => {
    const at = 10 + k * 12; dv.setUint16(at, tag, true); dv.setUint16(at + 2, type, true); dv.setUint32(at + 4, vals.length, true);
    if (where) dv.setUint32(at + 8, where, true);
    vals.forEach((v, i) => put(type, (where || at + 8) + i * size[type], v));
  });
  return new Blob([dv.buffer, ...strips], { type: 'image/tiff' });
}
export function ascGrid(g) {
  const dp = g.cx < 0.01 ? 9 : 3, parts = [`ncols ${g.nx}\r\nnrows ${g.ny}\r\nxllcorner ${g.x0.toFixed(dp)}\r\nyllcorner ${(g.y1 - g.ny * g.cy).toFixed(dp)}\r\ncellsize ${g.cx}\r\nNODATA_value ${ND}\r\n`];
  for (let r = 0; r < g.ny; r++) { let s = ''; for (let c = 0; c < g.nx; c++) { const z = g.data[r * g.nx + c]; s += (c ? ' ' : '') + (z === z ? z.toFixed(3) : ND); } parts.push(s + '\r\n'); }
  return new Blob(parts, { type: 'text/plain' });
}
export function xyzText(g) {
  const dp = g.cx < 0.01 ? 8 : 3, parts = ['X,Y,Z\r\n'];
  for (let r = 0; r < g.ny; r++) { let s = ''; const y = (g.y1 - (r + 0.5) * g.cy).toFixed(dp); for (let c = 0; c < g.nx; c++) { const z = g.data[r * g.nx + c]; if (z === z) s += `${(g.x0 + (c + 0.5) * g.cx).toFixed(dp)},${y},${z.toFixed(3)}\r\n`; } parts.push(s); }
  return new Blob(parts, { type: 'text/plain' });
}

// ---- vectors: [{ name, folder, desc, color, data, type: 'point' | 'line' | 'poly', pts: [[x, y]] }] ----
const close = pts => pts.length && (pts[0][0] !== pts.at(-1)[0] || pts[0][1] !== pts.at(-1)[1]) ? [...pts, pts[0]] : pts;
const signed = p => { let a = 0; for (let i = 0; i < p.length - 1; i++) a += (p[i + 1][0] - p[i][0]) * (p[i + 1][1] + p[i][1]); return a; };   // > 0: clockwise
export function shapefile(type, feats, fields) {
  const code = { point: 1, line: 3, poly: 5 }[type], recs = feats.map(f => {
    let pts = f.pts;
    if (type === 'poly') { pts = close(pts); if (signed(pts) < 0) pts = [...pts].reverse(); }
    const b = new DataView(new ArrayBuffer(type === 'point' ? 20 : 48 + pts.length * 16)); b.setInt32(0, code, true);
    if (type === 'point') { b.setFloat64(4, pts[0][0], true); b.setFloat64(12, pts[0][1], true); return b; }
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].forEach((v, i) => b.setFloat64(4 + i * 8, v, true));
    b.setInt32(36, 1, true); b.setInt32(40, pts.length, true); b.setInt32(44, 0, true);
    pts.forEach((p, i) => { b.setFloat64(48 + i * 16, p[0], true); b.setFloat64(56 + i * 16, p[1], true); });
    return b;
  });
  const all = feats.flatMap(f => f.pts), xs = all.map(p => p[0]), ys = all.map(p => p[1]);
  const min = a => a.reduce((m, v) => Math.min(m, v), Infinity), max = a => a.reduce((m, v) => Math.max(m, v), -Infinity), box = [min(xs), min(ys), max(xs), max(ys)];
  const head = len => { const h = new DataView(new ArrayBuffer(100)); h.setInt32(0, 9994); h.setInt32(24, len / 2); h.setInt32(28, 1000, true); h.setInt32(32, code, true); box.forEach((v, i) => h.setFloat64(36 + i * 8, v, true)); return h; };
  const body = [], shx = new DataView(new ArrayBuffer(recs.length * 8)); let off = 100;
  recs.forEach((r, i) => { const h = new DataView(new ArrayBuffer(8)); h.setInt32(0, i + 1); h.setInt32(4, r.byteLength / 2); body.push(h, r); shx.setInt32(i * 8, off / 2); shx.setInt32(i * 8 + 4, r.byteLength / 2); off += 8 + r.byteLength; });
  // attributes: dBASE, UTF-8 text up to 254 bytes, names up to 10 characters
  const enc = new TextEncoder(), used = new Set(), cut = (s, n) => { let b = enc.encode(s); if (b.length > n) { while (n > 0 && (b[n] & 0xc0) === 0x80) n--; b = b.slice(0, n); } return b; };
  const cols = fields.slice(0, 250).map(f => {
    const base = (String(f.name).normalize('NFKD').replace(/[^\w]+/g, '_').replace(/^_+/, '') || 'FIELD').slice(0, 10); let nm = base;
    for (let i = 1; used.has(nm.toUpperCase()); i++) nm = base.slice(0, 10 - String(i).length) + i;
    used.add(nm.toUpperCase());
    const cells = feats.map(x => cut(String(f.get(x) ?? ''), 254));
    return { nm, cells, len: Math.max(1, ...cells.map(c => c.length)) };
  });
  const rl = 1 + cols.reduce((a, c) => a + c.len, 0), hl = 33 + cols.length * 32, dbf = new Uint8Array(hl + rl * feats.length + 1).fill(32), dv = new DataView(dbf.buffer), now = new Date();
  dbf.fill(0, 0, hl); dbf.set([3, now.getFullYear() - 1900, now.getMonth() + 1, now.getDate()]); dv.setUint32(4, feats.length, true); dv.setUint16(8, hl, true); dv.setUint16(10, rl, true);
  cols.forEach((c, k) => { const at = 32 + k * 32; dbf.set(enc.encode(c.nm), at); dbf[at + 11] = 67; dbf[at + 16] = c.len; }); dbf[hl - 1] = 13;
  feats.forEach((_, i) => { let at = hl + i * rl + 1; for (const c of cols) { dbf.set(c.cells[i], at); at += c.len; } }); dbf[dbf.length - 1] = 26;
  return { shp: new Blob([head(off), ...body]), shx: new Blob([head(100 + recs.length * 8), shx]), dbf: new Blob([dbf]) };
}
export function dxf(feats, geographic) {
  const o = [], dp = geographic ? 8 : 3, p = (...a) => { for (let i = 0; i < a.length; i += 2) o.push(a[i], a[i + 1]); };
  const clean = s => String(s || '').replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7e]/g, c => '\\U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')), layer = s => (String(s || 'SITES').normalize('NFKD').replace(/[^\w $-]+/g, '_').slice(0, 31) || 'SITES').toUpperCase();
  const names = [...new Set(feats.map(f => layer(f.folder)))], h = geographic ? 0.0001 : 2;
  p(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 0, 'ENDSEC', 0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, names.length);
  for (const n of names) p(0, 'LAYER', 2, n, 70, 0, 62, 7, 6, 'CONTINUOUS');
  p(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  for (const f of feats) {
    const l = layer(f.folder), z = (f.z ?? 0).toFixed(3), [x, y] = f.pts[0];
    if (f.type === 'point') p(0, 'POINT', 8, l, 10, x.toFixed(dp), 20, y.toFixed(dp), 30, z);
    else { p(0, 'POLYLINE', 8, l, 66, 1, 70, f.type === 'poly' ? 1 : 0, 10, 0, 20, 0, 30, 0); for (const [a, b] of f.pts) p(0, 'VERTEX', 8, l, 10, a.toFixed(dp), 20, b.toFixed(dp), 30, 0); p(0, 'SEQEND', 8, l); }
    if (f.name) p(0, 'TEXT', 8, l, 10, (x + h / 2).toFixed(dp), 20, (y + h / 2).toFixed(dp), 30, z, 40, h, 1, clean(f.name));
  }
  p(0, 'ENDSEC', 0, 'EOF');
  return new Blob([o.join('\r\n') + '\r\n'], { type: 'application/dxf' });
}
export async function xlsx(rows, JSZip, sheet = 'Sites', numeric = new Set()) {
  const x = t => String(t ?? '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
  const col = i => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
  const body = rows.map((r, j) => `<row r="${j + 1}">${r.map((v, i) => v === '' || v == null ? '' : j && numeric.has(i) && Number.isFinite(+v) ? `<c r="${col(i)}${j + 1}"><v>${+v}</v></c>` : `<c r="${col(i)}${j + 1}"${j ? '' : ' s="1"'} t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`).join('')}</row>`).join('');
  const widths = rows[0].map((_, i) => Math.min(44, Math.max(9, ...rows.slice(0, 200).map(r => String(r[i] ?? '').length + 2))));
  const z = new JSZip(), H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006';
  z.file('[Content_Types].xml', `${H}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`);
  z.file('_rels/.rels', `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  z.file('xl/workbook.xml', `${H}<workbook xmlns="${M}" xmlns:r="${R}"><sheets><sheet name="${x(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  z.file('xl/_rels/workbook.xml.rels', `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`);
  z.file('xl/styles.xml', `${H}<styleSheet xmlns="${M}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  z.file('xl/worksheets/sheet1.xml', `${H}<worksheet xmlns="${M}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData></worksheet>`);
  return z.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ---- dialog ----
export function createConverter(ctx) {
  const { getT, getEPSG, getSun, sites, proj4, defineEPSG, JSZip, readDem, esc, toast, busy, tick } = ctx;
  const RASTER = [['tif', 'GeoTIFF elevation (.tif)'], ['asc', 'ASCII grid (.asc)'], ['xyz', 'XYZ points (.xyz)'], ['shade', 'Hillshade picture (GeoTIFF)'], ['kmz', 'Hillshade for Google Earth (.kmz)']];
  const VECTOR = [['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV'], ['kmz', 'KMZ, Google Earth'], ['kml', 'KML'], ['shp', 'Shapefile (.zip)'], ['geojson', 'GeoJSON'], ['dxf', 'DXF, CAD']];
  const FIXED = { kmz: 1, kml: 1, geojson: 1 };                       // always latitude / longitude
  let dlg = null, files = [];
  const save = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 20000); };
  const slug = s => String(s || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'slopewalk';
  const conv = (from, to) => { if (+from === +to) return (x, y) => [x, y]; defineEPSG(from); defineEPSG(to); const f = proj4('EPSG:' + from, 'EPSG:' + to); return (x, y) => f.forward([x, y]); };
  const crsName = c => c === 4326 ? 'Latitude / longitude (WGS84)' : c === 3400 ? 'Alberta 10TM Forest (EPSG:3400)' : c === 3401 ? 'Alberta 10TM Resource (EPSG:3401)' : c >= 26901 && c <= 26923 ? `NAD83 UTM ${c - 26900}N (EPSG:${c})` : c >= 32601 && c <= 32660 ? `WGS84 UTM ${c - 32600}N (EPSG:${c})` : `EPSG:${c}`;
  const crsList = () => [...new Set([+getEPSG(), 4326, 26908, 26909, 26910, 26911, 26912, 26913, 26914, 3400, 3401])];

  function open(what) {
    dlg?.remove(); files = [];
    const T = getT(), n = sites.list().length, here = +getEPSG();
    if (!what) what = T ? 'area' : n ? 'sites' : 'file';
    dlg = document.createElement('div'); dlg.id = 'convDlg'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-label', 'Convert and export');
    dlg.innerHTML = `<div class="card"><div class="hd"><b>Convert &amp; export</b><button type="button" data-a="x" aria-label="Close">✕</button></div>
      <div class="cmGrid">
        <label for="cvWhat">What</label><select id="cvWhat"><option value="area"${T ? '' : ' disabled'}>${T ? `Loaded terrain · ${Math.round(T.nx * T.cell)} × ${Math.round(T.ny * T.cell)} m at ${+T.cell.toFixed(2)} m` : 'Loaded terrain (load an area first)'}</option><option value="file">LiDAR files from this computer</option><option value="sites"${n ? '' : ' disabled'}>${n ? `Sites · ${n}` : 'Sites (load a CSV, Excel or KMZ first)'}</option></select>
        <label class="cvF" for="cvPick">Files</label><button type="button" id="cvPick" class="cvF">Choose GeoTIFF, ASC or XYZ</button>
        <label for="cvFmt">Save as</label><select id="cvFmt"></select>
        <label for="cvCrs">Coordinates</label><select id="cvCrs">${crsList().map(c => `<option value="${c}"${c === here ? ' selected' : ''}>${esc(crsName(c))}</option>`).join('')}</select>
        <label class="cvR" for="cvCell">Cell size</label><select id="cvCell" class="cvR"><option value="0">Same as source</option>${[0.5, 1, 2, 5, 10].map(v => `<option value="${v}">${v} m</option>`).join('')}</select>
      </div><div class="stat" id="cvNote"></div>
      <div class="ft"><span class="stat">Made on your device. Nothing is uploaded.</span><button type="button" class="pri" data-a="go">Export</button></div>
      <input type="file" id="cvIn" multiple accept=".tif,.tiff,.asc,.xyz,.prj" hidden></div>`;
    document.body.appendChild(dlg);
    const $ = id => dlg.querySelector('#' + id), shut = () => { dlg?.remove(); dlg = null; };
    $('cvWhat').value = what;
    const sync = () => {
      const v = $('cvWhat').value === 'sites', f = $('cvWhat').value === 'file', keep = $('cvFmt').value, list = v ? VECTOR : RASTER;
      if ($('cvFmt').dataset.v !== String(v)) { $('cvFmt').innerHTML = list.map(([k, l]) => `<option value="${k}">${l}</option>`).join(''); $('cvFmt').dataset.v = v; if (list.some(([k]) => k === keep)) $('cvFmt').value = keep; }
      dlg.querySelectorAll('.cvR').forEach(e => e.classList.toggle('hidden', v)); dlg.querySelectorAll('.cvF').forEach(e => e.classList.toggle('hidden', !f));
      const fmt = $('cvFmt').value; $('cvCrs').disabled = !!FIXED[fmt]; if (FIXED[fmt]) $('cvCrs').value = '4326';
      $('cvPick').textContent = files.length ? `${files.filter(x => !/\.prj$/i.test(x.name)).length} chosen` : 'Choose GeoTIFF, ASC or XYZ';
      $('cvNote').textContent = fmt === 'shp' ? 'Points, lines and polygons go in separate shapefiles. Column names are cut to 10 characters.' : !v && $('cvCrs').value !== String(here) ? 'Heights are resampled to the new grid. Vertical datum is not changed.' : '';
    };
    sync();
    $('cvWhat').onchange = () => { sync(); }; $('cvFmt').onchange = () => { const was = $('cvCrs').disabled; sync(); if (was && !FIXED[$('cvFmt').value]) { $('cvCrs').value = String(here); sync(); } }; $('cvCrs').onchange = sync;
    $('cvPick').onclick = () => $('cvIn').click(); $('cvIn').onchange = e => { files = [...e.target.files]; sync(); };
    dlg.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') shut(); }); dlg.addEventListener('keyup', e => e.stopPropagation());
    dlg.addEventListener('pointerdown', e => { if (e.target === dlg) shut(); });
    dlg.querySelector('[data-a=x]').onclick = shut;
    dlg.querySelector('[data-a=go]').onclick = async () => {
      const o = { what: $('cvWhat').value, fmt: $('cvFmt').value, epsg: +$('cvCrs').value, cell: +$('cvCell').value };
      if (o.what === 'file' && !files.length) return $('cvIn').click();
      busy('Exporting…'); await tick(); await new Promise(r => setTimeout(r, 30));
      try { const made = await run(o); shut(); toast('Saved ' + made.join(', '), 3200); }
      catch (e) { console.error(e); toast('Could not export: ' + e.message, 6000); }
      finally { busy(null); }
    };
    $('cvFmt').focus();
  }

  async function run(o) {
    const made = [], out = (blob, name) => { save(blob, name); made.push(name); };
    if (o.what === 'sites') { await vector(o, out); return made; }
    if (o.what === 'area') {
      const T = getT();
      await raster({ nx: T.nx, ny: T.ny, x0: T.x0, y1: T.y1, cx: T.cell, cy: T.cell, data: T.H, epsg: +T.epsg || +getEPSG() }, 'terrain_' + Math.round(T.cx) + '_' + Math.round(T.cy), o, out);
      return made;
    }
    const dems = files.filter(f => !/\.prj$/i.test(f.name));
    for (const [i, f] of dems.entries()) {
      busy(`Converting ${i + 1} / ${dems.length}`); await tick();
      const t = await readDem(f, files);
      const bad = v => v === t.nd || !(v > -1000) || !Number.isFinite(v), data = Float32Array.from(t.data, v => bad(v) ? NaN : v);
      await raster({ nx: t.w, ny: t.h, x0: t.x0, y1: t.y1, cx: t.rx, cy: t.ry, data, epsg: +t.epsg || +getEPSG() }, slug(f.name), o, out);
    }
    return made;
  }

  async function raster(g, name, o, out) {
    const geo = c => proj4.defs('EPSG:' + c)?.projName === 'longlat', native = Math.max(g.cx, g.cy);
    let epsg = o.fmt === 'kmz' ? 4326 : o.epsg, cell = Math.max(o.cell, 0) || native;
    defineEPSG(g.epsg); defineEPSG(epsg);
    const ll = geo(epsg);
    if (o.fmt === 'kmz') cell = Math.max(cell, Math.max(g.nx * g.cx, g.ny * g.cy) / 4096);
    if (o.fmt === 'asc' && ll) throw new Error('ASCII grids need metres. Pick a UTM or 10TM system.');
    if (epsg !== g.epsg || Math.abs(cell - native) > 1e-6 || (o.fmt === 'asc' && Math.abs(g.cx - g.cy) > 1e-9)) g = warp(coarsen(g, cell), { epsg, cell, geographic: ll, toDst: conv(g.epsg, epsg), toSrc: conv(epsg, g.epsg) });
    const prj = wktOf(proj4.defs('EPSG:' + epsg), epsg), tag = `${name}_${epsg === 4326 ? 'latlon' : epsg}`;
    if (o.fmt === 'tif') out(await geotiff(g, { geographic: ll }), tag + '.tif');
    else if (o.fmt === 'shade') out(await geotiff(g, { byte: hillshade(g, getSun(), ll), geographic: ll }), tag + '_hillshade.tif');
    else if (o.fmt === 'kmz') {
      const s = hillshade(g, getSun(), true), cv = document.createElement('canvas'); cv.width = g.nx; cv.height = g.ny;
      const im = new ImageData(g.nx, g.ny); for (let i = 0; i < s.length; i++) { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = s[i]; im.data[i * 4 + 3] = s[i] ? 255 : 0; }
      cv.getContext('2d').putImageData(im, 0, 0);
      const z = new JSZip(), f = v => v.toFixed(8);
      z.file('doc.kml', `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><GroundOverlay><name>${esc(name)}</name><Icon><href>hillshade.png</href></Icon><LatLonBox><north>${f(g.y1)}</north><south>${f(g.y1 - g.ny * g.cy)}</south><east>${f(g.x0 + g.nx * g.cx)}</east><west>${f(g.x0)}</west></LatLonBox></GroundOverlay></kml>`);
      z.file('hillshade.png', await new Promise(r => cv.toBlob(r, 'image/png')));
      out(await z.generateAsync({ type: 'blob', mimeType: 'application/vnd.google-earth.kmz' }), name + '_hillshade.kmz');
    } else {                                                          // text grids carry their projection beside them
      const z = new JSZip(); z.file(`${tag}.${o.fmt}`, o.fmt === 'asc' ? ascGrid(g) : xyzText(g)); z.file(tag + '.prj', prj);
      out(await z.generateAsync({ type: 'blob', compression: 'DEFLATE' }), `${tag}_${o.fmt}.zip`);
    }
  }
  // Average blocks first when the new cells are much bigger, so no ground is skipped
  function coarsen(g, cell) {
    const k = Math.floor(cell / Math.max(g.cx, g.cy) + 1e-6); if (k < 2) return g;
    const nx = Math.ceil(g.nx / k), ny = Math.ceil(g.ny / k), data = new Float32Array(nx * ny);
    for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) { let s = 0, n = 0; for (let j = r * k; j < Math.min(g.ny, (r + 1) * k); j++) for (let i = c * k; i < Math.min(g.nx, (c + 1) * k); i++) { const z = g.data[j * g.nx + i]; if (z === z) { s += z; n++; } } data[r * nx + c] = n ? s / n : NaN; }
    return { ...g, nx, ny, cx: g.cx * k, cy: g.cy * k, data };
  }

  async function vector(o, out) {
    if (o.fmt === 'kmz' || o.fmt === 'kml') { out(...await sites.kml(o.fmt === 'kmz')); return; }
    if (o.fmt === 'csv' || o.fmt === 'xlsx') {
      const { rows, numeric } = sites.table(o.epsg), name = sites.fileName(o.fmt);
      if (o.fmt === 'xlsx') out(await xlsx(rows, JSZip, 'Sites', numeric), name);
      else out(sites.csv(rows), name);
      return;
    }
    const list = sites.list(), to = conv(4326, o.fmt === 'geojson' ? 4326 : o.epsg), name = sites.fileName(o.fmt === 'shp' ? 'zip' : o.fmt);
    if (o.fmt === 'geojson') {
      const g = x => { const c = x.lonlat.map(([a, b]) => [+a.toFixed(7), +b.toFixed(7)]); if (x.type === 'point') return { type: 'Point', coordinates: c[0] }; if (x.type === 'line') return { type: 'LineString', coordinates: c }; const r = close(c); return { type: 'Polygon', coordinates: [signed(r) > 0 ? [...r].reverse() : r] }; };
      const f = list.map(s => ({ type: 'Feature', properties: { ...s.data, name: s.name, folder: s.folder || undefined, description: s.desc || undefined, color: s.color || undefined }, geometry: s.geoms.length === 1 ? g(s.geoms[0]) : { type: 'GeometryCollection', geometries: s.geoms.map(g) } }));
      out(new Blob([JSON.stringify({ type: 'FeatureCollection', features: f })], { type: 'application/geo+json' }), name); return;
    }
    const feats = list.flatMap(s => s.geoms.filter(g => g.lonlat.length).map(g => ({ name: s.name, folder: s.folder, desc: s.desc, color: s.color, data: s.data || {}, type: g.type === 'point' ? 'point' : g.type === 'line' ? 'line' : 'poly', z: sites.elevation(s), pts: g.lonlat.map(([x, y]) => to(x, y)) })));
    if (o.fmt === 'dxf') { out(dxf(feats, o.epsg === 4326), name); return; }
    const z = new JSZip(), base = name.replace(/\.zip$/, ''), keys = [...new Set(feats.flatMap(f => Object.keys(f.data)))], fields = [{ name: 'Name', get: f => f.name }, { name: 'Folder', get: f => f.folder }, { name: 'Notes', get: f => f.desc }, { name: 'Elev_m', get: f => Number.isFinite(f.z) ? f.z.toFixed(2) : '' }, ...keys.map(k => ({ name: k, get: f => f.data[k] }))];
    for (const [t, suffix] of [['point', 'points'], ['line', 'lines'], ['poly', 'polygons']]) {
      const f = feats.filter(x => x.type === t); if (!f.length) continue;
      const s = shapefile(t, f, fields), n = `${base}_${suffix}`;
      z.file(n + '.shp', s.shp); z.file(n + '.shx', s.shx); z.file(n + '.dbf', s.dbf); z.file(n + '.cpg', 'UTF-8'); defineEPSG(o.epsg); z.file(n + '.prj', wktOf(proj4.defs('EPSG:' + o.epsg), o.epsg));
    }
    out(await z.generateAsync({ type: 'blob', compression: 'DEFLATE' }), name);
  }
  return { open, run: (o, f) => { if (f) files = f; return run(o); }, get isOpen() { return !!dlg; } };
}
