// The PDF of the Map Maker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pdf, pdfPen, layout, PAGES, textW, fit, wrap, nice } from '../src/geopdf.js';

test('The parts of the file are where its index says, and the map has its place in the world', async () => {
  const p = layout('letter', true), d = new Pdf('Tëst (1)'), pen = pdfPen(d.ops, p.H); d.image(new Uint8Array([255, 216, 255, 217]), 1, 1, p.map.x, p.map.y, p.map.w, p.map.h, p.H);
  pen.text(50, 50, 'Łódź → 5 m', { halo: '#ffffff' }); d.place(p.map, p.H, [[56, -111], [56.01, -111], [56.01, -110.99], [56, -110.99]], 12);
  const raw = Buffer.from(await (await d.build(p.W, p.H)).arrayBuffer()).toString('latin1'), xref = +/startxref\n(\d+)/.exec(raw)[1]; assert.equal(raw.slice(xref, xref + 4), 'xref');
  [...raw.slice(xref).matchAll(/^(\d{10}) 00000 n/gm)].forEach((m, i) => assert.ok(raw.startsWith(`${i + 1} 0 obj`, +m[1]), `Object ${i + 1}`));
  assert.match(raw, /\/GPTS \[56\.000000000 -111\.000000000 56\.010000000/); assert.match(raw, /\/EPSG 26912/); assert.match(raw, /central_meridian",-111\]/); assert.match(raw, /\/MediaBox \[0 0 792 612\]/);
  assert.ok(d.done[0].ops.at(-1).includes(Buffer.from('?ódz -> 5 m', 'latin1').toString('hex')));
});
test('A file can have more pages, each with its own size', async () => {
  const d = new Pdf('Two'); pdfPen(d.ops, 612).text(50, 50, 'One'); d.next(792, 612); pdfPen(d.ops, 1224).text(50, 50, 'Two'); d.next(792, 1224);
  const raw = Buffer.from(await (await d.build()).arrayBuffer()).toString('latin1'); assert.match(raw, /\/Count 2 /); assert.equal(raw.match(/\/Type \/Page /g).length, 2); assert.match(raw, /MediaBox \[0 0 792 612\]/); assert.match(raw, /MediaBox \[0 0 792 1224\]/);
});
test('Text is measured, shortened and wrapped', () => {
  assert.equal(textW('AA', 10, false), 13.34); assert.ok(textW(fit('A long name for a map', 10, true, 60), 10, true) <= 60);
  const l = wrap('one two three four five six', 10, false, 50, 2); assert.equal(l.length, 2); assert.ok(l[1].endsWith('…')); assert.deepEqual(wrap('', 10, false, 50, 2), []);
});
test('The map fills the page above the foot, on every page size', () => { for (const s in PAGES) for (const wide of [false, true]) { const p = layout(s, wide); assert.ok(p.map.w > 0 && p.map.y + p.map.h + p.foot + p.m <= p.H + 1e-9); assert.equal(p.W > p.H, wide); } });
test('Grid steps are round numbers', () => assert.deepEqual([nice(1000, 5), nice(1300, 5), nice(12, 5), nice(70000, 5)], [200, 500, 2.5, 20000]));
