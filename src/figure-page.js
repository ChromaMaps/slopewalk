import { flatten, loadImage, createCanvaAnnotator } from './mark-editor.js?v=12';
import { draw as drawMarks, clean as cleanMarks, unit as markUnit } from './marks.js?v=6';
import { PAPERS, MARGINS, BLOCK, sheetOf, pictureOf } from './figure-geom.js?v=6';
import { Pdf, pdfPen, canvasPen, wrap, fit, textW } from './geopdf.js?v=5';

// ======================================================================
//  FIGURE PAGE: a marked photo, a frozen 3D view or a map on a page with a title block, saved as PDF. The preview and the PDF
//  come from the same drawing. Loaded on first use.
//  open({ image, marks, title, setTitle, no, setNo, page, setPage, pic, note, facts, map, plan, add, kv, toast, esc, back })
//  saveAll([async () => the same without the callbacks, …], { kv, step }): one PDF with a page for each
//  forSlide(the same): the picture, the location map and the legend of one, for src/figure-pptx.js
//    page: { paper, m, w, h } of src/figure-geom.js · pic: the size it was frozen in, in points · no: its number, else the last one that was typed · add: puts a photo in the list of figures
//    plan: a frozen 2D map, { S: scale, legend: [[kind, colour, name], …], credits }
//    map: { lat, lon, dir, span, mid: [lat, lon] of its middle, lines: [{ color, pts: [[lon, lat], …] }], points: [[lon, lat], …] } or null · facts: [[name, value], …] beside a photo
// ======================================================================
const STORE = 'sw.sheet', LAND_M = 17, M0 = 20037508.342789244;
const FIELDS = [['project', 'Project', 90], ['drawn', 'Drawn by', 12], ['check', 'Checked by', 12], ['date', 'Date', 20], ['job', 'Job no.', 24], ['rev', 'Rev.', 8], ['fig', 'Figure', 8]];
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const jpeg = async (c, q = .92) => new Uint8Array(await (await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('the browser ran out of memory')), 'image/jpeg', q))).arrayBuffer());

// ---- the small location map: satellite (Esri) or LiDAR hillshade (NRCan HRDEM + Esri) tiles, north up ----
async function locate(m, px, mode = 'sat') {
  const isLidar = mode === 'lidar', cos = Math.cos(m.lat * Math.PI / 180), world = 40075016.686 * cos;
  const maxZ = isLidar ? 15 : 19, z = Math.max(3, Math.min(maxZ, Math.ceil(Math.log2(world * px / 256 / m.span)))), n = 2 ** z;
  const X = lon => (lon + 180) / 360, Y = lat => .5 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / 2 / Math.PI, w = m.span / world, [la, lo] = m.mid || [m.lat, m.lon], x0 = X(lo) - w / 2, y0 = Y(la) - w / 2, k = px / w, c = canvas(px, px), g = c.getContext('2d');
  g.fillStyle = '#dfe4e2'; g.fillRect(0, 0, px, px); let got = 0; const jobs = [];
  const fetchTile = async url => {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 9000);
    try { const r = await fetch(url, { signal: stop.signal }); if (!r.ok) return null; return await createImageBitmap(await r.blob()); }
    catch (e) { return null; } finally { clearTimeout(t); }
  };
  for (let y = Math.floor(y0 * n); y <= Math.floor((y0 + w) * n); y++) for (let x = Math.floor(x0 * n); x <= Math.floor((x0 + w) * n); x++) jobs.push((async () => {
    const baseUrl = isLidar
      ? `https://services.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/${z}/${y}/${x}`
      : `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
    const im = await fetchTile(baseUrl);
    if (im) { g.drawImage(im, (x / n - x0) * k, (y / n - y0) * k, k / n + .6, k / n + .6); im.close(); got++; }
  })());
  await Promise.all(jobs);
  if (isLidar && z >= 8) {
    const hz = Math.min(16, z), hn = 2 ** hz, s = 2 * M0 / hn, hJobs = [];
    for (let y = Math.floor(y0 * hn); y <= Math.floor((y0 + w) * hn); y++) for (let x = Math.floor(x0 * hn); x <= Math.floor((x0 + w) * hn); x++) hJobs.push((async () => {
      const a = x * s - M0, b = M0 - y * s;
      const im = await fetchTile(`https://datacube.services.geo.ca/wrapper/ogc/elevation-hrdem-mosaic?service=WMS&request=GetMap&layers=dtm-hillshade&styles=&format=image%2Fpng&transparent=true&version=1.3.0&width=256&height=256&crs=EPSG%3A3857&bbox=${a},${b - s},${a + s},${b}`);
      if (im) { g.drawImage(im, (x / hn - x0) * k, (y / hn - y0) * k, k / hn + .6, k / hn + .6); im.close(); got++; }
    })());
    await Promise.all(hJobs);
  }
  const at = ([lon, lat]) => [(X(lon) - x0) * k, (Y(lat) - y0) * k], u = px / 100; g.lineJoin = g.lineCap = 'round';
  for (const l of m.lines) { g.beginPath(); l.pts.forEach((p, i) => i ? g.lineTo(...at(p)) : g.moveTo(...at(p))); g.strokeStyle = '#ffffff'; g.lineWidth = 2.2 * u; g.stroke(); g.strokeStyle = l.color; g.lineWidth = 1.2 * u; g.stroke(); }
  for (const p of m.points) { g.beginPath(); g.arc(...at(p), 1.6 * u, 0, 7); g.fillStyle = '#1f6fb8'; g.fill(); g.strokeStyle = '#ffffff'; g.lineWidth = .7 * u; g.stroke(); }
  if (m.box) { const [x, y] = at([m.lon, m.lat]), a = m.box[0] / m.span * px, b = m.box[1] / m.span * px; for (const [c, l] of [['#ffffff', 3], ['#e5484d', 1.6]]) { g.strokeStyle = c; g.lineWidth = l * u; g.strokeRect(x - a / 2, y - b / 2, a, b); } return { c, bytes: await jpeg(c, .88), web: got > 0, mode }; }
  g.save(); g.translate(...at([m.lon, m.lat]));
  if (Number.isFinite(m.dir)) { g.rotate(m.dir * Math.PI / 180); g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, 26 * u, -Math.PI / 2 - .5, -Math.PI / 2 + .5); g.closePath(); g.fillStyle = 'rgba(229,72,77,.38)'; g.fill(); g.strokeStyle = '#ffffff'; g.lineWidth = .8 * u; g.stroke(); }
  g.beginPath(); g.arc(0, 0, 3 * u, 0, 7); g.fillStyle = '#e5484d'; g.fill(); g.strokeStyle = '#ffffff'; g.lineWidth = 1.1 * u; g.stroke(); g.restore();
  return { c, bytes: await jpeg(c, .88), web: got > 0, mode };
}

