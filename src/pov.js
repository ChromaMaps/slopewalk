// ======================================================================
//  POV & Vehicle Cockpit Systems (src/pov.js)
//  Exports createPOV(ctx) -> { HEADTRACK, MIRRORS, SLING, RADIO }
//  HEADTRACK and RADIO are lazy-loaded on first use or when Settings opens.
// ======================================================================
import { createMirrors } from './pov-mirrors.js?v=2';
import { createSling } from './pov-sling.js';

export function createPOV(ctx) {
  const SLING = createSling(ctx);
  const MIRRORS = createMirrors({ ...ctx, getSlingActive: () => SLING.active });

  let ht = null, htP = null;
  const loadHT = () => htP ||= import('./pov-headtrack.js').then(m => (ht = m.createHeadtrack(ctx)));
  try { if (JSON.parse(localStorage.getItem('sw.ht') || '{}')?.enabled) loadHT(); } catch (e) {}
  const HEADTRACK = {
    get enabled() { return !!ht?.enabled; },
    get connected() { return !!ht?.connected; },
    get streaming() { return !!ht?.streaming; },
    get yaw() { return ht ? ht.yaw : 0; },
    get pitch() { return ht ? ht.pitch : 0; },
    get roll() { return ht ? ht.roll : 0; },
    get tx() { return ht ? ht.tx : 0; },
    get ty() { return ht ? ht.ty : 0; },
    get tz() { return ht ? ht.tz : 0; },
    recenter: (...a) => ht?.recenter(...a),
    frame: dt => { if (ht) ht.frame(dt); },
    applyQuat: (...a) => { if (ht) ht.applyQuat(...a); },
    beforeRender: () => (ht ? ht.beforeRender() : false),
    afterRender: () => { if (ht) ht.afterRender(); },
    setEnabled: (on, u) => loadHT().then(h => h.setEnabled(on, u)),
  };

  let rad = null, radP = null;
  const loadRad = () => radP ||= import('./pov-radio.js').then(m => (rad = m.createRadio(ctx)));
  const EMPTY_INFO = { active: false, freq: '', station: '', song: '', region: '' };
  const RADIO = {
    frame: dt => { if (rad) rad.frame(dt); },
    step: d => loadRad().then(r => r.step(d)),
    cycle: () => loadRad().then(r => r.cycle()),
    stop: a => { if (rad) rad.stop(a); },
    tunePreset: (...a) => loadRad().then(r => r.tunePreset(...a)),
    refreshLocal: (...a) => loadRad().then(r => r.refreshLocal(...a)),
    onTerrainLoaded: () => { if (rad) rad.onTerrainLoaded(); },
    get active() { return !!rad?.active; },
    get anywhere() { return !!rad?.anywhere; },
    get label() { return rad ? rad.label : ''; },
    get info() { return rad ? rad.info : EMPTY_INFO; },
  };

  const warmSettings = () => { loadHT(); loadRad(); };
  ctx.$('tSet')?.addEventListener('click', warmSettings, { once: true });

  return { HEADTRACK, MIRRORS, SLING, RADIO };
}
