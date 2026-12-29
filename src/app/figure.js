import 'sw/mapmaker';   // keeps the start-up order: this file runs right after mapmaker.js
import { $, PHONE, kv, toast } from 'sw/core';

// Figures from the 3D view / 2D map / sections / photos. The button and lightweight list cache live here so Layers
// can display Figures immediately; the heavy editor/capture code (src/figure-core.js) loads on first use.
const FIGURE = (() => {
  const b = $('tFigure');
  if (PHONE || !b) return { on: false, rev: 0, items: [], open() {}, close() {}, openId() {}, preview() {}, addPhotos() {}, rename() {}, reorder() {}, remove() {}, saveAll() {}, toSlides() {}, thumb() { return Promise.resolve(''); }, refresh() {} };
  const KEY = 'fig:', PIC = 'figpic:';
  let impl = null, loadP = null, items = [], rev = 0, readP = null;
  const titled = f => f.title || (f.kind === 'grid4' ? `${f.slots?.length || 0} photos (2×2)` : f.kind === 'sec' ? `${f.sec?.pipe ? 'Pipe profile' : 'Section'} ${f.sec?.letter || 'A'}-${f.sec?.letter || 'A'}'` : f.kind === 'photo' ? f.facts?.find(x => x[0] === 'Taken')?.[1] || 'Photo' : f.at?.flat ? `Map, 1:${(f.at.S || 0).toLocaleString('en-CA')}` : '') || (Number.isFinite(f.at?.dir) ? `Looking ${['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(f.at.dir / 45) % 8]}` : 'Figure');
  const summarize = list => list.map((f, i) => ({ id: f.id, num: f.no || String(i + 1), title: f.title || '', label: `Figure ${f.no || String(i + 1)}`, sub: f.title || 'Untitled', kind: f.kind || (f.at?.flat ? 'map' : '3d') }));
  const syncFromImpl = () => { if (!impl) return; items = summarize(impl.list); rev++; dispatchEvent(new Event('sw:figui')); };
  const readList = () => {
    if (impl) { syncFromImpl(); return Promise.resolve(items); }
    return (readP = kv.startsWith(KEY).then(m => {
      if (impl) { syncFromImpl(); return items; }
      const list = [...m].map(([id, f]) => ({ id, ...f })).filter(f => (f.shot || f.kind === 'photo' || f.kind === 'grid4' || f.kind === 'blank') && Array.isArray(f.marks)).sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9) || a.t - b.t);
      items = summarize(list); rev++; dispatchEvent(new Event('sw:figui')); return items;
    }).catch(() => items));
  };
  readList();
  const ensure = () => loadP ||= import('../figure-core.js?v=10').then(m => (impl = m.FIG), e => { loadP = null; throw e; });
  const fail = e => { console.warn('Figure', e); toast('Could not open figures. Check the connection and try again.', 4000); };
  const open = () => ensure().then(f => f.toggle(), fail);
  const openId = id => ensure().then(f => f.openId(id), fail);
  const preview = (id = '') => ensure().then(f => f.previewAll(id), fail);
  const addPhotos = () => ensure().then(f => f.pickPhotos(), fail);
  const saveAll = () => ensure().then(f => f.allPages(), fail);
  const toSlides = () => ensure().then(f => f.toSlides(), fail);
  async function rename(id, title) {
    const cleanTitle = String(title || '').trim().slice(0, 160);
    if (impl) { impl.renameId(id, cleanTitle); syncFromImpl(); return; }
    const f = await kv.get(KEY + id).catch(() => null);
    if (!f) return;
    f.title = cleanTitle;
    await kv.keep(KEY + id, f).catch(() => {});
    await readList();
  }
  async function reorder(id, toIndex) {
    if (impl) { impl.orderId(id, toIndex); syncFromImpl(); return; }
    const m = await kv.startsWith(KEY).catch(() => new Map());
    const list = [...m].map(([fid, f]) => ({ id: fid, ...f })).filter(f => (f.shot || f.kind === 'photo' || f.kind === 'grid4' || f.kind === 'blank') && Array.isArray(f.marks)).sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9) || a.t - b.t);
    const k = list.findIndex(f => f.id === id);
    if (k < 0) return;
    const [item] = list.splice(k, 1);
    list.splice(Math.max(0, Math.min(list.length, toIndex)), 0, item);
    await Promise.all(list.map((l, i) => {
      if (l.n === i + 1) return null;
      l.n = i + 1;
      const { id: fid, ...rest } = l;
      return kv.keep(KEY + fid, rest).catch(() => {});
    }));
    await readList();
  }
  async function remove(id) {
    const meta = await kv.get(KEY + id).catch(() => null);
    const pic = await kv.get(PIC + id).catch(() => null);
    const slotPics = meta?.kind === 'grid4' ? await Promise.all((meta.slots || []).map(async sl => [sl.picId, await kv.get(PIC + sl.picId).catch(() => null)])) : [];
    if (impl) { impl.dropId(id); syncFromImpl(); }
    else { await Promise.all([kv.del(KEY + id), kv.del(PIC + id), ...slotPics.map(([pid]) => kv.del(PIC + pid))]).catch(() => {}); await readList(); }
    return async () => {
      if (!meta) return;
      await kv.keep(KEY + id, meta).catch(() => {});
      if (pic instanceof Blob) await kv.keep(PIC + id, pic).catch(() => {});
      for (const [pid, b] of slotPics) if (b instanceof Blob) await kv.keep(PIC + pid, b).catch(() => {});
      if (impl) { await impl.restoreOne(id, meta); syncFromImpl(); }
      else await readList();
    };
  }
  async function thumb(id) {
    let blob = await kv.get(PIC + id).catch(() => null);
    if (!(blob instanceof Blob)) {
      const meta = await kv.get(KEY + id).catch(() => null);
      if (meta?.kind === 'grid4' && meta.slots?.[0]?.picId) blob = await kv.get(PIC + meta.slots[0].picId).catch(() => null);
    }
    return blob instanceof Blob ? URL.createObjectURL(blob) : '';
  }
  addEventListener('sw:figchanged', () => { if (impl) syncFromImpl(); else readList(); });
  addEventListener('sw:figures', () => { if (!impl) readList(); });
  addEventListener('sw:section', () => ensure().then(f => f.section(), fail));      // from the profile on the 2D map
  b.onclick = e => { e.currentTarget.blur(); open(); };
  return { get on() { return !!impl?.on; }, get rev() { return rev; }, get items() { return items; }, open, openId, preview, addPhotos, close() { impl?.close(); }, rename, reorder, remove, saveAll, toSlides, thumb, refresh: readList };
})();

export { FIGURE };
