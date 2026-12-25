// ======================================================================
//  Reads shapefiles (.shp with .dbf, .prj, .cpg) and DXF drawings (src/vector-files.js)
//  Both give a list of { name, desc, folder, data, geoms: [{ type: 'point' | 'line' | 'poly', xy: [[x, y], …], holes }] }
//  in the file's own coordinates. src/sites.js puts them on the map.
// ======================================================================
const breathe = () => new Promise(r => setTimeout(r, 0));

// ---- shapefile ----
const area = r => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[0][0]) * (r[i][1] - r[0][1]) - (r[i][0] - r[0][0]) * (r[j][1] - r[0][1]); return a / 2; };
const inside = ([x, y], r) => { let hit = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [ax, ay] = r[i], [bx, by] = r[j]; if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) hit = !hit; } return hit; };
// Outer rings run clockwise and holes the other way. A hole goes to the smallest ring around it.
function polygons(rings) {
  rings = rings.filter(r => r.length > 2).map(r => ({ r, a: area(r) })); if (!rings.length) return [];
  let outer = rings.filter(o => o.a < 0), holes = rings.filter(o => o.a >= 0); if (!outer.length) { outer = rings; holes = []; }
  const out = outer.map(o => ({ type: 'poly', xy: o.r, holes: [], size: Math.abs(o.a) }));
  for (const h of holes) { const home = out.filter(o => inside(h.r[0], o.xy) || inside(h.r[1], o.xy)).sort((a, b) => a.size - b.size)[0]; if (home) home.holes.push(h.r); else out.push({ type: 'poly', xy: h.r, holes: [], size: 0 }); }
  return out.map(({ type, xy, holes }) => ({ type, xy, ...(holes.length && { holes }) }));
}
export async function readShp(buf) {                           // one entry for each record, null where it has no shape
  const v = new DataView(buf), out = [];
  if (buf.byteLength < 100 || v.getInt32(0) !== 9994) throw new Error('this is not a shapefile, or it is damaged.');
  const f = at => v.getFloat64(at, true), end = Math.min(buf.byteLength, v.getInt32(24) * 2 || Infinity);
  for (let at = 100, next; at + 12 <= end; at = next) {
    const p = at + 8; next = p + v.getInt32(at + 4) * 2; if (next <= p || next > buf.byteLength) break;
    const type = v.getInt32(p, true), base = type % 10; let geoms = [], z;
    const pts = (from, n) => Array.from({ length: n }, (_, i) => [f(from + i * 16), f(from + i * 16 + 8)]).filter(q => Number.isFinite(q[0]) && Number.isFinite(q[1]) && q[0] > -1e38);
    if (base === 1) { geoms = pts(p + 4, 1).map(q => ({ type: 'point', xy: [q] })); if (type === 11) z = f(p + 20); }
    else if (base === 8) { const n = v.getInt32(p + 36, true); if (p + 40 + n * 16 > next) break; geoms = pts(p + 40, n).map(q => ({ type: 'point', xy: [q] })); }
    else if (base === 3 || base === 5) {
      const parts = v.getInt32(p + 36, true), n = v.getInt32(p + 40, true), first = p + 44 + parts * 4; if (first + n * 16 > next) break;
      const from = Array.from({ length: parts }, (_, i) => v.getInt32(p + 44 + i * 4, true)), rows = from.map((a, i) => pts(first + a * 16, (from[i + 1] ?? n) - a));
      geoms = base === 3 ? rows.filter(r => r.length > 1).map(xy => ({ type: 'line', xy })) : polygons(rows);
    } else if (type === 31) throw new Error('3D multipatch shapefiles are not supported.');
    out.push(geoms.length ? { geoms, z } : null);
    if (out.length % 5000 === 0) await breathe();
  }
  return out;
}
const PAGES = { 0x57: 'windows-1252', 0x03: 'windows-1252', 0x4e: 'gbk', 0x65: 'cp866', 0xc8: 'windows-1250', 0xc9: 'windows-1251' };
export async function readDbf(buf, cpg = '') {                 // one plain object for each record, in the order of the shapes
  const v = new DataView(buf), u8 = new Uint8Array(buf), n = v.getUint32(4, true), head = v.getUint16(8, true), size = v.getUint16(10, true), cols = [];
  const as = /1252|8859-?1\b|^ansi/i.test(cpg) ? 'windows-1252' : /utf/i.test(cpg) ? 'utf-8' : /^\s*(\d{4})\s*$/.test(cpg) ? 'windows-' + cpg.trim() : PAGES[u8[29]] || '';
  let known, plain = new TextDecoder('windows-1252'); try { known = as && new TextDecoder(as); } catch (e) { console.warn('dbf character set', as); }
  const utf = new TextDecoder('utf-8', { fatal: true }), text = b => { if (known) return known.decode(b); try { return utf.decode(b); } catch (e) { return plain.decode(b); } };
  for (let at = 32, pos = 1; at + 32 <= head && u8[at] !== 13; at += 32) {
    const raw = u8.subarray(at, at + 11), z = raw.indexOf(0), type = String.fromCharCode(u8[at + 11]), len = type === 'C' ? u8[at + 16] + u8[at + 17] * 256 : u8[at + 16];
    cols.push({ name: text(z < 0 ? raw : raw.subarray(0, z)).trim(), type, len, pos }); pos += len;
  }
  const rows = [];
  for (let i = 0; i < n && head + (i + 1) * size <= buf.byteLength; i++) {
    const at = head + i * size, row = {};
    for (const c of cols) {
      let t = text(u8.subarray(at + c.pos, at + c.pos + c.len)).replace(/\0+/g, '').trim();
      if (c.type === 'D') t = /^\d{8}$/.test(t) ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6)}` : '';
      else if (/^[NF]$/.test(c.type)) { t = /^\*+$/.test(t) ? '' : /e/i.test(t) ? String(+t) : t.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''); }
      else if (c.type === 'L') t = /[YyTt]/.test(t) ? 'Yes' : /[NnFf]/.test(t) ? 'No' : '';
      if (t && c.name && !(c.name in row)) row[c.name] = t;
    }
    rows.push(u8[at] === 42 ? null : row);                     // null: deleted
    if (rows.length % 5000 === 0) await breathe();
  }
  return rows;
}
const OWN = /^(kind|type|description|latitude|longitude|easting|northing|epsg|color)$/i;      // these names already mean something in the table
export function shpFeatures(shapes, rows, title) {
  const keys = [...new Set((rows || []).flatMap(r => r ? Object.keys(r) : []))], pick = (...res) => { for (const re of res) { const k = keys.find(k => re.test(k)); if (k) return k; } };
  const nm = pick(/^(name|label|title|site_?name)$/i, /name$/i, /^(site_?id|label|station|id)$/i), fo = pick(/^folder$/i), no = pick(/^(notes|descriptio|description|comments?|remarks)$/i), el = pick(/^elev_m$/i, /^elevation_$/i), out = [];
  shapes.forEach((s, i) => {
    const r = rows ? rows[i] : {}; if (!s || r === null) return; const data = {};
    for (const [k, v] of Object.entries(r || {})) if (k !== nm && k !== fo && k !== no && k !== el) data[OWN.test(k) ? k + ' (file)' : k] = v;
    const z = el && r?.[el] || (Number.isFinite(s.z) && s.z ? String(+s.z.toFixed(3)) : ''); if (z) data.Elevation_m = z;
    out.push({ name: r?.[nm] || `${title} ${i + 1}`, folder: r?.[fo] || '', desc: r?.[no] || '', data, geoms: s.geoms });
  });
  return out;
}

// ---- DXF ----
const SKIP = new Set(['VIEWPORT', 'SEQEND', 'ATTDEF', 'ATTRIB', 'VERTEX', 'ACAD_PROXY_ENTITY', 'OLE2FRAME', 'WIPEOUT']);
const clean = t => String(t || '').replace(/\\U\+([\da-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/%%d/gi, '°').replace(/%%c/gi, 'Ø').replace(/%%p/gi, '±').replace(/%%[uok]/gi, '');
const mtext = t => clean(t).replace(/\\P|\\N/g, ' ').replace(/\\[ACcFfHQTWp][^;\\{}]*;/g, '').replace(/\\S([^;]*);/g, (_, s) => s.replace(/[\^#]/g, '/')).replace(/\\[LlOoKk~]/g, ' ').replace(/(^|[^\\])[{}]/g, '$1').replace(/\\([\\{}])/g, '$1');
const arc = (x, y, r, a, b) => { const n = Math.max(2, Math.ceil(Math.abs(b - a) / (Math.PI / 24))); return Array.from({ length: n + 1 }, (_, i) => { const t = a + (b - a) * i / n; return [x + r * Math.cos(t), y + r * Math.sin(t)]; }); };
// Corners with a bulge (the tangent of a quarter of the arc's angle) become short straight pieces
function bent(pts, closed) {
  const out = [], n = pts.length;
  for (let i = 0; i < n; i++) {
    const [x, y, b] = pts[i], q = pts[(i + 1) % n]; out.push([x, y]); if (!b || i === n - 1 && !closed) continue;
    const dx = q[0] - x, dy = q[1] - y, k = (1 - b * b) / (4 * b), cx = (x + q[0]) / 2 - dy * k, cy = (y + q[1]) / 2 + dx * k, from = Math.atan2(y - cy, x - cx), r = Math.hypot(x - cx, y - cy);
    out.push(...arc(cx, cy, r, from, from + 4 * Math.atan(b)).slice(1, -1));
  }
  if (closed && n > 2) out.push([...out[0]]); return out;
}
function spline(deg, knots, ctrl, w) {
  const n = ctrl.length; if (n < 2) return ctrl; if (knots.length !== n + deg + 1 || deg < 1) return ctrl;
  const a = knots[deg], b = knots[n], steps = Math.min(600, Math.max(16, n * 8)), out = [];
  for (let s = 0; s <= steps; s++) {
    const u = s === steps ? b : a + (b - a) * s / steps; let k = deg; while (k < n - 1 && u >= knots[k + 1]) k++;
    const d = Array.from({ length: deg + 1 }, (_, j) => { const i = j + k - deg, g = w[i] || 1; return [ctrl[i][0] * g, ctrl[i][1] * g, g]; });
    for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) { const i = j + k - deg, den = knots[i + deg - r + 1] - knots[i], t = den ? (u - knots[i]) / den : 0; d[j] = d[j].map((v, m) => d[j - 1][m] * (1 - t) + v * t); }
    out.push([d[deg][0] / d[deg][2], d[deg][1] / d[deg][2]]);
  }
  return out;
}
export async function readDxf(text) {
  if (/^AutoCAD Binary DXF/.test(text)) throw new Error('this is a binary DXF. In AutoCAD, save it as a text (ASCII) DXF.');
  const L = text.split(/\r\n|\n|\r/), blocks = new Map(), used = new Map(), feats = [], left = {}; let main = [], list = null, section = '', block = null, open = null, went = 0;
  // 1) the drawing as a list of things, each with its pairs of code and value
  let thing = null;
  const put = t => {
    if (!list) return;
    if (t.type === 'VERTEX' || t.type === 'ATTRIB') { if (open) open.kids.push(t); return; }
    if (t.type === 'SEQEND') { open = null; return; }
    open = null; if (t.type === 'POLYLINE' || t.type === 'INSERT') { t.kids = []; open = t; }
    if (t.type === 'INSERT') { const n = one(t, 2); used.set(n, (used.get(n) || 0) + 1); }
    list.push(t);
  };
  const one = (t, c) => { for (const p of t.pairs) if (p[0] === c) return p[1]; }, num = (t, c, or = 0) => { const n = parseFloat(one(t, c)); return Number.isFinite(n) ? n : or; }, all = (t, c) => t.pairs.filter(p => p[0] === c).map(p => parseFloat(p[1]));
  const done = () => {
    const t = thing; thing = null; if (!t) return;
    if (t.type === 'SECTION') { section = one(t, 2); list = section === 'ENTITIES' ? main : null; }
    else if (t.type === 'ENDSEC') { section = ''; list = null; open = null; }
    else if (section === 'BLOCKS' && t.type === 'BLOCK') { block = { x: num(t, 10), y: num(t, 20), list: [] }; blocks.set(one(t, 2), block); list = block.list; }
    else if (section === 'BLOCKS' && t.type === 'ENDBLK') { block = list = open = null; }
    else put(t);
  };
  for (let i = 0; i + 1 < L.length; i += 2) {
    const code = parseInt(L[i], 10); if (!Number.isFinite(code)) { if (!L[i].trim()) { i--; continue; } throw new Error('this is not a DXF drawing, or it is damaged.'); }
    if (code === 0) { done(); thing = { type: L[i + 1].trim().toUpperCase(), pairs: [] }; if (thing.type === 'EOF') break; } else if (thing) thing.pairs.push([code, code === 1 || code === 3 ? L[i + 1] : L[i + 1].trim()]);
    if ((i & 0x3ffff) === 0) await breathe();
  }
  done(); if (!text.includes('SECTION')) throw new Error('this is not a DXF drawing, or it is damaged.'); if (!main.length) throw new Error('nothing is drawn in its model space.');

  // 2) shapes. at: where a block is placed
  const add = (layer, type, xy, z, more = {}) => { if (xy.length && xy.every(p => Number.isFinite(p[0]) && Number.isFinite(p[1])) && (type === 'point' || xy.length > 1)) { const f = { name: '', desc: '', folder: layer, data: z ? { Elevation_m: String(+z.toFixed(3)) } : {}, geoms: [{ type, xy }], ...more }; feats.push(f); return f; } };
  const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
  async function draw(list, move, parent, depth) {
    let last = null, h = 0;                                      // last: the shape just before, for a name written next to it
    for (const t of list) {
      if (++went % 4000 === 0) await breathe(); if (num(t, 67) === 1) continue;      // on a paper sheet
      const own = one(t, 8) || '0', layer = own === '0' && parent ? parent : clean(own), flip = num(t, 230, 1) < 0 ? -1 : 1, P = (x, y) => move(x * flip, y), at = () => P(num(t, 10), num(t, 20)); let f = null;
      const z = num(t, 30) || num(t, 38);
      switch (t.type) {
        case 'POINT': f = add(layer, 'point', [at()], z); break;
        case 'LINE': { const a = move(num(t, 10), num(t, 20)), b = move(num(t, 11), num(t, 21)); if (last?.chain && last.folder === layer && same(last.geoms[0].xy.at(-1), a)) { last.geoms[0].xy.push(b); f = last; } else if (!same(a, b) && (f = add(layer, 'line', [a, b]))) Object.defineProperty(f, 'chain', { value: true }); break; }
        case 'LWPOLYLINE': { const p = []; for (const [c, v] of t.pairs) { if (c === 10) p.push([+v, 0, 0]); else if (c === 20 && p.length) p.at(-1)[1] = +v; else if (c === 42 && p.length) p.at(-1)[2] = +v; } const shut = (num(t, 70) & 1) === 1; f = add(layer, shut && !z && p.length > 2 ? 'poly' : 'line', bent(p, shut).map(q => P(...q)), z); break; }
        case 'POLYLINE': { const k = num(t, 70); if (k & 80) { left.surfaces = (left.surfaces || 0) + 1; break; } const p = t.kids.filter(q => !(num(q, 70) & 16)).map(q => [num(q, 10), num(q, 20), num(q, 42), num(q, 30)]), shut = (k & 1) === 1, level = !(k & 8) || p.every(q => q[3] === p[0][3]) ? z || p[0]?.[3] || 0 : 0; f = add(layer, shut && !level && p.length > 2 ? 'poly' : 'line', bent(p, shut).map(q => k & 8 ? move(...q) : P(...q)), level); break; }
        case 'CIRCLE': f = add(layer, 'poly', arc(num(t, 10), num(t, 20), num(t, 40), 0, 2 * Math.PI).map(q => P(...q)), z); break;
        case 'ARC': { const a = num(t, 50) * Math.PI / 180; let b = num(t, 51) * Math.PI / 180; if (b <= a) b += 2 * Math.PI; f = add(layer, 'line', arc(num(t, 10), num(t, 20), num(t, 40), a, b).map(q => P(...q)), z); break; }
        case 'ELLIPSE': { const x = num(t, 10), y = num(t, 20), mx = num(t, 11), my = num(t, 21), k = num(t, 40, 1) * flip, a = num(t, 41); let b = num(t, 42, 2 * Math.PI); if (b <= a) b += 2 * Math.PI; const whole = b - a > 2 * Math.PI - 1e-4; f = add(layer, whole ? 'poly' : 'line', arc(0, 0, 1, a, b).map(([c, s]) => move(x + mx * c - my * k * s, y + my * c + mx * k * s)), num(t, 30)); break; }
        case 'SPLINE': { const cx = all(t, 10), cy = all(t, 20), fx = all(t, 11), fy = all(t, 21), c = cx.map((x, i) => [x, cy[i]]); f = add(layer, 'line', (c.length ? spline(num(t, 71, 3), all(t, 40), c, all(t, 41)) : fx.map((x, i) => [x, fy[i]])).map(q => move(...q)), num(t, 30)); break; }
        case 'TEXT': case 'MTEXT': {
          const say = (t.type === 'TEXT' ? clean(one(t, 1)) : mtext(t.pairs.filter(p => p[0] === 3 || p[0] === 1).map(p => p[1]).join(''))).trim(); if (!say) break; h = num(t, 40);
          const [x, y] = at(), [a, b] = last?.geoms[0].xy[0] || [NaN]; if (!last?.name && Math.abs(x - a - h / 2) < h / 10 && Math.abs(y - b - h / 2) < h / 10) last.name = say;      // SlopeWalk's own exports write a name like this
          else add(layer, 'point', [[x, y]], z, { name: say }); break;
        }
        case 'INSERT': {
          const n = one(t, 2), b = blocks.get(n); if (!b || /^\*[DT]/i.test(n)) { if (/^\*D/i.test(n)) left.dimensions = (left.dimensions || 0) + 1; break; }
          const tags = t.kids.map(k => [clean(one(k, 2)), clean(one(k, 1)).trim()]).filter(k => k[1]);
          if (tags.length || used.get(n) > 2 && !n.startsWith('*')) {       // a symbol: one point, with what is written on it
            const nm = tags.find(k => /name|^id$|label|no\.?$|num/i.test(k[0])) || tags[0]; f = add(layer, 'point', [at()], z, { name: nm ? nm[1] : clean(n), data: { ...(z && { Elevation_m: String(z) }), Symbol: clean(n), ...Object.fromEntries(tags.map(([k, v]) => [OWN.test(k) ? k + ' (file)' : k, v])) } }); break;
          }
          if (depth > 7) break; const sx = num(t, 41, 1), sy = num(t, 42, 1), r = num(t, 50) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), X = num(t, 10), Y = num(t, 20), cols = Math.min(200, num(t, 70, 1) || 1), rows = Math.min(200, num(t, 71, 1) || 1);
          for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) await draw(b.list, (x, y) => { const u = (x - b.x) * sx + i * num(t, 44), w = (y - b.y) * sy + j * num(t, 45); return P(X + u * c - w * s, Y + u * s + w * c); }, layer, depth + 1);
          break;
        }
        default: if (!SKIP.has(t.type)) { const k = { HATCH: 'hatches', '3DFACE': 'surfaces', SOLID: 'solid fills', DIMENSION: 'dimensions', LEADER: 'leaders', MULTILEADER: 'leaders', IMAGE: 'images' }[t.type] || 'other items'; left[k] = (left[k] || 0) + 1; }
      }
      last = f; if (feats.length > 300000) throw new Error('the drawing has more than 300,000 items. Save only the layers you need.');
    }
  }
  await draw(main, (x, y) => [x, y], '', 0);
  if (!feats.length) throw new Error('it has no points, lines or areas.');
  for (const f of feats) f.name ||= f.folder;
  return { feats, left: Object.entries(left).map(([k, n]) => `${k} (${n.toLocaleString()})`) };
}

// ---- zips: what is in them, for a zip that holds more than shapefiles and drawings (those stay zipped for loadVectors) ----
export async function openZips(files, JSZip, known) {
  const out = [];
  for (const f of files) {
    if (!/\.zip$/i.test(f.name) || /\.slopewalk\.zip$/i.test(f.name) || f.size > 1.5e9) { out.push(f); continue; }
    const zip = await JSZip.loadAsync(f).catch(() => null), all = zip ? Object.values(zip.files).filter(e => !e.dir && !/(^|\/)(__MACOSX|\.)/.test(e.name)) : [];
    if (!all.some(e => known.test(e.name))) { out.push(f); continue; }
    for (const e of all) if (known.test(e.name) || /\.(shp|dbf|prj|cpg|dxf)$/i.test(e.name)) out.push(new File([await e.async('blob')], e.name.replace(/^.*\//, ''), { lastModified: +e.date || 0 }));
  }
  return out;
}

// ---- which files belong together ----
export const VECTOR = /\.(shp|dxf|zip)$/i, BESIDE = /\.(dbf|shx|cpg|prj|sbn|sbx|qix|qmd|qpj)$/i, stem = n => n.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
export function groups(files) {                                // [{ name, parts: [{ shp, dbf, prj, cpg } or { dxf, prj }] }]
  const by = new Map(), out = [], ends = /_(points|lines|polygons)$/;
  for (const f of files) by.set(f.name.replace(/^.*[\\/]/, '').toLowerCase(), f);
  const near = (n, e) => by.get(`${stem(n)}.${e}`.toLowerCase());
  for (const f of files) {
    const n = f.name.replace(/^.*[\\/]/, ''), s = stem(n);
    if (/\.dxf$/i.test(n)) out.push({ name: n, parts: [{ dxf: f, prj: near(n, 'prj') }] });
    else if (/\.shp$/i.test(n)) {
      const part = { title: s, shp: f, dbf: near(n, 'dbf'), prj: near(n, 'prj'), cpg: near(n, 'cpg') }, one = ends.test(s) ? s.replace(ends, '') : '', mate = one && out.find(g => g.one === one);      // SlopeWalk writes points, lines and polygons apart
      if (mate) mate.parts.push(part); else out.push({ name: (one || s) + '.shp', one, parts: [part] });
    }
  }
  return out;
}