// ---- the drawing; D: a pen with pic(what, x, y, w, h) ----
function drawGrid4(D, S) {
  const { grid4, sheet: { F } } = S, ink = '#14191d', pad = 6, gap = 8;
  const cw = (F.w - pad * 2 - gap) / 2, ch = (F.h - pad * 2 - gap) / 2;
  for (let i = 0; i < Math.min(4, grid4.length); i++) {
    const sl = grid4[i], col = i % 2, row = Math.floor(i / 2);
    const sx = F.x + pad + col * (cw + gap), sy = F.y + pad + row * (ch + gap);
    const k = Math.min(cw / sl.w, ch / sl.h), w = sl.w * k, h = sl.h * k;
    const px = sx + (cw - w) / 2, py = sy + (ch - h) / 2;
    D.pic('slot' + i, px, py, w, h);
    D.rect(px, py, w, h, { stroke: ink, lw: .6 });
    if (sl.label) {
      const lbl = fit(sl.label, 8.5, true, w - 16), bw = textW(lbl, 8.5, true) + 12, bh = 16;
      D.rect(px + 5, py + 5, bw, bh, { fill: '#ffffff', stroke: ink, lw: .6 });
      D.text(px + 11, py + 15.5, lbl, { size: 8.5, bold: true, color: ink });
    }
  }
}
function sheet(D, S) {
  const { v, pic, pw, ph, side, map, note, facts, stations, logos, grid4, blank, sheet: { F, W, H, M }, box } = S, ink = '#14191d', soft = '#555f66';
  let plan = null, picRect = null;
  if (grid4) {
    drawGrid4(D, S);
  } else if (blank) {
    D.pic('blank', F.x, F.y, F.w, F.h);
    picRect = { x: F.x, y: F.y, w: F.w, h: F.h, W, H };
  } else {
    const pane = side ? { x: F.x + 5, y: F.y + 5, w: F.w - side - 5, h: F.h - 10 } : { x: F.x, y: F.y + (F.h - box[1]) / 2, w: box[0], h: box[1] }, k = Math.min(pane.w / pw, pane.h / ph), w = pw * k, h = ph * k, x = side ? pane.x : F.x + (F.w - w) / 2, y = side ? pane.y : pane.y + (pane.h - h) / 2; D.pic(pic, x, y, w, h); if (side || w < F.w - 1 || h < F.h - 1) D.rect(x, y, w, h, { stroke: ink, lw: .5 });
    picRect = { x, y, w, h, W, H };
    plan = toScale(S, w);
    if (!side) extras(D, S, F, plan);
    const small = (...a) => inset(D, S, ...a);
    if (side) {
      const sx = F.x + F.w - side + 14, sw = side - 19; let ty = F.y + 2; if (map) { small(sx + 2.5, ty + 2.5, sw - 5); ty += sw + 28; } else ty += 8;
      for (const [n, t] of facts) { D.text(sx, ty, n, { size: 7, color: soft }); ty += 10.5; for (const l of wrap(t, 9, false, sw, 3)) { D.text(sx, ty, l, { size: 9, color: ink }); ty += 11.5; } ty += 6; }
    }
  }
  D.rect(F.x, F.y, F.w, F.h, { stroke: ink, lw: .7 });
  // the title block
  const y0 = F.y + F.h, y1 = H - M, R = W - M, tight = F.w < 650, q = tight ? [F.x + 134, F.x + 228, R - 90] : [F.x + 200, F.x + 304, R - 112], mid = y0 + BLOCK / 2, row = BLOCK / 4, L = (...a) => D.poly([[[a[0], a[1]], [a[2], a[3]]]], { stroke: ink, lw: .7 }), tag = (t, a, b) => D.text(a + 4, b + 7.5, t, { size: 5.2, color: soft });
  D.rect(F.x, y0, F.w, BLOCK, { stroke: ink, lw: .7 }); for (const c of q) L(c, y0, c, y1); L(F.x, mid, q[0], mid); L(q[1], mid, R, mid); for (let i = 1; i < 4; i++) L(q[0], y0 + row * i, q[1], y0 + row * i); L(q[2], y0 + row, R, y0 + row);
  tag('CLIENT', F.x, y0); tag('CONSULTANT', F.x, mid); [y0, mid].forEach((b, i) => { const l = logos[i]; if (!l) return; const s = Math.min((tight ? 76 : 130) / l.w, 31 / l.h); D.pic('logo' + i, F.x + (tight ? 88 : 118) - l.w * s / 2, b + BLOCK / 4 - l.h * s / 2 + 1, l.w * s, l.h * s); });
  [['DRAWN BY', v.drawn], ["CHK'D BY", v.check], ['SCALE', plan ? plan.section > 1 ? 'AS SHOWN' : `1:${plan.S.toLocaleString('en-CA')}` : 'NTS'], ['DATE', v.date]].forEach(([t, s], i) => { tag(t, q[0], y0 + row * i); D.text(q[1] - 6, y0 + row * i + 15, fit(s, 9, false, 64), { size: 9, align: 'right', color: ink }); });
  const lines = (t, size, top, bold) => { const l = wrap(t, size, bold, q[2] - q[1] - 30, 2); l.forEach((s, i) => D.text((q[1] + q[2]) / 2, top + BLOCK / 4 + 5 + (i - (l.length - 1) / 2) * size * 1.22, s, { size, bold, align: 'center', color: ink })); };
  tag('PROJECT', q[1], y0); lines(v.project, 10, y0); tag('TITLE', q[1], mid); lines(v.title, 10.5, mid, true);
  tag('JOB NO.', q[2], y0); D.text(R - 6, y0 + 15, fit(v.job, 9, false, tight ? 50 : 72), { size: 9, align: 'right', color: ink }); tag('REV.', q[2], y0 + row); D.text(R - 6, y0 + row + 15, v.rev, { size: 9, align: 'right', color: ink }); tag('FIGURE', q[2], mid); D.text(R - 9, mid + 31, v.fig, { size: 22, bold: true, align: 'right', color: ink });
  return picRect;
}
// The scale of a map on this page: the one it was frozen in, unless the picture had to be fitted. wide: its width here in points
const toScale = (S, wide) => { if (!S.plan) return null; const r = wide / (S.frozen?.[0] || wide), s = S.plan.S / r; return { ...S.plan, S: Math.abs(r - 1) < .003 ? S.plan.S : Math.round(s) }; };
// The small location map
function inset(D, S, mx, my, s) {
  const ink = '#14191d', src = S.web ? (S.mapMode === 'lidar' ? '. LiDAR: NRCan / Esri' : '. Imagery: Esri, Maxar') : '';
  D.rect(mx - 2.5, my - 2.5, s + 5, s + 16, { fill: '#ffffff', stroke: '#c5cccf', lw: .5 }); D.pic('map', mx, my, s, s); D.rect(mx, my, s, s, { stroke: ink, lw: .5 }); const nx = mx + s - 11, ny = my + 16; D.poly([[[nx, ny - 11], [nx + 4.5, ny + 3], [nx, ny], [nx - 4.5, ny + 3]]], { fill: '#ffffff', stroke: ink, lw: .5, close: true }); D.text(nx, ny + 10, 'N', { size: 6.5, bold: true, align: 'center', halo: '#ffffff' }); D.text(mx + 1, my + s + 8.5, `${S.span >= 1000 ? `${S.span / 1000} km` : `${S.span} m`} across${src}`, { size: 6 });
}
// What stands on a map or a 3D view: location map, note, legend and scale
function extras(D, S, F, plan, name = S.sheet.name) {
  const { map, note, stations } = S, ink = '#14191d';
  if (map) { const s = 104; inset(D, S, F.x + F.w - s - 9, F.y + F.h - s - 21, s); }
  if (note) { const t = fit(note, 7, false, F.w - (map ? 135 : 24)), tw = textW(t, 7) + 10; D.rect(F.x + 5, F.y + F.h - 18, tw, 13, { fill: '#ffffff', stroke: '#c5cccf', lw: .4 }); D.text(F.x + 10, F.y + F.h - 9, t, { size: 7, color: ink }); }
  if (plan?.section) { const one = v => `1:${Math.round(v).toLocaleString('en-CA')}`, t = plan.section > 1 ? `Horizontal ${one(plan.S)}, vertical ${one(plan.S / plan.section)}: heights ${plan.section} times larger.` : `${one(plan.S)}, horizontal and vertical.`; D.text(F.x + 9, F.y + F.h - 14, t, { size: 7, bold: true, color: ink }); D.text(F.x + 9, F.y + F.h - 6, fit(plan.credits, 5.6, false, plan.pipe ? F.w - 18 : F.w * .55), { size: 5.6, color: '#555f66' }); }
  else if (plan) legend(D, plan, stations, F, name);
  else if (stations) { const lw = 60, lx = F.x + F.w - lw - 6, ly = F.y + 6; D.rect(lx, ly, lw, 17, { fill: '#ffffff', stroke: '#c5cccf', lw: .4 }); hole(D, lx + 11, ly + 8.5, 4.6, stations); D.text(lx + 21, ly + 11.2, 'Station', { size: 7.5, color: ink }); }
}
// A map to scale: legend at the top right; north, scale bar and sources at the bottom left
function legend(D, { S, legend: rows, credits }, stations, F, name) {
  const ink = '#14191d', all = [...(stations ? [['sta', stations, 'Station']] : []), ...rows], box = { fill: '#ffffff', stroke: '#c5cccf', lw: .4 };
  if (all.length) { const w = Math.min(190, Math.max(...all.map(r => textW(r[2], 7.5))) + 34), x = F.x + F.w - w - 6, y = F.y + 6; D.rect(x, y, w, all.length * 13 + 5, box); all.forEach(([t, c, n], i) => { const cy = y + 9 + i * 13, cx = x + 13; if (t === 'sta') hole(D, cx, cy, 4.4, c); else if (t === 'pho') { D.poly([[[cx - 4, cy], [cx + 8, cy]], [[cx + 5, cy - 2.4], [cx + 8, cy], [cx + 5, cy + 2.4]]], { stroke: c, lw: 1.1 }); D.circle(cx - 4, cy, 3.2, { fill: c, stroke: '#ffffff', lw: .4 }); } else if (t === 'point') D.circle(cx, cy, 2.8, { fill: c, stroke: ink, lw: .4 }); else if (t === 'line') D.poly([[[cx - 7, cy], [cx + 7, cy]]], { stroke: c, lw: 1.8 }); else D.rect(cx - 6.5, cy - 3.5, 13, 7, { stroke: c, lw: 1.4 }); D.text(x + 26, cy + 2.7, fit(n, 7.5, false, w - 31), { size: 7.5, color: ink }); }); }
  const m = S * .0254 / 72, most = 130 * m, p = 10 ** Math.floor(Math.log10(most)), long = [5, 2, 1].map(v => v * p).find(v => v <= most), bar = long / m, lines = wrap(credits, 5.2, false, 250, 4), h = 34 + lines.length * 6.4, w = 262, x = F.x + 6, y = F.y + F.h - h - 6, bx = x + 32, by = y + 11; D.rect(x, y, w, h, box);
  D.poly([[[x + 14, y + 6], [x + 19, y + 21], [x + 14, y + 17.5], [x + 9, y + 21]]], { fill: ink, stroke: ink, lw: .4, close: true }); D.text(x + 14, y + 29, 'N', { size: 7, bold: true, align: 'center', color: ink });
  for (let i = 0; i < 4; i++) D.rect(bx + bar * i / 4, by, bar / 4, 4, { fill: i % 2 ? '#ffffff' : ink, stroke: ink, lw: .5 }); const km = long >= 1000; for (const [k, t] of [[0, '0'], [.5, String(km ? long / 2000 : long / 2)], [1, km ? `${long / 1000} km` : `${long} m`]]) D.text(bx + bar * k, by + 12, t, { size: 6.5, align: 'center', color: ink });
  D.text(bx + bar + 16, by + 5, `1:${S.toLocaleString('en-CA')} on ${name === 'slide' ? 'this slide' : `${name} paper`}`, { size: 7, bold: true, color: ink }); lines.forEach((l, i) => D.text(x + 6, y + 38 + i * 6.4, l, { size: 5.2, color: '#555f66' }));
}
function hole(D, x, y, r, color) {
  D.circle(x, y, r, { fill: '#ffffff' }); for (const q of [-90, 90]) D.poly([[[x, y], ...Array.from({ length: 13 }, (_, i) => { const a = (q + i * 7.5) * Math.PI / 180; return [x + r * Math.cos(a), y + r * Math.sin(a)]; })]], { fill: color, close: true });
  D.circle(x, y, r, { stroke: '#14191d', lw: .8 }); D.poly([[[x - r, y], [x + r, y]], [[x, y - r], [x, y + r]]], { stroke: '#14191d', lw: .8 });
}


