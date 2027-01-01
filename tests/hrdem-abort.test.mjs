// Chunks that the view has left stop their downloads. A chunk that still needs the same bytes must get them all the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cog } from '../src/cog-lite.js';
import { loadPublicChunk } from '../src/hrdem.js';

// A small tiled float32 GeoTIFF, uncompressed: 4 x 4 tiles of 64 cells at 1 m. Height = column + row / 1000.
// The tile index lies in its own 64 KB block, as in the large NRCan files.
const W = 256, TW = 64, INDEX = 65536, DATA = 2 * 65536;
function geotiff(res = 1, value = (x, y) => x + y / 1000) {
  const n = (W / TW) ** 2, size = TW * TW * 4, buf = new ArrayBuffer(DATA + n * size), dv = new DataView(buf);
  dv.setUint16(0, 0x4949); dv.setUint16(2, 42, true); dv.setUint32(4, 8, true);
  const tags = [[256, 4, 1, W], [257, 4, 1, W], [258, 3, 1, 32], [259, 3, 1, 1], [277, 3, 1, 1], [322, 3, 1, TW], [323, 3, 1, TW],
    [324, 4, n, INDEX], [325, 4, n, INDEX + n * 4], [339, 3, 1, 3], [33550, 12, 3, 1000], [33922, 12, 6, 1024]];
  dv.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, count, v], i) => { const o = 10 + i * 12; dv.setUint16(o, tag, true); dv.setUint16(o + 2, type, true); dv.setUint32(o + 4, count, true); if (type === 3) dv.setUint16(o + 8, v, true); else dv.setUint32(o + 8, v, true); });
  [res, res, 0].forEach((v, i) => dv.setFloat64(1000 + i * 8, v, true));
  [0, 0, 0, 0, W * res, 0].forEach((v, i) => dv.setFloat64(1024 + i * 8, v, true));
  for (let t = 0; t < n; t++) {
    dv.setUint32(INDEX + t * 4, DATA + t * size, true); dv.setUint32(INDEX + n * 4 + t * 4, size, true);
    const x = (t % 4) * TW, y = Math.floor(t / 4) * TW;
    for (let r = 0; r < TW; r++) for (let c = 0; c < TW; c++) dv.setFloat32(DATA + t * size + (r * TW + c) * 4, value(x + c, y + r), true);
  }
  return new Uint8Array(buf);
}
const file = geotiff(), wait = ms => new Promise(r => setTimeout(r, ms));
// Answers after `slow` ms, and stops when the caller gives up, as a browser does.
function serve(slow) {
  const asked = [];
  globalThis.fetch = (url, { signal, headers }) => new Promise((done, fail) => {
    const [a, b] = /(\d+)-(\d+)/.exec(headers.Range).slice(1).map(Number);
    asked.push(a);
    if (signal?.aborted) return fail(signal.reason);
    signal?.addEventListener('abort', () => fail(signal.reason), { once: true });
    setTimeout(() => done(new Response(file.slice(a, b + 1), { status: 206, headers: { 'Content-Range': `bytes ${a}-${b}/*` } })), slow);
  });
  return asked;
}
const right = ({ data, w, h }) => { assert.equal(w * h, 100); for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) assert.ok(Math.abs(data[r * w + c] - (10 + c + (10 + r) / 1000)) < 1e-4); };

