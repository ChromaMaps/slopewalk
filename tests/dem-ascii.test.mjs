import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/dem-ascii.js';
const { parsePrjEpsg, readRaster } = globalThis.DEM_ASCII;

test('A .prj names its coordinate system, with or without a code', () => {
  for (const [wkt, code] of [['PROJCS["NAD_1983_UTM_Zone_12N",GEOGCS[', 26912], ['PROJCS["NAD_1983_10TM_AEP_Forest",GEOGCS[', 3400], ['PROJCS["NAD_1983_10TM_AEP_Resource",GEOGCS[', 3401], ['PROJCS["NAD_1983_CSRS_10TM_AEP_Forest",GEOGCS[', 3402],
    ['PROJCS["NAD83 / Alberta 10-TM (Resource)",AUTHORITY["EPSG","3401"]]', 3401], ['PROJCRS["NAD83(CSRS) / UTM zone 11N",ID["EPSG",2955]]', 2955], ['PROJCS["NAD83 / UTM zone 12N"', 26912], ['PROJCS["WGS_1984_UTM_Zone_12N"', 32612], ['PROJCS["NAD_1927_UTM_Zone_12N"', null]]) assert.equal(parsePrjEpsg(wkt), code, wkt);
});

test('Two flights with the same tile name, size and time are not mixed up', async () => {
  const file = z => new File([`ncols 2\nnrows 2\nxllcorner 0\nyllcorner 0\ncellsize 1\n${z} ${z}\n${z} ${z}\n`], 't.asc', { lastModified: 1 });
  assert.equal((await readRaster(file(1000), 't.asc', '2025/t.asc')).data[0], 1000);
  assert.equal((await readRaster(file(1002), 't.asc', '2022/t.asc')).data[0], 1002);
});
