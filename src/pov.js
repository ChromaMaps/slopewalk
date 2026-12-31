// ======================================================================
//  POV & Vehicle Cockpit Systems (src/pov.js)
//  Exports createPOV(ctx) -> { HEADTRACK, MIRRORS, SLING, RADIO }
//  All 4 subsystems lazy-load on first use (zero boot JS / WebGLRenderTarget cost).
// ======================================================================
export function createPOV(ctx) {
  let sl = null, slP = null;
  const loadSling = () => slP ||= import('./pov-sling.js').then(m => (sl = m.createSling(ctx)));
  const SLING = {
    frame(dt) {
      if (sl) return sl.frame(dt);
      if (ctx.ME.sling && ctx.ME.sling !== 'none' && ctx.getMode() === 'heli') loadSling();
    },
    setKind(k) {
      if (sl) return sl.setKind(k);
      if (k && k !== 'none') return loadSling().then(s => s.setKind(k));
      ctx.ME.sling = 'none'; ctx.saveMe();
    },
    toggleHook: drop => loadSling().then(s => s.toggleHook(drop)),
    get active() { return !!(sl ? sl.active : (ctx.ME.sling && ctx.ME.sling !== 'none')); },
    get kind() { return sl ? sl.kind : (ctx.ME.sling || 'none'); },
    get hooked() { return !!(sl && sl.hooked); },
    get loadAgl() { return sl ? sl.loadAgl : 0; },
  };

  let mir = null, mirP = null;
  const loadMir = () => mirP ||= import('./pov-mirrors.js?v=3').then(m => (mir = m.createMirrors({ ...ctx, getSlingActive: () => SLING.active })));
  const MIRRORS = {
    render() {
      if (mir) return mir.render();
      const mode = ctx.getMode();
      if ((mode === 'drive' && ctx.DCAM.view === 'cab') || (mode === 'heli' && (ctx.HCAM.view === 'cockpit' || ctx.HCAM.view === 'pilot'))) loadMir();
    },
    toggle: () => loadMir().then(m => m.toggle()),
    reset: () => mir?.reset(),
    get backMode() { return mir ? mir.backMode : 'auto'; },
    get bellyMode() { return mir ? mir.bellyMode : 'auto'; },
  };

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
