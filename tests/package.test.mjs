// The .slopewalk file: its GeoTIFFs, the crop, and reading one part out of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { geotiff, mask, heights, makeTile, place, Writer, openZip, safe, ND } from '../src/package-core.js';

let GeoTIFF = null, JSZip = null;
try { const r = createRequire(new URL('./browser/package.json', import.meta.url)); GeoTIFF = r('geotiff'); JSZip = r('jszip'); } catch { /* the libraries come with the browser tests */ }
const grid = (w, h, f) => ({ data: Float32Array.from({ length: w * h }, (_, i) => f(i % w, Math.floor(i / w))), w, h, x0: 500000, y1: 5600000, rx: .5, ry: .5, epsg: 2956 });
const memory = () => { const parts = []; return { parts, write: async b => { parts.push(b); }, blob: () => new Blob(parts) }; };

test('Heights come back exactly, with their place, and smaller copies for zooming out', { skip: !GeoTIFF && 'geotiff is not installed' }, async () => {
  const g = grid(700, 530, (x, y) => x < 40 && y < 30 ? ND : 300 + Math.sin(x / 9) * 7 + y * .013), keep = g.data.slice();
  const t = await GeoTIFF.fromArrayBuffer(await (await geotiff(g)).arrayBuffer()), i = await t.getImage();
  assert.deepEqual([i.getWidth(), i.getHeight(), ...i.getOrigin().slice(0, 2), i.getResolution()[0], i.getGeoKeys().ProjectedCSTypeGeoKey, i.getGDALNoData()], [700, 530, 500000, 5600000, .5, 2956, ND]);
  assert.deepEqual((await i.readRasters())[0], keep);
  assert.equal(await t.getImageCount(), 3); const o = await t.getImage(1); assert.deepEqual([o.getWidth(), o.getHeight()], [350, 265]);
  const z = (await o.readRasters())[0]; assert.equal(z[0], ND); assert.ok(Math.abs(z[100 * 350 + 100] - (keep[200 * 700 + 200] + keep[200 * 700 + 201] + keep[201 * 700 + 200] + keep[201 * 700 + 201]) / 4) < .005);
});
test('Rounded heights stay within half a centimetre and take less room', { skip: !GeoTIFF && 'geotiff is not installed' }, async () => {
  const make = () => grid(512, 512, (x, y) => 300 + Math.sin(x * 12.9898 + y * 78.233) * .4 + x * .02), a = make(), big = await geotiff(make()), small = await geotiff(make(), { small: true });
  const z = (await (await (await GeoTIFF.fromArrayBuffer(await small.arrayBuffer())).getImage()).readRasters())[0];
  assert.ok(z.every((v, i) => Math.abs(v - a.data[i]) < .005)); assert.ok(small.size < big.size * .8, `${small.size} against ${big.size}`);
});
test('Crop keeps the cells whose middle is inside, and leaves holes out', () => {
  const g = grid(20, 20, () => 5), r = (a, b, c, d) => [[500000 + a, 5600000 - b], [500000 + c, 5600000 - b], [500000 + c, 5600000 - d], [500000 + a, 5600000 - d]];
  const m = mask(g, [r(1, 1, 9, 9), r(4, 4, 6, 6)]); assert.deepEqual(m, { out: 400 - 256 + 16, left: 256 - 16 });
  const at = (x, y) => g.data[y * 20 + x]; assert.deepEqual([at(1, 5), at(2, 2), at(17, 17), at(18, 5), at(9, 9)], [ND, 5, 5, ND, ND]);
  assert.deepEqual(mask(grid(4, 4, () => 5), [r(-9, -9, 50, 50)]), { out: 0, left: 16 }); assert.equal(mask(grid(4, 4, () => 5), [r(50, 50, 60, 60)]).left, 0);
});
test('Empty cells of any kind get one value', () => assert.deepEqual([...heights([1, NaN, -32768, -3.4e38, 7, Infinity], -32768)], [1, ND, ND, ND, 7, ND]));
test('A part comes back whole from the middle of the file, and other programs can open it', { skip: !JSZip && 'jszip is not installed' }, async () => {
  const s = memory(), w = new Writer(s), a = crypto.getRandomValues(new Uint8Array(5000));
  assert.equal(await w.add('LiDAR/été 2022/a.tif', a), 'LiDAR/été 2022/a.tif'); assert.equal(await w.add('lidar/ÉTÉ 2022/A.tif', new Uint8Array([1])), 'lidar/ÉTÉ 2022/A (2).tif'); await w.add('slopewalk.json', '{"x":"' + 'y'.repeat(9000) + '"}', { squeeze: true }); await w.end();
  const file = s.blob(), z = await openZip(file); assert.ok(file.size < 7000);
  assert.deepEqual(new Uint8Array(await (await z.get('LiDAR/été 2022/a.tif')).arrayBuffer()), a); assert.equal(JSON.parse(await (await z.get('slopewalk.json')).text()).x.length, 9000);
  await assert.rejects(z.get('no.tif'), /missing/);
  const other = await JSZip.loadAsync(await file.arrayBuffer(), { checkCRC32: true }); assert.deepEqual(await other.file('LiDAR/été 2022/a.tif').async('uint8array'), a);
  // Packed again by another program: parts are then compressed, and still open
  const again = await openZip(new Blob([await other.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })])); assert.deepEqual(new Uint8Array(await (await again.get('LiDAR/été 2022/a.tif')).arrayBuffer()), a);
});
test('Beyond 4 GB: the list of contents keeps the right places', async () => {
  const s = memory(), w = new Writer(s), gap = 5e9; await w.add('a', 'first'); const head = s.blob(); w.at += gap; await w.add('b', 'second'); await w.end();
  const rest = new Blob(s.parts.slice(2)), size = head.size + gap + rest.size, file = { size, slice: (a, b = size) => { b = Math.min(b, size); const h = head.size, mid = Math.max(0, Math.min(b, h + gap) - Math.max(a, h)); return new Blob([head.slice(Math.min(a, h), Math.min(b, h)), new Uint8Array(mid), rest.slice(Math.max(0, a - h - gap), Math.max(0, b - h - gap))]); } };
  const z = await openZip(file); assert.equal(await (await z.get('b')).text(), 'second'); assert.equal(await (await z.get('a')).text(), 'first');
});
test('A file that was cut off says so', async () => {
  const s = memory(), w = new Writer(s); await w.add('a', 'x'.repeat(100)); await w.end(); const f = s.blob();
  await assert.rejects(openZip(f.slice(0, f.size - 30)), /not complete/); await assert.rejects(openZip(new Blob(['nonsense'])), /not complete/);
});
test('Names are safe on every system', () => assert.deepEqual([safe('a/b:c*'), safe(' ..x.. '), safe('???'), safe('')], ['a_b_c_', 'x', '_', 'LiDAR']));
test('A crop trims the tile to the area, for GeoTIFF and for text grids, and drops tiles outside', { skip: !GeoTIFF && 'geotiff is not installed' }, async () => {
  const lib = { GeoTIFF: { fromBlob: async b => GeoTIFF.fromArrayBuffer(await b.arrayBuffer()) }, rasterOf: async (img, f, win) => (await img.readRasters({ ...(win && { window: win }), interleave: false }))[0] };
  const src = () => grid(300, 280, (x, y) => 100 + x + y / 1000), ring = [[500010, 5599990], [500030, 5599990], [500030, 5599960], [500010, 5599960]], file = await geotiff(src());
  for (const job of [{ file }, { raster: src() }]) {
    const t = await makeTile({ ...job, rings: [ring], epsg: 2956 }, lib); assert.deepEqual([t.x0, t.y0, t.x1, t.y1, t.epsg], [500010, 5599960, 500030, 5599990, 2956]);
    const z = (await (await (await lib.GeoTIFF.fromBlob(t.blob)).getImage()).readRasters())[0]; assert.equal(z.length, 40 * 60); assert.equal(z[0], Math.fround(100 + 20 + 20 / 1000));
    assert.equal(await makeTile({ ...job, rings: [ring.map(([x, y]) => [x + 9000, y])], epsg: 2956 }, lib), null);
  }
});
test('A tile is inside, outside, or on the edge of an area with a hole', () => {
  const sq = (a, b, c, d) => [[a, b], [c, b], [c, d], [a, d]], r = [sq(0, 0, 100, 100), sq(40, 40, 60, 60)], at = (a, b, c, d) => place({ x0: a, y0: b, x1: c, y1: d }, r);
  assert.deepEqual([at(5, 5, 20, 20), at(200, 0, 210, 10), at(-5, 5, 5, 20), at(45, 45, 55, 55), at(35, 35, 45, 45), at(-10, -10, 200, 200), at(-20, 5, -5, 20), at(110, 110, 120, 120)], ['in', 'out', 'edge', 'out', 'edge', 'edge', 'out', 'out']);
});
