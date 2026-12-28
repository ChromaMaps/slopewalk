// ======================================================================
//  A georeferenced PDF page (src/geopdf.js): the PDF itself, and two pens with the same strokes, one for the PDF and one for
//  a canvas, so that a preview looks like the file. From the ChromaMaps app. No page, no map: tests/geopdf.test.mjs.
//  Positions are in points (1/72 inch) from the top left of the page.
// ======================================================================
// Helvetica and Helvetica-Bold widths for the characters 32 to 255
const WIDTH = [[278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,0,556,0,222,556,333,1000,556,556,333,1000,667,333,1000,0,611,0,0,222,222,333,333,350,556,1000,333,1000,500,333,944,0,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,552,400,549,333,333,333,576,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,549,611,556,556,556,556,500,556,500], [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,0,556,0,278,556,500,1000,556,556,333,1000,667,333,1000,0,611,0,0,278,278,500,500,350,556,1000,333,1000,556,333,944,0,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,552,400,549,333,333,333,576,556,278,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,549,611,611,611,611,611,556,611,556]];
// Signs the PDF font does not have, written out
const SPELL = { '≥': '>=', '≤': '<=', '−': '-', '≈': '~', '→': '->', '←': '<-', '′': "'", '″': '"', 'Ω': 'ohm', 'Δ': 'delta ', '∆': 'delta ', 'φ': 'phi', 'σ': 'sigma', 'γ': 'gamma', 'β': 'beta', 'α': 'alpha', 'θ': 'theta' };
const CP1252 = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f, };
const SWAP = { '→': '->', '−': '-', '′': "'", '″': '"', '≈': '~', '≥': '>=', '≤': '<=' };
function codes(text) {                                         // the letters a PDF knows without bringing a font along
  const out = [];
  for (const ch of String(text ?? '')) for (const x of SWAP[ch] || [ch]) {
    const c = x.codePointAt(0);
    if (c >= 32 && c < 127 || c >= 160 && c < 256) out.push(c); else if (CP1252[c]) out.push(CP1252[c]); else if (c < 32) out.push(32);
    else if (SPELL[x]) for (const y of SPELL[x]) out.push(y.charCodeAt(0));
    else if (/\p{Extended_Pictographic}|[\u200b-\u200f\ufe00-\ufe0f]/u.test(x)) continue;      // pictures have no letter
    else { const plain = x.normalize('NFKD').codePointAt(0); out.push(plain >= 32 && plain < 127 ? plain : 63); }
  }
  return out;
}
export const textW = (t, size, bold) => {
  const s = String(t ?? ''), w = WIDTH[bold ? 1 : 0];
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 32 && c < 127) n += w[c - 32] || 556;
    else {
      const rest = codes(s);
      let m = 0;
      for (let j = 0; j < rest.length; j++) m += w[rest[j] - 32] || 556;
      return m * size / 1000;
    }
  }
  return n * size / 1000;
};
const hex = t => codes(t).map(c => c.toString(16).padStart(2, '0')).join('');
const rgb = h => [1, 3, 5].map(i => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3)).join(' ');
export function fit(t, size, bold, w) { t = String(t || ''); if (textW(t, size, bold) <= w) return t; while (t.length > 1 && textW(t + '…', size, bold) > w) t = t.slice(0, -1); return t + '…'; }
export function wrap(t, size, bold, w, most) {
  const out = []; let line = '';
  for (const word of String(t || '').split(/\s+/).filter(Boolean)) { const next = line ? line + ' ' + word : word; if (textW(next, size, bold) <= w || !line) line = next; else { out.push(line); line = word; } }
  if (line) out.push(line); if (out.length > most) { out[most - 1] = out.slice(most - 1).join(' '); out.length = most; } return out.map(l => fit(l, size, bold, w));
}

