// Sections as figures: where things are along the line, how deep holes go, and what fits on the paper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { along, heightOn, depthOf, plot, crossingsOf, drawSection } from '../src/figure-section.js';
import { toPicture, toGround, tidy } from '../src/figure-geom.js';

const s = { a: [1000, 2000], b: [1300, 2400], len: 500, epsg: 26912, z: Array.from({ length: 101 }, (_, i) => 300 + i / 2), old: null, pub: null, S: null, vex: null, reach: 25, plan: true, letter: 'A' };
const near = (a, b, e = 1e-6) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < e, `${a} and ${b}`));
test('A place is so far along the line and so far beside it, right of the walk positive', () => { near(along(s, 1300, 2400), [500, 0]); near(along(s, 1150 + 8, 2200 - 6), [250, 10]); near([heightOn(s, 250), heightOn(s, 2.5)], [325, 300.25]); assert.ok(Number.isNaN(heightOn(s, 501))); assert.ok(Number.isNaN(heightOn({ ...s, z: [1, null, null] }, 400))); });
test('The depth of a hole comes from its table, in metres', () => {
  assert.equal(depthOf({ Name: 'BH', 'Depth (m)': '24.5' }), 24.5); assert.equal(depthOf({ 'Total depth': '1,000.5' }), 1000.5); assert.ok(Math.abs(depthOf({ 'Hole Depth (ft)': '100' }) - 30.48) < 1e-9); assert.equal(depthOf({ TD: 12 }), 12);
  for (const no of [{}, null, { 'Depth to water': 3 }, { 'Depth of cover': 1.2 }, { 'Water depth': 2 }, { Depth: 'unknown' }, { Depth: -4 }]) assert.ok(Number.isNaN(depthOf(no)));
});
test('Everything fits on the paper, to scale, and a spot on it is a place on the ground', () => {
  for (const size of [[744, 476], [564, 656], [300, 200]]) for (const vex of [null, 1, 10]) for (const plan of [true, false]) {
    const p = plot({ ...s, vex, plan }, size, [{ d: 100, z: 310, depth: 40 }]); assert.ok(p.x >= 40 && p.x + p.w <= size[0] - 40 && p.y > 0 && p.y + p.h < size[1], JSON.stringify([size, vex, p.y, p.h])); assert.ok(Math.abs(p.w - s.len / (p.S * .0254 / 72)) < 1e-6); assert.ok(p.lo <= 270 && p.hi >= 350); assert.ok(p.tall.includes(p.vex) && p.scales.includes(p.S));
    const q = toPicture(p.shot, [1150, 2200, 325]); near([q[0] * size[0], q[1] * size[1]], [p.X(250), p.Y(325)]); near(toGround(p.shot, q), [1150, 2200, 325], 1e-6);
  }
});
test('Lines that cross the section are found once, and lines beside it are not', () => { const c = crossingsOf(s, [{ name: 'P', color: '#111111', pts: [[1190, 2170], [1110, 2230], [1100, 2240]] }, { name: 'Far', color: '#111111', pts: [[0, 0], [10, 0]] }, { name: 'Beside', color: '#111111', pts: [[1010, 2000], [1310, 2400]] }]); assert.equal(c.length, 1); near([c[0].d], [250]); });
test('It draws with gaps, an older surface and public heights', () => {
  let n = 0; const D = Object.fromEntries(['rect', 'poly', 'circle', 'text'].map(k => [k, (...a) => { n++; assert.ok(!JSON.stringify(a).includes('null'), `${k} ${JSON.stringify(a).slice(0, 200)}`); }])), z = s.z.map((v, i) => i > 40 && i < 50 ? null : v), t = { ...s, z, old: z.map(v => v && v - 2), pub: z.map((_, i) => +(i > 80)) }, holes = [{ d: 100, o: -4, z: 310, depth: 20 }, { d: 200, o: 0, z: 320, depth: NaN }]; drawSection(D, t, plot(t, [744, 476], holes), [744, 476], { holes, crossings: [{ d: 60, name: 'P', color: '#ff0000' }] }); assert.ok(n > 40);
});
test('A section comes out of a package whole or not at all', () => {
  const shot = plot(s, [744, 476]).shot, f = { kind: 'sec', marks: [], shot, sec: { ...s, strip: { key: 'k', url: 'data:image/jpeg;base64,AAAA' } }, at: { sec: true, lat: 50, lon: -111, epsg: 26912, S: 2000, credits: [] }, t: 1 }, g = tidy(f);
  assert.equal(g.kind, 'sec'); assert.equal(g.sec.z.length, 101); assert.equal(g.sec.strip.url.length, 27); assert.equal(tidy({ ...f, sec: { ...f.sec, strip: { key: 'k', url: 'https://example.com/x.jpg' } } }).sec.strip, null); assert.equal(tidy({ ...f, sec: { ...f.sec, letter: '<b>' } }).sec.letter, 'A');
  for (const bad of [{ ...f, sec: null }, { ...f, sec: { ...s, z: ['x', 1] } }, { ...f, sec: { ...s, old: [1] } }, { ...f, shot: { X: {} } }]) assert.equal(tidy(bad), null);
});
