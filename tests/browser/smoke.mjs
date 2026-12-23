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
  await page.waitForFunction(k => window.__slopeWalk.LMAP.n === k, n, { timeout: 15000 }).catch(() => {});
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

// Playwright turns off the browser's real Back cache, so send the same events the browser sends.
const leaveAndReturn = () => {
  dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
};

await check('Streaming continues after returning with the Back button', { stream: true }, async ({ page }) => {
  await app.openFiles(page);
  await page.evaluate(`(() => {
    const post = Worker.prototype.postMessage, leave = ${leaveAndReturn};
    Worker.prototype.postMessage = function (m, ...rest) {
      post.call(this, m, ...rest);
      if (window.__left || m?.op !== 'chunk') return;
      window.__left = true; leave();
    };
  })()`);
  await app.loadArea(page);
  await page.waitForFunction(() => window.__left && window.__slopeWalk.STREAM.stats.ready >= 9, null, { timeout: 25000 });
});

await check('The 2D LiDAR map is still drawn after returning with the Back button', {}, async ({ page }) => {
  await app.openFiles(page);
  await app.lidarMap(page);
  await page.waitForTimeout(600);
  const before = await page.evaluate(() => window.__slopeWalk.LMAP.n);
  await page.evaluate(leaveAndReturn);
  await page.waitForTimeout(600);
  const s = await page.evaluate(() => ({ n: window.__slopeWalk.LMAP.n, width: document.getElementById('lmapCv').width }));
  assert.equal(s.n, before); assert.ok(s.width > 0, 'The LiDAR canvas is empty');
});

await check('A wide 2D view loads more than 160 tiles without moving the map', {}, async ({ page }) => {
  await app.openFiles(page);
  // Index the same synthetic file as 196 small tiles. The file picker itself accepts only 16.
  await page.evaluate(([x, y]) => {
    const { INDEX } = window.__slopeWalk, src = INDEX.tiles[0], tiles = [];
    for (let j = 0; j < 14; j++) for (let i = 0; i < 14; i++) {
      const x0 = x + i * 70, y0 = y + j * 70;
      tiles.push({ name: src.name, path: `small_${i}_${j}.asc`, getFile: src.getFile, x0, y0, x1: x0 + 70, y1: y0 + 70 });
    }
    INDEX.tiles = tiles; INDEX.grid.clear(); INDEX.grid.set(x / 1000 + ',' + y / 1000, tiles);
    document.getElementById('bigBtn').click();
  }, [AREA.x0, AREA.y0]);
  await wholeFolder(page);
  await app.lidarMap(page);
  await page.waitForFunction(() => !window.__slopeWalk.LMAP.busy, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  await page.waitForFunction(() => !window.__slopeWalk.LMAP.busy, null, { timeout: 60000 });
  assert.equal(await page.evaluate(() => window.__slopeWalk.LMAP.n), 196);
});

await check('Streamed elevation colours match between neighbouring chunks, and the legend agrees', { stream: true }, async ({ page }) => {
  await app.openFiles(page);
  await app.colour(page, 'elev');
  await app.loadArea(page, 60);   // a small area has a narrow height range, which the chunks then widen
  await page.waitForFunction(() => window.__slopeWalk.STREAM.stats.ready >= 14, null, { timeout: 60000 });
  await page.waitForTimeout(3000);
  const s = await page.evaluate(([x, y, size]) => {
    const { STREAM, T } = window.__slopeWalk, at = new Map(), S = STREAM.stats.size;
    for (const m of STREAM.group.children) {
      const e = m.position.x + T.cx, n = T.cy - m.position.z;
      if (e > x && e < x + size && n > y && n < y + size) at.set(Math.round(e) + ',' + Math.round(n), m.material.map.image);
    }
    let worst = 0, pairs = 0;
    for (const [k, a] of at) {
      const [e, n] = k.split(',').map(Number), b = at.get(e + S + ',' + n);
      if (!b) continue;
      pairs++;
      for (let r = 5; r < a.height - 5; r += 10) for (let c = 0; c < 3; c++)
        worst = Math.max(worst, Math.abs(a.data[(r * a.width + a.width - 1) * 4 + c] - b.data[r * b.width * 4 + c]));
    }
    return { worst, pairs, legend: document.getElementById('legend').textContent, range: STREAM.elevationRange };
  }, [AREA.x0, AREA.y0, AREA.size]);
  assert.ok(s.pairs > 3);
  assert.ok(s.worst <= 4, `Colours differ by up to ${s.worst} of 255 along a shared edge`);
  for (const z of s.range) assert.ok(s.legend.includes(z.toFixed(1)), 'The legend shows another range: ' + s.legend);
});

await check('Room codes have 4 characters, and typed, linked and older 8-character codes join', {}, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  // Record relay addresses instead of connecting.
  const stub = () => {
    window.__rooms = [];
    window.WebSocket = class { constructor(url) { window.__rooms.push(url); this.readyState = 0; } send() {} close() {} };
  };
  const last = () => page.evaluate(() => window.__rooms.at(-1));
  await page.evaluate(stub);
  const codes = [];
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => document.getElementById('mpHost').onclick());
    codes.push(new URL(await last()).pathname);
    assert.equal(await page.locator('#mpQR .code').textContent(), codes[i].slice(6));
    await page.evaluate(() => document.getElementById('mpLeave').onclick());
  }
  for (const c of codes) assert.match(c, /^\/room\/[A-HJKMNP-Z2-9]{4}$/);
  const join = async (code, open) => {
    await open();
    await page.locator('#mpDlgName').fill('Tester');
    await page.locator('#mpDlgGo').click();
    await page.waitForFunction(() => window.__rooms.length > 0);
    assert.equal(new URL(await last()).pathname, '/room/' + code);
  };
  const typed = code => () => page.evaluate(c => {
    window.__rooms = []; document.getElementById('mpCode').value = c.toLowerCase(); document.getElementById('mpJoin').onclick();
  }, code);
  await join(codes[0].slice(6), typed(codes[0].slice(6)));
  await page.evaluate(() => document.getElementById('mpLeave').onclick());
  await join('ABCDEFGH', typed('ABCDEFGH'));
  await page.evaluate(() => sessionStorage.clear());
  await page.addInitScript(stub);
  await join(codes[1].slice(6), () => page.goto(page.url().split('?')[0] + '?room=' + codes[1].slice(6)));
});

