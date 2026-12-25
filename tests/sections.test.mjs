import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { sectionOf, shardOf, namesIn, SECTIONS } from './browser/sections.mjs';
const text = readFileSync(new URL('./browser/smoke.mjs', import.meta.url), 'utf8'), names = namesIn(text), root = new URL('../', import.meta.url);

test('Every browser check belongs to one section of the review list', () => {
  assert.equal(names.length, (text.match(/await check\(/g) || []).length + (text.match(/^for \(const \w+ of \[[^\],]*,[^\]]*\]\) await check/gm) || []).length); assert.equal(new Set(names).size, names.length);
  for (const n of names) assert.equal(sectionOf(n).length, 1, `“${n}” is in ${sectionOf(n).length} sections. Add it to tests/browser/sections.mjs`);
});
test('Parallel machines run every check once', () => { const s = shardOf(names, 4); assert.equal(s.size, names.length); for (const k of [1, 2, 3, 4]) assert.ok([...s.values()].includes(k)); });
test('Every app file is in one section of REVIEW.md', async () => {
  const { readdirSync } = await import('node:fs'), md = readFileSync(new URL('REVIEW.md', root), 'utf8'), files = [...readdirSync(new URL('src/app', root)).map(f => 'app/' + f), ...readdirSync(new URL('src', root))].filter(f => f.endsWith('.js'));
  for (const f of files) assert.equal(md.split('`' + f + '`').length, 2, f + ' should be in REVIEW.md once');
  for (const [, f] of md.matchAll(/`([\w/-]+\.js)`/g)) assert.ok(existsSync(new URL('src/' + f, root)), f + ' is in REVIEW.md but not in src'); for (const k in SECTIONS) assert.ok(md.includes(`## ${k}. ${SECTIONS[k][0]}`));
});
