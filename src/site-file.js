// ======================================================================
//  Two-way link between a layer of sites and the table file it came from: CSV, TSV and Excel (src/site-file.js)
//    Only the cells that changed are written. Everything else in the file stays as it was: other sheets, colours, widths,
//    formulas, macros, the way a CSV is quoted. Plain data in and out, no page and no map in here.
// ======================================================================
import { readWorkbook, bestSheet } from './table.js?v=2';
import { readText, readDelimited } from './read-text.js?v=3';

const text = v => String(v ?? '').trim();
const isNum = t => /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(t) && t.replace(/\D/g, '').length <= 15;
const DATE = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?$/;

// ---- the file ----
// Reads the rows. rows[i].n is the number of the row in the file.
export async function openTable(file, JSZip, every = false) {
  if (/\.xls[xm]$/i.test(file.name)) {
    const bytes = await file.arrayBuffer(), book = await readWorkbook(bytes, JSZip), { sheet, others } = bestSheet(book);
    return { kind: 'xlsx', bytes, rows: sheet?.rows || [], sheet, ...(every && { sheets: [...book] }), others, dates: book.dates, d1904: book.d1904 };
  }
  const raw = await readText(file), rows = readDelimited(raw);
  return { kind: 'csv', raw, rows, others: [], delim: rows.delim, head: new Uint8Array(await file.slice(0, 3).arrayBuffer()), utf8: await whole(file) };
}
const whole = async f => { try { new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer()); return true; } catch (e) { return false; } };

// edits: { cells: Map(row → Map(column → text)), add: [Map(column → text)], del: Set(rows), heads: Map(column → text), headRow }
// Returns { blob, rows: the row numbers of the added rows, kept: cells that hold a formula and were left alone, [[row, column]] }
export const writeTable = (doc, edits, JSZip) => doc.kind === 'xlsx' ? writeXlsx(doc, edits, JSZip) : writeCsv(doc, edits);

// ---- CSV: the same text, with new words in the cells that changed ----
function spans(t, delim) {
  const rows = []; let cells = [], from = t[0] === '\ufeff' ? 1 : 0, start = from, q = false, blank = true;
  const cell = i => { cells.push([from, i]); from = i + 1; blank = true; };
  for (let i = from; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') i++; else q = false; } }
    else if (c === '"' && blank) { q = true; blank = false; }
    else if (c === delim) cell(i);
    else if (c === '\r' || c === '\n') { cell(i); const end = i; if (c === '\r' && t[i + 1] === '\n') i++; from = i + 1; rows.push({ start, end, next: from, cells }); cells = []; start = from; }
    else if (c.trim()) blank = false;
  }
  if (from < t.length || cells.length) { cells.push([from, t.length]); rows.push({ start, end: t.length, next: t.length, cells }); }
  return rows;
}
function writeCsv(doc, { cells, add = [], del = new Set(), heads = new Map(), headRow }) {
  const t = doc.raw, D = doc.delim, R = spans(t, D), nl = /\r\n|\n|\r/.exec(t)?.[0] || '\r\n', comma = D === ';' && /(^|;)\s*"?[+-]?\d+,\d+"?\s*(;|\r|\n|$)/.test(t);
  const word = v => { v = text(v); if (comma && isNum(v)) v = v.replace('.', ','); return v.includes(D) || /["\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const all = new Map([...cells].map(([n, m]) => [n, new Map(m)])); if (heads.size) all.set(headRow, new Map([...(all.get(headRow) || []), ...heads]));
  const out = []; let at = 0;
  for (const [n, m] of [...all].sort((a, b) => a[0] - b[0])) {
    const r = R[n - 1]; if (!r || del.has(n)) continue;
    for (const [c, v] of [...m].sort((a, b) => a[0] - b[0])) if (r.cells[c]) { out.push(t.slice(at, r.cells[c][0]), word(v)); at = r.cells[c][1]; }
    const more = [...m.keys()].filter(c => c >= r.cells.length), last = Math.max(...more);
    if (more.length) { let s = ''; for (let c = r.cells.length; c <= last; c++) s += D + (m.has(c) ? word(m.get(c)) : ''); out.push(t.slice(at, r.end), s); at = r.end; }
  }
  out.push(t.slice(at)); let s = out.join('');
  if (del.size) { const now = spans(s, D); s = s.slice(0, now[0]?.start || 0) + now.filter((_, i) => !del.has(i + 1)).map(r => s.slice(r.start, r.next)).join(''); }
  const width = Math.max(R[headRow - 1]?.cells.length || 0, ...[...heads.keys()].map(c => c + 1)), rows = []; let n = spans(s, D).length;
  if (add.length && s && !/[\r\n]$/.test(s)) s += nl;
  for (const m of add) { s += Array.from({ length: Math.max(width, ...[...m.keys()].map(c => c + 1)) }, (_, c) => m.has(c) ? word(m.get(c)) : '').join(D) + nl; rows.push(++n); }
  return { blob: new Blob([encode(s, doc)], { type: 'text/csv' }), rows, kept: [] };
}
function encode(s, { head, utf8 }) {
  const wide = head[0] === 0xff && head[1] === 0xfe ? 1 : head[0] === 0xfe && head[1] === 0xff ? 2 : 0;
  if (wide) { const b = new Uint8Array(2 + s.length * 2), v = new DataView(b.buffer); v.setUint16(0, 0xfeff, wide === 1); for (let i = 0; i < s.length; i++) v.setUint16(2 + i * 2, s.charCodeAt(i), wide === 1); return b; }
  if (!utf8) {                                                  // the Windows character set, as long as every character has a place in it
    const map = new Map([...new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 256 }, (_, i) => i))].map((c, i) => [c, i])), b = Uint8Array.from(s, c => map.get(c) ?? 0);
    if ([...s].every(c => map.has(c))) return b;
  }
  const b = new TextEncoder().encode(s); return (head[0] === 0xef || !utf8) && s[0] !== '\ufeff' ? new Uint8Array([0xef, 0xbb, 0xbf, ...b]) : b;
}

