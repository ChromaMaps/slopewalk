import 'sw/package';   // keeps the start-up order: this file runs right after package.js
import { $, PHONE, WORK_EPSG, zoneOf, defineEPSG, busy, tick, toast, T } from 'sw/core';
import { INDEX, tilesIn, runPool, workerPool } from 'sw/tiles';
import { readTileWindow } from 'sw/load-terrain';
import { SUN, SLOPE_CLASSES, CHG_GAIN, CHG_LOSS, CHG_CLS, CHG_RGB, CHG_B0, chgClass } from 'sw/terrain-mesh';
import { CHG } from 'sw/change';
import { SITES, SETS, siteHidden, siteColor } from 'sw/sites-3d';
import { map, toggleBig, PIN } from 'sw/map';
import { PHOTOS } from 'sw/photos';
import { AB_INFRA, MEAS2D, PROF2D, BOX2D, ZBOX, SITES_UI } from 'sw/controls-ui';
import { SHAPES } from 'sw/shapes';
import { PACK } from 'sw/package';
import { hillshade } from '../export-core.js?v=1';
import { saveBlob } from '../export-run.js?v=1';
import { Pdf, pdfPen, canvasPen, layout, PAGES, SCALES, PT, nice, textW, fit, wrap } from '../geopdf.js?v=2';

