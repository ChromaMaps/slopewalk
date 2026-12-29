// ======================================================================
//  Tables of sites: reads Excel workbooks and finds the coordinate columns wherever they are (src/table.js)
// ======================================================================
const norm = h => String(h ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Plain numbers, including correctly grouped thousands.
const NUM_RE = /^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
export function numOf(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (v == null || v === '') return NaN;
  let s = typeof v === 'string' ? v.trim() : String(v).trim();
  if (!s) return NaN;
  if (s.charCodeAt(s.length - 1) === 176) s = s.slice(0, -1).trim();
  if (!NUM_RE.test(s)) return NaN;
  const value = Number(s.includes(',') ? s.replace(/,/g, '') : s);
  return Number.isFinite(value) ? value : NaN;
}

// Decimal degrees, or degrees-minutes(-seconds), with an optional N, S, E or W: 56°30'12.5"N, W110 15.5, 56 30 12
export function angleOf(v) {
  const plain = numOf(v);
  if (Number.isFinite(plain)) return plain;
  const m = String(v ?? '').trim().toUpperCase()
    .match(/^([NSEW])?\s*([+-])?\s*(\d{1,3}(?:\.\d+)?)\s*(?:°|º|D|DEG)?\s*(?:(\d{1,2}(?:\.\d+)?)\s*(?:'|′|’|M|MIN)?\s*)?(?:(\d{1,2}(?:\.\d+)?)\s*(?:"|″|”|''|S(?=\s*[NSEW]|$)|SEC)?\s*)?([NSEW])?$/);
  if (!m) return NaN;
  const [, pre, sign, d, min, sec, post] = m, hemi = pre || post;
  if (pre && post) return NaN;
  if (+(min || 0) >= 60 || +(sec || 0) >= 60 || (min && d.includes('.')) || (sec && min.includes('.'))) return NaN;
  const a = +d + (min || 0) / 60 + (sec || 0) / 3600;
  return (sign === '-' || hemi === 'S' || hemi === 'W') ? -a : a;
}

const PAIR = /^\s*[([]?\s*([^,;]+?)\s*[,;]\s*([^,;]+?)\s*[)\]]?\s*$/;
const LAT = [/^(lat|latitude|lat\s*dd|wgs84\s*lat|y\s*wgs84)$/, /(^|\s)lat(itude)?(\s|$)/];
const LON = [/^(lon|lng|long|longitude|lon\s*dd|wgs84\s*lon|x\s*wgs84)$/, /(^|\s)(lon|lng|long|longitude)(\s|$)/];
const EAST = [/^(easting|east|utm\s*e|e|x|x\s*utm|x\s*coord)$/, /(^|\s)(easting|utm\s*e|point\s*x|x\s*coord(inate)?s?|coord\s*x)(\s|$)/];
const NORTH = [/^(northing|north|utm\s*n|n|y|y\s*utm|y\s*coord)$/, /(^|\s)(northing|utm\s*n|point\s*y|y\s*coord(inate)?s?|coord\s*y)(\s|$)/];

// Work out headers, coordinates and names. Columns may be in any order, and titles may sit above the header row.
export function detectColumns(input) {
  let rows = input.filter(r => r.some(v => String(v ?? '').trim() !== ''));
  if (rows.length < 2) return null;
  const any = (row, res) => row.some(h => res.some(re => re.test(norm(h))));
  let at = rows.slice(0, 20).findIndex(r => (any(r, LAT) && any(r, LON)) || (any(r, EAST) && any(r, NORTH)));
  if (at === rows.length - 1) return null;
  if (at > 0) rows = rows.slice(at);
  const width = Math.max(...rows.slice(0, 200).map(r => r.length));
  const r0 = Array.from({ length: width }, (_, i) => rows[0][i] ?? '');
  const hasHeader = at >= 0 || r0.filter(v => Number.isFinite(numOf(v))).length < Math.ceil(r0.filter(v => String(v).trim() !== '').length * 0.65);
  const headers = r0.map((h, i) => (hasHeader && String(h).trim()) || `Column ${i + 1}`);
  let dataRows = hasHeader ? rows.slice(1) : rows, pairCol = -1, pairLonFirst = false;
  const sampleOf = () => dataRows.slice(0, 60);
  const values = (i, f) => i < 0 ? [] : sampleOf().map(r => f(r[i])).filter(Number.isFinite);
  const range = (i, f = numOf) => { const v = values(i, f); return v.length ? { n: v.length, min: Math.min(...v), max: Math.max(...v) } : null; };
  const find = (res, ok = () => true) => {
    for (const re of res) { const i = headers.findIndex((h, k) => re.test(norm(h)) && ok(k)); if (i >= 0) return i; }
    return -1;
  };
  const filled = i => sampleOf().filter(r => String(r[i] ?? '').trim() !== '').length;
  const mostly = f => i => { const n = filled(i); return n > 0 && values(i, f).length >= n * 0.6; };

  let latIdx = find(LAT, mostly(angleOf)), lonIdx = find(LON, mostly(angleOf));
  let eIdx = find(EAST, mostly(numOf)), nIdx = find(NORTH, mostly(numOf));
  let byHeader = true, note = '';

  // One cell holding both: "56.5123, -112.4567"
  if (!(latIdx >= 0 && lonIdx >= 0) && !(eIdx >= 0 && nIdx >= 0)) {
    for (let i = 0; i < width; i++) {
      const both = sampleOf().map(r => PAIR.exec(String(r[i] ?? ''))).filter(Boolean).map(m => [angleOf(m[1]), angleOf(m[2])]).filter(p => p.every(Number.isFinite));
      if (!both.length || both.length < filled(i) * 0.8 || !both.every(([a, b]) => Math.abs(a) <= 180 && Math.abs(b) <= 180)) continue;
      const lonFirst = both.some(([a]) => Math.abs(a) > 90);
      dataRows = dataRows.map(r => {
        const m = PAIR.exec(String(r[i] ?? '')), out = Array.from({ length: width }, (_, k) => r[k] ?? '');
        return Object.assign([...out, m ? m[lonFirst ? 2 : 1] : '', m ? m[lonFirst ? 1 : 2] : ''], { n: r.n });
      });
      pairCol = i; pairLonFirst = lonFirst; latIdx = headers.push('Latitude') - 1; lonIdx = headers.push('Longitude') - 1;
      break;
    }
  }
  // No usable headers: look at the numbers. These ranges are Canada and the northern US.
  if (!(latIdx >= 0 && lonIdx >= 0) && !(eIdx >= 0 && nIdx >= 0)) {
    byHeader = false;
    const inside = (i, f, lo, hi) => { const r = range(i, f); return r && r.n >= filled(i) * 0.8 && r.min >= lo && r.max <= hi; };
    const cols = [...headers.keys()], pick = (f, lo, hi) => cols.find(i => inside(i, f, lo, hi)) ?? -1;
    const la = pick(angleOf, 40, 84), lo = pick(angleOf, -142, -50), e = pick(numOf, 100000, 900000), n = pick(numOf, 4400000, 9400000);
    if (la >= 0 && lo >= 0) { latIdx = la; lonIdx = lo; }
    else if (e >= 0 && n >= 0) { eIdx = e; nIdx = n; }
  }

  let latR = range(latIdx, angleOf), lonR = range(lonIdx, angleOf);
  if (latR && lonR && Math.max(Math.abs(latR.min), Math.abs(latR.max)) > 90 && lonR.min >= -90 && lonR.max <= 90) {
    [latIdx, lonIdx] = [lonIdx, latIdx]; [latR, lonR] = [lonR, latR];
    note = 'The latitude and longitude columns were swapped, so they were switched back.';
  }
  const eR = range(eIdx), nR = range(nIdx);
  let crsMode = 'll', xCol = lonIdx, yCol = latIdx, located = false, west = false;
  if (latR && lonR && latR.min >= -90 && latR.max <= 90 && lonR.min >= -180 && lonR.max <= 180) {
    located = true;
    west = lonR.min >= 50 && lonR.max <= 142 && latR.min >= 40 && latR.max <= 84;        // 112.5 for 112.5° W
  } else if (eR && nR && Math.abs(eR.max) > 180 && Math.abs(nR.max) > 90) {
    crsMode = 'utm'; xCol = eIdx; yCol = nIdx; located = true;
  } else if (eR && nR) {
    crsMode = nR.min >= -90 && nR.max <= 90 && eR.min >= -180 && eR.max <= 180 ? 'll' : 'utm';
    xCol = eIdx; yCol = nIdx;
  }

  // A name: a column called one, else the first text column whose values mostly differ
  let nameCol = find([
    /^(site\s*name|name|site|label|title)$/,
    /^(site\s*id|id|point\s*id|station|hole|bh|borehole|instrument|well|code)$/,
    /(name|site|label|title|station|(^|\s)id(\s|$))/,
  ], i => i !== xCol && i !== yCol);
  if (nameCol < 0) nameCol = [...headers.keys()].find(i => {
    if (i === xCol || i === yCol || PAIR.test(String(dataRows[0]?.[i] ?? ''))) return false;
    const v = sampleOf().map(r => String(r[i] ?? '').trim()).filter(Boolean);
    return v.length && v.filter(s => !Number.isFinite(angleOf(s))).length > v.length * 0.6 && new Set(v).size > v.length * 0.7;
  }) ?? -1;
  return {
    headers, dataRows, hasHeader, crsMode, xCol, yCol, nameCol, west, note, located,
    confident: hasHeader && byHeader && located && !west,
    epsgCol: find([/^(epsg|crs|srid|utm\s*zone|zone)$/]),
    folderCol: find([/^folder$/]),
    // For writing back (src/site-file.js): the real columns of the file, its header row, and a second pair of coordinates beside the one used
    width, headRow: hasHeader ? rows[0].n : 0, pairCol, pairLonFirst, eastCol: eR && nR ? eIdx : -1, northCol: eR && nR ? nIdx : -1,
    descCol: find([/^(description|desc|notes|note|comment|comments|remarks)$/]),
    colorCol: find([/^(color|colour)$/], i => sampleOf().every(r => /^(#[0-9a-f]{6})?$/i.test(String(r[i] ?? '').trim()))),      // “Red” is an attribute, not a colour for the map
  };
}

// ---- Excel (.xlsx, .xlsm): a zip of XML files ----
const AT = { r: /\sr="([^"]*)"/, t: /\st="([^"]*)"/, s: /\ss="([^"]*)"/ };
const isDateFormat = code => /[dmyhs]/i.test(String(code).replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ''));
function serialDate(v, d1904) {
  const ms = Math.round((v + (d1904 ? 1462 : 0) - 25569) * 864e5), d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return String(v);
  const iso = d.toISOString();
  return v < 1 ? iso.slice(11, 19) : ms % 864e5 ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10);
}
export async function readWorkbook(data, JSZip) {
  let zip;
  try { zip = await JSZip.loadAsync(data); } catch (e) { throw new Error('this is not an .xlsx workbook. In Excel, use Save As and pick .xlsx.'); }
  const xml = async p => { const f = zip.file(p); return f ? new DOMParser().parseFromString(await f.async('string'), 'text/xml') : null; };
  const all = (n, t) => [...(n?.getElementsByTagNameNS('*', t) || [])];
  const book = await xml('xl/workbook.xml');
  if (!book) throw new Error('no worksheets found in the workbook.');
  const rels = new Map(all(await xml('xl/_rels/workbook.xml.rels'), 'Relationship').map(r => [r.getAttribute('Id'), r.getAttribute('Target')]));
  // The big parts are read as text: a page full of XML nodes takes many times longer. Long sheets let the page breathe.
  const raw = async p => { const f = zip.file(p); return f ? (await f.async('string')).replace(/\r\n?/g, '\n') : ''; };
  const plain = t => t.includes('&') ? t.replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos));/gi, (_, d, x, n) => n ? { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[n.toLowerCase()] : String.fromCodePoint(d ? +d : parseInt(x, 16))) : t;
  const words = t => { let out = ''; for (const m of t.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?t>/g)) out += plain(m[1]); return out; };
  const breathe = () => new Promise(r => setTimeout(r, 0));
  const shared = [];
  for (const m of (await raw('xl/sharedStrings.xml')).matchAll(/<(?:\w+:)?si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)) { shared.push(words(m[1] || '')); if (shared.length % 20000 === 0) await breathe(); }
  const styles = await xml('xl/styles.xml'), custom = new Map(all(styles, 'numFmt').map(f => [+f.getAttribute('numFmtId'), f.getAttribute('formatCode')]));
  const dates = all(all(styles, 'cellXfs')[0], 'xf').map(x => { const id = +x.getAttribute('numFmtId'); return (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (custom.has(id) && isDateFormat(custom.get(id))); });
  const d1904 = /^(1|true)$/.test(all(book, 'workbookPr')[0]?.getAttribute('date1904') || '');
  const sheets = [];
  for (const s of all(book, 'sheet')) {
    const target = rels.get(s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
    if (!target) continue;
    const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, ''), sheet = await raw(path);
    const rows = []; let n = 0;
    for (const r of sheet.matchAll(/<(?:\w+:)?row(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
      const row = [];
      for (const [, attrs, body = ''] of (r[1] || '').matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const at = k => AT[k].exec(attrs || '')?.[1], ref = /^([A-Z]+)/.exec(at('r') || '');
        const i = ref ? [...ref[1]].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
        const type = at('t'), v = plain(/<(?:\w+:)?v(?:\s[^>]*)?>([^<]*)</.exec(body)?.[1] ?? '');
        while (row.length < i) row.push('');
        row[i] = type === 's' ? shared[+v] ?? '' : type === 'inlineStr' ? words(body) : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : type === 'e' ? ''
          : type === 'str' || v === '' ? v : dates[+at('s') || 0] ? serialDate(+v, d1904) : String(Number(v));
      }
      n = +/\sr="(\d+)"/.exec(r[0].slice(0, r[0].indexOf('>') + 1))?.[1] || n + 1;      // rows[i].n: the number of the row in the sheet
      rows.push(Object.assign(row.map(v => String(v).trim()), { n }));
      if (rows.length % 2000 === 0) await breathe();
    }
    if (rows.length) sheets.push({ name: s.getAttribute('name') || `Sheet ${sheets.length + 1}`, rows, path });
  }
  return Object.assign(sheets, { dates, d1904 });
}
// The sheet to import: the one with coordinates and the most rows
export function bestSheet(sheets) {
  const scored = sheets.map(s => { const d = detectColumns(s.rows); return { ...s, score: d ? (d.confident ? 2e6 : d.located ? 1e6 : 0) + d.dataRows.length : -1, located: !!d?.located }; }).sort((a, b) => b.score - a.score);
  return { sheet: scored[0]?.score >= 0 ? scored[0] : null, others: scored.slice(1).filter(s => s.located).map(s => s.name) };
}
export const toCsv = rows => rows.map(r => r.map(v => { const t = String(v ?? ''); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join(',')).join('\r\n');
