// Marks on a picture: what comes in from a file, and which mark is under the pointer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LOOK, clean, draw, hit, handles, labelBox } from '../src/marks.js';

// A canvas that only remembers the calls
function pen() { const calls = []; return { calls, g: new Proxy({}, { get: (o, k) => k in o ? o[k] : (...a) => { calls.push([k, ...a]); return k === 'measureText' ? { width: a[0].length * 10 } : undefined; }, set: (o, k, v) => { o[k] = v; return true; } }) }; }
const mark = (t, pts, more) => ({ t, c: '#ffd400', ...LOOK, pts, ...more });

test('Only marks that are understood come in from a file', () => {
  const good = mark('call', [[.5, .5], [.7, .3]], { text: 'Toe' });
  assert.deepEqual(clean([good]), [good]);
  assert.deepEqual(clean('no'), []); assert.deepEqual(clean(null), []);
  assert.deepEqual(clean([null, 5, { t: 'constructor', pts: [[0, 0]] }, mark('line', [[0, 0]]), mark('arrow', [[0, 0], [NaN, 1]]), mark('arrow', [[0, 0], ['1', 1]]), mark('area', [[0, 0], [1, 1]]), mark('text', [[0, 0]]), mark('box', 'x'), mark('box', [5, 6])]), []);
  const odd = clean([{ t: 'arrow', c: 'url(x)', s: 9, w: 1e9, f: NaN, fc: 'red', tip: 'x', d: '1', pts: [[0, 0], [1e9, .123456789], [.5, .5]], other: 1 }])[0];
  assert.deepEqual(odd, { t: 'arrow', c: '#ffc53d', ...LOOK, pts: [[0, 0], [2, .12346]] });
  assert.equal(clean([mark('call', [[0, 0], [.1, .1]], { text: 'a\n b' + 'x'.repeat(200) })])[0].text.length, 80);
  assert.equal(clean([mark('text', [[0, 0]], { text: ' a \n  b  c \n' })])[0].text, 'a\nb c');            // a text keeps its lines
  const long = clean([mark('text', [[0, 0]], { text: 'x\n'.repeat(20) + 'y'.repeat(400) })])[0].text; assert.equal(long.split('\n').length, 6); assert.ok(long.length <= 240);
  assert.equal(clean([mark('text', [[0, 0]], { text: 'a', z: 2.5 })])[0].z, 2.5); assert.equal(clean([mark('text', [[0, 0]], { text: 'a', z: 99 })])[0].z, undefined); assert.equal(clean([mark('box', [[0, 0], [1, 1]], { z: 2 })])[0].z, undefined);
  assert.equal(clean(Array(900).fill(good)).length, 500);
});
test('A label stays inside the picture, and is what the pointer meets first', () => {
  const { g, calls } = pen(), l = [mark('area', [[.1, .1], [.9, .1], [.9, .9]]), mark('call', [[.5, .5], [1.4, -.3]], { text: 'Head scarp' })];
  draw(g, l, 1000, 500); const b = labelBox(l[1]); assert.ok(b[0] >= 0 && b[1] >= 0 && b[0] + b[2] <= 1000 && b[1] + b[3] <= 500);
  assert.ok(calls.some(c => c[0] === 'fillText' && c[1] === 'Head scarp'));
  assert.equal(hit(l, b[0] + 5, b[1] + 5, 1000, 500), 1);
});
test('Lines are hit near the line, shapes also inside, and an outline wins over the inside of the shape above it', () => {
  const l = [mark('arrow', [[.1, .5], [.9, .5]]), mark('box', [[.8, .9], [.2, .1]]), mark('blur', [[0, 0], [1, 1]])];
  assert.equal(hit(l, 500, 252, 1000, 500), 0); assert.equal(hit(l, 200, 100, 1000, 500), 1); assert.equal(hit(l, 500, 150, 1000, 500), 1); assert.equal(hit(l, 20, 20, 1000, 500), 2);
  assert.equal(hit(l.slice(0, 1), 500, 300, 1000, 500), -1); assert.equal(hit([mark('oval', [[.2, .2], [.8, .8]])], 205, 105, 1000, 500), -1);
});
test('Dragging one corner of a box keeps the opposite one', () => {
  const h = handles(mark('box', [[.8, .9], [.2, .1]])); assert.equal(h.length, 4); const [x, y, move] = h[2]; assert.deepEqual([x, y], [.8, .9]); assert.deepEqual(move(.5, .6), [[.2, .1], [.5, .6]]);
  assert.deepEqual(handles(mark('area', [[0, 0], [1, 0], [1, 1]]))[1][2](.4, .4), [[0, 0], [.4, .4], [1, 1]]); assert.equal(handles(mark('pen', [[0, 0], [1, 1]])).length, 0);
});
test('Shapes allow outline None (w: 0) while lines keep a minimum width', () => {
  const b = clean([mark('box', [[.1, .1], [.6, .6]], { w: 0, f: .4 })])[0];
  assert.equal(b.w, 0);
  const ln = clean([mark('line', [[.1, .1], [.6, .6]], { w: 0 })])[0];
  assert.equal(ln.w, LOOK.w);
  const { g, calls } = pen();
  draw(g, [b], 1000, 500);
  assert.ok(calls.some(c => c[0] === 'fill'));
  assert.ok(!calls.some(c => c[0] === 'stroke'));
});
test('Table marks clean rows and draw grid with cells', () => {
  const tb = clean([mark('table', [[.1, .1], [.6, .5]], { rows: [['Site', 'Depth'], ['BH-1', '12 m']] })])[0];
  assert.deepEqual(tb.rows, [['Site', 'Depth'], ['BH-1', '12 m']]);
  const { g, calls } = pen();
  draw(g, [tb], 1000, 500);
  assert.ok(calls.some(c => c[0] === 'fillText' && c[1] === 'BH-1'));
});
