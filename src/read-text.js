// ======================================================================
//  Text files as people really have them (src/read-text.js)
//    Excel on Windows saves "CSV" in the Windows character set, and "Unicode text" as UTF-16.
//    Pipe sizes such as 12" hold a quote that is not a quote.
// ======================================================================
const decode = (bytes, as) => new TextDecoder(as).decode(bytes);
export async function readText(file) {
  const b = new Uint8Array(await file.arrayBuffer());
  if (b[0] === 0xff && b[1] === 0xfe) return decode(b, 'utf-16le');
  if (b[0] === 0xfe && b[1] === 0xff) return decode(b, 'utf-16be');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (e) { return decode(b, 'windows-1252'); }
}

// A quote opens a quoted cell only at the start of the cell
function split(text, delim, most = Infinity) {
  const rows = [], len = text.length, dc = delim.charCodeAt(0);
  let row = [], cell = '', q = false, n = 0, start = 0, nonEmpty = false;      // rows[i].n: the number of the row in the file, blank ones counted
  const pushCell = endIdx => {
    const raw = cell ? cell + text.slice(start, endIdx) : text.slice(start, endIdx);
    const t = raw.trim();
    row.push(t);
    if (t) nonEmpty = true;
    cell = '';
  };
  const endRow = endIdx => {
    pushCell(endIdx); n++;
    if (nonEmpty) { row.n = n; rows.push(row); }
    row = []; nonEmpty = false;
  };
  for (let i = 0; i < len && rows.length < most; i++) {
    const c = text.charCodeAt(i);
    if (q) {
      if (c === 34) {
        if (i > start) cell += text.slice(start, i);
        if (text.charCodeAt(i + 1) === 34) { cell += '"'; i++; }
        else q = false;
        start = i + 1;
      }
    } else if (c === 34) {
      let blank = !cell.trim();
      if (blank) { for (let k = start; k < i; k++) if (text.charCodeAt(k) > 32) { blank = false; break; } }
      if (blank) { q = true; cell = ''; start = i + 1; }
    } else if (c === dc) {
      pushCell(i); start = i + 1;
    } else if (c === 13 || c === 10) {
      endRow(i);
      if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
      start = i + 1;
    }
  }
  if (rows.length < most && (start < len || cell || row.length)) endRow(len);
  return rows;
}
// Rows of cells from CSV, TSV or semicolon text
export function readDelimited(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, ''), head = text.slice(0, 200000);
  let delim = ',', best = 0;
  for (const d of [',', '\t', ';']) {                           // the one that cuts the first rows into the same number of cells
    const n = split(head, d, 6).map(r => r.length); if (!n.length || Math.max(...n) < 2) continue;
    const typical = n.filter(k => k > 1).length / n.length, even = n.every(k => k === n[0]) ? 1 : 0, score = typical * 2 + even * 2 + Math.min(n[0], 30) / 100;
    if (score > best + 1e-9) { best = score; delim = d; }
  }
  const rows = split(text, delim); rows.delim = delim;
  // Where semicolons part the cells, the comma is the decimal point: 53,5
  if (delim === ';') for (const r of rows) for (let i = 0; i < r.length; i++) if (/^[+-]?\d+,\d+$/.test(r[i])) r[i] = r[i].replace(',', '.');
  return rows;
}

// ---- KML ----
// The same file in UTF-8, if its first line names another character set
const turned = new WeakMap();
export async function utf8Kml(file) {
  if (!/\.kml$/i.test(file.name)) return file;
  if (turned.has(file)) return turned.get(file);
  const b = new Uint8Array(await file.slice(0, 200).arrayBuffer()), wide = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : '';
  const as = wide || /^[^>]*encoding\s*=\s*["']([\w-]+)["']/i.exec(decode(b, 'windows-1252'))?.[1] || 'utf-8'; let out = file;
  if (!/^utf-?8$/i.test(as)) try { out = new File([decode(new Uint8Array(await file.arrayBuffer()), as)], file.name); } catch (e) { console.warn('KML character set', as, e); }
  turned.set(file, out); return out;
}
// Some programs write KML that is not quite XML: a loose &, or a prefix such as gx: that is never declared. Mended only when needed.
export function mendKml(text) {
  let t = text.trim().replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>|&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/gi, m => m === '&' ? '&amp;' : m);
  const bare = t.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ''), used = new Set();
  for (const [tag, own] of bare.matchAll(/<\/?(?:([\w.-]+):)?[\w.-]+[^<>]*>/g)) { if (own) used.add(own); for (const [, p] of tag.replace(/"[^"]*"|'[^']*'/g, '""').matchAll(/\s([\w.-]+):[\w.-]+\s*=/g)) used.add(p); }
  const add = [...used].filter(p => p !== 'xmlns' && p !== 'xml' && !new RegExp(`xmlns:${p.replace(/\./g, '\\.')}\\s*=`).test(bare)).map(p => ` xmlns:${p}="urn:${p}"`).join('');
  return add ? t.replace(/<([A-Za-z_][\w.:-]*)/, m => m + add) : t;
}
export function kmlDoc(text) {
  const read = t => { const d = new DOMParser().parseFromString(t, 'text/xml'); return d.getElementsByTagName('parsererror').length ? null : d; };
  const doc = read(text) || read(mendKml(text)); if (!doc) throw new Error('this is not valid KML.');
  return doc;
}
