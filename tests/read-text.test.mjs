import test from 'node:test';
import assert from 'node:assert/strict';
import { readText, readDelimited, utf8Kml, mendKml } from '../src/read-text.js';
import { textW } from '../src/geopdf.js';

const cells = t => readDelimited(t).map(r => [...r]);
test('Inch marks inside a cell do not swallow the rows after them', () => {
  assert.deepEqual(cells('name,size,lat\nA,12" line,53\nB,"6"" pipe, old",54\n'), [['name', 'size', 'lat'], ['A', '12" line', '53'], ['B', '6" pipe, old', '54']]);
});
test('Semicolon files use the comma as decimal point, others do not', () => {
  assert.deepEqual(cells('n;lat;lon\r\nA;53,5;-113,5\r\n'), [['n', 'lat', 'lon'], ['A', '53.5', '-113.5']]);
  assert.deepEqual(cells('n\tnote\nA\t1,234\n'), [['n', 'note'], ['A', '1,234']]);
  assert.deepEqual(cells('n,note\nA,"a\nb; c"\n'), [['n', 'note'], ['A', 'a\nb; c']]);
});
test('Files in UTF-8, the Windows character set and UTF-16 read the same', async () => {
  for (const b of [Buffer.from('é 45°'), Buffer.from('é 45°', 'latin1'), Buffer.concat([Buffer.from([255, 254]), Buffer.from('é 45°', 'utf16le')])]) assert.equal(await readText(new File([b], 'a.csv')), 'é 45°');
  const k = await utf8Kml(new File([Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><kml>é</kml>', 'latin1')], 'a.kml')); assert.match(await k.text(), /é/);
});
test('Loose ampersands and undeclared prefixes in KML are mended, and quoted text is left alone', () => {
  const t = mendKml('<kml><name>A & B &amp; C</name><gx:x/><d xsi:y="1"><![CDATA[a & b <q:z>]]></d></kml>');
  assert.equal(t, '<kml xmlns:gx="urn:gx" xmlns:xsi="urn:xsi"><name>A &amp; B &amp; C</name><gx:x/><d xsi:y="1"><![CDATA[a & b <q:z>]]></d></kml>');
});
test('Signs missing from the PDF font are written out', () => { assert.equal(textW('≥ 5', 10), textW('>= 5', 10)); assert.equal(textW('A😀', 10), textW('A', 10)); });
