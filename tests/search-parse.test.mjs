// Tests for upgraded search coordinate/address parsing in src/app/map.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const mapJs = readFileSync(new URL('src/app/map.js', root), 'utf8');

const parseDmsSrc = mapJs.match(/function parseDmsHalf\(str\) \{[\s\S]*?\n\}/)[0];
const parseGoSrc = mapJs.match(/function parseGo\(raw\) \{[\s\S]*?\n\}/)[0];

// Stub proj4/toLL/zoneOf for pure coordinate-parser verification
const toLL = { forward: () => [-113.5, 55.0] };
const zoneOf = () => 12;
const proj4 = () => ({ forward: ([E, N]) => [-111.4 + (E - 475000) / 60000, 56.7 + (N - 6285000) / 111000] });
const parseGo = new Function('toLL', 'zoneOf', 'WORK_EPSG', 'CSRS', 'T', 'proj4',
  `${parseDmsSrc}\n${parseGoSrc}\nreturn parseGo;`
)(toLL, zoneOf, 2956, '+datum=NAD83', null, proj4);

test('parseGo parses decimal lat/lon, DMS, N/S/E/W suffixes, UTM, and Google Maps URLs', () => {
  const dec = parseGo('51.1784, -115.5708');
  assert.ok(dec);
  assert.ok(Math.abs(dec.lat - 51.1784) < 1e-4 && Math.abs(dec.lon - (-115.5708)) < 1e-4);

  const dms = parseGo(`51°10'42"N 115°34'15"W`);
  assert.ok(dms);
  assert.ok(Math.abs(dms.lat - (51 + 10 / 60 + 42 / 3600)) < 1e-4);
  assert.ok(Math.abs(dms.lon - (-(115 + 34 / 60 + 15 / 3600))) < 1e-4);

  const card = parseGo('51.1784 N, 115.5708 W');
  assert.ok(card);
  assert.ok(Math.abs(card.lat - 51.1784) < 1e-4 && Math.abs(card.lon - (-115.5708)) < 1e-4);

  const url = parseGo('https://www.google.com/maps/@51.17842,-115.57081,15z');
  assert.ok(url);
  assert.ok(Math.abs(url.lat - 51.17842) < 1e-5 && Math.abs(url.lon - (-115.57081)) < 1e-5);

  const utm = parseGo('Zone 12 474940 6287037');
  assert.ok(utm && utm.label.includes('UTM 12N'));
});

test('parseGo never mistakes street addresses or postal codes for coordinates', () => {
  for (const addr of [
    '52 114 Ave',
    '100 55 St NW',
    '10220 103 Ave NW, Edmonton',
    '45 120 St, Calgary, AB',
    'T5J 0K4',
    'Banff',
    'Highway 63',
  ]) {
    assert.equal(parseGo(addr), null, `Street address "${addr}" should not parse as coordinates`);
  }
});
