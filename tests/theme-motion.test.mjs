// Regression checks for Appearance palettes (theme.js / theme.css / index.html) and Spring motion math.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');

const themeJs = read('src/app/theme.js');
const themeCss = read('src/theme.css');
const indexHtml = read('index.html');
const motionJs = read('src/app/motion.js');

// Extract Spring and TUNING cleanly from motion.js without booting browser DOM globals
const tuningSrc = motionJs.match(/const TUNING = \{[\s\S]*?\n\};/)[0];
const springSrc = motionJs.match(/class Spring \{[\s\S]*?\n\}/)[0];
const { Spring, TUNING } = new Function(`${tuningSrc}\n${springSrc}\nreturn { Spring, TUNING };`)();

test('Every palette in theme.js matches theme.css and the index.html boot script 1:1', () => {
  const jsIds = [...themeJs.matchAll(/\{\s*id:\s*'([\w-]+)'/g)].map(m => m[1]);
  const cssIds = [...themeCss.matchAll(/html\[data-palette="([\w-]+)"\]\s*\{/g)].map(m => m[1]);
  const bootMatch = indexHtml.match(/const valid = new Set\(\[([^\]]+)\]\)/);
  assert.ok(bootMatch, 'index.html boot script must define valid palette set');
  const bootIds = [...bootMatch[1].matchAll(/'([\w-]+)'/g)].map(m => m[1]);

  assert.ok(jsIds.length >= 2, 'Expected multiple palettes in theme.js');
  assert.deepEqual([...jsIds].sort(), [...cssIds].sort(), 'theme.js and theme.css palette IDs must match 1:1');
  assert.deepEqual([...jsIds].sort(), [...bootIds].sort(), 'theme.js and index.html boot palette IDs must match 1:1');

  const jsLight = [...themeJs.matchAll(/id:\s*'([\w-]+)'[^}]*light:\s*true/g)].map(m => m[1]);
  for (const id of jsLight) {
    assert.ok(indexHtml.includes(`'${id}'`), `Light palette ${id} must be recognized in index.html boot script`);
  }
});

test('Spring critically damped (SNAP) converges monotonically without overshoot', () => {
  const sp = new Spring(0);
  let prev = 0, steps = 0;
  while (sp.step(100, TUNING.SNAP, 1 / 60, 0.05) && steps < 180) {
    assert.ok(Number.isFinite(sp.value) && Number.isFinite(sp.velocity));
    assert.ok(sp.value >= prev - 1e-4, `Expected monotonic approach, got ${sp.value} after ${prev}`);
    assert.ok(sp.value <= 100.05, `Critically damped spring should not overshoot, got ${sp.value}`);
    prev = sp.value;
    steps++;
  }
  assert.ok(steps > 0 && steps < 90, `Expected crisp settle, took ${steps} frames`);
  assert.equal(sp.value, 100);
  assert.equal(sp.velocity, 0);
  assert.equal(sp.step(100, TUNING.SNAP, 1 / 60), false);
});

test('Spring underdamped (BOUNCY & PRESS) overshoots smoothly and settles within bounds', () => {
  for (const tuning of [TUNING.BOUNCY, TUNING.PRESS]) {
    const sp = new Spring(0);
    let maxVal = 0, steps = 0;
    while (sp.step(1, tuning, 1 / 60, 0.002) && steps < 240) {
      assert.ok(Number.isFinite(sp.value) && Number.isFinite(sp.velocity));
      if (sp.value > maxVal) maxVal = sp.value;
      steps++;
    }
    assert.ok(maxVal > 1.01, 'Underdamped spring should overshoot target');
    assert.ok(steps < 180, `Expected settle within 3s, took ${steps} frames`);
    assert.equal(sp.value, 1);
    assert.equal(sp.velocity, 0);
  }
});

test('Motion cleans up scrub listeners via AbortController and avoids dead/flex regressions', () => {
  assert.ok(motionJs.includes('new AbortController()'), 'createSpringPill must clean up window listeners via AbortController');
  assert.ok(!motionJs.includes('MAP_IN') && !motionJs.includes('POP_SEL'), 'Dead mini-map/POP_SEL constants should stay removed');
  assert.match(themeCss, /#vmenu\.sw-closing[\s\S]*?display:\s*flex\s*!important/, '#vmenu.sw-closing must preserve flex layout');
  assert.match(themeCss, /html\[data-light="1"\]\s*#tapeBtn\s+svg/, 'Light palettes must style #tapeBtn svg contrast');
});

test('Attribute Table column drag persists order and commits active edits before reordering', () => {
  const attrJs = read('src/app/attr.js');
  assert.ok(attrJs.includes('colOrder.set(id,'), 'Column drag must persist per-layer colOrder');
  assert.ok(attrJs.includes('if (editing) finish(true);'), 'Column drag must save any open inline edit before reordering');
});
