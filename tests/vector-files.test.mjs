import test from 'node:test';
import assert from 'node:assert/strict';
import { readShp, readDbf, shpFeatures, readDxf, groups } from '../src/vector-files.js';
import { shapefile, dxf } from '../src/export-core.js';

const pairs = (...a) => a.join('\n') + '\n', near = (a, b, d = 1e-6) => assert.ok(Math.abs(a - b) < d, `${a} is not ${b}`);
const drawing = (entities, blocks = '') => pairs(0, 'SECTION', 2, 'BLOCKS') + blocks + pairs(0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES') + entities + pairs(0, 'ENDSEC', 0, 'EOF');

test('A shapefile written by SlopeWalk reads back: holes, names, numbers and accents', async () => {
  const ring = Float64Array.from([0, 0, 0, 10, 10, 10, 10, 0, 0, 0]), hole = Float64Array.from([2, 2, 4, 2, 4, 4, 2, 4, 2, 2]);
  const f = shapefile('poly', [{ parts: [ring, hole], n: 'Rivière', v: '1.50', t: 'Slide' }], [{ name: 'Name', text: true, get: r => r.n }, { name: 'Num', get: r => r.v }, { name: 'Type', text: true, get: r => r.t }]);
  const [s] = shpFeatures(await readShp(await f.shp.arrayBuffer()), await readDbf(await f.dbf.arrayBuffer(), 'UTF-8'), 'x');
  assert.equal(s.name, 'Rivière'); assert.deepEqual(s.data, { Num: '1.5', 'Type (file)': 'Slide' }); assert.equal(s.geoms.length, 1); assert.equal(s.geoms[0].holes.length, 1); assert.deepEqual(s.geoms[0].xy[1], [0, 10]);
  await assert.rejects(readShp(new ArrayBuffer(200)), /not a shapefile/);
});
test('A DXF written by SlopeWalk reads back with its names', async () => {
  const { feats } = await readDxf(await dxf([{ name: 'Toe', folder: 'A', z: 5, geoms: [{ type: 'point', flat: [500000, 5600000] }] }, { name: 'Edge', folder: 'B', geoms: [{ type: 'line', flat: [1, 2, 3, 4] }] }]).text());
  assert.deepEqual(feats.map(f => [f.name, f.folder, f.geoms[0].type]), [['Toe', 'A', 'point'], ['Edge', 'B', 'line']]); assert.equal(feats[0].data.Elevation_m, '5');
});
test('DXF: arcs in a polyline, joined lines, contours, sheets, and what is left out', async () => {
  const { feats, left } = await readDxf(drawing(
    pairs(0, 'LWPOLYLINE', 8, 'P', 90, 2, 70, 0, 10, 0, 20, 0, 42, 1, 10, 10, 20, 0) + pairs(0, 'LINE', 8, 'L', 10, 0, 20, 0, 11, 1, 21, 0) + pairs(0, 'LINE', 8, 'L', 10, 1, 20, 0, 11, 2, 21, 5)
    + pairs(0, 'LWPOLYLINE', 8, 'C', 70, 1, 38, 512, 10, 0, 20, 0, 10, 9, 20, 0, 10, 5, 20, 5) + pairs(0, 'LINE', 67, 1, 8, 'SHEET', 10, 0, 20, 0, 11, 1, 21, 1) + pairs(0, 'HATCH', 8, 'H')));
  assert.deepEqual(feats.map(f => f.folder), ['P', 'L', 'C']); assert.deepEqual(left, ['hatches (1)']);
  for (const [x, y] of feats[0].geoms[0].xy) near(Math.hypot(x - 5, y), 5); near(Math.min(...feats[0].geoms[0].xy.map(p => p[1])), -5, .02);
  assert.deepEqual(feats[1].geoms[0].xy, [[0, 0], [1, 0], [2, 5]]); assert.equal(feats[2].geoms[0].type, 'line'); assert.equal(feats[2].data.Elevation_m, '512');
});
test('DXF: a block used once is drawn in place, a symbol becomes a point with its text', async () => {
  const b = pairs(0, 'BLOCK', 2, 'PAD', 10, 0, 20, 0, 0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 1, 21, 0, 0, 'ENDBLK', 0, 'BLOCK', 2, 'WELL', 10, 0, 20, 0, 0, 'CIRCLE', 8, '0', 10, 0, 20, 0, 40, 2, 0, 'ENDBLK');
  const { feats } = await readDxf(drawing(pairs(0, 'INSERT', 8, 'S', 2, 'PAD', 10, 100, 20, 50, 41, 2, 50, 90) + pairs(0, 'INSERT', 8, 'W', 66, 1, 2, 'WELL', 10, 7, 20, 8, 0, 'ATTRIB', 2, 'NAME', 1, 'BH-1', 0, 'SEQEND'), b));
  const [p, q] = feats[0].geoms[0].xy; near(p[0], 100); near(p[1], 50); near(q[0], 100); near(q[1], 52); assert.equal(feats[0].folder, 'S');
  assert.deepEqual([feats[1].name, feats[1].geoms[0].type, feats[1].data.Symbol], ['BH-1', 'point', 'WELL']);
});
test('DXF: plain words for binary, empty and other files', async () => {
  await assert.rejects(readDxf('AutoCAD Binary DXF\r\n'), /binary DXF/); await assert.rejects(readDxf('hello\nworld\n'), /not a DXF/); await assert.rejects(readDxf(drawing('')), /nothing is drawn/);
});
test('The files of a shapefile are found by name, and points, lines and polygons of one export are one layer', () => {
  const g = groups(['a_points.shp', 'a_points.DBF', 'a_lines.shp', 'roads.shp', 'roads.prj', 'x.dxf'].map(name => ({ name })));
  assert.deepEqual(g.map(k => [k.name, k.parts.length]), [['a.shp', 2], ['roads.shp', 1], ['x.dxf', 1]]); assert.equal(g[0].parts[0].dbf.name, 'a_points.DBF'); assert.equal(g[1].parts[0].prj.name, 'roads.prj');
});
