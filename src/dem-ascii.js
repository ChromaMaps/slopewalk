// Slope Walk ASCII & XYZ DEM parser/gridder (src/dem-ascii.js)
// Works in both main thread (<script src="src/dem-ascii.js">) and classic workers (importScripts('./dem-ascii.js')).
// Supports ESRI ASCII Grid (.asc) and gridded or scattered XYZ elevation files (.xyz) with zero external deps.
(function (root) {
  'use strict';

  const isAsc = name => /\.asc$/i.test(name || '');
  const isXyz = name => /\.xyz$/i.test(name || '');
  const isAsciiDem = name => /\.(asc|xyz)$/i.test(name || '');

  // Small LRU cache of parsed rasters so .xyz (which must be parsed to know bounds) isn't decoded twice
  const R_CACHE = new Map();
  const R_MAX_BYTES = 64 * 1024 * 1024;
  let rBytes = 0;

  // path: the folder counts too, because two flights often use the same tile names, sizes and times
  function cacheKey(file, name, path) {
    return `${path || name || file.name || ''}|${file.size}|${file.lastModified || 0}`;
  }
  function cacheGet(k) {
    const v = R_CACHE.get(k);
    if (!v) return null;
    R_CACHE.delete(k);
    R_CACHE.set(k, v);
    return v;
  }
  function cachePut(k, rec) {
    const bytes = rec.data ? rec.data.byteLength : 0;
    if (bytes > R_MAX_BYTES / 2) return;
    const old = R_CACHE.get(k);
    if (old) { R_CACHE.delete(k); rBytes -= old.data.byteLength; }
    R_CACHE.set(k, rec);
    rBytes += bytes;
    for (const [ck, cv] of R_CACHE) {
      if (rBytes <= R_MAX_BYTES) break;
      R_CACHE.delete(ck);
      rBytes -= cv.data.byteLength;
    }
  }

  // Optional WKT .prj EPSG detector (common UTM NAD83 / CSRS / WGS84, Alberta 10TM, and explicit AUTHORITY or ID tags)
  function parsePrjEpsg(txt) {
    if (!txt) return null;
    const auth = txt.match(/AUTHORITY\s*\[\s*"EPSG"\s*,\s*"(\d+)"\s*\](?![\s\S]*PROJCS)/i);
    // Prefer top-level PROJCS trailing AUTHORITY if present
    const allAuth = [...txt.matchAll(/(?:AUTHORITY|ID)\s*\[\s*"EPSG"\s*,\s*"?(\d+)"?\s*\]/gi)].map(m => +m[1]);
    if (allAuth.length) {
      const last = allAuth[allAuth.length - 1];
      if ((last >= 26901 && last <= 26923) || (last >= 32601 && last <= 32660) || (last >= 32701 && last <= 32760) || (last >= 2950 && last <= 2962) || (last >= 3154 && last <= 3162) || (last >= 3400 && last <= 3403) || (last >= 22807 && last <= 22822)) {
        return last;
      }
    }
    const ab = txt.match(/^\s*PROJ(?:CS|CRS)\s*\[\s*"([^"]*10[_ ]?TM[^"]*)"/i);
    if (ab) return (/CSRS/i.test(ab[1]) ? 3402 : 3400) + (/resource/i.test(ab[1]) ? 1 : 0);
    const utm = txt.match(/(NAD[_ ]?(?:19)?83(?:[_ ]?\(?CSRS\)?)?|WGS[_ ]?(?:19)?84)[^"]*UTM[_ ]?Zone[_ ]?(\d{1,2})([NS])/i);
    if (utm) {
      const datum = utm[1].toUpperCase(), zone = +utm[2], hemi = utm[3].toUpperCase();
      if (datum.includes('NAD') && hemi === 'N' && zone >= 1 && zone <= 23) return 26900 + zone;
      if (datum.includes('WGS') && zone >= 1 && zone <= 60) return (hemi === 'N' ? 32600 : 32700) + zone;
    }
    return auth ? +auth[1] : null;
  }

  // Parse ESRI ASCII Grid header from text (first 1-2 KB is plenty)
  function parseAscHeaderText(txt) {
    const hdr = {};
    const lines = txt.split(/\r?\n/);
    let offset = 0, used = 0;
    for (let i = 0; i < Math.min(lines.length, 16); i++) {
      const raw = lines[i], t = raw.trim();
      if (!t) { offset += raw.length + 1; continue; }
      const m = t.match(/^([a-zA-Z_]+)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)$/);
      if (!m) break;
      hdr[m[1].toLowerCase()] = +m[2];
      offset += raw.length + 1;
      used++;
    }
    const ncols = Math.round(hdr.ncols || 0);
    const nrows = Math.round(hdr.nrows || 0);
    const dx = hdr.dx || hdr.cellsize || 0;
    const dy = hdr.dy || hdr.cellsize || 0;
    if (!(ncols > 1 && nrows > 1 && dx > 0 && dy > 0)) {
      throw new Error('Invalid ESRI ASCII Grid (.asc) header');
    }
    const hasX = Number.isFinite(hdr.xllcorner) || Number.isFinite(hdr.xllcenter);
    const hasY = Number.isFinite(hdr.yllcorner) || Number.isFinite(hdr.yllcenter);
    if (!hasX || !hasY) throw new Error('Missing xll/yll origin in .asc header');
    const x0 = Number.isFinite(hdr.xllcorner) ? hdr.xllcorner : hdr.xllcenter - dx * 0.5;
    const y0 = Number.isFinite(hdr.yllcorner) ? hdr.yllcorner : hdr.yllcenter - dy * 0.5;
    const x1 = x0 + ncols * dx;
    const y1 = y0 + nrows * dy;
    const nd = Number.isFinite(hdr.nodata_value) ? hdr.nodata_value : -9999;
    return { ncols, nrows, x0, y0, x1, y1, dx, dy, nd, headerLines: used };
  }

  async function readAscHeader(file) {
    const headTxt = await file.slice(0, 2048).text();
    const h = parseAscHeaderText(headTxt);
    return { x0: h.x0, y0: h.y0, x1: h.x1, y1: h.y1, epsg: null };
  }

  async function parseAscRaster(file, name) {
    const txt = await file.text();
    const h = parseAscHeaderText(txt);
    const total = h.ncols * h.nrows;
    if (total > 64_000_000) throw new Error(`${name}: grid too large (${h.ncols}×${h.nrows})`);
    const data = new Float32Array(total);
    data.fill(NaN);

    // Advance past header lines
    let pos = 0, skipped = 0;
    const len = txt.length;
    while (pos < len && skipped < h.headerLines) {
      const nl = txt.indexOf('\n', pos);
      if (nl < 0) { pos = len; break; }
      const line = txt.slice(pos, nl).trim();
      pos = nl + 1;
      if (line) skipped++;
    }

    // Fast whitespace token scanner (avoids allocating a giant string array)
    const nd = h.nd;
    let idx = 0;
    while (pos < len && idx < total) {
      while (pos < len && txt.charCodeAt(pos) <= 32) pos++;
      if (pos >= len) break;
      const start = pos;
      while (pos < len && txt.charCodeAt(pos) > 32) pos++;
      const v = +txt.slice(start, pos);
      if (v === v && Math.abs(v - nd) > 1e-4 && v > -1e6 && v < 1e6) data[idx] = v;
      idx++;
    }

    return {
      w: h.ncols, h: h.nrows,
      x0: h.x0, y0: h.y0, x1: h.x1, y1: h.y1,
      rx: h.dx, ry: h.dy, native: h.dx,
      nd: null, epsg: null, data, scattered: false
    };
  }

  // Pick a clean engineering grid step (m) for scattered XYZ points
  function niceCellSize(rawStep, spanX, spanY) {
    const steps = [0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50];
    const maxCells = 4_000_000;
    const minForMem = Math.sqrt(Math.max(1, spanX * spanY) / maxCells);
    const target = Math.max(rawStep, minForMem, 0.25);
    for (const s of steps) if (s >= target * 0.92) return s;
    return Math.ceil(target);
  }

  async function parseXyzRaster(file, name) {
    const txt = await file.text();
    const len = txt.length;
    let cap = Math.max(1024, Math.min(2_000_000, Math.floor(len / 20)));
    let xs = new Float64Array(cap), ys = new Float64Array(cap), zs = new Float32Array(cap);
    let n = 0;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

    // Zero-allocation char-code line scanner for X, Y, Z (avoids per-line split() GC churn on 1M+ point XYZs)
    const isSep = c => c <= 32 || c === 44 || c === 59; // whitespace, ',', ';'
    let pos = 0;
    while (pos < len) {
      let nl = txt.indexOf('\n', pos);
      if (nl < 0) nl = len;
      let i = pos;
      pos = nl + 1;
      while (i < nl && isSep(txt.charCodeAt(i))) i++;
      if (i >= nl) continue;
      const c0 = txt.charCodeAt(i);
      // Skip comments or header lines (not starting with digit, '-', '+', '.')
      if (!((c0 >= 48 && c0 <= 57) || c0 === 45 || c0 === 43 || c0 === 46)) continue;
      let s0 = i; while (i < nl && !isSep(txt.charCodeAt(i))) i++; const x = +txt.slice(s0, i);
      while (i < nl && isSep(txt.charCodeAt(i))) i++;
      if (i >= nl) continue;
      let s1 = i; while (i < nl && !isSep(txt.charCodeAt(i))) i++; const y = +txt.slice(s1, i);
      while (i < nl && isSep(txt.charCodeAt(i))) i++;
      if (i >= nl) continue;
      let s2 = i; while (i < nl && !isSep(txt.charCodeAt(i))) i++; const z = +txt.slice(s2, i);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (n >= cap) {
        cap = Math.min(cap * 2, 12_000_000);
        if (n >= cap) break;
        const nx = new Float64Array(cap), ny = new Float64Array(cap), nz = new Float32Array(cap);
        nx.set(xs); ny.set(ys); nz.set(zs);
        xs = nx; ys = ny; zs = nz;
      }
      xs[n] = x; ys[n] = y; zs[n] = z; n++;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }

    if (n < 4) throw new Error(`${name}: fewer than 4 valid X Y Z points found`);
    if (Math.abs(minX) <= 180 && Math.abs(maxX) <= 180 && Math.abs(minY) <= 90 && Math.abs(maxY) <= 90) {
      throw new Error(`${name}: looks like lat/long coordinates — XYZ DEM needs projected metres (UTM).`);
    }

    const spanX = maxX - minX, spanY = maxY - minY;
    if (!(spanX > 0 && spanY > 0)) throw new Error(`${name}: degenerate XYZ extent`);

    // Detect regular grid spacing from first 4000 consecutive points + prime-strided global sample
    // (consecutive prefix prevents stride aliasing on row-major/col-major grids whose width shares a factor with stride)
    const ux = [], uy = [];
    const headN = Math.min(n, 4000);
    for (let i = 0; i < headN; i++) { ux.push(xs[i]); uy.push(ys[i]); }
    if (n > headN) {
      let stride = Math.max(1, Math.floor((n - headN) / 4000));
      if (stride % 2 === 0) stride++;
      for (let i = headN; i < n; i += stride) { ux.push(xs[i]); uy.push(ys[i]); }
    }
    const step = Math.max(1, Math.floor(n / 8000));
    ux.sort((a, b) => a - b);
    uy.sort((a, b) => a - b);

    const modeStep = arr => {
      const counts = new Map();
      for (let i = 1; i < arr.length; i++) {
        const d = arr[i] - arr[i - 1];
        if (d > 1e-3) {
          const q = Math.round(d * 1000) / 1000;
          counts.set(q, (counts.get(q) || 0) + 1);
        }
      }
      let best = 0, bestC = 0;
      for (const [d, c] of counts) if (c > bestC) { bestC = c; best = d; }
      return best;
    };

    let dx = modeStep(ux), dy = modeStep(uy);
    let gridded = false;
    if (dx > 0 && dy > 0) {
      const nxTest = Math.round(spanX / dx) + 1;
      const nyTest = Math.round(spanY / dy) + 1;
      if (nxTest >= 2 && nyTest >= 2 && nxTest * nyTest <= 36_000_000) {
        let aligned = 0, checked = 0;
        for (let i = 0; i < n; i += step) {
          const rx = Math.abs(((xs[i] - minX) / dx) - Math.round((xs[i] - minX) / dx));
          const ry = Math.abs(((maxY - ys[i]) / dy) - Math.round((maxY - ys[i]) / dy));
          if (rx < 0.04 && ry < 0.04) aligned++;
          checked++;
        }
        if (checked > 0 && aligned / checked >= 0.85) gridded = true;
      }
    }

    if (gridded) {
      const nx = Math.round(spanX / dx) + 1;
      const ny = Math.round(spanY / dy) + 1;
      const data = new Float32Array(nx * ny);
      data.fill(NaN);
      for (let i = 0; i < n; i++) {
        const c = Math.round((xs[i] - minX) / dx);
        const r = Math.round((maxY - ys[i]) / dy);
        if (c >= 0 && c < nx && r >= 0 && r < ny) data[r * nx + c] = zs[i];
      }
      return {
        w: nx, h: ny,
        x0: minX - dx * 0.5, x1: maxX + dx * 0.5,
        y0: minY - dy * 0.5, y1: maxY + dy * 0.5,
        rx: dx, ry: dy, native: dx,
        nd: null, epsg: null, data, scattered: false, count: n
      };
    }

    // Scattered XYZ: auto-pick grid cell size, bin mean per cell, then 1-pass small void fill
    const estSpacing = Math.sqrt((spanX * spanY) / n);
    const cell = niceCellSize(estSpacing * 1.15, spanX, spanY);
    const nx = Math.max(2, Math.ceil(spanX / cell) + 1);
    const ny = Math.max(2, Math.ceil(spanY / cell) + 1);
    const sum = new Float64Array(nx * ny);
    const cnt = new Uint32Array(nx * ny);
    for (let i = 0; i < n; i++) {
      const c = Math.min(nx - 1, Math.max(0, Math.floor((xs[i] - minX) / cell)));
      const r = Math.min(ny - 1, Math.max(0, Math.floor((maxY - ys[i]) / cell)));
      const k = r * nx + c;
      sum[k] += zs[i];
      cnt[k]++;
    }
    const data = new Float32Array(nx * ny);
    for (let k = 0; k < data.length; k++) data[k] = cnt[k] ? sum[k] / cnt[k] : NaN;

    // 1-pass conservative 3x3 fill for isolated 1-cell voids (>= 3 valid neighbors)
    const fill = new Float32Array(data);
    for (let r = 1; r < ny - 1; r++) {
      const o = r * nx;
      for (let c = 1; c < nx - 1; c++) {
        if (data[o + c] === data[o + c]) continue;
        let s = 0, m = 0;
        for (let dr = -1; dr <= 1; dr++) {
          const ro = (r + dr) * nx;
          for (let dc = -1; dc <= 1; dc++) {
            const v = data[ro + c + dc];
            if (v === v) { s += v; m++; }
          }
        }
        if (m >= 3) fill[o + c] = s / m;
      }
    }

    return {
      w: nx, h: ny,
      x0: minX, x1: minX + nx * cell,
      y0: maxY - ny * cell, y1: maxY,
      rx: cell, ry: cell, native: cell,
      nd: null, epsg: null, data: fill, scattered: true, count: n
    };
  }

  async function readRaster(file, name, path) {
    const nm = name || file.name || '';
    const k = cacheKey(file, nm, path);
    const hit = cacheGet(k);
    if (hit) return hit;
    const rec = isAsc(nm) ? await parseAscRaster(file, nm) : await parseXyzRaster(file, nm);
    cachePut(k, rec);
    return rec;
  }

  async function readHeader(file, name, path) {
    const nm = name || file.name || '';
    if (isAsc(nm)) return readAscHeader(file);
    const rec = await readRaster(file, nm, path);
    return { x0: rec.x0, y0: rec.y0, x1: rec.x1, y1: rec.y1, epsg: rec.epsg, scattered: rec.scattered, cell: rec.rx };
  }

  root.DEM_ASCII = { isAsc, isXyz, isAsciiDem, parsePrjEpsg, readHeader, readRaster };
})(typeof self !== 'undefined' ? self : globalThis);
