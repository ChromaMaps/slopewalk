// Which NRCan tiles reach into an area, tested here because one search now serves many areas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { touches } from '../src/hrdem.js';

// A leaning tile: its bounding box is larger than the tile itself
const tile = { bbox: [0, 0, 10, 10], geometry: { type: 'Polygon', coordinates: [[[5, 0], [10, 5], [5, 10], [0, 5], [5, 0]]] } };
test('An area inside the tile, or around it, touches it', () => {
  assert.equal(touches(tile, [4, 4, 5, 5]), true);
  assert.equal(touches(tile, [-5, -5, 15, 15]), true);
});
test('An area that only a side or a corner of the tile reaches touches it', () => {
  assert.equal(touches(tile, [0.5, 0.5, 3, 3]), true);
  assert.equal(touches(tile, [4.9, -1, 5.1, 0.05]), true);
});
test('An area in an empty corner of the bounding box, or far away, does not', () => {
  assert.equal(touches(tile, [0.5, 0.5, 1.5, 1.5]), false);
  assert.equal(touches(tile, [20, 20, 21, 21]), false);
});
test('Without an outline the bounding box decides', () => {
  assert.equal(touches({ bbox: [0, 0, 10, 10] }, [0.5, 0.5, 1.5, 1.5]), true);
});
