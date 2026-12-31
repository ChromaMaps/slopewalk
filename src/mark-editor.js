import { KINDS, LOOK, NAMED, pale, look, clean, draw, hit, handles, labelBox, unit, letters, tidy, Z } from './marks.js?v=6';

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
  select: 'Click a mark to pick it. Click a picked text again to type in it.',
  pen: 'Draw freehand with fine pen.',
  marker: 'Draw freehand with bold marker.',
  hl: 'Highlight over the figure.',
  eraser: 'Click or drag over any mark to erase it.',
  box: 'Drag a rectangle.',
  rbox: 'Drag a rounded rectangle.',
  oval: 'Drag an oval (hold Shift for a circle).',
  tri: 'Drag a triangle.',
  area: 'Click corners to draw a polygon. Click start or double-click to close.',
  line: 'Drag a straight line.',
  arrow: 'Drag from tail to tip.',
  pline: 'Click each point to draw a polyline. Double-click or press Enter to finish.',
  text: 'Click where the text goes, then type. Shift+Enter: a new line.',
  table: 'Drag to place a table. Double-click a table to edit cells.',
  blur: 'Drag over an area to blur.',
  call: 'Drag from feature to label.',
};
// Canva-style illustrated pen nibs for the Draw flyout tray, each in the colour that it draws with
const penArt = (k, c) => `<svg viewBox="0 0 46 22" class="penArt" aria-hidden="true">${{
  pen: `<path d="M2 5h24l14 6-14 6H2z" fill="#eef2f4" stroke="#9aa8b2" stroke-width="1"/><rect x="20" y="5" width="3" height="12" fill="${c}"/><path d="M36 9.3L43 11l-7 1.7z" fill="${c}"/><path d="M6 12c2-3 4 2 6-1" fill="none" stroke="${c}" stroke-width="1.3" stroke-linecap="round"/>`,
  marker: `<path d="M2 4h22l12 3.5v7L24 18H2z" fill="#eef2f4" stroke="#9aa8b2" stroke-width="1"/><rect x="12" y="4" width="3.5" height="14" fill="${c}"/><path d="M36 7.5c4.5 0 6 1.5 6 3.5s-1.5 3.5-6 3.5z" fill="${c}"/>`,
  hl: `<path d="M2 5h22l12 2.5v7L24 17H2z" fill="#eef2f4" stroke="#9aa8b2" stroke-width="1"/><rect x="12" y="5" width="3.5" height="12" fill="${c}"/><path d="M36 7.5l6-1.2v9.4l-6-1.2z" fill="${c}"/>`,
  eraser: '<rect x="2" y="4" width="34" height="14" rx="4" fill="#f06d85"/><rect x="24" y="4" width="3" height="14" fill="#fff" opacity=".7"/>',
}[k]}</svg>`;
const PEN_PRESET = { pen: { c: '#2f9bff', w: 2.5, op: 1, d: 0 }, marker: { c: '#e5484d', w: 6.5, op: 1, d: 0 }, hl: { c: '#ffc53d', w: 10, op: .38, d: 0 } };
const PEN_COLOURS = { '#1b2126': 'Black', '#e5484d': 'Red', '#ff8b3e': 'Orange', '#30c48d': 'Green', '#a56bff': 'Purple', '#2f9bff': 'Blue' }, HL_COLOURS = { '#ffc53d': 'Yellow', '#ff8b3e': 'Orange', '#ff7ab8': 'Pink', '#30c48d': 'Green', '#a56bff': 'Purple', '#2f9bff': 'Blue' };
const COLOURS = { '#ffc53d': 'Yellow', '#ffffff': 'White', '#e5484d': 'Red', '#ff8b3e': 'Orange', '#2f9bff': 'Blue', '#30c48d': 'Green', '#1b2126': 'Black' };
const SHAPES = ['area', 'box', 'oval', 'tri'];
const USES = {
  c: k => k !== 'blur' && k !== 'eraser',
  w: k => !['blur', 'text', 'table', 'sta', 'pho', 'eraser'].includes(k),
  d: k => !['blur', 'text', 'table', 'sta', 'pho', 'hl', 'eraser'].includes(k),
  f: k => SHAPES.includes(k),
  tip: k => k === 'call' || k === 'arrow',
  b: k => NAMED.has(k),
  s: k => NAMED.has(k) || k === 'blur' || k === 'pho' || k === 'table',
  e: k => !['blur', 'pho', 'hl', 'table', 'eraser'].includes(k),
  r: k => k === 'box',
};
const lineIcon = d => `<svg viewBox="0 0 34 12" aria-hidden="true"><path d="M3 6h28" stroke-dasharray="${['', '6 5', '.1 5'][d]}"/></svg>`;
const CAP_LIST = [
  ['none', 'None'], ['open', 'Open arrow'], ['odot', 'Open dot'], ['sq', 'Square'],
  ['bar', 'Bar'], ['arrow', 'Filled arrow'], ['dot', 'Filled dot'], ['dia', 'Diamond'],
];
const tipIcon = {
  none: '<circle cx="17" cy="6" r="4.5"/><path d="M13.8 9.2l6.4-6.4"/>',
  bar: '<path d="M4 6h23 M27 2v8"/>',
  open: '<path d="M3 6h27 M23 1.5l7 4.5-7 4.5"/>',
  arrow: '<path d="M3 6h18"/><path d="M31 6L20 1.5l2.5 4.5L20 10.5z" fill="currentColor"/>',
  odot: '<path d="M3 6h20"/><circle cx="26.5" cy="6" r="3.2" fill="#141c22"/>',
  dot: '<path d="M3 6h22"/><circle cx="27" cy="6" r="3.4" fill="currentColor"/>',
  sq: '<path d="M3 6h21"/><rect x="24" y="2.8" width="6.4" height="6.4" fill="currentColor"/>',
  dia: '<path d="M3 6h20"/><path d="M27 2l4 4-4 4-4-4z" fill="currentColor"/>',
};
const capSvg = (cap, flip = false) => `<svg viewBox="0 0 34 12" aria-hidden="true"${flip ? ' style="transform:scaleX(-1)"' : ''}>${tipIcon[cap] || tipIcon.none}</svg>`;
const fontSizeOf = m => Math.max(8, Math.min(96, Math.round((m.fs >= 8 ? m.fs : [14, 18, 26][m.s ?? 1] || 18) * (m.t === 'text' && m.z ? m.z : 1))));
// Shared style-bar button handler for both standalone open() and Preview createCanvaAnnotator()
function handleStyleClick(b, ctx) {
  const { k, v, x, tx, pop, fs } = b.dataset;
  if (pop) { ctx.setPop(ctx.getPop() === pop ? '' : pop); ctx.bar(); return true; }
  if (fs) { ctx.set('fs', Math.max(8, Math.min(96, fontSizeOf(ctx.now()) + +fs))); return true; }
  if (tx && ctx.sel?.t === 'table') {
    ctx.sel.rows ||= DEFAULT_TABLE();
    const cn = Math.max(1, ...ctx.sel.rows.map(r => r.length));
    if (tx === 'edit') { ctx.openTable(); return true; }
    if (tx === 'r+' && ctx.sel.rows.length < 12) ctx.sel.rows.push(Array(cn).fill(''));
    else if (tx === 'r-' && ctx.sel.rows.length > 1) ctx.sel.rows.pop();
    else if (tx === 'c+' && cn < 8) ctx.sel.rows.forEach((r, i) => r.push(i === 0 ? `Header ${cn + 1}` : ''));
    else if (tx === 'c-' && cn > 1) ctx.sel.rows.forEach(r => r.pop());
    ctx.commit(); ctx.tableChanged(); return true;
  }
  if (k) { if (k === 'stip' || k === 'tip') ctx.setPop(''); ctx.set(k, ctx.read(k, v)); return true; }
  if (x === 'swap') {
    const m = ctx.now(), oldSt = m.stip || 'none', oldTi = m.tip || (ctx.kind() === 'arrow' ? 'arrow' : 'none');
    ctx.P.stip = oldTi; ctx.P.tip = oldSt;
    if (ctx.sel) { ctx.sel.stip = oldTi; ctx.sel.tip = oldSt; if (ctx.sel.pts?.length > 1) ctx.sel.pts = [...ctx.sel.pts].reverse(); ctx.commit(); } else { savePrefs(ctx.P); ctx.bar(); }
    return true;
  }
  if (x === 'more') { ctx.P.more = !ctx.P.more; savePrefs(ctx.P); ctx.bar(); return true; }
  return false;
}
const STORE = 'sw.marks';
const svg = k => `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${ICON[k] || ICON.box}"/></svg>`;
// Crisp tilted pink-and-white eraser cursor with dark halo so it reads on both dark photos and white figure sheets
const ERASER_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cpath d='M14.2 3.4l6.4 6.4c.8.8.8 2 0 2.8l-7.2 7.2H6.6l-3.2-3.2c-.8-.8-.8-2 0-2.8L11.4 3.4c.8-.8 2-.8 2.8 0z' fill='%23ffffff' stroke='%23141c22' stroke-width='1.8' stroke-linejoin='round'/%3E%3Cpath d='M12.8 4.8l6.4 6.4-4.2 4.2-6.4-6.4z' fill='%23f06d85'/%3E%3Cpath d='M5 20.5h14' stroke='%23141c22' stroke-width='1.8' stroke-linecap='round'/%3E%3C/svg%3E") 4 20, crosshair`;

export function loadImage(src) { return new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error('this picture cannot be read')); im.src = src; }); }
export async function flatten(im, marks, { most = 8000, type = 'image/jpeg', quality = .92, size = 1 } = {}) {
  const k = Math.min(1, most / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  const g = c.getContext('2d', { willReadFrequently: true }); if (!g) throw new Error('the picture is too large for this browser'); g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, c.width, c.height); const was = unit.k; unit.k = size; try { draw(g, marks, c.width, c.height, im); } finally { unit.k = was; }
  const b = await new Promise(ok => c.toBlob(ok, type, quality)); c.width = c.height = 0; if (!b) throw new Error('the browser ran out of memory'); return b;
}

