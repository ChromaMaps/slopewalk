import { KINDS, LOOK, NAMED, pale, look, clean, draw, hit, handles, labelBox, unit } from './marks.js?v=4';

// ======================================================================
//  MARK UP: a window over the whole page to put callouts, arrows, lines, areas and blur on a picture. Loaded on first use.
//  open({ name, src, marks, near, save, done, toast, esc, more }) → { key, close, marks }
//    src: address of the picture · near: names close to it, offered as labels · save(marks): called after every change
//    more: more buttons, [{ text, title, go(picture, marks) }]
// ======================================================================
const ICON = { select: 'M5 3l10 6-4.500 1.200L8 15z', call: 'M3 4h9v5H3z M12 9l5 7 M17 12v4h-4', arrow: 'M4 16L16 4 M9 4h7v7', line: 'M4 15l5-8 4 5 4-8', pen: 'M4 16l1-4L14 3l3 3-9 9z', shape: 'M8 10a4.5 4.5 0 1 0 0-.01z M9.5 9.5h7v7h-7z', area: 'M4 6l7-3 6 5-2 8-9 1z', box: 'M4 5h12v10H4z', oval: 'M10 5c4 0 7 2 7 5s-3 5-7 5-7-2-7-5 3-5 7-5z', text: 'M5 5h10 M10 5v11', blur: 'M4 4h4v4H4z M12 4h4v4h-4z M8 8h4v4H8z M4 12h4v4H4z M12 12h4v4h-4z', undo: 'M7 5L3 9l4 4 M3 9h8a5 5 0 0 1 5 5v1', redo: 'M13 5l4 4-4 4 M17 9H9a5 5 0 0 0-5 5v1', del: 'M4 6h12 M8 6V4h4v2 M6 6l1 11h6l1-11' };
const NAME = { select: 'Select', call: 'Callout', arrow: 'Arrow', line: 'Line', pen: 'Pen', area: 'Polygon', box: 'Box', oval: 'Oval', text: 'Text', blur: 'Blur', sta: 'Station', pho: 'Photo' };
// Kinds of one tool: the bar shows the tool, the panel its kinds
const GROUP = { line: { name: 'Line', kinds: { line: 'Straight', pen: 'Freehand' } }, shape: { name: 'Shape', kinds: { box: 'Box', oval: 'Oval', area: 'Polygon' } } }, BAR = ['select', 'call', 'arrow', 'line', 'shape', 'text', 'blur'], groupOf = t => Object.keys(GROUP).find(g => GROUP[g].kinds[t]);
const KEY = { v: 'select', c: 'call', a: 'arrow', l: 'line', p: 'pen', g: 'area', r: 'box', o: 'oval', t: 'text', b: 'blur' };
const HINT = { select: 'Click a mark to move or style it. Double-click a label to edit.', call: 'Drag from feature to label.', arrow: 'Drag from tail to tip.', line: 'Drag a line, or click corners and double-click to finish.', pen: 'Draw freehand.', area: 'Click each corner to draw a polygon. Double-click or click start to close.', box: 'Drag a box.', oval: 'Drag an oval.', text: 'Click where text goes.', blur: 'Drag over a face, plate or sign.' };
const COLOURS = { '#ffc53d': 'Yellow', '#ffffff': 'White', '#e5484d': 'Red', '#ff8b3e': 'Orange', '#2f9bff': 'Blue', '#30c48d': 'Green', '#1b2126': 'Black' };
const SHAPES = ['area', 'box', 'oval'], USES = { c: k => k !== 'blur', w: k => !['blur', 'text', 'sta', 'pho'].includes(k), d: k => !['blur', 'text', 'sta', 'pho'].includes(k), f: k => SHAPES.includes(k), tip: k => k === 'call' || k === 'arrow', b: k => NAMED.has(k), s: k => NAMED.has(k) || k === 'blur' || k === 'pho', e: k => k !== 'blur' && k !== 'pho', r: k => k === 'box' };
const lineIcon = d => `<svg viewBox="0 0 34 12" aria-hidden="true"><path d="M3 6h28" stroke-dasharray="${['', '6 5', '.1 5'][d]}"/></svg>`;
const tipIcon = { arrow: '<path d="M3 6h18"/><path d="M31 6L20 1.500l2.500 4.500L20 10.500z" fill="currentColor"/>', open: '<path d="M3 6h27 M23 1l7 5-7 5"/>', dot: '<path d="M3 6h22"/><circle cx="27" cy="6" r="3.500" fill="currentColor"/>', none: '<path d="M3 6h28"/>' };
const QUICK = ['Head scarp', 'Crest', 'Toe', 'Tension crack', 'Seepage', 'Erosion', 'Movement'], STORE = 'sw.marks';
const svg = k => `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${ICON[k]}"/></svg>`;