// ---- what a page is made of ----
const text = o => {                                                            // the title block: what is remembered on this device, and what belongs to this figure
  const v = { project: '', drawn: '', check: '', date: new Date().toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' }), job: '', rev: '0', fig: '1', map: true, mapMode: 'sat' }; try { const s = JSON.parse(localStorage.getItem(STORE)) || {}; for (const k in v) if (typeof s[k] === typeof v[k] && k !== 'date') v[k] = s[k]; } catch (e) {}
  if (v.mapMode !== 'lidar') v.mapMode = 'sat';
  v.title = o.title || ''; if (o.no !== undefined) v.fig = o.no; return v;
};
const flatOf = async o => {
  if (o.blank) {
    const c = canvas(1488, 952), g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
    if (o.marks?.length) { const was = markUnit.k; markUnit.k = 1; try { drawMarks(g, o.marks, c.width, c.height, null); } finally { markUnit.k = was; } }
    const b = await new Promise(ok => c.toBlob(ok, 'image/jpeg', .92)), u = URL.createObjectURL(b);
    return Object.assign(await loadImage(u), { blob: b });
  }
  if (o.slots) {
    const list = [];
    for (const sl of o.slots) {
      const b = await flatten(sl.image, sl.marks || [], { most: 2400, quality: .91, size: 1 }), u = URL.createObjectURL(b);
      list.push(Object.assign(await loadImage(u), { blob: b, label: sl.label || '' }));
    }
    return { slots: list };
  }
  const b = await flatten(o.image, o.marks, { most: 4400, quality: .93, size: o.pic ? 744 / Math.max(...o.pic) : 1 }), u = URL.createObjectURL(b); return Object.assign(await loadImage(u), { blob: b });
};
const freeFlat = f => { if (!f) return; if (f.slots) f.slots.forEach(s => URL.revokeObjectURL(s.src)); else if (f.src) URL.revokeObjectURL(f.src); };
async function logoOf(blob) {                                                  // white behind it, at most 900 px, so that it goes into the PDF as it is
  const u = URL.createObjectURL(blob); try { const im = await loadImage(u), k = Math.min(1, 900 / Math.max(im.naturalWidth, im.naturalHeight)), c = canvas(im.naturalWidth * k, im.naturalHeight * k), g = c.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, c.width, c.height); return { c, w: c.width, h: c.height, bytes: await jpeg(c) }; } finally { URL.revokeObjectURL(u); }
}
function parts(o, v, small, logos, flat = null) {
  const { image, marks, facts, map, note = '', plan = null, page, blank } = o, on = map && v.map && small;
  if (o.slots && flat?.slots) {
    return { v, grid4: flat.slots.map(s => ({ w: s.naturalWidth, h: s.naturalHeight, label: s.label })), logos, sheet: sheetOf(page), box: pictureOf(page) };
  }
  if (blank) {
    return { v, pic: 'blank', blank: true, pw: 744, ph: 476, side: 0, facts: [], map: false, note: '', plan: null, stations: null, logos, frozen: null, sheet: sheetOf(page), box: pictureOf(page) };
  }
  return { v, pic: 'flat', pw: image.naturalWidth, ph: image.naturalHeight, side: facts && (facts.length || on) ? 196 : 0, facts: facts || [], map: on, mapMode: small?.mode || v.mapMode || 'sat', span: map?.span, web: small?.web, note, plan, stations: !facts && marks.find(m => m.t === 'sta')?.c, logos, frozen: o.pic, sheet: sheetOf(page), box: pictureOf(page) };
}
async function toPdf(d, S, flat, small, logos) {
  const { W, H } = S.sheet, from = { map: small && [small.bytes, small.c.width, small.c.height] };
  if (flat?.slots) {
    for (let i = 0; i < flat.slots.length; i++) from['slot' + i] = [new Uint8Array(await flat.slots[i].blob.arrayBuffer()), flat.slots[i].naturalWidth, flat.slots[i].naturalHeight];
  } else if (flat) from[S.blank ? 'blank' : 'flat'] = [new Uint8Array(await flat.blob.arrayBuffer()), flat.naturalWidth, flat.naturalHeight];
  logos.forEach((l, i) => { if (l) from['logo' + i] = [l.bytes, l.w, l.h]; });
  sheet(Object.assign(pdfPen(d.ops, H), { pic: (n, x, y, w, h) => from[n] && d.image(...from[n], x, y, w, h, H) }), S); d.next(W, H);
}
export async function forSlide(o) {
  const v = text(o);
  if (o.slots) {
    const flat = await flatOf(o);
    const slots = [];
    for (const s of flat.slots) slots.push({ bytes: new Uint8Array(await s.blob.arrayBuffer()), w: s.naturalWidth, h: s.naturalHeight, label: s.label });
    // The four as one picture, for a template with room for one
    const F = { x: 0, y: 0, w: 744, h: 476 }, k = 3, c = canvas(F.w * k, F.h * k), g = c.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high';
    drawGrid4(Object.assign(canvasPen(g, k), { pic: (n, x, y, w, h) => g.drawImage(flat.slots[+n.slice(4)], x * k, y * k, w * k, h * k) }), { grid4: slots, sheet: { F } }); const bytes = await jpeg(c), w = c.width, h = c.height; c.width = c.height = 0;
    freeFlat(flat);
    return { kind: 'grid4', slots, bytes, w, h, scale: 'NTS' };
  }
  const [flat, small] = await Promise.all([flatOf(o), o.map && !o.facts && v.map ? locate(o.map, 620, v.mapMode).catch(() => null) : null]), S = parts(o, v, small, []), bytes = new Uint8Array(await flat.blob.arrayBuffer()), w = flat.naturalWidth, h = flat.naturalHeight; freeFlat(flat);
  return { bytes, w, h, map: small?.bytes, isPhoto: !!o.facts, scale: 'NTS', scaleAt: wide => { const p = toScale(S, wide); return p ? p.section > 1 ? 'AS SHOWN' : `1:${p.S.toLocaleString('en-CA')}` : 'NTS'; }, draw: o.facts ? null : (D, F, wide) => extras(D, S, F, toScale(S, wide), 'slide') };
}
const fileName = t => t.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) + '.pdf';

// The page as the preview shows it: 6 mm margins on wide paper, and the picture as large as fits
const withMargin = o => {
  const pp = o.page?.paper || 'letter-l';
  return { ...o, page: { ...(o.page || { paper: pp }), m: pp.endsWith('-p') ? (o.page?.m || 24) : LAND_M, w: null, h: null } };
};
export async function saveAll(list, { kv, step }) {
  const logos = await Promise.all([0, 1].map(i => kv.get('sheetLogo' + i).then(b => b instanceof Blob ? logoOf(b) : null).catch(() => null))), { project } = text({}), name = fileName(project ? `${project} figures` : 'Figures'), d = new Pdf(name.slice(0, -4)); let n = 0;
  for (const make of list) {
    step(++n, list.length); const o = await make(), v = text(o), [flat, small] = await Promise.all([flatOf(o), o.map && v.map ? locate(o.map, 620, v.mapMode).catch(() => null) : null]);
    await toPdf(d, parts(withMargin(o), v, small, logos, flat), flat, small, logos); freeFlat(flat); o.free?.();
  }
  (await import('./export-run.js?v=2')).saveBlob(await d.build(), name); return name;
}