function loadPrefs() {
  const P = { c: '#ffc53d', ...LOOK, draw: 'pen', shape: 'box', lineGrp: 'arrow', more: false, pens: structuredClone(PEN_PRESET) };
  try {
    const s = JSON.parse(localStorage.getItem(STORE)) || {};
    if (/^#[0-9a-f]{6}$/i.test(s.c)) P.c = s.c;
    Object.assign(P, look(s));
    for (const g in FLYOUT) if (FLYOUT[g].some(([k]) => k === s[g])) P[g] = s[g];
    P.more = s.more === true;
    for (const k in P.pens) { const p = s.pens?.[k]; if (p && /^#[0-9a-f]{6}$/i.test(p.c) && p.w >= 1 && p.w <= 12 && p.op >= .05 && p.op <= 1) P.pens[k] = { c: p.c, w: p.w, op: p.op, d: [0, 1, 2].includes(p.d) ? p.d : 0 }; }
  } catch (e) {}
  return P;
}
// What the tool draws with: a pen has its own colour, weight and transparency, and leaves those of shapes and lines alone
const penOf = (P, tool) => PEN_PRESET[tool] ? P.pens[tool] : null, withPen = (P, tool) => ({ ...P, ...penOf(P, tool) });
const FREE = new Set(['pen', 'hl']);
function savePrefs(P) { try { localStorage.setItem(STORE, JSON.stringify(P)); } catch (e) {} }

function renderStyleBar(styleEl, { k, m, moreOpen, popOpen = '' }) {
  const realK = k === 'rbox' ? 'box' : k === 'marker' ? 'pen' : k === 'pline' ? 'line' : k;
  const isShape = SHAPES.includes(realK), isLine = realK === 'line' || realK === 'arrow', has = x => realK && USES[x](realK);
  const row = (t, x, h) => has(x) ? `<section><h4>${t}</h4>${h}</section>` : '';
  const aa = (b, t) => [b, `<span class="aa ${b}">Aa</span>`, t];
  const wide = (x, v, a, b, s, t, name) => `<label class="muR"><input type="range" data-k="${x}" min="${a}" max="${b}" step="${s}" value="${v}" aria-label="${name}"><output>${t}</output></label>`;
  const swatches = (key, v, first = '') => `<div class="muSw" role="group">${first}${Object.entries(COLOURS).map(([c, n]) => `<button type="button" data-k="${key}" data-v="${c}" class="${v === c ? 'on' : ''}" aria-pressed="${v === c}" style="--c:${c}" title="${n}" aria-label="${n}"></button>`).join('')}<label class="own${v && !COLOURS[v] ? ' on' : ''}" style="--c:${v && !COLOURS[v] ? v : 'conic-gradient(#e5484d,#ffc53d,#30c48d,#2f9bff,#a56bff,#e5484d)'}" title="Any colour"><input type="color" data-k="${key}" value="${v || '#ffc53d'}" aria-label="Any colour"></label></div>`;
  const seg = (key, v, list) => `<div class="muSeg" role="group">${list.map(([x, inner, title]) => `<button type="button" data-k="${key}" data-v="${x}" class="${String(v) === String(x) ? 'on' : ''}" aria-pressed="${String(v) === String(x)}" title="${title || inner}" aria-label="${title || inner}">${inner}</button>`).join('')}</div>`;
  styleEl.style.setProperty('--m', m.c);
  styleEl.style.setProperty('--mi', pale(m.c) ? '#14191d' : '#fff');
  if (!realK || realK === 'eraser') return '';
  if (isLine) {
    const curTip = m.tip || (realK === 'arrow' ? 'arrow' : 'none'), curStip = m.stip || 'none', wVal = Math.max(1, m.w || 3);
    const capGrid = (key, cur, flip) => `<div class="muPop muCapPop"><div class="muCapGrid">${CAP_LIST.map(([id, lbl]) => `<button type="button" data-k="${key}" data-v="${id}" class="${cur === id ? 'on' : ''}" title="${lbl}" aria-label="${lbl}">${capSvg(id, flip)}</button>`).join('')}</div></div>`;
    const lPop = `<div class="muPop muLPop">
      <section><h4>Line style</h4>${seg('d', m.d, [[0, lineIcon(0), 'Solid'], [1, lineIcon(1), 'Dashed'], [2, lineIcon(2), 'Dotted']])}</section>
      <section><h4>Line weight</h4>${wide('w', wVal, 1, 12, .5, wVal, 'Line weight')}</section>
      <section><h4>Edge</h4>${seg('e', m.e, [['none', 'None'], ['shadow', 'Shadow'], ['white', 'Outline']])}</section>
    </div>`;
    return `<div class="muBar">
      <section>${swatches('c', m.c)}</section>
      <button type="button" class="muIcoBtn${popOpen === 'lstyle' ? ' on' : ''}" data-pop="lstyle" title="Line style & weight" aria-label="Line style and weight" aria-expanded="${popOpen === 'lstyle'}"><svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-linecap="round"><path d="M3 5h14" stroke-width="1.4"/><path d="M3 10h14" stroke-width="2.4"/><path d="M3 15.5h14" stroke-width="3.6"/></svg></button>
      <div class="muCapBtns" role="group" aria-label="Line ends">
        <button type="button" class="muCapBtn${popOpen === 'stip' ? ' on' : ''}" data-pop="stip" title="Start point" aria-label="Start point" aria-expanded="${popOpen === 'stip'}">${capSvg(curStip, true)}</button>
        <button type="button" class="muSwapBtn" data-x="swap" title="Swap line ends" aria-label="Swap line ends"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 6L3 10l4 4 M13 6l4 4-4 4"/></svg></button>
        <button type="button" class="muCapBtn${popOpen === 'tip' ? ' on' : ''}" data-pop="tip" title="End point" aria-label="End point" aria-expanded="${popOpen === 'tip'}">${capSvg(curTip, false)}</button>
      </div>
    </div>${popOpen === 'lstyle' ? lPop : popOpen === 'stip' ? capGrid('stip', curStip, true) : popOpen === 'tip' ? capGrid('tip', curTip, false) : ''}`;
  }
  if (isShape) {
    const wVal = m.w ?? 3, wOut = wVal === 0 ? 'Off' : wVal, fPct = Math.round((m.f || 0) * 100), fillCol = m.fc || m.c;
    const sStylePop = `<div class="muPop muLPop">
      <section><h4>Border weight</h4>${wide('w', wVal, 0, 12, .5, wOut, 'Border weight')}</section>
      <section><h4>Line style</h4>${seg('d', m.d, [[0, lineIcon(0), 'Solid'], [1, lineIcon(1), 'Dashed'], [2, lineIcon(2), 'Dotted']])}</section>
      ${realK === 'box' ? `<section><h4>Corners</h4>${seg('r', m.r, [[true, 'Round'], [false, 'Square']])}</section>` : ''}
      <section><h4>Edge</h4>${seg('e', m.e, [['none', 'None'], ['shadow', 'Shadow'], ['white', 'Outline']])}</section>
    </div>`;
    const sFillPop = `<div class="muPop muLPop">
      <section><h4>Fill opacity</h4>${wide('f', m.f, 0, 1, .05, fPct ? fPct + '%' : 'Off', 'Fill opacity')}</section>
      <section><h4>Fill colour</h4>${swatches('fc', m.fc, `<button type="button" class="same${m.fc ? '' : ' on'}" data-k="fc" data-v="" aria-pressed="${!m.fc}" title="Same as border" aria-label="Same as border">=</button>`)}</section>
    </div>`;
    return `<div class="muBar">
      <section>${swatches('c', m.c)}</section>
      <button type="button" class="muIcoBtn${popOpen === 'sstyle' ? ' on' : ''}" data-pop="sstyle" title="Border weight & style" aria-label="Border weight and style" aria-expanded="${popOpen === 'sstyle'}"><svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-linecap="round"><path d="M3 5h14" stroke-width="1.4"/><path d="M3 10h14" stroke-width="2.4"/><path d="M3 15.5h14" stroke-width="3.6"/></svg></button>
      <button type="button" class="muFillBtn${popOpen === 'sfill' ? ' on' : ''}" data-pop="sfill" title="Fill colour & opacity" aria-label="Fill colour and opacity" aria-expanded="${popOpen === 'sfill'}"><span class="muFillDot" style="--fc:${fillCol};opacity:${fPct ? Math.max(.25, m.f) : .15}"></span><span>Fill</span><em>${fPct ? fPct + '%' : 'Off'}</em></button>
    </div>${popOpen === 'sstyle' ? sStylePop : popOpen === 'sfill' ? sFillPop : ''}`;
  }
  const labelCtrl = has('b') ? row('Label', 'b', seg('b', m.b, [
    ['plain', '<span class="aa plain">Text</span>', 'Plain text'],
    ['white', '<span class="aa white">White</span>', 'White pill'],
    ['boxed', '<span class="aa boxed">Boxed</span>', 'Boxed label'],
  ])) : '';
  const more = [
    row('Line', 'd', seg('d', m.d, [[0, lineIcon(0), 'Solid'], [1, lineIcon(1), 'Dashed'], [2, lineIcon(2), 'Dotted']])),
    row('Edge', 'e', seg('e', m.e, [['none', 'None'], ['shadow', 'Shadow'], ['white', 'Outline']])),
  ].join('');
  const wVal = Math.max(1, m.w);
  const fsVal = fontSizeOf(m);
  const sizeCtrl = realK === 'blur'
    ? row('Strength', 's', seg('s', m.s, [[0, 'S', 'Small'], [1, 'M', 'Medium'], [2, 'L', 'Large']]))
    : (NAMED.has(realK) || realK === 'table')
      ? `<section><h4>Font</h4><div class="muFs" role="group" aria-label="Font size"><button type="button" data-fs="-2" title="Smaller" aria-label="Decrease font size">−</button><input type="number" data-k="fs" min="8" max="96" step="1" value="${fsVal}" aria-label="Font size"><button type="button" data-fs="2" title="Larger" aria-label="Increase font size">+</button></div></section>`
      : row('Size', 's', seg('s', m.s, [[0, 'S', 'Small'], [1, 'M', 'Medium'], [2, 'L', 'Large']]));
  const tblBtns = realK === 'table' ? `<section><h4>Rows</h4><div class="muSeg"><button type="button" data-tx="r-" title="Remove row">−</button><button type="button" data-tx="r+" title="Add row">+</button></div></section><section><h4>Cols</h4><div class="muSeg"><button type="button" data-tx="c-" title="Remove column">−</button><button type="button" data-tx="c+" title="Add column">+</button></div></section><button type="button" class="muMore" data-tx="edit">Edit table</button>` : '';
  return `<div class="muBar">
    ${has('c') ? `<section>${swatches('c', m.c)}</section>` : ''}
    ${row('Width', 'w', wide('w', wVal, 1, 12, .5, wVal, 'Thickness'))}
    ${sizeCtrl}
    ${labelCtrl}
    ${tblBtns}
    ${more ? `<button type="button" class="muMore${moreOpen ? ' on' : ''}" data-x="more" aria-expanded="${moreOpen}">Style ▾</button>` : ''}
  </div>${more && moreOpen ? `<div class="muPop">${more}</div>` : ''}`;
}

// The bar at its tallest, once: a second row that comes and goes would move the picture under the pointer
function holdHeight(styleEl, head, m) {
  const was = styleEl.innerHTML; head.style.minHeight = ''; let h = 0;
  for (const k of ['call', 'table', 'area', 'line']) { styleEl.innerHTML = renderStyleBar(styleEl, { k, m, moreOpen: false }); h = Math.max(h, head.offsetHeight); }
  styleEl.innerHTML = was; head.style.minHeight = h + 'px';
}
const railHtml = () => `<div class="muTools">${RAIL.map(k => {
  const n = NAME[k] || k;
  return `<button type="button" data-t="${k}" title="${n}" aria-label="${n}">${svg(k)}</button>`;
}).join('')}</div><div class="muFly" hidden></div>`;

const DEFAULT_TABLE = () => [['Header 1', 'Header 2', 'Header 3'], ['', '', ''], ['', '', '']];
// Inline Attribute-Table-style docked table editor (no separate modal popup)
function openTableEditor(m, onSave, host = null, onClose = null) {
  const target = host || document.querySelector('#figPreview .fpDeck') || document.getElementById('markUp') || document.body;
  target.querySelector('.fpTblDock')?.remove();
  const rows = (m.rows || DEFAULT_TABLE()).map(r => [...r]);
  const dock = document.createElement('div');
  dock.className = 'fpTblDock';
  dock.setAttribute('role', 'region');
  dock.setAttribute('aria-label', 'Edit table');
  const shut = (save = true) => { dock.remove(); if (save) onSave(rows); onClose?.(); };
  const escAttr = s => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const render = (focusAt = null) => {
    const cn = Math.max(1, ...rows.map(r => r.length));
    dock.innerHTML = `<div class="tdTop"><b>Table</b><span class="tdN">${rows.length} × ${cn}</span>
        <div class="tdB"><button type="button" data-a="r+">+ Row</button><button type="button" data-a="r-">− Row</button><button type="button" data-a="c+">+ Col</button><button type="button" data-a="c-">− Col</button></div>
        <button type="button" class="tdDone" data-a="x">Done</button></div>
      <div class="tdGrid"><table><thead><tr><th class="tdNum">#</th>${Array.from({ length: cn }, (_, ci) => `<th>Col ${ci + 1}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((row, ri) => `<tr${ri === 0 ? ' class="tdHdr"' : ''}><td class="tdNum">${ri + 1}</td>${Array.from({ length: cn }, (_, ci) => `<td><input type="text" data-r="${ri}" data-c="${ci}" value="${escAttr(row[ci])}" placeholder="${ri === 0 ? 'Header' : ''}"></td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    if (focusAt) dock.querySelector(`input[data-r="${focusAt[0]}"][data-c="${focusAt[1]}"]`)?.focus();
  };
  target.appendChild(dock);
  render([0, 0]);
  dock.addEventListener('input', e => {
    const { r, c } = e.target.dataset; if (r === undefined) return;
    rows[+r][+c] = e.target.value.slice(0, 60);
    onSave(rows);
  });
  dock.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); shut(); return; }
    const { r, c } = e.target.dataset || {}; if (r === undefined) return;
    const ri = +r, ci = +c, cn = Math.max(1, ...rows.map(x => x.length));
    if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); dock.querySelector(`input[data-r="${Math.min(rows.length - 1, ri + 1)}"][data-c="${ci}"]`)?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); dock.querySelector(`input[data-r="${Math.max(0, ri - 1)}"][data-c="${ci}"]`)?.focus(); }
    else if (e.key === 'Tab' && !e.shiftKey && ri === rows.length - 1 && ci === cn - 1 && rows.length < 12) { e.preventDefault(); rows.push(Array(cn).fill('')); render([rows.length - 1, 0]); onSave(rows); }
  });
  dock.addEventListener('click', e => {
    const a = e.target.closest('button')?.dataset.a; if (!a) return;
    const cn = Math.max(1, ...rows.map(r => r.length));
    if (a === 'x') return shut();
    if (a === 'r+' && rows.length < 12) rows.push(Array(cn).fill(''));
    else if (a === 'r-' && rows.length > 1) rows.pop();
    else if (a === 'c+' && cn < 8) rows.forEach((r, i) => r.push(i === 0 ? `Header ${cn + 1}` : ''));
    else if (a === 'c-' && cn > 1) rows.forEach(r => r.pop());
    render(); onSave(rows);
  });
  return { close: shut, show(from) { rows.splice(0, rows.length, ...from.map(r => [...r])); render(); } };
}
// What is typed in the dock goes to the table it was opened for, whatever is picked by then, and is one step to undo.
// marks(): the marks now · steps(): the undo list · picked(): the picked mark
function tableDock({ marks, steps, picked, commit, host }) {
  let dock = null, at = -1, mine = -1;
  return {
    get on() { return !!dock; },
    open(m) {
      at = marks().indexOf(m); mine = -1;
      dock = openTableEditor(m, rows => { const t = marks()[at]; if (t?.t !== 'table') return; const n = steps().length; t.rows = rows.map(r => [...r]); commit(); if (steps().length === n) return; if (n === mine) steps().pop(); else mine = steps().length; }, host(), () => { dock = null; });
    },
    changed() { const t = marks()[at]; if (dock && t?.rows) dock.show(t.rows); },
    follow() { const m = picked(); if (dock && (!m || m.lk || marks()[at] !== m)) this.close(); },      // another mark, or none, is picked
    close() { const d = dock; dock = null; d?.close(false); },                 // every key was kept already
  };
}

