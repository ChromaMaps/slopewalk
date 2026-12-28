// A frozen 3D view: from the picture to the ground, and back in another view.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toPicture, toGround, hidden, anchor, follow, spread, bearing, lookFrom, sheetOf, pictureOf, tidy, PAPERS, MARGINS } from '../src/figure-geom.js';
import { LOOK } from '../src/marks.js';

// A camera at E, N, z that looks at a point, 50 degrees high, on a 3:2 picture
function shot(E, N, z, e, n, h, vex = 1) {
  const o = [500000, 5600000, 300, vex], S = (a, b, c) => [a - o[0], (c - o[2]) * vex, o[1] - b], p = S(E, N, z), t = S(e, n, h), unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const k = unit(p.map((v, i) => v - t[i])), x = unit(cross([0, 1, 0], k)), y = cross(k, x), f = 1 / Math.tan(25 * Math.PI / 180);
  return { o, W: [...x, 0, ...y, 0, ...k, 0, ...p, 1], V: [x[0], y[0], k[0], 0, x[1], y[1], k[1], 0, x[2], y[2], k[2], 0, -dot(x, p), -dot(y, p), -dot(k, p), 1], P: [f / 1.5, 0, 0, 0, 0, f, 0, 0, 0, 0, -1.0001, -1, 0, 0, -.2, 0] };
}
const hill = (E, N) => 300 + 20 * Math.exp(-(((E - 500000) / 40) ** 2 + ((N - 5600000) / 40) ** 2));       // one round hill, 20 m high
const near = (a, b, d, t) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < d, `${t}: ${a} against ${b}`));
const mark = (t, pts, more) => ({ t, c: '#ffc53d', ...LOOK, pts, ...more });

test('A spot on the picture and its ground point belong together, also with stretched heights', () => {
  for (const vex of [1, 2]) { const s = shot(500000, 5599800, 380, 500000, 5600000, 310, vex); for (const p of [[.5, .5], [.3, .6], [.7, .45]]) { const g = toGround(s, p, hill); near([g[2]], [hill(g[0], g[1])], .05, 'On the ground'); near(toPicture(s, g), p, .001, 'Back on the picture'); } }
  const s = shot(500000, 5599800, 380, 500000, 5600000, 310); assert.equal(toGround(s, [.5, .02], hill), null, 'The sky has no ground'); assert.equal(toPicture(s, [500000, 5599000, 380]), null, 'Behind the camera');
  near([bearing(s)], [0], .01, 'Looks north'); near([bearing(shot(500200, 5600000, 380, 500000, 5600000, 310))], [270], .01, 'Looks west'); near(lookFrom(s), [500000, 5599800, 380], .001, 'Where from');
});
test('Ground behind the hill is hidden, ground in front of it is not', () => {
  const s = shot(500000, 5599850, 306, 500000, 5600000, 310); assert.equal(hidden(s, [500000, 5600150, 300], hill), true); assert.equal(hidden(s, [500000, 5599950, hill(500000, 5599950)], hill), false);
});
test('Marks stay on their ground in another view; labels keep their distance; what is out of view is kept', () => {
  const a = shot(500000, 5599800, 380, 500000, 5600000, 310), b = shot(500180, 5599900, 390, 500000, 5600000, 310), tip = [.45, .55], label = [.6, .2];
  const l = [mark('call', [tip, label], { text: 'Toe' }), mark('box', [[.4, .4], [.5, .5]]), mark('text', [[.5, .03]], { text: 'Sky' }), mark('blur', [[0, 0], [.1, .1]])], ties = anchor(l, a, hill), r = follow(ties, b, hill);
  assert.equal(r.marks.length, 4); const g = toGround(a, tip, hill), [t, q] = r.marks[0].pts; near(t, toPicture(b, g), 1e-6, 'Tip'); near([q[0] - t[0], q[1] - t[1]], [.15, -.35], 1e-9, 'Label'); assert.equal(r.marks[0].text, 'Toe');
  const [c, d] = r.marks[1].pts; near([d[0] - c[0], d[1] - c[1]], [.1, .1], 1e-9, 'A box keeps its size'); assert.deepEqual(r.marks[2], l[2]); assert.deepEqual(r.marks[3], l[3]);
  const back = follow(ties, shot(500000, 5599800, 380, 500000, 5599000, 310), hill); assert.equal(back.away.length, 2); assert.equal(follow([...back.marks, ...back.away], a, hill).marks.length, 4, 'And it comes back');
});
test('On the 2D map everything but labels grows with the ground', () => {
  const a = { F: [500000, 5600400, 600, 400] }, b = { F: [500100, 5600300, 300, 200] }, ties = anchor([mark('oval', [[.4, .4], [.6, .6]]), mark('call', [[.5, .5], [.6, .3]], { text: 'Toe' })], a), { marks } = follow(ties, b);
  near(marks[0].pts.flat(), [.4666667, .3, .8666667, .7], 1e-5, 'Twice as large'); near(marks[1].pts.flat(), [.6666667, .5, .7666667, .3], 1e-5, 'The label keeps its distance'); near(toGround(b, [.5, .5]), [500250, 5600200, 0], 1e-6, 'Middle');
});
test('Names do not cover each other or a symbol', () => {
  const l = Array.from({ length: 14 }, (_, i) => ({ x: 400 + (i % 5) * 34, y: 300 + Math.floor(i / 5) * 30, w: 60 })), r = 8, h = 18, p = spread(l, 1000, 700, r, h), B = p.map(([x, y]) => [x - 30, y - 9, 60, 18]), over = (a, b) => a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
  B.forEach((b, i) => { l.forEach(s => assert.ok(!over(b, [s.x - r, s.y - r, 2 * r, 2 * r]), 'Clear of the symbols')); B.slice(i + 1).forEach(c => assert.ok(!over(b, c), 'Clear of the other names')); });
});

test('A figure fits its paper, and a frame of its own stays inside it', () => {
  assert.deepEqual(pictureOf(), [744, 476]); assert.equal(sheetOf({ paper: 'x' }).W, 792); assert.deepEqual(pictureOf({ paper: 'letter-l', m: 24, w: 5000, h: 10 }), [744, 150]);
  for (const paper in PAPERS) for (const m of MARGINS) { const s = sheetOf({ paper, m }), [w, h] = pictureOf({ paper, m }); assert.ok(w > 400 && h > 300 && s.F.y + h + 88 + m === s.H); }
});
test('Only whole figures come out of a package', () => {
  const at = { flat: true, lat: 50, lon: -111, epsg: 26912, S: 2000, credits: ['a', 5], legend: [['line', '#fff', 'x'], 'no'] }, f = { title: 'Map', marks: [], at, shot: { F: [1, 2, 3, 4], epsg: 26912 }, t: 5, page: { paper: 'evil', m: 1 }, extra: 1 }, g = tidy(f);
  assert.deepEqual([g.title, g.t, g.page.paper, g.page.m, g.at.credits, g.at.legend.length, g.extra], ['Map', 5, 'letter-l', 24, ['a'], 1, undefined]);
  for (const bad of [null, 5, {}, { ...f, marks: 1 }, { ...f, shot: null }, { ...f, shot: { F: [1, 2, 'x', 4], epsg: 1 } }, { ...f, at: { ...at, S: 0 } }, { ...f, at: { ...at, flat: false } }]) assert.equal(tidy(bad), null);
  assert.equal(tidy({ kind: 'photo', marks: [], at: { lat: null, lon: null }, facts: [['Taken', 'x'], 1] }).facts.length, 1);
});