export class Pdf {
  constructor(title) { this.title = title; this.objs = []; this.ops = []; this.images = []; this.done = []; }
  hold() { this.objs.push(null); return this.objs.length; }
  put(id, ...parts) { this.objs[id - 1] = parts; }
  // A JPEG at x, y with its size on the page
  image(jpeg, w, h, x, y, pw, ph, H) {
    const id = this.hold(); this.put(id, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream');
    this.images.push(id); this.ops.push(`q ${pw.toFixed(3)} 0 0 ${ph.toFixed(3)} ${x.toFixed(3)} ${(H - y - ph).toFixed(3)} cm /Im${id} Do Q`);
  }
  // Where the map is in the world: frame on the page, its corners as [lat, lon] (bottom left, top left, top right, bottom right), UTM zone
  // or another system: { epsg, wkt }
  place({ x, y, w, h }, H, corners, zone) {
    const other = typeof zone === 'object' && zone, code = other ? other.epsg : 26900 + zone, wkt = other ? other.wkt : `PROJCS["NAD83 / UTM zone ${zone}N",GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",${zone * 6 - 183}],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","${26900 + zone}"]]`;
    this.geo = `/VP [<< /Type /Viewport /BBox [${[x, H - y - h, x + w, H - y].map(v => v.toFixed(3)).join(' ')}] /Name (Map) /Measure << /Type /Measure /Subtype /GEO /Bounds [0 0 0 1 1 1 1 0] /GPTS [${corners.flat().map(v => v.toFixed(9)).join(' ')}] /LPTS [0 0 0 1 1 1 1 0] /GCS << /Type /PROJCS /EPSG ${code} /WKT (${wkt}) >> /PDU [/M /SQM /DEG] >> >>]`;
  }
  // Ends the page that was drawn, so that the next one can start with new ops
  next(W, H) { this.done.push({ W, H, ops: this.ops, images: this.images, geo: this.geo }); this.ops = []; this.images = []; this.geo = ''; }
  async build(W, H) {
    if (this.ops.length || !this.done.length) this.next(W, H);
    const enc = new TextEncoder(), [cat, pages, plain, bold, info] = Array.from({ length: 5 }, () => this.hold()), kids = [], z = n => String(n).padStart(2, '0'), d = new Date();
    this.put(plain, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); this.put(bold, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    for (const P of this.done) {
    const content = this.hold(), page = this.hold(); kids.push(`${page} 0 R`);
    const data = new Uint8Array(await new Response(new Blob([P.ops.join('\n')]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    this.put(content, `<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`, data, '\nendstream');
    this.put(page, `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${P.W} ${P.H}] /Contents ${content} 0 R ${P.geo || ''} /Resources << /Font << /F1 ${plain} 0 R /F2 ${bold} 0 R >> /XObject << ${P.images.map(i => `/Im${i} ${i} 0 R`).join(' ')} >> >> >>`);
    }
    this.put(pages, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`); this.put(cat, `<< /Type /Catalog /Pages ${pages} 0 R >>`);
    this.put(info, `<< /Title <${hex(this.title)}> /Producer (SlopeWalk) /Creator (SlopeWalk) /CreationDate (D:${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}) >>`);
    const parts = [new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10, 37, 226, 227, 207, 211, 10])], at = []; let off = parts[0].length;
    const push = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); off += b.length; };
    this.objs.forEach((o, i) => { at.push(off); push(`${i + 1} 0 obj\n`); o.forEach(push); push('\nendobj\n'); }); const xref = off;
    push(`xref\n0 ${at.length + 1}\n0000000000 65535 f \n${at.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${at.length + 1} /Root ${cat} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
  }
}

// ---- the pens: rect, poly (one or more paths), circle, text, clip. o: { fill, stroke, lw, close, size, bold, align, rot, halo, color } ----
export function pdfPen(ops, H) {
  const f = n => (+n).toFixed(2), Y = y => f(H - y), paint = o => `${o.fill ? rgb(o.fill) + ' rg ' : ''}${o.stroke ? rgb(o.stroke) + ' RG ' + f(o.lw || .6) + ' w ' : ''}`, op = o => o.fill && o.stroke ? 'B*' : o.fill ? 'f*' : 'S';
  return {
    rect(x, y, w, h, o) { ops.push(`q ${paint(o)}${f(x)} ${Y(y + h)} ${f(w)} ${f(h)} re ${op(o)} Q`); },
    poly(list, o) { list = list.filter(p => p.length > 1); if (list.length) ops.push(`q 1 J 1 j ${paint(o)}${list.map(p => p.map(([x, y], i) => `${f(x)} ${Y(y)} ${i ? 'l' : 'm'}`).join(' ') + (o.close ? ' h' : '')).join(' ')} ${op(o)} Q`); },
    circle(x, y, r, o) { const c = .5523 * r, v = H - y, g = (...a) => a.map(f).join(' '); ops.push(`q ${paint(o)}${g(x + r, v)} m ${g(x + r, v + c, x + c, v + r, x, v + r)} c ${g(x - c, v + r, x - r, v + c, x - r, v)} c ${g(x - r, v - c, x - c, v - r, x, v - r)} c ${g(x + c, v - r, x + r, v - c, x + r, v)} c h ${op(o)} Q`); },
    text(x, y, t, o = {}) {
      const size = o.size || 8, w = textW(t, size, o.bold), dx = o.align === 'center' ? -w / 2 : o.align === 'right' ? -w : 0, a = (o.rot || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      const show = `/${o.bold ? 'F2' : 'F1'} ${f(size)} Tf ${[c, s, -s, c].map(v => v.toFixed(4)).join(' ')} ${f(x + dx * c)} ${f(H - y + dx * s)} Tm <${hex(t)}> Tj`;
      if (o.halo) ops.push(`q BT 1 j ${rgb(o.halo)} RG ${f(size * .32)} w 2 Tr ${rgb(o.halo)} rg ${show} ET Q`);
      ops.push(`q BT ${rgb(o.color || '#111111')} rg ${show} ET Q`);
    },
    clip(x, y, w, h) { ops.push(`q ${f(x)} ${Y(y + h)} ${f(w)} ${f(h)} re W n`); }, unclip() { ops.push('Q'); },
  };
}
export function canvasPen(g, k) {
  const ink = o => { if (o.fill) { g.fillStyle = o.fill; g.fill('evenodd'); } if (o.stroke) { g.strokeStyle = o.stroke; g.lineWidth = (o.lw || .6) * k; g.lineJoin = g.lineCap = 'round'; g.stroke(); } };
  return {
    rect(x, y, w, h, o) { g.beginPath(); g.rect(x * k, y * k, w * k, h * k); ink(o); },
    poly(list, o) { g.beginPath(); for (const p of list) { p.forEach(([x, y], i) => i ? g.lineTo(x * k, y * k) : g.moveTo(x * k, y * k)); if (o.close) g.closePath(); } ink(o); },
    circle(x, y, r, o) { g.beginPath(); g.arc(x * k, y * k, r * k, 0, 7); ink(o); },
    text(x, y, t, o = {}) {
      const size = o.size || 8, w = textW(t, size, o.bold) * k, dx = o.align === 'center' ? -w / 2 : o.align === 'right' ? -w : 0;
      g.save(); g.translate(x * k, y * k); if (o.rot) g.rotate(-o.rot * Math.PI / 180); g.font = `${o.bold ? 'bold ' : ''}${size * k}px Helvetica, Arial, sans-serif`; g.textBaseline = 'alphabetic';
      if (o.halo) { g.lineWidth = size * .32 * k; g.lineJoin = 'round'; g.strokeStyle = o.halo; g.strokeText(t, dx, 0); } g.fillStyle = o.color || '#111111'; g.fillText(t, dx, 0); g.restore();
    },
    clip(x, y, w, h) { g.save(); g.beginPath(); g.rect(x * k, y * k, w * k, h * k); g.clip(); }, unclip() { g.restore(); },
  };
}

// ---- the page: sizes in points, and where things go ----
export const PAGES = { letter: ['Letter', 612, 792], tabloid: ['11 × 17', 792, 1224], archd: ['24 × 36', 1728, 2592] }, PT = .0254 / 72;
export function layout(size, wide) {
  let [, W, H] = PAGES[size]; if (wide) [W, H] = [H, W];
  const u = { letter: 1, tabloid: 1.2, archd: 2.2 }[size], m = 26 * u, foot = 56 * u;
  return { W, H, u, m, foot, map: { x: m, y: m, w: W - 2 * m, h: H - 2 * m - foot } };
}
export const SCALES = [250, 500, 750, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 7500, 10000, 15000, 20000, 25000, 30000, 40000, 50000, 75000, 100000, 150000, 250000, 500000, 1000000];
export const nice = (span, parts) => { const w = span / parts, p = 10 ** Math.floor(Math.log10(w)); return [1, 2, 2.5, 5, 10].map(x => x * p).find(v => v >= w); };