// ---- Excel: the cells are changed inside the sheet's own XML ----
const NAME = i => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
const INDEX = s => [...s].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
const xml = t => String(t ?? '').slice(0, 32767).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const attr = (a, k) => new RegExp(`\\s${k}="([^"]*)"`).exec(a || '')?.[1];
async function writeXlsx(doc, { cells, add = [], del = new Set(), heads = new Map(), headRow }, JSZip) {
  const zip = await JSZip.loadAsync(doc.bytes), path = doc.sheet.path, kept = [], rowsAt = [];
  let s = await zip.file(path).async('string');
  const make = (p, n, c, v, old = '') => {                      // one cell. It keeps its look, and stays a number, a date or text as it was
    const st = attr(old, 's'), t = attr(old, 't'), a = `<${p}c r="${NAME(c)}${n}"${st ? ` s="${st}"` : ''}`; v = String(v ?? '').trim(); if (v === '') return st ? a + '/>' : '';
    const day = DATE.exec(v); if (day && doc.dates[+st || 0]) return `${a}><${p}v>${Date.UTC(+day[1], day[2] - 1, +day[3], +(day[4] || 0), +(day[5] || 0)) / 864e5 + 25569 - (doc.d1904 ? 1462 : 0)}</${p}v></${p}c>`;
    if (t === 'b' && /^(true|false)$/i.test(v)) return `${a} t="b"><${p}v>${/^t/i.test(v) ? 1 : 0}</${p}v></${p}c>`;
    if (isNum(v) && !doc.dates[+st || 0] && !(old.words && isNum(old.was))) return `${a}><${p}v>${v}</${p}v></${p}c>`;
    return `${a} t="inlineStr"><${p}is><${p}t xml:space="preserve">${xml(v)}</${p}t></${p}is></${p}c>`;
  };
  const all = new Map([...cells].map(([n, m]) => [n, new Map(m)])); if (heads.size) all.set(headRow, new Map([...(all.get(headRow) || []), ...heads]));
  // Inside merged cells only the first one shows, so the others are left alone
  const joined = [...s.matchAll(/<(?:\w+:)?mergeCell\s[^>]*?ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)].map(m => [INDEX(m[1]), +m[2], INDEX(m[3]), +m[4]]), covered = (n, c) => joined.some(([a, b, x, y]) => n >= b && n <= y && c >= a && c <= x && (n !== b || c !== a));
  if (joined.length) for (const [n, m] of all) for (const c of [...m.keys()]) if (covered(n, c)) { kept.push([n, c]); m.delete(c); }
  const known = doc.known || new Map(doc.rows.map(r => [r.n, r])), lastN = doc.lastN ?? doc.rows.at(-1)?.n; let n = 0, prefix = '', style = new Map(), lastRow = '';
  s = s.replace(/<((?:\w+:)?)row(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g, (src, p, a = '', body = '') => {
    n = +attr(a, 'r') || n + 1; prefix = p; const m = all.get(n), gone = del.has(n);
    if (lastN === n) lastRow = [a, body];
    if (!m && !gone) return src;
    all.delete(n); const list = []; let i = -1;
    for (const [one, ca = '', inner = ''] of body.matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const ref = attr(ca, 'r'); i = ref ? INDEX(/^[A-Z]+/.exec(ref)[0]) : i + 1; const f = /<(?:\w+:)?f[\s>/]/.test(inner), t = attr(ca, 't'), old = Object.assign(new String(ca), { words: t === 's' || t === 'inlineStr' || t === 'str', was: known.get(n)?.[i] ?? '' });
      if (gone) list.push([i, f ? one : make(p, n, i, '', old)]);
      else if (!m.has(i)) list.push([i, ref ? one : one.replace(/^<((?:\w+:)?)c/, `<$1c r="${NAME(i)}${n}"`)]);
      else { if (f) kept.push([n, i]); list.push([i, f ? one : make(p, n, i, m.get(i), old)]); m.delete(i); }
    }
    if (m && !gone) for (const [c, v] of m) list.push([c, make(p, n, c, v, n === headRow ? headLook(body) : '')]);
    return `<${p}row${a.replace(/\sspans="[^"]*"/, '')}>${list.sort((x, y) => x[0] - y[0]).map(x => x[1]).join('')}</${p}row>`;
  });
  if (add.length) {
    if (lastRow) { let i = -1; for (const [, ca = ''] of lastRow[1].matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>)/g)) { const ref = attr(ca, 'r'); i = ref ? INDEX(/^[A-Z]+/.exec(ref)[0]) : i + 1; if (attr(ca, 's')) style.set(i, ` s="${attr(ca, 's')}"`); } }
    let x = ''; const from = n; for (const m of add) { n++; rowsAt.push(n); x += `<${prefix}row r="${n}">${[...new Set([...m.keys(), ...style.keys()])].sort((a, b) => a - b).map(c => make(prefix, n, c, m.get(c), style.get(c))).join('')}</${prefix}row>`; }
    s = s.replace(/<\/((?:\w+:)?)sheetData>/, end => x + end); await tables(zip, path, headRow, new Map(), lastN === from ? [from, n] : null);
  }
  if (heads.size) await tables(zip, path, headRow, heads, null);
  zip.file(path, s.replace(/<(?:\w+:)?dimension\s[^>]*?(?:\/>|><\/(?:\w+:)?dimension>)/, ''));
  // Formulas that use the changed cells are worked out again when Excel opens the file
  const bp = 'xl/workbook.xml', b = await zip.file(bp).async('string'); if (zip.file('xl/calcChain.xml') || /<(?:\w+:)?f[\s>]/.test(s)) zip.file(bp, /<(?:\w+:)?calcPr\b/.test(b) ? b.replace(/<((?:\w+:)?)calcPr\b([^>]*?)(\/?)>/, (_, p, a, e) => `<${p}calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${e}>`) : b.replace(/<\/((?:\w+:)?)definedNames>|<\/((?:\w+:)?)sheets>(?![\s\S]*<\/(?:\w+:)?definedNames>)/, (e, p, q) => `${e}<${p || q || ''}calcPr fullCalcOnLoad="1"/>`));
  return { blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: doc.bytes.byteLength > 3e6 ? 2 : 6 }, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), rows: rowsAt, kept };
}
const headLook = body => { const s = [...body.matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>)/g)].map(m => attr(m[1], 's')).filter(Boolean).at(-1); return s ? ` s="${s}"` : ''; };
// A range made with "Format as Table" keeps a list of its column names, and its size. Excel calls the file damaged when they differ from the cells.
async function tables(zip, path, headRow, heads, grow) {
  const rel = zip.file(path.replace(/([^/]+)$/, '_rels/$1.rels')); if (!rel) return;
  for (const [tag] of (await rel.async('string')).matchAll(/<Relationship\s[^>]*>/g)) {
    if (!/\/table"/.test(attr(tag, 'Type') + '"')) continue; const to = attr(tag, 'Target'), at = to.startsWith('/') ? to.slice(1) : new URL(to, 'x:/' + path).pathname.replace(/^\//, ''), f = zip.file(at); if (!f) continue;
    let t = await f.async('string'); const m = /<(?:\w+:)?table\s[^>]*?\sref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/.exec(t); if (!m) continue; const [, a, top, b, end] = m;
    if (+top === headRow && heads.size) { let c = INDEX(a) - 1; t = t.replace(/<((?:\w+:)?tableColumn)\s([^>]*?)(\/?)>/g, (one, el, at, e) => { c++; return heads.has(c) ? `<${el} ${at.replace(/(^|\s)name="[^"]*"/, `$1name="${xml(text(heads.get(c))).replace(/\r?\n/g, '_x000a_')}"`)}${e}>` : one; }); }
    if (grow && +end === grow[0] && !/totalsRowCount="[1-9]/.test(t)) t = t.replaceAll(`ref="${a}${top}:${b}${end}"`, `ref="${a}${top}:${b}${grow[1]}"`);
    zip.file(at, t);
  }
}

// ---- what differs between the sites here and the sites in the file ----
// parsed: from detectColumns. base: Map(row → site as it was read). A site that came from the file has s.row, the number of its row.
export const CORE = [['name', 'nameCol', 'Name'], ['folder', 'folderCol', 'Folder'], ['desc', 'descCol', 'Notes'], ['color', 'colorCol', 'Color']];
const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9, spot = s => s.geoms[0]?.lonlat?.[0], point = s => s.kind === 'point' && s.geoms.length === 1 && !!spot(s);
const get = (s, f) => text(f.startsWith('d:') ? s.data?.[f.slice(2)] : s[f]);
const put = (s, f, v) => { if (!f.startsWith('d:')) { s[f] = v; return; } const k = f.slice(2); if (v !== '' || s.data && k in s.data) (s.data ||= {})[k] = v; if (/^site.?id$|^id$/i.test(k)) s.id = v; };
const ownCols = (parsed, cfg) => { const used = new Set([cfg.xCol, cfg.yCol, ...CORE.map(c => cfg[c[1]])]), out = new Map(); parsed.headers.forEach((h, i) => { if (!used.has(i) && i < parsed.width) out.set(h, i); }); return out; };

// Changes here that the file does not have yet, or null. place(site, raw row or null) gives the cells of a position: [[column, text]].
export function changesFor(sites, base, parsed, cfg, place, skip = new Set()) {
  const cols = ownCols(parsed, cfg), cells = new Map(), heads = new Map(), add = [], fresh = [], sent = []; let next = parsed.width, lost = 0;
  const set = (n, c, v) => { let m = cells.get(n); if (!m) cells.set(n, m = new Map()); m.set(c, v); };
  const here = new Map(), extra = []; for (const s of sites) { if (!point(s)) { lost++; continue; } if (s.row && base.has(s.row) && !here.has(s.row)) here.set(s.row, s); else extra.push(s); }
  // Columns with another name, and columns that are new
  const keys = new Set(); for (const s of sites) for (const k in s.data) keys.add(k);
  const gone = [...cols.keys()].filter(h => !keys.has(h) && [...base.values()].some(b => h in (b.data || {}))), names = new Map([...cols].map(([h, i]) => [h, i])), renamed = new Map();
  for (const k of keys) if (!cols.has(k) && parsed.hasHeader) {
    const was = gone.find(h => !renamed.has(h) && [...here].every(([n, s]) => get(base.get(n), 'd:' + h) === get(s, 'd:' + k)) && here.size);
    if (was !== undefined) { renamed.set(was, k); heads.set(cols.get(was), k); names.delete(was); names.set(k, cols.get(was)); } else { names.set(k, next); heads.set(next++, k); }
  }
  for (const h of gone) if (!renamed.has(h)) names.delete(h);     // deleted here: the file keeps the column
  const old = new Map([...renamed].map(([a, b]) => [b, a])), core = {};
  for (const [f, k, title] of CORE) { core[f] = cfg[k]; if (!(cfg[k] >= 0) && f !== 'color' && f !== 'name' && parsed.hasHeader && sites.some(s => text(s[f]))) { core[f] = next; heads.set(next++, title); } }
  for (const [n, s] of here) {
    const b = base.get(n);
    for (const [f, c] of Object.entries(core)) if (c >= 0 && get(s, f) !== get(b, f)) { set(n, c, get(s, f)); sent.push([s, f, get(s, f)]); }
    for (const [k, c] of names) { if (s.data?.[k] === b.data?.[old.get(k) ?? k]) continue; const v = get(s, 'd:' + k); if (v !== get(b, 'd:' + (old.get(k) ?? k))) { set(n, c, v); sent.push([s, 'd:' + k, v]); } }
    if (!same(spot(s), spot(b))) for (const [c, v] of place(s, b.raw)) set(n, c, v);
  }
  for (const s of extra) { const m = new Map(place(s, null)); for (const [f, c] of Object.entries(core)) if (c >= 0 && get(s, f)) m.set(c, get(s, f)); for (const [k, c] of names) { const v = get(s, 'd:' + k); if (v) m.set(c, v); } add.push(m); fresh.push(s); }
  const del = new Set([...base.keys()].filter(n => !here.has(n) && !skip.has(n)));
  if (!cells.size && !heads.size && !add.length && !del.size) return null;
  return { edits: { cells, heads, add, del, headRow: parsed.headRow }, fresh, sent, lost, columnsKept: gone.filter(h => !renamed.has(h)) };
}

// The file was changed by someone else. Brings the news into the sites. A cell changed on both sides keeps the value from here.
// Returns { added: sites, removed: sites, changed, moved, both } and gives every site its new row number.
export function takeNews(sites, base, now, fields) {
  const id = b => (text(b.id) || text(b.name)).toLowerCase(), key = b => id(b) + '|' + spot(b).map(v => v.toFixed(6)), left = new Map(now), to = new Map(), pair = (n, m) => { to.set(n, m); left.delete(m); };
  const once = (list, f) => { const m = new Map(); for (const [n, b] of list) { const k = f(b); m.set(k, m.has(k) ? null : n); } return m; };
  if (![...base].every(([n, b]) => now.has(n) && key(b) === key(now.get(n)))) {
    for (const f of [key, id]) { const A = once([...base].filter(([n]) => !to.has(n)), f), B = once(left, f); for (const [k, n] of A) { const m = B.get(k); if (n != null && m != null) pair(n, m); } }
    const still = base.size === now.size && [...to].every(([n, m]) => n === m);      // no row came or went, so a row with another name and place is the same one
    for (const [n, b] of base) if (!to.has(n) && left.has(n) && (still || id(b) === id(left.get(n)) || same(spot(b), spot(left.get(n))))) pair(n, n);
  } else for (const n of base.keys()) pair(n, n);
  const out = { added: [], removed: [], changed: 0, moved: 0, both: 0 };
  for (const s of sites) {
    if (!s.row || !base.has(s.row)) { delete s.row; continue; }
    const b = base.get(s.row), m = to.get(s.row), mine = !same(spot(s), spot(b)) || fields.some(f => get(s, f) !== get(b, f));
    if (m === undefined) { delete s.row; if (!mine) out.removed.push(s); continue; }
    const w = now.get(m); s.row = m;
    for (const f of fields) { const a = get(b, f), v = get(w, f), h = get(s, f); if (v === a || v === h) continue; if (h === a) { put(s, f, v); out.changed++; } else out.both++; }
    if (!same(spot(w), spot(b)) && !same(spot(w), spot(s))) { if (same(spot(s), spot(b))) { s.geoms[0].lonlat[0] = [...spot(w)]; out.moved++; } else out.both++; }
  }
  for (const [n, w] of left) out.added.push(w); return out;
}
export const fieldsOf = (...tables) => [...new Set([...CORE.map(c => c[0]), ...tables.flatMap(t => t ? [...ownCols(t.parsed, t.cfg).keys()].map(h => 'd:' + h) : [])])];
export const setField = put, field = get;
