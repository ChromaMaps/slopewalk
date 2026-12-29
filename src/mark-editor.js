import { KINDS, LOOK, NAMED, pale, look, clean, draw, hit, handles, labelBox, unit } from './marks.js?v=4';

// ======================================================================
//  MARK UP & CANVA-STYLE ANNOTATOR (src/mark-editor.js):
//  - Floating left vertical icon rail with Canva-style flyout sub-rails:
//      Select · Draw (Pen / Highlighter / Eraser) · Shapes (Box / Rounded / Oval / Triangle / Polygon) · Lines (Line / Arrow) · Text · Blur
//  - Contextual floating top pill bar (only controls for active tool/selection, including Outline None on shapes)
//  - No callout tool on rail and no text preset suggestions
//  - Exports both open(...) for standalone photo mark-up and createCanvaAnnotator(...) for live in-place annotation inside #figPreview
// ======================================================================
const ICON = {
  select: 'M5 3l10 6-4.5 1.2L8 15z',
  draw: 'M4 16l1.2-4.2L14 3l3 3-8.8 8.8z M12 5l3 3',
  pen: 'M4 16l1.2-4.2L14 3l3 3-8.8 8.8z',
  hl: 'M3 16h6 M6 13l7-7 3 3-7 7-3-3z',
  eraser: 'M4 14l6-6 6 6-3 3H7z M10 17h7',
  shape: 'M7.5 3.3a4.2 4.2 0 1 0 0 8.4a4.2 4.2 0 1 0 0-8.4 M9.5 9.5h7v7h-7z',
  box: 'M4 5h12v10H4z',
  rbox: 'M6 5h8a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
  oval: 'M10 5c4 0 7 2 7 5s-3 5-7 5-7-2-7-5 3-5 7-5z',
  tri: 'M10 4l7 12H3z',
  area: 'M4 6l7-3 6 5-2 8-9 1z',
  lineGrp: 'M4 16L16 4',
  line: 'M4 16L16 4',
  arrow: 'M4 16L16 4 M9 4h7v7',
  pline: 'M3 15l4-8 5 5 5-8',
  text: 'M5 5h10 M10 5v11',
  table: 'M3 4.5h14v11H3z M3 8.2h14 M3 11.8h14 M7.8 4.5v11 M12.5 4.5v11',
  blur: 'M4 4h4v4H4z M12 4h4v4h-4z M8 8h4v4H8z M4 12h4v4H4z M12 12h4v4h-4z',
  undo: 'M7 5L3 9l4 4 M3 9h8a5 5 0 0 1 5 5v1',
  redo: 'M13 5l4 4-4 4 M17 9H9a5 5 0 0 0-5 5v1',
  dup: 'M7 7h9v9H7z M4 13V4h9',
  del: 'M4 6h12 M8 6V4h4v2 M6 6l1 11h6l1-11',
};
const NAME = { select: 'Select', draw: 'Draw', pen: 'Pen', marker: 'Marker', hl: 'Highlighter', eraser: 'Eraser', shape: 'Shapes', box: 'Rectangle', rbox: 'Rounded box', oval: 'Oval', tri: 'Triangle', area: 'Polygon', lineGrp: 'Lines', line: 'Line', arrow: 'Arrow', pline: 'Polyline', text: 'Text', table: 'Table', blur: 'Blur', call: 'Callout', sta: 'Station', pho: 'Photo' };
const FLYOUT = {
  draw: [['pen', 'Pen'], ['marker', 'Marker'], ['hl', 'Highlighter'], ['eraser', 'Eraser']],
  shape: [['box', 'Rectangle'], ['rbox', 'Rounded box'], ['oval', 'Oval'], ['tri', 'Triangle'], ['area', 'Polygon']],
  lineGrp: [['line', 'Straight line'], ['arrow', 'Arrow'], ['pline', 'Polyline']],
};
const RAIL = ['select', 'draw', 'shape', 'lineGrp', 'text', 'table', 'blur'];
const groupOf = t => Object.keys(FLYOUT).find(g => FLYOUT[g].some(([k]) => k === t));
const KEY = { v: 'select', p: 'pen', m: 'marker', h: 'hl', e: 'eraser', r: 'box', o: 'oval', g: 'area', l: 'line', a: 'arrow', t: 'text', b: 'blur', c: 'call' };
const HINT = {
  select: 'Click to select or drag. Double-click text or table to edit.',
  pen: 'Draw freehand with fine pen.',
  marker: 'Draw freehand with bold marker.',
  hl: 'Highlight over the figure.',
  eraser: 'Click any mark to erase it.',
  box: 'Drag a rectangle.',
  rbox: 'Drag a rounded rectangle.',
  oval: 'Drag an oval (hold Shift for a circle).',
  tri: 'Drag a triangle.',
  area: 'Click corners to draw a polygon. Click start or double-click to close.',
  line: 'Drag a straight line.',
  arrow: 'Drag from tail to tip.',
  pline: 'Click each point to draw a polyline. Double-click or press Enter to finish.',
  text: 'Click anywhere on the figure to type text.',
  table: 'Drag to place a table. Double-click a table to edit cells.',
  blur: 'Drag over an area to blur.',
  call: 'Drag from feature to label.',
};
// Canva-style illustrated pen nibs for the Draw flyout tray
const PEN_SVG = {
  pen: `<svg viewBox="0 0 46 22" class="penArt" aria-hidden="true"><path d="M2 5h24l14 6-14 6H2z" fill="#eef2f4" stroke="#9aa8b2" stroke-width="1"/><rect x="20" y="5" width="3" height="12" fill="#2f9bff"/><path d="M36 9.3L43 11l-7 1.7z" fill="#2f9bff"/><path d="M6 12c2-3 4 2 6-1" fill="none" stroke="#2f9bff" stroke-width="1.3" stroke-linecap="round"/></svg>`,
  marker: `<svg viewBox="0 0 46 22" class="penArt" aria-hidden="true"><path d="M2 4h22l12 3.5v7L24 18H2z" fill="#eef2f4" stroke="#9aa8b2" stroke-width="1"/><rect x="12" y="4" width="3.5" height="14" fill="#e5484d"/><path d="M36 7.5c4.5 0 6 1.5 6 3.5s-1.5 3.5-6 3.5z" fill="#e5484d"/></svg>`,
  hl: `<svg viewBox="0 0 46 22" class="penArt" aria-hidden="true"><path d="M2 5h22l12 2.5v7L24 17H2z" fill="#eef2f4" stroke="#9aa8b2" stroke-width="1"/><rect x="12" y="5" width="3.5" height="12" fill="#ffc53d"/><path d="M36 7.5l6-1.2v9.4l-6-1.2z" fill="#ffc53d"/></svg>`,
  eraser: `<svg viewBox="0 0 46 22" class="penArt" aria-hidden="true"><rect x="2" y="4" width="34" height="14" rx="4" fill="#f06d85"/><rect x="24" y="4" width="3" height="14" fill="#fff" opacity=".7"/></svg>`,
};
const PEN_PRESET = { pen: { w: 2.5, op: 1 }, marker: { w: 6.5, op: 1 }, hl: { w: 10, op: .38 } };
const COLOURS = { '#ffc53d': 'Yellow', '#ffffff': 'White', '#e5484d': 'Red', '#ff8b3e': 'Orange', '#2f9bff': 'Blue', '#30c48d': 'Green', '#1b2126': 'Black' };
const SHAPES = ['area', 'box', 'oval', 'tri'];
const USES = {
  c: k => k !== 'blur' && k !== 'eraser',
  w: k => !['blur', 'text', 'table', 'sta', 'pho', 'eraser'].includes(k),
  d: k => !['blur', 'text', 'table', 'sta', 'pho', 'pen', 'hl', 'eraser'].includes(k),
  f: k => SHAPES.includes(k),
  tip: k => k === 'call' || k === 'arrow',
  b: k => NAMED.has(k),
  s: k => NAMED.has(k) || k === 'blur' || k === 'pho' || k === 'table',
  e: k => !['blur', 'pho', 'hl', 'table', 'eraser'].includes(k),
  r: k => k === 'box',
};
const lineIcon = d => `<svg viewBox="0 0 34 12" aria-hidden="true"><path d="M3 6h28" stroke-dasharray="${['', '6 5', '.1 5'][d]}"/></svg>`;
const tipIcon = { arrow: '<path d="M3 6h18"/><path d="M31 6L20 1.500l2.500 4.500L20 10.500z" fill="currentColor"/>', open: '<path d="M3 6h27 M23 1l7 5-7 5"/>', dot: '<path d="M3 6h22"/><circle cx="27" cy="6" r="3.500" fill="currentColor"/>', none: '<path d="M3 6h28"/>' };
const STORE = 'sw.marks';
const svg = k => `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${ICON[k] || ICON.box}"/></svg>`;