await check('Streamed ground is level across the edges of the source tiles', { stream: true }, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  await app.streamed(page);
  const worst = await page.evaluate(([x0, y0]) => {
    const truth = (e, n) => 1000 + 30 * Math.sin((e - x0) / 90) + 25 * Math.cos((n - y0) / 70) + 0.05 * (e - x0);
    let w = 0;
    for (const edge of [250, 500, 750]) for (let a = 260; a < 740; a += 7) {
      if (a % 250 < 5) continue;
      w = Math.max(w, Math.abs(window.__slopeWalk.STREAM.heightAt(x0 + edge, y0 + a) - truth(x0 + edge, y0 + a)),
        Math.abs(window.__slopeWalk.STREAM.heightAt(x0 + a, y0 + edge) - truth(x0 + a, y0 + edge)));
    }
    return w;
  }, [AREA.x0, AREA.y0]);
  assert.ok(worst < 0.03, `Off by ${worst.toFixed(3)} m at a tile edge`);
});

await check('A sun change repaints each streamed chunk once', { stream: true }, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  await app.streamed(page);
  // Painting is spread over frames, which are slow in software rendering: wait until the count stops rising.
  const paints = () => page.evaluate(async () => {
    const total = () => window.__slopeWalk.STREAM.group.children.reduce((s, m) => s + m.material.map.version, 0);
    for (let last = -1, same = 0; same < 4;) {
      await new Promise(r => setTimeout(r, 1000));
      const n = total(); same = n === last ? same + 1 : 0; last = n;
    }
    return window.__slopeWalk.STREAM.group.children.map(m => m.material.map.version);
  });
  await app.colour(page, 'slope');
  const before = await paints();
  await page.evaluate(() => { const el = document.getElementById('sunAz'); el.value = '120'; el.dispatchEvent(new Event('input')); });
  assert.deepEqual(await paints(), before.map(v => v + 1));
});

for (const stream of [false, true]) await check(`The 3D view comes back after a graphics reset, streaming ${stream ? 'on' : 'off'}`, { stream }, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  if (stream) await app.streamed(page);
  await page.evaluate(() => {
    const el = document.getElementById('contours'); el.value = [...el.options].find(o => +o.value).value; el.dispatchEvent(new Event('change'));
    window.__slopeWalk.setMode('drive');
  });
  await app.colour(page, 'img');
  await page.waitForTimeout(3000);
  await page.evaluate(async () => {
    const x = window.__slopeWalk.renderer.getContext().getExtension('WEBGL_lose_context');
    x.loseContext(); await new Promise(r => setTimeout(r, 500)); x.restoreContext();
  });
  await page.waitForTimeout(1000);
  if (stream) await app.streamed(page);
  await page.waitForFunction(() => window.__slopeWalk.mesh?.material.map?.channel === 1, null, { timeout: 60000 });
  const s = await page.evaluate(() => {
    const w = window.__slopeWalk, r = w.renderer;
    r.render(w.scene, w.cam);
    return { tris: r.info.render.triangles, contours: w.contourGroup.children.length };
  });
  assert.ok(s.tris > 50000, 'Only ' + s.tris + ' triangles drawn'); assert.ok(s.contours > 0);
});

await check('The main address opens the landing page, START opens the tool, and room links skip the landing page', {}, async ({ page }) => {
  const base = new URL('./', page.url()).href, file = () => new URL(page.url()).pathname.split('/').pop();
  const tool = () => page.waitForFunction(() => !!window.__slopeWalk, null, { timeout: 60000 });
  await page.goto(base);
  await page.waitForURL('**/landing.html');
  assert.equal(await page.locator('a[href="index.html"]').count(), 2);
  for (const link of ['.go.key', 'footer .key']) {
    await page.goto(base + 'landing.html');
    await page.locator(link).evaluate(a => a.click());
    await page.waitForURL('**/index.html');
    await tool();
  }
  await page.goto(base + '?room=ABCD');
  await tool();
  assert.equal(file(), '');
  await page.evaluate(() => sessionStorage.setItem('sw.mproom', JSON.stringify({ code: 'ABCD', role: 'guest' })));
  await page.goto(base);
  await tool();
  assert.equal(file(), '');
});

await app.stop();
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
