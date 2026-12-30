// Writes each src/app file's version into the import map of index.html, so browsers fetch a changed file at once.
// Run it after changing anything in src/app: node tools/stamp.mjs     Check only: node tools/stamp.mjs --check
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
const root = new URL('../', import.meta.url), page = new URL('index.html', root);
const before = readFileSync(page, 'utf8');
const hash = path => createHash('sha256').update(readFileSync(new URL(path, root), 'utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 8);
const changed = [];
const after = before.replace(/"\.\/(src\/app\/[\w-]+\.js|src\/theme\.css)\?v=(\w+)"/g, (all, path, old) => {
  const now = hash(path); if (now !== old) changed.push(path);
  return `"./${path}?v=${now}"`;
});
if (process.argv.includes('--check')) {
  if (changed.length) { console.error('Out of date in index.html: ' + changed.join(', ') + '. Run: node tools/stamp.mjs'); process.exitCode = 1; }
} else {
  if (changed.length) writeFileSync(page, after);
  console.log(changed.length ? 'Updated ' + changed.join(', ') : 'Nothing to update.');
}
