import 'sw/package';   // keeps the start-up order: this file runs right after package.js
import { $, PHONE } from 'sw/core';

// Lazy shell for Georeferenced PDF maker (implementation lives in src/mapmaker-core.js, loaded on first click)
const MAKER = (() => {
  if (PHONE) return { on: false, close() {}, open() {} };
  const openB = document.createElement('button');
  openB.type = 'button'; openB.id = 'mkOpen'; openB.textContent = 'Georeferenced PDF';
  $('lyOut').before(openB);
  let impl = null, loadP = null;
  const ensure = () => impl ? Promise.resolve(impl) : (loadP ||= import('../mapmaker-core.js?v=1').then(m => (impl = m.MAKER)));
  openB.onclick = e => { e.currentTarget.blur(); ensure().then(m => m.open()); };
  return {
    get on() { return !!(impl && impl.on); },
    close() { impl?.close(); },
    open() { ensure().then(m => m.open()); },
  };
})();

export { MAKER };