test('A read keeps the tile index when the read that asked for it first is stopped', async () => {
  serve(0);
  const cog = await Cog.open('https://example.test/index.tif'), l = cog.levels[0], first = new AbortController();
  serve(30);
  const a = cog.read(l, 10, 10, 20, 20, { signal: first.signal }), b = cog.read(l, 10, 10, 20, 20, { signal: new AbortController().signal });
  a.catch(() => {});
  await wait(5); first.abort();
  await assert.rejects(a);
  right(await b);
});
test('A read keeps the heights when another read of the same tile is stopped, and only the last one stops the download', async () => {
  serve(0);
  const cog = await Cog.open('https://example.test/tile.tif'), l = cog.levels[0], first = new AbortController();
  await cog.read(l, 200, 200, 210, 210);                                  // the index is there now
  serve(30);
  const a = cog.read(l, 10, 10, 20, 20, { signal: first.signal }), b = cog.read(l, 10, 10, 20, 20, { signal: new AbortController().signal });
  a.catch(() => {});
  await wait(5); first.abort();
  await assert.rejects(a);
  right(await b);
});
test('A read that comes just after a download was stopped starts its own', async () => {
  serve(0);
  const cog = await Cog.open('https://example.test/again.tif'), l = cog.levels[0], first = new AbortController();
  await cog.read(l, 200, 200, 210, 210);
  // The network fails once, so the stopped download is waiting to try again.
  const good = (serve(0), globalThis.fetch); let failed = false;
  globalThis.fetch = (...q) => failed ? good(...q) : (failed = true, Promise.reject(new TypeError('Failed to fetch')));
  const a = cog.read(l, 10, 10, 20, 20, { signal: first.signal }); a.catch(() => {});
  await wait(20); first.abort();
  right(await cog.read(l, 10, 10, 20, 20, { signal: new AbortController().signal }));
  await assert.rejects(a);
});

test('Two chunks that share a 30 m tile both get heights when one of them is dropped', async () => {
  const forward = ([x, y]) => [10 + x / 1e5, 10 + y / 1e5];                // outside Canada: only the world tiles
  globalThis.proj4 = Object.assign((from, to, p) => p ? forward(p) : { forward }, { defs: () => true });
  globalThis.createImageBitmap = async () => ({ width: 512, height: 512, close() {} });
  globalThis.OffscreenCanvas = class { constructor(w) { this.width = w; } getContext() { return { canvas: this, drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(512 * 512 * 4).fill(0).map((_, i) => [131, 232, 0, 255][i & 3]) }) }; } };
  globalThis.fetch = (url, { signal } = {}) => new Promise((done, fail) => {
    signal?.addEventListener('abort', () => fail(signal.reason), { once: true });
    setTimeout(() => done(new Response(new Uint8Array(8))), 30);
  });
  const chunk = (x0, signal) => loadPublicChunk({ x0, y0: 0, size: 500, cell: 10, epsg: 32632, signal });
  const first = new AbortController(), a = chunk(0, first.signal), b = chunk(500, new AbortController().signal);
  await wait(5); first.abort();
  assert.equal(await a, null);
  assert.ok((await b).data.every(v => v === 1000));
});

test('A small hole in the LiDAR is filled from the 30 m model', async () => {
  const lidar = geotiff(1, (x, y) => x >= 100 && x < 110 && y >= 100 && y < 110 ? NaN : 700), model = geotiff(30, () => 701);
  globalThis.proj4 = Object.assign((from, to) => ({ forward: ([x, y]) => to === 'EPSG:4326' ? [-114 + x / 1e5, 51 + y / 1e5] : [x, y] }), { defs: () => true });
  globalThis.fetch = async (url, { headers } = {}) => {
    if (url.includes('/stac/')) return Response.json({ features: url.includes('1m') ? [{ id: 'a', assets: { dtm: { href: 'https://example.test/hole.tif' } } }] : [] });
    const [a, b] = /(\d+)-(\d+)/.exec(headers.Range).slice(1).map(Number), from = url.includes('mrdem') ? model : lidar;
    return new Response(from.slice(a, b + 1), { status: 206, headers: { 'Content-Range': `bytes ${a}-${b}/*` } });
  };
  const { data } = await loadPublicChunk({ x0: 2, y0: 2, size: 250, cell: 1, epsg: 26911 });
  assert.equal(data.filter(v => v !== v).length, 0);
  assert.equal(data.filter(v => v === 701).length, 100);
});