export async function open(o) {
  if (document.getElementById('figPage')) return;                              // a double click opens one page
  const { map = null, kv, toast, esc, back } = o, v = text(o), paperId = PAPERS[o.page?.paper] && (o.page.paper !== 'slide' || o.plan) ? o.page.paper : 'letter-l', page = o.page = { ...o.page, paper: paperId, m: paperId.endsWith('-p') ? (o.page?.m || 24) : LAND_M }, keep = () => { try { const { title: t, date, ...s } = v; if (o.no !== undefined) s.fig = JSON.parse(localStorage.getItem(STORE))?.fig || '1'; localStorage.setItem(STORE, JSON.stringify(s)); } catch (e) {} };
  const el = document.createElement('div'); el.id = 'figPage'; el.tabIndex = -1; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Figure page');
  el.innerHTML = `<form class="muSide"><div class="muTop"><button type="button" class="fpBack" data-x="back">‹ Back</button><button type="submit" class="gb muDone" disabled>Save PDF</button></div>
      <div class="fpForm"><label for="fpTitle">Title</label><textarea id="fpTitle" data-f="title" rows="2" maxlength="160">${esc(v.title)}</textarea>${FIELDS.map(([k, t, n]) => `<div class="${k === 'project' ? 'wide' : ''}"><label for="fp_${k}">${t}</label><input type="text" id="fp_${k}" data-f="${k}" maxlength="${n}" value="${esc(v[k])}" autocomplete="off"></div>`).join('')}
        ${o.plan ? '' : paperForm(page, 'fp')}
        ${['Client logo', 'Your logo'].map((t, i) => `<div class="wide fpLogo"><span>${t}</span><label class="fpPick">Choose<input type="file" accept="image/png,image/jpeg,image/webp" data-logo="${i}" aria-label="${t}"></label><button type="button" data-nologo="${i}" hidden>Remove</button></div>`).join('')}
        ${map ? `<label class="wide fpCheck"><input type="checkbox" data-c="map"${v.map ? ' checked' : ''}>Location map</label><div class="wide fpMapMode${v.map ? '' : ' hidden'}"><label for="fpMapMode">Location map style</label><select id="fpMapMode" data-f="mapMode"><option value="sat"${v.mapMode !== 'lidar' ? ' selected' : ''}>Satellite (Esri)</option><option value="lidar"${v.mapMode === 'lidar' ? ' selected' : ''}>LiDAR (Hillshade)</option></select></div>` : ''}</div>
      ${o.add ? '<button type="button" class="gb fpAdd" data-x="add">Keep in figures</button>' : ''}<p class="muHint" role="status"></p></form><div class="fpStage"><canvas aria-label="Preview of the page"></canvas></div>`;
  document.body.appendChild(el); const q = s => el.querySelector(s), cv = q('canvas'), say = t => { q('.muHint').textContent = t; };
  const logos = [null, null]; let small = null, flat = null, gone = false; const HOME = `Your title block is remembered on this device.${o.plan ? ` To change the paper or the scale, go back and press ${o.plan.section ? `Change ${o.plan.pipe ? 'profile' : 'section'}` : 'Move map'}.` : ''}`;
  let mapP = map && locate(map, 620, v.mapMode).then(m => { small = m; paint(); }, e => console.warn('Location map', e));
  let raf = 0; const paint = () => { raf ||= requestAnimationFrame(() => { raf = 0; if (gone || !flat) return; const S = parts(o, v, small, logos), { W, H } = S.sheet, k = Math.min(2.6, Math.max(1.6, devicePixelRatio * 1.5)) * 792 / Math.max(W, H); const tw = Math.round(W * k), th = Math.round(H * k); if (cv.width !== tw || cv.height !== th) { cv.width = tw; cv.height = th; } cv.style.aspectRatio = `${W}/${H}`; const g = cv.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, cv.width, cv.height); g.imageSmoothingQuality = 'high'; const from = { flat, map: small?.c, logo0: logos[0]?.c, logo1: logos[1]?.c }; sheet(Object.assign(canvasPen(g, k), { pic: (n, x, y, w, h) => from[n] && g.drawImage(from[n], x * k, y * k, w * k, h * k) }), S); cv.dataset.n = +(cv.dataset.n || 0) + 1; }); };
  const logo = async (i, blob) => { logos[i] = await logoOf(blob); q(`[data-nologo="${i}"]`).hidden = false; paint(); };
  const shut = () => { if (gone) return; gone = true; removeEventListener('keydown', esc_, true); if (flat) URL.revokeObjectURL(flat.src); el.remove(); back?.(); };
  // A photo in the list of figures: its button says what it does now, and its number is the one of the list
  let kept = o.kept || '', typed = false; const again = () => { const b = q('[data-x=add]'); if (kept && b) { b.disabled = false; b.textContent = `Update figure ${v.fig}`; b.title = 'Its title, marks and paper become the ones of this page'; } }; again();
  el.addEventListener('input', e => { const { f, c } = e.target.dataset; if (f && f !== 'mapMode') { v[f] = e.target.value.replace(/\s*\n\s*/g, ' '); if (f === 'title') { o.setTitle?.(v.title.trim()); again(); } else if (f === 'fig' && o.no !== undefined) { o.setNo?.(v.fig.trim()); again(); } else { if (f === 'fig') typed = true; keep(); } paint(); } if (c) { v[c] = e.target.checked; q('.fpMapMode')?.classList.toggle('hidden', !v.map); keep(); paint(); } });
  el.addEventListener('change', async e => {
    if (e.target.dataset.f === 'mapMode') { v.mapMode = e.target.value === 'lidar' ? 'lidar' : 'sat'; keep(); if (map) { small = null; say('Loading the location map…'); mapP = locate(map, 620, v.mapMode).then(m => { if (!gone) { small = m; paint(); say(HOME); } }, () => { if (!gone) say(HOME); }); } return; }
    const p = e.target.dataset.p; if (p) { page[p] = p === 'm' ? +e.target.value : e.target.value; if (p === 'paper') page.m = page.paper.endsWith('-p') ? 24 : LAND_M; o.setPage?.({ ...page }); again(); paint(); return; }
    const i = e.target.dataset.logo, f = e.target.files?.[0]; if (!i || !f) return; e.target.value = ''; try { await logo(+i, f); await kv.keep('sheetLogo' + i, f); } catch (err) { toast('Could not use that logo: ' + err.message, 4000); } });
  el.addEventListener('click', async e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.x === 'back') shut(); if (b.dataset.x === 'add') { b.disabled = true; try { const n = await o.add({ title: v.title.trim(), page: { ...page }, no: typed || kept ? v.fig.trim() : '' }); kept = o.no = v.fig = String(n); q('#fp_fig').value = n; b.textContent = `Kept as figure ${n}`; paint(); } catch (err) { console.error(err); b.disabled = false; toast('Could not keep the photo: ' + err.message, 5000); } } const i = b.dataset.nologo; if (i) { logos[+i] = null; b.hidden = true; kv.del('sheetLogo' + i); paint(); } });
  function esc_(e) { if (e.key === 'Escape') { e.preventDefault(); shut(); } else if (e.key === 'Enter' && !e.isComposing && e.target.matches?.('#figPage :is(input[type=text],textarea)')) { e.preventDefault(); el.focus({ preventScroll: true }); } e.stopImmediatePropagation(); } addEventListener('keydown', esc_, true); el.addEventListener('keyup', e => e.stopPropagation());
  q('form').onsubmit = async e => {
    e.preventDefault(); if (!flat) return; const b = q('[type=submit]'); b.disabled = true; say('Making the PDF…');
    try {
      if (v.map) await mapP; const d = new Pdf(v.title || 'Figure ' + v.fig); await toPdf(d, parts(o, v, small, logos), flat, small, logos);
      const { saveBlob } = await import('./export-run.js?v=2'), name = fileName(`Figure ${v.fig}${v.title ? ' ' + v.title : ''}`); saveBlob(await d.build(), name); toast(`Saved ${name}`, 3000);
    } catch (err) { console.error(err); toast('Could not save the PDF: ' + err.message, 6000); }
    say(HOME); b.disabled = false; el.focus({ preventScroll: true });
  };
  q('#fpTitle').focus(); say('Making the page…');
  try { flat = await flatOf(o); if (gone) { URL.revokeObjectURL(flat.src); return; } q('[type=submit]').disabled = false; paint(); } catch (err) { toast('Could not make the page: ' + err.message, 5000); shut(); return; }
  say(HOME);
  for (const i of [0, 1]) kv.get('sheetLogo' + i).then(b => b instanceof Blob && logo(i, b)).catch(() => {});
  if (map) { say('Loading the location map…'); await mapP; if (!gone) say(HOME); }
}
export async function openPreview(items, { kv, toast, esc, startAt = 0, initialView = '', onReframe, onSecUpdate, onMapBg, onEditSlots, onAddPhotos, onAddBlank, onDuplicate, onDelete, onReorder, onPptx, onMargin, onMarks, onTitle, onNo, back } = {}) {
  if (document.getElementById('figPreview') || !items?.length) return;
  const shared = text({}), keepShared = () => { try { const { title: t, date, fig, ...s } = shared; s.fig = JSON.parse(localStorage.getItem(STORE))?.fig || '1'; localStorage.setItem(STORE, JSON.stringify(s)); } catch (e) {} };
  let view = initialView || (items.length > 1 ? 'scroll' : 'swipe'), idx = Math.max(0, Math.min(items.length - 1, startAt)), zoom = 1, gone = false, busy = false;
  const logos = [null, null], state = items.map(it => ({ id: it.id, kind: it.kind || '', customNo: !!it.customNo, secMeta: it.secMeta || null, load: it.load, o: null, flat: null, small: null, smallMode: '', dirty: false, picRect: null, err: '' }));
  const cardHtml = (it, i) => `<figure class="fpCard${i === idx ? ' active' : ''}" data-i="${i}" draggable="true"><figcaption><b>Figure ${esc(it.num || String(i + 1))}</b><span>${esc(it.title || '')}</span><div class="fpGridActs">${onDuplicate ? '<button type="button" data-gact="dup" title="Duplicate figure" aria-label="Duplicate figure">⧉</button>' : ''}${onDelete ? '<button type="button" data-gact="del" title="Delete figure" aria-label="Delete figure">✕</button>' : ''}</div></figcaption><div class="fpPageWrap"><canvas class="fpPageCv" aria-label="Figure ${esc(it.num || String(i + 1))} preview"></canvas><canvas class="fpInk"></canvas></div></figure>`;
  const el = document.createElement('div'); el.id = 'figPreview'; el.tabIndex = -1; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Figure preview');
  el.innerHTML = `<form class="muSide"><div class="muTop"><button type="button" class="fpBack" data-x="back">‹ Back</button><div class="fpExpWrap"><button type="button" class="gb muDone fpExpBtn" data-x="expmenu" aria-expanded="false">Export ▾</button><div class="fpExpMenu hidden" role="menu"><button type="button" role="menuitem" data-x="pdf"><b>Save PDF</b><span>${items.length > 1 ? `All ${items.length} figures` : 'Current figure'}</span></button>${onPptx ? '<button type="button" role="menuitem" data-x="pptx"><b>PowerPoint (.pptx)</b><span>Editable slide deck</span></button>' : ''}<button type="button" role="menuitem" data-x="png"><b>PNG image</b><span>Current figure only</span></button></div></div></div>
      <div class="fpForm"><div class="wide fpCurRow"><label for="fpCurTitle">Title <span class="fpCurTag"></span></label><input type="text" id="fpCurTitle" data-cur="title" maxlength="160" autocomplete="off" placeholder="Enter figure title"></div>
        <div><label for="fpCurNo">Figure #</label><input type="text" id="fpCurNo" data-cur="no" maxlength="8" autocomplete="off"></div>
        <div class="fpEditWrap"><button type="button" class="gb fpEditBtn" data-x="reframe">Move view</button></div>
        <div class="wide fpSecPanel hidden"></div>
        <label class="wide fpCheck hidden" id="fpHrdemWrap"><input type="checkbox" id="fpHrdem">HRDEM outside LiDAR</label>
        ${FIELDS.filter(([k]) => k !== 'fig').map(([k, t, n]) => `<div class="${k === 'project' ? 'wide' : ''}"><label for="fpv_${k}">${t}</label><input type="text" id="fpv_${k}" data-f="${k}" maxlength="${n}" value="${esc(shared[k])}" autocomplete="off"></div>`).join('')}
        ${['Client logo', 'Your logo'].map((t, i) => `<div class="wide fpLogo"><span>${t}</span><label class="fpPick">Choose<input type="file" accept="image/png,image/jpeg,image/webp" data-logo="${i}" aria-label="${t}"></label><button type="button" data-nologo="${i}" hidden>Remove</button></div>`).join('')}
        <label class="wide fpCheck"><input type="checkbox" data-c="map"${shared.map ? ' checked' : ''}>Location map</label>
        <div class="wide fpMapMode${shared.map ? '' : ' hidden'}"><label for="fpv_mapMode">Location map style</label><select id="fpv_mapMode" data-f="mapMode"><option value="sat"${shared.mapMode !== 'lidar' ? ' selected' : ''}>Satellite (Esri)</option><option value="lidar"${shared.mapMode === 'lidar' ? ' selected' : ''}>LiDAR (Hillshade)</option></select></div></div>
      ${(onAddBlank || onDuplicate) ? `<div class="fpSideRow">${onAddBlank ? '<button type="button" class="gb" data-x="newfig">+ Add figure</button>' : ''}${onDuplicate ? '<button type="button" class="gb" data-x="dupfig" title="Duplicate current figure">Duplicate</button>' : ''}</div>` : ''}
      ${onAddPhotos ? '<button type="button" class="gb fpPptx" data-x="photos">+ Add photos (4-up)</button>' : ''}
      </form>
    <div class="fpDeck" data-view="${view}">
      <div class="fpDeckBar">
        <div class="fpCx">
          <button type="button" data-cx="undo" title="Undo (Ctrl+Z)" aria-label="Undo" disabled><svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5L3 9l4 4 M3 9h8a5 5 0 0 1 5 5v1"/></svg></button>
          <button type="button" data-cx="redo" title="Redo (Ctrl+Y)" aria-label="Redo" disabled><svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13 5l4 4-4 4 M17 9H9a5 5 0 0 0-5 5v1"/></svg></button>
          <button type="button" data-cx="cpstyle" title="Copy style (Ctrl+Alt+C)" aria-label="Copy style" hidden><svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h10v4H4z M14 6h2v4l-6 2v4"/></svg></button>
          <button type="button" data-cx="dup" title="Duplicate (Ctrl+D)" aria-label="Duplicate" hidden><svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7h9v9H7z M4 13V4h9"/></svg></button>
          <button type="button" data-cx="del" title="Delete (Del)" aria-label="Delete" hidden><svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h12 M8 6V4h4v2 M6 6l1 11h6l1-11"/></svg></button>
        </div>
        <div class="muStyle fpStyle" role="group" aria-label="Drawing style"></div>
        <div class="fpDeckRight">
          <div class="fpZoom" role="group" aria-label="Zoom">
            <button type="button" data-z="-0.25" title="Zoom out" aria-label="Zoom out">−</button>
            <button type="button" data-z="0" class="fpZoomPct" title="Reset zoom">100%</button>
            <button type="button" data-z="0.25" title="Zoom in" aria-label="Zoom in">+</button>
          </div>
          <div class="fpSeg" role="group" aria-label="Preview layout">
            <button type="button" data-v="scroll" class="${view === 'scroll' ? 'on' : ''}" aria-pressed="${view === 'scroll'}">Scroll</button>
            <button type="button" data-v="swipe" class="${view === 'swipe' ? 'on' : ''}" aria-pressed="${view === 'swipe'}">Swipe</button>
            <button type="button" data-v="grid" class="${view === 'grid' ? 'on' : ''}" aria-pressed="${view === 'grid'}">Grid</button>
          </div>
          <div class="fpNav">
            <button type="button" data-nav="-1" aria-label="Previous figure" title="Previous (←)">‹</button>
            <span class="fpCount"></span>
            <button type="button" data-nav="1" aria-label="Next figure" title="Next (→)">›</button>
          </div>
        </div>
      </div>
      <div class="fpDeckBody">
        <div class="muRail fpRail" role="toolbar" aria-label="Drawing tools"></div>
        <button type="button" class="fpArrow prev" data-nav="-1" aria-label="Previous figure">‹</button>
        <div class="fpPages">${items.map(cardHtml).join('')}</div>
        <button type="button" class="fpArrow next" data-nav="1" aria-label="Next figure">›</button>
        <p class="fpDrawHint" role="status"></p>
      </div>
    </div>`;
  document.body.appendChild(el);
  const q = s => el.querySelector(s), cards = [...el.querySelectorAll('.fpCard')], say = () => {};
  const valFor = st => ({ ...shared, title: st.o?.title || '', fig: st.o?.no ?? '' });

  function positionInk(i) {
    const st = state[i], card = cards[i]; if (!card || !st.picRect) return;
    const ink = card.querySelector('.fpInk'), { x, y, w, h, W, H } = st.picRect;
    Object.assign(ink.style, { left: (x / W * 100) + '%', top: (y / H * 100) + '%', width: (w / W * 100) + '%', height: (h / H * 100) + '%' });
  }
  let paintRaf = 0; const dirtyQueue = new Set();
  function schedulePaint(i) {
    dirtyQueue.add(i);
    if (!paintRaf) paintRaf = requestAnimationFrame(() => {
      paintRaf = 0;
      const todo = [...dirtyQueue]; dirtyQueue.clear();
      for (const j of todo) if (!gone && state[j]?.o) paintOne(j);
    });
  }
  function paintOne(i, plain = false) {                                       // plain: without the hint on an empty page
    const st = state[i], card = cards[i]; if (gone || !st?.o || !card) return;
    if (st.o.slots && !st.flat) return;
    st.dirty = false;
    const cv = card.querySelector('.fpPageCv'), v = valFor(st), S = parts(withMargin(st.o), v, st.small, logos, st.flat), { W, H } = S.sheet;
    const base = (view === 'swipe' ? Math.min(2.0, Math.max(1.3, devicePixelRatio * 1.15)) : view === 'grid' ? Math.min(1.0, Math.max(.75, devicePixelRatio * .65)) : Math.min(1.5, Math.max(1.0, devicePixelRatio))) * 792 / Math.max(W, H);
    const room = q('.fpPages'), fit = view === 'swipe' ? Math.min((room.clientWidth - 202) / W, roomH / H) * zoom : view === 'grid' ? 0 : Math.min(860, room.clientWidth - 86) / W, k = Math.min(2600 / Math.max(W, H), Math.max(base, fit * Math.min(1.75, devicePixelRatio)));
    const tw = Math.round(W * k), th = Math.round(H * k);
    if (cv.width !== tw || cv.height !== th) { cv.width = tw; cv.height = th; }
    cv.style.aspectRatio = `${W}/${H}`;
    const g = cv.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, cv.width, cv.height); g.imageSmoothingQuality = 'high';
    const from = { flat: st.o.slots || st.o.blank ? null : st.o.image, map: st.small?.c, logo0: logos[0]?.c, logo1: logos[1]?.c };
    if (st.flat?.slots) st.flat.slots.forEach((s, j) => { from['slot' + j] = s; });
    const hideM = canva?.editing, dragM = i === idx ? canva?.draggingMark : null;
    const visibleMarks = ms => (hideM || dragM) ? ms.filter(m => m !== hideM && m !== dragM) : ms;
    st.picRect = sheet(Object.assign(canvasPen(g, k), { pic: (n, x, y, w, h) => {
      if (n === 'blank') {
        g.save();
        if (plain && !st.o.marks?.length) {} else if (!st.o.marks?.length) {
          g.strokeStyle = '#d3dce1'; g.lineWidth = Math.max(1, k); g.setLineDash([6 * k, 5 * k]);
          g.strokeRect((x + 18) * k, (y + 18) * k, (w - 36) * k, (h - 36) * k);
          g.setLineDash([]); g.fillStyle = '#8b99a2'; g.font = `500 ${13 * k}px system-ui, Segoe UI, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
          g.fillText('Blank figure — click Move view to add a map or 3D view', (x + w / 2) * k, (y + h / 2) * k);
        } else {
          g.translate(x * k, y * k); g.beginPath(); g.rect(0, 0, w * k, h * k); g.clip();
          const wasK = markUnit.k; markUnit.k = 1;
          try { drawMarks(g, visibleMarks(st.o.marks), w * k, h * k, null); } finally { markUnit.k = wasK; }
        }
        g.restore();
        return;
      }
      if (!from[n]) return;
      g.drawImage(from[n], x * k, y * k, w * k, h * k);
      if (n === 'flat' && st.o.marks?.length) {
        g.save(); g.translate(x * k, y * k); g.beginPath(); g.rect(0, 0, w * k, h * k); g.clip();
        const wasK = markUnit.k; markUnit.k = st.o.pic ? 744 / Math.max(...st.o.pic) : 1;
        try { drawMarks(g, visibleMarks(st.o.marks), w * k, h * k, st.o.image); } finally { markUnit.k = wasK; }
        g.restore();
      }
    } }), S);
    if (st.picRect) positionInk(i);
    cv.dataset.n = +(cv.dataset.n || 0) + 1;
    card.querySelector('figcaption b').textContent = `Figure ${v.fig || i + 1}`;
    card.querySelector('figcaption span').textContent = v.title || '';
    if (i === idx) canva?.drawOverlay(true);
  }
  const paintAll = () => {
    if (view === 'swipe') {
      for (let i = 0; i < state.length; i++) if (i !== idx && state[i].o) state[i].dirty = true;
      if (state[idx]?.o) schedulePaint(idx);
      return;
    }
    for (let i = 0; i < state.length; i++) if (state[i].o) schedulePaint(i);
  };
  let mapReqGen = 0;
  function ensureSmall(i) {
    const st = state[i], mode = shared.mapMode || 'sat';
    if (!st?.o?.map || !shared.map || (st.small && st.smallMode === mode)) return;
    const gen = mapReqGen;
    st.smallMode = mode;
    locate(st.o.map, 620, mode).then(m => {
      if (gone || gen !== mapReqGen || st.smallMode !== mode) return;
      st.small = m;
      if (view !== 'swipe' || i === idx) schedulePaint(i); else st.dirty = true;
    }, () => {});
  }

  // The room for a page in Swipe. A tool bar that needs a second row lies over the top of the pages: the page stays where it is
  let roomH = innerHeight - 132; const deckBar = q('.fpDeckBar');
  function sizeDeck() {
    deckBar.style.marginBottom = Math.min(0, q('.fpDeckRight').offsetHeight + 14 - deckBar.offsetHeight) + 'px';
    const h = Math.max(120, q('.fpPages').offsetHeight - 50); if (h !== roomH) { roomH = h; q('.fpDeck').style.setProperty('--room', h + 'px'); }
  }
  const canva = createCanvaAnnotator({
    root: el,
    railHost: q('.fpRail'),
    styleHost: q('.fpStyle'),
    hintEl: q('.fpDrawHint'),
    dockHost: q('.fpDeck'),
    toast,
    getTarget() {
      const st = state[idx], card = cards[idx];
      if (!st?.o || !card || st.o.slots || !st.picRect || view === 'grid') return { id: st?.id || '', editable: false };
      const ink = card.querySelector('.fpInk'), r = ink.getBoundingClientRect();
      return { id: st.id, editable: true, ink, rect: r, w: r.width, h: r.height, marks: st.o.marks, image: st.o.image, sizeK: st.o.pic ? 744 / Math.max(...st.o.pic) : 1 };
    },
    usedMarks: () => state.flatMap(s => s.o?.marks || []),
    onMarksChange(id, marks, liveOnly) {
      const i = state.findIndex(s => s.id === id);
      if (i < 0 || !state[i].o) return;
      schedulePaint(i);
      if (!liveOnly) onMarks?.(id, marks);
    },
  });

  function setZoom(z) {
    zoom = Math.max(.5, Math.min(3, Math.round(z * 100) / 100));
    const deck = q('.fpDeck');
    deck.style.setProperty('--z', zoom);
    deck.classList.toggle('zoomed', zoom > 1.01);
    const pct = q('.fpZoomPct'); if (pct) pct.textContent = Math.round(zoom * 100) + '%';
    if (view === 'swipe' && state[idx]?.o) { paintOne(idx); canva.drawOverlay(); }
  }
  function reindexCards() {
    cards.forEach((c, i) => {
      c.dataset.i = String(i);
      const st = state[i], it = items[i];
      let numChanged = false;
      if (st && !st.customNo) {
        const nextNo = String(i + 1);
        if (it) it.num = nextNo;
        if (st.o && st.o.no !== nextNo) { st.o.no = nextNo; numChanged = true; }
      }
      const v = st?.o ? valFor(st) : { fig: it?.num || String(i + 1), title: it?.title || '' };
      c.querySelector('figcaption b').textContent = `Figure ${v.fig || i + 1}`;
      c.querySelector('figcaption span').textContent = v.title || '';
      if (numChanged) paintOne(i);
    });
  }
  let secForm = '';
  function syncActive(scrollInto = false) {
    q('.fpDeck').dataset.view = view;
    if (view !== 'swipe' && zoom !== 1) { zoom = 1; q('.fpDeck').style.setProperty('--z', 1); q('.fpDeck').classList.remove('zoomed'); const pct = q('.fpZoomPct'); if (pct) pct.textContent = '100%'; }
    for (const b of el.querySelectorAll('.fpSeg [data-v]')) { const on = b.dataset.v === view; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    q('.fpCount').textContent = `${idx + 1} / ${items.length}`;
    for (const b of el.querySelectorAll('[data-nav="-1"]')) b.disabled = idx <= 0;
    for (const b of el.querySelectorAll('[data-nav="1"]')) b.disabled = idx >= items.length - 1;
    cards.forEach((c, i) => c.classList.toggle('active', i === idx));
    const st = state[idx], it = items[idx];
    q('.fpCurTag').textContent = `(Figure ${st.o?.no || it.num || idx + 1})`;
    if (document.activeElement !== q('#fpCurTitle')) q('#fpCurTitle').value = st.o ? st.o.title || '' : it.title || '';
    if (document.activeElement !== q('#fpCurNo')) q('#fpCurNo').value = st.o ? st.o.no ?? '' : it.num || String(idx + 1);
    const rb = q('[data-x=reframe]');
    if (rb) {
      if (st.kind === 'grid4') { rb.textContent = 'Edit photos'; rb.hidden = !onEditSlots; }
      else if (st.kind === 'photo' || st.kind === 'sec') { rb.hidden = true; }
      else if (st.kind === 'blank') { rb.textContent = 'Add view'; rb.hidden = !onReframe; }
      else { rb.textContent = st.kind === 'map' ? 'Move map' : 'Move view'; rb.hidden = !onReframe; }
    }
    const spEl = q('.fpSecPanel');
    if (spEl) {
      if (st.kind === 'sec' && st.secMeta && onSecUpdate) {
        const sm = st.secMeta;
        const opt = (list, curV) => list.map(([k, lbl]) => `<option value="${k}"${String(k) === String(curV) ? ' selected' : ''}>${lbl}</option>`).join('');
        spEl.classList.remove('hidden');
        const form = `<div class="fpSecGrid">
          <label><span>Page scale</span><select data-sec="S">${opt(sm.scales.map(v => [v, `1:${v.toLocaleString('en-CA')}`]), sm.S)}</select></label>
          <label><span>Heights</span><select data-sec="vex">${opt(sm.tall.map(v => [v, v === 1 ? 'True' : `${v} times`]), sm.vex)}</select></label>
          <label><span>Stations within</span><select data-sec="reach">${opt([5, 10, 25, 50, 100, 250].map(v => [v, `${v} m`]), sm.reach)}</select></label>
          <label class="fpSecChk"><input type="checkbox" data-sec="plan"${sm.plan ? ' checked' : ''}><span>Map above the section</span></label>
          ${sm.pipe ? `
            ${sm.cover ? `<label><span>Cover from</span><select data-sec="base">${opt([['lidar', sm.pubAll ? 'Public ground' : 'LiDAR ground'], ...(sm.cover.hasSurvey ? [['survey', 'Survey ground'], ['pipe', 'Survey pipe']] : [])], sm.cover.base)}</select></label>` : ''}
            <label><span>Diameter, mm</span><input type="number" data-sec="dia" min="0" max="3000" step="1" placeholder="Unknown" value="${sm.pipe.dia ? Math.round(sm.pipe.dia * 1000) : ''}"></label>
            ${sm.pipe.z ? `<label><span>Centreline is</span><select data-sec="ref">${opt([['centre', 'Pipe centre'], ['top', 'Top of pipe']], sm.pipe.ref)}</select></label>` : ''}
            <label><span>Mark cover under</span><select data-sec="low">${opt([[0, 'Off'], ...[.6, .8, .9, 1, 1.2, 1.5].map(v => [v, `${v} m`])], sm.low)}</select></label>
            ${sm.notes?.length ? `<ul class="fpSecNotes">${sm.notes.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
          ` : ''}
        </div>`;
        // The person can be in the next field already: it keeps the focus and what is typed
        const had = spEl.contains(document.activeElement) ? document.activeElement : null;
        if (form !== secForm) { spEl.innerHTML = secForm = form; const e = had?.dataset.sec && spEl.querySelector(`[data-sec=${had.dataset.sec}]`); if (e) { if (e.type === 'number') e.value = had.value; e.focus({ preventScroll: true }); } }
      } else { spEl.classList.add('hidden'); spEl.innerHTML = secForm = ''; }
    }
    const hrWrap = q('#fpHrdemWrap'), hrChk = q('#fpHrdem');
    if (hrWrap && hrChk) {
      const canHrdem = !!(onMapBg && st.kind === 'map' && st.o?.at?.land && ['hill', 'slope', 'chg'].includes(st.o?.at?.back));
      hrWrap.classList.toggle('hidden', !canHrdem);
      if (canHrdem) hrChk.checked = !!st.o.at.outsideBg;
    }
    q('.fpRail').classList.toggle('hidden', st.kind === 'grid4' || view === 'grid');
    if (scrollInto && (view === 'scroll' || view === 'grid')) cards[idx]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (view === 'swipe' && st.o) { ensureSmall(idx); if (st.dirty || !st.picRect) paintOne(idx); }
    canva.syncTarget();
  }
  // What is half done belongs to the figure it was started on, so it is kept before another one is the active one
  const goTo = (n, scrollInto = true) => { canva.settle(); idx = Math.max(0, Math.min(items.length - 1, n)); syncActive(scrollInto); };

  const shut = (skipBack = false) => {
    if (gone) return; gone = true; removeEventListener('keydown', key_, true);
    if (paintRaf) { cancelAnimationFrame(paintRaf); paintRaf = 0; }
    clearTimeout(sharedTimer);
    ro?.disconnect();
    canva.destroy();
    for (const st of state) { freeFlat(st.flat); st.o?.free?.(); }
    for (const c of el.querySelectorAll('canvas')) c.width = c.height = 0;
    el.remove(); if (!skipBack) back?.();
  };
  const key_ = e => {
    if (document.querySelector('.pxDlg')) return;                          // the PowerPoint window is on top and has its own keys
    if (e.key === 'Escape' && expMenu && !expMenu.classList.contains('hidden')) { e.preventDefault(); setExpOpen(false); e.stopImmediatePropagation(); return; }
    if (canva.editing && e.target.matches?.('.fpSay')) return;            // the text being typed takes its own keys
    if (e.target.closest?.('.fpTblDock')) return;                          // table dock handles its own Esc/Enter/Arrows/Tab
    if (canva.onKey(e)) { e.stopImmediatePropagation(); return; }
    if (e.key === 'Escape') { e.preventDefault(); shut(); e.stopImmediatePropagation(); return; }
    if (e.target.matches?.('#figPreview :is(input,textarea,select)')) { if (e.key === 'Enter' && !e.isComposing && e.target.matches('input[type=text],textarea')) { e.preventDefault(); el.focus({ preventScroll: true }); } e.stopImmediatePropagation(); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(idx - 1); e.stopImmediatePropagation(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); goTo(idx + 1); e.stopImmediatePropagation(); }
    else e.stopImmediatePropagation();
  };
  addEventListener('keydown', key_, true); el.addEventListener('keyup', e => e.stopPropagation());

  // Mouse wheel scrolling: Ctrl+Wheel zooms in Swipe; wheel scrolls in Scroll/Grid or flips pages in Swipe when unzoomed
  let wheelAt = 0;
  q('.fpDeck').addEventListener('wheel', e => {
    if (e.target.closest('.fpTblDock')) return;
    e.stopPropagation();
    const dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    if (view === 'swipe' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setZoom(zoom + (dy < 0 ? .2 : -.2)); return; }
    if (view === 'scroll' || view === 'grid' || (view === 'swipe' && zoom > 1.01)) {
      if (view !== 'swipe') { e.preventDefault(); q('.fpPages').scrollTop += dy; }
      return;
    }
    e.preventDefault(); if (drawing) return;
    const nowT = performance.now();
    if (nowT - wheelAt < 180 || Math.abs(dy) < 4) return;
    wheelAt = nowT;
    goTo(idx + (dy > 0 ? 1 : -1));
  }, { passive: false });

  // Grid view drag-to-reorder (Slide Sorter)
  let dragFrom = -1;
  q('.fpPages').addEventListener('dragstart', e => {
    if (view !== 'grid') { e.preventDefault(); return; }
    const card = e.target.closest('.fpCard'); if (!card) return;
    dragFrom = +card.dataset.i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragFrom));
  });
  q('.fpPages').addEventListener('dragover', e => {
    if (view !== 'grid' || dragFrom < 0) return;
    const card = e.target.closest('.fpCard'); if (!card) return;
    e.preventDefault();
    cards.forEach(c => c.classList.toggle('over', c === card && +c.dataset.i !== dragFrom));
  });
  q('.fpPages').addEventListener('drop', e => {
    if (view !== 'grid' || dragFrom < 0) return;
    const card = e.target.closest('.fpCard'); cards.forEach(c => c.classList.remove('over'));
    if (!card) { dragFrom = -1; return; }
    e.preventDefault();
    const to = +card.dataset.i, from = dragFrom; dragFrom = -1;
    if (from === to || from < 0 || to < 0) return; canva.settle();
    const [it] = items.splice(from, 1); items.splice(to, 0, it);
    const [st] = state.splice(from, 1); state.splice(to, 0, st);
    const [cd] = cards.splice(from, 1); cards.splice(to, 0, cd);
    const pagesEl = q('.fpPages'); cards.forEach(c => pagesEl.appendChild(c));
    onReorder?.(st.id, to);
    idx = to; reindexCards(); syncActive(false);
  });
  q('.fpPages').addEventListener('dragend', () => { dragFrom = -1; cards.forEach(c => c.classList.remove('over')); });

  // Pointer events for in-place Canva annotation on the active figure's .fpInk canvas
  let drawing = false, swX = null;
  q('.fpDeckBody').addEventListener('pointerdown', e => {
    const card = e.target.closest('.fpCard');
    if (card) { const ci = +card.dataset.i; if (ci !== idx) goTo(ci, false); }
    if (view === 'grid') return;
    if (e.target.classList.contains('fpInk')) {
      const st = state[idx];
      // Clicking an unmarked blank slide in Select mode opens Move view directly
      if (st?.kind === 'blank' && !st.o?.marks?.length && canva.tool === 'select' && onReframe && !e.button) {
        shut(true); onReframe(st.id); return;
      }
      if (canva.onDown(e)) { drawing = true; try { e.target.setPointerCapture(e.pointerId); } catch (err) {} }
      return;
    }
    if (view === 'swipe' && e.pointerType === 'touch' && !canva.busy && !e.target.closest('.fpPageWrap,.fpCard,button,.muRail,.muFly')) swX = e.clientX;
  });
  q('.fpDeckBody').addEventListener('pointermove', e => { if (drawing) canva.onMove(e); else canva.onHover(e); });
  const endDraw = e => {
    if (drawing) { drawing = false; canva.onUp(e); return; }
    if (swX !== null) { const dx = e.clientX - swX; swX = null; if (Math.abs(dx) > 48) goTo(idx + (dx < 0 ? 1 : -1)); }
  };
  q('.fpDeckBody').addEventListener('pointerup', endDraw);
  q('.fpDeckBody').addEventListener('pointercancel', endDraw);
  q('.fpPages').addEventListener('dblclick', e => {
    const card = e.target.closest('.fpCard');
    if (view === 'grid' && card) { idx = +card.dataset.i; view = 'swipe'; syncActive(true); paintAll(); return; }
    if (e.target.classList.contains('fpInk')) { canva.onDbl(e); return; }
    if (!card || view !== 'scroll' || canva.busy) return;
    idx = +card.dataset.i; view = 'swipe'; syncActive(true); paintAll();
  });
  q('.fpPages').addEventListener('contextmenu', e => { if (e.target.classList.contains('fpInk')) { e.preventDefault(); canva.onMenu(e); } });
  q('.fpPages').addEventListener('scroll', () => canva.drawOverlay(), { passive: true });

  let sharedTimer = 0;
  el.addEventListener('input', e => {
    const { f, c, cur } = e.target.dataset;
    if (cur) {
      const st = state[idx], v = e.target.value.replace(/\s*\n\s*/g, ' ');
      if (cur === 'title') { if (st.o) st.o.title = v; onTitle?.(st.id, v.trim()); schedulePaint(idx); }
      else if (cur === 'no') { st.customNo = !!v.trim(); if (st.o) st.o.no = v.trim(); onNo?.(st.id, v.trim()); q('.fpCurTag').textContent = `(Figure ${v.trim() || idx + 1})`; schedulePaint(idx); }
      return;
    }
    if (f && f !== 'mapMode') { shared[f] = e.target.value.replace(/\s*\n\s*/g, ' '); keepShared(); clearTimeout(sharedTimer); sharedTimer = setTimeout(paintAll, 80); }
    if (c) { shared[c] = e.target.checked; q('.fpMapMode')?.classList.toggle('hidden', !shared.map); keepShared(); if (shared.map) ensureSmall(idx); paintAll(); }
  });
  const logo = async (i, blob) => { logos[i] = await logoOf(blob); q(`[data-nologo="${i}"]`).hidden = false; paintAll(); };
  el.addEventListener('change', async e => {
    if (e.target.dataset?.f === 'mapMode') {
      shared.mapMode = e.target.value === 'lidar' ? 'lidar' : 'sat';
      keepShared();
      mapReqGen++;
      for (const st of state) { st.small = null; st.smallMode = ''; }
      if (shared.map) {
        ensureSmall(idx);
        if (view !== 'swipe') for (let i = 0; i < state.length; i++) if (i !== idx) ensureSmall(i);
      }
      paintAll();
      return;
    }
    if (e.target.id === 'fpHrdem' && onMapBg) {
      const st = state[idx], want = e.target.checked;
      e.target.disabled = true;
      say(want ? 'Loading HRDEM outside LiDAR…' : 'Removing HRDEM outside LiDAR…');
      try {
        canva.settle(); const nextO = await onMapBg(st.id, want);
        if (nextO && !gone) renew(st, nextO); else nextO?.free?.();
        say(`${items.length} figure${items.length === 1 ? '' : 's'} ready.`);
      } catch (err) { console.warn('HRDEM toggle', err); toast('Could not update background: ' + err.message, 4000); e.target.checked = !want; }
      finally { e.target.disabled = false; }
      return;
    }
    const sk = e.target.dataset?.sec;
    if (sk && onSecUpdate) {
      const st = state[idx], val = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      say('Updating section…');
      try {
        canva.settle(); const res = await onSecUpdate(st.id, { [sk]: val });
        if (res && !gone) { st.secMeta = res.secMeta; renew(st, res.o); } else res?.o.free?.();
        say(`${items.length} figure${items.length === 1 ? '' : 's'} ready.`);
      } catch (err) { console.warn('Section update', err); toast('Could not update section: ' + err.message, 4000); }
      return;
    }
    const i = e.target.dataset.logo, f = e.target.files?.[0]; if (!i || !f) return; e.target.value = '';
    try { await logo(+i, f); await kv.keep('sheetLogo' + i, f); } catch (err) { toast('Could not use that logo: ' + err.message, 4000); }
  });
  // A figure that was made again: the person can be at another one by now
  function renew(st, o) {
    st.o?.free?.(); st.o = o; const i = state.indexOf(st); if (i < 0) { o.free?.(); return; }
    paintOne(i); if (i === idx) { canva.resetSelection(); syncActive(false); }
  }
  async function doDuplicate(atIdx) {
    if (!onDuplicate || !state[atIdx]) return; canva.settle();
    const res = await onDuplicate(state[atIdx].id); if (!res || gone) return;
    const { item: it, at } = res, ins = Math.min(items.length, at);
    items.splice(ins, 0, it);
    const st = { id: it.id, kind: it.kind || '', customNo: !!it.customNo, secMeta: it.secMeta || null, load: it.load, o: null, flat: null, small: null, picRect: null, err: '' };
    state.splice(ins, 0, st);
    const tmp = document.createElement('div'); tmp.innerHTML = cardHtml(it, ins);
    const cd = tmp.firstElementChild;
    const pagesEl = q('.fpPages');
    if (cards[ins]) pagesEl.insertBefore(cd, cards[ins]); else pagesEl.appendChild(cd);
    cards.splice(ins, 0, cd);
    st.o = await st.load();
    if (st.o.slots) st.flat = await flatOf(st.o);
    idx = ins; reindexCards(); paintOne(ins); syncActive(true);
    toast?.('Duplicated figure.', 2000);
  }
  function doDelete(atIdx) {
    if (!onDelete || !state[atIdx]) return; canva.settle();
    const [st] = state.splice(atIdx, 1);
    items.splice(atIdx, 1);
    const [cd] = cards.splice(atIdx, 1);
    cd.remove(); freeFlat(st.flat); st.o?.free?.();
    onDelete(st.id);
    if (!items.length) { shut(); return; }
    if (atIdx < idx) idx--; idx = Math.min(idx, items.length - 1);
    reindexCards(); syncActive(false);
    toast?.('Deleted figure.', 2000);
  }
  async function exportPng() {
    const st = state[idx], card = cards[idx]; if (!st?.o || !card) return; canva.settle(); paintOne(idx, true);
    const cv = card.querySelector('.fpPageCv'); if (!cv) return;
    const wait = new Promise(ok => cv.toBlob(ok, 'image/png')); if (st.o.blank) paintOne(idx); const blob = await wait;
    if (!blob) return toast?.('Could not export PNG.', 3000);
    const name = fileName(`Figure ${st.o.no || idx + 1}${st.o.title ? ' ' + st.o.title : ''}`).replace(/\.pdf$/i, '.png');
    (await import('./export-run.js?v=2')).saveBlob(blob, name);
    toast?.(`Saved ${name}`, 2800);
  }
  const expMenu = q('.fpExpMenu'), expBtn = q('.fpExpBtn');
  const setExpOpen = v => { if (!expMenu) return; expMenu.classList.toggle('hidden', !v); expBtn?.setAttribute('aria-expanded', v ? 'true' : 'false'); };
  async function savePdf() {
    if (busy) return; busy = true; if (expBtn) expBtn.disabled = true;
    try {
      const name = fileName(shared.project ? `${shared.project} figures` : 'Figures'), d = new Pdf(name.slice(0, -4));
      for (let i = 0; i < state.length; i++) {
        say(`Making page ${i + 1} of ${state.length}…`);
        const st = state[i];
        if (!st.o) st.o = await st.load();
        const flat = await flatOf(st.o);
        if (st.o.map && shared.map && (!st.small || st.smallMode !== shared.mapMode)) { st.small = await locate(st.o.map, 620, shared.mapMode).catch(() => null); st.smallMode = shared.mapMode; }
        await toPdf(d, parts(withMargin(st.o), valFor(st), st.small, logos, flat), flat, st.small, logos);
        freeFlat(flat);
      }
      (await import('./export-run.js?v=2')).saveBlob(await d.build(), name);
      toast(`Saved ${name}`, 4000); say(`${items.length} figure${items.length === 1 ? '' : 's'} ready.`);
    } catch (err) { console.error(err); toast('Could not save the PDF: ' + err.message, 6000); say('Could not save the PDF.'); }
    finally { busy = false; if (expBtn) expBtn.disabled = false; el.focus({ preventScroll: true }); }
  }
  el.addEventListener('click', async e => {
    if (!e.target.closest('.fpExpWrap')) setExpOpen(false);
    const b = e.target.closest('button');
    if (b) {
      const { x, v, nav, nologo, z, gact } = b.dataset;
      if (gact) {
        e.stopPropagation();
        const card = b.closest('.fpCard'); if (!card) return;
        const ci = +card.dataset.i;
        if (gact === 'dup') return doDuplicate(ci);
        if (gact === 'del') return doDelete(ci);
      }
      if (z !== undefined) { setZoom(+z === 0 ? 1 : zoom + +z); return; }
      if (x === 'expmenu') { setExpOpen(expMenu?.classList.contains('hidden')); return; }
      if (x === 'pdf') { setExpOpen(false); return savePdf(); }
      if (x === 'back') return shut();
      if (x === 'reframe') { const st = state[idx]; shut(true); if (st.kind === 'grid4') onEditSlots?.(st.id); else onReframe?.(st.id); return; }
      if (x === 'png') { setExpOpen(false); return exportPng(); }
      if (x === 'dupfig') return doDuplicate(idx);
      if (x === 'newfig' && onAddBlank) {
        canva.settle(); const it = await onAddBlank(); if (!it) return;
        const ni = items.length;
        items.push(it);
        const st = { id: it.id, kind: it.kind || 'blank', customNo: false, secMeta: null, load: it.load, o: null, flat: null, small: null, picRect: null, err: '' };
        state.push(st);
        q('.fpPages').insertAdjacentHTML('beforeend', cardHtml(it, ni));
        cards.push(q(`.fpCard[data-i="${ni}"]`));
        st.o = await st.load();
        if (view === 'grid') view = 'swipe';
        idx = ni; syncActive(true); paintOne(ni);
        say(`Added blank Figure ${it.num}. Click the page or Add view to capture a map or 3D scene.`);
        return;
      }
      if (x === 'photos') { shut(true); onAddPhotos?.(); return; }
      if (x === 'pptx') { setExpOpen(false); onPptx?.(); return; }
      if (v && b.closest('.fpSeg')) { view = v; syncActive(false); paintAll(); return; }
      if (nav) { goTo(idx + +nav); return; }
      if (nologo) { logos[+nologo] = null; b.hidden = true; kv.del('sheetLogo' + nologo); paintAll(); return; }
    }
    const card = e.target.closest('.fpCard');
    if (card && !e.target.classList.contains('fpInk')) { const ci = +card.dataset.i; if (ci !== idx) goTo(ci, false); }
  });

  q('form').onsubmit = e => { e.preventDefault(); savePdf(); };

  let sharp = 0; const ro = new ResizeObserver(() => { if (gone) return; sizeDeck(); canva.drawOverlay(); clearTimeout(sharp); sharp = setTimeout(() => { if (!gone) paintAll(); }, 200); });
  ro.observe(q('.fpPages')); ro.observe(deckBar); sizeDeck();
  syncActive(false); el.focus({ preventScroll: true });
  for (const i of [0, 1]) kv.get('sheetLogo' + i).then(b => b instanceof Blob && logo(i, b)).catch(() => {});
  say(`Rendering ${items.length} figure${items.length === 1 ? '' : 's'}…`);
  // The figure on the screen first, then those after it, then those before it. In Swipe a page is drawn when it is turned to
  for (;;) {
    const need = s => !s.o && !s.err, st = state.slice(idx).find(need) || state.find(need); if (gone || !st) break;
    try {
      const o = await st.load(); if (gone) { o.free?.(); return; } if (st.o) { o.free?.(); continue; }
      if (o.slots) st.flat = await flatOf(o);
      if (gone) { freeFlat(st.flat); o.free?.(); return; }
      st.o = o; const i = state.indexOf(st); if (i < 0) { freeFlat(st.flat); o.free?.(); continue; }
      if (view === 'swipe' && i !== idx) st.dirty = true; else paintOne(i);
      if (i === idx) syncActive(false);
      if (o.map && shared.map) ensureSmall(i);
    } catch (err) { st.err = err.message; console.warn('Preview figure', st.id, err); if (st === state[idx]) toast(`The picture of this figure cannot be read.${['photo', 'sec', 'grid4'].includes(st.kind) ? '' : ' Move its view and freeze it again: its marks are still there.'}`, 6000); }
  }
  if (!gone) say(`${items.length} figure${items.length === 1 ? '' : 's'}. Draw directly on the figure, scroll or swipe, then Save PDF.`);
}

export const paperForm = (page, id) => `<div class="wide"><label for="${id}Paper">Paper</label><select id="${id}Paper" data-p="paper">${Object.entries(PAPERS).filter(([k]) => k !== 'slide').map(([k, p]) => `<option value="${k}"${k === page.paper ? ' selected' : ''}>${p[0]}</option>`).join('')}</select></div>`;
