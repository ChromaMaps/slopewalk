import 'sw/figure';   // keeps the start-up order: this file runs right after figure.js
import { $ } from 'sw/core';

// ======================================================================
//  APPEARANCE: preset color palettes, Solid/Frosted surfaces, and Motion
//  preference (Settings -> Appearance). Stored in localStorage['sw.theme'].
// ======================================================================

const PALETTES = [
  { id: 'slate',    name: 'Slate Teal',     bg: '#0f1418', acc: '#4fd1c5', light: false },
  { id: 'glacier',  name: 'Glacier',        bg: '#0c1722', acc: '#67d4ff', light: false },
  { id: 'timber',   name: 'Timberline',     bg: '#0e1814', acc: '#34d399', light: false },
  { id: 'aurora',   name: 'Aurora',         bg: '#131120', acc: '#c084fc', light: false },
  { id: 'cobalt',   name: 'Cobalt CAD',     bg: '#0e1222', acc: '#818cf8', light: false },
  { id: 'hivis',    name: 'High-Vis Lime',  bg: '#101417', acc: '#a3e635', light: false },
  { id: 'rose',     name: 'Rose Quartz',    bg: '#181016', acc: '#fb7185', light: false },
  { id: 'mono',     name: 'Monochrome',     bg: '#121416', acc: '#f8fafc', light: false },
  { id: 'daylight', name: 'Daylight Field', bg: '#e7eef4', acc: '#0d9488', light: true  },
  { id: 'topo',     name: 'Topo Paper',     bg: '#efe9db', acc: '#15803d', light: true  },
];
const PAL_BY_ID = new Map(PALETTES.map(p => [p.id, p]));
const STORAGE_KEY = 'sw.theme';

const THEME = (() => {
  const prefersReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const state = {
    palette: 'slate',
    surface: 'solid',
    motion: prefersReduced() ? 'reduced' : 'spring',
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      if (PAL_BY_ID.has(saved.palette)) state.palette = saved.palette;
      if (saved.surface === 'solid' || saved.surface === 'frosted') state.surface = saved.surface;
      if (saved.motion === 'spring' || saved.motion === 'reduced') state.motion = saved.motion;
    }
  } catch (e) {}

  const listeners = new Set();
  const root = document.documentElement;

  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
  }

  function apply() {
    const pal = PAL_BY_ID.get(state.palette) || PALETTES[0];
    root.dataset.palette = pal.id;
    root.dataset.surface = state.surface;
    root.dataset.motion = state.motion;
    if (pal.light) root.dataset.light = '1';
    else delete root.dataset.light;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', pal.bg);
    for (const fn of listeners) fn(state);
  }

  function mountSettings() {
    const pSet = $('p_set');
    if (!pSet || $('apSec')) return;
    const sec = document.createElement('div');
    sec.id = 'apSec';
    const palBtns = PALETTES.map(p =>
      `<button type="button" class="apPal" data-pal="${p.id}" style="--p-bg:${p.bg};--p-acc:${p.acc}"><span class="apChip" aria-hidden="true"><b></b></span><span class="apNm">${p.name}</span></button>`
    ).join('');
    sec.innerHTML = `
      <h4>Appearance</h4>
      <div class="apRow">
        <span>Palette</span>
        <button type="button" class="apPick" id="apPalToggle" aria-expanded="false">
          <span class="apChip" id="apCurDot" aria-hidden="true"><b></b></span><span id="apCurName"></span><em aria-hidden="true">▾</em>
        </button>
      </div>
      <div class="apWrap" id="apPalWrap">
        <div class="apPals" role="group" aria-label="Color palette">${palBtns}</div>
      </div>
      <div class="apRow">
        <span>Surface</span>
        <div class="apSeg" id="apSurfSeg" role="group" aria-label="Surface style">
          <button type="button" data-surf="solid">Solid</button>
          <button type="button" data-surf="frosted">Frosted</button>
        </div>
      </div>
      <div class="apRow">
        <span>Motion</span>
        <div class="apSeg" id="apMotSeg" role="group" aria-label="Motion style">
          <button type="button" data-mot="spring">Spring</button>
          <button type="button" data-mot="reduced">Reduced</button>
        </div>
      </div>
    `;
    // Insert right after the first row (Crew & vehicles / Controls) inside Settings
    const firstRow = pSet.querySelector('.prow');
    if (firstRow && firstRow.nextSibling) pSet.insertBefore(sec, firstRow.nextSibling);
    else pSet.appendChild(sec);

    const palToggle = sec.querySelector('#apPalToggle');
    const palWrap = sec.querySelector('#apPalWrap');
    const curDot = sec.querySelector('#apCurDot');
    const curName = sec.querySelector('#apCurName');

    const sync = () => {
      const cur = PAL_BY_ID.get(state.palette) || PALETTES[0];
      curDot.style.setProperty('--p-bg', cur.bg);
      curDot.style.setProperty('--p-acc', cur.acc);
      curName.textContent = cur.name;
      sec.querySelectorAll('[data-pal]').forEach(b => b.classList.toggle('on', b.dataset.pal === state.palette));
      sec.querySelectorAll('[data-surf]').forEach(b => b.classList.toggle('on', b.dataset.surf === state.surface));
      sec.querySelectorAll('[data-mot]').forEach(b => b.classList.toggle('on', b.dataset.mot === state.motion));
    };

    sec.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      btn.blur();
      if (btn === palToggle) {
        const open = palWrap.classList.toggle('open');
        palToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        return;
      }
      if (btn.dataset.pal && PAL_BY_ID.has(btn.dataset.pal)) {
        state.palette = btn.dataset.pal;
      } else if (btn.dataset.surf) {
        state.surface = btn.dataset.surf;
      } else if (btn.dataset.mot) {
        state.motion = btn.dataset.mot;
      } else return;
      save(); apply(); sync();
    });

    listeners.add(sync);
    sync();
  }

  apply();
  mountSettings();

  return {
    PALETTES,
    get palette() { return state.palette; },
    get surface() { return state.surface; },
    get motion() { return state.motion; },
    get light() { return !!(PAL_BY_ID.get(state.palette)?.light); },
    setPalette(id) { if (!PAL_BY_ID.has(id)) return; state.palette = id; save(); apply(); },
    setSurface(s) { if (s !== 'solid' && s !== 'frosted') return; state.surface = s; save(); apply(); },
    setMotion(m) { if (m !== 'spring' && m !== 'reduced') return; state.motion = m; save(); apply(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
})();

export { THEME };
