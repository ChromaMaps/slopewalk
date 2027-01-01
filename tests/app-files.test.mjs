// The app is split over src/app. These checks catch what a browser would only report when a page opens or a button is pressed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url), read = path => readFileSync(new URL(path, root), 'utf8');
const html = read('index.html');
const names = [...html.matchAll(/"sw\/([\w-]+)": "\.\/src\/app\/([\w-]+)\.js\?v=\w+"/g)].map(m => { assert.equal(m[1], m[2]); return m[1]; });
const files = new Map(names.map(n => [n, read(`src/app/${n}.js`)]));
const list = text => text.split(',').map(s => s.trim()).filter(Boolean);
const imports = src => [...src.matchAll(/^import \{([^}]+)\} from 'sw\/([\w-]+)';/gm)].map(m => ({ from: m[2], what: list(m[1]) }));
const exportsOf = src => new Set([
  ...[...src.matchAll(/^export \{([^}]+)\};/gm)].flatMap(m => list(m[1])),
  ...[...src.matchAll(/^export (?:async )?(?:function|const|let|var) ([\w$]+)/gm)].map(m => m[1])]);

test('Every file in src/app is in the import map, and its version is current', () => {
  assert.deepEqual([...names].sort(), readdirSync(new URL('src/app/', root)).filter(f => f.endsWith('.js')).map(f => f.slice(0, -3)).sort());
  execFileSync(process.execPath, [fileURLToPath(new URL('tools/stamp.mjs', root)), '--check'], { stdio: 'pipe' });
});

test('Files start in the order of the import map', () => {
  names.forEach((n, i) => {
    const first = files.get(n).match(/^import .*?'([^']+)';/m)?.[1];
    if (i) assert.equal(first, 'sw/' + names[i - 1], `${n}.js must import the file before it first`);
    else assert.ok(!/^import 'sw\//m.test(files.get(n)));
  });
  assert.equal(html.match(/^import 'sw\/([\w-]+)';/m)[1], names.at(-1), 'index.html must import the last file first');
});

test('Every name a file imports is exported by the file it names', () => {
  for (const [n, src] of files) for (const { from, what } of imports(src)) {
    assert.ok(files.has(from), `${n}.js imports from unknown file ${from}`);
    const has = exportsOf(files.get(from));
    for (const w of what) assert.ok(has.has(w), `${n}.js imports ${w}, which ${from}.js does not export`);
  }
});

test('No file assigns to a name it imported', () => {
  for (const [n, src] of files) {
    const body = src.replace(/^import [^;]+;/gm, '');
    for (const { what } of imports(src)) for (const w of what) {
      const own = new RegExp(`(?:const|let|var|function)[^;\\n]*\\b${w.replace('$', '\\$')}\\b|[(,{]\\s*${w.replace('$', '\\$')}\\s*[,)=}]`).test(body);
      if (own) continue;                                       // a local with the same name: cannot tell them apart here
      const hit = body.match(new RegExp(`^\\s*${w.replace('$', '\\$')} (?:[-+*/]?=)(?![=>]).*`, 'm'));
      assert.equal(hit, null, `${n}.js assigns to ${w}; use set_${w}(...)`);
    }
  }
});

test('The colours that a controller steps through are all in the colour menu', () => {
  const menu = /<select id="colour"[\s\S]*?<\/select>/.exec(html)[0], steps = /const COLOURS = \[([^\]]+)\]/.exec(files.get('gamepad-touch'))[1];
  for (const [, k] of steps.matchAll(/'(\w+)'/g)) assert.ok(menu.includes(`value="${k}"`), `${k} is not in the menu`);
});