const coloursIn = (marks, own) => { const n = new Map(); for (const m of marks) if (m.t !== 'blur') for (const c of [m.c, m.fc]) if (c) n.set(c.toLowerCase(), (n.get(c.toLowerCase()) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1]).map(([c]) => c).slice(0, 11).concat(own && !n.has(own) ? [own] : []); };
const colName = c => PEN_COLOURS[c] || HL_COLOURS[c] || COLOURS[c] || c;
// card: '' | 'col' | 'wt'. used: the marks of this design, for its colours
function renderPenFlyout(flyEl, { tool, P, card, used }) {
  const pen = penOf(P, tool), preset = tool === 'hl' ? HL_COLOURS : PEN_COLOURS, now = pen?.c.toLowerCase(), pct = Math.round((pen?.op ?? 1) * 100);
  const dot = c => `<button type="button" class="pcDot${c === now ? ' on' : ''}" data-pc="${c}" style="--c:${c}" title="${colName(c)}" aria-label="${colName(c)}" aria-pressed="${c === now}"></button>`;
  flyEl.className = 'muFly muPenTray';
  flyEl.innerHTML = `${['pen', 'marker', 'hl', 'eraser'].map(k => `<button type="button" class="penBtn${k === tool ? ' on' : ''}" data-kind="${k}" title="${NAME[k]}" aria-label="${NAME[k]}">${penArt(k, P.pens[k]?.c)}</button>`).join('')}
    ${pen ? `<hr class="penDiv">
    <button type="button" class="penCol${card === 'col' ? ' on' : ''}" data-pen="col" style="--c:${pen.c}" title="${NAME[tool]} colour" aria-label="${NAME[tool]} colour" aria-expanded="${card === 'col'}"></button>
    <button type="button" class="penWtBtn${card === 'wt' ? ' on' : ''}" data-pen="wt" title="Weight and transparency" aria-label="Weight and transparency" aria-expanded="${card === 'wt'}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14" stroke-width="1.4"/><path d="M3 10h14" stroke-width="2.4"/><path d="M3 15.5h14" stroke-width="3.6"/></svg></button>` : ''}
    ${pen && card === 'col' ? `<div class="muPenCard muColCard" role="group" aria-label="${NAME[tool]} colours">
      <h5><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3a7 7 0 1 0 0 14c1.300 0 1.700-.8 1.400-1.700-.4-1.200.2-2.300 1.600-2.300H15a2 2 0 0 0 2-2.200C16.600 6.200 13.700 3 10 3z M6.600 10h.01 M8 6.800h.01 M12 6.800h.01"/></svg>${NAME[tool]} colours</h5>
      <div class="pcDots">${Object.keys(preset).map(dot).join('')}</div>
      <h5><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M11.500 3H5v14h10V6.500z M11.500 3v3.500H15 M8 12.500h.01 M10 9.800h.01 M12 12.500h.01"/></svg>Colours in this design</h5>
      <div class="pcDots"><label class="pcDot pcAny" title="Any colour">+<input type="color" data-pk="c" value="${pen.c}" aria-label="Any colour"></label>${coloursIn(used, now in preset ? '' : now).map(dot).join('')}</div>
    </div>` : ''}
    ${pen && card === 'wt' ? `<div class="muPenCard">
      <label class="pcRow"><span>Weight</span><div class="pcCtrl"><input type="range" data-pk="w" min="1" max="12" step="0.5" value="${pen.w}"><output>${pen.w}</output></div></label>
      <label class="pcRow"><span>Transparency</span><div class="pcCtrl"><input type="range" data-pk="op" min="10" max="100" step="5" value="${pct}"><output>${pct}</output></div></label>
      ${tool !== 'hl' ? `<div class="pcRow"><span>Line style</span><div class="muSeg pcLineSeg" role="group" aria-label="Line style">${[[0, 'Solid'], [1, 'Dashed'], [2, 'Dotted']].map(([v, lbl]) => `<button type="button" data-pd="${v}" class="${(pen.d || 0) === v ? 'on' : ''}" aria-pressed="${(pen.d || 0) === v}" title="${lbl}" aria-label="${lbl}">${lineIcon(v)}</button>`).join('')}</div></div>` : ''}
    </div>` : ''}`;
}
function renderShapeFlyout(flyEl, { tool, m, card }) {
  const fPct = Math.round((m.f || 0) * 100), wVal = m.w ?? 3, fillCol = m.fc || m.c;
  const dot = (k, cur, c) => `<button type="button" class="pcDot${c.toLowerCase() === (cur || '').toLowerCase() ? ' on' : ''}" data-sk="${k}" data-sv="${c}" style="--c:${c}" title="${colName(c)}" aria-label="${colName(c)}"></button>`;
  flyEl.className = 'muFly muShapeTray';
  flyEl.innerHTML = FLYOUT.shape.map(([k, lbl]) => `<button type="button" data-kind="${k}" class="${k === tool ? 'on' : ''}" title="${lbl}" aria-label="${lbl}">${svg(k)}<span>${lbl}</span></button>`).join('') +
    `<hr class="penDiv">
    <div class="shSideRow">
      <button type="button" class="penCol${card === 'scol' ? ' on' : ''}" data-pen="scol" style="--c:${m.c}" title="Shape colour" aria-label="Shape colour" aria-expanded="${card === 'scol'}"></button>
      <button type="button" class="penCol shFillDot${card === 'sfill' ? ' on' : ''}" data-pen="sfill" style="--c:${fillCol}" title="Fill colour &amp; opacity (${fPct}%)" aria-label="Fill colour and opacity" aria-expanded="${card === 'sfill'}"></button>
      <button type="button" class="penWtBtn${card === 'swt' ? ' on' : ''}" data-pen="swt" title="Weight &amp; transparency" aria-label="Weight and transparency" aria-expanded="${card === 'swt'}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14" stroke-width="1.4"/><path d="M3 10h14" stroke-width="2.4"/><path d="M3 15.5h14" stroke-width="3.6"/></svg></button>
    </div>` +
    (card === 'scol' ? `<div class="muPenCard muColCard" role="group" aria-label="Shape colour">
      <h5>Border &amp; shape colour</h5>
      <div class="pcDots">${Object.keys(COLOURS).map(c => dot('c', m.c, c)).join('')}<label class="pcDot pcAny" title="Any colour">+<input type="color" data-sk="c" value="${m.c}" aria-label="Any colour"></label></div>
    </div>` : '') +
    (card === 'sfill' ? `<div class="muPenCard muColCard" role="group" aria-label="Fill colour and opacity">
      <label class="pcRow"><span>Fill opacity</span><div class="pcCtrl"><input type="range" data-sk="f" min="0" max="1" step="0.05" value="${m.f || 0}"><output>${fPct ? fPct + '%' : 'Off'}</output></div></label>
      <h5>Fill colour</h5>
      <div class="pcDots"><button type="button" class="pcDot shSame${m.fc ? '' : ' on'}" data-sk="fc" data-sv="" title="Same as border" aria-label="Same as border">=</button>${Object.keys(COLOURS).map(c => dot('fc', m.fc, c)).join('')}<label class="pcDot pcAny" title="Any fill colour">+<input type="color" data-sk="fc" value="${fillCol}" aria-label="Any fill colour"></label></div>
    </div>` : '') +
    (card === 'swt' ? `<div class="muPenCard" role="group" aria-label="Shape weight and transparency">
      <label class="pcRow"><span>Border weight</span><div class="pcCtrl"><input type="range" data-sk="w" min="0" max="12" step="0.5" value="${wVal}"><output>${wVal === 0 ? 'Off' : wVal}</output></div></label>
      <label class="pcRow"><span>Fill opacity</span><div class="pcCtrl"><input type="range" data-sk="f" min="0" max="1" step="0.05" value="${m.f || 0}"><output>${fPct ? fPct + '%' : 'Off'}</output></div></label>
      <div class="pcRow"><span>Line style</span><div class="muSeg pcLineSeg" role="group" aria-label="Line style">${[[0, 'Solid'], [1, 'Dashed'], [2, 'Dotted']].map(([v, lbl]) => `<button type="button" data-sk="d" data-sv="${v}" class="${(m.d || 0) === v ? 'on' : ''}" aria-pressed="${(m.d || 0) === v}" title="${lbl}" aria-label="${lbl}">${lineIcon(v)}</button>`).join('')}</div></div>
    </div>` : '');
}
// The place of a mark on the picture, in pixels: [x, y, w, h]
function boundsOf(m, w, h) {
  const b = NAMED.has(m.t) && m.t !== 'call' && m.t !== 'sta' && labelBox(m); if (b) return [...b];
  const X = m.pts.map(p => p[0] * w), Y = m.pts.map(p => p[1] * h), l = NAMED.has(m.t) && labelBox(m); if (l) { X.push(l[0], l[0] + l[2]); Y.push(l[1], l[1] + l[3]); }
  const x = Math.min(...X), y = Math.min(...Y); return [x, y, Math.max(...X) - x, Math.max(...Y) - y];
}
// ---- the small bar beside the picked mark, and its menu (also a right click). act: what each does; at(): where the mark is on the screen
let clip = null;                                                               // copied mark: one for all figures and photos
const svg2 = d => `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${d}"/></svg>`, LOCK = 'M5 9h10v8H5z M7 9V6.500a3 3 0 0 1 6 0V9 M10 12v2', OPENED = 'M5 9h10v8H5z M7 9V6a3 3 0 0 1 5.800-1 M10 12v2';
const ALIGN = [['l', 'Left'], ['c', 'Centre'], ['r', 'Right'], 0, ['t', 'Top'], ['m', 'Middle'], ['b', 'Bottom']];
function pickedBar(root, { get, at, act }) {
  const bar = document.createElement('div'); bar.className = 'muPick'; bar.hidden = true; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Picked mark');
  const menu = document.createElement('div'); menu.className = 'muMenu'; menu.hidden = true; menu.setAttribute('role', 'menu'); root.append(bar, menu);
  let html = '';
  const shut = () => { if (menu.hidden) return false; menu.hidden = true; bar.querySelector('[data-pa=menu]')?.setAttribute('aria-expanded', false); return true; };
  function draw() {
    const m = get(), b = m && at(); if (!b) { bar.hidden = true; return; }
    const h = m.lk ? `<button type="button" data-pa="lock" title="Unlock" aria-label="Unlock">${svg2(LOCK)}</button>` : `<button type="button" data-pa="lock" title="Lock" aria-label="Lock">${svg2(OPENED)}</button><button type="button" data-pa="dup" title="Duplicate (Ctrl+D)" aria-label="Duplicate">${svg('dup')}</button><button type="button" data-pa="del" title="Delete (Del)" aria-label="Delete">${svg('del')}</button><button type="button" data-pa="menu" title="More" aria-label="More" aria-haspopup="menu" aria-expanded="${!menu.hidden}">${svg2('M4.500 10h.01 M10 10h.01 M15.500 10h.01')}</button>`;
    if (h !== html) bar.innerHTML = html = h; bar.hidden = false;
    const w = bar.offsetWidth, t = bar.offsetHeight, [L, T, R, B] = b, over = T - t - 16, y = over >= 72 ? over : Math.min(innerHeight - t - 8, B + 16);
    bar.style.left = Math.max(8, Math.min(innerWidth - w - 8, (L + R) / 2 - w / 2)) + 'px'; bar.style.top = Math.max(8, y) + 'px';
  }
  function open(x, y) {
    const m = get(), row = (k, t, key = '', d = '', off = false) => `<button type="button" role="menuitem" data-pa="${k}"${off ? ' disabled' : ''}>${svg2(d)}<span>${t}</span>${key ? `<kbd>${key}</kbd>` : ''}</button>`, lk = !!m?.lk;
    menu.innerHTML = (m ? row('copy', 'Copy', 'Ctrl+C', ICON.dup) + row('style', 'Copy style', 'Ctrl+Alt+C', 'M4 4h11v4H4z M15 6h2v4h-7v3 M8.500 13h3v4h-3z') : '') + row('paste', 'Paste', 'Ctrl+V', 'M5 5h10v12H5z M8 3.500h4v3H8z', !clip)
      + (m ? row('dup', 'Duplicate', 'Ctrl+D', 'M7 7h9v9H7z M4 13V4h9 M11.500 9.500v4 M9.500 11.500h4', lk) + row('del', 'Delete', 'Delete', ICON.del, lk) + `<hr><div class="muAl"><span>Align to page</span><div>${ALIGN.map(a => a ? `<button type="button" role="menuitem" data-pa="al-${a[0]}" title="${a[1]}" aria-label="Align ${a[1].toLowerCase()}"${lk ? ' disabled' : ''}>${svg2({ l: 'M4 3v14 M7 6h9v3H7z M7 12h5v3H7z', c: 'M10 3v14 M5 6h10v3H5z M7 12h6v3H7z', r: 'M16 3v14 M4 6h9v3H4z M8 12h5v3H8z', t: 'M3 4h14 M6 7h3v9H6z M12 7h3v5h-3z', m: 'M3 10h14 M6 5h3v10H6z M12 7h3v6h-3z', b: 'M3 16h14 M6 4h3v9H6z M12 8h3v5h-3z' }[a[0]])}</button>` : '<i></i>').join('')}</div></div><hr>` + row('lock', lk ? 'Unlock' : 'Lock', 'Alt+Shift+L', lk ? LOCK : OPENED) : '');
    menu.hidden = false; const w = menu.offsetWidth, h = menu.offsetHeight; menu.style.left = Math.max(8, Math.min(innerWidth - w - 8, x)) + 'px'; menu.style.top = Math.max(8, Math.min(innerHeight - h - 8, y)) + 'px';
    bar.querySelector('[data-pa=menu]')?.setAttribute('aria-expanded', true);
  }
  const press = e => {
    const b = e.target.closest('[data-pa]'); if (!b) return; e.stopPropagation(); const k = b.dataset.pa;
    if (k === 'menu') { if (!shut()) { const r = b.getBoundingClientRect(); open(r.left, r.bottom + 8); } return; }
    shut(); act(k); root.focus({ preventScroll: true });
  };
  bar.addEventListener('click', press); menu.addEventListener('click', press);
  for (const x of [bar, menu]) for (const n of ['pointerdown', 'dblclick']) x.addEventListener(n, e => e.stopPropagation());
  for (const x of [bar, menu]) x.addEventListener('contextmenu', e => e.preventDefault());
  const away = e => { if (!menu.contains(e.target) && !bar.contains(e.target)) shut(); }; root.addEventListener('pointerdown', away, true);
  return { draw, open, shut, hide() { bar.hidden = true; }, destroy() { root.removeEventListener('pointerdown', away, true); bar.remove(); menu.remove(); } };
}
// The keys of that menu. Gives what to do, or ''
function pickedKey(e, sel) {
  const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
  if (mod && e.code === 'KeyC' && sel) return e.altKey ? 'style' : 'copy';
  if (mod && !e.altKey && k === 'v' && clip) return 'paste';
  return e.altKey && e.shiftKey && e.code === 'KeyL' && sel ? 'lock' : '';
}
// Moves a mark so that one side, or its middle, is on that of the page
function align(m, side, w, h) {
  const [x, y, a, b] = boundsOf(m, w, h), g = Math.max(w, h) * .012, dx = { l: g - x, c: (w - a) / 2 - x, r: w - g - a - x }[side] || 0, dy = { t: g - y, m: (h - b) / 2 - y, b: h - g - b - y }[side] || 0;
  m.pts = m.pts.map(p => [p[0] + dx / w, p[1] + dy / h]);
}
const shifted = (m, d = .025) => { const c = JSON.parse(JSON.stringify(m)); delete c.lk; const X = c.pts.map(p => p[0]), Y = c.pts.map(p => p[1]), dx = Math.max(...X) + d > 1 ? -d : d, dy = Math.max(...Y) + d > 1 ? -d : d; c.pts = c.pts.map(([x, y]) => [x + dx, y + dy]); return c; };
const restyle = (m, from) => { const { r, ...rest } = look(from); Object.assign(m, rest, { c: from.c }); if (m.t === 'box') m.r = r; if (m.t === 'text' && from.t === 'text') { if (from.z) m.z = from.z; else delete m.z; } };

