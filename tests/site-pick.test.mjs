// Identify on loaded KMZ / CSV features.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sitesAt, lineDistance } from '../src/site-pick.js';

const site = (name, type, pts, more = {}) => {
  const x = pts.map(p => p[0]), y = pts.map(p => p[1]);
  return { name, box: [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)], geoms: [{ type, pts, lonlat: pts, ...more }] };
};
const names = (...a) => sitesAt(...a, [a[1], a[2]], [0, 0, 0, 0]).map(h => h.s.name);
const area = site('area', 'poly', [[0, 0], [100, 0], [100, 100], [0, 100]], { holes: [[[60, 60], [80, 60], [80, 80], [60, 80]]] });
test('Distance to a line, a point and a zero-length segment', () => {
  assert.equal(lineDistance(5, 3, [[0, 0], [10, 0]]), 3);
  assert.equal(lineDistance(13, 4, [[0, 0], [10, 0]]), 5);
  assert.equal(lineDistance(3, 4, [[0, 0]]), 5);
  assert.equal(lineDistance(3, 4, [[0, 0], [0, 0]]), 5);
});
test('Lines and points come before the polygon around them, nearest first', () => {
  const sites = [area, site('far', 'line', [[0, 54], [100, 54]]), site('near', 'line', [[0, 51], [100, 51]]), site('away', 'point', [[20, 20]])];
  assert.deepEqual(names(sites, 50, 50, 5), ['near', 'far', 'area']);
});
test('A polygon is hit inside and on its last edge, not in its hole or outside', () => {
  assert.deepEqual(names([area], 30, 30, 1), ['area']);
  assert.deepEqual(names([area], -1, 50, 2), ['area']);
  assert.deepEqual(names([area], 70, 70, 1), []);
  assert.deepEqual(names([area], 120, 50, 5), []);
});