export function loadImage(src) { return new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error('this picture cannot be read')); im.src = src; }); }
export async function flatten(im, marks, { most = 8000, type = 'image/jpeg', quality = .92, size = 1 } = {}) {
  const k = Math.min(1, most / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  const g = c.getContext('2d', { willReadFrequently: true }); if (!g) throw new Error('the picture is too large for this browser'); g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, c.width, c.height); const was = unit.k; unit.k = size; try { draw(g, marks, c.width, c.height, im); } finally { unit.k = was; }
  const b = await new Promise(ok => c.toBlob(ok, type, quality)); c.width = c.height = 0; if (!b) throw new Error('the browser ran out of memory'); return b;
}

function loadPrefs() {
  const P = { c: '#ffc53d', ...LOOK, draw: 'pen', shape: 'box', lineGrp: 'arrow', more: false };
  try {
    const s = JSON.parse(localStorage.getItem(STORE)) || {};
    if (/^#[0-9a-f]{6}$/i.test(s.c)) P.c = s.c;
    Object.assign(P, look(s));
    for (const g in FLYOUT) if (FLYOUT[g].some(([k]) => k === s[g])) P[g] = s[g];
    P.more = s.more === true;
  } catch (e) {}
  return P;
}
function savePrefs(P) { try { localStorage.setItem(STORE, JSON.stringify(P)); } catch (e) {} }

function renderStyleBar(styleEl, { k, m, marksCount, moreOpen }) {
  const realK = k === 'rbox' ? 'box' : k === 'marker' ? 'pen' : k === 'pline' ? 'line' : k;
  const isShape = SHAPES.includes(realK), has = x => realK && USES[x](realK);
  const row = (t, x, h) => has(x) ? `<section><h4>${t}</h4>${h}</section>` : '';
  const aa = (b, t) => [b, `<span class="aa ${b}">Aa</span>`, t];
  const wide = (x, v, a, b, s, t, name) => `<label class="muR"><input type="range" data-k="${x}" min="${a}" max="${b}" step="${s}" value="${v}" aria-label="${name}"><output>${t}</output></label>`;
  const swatches = (key, v, first = '') => `<div class="muSw" role="group">${first}${Object.entries(COLOURS).map(([c, n]) => `<button type="button" data-k="${key}" data-v="${c}" class="${v === c ? 'on' : ''}" aria-pressed="${v === c}" style="--c:${c}" title="${n}" aria-label="${n}"></button>`).join('')}<label class="own${v && !COLOURS[v] ? ' on' : ''}" style="--c:${v && !COLOURS[v] ? v : 'conic-gradient(#e5484d,#ffc53d,#30c48d,#2f9bff,#a56bff,#e5484d)'}" title="Any colour"><input type="color" data-k="${key}" value="${v || '#ffc53d'}" aria-label="Any colour"></label></div>`;
  const seg = (key, v, list) => `<div class="muSeg" role="group">${list.map(([x, inner, title]) => `<button type="button" data-k="${key}" data-v="${x}" class="${String(v) === String(x) ? 'on' : ''}" aria-pressed="${String(v) === String(x)}" title="${title || inner}" aria-label="${title || inner}">${inner}</button>`).join('')}</div>`;
  const more = [
    row('Fill colour', 'f', swatches('fc', m.fc, `<button type="button" class="same${m.fc ? '' : ' on'}" data-k="fc" data-v="" aria-pressed="${!m.fc}" title="Same as outline" aria-label="Same as outline">=</button>`)),
    row('Line', 'd', seg('d', m.d, [[0, lineIcon(0), 'Solid'], [1, lineIcon(1), 'Dashed'], [2, lineIcon(2), 'Dotted']])),
    row('Arrow end', 'tip', seg('tip', m.tip, Object.entries(tipIcon).map(([x, h]) => [x, `<svg viewBox="0 0 34 12" aria-hidden="true">${h}</svg>`, { arrow: 'Arrow', open: 'Open arrow', dot: 'Dot', none: 'Nothing' }[x]]))),
    row('Label', 'b', seg('b', m.b, [aa('plain', 'Text only'), aa('white', 'White'), aa('boxed', 'Boxed'), aa('dark', 'Dark'), aa('colour', 'Colour')])),
    row('Corners', 'r', seg('r', m.r, [[true, 'Round'], [false, 'Square']])),
    row('Edge', 'e', seg('e', m.e, [['none', 'None'], ['shadow', 'Shadow'], ['white', 'Outline']])),
    marksCount > 1 && has('e') ? `<button type="button" class="muAll" data-x="all" title="Everything except the colours">Apply to all</button>` : '',
  ].join('');
  const wMin = isShape ? 0 : 1, wVal = isShape ? m.w : Math.max(1, m.w), wOut = wVal === 0 ? 'None' : wVal;
  const tblBtns = realK === 'table' ? `<section><h4>Rows</h4><div class="muSeg"><button type="button" data-tx="r-" title="Remove row">−</button><button type="button" data-tx="r+" title="Add row">+</button></div></section><section><h4>Cols</h4><div class="muSeg"><button type="button" data-tx="c-" title="Remove column">−</button><button type="button" data-tx="c+" title="Add column">+</button></div></section><button type="button" class="muMore" data-tx="edit">Edit cells</button>` : '';
  const html = !realK || realK === 'eraser' ? '' : `<div class="muBar">
    ${has('c') ? `<section>${swatches('c', m.c)}</section>` : ''}
    ${row(isShape ? 'Outline' : 'Width', 'w', `${isShape ? `<button type="button" class="muNoW${wVal === 0 ? ' on' : ''}" data-k="w" data-v="${wVal === 0 ? 3 : 0}" aria-pressed="${wVal === 0}" title="Toggle outline">None</button>` : ''}${wide('w', wVal, wMin, 12, .5, wOut, isShape ? 'Outline' : 'Thickness')}`)}
    ${row('Fill', 'f', wide('f', m.f, 0, 1, .05, m.f ? Math.round(m.f * 100) + '%' : 'None', 'Fill'))}
    ${row(realK === 'blur' ? 'Strength' : 'Size', 's', seg('s', m.s, [[0, 'S', 'Small'], [1, 'M', 'Medium'], [2, 'L', 'Large']]))}
    ${tblBtns}
    ${more ? `<button type="button" class="muMore${moreOpen ? ' on' : ''}" data-x="more" aria-expanded="${moreOpen}">More</button>` : ''}
  </div>${more && moreOpen ? `<div class="muPop">${more}</div>` : ''}`;
  styleEl.style.setProperty('--m', m.c);
  styleEl.style.setProperty('--mi', pale(m.c) ? '#14191d' : '#fff');
  return html;
}

const railHtml = () => `<div class="muTools">${RAIL.map(k => {
  const n = NAME[k] || k;
  return `<button type="button" data-t="${k}" title="${n}" aria-label="${n}">${svg(k)}</button>`;
}).join('')}</div><div class="muFly" hidden></div>`;

const DEFAULT_TABLE = () => [['Header 1', 'Header 2', 'Header 3'], ['', '', ''], ['', '', '']];
function openTableEditor(m, onSave) {
  if (document.getElementById('fpTblEd')) return;
  const rows = (m.rows || DEFAULT_TABLE()).map(r => [...r]);
  const dlg = document.createElement('div'); dlg.id = 'fpTblEd'; dlg.className = 'fgMod'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-label', 'Edit table cells');
  const shut = () => { removeEventListener('keydown', key_, true); dlg.remove(); onSave(rows); };
  const key_ = e => { if (e.key === 'Escape') { e.preventDefault(); shut(); e.stopImmediatePropagation(); } };
  addEventListener('keydown', key_, true);
  const render = () => {
    const cn = Math.max(1, ...rows.map(r => r.length));
    dlg.innerHTML = `<div class="fgModCard fpTblCard"><div class="hd"><b>Edit Table</b><button type="button" data-a="x" aria-label="Close">✕</button></div>
      <div class="fpTblWrap"><table>${rows.map((row, ri) => `<tr>${Array.from({ length: cn }, (_, ci) => `<td><input type="text" data-r="${ri}" data-c="${ci}" value="${String(row[ci] ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}" placeholder="${ri === 0 ? 'Header' : ''}"></td>`).join('')}</tr>`).join('')}</table></div>
      <div class="ft"><div class="fpTblBtns"><button type="button" class="gb" data-a="r+">+ Row</button><button type="button" class="gb" data-a="r-">− Row</button><button type="button" class="gb" data-a="c+">+ Col</button><button type="button" class="gb" data-a="c-">− Col</button></div><button type="button" class="gb pri" data-a="x">Done</button></div></div>`;
  };
  document.body.appendChild(dlg);
  render();
  dlg.addEventListener('input', e => {
    const { r, c } = e.target.dataset; if (r === undefined) return;
    rows[+r][+c] = e.target.value.slice(0, 60);
    onSave(rows);
  });
  dlg.addEventListener('click', e => {
    if (e.target === dlg) return shut();
    const a = e.target.closest('button')?.dataset.a; if (!a) return;
    const cn = Math.max(1, ...rows.map(r => r.length));
    if (a === 'x') return shut();
    if (a === 'r+' && rows.length < 12) rows.push(Array(cn).fill(''));
    else if (a === 'r-' && rows.length > 1) rows.pop();
    else if (a === 'c+' && cn < 8) rows.forEach((r, i) => r.push(i === 0 ? `Header ${cn + 1}` : ''));
    else if (a === 'c-' && cn > 1) rows.forEach(r => r.pop());
    render(); onSave(rows);
  });
}

function renderPenFlyout(flyEl, { tool, P, penCard }) {
  const opPct = Math.round((P.op ?? (tool === 'hl' ? .38 : 1)) * 100);
  flyEl.className = 'muFly muPenTray';
  flyEl.innerHTML = `${['pen', 'marker', 'hl', 'eraser'].map(k => `<button type="button" class="penBtn${k === tool ? ' on' : ''}" data-kind="${k}" title="${NAME[k]}" aria-label="${NAME[k]}">${PEN_SVG[k]}</button>`).join('')}
    <hr class="penDiv">
    <label class="penCol" style="--c:${P.c}" title="Pen colour"><input type="color" data-pk="c" value="${P.c}" aria-label="Pen colour"></label>
    <button type="button" class="penWtBtn${penCard ? ' on' : ''}" data-pen="card" title="Weight & Transparency" aria-label="Weight and Transparency" aria-expanded="${penCard}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14" stroke-width="1.4"/><path d="M3 10h14" stroke-width="2.4"/><path d="M3 15.5h14" stroke-width="3.6"/></svg></button>
    ${penCard ? `<div class="muPenCard">
      <label class="pcRow"><span>Weight</span><div class="pcCtrl"><input type="range" data-pk="w" min="1" max="12" step="0.5" value="${P.w}"><output>${P.w}</output></div></label>
      <label class="pcRow"><span>Transparency</span><div class="pcCtrl"><input type="range" data-pk="op" min="10" max="100" step="5" value="${opPct}"><output>${opPct}</output></div></label>
    </div>` : ''}`;
}
function drawSelection(g, sel, w, h, image) {
  const X = sel.pts.map(p => [p[0] * w, p[1] * h]), isLinear = sel.t === 'line' || sel.t === 'arrow' || sel.t === 'call';
  if (!isLinear) {
    if (NAMED.has(sel.t) && !labelBox(sel)) { g.save(); g.globalAlpha = 0; draw(g, [sel], w, h, image); g.restore(); }
    const b = labelBox(sel);
    const r = NAMED.has(sel.t) && b ? b : [Math.min(...X.map(p => p[0])), Math.min(...X.map(p => p[1])), 0, 0];
    if (!r[2]) { r[2] = Math.max(...X.map(p => p[0])) - r[0]; r[3] = Math.max(...X.map(p => p[1])) - r[1]; }
    g.save();
    g.strokeStyle = '#4fd1c5'; g.lineWidth = 1.5; g.setLineDash([]);
    g.strokeRect(r[0] - 4, r[1] - 4, r[2] + 8, r[3] + 8);
    g.restore();
  }
  for (const [x, y] of handles(sel)) {
    g.beginPath(); g.arc(x * w, y * h, 5.5, 0, 7);
    g.fillStyle = '#ffffff'; g.fill();
    g.lineWidth = 1.8; g.strokeStyle = '#4fd1c5'; g.stroke();
  }
}

// ======================================================================
//  STANDALONE MARK-UP MODAL (used for individual photos & 4-up grid slots)
// ======================================================================
export async function open({ name, src, marks: given, save, done, toast, esc, more: extra = [], size: k = 1 }) {
  const im = await loadImage(src); unit.k = k; const P = loadPrefs();
  let marks = clean(given), last = JSON.stringify(marks), undo = [], redo = [], tool = 'select', fly = '', sel = null, draft = null, drag = null, saying = null, over = false, raf = 0;
  const el = document.createElement('div'); el.id = 'markUp'; el.tabIndex = -1; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Mark up ' + name);
  el.innerHTML = `<div class="muHead"><div class="muTop"><button type="button" data-x="undo" title="Undo (Ctrl+Z)" aria-label="Undo">${svg('undo')}</button><button type="button" data-x="redo" title="Redo (Ctrl+Y)" aria-label="Redo">${svg('redo')}</button><button type="button" data-x="dup" title="Duplicate (Ctrl+D)" aria-label="Duplicate" hidden>${svg('dup')}</button><button type="button" data-x="del" title="Delete (Del)" aria-label="Delete" hidden>${svg('del')}</button></div>
      <div class="muStyle" role="group" aria-label="Style"></div>
      <div class="muAct">${extra.map((b, i) => `<button type="button" class="gb" data-go="${i}" title="${esc(b.title || '')}">${esc(b.text)}</button>`).join('')}<button type="button" class="gb" data-x="copy">Copy</button><button type="button" class="gb" data-x="file">Save picture</button><button type="button" class="gb muDone" data-x="done">Done</button></div></div>
    <div class="muRail" role="toolbar" aria-label="Marking tools">${railHtml()}</div>
    <p class="muHint" role="status"></p>
    <div class="muStage"><canvas class="muPic"></canvas><canvas class="muInk"></canvas><input type="text" class="muSay" maxlength="80" aria-label="Label text" hidden></div>`;
  document.body.appendChild(el);
  const q = s => el.querySelector(s), stage = q('.muStage'), style = q('.muStyle'), flyEl = q('.muFly'), pic = q('.muPic'), ink = q('.muInk'), say = q('.muSay'), back = document.activeElement;

  const V = { x: 0, y: 0, w: 1, h: 1, z: 1 }; let sw = 1, sh = 1, dpr = 1, picAt = '', drawn = null;
  function view(z = V.z, px = sw / 2, py = sh / 2) {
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
    if (sel && !draft && !saying) drawSelection(g, sel, V.w, V.h, im);
  }

  const kind = () => sel ? sel.t : tool === 'select' ? '' : tool, now = () => sel || P;
  let penCard = false;
  function paintFly() {
    if (!fly || !FLYOUT[fly]) { flyEl.hidden = true; penCard = false; return; }
    flyEl.hidden = false;
    if (fly === 'draw') { renderPenFlyout(flyEl, { tool, P, penCard }); return; }
    flyEl.className = 'muFly';
    flyEl.innerHTML = FLYOUT[fly].map(([k, lbl]) => `<button type="button" data-kind="${k}" class="${k === tool ? 'on' : ''}" title="${lbl}" aria-label="${lbl}">${svg(k)}<span>${lbl}</span></button>`).join('');
  }
  function bar() {
    const activeRail = groupOf(tool) || tool;
    for (const b of el.querySelectorAll('.muTools [data-t]')) { const on = b.dataset.t === activeRail; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    paintFly();
    const html = renderStyleBar(style, { k: kind(), m: now(), marksCount: marks.length, moreOpen: P.more });
    if (html !== drawn) style.innerHTML = drawn = html;
    q('[data-x=undo]').disabled = !undo.length; q('[data-x=redo]').disabled = !redo.length;
    q('[data-x=del]').hidden = !sel; q('[data-x=dup]').hidden = !sel;
    q('.muHint').textContent = HINT[tool] || ''; stage.dataset.t = tool; paint();
  }
  function set(k, v, last = true) {
    if (sel?.t !== 'sta' && sel?.t !== 'pho') P[k] = v;
    if (sel) sel[k] = v;
    const realK = kind() === 'rbox' ? 'box' : kind();
    if (k === 'w' && v === 0 && SHAPES.includes(realK) && (now().f || 0) === 0) { if (sel) sel.f = .25; else P.f = .25; }
    if (last) { savePrefs(P); if (sel) commit(); else bar(); } else paint();
  }
  const read = (k, v) => ['w', 'f', 'd', 's'].includes(k) ? +v : k === 'r' ? v === 'true' : v;
  style.addEventListener('input', e => { const { k } = e.target.dataset; if (!k) return; set(k, read(k, e.target.value), false); const o = e.target.parentElement.querySelector('output'); if (o) o.textContent = k === 'f' ? (+e.target.value ? Math.round(e.target.value * 100) + '%' : 'None') : k === 'w' && +e.target.value === 0 ? 'None' : e.target.value; });
  style.addEventListener('change', e => { const { k } = e.target.dataset; if (k) { set(k, read(k, e.target.value)); el.focus({ preventScroll: true }); } });
  function commit() { const all = JSON.stringify(clean(marks)); if (all !== last) { undo.push(last); if (undo.length > 200) undo.shift(); redo = []; last = all; save(JSON.parse(all)); } bar(); }
  function turn(from, to) { if (!from.length) return; stopSay(); draft = null; to.push(last); last = from.pop(); marks = JSON.parse(last); sel = null; save(JSON.parse(last)); bar(); }
  function pickTool(t) {
    stopSay(); finish();
    if (t === 'rbox') { P.r = true; savePrefs(P); } else if (t === 'box') { P.r = false; savePrefs(P); }
    if (PEN_PRESET[t]) { Object.assign(P, PEN_PRESET[t]); savePrefs(P); }
    tool = t; const g = groupOf(t); if (g) { P[g] = t; savePrefs(P); }
    if (t !== 'select') sel = null;
    bar();
  }
  function remove() { if (!sel) return; marks = marks.filter(m => m !== sel); sel = null; commit(); }
  function dup() { if (!sel) return; const copy = JSON.parse(JSON.stringify(sel)); copy.pts = copy.pts.map(([x, y]) => [Math.min(.98, x + .025), Math.min(.98, y + .025)]); marks.push(copy); sel = copy; commit(); }

  function sit() { const b = labelBox(saying) || [saying.pts.at(-1)[0] * V.w, saying.pts.at(-1)[1] * V.h, 0, 0], w = 230; say.style.left = Math.max(4, Math.min(sw - w - 4, V.x + b[0] + b[2] / 2 - w / 2)) + 'px'; say.style.top = Math.max(4, Math.min(sh - 40, V.y + b[1] + b[3] / 2 - 18)) + 'px'; }
  function ask(m) { saying = m; sel = m; say.value = m.text || ''; say.hidden = false; bar(); show(); sit(); say.focus(); say.select(); }
  function stopSay() {
    if (!saying) return; const m = saying; saying = null; say.hidden = true; m.text = say.value.replace(/\s+/g, ' ').trim();
    if (!m.text) { marks = marks.filter(x => x !== m); sel = null; }
    commit(); el.focus({ preventScroll: true });
  }
  say.addEventListener('keydown', e => { e.stopPropagation(); if (e.isComposing) return; if (e.key === 'Enter') stopSay(); else if (e.key === 'Escape') { say.value = saying?.text || ''; stopSay(); } });
  say.addEventListener('blur', () => stopSay());

  const at = e => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left - V.x) / V.w, (e.clientY - r.top - V.y) / V.h]; }, inside = p => p.map(v => Math.max(0, Math.min(1, v))), far = (a, b) => Math.hypot((a[0] - b[0]) * V.w, (a[1] - b[1]) * V.h);
  function add(m) { marks.push(m); sel = m; if (m.t === 'call' || m.t === 'text') { if (m.text) commit(); else ask(m); } else commit(); }
  function finish() {
    if (!draft?.corners) { draft = null; return; }
    const { corners, ...m } = draft; draft = null; m.pts = corners.filter((p, i) => !i || far(p, corners[i - 1]) > 4); if (m.pts.length >= KINDS[m.t]) add(m); else paint();
  }
  const fingers = new Map(); let pinch = null, tap = null;
  ink.addEventListener('pointerdown', e => {
    e.preventDefault(); fly = ''; paintFly(); if (saying) { stopSay(); return; } el.focus({ preventScroll: true });
    fingers.set(e.pointerId, [e.clientX, e.clientY]); try { ink.setPointerCapture(e.pointerId); } catch (err) {}
    if (e.pointerType === 'touch' && fingers.size === 2) { if (drag?.was) sel.pts = drag.was; drag = null; if (!draft?.corners) draft = null; pinch = spread(); paint(); return; }
    if (fingers.size > 1) return;
    if (e.button === 1 || e.button === 2) { drag = { pan: [e.clientX - V.x, e.clientY - V.y] }; stage.classList.add('pan'); return; } if (e.button) return;
    const p = at(e), X = p[0] * V.w, Y = p[1] * V.h, grip = e.pointerType === 'touch' ? 18 : 10;
    if (tool === 'eraser') { const i = hit(marks, X, Y, V.w, V.h, grip); if (i >= 0) { marks.splice(i, 1); sel = null; commit(); } return; }
    if (sel && !draft) { const h = handles(sel).find(([x, y]) => Math.hypot(x * V.w - X, y * V.h - Y) <= grip); if (h) { drag = { move: h[2], was: sel.pts }; return; } }
    if (tool === 'select') { const i = hit(marks, X, Y, V.w, V.h, grip - 2); sel = marks[i] || null; if (sel) drag = { from: p, was: sel.pts, label: sel.t === 'sta' || sel.t === 'call' && onLabel(sel, X, Y) }; else if (V.z > 1) { drag = { pan: [e.clientX - V.x, e.clientY - V.y] }; stage.classList.add('pan'); } bar(); return; }
    if (p.some(v => v < 0 || v > 1) && !draft) return;
    const a = inside(p), realT = tool === 'rbox' ? 'box' : tool === 'marker' ? 'pen' : tool === 'pline' ? 'line' : tool, base = { t: realT, c: P.c, ...look({ ...P, t: realT }), ...(tool === 'rbox' ? { r: true } : tool === 'box' ? { r: false } : {}) }; sel = null;
    if (realT === 'text') { add({ ...base, text: '', pts: [a] }); return; }
    if (draft?.corners) { const c = draft.corners; if (draft.t === 'area' && c.length > 2 && far(a, c[0]) < grip) { finish(); return; } tap = { a, next: true }; c.push(a); draft.pts = [...c, a]; paint(); return; }
    if (realT === 'area' || tool === 'pline') { tap = { a, next: true }; draft = { ...base, corners: [a], pts: [a, a] }; paint(); return; }
    tap = { a }; draft = realT === 'call' ? { ...base, text: 'Label', pts: [a, a] } : realT === 'table' ? { ...base, rows: DEFAULT_TABLE(), pts: [a, a] } : { ...base, pts: [a, a] }; paint();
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
      const xs = drag.was.map(v => v[0]), ys = drag.was.map(v => v[1]); dx = Math.max(-Math.max(...xs), Math.min(1 - Math.min(...xs), dx)); dy = Math.max(-Math.max(...ys), Math.min(1 - Math.min(...ys), dy));
      sel.pts = drag.was.map((v, i) => drag.label && !i ? v : [v[0] + dx, v[1] + dy]); paint(); return;
    }
    if (draft?.corners) { draft.pts = [...draft.corners, inside(p)]; paint(); return; }
    if (draft && tap) {
      const a = inside(p), free = draft.t === 'pen' || draft.t === 'hl';
      if (free) { for (const ev of e.getCoalescedEvents?.() || [e]) { const v = inside(at(ev)); if (far(v, draft.pts.at(-1)) > 3 && draft.pts.length < 2900) draft.pts.push(v); } }
      else draft.pts = [draft.pts[0], e.shiftKey ? square(draft.pts[0], a) : a];
      paint(); return;
    }
    if (tool === 'select' || sel) { const X = p[0] * V.w, Y = p[1] * V.h, h = sel && handles(sel).some(([x, y]) => Math.hypot(x * V.w - X, y * V.h - Y) <= 10), on = h || tool === 'select' && hit(marks, X, Y, V.w, V.h) >= 0; if (on !== over) { over = on; stage.classList.toggle('grab', on); } }
  });
  function square(a, b) {
    const dx = (b[0] - a[0]) * V.w, dy = (b[1] - a[1]) * V.h; if (['box', 'oval', 'tri', 'blur'].includes(draft.t)) { const s = Math.min(Math.abs(dx), Math.abs(dy)); return inside([a[0] + Math.sign(dx) * s / V.w, a[1] + Math.sign(dy) * s / V.h]); }
    const r = Math.hypot(dx, dy), w = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4; return inside([a[0] + r * Math.cos(w) / V.w, a[1] + r * Math.sin(w) / V.h]);
  }
  function release(e) {
    fingers.delete(e.pointerId); if (pinch) { if (!fingers.size) pinch = null; return; }
    if (drag) { const d = drag; drag = null; stage.classList.remove('pan'); if (e.type === 'pointercancel' && d.was) sel.pts = d.was; if (!d.pan) commit(); return; }
    if (!draft || !tap) return; const t = tap; tap = null; if (e.type === 'pointercancel') { if (!t.next) draft = null; paint(); return; } if (t.next) return;
    const m = draft, b = inside(at(e)), moved = m.t === 'pen' || m.t === 'hl' ? m.pts.length > 3 : far(t.a, b) > 5;
    if (m.t === 'line' && !moved) { m.corners = [t.a]; m.pts = [t.a, t.a]; paint(); return; }
    draft = null; if (m.t === 'call') { m.text = ''; if (!moved) m.pts[1] = inside([t.a[0] + (t.a[0] > .75 ? -.12 : .12), t.a[1] + (t.a[1] < .2 ? .12 : -.12)]); } else if (!moved) { paint(); return; }
    add(m);
  }
  ink.addEventListener('pointerup', release); ink.addEventListener('pointercancel', release);
  ink.addEventListener('dblclick', e => {
    if (draft?.corners) { finish(); return; } const p = at(e), i = hit(marks, p[0] * V.w, p[1] * V.h, V.w, V.h), m = marks[i]; if (tool === 'select' && m && NAMED.has(m.t)) ask(m); else if (tool === 'select' && m?.t === 'table') { sel = m; openTableEditor(m, rows => { if (sel) { sel.rows = rows.map(r => [...r]); commit(); } }); }
  });
  ink.addEventListener('contextmenu', e => e.preventDefault());
  stage.addEventListener('wheel', e => { e.preventDefault(); const r = stage.getBoundingClientRect(); view(V.z * Math.exp(-Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode ? 30 : 1))) * .002), e.clientX - r.left, e.clientY - r.top); }, { passive: false });

  el.addEventListener('input', e => {
    const pk = e.target.dataset.pk; if (!pk) return;
    const v = pk === 'op' ? (+e.target.value) / 100 : pk === 'w' ? +e.target.value : e.target.value;
    P[pk] = v; savePrefs(P);
    if (pk === 'c') { const lbl = flyEl.querySelector('.penCol'); if (lbl) lbl.style.setProperty('--c', v); }
    const o = e.target.nextElementSibling; if (o?.tagName === 'OUTPUT') o.textContent = e.target.value;
    bar();
  });
  el.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const { t, k, v, x, kind: kindTo, go, pen } = b.dataset;
    if (pen === 'card') { penCard = !penCard; paintFly(); return; }
    if (go) { stopSay(); finish(); Promise.resolve(extra[+go].go(im, JSON.parse(last))).catch(err => { console.warn('Mark up', err); toast('Could not open that. Check the connection and try again.', 4000); }); return; }
    if (t) {
      if (FLYOUT[t]) { fly = fly === t ? '' : t; pickTool(P[t] || FLYOUT[t][0][0]); }
      else { fly = ''; pickTool(t); }
    } else if (kindTo) { if (fly !== 'draw') fly = ''; pickTool(kindTo); }
    else if (k) set(k, read(k, v));
    else if (x === 'more') { P.more = !P.more; savePrefs(P); bar(); }
    else if (x === 'all') { const { c, fc, ...rest } = look(now()); for (const m of marks) if (m.t !== 'blur' && m.t !== 'pho' && (m.t === 'sta') === (sel?.t === 'sta')) Object.assign(m, rest); commit(); toast('Applied to all marks.', 2200); }
    else if (x === 'undo') turn(undo, redo); else if (x === 'redo') turn(redo, undo); else if (x === 'dup') dup(); else if (x === 'del') remove(); else if (x === 'done') close(); else if (x) await give(x, b);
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
    if (e.ctrlKey || e.metaKey) { if (k === 'z' || k === 'y') { e.preventDefault(); if (k === 'y' || e.shiftKey) turn(redo, undo); else turn(undo, redo); } else if (k === 'd' && sel) { e.preventDefault(); dup(); } return; }
    if (e.altKey) return;
    if (k === 'escape') { e.preventDefault(); if (fly) { fly = ''; paintFly(); } else if (draft) { draft = null; tap = null; paint(); } else if (sel) { sel = null; bar(); } else close(); }
    else if (k === 'enter') { if (draft?.corners) finish(); else if (sel && NAMED.has(sel.t)) { e.preventDefault(); ask(sel); } }
    else if (k === 'delete' || k === 'backspace') { e.preventDefault(); if (draft?.corners) { draft.corners.pop(); if (draft.corners.length) draft.pts = [...draft.corners, draft.pts.at(-1)]; else draft = null; paint(); } else remove(); }
    else if (k === '0') view(1); else if (k === '+' || k === '=') view(V.z * 1.4); else if (k === '-') view(V.z / 1.4);
    else if (k.startsWith('arrow') && sel) { e.preventDefault(); const d = (e.shiftKey ? 10 : 1), dx = (k === 'arrowright') - (k === 'arrowleft'), dy = (k === 'arrowdown') - (k === 'arrowup'); sel.pts = sel.pts.map((p, i) => (sel.t === 'call' || sel.t === 'sta') && !i ? p : inside([p[0] + dx * d / V.w, p[1] + dy * d / V.h])); commit(); }
    else if (KEY[k] && !e.repeat) { fly = ''; pickTool(KEY[k]); }
  }
  el.addEventListener('keydown', e => { e.stopPropagation(); key(e); }); el.addEventListener('keyup', e => e.stopPropagation());
  const size = new ResizeObserver(measure); size.observe(stage); measure(); bar(); el.focus({ preventScroll: true });
  let shut = false;
  function close() { if (shut) return; stopSay(); finish(); shut = true; unit.k = 1; size.disconnect(); cancelAnimationFrame(raf); el.remove(); for (const c of [pic, ink]) c.width = c.height = 0; back?.focus?.({ preventScroll: true }); done?.(); }
  return { key, close, get marks() { return JSON.parse(last); } };
}