// The handles of a mark. A text has its four corners: they make it larger or smaller, from the corner across
function grips(m, w, h) {
  const b = m.t === 'text' && labelBox(m); if (!b) return handles(m);
  const [x, y, a, c] = b, z = m.z || 1;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => { const ox = x + (i < 0 ? a : 0), oy = y + (j < 0 ? c : 0); return [(x + (i > 0 ? a + 4 : -4)) / w, (y + (j > 0 ? c + 4 : -4)) / h, (px, py) => {
    const k = Math.max(Z[0] / z, Math.min(Z[1] / z, (w - 8) / a, (h - 8) / c, Math.max(((px * w - ox) * i - 4) / a, ((py * h - oy) * j - 4) / c))); m.z = z * k; return [[(ox + i * a * k / 2) / w, (oy + j * c * k / 2) / h]];
  }, i * j > 0 ? 'nwse-resize' : 'nesw-resize']; });
}
// Typing on the picture: a field without a look of its own lies on the mark, which is drawn as it will be
const GHOST = 'Add text';
function sitOn(say, m, w, h, x0, y0) {
  const b = labelBox(m); if (!b) return; const { size, font, line, ink } = letters(m, w, h), n = m.text.split('\n').length;
  Object.assign(say.style, { left: x0 + b[0] - 6 + 'px', top: y0 + b[1] + (b[3] - n * line) / 2 + size * .02 + 'px', width: b[2] + 12 + 'px', height: n * line + 2 + 'px', font, lineHeight: line + 'px', caretColor: ink });
}
const onLabel = (m, x, y) => { const b = labelBox(m); return !!b && x >= b[0] - 3 && x <= b[0] + b[2] + 3 && y >= b[1] - 3 && y <= b[1] + b[3] + 3; };
// With Shift: a circle or a square, or a line in steps of 45 degrees
function square(t, a, b, w, h) {
  const inside = p => p.map(v => Math.max(0, Math.min(1, v))), dx = (b[0] - a[0]) * w, dy = (b[1] - a[1]) * h; if (['box', 'oval', 'tri', 'blur'].includes(t)) { const s = Math.min(Math.abs(dx), Math.abs(dy)); return inside([a[0] + Math.sign(dx) * s / w, a[1] + Math.sign(dy) * s / h]); }
  const r = Math.hypot(dx, dy), q = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4; return inside([a[0] + r * Math.cos(q) / w, a[1] + r * Math.sin(q) / h]);
}
const typed = (say, m) => { m.text = say.value.replace(/[^\S\n]+/g, ' ') || (m.t === 'text' ? GHOST : ' '); };
const sayKey = (e, m, stop) => { e.stopPropagation(); if (e.isComposing) return; if (e.key === 'Enter' && !(e.shiftKey && m?.t === 'text')) { e.preventDefault(); stop(); } else if (e.key === 'Escape') { e.preventDefault(); stop(); } };
function drawSelection(g, sel, w, h, image, frameOnly) {
  const X = sel.pts.map(p => [p[0] * w, p[1] * h]), isLinear = sel.t === 'line' || sel.t === 'arrow' || sel.t === 'call';
  if (!isLinear) {
    const r = boundsOf(sel, w, h);
    g.save();
    g.strokeStyle = '#4fd1c5'; g.lineWidth = 1.5; g.setLineDash([]);
    g.strokeRect(r[0] - 4, r[1] - 4, r[2] + 8, r[3] + 8);
    g.restore();
  }
  if (!sel.lk && !frameOnly) for (const [x, y] of grips(sel, w, h)) {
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
  el.innerHTML = `<div class="muHead"><div class="muTop"><button type="button" data-x="undo" title="Undo (Ctrl+Z)" aria-label="Undo">${svg('undo')}</button><button type="button" data-x="redo" title="Redo (Ctrl+Y)" aria-label="Redo">${svg('redo')}</button></div>
      <div class="muStyle" role="group" aria-label="Style"></div>
      <div class="muAct">${extra.map((b, i) => `<button type="button" class="gb" data-go="${i}" title="${esc(b.title || '')}">${esc(b.text)}</button>`).join('')}<button type="button" class="gb" data-x="copy">Copy</button><button type="button" class="gb" data-x="file">Save picture</button><button type="button" class="gb muDone" data-x="done">Done</button></div></div>
    <div class="muRail" role="toolbar" aria-label="Marking tools">${railHtml()}</div>
    <p class="muHint" role="status"></p>
    <div class="muStage"><canvas class="muPic"></canvas><canvas class="muInk"></canvas><textarea class="muSay" rows="1" maxlength="240" spellcheck="false" autocomplete="off" aria-label="Text" hidden></textarea></div>`;
  document.body.appendChild(el);
  const q = s => el.querySelector(s), stage = q('.muStage'), style = q('.muStyle'), flyEl = q('.muFly'), pic = q('.muPic'), ink = q('.muInk'), say = q('.muSay'), back = document.activeElement;

  const V = { x: 0, y: 0, w: 1, h: 1, z: 1 }; let sw = 1, sh = 1, dpr = 1, picAt = '', drawn = null;
  function view(z = V.z, px = sw / 2, py = sh / 2) {
    const f = Math.min(sw / im.naturalWidth, sh / im.naturalHeight), fx = (px - V.x) / V.w, fy = (py - V.y) / V.h; z = Math.max(1, Math.min(12, z));
    V.z = z; V.w = im.naturalWidth * f * z; V.h = im.naturalHeight * f * z; V.x = px - fx * V.w; V.y = py - fy * V.h; hold();
  }
  function hold() { const a = (v, s, m) => s <= m ? (m - s) / 2 : Math.max(m - s, Math.min(0, v)); V.x = a(V.x, V.w, sw); V.y = a(V.y, V.h, sh); paint(); if (saying) sit(); }
  let wide = 0;
  function measure() { if (wide !== innerWidth) { wide = innerWidth; holdHeight(style, q('.muHead'), P); } sw = Math.max(1, stage.clientWidth); sh = Math.max(1, stage.clientHeight); dpr = Math.min(3, devicePixelRatio || 1); for (const c of [pic, ink]) { c.width = Math.round(sw * dpr); c.height = Math.round(sh * dpr); } picAt = ''; view(); }
  const paint = () => { raf ||= requestAnimationFrame(() => { raf = 0; show(); }); };
  function show() {
    const at = [V.x, V.y, V.w, V.h].map(v => v.toFixed(2)).join();
    if (at !== picAt) { picAt = at; const g = pic.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, pic.width, pic.height); g.imageSmoothingQuality = 'high'; g.drawImage(im, V.x * dpr, V.y * dpr, V.w * dpr, V.h * dpr); }
    const g = ink.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, ink.width, ink.height); g.setTransform(dpr, 0, 0, dpr, V.x * dpr, V.y * dpr);
    g.save(); g.beginPath(); g.rect(0, 0, V.w, V.h); g.clip(); draw(g, [...marks.filter(m => m !== saying), ...(draft ? [draft] : [])], V.w, V.h, im); g.restore();
    if (saying) { g.save(); if (!say.value) g.globalAlpha = .55; draw(g, [saying], V.w, V.h, im); g.restore(); drawSelection(g, saying, V.w, V.h, im, true); sit(); }
    if (sel && !draft && !saying) drawSelection(g, sel, V.w, V.h, im);
    picked.draw();
  }

  const kind = () => sel ? sel.t : tool === 'select' ? '' : tool, now = () => sel || withPen(P, tool);
  let penCard = '', popOpen = '';
  const table = tableDock({ marks: () => marks, steps: () => undo, picked: () => sel, commit: () => commit(), host: () => el });
  function paintFly() {
    if (!fly || !FLYOUT[fly]) { flyEl.hidden = true; penCard = ''; return; }
    flyEl.hidden = false;
    if (fly === 'draw') { renderPenFlyout(flyEl, { tool, P, card: penCard, used: marks }); return; }
    if (fly === 'shape') { renderShapeFlyout(flyEl, { tool, m: now(), card: penCard }); return; }
    flyEl.className = 'muFly';
    flyEl.innerHTML = FLYOUT[fly].map(([k, lbl]) => `<button type="button" data-kind="${k}" class="${k === tool ? 'on' : ''}" title="${lbl}" aria-label="${lbl}">${svg(k)}<span>${lbl}</span></button>`).join('');
  }
  function bar() {
    const activeRail = groupOf(tool) || tool;
    for (const b of el.querySelectorAll('.muTools [data-t]')) { const on = b.dataset.t === activeRail; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    paintFly(); table.follow();
    const html = renderStyleBar(style, { k: !sel && penOf(P, tool) || sel?.lk ? '' : kind(), m: now(), moreOpen: P.more, popOpen });
    if (html !== drawn) style.innerHTML = drawn = html;
    q('[data-x=undo]').disabled = !undo.length; q('[data-x=redo]').disabled = !redo.length;
    q('.muHint').textContent = brush ? 'Click any mark to paste copied style (Esc to cancel).' : (HINT[tool] || ''); stage.dataset.t = tool;
    ink.style.cursor = tool === 'eraser' ? ERASER_CURSOR : '';
    paint();
  }
  function set(k, v, last = true) {
    if (!sel && penOf(P, tool) && k in penOf(P, tool)) penOf(P, tool)[k] = v; else if (sel?.t !== 'sta' && sel?.t !== 'pho' && !FREE.has(sel?.t)) P[k] = v;
    if (sel) sel[k] = v;
    const realK = kind() === 'rbox' ? 'box' : kind();
    if (k === 'w' && v === 0 && SHAPES.includes(realK) && (now().f || 0) === 0) { if (sel) sel.f = .25; else P.f = .25; }
    if ((k === 's' || k === 'fs') && sel) delete sel.z;
    if (saying) { savePrefs(P); if (last) bar(); show(); return; }
    if (last) { savePrefs(P); if (sel) commit(); else bar(); } else paint();
  }
  const read = (k, v) => ['w', 'f', 'd', 's', 'fs'].includes(k) ? +v : k === 'r' ? v === 'true' : v;
  style.addEventListener('input', e => { const { k } = e.target.dataset; if (!k) return; set(k, read(k, e.target.value), false); const o = e.target.parentElement.querySelector('output'); const lbl = k === 'f' ? (+e.target.value ? Math.round(e.target.value * 100) + '%' : 'Off') : k === 'w' && +e.target.value === 0 ? 'Off' : e.target.value; if (o) o.textContent = lbl; if (k === 'f') { const em = style.querySelector('.muFillBtn em'); if (em) em.textContent = lbl; } });
  style.addEventListener('change', e => { const { k } = e.target.dataset; if (k) { set(k, read(k, e.target.value)); (saying ? say : el).focus({ preventScroll: true }); } });
  function commit() { const all = JSON.stringify(clean(marks)); if (all !== last) { undo.push(last); if (undo.length > 200) undo.shift(); redo = []; last = all; save(JSON.parse(all)); } bar(); }
  function turn(from, to) { if (!from.length) return; stopSay(); draft = null; to.push(last); last = from.pop(); marks = JSON.parse(last); sel = null; save(JSON.parse(last)); bar(); }
  function pickTool(t) {
    stopSay(); finish(); popOpen = '';
    if (t === 'rbox') { P.r = true; savePrefs(P); } else if (t === 'box') { P.r = false; savePrefs(P); }
    tool = t; const g = groupOf(t); if (g) { P[g] = t; savePrefs(P); }
    if (t !== 'select') sel = null;
    bar();
  }
  function remove() { if (!sel || sel.lk) return; marks = marks.filter(m => m !== sel); sel = null; commit(); }
  function dup() { if (!sel) return; const copy = shifted(sel); marks.push(copy); sel = copy; commit(); }

  // Copy style: the next mark that is clicked gets it
  let brush = null;
  const painted = m => { if (!brush) return false; const from = brush; brush = null; if (!m || m.lk) { bar(); return !!m; } restyle(m, from); commit(); return true; };
  function act(k) {
    if (k === 'copy') { clip = JSON.parse(JSON.stringify(sel)); toast?.('Copied.', 1600); }
    else if (k === 'style') { brush = JSON.parse(JSON.stringify(sel)); toast?.('Now click the mark that gets this style.', 2600); bar(); }
    else if (k === 'paste') { sel = shifted(clip); marks.push(sel); tool = 'select'; fly = ''; commit(); }
    else if (k === 'dup') dup(); else if (k === 'del') remove();
    else if (k === 'lock') { if (sel.lk) delete sel.lk; else sel.lk = true; commit(); }
    else if (k.startsWith('al-')) { if (!sel.lk) { align(sel, k.slice(3), V.w, V.h); commit(); } }
  }
  const picked = pickedBar(el, { get: () => sel, act, at: () => { if (saying || draft || drag) return null; const r = stage.getBoundingClientRect(), [x, y, w, h] = boundsOf(sel, V.w, V.h), a = r.left + V.x + x, b = r.top + V.y + y; return a > r.right || b > r.bottom || a + w < r.left || b + h < r.top ? null : [a, b, a + w, b + h]; } });

  function sit() { sitOn(say, saying, V.w, V.h, V.x, V.y); }
  function ask(m) { saying = m; sel = m; say.value = m.text || ''; say.hidden = false; typed(say, m); bar(); show(); say.focus({ preventScroll: true }); say.select(); }
  function stopSay() {
    if (!saying) return; const m = saying; saying = null; say.hidden = true; m.text = tidy(m.t, say.value);
    if (!m.text) { marks = marks.filter(x => x !== m); sel = null; }
    commit(); el.focus({ preventScroll: true });
  }
  say.addEventListener('input', () => { if (saying) { typed(say, saying); show(); } });
  say.addEventListener('keydown', e => sayKey(e, saying, stopSay));
  say.addEventListener('blur', e => { if (!e.relatedTarget?.closest?.('.muStyle')) stopSay(); });
  el.addEventListener('pointerdown', e => { if (saying && !e.target.closest('.muSay,.muStyle,.muInk')) stopSay(); }, true);      // the focus can be on a colour then, so no blur tells it
  style.addEventListener('pointerdown', e => { if (saying && e.target.closest('button')) e.preventDefault(); });      // restyle while typing

  const at = e => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left - V.x) / V.w, (e.clientY - r.top - V.y) / V.h]; }, inside = p => p.map(v => Math.max(0, Math.min(1, v))), far = (a, b) => Math.hypot((a[0] - b[0]) * V.w, (a[1] - b[1]) * V.h);
  // A pen goes on drawing. After anything else the new mark is picked, ready to move or restyle
  const settle = m => { if (FREE.has(m.t)) { sel = null; return; } sel = m; tool = 'select'; fly = ''; };
  function add(m) { marks.push(m); settle(m); if (m.t === 'call' || m.t === 'text') { if (m.text) commit(); else ask(m); } else commit(); }
  function finish() {
    if (!draft?.corners) { draft = null; return; }
    const { corners, ...m } = draft; draft = null; m.pts = corners.filter((p, i) => !i || far(p, corners[i - 1]) > 4); if (m.pts.length >= KINDS[m.t]) add(m); else paint();
  }
  const fingers = new Map(); let pinch = null, tap = null, panned = false;
  ink.addEventListener('pointerdown', e => {
    e.preventDefault(); penCard = ''; popOpen = ''; if (fly !== 'draw') fly = ''; paintFly(); if (saying) { stopSay(); return; } el.focus({ preventScroll: true });
    fingers.set(e.pointerId, [e.clientX, e.clientY]); try { ink.setPointerCapture(e.pointerId); } catch (err) {}
    if (e.pointerType === 'touch' && fingers.size === 2) { if (drag?.was) sel.pts = drag.was; drag = null; if (!draft?.corners) draft = null; pinch = spread(); paint(); return; }
    if (fingers.size > 1) return; panned = false;
    if (e.button === 1 || e.button === 2) { drag = { pan: [e.clientX - V.x, e.clientY - V.y] }; stage.classList.add('pan'); return; } if (e.button) return;
    const p = at(e), X = p[0] * V.w, Y = p[1] * V.h, grip = e.pointerType === 'touch' ? 18 : 10;
    if (tool === 'eraser') {
      drag = { erase: true, did: false };
      const i = hit(marks, X, Y, V.w, V.h, grip + 4);
      if (i >= 0 && !marks[i].lk) { marks.splice(i, 1); sel = null; drag.did = true; paint(); }
      return;
    }
    if (sel && !draft && !sel.lk) { const h = grips(sel, V.w, V.h).find(([x, y]) => Math.hypot(x * V.w - X, y * V.h - Y) <= grip); if (h) { drag = { move: h[2], was: sel.pts, z: sel.z }; return; } }
    if (tool === 'select') { const i = hit(marks, X, Y, V.w, V.h, grip - 2), again = !!sel && sel === marks[i] && sel.t === 'text'; sel = marks[i] || null; if (painted(sel)) return; if (sel?.lk) {} else if (sel) drag = { from: p, was: sel.pts, again, label: sel.t === 'sta' || sel.t === 'call' && onLabel(sel, X, Y) }; else if (V.z > 1) { drag = { pan: [e.clientX - V.x, e.clientY - V.y] }; stage.classList.add('pan'); } bar(); return; }
    if (p.some(v => v < 0 || v > 1) && !draft) return;
    const a = inside(p), realT = tool === 'rbox' ? 'box' : tool === 'marker' ? 'pen' : tool === 'pline' ? 'line' : tool, base = { t: realT, c: now().c, ...look({ ...now(), t: realT }), ...(tool === 'rbox' ? { r: true } : tool === 'box' ? { r: false } : {}) }; sel = null;
    if (realT === 'text') { add({ ...base, text: '', pts: [a] }); return; }
    if (draft?.corners) { const c = draft.corners; if (draft.t === 'area' && c.length > 2 && far(a, c[0]) < grip) { finish(); return; } tap = { a, next: true }; c.push(a); draft.pts = [...c, a]; paint(); return; }
    if (realT === 'area' || tool === 'pline') { tap = { a, next: true }; draft = { ...base, corners: [a], pts: [a, a] }; paint(); return; }
    tap = { a }; draft = realT === 'call' ? { ...base, text: 'Label', pts: [a, a] } : realT === 'table' ? { ...base, rows: DEFAULT_TABLE(), pts: [a, a] } : { ...base, pts: [a, a] }; paint();
  });
  const spread = () => { const [a, b] = [...fingers.values()], r = stage.getBoundingClientRect(); return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), x: (a[0] + b[0]) / 2 - r.left, y: (a[1] + b[1]) / 2 - r.top, z: V.z }; };
  ink.addEventListener('pointermove', e => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch) { if (fingers.size < 2) return; const n = spread(); V.x += n.x - pinch.x; V.y += n.y - pinch.y; pinch.x = n.x; pinch.y = n.y; view(pinch.z * n.d / Math.max(1, pinch.d), n.x, n.y); return; }
    if ((drag?.move || drag?.from) && !sel) drag = null;                        // deleted or undone while it was held
    if (drag?.pan) { panned ||= Math.hypot(e.clientX - V.x - drag.pan[0], e.clientY - V.y - drag.pan[1]) > 4; if (!panned) return; V.x = e.clientX - drag.pan[0]; V.y = e.clientY - drag.pan[1]; hold(); return; }
    const p = at(e);
    if (drag?.erase) {
      const i = hit(marks, p[0] * V.w, p[1] * V.h, V.w, V.h, e.pointerType === 'touch' ? 20 : 14);
      if (i >= 0 && !marks[i].lk) { marks.splice(i, 1); sel = null; drag.did = true; paint(); }
      return;
    }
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
      else draft.pts = [draft.pts[0], e.shiftKey ? square(draft.t, draft.pts[0], a, V.w, V.h) : a];
      paint(); return;
    }
    if (tool === 'select' || sel) { const X = p[0] * V.w, Y = p[1] * V.h, h = sel && !sel.lk && grips(sel, V.w, V.h).find(([x, y]) => Math.hypot(x * V.w - X, y * V.h - Y) <= 10), on = !!h || tool === 'select' && hit(marks, X, Y, V.w, V.h) >= 0; if (on !== over) { over = on; stage.classList.toggle('grab', on); } ink.style.cursor = h?.[3] || ''; }
  });
  function release(e) {
    fingers.delete(e.pointerId); if (pinch) { if (!fingers.size) pinch = null; return; }
    if (drag) { const d = drag; drag = null; stage.classList.remove('pan'); if ((d.move || d.from) && !sel) return; if (d.erase) { if (d.did) commit(); return; } if (e.type === 'pointercancel' && d.was) { sel.pts = d.was; if (d.move) sel.z = d.z; } if (!d.pan) commit(); if (d.again && !d.on && e.type === 'pointerup' && sel) ask(sel); return; }
    if (!draft || !tap) return; const t = tap; tap = null; if (e.type === 'pointercancel') { if (!t.next) draft = null; paint(); return; } if (t.next) return;
    const m = draft, b = inside(at(e)), moved = m.t === 'pen' || m.t === 'hl' ? m.pts.length > 3 : far(t.a, b) > 5;
    if (m.t === 'line' && !moved) { m.corners = [t.a]; m.pts = [t.a, t.a]; paint(); return; }
    draft = null; if (m.t === 'call') { m.text = ''; if (!moved) m.pts[1] = inside([t.a[0] + (t.a[0] > .75 ? -.12 : .12), t.a[1] + (t.a[1] < .2 ? .12 : -.12)]); } else if (!moved) { paint(); return; }
    add(m);
  }
  ink.addEventListener('pointerup', release); ink.addEventListener('pointercancel', release);
  ink.addEventListener('dblclick', e => {
    if (draft?.corners) { finish(); return; } const p = at(e), i = hit(marks, p[0] * V.w, p[1] * V.h, V.w, V.h), m = marks[i]; if (tool === 'select' && m && !m.lk && NAMED.has(m.t)) ask(m); else if (tool === 'select' && m?.t === 'table' && !m.lk) { sel = m; table.open(m); }
  });
  ink.addEventListener('contextmenu', e => {
    e.preventDefault(); if (saying || draft || panned) return; const p = at(e), m = marks[hit(marks, p[0] * V.w, p[1] * V.h, V.w, V.h, 8)] || null;
    if (!m && !clip) return; drag = null; stage.classList.remove('pan'); tool = 'select'; fly = ''; sel = m; bar(); picked.open(e.clientX, e.clientY);
  });
  stage.addEventListener('wheel', e => { e.preventDefault(); const r = stage.getBoundingClientRect(); view(V.z * Math.exp(-Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode ? 30 : 1))) * .002), e.clientX - r.left, e.clientY - r.top); }, { passive: false });

  el.addEventListener('input', e => {
    const sk = e.target.dataset.sk;
    if (sk) {
      set(sk, read(sk, e.target.value), false);
      const o = e.target.nextElementSibling;
      if (o?.tagName === 'OUTPUT') o.textContent = sk === 'f' ? (+e.target.value ? Math.round(+e.target.value * 100) + '%' : 'Off') : sk === 'w' && +e.target.value === 0 ? 'Off' : e.target.value;
      if (sk === 'c') flyEl.querySelector('[data-pen="scol"]')?.style.setProperty('--c', e.target.value);
      if (sk === 'fc') flyEl.querySelector('[data-pen="sfill"]')?.style.setProperty('--c', e.target.value || now().c);
      return;
    }
    const pk = e.target.dataset.pk; if (!pk) return;
    const v = pk === 'op' ? (+e.target.value) / 100 : pk === 'w' ? +e.target.value : e.target.value;
    const p = penOf(P, tool); if (!p) return; p[pk] = v; savePrefs(P);
    if (pk === 'c') flyEl.querySelector('.penCol')?.style.setProperty('--c', v);
    const o = e.target.nextElementSibling; if (o?.tagName === 'OUTPUT') o.textContent = e.target.value;      // the slider stays: painting it again would stop the drag
  });
  el.addEventListener('change', e => { if (e.target.dataset.sk) savePrefs(P); });
  el.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return; const { t, x, kind: kindTo, go, pen, pc, pd, sk, sv } = b.dataset;
    if (sk !== undefined && sv !== undefined) { set(sk, read(sk, sv)); if (sk === 'c' || sk === 'fc') penCard = ''; bar(); return; }
    if (pen) { penCard = penCard === pen ? '' : pen; paintFly(); return; }
    if (pc) { penCard = ''; penOf(P, tool).c = pc; savePrefs(P); bar(); return; }
    if (pd !== undefined) { const p = penOf(P, tool); if (p) { p.d = +pd; savePrefs(P); paintFly(); } return; }
    if (go) { stopSay(); finish(); Promise.resolve(extra[+go].go(im, JSON.parse(last))).catch(err => { console.warn('Mark up', err); toast('Could not open that. Check the connection and try again.', 4000); }); return; }
    if (t) {
      if (FLYOUT[t]) { fly = fly === t ? '' : t; pickTool(t === 'draw' && !fly ? 'select' : P[t] || FLYOUT[t][0][0]); }
      else { fly = ''; pickTool(t); }
    } else if (kindTo) { if (fly !== 'draw') fly = ''; penCard = ''; pickTool(kindTo); }
    else if (handleStyleClick(b, { P, sel, now, kind, set, read, commit, bar, getPop: () => popOpen, setPop: v => { popOpen = v; }, openTable: () => table.open(sel), tableChanged: () => table.changed() })) {}
    else if (x === 'undo') turn(undo, redo); else if (x === 'redo') turn(redo, undo); else if (x === 'done') close(); else if (x) await give(x, b);
    if (el.isConnected && !saying && !table.on && !e.target.closest?.('.fpTblDock')) el.focus({ preventScroll: true });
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
    if (e.target.closest?.('.fpTblDock')) return;
    if (e.target.closest?.('#markUp select, #markUp input, #markUp textarea') && !['Escape'].includes(e.key)) return;
    if (e.target.closest?.('#markUp button') && (e.key === 'Enter' && !draft?.corners || e.key === ' ')) return;
    const k = e.key.toLowerCase();
    const pk = pickedKey(e, sel); if (pk) { e.preventDefault(); act(pk); return; }
    if (e.ctrlKey || e.metaKey) { if (k === 'z' || k === 'y') { e.preventDefault(); if (k === 'y' || e.shiftKey) turn(redo, undo); else turn(undo, redo); } else if (k === 'd' && sel) { e.preventDefault(); dup(); } return; }
    if (e.altKey) return;
    if (k === 'escape') { e.preventDefault(); if (picked.shut()) {} else if (popOpen) { popOpen = ''; bar(); } else if (table.on) { table.close(); } else if (brush) { brush = null; bar(); } else if (penCard) { penCard = ''; paintFly(); } else if (fly) { fly = ''; if (groupOf(tool) === 'draw') pickTool('select'); else paintFly(); } else if (draft) { draft = null; tap = null; paint(); } else if (sel) { sel = null; bar(); } else close(); }
    else if (k === 'enter') { if (draft?.corners) finish(); else if (sel && !sel.lk && NAMED.has(sel.t)) { e.preventDefault(); ask(sel); } }
    else if (k === 'delete' || k === 'backspace') { e.preventDefault(); if (draft?.corners) { draft.corners.pop(); if (draft.corners.length) draft.pts = [...draft.corners, draft.pts.at(-1)]; else draft = null; paint(); } else remove(); }
    else if (k === '0') view(1); else if (k === '+' || k === '=') view(V.z * 1.4); else if (k === '-') view(V.z / 1.4);
    else if (k.startsWith('arrow') && sel) { if (sel.lk) return; e.preventDefault(); const d = (e.shiftKey ? 10 : 1), dx = (k === 'arrowright') - (k === 'arrowleft'), dy = (k === 'arrowdown') - (k === 'arrowup'); sel.pts = sel.pts.map((p, i) => (sel.t === 'call' || sel.t === 'sta') && !i ? p : inside([p[0] + dx * d / V.w, p[1] + dy * d / V.h])); commit(); }
    else if (KEY[k] && !e.repeat) { fly = groupOf(KEY[k]) === 'draw' ? 'draw' : ''; pickTool(KEY[k]); }
  }
  el.addEventListener('keydown', e => { e.stopPropagation(); key(e); }); el.addEventListener('keyup', e => e.stopPropagation());
  const size = new ResizeObserver(measure); size.observe(stage); measure(); bar(); el.focus({ preventScroll: true });
  let shut = false;
  function close() { if (shut) return; stopSay(); finish(); table.close(); shut = true; unit.k = 1; size.disconnect(); picked.destroy(); cancelAnimationFrame(raf); el.remove(); for (const c of [pic, ink]) c.width = c.height = 0; back?.focus?.({ preventScroll: true }); done?.(); }
  return { key, close, get marks() { return JSON.parse(last); } };
}

