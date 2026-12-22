// Browser smoke test in headless Chrome. Setup and use: tests/browser/README.md
import assert from 'node:assert/strict';
import { start, AREA } from './harness.mjs';

const app = await start(), results = [];
async function check(name, options, body) {
  if (process.env.SW_ONLY && !name.includes(process.env.SW_ONLY)) return;
  const session = await app.open(options);
  try {
    await body(session);
    assert.deepEqual(session.errors, [], 'Uncaught page errors');
    results.push(true); console.log('ok   ' + name);
  } catch (e) {
    results.push(false); console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 6).join('\n     '));
  }
  if (process.env.SW_SHOTS) await session.page.screenshot({ path: `${process.env.SW_SHOTS}/${results.length}.png` }).catch(() => {});
  await session.context.close();
}

await check('3D terrain loads from the folder index with streaming off', {}, async ({ page }) => {
  await app.openFiles(page);
  assert.equal(await app.loadArea(page), true);
  const s = await page.evaluate(() => {
    const w = window.__slopeWalk;
    return { n: w.INDEX.tiles.length, visible: w.mesh.visible, active: w.STREAM.active, z: w.heightAt((w.T.x0 + w.T.x1) / 2, (w.T.y0 + w.T.y1) / 2) };
  });
  assert.equal(s.n, 16); assert.equal(s.visible, true); assert.equal(s.active, false);
  assert.ok(Math.abs(s.z - 1000) < 90, 'Unexpected height ' + s.z);
});

await check('3D terrain streams, with public HRDEM outside the folder', { stream: true }, async ({ page, hits }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  await app.streamed(page);
  const s = await page.evaluate(() => ({ active: window.__slopeWalk.STREAM.active, ready: window.__slopeWalk.STREAM.stats.ready, fixed: window.__slopeWalk.mesh.visible }));
  assert.equal(s.active, true); assert.equal(s.ready, 49); assert.equal(s.fixed, false);
  assert.ok(hits.mapterhorn > 0, 'No public terrain was requested');
});

await check('Imagery (Esri) covers fixed 3D terrain', {}, async ({ page, hits }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  await app.colour(page, 'img');
  await page.waitForFunction(() => window.__slopeWalk.mesh.material.map?.image?.width >= 256 && !!window.__slopeWalk.mesh.geometry.attributes.uv1, null, { timeout: 60000 });
  assert.ok(hits.esri > 0);
});

await check('Imagery (Esri) covers every streamed chunk', { stream: true }, async ({ page, hits }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  await app.colour(page, 'img');
  await app.streamed(page);
  await page.waitForFunction(() => {
    const all = window.__slopeWalk.STREAM.group.children;
    return all.length > 0 && all.every(m => m.material.map?.isCanvasTexture && m.geometry.attributes.uv1);
  }, null, { timeout: 120000 });
  assert.ok(hits.esri > 0);
});

await check('A chunk that arrives after a colour change uses the new colour', { stream: true }, async ({ page }) => {
  await app.openFiles(page);
  await app.colour(page, 'hill');
  // Change the colour immediately after the first chunk job has gone to the worker.
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    let done = false;
    Worker.prototype.postMessage = function (m, ...rest) {
      post.call(this, m, ...rest);
      if (done || m?.op !== 'chunk' || m.reuse || m.kind !== 'hill') return;
      done = window.__changed = true;
      document.getElementById('colour').value = 'slope';
      window.__slopeWalk.applyColour('slope');
    };
  });
  await app.loadArea(page);
  await app.streamed(page);
  const s = await page.evaluate(() => {
    let grey = 0;
    for (const m of window.__slopeWalk.STREAM.group.children) {
      const d = m.material.map.image.data, o = (d.length >> 3) * 4 + 160;
      if (Math.abs(d[o] - d[o + 1]) <= 4) grey++;   // hillshade is grey, every slope class is coloured
    }
    return { grey, changed: window.__changed };
  });
  assert.equal(s.changed, true, 'The colour never changed during a chunk job');
  assert.equal(s.grey, 0, s.grey + ' chunk(s) kept the old hillshade');
});

