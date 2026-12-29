import 'sw/mapmaker';   // keeps the start-up order: this file runs right after mapmaker.js
import { $, PHONE, toast } from 'sw/core';

// Figures from the 3D view. The button is here; the rest (src/figure-core.js) loads on the first click.
const FIGURE = (() => {
  const b = $('tFigure');
  if (PHONE || !b) return { on: false, open() {}, close() {} };
  let impl = null, loadP = null;
  const ensure = () => loadP ||= import('../figure-core.js?v=7').then(m => (impl = m.FIG), e => { loadP = null; throw e; });
  const open = () => ensure().then(f => f.toggle(), e => { console.warn('Figure', e); toast('Could not open figures. Check the connection and try again.', 4000); });
  addEventListener('sw:section', () => ensure().then(f => f.section(), e => { console.warn('Figure', e); toast('Could not open figures. Check the connection and try again.', 4000); }));      // from the profile on the 2D map
  b.onclick = e => { e.currentTarget.blur(); open(); };
  return { get on() { return !!impl?.on; }, open, close() { impl?.close(); } };
})();

export { FIGURE };
