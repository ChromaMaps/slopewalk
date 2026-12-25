// The two-way link between a layer of sites and its CSV file. Made-up data. Excel files are tested in tests/browser/smoke.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openTable, writeTable, changesFor, takeNews, fieldsOf } from '../src/site-file.js';
import { detectColumns } from '../src/table.js';

const CSV = '\ufeffSite ID,Site Name,Type,Latitude,Longitude,Notes\r\nA1,"Creek, north",Watercourse,56.1,-117.1,"two\r\nlines"\r\n\r\nA2,Slope 2,  Steep terrain ,56.2,-117.2,\r\nA3,Slope 3,Steep terrain,56.3,-117.3,12" pipe\r\n';
async function open(text) {
  const doc = await openTable(new File([text], 'made-up.csv')), parsed = detectColumns(doc.rows), cfg = parsed, base = new Map();
  for (const r of parsed.dataRows) {
    const data = {}; parsed.headers.forEach((h, i) => { if (![cfg.xCol, cfg.yCol, cfg.nameCol, cfg.folderCol, cfg.descCol, cfg.colorCol].includes(i)) data[h] = r[i] ?? ''; });
    base.set(r.n, { name: r[cfg.nameCol], id: data['Site ID'], desc: r[cfg.descCol] ?? '', folder: '', color: '', data, kind: 'point', geoms: [{ type: 'point', lonlat: [[+r[cfg.xCol], +r[cfg.yCol]]] }], row: r.n, raw: r });
  }
  return { doc, parsed, cfg, base };
}
const copy = t => [...t.base.values()].map(s => ({ ...s, data: { ...s.data }, geoms: [{ type: 'point', lonlat: [[...s.geoms[0].lonlat[0]]] }] }));
const place = t => s => [[t.cfg.xCol, String(s.geoms[0].lonlat[0][0])], [t.cfg.yCol, String(s.geoms[0].lonlat[0][1])]];
const save = async (t, sites) => { const c = changesFor(sites, t.base, t.parsed, t.cfg, place(t)); return { c, ...(await writeTable(t.doc, c.edits)) }; };
const read = async b => new TextDecoder('utf-8', { ignoreBOM: true }).decode(await b.arrayBuffer());

test('Nothing is written when nothing changed', async () => { const t = await open(CSV); assert.equal(changesFor(copy(t), t.base, t.parsed, t.cfg, place(t)), null); });
test('Only the changed cells differ in the file', async () => {
  const t = await open(CSV), s = copy(t); s[1].data.Type = 'Watercourse'; s[0].name = 'Creek "N", 2'; s[2].geoms[0].lonlat[0] = [-117.35, 56.3];
  const out = await read((await save(t, s)).blob);
  assert.equal(out, CSV.replace('  Steep terrain ', 'Watercourse').replace('"Creek, north"', '"Creek ""N"", 2"').replace('-117.3,', '-117.35,'));
});
test('New rows, deleted rows, a new column and a renamed column', async () => {
  const t = await open(CSV), s = copy(t); s.splice(1, 1);
  for (const x of s) { const { Type, ...rest } = x.data; x.data = { ...rest, Hazard: Type, Rank: x.id === 'A3' ? '4' : '' }; }
  s.push({ name: 'New', desc: '', folder: '', color: '', data: { 'Site ID': 'A9', Rank: '1' }, kind: 'point', geoms: [{ type: 'point', lonlat: [[-117.9, 56.9]] }] });
  const { blob, rows } = await save(t, s), out = await read(blob), again = await open(out);
  assert.match(out, /^\ufeffSite ID,Site Name,Hazard,Latitude,Longitude,Notes,Rank\r\n/); assert.doesNotMatch(out, /A2/); assert.match(out, /\r\nA9,New,,56\.9,-117\.9,,1\r\n$/);
  assert.equal(again.base.get(rows[0]).name, 'New'); assert.equal([...again.base.values()].find(b => b.id === 'A3').data.Rank, '4');
});
test('A column deleted here stays in the file, and lines are never written', async () => {
  const t = await open(CSV), s = copy(t); for (const x of s) delete x.data.Type; s.push({ name: 'L', data: {}, kind: 'line', geoms: [{ type: 'line', lonlat: [[0, 0], [1, 1]] }] });
  assert.equal(changesFor(s, t.base, t.parsed, t.cfg, place(t)), null);
});
test('Decimal commas and the Windows character set are kept', async () => {
  const b = Buffer.from('nom;lat;lon;note\r\nRivi\xe8re;53,5;-113,5;\r\n', 'latin1'), t = await open(b), s = copy(t); s[0].geoms[0].lonlat[0] = [-113.75, 53.5]; s[0].desc = '\xe9boulis';
  assert.deepEqual(Buffer.from(await (await save(t, s)).blob.arrayBuffer()), Buffer.from('nom;lat;lon;note\r\nRivi\xe8re;53,5;-113,75;\xe9boulis\r\n', 'latin1'));
});
test('News from the file: edits, rows added and removed above, and a cell changed on both sides', async () => {
  const t = await open(CSV), s = copy(t); s[2].data.Type = 'Mine';
  const n = await open('Site ID,Site Name,Type,Latitude,Longitude,Notes\nA0,First,Road,56,-117,\nA2,Slope 2,Steep terrain,56.25,-117.2,seen\nA3,Slope 3,Theirs,56.3,-117.3,12" pipe\n');
  const r = takeNews(s, t.base, n.base, fieldsOf(t, n)), at = id => s.find(x => x.id === id);
  assert.deepEqual([r.added.map(x => x.id), r.removed.map(x => x.id), r.both], [['A0'], ['A1'], 1]);
  assert.equal(at('A2').desc, 'seen'); assert.deepEqual(at('A2').geoms[0].lonlat[0], [-117.2, 56.25]); assert.equal(at('A3').data.Type, 'Mine'); assert.equal(at('A3').row, 4);
});
