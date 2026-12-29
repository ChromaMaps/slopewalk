// The files of a pipe profile: which is which, where they lie along the pipe, and what they say about each other. All numbers are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRows, readBook, makePipe, pathOf, chain, steps, zoneOf } from '../src/figure-pipe.js';
import { pathAt, pathPoint, toPicture, toGround, tidy } from '../src/figure-geom.js';
import { along, plot, drawSection, crossingsOf, check, bestBase, pipeTop, topAt } from '../src/figure-section.js';

const near = (a, b, e = 1e-6) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < e, `${a} and ${b}`)), how = { utm: (lat, lon) => [lon * 10, lat * 10], project: (p, zone) => zone === 26911 ? [p[0] + 1, p[1]] : p };
const bent = [[0, 0], [100, 0], [100, 100]], line = Array.from({ length: 201 }, (_, i) => ({ E: Math.min(i, 100), N: Math.max(0, i - 100), z: 298 }));
const cover = (gs = 300) => Array.from({ length: 9 }, (_, i) => ({ E: Math.min(20 * (i + 1), 100), N: Math.max(0, 20 * (i + 1) - 100), z: gs + .01 * i, doc: 2 }));
const made = (o = {}) => { const s = makePipe({ line: { pts: line }, cover: { name: 'c', pts: cover(o.gs) } }), n = 201; return { ...s, epsg: 26912, z: Array(n).fill(300), old: null, pub: null, S: null, vex: null, reach: 25, plan: true, letter: 'A', low: 0, pipe: { z: steps(s.heights, s.len, n), ref: 'centre', dia: 0, name: 'l' }, ...o.s }; };

