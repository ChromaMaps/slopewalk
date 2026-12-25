// AER pipeline tiles: a PMTiles archive split into parts on GitHub Pages. Runs in pipe-worker.js, because unpacking
// the archive's directory and tiles takes long enough to freeze the page.
import { readRange } from './read-range.js';
import { mercator, rankVertices } from './site-geom.js?v=5';

class ChunkedSource {
  constructor(key, parts) {
    this.key = key;
    this.parts = [];
    let start = 0;
    for (const p of parts) {
      this.parts.push({ url: p.url, start, end: start + p.size });
      start += p.size;
    }
    this.total = start;
  }
  static async open(manifestUrl) {
    const r = await fetch(manifestUrl, { signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error(`AER pipelines manifest HTTP ${r.status}`);
    const m = await r.json();
    const base = new URL(manifestUrl);
    return new ChunkedSource(manifestUrl, m.parts.map(p => ({ url: new URL(p.url, base).href, size: p.size })));
  }
  getKey() { return this.key; }
  async getBytes(offset, length, signal) {
    if (!length || offset >= this.total) return { data: new ArrayBuffer(0) };
    const end = Math.min(offset + length, this.total);
    const out = new Uint8Array(Math.max(0, end - offset));
    await Promise.all(this.parts.filter(p => p.end > offset && p.start < end).map(async p => {
      const a = Math.max(offset, p.start) - p.start;
      const b = Math.min(end, p.end) - p.start;
      const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000);
      const r = await fetch(p.url, { headers: { Range: `bytes=${a}-${b - 1}` }, signal: sig });
      const buf = await readRange(r, a, b - a);
      out.set(new Uint8Array(buf), p.start + a - offset);
    }));
    return { data: out.buffer };
  }
}

// Tiles carry a margin that repeats their neighbours' lines. Keep only the part inside the tile, so that no
// stretch is drawn twice. Both neighbours cut a line at the same edge, so it stays joined.
export function clipLine(pts, size) {
  const runs = [];
  let run = null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], dx = b.x - a.x, dy = b.y - a.y;
    let t0 = 0, t1 = 1;
    for (const [d, room] of [[-dx, a.x], [dx, size - a.x], [-dy, a.y], [dy, size - a.y]]) {
      if (d === 0) { if (room < 0) t1 = -1; }
      else if (d < 0) t0 = Math.max(t0, room / d);
      else t1 = Math.min(t1, room / d);
    }
    // A line along the shared edge belongs to the tile on its right or below
    const onFarEdge = (dx === 0 && a.x === size) || (dy === 0 && a.y === size);
    if (t0 >= t1 || onFarEdge) { run = null; continue; }
    if (!run || t0 > 0) runs.push(run = [t0 > 0 ? { x: a.x + t0 * dx, y: a.y + t0 * dy } : a]);
    run.push(t1 < 1 ? { x: a.x + t1 * dx, y: a.y + t1 * dy } : b);
    if (t1 < 1) run = null;
  }
  return runs;
}

export function pipeTiles(manifest) {
  let deps = null, archive = null;
  const once = (get, set, make) => get() || set(make().catch(err => { set(null); throw err; }));
  const loadDeps = () => once(() => deps, v => (deps = v), async () => {
    const [pm, vt, pbf] = await Promise.all([
      import('https://cdn.jsdelivr.net/npm/pmtiles@4.3.0/+esm'),
      import('https://cdn.jsdelivr.net/npm/@mapbox/vector-tile@2.0.3/+esm'),
      import('https://cdn.jsdelivr.net/npm/pbf@4.0.1/+esm'),
    ]);
    return { PMTiles: pm.PMTiles, VectorTile: vt.VectorTile, Pbf: pbf.default || pbf };
  });
  const open = () => once(() => archive, v => (archive = v), async () => {
    const [{ PMTiles }, src] = await Promise.all([loadDeps(), ChunkedSource.open(manifest)]);
    const pm = new PMTiles(src);
    return { pm, maxZoom: (await pm.getHeader()).maxZoom || 14 };
  });
  // Every line of a tile, cut at its edges: [points in tile units, properties]
  async function linesOf(z, x, y, visit) {
    const [{ pm }, { VectorTile, Pbf }] = await Promise.all([open(), loadDeps()]);
    const r = await pm.getZxy(z, x, y);
    if (r?.data) for (const layer of Object.values(new VectorTile(new Pbf(new Uint8Array(r.data))).layers)) {
      for (let k = 0; k < layer.length; k++) {
        const f = layer.feature(k);
        if (f.type !== 2) continue;
        for (const line of f.loadGeometry()) for (const run of clipLine(line, f.extent)) visit(run, f);
      }
    }
  }
  const pushLonLat = (out, p, x, y, size, z) => {
    const world = size * (2 ** z);
    out.push((p.x + size * x) * 360 / world - 180, 360 / Math.PI * Math.atan(Math.exp((1 - (p.y + size * y) * 2 / world) * Math.PI)) - 90);
  };
  return {
    // All pieces of one licence, followed from tile to tile out of the place [lon, lat]. About 3 m accurate.
    async route(lic, co, [lon, lat]) {
      const z = Math.min(11, (await open()).maxZoom), n = 2 ** z, r = lat * Math.PI / 180;
      const seen = new Set(), pts = [], ends = [];
      let next = [[Math.floor((lon + 180) / 360 * n), Math.floor((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * n)]], missing = 0;
      seen.add(next[0].join('/'));
      while (next.length && seen.size < 800) {
        const found = [];
        await Promise.all(next.map(async ([x, y]) => {
          const read = () => linesOf(z, x, y, (run, f) => {
            const p = f.properties;
            if (String(p.lic) !== lic || p.co !== co) return;
            for (const q of run) pushLonLat(pts, q, x, y, f.extent, z);
            ends.push(pts.length);
            // The licence goes on in the next tile, or stops just short of the edge (a station) and may
            const near = f.extent * 0.05;
            for (const q of [run[0], run[run.length - 1]]) {
              const dx = q.x <= near ? -1 : q.x >= f.extent - near ? 1 : 0, dy = q.y <= near ? -1 : q.y >= f.extent - near ? 1 : 0;
              if (dx) found.push([x + dx, y]);
              if (dy) found.push([x, y + dy]);
            }
          });
          await read().catch(read).catch(() => { missing++; });
        }));
        next = found.filter(t => { const k = t.join('/'); return !seen.has(k) && seen.add(k); });
      }
      return { flat: Float64Array.from(pts), ends, tiles: seen.size, missing };
    },
    async info() { return { maxZoom: (await open()).maxZoom }; },
    // Only fills the filter choices
    async filters() {
      const meta = await (await open()).pm.getMetadata(), attrs = meta?.tilestats?.layers?.[0]?.attributes || [];
      const of = name => (attrs.find(a => a.attribute === name)?.values || []).filter(Boolean);
      return { statuses: of('st'), substances: of('sub') };
    },
    // One array holds the coordinates of every line in the tile; `ends` says where each line stops.
    async tile(z, x, y) {
      const pts = [], ends = [], props = [];
      await linesOf(z, x, y, (run, f) => {
        for (const p of run) pushLonLat(pts, p, x, y, f.extent, z);
        ends.push(pts.length); props.push(f.properties || {});
      });
      const flat = Float64Array.from(pts), merc = mercator(flat), rank = new Float32Array(flat.length / 2);
      let a = 0; for (const b of ends) { rank.set(rankVertices(merc.subarray(a, b)), a / 2); a = b; }
      return { flat, merc, rank, ends, props };
    },
  };
}
