// Patrol routes: pieces join into one line, whatever their order, direction and small gaps; bends are rounded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainRoute, flightLine } from '../src/patrol.js';

const length = p => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
test('Pieces in any order and direction become one line', () => {
  const r = chainRoute([[[2000, 0], [1000, 0]], [[0, 0], [1000, 0]], [[2000, 5], [2000, 3000]]]);
  assert.ok(Math.abs(length(r) - 5000) < 10, `${length(r)} m`);
  assert.deepEqual([r[0], r.at(-1)].map(String).sort(), ['0,0', '2000,3000']);
});
test('The route follows the main line past side branches', () => {
  const r = chainRoute([[[0, 0], [5000, 0]], [[5000, 0], [9000, 0]], [[5000, 0], [5000, 700]]]);
  assert.ok(r.every(p => p[1] === 0)); assert.equal(length(r), 9000);
});
test('A gap at a station is crossed, and a separate line far away is left out', () => {
  const r = chainRoute([[[0, 0], [4000, 0]], [[4800, 0], [9000, 0]], [[0, 50000], [90000, 50000]]], [10, 10]);
  assert.equal(length(r), 9000);
  assert.equal(length(chainRoute([[[0, 0], [4000, 0]], [[4800, 0], [9000, 0]], [[0, 50000], [90000, 50000]]], [10, 49000])), 90000);
});
test('No pieces give no route', () => { assert.deepEqual(chainRoute([]), []); assert.equal(flightLine([]), null); });
test('A flight line keeps its ends and straights, and rounds a right angle within 60 m of it', () => {
  const f = flightLine([[0, 0], [3000, 0], [3000, 3000]]);
  const near = (x, y) => Math.min(...Array.from(f.x, (v, i) => Math.hypot(v - x, f.y[i] - y)));
  assert.ok(near(0, 0) < 0.01 && near(3000, 3000) < 0.01 && near(1500, 0) < 6);
  assert.ok(near(3000, 0) > 10 && near(3000, 0) < 60, `${near(3000, 0)} m from the corner`);
  assert.ok(Array.from(f.y).every((y, i) => f.x[i] > 2800 || Math.abs(y) < 0.01));
  let turn = 0;
  for (let i = 2; i < f.x.length; i++) turn = Math.max(turn, Math.abs(Math.atan2(f.y[i] - f.y[i - 1], f.x[i] - f.x[i - 1]) - Math.atan2(f.y[i - 1] - f.y[i - 2], f.x[i - 1] - f.x[i - 2])));
  assert.ok(turn < 0.2, `${turn.toFixed(2)} rad in one step`);
});
