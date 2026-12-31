import { textW, wrap } from './geopdf.js?v=5';

// ======================================================================
//  FIGURES IN POWERPOINT: fills a template of the person's own, one figure a slide. Loaded on first use.
//  The pattern is a slide with one large picture and its caption: a text box in the title block, or a "Figure a." label on the
//  picture. Where a slide holds several labelled pictures, the figure takes the room of all of them. Everything else of the
//  template stays: masters, layouts, logos, fonts. The template file itself is never changed.
//  readDeck(blob, JSZip) → { W, H, patterns, fields } · fillDeck(blob, JSZip, { pattern, fields, keep, figures }) → Blob
//  A figure is a function that gives { title, no, bytes: JPEG, w, h, draw(pen, frame, width of the picture), map: JPEG }
//  Sizes are in EMU here (914400 an inch, 12700 a point); the pen takes points on the slide.
// ======================================================================
const NS = { a: 'http://schemas.openxmlformats.org/drawingml/2006/main', p: 'http://schemas.openxmlformats.org/presentationml/2006/main', r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', rel: 'http://schemas.openxmlformats.org/package/2006/relationships', ct: 'http://schemas.openxmlformats.org/package/2006/content-types' };
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/', IN = 914400, PT = 12700, PRES = 'ppt/presentation.xml', LABEL = /^\s*(figure|fig\.?|photo|plate)\s+([a-z]{1,2}|\d{1,3})\s*[.:]?/i, SHAPES = new Set(['sp', 'pic', 'cxnSp', 'grpSp', 'graphicFrame', 'contentPart', 'AlternateContent']);
const xml = s => { const d = new DOMParser().parseFromString(s, 'application/xml'); if (d.getElementsByTagName('parsererror').length) throw new Error('a part of the file is damaged'); return d; };
const flat = d => { const s = new XMLSerializer().serializeToString(d); return s.startsWith('<?xml') ? s : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' + s; };
const all = (n, k, t) => [...n.getElementsByTagNameNS(NS[k], t)], kid = (n, t) => n && [...n.children].find(c => c.localName === t), esc = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const relsOf = p => p.replace(/([^/]+)$/, '_rels/$1.rels'), join = (base, t) => { if (t.startsWith('/')) return t.slice(1); const l = base.split('/').slice(0, -1); for (const x of t.split('/')) if (x === '..') l.pop(); else if (x !== '.') l.push(x); return l.join('/'); };
const relList = d => all(d, 'rel', 'Relationship'), relOf = (part, id) => relList(part.rels).find(r => r.getAttribute('Id') === id);
function addRel(d, type, target) { const id = 'rId' + (Math.max(0, ...relList(d).map(r => +r.getAttribute('Id').replace(/\D/g, '') || 0)) + 1), e = d.createElementNS(NS.rel, 'Relationship'); e.setAttribute('Id', id); e.setAttribute('Type', REL + type); e.setAttribute('Target', target); d.documentElement.append(e); return id; }
async function part(zip, path) { const f = zip.file(path), r = zip.file(relsOf(path)); if (!f) throw new Error('a slide is missing in the file'); return { path, doc: xml(await f.async('string')), rels: xml(r ? await r.async('string') : `<Relationships xmlns="${NS.rel}"/>`) }; }
const linked = (p, type) => { const r = relList(p.rels).find(r => r.getAttribute('Type').endsWith('/' + type)); return r && join(p.path, r.getAttribute('Target')); };
async function openDeck(blob, JSZip) {
  let zip; try { zip = await JSZip.loadAsync(blob); } catch (e) { throw new Error('this is not a PowerPoint file (.pptx or .potx)'); } if (!zip.file(PRES)) throw new Error('this is not a PowerPoint file (.pptx or .potx)');
  const pres = await part(zip, PRES), size = all(pres.doc, 'p', 'sldSz')[0], ids = all(pres.doc, 'p', 'sldId'); if (!size || !ids.length) throw new Error('it has no slides. It needs one slide with a large picture on it');
  const slides = []; for (const el of ids) { const r = relOf(pres, el.getAttributeNS(NS.r, 'id')); if (r) slides.push(Object.assign(await part(zip, join(PRES, r.getAttribute('Target'))), { el, rid: r.getAttribute('Id') })); }
  return { zip, pres, slides, W: +size.getAttribute('cx'), H: +size.getAttribute('cy') };
}

// ---- where things are ----
const own = el => { const x = el.localName === 'graphicFrame' ? kid(el, 'xfrm') : all(kid(el, 'spPr') || el.ownerDocument.createElement('x'), 'a', 'xfrm')[0], o = x && kid(x, 'off'), e = x && kid(x, 'ext'); return o && e ? { x: +o.getAttribute('x'), y: +o.getAttribute('y'), w: +e.getAttribute('cx'), h: +e.getAttribute('cy') } : null; };
const hold = el => all(el, 'p', 'ph')[0];
function place(el, layout) {                                                   // a placeholder without a place of its own has the one of its layout
  const b = own(el), h = !b && layout && hold(el); if (!h) return b;
  for (const l of all(layout.doc, 'p', 'sp').concat(all(layout.doc, 'p', 'pic'))) { const k = hold(l); if (k && (h.getAttribute('idx') ? k.getAttribute('idx') === h.getAttribute('idx') : (k.getAttribute('type') || '') === (h.getAttribute('type') || ''))) return own(l); } return null;
}
const lines = el => { const t = kid(el, 'txBody'); return t ? [...t.children].filter(c => c.localName === 'p').map(p => [...p.children].map(c => c.localName === 'br' ? '\n' : c.localName === 'r' || c.localName === 'fld' ? kid(c, 't')?.textContent || '' : '').join('')) : []; };
const said = el => lines(el).join('\n').trim();
// What a slide offers for a figure, or null
function pattern(s, layout, W, H) {
  const L = [...all(s.doc, 'p', 'spTree')[0].children].filter(e => SHAPES.has(e.localName)).map(el => ({ el, b: place(el, layout), t: said(el) })).filter(o => o.b), inside = (p, b) => p.x >= b.x - 60000 && p.x <= b.x + b.w && p.y >= b.y - 60000 && p.y <= b.y + b.h;
  const pics = L.filter(o => o.el.localName === 'pic' || o.el.localName === 'graphicFrame' || hold(o.el)?.getAttribute('type') === 'pic').sort((a, b) => b.b.w * b.b.h - a.b.w * a.b.h), texts = L.filter(o => o.el.localName === 'sp' && !pics.includes(o));
  let main = pics[0], frame = main?.b; const tags = texts.filter(o => LABEL.test(o.t)).map(o => ({ ...o, pic: pics.find(p => inside(o.b, p.b)) })).filter(o => o.pic); if (!main) return null;
  let label = tags.find(o => o.pic === main) || null;
  if (frame.w * frame.h < .33 * W * H) {
    if (!tags.length) return null; label = [...tags].sort((a, b) => a.b.y + a.b.x / 4 - b.b.y - b.b.x / 4)[0]; main = label.pic; const l = tags.map(o => o.pic.b), x = Math.min(...l.map(b => b.x)), y = Math.min(...l.map(b => b.y)); frame = { x, y, w: Math.max(...l.map(b => b.x + b.w)) - x, h: Math.max(...l.map(b => b.y + b.h)) - y }; if (frame.w * frame.h < .2 * W * H) return null;
  }
  const foot = frame.y + frame.h - .02 * H, low = texts.filter(o => o.b.y >= foot && o.b.y < H && o.b.x < W), count = low.find(o => /^\d{1,3}[a-z]?$/i.test(o.t)) || null;
  const cap = low.filter(o => o !== count && (o.t || hold(o.el)) && o.b.w > .2 * W).sort((a, b) => b.b.w * b.b.h - a.b.w * a.b.h)[0] || (label ? null : texts.find(o => /itle$/.test(hold(o.el)?.getAttribute('type') || ''))) || null;
  if (cap) label = tags.some(o => o.pic === main) ? label : null; return { main, frame, label, cap, count, foot, few: tags.length };
}

// ---- the title block of the masters: "DRAWN BY:" and the text that stands beside it ----
function fieldsOf(parts) {
  const out = []; for (const p of parts) {
    const L = []; (function walk(n, tf) { for (const el of n.children) { if (el.localName === 'grpSp') { const x = all(kid(el, 'grpSpPr') || el, 'a', 'xfrm')[0], g = k => x && kid(x, k), n2 = (e, a) => +e.getAttribute(a); if (g('off') && g('ext') && g('chOff') && g('chExt')) { const kx = n2(g('ext'), 'cx') / (n2(g('chExt'), 'cx') || 1), ky = n2(g('ext'), 'cy') / (n2(g('chExt'), 'cy') || 1); walk(el, b => tf({ x: n2(g('off'), 'x') + (b.x - n2(g('chOff'), 'x')) * kx, y: n2(g('off'), 'y') + (b.y - n2(g('chOff'), 'y')) * ky, w: b.w * kx, h: b.h * ky })); } } else if (el.localName === 'sp' && !hold(el)) { const b = own(el), t = said(el); if (b && t) L.push({ el, b: tf(b), t }); } } })(all(p.doc, 'p', 'spTree')[0], b => b);
    const tags = L.filter(o => /^[A-Z][A-Z0-9 .'’/&()#-]*:$/.test(o.t.replace(/\s+/g, ' '))); if (tags.length < 2) continue; const best = new Map();
    for (const v of L) { if (tags.includes(v) || all(v.el, 'a', 'fld').length) continue; let to = null, near = Infinity; for (const l of tags) { const dy = (v.b.y - l.b.y) / IN, dx = (v.b.x - l.b.x) / IN; if (dy < -.12 || dy > .3 || dx < -.12 || dx > 3.5) continue; const s = Math.abs(dy) * 3 + Math.max(dx, 0) * .5; if (s < near) { near = s; to = l; } } if (to && !(best.get(to)?.near <= near)) best.set(to, { v, near }); }
    for (const l of tags) if (best.has(l)) out.push({ part: p, name: l.t.replace(/:$/, '').replace(/\s+/g, ' '), el: best.get(l).v.el, value: lines(best.get(l).v.el).join('\n'), y: l.b.y, x: l.b.x });
  }
  return out.sort((a, b) => Math.round(a.y / IN * 5) - Math.round(b.y / IN * 5) || a.x - b.x);
}
async function around(deck, s) { const l = linked(s, 'slideLayout'), layout = l && await part(deck.zip, l), m = layout && linked(layout, 'slideMaster'); return { layout, parts: [layout, m && await part(deck.zip, m)].filter(Boolean) }; }

export async function readDeck(blob, JSZip) {
  const deck = await openDeck(blob, JSZip), { W, H, slides } = deck, patterns = [];
  for (const [i, s] of slides.entries()) { const a = await around(deck, s), p = pattern(s, a.layout, W, H); if (p) patterns.push({ slide: i, frame: [p.frame.x, p.frame.y, p.frame.w, p.frame.h].map(v => v / PT), caption: p.cap ? 'the caption box' : p.label ? 'the label on the picture' : '', say: (p.cap || p.label)?.t.replace(/\s+/g, ' ').slice(0, 60) || '', score: (p.cap ? 4 : 0) + (p.label && p.few < 2 ? 2 : 0) + (p.few < 2 ? 1 : 0), fields: fieldsOf(a.parts).map(f => ({ name: f.name, value: f.value })) }); }
  if (!patterns.length) throw new Error('it needs one slide with a large picture, and a caption below it or a “Figure a.” label on it');
  return { W: W / PT, H: H / PT, slides: slides.length, patterns, best: patterns.reduce((b, p, i) => p.score > patterns[b].score ? i : b, 0) };
}

// ---- text that keeps the look it has ----
function write(el, text, size) {
  const tx = kid(el, 'txBody'), doc = el.ownerDocument, ps = [...tx.children].filter(c => c.localName === 'p'), like = (ps.find(p => kid(p, 'r')) || ps[0]).cloneNode(true); ps.forEach(p => p.remove());
  for (const t of text.replace(/\r/g, '').split('\n')) {
    const p = like.cloneNode(true); let r = kid(p, 'r'); for (const c of [...p.children]) if (c !== r && ['r', 'fld', 'br'].includes(c.localName)) c.remove();
    if (!r) { r = doc.createElementNS(NS.a, 'a:r'); const end = kid(p, 'endParaRPr'); if (end) { const q = doc.createElementNS(NS.a, 'a:rPr'); for (const a of end.attributes) q.setAttribute(a.name, a.value); q.append(...[...end.children].map(c => c.cloneNode(true))); r.append(q); } r.append(doc.createElementNS(NS.a, 'a:t')); p.insertBefore(r, end || null); }
    kid(r, 't').textContent = t; tx.append(p);
  }
  if (size) for (const q of [...all(tx, 'a', 'rPr'), ...all(tx, 'a', 'endParaRPr')]) q.setAttribute('sz', Math.round(size * 100));
}
const sizeOf = el => +(all(el, 'a', 'rPr')[0] || all(el, 'a', 'endParaRPr')[0])?.getAttribute('sz') / 100 || 0, isBold = el => all(el, 'a', 'rPr')[0]?.getAttribute('b') === '1';
function put(el, b) {                                                          // a new place; a shape without one gets it
  const doc = el.ownerDocument, sp = kid(el, 'spPr'); let x = all(sp, 'a', 'xfrm')[0]; if (!x) { x = doc.createElementNS(NS.a, 'a:xfrm'); x.append(doc.createElementNS(NS.a, 'a:off'), doc.createElementNS(NS.a, 'a:ext')); sp.prepend(x); }
  for (const a of ['rot', 'flipH', 'flipV']) x.removeAttribute(a); for (const [k, v] of [['x', b.x], ['y', b.y]]) kid(x, 'off').setAttribute(k, Math.round(v)); for (const [k, v] of [['cx', b.w], ['cy', b.h]]) kid(x, 'ext').setAttribute(k, Math.round(v));
}

// ---- a pen that makes shapes, so that the legend and the scale bar can be edited in PowerPoint ----
const picXml = (id, name, descr, rid, b) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${esc(name)}" descr="${esc(descr)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round(b.x)}" y="${Math.round(b.y)}"/><a:ext cx="${Math.round(b.w)}" cy="${Math.round(b.h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
function shapePen(next, pics) {
  const out = [], box = [Infinity, Infinity, -Infinity, -Infinity], e = v => Math.round(v * PT), hex = c => c.replace('#', '').toUpperCase().padStart(6, '0'), grow = (x, y, w, h) => { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x + w); box[3] = Math.max(box[3], y + h); return `<a:xfrm><a:off x="${e(x)}" y="${e(y)}"/><a:ext cx="${e(w)}" cy="${e(h)}"/></a:xfrm>`; };
  const look = o => `${o.fill ? `<a:solidFill><a:srgbClr val="${hex(o.fill)}"/></a:solidFill>` : '<a:noFill/>'}${o.stroke ? `<a:ln w="${e(o.lw || .6)}" cap="rnd"><a:solidFill><a:srgbClr val="${hex(o.stroke)}"/></a:solidFill><a:round/></a:ln>` : '<a:ln><a:noFill/></a:ln>'}`;
  const shape = (name, geo, o, body = '', tag = '') => { const id = next(); out.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name} ${id}"/><p:cNvSpPr${tag}/><p:nvPr/></p:nvSpPr><p:spPr>${geo}${look(o)}</p:spPr>${body || '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-CA"/></a:p></p:txBody>'}</p:sp>`); };
  return {
    out, box, rect: (x, y, w, h, o) => shape('Box', grow(x, y, w, h) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', o), circle: (x, y, r, o) => shape('Circle', grow(x - r, y - r, 2 * r, 2 * r) + '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>', o),
    poly(l, o) { const P = l.flat(), x = Math.min(...P.map(p => p[0])), y = Math.min(...P.map(p => p[1])), w = Math.max(...P.map(p => p[0])) - x, h = Math.max(...P.map(p => p[1])) - y; shape('Line', `${grow(x, y, w, h)}<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${e(w)}" h="${e(h)}">${l.map(p => p.map(([a, b], i) => `<a:${i ? 'lnTo' : 'moveTo'}><a:pt x="${e(a - x)}" y="${e(b - y)}"/></a:${i ? 'lnTo' : 'moveTo'}>`).join('') + (o.close ? '<a:close/>' : '')).join('')}</a:path></a:pathLst></a:custGeom>`, o); },
    text(x, y, t, o = {}) { const s = o.size || 8, w = textW(t, s, o.bold) * 1.04 + 2, a = o.align || 'left', X = a === 'center' ? x - w / 2 : a === 'right' ? x - w : x; shape('Text', grow(X, y - s * .93, w, s * 1.2) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', {}, `<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="${{ center: 'ctr', right: 'r' }[a] || 'l'}"/><a:r><a:rPr lang="en-CA" sz="${Math.round(s * 100)}"${o.bold ? ' b="1"' : ''}><a:solidFill><a:srgbClr val="${hex(o.color || '#111111')}"/></a:solidFill><a:latin typeface="Arial"/><a:cs typeface="Arial"/></a:rPr><a:t>${esc(t)}</a:t></a:r></a:p></p:txBody>`, ' txBox="1"'); },
    pic(n, x, y, w, h) { if (!pics[n]) return; grow(x, y, w, h); out.push(picXml(next(), 'Location map', 'Location map', pics[n], { x: e(x), y: e(y), w: e(w), h: e(h) })); },
    group() { if (!out.length) return ''; const at = `x="${e(box[0])}" y="${e(box[1])}"`, ext = `cx="${e(box[2] - box[0])}" cy="${e(box[3] - box[1])}"`; return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${next()}" name="Legend and scale"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off ${at}/><a:ext ${ext}/><a:chOff ${at}/><a:chExt ${ext}/></a:xfrm></p:grpSpPr>${out.join('')}</p:grpSp>`; },
  };
}
const letter = n => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(97 + (n - 1) % 26) + s; return s; };

// ---- fill ----
export async function fillDeck(blob, JSZip, { pattern: slide, fields = null, keep = false, figures, step }) {
  const deck = await openDeck(blob, JSZip), { zip, pres, slides, W, H } = deck, model = slides[slide], home = await around(deck, model), types = xml(await zip.file('[Content_Types].xml').async('string')), body = flat(model.doc), links = flat(model.rels);
  const had = zip.file(/^ppt\/slides\/slide\d+\.xml$/).map(f => +f.name.match(/(\d+)\.xml$/)[1]); let num = Math.max(0, ...had), top = Math.max(255, ...[...pres.doc.getElementsByTagName('*')].filter(e => e.localName === 'sldId').map(e => +e.getAttribute('id') || 0)), pic = 0; const lists = [...pres.doc.getElementsByTagName('*')].filter(e => e.localName === 'sldId' && e.getAttribute('id') === model.el.getAttribute('id')).map(e => ({ into: e.parentNode, like: e }));
  const type = (path, t) => { const o = types.createElementNS(NS.ct, 'Override'); o.setAttribute('PartName', '/' + path); o.setAttribute('ContentType', t); types.documentElement.append(o); };
  const media = (s, bytes) => { let path; do path = `ppt/media/figure${++pic}.jpg`; while (zip.file(path)); zip.file(path, bytes, { compression: 'STORE', createFolders: false }); return addRel(s.rels, 'image', '../media/' + path.split('/').pop()); };
  let n = 0; for (const make of figures) {
    step?.(n + 1, figures.length); const f = await make(), s = { path: `ppt/slides/slide${++num}.xml`, doc: xml(body), rels: xml(links) }, p = pattern(s, home.layout, W, H), tree = all(s.doc, 'p', 'spTree')[0]; n++;
    // The picture, the caption, and what stands in the title block of the slide stay. The drawings of the example go.
    const stay = new Set([p.cap, p.count, p.label && !p.cap ? p.label : null].filter(Boolean).map(o => o.el)); for (const el of [...tree.children]) if (SHAPES.has(el.localName) && el !== p.main.el && !stay.has(el)) { const b = place(el, home.layout); if (!(b && el.localName !== 'cxnSp' && b.y >= p.frame.y + p.frame.h - 20000 && b.y < H && b.x < W && b.x >= 0 && !(hold(el) && !said(el)))) el.remove(); }
    let id = Math.max(1, ...all(s.doc, 'p', 'cNvPr').map(e => +e.getAttribute('id') || 0)); const next = () => ++id, k = Math.min(p.frame.w / f.w, p.frame.h / f.h), b = { w: f.w * k, h: f.h * k }; b.x = p.frame.x + (p.frame.w - b.w) / 2; b.y = p.frame.y + (p.frame.h - b.h) / 2;
    const wrapd = x => [...s.doc.importNode(xml(`<x xmlns:p="${NS.p}" xmlns:a="${NS.a}" xmlns:r="${NS.r}">${x}</x>`).documentElement, true).children], rid = media(s, f.bytes), about = `Figure ${f.no}. ${f.title}`; let el = p.main.el;
    if (el.localName === 'pic') { const blip = all(el, 'a', 'blip')[0], fill = blip.parentNode; blip.removeAttributeNS(NS.r, 'link'); blip.setAttributeNS(NS.r, 'r:embed', rid); blip.replaceChildren(); kid(fill, 'srcRect')?.remove(); put(el, b); const c = all(el, 'p', 'cNvPr')[0]; c.setAttribute('descr', about); c.removeAttribute('title'); kid(c, 'hlinkClick')?.remove(); all(el, 'p', 'videoFile').concat(all(el, 'a', 'videoFile')).forEach(v => v.remove()); }
    else { const [q] = wrapd(picXml(next(), 'Figure', about, rid, b)); el.replaceWith(q); el = q; }
    const pen = shapePen(next, { map: f.map && media(s, f.map) }); f.draw?.(pen, { x: p.frame.x / PT, y: p.frame.y / PT, w: p.frame.w / PT, h: p.frame.h / PT }, b.w / PT); const g = pen.group(); if (g) el.after(...wrapd(g));
    if (p.cap) {
      const t = /[a-z]/.test(p.cap.t) || !p.cap.t ? f.title : f.title.toUpperCase(), z = sizeOf(p.cap.el), bold = isBold(p.cap.el), m = LABEL.exec(p.cap.t), full = m ? `${t === f.title ? m[1] : m[1].toUpperCase()} ${/\d/.test(m[2]) ? f.no : letter(n)}. ${t}` : t; let size = z; if (z) while (size > 7.5 && wrap(full, size, bold, p.cap.b.w / PT - 16, 9).length > Math.max(2, Math.floor((p.cap.b.h / PT - 7) / (z * 1.2)))) size -= .5; write(p.cap.el, full, size < z ? size : 0);
    }
    if (p.label && !p.cap) {
      const m = LABEL.exec(p.label.t), t = `${m[1]} ${/\d/.test(m[2]) ? f.no : m[2] === m[2].toUpperCase() ? letter(n).toUpperCase() : letter(n)}.${f.title ? ' ' + f.title : ''}`, z = sizeOf(p.label.el) || 8, bold = isBold(p.label.el), dx = Math.max(0, p.label.b.x - p.label.pic.b.x), dy = Math.max(0, p.label.b.y - p.label.pic.b.y), most = p.frame.w * .6, w = Math.min(most, (textW(t, z, bold) * 1.06 + 16) * PT), rows = wrap(t, z, bold, w / PT - 14.4, 6).length; write(p.label.el, t); put(p.label.el, { x: p.frame.x + dx, y: p.frame.y + dy, w, h: Math.max(p.label.b.h, (rows * z * 1.2 + 7.2) * PT) }); tree.append(p.label.el);
    }
    if (p.count) write(p.count.el, String(f.no)); for (const t of all(s.doc, 'p', 'timing')) t.remove();
    const used = flat(s.doc); for (const r of relList(s.rels)) if (!r.getAttribute('Type').endsWith('/slideLayout') && !used.includes(`"${r.getAttribute('Id')}"`)) r.remove();
    zip.file(s.path, flat(s.doc), { createFolders: false }); zip.file(relsOf(s.path), flat(s.rels), { createFolders: false }); type(s.path, 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml');
    const to = addRel(pres.rels, 'slide', s.path.slice(4)), no = ++top; for (const l of lists) { const e = l.like.cloneNode(false); e.setAttribute('id', no); if (e.hasAttributeNS(NS.r, 'id')) e.setAttributeNS(NS.r, 'r:id', to); l.into.append(e); }
  }
  if (!keep) { const ids = new Set(slides.map(s => s.el.getAttribute('id'))); for (const e of [...pres.doc.getElementsByTagName('*')]) if (e.localName === 'sldId' && ids.has(e.getAttribute('id'))) e.remove(); for (const s of slides) relOf(pres, s.rid)?.remove(); all(pres.doc, 'p', 'custShowLst').forEach(e => e.remove()); }
  if (fields) { const F = fieldsOf(home.parts), done = new Set(); fields.forEach((v, i) => { if (F[i] && v !== F[i].value) { write(F[i].el, v); done.add(F[i].part); } }); for (const p of done) zip.file(p.path, flat(p.doc), { createFolders: false }); }
  zip.file(PRES, flat(pres.doc), { createFolders: false }); zip.file(relsOf(PRES), flat(pres.rels), { createFolders: false });
  // Parts that nothing leads to any more: the example slides, their notes, charts and pictures
  const seen = new Set(['[Content_Types].xml']), root = zip.file('_rels/.rels'), follow = async (path, base) => { const r = zip.file(path); if (!r) return; seen.add(path); for (const e of relList(xml(await r.async('string')))) { if (e.getAttribute('TargetMode') === 'External') continue; const t = join(base, decodeURI(e.getAttribute('Target').split('#')[0])); if (t && !seen.has(t)) { seen.add(t); await follow(relsOf(t), t); } } }; if (root) await follow('_rels/.rels', '');
  if (!keep) { zip.forEach((path, f) => { if (!f.dir && !seen.has(path)) zip.remove(path); }); for (const o of all(types, 'ct', 'Override')) if (!zip.file(o.getAttribute('PartName').slice(1))) o.remove(); }
  if (!all(types, 'ct', 'Default').some(d => d.getAttribute('Extension').toLowerCase() === 'jpg')) { const d = types.createElementNS(NS.ct, 'Default'); d.setAttribute('Extension', 'jpg'); d.setAttribute('ContentType', 'image/jpeg'); types.documentElement.prepend(d); }
  for (const o of all(types, 'ct', 'Override')) if (o.getAttribute('ContentType').includes('presentationml.template.main')) o.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml');
  zip.file('[Content_Types].xml', flat(types), { createFolders: false });
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 }, mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
}

// ---- built-in standalone .pptx generator (10 × 7.5 in Letter landscape, 1-up + 4-up 2×2, zero template upload) ----
const BASE_THEME = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="${NS.a}" name="SlopeWalk"><a:themeElements><a:clrScheme name="SlopeWalk"><a:dk1><a:srgbClr val="14191D"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2933"/></a:dk2><a:lt2><a:srgbClr val="F2F4F5"/></a:lt2><a:accent1><a:srgbClr val="17786F"/></a:accent1><a:accent2><a:srgbClr val="4FD1C5"/></a:accent2><a:accent3><a:srgbClr val="3AA0E0"/></a:accent3><a:accent4><a:srgbClr val="E8603C"/></a:accent4><a:accent5><a:srgbClr val="F6C453"/></a:accent5><a:accent6><a:srgbClr val="5CC968"/></a:accent6><a:hlink><a:srgbClr val="1F6FB8"/></a:hlink><a:folHlink><a:srgbClr val="6B46C1"/></a:folHlink></a:clrScheme><a:fontScheme name="SlopeWalk"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface="Arial"/></a:minorFont></a:fontScheme><a:fmtScheme name="SlopeWalk"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
const BASE_MASTER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;
const BASE_LAYOUT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}" type="blank"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld></p:sldLayout>`;

export async function buildPresetDeck(JSZip, { figures, fields = {}, logos = [], layoutMode = 'auto', step }) {
  const zip = new JSZip(), W = 720, H = 540, M = 14, BLOCK = 74, F = { x: M, y: M, w: W - 2 * M, h: H - 2 * M - BLOCK };
  const resolved = [];
  for (let i = 0; i < figures.length; i++) { step?.(i + 1, figures.length); resolved.push(await figures[i]()); }
  // Build slide entries: keep grid4 figures as 4-up slides; if layoutMode === 'grid4', pack single figures 4 per slide
  const plan = [];
  if (layoutMode === 'grid4') {
    let bucket = [];
    const flush = () => { if (bucket.length) { plan.push({ kind: 'grid4', title: bucket[0].title || 'Figures', no: bucket[0].no || '', scale: 'NTS', slots: bucket }); bucket = []; } };
    for (const f of resolved) {
      if (f.kind === 'grid4') { flush(); plan.push(f); }
      else { bucket.push({ bytes: f.bytes, w: f.w, h: f.h, label: f.no ? `Figure ${f.no}.` : '' }); if (bucket.length === 4) flush(); }
    }
    flush();
  } else {
    for (const f of resolved) plan.push(f);
  }
  const overrides = [
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
  ];
  const presRels = ['<Relationship Id="rId1" Type="' + REL + 'slideMaster" Target="slideMasters/slideMaster1.xml"/>'];
  const sldIds = [];
  let picN = 0;
  const addMedia = (rels, bytes) => { const fn = `figure${++picN}.jpg`; zip.file('ppt/media/' + fn, bytes, { compression: 'STORE' }); const rid = 'rId' + (rels.length + 1); rels.push(`<Relationship Id="${rid}" Type="${REL}image" Target="../media/${fn}"/>`); return rid; };

  const drawTitleBlock = (pen, meta, logoIds) => {
    const ink = '#14191d', soft = '#555f66', y0 = F.y + F.h, y1 = H - M, R = W - M, q = [F.x + 178, F.x + 270, R - 96], mid = y0 + BLOCK / 2, row = BLOCK / 4;
    const L = (x1, a, x2, b) => pen.poly([[[x1, a], [x2, b]]], { stroke: ink, lw: .7 });
    const tag = (t, a, b) => pen.text(a + 4, b + 7, t, { size: 5.2, color: soft });
    pen.rect(F.x, F.y, F.w, F.h, { stroke: ink, lw: .8 });
    pen.rect(F.x, y0, F.w, BLOCK, { stroke: ink, lw: .8 });
    for (const c of q) L(c, y0, c, y1);
    L(F.x, mid, q[0], mid); L(q[1], mid, R, mid);
    for (let i = 1; i < 4; i++) L(q[0], y0 + row * i, q[1], y0 + row * i);
    L(q[2], y0 + row, R, y0 + row);
    tag('CLIENT', F.x, y0); tag('CONSULTANT', F.x, mid);
    [y0, mid].forEach((b, i) => {
      const l = logos[i], rid = logoIds[i]; if (!l || !rid) return;
      const s = Math.min(110 / l.w, 26 / l.h), lw = l.w * s, lh = l.h * s;
      pen.pic('logo' + i, F.x + 106 - lw / 2, b + BLOCK / 4 - lh / 2 + 1, lw, lh);
    });
    [['DRAWN BY', fields.drawn || ''], ["CHK'D BY", fields.check || ''], ['SCALE', meta.scale || 'NTS'], ['DATE', fields.date || '']].forEach(([t, s], i) => {
      tag(t, q[0], y0 + row * i); if (s) pen.text(q[1] - 5, y0 + row * i + 13.5, s.slice(0, 22), { size: 8.5, align: 'right', color: ink });
    });
    const lines = (t, size, top, bold) => { const l = wrap(t, size, bold, q[2] - q[1] - 30, 2); l.forEach((s, i) => pen.text((q[1] + q[2]) / 2, top + BLOCK / 4 + 4 + (i - (l.length - 1) / 2) * size * 1.22, s, { size, bold, align: 'center', color: ink })); };      // as on the page
    tag('PROJECT', q[1], y0); if (fields.project) lines(fields.project, 9.5, y0);
    tag('TITLE', q[1], mid); if (meta.title) lines(meta.title, 10, mid, true);
    tag('JOB NO.', q[2], y0); if (fields.job) pen.text(R - 5, y0 + 13.5, fields.job.slice(0, 18), { size: 8.5, align: 'right', color: ink });
    tag('REV.', q[2], y0 + row); if (fields.rev) pen.text(R - 5, y0 + row + 13.5, fields.rev.slice(0, 8), { size: 8.5, align: 'right', color: ink });
    tag('FIGURE', q[2], mid); pen.text(R - 8, mid + 27, String(meta.no || ''), { size: 19, bold: true, align: 'right', color: ink });
  };

  for (let i = 0; i < plan.length; i++) {
    const f = plan[i], rels = ['<Relationship Id="rId1" Type="' + REL + 'slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'];
    let id = 1; const next = () => ++id, shapes = [];
    const logoIds = logos.map(l => l ? addMedia(rels, l.bytes) : null);
    const picMap = { logo0: logoIds[0], logo1: logoIds[1] };

    let scale = f.scale;
    if (f.kind === 'grid4' && f.slots?.length) {
      const pad = 6, gap = 8, cw = (F.w - pad * 2 - gap) / 2, ch = (F.h - pad * 2 - gap) / 2;
      for (let j = 0; j < Math.min(4, f.slots.length); j++) {
        const sl = f.slots[j], col = j % 2, row = Math.floor(j / 2);
        const sx = F.x + pad + col * (cw + gap), sy = F.y + pad + row * (ch + gap);
        const k = Math.min(cw / sl.w, ch / sl.h), w = sl.w * k, h = sl.h * k, px = sx + (cw - w) / 2, py = sy + (ch - h) / 2;
        const rid = addMedia(rels, sl.bytes);
        shapes.push(picXml(next(), `Photo ${j + 1}`, sl.label || `Photo ${j + 1}`, rid, { x: px * PT, y: py * PT, w: w * PT, h: h * PT }));
        const lp = shapePen(next, {});
        lp.rect(px, py, w, h, { stroke: '#14191d', lw: .6 });
        if (sl.label) {
          const bw = textW(sl.label, 8.5, true) + 12;
          lp.rect(px + 5, py + 5, bw, 16, { fill: '#ffffff', stroke: '#14191d', lw: .6 });
          lp.text(px + 11, py + 15.5, sl.label, { size: 8.5, bold: true, color: '#14191d' });
        }
        shapes.push(...lp.out);
      }
    } else if (f.bytes) {
      const k = Math.min(F.w / f.w, F.h / f.h), w = f.w * k, h = f.h * k, px = F.x + (F.w - w) / 2, py = F.y + (F.h - h) / 2;
      const rid = addMedia(rels, f.bytes); scale = f.scaleAt?.(w) || scale;      // the slide is smaller than the page, so a map has another scale on it
      shapes.push(picXml(next(), 'Figure', `Figure ${f.no}. ${f.title}`, rid, { x: px * PT, y: py * PT, w: w * PT, h: h * PT }));
      if (f.map) picMap.map = addMedia(rels, f.map);
      if (f.draw) { const ep = shapePen(next, picMap); f.draw(ep, F, w); const g = ep.group(); if (g) shapes.push(g); }
    }
    const tb = shapePen(next, picMap);
    drawTitleBlock(tb, { ...f, scale }, logoIds);
    shapes.push(...tb.out);

    const sPath = `ppt/slides/slide${i + 1}.xml`, rPath = `ppt/slides/_rels/slide${i + 1}.xml.rels`;
    zip.file(sPath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes.join('')}</p:spTree></p:cSld></p:sld>`);
    zip.file(rPath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS.rel}">${rels.join('')}</Relationships>`);
    overrides.push(`<Override PartName="/${sPath}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);
    const prid = 'rId' + (presRels.length + 1);
    presRels.push(`<Relationship Id="${prid}" Type="${REL}slide" Target="slides/slide${i + 1}.xml"/>`);
    sldIds.push(`<p:sldId id="${256 + i}" r:id="${prid}"/>`);
  }

  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${NS.ct}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/>${overrides.join('')}</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS.rel}"><Relationship Id="rId1" Type="${REL}officeDocument" Target="ppt/presentation.xml"/></Relationships>`);
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldIds.join('')}</p:sldIdLst><p:sldSz cx="${Math.round(W * PT)}" cy="${Math.round(H * PT)}" type="letter"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS.rel}">${presRels.join('')}</Relationships>`);
  zip.file('ppt/slideMasters/slideMaster1.xml', BASE_MASTER);
  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS.rel}"><Relationship Id="rId1" Type="${REL}slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${REL}theme" Target="../theme/theme1.xml"/></Relationships>`);
  zip.file('ppt/slideLayouts/slideLayout1.xml', BASE_LAYOUT);
  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS.rel}"><Relationship Id="rId1" Type="${REL}slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`);
  zip.file('ppt/theme/theme1.xml', BASE_THEME);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 }, mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
}

// ---- the window ----
const STORE = 'sw.pptx', KEY = 'sheetPptx', SHEET_STORE = 'sw.sheet';          // built-in preset by default; optional custom template remembered in kv
const PRESET_FIELDS = [['project', 'Project'], ['drawn', 'Drawn by'], ['check', 'Checked by'], ['date', 'Date'], ['job', 'Job no.'], ['rev', 'Rev.']];
export async function openSlides({ kv, JSZip, figures, lost = 0, toast, esc, onTemplate, loadLogos }) {
  let T = await kv.get(KEY).catch(() => null), D = null, at = 0, run = false, over, gone = false; if (!(T?.blob instanceof Blob)) T = null;
  let mode = T ? 'custom' : 'preset', layoutMode = 'auto';
  const done = new Promise(ok => { over = ok; }), typed = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; } };
  const sheetVals = () => { const v = { project: '', drawn: '', check: '', date: new Date().toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' }), job: '', rev: '0' }; try { Object.assign(v, JSON.parse(localStorage.getItem(SHEET_STORE)) || {}); } catch (e) {} return v; };
  const el = document.createElement('div'); el.id = 'packDlg'; el.className = 'pxDlg'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Figures in PowerPoint'); document.body.append(el); const q = s => el.querySelector(s);
  el.innerHTML = `<form class="card"><div class="hd"><b>PowerPoint</b><button type="button" data-a="x" aria-label="Close">✕</button></div>
    <div class="pxMode" role="group" aria-label="PowerPoint mode"><button type="button" data-m="preset">Built-in preset</button><button type="button" data-m="custom">Custom template</button></div>
    <div class="pkForm pxCustom"><label for="pxFile">Template</label><div class="pxPick"><span class="pxName"></span><label class="pxBtn"><span></span><input type="file" id="pxFile" accept=".pptx,.potx"></label></div></div>
    <div class="pkForm pxMore"></div>
    <div class="pkBar hidden"><i></i></div><div class="ft"><span class="stat" role="status"></span><button type="submit" class="pri">Save</button></div></form>`;
  const say = (t, bad) => { q('.stat').textContent = t; q('.stat').classList.toggle('bad', !!bad); }, home = () => `${figures.length} figure${figures.length === 1 ? '' : 's'}${lost ? `, ${lost} without a picture left out` : ''}. ${mode === 'preset' ? 'Letter landscape (10 × 7.5 in), ready to save.' : 'Your template file is not changed.'}`;
  function show() {
    for (const b of el.querySelectorAll('[data-m]')) { const on = b.dataset.m === mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    q('.pxCustom').classList.toggle('hidden', mode !== 'custom');
    q('.pxName').textContent = T?.name || 'None yet'; q('.pxBtn span').textContent = T ? 'Change' : 'Choose';
    if (mode === 'preset') {
      q('.pri').disabled = false;
      const sv = sheetVals();
      q('.pxMore').innerHTML = `<label for="pxPresetLayout">Layout</label><select id="pxPresetLayout"><option value="auto"${layoutMode === 'auto' ? ' selected' : ''}>Auto (1-up maps, 4-up photos)</option><option value="single"${layoutMode === 'single' ? ' selected' : ''}>1-up full page</option><option value="grid4"${layoutMode === 'grid4' ? ' selected' : ''}>4-up 2×2 grid</option></select>
        <span>Title block</span><div class="pxFields">${PRESET_FIELDS.map(([k, lbl]) => `<label>${lbl}<input type="text" data-pf="${k}" value="${esc(sv[k] || '')}" autocomplete="off"></label>`).join('')}</div>`;
      say(home());
      return;
    }
    q('.pri').disabled = !D; if (!D) { q('.pxMore').innerHTML = ''; return; } const p = D.patterns[at], was = typed()[T.name] || {}, inch = v => (v / 72).toFixed(1);
    q('.pxMore').innerHTML = `<label for="pxSlide">Layout</label><select id="pxSlide">${D.patterns.map((p, i) => `<option value="${i}"${i === at ? ' selected' : ''}>Like slide ${p.slide + 1}${p.say ? `: ${esc(p.say)}` : ''}</option>`).join('')}</select><span></span><small>Picture ${inch(p.frame[2])} × ${inch(p.frame[3])} in. ${p.caption ? `The title goes into ${p.caption}.` : 'This slide has no place for a title.'}</small>
      ${p.fields.length ? `<span>Title block</span><div class="pxFields">${p.fields.map((f, i) => { const v = was[f.name + i] ?? f.value; return `<label>${esc(f.name[0] + f.name.slice(1).toLowerCase())}${f.value.includes('\n') ? `<textarea rows="3" data-i="${i}">${esc(v)}</textarea>` : `<input type="text" data-i="${i}" value="${esc(v)}" autocomplete="off">`}</label>`; }).join('')}</div>` : ''}
      <span></span><label class="pxKeep"><input type="checkbox" data-k${typed().keep ? ' checked' : ''}>Also keep the ${D.slides} slide${D.slides === 1 ? '' : 's'} of the template</label>`;
  }
  async function use(t, fresh) {
    mode = 'custom';
    say('Reading the template…'); try { const d = await readDeck(t.blob, JSZip); if (gone) return; T = t; D = d; at = fresh ? d.best : Math.min(t.at ?? d.best, d.patterns.length - 1); await store(); say(home()); } catch (e) { console.warn('Template', e); if (gone) return; if (!fresh) { T = D = null; onTemplate(null); } say(`Could not use ${t.name}: ${e.message}.`, true); } show();
  }
  async function store() { const p = D.patterns[at]; T = { name: T.name, blob: T.blob, at, frame: p.frame.slice(2) }; onTemplate(T.frame); try { await kv.keep(KEY, T); } catch (e) { toast('This browser cannot keep the template. Choose it again next time.', 5000); } }
  const shut = () => { if (run || gone) return; gone = true; removeEventListener('keydown', key, true); el.remove(); over(); }, key = e => { if (e.key === 'Escape') { e.preventDefault(); shut(); } e.stopImmediatePropagation(); }; addEventListener('keydown', key, true); el.addEventListener('keyup', e => e.stopPropagation());
  el.addEventListener('click', e => {
    if (e.target.closest('[data-a=x]')) return shut();
    const mb = e.target.closest('[data-m]'); if (mb) { mode = mb.dataset.m; show(); if (mode === 'custom' && !D) say('Choose a file with one slide that has a large picture and a caption.'); }
  });
  el.addEventListener('pointerdown', e => { if (e.target === el) shut(); });
  el.addEventListener('change', async e => {
    const t = e.target;
    if (t.id === 'pxPresetLayout') { layoutMode = t.value; return; }
    if (t.dataset.pf) { const s = sheetVals(); s[t.dataset.pf] = t.value.trim(); try { const { date, ...keepS } = s; localStorage.setItem(SHEET_STORE, JSON.stringify(keepS)); } catch (err) {} return; }
    if (t.id === 'pxFile') { const f = t.files[0]; t.value = ''; if (f) use({ name: f.name, blob: new Blob([await f.arrayBuffer()]) }, true); }
    else if (t.id === 'pxSlide') { at = +t.value; await store(); show(); }
    else if (t.dataset.i || t.dataset.k !== undefined) { const s = typed(), i = t.dataset.i; if (i) { const f = D.patterns[at].fields[i], m = s[T.name] ||= {}; if (t.value === f.value) delete m[f.name + i]; else m[f.name + i] = t.value; } else s.keep = t.checked; try { localStorage.setItem(STORE, JSON.stringify(s)); } catch (err) {} }
  });
  q('form').onsubmit = async e => {
    e.preventDefault(); if (run || (mode === 'custom' && !D)) return; run = true;
    const off = [...el.querySelectorAll('input,select,textarea,button')]; off.forEach(x => { x.disabled = true; }); q('.pkBar').classList.remove('hidden'); let ok = false;
    try {
      let blob, name;
      if (mode === 'preset') {
        const fields = {}; for (const [k] of PRESET_FIELDS) fields[k] = q(`[data-pf="${k}"]`)?.value?.trim() || '';
        const logos = loadLogos ? await loadLogos() : [];
        blob = await buildPresetDeck(JSZip, { figures, fields, logos, layoutMode, step: (n, all) => { say(`Slide ${n} of ${all}…`); q('.pkBar i').style.width = `${Math.round((n - .5) / all * 100)}%`; } });
        name = (fields.project ? `${fields.project} figures` : 'Figures').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 90) + '.pptx';
      } else {
        const p = D.patterns[at], fields = p.fields.map((f, i) => q(`[data-i="${i}"]`).value), keep = q('[data-k]').checked;
        blob = await fillDeck(T.blob, JSZip, { pattern: p.slide, fields, keep, figures, step: (n, all) => { say(`Slide ${n} of ${all}…`); q('.pkBar i').style.width = `${Math.round((n - .5) / all * 100)}%`; } });
        name = T.name.replace(/\.(pptx|potx)$/i, '') + ' figures.pptx';
      }
      (await import('./export-run.js?v=2')).saveBlob(blob, name); toast(`Saved ${name}`, 4000); ok = true;
    } catch (err) { console.error(err); say('Could not make the file: ' + err.message, true); }
    run = false; if (ok) return shut(); off.forEach(x => { x.disabled = false; }); q('.pkBar').classList.add('hidden');
  };
  show(); if (T) await use(T); (mode === 'preset' || D ? q('.pri') : q('#pxFile')).focus(); return done;
}