export function loadImage(src) { return new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error('this picture cannot be read')); im.src = src; }); }
// The picture with its marks, as a file. most: the longest side in pixels. Drawn without the graphics card: reading a large picture back from it can take very long
export async function flatten(im, marks, { most = 8000, type = 'image/jpeg', quality = .92, size = 1 } = {}) {
  const k = Math.min(1, most / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  const g = c.getContext('2d', { willReadFrequently: true }); if (!g) throw new Error('the picture is too large for this browser'); g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, c.width, c.height); const was = unit.k; unit.k = size; try { draw(g, marks, c.width, c.height, im); } finally { unit.k = was; }
  const b = await new Promise(ok => c.toBlob(ok, type, quality)); c.width = c.height = 0; if (!b) throw new Error('the browser ran out of memory'); return b;
}

export async function open({ name, src, marks: given, near = [], save, done, toast, esc, more: extra = [], size: k = 1 }) {
  const im = await loadImage(src); unit.k = k; const P = { c: '#ffc53d', ...LOOK, words: [], line: 'line', shape: 'box', more: false };
  try { const s = JSON.parse(localStorage.getItem(STORE)) || {}; if (/^#[0-9a-f]{6}$/i.test(s.c)) P.c = s.c; Object.assign(P, look(s)); for (const g in GROUP) if (GROUP[g].kinds[s[g]]) P[g] = s[g]; P.more = s.more === true; if (Array.isArray(s.words)) P.words = s.words.filter(w => typeof w === 'string').slice(0, 8); } catch (e) {}
  const keep = () => { try { localStorage.setItem(STORE, JSON.stringify(P)); } catch (e) {} };
  let marks = clean(given), last = JSON.stringify(marks), undo = [], redo = [], tool = marks.length ? 'select' : 'call', sel = null, draft = null, drag = null, saying = null, over = false, raf = 0;
  const el = document.createElement('div'); el.id = 'markUp'; el.tabIndex = -1; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Mark up ' + name);
  el.innerHTML = `<div class="muHead"><div class="muTop"><button type="button" data-x="undo" title="Undo (Ctrl+Z)" aria-label="Undo">${svg('undo')}</button><button type="button" data-x="redo" title="Redo (Ctrl+Y)" aria-label="Redo">${svg('redo')}</button><button type="button" data-x="del" title="Delete (Del)" aria-label="Delete">${svg('del')}</button></div>
      <div class="muStyle" role="group" aria-label="Style"></div>
      <div class="muAct">${extra.map((b, i) => `<button type="button" class="gb" data-go="${i}" title="${esc(b.title || '')}">${esc(b.text)}</button>`).join('')}<button type="button" class="gb" data-x="copy">Copy</button><button type="button" class="gb" data-x="file">Save picture</button><button type="button" class="gb muDone" data-x="done">Done</button></div></div>
    <div class="muRail" role="toolbar" aria-label="Marking tools"><div class="muTools">${BAR.map(k => { const n = GROUP[k]?.name || NAME[k], keys = GROUP[k] ? Object.keys(GROUP[k].kinds) : [k]; return `<button type="button" data-t="${k}" title="${n} (${keys.map(x => Object.keys(KEY).find(q => KEY[q] === x).toUpperCase()).join(', ')})" aria-label="${n}">${svg(k)}</button>`; }).join('')}</div></div>
    <p class="muHint" role="status"></p>
    <div class="muStage"><canvas class="muPic"></canvas><canvas class="muInk"></canvas><input type="text" class="muSay" maxlength="80" aria-label="Label text" hidden><div class="muSug" role="group" aria-label="Labels to pick" hidden></div></div>`;
  document.body.appendChild(el);
  const q = s => el.querySelector(s), stage = q('.muStage'), style = q('.muStyle'), pic = q('.muPic'), ink = q('.muInk'), say = q('.muSay'), sug = q('.muSug'), back = document.activeElement;

  // ---- the picture on the screen: V holds its place and size in CSS pixels ----
  const V = { x: 0, y: 0, w: 1, h: 1, z: 1 }; let sw = 1, sh = 1, dpr = 1, picAt = '';
  function view(z = V.z, px = sw / 2, py = sh / 2) {                            // zoom, holding the spot at px, py
    const f = Math.min(sw / im.naturalWidth, sh / im.naturalHeight), fx = (px - V.x) / V.w, fy = (py - V.y) / V.h; z = Math.max(1, Math.min(12, z));
    V.z = z; V.w = im.naturalWidth * f * z; V.h = im.naturalHeight * f * z; V.x = px - fx * V.w; V.y = py - fy * V.h; hold();
  }
  function hold() { const a = (v, s, m) => s <= m ? (m - s) / 2 : Math.max(m - s, Math.min(0, v)); V.x = a(V.x, V.w, sw); V.y = a(V.y, V.h, sh); paint(); if (saying) sit(); }
  function measure() { sw = Math.max(1, stage.clientWidth); sh = Math.max(1, stage.clientHeight); dpr = Math.min(3, devicePixelRatio || 1); for (const c of [pic, ink]) { c.width = Math.round(sw * dpr); c.height = Math.round(sh * dpr); } picAt = ''; view(); }
  const paint = () => { raf ||= requestAnimationFrame(() => { raf = 0; show(); }); };
  function show() {
    const at = [V.x, V.y, V.w, V.h].map(v => v.toFixed(2)).join();
    if (at !== picAt) { picAt = at; const g = pic.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, pic.width, pic.height); g.imageSmoothingQuality = 'high'; g.drawImage(im, V.x * dpr, V.y * dpr, V.w * dpr, V.h * dpr); }
    const g = ink.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, ink.width, ink.height); g.setTransform(dpr, 0, 0, dpr, V.x * dpr, V.y * dpr);
    g.save(); g.beginPath(); g.rect(0, 0, V.w, V.h); g.clip(); draw(g, [...marks, ...(draft ? [draft] : [])].filter(m => m !== saying || m.t !== 'text'), V.w, V.h, im); g.restore();
    if (sel && !draft) {
      const X = sel.pts.map(p => [p[0] * V.w, p[1] * V.h]), b = labelBox(sel); g.lineWidth = 1.5; g.setLineDash([5, 4]);
      const r = NAMED.has(sel.t) && b ? b : [Math.min(...X.map(p => p[0])), Math.min(...X.map(p => p[1])), 0, 0]; if (!r[2]) { r[2] = Math.max(...X.map(p => p[0])) - r[0]; r[3] = Math.max(...X.map(p => p[1])) - r[1]; }
      const o = [r[0] - 5, r[1] - 5, r[2] + 10, r[3] + 10]; g.strokeStyle = '#000'; g.strokeRect(...o); g.lineDashOffset = 4.5; g.strokeStyle = '#fff'; g.strokeRect(...o); g.setLineDash([]); g.lineDashOffset = 0;
      for (const [x, y] of handles(sel)) { g.beginPath(); g.arc(x * V.w, y * V.h, 6, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#17786f'; g.stroke(); }
    }
  }

  // ---- the bar ----
  function bar() {
    for (const b of el.querySelectorAll('[data-t]')) { const on = b.dataset.t === (groupOf(tool) || tool); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    panel();
    q('[data-x=undo]').disabled = !undo.length; q('[data-x=redo]').disabled = !redo.length; q('[data-x=del]').hidden = !sel;
    q('.muHint').textContent = HINT[tool]; stage.dataset.t = tool; paint();
  }
  // ---- the style panel: what the selected mark, or else the next one, looks like. Only what matters for that kind is shown. ----
  const kind = () => sel ? sel.t : tool === 'select' ? '' : tool, now = () => sel || P;
  const swatches = (k, v, first = '') => `<div class="muSw" role="group">${first}${Object.entries(COLOURS).map(([c, n]) => `<button type="button" data-k="${k}" data-v="${c}" class="${v === c ? 'on' : ''}" aria-pressed="${v === c}" style="--c:${c}" title="${n}" aria-label="${n}"></button>`).join('')}<label class="own${v && !COLOURS[v] ? ' on' : ''}" style="--c:${v && !COLOURS[v] ? v : 'conic-gradient(#e5484d,#ffc53d,#30c48d,#2f9bff,#a56bff,#e5484d)'}" title="Any colour"><input type="color" data-k="${k}" value="${v || '#ffc53d'}" aria-label="Any colour"></label></div>`;
  const seg = (k, v, list) => `<div class="muSeg" role="group">${list.map(([x, inner, title]) => `<button type="button" data-k="${k}" data-v="${x}" class="${String(v) === String(x) ? 'on' : ''}" aria-pressed="${String(v) === String(x)}" title="${title || inner}" aria-label="${title || inner}">${inner}</button>`).join('')}</div>`;
  let drawn = null;
  function panel() {
    const k = kind(), m = now(), isShape = SHAPES.includes(k), has = x => k && USES[x](k), g = !sel && groupOf(tool), row = (t, x, h) => has(x) ? `<section><h4>${t}</h4>${h}</section>` : '', aa = (b, t) => [b, `<span class="aa ${b}">Aa</span>`, t], wide = (x, v, a, b, s, t, name) => `<label class="muR"><input type="range" data-k="${x}" min="${a}" max="${b}" step="${s}" value="${v}" aria-label="${name}"><output>${t}</output></label>`;
    const more = [row('Fill colour', 'f', swatches('fc', m.fc, `<button type="button" class="same${m.fc ? '' : ' on'}" data-k="fc" data-v="" aria-pressed="${!m.fc}" title="Same as the line" aria-label="Same as the line">=</button>`)),
      row('Line', 'd', seg('d', m.d, [[0, lineIcon(0), 'Solid'], [1, lineIcon(1), 'Dashed'], [2, lineIcon(2), 'Dotted']])),
      row('Arrow end', 'tip', seg('tip', m.tip, Object.entries(tipIcon).map(([x, h]) => [x, `<svg viewBox="0 0 34 12" aria-hidden="true">${h}</svg>`, { arrow: 'Arrow', open: 'Open arrow', dot: 'Dot', none: 'Nothing' }[x]]))),
      row('Label', 'b', seg('b', m.b, [aa('white', 'White'), aa('boxed', 'White with a border'), aa('dark', 'Dark'), aa('colour', 'In the colour of the mark'), aa('plain', 'Text only')])),
      row('Corners', 'r', seg('r', m.r, [[true, 'Round'], [false, 'Square']])),
      row('Edge', 'e', seg('e', m.e, [['none', 'None'], ['shadow', 'Shadow'], ['white', 'Outline']])),
      marks.length > 1 && has('e') ? `<button type="button" class="muAll" data-x="all" title="Everything except the colours">Use this look on all ${k === 'sta' ? 'stations' : 'marks'}</button>` : ''].join('');
    const wMin = isShape ? 0 : 1, wVal = isShape ? m.w : Math.max(1, m.w), wOut = wVal === 0 ? 'None' : wVal;
    const html = !k ? '' : `<div class="muBar">${g ? `<div class="muSeg muKind" role="group" aria-label="Kind">${Object.entries(GROUP[g].kinds).map(([t, n]) => `<button type="button" data-kind="${t}" class="${t === tool ? 'on' : ''}" aria-pressed="${t === tool}">${n}</button>`).join('')}</div>` : ''}
      ${has('c') ? `<section>${swatches('c', m.c)}</section>` : ''}
      ${row(isShape ? 'Outline' : 'Width', 'w', `${isShape ? `<button type="button" class="muNoW${wVal === 0 ? ' on' : ''}" data-k="w" data-v="${wVal === 0 ? 3 : 0}" aria-pressed="${wVal === 0}" title="Toggle outline">None</button>` : ''}${wide('w', wVal, wMin, 12, .5, wOut, isShape ? 'Outline' : 'Thickness')}`)}
      ${row('Fill', 'f', wide('f', m.f, 0, 1, .05, m.f ? Math.round(m.f * 100) + '%' : 'None', 'Fill'))}
      ${row(k === 'blur' ? 'Strength' : 'Size', 's', seg('s', m.s, [[0, 'S', 'Small'], [1, 'M', 'Medium'], [2, 'L', 'Large']]))}
      ${more ? `<button type="button" class="muMore${P.more ? ' on' : ''}" data-x="more" aria-expanded="${P.more}">More</button>` : ''}</div>${more && P.more ? `<div class="muPop">${more}</div>` : ''}`;
    if (html !== drawn) { style.innerHTML = drawn = html; }
    style.style.setProperty('--m', m.c); style.style.setProperty('--mi', pale(m.c) ? '#14191d' : '#fff');
  }
  // set(what, value): the selected mark and the marks that follow. last: false while a slider moves
  function set(k, v, last = true) {
    if (sel?.t !== 'sta' && sel?.t !== 'pho') P[k] = v;
    if (sel) sel[k] = v;
    if (k === 'w' && v === 0 && SHAPES.includes(kind()) && (now().f || 0) === 0) { if (sel) sel.f = .25; else P.f = .25; }
    if (last) { keep(); if (sel) commit(); else bar(); } else paint();
  }
  const read = (k, v) => ['w', 'f', 'd', 's'].includes(k) ? +v : k === 'r' ? v === 'true' : v;
  style.addEventListener('input', e => { const { k } = e.target.dataset; if (!k) return; set(k, read(k, e.target.value), false); const o = e.target.parentElement.querySelector('output'); if (o) o.textContent = k === 'f' ? (+e.target.value ? Math.round(e.target.value * 100) + '%' : 'None') : k === 'w' && +e.target.value === 0 ? 'None' : e.target.value; });
  style.addEventListener('change', e => { const { k } = e.target.dataset; if (k) { set(k, read(k, e.target.value)); el.focus({ preventScroll: true }); } });
  // Every change comes through here, so Undo and saving cannot miss one
  function commit() { const all = JSON.stringify(clean(marks)); if (all !== last) { undo.push(last); if (undo.length > 200) undo.shift(); redo = []; last = all; save(JSON.parse(all)); } bar(); }
  function turn(from, to) { if (!from.length) return; stopSay(); draft = null; to.push(last); last = from.pop(); marks = JSON.parse(last); sel = null; save(JSON.parse(last)); bar(); }
  function pickTool(t) { stopSay(); finish(); tool = t; const g = groupOf(t); if (g) { P[g] = t; keep(); } if (t !== 'select') sel = null; bar(); }
  function remove() { if (!sel) return; marks = marks.filter(m => m !== sel); sel = null; commit(); }

  // ---- text ----
  function sit() { const b = labelBox(saying) || [saying.pts.at(-1)[0] * V.w, saying.pts.at(-1)[1] * V.h, 0, 0], w = 230; say.style.left = Math.max(4, Math.min(sw - w - 4, V.x + b[0] + b[2] / 2 - w / 2)) + 'px'; say.style.top = Math.max(4, Math.min(sh - 40, V.y + b[1] + b[3] / 2 - 18)) + 'px'; suggest(); }
  // Labels to pick instead of typing: names close to the photo, then used before, then common ones
  function suggest() {
    const t = say.value.trim().toLowerCase(), all = [...new Set([...near.slice(0, 5), ...P.words.slice(0, 4), ...QUICK])].filter(w => w.toLowerCase() !== t && (!t || saying.text === say.value || w.toLowerCase().includes(t))).slice(0, 12);
    sug.hidden = !all.length; sug.innerHTML = all.map(w => `<button type="button" data-say="${esc(w)}">${esc(w)}</button>`).join(''); const top = say.offsetTop + 42; sug.style.left = Math.min(say.offsetLeft, Math.max(4, sw - 274)) + 'px'; sug.style.top = (top + sug.offsetHeight > sh ? Math.max(4, say.offsetTop - sug.offsetHeight - 6) : top) + 'px';
  }
  sug.addEventListener('pointerdown', e => e.preventDefault()); say.addEventListener('input', suggest);                 // the text box keeps the focus
  function ask(m) { saying = m; sel = m; say.value = m.text || ''; say.hidden = false; bar(); show(); sit(); say.focus(); say.select(); }
  function stopSay() {
    if (!saying) return; const m = saying; saying = null; say.hidden = sug.hidden = true; m.text = say.value.replace(/\s+/g, ' ').trim();
    if (!m.text) { marks = marks.filter(x => x !== m); sel = null; } else if (!QUICK.includes(m.text) && !near.includes(m.text)) { P.words = [m.text, ...P.words.filter(w => w !== m.text)].slice(0, 8); keep(); }
    commit(); el.focus({ preventScroll: true });
  }
  say.addEventListener('keydown', e => { e.stopPropagation(); if (e.isComposing) return; if (e.key === 'Enter') stopSay(); else if (e.key === 'Escape') { say.value = saying?.text || ''; stopSay(); } });
  say.addEventListener('blur', () => stopSay());

  // ---- drawing ----
  const at = e => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left - V.x) / V.w, (e.clientY - r.top - V.y) / V.h]; }, inside = p => p.map(v => Math.max(0, Math.min(1, v))), far = (a, b) => Math.hypot((a[0] - b[0]) * V.w, (a[1] - b[1]) * V.h);
  function add(m) { marks.push(m); sel = m; if (m.t === 'call' || m.t === 'text') { if (m.text) commit(); else ask(m); } else commit(); }
  function finish() {                                                          // a line or an area drawn corner by corner
    if (!draft?.corners) { draft = null; return; }
    const { corners, ...m } = draft; draft = null; m.pts = corners.filter((p, i) => !i || far(p, corners[i - 1]) > 4); if (m.pts.length >= KINDS[m.t]) add(m); else paint();
  }
  const fingers = new Map(); let pinch = null, tap = null;
  ink.addEventListener('pointerdown', e => {
    e.preventDefault(); if (saying) { stopSay(); return; } el.focus({ preventScroll: true });
    fingers.set(e.pointerId, [e.clientX, e.clientY]); try { ink.setPointerCapture(e.pointerId); } catch (err) {}
    if (e.pointerType === 'touch' && fingers.size === 2) { if (drag?.was) { sel.pts = drag.was; } drag = null; if (!draft?.corners) draft = null; pinch = spread(); paint(); return; }
    if (fingers.size > 1) return;
    if (e.button === 1 || e.button === 2) { drag = { pan: [e.clientX - V.x, e.clientY - V.y] }; stage.classList.add('pan'); return; } if (e.button) return;
    const p = at(e), X = p[0] * V.w, Y = p[1] * V.h, grip = e.pointerType === 'touch' ? 18 : 10;
    if (sel && !draft) { const h = handles(sel).find(([x, y]) => Math.hypot(x * V.w - X, y * V.h - Y) <= grip); if (h) { drag = { move: h[2], was: sel.pts }; return; } }
    if (tool === 'select') { const i = hit(marks, X, Y, V.w, V.h, grip - 2); sel = marks[i] || null; if (sel) drag = { from: p, was: sel.pts, label: sel.t === 'sta' || sel.t === 'call' && onLabel(sel, X, Y) }; else if (V.z > 1) { drag = { pan: [e.clientX - V.x, e.clientY - V.y] }; stage.classList.add('pan'); } bar(); return; }
    if (p.some(v => v < 0 || v > 1) && !draft) return;
    const a = inside(p), base = { t: tool, c: P.c, ...look({ ...P, t: tool }) }; sel = null;
    if (tool === 'text') { add({ ...base, text: '', pts: [a] }); return; }
    if (draft?.corners) { const c = draft.corners; if (draft.t === 'area' && c.length > 2 && far(a, c[0]) < grip) { finish(); return; } tap = { a, next: true }; c.push(a); draft.pts = [...c, a]; paint(); return; }
    if (tool === 'area') { tap = { a, next: true }; draft = { ...base, corners: [a], pts: [a, a] }; paint(); return; }
    tap = { a }; draft = tool === 'pen' ? { ...base, pts: [a, a] } : tool === 'call' ? { ...base, text: 'Label', pts: [a, a] } : { ...base, pts: [a, a] }; paint();
  });
  const onLabel = (m, x, y) => { const b = labelBox(m); return !!b && x >= b[0] - 3 && x <= b[0] + b[2] + 3 && y >= b[1] - 3 && y <= b[1] + b[3] + 3; };
  const spread = () => { const [a, b] = [...fingers.values()], r = stage.getBoundingClientRect(); return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), x: (a[0] + b[0]) / 2 - r.left, y: (a[1] + b[1]) / 2 - r.top, z: V.z }; };
  ink.addEventListener('pointermove', e => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch) { if (fingers.size < 2) return; const n = spread(); V.x += n.x - pinch.x; V.y += n.y - pinch.y; pinch.x = n.x; pinch.y = n.y; view(pinch.z * n.d / Math.max(1, pinch.d), n.x, n.y); return; }
    if (drag?.pan) { V.x = e.clientX - drag.pan[0]; V.y = e.clientY - drag.pan[1]; hold(); return; }
    const p = at(e);
    if (drag?.move) { sel.pts = drag.move(...inside(p)); paint(); return; }
    if (drag?.from) {
      let dx = p[0] - drag.from[0], dy = p[1] - drag.from[1]; if (!drag.on && Math.hypot(dx * V.w, dy * V.h) < 3) return; drag.on = true;
      const xs = drag.was.map(v => v[0]), ys = drag.was.map(v => v[1]); dx = Math.max(-Math.max(...xs), Math.min(1 - Math.min(...xs), dx)); dy = Math.max(-Math.max(...ys), Math.min(1 - Math.min(...ys), dy));     // a part of it always stays on the picture
      sel.pts = drag.was.map((v, i) => drag.label && !i ? v : [v[0] + dx, v[1] + dy]); paint(); return;
    }
    if (draft?.corners) { draft.pts = [...draft.corners, inside(p)]; paint(); return; }
    if (draft && tap) {
      const a = inside(p), free = draft.t === 'pen'; if (free) { for (const ev of e.getCoalescedEvents?.() || [e]) { const v = inside(at(ev)); if (far(v, draft.pts.at(-1)) > 3 && draft.pts.length < 2900) draft.pts.push(v); } }
      else draft.pts = [draft.pts[0], e.shiftKey ? square(draft.pts[0], a) : a]; paint(); return;
    }
    if (tool === 'select' || sel) { const X = p[0] * V.w, Y = p[1] * V.h, h = sel && handles(sel).some(([x, y]) => Math.hypot(x * V.w - X, y * V.h - Y) <= 10), on = h || tool === 'select' && hit(marks, X, Y, V.w, V.h) >= 0; if (on !== over) { over = on; stage.classList.toggle('grab', on); } }
  });
  function square(a, b) {                                                      // Shift: a circle, a square, or a line at 0, 45 or 90 degrees
    const dx = (b[0] - a[0]) * V.w, dy = (b[1] - a[1]) * V.h; if (['box', 'oval', 'blur'].includes(draft.t)) { const s = Math.min(Math.abs(dx), Math.abs(dy)); return inside([a[0] + Math.sign(dx) * s / V.w, a[1] + Math.sign(dy) * s / V.h]); }
    const r = Math.hypot(dx, dy), w = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4; return inside([a[0] + r * Math.cos(w) / V.w, a[1] + r * Math.sin(w) / V.h]);
  }
  function release(e) {
    fingers.delete(e.pointerId); if (pinch) { if (!fingers.size) pinch = null; return; }
    if (drag) { const d = drag; drag = null; stage.classList.remove('pan'); if (e.type === 'pointercancel' && d.was) sel.pts = d.was; if (!d.pan) commit(); return; }
    if (!draft || !tap) return; const t = tap; tap = null; if (e.type === 'pointercancel') { if (!t.next) draft = null; paint(); return; } if (t.next) return;
    const m = draft, b = inside(at(e)), moved = m.t === 'pen' ? m.pts.length > 3 : far(t.a, b) > 5;
    if (m.t === 'line' && !moved) { m.corners = [t.a]; m.pts = [t.a, t.a]; paint(); return; }          // a click: more corners follow
    draft = null; if (m.t === 'call') { m.text = ''; if (!moved) m.pts[1] = inside([t.a[0] + (t.a[0] > .75 ? -.12 : .12), t.a[1] + (t.a[1] < .2 ? .12 : -.12)]); } else if (!moved) { paint(); return; }
    add(m);
  }
  ink.addEventListener('pointerup', release); ink.addEventListener('pointercancel', release);
  function thin(P) {                                                           // an outline drawn by hand keeps the corners that matter
    const keepAt = new Set([0, P.length - 1]), go = (a, b) => { let far_ = 3, k = -1; for (let i = a + 1; i < b; i++) { const A = P[a], dx = (P[b][0] - A[0]) * V.w, dy = (P[b][1] - A[1]) * V.h, px = (P[i][0] - A[0]) * V.w, py = (P[i][1] - A[1]) * V.h, l = Math.hypot(dx, dy), d = l ? Math.abs(px * dy - py * dx) / l : Math.hypot(px, py); if (d > far_) { far_ = d; k = i; } } if (k > 0) { keepAt.add(k); go(a, k); go(k, b); } };
    go(0, P.length - 1); const out = [...keepAt].sort((a, b) => a - b).map(i => P[i]); return out.length > 2 ? out : P;
  }
  ink.addEventListener('dblclick', e => {
    if (draft?.corners) { finish(); return; } const p = at(e), i = hit(marks, p[0] * V.w, p[1] * V.h, V.w, V.h), m = marks[i]; if (tool === 'select' && m && NAMED.has(m.t)) ask(m);
  });
  ink.addEventListener('contextmenu', e => e.preventDefault());
  stage.addEventListener('wheel', e => { e.preventDefault(); const r = stage.getBoundingClientRect(); view(V.z * Math.exp(-Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode ? 30 : 1))) * .002), e.clientX - r.left, e.clientY - r.top); }, { passive: false });

  // ---- buttons and keys ----
  el.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const { t, k, v, x, kind: kindTo, say: word, go } = b.dataset;
    if (go) { stopSay(); finish(); Promise.resolve(extra[+go].go(im, JSON.parse(last))).catch(err => { console.warn('Mark up', err); toast('Could not open that. Check the connection and try again.', 4000); }); return; }
    if (word) { say.value = word; stopSay(); return; }
    if (t) pickTool(P[t] && GROUP[t] ? P[t] : t); else if (kindTo) pickTool(kindTo); else if (k) set(k, read(k, v));
    else if (x === 'more') { P.more = !P.more; keep(); bar(); }
    else if (x === 'all') { const { c, fc, ...rest } = look(now()); for (const m of marks) if (m.t !== 'blur' && m.t !== 'pho' && (m.t === 'sta') === (sel?.t === 'sta')) Object.assign(m, rest); commit(); toast('They all have this look now. Undo brings the old ones back.', 2600); }
    else if (x === 'undo') turn(undo, redo); else if (x === 'redo') turn(redo, undo); else if (x === 'del') remove(); else if (x === 'done') close(); else if (x) await give(x, b);
    if (el.isConnected && !saying) el.focus({ preventScroll: true });
  });
  async function give(x, b) {
    stopSay(); finish(); b.disabled = true;
    try {
      const file = name.replace(/\.(jpe?g|png|webp|heic|heif|tiff?|gif|bmp)$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) + ' marked.jpg';
      if (x === 'copy') {
        if (!window.ClipboardItem || !navigator.clipboard?.write) throw new Error('this browser cannot copy pictures. Use Save picture.');
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': flatten(im, marks, { most: 2600, type: 'image/png', size: k }) })]); toast('Copied. Paste it into Word or PowerPoint.', 2600);
      } else { const { saveBlob } = await import('./export-run.js?v=2'); saveBlob(await flatten(im, marks, { size: k }), file); toast(`Saved ${file}`, 2600); }
    } catch (err) { console.warn('Mark up', err); toast(`Could not ${x === 'copy' ? 'copy' : 'save'} the picture: ${err.message}`, 5000); }
    b.disabled = false;
  }
  function key(e) {
    if (e.target.closest?.('#markUp select, #markUp input') && !['Escape'].includes(e.key) && !(e.ctrlKey || e.metaKey)) return;
    if (e.target.closest?.('#markUp button') && (e.key === 'Enter' && !draft?.corners || e.key === ' ')) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) { if (k === 'z' || k === 'y') { e.preventDefault(); if (k === 'y' || e.shiftKey) turn(redo, undo); else turn(undo, redo); } return; }
    if (e.altKey) return;
    if (k === 'escape') { e.preventDefault(); if (draft) { draft = null; tap = null; paint(); } else if (sel) { sel = null; bar(); } else close(); }
    else if (k === 'enter') { if (draft?.corners) finish(); else if (sel && NAMED.has(sel.t)) { e.preventDefault(); ask(sel); } }
    else if (k === 'delete' || k === 'backspace') { e.preventDefault(); if (draft?.corners) { draft.corners.pop(); if (draft.corners.length) draft.pts = [...draft.corners, draft.pts.at(-1)]; else draft = null; paint(); } else remove(); }
    else if (k === '0') view(1); else if (k === '+' || k === '=') view(V.z * 1.4); else if (k === '-') view(V.z / 1.4);
    else if (k.startsWith('arrow') && sel) { e.preventDefault(); const d = (e.shiftKey ? 10 : 1), dx = (k === 'arrowright') - (k === 'arrowleft'), dy = (k === 'arrowdown') - (k === 'arrowup'); sel.pts = sel.pts.map((p, i) => (sel.t === 'call' || sel.t === 'sta') && !i ? p : inside([p[0] + dx * d / V.w, p[1] + dy * d / V.h])); commit(); }
    else if (KEY[k] && !e.repeat) pickTool(KEY[k]);
  }
  el.addEventListener('keydown', e => { e.stopPropagation(); key(e); }); el.addEventListener('keyup', e => e.stopPropagation());
  const size = new ResizeObserver(measure); size.observe(stage); measure(); bar(); el.focus({ preventScroll: true });
  let shut = false;
  function close() { if (shut) return; stopSay(); finish(); shut = true; unit.k = 1; size.disconnect(); cancelAnimationFrame(raf); el.remove(); for (const c of [pic, ink]) c.width = c.height = 0; back?.focus?.({ preventScroll: true }); done?.(); }
  return { key, close, get marks() { return JSON.parse(last); } };
}
