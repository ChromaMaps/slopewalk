// AER pipeline tiles: a PMTiles archive split into parts on GitHub Pages. Runs in pipe-worker.js, because unpacking
// the archive's directory and tiles takes long enough to freeze the page.
import { readRange } from './read-range.js';
import { mercator, rankVertices } from './site-geom.js?v=3';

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
  return {
    async info() { return { maxZoom: (await open()).maxZoom }; },
    // Only fills the filter choices
    async filters() {
      const meta = await (await open()).pm.getMetadata(), attrs = meta?.tilestats?.layers?.[0]?.attributes || [];
      const of = name => (attrs.find(a => a.attribute === name)?.values || []).filter(Boolean);
      return { statuses: of('st'), substances: of('sub') };
    },
    // One array holds the coordinates of every line in the tile; `ends` says where each line stops.
    async tile(z, x, y) {
      const [{ pm }, { VectorTile, Pbf }] = await Promise.all([open(), loadDeps()]);
      const r = await pm.getZxy(z, x, y), pts = [], ends = [], props = [];
      if (r?.data) for (const layer of Object.values(new VectorTile(new Pbf(new Uint8Array(r.data))).layers)) {
        for (let k = 0; k < layer.length; k++) {
          const f = layer.feature(k);
          if (f.type !== 2) continue;
          const world = f.extent * 2 ** z, x0 = f.extent * x, y0 = f.extent * y;
          for (const line of f.loadGeometry()) for (const run of clipLine(line, f.extent)) {
            for (const p of run) pts.push((p.x + x0) * 360 / world - 180, 360 / Math.PI * Math.atan(Math.exp((1 - (p.y + y0) * 2 / world) * Math.PI)) - 90);
            ends.push(pts.length); props.push(f.properties || {});
          }
        }
      }
      const flat = Float64Array.from(pts), merc = mercator(flat), rank = new Float32Array(flat.length / 2);
      let a = 0; for (const b of ends) { rank.set(rankVertices(merc.subarray(a, b)), a / 2); a = b; }
      return { flat, merc, rank, ends, props };
    },
  };
}