await check('2D LiDAR map draws the folder, with public HRDEM outside it', {}, async ({ page, hits }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  await app.lidarMap(page);
  await page.waitForTimeout(600);
  const s = await page.evaluate(() => {
    const cv = document.getElementById('lmapCv'), p = cv.getContext('2d').getImageData(cv.width >> 1, cv.height >> 1, 1, 1).data;
    return { alpha: p[3], pub: window.__slopeWalk.PUB_LIDAR.on, n: window.__slopeWalk.LMAP.n };
  });
  assert.equal(s.alpha, 255, 'The middle of the LiDAR canvas is blank');
  assert.equal(s.pub, true); assert.ok(s.n > 0); assert.ok(hits.mapterhorn > 0);
});

const wholeFolder = page => page.evaluate(([x, y, s]) => {
  const w = window.__slopeWalk, ll = (e, n) => proj4('EPSG:26912', 'EPSG:4326', [e, n]).reverse();
  window.__testMap.fitBounds([ll(x, y), ll(x + s, y + s)], { animate: false });
  return w.INDEX.tiles.length;
}, [AREA.x0, AREA.y0, AREA.size]);

await check('Turning the 2D LiDAR map off and on during loading still loads every tile', {}, async ({ page }) => {
  await app.openFiles(page);
  await page.evaluate(() => document.getElementById('bigBtn').click());
  const n = await wholeFolder(page);
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const w = window.__slopeWalk, real = w.MAP2D.ovRaster;
    let open; const gate = new Promise(r => { open = r; });
    w.LMAP.setOn(false);
    w.MAP2D.ovRaster = async t => { window.__reads = (window.__reads || 0) + 1; await gate; return real(t); };
    window.__release = open;
  });
  await page.waitForFunction(() => !window.__slopeWalk.LMAP.busy);
  const before = await page.evaluate(() => { const L = window.__slopeWalk.LMAP; L.setOn(true, true); return L.n; });
  assert.ok(before < n, 'Every tile was already loaded, so this check proves nothing');
  await page.waitForFunction(() => window.__reads > 0);
  await page.evaluate(() => { const L = window.__slopeWalk.LMAP; L.setOn(false); L.setOn(true, true); window.__release(); });
  await page.waitForTimeout(3000);
  assert.equal(await page.evaluate(() => window.__slopeWalk.LMAP.n), n, 'Tiles are missing until the map is moved');
});

await check('A sun change in 2D slope view does not shade tiles outside the screen', {}, async ({ page }) => {
  await app.openFiles(page);
  await page.evaluate(() => {
    const m = window.__slopeWalk.MAP2D, raster = m.ovRaster, shade = m.ovSlope;
    const tileOf = new Map(); window.__shaded = [];
    m.ovRaster = async t => { const r = await raster(t); tileOf.set(r, t); return r; };
    m.ovSlope = r => { window.__shaded.push(tileOf.get(r)); return shade(r); };
  });
  // Open in hillshade first, as most people do, so the sharp tiles have no slope picture yet.
  await app.loadArea(page);
  await app.lidarMap(page);
  await page.waitForTimeout(1500);
  await app.colour(page, 'slope');
  const n = await wholeFolder(page);
  await page.waitForFunction(k => window.__slopeWalk.LMAP.n === k && !window.__slopeWalk.LMAP.busy, n, { timeout: 60000 });
  // Zoom 19 on the south-west tile: every tile that starts 250 m further east or north is off screen.
  const outside = await page.evaluate(([x, y, tile]) => {
    const ll = (e, n) => proj4('EPSG:26912', 'EPSG:4326', [e, n]).reverse();
    window.__testMap.setView(ll(x + 60, y + 60), 19, { animate: false });
    return new Promise(done => setTimeout(() => {
      window.__shaded.length = 0;
      const el = document.getElementById('sunAz'); el.value = '120'; el.dispatchEvent(new Event('input'));
      setTimeout(() => done(new Set(window.__shaded.filter(t => t && (t.x0 >= x + tile || t.y0 >= y + tile))).size), 1500);
    }, 1500));
  }, [AREA.x0, AREA.y0, AREA.tile]);
  assert.equal(outside, 0, outside + ' tiles outside the screen were shaded');
});

await app.stop();
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