test('A centreline and a cover survey are known by their columns', () => {
  const a = readRows([['\uFEFFLATITUDE', ' LONGITUDE', 'ELEVATION', 'ABSOLUTE DISTANCE'], ['50.1', '-111.2', '640.5', '0'], ['50.2', '-111.2', '641', '1'], ['', '', '', '']], 'a.csv', how); assert.deepEqual([a.kind, a.n], ['line', 2]); near([a.lines.get('')[0].E, a.lines.get('')[0].N, a.lines.get('')[0].z], [-1112, 501, 640.5]);
  const b = readRows([['Latitude', 'Longitude', 'Pipe_ELE (Lidar - DOC) m', 'DOC_Meters', 'Depth (Survey - DOC) m', 'Line', 'Elevation__Meters', 'ELEVATION'], [50, -111, 638, 2, 637, 'A', 639, 640], [50, -111.1, 638, 1.5, 637, 'B', 639, 639.5], [50, -111.2, 638, '', 637, 'B', 639, 639.5]], 'b.csv', how); assert.equal(b.kind, 'cover'); assert.deepEqual([...b.lines.keys()], ['A', 'B']); assert.deepEqual(b.heights, ['ELEVATION', 'Elevation__Meters']); assert.deepEqual(b.lines.get('A')[0].h, [640, 639]); assert.equal(b.lines.get('A')[0].doc, 2); assert.equal(b.lines.get('B').length, 1, 'A row without cover is left out');
  const c = readRows([['A title'], ['Easting', 'Northing', 'Depth of cover (ft)'], [5, 6, 10], [6, 6, 10]], 'UTM 11 NAD 83.csv', how); near([c.lines.get('')[0].E, c.lines.get('')[0].doc], [6, 3.048]); assert.equal(c.heights.length, 0);
  assert.deepEqual(['a_UTM_NAD83_Z12_R2', 'DoC UTM 11 NAD 83', 'plain 12', 'Zone 40'].map(zoneOf), [26912, 26911, 0, 0]); assert.throws(() => readRows([['Name', 'Depth'], ['a', 1]], 'x.csv', how), /coordinates/); assert.throws(() => readRows([['X', 'Y'], [1, 2], [3, 4]], 'x.csv', how), /height/);
});
test('A workbook with a line on each sheet gives every line', () => { const t = z => [['X', 'Y', 'ELEVATION'], [1, 2, z], [2, 2, z]], r = readBook({ rows: t(1), sheets: [{ name: 'Notes', rows: [['a']] }, { name: 'North', rows: t(1) }, { name: 'South', rows: t(5) }] }, 'a.xlsx', how); assert.deepEqual([...r.lines.keys()], ['North', 'South']); assert.equal(r.n, 4); assert.equal(r.lines.get('South')[0].z, 5); assert.throws(() => readBook({ rows: [], sheets: [{ name: 'a', rows: [['a']] }, { name: 'b', rows: [] }] }, 'a.xlsx', how)); });
test('A place is so far along a bent pipe, and back', () => {
  const p = pathOf(bent); near(p.flat(), [0, 0, 0, 100, 0, 100, 100, 100, 200]); near(pathAt(p, 50, -3), [50, 3]); near(pathAt(p, 104, 60), [160, 4]); near(pathAt(p, -10, 0), [-10, 0]); near(pathPoint(p, 150), [100, 50]); near(pathPoint(p, 230), [100, 130]); near(along({ p }, 100, 50), [150, 0]);
  assert.equal(pathOf(line.map(q => [q.E, q.N])).length, 3, 'Only the bend stays'); assert.deepEqual(chain([[40, 0], [0, 0], [100, 0], [20, 0]]).map(q => q[0]).join(), [100, 40, 20, 0].join()); assert.equal(pathOf([[1, 1], [1, 1]]), null);
});
test('Heights at even steps, and none across a wide gap', () => { near(steps([[0, 10], [10, 20]], 10, 3), [10, 15, 20]); assert.deepEqual(steps([[0, 10], [10, 10], [90, 10], [100, 10]], 100, 5), [10, null, null, null, 10]); assert.deepEqual(steps([[50, 1]], 100, 2), [null, null]); });
test('The files are held against each other, and the best way to read the survey is the first choice', () => {
  const s = made(), c = check(s); near([c.diff.lidar, c.diff.survey, c.diff.pipe], [0, .04, 2.04]); assert.equal(bestBase(s), 'lidar'); assert.ok(c.notes.some(t => /Least cover under the LiDAR ground: 2.0 m/.test(t)));
  const p = made({ gs: 298 }); assert.ok(check({ ...p, cover: { ...p.cover, base: 'survey' } }).notes.some(t => /match the pipe/.test(t)), 'Cover would come off twice'); near([topAt(p, p.cover.pts[0], 'survey'), topAt(p, p.cover.pts[0], 'pipe')], [296, 298]);
  near([pipeTop({ ...s, pipe: { ...s.pipe, dia: .4 } })[5]], [298.2]); near([pipeTop({ ...s, pipe: { ...s.pipe, dia: .4, ref: 'top' } })[5]], [298]); const only = { ...s, pipe: { ...s.pipe, z: null } }; near([pipeTop(only)[100]], [298]); assert.equal(pipeTop(only)[0], null, 'Nothing before the first point of the survey');
  assert.ok(check({ ...s, z: Array(201).fill(297) }).notes.some(t => /above the LiDAR ground along 200 m/.test(t))); const far = makePipe({ line: { pts: line }, cover: { name: 'c', pts: cover().map(q => ({ ...q, E: q.E + 12, N: q.N - 12 })) } }); assert.ok(check({ ...s, ...far, cover: { ...far.cover, base: 'lidar' } }).notes.some(t => /beside the centreline/.test(t)));
});
test('It fits on the paper, follows the bend and draws; the line of the pipe is no crossing', () => {
  const s = made({ s: { low: 3 } }), size = [744, 476], P = plot(s, size, []), q = toPicture(P.shot, [100, 50, 299]); near([q[0] * size[0], q[1] * size[1]], [P.X(150), P.Y(299)]); near(toGround(P.shot, q), [100, 50, 299]); assert.ok(P.lo < 298 && P.hi > 300);
  const words = [], D = Object.fromEntries(['rect', 'poly', 'circle', 'text'].map(k => [k, (...a) => { assert.ok(!/null|NaN/.test(JSON.stringify(a)), k); if (k === 'text') words.push(a[2]); }])); for (const base of ['lidar', 'survey', 'pipe']) for (const dia of [0, .9]) drawSection(D, { ...s, cover: { ...s.cover, base }, pipe: { ...s.pipe, dia } }, P, size, {}); for (const w of ['Distance along the pipe, m', 'Pipe, 3D centreline', 'Ground by the survey', 'Cover under 3 m', 'Map bent to follow the pipe']) assert.ok(words.includes(w), w);
  const c = crossingsOf(s, [{ name: 'Itself', color: '#111111', pts: [[0, .2], [99.8, -.2], [100.2, 100]] }, { name: 'Road', color: '#111111', pts: [[60, -10], [60, 10]] }]); assert.deepEqual(c.map(v => v.name), ['Road']); near([c[0].d], [60]);
  const f = { kind: 'sec', marks: [], shot: P.shot, sec: { ...s, strip: null }, at: { sec: true, lat: 50, lon: -111, epsg: 26912, S: 2000, credits: [] }, t: 1 }, g = tidy(f); assert.equal(g.sec.p.length, 3); assert.equal(g.shot.X.p.length, 3); assert.equal(g.sec.cover.pts.length, 9); assert.equal(g.sec.pipe.z.length, 201); assert.equal(g.sec.low, 3);
  for (const bad of [{ p: [[0, 0, 0], [1, 1, 0]] }, { p: 'x' }, { pipe: { z: [1] } }, { cover: { pts: [{ d: 'x', doc: 1 }] } }]) assert.equal(tidy({ ...f, sec: { ...f.sec, ...bad } }), null);
});
