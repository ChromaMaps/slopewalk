// The overlap between neighbouring pipeline tiles is cut off, and lines still meet at the edge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipLine } from '../src/pipe-tiles.js';

const S = 4096, P = (...a) => a.map(([x, y]) => ({ x, y })), flat = r => r.map(l => l.map(p => [p.x, p.y]));
test('Lines inside a tile are unchanged', () => {
  const line = P([10, 10], [500, 900], [4000, 4096]);
  assert.deepEqual(flat(clipLine(line, S)), [[[10, 10], [500, 900], [4000, 4096]]]);
});
test('Two neighbouring tiles meet at their shared edge without overlap', () => {
  const left = clipLine(P([4000, 100], [4176, 188]), S), right = clipLine(P([-80, 108], [96, 196]), S);
  assert.deepEqual(flat(left), [[[4000, 100], [4096, 148]]]);
  assert.deepEqual(flat(right), [[[0, 148], [96, 196]]]);
});
test('A line in the margin only is dropped, and one along the edge is kept by one tile', () => {
  assert.deepEqual(clipLine(P([4100, 0], [4100, 4096]), S), []);
  assert.deepEqual(clipLine(P([4096, 0], [4096, 900]), S), []);
  assert.equal(clipLine(P([0, 0], [0, 900]), S).length, 1);
});
test('A line that leaves and returns becomes two', () => {
  assert.deepEqual(flat(clipLine(P([4000, 10], [4150, 10], [4150, 50], [4000, 50]), S)), [[[4000, 10], [4096, 10]], [[4096, 50], [4000, 50]]]);
});