// ======================================================================
//  MAKER: a georeferenced PDF from the 2D map. A page frame lies on the map; the panel sets title, page, scale and background.
//  The page is made on this device: LiDAR is read again at the detail of the page, sites and drawings stay sharp lines.
//  Avenza, ChromaMaps, Global Mapper and Acrobat read the position. Not on phones.
// ======================================================================
const MAKER = (() => {
  if (PHONE) return { on: false, close() {} };
  const box = document.createElement('div'); box.id = 'maker'; box.className = 'box';
  box.innerHTML = `    <form class="mkForm hidden" aria-label="Make map"><div class="hd"><b>Make map</b><button type="button" data-a="x" aria-label="Close">✕</button></div>
      <label for="mkTitle">Title</label><input type="text" id="mkTitle" autocomplete="off" maxlength="120"><label for="mkSub">Subtitle</label><input type="text" id="mkSub" autocomplete="off" maxlength="160" placeholder="Optional">
      <label for="mkPage">Page</label><div class="two"><select id="mkPage">${Object.entries(PAGES).map(([k, [t]]) => `<option value="${k}">${t}</option>`).join('')}</select><div class="seg" role="group" aria-label="Page direction"><button type="button" data-w="1">Wide</button><button type="button" data-w="0">Tall</button></div></div>
      <label for="mkScale">Scale</label><div class="two"><select id="mkScale">${SCALES.map(s => `<option value="${s}">1:${s.toLocaleString('en-CA')}</option>`).join('')}</select><button type="button" data-a="fit">Fit to view</button></div>
      <label for="mkBack">Background</label><select id="mkBack"></select>
      <span>Show</span><div class="mkShow">${[['names', 'Names'], ['grid', 'Grid'], ['legend', 'Legend'], ['over', 'Overview'], ['photos', 'Photos']].map(([k, t]) => `<label><input type="checkbox" data-s="${k}">${t}</label>`).join('')}</div>
      <p class="stat" role="status"></p><div class="ft"><button type="button" data-a="look">Preview</button><button type="submit" class="pri">Save PDF</button></div></form>`;
  $('mapHead').appendChild(box);
  const openB = document.createElement('button'); openB.type = 'button'; openB.id = 'mkOpen'; openB.textContent = 'Make a PDF map'; openB.setAttribute('aria-pressed', 'false'); $('lyTools').appendChild(openB);      // in the Layers panel, under Tools
  const form = box.querySelector('form'), say = t => { form.querySelector('.stat').textContent = t; };
  const HINT = 'Drag the middle handle to move the page.';
  const O = { page: 'letter', wide: true, back: 'hill', names: true, grid: true, legend: true, over: true, photos: true }; try { Object.assign(O, JSON.parse(localStorage.getItem('sw.maker')) || {}); } catch (e) {}
  if (!PAGES[O.page]) O.page = 'letter';
  const keep = () => { try { localStorage.setItem('sw.maker', JSON.stringify(O)); } catch (e) {} };
  let on = false, at = null, scale = 5000, made = null, run = null;             // at: the middle of the page, [lat, lon]

  // ---- the frame ----
  const lay = L.layerGroup(), dim = L.polygon([], { stroke: false, fillColor: '#05090c', fillOpacity: .42, interactive: false }), edge = L.polygon([], { color: '#4fd1c5', weight: 2, fill: false, interactive: false });
  const grip = L.marker([0, 0], { draggable: true, keyboard: false, zIndexOffset: 2000, title: 'Drag to move the page', icon: L.divIcon({ className: 'mkGrip', iconSize: [38, 38], iconAnchor: [19, 19], html: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.500v15 M2.500 10h15 M8 4.500l2-2 2 2 M8 15.500l2 2 2-2 M4.500 8l-2 2 2 2 M15.500 8l2 2-2 2"/></svg>' }) });
  lay.addLayer(dim).addLayer(edge).addLayer(grip);
  // The page's own coordinates: UTM, in the zone of the LiDAR or else of the place itself
  function frame() {
    const pg = layout(O.page, O.wide), mine = INDEX && zoneOf(WORK_EPSG), zone = mine && Math.abs(at[1] - (mine * 6 - 183)) < 5 ? mine : Math.max(1, Math.min(60, Math.floor((at[1] + 180) / 6) + 1)), epsg = 26900 + zone; if (!proj4.defs('EPSG:' + epsg) && !defineEPSG(epsg)) proj4.defs('EPSG:' + epsg, `+proj=utm +zone=${zone} +datum=NAD83 +units=m +no_defs`);
    const f = proj4('EPSG:4326', 'EPSG:' + epsg), m = scale * PT, [E, N] = f.forward([at[1], at[0]]), x0 = E - pg.map.w * m / 2, y1 = N + pg.map.h * m / 2;
    return { pg, zone, epsg, f, m, x0, y1, x1: x0 + pg.map.w * m, y0: y1 - pg.map.h * m, E, N };
  }
  const ring = F => [[F.x0, F.y0], [F.x0, F.y1], [F.x1, F.y1], [F.x1, F.y0]].map(p => { const [x, y] = F.f.inverse(p); return [y, x]; });
  function paint() { if (!on) return; const r = ring(frame()); dim.setLatLngs([[[-85, -360], [85, -360], [85, 360], [-85, 360]], r]); edge.setLatLngs(r); grip.setLatLng(at); }
  grip.on('drag', () => { const p = grip.getLatLng(); at = [p.lat, p.lng]; paint(); });
  // The free part of the map: right of this panel, or left of it in a wide window where the panel stands on the right
  const room = () => {
    const s = map.getSize(), c = map.getContainer().getBoundingClientRect(), l = box.getBoundingClientRect(), k = $('layers'), from = k?.offsetWidth ? Math.max(0, k.getBoundingClientRect().right - c.left) : 0;
    const right = s.x - (l.right - c.left), left = l.left - c.left - from, y = { y0: 120, y1: s.y - 40 };
    return left > right ? { x0: from + 24, x1: l.left - c.left - 24, ...y } : { x0: Math.min(l.right - c.left + 24, s.x * .6), x1: s.x - 24, ...y };
  };
  function fitView() {                                         // the page in the middle of the free part of the map, as large as a usual scale allows
    const r = room(), ll = p => map.containerPointToLatLng(p), c = ll([(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2]), a = ll([r.x0, (r.y0 + r.y1) / 2]), b = ll([r.x1, (r.y0 + r.y1) / 2]), pg = layout(O.page, O.wide), px = map.distance(a, b) / (r.x1 - r.x0); at = [c.lat, c.lng];
    const most = Math.min((r.x1 - r.x0) * px / pg.map.w, (r.y1 - r.y0) * px / pg.map.h) / PT * .96; scale = SCALES.filter(s => s <= most).pop() || SCALES[0]; $('mkScale').value = scale; paint();
  }

  // ---- the panel ----
  function backs() {
    seen = loaded(); const has = !!(T?.CH), l = [['hill', INDEX ? 'LiDAR hillshade' : 'Hillshade, Canada LiDAR'], ...(INDEX ? [['slope', 'LiDAR slope'], ['chg', has ? 'LiDAR change, loaded area' : 'LiDAR change: load an area first', !has]] : []), ['sat', 'Satellite'], ['base', 'Canada base map'], ['none', 'White']];
    $('mkBack').innerHTML = l.map(([k, t, off]) => `<option value="${k}"${off ? ' disabled' : ''}>${t}</option>`).join(''); $('mkBack').value = l.some(b => b[0] === O.back && !b[2]) ? O.back : 'hill';
  }
  function toggle(v = !on) {
    if (v && !document.body.classList.contains('bigmap')) toggleBig(true); if (v && !document.body.classList.contains('bigmap')) return;
    if (!v && run) return stop();
    on = v; if (v) { SHAPES.close(); if (AB_INFRA.identifyArmed) AB_INFRA.setIdentify(false); for (const t of [MEAS2D, PROF2D, ZBOX, BOX2D]) if (t.armed || t.open || t.hasBox) t.cancel(); SITES_UI.cancelModes(); SITES_UI.closeEditor(); PIN.hide(); }
    box.classList.toggle('on', v); openB.setAttribute('aria-pressed', v); form.classList.toggle('hidden', !v); if (v) lay.addTo(map); else { map.removeLayer(lay); made = null; return; }
    if (!$('mkTitle').value) $('mkTitle').value = ([INDEX?.label, SETS[0]?.name].find(n => n && !/^\d+ files?$/.test(n)) || 'Map').replace(/\.\w{2,5}$/, '');
    $('mkPage').value = O.page; for (const b of form.querySelectorAll('[data-w]')) b.setAttribute('aria-pressed', !!+b.dataset.w === O.wide); for (const c of form.querySelectorAll('[data-s]')) c.checked = O[c.dataset.s]; form.querySelector('[data-s=photos]').closest('label').classList.toggle('hidden', !PHOTOS.list.length);
    backs(); say(HINT);
    const s = map.getSize(), r = room(); map.panBy([s.x / 2 - (r.x0 + r.x1) / 2, s.y / 2 - (r.y0 + r.y1) / 2], { animate: false }); fitView();      // what was in the middle stays in sight beside the panel
  }
  openB.onclick = e => { e.currentTarget.blur(); toggle(); };
  form.addEventListener('change', e => { const s = e.target.dataset.s; if (s) O[s] = e.target.checked; else if (e.target.id === 'mkPage') { O.page = e.target.value; } else if (e.target.id === 'mkBack') O.back = e.target.value; else if (e.target.id === 'mkScale') scale = +e.target.value; keep(); if (e.target.id === 'mkPage') fitView(); else paint(); });
  form.addEventListener('click', e => {
    const w = e.target.closest('[data-w]'), a = e.target.closest('[data-a]')?.dataset.a; if (w) { O.wide = !!+w.dataset.w; for (const b of form.querySelectorAll('[data-w]')) b.setAttribute('aria-pressed', b === w); keep(); fitView(); }
    if (a === 'x') toggle(false); else if (a === 'fit') fitView(); else if (a === 'look') run ? stop() : look();
  });
  form.onsubmit = e => { e.preventDefault(); if (!run) save(); };
  for (const t of ['click', 'dblclick', 'wheel', 'pointerdown', 'keyup']) box.addEventListener(t, e => e.stopPropagation());
  box.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); toggle(false); } e.stopPropagation(); });
  addEventListener('keydown', e => { if (!on || e.key !== 'Escape' || $('mkView') || document.querySelector('.lyCtx') || e.target.closest?.('input,textarea,select,#layers,#attr,[role=dialog]')) return; e.preventDefault(); e.stopImmediatePropagation(); toggle(false); }, true);
  // The list of backgrounds follows what is loaded
  let seen = ''; const loaded = () => `${!!INDEX}${!!T?.CH}`;
  setInterval(() => { if (!on || document.hidden) return; if (!run && seen !== loaded() && document.activeElement !== $('mkBack')) backs(); if (!document.body.classList.contains('bigmap')) { if (run) stop(); toggle(false); } }, 400);
  function stop() { if (run) { run.stop = true; say('Stopping…'); for (const c of run.waits) c.abort(); } }
  const halt = r => { if (r.stop) throw Object.assign(new Error('stopped'), { stopped: true }); };

  // ---- making the picture ----
  // Places on the page in another coordinate system: exact every 64 dots, straight lines in between (well under a millimetre off)
  function warp(F, w, h, res, epsg) {
    const S = 64, nx = Math.ceil(w / S) + 2, ny = Math.ceil(h / S) + 2, X = new Float64Array(nx * ny), Y = new Float64Array(nx * ny), t = proj4('EPSG:' + F.epsg, 'EPSG:' + epsg);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) [X[j * nx + i], Y[j * nx + i]] = t.forward([F.x0 + i * S * res, F.y1 - j * S * res]);
    return { X, Y, row(y, x0, x1, ox, oy) { const v = y / S, j = Math.floor(v), b = v - j; for (let x = x0; x < x1; x++) { const u = x / S, i = Math.floor(u), a = u - i, k = j * nx + i, p = (1 - a) * (1 - b), q = a * (1 - b), r = (1 - a) * b, s = a * b; ox[x] = X[k] * p + X[k + 1] * q + X[k + nx] * r + X[k + nx + 1] * s; oy[x] = Y[k] * p + Y[k + 1] * q + Y[k + nx] * r + Y[k + nx + 1] * s; } } };
  }
  // Cells much finer than the page: the mean of each block. Taking single cells instead would show as speckle.
  function coarse(t, k) {
    if (k < 2) return t; const w = Math.ceil(t.w / k), h = Math.ceil(t.h / k), d = t.data, o = new Float32Array(w * h).fill(NaN);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let n = 0, s = 0; for (let r = y * k, re = Math.min(t.h, r + k); r < re; r++) for (let c = x * k, ce = Math.min(t.w, c + k); c < ce; c++) { const z = d[r * t.w + c]; if (z !== t.nd && z > -1e5 && z < 1e5) { s += z; n++; } } if (n) o[y * w + x] = s / n; }
    return { ...t, w, h, data: o, nd: null, rx: t.rx * k, ry: t.ry * k };
  }
  async function heights(F, w, h, res, r) {                     // LiDAR at the detail of the page; NaN where there is none
    const H = new Float32Array(w * h).fill(NaN), W = warp(F, w, h, res, WORK_EPSG), back = proj4('EPSG:' + WORK_EPSG, 'EPSG:' + F.epsg), ox = new Float64Array(w), oy = new Float64Array(w);
    const min = a => a.reduce((m, v) => Math.min(m, v), Infinity), max = a => a.reduce((m, v) => Math.max(m, v), -Infinity), win = [min(W.X), min(W.Y), max(W.X), max(W.Y)], tiles = tilesIn(...win); let n = 0, bad = 0;
    for (const e of tiles) {
      halt(r); say(`Reading LiDAR, tile ${++n} of ${tiles.length}`); await tick();
      let t; try { t = await readTileWindow(await e.getFile(), e.name, win, res, e.path, { noCache: true }); } catch (err) { console.warn('LiDAR tile for the map', e.name, err); bad++; continue; } if (!t) continue;
      const c = [[t.x0, t.y0], [t.x1, t.y0], [t.x0, t.y1], [t.x1, t.y1]].map(p => back.forward(p)), cl = (v, m) => Math.max(0, Math.min(m, v)), xa = cl(Math.floor((min(c.map(p => p[0])) - F.x0) / res) - 2, w), xb = cl(Math.ceil((max(c.map(p => p[0])) - F.x0) / res) + 2, w), ya = cl(Math.floor((F.y1 - max(c.map(p => p[1]))) / res) - 2, h), yb = cl(Math.ceil((F.y1 - min(c.map(p => p[1]))) / res) + 2, h);
      if (t.rx * 1.5 < res) t = coarse(t, Math.min(16, Math.round(res / t.rx)));
      const d = t.data, nd = t.nd, ok = z => z !== nd && z > -1e5 && z < 1e5;
      for (let y = ya; y < yb; y++) {
        W.row(y + .5, xa, xb, ox, oy);
        for (let x = xa; x < xb; x++) {
          const i = y * w + x; if (H[i] === H[i]) continue; const u = (ox[x] - t.x0) / t.rx - .5, v = (t.y1 - oy[x]) / t.ry - .5; if (u < -.5 || v < -.5 || u > t.w - .5 || v > t.h - .5) continue;
          const c0 = cl(Math.floor(u), Math.max(0, t.w - 2)), r0 = cl(Math.floor(v), Math.max(0, t.h - 2)), c1 = Math.min(t.w - 1, c0 + 1), r1 = Math.min(t.h - 1, r0 + 1), a = u - c0, b = v - r0,      /* past the last cell the slope goes on, so that tiles meet without a line */ z0 = d[r0 * t.w + c0], z1 = d[r0 * t.w + c1], z2 = d[r1 * t.w + c0], z3 = d[r1 * t.w + c1];
          if (ok(z0) && ok(z1) && ok(z2) && ok(z3)) H[i] = (z0 * (1 - a) + z1 * a) * (1 - b) + (z2 * (1 - a) + z3 * a) * b; else { const z = d[cl(Math.round(v), t.h - 1) * t.w + cl(Math.round(u), t.w - 1)]; if (ok(z)) H[i] = z; }
        }
      }
    }
    return { H, bad };
  }
  const M0 = 20037508.342789244, WEB = {
    sat: { name: 'Satellite', max: 19, px: 256, url: (z, x, y) => `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`, credit: 'Imagery © Esri, Maxar, Earthstar Geographics and the GIS User Community. Map image is the intellectual property of Esri and is used herein under license.' },
    base: { name: 'Canada base map', max: 17, px: 256, url: (z, x, y) => `https://maps-cartes.services.geo.ca/server2_serveur2/rest/services/BaseMaps/CBMT_CBCT_GEOM_3857/MapServer/tile/${z}/${y}/${x}`, over: (z, x, y) => `https://maps-cartes.services.geo.ca/server2_serveur2/rest/services/BaseMaps/CBMT_TXT_3857/MapServer/tile/${z}/${y}/${x}`, credit: 'Canada Base Map © Natural Resources Canada, Open Government Licence – Canada.' },
    topo: { name: 'Esri topographic map', max: 17, px: 256, url: (z, x, y) => `https://services.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${z}/${y}/${x}`, credit: 'Overview: Esri, HERE, Garmin, NRCan and the GIS User Community.' },
    nrcan: { name: 'Canada LiDAR hillshade', min: 10, max: 16, px: 512, url: (z, x, y) => { const s = 2 * M0 / 2 ** z, a = x * s - M0, b = M0 - y * s; return `https://datacube.services.geo.ca/ows/elevation?service=WMS&request=GetMap&layers=dtm-hillshade&styles=&format=image%2Fpng&transparent=true&version=1.3.0&width=512&height=512&crs=EPSG%3A3857&bbox=${a},${b - s},${a + s},${b}`; }, credit: 'Hillshade outside the LiDAR © Natural Resources Canada (HRDEM), Open Government Licence – Canada.' } };
  const picture = async (url, r) => { for (let k = 0; ; k++) try { halt(r); const c = new AbortController(), t = setTimeout(() => c.abort(), 20000); r.waits.add(c); try { const a = await fetch(url, { signal: c.signal }); if (!a.ok) throw new Error(a.status); return await createImageBitmap(await a.blob()); } finally { clearTimeout(t); r.waits.delete(c); } } catch (e) { if (k || e.stopped) throw e; } };
  async function web(g, S, F, w, h, res, r) {                   // map tiles from the web, turned to fit the page. Returns the share that did not come.
    const cos = Math.cos(at[0] * Math.PI / 180), merc = p => { const [lon, lat] = F.f.inverse(p); return [(lon + 180) / 360, .5 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / 2 / Math.PI]; };
    const line = []; for (let i = 0; i <= 8; i++) { const a = F.x0 + (F.x1 - F.x0) * i / 8, b = F.y0 + (F.y1 - F.y0) * i / 8; line.push(merc([a, F.y0]), merc([a, F.y1]), merc([F.x0, b]), merc([F.x1, b])); }
    const xs = line.map(p => p[0]), ys = line.map(p => p[1]), lo = [Math.min(...xs), Math.min(...ys)], hi = [Math.max(...xs), Math.max(...ys)], range = z => [lo, hi].map(p => p.map(v => Math.min(2 ** z - 1, Math.floor(v * 2 ** z))));
    let z = Math.min(S.max, Math.max(1, Math.ceil(Math.log2(2 * M0 * cos / S.px / res) - .35))); while (z > 1) { const [a, b] = range(z); if ((b[0] - a[0] + 1) * (b[1] - a[1] + 1) <= 420) break; z--; } if (S.min && z < S.min) return 1;
    const [a, b] = range(z), jobs = []; for (let y = a[1]; y <= b[1]; y++) for (let x = a[0]; x <= b[0]; x++) jobs.push([x, y]); let done = 0, lost = 0, next = 0; const cut = z < 9 ? 4 : z < 12 ? 2 : 1;
    const spot = (x, y) => { const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI, [e, n] = F.f.forward([x / 2 ** z * 360 - 180, lat]); return [(e - F.x0) / res, (F.y1 - n) / res]; };
    const put = (im, x, y) => { for (let j = 0; j < cut; j++) for (let i = 0; i < cut; i++) { const s = im.width / cut, p = spot(x + i / cut, y + j / cut), q = spot(x + (i + 1) / cut, y + j / cut), o = spot(x + i / cut, y + (j + 1) / cut), e = 1.5 / Math.hypot(q[0] - p[0], q[1] - p[1]) * s; g.setTransform((q[0] - p[0]) / s, (q[1] - p[1]) / s, (o[0] - p[0]) / s, (o[1] - p[1]) / s, p[0], p[1]); g.drawImage(im, i * s, j * s, s, s, -e / 2, -e / 2, s + e, s + e); } g.setTransform(1, 0, 0, 1, 0, 0); };
    const tops = [];
    await Promise.all(Array.from({ length: 8 }, async () => { while (next < jobs.length) { halt(r); const [x, y] = jobs[next++]; try { const im = await picture(S.url(z, x, y), r); halt(r); put(im, x, y); im.close(); } catch (e) { if (e.stopped) throw e; lost++; } if (S.over) try { tops.push([await picture(S.over(z, x, y), r), x, y]); } catch (e) {} say(`${S.name}, ${++done} of ${jobs.length}`); } }));
    for (const [im, x, y] of tops) { put(im, x, y); im.close(); } return lost / jobs.length;
  }
  // Everything the picture depends on. Names, lines and the title are drawn afresh each time.
  const facts = () => [INDEX, T, T?.CH, CHG.revision, CHG.sign, CHG.lim, CHG.thr, CHG.style, CHG.smooth, CHG.minA, CHG.align, CHG.coreg, CHG.slopeAware, SUN.az, SUN.alt, O.page, O.wide, scale, at.join(), $('mkBack').value, O.over];
  const words = () => ({ title: $('mkTitle').value.trim() || 'Map', sub: $('mkSub').value.trim(), o: { ...O } });
  // The overview: a small map of a large area, with the page marked on it. About 100 km across or more, so that towns and roads show.
  async function overview(F, r, credits, notes) {
    const { map: M, u } = F.pg, W = Math.min(132 * u, M.w * .27), H = W * .78, wide = F.x1 - F.x0, span = nice(Math.max(8e4, wide * 12), 1); if (span > 1.6e6) return null;
    const res = span / (W / 72 * 130), w = Math.round(span / res), h = Math.round(w * H / W), A = { f: F.f, x0: F.E - span / 2, x1: F.E + span / 2, y0: F.N - span * H / W / 2, y1: F.N + span * H / W / 2 };
    for (const S of [WEB.base, WEB.topo]) {
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.imageSmoothingQuality = 'high';
      if (await web(g, S, A, w, h, res, r) < .3) { if (!credits.includes(S.credit)) credits.push(S.credit); return { cv, W, H, span }; }
    }
    notes.push('The overview map did not answer, so it was left out'); return null;
  }
  const yieldNow = () => new Promise(ok => setTimeout(ok, 0));
  async function build(r) {
    const key = facts(), F = frame(), { pg, m } = F, dpi = O.page === 'archd' ? 150 : 200, w = Math.round(pg.map.w / 72 * dpi), h = Math.round(pg.map.h / 72 * dpi), res = (F.x1 - F.x0) / w, back = $('mkBack').value, credits = [], notes = [];
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d', { willReadFrequently: true }); if (!g) throw new Error('the page is too large for this browser'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.imageSmoothingQuality = 'high';
    const relief = back === 'hill' || back === 'slope' || back === 'chg'; let H = null;
    if (relief && INDEX) { const got = await heights(F, w, h, res, r); H = got.H; if (got.bad) notes.push(`${got.bad} LiDAR tile${got.bad === 1 ? '' : 's'} could not be read`); }
    let gaps = !H; if (H) for (let i = 0; i < H.length; i += 7) if (H[i] !== H[i]) { gaps = true; break; }
    if (back === 'sat' || back === 'base') { const lost = await web(g, WEB[back], F, w, h, res, r); if (lost > .3) throw new Error(`${WEB[back].name} did not answer. Try again, or pick another background.`); if (lost) notes.push('Some background pieces are missing'); credits.push(WEB[back].credit); }
    else if (relief && gaps) { const lost = await web(g, WEB.nrcan, F, w, h, res, r); if (lost < .5) credits.push(WEB.nrcan.credit); else { g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); if (!H) throw new Error('the Canada LiDAR hillshade did not answer, or the scale is too small for it'); notes.push('White where there is no LiDAR'); } }
    halt(r);
    if (H) {
      say('Shading…'); await tick(); const HS = hillshade({ nx: w, ny: h, data: H, cx: res, cy: res }, back === 'hill' ? { az: SUN.az ?? 315, alt: Math.max(20, SUN.alt ?? 45) } : {}), D = back === 'chg' && T?.CH ? CHG.view() : null, W = D && warp(F, w, h, res, T.epsg && defineEPSG(T.epsg) ? T.epsg : WORK_EPSG), ox = new Float64Array(w), oy = new Float64Array(w), tan = [10, 20, 30, 45].map(a => Math.tan(a * Math.PI / 180) ** 2);
      for (let y0 = 0; y0 < h; y0 += 256) {
        const n = Math.min(256, h - y0), img = g.getImageData(0, y0, w, n), p = img.data;
        for (let y = y0; y < y0 + n; y++) {
          if (W) W.row(y + .5, 0, w, ox, oy);
          for (let x = 0; x < w; x++) {
            const i = y * w + x, z = H[i]; if (z !== z) continue; const k = ((y - y0) * w + x) * 4, s = HS[i] / 255; let R = 75 + 180 * s, G = R * .99, B = R * .96;
            if (back === 'slope') {
              const or = v => v === v ? v : z, gx = (or(H[x < w - 1 ? i + 1 : i]) - or(H[x ? i - 1 : i])) / (2 * res), gy = (or(H[y ? i - w : i]) - or(H[y < h - 1 ? i + w : i])) / (2 * res), q = gx * gx + gy * gy, c = SLOPE_CLASSES[q < tan[0] ? 0 : q < tan[1] ? 1 : q < tan[2] ? 2 : q < tan[3] ? 3 : 4][2], f = .7 + .45 * s; R = c[0] * f; G = c[1] * f; B = c[2] * f;
            } else if (D) {
              const c = Math.floor((ox[x] - T.x0) / T.cell), q = Math.floor((T.y1 - oy[x]) / T.cell), v = 70 + 170 * s; R = v; G = v * .99; B = v * .97;
              if (c >= 0 && q >= 0 && c < T.nx && q < T.ny) {
                const d = D[q * T.nx + c] * CHG.sign, a = Math.abs(d);
                if (CHG.style === 'class') { const j = chgClass(a, CHG.lim); if (d === d && j >= 0 && a > CHG.thr) { const e = (d < 0 ? CHG_RGB.loss : CHG_RGB.gain)[j], f = .82 + .26 * s; R = e[0] * f; G = e[1] * f; B = e[2] * f; } }
                else if (d === d && a > CHG.thr * .5) { const o = Math.min(1, (a - CHG.thr * .5) / Math.max(1e-3, CHG.thr * .5 + .2 * (CHG.lim - CHG.thr))), e = (d < 0 ? CHG_LOSS : CHG_GAIN)(Math.min(1, a / CHG.lim)), f = .72 + .4 * s; R += (e[0] * f - R) * o; G += (e[1] * f - G) * o; B += (e[2] * f - B) * o; }
              }
            }
            p[k] = R; p[k + 1] = G; p[k + 2] = B; p[k + 3] = 255;
          }
        }
        g.putImageData(img, 0, y0); if (y0 % 1024 === 0) { await yieldNow(); halt(r); }
      }
      credits.unshift(`LiDAR: ${INDEX.label}${back === 'chg' && CHG.name ? `, compared with ${CHG.name}` : ''}.`);
    }
    const over = O.over ? await overview(F, r, credits, notes) : null; halt(r);
    return { key, F, cv, back, over, credits, notes, feats: features(F), date: new Date(), ...words() };
  }

  // ---- lines, names and the foot of the page ----
  function features(F) {
    const { map: M } = F.pg, to = p => { const [e, n] = F.f.forward(p); return [M.x + (e - F.x0) / F.m, M.y + (F.y1 - n) / F.m]; }, r = ring(F), pad = .002, lat = r.map(p => p[0]), lon = r.map(p => p[1]), b = [Math.min(...lon) - pad, Math.min(...lat) - pad, Math.max(...lon) + pad, Math.max(...lat) + pad], out = [], sets = new Map();
    const path = pts => { const o = []; for (const p of pts) { const q = to(p), l = o.at(-1); if (!l || Math.hypot(q[0] - l[0], q[1] - l[1]) > .25) o.push(q); } if (o.length === 1 && pts.length > 1) o.push(to(pts.at(-1))); return o; }, away = pts => { let a = 1e9, c = 1e9, d = -1e9, e = -1e9; for (const [x, y] of pts) { a = Math.min(a, x); c = Math.min(c, y); d = Math.max(d, x); e = Math.max(e, y); } return a > b[2] || d < b[0] || c > b[3] || e < b[1]; };
    for (const k of [...SETS].reverse()) for (const s of SITES) {                // the top layer last
      if (s.set !== k.id || siteHidden(s)) continue; let hit = null;
      for (const g of s.geoms) {
        const color = siteColor(s) || (g.type === 'line' ? '#e8603c' : g.type === 'point' ? '#3aa0e0' : '#1f9e92');
        if (g.type === 'point') { const [x, y] = g.lonlat[0]; if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue; const p = to(g.lonlat[0]); if (p[0] < M.x || p[0] > M.x + M.w || p[1] < M.y || p[1] > M.y + M.h) continue; out.push({ kind: 'point', at: p, color, name: s.name }); (hit ||= new Map()).set('point', color); continue; }
        const parts = g.flat && g.type === 'line' ? g.near(b).map(([i, j]) => Array.from({ length: j - i + 1 }, (_, q) => g.at(i + q))) : away(g.lonlat) ? [] : [g.lonlat, ...(g.holes || [])]; if (!parts.length) continue;
        const paths = parts.map(path).filter(p => p.length > 1), inn = paths.flat().filter(p => p[0] > M.x + 6 && p[0] < M.x + M.w - 6 && p[1] > M.y + 6 && p[1] < M.y + M.h - 6); if (!paths.length) continue;
        out.push({ kind: g.type === 'line' ? 'line' : 'area', paths, color, name: s.name, at: inn[Math.floor(inn.length / 2)] }); (hit ||= new Map()).set(g.type === 'line' ? 'line' : 'area', color);
      }
      if (hit) { const c = sets.get(k.id) || sets.set(k.id, { name: k.name.replace(/\.(kmz|kml|csv|xlsx?|tsv|txt|shp|dxf)$/i, ''), kinds: new Map() }).get(k.id); for (const [t, color] of hit) if (!c.kinds.has(t)) c.kinds.set(t, color); }
    }
    const photos = PHOTOS.list.filter(p => PHOTOS.located(p) && !PHOTOS.hidden(p) && p.lon > b[0] && p.lon < b[2] && p.lat > b[1] && p.lat < b[3]).map(p => to([p.lon, p.lat])).filter(p => p[0] > M.x && p[0] < M.x + M.w && p[1] > M.y && p[1] < M.y + M.h);
    return { out, sets: [...sets.values()].reverse(), photos };
  }
  const mark = (D, kind, color, x, y, u) => kind === 'point' ? D.circle(x, y, 2.9 * u, { fill: color, stroke: '#ffffff', lw: .9 * u }) : kind === 'line' ? D.poly([[[x - 7 * u, y], [x + 7 * u, y]]], { stroke: color, lw: 1.8 * u }) : D.rect(x - 6 * u, y - 3.6 * u, 12 * u, 7.2 * u, { stroke: color, lw: 1.4 * u });
  function draw(D, R) {
    const { F, feats, o } = R, { pg } = F, { map: M, u, m, W, H } = pg, X = e => M.x + (e - F.x0) / F.m, Y = n => M.y + (F.y1 - n) / F.m; let step = 0;
    D.clip(M.x, M.y, M.w, M.h);
    if (o.grid) {
      step = nice(F.x1 - F.x0, 6); const st = { stroke: '#ffffff', lw: .8 * u }, st2 = { stroke: '#333333', lw: .35 * u }, all = []; for (let e = Math.ceil(F.x0 / step) * step; e < F.x1; e += step) all.push([[X(e), M.y], [X(e), M.y + M.h]]); for (let n = Math.ceil(F.y0 / step) * step; n < F.y1; n += step) all.push([[M.x, Y(n)], [M.x + M.w, Y(n)]]); D.poly(all, st); D.poly(all, st2);
    }
    for (const f of feats.out) if (f.kind === 'area') { D.poly(f.paths, { stroke: '#ffffff', lw: 2.8 * u, close: true }); D.poly(f.paths, { stroke: f.color, lw: 1.5 * u, close: true }); }
    for (const f of feats.out) if (f.kind === 'line') { D.poly(f.paths, { stroke: '#ffffff', lw: 2.900 * u }); D.poly(f.paths, { stroke: f.color, lw: 1.7 * u }); }
    if (o.photos) for (const p of feats.photos) D.circle(...p, 2.4 * u, { fill: '#ffc93c', stroke: '#222222', lw: .7 * u });
    for (const f of feats.out) if (f.kind === 'point') mark(D, 'point', f.color, ...f.at, u);
    // the overview and the legend first take their corners; names then stay clear of them and of each other
    const taken = [], clear = (x, y, w, h) => { if (x < M.x + 2 || x + w > M.x + M.w - 2 || y < M.y + 2 || y + h > M.y + M.h - 2 || taken.some(t => x < t[0] + t[2] && x + w > t[0] && y < t[1] + t[3] && y + h > t[1])) return false; taken.push([x, y, w, h]); return true; };
    if (R.over && D.photo) {
      const { W: w, H: h, span } = R.over, x = M.x + 6 * u, y = M.y + M.h - h - 6 * u, k = w / span, cx = x + w / 2, cy = y + h / 2, a = (F.x1 - F.x0) * k, b = (F.y1 - F.y0) * k, red = '#d81b1b';
      D.rect(x - 1.6 * u, y - 1.6 * u, w + 3.2 * u, h + 3.2 * u, { fill: '#ffffff' }); D.photo(x, y, w, h); D.rect(x, y, w, h, { stroke: '#111111', lw: .8 * u });
      if (a > 9 * u) D.rect(cx - a / 2, cy - b / 2, a, b, { stroke: red, lw: 1.4 * u }); else { D.circle(cx, cy, 5.5 * u, { stroke: '#ffffff', lw: 2.8 * u }); D.circle(cx, cy, 5.5 * u, { stroke: red, lw: 1.5 * u }); D.circle(cx, cy, 1.5 * u, { fill: red }); }
      D.text(x + 4 * u, y + h - 4 * u, `${(span / 1000).toLocaleString('en-CA')} km across`, { size: 6 * u, bold: true, halo: '#ffffff' }); taken.push([x - 3 * u, y - 3 * u, w + 6 * u, h + 6 * u]);
    }
    const rows = [];
    if (o.legend) {
      for (const s of feats.sets.slice(0, 9)) for (const [t, color] of s.kinds) rows.push([s.kinds.size > 1 ? `${fit(s.name, 7 * u, false, 110 * u)}, ${{ point: 'points', line: 'lines', area: 'polygons' }[t]}` : s.name, [t, color]]); if (feats.sets.length > 9) rows.push([`and ${feats.sets.length - 9} more layers`]); if (o.photos && feats.photos.length) rows.push(['Photos', ['photo']]);
      if (R.back === 'slope') { rows.push(['Slope angle', null, 1]); for (const c of SLOPE_CLASSES) rows.push([c[3], ['box', '#' + c[2].map(v => v.toString(16).padStart(2, '0')).join('')]]); }
      if (R.back === 'chg') { const L = CHG.lim, w = (L - CHG_B0) / 5, t = v => v.toFixed(v < 1 ? 2 : 1); rows.push(['Ground change, m', null, 1]); const cls = [5, 4, 3, 2, 1, 0], span = j => j === 5 ? `more than ${t(L)}` : `${t(CHG_B0 + w * j)} to ${t(CHG_B0 + w * (j + 1))}`; for (const j of cls) rows.push([`+ ${span(j)}`, ['box', CHG_CLS.gain[j]]]); for (const j of cls.slice().reverse()) rows.push([`- ${span(j)}`, ['box', CHG_CLS.loss[j]]]); }
    }
    if (rows.length) {
      const s = 7 * u, lh = 10.5 * u, w = Math.min(M.w * .42, Math.max(...rows.map(q => textW(q[0], s, q[2]) + (q[2] ? 0 : 19 * u))) + 14 * u), h = rows.length * lh + 9 * u, x = M.x + M.w - w - 6 * u, y = M.y + 6 * u; D.rect(x, y, w, h, { fill: '#ffffff', stroke: '#8a9490', lw: .5 * u }); taken.push([x, y, w, h]);
      rows.forEach(([t, k, b], i) => { const cy = y + 5 * u + lh * (i + .5), sx = x + 14 * u; if (k?.[0] === 'box') D.rect(sx - 6 * u, cy - 3.5 * u, 12 * u, 7 * u, { fill: k[1], stroke: '#666666', lw: .3 * u }); else if (k?.[0] === 'photo') D.circle(sx, cy, 2.4 * u, { fill: '#ffc93c', stroke: '#222222', lw: .7 * u }); else if (k) mark(D, ...k, sx, cy, u); D.text(x + (b ? 7 : 25) * u, cy + s * .34, fit(t, s, b, w - (b ? 12 : 30) * u), { size: s, bold: b }); });
    }
    if (o.grid) { const s = 5.6 * u; for (let e = Math.ceil(F.x0 / step) * step; e < F.x1; e += step) if (X(e) > M.x + 24 * u && X(e) < M.x + M.w - 24 * u && clear(X(e) - 20 * u, M.y + M.h - 9 * u, 40 * u, 7 * u)) D.text(X(e), M.y + M.h - 3.5 * u, `${Math.round(e).toLocaleString('en-CA')} E`, { size: s, align: 'center', halo: '#ffffff' }); for (let n = Math.ceil(F.y0 / step) * step; n < F.y1; n += step) if (Y(n) > M.y + 28 * u && Y(n) < M.y + M.h - 30 * u && clear(M.x + 2 * u, Y(n) - 22 * u, 8 * u, 44 * u)) D.text(M.x + 8 * u, Y(n), `${Math.round(n).toLocaleString('en-CA')} N`, { size: s, align: 'center', rot: 90, halo: '#ffffff' }); }
    if (o.names) { const s = 7 * u, said = new Set(); let n = 0; for (const f of [...feats.out].reverse()) { if (!f.at || !f.name || f.name === '(unnamed)' || n > 250 || f.kind !== 'point' && said.has(f.name)) continue; const t = fit(f.name, s, true, 130 * u), w = textW(t, s, true), h = s * 1.15; for (const [dx, dy] of [[5 * u, -h / 2], [-w - 5 * u, -h / 2], [-w / 2, -h - 4 * u], [-w / 2, 4 * u]]) if (clear(f.at[0] + dx, f.at[1] + dy, w, h)) { D.text(f.at[0] + dx, f.at[1] + dy + h * .78, t, { size: s, bold: true, halo: '#ffffff' }); said.add(f.name); n++; break; } } }
    D.unclip(); D.rect(M.x, M.y, M.w, M.h, { stroke: '#111111', lw: .9 * u });
    // the foot: title on the left, scale and north on the right
    const top = M.y + M.h, right = W - m, target = Math.min(150 * u, M.w * .3) * F.m, p = 10 ** Math.floor(Math.log10(target)), long = [5, 2, 1].map(v => v * p).find(v => v <= target), bar = long / F.m, nx = right - 13 * u, sx = nx - 26 * u - bar, tw = sx - m - 22 * u; let y = top + 19 * u;
    D.text(m, y, fit(R.title, 15 * u, true, tw), { size: 15 * u, bold: true }); y += 11.5 * u; if (R.sub) { D.text(m, y, fit(R.sub, 9 * u, false, tw), { size: 9 * u, color: '#333333' }); y += 9.5 * u; }
    const info = [`NAD83 / UTM zone ${F.zone}N (EPSG:${F.epsg})`, o.grid && `Grid every ${step >= 1000 ? step / 1000 + ' km' : step + ' m'}`, `Made ${R.date.toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' })} with SlopeWalk`].filter(Boolean).join(' · ');
    D.text(m, y, fit(info, 6.2 * u, false, tw), { size: 6.2 * u, color: '#444444' }); y += 7.5 * u; for (const l of wrap(R.credits.join(' '), 5.4 * u, false, tw, 3)) { D.text(m, y, l, { size: 5.4 * u, color: '#666666' }); y += 6.4 * u; }
    const by = top + 26 * u; D.text(sx + bar / 2, top + 18 * u, `1:${scaleOf(F).toLocaleString('en-CA')}`, { size: 9 * u, bold: true, align: 'center' }); for (let i = 0; i < 4; i++) D.rect(sx + bar * i / 4, by, bar / 4, 4 * u, { fill: i % 2 ? '#ffffff' : '#111111', stroke: '#111111', lw: .5 * u });
    const km = long >= 1000; for (const [k, t] of [[0, '0'], [.5, String(km ? long / 2000 : long / 2)], [1, km ? `${long / 1000} km` : `${long} m`]]) D.text(sx + bar * k, by + 11.5 * u, t, { size: 6.5 * u, align: 'center' });
    // true north at the middle of the map
    const c = F.f.inverse([F.E, F.N]), q = F.f.forward([c[0], c[1] + .01]), a = Math.atan2(q[0] - F.E, q[1] - F.N), ax = nx, ay = top + 31 * u, rot = (x, v) => [ax + (x * Math.cos(a) - v * Math.sin(a)) * u, ay + (x * Math.sin(a) + v * Math.cos(a)) * u];
    D.poly([[rot(0, -13), rot(6, 9), rot(0, 4.500)]], { fill: '#ffffff', stroke: '#111111', lw: .7 * u, close: true }); D.poly([[rot(0, -13), rot(-6, 9), rot(0, 4.500)]], { fill: '#111111', stroke: '#111111', lw: .7 * u, close: true }); const nl = rot(0, -15.500); D.text(nl[0], nl[1], 'N', { size: 8 * u, bold: true, align: 'center' });
  }
  const scaleOf = F => Math.round(F.m / PT);

  // ---- preview and save ----
  async function make() {                                      // the same page is made once
    const k = facts(); if (made && made.key.every((v, i) => v === k[i])) return Object.assign(made, words(), { feats: features(made.F), date: new Date() }); made = null; const r = run = { stop: false, waits: new Set() }, go = form.querySelector('.pri'), lb = form.querySelector('[data-a=look]'); go.disabled = true; lb.textContent = 'Stop'; for (const x of form.querySelectorAll('input,select,[data-w],[data-a=fit]')) x.disabled = true; grip.dragging.disable();
    try { const R = await build(r); halt(r); say(R.notes.length ? R.notes.join('. ') + '.' : HINT); return made = R; }
    catch (e) { if (!e.stopped) console.error(e); say(e.stopped ? HINT : 'Could not make the map: ' + e.message); return null; }
    finally { run = null; go.disabled = false; lb.textContent = 'Preview'; for (const x of form.querySelectorAll('input,select,[data-w],[data-a=fit]')) x.disabled = false; grip.dragging?.enable(); if (!on) made = null; }
  }
  async function look() {
    const R = await make(); if (!R || !on) return; const v = document.createElement('div'), { W, H, map: M } = R.F.pg; v.id = 'mkView'; v.setAttribute('role', 'dialog'); v.setAttribute('aria-modal', 'true'); v.setAttribute('aria-label', 'Preview');
    v.innerHTML = '<div class="pg"><canvas></canvas></div><div class="ft"><button type="button" data-a="x">Back</button><button type="button" class="pri" data-a="save">Save PDF</button></div>'; document.body.appendChild(v);
    const c = v.querySelector('canvas'), k = Math.min(2.6, 2600 / Math.max(W, H)); c.width = W * k; c.height = H * k; c.style.aspectRatio = `${W}/${H}`; const g = c.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(R.cv, M.x * k, M.y * k, M.w * k, M.h * k); draw(Object.assign(canvasPen(g, k), { photo: (x, y, w, h) => g.drawImage(R.over.cv, x * k, y * k, w * k, h * k) }), R);
    const shut = () => { v.remove(); $('mkTitle').focus(); }; v.addEventListener('click', e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'save') save().then(ok => { if (ok) shut(); }); else if (a === 'x' || e.target === v || e.target.className === 'pg') shut(); }); v.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') shut(); }); v.querySelector('.pri').focus();
  }
  let packer = null;
  async function jpeg(cv, x, y, w, h) {
    packer ||= workerPool('./src/jpeg-worker.js?v=1', 2);
    if (packer.ok && typeof OffscreenCanvas !== 'undefined') try { return await packer.ask({ bitmap: await createImageBitmap(cv, x, y, w, h), quality: .9 }); } catch (e) { console.warn('JPEG worker', e); }
    const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(cv, -x, -y); return new Uint8Array(await (await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('the browser ran out of memory')), 'image/jpeg', .9))).arrayBuffer());
  }
  async function save() {
    if (run) return; const name = ($('mkTitle').value.trim() || 'Map').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 90).replace(/[\ud800-\udbff]$/, '') + '.pdf'; let handle = null;
    if (window.showSaveFilePicker) try { handle = await showSaveFilePicker({ id: 'slopewalk-map', suggestedName: name, types: [{ description: 'PDF map', accept: { 'application/pdf': ['.pdf'] } }] }); } catch (e) { if (e.name === 'AbortError') return; console.warn('Save picker', e); }
    const R = await make(); if (!R) { PACK.unmade(handle); return; }
    busy('Writing the PDF…'); await tick();
    try {
      const { F } = R, { W, H, map: M } = F.pg, d = new Pdf(R.title), S = 1024, pw = M.w / R.cv.width, ph = M.h / R.cv.height;
      const list = []; for (let y = 0; y < R.cv.height; y += S) for (let x = 0; x < R.cv.width; x += S) list.push([x, y, Math.min(S, R.cv.width - x), Math.min(S, R.cv.height - y)]);
      await runPool(list, 2, async p => { p.push(await jpeg(R.cv, ...p)); });
      for (const [x, y, w, h, b] of list) d.image(b, w, h, M.x + x * pw, M.y + y * ph, w * pw + .02, h * ph + .02, H);
      const O2 = R.over?.cv, small = O2 && await jpeg(O2, 0, 0, O2.width, O2.height);
      draw(Object.assign(pdfPen(d.ops, H), { photo: (x, y, w, h) => d.image(small, O2.width, O2.height, x, y, w, h, H) }), R); d.place(M, H, ring(F), F.zone); const blob = await d.build(W, H);
      if (handle) { const o = await handle.createWritable(); await o.write(blob); await o.close(); } else saveBlob(blob, name);
      toast(`Saved ${handle?.name || name}, ${(blob.size / 1e6).toFixed(1)} MB. Open it in Avenza, ChromaMaps or Global Mapper`, 5000); return true;
    } catch (e) { console.error(e); PACK.unmade(handle); toast('Could not save the PDF: ' + (e.name === 'QuotaExceededError' ? 'the disk is full' : e.message), 6000); }
    finally { busy(null); }
  }
  return { get on() { return on; }, close: () => { if (on) toggle(false); }, open: () => toggle(true) };
})();

export { MAKER };
