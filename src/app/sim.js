import 'sw/map2d';   // keeps the start-up order: this file runs right after map2d.js
import { CREW } from '../crew.js';
import { INSTR } from 'sw/instruments';

// Lazy shell for instrument field-work simulation (implementation lives in src/sim-core.js, loaded when instruments exist)
const SIM = (() => {
  let impl = null, loadP = null;
  const ensure = () => impl ? Promise.resolve(impl) : (loadP ||= Promise.all([import('../sim-core.js?v=1'), CREW.loadActors()]).then(([m]) => (impl = m.SIM)));
  return {
    get on() { return !!(impl && impl.on); },
    get st() { return impl ? impl.st : null; },
    frame(dt) {
      if (impl) return impl.frame(dt);
      if (INSTR.stations.length) ensure();
    },
    start(o, kind) { ensure().then(s => s.start(o, kind)); },
    stop() { impl?.stop(); },
    nearest() { return impl ? impl.nearest() : null; },
  };
})();

export { SIM };
