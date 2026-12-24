// Split, combine and crop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitLine, splitArea, joinAreas, joinLines, cropLine, cropShapes, size } from '../src/shape-ops.js';

const poly = (lonlat, holes) => ({ type: 'poly', lonlat, ...(holes && { holes }) });
const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const ringArea = r => Math.abs(r.reduce((n, p, i) => { const q = r[(i + 1) % r.length], o = r[0]; return n + (p[0] - o[0]) * (q[1] - o[1]) - (q[0] - o[0]) * (p[1] - o[1]); }, 0) / 2);
const area = gs => gs.reduce((n, g) => n + ringArea(g.lonlat) - (g.holes || []).reduce((m, h) => m + ringArea(h), 0), 0);
const close = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);
const at = (x, y) => p => [-111 + (p[0] + x) / 1000, 56 + (p[1] + y) / 1000];

test('A line is cut where the cut crosses it, and the pieces share that corner', () => {
  assert.deepEqual(splitLine([[0, 0], [10, 0], [10, 10]], [[4, -1], [4, 1]]), [[[0, 0], [4, 0]], [[4, 0], [10, 0], [10, 10]]]);
  assert.equal(splitLine([[0, 0], [10, 0]], [[4, 1], [4, 2]]).length, 1, 'A cut that misses changes nothing');
  assert.equal(splitLine([[0, 0], [5, 0], [10, 0]], [[5, -1], [5, 1]]).length, 2, 'Through a corner');
  assert.equal(splitLine([[0, 0], [10, 0]], [[2, -1], [2, 1], [6, 1], [6, -1]]).length, 3);
});
test('An area is cut in two without losing any of it, and combines back into one without a gap', () => {
  const g = poly(box(0, 0, 10, 10).map(at(0, 0))), parts = splitArea(g, [[-3, 4], [5, 5.3], [13, 6]].map(at(0, 0)));
  assert.equal(parts.length, 2); close(area(parts), area([g]), 1e-15);
  const back = joinAreas(parts); assert.equal(back.length, 1); assert.equal(back[0].holes, undefined); close(area(back), area([g]), 1e-15);
});
test('A cut that ends inside an area, or follows its edge, changes nothing', () => {
  const g = poly(box(0, 0, 10, 10));
  assert.equal(splitArea(g, [[-3, 4], [5, 5]])[0], g);
  assert.equal(splitArea(g, [[2, 4], [5, 5]])[0], g);
  assert.equal(splitArea(g, [[-3, 0], [13, 0]])[0], g);
  assert.equal(splitArea(g, [[-3, -4], [13, -4]])[0], g);
});
test('A cut through a hole makes two areas without a hole; beside it the hole stays', () => {
  const g = poly(box(0, 0, 10, 10), [box(4, 4, 6, 6)]);
  const a = splitArea(g, [[-1, 5], [11, 5]]); assert.equal(a.length, 2); assert.ok(a.every(p => !p.holes)); close(area(a), 96);
  const b = splitArea(g, [[-1, 2], [11, 2]]); assert.equal(b.length, 2); assert.equal(b.filter(p => p.holes).length, 1); close(area(b), 96);
  assert.equal(splitArea(g, [[-1, 5], [5, 5]])[0], g, 'It ends in the hole');
});
test('A cut through corners, one with bends, and one that crosses itself', () => {
  const g = poly(box(0, 0, 10, 10));
  const a = splitArea(g, [[0, 0], [10, 10]]); assert.equal(a.length, 2); close(area(a), 100);
  const b = splitArea(g, [[3, -1], [3, 5], [7, 5], [7, -1]]); assert.equal(b.length, 2); close(area(b), 100);
  const c = splitArea(g, [[-1, 5], [8, 5], [8, 8], [5, 8], [5, -1]]); assert.equal(c.length, 3); close(area(c), 100);
});
test('Lines that touch become one, turned round where needed; the others stay apart', () => {
  assert.deepEqual(joinLines([[[0, 0], [1, 0]], [[2, 0], [1, 0]]]), [[[0, 0], [1, 0], [2, 0]]]);
  assert.deepEqual(joinLines([[[0, 0], [1, 0]], [[5, 0], [6, 0]], [[1, 0], [5, 0]]]), [[[0, 0], [1, 0], [5, 0], [6, 0]]]);
  assert.equal(joinLines([[[0, 0], [1, 0]], [[3, 0], [4, 0]]]).length, 2);
});
test('Areas that overlap become one; areas apart stay two parts', () => {
  const one = joinAreas([poly(box(0, 0, 4, 4)), poly(box(2, 2, 6, 6))]); assert.equal(one.length, 1); close(area(one), 28);
  assert.equal(joinAreas([poly(box(0, 0, 1, 1)), poly(box(3, 3, 4, 4))]).length, 2);
});
test('Crop keeps what is inside, and leaves alone what needs no cut', () => {
  const crop = poly(box(0, 0, 10, 10));
  assert.deepEqual(cropLine([[-5, 5], [15, 5]], [box(0, 0, 10, 10)]), [[[0, 5], [10, 5]]]);
  assert.deepEqual(cropLine([[-5, 5], [5, 5], [5, 15], [7, 15], [7, 5]], [box(0, 0, 10, 10)]), [[[0, 5], [5, 5], [5, 10]], [[7, 10], [7, 5]]]);
  const keep = [{ type: 'line', lonlat: [[1, 1], [2, 2]] }, poly(box(3, 3, 4, 4)), { type: 'point', lonlat: [[5, 5]] }]; assert.equal(cropShapes(keep, crop), keep);
  assert.deepEqual(cropShapes([{ type: 'point', lonlat: [[50, 5]] }, { type: 'line', lonlat: [[20, 1], [22, 2]] }], crop), []);
  const cut = cropShapes([poly(box(5, 5, 15, 15))], crop); close(area(cut), 25);
  assert.equal(cropShapes([poly(box(-5, -5, 15, 15), [box(4, 4, 6, 6)])], crop)[0].holes.length, 1);
});
test('Random cuts keep the whole of an area, and it combines back', () => {
  let x = 7; const r = () => (x = x * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 300; i++) {
    const star = Array.from({ length: 12 }, (_, k) => { const a = k * Math.PI / 6, d = 3 + 6 * r(); return [d * Math.cos(a), d * Math.sin(a)]; }).map(at(0, 0)), g = poly([...star, star[0]], i % 2 ? [box(-1, -1, 1, 1).map(at(0, 0))] : undefined);
    const cut = Array.from({ length: 2 + Math.floor(r() * 5) }, () => [r() * 24 - 12, r() * 24 - 12]).map(at(0, 0)), parts = splitArea(g, cut);
    close(area(parts), area([g]), 1e-13);
    if (parts.length > 1) { const back = joinAreas(parts); assert.equal(back.length, 1, `Cut ${i}`); close(area(back), area([g]), 1e-13); }
  }
});
test('Sizes are in metres', () => {
  close(size([[-111, 56], [-111, 56.001]]), 111.2, .1);
  close(size([[-111, 56], [-111, 56.001], [-110.999, 56.001], [-110.999, 56]], true) / 1000, 6.914, .01);
});
