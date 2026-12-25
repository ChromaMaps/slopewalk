// ======================================================================
//  Convert & export dialog (src/convert.js). The files are written by export-core.js.
//  Everything is made in the browser. Nothing is uploaded.
// ======================================================================
import { runExport, saveBlob } from './export-run.js?v=1';
export { xlsx } from './export-core.js?v=2';

// ---- dialog ----
export function createConverter(ctx) {
  const { getT, getEPSG, getSun, sites, proj4, defineEPSG, JSZip, readDem, esc, toast, busy, tick } = ctx;
  const RASTER = [['tif', 'GeoTIFF elevation (.tif)'], ['asc', 'ASCII grid (.asc)'], ['xyz', 'XYZ points (.xyz)'], ['shade', 'Hillshade picture (GeoTIFF)'], ['kmz', 'Hillshade for Google Earth (.kmz)']];
  const VECTOR = [['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV'], ['kmz', 'KMZ, Google Earth'], ['kml', 'KML'], ['shp', 'Shapefile (.zip)'], ['geojson', 'GeoJSON'], ['dxf', 'DXF, CAD']];
  const FIXED = { kmz: 1, kml: 1, geojson: 1 };                       // always latitude / longitude
  let dlg = null, files = [];
  const slug = s => String(s || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'slopewalk';
  const crsName = c => c === 4326 ? 'Latitude / longitude (WGS84)' : c === 3400 ? 'Alberta 10TM Forest (EPSG:3400)' : c === 3401 ? 'Alberta 10TM Resource (EPSG:3401)' : c >= 26901 && c <= 26923 ? `NAD83 UTM ${c - 26900}N (EPSG:${c})` : c >= 32601 && c <= 32660 ? `WGS84 UTM ${c - 32600}N (EPSG:${c})` : `EPSG:${c}`;
  const crsList = () => [...new Set([+getEPSG(), 4326, 26908, 26909, 26910, 26911, 26912, 26913, 26914, 3400, 3401])];

  // scope: { list, name } for one layer of sites. Without it, all sites.
  function open(what, scope = null) {
    dlg?.remove(); files = [];
    const T = getT(), mine = scope?.list || sites.list(), n = mine.length, here = +getEPSG();
    if (!what) what = T ? 'area' : n ? 'sites' : 'file';
    dlg = document.createElement('div'); dlg.id = 'convDlg'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-label', 'Convert and export');
    dlg.innerHTML = `<div class="card"><div class="hd"><b>Convert &amp; export</b><button type="button" data-a="x" aria-label="Close">✕</button></div>
      <div class="cmGrid">
        <label for="cvWhat">What</label><select id="cvWhat"><option value="area"${T ? '' : ' disabled'}>${T ? `Loaded terrain · ${Math.round(T.nx * T.cell)} × ${Math.round(T.ny * T.cell)} m at ${+T.cell.toFixed(2)} m` : 'Loaded terrain (load an area first)'}</option><option value="file">LiDAR files from this computer</option><option value="sites"${n ? '' : ' disabled'}>${n ? `${scope ? esc(scope.name) : 'Sites'} · ${n}` : 'Sites (load a CSV, Excel or KMZ first)'}</option></select>
        <label class="cvF" for="cvPick">Files</label><button type="button" id="cvPick" class="cvF">Choose GeoTIFF, ASC or XYZ</button>
        <label for="cvFmt">Save as</label><select id="cvFmt"></select>
        <label for="cvCrs">Coordinates</label><select id="cvCrs">${crsList().map(c => `<option value="${c}"${c === here ? ' selected' : ''}>${esc(crsName(c))}</option>`).join('')}</select>
        <label class="cvR" for="cvCell">Cell size</label><select id="cvCell" class="cvR"><option value="0">Same as source</option>${[0.5, 1, 2, 5, 10].map(v => `<option value="${v}">${v} m</option>`).join('')}</select>
      </div><div class="stat" id="cvNote"></div>
      <div class="ft"><span class="stat">Made on your device. Nothing is uploaded.</span><button type="button" class="pri" data-a="go">Export</button></div>
      <input type="file" id="cvIn" multiple accept=".tif,.tiff,.asc,.xyz,.prj" hidden></div>`;
    document.body.appendChild(dlg);
    const $ = id => dlg.querySelector('#' + id), shut = () => { dlg?.remove(); dlg = null; };
    $('cvWhat').value = what;
    const sync = () => {
      const v = $('cvWhat').value === 'sites', f = $('cvWhat').value === 'file', keep = $('cvFmt').value, list = v ? VECTOR : RASTER;
      if ($('cvFmt').dataset.v !== String(v)) { $('cvFmt').innerHTML = list.map(([k, l]) => `<option value="${k}">${l}</option>`).join(''); $('cvFmt').dataset.v = v; if (list.some(([k]) => k === keep)) $('cvFmt').value = keep; }
      dlg.querySelectorAll('.cvR').forEach(e => e.classList.toggle('hidden', v)); dlg.querySelectorAll('.cvF').forEach(e => e.classList.toggle('hidden', !f));
      // Files keep their own coordinate system unless another one is picked
      const own = $('cvCrs').querySelector('[value="0"]');
      if (f && !own) { $('cvCrs').insertAdjacentHTML('afterbegin', '<option value="0">Same as each file</option>'); $('cvCrs').value = '0'; }
      else if (!f && own) { own.remove(); $('cvCrs').value = String(here); }
      const fmt = $('cvFmt').value; $('cvCrs').disabled = !!FIXED[fmt]; if (FIXED[fmt]) $('cvCrs').value = '4326';
      $('cvPick').textContent = files.length ? `${files.filter(x => !/\.prj$/i.test(x.name)).length} chosen` : 'Choose GeoTIFF, ASC or XYZ';
      $('cvNote').textContent = fmt === 'shp' ? 'Points, lines and polygons go in separate shapefiles. Column names are cut to 10 characters.' : v && (fmt === 'xlsx' || fmt === 'csv') && mine.some(s => s.kind !== 'point') ? 'A line or polygon gets one row with one position. Use KMZ, Shapefile or GeoJSON to keep its shape.' : !v && $('cvCrs').value !== (f ? '0' : String(here)) ? 'Heights are resampled to the new grid. Vertical datum is not changed.' : '';
    };
    sync();
    $('cvWhat').onchange = () => { sync(); }; $('cvFmt').onchange = () => { const was = $('cvCrs').disabled; sync(); if (was && !FIXED[$('cvFmt').value]) { $('cvCrs').value = $('cvWhat').value === 'file' ? '0' : String(here); sync(); } }; $('cvCrs').onchange = sync;
    $('cvPick').onclick = () => $('cvIn').click(); $('cvIn').onchange = e => { files = [...e.target.files]; sync(); };
    dlg.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') shut(); }); dlg.addEventListener('keyup', e => e.stopPropagation());
    dlg.addEventListener('pointerdown', e => { if (e.target === dlg) shut(); });
    dlg.querySelector('[data-a=x]').onclick = shut;
    dlg.querySelector('[data-a=go]').onclick = async () => {
      const o = { what: $('cvWhat').value, fmt: $('cvFmt').value, epsg: +$('cvCrs').value, cell: +$('cvCell').value, ...(scope || {}) };
      if (o.what === 'file' && !files.length) return $('cvIn').click();
      let write;
      if (o.what === 'file' && files.filter(x => !/\.prj$/i.test(x.name)).length > 1 && window.showDirectoryPicker) {
        try { write = await folderWriter(); } catch (e) { if (e.name === 'AbortError') return; console.warn('export folder', e); }
      }
      busy('Exporting…'); await tick();
      try {
        const made = await run(o, write), bad = made.skipped.length; shut();
        toast((made.length > 2 ? `Saved ${made.length} files` : 'Saved ' + made.join(', ')) + (bad ? `. Skipped ${bad}: ${made.skipped.slice(0, 2).join('; ')}${bad > 2 ? '…' : ''}` : ''), bad ? 9000 : 3200);
      }
      catch (e) { console.error(e); toast('Could not export: ' + e.message, 6000); }
      finally { busy(null); }
    };
    $('cvFmt').focus();
  }

  // Several LiDAR files go straight into a folder that the user picks. Existing files are kept: a new name gets a number.
  async function folderWriter() {
    const dir = await showDirectoryPicker({ id: 'slopewalk-export', mode: 'readwrite' });
    return async (blob, name) => {
      const [, stem, ext] = /^(.*?)(\.[^.]*)?$/.exec(name); let free = name;
      for (let i = 2; await dir.getFileHandle(free).then(() => true, e => { if (e.name === 'NotFoundError') return false; throw e; }); i++) free = `${stem} (${i})${ext || ''}`;
      const w = await (await dir.getFileHandle(free, { create: true })).createWritable();
      try { await w.write(blob); await w.close(); } catch (e) { await w.abort?.().catch(() => {}); throw e; }
      return free;
    };
  }
  // Returns the names of the files made. made.skipped lists files that failed, with the reason.
  async function run(o, write = (blob, name) => { saveBlob(blob, name); return name; }) {
    const made = []; made.skipped = [];
    const job = async j => { for (const f of await runExport(j, { proj4, JSZip, defineEPSG })) made.push(await write(f.blob, f.name)); };
    if (o.what === 'sites') { await job(sites.job(o.fmt, FIXED[o.fmt] ? 4326 : o.epsg, o.list, o.name)); return made; }
    const grid = (g, name) => job({ grid: g, name, fmt: o.fmt, epsg: o.fmt === 'kmz' ? 4326 : +o.epsg || g.epsg, cell: +o.cell || 0, sun: getSun() });
    if (o.what === 'area') {
      const T = getT(); if (!T) throw new Error('load an area first');
      await grid({ nx: T.nx, ny: T.ny, x0: T.x0, y1: T.y1, cx: T.cell, cy: T.cell, data: T.H, epsg: +T.epsg || +getEPSG() }, 'terrain_' + Math.round(T.cx) + '_' + Math.round(T.cy));
      return made;
    }
    const dems = files.filter(f => !/\.prj$/i.test(f.name));
    for (const [i, f] of dems.entries()) {
      busy(`Converting ${i + 1} / ${dems.length}`); await tick();
      try {
        const t = await readDem(f, files);
        await grid({ nx: t.w, ny: t.h, x0: t.x0, y1: t.y1, cx: t.rx, cy: t.ry, data: t.data, nd: t.nd == null ? null : +t.nd, epsg: +t.epsg || +getEPSG() }, slug(f.name));
      } catch (e) {
        console.warn('export', f.name, e);
        if (dems.length === 1 || e.name === 'QuotaExceededError') throw e;       // a full disk stops the run
        made.skipped.push(`${f.name}: ${e.message}`);
      }
    }
    if (!made.length) throw new Error(made.skipped[0] || 'no elevation files');
    return made;
  }
  return { open, run: (o, f, write) => { if (f) files = f; return run(o, write); }, get isOpen() { return !!dlg; } };
}