// ======================================================================
//  IN-PLACE CANVA ANNOTATOR FOR FIGURE PREVIEW (#figPreview)
//  Mounts the floating left Canva rail + flyout + contextual top style bar directly onto #figPreview.
//  Draws live on the active figure's picture area without leaving Preview!
// ======================================================================
export function createCanvaAnnotator({ root, railHost, styleHost, hintEl, getTarget, onMarksChange, toast }) {
  const P = loadPrefs();
  let tool = 'select', fly = '', penCard = false, sel = null, draft = null, drag = null, saying = null, tap = null, drawn = null;
  let undo = [], redo = [], activeId = '', last = '[]';

  railHost.innerHTML = railHtml();
  const flyEl = railHost.querySelector('.muFly');
  const say = document.createElement('input');
  say.type = 'text'; say.className = 'muSay fpSay'; say.maxLength = 80; say.hidden = true; say.setAttribute('aria-label', 'Label text');
  root.appendChild(say);

  const curTarget = () => getTarget();
  const marksOf = () => curTarget()?.marks || [];
  const kind = () => sel ? sel.t : tool === 'select' ? '' : tool, now = () => sel || P;

  function syncTarget() {
    const t = curTarget();
    const id = t?.id || '';
    if (id !== activeId) {
      stopSay(); finish();
      activeId = id; sel = null; draft = null; drag = null;
      undo = []; redo = [];
      last = JSON.stringify(clean(marksOf()));
    }
    bar();
  }
  function paintFly() {
    if (!fly || !FLYOUT[fly]) { flyEl.hidden = true; penCard = false; return; }
    flyEl.hidden = false;
    if (fly === 'draw') { renderPenFlyout(flyEl, { tool, P, penCard }); return; }
    flyEl.className = 'muFly';
    flyEl.innerHTML = FLYOUT[fly].map(([k, lbl]) => `<button type="button" data-kind="${k}" class="${k === tool ? 'on' : ''}" title="${lbl}" aria-label="${lbl}">${svg(k)}<span>${lbl}</span></button>`).join('');
  }
  function bar() {
    const activeRail = groupOf(tool) || tool;
    for (const b of railHost.querySelectorAll('.muTools [data-t]')) { const on = b.dataset.t === activeRail; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    paintFly();
    const t = curTarget();
    const uBtn = root.querySelector('[data-cx=undo]'), rBtn = root.querySelector('[data-cx=redo]'), dBtn = root.querySelector('[data-cx=del]'), pBtn = root.querySelector('[data-cx=dup]');
    if (uBtn) uBtn.disabled = !undo.length;
    if (rBtn) rBtn.disabled = !redo.length;
    if (dBtn) dBtn.hidden = !sel;
    if (pBtn) pBtn.hidden = !sel;
    const html = t?.editable ? renderStyleBar(styleHost, { k: kind(), m: now(), marksCount: marksOf().length, moreOpen: P.more }) : '';
    if (html !== drawn) styleHost.innerHTML = drawn = html;
    if (hintEl) hintEl.textContent = t?.editable ? (HINT[tool] || '') : '';
    drawOverlay();
  }
  function drawOverlay() {
    const t = curTarget();
    if (!t?.ink) return;
    const { ink, rect, w, h, marks, image, sizeK = 1 } = t;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const cw = Math.max(1, Math.round(rect.width * dpr)), ch = Math.max(1, Math.round(rect.height * dpr));
    if (ink.width !== cw || ink.height !== ch) { ink.width = cw; ink.height = ch; }
    const g = ink.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, rect.width, rect.height);
    if (!w || !h) return;
    const wasK = unit.k; unit.k = sizeK;
    try {
      if (draft) {
        g.save(); g.beginPath(); g.rect(0, 0, w, h); g.clip();
        draw(g, [draft], w, h, image);
        g.restore();
      }
      if (sel && !draft && !saying) drawSelection(g, sel, w, h, image);
    } finally { unit.k = wasK; }
  }
  function commit() {
    const t = curTarget(); if (!t?.editable) return;
    const selIdx = sel ? t.marks.indexOf(sel) : -1;
    const cleaned = clean(t.marks), all = JSON.stringify(cleaned);
    if (all !== last) {
      undo.push(last); if (undo.length > 150) undo.shift(); redo = []; last = all;
      t.marks.splice(0, t.marks.length, ...JSON.parse(all));
      sel = selIdx >= 0 && selIdx < t.marks.length ? t.marks[selIdx] : null;
      onMarksChange(t.id, JSON.parse(all));
    }
    bar();
  }
  function turn(from, to) {
    const t = curTarget(); if (!t?.editable || !from.length) return;
    stopSay(); draft = null; to.push(last); last = from.pop();
    const nextMarks = JSON.parse(last);
    t.marks.splice(0, t.marks.length, ...nextMarks); sel = null;
    onMarksChange(t.id, JSON.parse(last));
    bar();
  }
  function set(k, v, lastVal = true) {
    if (sel?.t !== 'sta' && sel?.t !== 'pho') P[k] = v;
    if (sel) sel[k] = v;
    const realK = kind() === 'rbox' ? 'box' : kind();
    if (k === 'w' && v === 0 && SHAPES.includes(realK) && (now().f || 0) === 0) { if (sel) sel.f = .25; else P.f = .25; }
    if (lastVal) { savePrefs(P); if (sel) commit(); else bar(); } else { const t = curTarget(); if (sel && t) onMarksChange(t.id, clean(t.marks), true); drawOverlay(); }
  }
  const read = (k, v) => ['w', 'f', 'd', 's'].includes(k) ? +v : k === 'r' ? v === 'true' : v;
  styleHost.addEventListener('input', e => { const { k } = e.target.dataset; if (!k) return; set(k, read(k, e.target.value), false); const o = e.target.parentElement.querySelector('output'); if (o) o.textContent = k === 'f' ? (+e.target.value ? Math.round(e.target.value * 100) + '%' : 'None') : k === 'w' && +e.target.value === 0 ? 'None' : e.target.value; });
  styleHost.addEventListener('change', e => { const { k } = e.target.dataset; if (k) set(k, read(k, e.target.value)); });

  function pickTool(t) {
    stopSay(); finish();
    if (t === 'rbox') { P.r = true; savePrefs(P); } else if (t === 'box') { P.r = false; savePrefs(P); }
    if (PEN_PRESET[t]) { Object.assign(P, PEN_PRESET[t]); savePrefs(P); }
    tool = t; const g = groupOf(t); if (g) { P[g] = t; savePrefs(P); }
    if (t !== 'select') sel = null;
    bar();
  }
  function remove() { const t = curTarget(); if (!sel || !t?.editable) return; const i = t.marks.indexOf(sel); if (i >= 0) t.marks.splice(i, 1); sel = null; commit(); }
  function dup() { const t = curTarget(); if (!sel || !t?.editable) return; const copy = JSON.parse(JSON.stringify(sel)); copy.pts = copy.pts.map(([x, y]) => [Math.min(.98, x + .025), Math.min(.98, y + .025)]); t.marks.push(copy); sel = copy; commit(); }
  function sit() {
    const t = curTarget(); if (!t || !saying) return;
    const b = labelBox(saying) || [saying.pts.at(-1)[0] * t.w, saying.pts.at(-1)[1] * t.h, 0, 0], rr = t.ink.getBoundingClientRect();
    say.style.left = Math.max(8, Math.min(innerWidth - 238, rr.left + b[0] + b[2] / 2 - 115)) + 'px';
    say.style.top = Math.max(8, Math.min(innerHeight - 44, rr.top + b[1] + b[3] / 2 - 18)) + 'px';
  }
  function ask(m) {
    saying = m; sel = m; say.value = m.text || ''; say.hidden = false;
    const t = curTarget(); if (t) onMarksChange(t.id, clean(t.marks), true);
    bar(); sit(); say.focus(); say.select();
  }
  function stopSay() {
    if (!saying) return; const t = curTarget(), m = saying; saying = null; say.hidden = true; m.text = say.value.replace(/\s+/g, ' ').trim();
    if (!m.text && t) { const i = t.marks.indexOf(m); if (i >= 0) t.marks.splice(i, 1); sel = null; }
    commit();
    if (t) onMarksChange(t.id, clean(t.marks), true);
  }
  say.addEventListener('keydown', e => { e.stopPropagation(); if (e.isComposing) return; if (e.key === 'Enter') stopSay(); else if (e.key === 'Escape') { say.value = saying?.text || ''; stopSay(); } });
  say.addEventListener('blur', () => stopSay());

  const inside = p => p.map(v => Math.max(0, Math.min(1, v)));
  const far = (a, b, t) => Math.hypot((a[0] - b[0]) * t.w, (a[1] - b[1]) * t.h);
  function add(m) { const t = curTarget(); if (!t?.editable) return; t.marks.push(m); sel = m; if (m.t === 'text') ask(m); else commit(); }
  function finish() {
    const t = curTarget();
    if (!draft?.corners) { draft = null; return; }
    const { corners, ...m } = draft; draft = null;
    if (t) m.pts = corners.filter((p, i) => !i || far(p, corners[i - 1], t) > 4);
    if (m.pts.length >= KINDS[m.t]) add(m); else drawOverlay();
  }

  function onDown(e) {
    const t = curTarget(); if (!t?.editable || e.button) return false;
    const rr = t.ink.getBoundingClientRect(), p = [(e.clientX - rr.left) / t.w, (e.clientY - rr.top) / t.h];
    if (p[0] < 0 || p[0] > 1 || p[1] < 0 || p[1] > 1) return false;
    fly = ''; paintFly();
    if (saying) { stopSay(); return true; }
    const X = p[0] * t.w, Y = p[1] * t.h, grip = e.pointerType === 'touch' ? 16 : 9;
    const wasK = unit.k; unit.k = t.sizeK || 1;
    try {
      if (tool === 'eraser') {
        const i = hit(t.marks, X, Y, t.w, t.h, grip);
        if (i >= 0) { t.marks.splice(i, 1); sel = null; commit(); }
        return true;
      }
      if (sel && !draft) {
        const h = handles(sel).find(([x, y]) => Math.hypot(x * t.w - X, y * t.h - Y) <= grip);
        if (h) { drag = { move: h[2], was: sel.pts }; e.preventDefault(); return true; }
      }
      if (tool === 'select') {
        const i = hit(t.marks, X, Y, t.w, t.h, grip - 2);
        sel = t.marks[i] || null;
        if (sel) { drag = { from: p, was: sel.pts }; e.preventDefault(); bar(); return true; }
        bar(); return false;
      }
      e.preventDefault();
      const a = inside(p), realT = tool === 'rbox' ? 'box' : tool === 'marker' ? 'pen' : tool === 'pline' ? 'line' : tool, base = { t: realT, c: P.c, ...look({ ...P, t: realT }), ...(tool === 'rbox' ? { r: true } : tool === 'box' ? { r: false } : {}) }; sel = null;
      if (realT === 'text') { add({ ...base, text: '', pts: [a] }); return true; }
      if (draft?.corners) {
        const c = draft.corners;
        if (draft.t === 'area' && c.length > 2 && far(a, c[0], t) < grip) { finish(); return true; }
        tap = { a, next: true }; c.push(a); draft.pts = [...c, a]; drawOverlay(); return true;
      }
      if (realT === 'area' || tool === 'pline') { tap = { a, next: true }; draft = { ...base, corners: [a], pts: [a, a] }; drawOverlay(); return true; }
      tap = { a }; draft = realT === 'table' ? { ...base, rows: DEFAULT_TABLE(), pts: [a, a] } : { ...base, pts: [a, a] }; drawOverlay(); return true;
    } finally { unit.k = wasK; }
  }
  function onMove(e) {
    const t = curTarget(); if (!t?.editable) return;
    if (!drag && !draft) return;
    const rr = t.ink.getBoundingClientRect(), p = [(e.clientX - rr.left) / t.w, (e.clientY - rr.top) / t.h];
    if (drag?.move) { sel.pts = drag.move(...inside(p)); onMarksChange(t.id, clean(t.marks), true); drawOverlay(); return; }
    if (drag?.from) {
      let dx = p[0] - drag.from[0], dy = p[1] - drag.from[1];
      if (!drag.on && Math.hypot(dx * t.w, dy * t.h) < 3) return;
      drag.on = true;
      const xs = drag.was.map(v => v[0]), ys = drag.was.map(v => v[1]);
      dx = Math.max(-Math.max(...xs), Math.min(1 - Math.min(...xs), dx));
      dy = Math.max(-Math.max(...ys), Math.min(1 - Math.min(...ys), dy));
      sel.pts = drag.was.map(v => [v[0] + dx, v[1] + dy]);
      onMarksChange(t.id, clean(t.marks), true); drawOverlay(); return;
    }
    if (draft?.corners) { draft.pts = [...draft.corners, inside(p)]; drawOverlay(); return; }
    if (draft && tap) {
      const a = inside(p), free = draft.t === 'pen' || draft.t === 'hl';
      if (free) { if (far(a, draft.pts.at(-1), t) > 3 && draft.pts.length < 2900) draft.pts.push(a); }
      else draft.pts = [draft.pts[0], a];
      drawOverlay();
    }
  }
  function onUp(e) {
    const t = curTarget();
    if (drag) { const d = drag; drag = null; if (e.type === 'pointercancel' && d.was) sel.pts = d.was; commit(); return; }
    if (!draft || !tap || !t) return;
    const tp = tap; tap = null;
    if (e.type === 'pointercancel') { if (!tp.next) draft = null; drawOverlay(); return; }
    if (tp.next) return;
    const rr = t.ink.getBoundingClientRect(), b = inside([(e.clientX - rr.left) / t.w, (e.clientY - rr.top) / t.h]);
    const m = draft, moved = m.t === 'pen' || m.t === 'hl' ? m.pts.length > 3 : far(tp.a, b, t) > 5;
    if (m.t === 'line' && !moved) { m.corners = [tp.a]; m.pts = [tp.a, tp.a]; drawOverlay(); return; }
    draft = null; if (!moved) { drawOverlay(); return; }
    add(m);
  }
  function onDbl(e) {
    const t = curTarget(); if (!t?.editable) return false;
    if (draft?.corners) { finish(); return true; }
    if (tool !== 'select') return false;
    const rr = t.ink.getBoundingClientRect(), X = e.clientX - rr.left, Y = e.clientY - rr.top;
    const wasK = unit.k; unit.k = t.sizeK || 1;
    let m = null;
    try { const i = hit(t.marks, X, Y, t.w, t.h); m = t.marks[i]; } finally { unit.k = wasK; }
    if (m && NAMED.has(m.t)) { ask(m); return true; }
    if (m && m.t === 'table') { sel = m; openTableEditor(m, rows => { if (sel) { sel.rows = rows.map(r => [...r]); commit(); } }); return true; }
    return false;
  }

  railHost.addEventListener('input', e => {
    const pk = e.target.dataset.pk; if (!pk) return;
    const v = pk === 'op' ? (+e.target.value) / 100 : pk === 'w' ? +e.target.value : e.target.value;
    P[pk] = v; savePrefs(P);
    if (pk === 'c') { const lbl = flyEl.querySelector('.penCol'); if (lbl) lbl.style.setProperty('--c', v); }
    const o = e.target.nextElementSibling; if (o?.tagName === 'OUTPUT') o.textContent = e.target.value;
    bar();
  });
  railHost.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const { t, kind: kindTo, pen } = b.dataset;
    if (pen === 'card') { penCard = !penCard; paintFly(); return; }
    if (t) {
      if (FLYOUT[t]) { fly = fly === t ? '' : t; pickTool(P[t] || FLYOUT[t][0][0]); }
      else { fly = ''; pickTool(t); }
    } else if (kindTo) { if (fly !== 'draw') fly = ''; pickTool(kindTo); }
  });
  styleHost.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const { k, v, x, tx } = b.dataset;
    if (tx && sel?.t === 'table') {
      sel.rows ||= DEFAULT_TABLE();
      const cn = Math.max(1, ...sel.rows.map(r => r.length));
      if (tx === 'edit') { openTableEditor(sel, rows => { if (sel) { sel.rows = rows.map(r => [...r]); commit(); } }); return; }
      if (tx === 'r+' && sel.rows.length < 12) sel.rows.push(Array(cn).fill(''));
      else if (tx === 'r-' && sel.rows.length > 1) sel.rows.pop();
      else if (tx === 'c+' && cn < 8) sel.rows.forEach((r, i) => r.push(i === 0 ? `Header ${cn + 1}` : ''));
      else if (tx === 'c-' && cn > 1) sel.rows.forEach(r => r.pop());
      commit(); return;
    }
    if (k) set(k, read(k, v));
    else if (x === 'more') { P.more = !P.more; savePrefs(P); bar(); }
    else if (x === 'all') { const t = curTarget(); if (!t?.editable) return; const { c, fc, ...rest } = look(now()); for (const m of t.marks) if (m.t !== 'blur' && m.t !== 'pho') Object.assign(m, rest); commit(); toast?.('Applied to all marks.', 2200); }
  });
  root.addEventListener('click', e => {
    const b = e.target.closest('[data-cx]'); if (!b) return;
    const cx = b.dataset.cx;
    if (cx === 'undo') turn(undo, redo);
    else if (cx === 'redo') turn(redo, undo);
    else if (cx === 'dup') dup();
    else if (cx === 'del') remove();
  });

  function onKey(e) {
    if (e.target.matches?.('input,textarea,select')) return false;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === 'z' || k === 'y') { e.preventDefault(); if (k === 'y' || e.shiftKey) turn(redo, undo); else turn(undo, redo); return true; }
      if (k === 'd' && sel) { e.preventDefault(); dup(); return true; }
      return false;
    }
    if (e.altKey) return false;
    if (k === 'escape') {
      if (fly) { fly = ''; paintFly(); return true; }
      if (draft) { draft = null; tap = null; drawOverlay(); return true; }
      if (sel) { sel = null; bar(); return true; }
      return false;
    }
    if (k === 'enter') { if (draft?.corners) { finish(); return true; } if (sel && NAMED.has(sel.t)) { e.preventDefault(); ask(sel); return true; } return false; }
    if ((k === 'delete' || k === 'backspace') && (sel || draft?.corners)) {
      e.preventDefault();
      if (draft?.corners) { draft.corners.pop(); if (draft.corners.length) draft.pts = [...draft.corners, draft.pts.at(-1)]; else draft = null; drawOverlay(); }
      else remove();
      return true;
    }
    if (KEY[k] && !e.repeat) { fly = ''; pickTool(KEY[k]); return true; }
    return false;
  }

  return {
    get tool() { return tool; },
    get editing() { return saying; },
    syncTarget, drawOverlay, onDown, onMove, onUp, onDbl, onKey,
    destroy() { stopSay(); finish(); say.remove(); },
  };
}