// ======================================================================
//  IN-PLACE CANVA ANNOTATOR FOR FIGURE PREVIEW (#figPreview)
//  Mounts the floating left Canva rail + flyout + contextual top style bar directly onto #figPreview.
//  Draws live on the active figure's picture area without leaving Preview!
// ======================================================================
export function createCanvaAnnotator({ root, railHost, styleHost, dockHost, hintEl, getTarget, usedMarks, onMarksChange, toast }) {
  const P = loadPrefs();
  let tool = 'select', fly = '', penCard = '', sel = null, draft = null, drag = null, saying = null, tap = null, drawn = null;
  let undo = [], redo = [], activeId = '', last = '[]', eraseHover = null, namesKey = '';

  railHost.innerHTML = railHtml();
  const flyEl = railHost.querySelector('.muFly');
  const say = document.createElement('textarea');
  say.className = 'muSay fpSay'; say.rows = 1; say.maxLength = 240; say.spellcheck = false; say.hidden = true; say.setAttribute('aria-label', 'Text');
  root.appendChild(say);

  const curTarget = () => getTarget();
  const marksOf = () => curTarget()?.marks || [];
  // Cached named-mark bounds: only re-measure when marks, figure or canvas size change (never on every mousemove!)
  function names(t = curTarget(), force = false) {
    if (!t?.ink || !t.w) return;
    const L = t.marks.filter(m => NAMED.has(m.t)); if (!L.length) return;
    const key = `${t.id}|${Math.round(t.w)}x${Math.round(t.h)}|${L.length}|${last.length}`;
    if (!force && key === namesKey) return;
    namesKey = key;
    const g = t.ink.getContext('2d'), was = unit.k; unit.k = t.sizeK || 1; g.save(); g.globalAlpha = 0; g.beginPath(); g.rect(0, 0, 0, 0); g.clip(); try { draw(g, L, t.w, t.h, t.image); } finally { g.restore(); unit.k = was; }
  }
  const kind = () => sel ? sel.t : tool === 'select' ? '' : tool, now = () => sel || withPen(P, tool);

  function syncTarget() {
    const t = curTarget();
    const id = t?.id || '';
    if (id !== activeId) {
      stopSay(); finish(); picked.shut(); table.close();
      activeId = id; sel = null; draft = null; drag = null; popOpen = '';
      undo = []; redo = [];
      last = JSON.stringify(clean(marksOf()));
    }
    bar();
  }
  function paintFly() {
    if (!fly || !FLYOUT[fly]) { flyEl.hidden = true; penCard = ''; return; }
    flyEl.hidden = false;
    if (fly === 'draw') { renderPenFlyout(flyEl, { tool, P, card: penCard, used: usedMarks?.() || marksOf() }); return; }
    if (fly === 'shape') { renderShapeFlyout(flyEl, { tool, m: now(), card: penCard }); return; }
    flyEl.className = 'muFly';
    flyEl.innerHTML = FLYOUT[fly].map(([k, lbl]) => `<button type="button" data-kind="${k}" class="${k === tool ? 'on' : ''}" title="${lbl}" aria-label="${lbl}">${svg(k)}<span>${lbl}</span></button>`).join('');
  }
  let popOpen = '';
  const table = tableDock({ marks: marksOf, steps: () => undo, picked: () => sel, commit: () => commit(), host: () => dockHost || root });
  const uBtnOf = () => root.querySelector('[data-cx=undo]');
  function bar() {
    const activeRail = groupOf(tool) || tool;
    for (const b of railHost.querySelectorAll('.muTools [data-t]')) { const on = b.dataset.t === activeRail; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    paintFly(); table.follow();
    const t = curTarget();
    const uBtn = uBtnOf(), rBtn = root.querySelector('[data-cx=redo]'), cBtn = root.querySelector('[data-cx=cpstyle]'), dBtn = root.querySelector('[data-cx=del]'), pBtn = root.querySelector('[data-cx=dup]');
    if (uBtn) uBtn.disabled = !undo.length;
    if (rBtn) rBtn.disabled = !redo.length;
    if (cBtn) { cBtn.hidden = !sel && !brush; cBtn.classList.toggle('on', !!brush); }
    if (dBtn) dBtn.hidden = !sel || !!sel.lk;
    if (pBtn) pBtn.hidden = !sel || !!sel.lk;
    const html = t?.editable ? renderStyleBar(styleHost, { k: !sel && penOf(P, tool) || sel?.lk ? '' : kind(), m: now(), moreOpen: P.more, popOpen }) : '';
    if (html !== drawn) styleHost.innerHTML = drawn = html;
    if (hintEl) hintEl.textContent = t?.editable ? (brush ? 'Click any mark to paste copied style (Esc to cancel).' : tool !== 'select' ? (HINT[tool] || '') : '') : '';
    if (t?.ink) t.ink.style.cursor = tool === 'eraser' ? ERASER_CURSOR : tool === 'text' ? 'text' : tool !== 'select' ? 'crosshair' : 'default';
    if (tool !== 'eraser') eraseHover = null;
    drawOverlay();
  }
  function drawOverlay(fresh = false) { names(undefined, fresh === true); paintInk();      // fresh: the page was drawn, at its own size
    if (saying) sit(); picked.draw(); }
  function paintInk() {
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
      if (drag && !drag.erase && sel) {
        g.save(); g.beginPath(); g.rect(0, 0, w, h); g.clip();
        draw(g, [sel], w, h, image);
        g.restore();
      }
      if (saying) { g.save(); if (!say.value) g.globalAlpha = .55; draw(g, [saying], w, h, image); g.restore(); drawSelection(g, saying, w, h, image, true); }
      if (sel && !draft && !saying) drawSelection(g, sel, w, h, image);
      if (tool === 'eraser' && eraseHover && !eraseHover.lk) {
        const [bx, by, bw, bh] = boundsOf(eraseHover, w, h);
        g.save();
        g.strokeStyle = '#ef4444'; g.fillStyle = 'rgba(239, 68, 68, 0.14)'; g.lineWidth = 2; g.setLineDash([5, 4]);
        g.fillRect(bx - 4, by - 4, bw + 8, bh + 8);
        g.strokeRect(bx - 4, by - 4, bw + 8, bh + 8);
        g.restore();
      }
    } finally { unit.k = wasK; }
  }
  function commit() {
    const t = curTarget(); if (!t?.editable) return;
    const selIdx = sel ? t.marks.indexOf(sel) : -1;
    const cleaned = clean(t.marks), all = JSON.stringify(cleaned);
    if (all !== last) {
      undo.push(last); if (undo.length > 150) undo.shift(); redo = []; last = all; namesKey = '';
      t.marks.splice(0, t.marks.length, ...JSON.parse(all));
      sel = selIdx >= 0 && selIdx < t.marks.length ? t.marks[selIdx] : null;
      onMarksChange(t.id, JSON.parse(all));
    }
    bar();
  }
  function turn(from, to) {
    const t = curTarget(); if (!t?.editable || !from.length) return;
    stopSay(); draft = drag = null; to.push(last); last = from.pop(); namesKey = '';
    const nextMarks = JSON.parse(last);
    t.marks.splice(0, t.marks.length, ...nextMarks); sel = null;
    onMarksChange(t.id, JSON.parse(last));
    bar();
  }
  function set(k, v, lastVal = true) {
    if (!sel && penOf(P, tool) && k in penOf(P, tool)) penOf(P, tool)[k] = v; else if (sel?.t !== 'sta' && sel?.t !== 'pho' && !FREE.has(sel?.t)) P[k] = v;
    if (sel) sel[k] = v;
    const realK = kind() === 'rbox' ? 'box' : kind();
    if (k === 'w' && v === 0 && SHAPES.includes(realK) && (now().f || 0) === 0) { if (sel) sel.f = .25; else P.f = .25; }
    if ((k === 's' || k === 'fs') && sel) delete sel.z;
    if (saying) { savePrefs(P); if (lastVal) bar(); else drawOverlay(); return; }
    if (lastVal) { savePrefs(P); if (sel) commit(); else bar(); } else { const t = curTarget(); if (sel && t) onMarksChange(t.id, clean(t.marks), true); drawOverlay(); }
  }
  const read = (k, v) => ['w', 'f', 'd', 's', 'fs'].includes(k) ? +v : k === 'r' ? v === 'true' : v;
  styleHost.addEventListener('input', e => { const { k } = e.target.dataset; if (!k) return; set(k, read(k, e.target.value), false); const o = e.target.parentElement.querySelector('output'); const lbl = k === 'f' ? (+e.target.value ? Math.round(e.target.value * 100) + '%' : 'Off') : k === 'w' && +e.target.value === 0 ? 'Off' : e.target.value; if (o) o.textContent = lbl; if (k === 'f') { const em = styleHost.querySelector('.muFillBtn em'); if (em) em.textContent = lbl; } });
  styleHost.addEventListener('change', e => { const { k } = e.target.dataset; if (k) { set(k, read(k, e.target.value)); if (saying) say.focus({ preventScroll: true }); } });

  function pickTool(t) {
    stopSay(); finish(); popOpen = '';
    if (t === 'rbox') { P.r = true; savePrefs(P); } else if (t === 'box') { P.r = false; savePrefs(P); }
    tool = t; const g = groupOf(t); if (g) { P[g] = t; savePrefs(P); }
    if (t !== 'select') sel = null;
    bar();
  }
  function remove() { const t = curTarget(); if (!sel || sel.lk || !t?.editable) return; const i = t.marks.indexOf(sel); if (i >= 0) t.marks.splice(i, 1); sel = null; commit(); }
  function dup() { const t = curTarget(); if (!sel || !t?.editable) return; const copy = shifted(sel); t.marks.push(copy); sel = copy; commit(); }
  // Copy style: the next mark that is clicked gets it
  let brush = null;
  const painted = m => { if (!brush) return false; const from = brush; brush = null; if (!m || m.lk) { bar(); return !!m; } restyle(m, from); commit(); return true; };
  function act(k) {
    if (k === 'copy') { clip = JSON.parse(JSON.stringify(sel)); toast?.('Copied.', 1600); }
    else if (k === 'style') { brush = JSON.parse(JSON.stringify(sel)); toast?.('Now click the mark that gets this style.', 2600); bar(); }
    else if (k === 'paste') { const t = curTarget(); if (!t?.editable) return; sel = shifted(clip); t.marks.push(sel); tool = 'select'; fly = ''; commit(); }
    else if (k === 'dup') dup(); else if (k === 'del') remove();
    else if (k === 'lock') { if (sel.lk) delete sel.lk; else sel.lk = true; commit(); }
    else if (k.startsWith('al-')) { if (!sel.lk) { const t = curTarget(), was = unit.k; names(t); unit.k = t.sizeK || 1; align(sel, k.slice(3), t.w, t.h); unit.k = was; commit(); } }
  }
  const picked = pickedBar(root, { get: () => sel, act, at: () => { const t = curTarget(); if (saying || draft || drag || !t?.editable) return null; const [x, y, w, h] = boundsOf(sel, t.w, t.h), r = t.rect; return [r.left + x, r.top + y, r.left + x + w, r.top + y + h]; } });
  function sit() { const t = curTarget(); if (!t?.ink || !saying) return; const was = unit.k; unit.k = t.sizeK || 1; try { sitOn(say, saying, t.w, t.h, t.rect.left, t.rect.top); } finally { unit.k = was; } }
  function ask(m) {
    saying = m; sel = m; say.value = m.text || ''; say.hidden = false; typed(say, m);
    const t = curTarget(); if (t) onMarksChange(t.id, clean(t.marks), true);            // the page is drawn without it: it is on top while it is typed
    bar(); say.focus({ preventScroll: true }); say.select();
  }
  function stopSay() {
    if (!saying) return; const t = curTarget(), m = saying; saying = null; say.hidden = true; m.text = tidy(m.t, say.value);
    if (!m.text && t) { const i = t.marks.indexOf(m); if (i >= 0) t.marks.splice(i, 1); sel = null; }
    commit();
    if (t) onMarksChange(t.id, clean(t.marks), true);
  }
  say.addEventListener('input', () => { if (saying) { typed(say, saying); drawOverlay(); } });
  say.addEventListener('keydown', e => sayKey(e, saying, stopSay));
  say.addEventListener('blur', e => { if (!e.relatedTarget?.closest?.('.muStyle')) stopSay(); });
  root.addEventListener('pointerdown', e => { if (saying && !e.target.closest('.muSay,.muStyle,.fpInk')) stopSay(); }, true);      // the focus can be on a colour then, so no blur tells it
  styleHost.addEventListener('pointerdown', e => { if (saying && e.target.closest('button')) e.preventDefault(); });      // restyle while typing

  const inside = p => p.map(v => Math.max(0, Math.min(1, v)));
  const far = (a, b, t) => Math.hypot((a[0] - b[0]) * t.w, (a[1] - b[1]) * t.h);
  // A pen goes on drawing. After anything else the new mark is picked, ready to move or restyle
  const settle = m => { if (FREE.has(m.t)) { sel = null; return; } sel = m; tool = 'select'; fly = ''; };
  function add(m) { const t = curTarget(); if (!t?.editable) return; t.marks.push(m); settle(m); if (m.t === 'text' || m.t === 'call') ask(m); else commit(); }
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
    penCard = ''; popOpen = ''; if (fly !== 'draw') fly = ''; paintFly();
    if (saying) { stopSay(); return true; } names(t);
    const X = p[0] * t.w, Y = p[1] * t.h, grip = e.pointerType === 'touch' ? 16 : 9;
    const wasK = unit.k; unit.k = t.sizeK || 1;
    try {
      if (tool === 'eraser') {
        drag = { erase: true, did: false };
        const i = hit(t.marks, X, Y, t.w, t.h, grip + 4);
        if (i >= 0 && !t.marks[i].lk) { t.marks.splice(i, 1); sel = null; eraseHover = null; drag.did = true; onMarksChange(t.id, t.marks, true); paintInk(); }
        return true;
      }
      if (sel && !draft && !sel.lk) {
        const h = grips(sel, t.w, t.h).find(([x, y]) => Math.hypot(x * t.w - X, y * t.h - Y) <= grip);
        if (h) { drag = { move: h[2], was: sel.pts, z: sel.z, hidBase: false }; e.preventDefault(); return true; }
      }
      if (tool === 'select') {
        const i = hit(t.marks, X, Y, t.w, t.h, grip - 2), again = !!sel && sel === t.marks[i] && sel.t === 'text';
        sel = t.marks[i] || null;
        if (painted(sel)) return true;
        if (sel?.lk) { bar(); return true; }
        if (sel) { drag = { from: p, was: sel.pts, again, label: sel.t === 'sta' || sel.t === 'call' && onLabel(sel, X, Y), hidBase: false }; e.preventDefault(); bar(); return true; }
        bar(); return false;
      }
      e.preventDefault();
      const a = inside(p), realT = tool === 'rbox' ? 'box' : tool === 'marker' ? 'pen' : tool === 'pline' ? 'line' : tool, base = { t: realT, c: now().c, ...look({ ...now(), t: realT }), ...(tool === 'rbox' ? { r: true } : tool === 'box' ? { r: false } : {}) }; sel = null;
      if (realT === 'text') { add({ ...base, text: '', pts: [a] }); return true; }
      if (draft?.corners) {
        const c = draft.corners;
        if (draft.t === 'area' && c.length > 2 && far(a, c[0], t) < grip) { finish(); return true; }
        tap = { a, next: true }; c.push(a); draft.pts = [...c, a]; drawOverlay(); return true;
      }
      if (realT === 'area' || tool === 'pline') { tap = { a, next: true }; draft = { ...base, corners: [a], pts: [a, a] }; drawOverlay(); return true; }
      tap = { a }; draft = realT === 'call' ? { ...base, text: 'Label', pts: [a, a] } : realT === 'table' ? { ...base, rows: DEFAULT_TABLE(), pts: [a, a] } : { ...base, pts: [a, a] }; drawOverlay(); return true;
    } finally { unit.k = wasK; }
  }
  function onMove(e) {
    const t = curTarget(); if (!t?.editable) return;
    if (drag && !drag.erase && !sel) drag = null;                              // deleted or undone while it was held
    if (!drag && !draft) return;
    const rr = t.ink.getBoundingClientRect(), p = [(e.clientX - rr.left) / t.w, (e.clientY - rr.top) / t.h];
    if (drag?.erase) {
      const wasK = unit.k; unit.k = t.sizeK || 1;
      try {
        const i = hit(t.marks, p[0] * t.w, p[1] * t.h, t.w, t.h, e.pointerType === 'touch' ? 20 : 14);
        if (i >= 0 && !t.marks[i].lk) { t.marks.splice(i, 1); sel = null; eraseHover = null; drag.did = true; onMarksChange(t.id, t.marks, true); paintInk(); }
      } finally { unit.k = wasK; }
      return;
    }
    if (drag?.move) {
      sel.pts = drag.move(...inside(p));
      if (!drag.hidBase) { drag.hidBase = true; onMarksChange(t.id, t.marks, true); }
      paintInk(); return;
    }
    if (drag?.from) {
      let dx = p[0] - drag.from[0], dy = p[1] - drag.from[1];
      if (!drag.on && Math.hypot(dx * t.w, dy * t.h) < 3) return;
      drag.on = true;
      const xs = drag.was.map(v => v[0]), ys = drag.was.map(v => v[1]);
      dx = Math.max(-Math.max(...xs), Math.min(1 - Math.min(...xs), dx));
      dy = Math.max(-Math.max(...ys), Math.min(1 - Math.min(...ys), dy));
      sel.pts = drag.was.map((v, i) => drag.label && !i ? v : [v[0] + dx, v[1] + dy]);      // the name of a station moves, its place does not
      if (!drag.hidBase) { drag.hidBase = true; onMarksChange(t.id, t.marks, true); }
      paintInk(); return;
    }
    if (draft?.corners) { draft.pts = [...draft.corners, inside(p)]; paintInk(); return; }
    if (draft && tap) {
      const a = inside(p), free = draft.t === 'pen' || draft.t === 'hl';
      if (free) { for (const ev of e.getCoalescedEvents?.() || [e]) { const v = inside([(ev.clientX - rr.left) / t.w, (ev.clientY - rr.top) / t.h]); if (far(v, draft.pts.at(-1), t) > 3 && draft.pts.length < 2900) draft.pts.push(v); } }
      else draft.pts = [draft.pts[0], e.shiftKey ? square(draft.t, draft.pts[0], a, t.w, t.h) : a];
      paintInk();
    }
  }
  // The pointer says what a press would do: draw, erase, type, move or resize
  function onHover(e) {
    const t = curTarget(); if (!t?.ink || e.target !== t.ink) { if (eraseHover) { eraseHover = null; paintInk(); } return; }
    let c = 'default';
    if (tool === 'eraser') {
      c = ERASER_CURSOR;
      const X = e.clientX - t.rect.left, Y = e.clientY - t.rect.top, was = unit.k; names(t); unit.k = t.sizeK || 1;
      let nextH = null;
      try { const i = hit(t.marks, X, Y, t.w, t.h, 13); if (i >= 0 && !t.marks[i].lk) nextH = t.marks[i]; } finally { unit.k = was; }
      if (nextH !== eraseHover) { eraseHover = nextH; paintInk(); }
    } else {
      if (eraseHover) { eraseHover = null; paintInk(); }
      if (tool === 'text') c = 'text'; else if (tool !== 'select') c = 'crosshair';
      if (t.editable && !saying && (tool === 'select' || sel)) {
        const X = e.clientX - t.rect.left, Y = e.clientY - t.rect.top, was = unit.k; names(t); unit.k = t.sizeK || 1;
        try { const h = sel && !sel.lk && grips(sel, t.w, t.h).find(([x, y]) => Math.hypot(x * t.w - X, y * t.h - Y) <= 9); if (h) c = h[3] || 'move'; else if (tool === 'select') { const m = t.marks[hit(t.marks, X, Y, t.w, t.h, 7)]; if (m) c = m === sel && m.t === 'text' && !m.lk ? 'text' : m.lk ? 'default' : 'move'; } } finally { unit.k = was; }
      }
    }
    if (t.ink.style.cursor !== c) t.ink.style.cursor = c;
  }
  function onUp(e) {
    const t = curTarget();
    if (drag) { const d = drag; drag = null; if (!d.erase && !sel) { drawOverlay(); return; } if (d.erase) { if (d.did) { namesKey = ''; commit(); } return; } if (e.type === 'pointercancel' && d.was) { sel.pts = d.was; if (d.move) sel.z = d.z; } namesKey = ''; commit(); if (d.again && !d.on && e.type === 'pointerup' && sel) ask(sel); return; }
    if (!draft || !tap || !t) return;
    const tp = tap; tap = null;
    if (e.type === 'pointercancel') { if (!tp.next) draft = null; drawOverlay(); return; }
    if (tp.next) return;
    const rr = t.ink.getBoundingClientRect(), b = inside([(e.clientX - rr.left) / t.w, (e.clientY - rr.top) / t.h]);
    const m = draft, moved = m.t === 'pen' || m.t === 'hl' ? m.pts.length > 3 : far(tp.a, b, t) > 5;
    if (m.t === 'line' && !moved) { m.corners = [tp.a]; m.pts = [tp.a, tp.a]; drawOverlay(); return; }
    draft = null; if (m.t === 'call') m.text = ''; if (!moved) { drawOverlay(); return; }
    add(m);
  }
  function onMenu(e) {
    const t = curTarget(); if (!t?.editable || saying || draft) return; names(t);
    const X = e.clientX - t.rect.left, Y = e.clientY - t.rect.top, wasK = unit.k; let m; unit.k = t.sizeK || 1; try { m = t.marks[hit(t.marks, X, Y, t.w, t.h, 8)] || null; } finally { unit.k = wasK; }
    if (!m && !clip) return; drag = null; tool = 'select'; fly = ''; sel = m; bar(); picked.open(e.clientX, e.clientY);
  }
  function onDbl(e) {
    const t = curTarget(); if (!t?.editable) return false;
    if (draft?.corners) { finish(); return true; }
    if (tool !== 'select') return false; names(t);
    const rr = t.ink.getBoundingClientRect(), X = e.clientX - rr.left, Y = e.clientY - rr.top;
    const wasK = unit.k; unit.k = t.sizeK || 1;
    let m = null;
    try { const i = hit(t.marks, X, Y, t.w, t.h); m = t.marks[i]; } finally { unit.k = wasK; }
    if (m?.lk) return true;
    if (m && NAMED.has(m.t)) { ask(m); return true; }
    if (m && m.t === 'table') { sel = m; bar(); table.open(sel); return true; }
    return false;
  }

  railHost.addEventListener('input', e => {
    const sk = e.target.dataset.sk;
    if (sk) {
      set(sk, read(sk, e.target.value), false);
      const o = e.target.nextElementSibling;
      if (o?.tagName === 'OUTPUT') o.textContent = sk === 'f' ? (+e.target.value ? Math.round(+e.target.value * 100) + '%' : 'Off') : sk === 'w' && +e.target.value === 0 ? 'Off' : e.target.value;
      if (sk === 'c') flyEl.querySelector('[data-pen="scol"]')?.style.setProperty('--c', e.target.value);
      if (sk === 'fc') flyEl.querySelector('[data-pen="sfill"]')?.style.setProperty('--c', e.target.value || now().c);
      return;
    }
    const pk = e.target.dataset.pk; if (!pk) return;
    const v = pk === 'op' ? (+e.target.value) / 100 : pk === 'w' ? +e.target.value : e.target.value;
    const p = penOf(P, tool); if (!p) return; p[pk] = v; savePrefs(P);
    if (pk === 'c') flyEl.querySelector('.penCol')?.style.setProperty('--c', v);
    const o = e.target.nextElementSibling; if (o?.tagName === 'OUTPUT') o.textContent = e.target.value;      // the slider stays: painting it again would stop the drag
  });
  railHost.addEventListener('change', e => { if (e.target.dataset.sk) savePrefs(P); });
  railHost.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const { t, kind: kindTo, pen, pc, pd, sk, sv } = b.dataset;
    if (sk !== undefined && sv !== undefined) { set(sk, read(sk, sv)); if (sk === 'c' || sk === 'fc') penCard = ''; bar(); return; }
    if (pen) { penCard = penCard === pen ? '' : pen; paintFly(); return; }
    if (pc) { penCard = ''; penOf(P, tool).c = pc; savePrefs(P); bar(); return; }
    if (pd !== undefined) { const p = penOf(P, tool); if (p) { p.d = +pd; savePrefs(P); paintFly(); } return; }
    if (t) {
      if (FLYOUT[t]) { fly = fly === t ? '' : t; pickTool(t === 'draw' && !fly ? 'select' : P[t] || FLYOUT[t][0][0]); }
      else { fly = ''; pickTool(t); }
    } else if (kindTo) { if (fly !== 'draw' && fly !== 'shape') fly = ''; penCard = ''; pickTool(kindTo); }
  });
  styleHost.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    handleStyleClick(b, { P, sel, now, kind, set, read, commit, bar, getPop: () => popOpen, setPop: v => { popOpen = v; }, openTable: () => table.open(sel), tableChanged: () => table.changed() });
  });
  root.addEventListener('click', e => {
    const b = e.target.closest('[data-cx]'); if (!b) return;
    const cx = b.dataset.cx;
    if (cx === 'undo') turn(undo, redo);
    else if (cx === 'redo') turn(redo, undo);
    else if (cx === 'cpstyle') { if (brush) { brush = null; bar(); } else if (sel) act('style'); }
    else if (cx === 'dup') dup();
    else if (cx === 'del') remove();
  });

  function onKey(e) {
    if (e.target.matches?.('input,textarea,select')) return false;
    if (e.target.closest?.('.muPick,.muMenu,.muRail') && ['Enter', ' '].includes(e.key)) return false;
    const k = e.key.toLowerCase();
    const pk = pickedKey(e, sel); if (pk && curTarget()?.editable) { e.preventDefault(); act(pk); return true; }
    if (e.ctrlKey || e.metaKey) {
      if (k === 'z' || k === 'y') { e.preventDefault(); if (k === 'y' || e.shiftKey) turn(redo, undo); else turn(undo, redo); return true; }
      if (k === 'd' && sel) { e.preventDefault(); dup(); return true; }
      return false;
    }
    if (e.altKey) return false;
    if (k === 'escape') {
      if (picked.shut()) {} else if (popOpen) { popOpen = ''; bar(); return true; } else if (table.on) { table.close(); return true; } else if (brush) { brush = null; bar(); } else if (penCard) { penCard = ''; paintFly(); } else if (fly) { fly = ''; if (groupOf(tool) === 'draw') pickTool('select'); else paintFly(); return true; }
      if (draft) { draft = null; tap = null; drawOverlay(); return true; }
      if (sel) { sel = null; bar(); return true; }
      return false;
    }
    if (k === 'enter') { if (draft?.corners) { finish(); return true; } if (sel && !sel.lk && NAMED.has(sel.t)) { e.preventDefault(); ask(sel); return true; } return false; }
    if ((k === 'delete' || k === 'backspace') && (sel || draft?.corners)) {
      e.preventDefault();
      if (draft?.corners) { draft.corners.pop(); if (draft.corners.length) draft.pts = [...draft.corners, draft.pts.at(-1)]; else draft = null; drawOverlay(); }
      else remove();
      return true;
    }
    if (k.startsWith('arrow') && sel) {                                       // moves the picked mark, not to another figure
      e.preventDefault(); if (sel.lk) return true; const t = curTarget(), d = (e.shiftKey ? 10 : 1), dx = (k === 'arrowright') - (k === 'arrowleft'), dy = (k === 'arrowdown') - (k === 'arrowup');
      sel.pts = sel.pts.map((p, i) => (sel.t === 'call' || sel.t === 'sta') && !i ? p : inside([p[0] + dx * d / t.w, p[1] + dy * d / t.h])); commit(); return true;
    }
    if (KEY[k] && !e.repeat) { fly = groupOf(KEY[k]) === 'draw' ? 'draw' : ''; pickTool(KEY[k]); return true; }
    return false;
  }

  return {
    get tool() { return tool; },
    get editing() { return saying; },
    get draggingMark() { return drag && !drag.erase && sel ? sel : null; },
    // Ends what is half done, on the figure it was started on: typed text, a line of many points, a mark that is held
    settle() { stopSay(); finish(); tap = null; const d = drag; drag = null; if (d && (d.erase ? d.did : sel)) { if (!d.erase && sel) namesKey = ''; commit(); } table.close(); },
    // The marks were made again, for another scale: steps back would put them at their old places
    resetSelection() { stopSay(); table.close(); sel = null; eraseHover = null; namesKey = ''; popOpen = ''; const all = JSON.stringify(clean(marksOf())); if (all !== last) { undo = []; redo = []; last = all; } bar(); },
    syncTarget, drawOverlay, onDown, onMove, onHover, onUp, onDbl, onMenu, onKey,
    get busy() { return !!(draft || drag || saying || tool !== 'select'); },
    destroy() { this.settle(); picked.destroy(); say.remove(); },
  };
}
