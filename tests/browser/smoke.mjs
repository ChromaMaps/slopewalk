// Browser smoke test in headless Chrome. Setup and use: tests/browser/README.md
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, AREA, syntheticFiles } from './harness.mjs';
import { namesIn, sectionOf, shardOf } from './sections.mjs';

const app = await start(), results = [], E = process.env, [part, parts] = (E.SW_SHARD || '1/1').split('/').map(Number);
const shard = shardOf(namesIn(readFileSync(new URL(import.meta.url), 'utf8')), parts), CI = !!E.GITHUB_ACTIONS, note = t => { if (E.GITHUB_STEP_SUMMARY) appendFileSync(E.GITHUB_STEP_SUMMARY, t + '\n'); };
async function check(name, options, body) {
  if (E.SW_ONLY && !new RegExp(E.SW_ONLY).test(name) || E.SW_SECTION && !sectionOf(name).includes(E.SW_SECTION) || shard.get(name) !== part) return;
  // On GitHub a check that fails gets a second try. If that passes, it is reported as unsteady: often a slow machine, sometimes a real fault
  for (let round = 1, last = CI ? 2 : 1; round <= last; round++) {
    const T0 = Date.now(), session = await app.open(options); let why = '';
    try { await body(session); assert.deepEqual(session.errors, [], 'Uncaught page errors'); }
    catch (e) { why = String(e.message).replace(/\x1b\[\d+m/g, '').split('\n').slice(0, 14).join('\n     '); const seen = await session.page.evaluate(() => ['toast', 'figPage', 'markUp'].map(i => document.getElementById(i)).map(e => e && `${e.id}: ${(e.querySelector?.('[role=status]') || e).textContent.slice(0, 160)}`).filter(Boolean).join(' | ')).catch(() => ''); if (seen) why += `\n     On the page: ${seen}`; }
    if (E.SW_SHOTS) await session.page.screenshot({ path: `${E.SW_SHOTS}/${results.length + 1}.png` }).catch(() => {});
    await session.context.close(); const secs = ((Date.now() - T0) / 1000).toFixed(0) + ' s';
    if (!why) { results.push(true); console.log(`ok   ${name} (${secs}${round > 1 ? ', second try' : ''})`); if (round > 1) { console.log(`::warning title=Passed only on the second try::${name}`); note(`- Unsteady, passed on the second try: ${name}`); } return; }
    console.log(`FAIL ${name}\n     ${why}`); if (round < last) continue;
    results.push(false); if (CI) { console.log(`::error title=${name.replace(/[:,%]/g, ' ')}::${why.replace(/%/g, '%25').replace(/\n/g, '%0A')}`); note(`- **Failed** (section ${sectionOf(name)}): ${name}\n\n  \`\`\`\n  ${why.replace(/\n/g, '\n  ')}\n  \`\`\``); }
  }
}

// Draw is a button of the Layers panel, and the georeferenced PDF is under File, Export
async function openTool(page, id) {
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  if (id === 'mkOpen' && await page.locator('#lyMenu').evaluate(e => e.classList.contains('hidden'))) await page.click('#lyFile');
  await page.click('#' + id);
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

await check('3D terrain streams inside the LiDAR folder, without public ground around it', { stream: true }, async ({ page, hits }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  await app.streamed(page);
  const s = await page.evaluate(() => ({ active: window.__slopeWalk.STREAM.active, ready: window.__slopeWalk.STREAM.stats.ready, fixed: window.__slopeWalk.mesh.visible }));
  assert.equal(s.active, true); assert.equal(s.ready, 16); assert.equal(s.fixed, false);
  assert.equal(hits.mapterhorn, 0, 'Public terrain was requested although a folder is open');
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
  // Guests arriving via QR / ?room= link stay locked to multiplayer-only even after leaving or pressing M/Tab.
  await page.keyboard.press('KeyM');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.body.classList.contains('bigmap')), false);
  assert.equal(await page.evaluate(() => document.body.classList.contains('mp-guest-only')), true);
  await page.evaluate(() => document.getElementById('mpLeave').onclick());
  assert.equal(await page.evaluate(() => document.body.classList.contains('mp-guest')), true);
  assert.equal(await page.evaluate(() => document.body.classList.contains('mp-guest-only')), true);
  assert.equal(await page.locator('#mpDlg').isVisible(), true);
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
  await page.goto(base + 'landing.html');
  await page.locator('.intro').click();
  await page.goto(base);
  await tool();
  assert.equal(file(), '', 'Skip intro was not remembered');
  await page.evaluate(() => localStorage.removeItem('sw.skipIntro'));
  await page.goto(base + '?room=ABCD');
  await tool();
  assert.equal(file(), '');
  await page.evaluate(() => sessionStorage.setItem('sw.mproom', JSON.stringify({ code: 'ABCD', role: 'guest' })));
  await page.goto(base);
  await tool();
  assert.equal(file(), '');
});

await check('A 2D profile loads elevation that is not in memory and fills holes from public data', {}, async ({ page }) => {
  await app.openFiles(page);
  await page.evaluate(() => window.__testMap.setZoom(16, { animate: false }));
  await page.locator('.mswitch button[data-k="lidar"]').first().click();
  await page.waitForFunction(() => window.__slopeWalk.LMAP.on && window.__slopeWalk.LMAP.n > 0 && !window.__slopeWalk.LMAP.busy, null, { timeout: 60000 });
  // From well inside the folder to 400 m outside it, with the view close on one tile
  const ends = await page.evaluate(([x0, y0, size]) => {
    const w = window.__slopeWalk, m = window.__testMap, ll = (E, N) => L.latLng(w.ll(E, N));
    m.setView(ll(x0 + 125, y0 + 125), 18, { animate: false });
    w.PROF2D.toggle(true);
    w.PROF2D.onMapClick(ll(x0 + 125, y0 + 125));
    w.PROF2D.onMapClick(ll(x0 + size + 400, y0 + 125));
    return w.PROF2D.points.filter(p => !isFinite(p.zNew)).length;
  }, [AREA.x0, AREA.y0, AREA.size]);
  await page.waitForFunction(() => { const p = window.__slopeWalk.PROF2D.points; return p.length > 40 && p.every(q => isFinite(q.zNew)); }, null, { timeout: 60000 });
  const s = await page.evaluate(([x0, size]) => {
    const p = window.__slopeWalk.PROF2D.points;
    return { inside: p.filter(q => q.E < x0 + size - 1).every(q => !q.pub), outside: p.filter(q => q.E > x0 + size + 1).every(q => q.pub), dashes: document.querySelectorAll('.profPub').length };
  }, [AREA.x0, AREA.size]);
  assert.deepEqual(s, { inside: true, outside: true, dashes: 1 }, 'Missing at first: ' + ends);
});

// A made-up polygon, line and point on the 2D LiDAR map. at: metres from the corner of the test area → the place on the screen
async function mapWithSites(page) {
  await app.openFiles(page); await app.loadArea(page);
  await page.evaluate(async ([x, y]) => { const w = window.__slopeWalk, c = (...p) => p.map(([e, n]) => w.ll(x + e, y + n).reverse().join(',')).join(' ');
    await w.loadKmz(new File([`<kml><Document><Placemark><name>Work area</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${c([400, 400], [600, 400], [600, 600], [400, 600], [400, 400])}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark><Placemark><name>Valve</name><Point><coordinates>${c([500, 650])}</coordinates></Point></Placemark></Document></kml>`], 'f.kml')); }, [AREA.x0, AREA.y0]);
  await app.lidarMap(page); await page.evaluate(([e, n]) => { const s = window.__slopeWalk; s.map.setView(s.ll(e, n), 16, { animate: false }); }, [AREA.x0 + 500, AREA.y0 + 500]); await page.waitForTimeout(500);
  const at = (x, y) => page.evaluate(([e, n]) => { const m = window.__slopeWalk.map, p = m.latLngToContainerPoint(window.__slopeWalk.ll(e, n)), r = m.getContainer().getBoundingClientRect(); return [p.x + r.x, p.y + r.y]; }, [AREA.x0 + x, AREA.y0 + y]);
  return { at, click: async (x, y) => { await page.mouse.click(...await at(x, y)); await page.waitForTimeout(400); }, bar: () => page.evaluate(() => document.querySelector('#mapAct:not(.hidden) .maMeta')?.textContent || ''),
    on: () => page.evaluate(() => { const s = window.__slopeWalk; return [['Identify', s.AB_INFRA.identifyArmed], ['Info', s.CHG.armed], ['Profile', s.PROF2D.armed], ['Measure', s.MEAS2D.armed]].filter(t => t[1]).map(t => t[0]).join(); }) };
}
await check('Map tools: a click on a site belongs to the tool that is on, and only one tool is on', {}, async ({ page }) => {
  const m = await mapWithSites(page);
  await page.click('#lidMeas'); await m.click(450, 500); await m.click(550, 500); assert.deepEqual([await page.evaluate(() => window.__slopeWalk.MEAS2D.count), await m.bar()], [2, '']);
  await page.click('#lidProf'); await m.click(450, 500); await m.click(550, 500); assert.equal(await page.evaluate(() => !!window.__slopeWalk.PROF2D.ends), true); assert.equal(await m.bar(), '');
  await page.click('#mapId'); await page.waitForFunction(() => window.__slopeWalk.AB_INFRA.identifyArmed); await page.click('#lidMeas'); assert.equal(await m.on(), 'Measure');
  await page.evaluate(() => window.__slopeWalk.CHG.arm(true)); assert.equal(await m.on(), 'Info'); await page.click('#mapId'); assert.equal(await m.on(), 'Identify'); await page.click('#mapPan'); assert.equal(await m.on(), '');
  await m.click(500, 500); assert.match(await m.bar(), /Work area/, 'With no tool on, a click selects the site');
  await page.evaluate(() => { const s = window.__slopeWalk; s.SITES_UI.replaceAll(s.SITES.filter(x => x.name !== 'Work area')); }); assert.equal(await m.bar(), '', 'The bar must not name a site that is gone');
});

await check('Map tools: Escape does one thing at a time', {}, async ({ page }) => {
  const m = await mapWithSites(page), big = () => page.evaluate(() => document.body.classList.contains('bigmap'));
  await page.click('#lidMeas'); await m.click(350, 700); await m.click(450, 700); await page.click('#measBox [data-m=add]'); await m.click(550, 720); await page.keyboard.press('Escape');
  assert.deepEqual([await page.evaluate(() => window.__slopeWalk.MEAS2D.count), await m.on()], [3, ''], 'Escape finishes a path and keeps it');
  await m.click(500, 500); await page.keyboard.press('Escape'); assert.equal(await page.locator('#measBox').count(), 0); assert.match(await m.bar(), /Work area/);
  await page.keyboard.press('Escape'); assert.deepEqual([await m.bar(), await big()], ['', true], 'Letting go of a site keeps the map open'); await page.keyboard.press('Escape'); assert.equal(await big(), false);
});

await check('Map tools: Shift with the zoom box draws no 3D box, and a drag that ends on a greyed-out button ends', {}, async ({ page }) => {
  const m = await mapWithSites(page), a = await m.at(420, 420), b = await m.at(580, 580), free = () => page.evaluate(() => window.__slopeWalk.map.dragging.enabled());
  await page.click('#mapZBox'); await page.keyboard.down('Shift'); await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move(...b, { steps: 4 }); await page.mouse.up(); await page.keyboard.up('Shift'); await page.waitForTimeout(500);
  assert.deepEqual([await m.bar(), await page.evaluate(() => window.__slopeWalk.BOX2D.hasBox)], ['', false]); await page.keyboard.press('Escape');
  await openTool(page, 'shOpen'); await page.keyboard.press('z'); const off = await page.locator('#shapes [data-t=combine]').boundingBox();
  await page.mouse.move(...a); await page.mouse.down(); assert.equal(await free(), false); await page.mouse.move(off.x + off.width / 2, off.y + off.height / 2, { steps: 4 }); await page.mouse.up(); await page.mouse.move(...b); assert.equal(await free(), true, 'The map can be dragged again');
});

await check('Map tools: closing the LiDAR leaves nothing of it on the 2D map', {}, async ({ page }) => {
  await mapWithSites(page); assert.ok(await page.evaluate(() => window.__slopeWalk.LMAP.n) > 0);
  await page.evaluate(() => { const E = window.__slopeWalk.EPOCHS; return E.remove(E.primaryId); }); await page.waitForFunction(() => !window.__slopeWalk.INDEX && window.__slopeWalk.LMAP.n === 0, null, { timeout: 10000 });
});

await check('Two clicks finish a measurement, a double-click does not load an area, and Add points continues', {}, async ({ page }) => {
  await app.openFiles(page);
  await page.locator('.mswitch button[data-k="lidar"]').first().click();
  await page.waitForFunction(() => window.__slopeWalk.LMAP.on);
  await page.locator('#lidMeas').click();
  const size = page.viewportSize(), x = size.width / 2, y = size.height / 2;
  await page.mouse.click(x - 80, y);
  await page.waitForTimeout(500);
  await page.mouse.dblclick(x + 80, y);
  await page.waitForTimeout(600);
  const state = () => page.evaluate(() => ({ armed: window.__slopeWalk.MEAS2D.armed, n: window.__slopeWalk.MEAS2D.count, pin: document.querySelectorAll('.swPin').length, area: [window.__slopeWalk.T.x0, window.__slopeWalk.T.y0] }));
  const area = await page.evaluate(() => [window.__slopeWalk.T.x0, window.__slopeWalk.T.y0]);
  assert.deepEqual(await state(), { armed: false, n: 2, pin: 0, area });
  await page.locator('#measBox [data-m="add"]').click();
  await page.mouse.click(x + 80, y + 70);
  await page.waitForTimeout(500);
  await page.mouse.click(x, y + 110);
  assert.deepEqual(await state(), { armed: true, n: 4, pin: 0, area });
});

await check('The 3D tape stops after two points, and Add point continues', {}, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page, 200);
  const s = await page.evaluate(() => {
    const { TAPE, T } = window.__slopeWalk, p = d => ({ E: T.cx + d, N: T.cy, z: 1000 }), out = [];
    const note = () => out.push([TAPE.on, TAPE.pts.length]);
    TAPE.start(); TAPE.pts.length = 0; TAPE.add(p(0)); note(); TAPE.add(p(10)); note();
    document.getElementById('tpAdd').click(); note(); TAPE.add(p(20)); note(); TAPE.add(p(30)); note();
    return out;
  });
  assert.deepEqual(s, [[true, 1], [false, 2], [true, 2], [true, 3], [true, 4]]);
});

await check('The space around local LiDAR can show HRDEM, a basemap or nothing', {}, async ({ page }) => {
  await app.openFiles(page);
  assert.equal(await page.locator('#lidBdr').count(), 0);
  assert.equal(await page.locator('#lidBg').isVisible(), false);
  await page.locator('.mswitch button[data-k="lidar"]').first().click();
  await page.waitForFunction(() => window.__slopeWalk.LMAP.on);
  assert.equal(await page.locator('#lidBg').isVisible(), true);
  assert.equal(await page.locator('#basemap').isVisible(), false);
  const layers = () => page.evaluate(() => { const u = []; window.__testMap.eachLayer(l => { if (l._url && !/Reference/.test(l._url)) u.push(/World_(\w+?)(_Map)?\//.exec(l._url)?.[1] || 'wms'); }); return { pub: window.__slopeWalk.PUB_LIDAR.on, base: u.filter(x => x !== 'wms') }; });
  assert.deepEqual(await layers(), { pub: true, base: ['Imagery'] });
  await page.locator('#lidBg').selectOption('topo');
  // Being on the map is not enough: the tiles must also be visible.
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#mapWrap .leaflet-tile-pane')).opacity === '1');
  assert.ok(await page.locator('.leaflet-tile-pane img.leaflet-tile-loaded').count() > 0, 'No outside tiles were drawn');
  assert.deepEqual(await layers(), { pub: false, base: ['Topo'] });
  await page.locator('#lidBg').selectOption('none');
  assert.deepEqual(await layers(), { pub: false, base: [] });
  await page.locator('.mswitch button[data-k="sat"]').first().click();
  assert.deepEqual(await layers(), { pub: false, base: ['Imagery'] });
});

await check('An empty identify click shows nothing', {}, async ({ page }) => {
  await app.openFiles(page);
  const n = await page.evaluate(() => { const w = window.__slopeWalk, c = window.__testMap.getCenter(); return w.AB_INFRA.identifyAt(c, null); });
  assert.equal(n, 0);
  assert.equal(await page.locator('.idPop').count(), 0);
});

await check('The QR card stays clear of the Multiplayer panel', {}, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page, 200);
  await page.addStyleTag({ content: '*{transition:none!important;animation:none!important}' });
  await page.locator('#tMp').click();
  await page.evaluate(() => { const q = document.getElementById('mpQR'); q.innerHTML = '<div style="width:210px;height:330px"></div>'; q.classList.remove('hidden'); });
  await page.waitForTimeout(200);
  const overlap = () => page.evaluate(() => {
    const a = document.getElementById('mpQR').getBoundingClientRect(), p = document.querySelector('.pnl.on');
    if (!a.width || !p) return false;
    const b = p.getBoundingClientRect();
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  });
  assert.equal(await overlap(), false);
  assert.equal(await page.locator('#mpQR').isVisible(), true);
  assert.equal(await page.locator('.pnl.on').count(), 1);
  await page.setViewportSize({ width: 420, height: 800 });
  await page.waitForTimeout(200);
  assert.equal(await overlap(), false);
});

await check('Tables load with columns in any order, from CSV and Excel', {}, async ({ page }) => {
  const load = async (name, buffer) => {
    await page.evaluate(() => { document.getElementById('csvMapDlg')?.remove(); });
    await page.setInputFiles('#kmzIn', { name, mimeType: 'application/octet-stream', buffer });
    await page.waitForFunction(n => document.getElementById('kmzStat').textContent.includes(n), name, { timeout: 20000 });
    return page.evaluate(() => window.__slopeWalk.SITES.map(s => [s.name, ...s.geoms[0].lonlat[0].map(v => +v.toFixed(4))]));
  };
  assert.deepEqual(await load('a.csv', Buffer.from('Remarks,LONG,Dia,Lat,Title\nok,-117.01,24,50.5,Site A\n')), [['Site A', -117.01, 50.5]]);
  assert.deepEqual(await load('b.csv', Buffer.from('Station;Location\nKP 1;"50 30 00 N, 117 15 00 W"\n')), [['KP 1', -117.25, 50.5]]);
  const book = await page.evaluate(async () => {
    const { xlsx } = await import('./src/convert.js');
    const blob = await xlsx([['Risk', 'Longitude', 'Site', 'Latitude'], ['High', -117.5, 'Toe & <crest>', 50.25]], JSZip, 'Sites', new Set([1, 3]));
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  assert.deepEqual(await load('c.xlsx', Buffer.from(book)), [['Toe & <crest>', -117.5, 50.25]]);
});

// A pipeline-sized file: 60 lines of 5,000 points. The page must stay usable while it loads.
const LONG = Array.from({ length: 60 }, (_, k) => Array.from({ length: 5000 }, (_, i) =>
  [+(-111.3 + 0.6 * i / 5000).toFixed(7), +(50.556 + k * 0.01 + 0.001 * Math.sin(i / 60)).toFixed(7)]));
for (const how of ['worker', 'fallback']) await check(`Dropping a large KMZ keeps the page responsive and keeps every point (${how})`, {}, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page, 200);
  await page.evaluate(how => { if (how === 'fallback') window.Worker = class { constructor() { throw Error('no worker'); } }; }, how);
  const longest = await page.evaluate(async lines => {
    const kml = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' + lines.map((l, k) => `<Placemark><name>Line ${k}</name><LineString><coordinates>${l.map(p => p.join(',') + ',0').join(' ')}</coordinates></LineString></Placemark>`).join('') + '</Document></kml>';
    const point = '<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>Lone point</name><Point><coordinates>-111,50.55</coordinates></Point></Placemark></kml>';
    const dt = new DataTransfer(), zip = new JSZip(); zip.file('doc.kml', kml);
    dt.items.add(new File([await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' })], 'long.kmz')); dt.items.add(new File([point], 'point.kml'));
    let last = performance.now(), worst = 0;
    const id = setInterval(() => { const t = performance.now(); worst = Math.max(worst, t - last); last = t; }, 10);
    document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    while (window.__slopeWalk.SITES.length !== lines.length + 1) await new Promise(r => setTimeout(r, 50));
    await new Promise(r => setTimeout(r, 300)); clearInterval(id);
    return worst;
  }, LONG);
  if (how === 'worker') assert.ok(longest < 1500, `The page froze for ${Math.round(longest)} ms`);
  const lines = () => page.evaluate(() => window.__slopeWalk.SITES.filter(s => s.kind === 'line').map(s => s.geoms[0].lonlat));
  assert.deepEqual(await lines(), LONG);
  const drawn = await page.evaluate(() => { let n = 0; window.__slopeWalk.scene.traverse(o => { if (o.isLineSegments && o.geometry.attributes.color) n += o.geometry.attributes.position.count; }); return n; });
  assert.ok(drawn > 50, 'The line is not drawn on the 3D ground');
  await page.waitForFunction(() => /Saved/.test(document.getElementById('siteSaveStatus').textContent), null, { timeout: 20000 });
  // Put the record back in the form that earlier versions saved, then reload
  if (how === 'fallback') await page.evaluate(() => new Promise((done, fail) => {
    const open = indexedDB.open('slopewalk'); open.onerror = fail;
    open.onsuccess = () => {
      const db = open.result, st = db.transaction('kv', 'readwrite').objectStore('kv'), get = st.get('sites_v1');
      get.onsuccess = () => {
        const r = get.result; r.items.forEach(s => { s.geoms = s.geoms.map(g => g.flat ? { type: g.type, lonlat: Array.from({ length: g.flat.length / 2 }, (_, i) => [g.flat[2 * i], g.flat[2 * i + 1]]) } : g); });
        st.put(r, 'sites_v1').onsuccess = () => { db.close(); done(); };
      };
    };
  }));
  await page.reload();
  await page.waitForFunction(() => window.__slopeWalk?.SITES?.length === 61, null, { timeout: 30000 });
  assert.deepEqual(await lines(), LONG);
});

await check('The wheel glides the 2D map: no tick is lost, and the point under the cursor stays put', {}, async ({ page }) => {
  await page.evaluate(() => { if (!document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); });
  await page.waitForTimeout(500);
  await page.evaluate(() => { __testMap.setView([50.55, -111], 10, { animate: false }); window.__z = new Set(); __testMap.on('zoom', () => window.__z.add(__testMap.getZoom())); });
  const under = () => page.evaluate(() => { const p = __testMap.containerPointToLatLng([600, 400]); return [p.lat, p.lng]; });
  await page.mouse.move(600, 400);
  const before = await under();
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(60); }
  await page.waitForFunction(() => !__testMap._wheelGliding, null, { timeout: 10000 });
  const [zoom, steps] = await page.evaluate(() => [__testMap.getZoom(), window.__z.size]), after = await under();
  assert.ok(Math.abs(zoom - 13) < 0.02, 'Six ticks should zoom in three levels, not ' + (zoom - 10));
  assert.ok(steps > 8, 'Only ' + steps + ' zoom steps');
  assert.ok(Math.hypot(before[0] - after[0], before[1] - after[1]) < 0.002, 'The map moved away from the cursor');
});

await check('Walk and fly: drag looks, the wheel goes from first to third person, and the cursor reads the ground', {}, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page, 200);
  await page.evaluate(() => { if (document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); document.querySelector('[data-mode=walk]').click(); });
  await page.waitForTimeout(800);
  const behind = () => page.evaluate(() => localStorage.getItem('sw.tp') === '1'), locked = () => page.evaluate(() => !!document.pointerLockElement);
  await page.mouse.move(500, 520);
  await page.mouse.click(500, 520);
  await page.waitForTimeout(400);
  assert.equal(await locked(), false, 'A click must not capture the mouse');
  await page.waitForFunction(() => document.getElementById('readTitle').textContent === 'Cursor' && /\d/.test(document.getElementById('rSlope').textContent), null, { timeout: 10000 });
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(400);
  assert.equal(await behind(), true, 'Wheel out should step behind the walker');
  const heading = () => page.evaluate(() => { const v = window.__slopeWalk.orbit.object.getWorldDirection(window.__slopeWalk.orbit.target.clone()); return Math.atan2(v.x, -v.z); });
  const h0 = await heading();
  await page.mouse.down(); await page.mouse.move(600, 520, { steps: 8 }); await page.mouse.up();
  const turn = await heading() - h0;
  assert.ok(turn < -0.4 && turn > -0.8, 'A drag to the right should swing the view left like the truck, not ' + turn);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -100);
  await page.waitForTimeout(400);
  assert.equal(await behind(), false, 'Wheel in should return to first person');
});

await check('More than 16 loose LiDAR files are all indexed', {}, async ({ page }) => {
  const files = syntheticFiles(), more = files.slice(0, 4).map(f => ({ ...f, name: 'copy_' + f.name }));
  await page.setInputFiles('#fileIn', [...files, ...more]);
  await page.waitForFunction(() => /^18 tiles indexed/.test(document.getElementById('idxStat').textContent), null, { timeout: 60000 });
});

await check('LiDAR headers and overview heights read in the worker match the page', {}, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page, 200);
  const r = await page.evaluate(async () => {
    const { T, CONVERT } = window.__slopeWalk, make = URL.createObjectURL;
    let blob; URL.createObjectURL = b => { blob = b; return make(b); };
    await CONVERT.run({ what: 'area', fmt: 'tif', epsg: +T.epsg, cell: 0 });
    URL.createObjectURL = make;
    const file = new File([blob], 'a.tif'), img = await (await GeoTIFF.fromBlob(file)).getImage(), fd = img.fileDirectory;
    const w = new Worker('./src/overview-worker.js'), ask = m => new Promise(done => { w.onmessage = e => done(e.data); w.postMessage({ id: 1, file, ...m }); });
    const head = await ask({ head: true }), out = { box: img.getBoundingBox(), epsg: +T.epsg, head: head.out, error: head.error, raw: fd.Compression == null || fd.Compression === 1 };
    if (out.raw) {
      const iw = img.getWidth(), ih = img.getHeight(), [z] = await img.readRasters(), n = 20;
      const o = await ask({ p: { iw, ih, sw: n, sh: n, bpp: 4, sf: 3, le: img.littleEndian, offsets: Float64Array.from(fd.TileOffsets || fd.StripOffsets, Number), rps: fd.RowsPerStrip || ih, tw: fd.TileWidth || 0, th: fd.TileLength || 0 } });
      out.bad = 0; for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) { const v = z[Math.floor((r + 0.5) * ih / n) * iw + Math.floor((c + 0.5) * iw / n)], q = o.out[r * n + c]; if (v !== q && !(v !== v && q !== q)) out.bad++; }
    }
    return out;
  });
  assert.ok(r.head, 'The worker could not read the header: ' + r.error);
  [r.head.x0, r.head.y0, r.head.x1, r.head.y1].forEach((v, i) => assert.ok(Math.abs(v - r.box[i]) < 1e-6));
  assert.equal(r.head.epsg, r.epsg);
  assert.equal(r.bad ?? 0, 0);
});

await check('Pipeline tiles read in a worker and drawn in batches keep their hover text and filters', {}, async ({ page, context }) => {
  // Stand-ins for the tile libraries: a tile is JSON, with one row of pipelines per substance and 100 lines per tile.
  // Like the real archive, each tile repeats what lies up to 80 units past its edges.
  const Z = 12, X0 = 737, Y0 = 1326, lonOf = x => x / 2 ** Z * 360 - 180, latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** Z))) * 180 / Math.PI;
  const rows = [['Natural Gas', 'Operating', 0.2], ['Crude Oil', 'Operating', 0.5], ['Crude Oil', 'Abandoned', 0.8]];
  const lines = rows.flatMap(([sub, st, y], r) => Array.from({ length: 400 }, (_, i) =>
    ({ sub, st, lic: `${r}${i}`, line: '1', co: 'Test Co', y: Math.round(y * 4096), a: Math.round(i * 40.96), b: Math.round((i + 1) * 40.96) })));
  const lat = r => latOf(Y0 + rows[r][2]), lon = f => lonOf(X0 + f);
  const js = body => r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body });
  await context.route(/npm\/pmtiles@/, js(`const all = ${JSON.stringify(lines)}; export class PMTiles { constructor(s) {} async getHeader() { return { maxZoom: ${Z} }; } async getMetadata() { return {}; }
    async getZxy(z, x, y) { if (y !== ${Y0}) return null; const o = (x - ${X0}) * 4096, near = all.filter(l => l.b > o - 80 && l.a < o + 4176);
      return { data: new TextEncoder().encode(JSON.stringify(near.map(({ a, b, y, ...properties }) => ({ properties, g: [{ x: Math.max(-80, a - o), y }, { x: Math.min(4176, b - o), y }] })))) }; } }`));
  await context.route(/npm\/pbf@/, js('export default class { constructor(b) { this.b = b; } }'));
  await context.route(/npm\/@mapbox\/vector-tile@/, js(`const lonlat = (p, x, y, z) => [(p.x / 4096 + x) / 2 ** z * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * (p.y / 4096 + y) / 2 ** z))) * 180 / Math.PI];
    export class VectorTile { constructor(p) { const a = JSON.parse(new TextDecoder().decode(p.b)); this.layers = { x: { length: a.length, feature: i => ({ type: 2, extent: 4096, properties: a[i].properties, loadGeometry: () => [a[i].g],
      toGeoJSON: (x, y, z) => ({ properties: a[i].properties, geometry: { type: 'LineString', coordinates: a[i].g.map(q => lonlat(q, x, y, z)) } }) }) } }; } }`));
  await context.route(/terraform\/data\/pipelines\.json/, r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"parts":[{"url":"a","size":9}]}' }));
  await page.evaluate(([a, b]) => { document.getElementById('bigBtn').click(); __testMap.setView([a, b], 12, { animate: false }); window.__slopeWalk.AB_INFRA.setPipes(true); }, [lat(1), lon(2)]);
  const count = n => page.waitForFunction(v => window.__slopeWalk.AB_INFRA.state.pipeCount === v, n, { timeout: 15000 });
  await count(800);                                                       // operating lines only, the default, and none twice at a tile edge
  const at = (lat, lng) => page.evaluate(([a, b]) => { const p = __testMap.latLngToContainerPoint([a, b]); return [p.x, p.y]; }, [lat, lng]);
  const tip = async (lat, lng) => { const [x, y] = await at(lat, lng); await page.mouse.move(x - 30, y); await page.waitForTimeout(80); await page.mouse.move(x, y); await page.waitForTimeout(120); return page.evaluate(() => document.querySelector('.leaflet-tooltip.sw')?.textContent || ''); };
  assert.match(await tip(lat(0), lon(1.985)), /AER Licence 0\d+-1.*Natural Gas.*Test Co/);
  const first = await tip(lat(1), lon(1.985)), second = await tip(lat(1), lon(2.205));
  assert.match(first, /Crude Oil/);
  assert.notEqual(first, second, 'The text must follow the cursor from one line to the next');
  assert.equal(await tip(lat(2), lon(1.985)), '', 'Abandoned lines are filtered out');
  await page.evaluate(() => window.__slopeWalk.AB_INFRA.setFilter('', 'Crude Oil'));
  await count(800);
  assert.match(await tip(lat(2), lon(1.985)), /Crude Oil/);
  // A click on a line shows its details, but not while a tool is measuring
  const click = async (la, lo) => { await page.mouse.click(...await at(la, lo)); await page.waitForTimeout(450); }, popup = () => page.evaluate(() => document.querySelector('.leaflet-popup-content')?.innerText || '');
  await click(lat(1), lon(1.985)); assert.match(await popup(), /AER Licence[\s\S]*Crude Oil/); await page.locator('.leaflet-popup-close-button').click(); await page.waitForTimeout(400);
  await page.locator('.mswitch button[data-k="lidar"]').first().click(); await page.waitForFunction(() => window.__slopeWalk.LMAP.on); await page.click('#lidMeas');
  await click(lat(1), lon(1.985)); await click(lat(1), lon(2.205)); assert.deepEqual([await page.evaluate(() => window.__slopeWalk.MEAS2D.count), await popup()], [2, '']);
  await page.evaluate(() => window.__slopeWalk.AB_INFRA.setPipes(false));
  await count(0);
});

await check('Exported zips open in another reader with the same contents', {}, async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { Zip } = await import('./src/zip.js'), z = new Zip(JSZip), text = 'pipeline é '.repeat(50000), bytes = Uint8Array.from({ length: 70001 }, (_, i) => i * 7 & 255);
    z.file('doc.kml', text); z.file('ünit/a.bin', bytes); z.file('empty.txt', '');
    const out = [];
    for (const compress of [true, false]) {
      const back = await JSZip.loadAsync(await z.blob('application/zip', compress), { checkCRC32: true });
      const b = await back.file('ünit/a.bin').async('uint8array');
      out.push(await back.file('doc.kml').async('string') === text, b.length === bytes.length && b.every((v, i) => v === bytes[i]), await back.file('empty.txt').async('string') === '');
    }
    return out;
  });
  assert.deepEqual(r, Array(6).fill(true));
});

await check('Several LiDAR files convert into a chosen folder, without overwriting, and a bad file is skipped', {}, async ({ page }) => {
  const files = syntheticFiles().slice(0, 4), bad = { name: 'broken.tif', mimeType: 'image/tiff', buffer: Buffer.from('not a tiff') };
  await page.evaluate(() => { window.showDirectoryPicker = () => navigator.storage.getDirectory(); });
  const convert = async () => {
    await page.evaluate(() => window.__slopeWalk.CONVERT.open('file'));
    await page.setInputFiles('#cvIn', [...files, bad]);
    await page.click('#convDlg [data-a=go]');
    await page.waitForFunction(() => !document.getElementById('convDlg'), null, { timeout: 30000 });
    return page.evaluate(() => document.getElementById('toast').textContent);
  };
  assert.match(await convert(), /Skipped 1: broken\.tif/);
  await convert();
  const made = await page.evaluate(async () => { const out = []; for await (const [n, h] of (await navigator.storage.getDirectory()).entries()) out.push([n, (await h.getFile()).size]); return out.sort(); });
  assert.deepEqual(made.map(m => m[0]), ['synthetic_0_0_26912 (2).tif', 'synthetic_0_0_26912.tif', 'synthetic_1_0_26912 (2).tif', 'synthetic_1_0_26912.tif']);
  assert.ok(made.every(m => m[1] > 1000));
});

await check('A large site export leaves the page responsive, and polygon holes survive export, import and reload', {}, async ({ page }) => {
  const ring = (a, b) => [[a, a], [b, a], [b, b], [a, b], [a, a]].map(([x, y]) => `${-111 + x},${50 + y}`).join(' ');
  const long = Array.from({ length: 150000 }, (_, i) => `${(-112 + i * 1e-5).toFixed(6)},50.${100000 + i % 1000}`).join(' ');
  const kml = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Hole</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${ring(0, 0.1)}</coordinates></LinearRing></outerBoundaryIs><innerBoundaryIs><LinearRing><coordinates>${ring(0.03, 0.05)}</coordinates></LinearRing></innerBoundaryIs></Polygon></Placemark><Placemark><name>Long</name><LineString><coordinates>${long}</coordinates></LineString></Placemark></Document></kml>`;
  const holes = () => page.evaluate(() => window.__slopeWalk.SITES.map(s => (s.geoms[0].holes || []).map(h => h.length)));
  await page.setInputFiles('#kmzIn', { name: 'a.kml', mimeType: 'text/xml', buffer: Buffer.from(kml) });
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 2, null, { timeout: 20000 });
  assert.deepEqual(await holes(), [[5], []]);
  const save = async fmt => {
    const wait = page.waitForEvent('download');
    const gap = await page.evaluate(async f => {
      let last = performance.now(), worst = 0; const id = setInterval(() => { const t = performance.now(); worst = Math.max(worst, t - last); last = t; }, 5);
      await window.__slopeWalk.CONVERT.run({ what: 'sites', fmt: f, epsg: 26912, cell: 0 }); clearInterval(id); return worst;
    }, fmt);
    assert.ok(gap < 600, `${fmt} froze the page for ${Math.round(gap)} ms`);
    return (await wait).path();
  };
  for (const fmt of ['shp', 'dxf', 'geojson']) await save(fmt);
  const back = readFileSync(await save('kmz'));
  await page.waitForFunction(() => /Saved/.test(document.getElementById('siteSaveStatus').textContent), null, { timeout: 20000 });
  await page.reload();
  await page.waitForFunction(() => window.__slopeWalk?.SITES?.length === 2, null, { timeout: 30000 });
  assert.deepEqual(await holes(), [[5], []]);
  await page.setInputFiles('#kmzIn', { name: 'back.kmz', mimeType: 'application/zip', buffer: back });
  await page.waitForFunction(() => document.getElementById('kmzStat').textContent.includes('back.kmz'), null, { timeout: 20000 });
  assert.deepEqual(await holes(), [[5], []]);
  assert.equal(await page.evaluate(() => window.__slopeWalk.SITES[1].geoms[0].count), 150000);
});

await check('Terrain exports as a GeoTIFF that reads back with the same heights', {}, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page, 200);
  const worst = await page.evaluate(async () => {
    const { T, CONVERT } = window.__slopeWalk, make = URL.createObjectURL;
    let blob; URL.createObjectURL = b => { blob = b; return make(b); };
    await CONVERT.run({ what: 'area', fmt: 'tif', epsg: +T.epsg, cell: 0 });
    URL.createObjectURL = make;
    const img = await (await GeoTIFF.fromBlob(blob)).getImage(), [z] = await img.readRasters(), [x0, , , y1] = img.getBoundingBox();
    if (img.getWidth() !== T.nx || x0 !== T.x0 || y1 !== T.y1 || img.getGeoKeys().ProjectedCSTypeGeoKey !== +T.epsg) return Infinity;
    return z.reduce((m, v, i) => Math.max(m, Math.abs(v - T.H[i])), 0);
  });
  assert.ok(worst < 1e-3, 'Heights differ by ' + worst);
});

// ArcGIS and NRCan stand-ins for the failure cases below
const CORS = { 'access-control-allow-origin': '*' };

await check('Watercourses beyond the first page of a busy area are loaded', {}, async ({ page, context }) => {
  const total = 2300, cap = 1000, centre = [53.155, -113.965];
  let last = null;                                  // the final creek of the cell in the middle of the view
  await context.route('**/geospatial.alberta.ca/**', r => {
    const u = new URL(r.request().url()), q = u.searchParams, [w, s, e, n] = q.get('geometry').split(',').map(Number), at = +(q.get('resultOffset') || 0);
    // Like the real service: without a sort order, pages repeat what was already sent
    const from = q.has('orderByFields') ? at : 0, features = [];
    if (u.pathname.includes('/72/')) for (let i = from; i < Math.min(total, from + cap); i++) {
      const x = w + (e - w) * ((i % 50) + 0.5) / 50, y = s + (n - s) * (Math.floor(i / 50) + 0.5) / (total / 50);
      features.push({ type: 'Feature', id: `${w},${s},${i}`, properties: { NAME: i === total - 1 ? 'Last Creek' : '', FEATURE_TYPE: 'STR-PER' }, geometry: { type: 'LineString', coordinates: i === total - 1 ? [[w, centre[0]], [e, centre[0]]] : [[x, y], [x + 0.0004, y + 0.0004]] } });
    }
    if (features.length && from + cap >= total && w <= centre[1] && e >= centre[1] && s <= centre[0] && n >= centre[0]) last = from;
    return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify({ type: 'FeatureCollection', features, properties: { exceededTransferLimit: at + cap < total && features.length > 0 } }) });
  });
  // One cell of the request grid fills the view
  await page.evaluate(() => { document.getElementById('bigBtn').click(); __testMap.fitBounds([[53.13, -113.99], [53.18, -113.94]], { animate: false }); window.__slopeWalk.AB_INFRA.setHydro(true); });
  await page.waitForFunction(() => { const s = window.__slopeWalk.AB_INFRA.state; return !s.busy && s.hydroCount > 0; }, null, { timeout: 20000 });
  const r = await page.evaluate(at => {
    const { AB_INFRA } = window.__slopeWalk, hits = AB_INFRA.identifyAt(L.latLng(at));
    return { hits, note: AB_INFRA.state.note, text: document.querySelector('.idPop')?.textContent || '' };
  }, centre);
  assert.equal(last, 2000, 'The last page was never requested');
  assert.match(r.text, /Last Creek/);
  assert.doesNotMatch(r.note, /partial/);
});

await check('A watercourse that crosses two request cells is drawn once', {}, async ({ page, context }) => {
  let cells = 0;
  await context.route('**/geospatial.alberta.ca/**', r => {
    const u = new URL(r.request().url()), withId = /OBJECTID/.test(u.searchParams.get('outFields')), mine = u.pathname.includes('/72/');
    if (mine) cells++;
    const creek = { type: 'Feature', ...(withId && { id: 7 }), properties: { NAME: 'Long Creek', FEATURE_TYPE: 'STR-PER' }, geometry: { type: 'LineString', coordinates: [[-114.1, 53.13], [-113.8, 53.12]] } };
    return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify({ type: 'FeatureCollection', features: mine ? [creek] : [] }) });
  });
  await page.evaluate(() => { document.getElementById('bigBtn').click(); __testMap.setView([53.125, -114], 12, { animate: false }); window.__slopeWalk.AB_INFRA.setHydro(true); });
  await page.waitForFunction(() => { const s = window.__slopeWalk.AB_INFRA.state; return !s.busy && s.hydroCount > 0; }, null, { timeout: 20000 });
  assert.ok(cells > 1, 'The view must cover more than one cell');
  assert.equal(await page.evaluate(() => window.__slopeWalk.AB_INFRA.state.hydroCount), 1);
});

await check('When NRCan does not answer, only the first load waits for it', {}, async ({ page, context }) => {
  let asked = 0;
  await context.route('**/stac/api/**', r => { asked++; return r.fulfill({ status: 503, headers: CORS, body: '' }); });
  const load = () => page.evaluate(async () => {
    const name = performance.getEntriesByType('resource').map(r => r.name).find(n => n.includes('/src/hrdem.js'));
    const m = await import(name), r = await m.loadPublicDem({ lat: 50.55 + Math.random() / 100, lon: -111, radius: 300 });
    return { source: r.source, down: m.nrcanDown?.() };
  });
  const first = await load(), n = asked, second = await load();
  assert.ok(n > 0); assert.equal(asked, n, 'The failed service was asked again at once');
  assert.equal(first.down, true); assert.equal(second.source, first.source);
});

await check('Ground ends at the edge of the LiDAR folder, and local heights are exact up to it', { stream: true }, async ({ page }) => {
  // The folder ends in the middle of the 250 m chunks
  const shift = 100, files = syntheticFiles().map(f => f.name.endsWith('.asc') ? { ...f, buffer: Buffer.from(f.buffer.toString().replace(/xllcorner (\d+)/, (_, x) => 'xllcorner ' + (+x + shift))) } : f);
  await page.setInputFiles('#fileIn', files);
  await page.waitForFunction(() => window.__slopeWalk.T && window.__slopeWalk.mesh, null, { timeout: 90000 });
  await page.evaluate(([e, n]) => window.__slopeWalk.loadArea(e, n, 200), [AREA.x0 + shift + 200, AREA.y0 + 500]);
  await app.streamed(page);
  await page.waitForFunction(() => !window.__slopeWalk.STREAM.stats.filling, null, { timeout: 30000 });
  const r = await page.evaluate(([x0, y0, d]) => {
    const h = window.__slopeWalk.STREAM.heightAt, truth = (e, n) => 1000 + 30 * Math.sin((e - d - x0) / 90) + 25 * Math.cos((n - y0) / 70) + 0.05 * (e - d - x0);
    let outside = 0, holes = 0, worst = 0;
    for (let n = y0 + 20; n < y0 + 980; n += 12) {
      for (let e = x0 - 200; e < x0 + d - 2; e += 12) if (Number.isFinite(h(e, n))) outside++;
      for (let e = x0 + d + 3; e < x0 + 500; e += 12) { const z = h(e, n); if (Number.isFinite(z)) worst = Math.max(worst, Math.abs(z - truth(e, n))); else holes++; }
    }
    return { outside, holes, worst };
  }, [AREA.x0, AREA.y0, shift]);
  assert.equal(r.outside, 0, r.outside + ' points past the edge have ground that is not from the folder');
  assert.equal(r.holes, 0, r.holes + ' points inside the folder have no ground');
  assert.ok(r.worst < 0.05, `Local heights moved by ${r.worst.toFixed(3)} m`);
});

await check('Streamed LiDAR from the folder does not wait for a slow NRCan, and one search serves all chunks', { stream: true }, async ({ page, context }) => {
  let free, asked = 0;
  const held = new Promise(done => { free = done; });
  await context.route('**/stac/api/**', async r => { asked++; await held; return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: '{"features":[]}' }).catch(() => {}); });
  // The folder ends inside the 250 m chunks, so its outer chunks also need public heights
  const shift = 100, files = syntheticFiles().map(f => f.name.endsWith('.asc') ? { ...f, buffer: Buffer.from(f.buffer.toString().replace(/xllcorner (\d+)/, (_, x) => 'xllcorner ' + (+x + shift))) } : f);
  await page.setInputFiles('#fileIn', files);
  await page.waitForFunction(() => window.__slopeWalk.T && window.__slopeWalk.mesh, null, { timeout: 90000 });
  await page.evaluate(([e, n]) => window.__slopeWalk.loadArea(e, n, 200), [AREA.x0 + shift + 400, AREA.y0 + 500]);
  // Every chunk with folder data is ready while NRCan is still silent
  await page.waitForFunction(([x0, y0]) => {
    const c = window.__slopeWalk.STREAM.chunksForMap().filter(c => c.x0 >= x0 && c.x0 < x0 + 1000 && c.y0 >= y0 && c.y0 < y0 + 1000);
    return c.length >= 16 && c.every(c => c.state === 'ready');
  }, [AREA.x0, AREA.y0], { timeout: 12000 });
  const gap = () => page.evaluate(([x, y]) => window.__slopeWalk.STREAM.heightAt(x, y), [AREA.x0 + 50, AREA.y0 + 500]);
  assert.ok(Number.isNaN(await gap()), 'Public heights cannot be here yet');
  free();
  await page.waitForFunction(() => { const s = window.__slopeWalk.STREAM.stats; return s.ready === s.total && !s.filling; }, null, { timeout: 60000 });
  assert.ok(Number.isNaN(await gap()), 'Public HRDEM should not stream outside local LiDAR folder');
  assert.equal(asked, 0, 'NRCan STAC should not be queried when local LiDAR is loaded');
  assert.ok(asked <= 8, `${asked} searches for one small area`);
});

await check('A big lake is split into triangles once, in a worker, however often the terrain changes', { stream: true }, async ({ page, context }) => {
  const [lat, lon] = await page.evaluate(([e, n]) => { proj4.defs('EPSG:26912') || proj4.defs('EPSG:26912', '+proj=utm +zone=12 +datum=NAD83 +units=m +no_defs'); const [x, y] = proj4('EPSG:26912', 'EPSG:4326', [e, n]); return [y, x]; }, [AREA.x0 + 500, AREA.y0 + 500]);
  await context.route('**/geospatial.alberta.ca/**', async r => {
    const u = new URL(r.request().url()), features = [];
    if (u.pathname.includes('/107/')) {
      const ring = Array.from({ length: 3001 }, (_, i) => { const a = (i % 3000) / 3000 * 2 * Math.PI, k = 1 + 0.1 * Math.sin(a * 40); return [lon + 0.002 * k * Math.cos(a), lat + 0.0013 * k * Math.sin(a)]; });
      const island = Array.from({ length: 41 }, (_, i) => { const a = -(i % 40) / 40 * 2 * Math.PI; return [lon + 0.0005 * Math.cos(a), lat + 0.0003 * Math.sin(a)]; });
      features.push({ type: 'Feature', id: 9, properties: { NAME: 'Big Lake', FEATURE_TYPE: 'LAKE-PER' }, geometry: { type: 'Polygon', coordinates: [ring, island] } });
    }
    return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify({ type: 'FeatureCollection', features }) });
  });
  await page.evaluate(() => {
    window.__sent = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) { if (m?.sizes) window.__sent++; return post.call(this, m, ...rest); };
  });
  await app.openFiles(page);
  await app.loadArea(page);
  await app.streamed(page);
  await page.evaluate(() => window.__slopeWalk.AB_INFRA.setHydro(true));
  // Blue surface area, seen from above
  const area = () => page.evaluate(() => {
    let sum = 0;
    window.__slopeWalk.scene.traverse(o => {
      if (!o.isMesh || o.material.color?.getHex() !== 0x5c94b8) return;
      const p = o.geometry.attributes.position.array;
      for (let i = 0; i < p.length; i += 9) sum += Math.abs((p[i + 3] - p[i]) * (p[i + 8] - p[i + 2]) - (p[i + 6] - p[i]) * (p[i + 5] - p[i + 2])) / 2;
    });
    return sum;
  });
  await page.waitForFunction(() => { let n = 0; window.__slopeWalk.scene.traverse(o => { if (o.isMesh && o.material.color?.getHex() === 0x5c94b8) n++; }); return n > 0; }, null, { timeout: 20000 });
  const first = await area();
  for (let i = 0; i < 5; i++) await page.evaluate(() => window.__slopeWalk.AB_INFRA.onCoverage());
  await page.waitForTimeout(300);
  // Metres per degree at this latitude. The wavy edge adds half a percent.
  const m = 111320, truth = Math.PI * m * m * Math.cos(lat * Math.PI / 180) * (0.002 * 0.0013 * 1.005 - 0.0005 * 0.0003);
  assert.ok(Math.abs(first / truth - 1) < 0.01, `Lake area ${Math.round(first)} m2, expected ${Math.round(truth)}`);
  assert.ok(Math.abs(await area() - first) < 1);
  assert.equal(await page.evaluate(() => window.__sent), 1);
});

const patrolOn = page => page.waitForFunction(() => document.getElementById('apGo').classList.contains('on'), null, { timeout: 20000 });
const heliAt = page => page.evaluate(() => { const { heli, T } = window.__slopeWalk; return { E: heli.pos.x + T.cx, N: T.cy - heli.pos.z, agl: heli.agl, v: Math.hypot(heli.vel.x, heli.vel.z) }; });

await check('A patrol flies a long KMZ line past the ground that was loaded at the start, and hovers where the LiDAR ends', { stream: true }, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  await app.streamed(page);
  const [x, y] = [AREA.x0 + 500, AREA.y0 + 500], edge = AREA.x0 + AREA.size;      // 200 m around x, y was loaded; the line leaves the folder and goes on
  await page.evaluate(async ([x, y]) => {
    const p = [[x - 100, y], [x + 40000, y]].map(([e, n]) => window.__slopeWalk.ll(e, n).reverse().join(',')).join(' ');
    await window.__slopeWalk.loadKmz(new File([`<kml><Document><Placemark><name>Long line</name><LineString><coordinates>${p}</coordinates></LineString></Placemark></Document></kml>`], 'long.kml'));
    window.__slopeWalk.setMode('heli');
  }, [x, y]);
  await page.waitForFunction(() => /Long line \(40\.1 km\)/.test(document.getElementById('apLine').textContent), null, { timeout: 15000 });
  await page.evaluate(() => { const { heli } = window.__slopeWalk; heli.pos.y += 60; heli.landed = false; heli.agl = 60; heli.yaw = Math.PI / 2; document.getElementById('apSpd').value = '200'; document.getElementById('apGo').click(); });
  await patrolOn(page);
  await page.waitForFunction(e => { const { heli, T } = window.__slopeWalk; return heli.pos.x + T.cx > e; }, x + 260, { timeout: 60000 });
  const b = await heliAt(page);
  assert.ok(Math.abs(b.N - y) < 30, `${Math.round(b.N - y)} m off the line`);
  assert.ok(b.agl > 40 && b.agl < 110, `${Math.round(b.agl)} m up`);
  // The KMZ line is drawn on the ground around the helicopter
  await page.waitForFunction(() => {
    const { heli, scene } = window.__slopeWalk; let hit = false;
    scene.traverse(o => { const b = o.isLineSegments && o.geometry.attributes.color && o.geometry.boundingSphere; if (b && b.radius > 300 && Math.hypot(b.center.x - heli.pos.x, b.center.z - heli.pos.z) < 1000) hit = true; });
    return hit;
  }, null, { timeout: 15000 });
  // No ground from elsewhere past the folder: it slows down before the edge, stays in the air and keeps the patrol on
  await page.waitForFunction(e => { const { heli, T } = window.__slopeWalk; return heli.pos.x + T.cx > e && Math.hypot(heli.vel.x, heli.vel.z) < 1; }, edge - 30, { timeout: 90000 });
  const c = await heliAt(page);
  assert.ok(c.E < edge + 5, `${Math.round(c.E - edge)} m past the edge`); assert.ok(c.agl > 40 && c.agl < 110, `${Math.round(c.agl)} m up at the edge`);
  await patrolOn(page);
  await page.keyboard.press('KeyA', { delay: 200 });
  assert.equal(await page.evaluate(() => document.getElementById('apGo').classList.contains('on')), false, 'A flight key must take over');
});

await check('A patrol follows an AER licence across tiles, from pieces, without the lines of other licences', { stream: true }, async ({ page, context }) => {
  // One licence in three pieces over 40 tiles at zoom 11, another licence beside it
  const [lat, lon] = await page.evaluate(([e, n]) => { const w = proj4('+proj=utm +zone=12 +datum=NAD83 +units=m +no_defs', 'EPSG:4326', [e, n]); return [w[1], w[0]]; }, [AREA.x0 + 500, AREA.y0 + 500]);
  const X = (lon + 180) / 360, Y = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2, wide = 40 / 2048;
  const props = (lic, sub) => ({ lic, line: '1', co: 'Test Pipelines Inc.', st: 'Operating', sub });
  const lines = [[0, 0.3], [0.3, 0.7], [0.7, 1]].map(([a, b]) => ({ p: props('500', 'Crude Oil'), a: X - 0.0002 + a * wide, b: X - 0.0002 + b * wide, y: Y })).concat({ p: props('900', 'Natural Gas'), a: X - 0.0002, b: X + 0.0005, y: Y + 0.000004 });
  const js = body => r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: CORS, body });
  await context.route(/npm\/pmtiles@/, js(`const all = ${JSON.stringify(lines)}; export class PMTiles { constructor(s) {} async getHeader() { return { maxZoom: 13 }; } async getMetadata() { return {}; }
    async getZxy(z, x, y) { const n = 2 ** z, u = v => Math.round(v * 4096), on = all.filter(l => l.y * n >= y && l.y * n < y + 1 && l.b * n > x && l.a * n < x + 1);
      return { data: new TextEncoder().encode(JSON.stringify(on.map(l => ({ properties: l.p, g: [{ x: Math.max(-80, u(l.a * n - x)), y: u(l.y * n - y) }, { x: Math.min(4176, u(l.b * n - x)), y: u(l.y * n - y) }] })))) }; } }`));
  await context.route(/npm\/pbf@/, js('export default class { constructor(b) { this.b = b; } }'));
  await context.route(/npm\/@mapbox\/vector-tile@/, js(`export class VectorTile { constructor(p) { const a = JSON.parse(new TextDecoder().decode(p.b)); this.layers = { x: { length: a.length, feature: i => ({ type: 2, extent: 4096, properties: a[i].properties, loadGeometry: () => [a[i].g] }) } }; } }`));
  await context.route(/terraform\/data\/pipelines\.json/, r => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: '{"parts":[{"url":"a","size":9}]}' }));
  await app.openFiles(page);
  await app.loadArea(page);
  await app.streamed(page);
  await page.evaluate(() => { window.__slopeWalk.AB_INFRA.setPipes(true); window.__slopeWalk.setMode('heli'); });
  await page.waitForFunction(() => /Licence 500/.test(document.getElementById('apLine').textContent) && /Licence 900/.test(document.getElementById('apLine').textContent), null, { timeout: 20000 });
  await page.evaluate(() => { const s = document.getElementById('apLine'); s.value = [...s.options].find(o => /Licence 500/.test(o.textContent)).value; document.getElementById('apGo').click(); });
  await patrolOn(page);
  const km = +(await page.evaluate(() => document.getElementById('toast').textContent)).match(/([\d.]+) km at/)[1], all = wide * 40075.017 * Math.cos(lat * Math.PI / 180);
  assert.ok(Math.abs(km / all - 1) < 0.02, `${km} km to fly, the licence is ${all.toFixed(1)} km`);
});

await check('Identify shows the details of KMZ lines, polygons and points on the map and in 3D', {}, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  const at = await page.evaluate(async ([x, y]) => {
    const w = window.__slopeWalk, c = (...p) => p.map(([e, n]) => w.ll(x + e, y + n).reverse().join(',')).join(' ');
    const long = Array.from({ length: 6000 }, (_, i) => [300 + i / 20, 560]);   // long enough for the compact line form
    await w.loadKmz(new File([`<kml><Document><Folder><name>Lines</name>
      <Placemark><name>Test main</name><ExtendedData><Data name="Diameter"><value>NPS 20 &lt;i&gt;</value></Data></ExtendedData><LineString><coordinates>${c([300, 500], [600, 500])}</coordinates></LineString></Placemark>
      <Placemark><name>Dense line</name><LineString><coordinates>${c(...long)}</coordinates></LineString></Placemark></Folder>
      <Placemark><name>Work area</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${c([300, 400], [600, 400], [600, 460], [300, 460], [300, 400])}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
      <Placemark><name>Valve 7</name><description>Closed</description><Point><coordinates>${c([450, 620])}</coordinates></Point></Placemark></Document></kml>`], 'f.kml'));
    window.__went = 0;
    return { line: w.ll(x + 400, y + 500), dense: w.ll(x + 400, y + 560), poly: w.ll(x + 350, y + 430), point: w.ll(x + 450, y + 620), none: w.ll(x + 200, y + 300) };
  }, [AREA.x0, AREA.y0]);
  await page.evaluate(() => document.getElementById('bigBtn').click());
  await page.evaluate(p => __testMap.setView(p, 17, { animate: false }), at.line);
  assert.equal(await page.locator('#mapHead > button').count(), 0, 'The map needs no close button of its own');
  await page.locator('#mapId').click();
  const click = async p => { await page.evaluate(() => __testMap.closePopup()); await page.waitForTimeout(400); const [x, y] = await page.evaluate(p => { __testMap.setView(p, 17, { animate: false }); const q = __testMap.latLngToContainerPoint(p), r = document.getElementById('map').getBoundingClientRect(); return [q.x + r.x, q.y + r.y]; }, p); await page.mouse.click(x, y); await page.waitForTimeout(250); return page.evaluate(() => [...document.querySelectorAll('.idPop .idWrap')].at(-1)?.innerText || ''); };
  const line = await click(at.line);
  assert.match(line, /Test main[\s\S]*Folder: Lines[\s\S]*Diameter: NPS 20 <i>/);
  assert.match(await click(at.dense), /Dense line/);
  assert.match(await click(at.poly), /Work area[\s\S]*Polygon/);
  assert.match(await click(at.point), /Valve 7[\s\S]*Closed/);
  assert.ok(await page.evaluate(() => document.body.classList.contains('bigmap') && window.__slopeWalk.AB_INFRA.identifyArmed), 'An identify click must not leave the map');
  // The Map button closes the map. While it fades out, a click already belongs to the 3D view
  assert.equal(await page.evaluate(() => { document.getElementById('tMap').click(); return !!document.elementFromPoint(500, 350).closest('#mapOv'); }), false, 'The closing map still takes clicks');
  await page.waitForFunction(() => !document.body.classList.contains('bigmap'));
  // 3D: look straight down at each feature and click it
  await page.evaluate(() => window.__slopeWalk.setMode('orbit'));
  await page.locator('#tIdentify3').click();
  const in3D = async (dx, dy) => {
    const [x, y] = await page.evaluate(([e, n]) => {
      const w = window.__slopeWalk, { cam, T, orbit } = w, X = e - T.cx, Z = T.cy - n, Y = w.heightAt(e, n) - T.z0;
      orbit.target.set(X, Y, Z); cam.position.set(X, Y + 120, Z + 60); orbit.update(); cam.updateMatrixWorld();
      const v = orbit.target.clone().project(cam);
      return [innerWidth * (v.x + 1) / 2, innerHeight * (1 - v.y) / 2];
    }, [AREA.x0 + dx, AREA.y0 + dy]);
    await page.waitForTimeout(400); await page.mouse.click(x, y); await page.waitForTimeout(300);
    return page.evaluate(([x, y, e, n]) => { const w = window.__slopeWalk, c = document.getElementById('id3d'); if (!c.classList.contains('hidden')) return c.innerText; const p = w.cam.position, g = w.pick(x, y), el = document.elementFromPoint(x, y); window.__miss = JSON.stringify({ on: document.body.className, el: (el?.id || el?.className || el?.tagName) + '', cam: [p.x, p.y, p.z].map(v => v | 0), hit: g && [g.x + w.T.cx - e, w.T.cy - g.z - n].map(v => v | 0), mode: w.mode, toast: document.getElementById('toast').textContent, armed: document.getElementById('tIdentify3').getAttribute('aria-pressed') }); return ''; }, [x, y, AREA.x0 + dx, AREA.y0 + dy]);
  };
  const first = await in3D(400, 500); assert.match(first, /Test main[\s\S]*Diameter: NPS 20/, first || 'Nothing under the click: ' + await page.evaluate(() => window.__miss));
  assert.match(await in3D(420, 560), /Dense line/);
  assert.match(await in3D(350, 430), /Work area/);
  assert.match(await in3D(450, 620), /Valve 7/);
  assert.equal(await in3D(550, 370), '');
});

await check('Settings has no intro buttons, and the helicopter and fly mode are fast', { stream: true }, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  await app.streamed(page);
  assert.equal(await page.evaluate(() => /intro/i.test(document.getElementById('p_set').textContent)), false);
  // Physics alone, so the result does not depend on the frame rate of the test machine
  const v = await page.evaluate(() => {
    const w = window.__slopeWalk; w.setMode('heli');
    const top = boostAmt => { const s = w.heli; Object.assign(s, { landed: false, rpm: 1, agl: 100 }); s.vel.set(0, 0, 0); const at = s.pos.clone(); at.y += 100;
      for (let i = 0; i < 120 * 30; i++) { s.pos.copy(at); w.stepHeli(s, 1 / 120, { fwd: 1, right: 0, col: 0, yaw: 0, boost: !!boostAmt, boostAmt }); } return Math.hypot(s.vel.x, s.vel.z) * 3.6; };
    return [top(0), top(1)];
  });
  assert.ok(v[0] > 230 && v[0] < 270 && v[1] > 550 && v[1] < 650, v.map(Math.round).join(' and ') + ' km/h');
});

await check('Attribute table: sort, edit with Undo, move a point, columns, rows, filtered export, and edits survive a reload', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const text = await page.evaluate(([x, y]) => ['Name,Latitude,Longitude,Priority,Visits', ...[['Site 10', 480, 500, 'High', 12], ['Site 2', 520, 500, 'Low', 3], ['Site 1', 500, 520, '', 100]].map(([n, e, m, p, v]) => [n, ...window.__slopeWalk.ll(x + e, y + m), p, v].join(','))].join('\n'), [AREA.x0, AREA.y0]);
  await page.setInputFiles('#kmzIn', { name: 'visits.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  await page.evaluate(() => { if (document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); window.__slopeWalk.setMode('orbit'); });
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  await page.click('#layers [data-k="n:k:a1"]'); await page.click('#lySel [data-a=table]');
  const heads = () => page.evaluate(() => [...document.querySelectorAll('#attr .atH [data-c] span')].map(e => e.textContent)), H = await heads();
  const column = async t => page.evaluate(c => [...document.querySelectorAll(`#attr .atL [data-c="${c}"]`)].map(e => e.textContent), (await heads()).indexOf(t));
  const cell = (r, t) => page.locator(`#attr .atL[data-r="${r}"] [data-c="${H.indexOf(t)}"]`), head = t => page.locator(`#attr .atH [data-c="${H.indexOf(t)}"]`);
  const site = (n, k) => page.evaluate(([n, k]) => { const s = window.__slopeWalk.SITES.find(s => s.name === n); return k in s ? s[k] : s.data[k]; }, [n, k]);
  const type = async (r, t, v) => { await cell(r, t).dblclick(); await page.keyboard.press('Control+a'); await page.keyboard.type(v); await page.keyboard.press('Enter'); };
  await head('Visits').click(); assert.deepEqual(await column('Visits'), ['3', '12', '100'], 'Numbers sort as numbers');
  await head('Priority').click(); assert.equal((await column('Priority')).at(-1), '', 'Empty cells stay last');
  await head('Priority').click(); assert.equal((await column('Priority')).at(-1), ''); await head('Priority').click();
  assert.deepEqual(await column('Name'), ['Site 10', 'Site 2', 'Site 1'], 'A third click gives the order of the file');
  // Two edits of the same cell right after each other: Enter moved to the row below, and the second one must not land there
  await page.evaluate(c => { const at = () => document.querySelector(`#attr .atL[data-r="1"] [data-c="${c}"]`), go = v => { for (const d of [1, 2]) at().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: d })); const i = document.querySelector('#attr .atE'); i.value = v; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); }; go('First'); go('Second'); }, H.indexOf('Priority'));
  assert.deepEqual([await site('Site 2', 'Priority'), await site('Site 1', 'Priority') || ''], ['Second', '']); await type(1, 'Priority', 'Low');
  await type(1, 'Priority', 'Urgent'); assert.equal(await site('Site 2', 'Priority'), 'Urgent');
  await page.keyboard.press('Control+z'); assert.equal(await site('Site 2', 'Priority'), 'Low');
  await type(1, 'Priority', 'Urgent');
  const E = await site('Site 2', 'E'), N = await site('Site 2', 'N');
  await type(1, 'Easting', String(E + 5));
  assert.ok(Math.abs(await site('Site 2', 'E') - E - 5) < .02 && Math.abs(await site('Site 2', 'N') - N) < .02, 'A new easting moves the point east only');
  await type(1, 'Latitude', 'nonsense'); assert.ok(Math.abs(await site('Site 2', 'N') - N) < .02, 'A position that makes no sense is refused');
  await cell(0, 'Name').click(); await cell(2, 'Name').click({ modifiers: ['Shift'] });
  await page.waitForFunction(() => document.querySelectorAll('.lbl.sel').length === 3);
  await page.locator('#attr .atL[data-r="2"] .atC[data-c="3"]').click(); await page.keyboard.press('Delete');
  assert.equal(await page.evaluate(() => window.__slopeWalk.SITES.length), 3, 'Delete key clears cell only, never deletes row');
  await page.keyboard.press('Control+z');
  await page.locator('#attr .atL[data-r="2"] .atC.num').click(); await page.click('#attr [data-b=del]'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 2);
  await page.keyboard.press('Control+z'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3); assert.deepEqual(await column('Name'), ['Site 10', 'Site 2', 'Site 1']);
  await page.click('#attr [data-b=col]'); await page.keyboard.type('Status'); await page.keyboard.press('Enter');
  assert.ok((await heads()).includes('Status'));
  await page.fill('#atQ', 'urgent'); assert.deepEqual(await column('Name'), ['Site 2']);
  await page.click('#attr [data-b=out]');
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('.lyCtx button', { hasText: 'CSV' }).click()]), out = readFileSync(await d.path(), 'utf8').trim().split(/\r?\n/);
  assert.equal(out.length, 2); assert.match(out[0], /Status/); assert.match(out[1], /Urgent/);
  await page.waitForFunction(() => document.getElementById('siteSaveStatus').textContent === 'Saved on this device');
  await page.reload(); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  assert.equal(await site('Site 2', 'Priority'), 'Urgent'); assert.ok(Math.abs(await site('Site 2', 'E') - E - 5) < .02);
});

await check('Layers panel: each sites file is a layer with its own colour, see-through and place, and survives a reload', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const ll = (x, y) => page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n).join(','), [AREA.x0 + x, AREA.y0 + y]);
  const drop = (name, text) => page.evaluate(([n, t]) => { const d = new DataTransfer(); d.items.add(new File([t], n)); dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); }, [name, text]);
  const count = n => page.waitForFunction(v => window.__slopeWalk.SITES.length === v, n), key = k => page.locator(`#layers [data-k="${k}"]`);
  await drop('one.csv', `name,lat,lon\nA,${await ll(480, 500)}\nB,${await ll(520, 500)}`); await count(2);
  await drop('two.csv', `name,lat,lon\nC,${await ll(500, 520)}`); await count(3);
  await page.evaluate(() => { if (document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); window.__slopeWalk.setMode('orbit'); });
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  const names = () => page.evaluate(() => [...document.querySelectorAll('#lyList [data-k^="n:k:"] .nm')].map(e => e.textContent));
  assert.deepEqual(await names(), ['two.csv', 'one.csv'], 'The newest file is on top');
  await key('n:k:a1').click(); await page.click('.lyCols [aria-label=Red]');
  await page.evaluate(() => { const f = document.getElementById('lyFade'); f.value = '50'; for (const t of ['input', 'change']) f.dispatchEvent(new Event(t, { bubbles: true })); });
  const look = () => page.evaluate(() => { const o = {}; window.__slopeWalk.scene.traverse(x => { if (x.userData.pinSites) o[x.userData.pinSites[0].name] = [x.material.opacity, x.instanceColor.array[0] > .7 && x.instanceColor.array[1] < .1]; }); return o; });
  assert.deepEqual(await look(), { A: [.5, true], C: [1, false] }, 'Only the picked layer changes');
  await key('n:k:a1').click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Move up' }).click();
  assert.deepEqual(await names(), ['one.csv', 'two.csv']);
  await key('n:k:a2').click(); await page.keyboard.press('Delete'); await count(2); await page.click('#lyUndo button'); await count(3);
  assert.deepEqual(await names(), ['one.csv', 'two.csv']);
  await page.waitForFunction(() => document.getElementById('siteSaveStatus').textContent === 'Saved on this device');
  await page.reload(); await count(3);
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  await page.waitForSelector('#lyList [data-k^="n:k:"]');
  assert.deepEqual(await names(), ['one.csv', 'two.csv']);
  await page.locator('#lyList [data-k^="n:k:"]').first().click();
  assert.equal(await page.locator('#lyFade').inputValue(), '50');
  assert.equal(await page.locator('.lyCols .on').getAttribute('aria-label'), 'Red');
});

await check('Layers panel: attributes in a KMZ description become columns, and a line with a label point stays a line', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const at = (x, y) => page.evaluate(([e, n]) => { const [a, b] = window.__slopeWalk.ll(e, n); return `${b},${a}`; }, [AREA.x0 + x, AREA.y0 + y]);
  const [a, b] = [await at(480, 500), await at(520, 500)], line = `<LineString><coordinates>${a} ${b}</coordinates></LineString>`;
  const kml = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
    <Placemark><description><![CDATA[Made-up line<BR><B>LineName</B> = Test 1<BR><B>Status</B> = Operating<BR><B>Size</B> = 610.0000000<BR>]]></description>${line}</Placemark>
    <Placemark><name>Table one</name><description><![CDATA[<table><tr><td>Owner</td><td>A &amp; B</td></tr><tr><td>Name</td><td>Other</td></tr></table>]]></description><Point><coordinates>${a}</coordinates></Point></Placemark>
    <Placemark><name>With label</name><description>Plain words</description><MultiGeometry><Point><coordinates>${a}</coordinates></Point>${line}</MultiGeometry></Placemark></Document></kml>`;
  await page.setInputFiles('#kmzIn', { name: 'made-up.kml', mimeType: 'application/xml', buffer: Buffer.from(kml) });
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  const got = await page.evaluate(() => window.__slopeWalk.SITES.map(s => ({ name: s.name, kind: s.kind, desc: s.desc, data: s.data, shapes: s.geoms.length })));
  assert.deepEqual(got[0], { name: 'Test 1', kind: 'line', desc: 'Made-up line', data: { LineName: 'Test 1', Status: 'Operating', Size: '610' }, shapes: 1 });
  assert.equal(got[1].name, 'Table one'); assert.equal(got[1].data.Owner, 'A & B'); assert.equal(got[1].data['Name (file)'], 'Other');
  assert.deepEqual([got[2].kind, got[2].shapes, got[2].desc], ['line', 1, 'Plain words']);
});

await check('Layers panel: Delete in a table opened from the panel takes the chosen row, not the layer, and long text keeps its lines', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const [lat, lon] = await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 500, AREA.y0 + 500]);
  await page.setInputFiles('#kmzIn', { name: 'rows.csv', mimeType: 'text/csv', buffer: Buffer.from(`name,lat,lon,Weather\nA,${lat},${lon},"First line\nSecond line"\nB,${lat},${lon},x\nC,${lat},${lon},y\n`) });
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  await page.click('#layers [data-k^="n:k:"]'); await page.click('#lySel [data-a=table]');
  const names = () => page.evaluate(() => window.__slopeWalk.SITES.map(s => s.name).join());
  // Delete key clears cell only (never deletes a row); explicit Delete rows button deletes the row
  await page.locator('#attr .atL[data-r="1"] [data-c="1"]').click(); await page.keyboard.press('Delete');
  assert.equal(await names(), 'A,B,C', 'Delete on a cell clears cell only, keeping the row');
  await page.keyboard.press('Control+z');
  await page.locator('#attr .atL[data-r="1"] .atC.num').click(); await page.keyboard.press('Delete');
  assert.equal(await page.evaluate(() => window.__slopeWalk.SITES.length), 3, 'Delete on row number never deletes the row');
  await page.keyboard.press('Control+z');
  await page.locator('#attr .atL[data-r="1"] .atC.num').click(); await page.click('#attr [data-b=del]');
  assert.equal(await names(), 'A,C'); assert.ok(await page.locator('#attr').isVisible());
  await page.keyboard.press('Control+z'); assert.equal(await names(), 'A,B,C');
  const c = await page.evaluate(() => [...document.querySelectorAll('#attr .atH [data-c] span')].findIndex(e => e.textContent === 'Weather')), cell = page.locator(`#attr .atL[data-r="0"] [data-c="${c}"]`);
  const value = () => page.evaluate(() => window.__slopeWalk.SITES[0].data.Weather);
  await cell.dblclick(); assert.equal(await page.locator('#attr textarea').inputValue(), 'First line\nSecond line');
  await page.keyboard.press('Enter'); assert.equal(await value(), 'First line\nSecond line', 'Opening a cell changes nothing');
  await cell.dblclick(); await page.keyboard.press('Control+End'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('Third'); await page.keyboard.press('Enter');
  assert.equal(await value(), 'First line\nSecond line\nThird');
  // Excel-style multi-cell range + Ctrl+D fill down + Backspace clear + Selected filter + Poly Select tool
  await page.locator(`#attr .atL[data-r="1"] [data-c="${c}"]`).click();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Control+d');
  assert.equal(await page.evaluate(() => window.__slopeWalk.SITES[2].data.Weather), 'x', 'Ctrl+D fills down across selected range');
  await page.keyboard.press('Backspace');
  assert.equal(await page.evaluate(() => window.__slopeWalk.SITES[1].data.Weather || ''), '', 'Backspace clears selected cells');
  assert.equal(await names(), 'A,B,C', 'Backspace clears cells without deleting rows');
  await page.keyboard.press('Control+z');
  await page.click('#attr [data-b="selOnly"]');
  assert.equal(await page.locator('#attr .atL').count(), 2, 'Selected filter shows only selected rows');
  await page.click('#attr [data-b="selOnly"]');
  await page.click('#shOpen');
  assert.equal(await page.locator('#shapes [data-t="select"]').isEnabled(), true, 'Poly Select tool is available in Draw bar');
  // Ctrl+H Find & Replace + Freeze Name column
  await page.locator(`#attr .atL[data-r="1"] [data-c="${c}"]`).click();
  await page.keyboard.press('Control+h');
  await page.fill('#atFindIn', 'x'); await page.fill('#atRepIn', 'Rain');
  await page.click('#attr [data-b="repAll"]');
  assert.equal(await page.evaluate(() => window.__slopeWalk.SITES[1].data.Weather), 'Rain', 'Ctrl+H replaces text across table');
  assert.equal(await page.locator('#attr .atH .atC.pin').count(), 1, 'Name column is frozen by default');
});

await check('Layers panel: a long list stays quick, with a short list in Sites and search for the rest', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const [lat, lon] = await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 500, AREA.y0 + 500]);
  await page.setInputFiles('#kmzIn', { name: 'many.csv', mimeType: 'text/csv', buffer: Buffer.from('name,lat,lon\n' + Array.from({ length: 5000 }, (_, i) => `Spot ${i},${lat + i / 1e4},${lon}`).join('\n')) });
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 5000);
  const list = await page.evaluate(() => [document.querySelectorAll('#siteList .site').length, document.getElementById('siteList').lastElementChild.textContent]);
  assert.deepEqual(list, [300, '4,700 more. Search to find them.']);
});

await check('Draw: a polygon and a line on the 2D map, split, combine and Undo, kept after a reload', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  await page.evaluate(() => { if (!document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); }); await page.waitForTimeout(400);
  const list = () => page.evaluate(() => window.__slopeWalk.SITES.map(s => [s.name, s.kind, s.geoms.length].join(' '))), tool = t => page.click(`#shapes [data-t="${t}"]`), { width, height } = page.viewportSize(), X = Math.round(width / 2), Y = Math.round(height / 2);
  const path = async pts => { for (const [x, y] of pts) { await page.mouse.click(X + x, Y + y); await page.waitForTimeout(320); } await page.keyboard.press('Enter'); await page.waitForTimeout(250); };
  await openTool(page, 'shOpen'); await tool('area'); await path([[0, 0], [120, 0], [120, 90], [0, 90]]);
  assert.deepEqual(await list(), ['Polygon 1 poly 1']);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'seName'); await page.keyboard.type('Slide');
  await tool('split'); await path([[-20, 40], [140, 50]]); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 2, null, { timeout: 5000 }); assert.deepEqual(await list(), ['Slide 1 poly 1', 'Slide 2 poly 1']);
  await tool('combine'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 1); assert.deepEqual(await list(), ['Slide poly 1']);
  await page.keyboard.press('Control+z'); assert.equal((await list()).length, 2); await page.keyboard.press('Control+z'); assert.deepEqual(await list(), ['Slide poly 1']);
  await tool('line'); await path([[-90, 0], [-40, 40]]); await page.keyboard.press('Tab');
  // A line that starts on the end of another one touches it, so the two combine into one
  await tool('line'); await path([[-38, 43], [0, -20]]);
  const ends = await page.evaluate(() => window.__slopeWalk.SITES.slice(1).map(s => s.geoms[0].lonlat)); assert.deepEqual(ends[1][0], ends[0][1], 'It snaps to the corner that is there');
  await tool('done'); assert.ok(!await page.locator('.shBar').isVisible());
  await page.waitForFunction(() => document.getElementById('siteSaveStatus').textContent === 'Saved on this device');
  await page.reload(); await page.waitForFunction(() => window.__slopeWalk?.SITES.length === 3); assert.deepEqual(await list(), ['Slide poly 1', 'Line 1 line 1', 'Line 2 line 1']);
});

await check('Pins: a dropped pin is a flag with a colour and no type, and sites from a CSV are diamonds that turn and then rest', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  await page.keyboard.press('f'); await page.waitForSelector('#pinCard:not(.hidden)'); assert.doesNotMatch(await page.innerText('#pinCard'), /Bulge|Debris|Crack|Scarp/i);
  assert.equal(await page.locator('#pcCols button').count(), 7); await page.fill('#pcNote', 'Wet ground'); await page.click('#pcCols [title=Blue]');
  assert.deepEqual(await page.evaluate(() => { const { PINS } = window.__slopeWalk, p = PINS.list[0]; return [p.obj.children[1].material.color.getHexString(), PINS.lastEdit[1], PINS.csv().split('\r\n')[1].split(',').slice(0, 3)]; }), ['1e88e5', 3, ['P-01', 'Blue', 'Wet ground']]);
  await page.click('#pcDone'); await page.evaluate(() => window.__slopeWalk.setMode('orbit')); const still = await page.evaluate(async () => { const { renderer } = window.__slopeWalk; await new Promise(r => setTimeout(r, 1500)); const a = renderer.info.render.frame; await new Promise(r => setTimeout(r, 1200)); return renderer.info.render.frame - a; }); assert.ok(still <= 2, `A flag keeps the view drawing: ${still}`);
  await page.evaluate(async () => { const { T, ll, loadKmz } = window.__slopeWalk, [lat, lon] = ll((T.x0 + T.x1) / 2, (T.y0 + T.y1) / 2); await loadKmz(new File([`Name,Latitude,Longitude\nMade up 1,${lat},${lon}\nMade up 2,${lat + .0003},${lon}\n`], 'made-up.csv')); });
  const head = () => page.evaluate(() => { let o; window.__slopeWalk.scene.traverse(x => { if (x.userData.pinSites) o = x; }); return o && [o.geometry.type, o.count]; }); await page.waitForFunction(() => { let n = 0; window.__slopeWalk.scene.traverse(x => { if (x.userData.pinSites) n++; }); return n; });
  assert.deepEqual(await head(), ['OctahedronGeometry', 2]); const turning = await page.evaluate(async () => { const { renderer } = window.__slopeWalk; dispatchEvent(new PointerEvent('pointermove')); await new Promise(r => setTimeout(r, 300)); const a = renderer.info.render.frame; await new Promise(r => setTimeout(r, 1500)); return renderer.info.render.frame - a; }); assert.ok(turning >= 3, `The diamonds do not turn: ${turning}`);
  await page.evaluate(() => { document.documentElement.dataset.motion = 'reduced'; });
});

await check('Room: after a lost connection a guest keeps the ground, a removed or bad pin does no harm, and Follow me goes on when the host is back', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page); await page.evaluate(() => { if (document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); });
  // A relay that only this test speaks for
  await page.evaluate(() => { window.__sent = []; window.WebSocket = class { constructor() { window.__ws = this; this.readyState = 1; this.bufferedAmount = 0; setTimeout(() => this.onopen?.(), 0); } send(d) { window.__sent.push(d); } close() { this.readyState = 3; } }; window.__say = m => window.__ws.onmessage({ data: m instanceof Uint8Array ? m.slice().buffer : JSON.stringify(m) }); });
  await page.evaluate(() => { document.getElementById('mpHost').onclick(); }); await page.waitForFunction(() => window.__sent.length); const me = await page.evaluate(() => JSON.parse(window.__sent[0]).id);
  const host = { id: 'H', name: 'Host', color: '#3aa0e0', host: true }, mine = { id: me, name: 'Tester', color: '#e0a43a' }, enter = (more = {}) => page.evaluate(m => window.__say(m), { t: 'welcome', you: me, color: '#e0a43a', host: 'H', hostOnline: true, players: [host, mine], hasArea: true, states: {}, follow: null, locked: false, ...more });
  await enter({ host: me, players: [{ ...mine, host: true }], hasArea: false }); await page.waitForFunction(() => window.__sent.some(d => typeof d !== 'string'));
  // The same area goes out as the same bytes after the room was emptied
  await page.evaluate(() => { const b = window.__sent.filter(d => typeof d !== 'string'); window.__area = b[0]; window.__head = JSON.parse(window.__sent.find(d => typeof d === 'string' && d.includes('"area"'))); window.__slopeWalk.MP._drop(); }); await page.waitForFunction(() => window.__sent.at(-1)?.includes?.('"hello"')); await enter({ host: me, players: [{ ...mine, host: true }], hasArea: false });
  await page.waitForFunction(() => window.__sent.filter(d => typeof d !== 'string').length === 2); assert.ok(await page.evaluate(() => { const b = window.__sent.filter(d => typeof d !== 'string'); return b[1].length === b[0].length && b[1].every((v, i) => v === b[0][i]); }), 'The host sends other bytes for the same area');
  await page.evaluate(() => document.getElementById('mpLeave').click());
  const area = () => page.evaluate(() => { window.__say({ ...window.__head, from: 'H' }); window.__say(window.__area); }), state = (n, more) => page.evaluate(([k, o]) => { const { T, MP } = window.__slopeWalk; window.__say({ t: 'S', p: { bad: { m: 'walk', gps: 1, lat: 1e9, lon: 1e9, z: 0 }, H: { m: 'walk', E: (T.x0 + T.x1) / 2, N: (T.y0 + T.y1) / 2, z: T.z0 + 20, y: 0, v: { b: 'm', k: 'truck', pin: [k, (T.x0 + T.x1) / 2, (T.y0 + T.y1) / 2, T.z0 + 20], pi: [k, 3, 0, 'made up ' + k], ...o } } } }); }, [n, more]);
  await page.evaluate(() => { document.getElementById('mpCode').value = 'ABCD'; document.getElementById('mpJoin').onclick(); }); await page.fill('#mpDlgName', 'Tester'); await page.click('#mpDlgGo'); await page.waitForFunction(() => window.__sent.at(-1)?.includes?.('"guest"')); await enter(); await area();
  await page.waitForFunction(() => window.__slopeWalk.T.pkg && window.__slopeWalk.mode === 'walk', null, { timeout: 60000 }); await state(7); await page.evaluate(() => { window.__T = window.__slopeWalk.T; window.__say({ t: 'follow', on: true }); });
  await page.waitForFunction(() => window.__slopeWalk.MP._follow && window.__slopeWalk.mode === 'orbit'); const pins = () => page.evaluate(() => window.__slopeWalk.PINS.list.map(p => p.note)); assert.deepEqual(await pins(), ['made up 7']);
  // The host drops out and comes back: following goes on, and my own removal of the pin holds
  await page.evaluate(() => document.querySelector('#pinList .pn button').click()); await page.evaluate(m => window.__say(m), { t: 'roster', players: [mine], host: 'H', hostOnline: false, left: 'H' }); assert.equal(await page.evaluate(() => window.__slopeWalk.MP._follow), false);
  await page.evaluate(m => window.__say(m), { t: 'roster', players: [host, mine], host: 'H', hostOnline: true }); await state(7); await page.waitForFunction(() => window.__slopeWalk.MP._follow); assert.deepEqual(await pins(), []);
  await area(); await page.waitForTimeout(1500); assert.ok(await page.evaluate(() => window.__T === window.__slopeWalk.T && window.__slopeWalk.mode === 'orbit'), 'The ground was built again');
  // No answer to my positions: the socket is dead even if it looks open
  await page.evaluate(() => { document.getElementById('followStop').click(); window.__n = window.__sent.length; const now = performance.now.bind(performance), raf = window.requestAnimationFrame; performance.now = () => now() + (window.__skip || 0); window.requestAnimationFrame = f => raf.call(window, t => f(t + (window.__skip || 0))); });
  await page.waitForFunction(() => window.__sent.slice(window.__n).some(d => typeof d === 'string' && d.includes('"t":"s"'))); await page.evaluate(() => { window.__ws.dead = 1; window.__skip = 25000; }); await page.waitForFunction(() => !window.__ws.dead, null, { timeout: 15000 });
});

await check('Instruments: hidden ones cannot be clicked, and kept ones move to the coordinate system of the LiDAR', {}, async ({ page }) => {
  await page.evaluate(() => window.__slopeWalk.INSTR.build('name,longitude,latitude,type\nSAA-1,-117,50.55,SAA', 'made-up.csv', true)); const x = () => page.evaluate(() => Math.round(window.__slopeWalk.INSTR.stations[0].E)); assert.notEqual(await x(), 500000);
  const files = syntheticFiles().slice(0, 2); files[1].buffer = Buffer.from(String(files[1].buffer).replace('zone 12N', 'zone 11N').replace('-111', '-117').replace('26912', '26911'));
  await page.setInputFiles('#fileIn', files); await page.waitForFunction(() => window.__slopeWalk.T && window.__slopeWalk.mesh, null, { timeout: 90000 }); await page.evaluate(() => { if (document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); window.__slopeWalk.setMode('orbit'); }); await page.waitForTimeout(500); assert.equal(await x(), 500000);
  await page.evaluate(() => { const s = window.__slopeWalk, [la, lo] = s.ll(500120, 5600120); s.INSTR.build(`name,longitude,latitude,type\nSAA-1,${lo},${la},SAA`, 'made-up.csv', true); }); await page.waitForFunction(() => window.__slopeWalk.INSTR.stations[0].m); await page.evaluate(() => window.__slopeWalk.INSTR.go(window.__slopeWalk.INSTR.stations[0])); await page.waitForTimeout(600);
  const click = async () => { const p = await page.evaluate(() => { const s = window.__slopeWalk, v = s.INSTR.stations[0].m.root.position.clone(); v.y += 1.4; v.project(s.cam); const r = s.renderer.domElement.getBoundingClientRect(); return [(v.x + 1) / 2 * r.width + r.left, (1 - v.y) / 2 * r.height + r.top]; }); await page.mouse.click(...p); return page.evaluate(() => window.__slopeWalk.INSTR.stations[0].m.open); };
  assert.equal(await click(), true); await page.evaluate(() => window.__slopeWalk.INSTR.setVisible(false)); assert.equal(await click(), true, 'A hidden enclosure was closed'); await page.evaluate(() => window.__slopeWalk.INSTR.setVisible(true)); assert.equal(await click(), false);
});

await check('Photos: stepping fast leaves no pictures in memory, and one closed before it is there stays closed', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  await page.evaluate(() => { const make = URL.createObjectURL, drop = URL.revokeObjectURL; window.__live = new Set(); URL.createObjectURL = b => { const u = make.call(URL, b); window.__live.add(u); return u; }; URL.revokeObjectURL = u => { window.__live.delete(u); drop.call(URL, u); }; if (document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); });
  await page.evaluate(async () => { const { T, ll, PHOTOS } = window.__slopeWalk, fs = []; for (let i = 0; i < 12; i++) { const c = document.createElement('canvas'); c.width = 800; c.height = 600; const f = new File([await new Promise(r => c.toBlob(r, 'image/jpeg'))], `p${10 + i}.jpg`, { lastModified: 100 + i }); f._at = ll((T.x0 + T.x1) / 2 + i * 9, (T.y0 + T.y1) / 2); fs.push(f); } await PHOTOS.loadFiles(fs); });
  await page.evaluate(() => window.__slopeWalk.PHOTOS.open(0)); await page.evaluate(() => { for (let i = 0; i < 10; i++) document.getElementById('phNext').click(); }); await page.waitForFunction(() => document.getElementById('phCap').textContent.startsWith('p20')); assert.equal(await page.evaluate(() => window.__live.size), 1);
  await page.mouse.move(300, 300); await page.mouse.move(320, 300); await page.waitForTimeout(200); assert.ok(!await page.evaluate(() => document.getElementById('phReel').classList.contains('idle')), 'The reel hides while the mouse moves');
  await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('phView').classList.contains('hidden'));
  await page.evaluate(() => { const img = document.getElementById('phImg'), src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src').set; Object.defineProperty(img, 'src', { configurable: true, set(v) { setTimeout(() => src.call(this, v), 1000); } }); window.__slopeWalk.PHOTOS.open(4); });
  await page.waitForTimeout(100); await page.keyboard.press('Escape'); await page.waitForTimeout(2000); assert.deepEqual(await page.evaluate(() => [document.getElementById('phView').classList.contains('hidden'), window.__slopeWalk.PHOTOS.viewing, window.__live.size]), [true, false, 0]);
});

await check('Crop: a layer keeps what is inside a polygon, Delete and Escape work, and a click still places the pin when Draw is closed', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const at = (x, y) => page.evaluate(([e, n]) => { const [a, b] = window.__slopeWalk.ll(e, n); return `${b},${a}`; }, [AREA.x0 + x, AREA.y0 + y]), pt = async (n, x, y) => `<Placemark><name>${n}</name><Point><coordinates>${await at(x, y)}</coordinates></Point></Placemark>`;
  const kml = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${await pt('In', 500, 500)}${await pt('Out', 900, 500)}<Placemark><name>Long</name><LineString><coordinates>${await at(100, 520)} ${await at(900, 520)}</coordinates></LineString></Placemark></Document></kml>`;
  await page.setInputFiles('#kmzIn', { name: 'made-up.kml', mimeType: 'application/xml', buffer: Buffer.from(kml) }); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  await page.evaluate(() => { if (!document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); });
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  const names = () => page.evaluate(() => window.__slopeWalk.SITES.map(s => s.name).join()), px = (x, y) => page.evaluate(([e, n]) => { const m = window.__slopeWalk.map, p = m.latLngToContainerPoint(window.__slopeWalk.ll(e, n)), r = m.getContainer().getBoundingClientRect(); return [p.x + r.x, p.y + r.y]; }, [AREA.x0 + x, AREA.y0 + y]);
  await page.waitForTimeout(500);
  await page.click('#layers [data-k^="n:k:"]', { button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Crop to a polygon' }).click();
  for (const [x, y] of [[400, 400], [600, 400], [600, 600], [400, 600]]) { await page.mouse.click(...await px(x, y)); await page.waitForTimeout(320); }
  await page.keyboard.press('Enter'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 2);
  assert.equal(await names(), 'In,Long'); const w = await page.evaluate(() => { const b = window.__slopeWalk.SITES[1].box; return b[2] - b[0]; }); assert.ok(Math.abs(w - 200) < 6, `The line is cut at the polygon: ${w} m`);
  await page.keyboard.press('Control+z'); assert.equal(await names(), 'In,Out,Long');
  await page.mouse.click(...await px(500, 500)); assert.match(await page.locator('.shHint').textContent(), /“In” is selected/);
  await page.keyboard.press('Delete'); assert.equal(await names(), 'Out,Long'); await page.keyboard.press('Control+z'); assert.equal(await names(), 'In,Out,Long');
  await page.click('#shapes [data-t="line"]'); await page.keyboard.press('Escape'); assert.ok(await page.locator('.shBar').isVisible(), 'Escape puts the tool away first');
  await page.keyboard.press('Escape'); assert.ok(!await page.locator('.shBar').isVisible()); assert.ok(await page.evaluate(() => document.body.classList.contains('bigmap')));
  // Default Pan mode does not drop a 3D pin on empty click; Open 3D tool drops the pin
  await page.mouse.click(...await px(500, 420)); assert.ok(!await page.locator('#mapAct').isVisible(), 'Pan mode click should not drop 3D pin');
  await page.click('#map3d'); await page.mouse.click(...await px(500, 420)); assert.ok(await page.locator('#mapAct').isVisible(), 'Open 3D tool click places pin');
});

await check('Package: LiDAR inside a polygon, sites and photos go into one file, and dropping it on a new visit brings them back', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const at = (x, y) => page.evaluate(([e, n]) => { const [a, b] = window.__slopeWalk.ll(e, n); return `${b},${a}`; }, [AREA.x0 + x, AREA.y0 + y]);
  const ring = [await at(400, 400), await at(600, 400), await at(600, 600), await at(400, 600), await at(400, 400)].join(' ');
  const kml = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Inner</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${ring}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark><Placemark><name>In</name><Point><coordinates>${await at(500, 500)}</coordinates></Point></Placemark><Placemark><name>Far</name><Point><coordinates>${await at(900, 900)}</coordinates></Point></Placemark></Document></kml>`;
  await page.setInputFiles('#kmzIn', { name: 'made-up.kml', mimeType: 'application/xml', buffer: Buffer.from(kml) }); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  await page.evaluate(async () => {
    delete window.showSaveFilePicker; const c = document.createElement('canvas'); c.width = 80; c.height = 60; c.getContext('2d').fillRect(0, 0, 40, 60);
    const f = new File([await new Promise(r => c.toBlob(r, 'image/jpeg'))], 'a.jpg', { type: 'image/jpeg', lastModified: 1e12 }); f._path = 'Trip/2025/North/a.jpg'; const P = window.__slopeWalk.PHOTOS; await P.loadFiles([f]); await P.moveTo(P.list[0], ...window.__slopeWalk.ll(window.__slopeWalk.T.cx, window.__slopeWalk.T.cy));
  });
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  await page.locator('#layers [data-k^="n:ep_"]').first().click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Save as package' }).click();
  await page.fill('#pkName', 'Made: up'); await page.selectOption('#pkArea', { label: 'Inside “Inner”' });
  const [d] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]); assert.equal(d.suggestedFilename(), 'Made_ up.swp');
  const { readFile } = await import('node:fs/promises'), bytes = await readFile(await d.path());
  assert.equal(await page.locator('#packDlg').count(), 0);
  const ground = p => p.evaluate(async ([E, N]) => { const s = window.__slopeWalk; await s.loadArea(E, N, 60); return [s.T.H.length, [...s.T.H].filter(Number.isFinite).reduce((a, b) => a + b, 0)]; }, [AREA.x0 + 500, AREA.y0 + 500]), before = await ground(page);
  // A new visit: nothing is saved in this browser
  const next = await app.open(); const p = next.page;
  const drop = b64 => p.evaluate(t => { const b = Uint8Array.from(atob(t), c => c.charCodeAt(0)), x = new DataTransfer(); x.items.add(new File([b], 'Made up.swp', { lastModified: 5 })); dispatchEvent(new DragEvent('drop', { dataTransfer: x, bubbles: true, cancelable: true })); }, b64);
  const said = t => p.waitForFunction(x => document.getElementById('toast').textContent.includes(x), t);
  await drop(bytes.subarray(0, bytes.length - 90).toString('base64')); await said('it is not complete');
  await drop(bytes.toString('base64')); await said('Opened Made up.swp: 1 LiDAR layer, 1 sites layer, 1 photo');
  assert.deepEqual(await p.evaluate(() => window.__slopeWalk.SITES.map(s => s.name).sort()), ['In', 'Inner']);
  const ph = await p.evaluate(() => { const r = window.__slopeWalk.PHOTOS.list[0]; return [r.name, r.year, r.site, r.hand, Number.isFinite(r.lat)]; }); assert.deepEqual(ph, ['a.jpg', '2025', 'North', true, true]);
  assert.deepEqual(await ground(p), before, 'The ground is exactly the same');
  const b = await p.evaluate(() => window.__slopeWalk.EPOCHS.list[0].index.bounds); assert.ok(b.x1 - b.x0 < 215 && b.y1 - b.y0 < 215, 'Only the LiDAR around the polygon is in the file');
  await drop(bytes.toString('base64')); await said('already open'); assert.equal(await p.evaluate(() => window.__slopeWalk.SITES.length), 2);
  assert.deepEqual(next.errors, []); await next.context.close();
});

// Two made-up flights of 400 m x 200 m in folders with the same tile names, sizes and times; box = metres added in a 20 m x 20 m square
function twoFlights(names, box = 2) {
  const root = mkdtempSync(join(tmpdir(), 'sw-flights-'));
  names.forEach((name, k) => {
    const dir = join(root, name, 'tiles'); mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 2; i++) {
      const rows = Array.from({ length: 200 }, (_, r) => Array.from({ length: 200 }, (_, c) => (1000 + 5 * Math.sin((i * 200 + c) / 30) + 4 * Math.cos(r / 25) + (!k && !i && r >= 90 && r < 110 && c >= 140 && c < 160 ? box : 0)).toFixed(2)).join(' '));
      const f = join(dir, `t_${i}.asc`); writeFileSync(f, `ncols 200\nnrows 200\nxllcorner ${AREA.x0 + i * 200}\nyllcorner ${AREA.y0}\ncellsize 1\nNODATA_value -9999\n${rows.join('\n')}\n`); utimesSync(f, 1e9, 1e9);
    }
    writeFileSync(join(dir, 't_0.prj'), 'PROJCS["NAD_1983_UTM_Zone_12N",AUTHORITY["EPSG","26912"]]');
  });
  return { dirs: names.map(n => join(root, n)), done: () => rmSync(root, { recursive: true, force: true }) };
}
async function openFlights(page, dirs) {
  for (const dir of dirs) { const n = await page.evaluate(() => window.__slopeWalk.EPOCHS.list.length); await page.setInputFiles('#dirIn', dir); await page.waitForFunction(n => window.__slopeWalk.EPOCHS.list.length > n, n); await page.waitForTimeout(500); }
}
const changeNow = page => page.evaluate(() => { const s = window.__slopeWalk, v = s.CHG.stats(); return [Math.round(v.fill), Math.round(v.cut)]; });
const changeReady = page => page.waitForFunction(() => window.__slopeWalk.T?.CH?.V && window.__slopeWalk.mesh?.material.map?.userData.kind?.startsWith('chg'), null, { timeout: 60000 });

await check('Change detection: the volume is right with equal tile names, settings repaint the ground, and choices stay', {}, async ({ page }) => {
  const f = twoFlights(['Flight 2025', 'Flight 2022']);
  try {
    await openFlights(page, f.dirs); await page.evaluate(([e, n]) => window.__slopeWalk.loadArea(e, n, 60), [AREA.x0 + 160, AREA.y0 + 100]); await app.colour(page, 'chg'); await changeReady(page); await page.waitForTimeout(500);
    assert.deepEqual(await changeNow(page), [800, 0], 'A box of 20 m x 20 m x 2 m is 800 m³ gained');
    const pic = () => page.evaluate(() => window.__slopeWalk.mesh.material.map.uuid), set = (id, v) => page.evaluate(([id, v]) => { const e = document.getElementById(id); if (typeof v === 'boolean') e.checked = v; else e.value = v; e.dispatchEvent(new Event('change')); }, [id, v]);
    await page.evaluate(() => document.querySelectorAll('#legend details').forEach(d => { d.open = true; }));
    for (const [id, v] of [['chSty', 'smooth'], ['chSl', false], ['chMa', '100'], ['chCo', false], ['chLim', '5']]) { const was = await pic(); await set(id, v); await page.waitForFunction(u => window.__slopeWalk.mesh.material.map.uuid !== u, was, { timeout: 20000 }).catch(() => assert.fail(`${id} did not change the ground`)); }
    // The colour range that was chosen, and a swap, stay on the next area
    await page.evaluate(() => { const s = window.__slopeWalk; s.CHG.sign = -s.CHG.sign; return s.applyColour('chg'); });
    assert.match(await page.textContent('#legend'), /2022 vs 2025/); assert.match((await page.innerText('#legend')).replace(/\s+/g, ' '), /2022 Flight 2022/);
    await page.evaluate(([e, n]) => window.__slopeWalk.loadArea(e, n, 60), [AREA.x0 + 170, AREA.y0 + 100]); await changeReady(page); await page.waitForTimeout(500);
    assert.deepEqual([await page.evaluate(() => window.__slopeWalk.CHG.lim), await changeNow(page)], [5, [0, 800]]);
  } finally { f.done(); }
});

await check('Change detection: Info works on the 2D map before any 3D area is open', {}, async ({ page }) => {
  const f = twoFlights(['Flight 2025', 'Flight 2022']);
  try {
    await openFlights(page, f.dirs); await app.lidarMap(page); await page.evaluate(([e, n]) => { const s = window.__slopeWalk; s.map.setView(s.ll(e, n), 18, { animate: false }); }, [AREA.x0 + 150, AREA.y0 + 100]);
    await app.colour(page, 'chg'); await page.waitForSelector('#chPr'); await page.evaluate(() => document.getElementById('chPr').click()); assert.equal(await page.evaluate(() => !window.__slopeWalk.T && window.__slopeWalk.CHG.armed), true);
    const at = await page.evaluate(([e, n]) => { const s = window.__slopeWalk, p = s.map.latLngToContainerPoint(s.ll(e, n)), r = s.map.getContainer().getBoundingClientRect(); return [p.x + r.x, p.y + r.y]; }, [AREA.x0 + 150, AREA.y0 + 100]);
    await page.mouse.click(...at); await page.waitForSelector('#chProbe'); assert.match(await page.innerText('#chProbe'), /2025 − 2022\): 2\.000 m/);
  } finally { f.done(); }
});

await check('LiDAR sets: switching or removing the main one changes the ground too, also while an area loads, and gain stays gain', {}, async ({ page }) => {
  const f = twoFlights(['North side', 'South side']);
  try {
    await openFlights(page, f.dirs); const load = r => page.evaluate(([e, n, r]) => { window.__slopeWalk.loadArea(e, n, r); }, [AREA.x0 + 160, AREA.y0 + 100, r]); await load(60); await app.colour(page, 'chg'); await changeReady(page); await page.waitForTimeout(500);
    const state = () => page.evaluate(([e, n]) => { const s = window.__slopeWalk, E = s.EPOCHS; return [E.byId(E.primaryId)?.label, Math.round(s.heightAt(e + 150.5, n + 100.5) - 1000 - 5 * Math.sin(150 / 30) - 4 * Math.cos(100 / 25)) + 0]; }, [AREA.x0, AREA.y0]);
    assert.deepEqual([await state(), await changeNow(page)], [['North side', 2], [800, 0]]);
    await load(80); await page.evaluate(() => { const E = window.__slopeWalk.EPOCHS; return E.activatePrimary(E.byId(E.compareId)); }); await changeReady(page); await page.waitForTimeout(800);
    assert.deepEqual([await state(), await changeNow(page)], [['South side', 0], [800, 0]], 'The names have no years, so what was gained must stay gained');
    await page.evaluate(() => { const E = window.__slopeWalk.EPOCHS; return E.remove(E.primaryId); }); assert.deepEqual(await state(), ['North side', 2]);
  } finally { f.done(); }
});

await check('LiDAR sets: one unreadable file does not stop the others', {}, async ({ page }) => {
  const files = [...syntheticFiles().slice(0, 4), { name: 'broken.asc', mimeType: 'text/plain', buffer: Buffer.from('ncols 5\nnrows') }];
  await page.setInputFiles('#fileIn', files); await page.waitForFunction(() => window.__slopeWalk.T && /Skipped 1 unreadable tile: broken\.asc/.test(document.getElementById('toast').textContent), null, { timeout: 30000 });
});

await check('Crop LiDAR: only the ground inside a polygon stays, on the map and in 3D, and Undo brings the rest back', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const at = (x, y) => page.evaluate(([e, n]) => { const [a, b] = window.__slopeWalk.ll(e, n); return `${b},${a}`; }, [AREA.x0 + x, AREA.y0 + y]);
  const ring = [await at(420, 420), await at(580, 420), await at(580, 580), await at(420, 580), await at(420, 420)].join(' ');
  await page.setInputFiles('#kmzIn', { name: 'made-up.kml', mimeType: 'application/xml', buffer: Buffer.from(`<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Inner</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${ring}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`) });
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 1); await page.evaluate(() => { if (!document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); });
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await openTool(page, 'shOpen');
  const state = () => page.evaluate(([X, Y]) => { const s = window.__slopeWalk, t = s.T, v = (e, n) => { const c = Math.round((e - t.x0) / t.cell), r = Math.round((t.y1 - n) / t.cell); return c < 0 || r < 0 || c >= t.nx || r >= t.ny ? null : t.H[r * t.nx + c]; }; return { sets: s.EPOCHS.list.map(e => e.entries.length), box: [t.x0, t.y0, t.x1, t.y1], mid: v(X + 500, Y + 500), corner: Number.isFinite(v(X + 330, Y + 330)) && v(X + 330, Y + 330) !== null, z: s.map.getZoom() }; }, [AREA.x0, AREA.y0]);
  const before = await state(); assert.deepEqual([before.sets, before.corner], [[16], true]);
  const mid = await page.evaluate(([e, n]) => { const s = window.__slopeWalk, p = s.map.latLngToContainerPoint(s.ll(e, n)), r = s.map.getContainer().getBoundingClientRect(); return [p.x + r.x, p.y + r.y]; }, [AREA.x0 + 560, AREA.y0 + 440]);
  await page.mouse.click(...mid); await page.waitForFunction(() => /“Inner” is selected/.test(document.querySelector('.shHint').textContent));
  await page.locator('#layers [data-k^="n:ep_"]').first().click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Crop to a polygon' }).click();
  await page.waitForFunction(() => /4 of 16 tiles left/.test(document.getElementById('toast').textContent), null, { timeout: 60000 });
  const cut = await state(); assert.deepEqual([cut.sets, cut.corner, cut.mid, cut.z], [[4], false, before.mid, before.z]); assert.ok(cut.box[2] - cut.box[0] < 175 && cut.box[0] >= AREA.x0 + 415, String(cut.box));
  await page.click('#shapes [data-t="undo"]'); await page.waitForFunction(() => document.getElementById('toast').textContent === 'Undone', null, { timeout: 60000 }); assert.deepEqual(await state(), before);
  // Undo of a crop says so when the LiDAR has been removed since
  await page.mouse.click(...mid); await page.waitForFunction(() => /“Inner” is selected/.test(document.querySelector('.shHint').textContent));
  await page.locator('#layers [data-k^="n:ep_"]').first().click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Crop to a polygon' }).click();
  await page.waitForFunction(() => /4 of 16 tiles left/.test(document.getElementById('toast').textContent), null, { timeout: 60000 }); await page.waitForTimeout(100);
  await page.evaluate(() => { const E = window.__slopeWalk.EPOCHS; E.remove(E.list[0].id); }); await page.click('#shapes [data-t="undo"]');
  await page.waitForFunction(() => /no longer loaded/.test(document.getElementById('toast').textContent));
});

await check('Georeferenced PDF: a box on the map decides the page, the preview shows at once, and no background can stop it', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const [lat, lon] = await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 500, AREA.y0 + 500]);
  await page.setInputFiles('#kmzIn', { name: 'made-up.csv', mimeType: 'text/csv', buffer: Buffer.from(`name,lat,lon\nMiddle,${lat},${lon}\n`) }); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 1);
  await page.evaluate(() => { delete window.showSaveFilePicker; if (!document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); }); await page.waitForTimeout(400);
  const drag = async (a, b) => { await page.click('#maker [data-a="draw"]'); await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 3 }); await page.mouse.move(...b, { steps: 3 }); await page.mouse.up(); };
  const stat = () => page.textContent('#maker .stat'), done = async () => { await page.waitForTimeout(120); await page.waitForFunction(() => document.getElementById('mkCanvas').dataset.n && !document.getElementById('maker').classList.contains('busy'), null, { timeout: 60000 }); await page.waitForTimeout(80); }, picture = () => page.evaluate(() => document.getElementById('mkCanvas').toDataURL());
  await openTool(page, 'mkOpen'); await page.fill('#mkTitle', 'Made: up'); assert.equal(await page.locator('#mkCanvas').isVisible(), false);
  await page.click('#maker [data-a="draw"]'); await page.keyboard.press('Escape'); assert.ok(await page.locator('#maker').isVisible(), 'Esc while drawing goes back to the window');
  await page.click('#maker [data-a="draw"]'); await page.click('.mkTip [data-p="all"]'); await done(); assert.match(await stat(), /1:/, 'The bar with the hint is not behind the top bar');
  await drag([450, 200], [900, 420]); await done(); assert.match(await stat(), /landscape, 1:/); const sites = () => page.evaluate(() => window.__slopeWalk.SITES.length); assert.equal(await sites(), 1);
  await drag([600, 160], [720, 560]); await done(); assert.match(await stat(), /portrait, 1:/);
  // The whole box is on the page, and the page is not much larger
  const [box, F] = await page.evaluate(() => { const m = window.__testMap, c = m.getContainer().getBoundingClientRect(); return [[m.containerPointToLatLng([600 - c.left, 560 - c.top]), m.containerPointToLatLng([720 - c.left, 160 - c.top])].map(p => proj4('EPSG:4326', 'EPSG:26912').forward([p.lng, p.lat])), null]; });
  await page.selectOption('#mkScale', '2500'); await done(); assert.match(await stat(), /1:2,500/); await page.selectOption('#mkScale', '0'); await done(); const S = +/1:([\d,]+)/.exec(await stat())[1].replace(/,/g, '');
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#maker [type="submit"]')]); assert.equal(d.suggestedFilename(), 'Made_ up.pdf');
  const { readFile } = await import('node:fs/promises'), pdf = (await readFile(await d.path())).toString('latin1'), num = k => new RegExp(`/${k} \\[([^\\]]+)\\]`).exec(pdf)[1].split(' ').map(Number), g = num('GPTS'), b = num('BBox');
  assert.match(pdf, /\/EPSG 26912/); assert.match(pdf, /\/Subtype \/Image/); assert.match(pdf, /\/Width 2[0-9]{2} \/Height 1[0-9]{2} /, 'The overview map is on the page');
  const [lo, hi] = await page.evaluate(g => [[g[1], g[0]], [g[5], g[4]]].map(p => proj4('EPSG:4326', 'EPSG:26912').forward(p)), g);
  assert.ok(Math.abs(hi[0] - lo[0] - (b[2] - b[0]) / 72 * .0254 * S) < .05, 'The scale holds'); assert.ok(lo[0] <= box[0][0] + .5 && lo[1] <= box[0][1] + .5 && hi[0] >= box[1][0] - .5 && hi[1] >= box[1][1] - .5, 'The box is on the page');
  assert.ok(Math.min((hi[0] - lo[0]) / (box[1][0] - box[0][0]), (hi[1] - lo[1]) / (box[1][1] - box[0][1])) < 1.12, 'The page is no larger than it has to be');
  // A title and a hidden name are drawn at once; another projection and every background give a page
  const one = await picture(); await page.fill('#mkTitle', 'Another'); await page.waitForTimeout(400); const two = await picture(); assert.notEqual(two, one); await page.click('#maker [data-s="names"]'); await page.waitForTimeout(100); assert.notEqual(await picture(), two);
  await page.selectOption('#mkProj', '3400'); await done(); const [d2] = await Promise.all([page.waitForEvent('download'), page.click('#maker [type="submit"]')]); assert.match((await readFile(await d2.path())).toString('latin1'), /\/EPSG 3400 \/WKT \(PROJCS/);
  for (const k of ['slope', 'sat', 'none', 'base']) { await page.selectOption('#mkBack', k); await done(); assert.match(await stat(), k === 'base' ? /did not answer, so the background is white/ : /1:[\d,]+\.$/); }
  // Settings changed in quick succession: the last one counts
  for (const k of ['hill', 'slope', 'sat', 'hill']) await page.selectOption('#mkBack', k); await done(); await page.waitForTimeout(300); await done(); assert.match(await stat(), /1:[\d,]+\.$/);
  await page.evaluate(() => { window.gone = []; const file = size => ({ name: 'x.pdf', getFile: async () => ({ size }), remove: async () => window.gone.push(size), createWritable: async () => { throw new Error('no room'); } }); let n = 0; window.showSaveFilePicker = async () => file(n++ ? 9 : 0); });
  for (let i = 0; i < 2; i++) { await page.click('#maker [type="submit"]'); await page.waitForFunction(() => /no room/.test(document.getElementById('toast').textContent), null, { timeout: 60000 }); await page.evaluate(() => { document.getElementById('toast').textContent = ''; }); }
  assert.deepEqual(await page.evaluate(() => { delete window.showSaveFilePicker; return window.gone; }), [0], 'Only an empty file is taken away');
  await page.keyboard.press('Escape'); assert.ok(!await page.locator('#maker').isVisible()); assert.ok(await page.evaluate(() => document.body.classList.contains('bigmap'))); assert.equal(await sites(), 1);
});

const disk = async (page, name, body) => page.evaluate(async ([name, b64]) => {      // a real file handle, in the browser's own storage
  FileSystemHandle.prototype.requestPermission ??= async () => 'granted'; FileSystemHandle.prototype.queryPermission ??= async () => 'granted';
  const h = await (await navigator.storage.getDirectory()).getFileHandle(name, { create: true }), w = await h.createWritable(); await w.write(Uint8Array.from(atob(b64), c => c.charCodeAt(0))); await w.close(); (window.disk ||= {})[name] = h; window.showOpenFilePicker = async () => [h];
}, [name, Buffer.from(body).toString('base64')]);
const onDisk = async (page, name) => Buffer.from(await page.evaluate(async n => { const b = new Uint8Array(await (await window.disk[n].getFile()).arrayBuffer()); let s = ''; for (const c of b) s += String.fromCharCode(c); return btoa(s); }, name), 'base64');
const editCell = async (page, r, col, v) => { const c = await page.evaluate(t => [...document.querySelectorAll('#attr .atH [data-c] span')].findIndex(e => e.textContent === t), col); await page.locator(`#attr .atL[data-r="${r}"] [data-c="${c}"]`).dblclick(); await page.keyboard.press('Control+A'); await page.keyboard.type(v); await page.keyboard.press('Enter'); };

await check('Sites from a table are not grouped until asked, open down to each site, and layers move into folders by dragging', {}, async ({ page }) => {
  await app.openFiles(page); const at = await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 500, AREA.y0 + 500]);
  const csv = (t, n) => ['name,Type,lat,lon', ...Array.from({ length: n }, (_, i) => `${t}${i + 1},${['Watercourse', 'Steep terrain'][i % 2]},${at[0] + i * 1e-4},${at[1]}`)].join('\n');
  for (const [i, t] of ['north', 'south', 'east'].entries()) { await page.evaluate(() => document.getElementById('appendSiteBtn').click()); await page.setInputFiles('#kmzIn', { name: t + '.csv', mimeType: 'text/csv', buffer: Buffer.from(csv(t, 5)) }); await page.waitForFunction(n => window.__slopeWalk.SITES.length === n, (i + 1) * 5); }
  const key = k => page.locator(`#layers [data-k="${k}"]`), rows = () => page.evaluate(() => [...document.querySelectorAll('#lyList .lyRow .nm')].map(e => e.title)); if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  await key('o:k:a1').click(); assert.equal(await page.locator('#lyList [data-k^="n:x:"]').count(), 5); assert.equal(await page.locator('#lyList [data-k^="n:f:"]').count(), 0);
  await key('n:k:a1').click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Group by' }).click(); await page.locator('.lyCtx').nth(1).locator('button', { hasText: 'Type' }).click(); assert.equal(await page.locator('#lyList [data-k^="n:f:"]').count(), 2); await key('o:f:a1/Watercourse').click(); assert.deepEqual(await page.locator('#lyList [data-k^="n:x:"] .nm').allTextContents(), ['north1', 'north3', 'north5']);
  await key('e:f:a1/Watercourse').click(); assert.equal(await page.evaluate(() => window.__slopeWalk.SITES.filter(s => s.set === 'a1' && s.data.Type).length), 5);
  await page.locator('#lyList [data-k^="n:x:"]').nth(1).click(); assert.match(await page.textContent('#lySel'), /Type\s*Watercourse/); await page.keyboard.press('Delete'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 14); await page.click('#lyUndo button'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 15);
  // The table shows one group, or all
  await key('n:f:a1/Steep terrain').click(); await page.click('#lySel [data-a=table]'); assert.equal(await page.locator('#attr .atL').count(), 2); await page.selectOption('#atIn', '*'); assert.equal(await page.locator('#attr .atL').count(), 5); await page.selectOption('#atBy', ''); assert.equal(await page.locator('#atIn').isVisible(), false); await page.click('#attr .atX'); await key('o:k:a1').click();
  // A group of layers
  const drag = async (a, b, f) => { const box = async k => { for (let i = 0; i < 40; i++) { const r = await key('n:' + k).boundingBox(); if (r) return r; await page.waitForTimeout(50); } }, A = await box(a), B = await box(b);      // the list may be redrawn just then
    await page.mouse.move(A.x + 50, A.y + 10); await page.mouse.down(); await page.mouse.move(A.x + 50, A.y + 30, { steps: 3 }); await page.mouse.move(B.x + 50, B.y + B.height * f, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(150); }, order = async () => (await rows()).slice(0, 4);
  await key('n:k:a1').click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Move to group' }).click(); await page.locator('.lyCtx').nth(1).locator('button', { hasText: 'New group' }).click(); await page.keyboard.type('Project'); await page.keyboard.press('Enter');
  assert.deepEqual(await order(), ['east.csv', 'south.csv', 'Project', 'north.csv']); await drag('k:a3', 'd:Project', .7); assert.deepEqual(await order(), ['south.csv', 'Project', 'north.csv', 'east.csv']);
  await drag('d:Project', 'k:a2', .1); assert.deepEqual(await order(), ['Project', 'north.csv', 'east.csv', 'south.csv']); await drag('k:a1', 'k:a2', .9); assert.deepEqual(await order(), ['Project', 'east.csv', 'south.csv', 'north.csv']);
  await key('e:d:Project').click(); assert.equal(await key('e:k:a3').getAttribute('aria-pressed'), 'false');
  await page.waitForTimeout(900); await page.reload(); await page.waitForFunction(() => window.__slopeWalk?.SITES.length === 15); if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await page.waitForSelector('#lyList [data-k^="n:k:"]'); assert.deepEqual((await rows()).slice(0, 3), ['Project', 'south.csv', 'north.csv']);
});

await check('Attribute table: columns of its own named Kind or Elevation_m are kept in exports, and a column is renamed in the whole layer', {}, async ({ page }) => {
  await app.openFiles(page); const [la, lo] = await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 500, AREA.y0 + 500]), heads = () => page.evaluate(() => [...document.querySelectorAll('#attr .atH [data-c] span')].map(e => e.textContent));
  const csv = ['Name,Kind,Notes,Description,Color,Elevation_m,Latitude,Longitude', ...['Slope', 'Creek', 'Slope', 'Creek'].map((k, i) => `S${i},${k},n${i},d${i},Red,${700 + i},${la + i * 1e-4},${lo}`)].join('\n');
  await page.setInputFiles('#kmzIn', { name: 'own.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) }); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 4);
  const out = await page.evaluate(async () => { const { runJob } = await import('/src/export-core.js?v=7'), job = f => { const j = window.__slopeWalk.SITES_UI.exporter.job(f); j.defs = {}; return j; }, text = async f => (await runJob(job(f), { proj4, JSZip }))[0].blob.text(); return [await text('csv'), await text('kml'), await text('geojson')]; });
  const [h, a] = out[0].replace('\ufeff', '').split('\r\n'); assert.match(h, /^Name,Kind,Description,.*,Kind \(file\),Description \(file\),Color \(file\),Elevation_m \(file\)$/); assert.match(a, /^S0,point,n0,.*,Slope,d0,Red,700$/);
  assert.match(out[1], /<Data name="Kind"><value>Slope|<Data name="Kind \(file\)"><value>Slope/); assert.equal(JSON.parse(out[2]).features[1].properties['Elevation_m (file)'], '701');
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await page.click('#layers [data-k="n:k:a1"]'); await page.click('#lySel [data-a=table]'); assert.deepEqual((await heads()).slice(0, 6), ['Name', 'Notes', 'Kind', 'Description', 'Color', 'Elevation_m']);
  // One group is shown: the column gets its new name in all of them, and Undo takes it back
  const kinds = k => page.evaluate(k => window.__slopeWalk.SITES.map(s => s.data[k]), k); await page.selectOption('#atBy', 'd:Kind'); await page.selectOption('#atIn', '=Creek'); await page.locator('#attr .atH [data-c="2"]').click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Rename' }).click(); await page.fill('#atNew', 'Class'); await page.keyboard.press('Enter');
  assert.deepEqual(await kinds('Class'), ['Slope', 'Creek', 'Slope', 'Creek']); assert.match(await page.textContent('#attr .atN'), /^2 rows/); await page.click('#attr [data-b=undo]'); assert.deepEqual(await kinds('Kind'), ['Slope', 'Creek', 'Slope', 'Creek']); await page.selectOption('#atIn', '*');
  // A filter on a column stays when the column gets another name, and a new row is always shown
  await page.locator('#attr .atH [data-c="2"]').click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Filter column' }).click(); await page.locator('#atFiltPop input[type=checkbox]').first().click(); await page.click('#atFiltPop [data-af=ok]'); assert.equal(await page.textContent('#attr .atN'), '2 of 4 rows');
  await page.locator('#attr .atH [data-c="2"]').click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Rename' }).click(); await page.fill('#atNew', 'Class'); await page.keyboard.press('Enter'); assert.equal(await page.textContent('#attr .atN'), '2 of 4 rows'); await page.click('#attr [data-b=row]'); await page.waitForFunction(() => /^5 rows/.test(document.querySelector('#attr .atN').textContent));
});

await check('Layers panel: a site placed before the saved ones are back joins them, and Delete and Undo work on the picked row beside an open table', {}, async ({ page, context }) => {
  await app.openFiles(page); const [la, lo] = await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 500, AREA.y0 + 500]), n = p => p.evaluate(() => window.__slopeWalk.SITES.length), key = k => page.locator(`#layers [data-k="${k}"]`);
  await page.setInputFiles('#kmzIn', { name: 'four.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Type,Latitude,Longitude\n' + [1, 2, 3, 4].map(i => `S${i},T,${la + i * 1e-3},${lo}`).join('\n')) }); await page.waitForFunction(() => /Saved on/.test(document.getElementById('siteSaveStatus').textContent) && window.__slopeWalk.SITES.length === 4);
  // The table is open: Delete after a click in the panel removes the site, not the text of a cell. Undo brings it back, and it can go again
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await key('n:k:a1').click(); await page.click('#lySel [data-a=table]'); await key('o:k:a1').click();
  for (let i = 0; i < 2; i++) { await key('n:x:2').click(); await page.keyboard.press('Delete'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3); await page.click('#lyUndo button'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 4); await page.waitForTimeout(200); }
  assert.ok(await page.evaluate(() => window.__slopeWalk.SITES.every((s, i) => s.name === 'S' + (i + 1) && s.data.Type === 'T')));
  // The site card: a box that was not touched keeps its exact place, and Delete there has Undo too
  const at = () => page.evaluate(() => window.__slopeWalk.SITES[0].geoms[0].lonlat[0]), [lon0] = await at(); await page.evaluate(() => window.__slopeWalk.SITES_UI.openEditor(window.__slopeWalk.SITES[0])); await page.fill('#seLat', '50.55'); await page.press('#seLat', 'Tab'); assert.deepEqual(await at(), [lon0, 50.55]);
  await page.fill('#seLat', 'north'); await page.press('#seLat', 'Tab'); assert.equal(await page.inputValue('#seLat'), '50.550000'); await page.click('#seDel'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3); await page.click('#lyUndo button'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 4 && /Saved on/.test(document.getElementById('siteSaveStatus').textContent));
  const late = await context.newPage(); await late.addInitScript(() => { const open = IDBFactory.prototype.open, set = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess').set; IDBFactory.prototype.open = function (...a) { const r = open.apply(this, a); Object.defineProperty(r, 'onsuccess', { set(f) { set.call(this, e => setTimeout(() => f.call(this, e), window.slowDb ?? 2500)); } }); return r; }; });
  await late.goto(page.url()); await late.waitForFunction(() => window.__slopeWalk?.SITES_UI); assert.equal(await n(late), 0); await late.evaluate(([la, lo]) => { window.__slopeWalk.SITES_UI.loadFile(new File([`Name,Latitude,Longitude\nEarly,${la},${lo}`], 'early.csv'), { append: true }); }, [la, lo]);
  await late.waitForFunction(() => window.__slopeWalk.SITES.length === 5 && /Saved on/.test(document.getElementById('siteSaveStatus').textContent)); await late.addInitScript(() => { window.slowDb = 0; }); await late.reload(); await late.waitForFunction(() => window.__slopeWalk?.SITES.length === 5); await late.close();
});

await check('Two-way sync: edits go into a KML file too, and a file with other rows or with icons is asked about first', {}, async ({ page }) => {
  await app.openFiles(page); const [la, lo] = await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 500, AREA.y0 + 500]), says = re => page.waitForFunction(s => new RegExp(s).test(document.querySelector('.atS').textContent), re, { timeout: 15000 }), names = async f => String(await onDisk(page, f)).match(/<name>[^<]+/g).map(t => t.slice(6)).slice(1);
  const spot = (n, x = '') => `<Placemark><name>${n}</name>${x}<Point><coordinates>${lo},${la}</coordinates></Point></Placemark>`, load = async f => { await page.evaluate(async f => { const h = window.disk[f]; await window.__slopeWalk.SITES_UI.loadFile(await h.getFile(), { append: true, handle: h }); }, f); };
  await disk(page, 'plain.kml', `<kml><Document>${spot('One')}</Document></kml>`); await load('plain.kml'); if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await page.click('#layers [data-k="n:k:a1"]'); await page.click('#lySel [data-a=table]'); await page.click('.atS'); await says('^Synced');
  await editCell(page, 0, 'Name', 'Renamed'); for (let i = 0; i < 40 && (await names('plain.kml').catch(() => []))[0] !== 'Renamed'; i++) await page.waitForTimeout(250); assert.deepEqual(await names('plain.kml'), ['Renamed']);
  // Icons and styles would go: the file stays as it is until that is accepted
  const rich = `<kml><Document><Style id="q"><IconStyle><scale>2</scale></IconStyle></Style>${spot('Two', '<styleUrl>#q</styleUrl>')}</Document></kml>`; await disk(page, 'rich.kml', rich); await load('rich.kml'); await page.click('#layers [data-k="n:k:a2"]'); await page.click('.atS'); await says('^Synced'); await editCell(page, 0, 'Name', 'Three'); await says('^Save in rich'); assert.equal(String(await onDisk(page, 'rich.kml')), rich);
  await page.click('.atS'); await page.locator('.lyCtx button', { hasText: 'Save, and lose' }).click(); await says('^Synced'); assert.deepEqual(await names('rich.kml'), ['Three']);
  // A layer linked to a file that holds something else: nothing in the file is deleted unasked
  const csv = `Name,Latitude,Longitude\r\nA,${la},${lo}\r\nB,${la},${lo}\r\n`; await page.setInputFiles('#kmzIn', []); await page.evaluate(([la, lo]) => window.__slopeWalk.SITES_UI.loadFile(new File([`Name,Latitude,Longitude\nMine,${la},${lo}`], 'mine.csv'), { append: true }), [la, lo]); await disk(page, 'other.csv', csv); await page.click('#layers [data-k="n:k:a3"]'); await says('^Link'); await page.click('.atS'); await says('differ'); await page.waitForTimeout(1500); assert.equal(String(await onDisk(page, 'other.csv')), csv);
  await page.click('.atS'); await page.locator('.lyCtx button', { hasText: 'Use the file' }).click(); await says('^Synced'); assert.match(String(await onDisk(page, 'other.csv')), /\r\nA,.*\r\nB,.*\r\nMine,/); assert.deepEqual(await page.evaluate(() => window.__slopeWalk.SITES.filter(s => s.set === 'a3').map(s => s.name)), ['Mine', 'A', 'B']);
});

await check('Two-way sync: edits in the table go into the CSV and Excel file, and changes in the file come back', {}, async ({ page }) => {
  await app.openFiles(page); const [la, lo] = await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 500, AREA.y0 + 500]), row = (i, t) => `S${i},"Site, ${i}",${t},${(la + i * 1e-4).toFixed(6)},${lo.toFixed(6)}`;
  const csv = ['Site ID,Site Name,Type,Latitude,Longitude', row(1, 'Creek'), row(2, 'Slope'), row(3, 'Slope')].join('\r\n') + '\r\n', says = re => page.waitForFunction(s => new RegExp(s).test(document.querySelector('.atS').textContent), re, { timeout: 15000 });
  const holds = async re => { for (let i = 0; i < 50; i++) { if (re.test(String(await onDisk(page, 'made-up.csv')))) return; await page.waitForTimeout(300); } assert.fail('The file never held ' + re); };
  await disk(page, 'made-up.csv', csv); if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await page.click('#lyFile'); await page.click('[data-go=files]'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  await page.click('#layers [data-k^="n:k:"]'); await page.click('#lySel [data-a=table]'); await editCell(page, 1, 'Type', 'Creek'); await page.waitForTimeout(1800);
  assert.equal(String(await onDisk(page, 'made-up.csv')), csv, 'Nothing is written before Sync is pressed'); assert.match(await page.textContent('#toast'), /click Sync: Off/);
  await page.click('.atS'); await says('^Synced'); assert.equal(String(await onDisk(page, 'made-up.csv')), csv.replace(row(2, 'Slope'), row(2, 'Creek')));
  assert.equal(await page.locator('#layers .lyRow .lySync.ok').count(), 1, 'Synced layer shows green dot in Layers');
  await editCell(page, 0, 'Name', 'Renamed'); await holds(/Renamed/);
  // Someone else changes the file: one edit, one new row on top
  await page.waitForTimeout(400); const now = String(await onDisk(page, 'made-up.csv')).replace(row(3, 'Slope'), row(3, 'Mine')).replace('S1,', row(9, 'Road') + '\r\nS1,'); await disk(page, 'made-up.csv', now);
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 4 && window.__slopeWalk.SITES.some(s => s.data.Type === 'Mine'), null, { timeout: 15000 }); await editCell(page, 0, 'Type', 'River'); await holds(/S1,Renamed,River/);
  // A removed layer leaves the file alone
  await page.click('#layers [data-k^="n:k:"]'); await page.keyboard.press('Delete'); await page.waitForTimeout(4000); assert.equal(String(await onDisk(page, 'made-up.csv')).trim().split('\r\n').length, 5); await page.click('#lyUndo button'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 4);
  // Excel, made by the app itself and then given a look and a formula of its own
  const xl = await page.evaluate(async ([la, lo]) => {
    const { xlsx } = await import('/src/export-core.js?v=7'), b = await xlsx([['Site ID', 'Name', 'Score', 'Double', 'Latitude', 'Longitude'], ['X1', 'One', '1', '', la, lo], ['X2', 'Two', '2', '', la + .001, lo]], JSZip), z = await JSZip.loadAsync(b), p = 'xl/worksheets/sheet1.xml';
    z.file(p, (await z.file(p).async('string')).replace(/<c r="C3">/, '<c r="C3" s="1">').replace(/(<c r="E2")/, '<c r="D2"><f>C2*2</f><v>2</v></c>$1')); const u = new Uint8Array(await z.generateAsync({ type: 'arraybuffer' })); let s = ''; for (const c of u) s += String.fromCharCode(c); return btoa(s);
  }, [la, lo]);
  assert.equal(await page.locator('#attr').isVisible(), false, 'The table of a removed layer closes'); await disk(page, 'made-up.xlsx', Buffer.from(xl, 'base64')); await page.click('#lyFile'); await page.click('[data-go=files]'); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 6); await page.locator('#layers .lyRow', { hasText: 'xlsx' }).locator('.lyName').click(); await page.click('#lySel [data-a=table]'); await page.click('.atS'); await says('^Synced');
  await editCell(page, 1, 'Score', '7.5'); await editCell(page, 0, 'Double', '9'); await page.waitForFunction(() => /formula/.test(document.getElementById('toast').textContent), null, { timeout: 15000 }); await says('^Synced');
  const sheet = await page.evaluate(async () => (await (await JSZip.loadAsync(await window.disk['made-up.xlsx'].getFile())).file('xl/worksheets/sheet1.xml').async('string'))); assert.match(sheet, /<c r="C3" s="1"><v>7\.5<\/v><\/c>/); assert.match(sheet, /<f>C2\*2<\/f>/);
  // After a reload the link is still there
  await page.waitForTimeout(900); await page.reload(); await page.waitForFunction(() => window.__slopeWalk?.SITES.length === 6); if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await page.locator('#layers .lyRow', { hasText: 'xlsx' }).locator('.lyName').click(); await page.click('#lySel [data-a=table]'); await says('^Synced|^Reconnect');
});

await check('Dropping files: a folder and loose files together, a site list that mentions a piezometer, and a plain word about files it cannot read', {}, async ({ page, context }) => {
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises'), { join } = await import('node:path'), { tmpdir } = await import('node:os'), dir = await mkdtemp(join(tmpdir(), 'sw-'));
  for (const y of ['A2021', 'A2022']) { await mkdir(join(dir, y)); for (const f of syntheticFiles().slice(0, 8)) await writeFile(join(dir, y, f.name), f.buffer); }
  await writeFile(join(dir, 'sites.csv'), 'name,type,desc,lat,lon\nA,Slide,Old piezometer nearby,50.556,-110.99\nB,Slide,12" pipe,50.557,-110.99\nC,Erosion,,50.558,-110.99\n'); await writeFile(join(dir, 'odd.docx'), 'x');
  const cdp = await context.newCDPSession(page), files = ['A2021', 'A2022', 'sites.csv', 'odd.docx'].map(f => join(dir, f));
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 500, y: 400, data: { items: [], files, dragOperationsMask: 1 } });
  await page.waitForFunction(() => window.__slopeWalk.EPOCHS.list.length === 2 && window.__slopeWalk.SITES.length === 3, null, { timeout: 60000 });
  await page.waitForFunction(() => /Cannot open “odd.docx”/.test(document.getElementById('toast').textContent));
  assert.equal(await page.evaluate(() => window.__slopeWalk.SITES[1].desc), '12" pipe');
});

await check('Shapefile and DXF: what the Layers panel exports opens again in the same place, and a file far from the LiDAR asks for its coordinates once', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const [lat, lon] = await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 500, AREA.y0 + 500]), c = (a, b) => `${lon + a},${lat + b}`;
  await page.setInputFiles('#kmzIn', { name: 'made-up.kml', mimeType: 'text/xml', buffer: Buffer.from(`<kml><Document><Placemark><name>Alpha</name><Point><coordinates>${c(0, 0)}</coordinates></Point></Placemark><Placemark><name>Bravo</name><LineString><coordinates>${c(0, 0)} ${c(.001, .001)}</coordinates></LineString></Placemark><Placemark><name>Charlie</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${c(0, 0)} ${c(.001, 0)} ${c(.001, .001)} ${c(0, 0)}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`) });
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3); if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  const state = () => page.evaluate(() => window.__slopeWalk.SITES.map(s => [s.name, s.kind, s.geoms[0].lonlat[0].map(v => v.toFixed(5)).join()].join(' ')).sort()), was = await state(), { readFile } = await import('node:fs/promises');
  for (const [menu, name] of [['Shapefile', 'x.zip'], ['DXF, CAD', 'x.dxf']]) {
    await page.locator('#layers [data-k^="n:k:"]').first().click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Export' }).first().click();
    const [d] = await Promise.all([page.waitForEvent('download'), page.locator('.lyCtx button', { hasText: menu }).first().click()]), buffer = await readFile(await d.path());
    await page.evaluate(() => document.getElementById('clearKmz').onclick()); await page.setInputFiles('#kmzIn', { name, mimeType: 'application/octet-stream', buffer });
    await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3); assert.deepEqual(await state(), was, menu);
  }
  const far = Buffer.from(['0', 'SECTION', '2', 'ENTITIES', '0', 'POINT', '8', 'A', '10', '600000', '20', '5700000', '0', 'ENDSEC', '0', 'EOF'].join('\n'));
  await page.setInputFiles('#kmzIn', { name: 'far.dxf', mimeType: 'application/dxf', buffer: far }); await page.waitForSelector('#crsPick'); await page.selectOption('#crsPick', '26911'); assert.match(await page.locator('#crsAt').textContent(), /-115\./);
  await page.click('#csvMapDlg .pri'); await page.waitForFunction(() => window.__slopeWalk.SITES.some(s => Math.round(s.geoms[0].lonlat[0][0]) === -116 || Math.round(s.geoms[0].lonlat[0][0]) === -115));
});

await check('LiDAR exports open again: an ASCII grid in its zip, and a hillshade picture is left out by name', {}, async ({ page, context }) => {
  await app.openFiles(page); await app.loadArea(page); const { mkdtemp } = await import('node:fs/promises'), { join } = await import('node:path'), { tmpdir } = await import('node:os'), dir = await mkdtemp(join(tmpdir(), 'sw-')), at = {};
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  for (const t of ['ASCII grid', 'Hillshade GeoTIFF', 'GeoTIFF elevation']) {
    await page.locator('#layers [data-k="n:ep_1"]').click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Export' }).first().click();
    const [d] = await Promise.all([page.waitForEvent('download'), page.locator('.lyCtx button', { hasText: t }).first().click()]); await d.saveAs(at[t] = join(dir, d.suggestedFilename()));
  }
  const h = await page.evaluate(() => window.__slopeWalk.T.H[4321]), cdp = await context.newCDPSession(page);
  await page.evaluate(() => { const E = window.__slopeWalk.EPOCHS; E.remove(E.list[0].id); }); await page.setInputFiles('#fileIn', at['ASCII grid']);
  await page.waitForFunction(() => window.__slopeWalk.EPOCHS.list.length === 1 && window.__slopeWalk.T, null, { timeout: 60000 }); assert.ok(Math.abs(await page.evaluate(() => window.__slopeWalk.T.H[4321]) - h) < .01);
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 700, y: 400, data: { items: [], files: [at['Hillshade GeoTIFF']], dragOperationsMask: 1 } });
  await page.waitForFunction(() => /is a picture/.test(document.getElementById('toast').textContent), null, { timeout: 60000 }); assert.equal(await page.evaluate(() => window.__slopeWalk.EPOCHS.list.length), 1);
});

await check('Photos add up, one without a location can be dragged onto the ground, and Undo brings photos back', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  await page.evaluate(() => { if (document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); window.__slopeWalk.setMode('orbit'); });
  // Small JPEGs drawn here have no GPS, like photos sent through a chat app
  const drop = names => page.evaluate(async ns => { const d = new DataTransfer(); for (const n of ns) { const c = document.createElement('canvas'); c.width = 80; c.height = 60; c.getContext('2d').fillRect(0, 0, 40, 60); d.items.add(new File([await new Promise(r => c.toBlob(r, 'image/jpeg'))], n, { lastModified: 5000 })); }
    dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); }, names);
  const count = n => page.waitForFunction(v => window.__slopeWalk.PHOTOS.list.length === v, n), key = k => page.locator(`#layers [data-k="${k}"]`);
  await drop(['a.jpg', 'b.jpg']); await count(2);
  await drop(['b.jpg', 'c.jpg']); await count(3);
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  await key('o:photos').click(); await key('o:h:No location').click();
  const b = await key('n:p:1').boundingBox();
  await page.mouse.move(b.x + 40, b.y + 12); await page.mouse.down(); await page.mouse.move(b.x + 90, b.y + 40, { steps: 3 });
  const [x, y] = await page.evaluate(() => { const c = document.querySelector('#view canvas').getBoundingClientRect(); return [c.x + c.width * .6, c.y + c.height * .6]; });
  await page.mouse.move(x, y, { steps: 4 }); await page.mouse.up();
  await page.waitForFunction(() => { const p = window.__slopeWalk.PHOTOS.list.find(p => p.id === 1); return p.hand && p.in && p.sp; });
  await key('n:photos').click(); await page.keyboard.press('Delete'); await count(0);
  await page.click('#lyUndo button'); await count(3);
  await page.waitForFunction(() => window.__slopeWalk.PHOTOS.list.find(p => p.id === 1).sp);
  await key('n:p:1').click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Take off the map' }).click();
  await page.waitForFunction(() => !window.__slopeWalk.PHOTOS.list.find(p => p.id === 1).sp);
});

await check('Figure: in the preview a drawn mark is picked, pens keep their own colour, and clicks never change Swipe to Scroll', {}, async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.evaluate(async () => {
    const { openPreview } = await import('/src/figure-page.js?v=10'), c = document.createElement('canvas'); c.width = 1200; c.height = 750; c.getContext('2d').fillRect(0, 0, 1200, 750); const image = new Image(); image.src = c.toDataURL(); await image.decode(); window.kept = {};
    openPreview([1, 2].map(i => ({ id: 'f' + i, kind: '3d', num: String(i), title: 'Made up ' + i, load: async () => ({ image, marks: [], title: 'Made up ' + i, no: String(i), page: { paper: 'letter-l' }, pic: [744, 465] }) })), { kv: { get: async () => null, keep: async () => {}, del() {} }, toast() {}, esc: String, initialView: 'swipe', onMarks: (id, m) => { window.kept[id] = m; } });
  });
  await page.waitForFunction(() => /Draw directly/.test(document.querySelector('#figPreview .muHint')?.textContent));
  const at = async (x, y) => { const b = await page.locator('.fpCard.active .fpInk').boundingBox(); return [b.x + b.width * x, b.y + b.height * y]; }, drag = async (a, b) => { await page.mouse.move(...await at(...a)); await page.mouse.down(); await page.mouse.move(...await at((a[0] + b[0]) / 2, b[1]), { steps: 4 }); await page.mouse.move(...await at(...b), { steps: 4 }); await page.mouse.up(); };
  const kept = () => page.evaluate(() => window.kept.f1 || []), now = () => page.evaluate(() => [document.querySelector('.fpDeck').dataset.view, document.querySelector('.fpCount').textContent, document.querySelector('.muTools .on').dataset.t, !document.querySelector('.muPick').hidden]), tool = async (t, k) => { await page.click(`.muTools [data-t=${t}]`); if (k) await page.click(`.muFly [data-kind=${k}]`); };
  // The tray does not cover the arrows. A pen goes on drawing, in its own colour, and shapes keep theirs
  await tool('draw', 'marker'); const [tray, prev] = await Promise.all(['.muFly', '.fpArrow.prev'].map(q => page.locator(q).boundingBox())); assert.ok(tray.y + tray.height < prev.y, 'The arrow is under the pens');
  await page.click('.penCol'); assert.equal(await page.locator('.muColCard .pcDots').first().locator('button').count(), 6); await page.click('.muColCard [title=Green]'); await drag([.4, .2], [.6, .3]); await drag([.4, .4], [.6, .5]); assert.deepEqual((await kept()).map(m => [m.t, m.c, m.w]), [['pen', '#30c48d', 6.5], ['pen', '#30c48d', 6.5]]); assert.deepEqual((await now()).slice(2), ['draw', false]);
  await page.click('.penCol'); assert.equal(await page.locator('.muColCard .pcDots').last().locator('button[title=Green]').count(), 1, 'Colours of this design');
  for (const [t, k, n] of [['lineGrp', 'arrow', 3], ['shape', 'oval', 4], ['table', '', 5]]) { await tool(t, k); await drag([.7, .1 * n], [.85, .1 * n + .08]); assert.equal((await kept()).length, n); assert.deepEqual(await now(), ['swipe', '1 / 2', 'select', true]); }
  assert.ok((await kept())[3].c !== '#30c48d' && (await kept())[3].w < 5, 'The shape has the look of a pen');
  await tool('text'); await page.mouse.click(...await at(.3, .7)); await page.keyboard.type('Scarp'); await page.keyboard.press('Enter'); assert.deepEqual((await now()).slice(2), ['select', true]);
  // Text is typed where it lies, with no box of its own. A colour or a size changes the text and not the view
  const say = () => page.evaluate(() => { const s = document.querySelector('.fpSay'), c = getComputedStyle(s), r = s.getBoundingClientRect(); return s.hidden ? null : { w: r.width, back: c.backgroundColor, line: c.borderTopWidth }; }), text = async () => (await kept())[5];
  await page.mouse.click(...await at(.3, .7)); const s = await say(); assert.ok(s && s.w < 200 && s.back === 'rgba(0, 0, 0, 0)' && s.line === '0px', JSON.stringify(s));
  await page.click('.fpStyle [title=Red]'); await page.click('.fpStyle [data-fs="2"]'); assert.ok(await say(), 'Still typing'); assert.equal((await now())[0], 'swipe'); await page.keyboard.press('End'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('two'); await page.keyboard.press('Escape');
  assert.deepEqual([(await text()).text, (await text()).c, (await text()).fs, (await now())[0]], ['Scarp\ntwo', '#e5484d', 20, 'swipe']); await page.click('.fpStyle [data-fs="-2"]'); assert.equal((await now())[0], 'swipe');
  // Its corners make it larger, and an empty text leaves nothing
  const grip = await page.evaluate(() => { const i = document.querySelector('.fpCard.active .fpInk').getBoundingClientRect(); return [i.x, i.y, i.width, i.height]; }), cur = () => page.evaluate(() => document.querySelector('.fpCard.active .fpInk').style.cursor); let found = false;
  for (let x = .3; x < .5 && !found; x += .005) for (let y = .7; y < .8 && !found; y += .008) { await page.mouse.move(grip[0] + grip[2] * x, grip[1] + grip[3] * y); found = await cur() === 'nwse-resize'; if (found) { await page.mouse.down(); await page.mouse.move(grip[0] + grip[2] * (x + .05), grip[1] + grip[3] * (y + .05), { steps: 4 }); await page.mouse.up(); } }
  assert.ok(found && (await text()).z > 1.2, 'A corner makes the text larger'); await page.keyboard.press('Control+z'); assert.equal((await text()).z, undefined);
  await tool('text'); await page.mouse.click(...await at(.5, .85)); await page.keyboard.press('Escape'); assert.equal((await kept()).length, 6);
  // Double clicks on an arrow and on nothing, and the arrow keys with a mark picked: the same figure in the same view
  for (const p of [[.775, .34], [.5, .9]]) { await page.mouse.dblclick(...await at(...p)); assert.deepEqual((await now()).slice(0, 2), ['swipe', '1 / 2']); }
  await page.mouse.click(...await at(.3, .7)); const x = (await kept())[5].pts[0][0]; await page.keyboard.press('Shift+ArrowRight'); assert.ok((await kept())[5].pts[0][0] > x && (await now())[1] === '1 / 2');
  // Its menu: lock, copy, paste, align
  await page.mouse.click(...await at(.3, .7), { button: 'right' }); await page.click('.muMenu [data-pa=lock]'); await page.keyboard.press('Delete'); assert.equal((await kept()).length, 6); assert.equal((await kept())[5].lk, true); await page.click('.muPick [data-pa=lock]');
  await page.keyboard.press('Control+c'); await page.keyboard.press('Control+v'); assert.equal((await kept()).length, 7); await page.click('.muPick [data-pa=menu]'); await page.click('.muMenu [data-pa=al-c]'); assert.ok(Math.abs((await kept())[6].pts[0][0] - .5) < .02); await page.click('.muPick [data-pa=del]'); assert.equal((await kept()).length, 6);
  await page.click('.fpArrow.next'); assert.equal((await now())[1], '2 / 2');
});

await check('Mark up: marks on a photo are kept, can be undone, are in the saved picture and the package, and never in the photo', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  // Left half striped, so that blur can be told from the picture below it
  const make = pg => pg.evaluate(async () => { const c = document.createElement('canvas'); c.width = 1200; c.height = 800; const g = c.getContext('2d'); g.fillStyle = '#6a7f5a'; g.fillRect(0, 0, 1200, 800); for (let x = 0; x < 600; x += 8) { g.fillStyle = x % 16 ? '#fff' : '#000'; g.fillRect(x, 0, 8, 800); }
    const b = await new Promise(r => { c.toBlob(r, 'image/jpeg', .95); }); let t = ''; for (const v of new Uint8Array(await b.arrayBuffer())) t += String.fromCharCode(v); return btoa(t); }), photo = await make(page);
  const drop = (pg, b64, name, time) => pg.evaluate(([t, n, at]) => { const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob(t), c => c.charCodeAt(0))], n, { type: /jpg$/.test(n) ? 'image/jpeg' : '', lastModified: at })); dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); }, [b64, name, time]);
  const count = (pg, n) => pg.waitForFunction(v => window.__slopeWalk.PHOTOS.list.length === v, n), marks = pg => pg.evaluate(() => window.__slopeWalk.PHOTOS.list[0].marks);
  await drop(page, photo, 'slope.jpg', 7000); await count(page, 1);
  const before = await page.evaluate(() => { delete window.showSaveFilePicker; return window.__slopeWalk.PHOTOS.list[0].file.size; }), start = () => page.evaluate(() => { window.__slopeWalk.PHOTOS.markUp(window.__slopeWalk.PHOTOS.list[0]); });
  await start(); await page.waitForSelector('#markUp .muInk');
  // Where a spot of the photo is on the screen
  const s = await page.locator('#markUp .muStage').boundingBox(), k = Math.min(s.width / 1200, s.height / 800), at = (x, y) => [s.x + (s.width - 1200 * k) / 2 + x * k, s.y + (s.height - 800 * k) / 2 + y * k];
  const drag = async (a, b) => { await page.mouse.move(...at(...a)); await page.mouse.down(); await page.mouse.move(...at(...b), { steps: 4 }); await page.mouse.up(); };
  await page.keyboard.press('c'); await drag([900, 500], [1000, 300]); await page.keyboard.type('Head scarp'); await page.keyboard.press('Enter');
  await page.keyboard.press('g'); for (const p of [[700, 600], [1000, 600], [1000, 720]]) await page.mouse.click(...at(...p)); await page.keyboard.press('Enter');
  await page.keyboard.press('b'); await drag([100, 100], [400, 300]);
  let m = await marks(page); assert.deepEqual(m.map(x => [x.t, x.pts.length, x.text]), [['call', 2, 'Head scarp'], ['area', 3, undefined], ['blur', 2, undefined]]);
  assert.ok(Math.hypot(m[0].pts[0][0] - .75, m[0].pts[0][1] - .625) < .004, 'The tip is where it was pressed');
  await page.keyboard.press('Control+z'); assert.equal((await marks(page)).length, 2); await page.keyboard.press('Control+y'); assert.equal((await marks(page)).length, 3);
  // Move the tip by its handle, then an empty label takes the callout away again
  await page.keyboard.press('v'); await page.mouse.click(...at(1000, 300)); await drag([900, 500], [840, 520]); m = await marks(page); assert.ok(Math.abs(m[0].pts[0][0] - .7) < .004 && Math.abs(m[0].pts[1][0] - 1000 / 1200) < .004, 'Only the tip moved');
  await page.keyboard.press('c'); await drag([700, 100], [800, 160]); await page.keyboard.press('Enter'); assert.equal((await marks(page)).length, 3);
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#markUp [data-x=file]')]); assert.equal(d.suggestedFilename(), 'slope marked.jpg');
  const seen = await page.evaluate(async t => { const b = await createImageBitmap(new Blob([Uint8Array.from(atob(t), c => c.charCodeAt(0))])), c = document.createElement('canvas'); c.width = b.width; c.height = b.height; const g = c.getContext('2d'); g.drawImage(b, 0, 0); const row = (x, y) => { const d = g.getImageData(x, y, 64, 1).data, v = []; for (let i = 0; i < 64; i++) v.push(d[i * 4]); return Math.max(...v) - Math.min(...v); }; return [b.width, b.height, row(200, 200), row(200, 500), g.getImageData(1000, 281, 1, 1).data[0]]; }, readFileSync(await d.path()).toString('base64'));
  assert.deepEqual(seen.slice(0, 2), [1200, 800], 'Full size'); assert.ok(seen[2] < 90 && seen[3] > 200, `The stripes are gone where it is blurred, and only there: ${seen}`); assert.ok(seen[4] > 240, 'The label box is in the picture');
  await page.click('#markUp button:has-text("PDF page")'); await page.waitForSelector('#figPage canvas[data-n]'); await page.fill('#fpTitle', 'Head scarp'); const [sheet] = await Promise.all([page.waitForEvent('download'), page.click('#figPage [type=submit]')]); assert.equal(sheet.suggestedFilename(), 'Figure 1 Head scarp.pdf'); await page.click('#figPage [data-x=add]'); await page.waitForSelector('#figPage [data-x=add]:has-text("Kept as figure 1")');
  assert.deepEqual(await page.evaluate(async () => (await import('/src/figure-core.js?v=10')).FIG.list.map(f => [f.kind, f.title, f.marks.length > 0])), [['photo', 'Head scarp', true]]); await page.click('#figPage [data-x=back]');
  await page.click('#markUp [data-x=done]'); assert.equal(await page.locator('#markUp').count(), 0); assert.equal(await page.evaluate(() => window.__slopeWalk.PHOTOS.list[0].file.size), before);
  // In the package, for someone else; and after a new visit here
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  await page.locator('#layers [data-k^="n:ep_"]').first().click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Save as package' }).click();
  const [f] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]), pack = readFileSync(await f.path()).toString('base64'), kept = await marks(page);
  const next = await app.open(); await drop(next.page, pack, 'Made up.swp', 5); await count(next.page, 1); assert.deepEqual(await marks(next.page), kept);
  assert.deepEqual(next.errors, []); await next.context.close();
  await page.reload(); await page.waitForFunction(() => window.__slopeWalk?.PHOTOS); await drop(page, photo, 'slope.jpg', 7000); await count(page, 1); assert.deepEqual(await marks(page), kept);
});

await check('Figure: a frozen 3D view keeps its marks on the ground, shows boreholes instead of models, comes back after a reload, and goes onto a PDF page', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const kml = await page.evaluate(([e, n]) => { const p = (x, y) => { const [la, lo] = window.__slopeWalk.ll(e + x, n + y); return `${lo},${la},0`; }, pt = (t, x, y) => `<Placemark><name>${t}</name><Point><coordinates>${p(x, y)}</coordinates></Point></Placemark>`; return `<kml><Document>${pt('BH26-01', 480, 500)}${pt('BH26-02', 520, 520)}${pt('SI-04', 560, 470)}</Document></kml>`; }, [AREA.x0, AREA.y0]);
  await page.setInputFiles('#kmzIn', { name: 'holes.kml', mimeType: 'text/xml', buffer: Buffer.from(kml) }); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  const stand = (x, y, z) => page.evaluate(p => { const s = window.__slopeWalk; s.cam.position.set(...p); s.orbit.target.set(0, 0, 0); s.orbit.update(); }, [x, y, z]);
  await page.evaluate(() => { delete window.showSaveFilePicker; if (document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); window.__slopeWalk.setMode('orbit'); }); await stand(180, 260, 420);
  const size = await page.evaluate(() => { const c = window.__slopeWalk.renderer.domElement; return [c.width, c.height, c.style.width]; });
  await page.click('#tFigure'); await page.waitForSelector('#figBar [data-x=freeze]'); const fig = f => page.evaluate(async ([src]) => { const { FIG } = await import('/src/figure-core.js?v=10'); return new Function('F', 'return ' + src)(FIG); }, [f]);
  await page.click('#figBar [data-x=freeze]'); await page.waitForSelector('#figPreview .fpCard.active .fpPageCv[data-n]');
  assert.deepEqual(await page.evaluate(() => { const c = window.__slopeWalk.renderer.domElement; return [c.width, c.height, c.style.width]; }), size, 'The 3D view has its own size again');
  const at = async (x, y) => { const b = await page.locator('#figPreview .fpCard.active .fpInk').boundingBox(); return [b.x + b.width * x, b.y + b.height * y]; };
  await page.click('#figPreview .fpRail [data-t=text]'); await page.mouse.click(...await at(.5, .55)); await page.keyboard.type('Toe'); await page.keyboard.press('Enter');
  const one = await fig("({ tip: F.list[0].marks.find(m => m.text === 'Toe').pts, shot: F.list[0].shot })");
  await page.click('#figPreview [data-x=reframe]'); await page.waitForSelector('#figBar [data-x=freeze]'); await stand(-220, 240, 360); await page.waitForTimeout(300); await page.click('#figBar [data-x=freeze]'); await page.waitForSelector('#figPreview .fpCard.active .fpPageCv[data-n]');
  const two = await fig("({ tip: F.list[0].marks.find(m => m.text === 'Toe').pts, shot: F.list[0].shot, n: F.list.length })"); assert.equal(two.n, 1, 'Still the same figure');
  const { toGround } = await import('../../src/figure-geom.js'), H = await page.evaluate(() => { const { T } = window.__slopeWalk; return { H: [...T.H], nx: T.nx, ny: T.ny, x0: T.x0, y1: T.y1, cell: T.cell }; }), z = (E, N) => H.H[Math.floor((H.y1 - N) / H.cell) * H.nx + Math.floor((E - H.x0) / H.cell)] ?? NaN, [a, b] = [one, two].map(f => toGround(f.shot, f.tip[0], z, H.cell));
  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 3, `The tip is on the same ground: ${a} and ${b}`); assert.ok(Math.abs(one.tip[0][0] - two.tip[0][0]) > .02, 'and at another place of the picture');
  await page.fill('#fpCurTitle', 'Example slope'); await page.fill('#fpCurNo', '3b');
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#figPreview [type=submit]')]); assert.equal(d.suggestedFilename(), 'Figures.pdf'); const pdf = readFileSync(await d.path()); assert.equal(pdf.subarray(0, 5).toString(), '%PDF-'); assert.ok(pdf.length > 50000);
  await page.keyboard.press('Escape'); assert.equal(await page.locator('#figPreview').count(), 0); assert.equal(await page.locator('#tLidar').isVisible(), true);
  await page.reload(); await page.waitForFunction(() => window.__slopeWalk?.FIGURE);
  await page.evaluate(() => window.__slopeWalk.FIGURE.preview()); await page.waitForSelector('#figPreview .fpCard.active .fpPageCv[data-n]');
  assert.equal(await fig('F.list[0].marks.length'), 1); assert.equal(await fig('F.list[0].title'), 'Example slope');
  await page.click('#figPreview [data-v=grid]'); await page.click('#figPreview .fpCard [data-gact=del]'); assert.equal(await fig('F.list.length'), 0);
});

await check('Figure: the 2D map is frozen to scale, its marks stay on the ground, and it goes back to the same place', {}, async ({ page }) => {
  await app.openFiles(page); await app.lidarMap(page);
  const kml = await page.evaluate(([e, n]) => { const p = (x, y) => { const [la, lo] = window.__slopeWalk.ll(e + x, n + y); return `${lo},${la},0`; }; return `<kml><Document><Placemark><name>BH26-01</name><Point><coordinates>${p(480, 500)}</coordinates></Point></Placemark><Placemark><name>Example line</name><LineString><coordinates>${p(300, 480)} ${p(700, 520)}</coordinates></LineString></Placemark></Document></kml>`; }, [AREA.x0, AREA.y0]);
  await page.setInputFiles('#kmzIn', { name: 'holes.kml', mimeType: 'text/xml', buffer: Buffer.from(kml) }); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 2);
  await page.evaluate(([e, n]) => { delete window.showSaveFilePicker; const w = window.__slopeWalk; w.map.setView(w.ll(e + 500, n + 500), 16, { animate: false }); document.getElementById('contours').value = '5'; }, [AREA.x0, AREA.y0]);
  const fig = f => page.evaluate(async ([src]) => { const { FIG } = await import('/src/figure-core.js?v=10'); return new Function('F', 'return ' + src)(FIG); }, [f]), freeze = async () => { await page.click('#figBar [data-x=freeze]'); await page.waitForSelector('#figPreview .fpCard.active .fpPageCv[data-n]'); };
  await page.click('#tFigure'); await page.waitForSelector('#figBar [data-x=freeze]'); assert.equal(await fig('F.flat'), true); assert.equal(await page.evaluate(() => document.body.classList.contains('bigmap')), true, 'The map stays');
  await page.selectOption('#fgScale', '2000'); await freeze();
  const one = await fig('({ shot: F.list[0].shot, at: F.list[0].at })'); assert.equal(one.at.S, 2000); assert.ok(Math.abs(one.shot.F[2] - 744 / 72 * .0254 * 2000) < .01, 'The page is to scale'); assert.equal(one.at.back, 'hill'); assert.match(one.at.credits.join(' '), /Contours every 5 m/);
  const at = async (x, y) => { const b = await page.locator('#figPreview .fpCard.active .fpInk').boundingBox(); return [b.x + b.width * x, b.y + b.height * y]; };
  await page.click('#figPreview .fpRail [data-t=text]'); await page.mouse.click(...await at(.6, .6)); await page.keyboard.type('Toe'); await page.keyboard.press('Enter');
  const { toGround } = await import('../../src/figure-geom.js'), tip = () => fig("({ s: F.list[0].shot, p: F.list[0].marks.find(m => m.text === 'Toe').pts[0] })").then(r => toGround(r.s, r.p)), a = await tip();
  await page.click('#figPreview [data-x=reframe]'); await page.waitForSelector('#figBar [data-x=freeze]'); const back = await fig('F.flatShot()'); assert.equal(back.S, 2000); assert.ok(Math.hypot(back.F[0] - one.shot.F[0], back.F[1] - one.shot.F[1]) < 2, 'The map is back at the same place');
  await page.selectOption('#fgScale', '3000'); await freeze(); assert.equal(await fig('F.list[0].at.S'), 3000); const b = await tip(); assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < .05, 'The tip is on the same ground'); assert.equal(await fig('F.list.length'), 1);
  await page.fill('#fpCurTitle', 'Example map');
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#figPreview [type=submit]')]); assert.equal(d.suggestedFilename(), 'Figures.pdf'); assert.ok(readFileSync(await d.path()).length > 50000);
  await page.click('#figPreview [data-x=back]'); assert.equal(await page.evaluate(() => document.body.classList.contains('bigmap') && !document.body.classList.contains('fig2')), true, 'Back gives the map back');
});

await check('Figure: the frame and the paper change shape, marks go to another figure, and the list is named, sorted, saved as one PDF and kept in a package', {}, async ({ page }) => {
  await app.openFiles(page); await app.lidarMap(page); await page.evaluate(([e, n]) => { delete window.showSaveFilePicker; const w = window.__slopeWalk; w.map.setView(w.ll(e + 500, n + 500), 16, { animate: false }); }, [AREA.x0, AREA.y0]);
  const fig = (f, pg = page) => pg.evaluate(async ([src]) => { const { FIG } = await import('/src/figure-core.js?v=10'); return new Function('F', 'return ' + src)(FIG); }, [f]), freeze = async () => { await page.click('#figBar [data-x=freeze]'); await page.waitForSelector('#figPreview .fpCard.active .fpPageCv[data-n]'); }, open = async () => { await page.click('#tFigure'); await page.waitForSelector('#figBar [data-x=freeze]'); };
  await open(); await page.selectOption('#fgScale', '2000');
  // Drag the right edge symmetrically: frame gets narrower at the same scale
  const box = await page.locator('.fgFrame').boundingBox(), y = box.y + box.height / 2; await page.mouse.move(box.x + box.width, y); await page.mouse.down(); await page.mouse.move(box.x + box.width * .75, y, { steps: 5 }); await page.mouse.up();
  const w = (await fig('F.size'))[0]; assert.ok(Math.abs(w - 372) < 12, `Half as wide: ${w}`); assert.equal((await fig('F.flatShot()')).S, 2000);
  await freeze(); const one = await fig('({ shot: F.list[0].shot, pic: F.list[0].pic })'); assert.ok(Math.abs(one.shot.F[2] - one.pic[0] / 72 * .0254 * 2000) < .01, 'Still to scale');
  const at = async (x, y) => { const b = await page.locator('#figPreview .fpCard.active .fpInk').boundingBox(); return [b.x + b.width * x, b.y + b.height * y]; };
  await page.click('#figPreview .fpRail [data-t=text]'); await page.mouse.click(...await at(.5, .6)); await page.keyboard.type('Toe'); await page.keyboard.press('Enter');
  // Duplicate figure, rename, reorder in Grid, save all as PDF, and keep in a package
  await page.click('#figPreview [data-x=dupfig]'); await page.waitForFunction(() => document.querySelectorAll('#figPreview .fpCard').length === 2);
  await page.fill('#fpCurTitle', 'Whole slope');
  await page.click('#figPreview [data-v=grid]'); await page.locator('#figPreview .fpCard[data-i="1"]').dragTo(page.locator('#figPreview .fpCard[data-i="0"]'));
  assert.deepEqual(await fig('F.list.map(f => f.title)'), ['Whole slope', '']);
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#figPreview [type=submit]')]); assert.equal(d.suggestedFilename(), 'Figures.pdf'); const pdf = readFileSync(await d.path()).toString('latin1'); assert.match(pdf, /\/Count 2 /);
  await page.click('#figPreview [data-x=back]');
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await page.locator('#layers [data-k^="n:ep_"]').first().click({ button: 'right' }); await page.locator('.lyCtx button', { hasText: 'Save as package' }).click(); await page.waitForSelector('[data-w=figs]');
  const [f] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]), pack = readFileSync(await f.path()).toString('base64'), next = await app.open();
  for (let i = 0; i < 2; i++) { await next.page.evaluate(b => { const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob(b), c => c.charCodeAt(0))], 'Made up.swp', { lastModified: 5 })); window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: d })); }, pack); await next.page.waitForFunction(k => /^(Opened|Everything)/.test(document.getElementById('toast').textContent) && (k ? /already/ : /2 figures/).test(document.getElementById('toast').textContent), i, { timeout: 60000 }); }
  await next.page.evaluate(() => window.__slopeWalk.FIGURE.preview()); await next.page.waitForSelector('#figPreview .fpCard .fpPageCv[data-n]');
  assert.deepEqual(await fig('F.list.map(f => [f.title, f.marks.length])', next.page), [['Whole slope', 1], ['', 1]]); assert.deepEqual(next.errors, []); await next.context.close();
});

await check('Figure: the list fills a PowerPoint template, one figure a slide, with the title block, and a map can be frozen to its size', {}, async ({ page }) => {
  await app.openFiles(page); await app.lidarMap(page); await page.evaluate(([e, n]) => { delete window.showSaveFilePicker; const w = window.__slopeWalk; w.map.setView(w.ll(e + 500, n + 500), 16, { animate: false }); }, [AREA.x0, AREA.y0]);
  const freeze = async () => { await page.click('#figBar [data-x=freeze]'); await page.waitForSelector('#figPreview .fpCard.active .fpPageCv[data-n]'); }, open = async () => { await page.click('#tFigure'); await page.waitForSelector('#figBar [data-x=freeze]'); }, ask = async () => { await page.click('#figPreview [data-x=pptx]'); await page.waitForSelector('.pxDlg'); };
  await open(); await page.selectOption('#fgScale', '2000'); await freeze(); await page.fill('#fpCurTitle', 'Whole slope & toe');
  await page.click('#figPreview [data-x=back]'); await open(); await page.selectOption('#fgScale', '1000'); await freeze();
  const { deck } = await import('./deck.mjs'), file = { name: 'Example deck.pptx', mimeType: 'application/octet-stream', buffer: await deck() };
  await ask(); await page.click('.pxMode [data-m=custom]'); assert.equal(await page.locator('.pxDlg .pri').isDisabled(), true); await page.setInputFiles('#pxFile', { ...file, name: 'no.pptx', buffer: Buffer.from('no') }); await page.waitForSelector('.pxDlg .stat.bad'); await page.setInputFiles('#pxFile', file); await page.waitForSelector('#pxSlide');
  assert.deepEqual(await page.locator('.pxDlg .pxFields :is(input,textarea)').evaluateAll(l => l.map(e => e.value)), ['AB', 'Example project\nSecond line', 'May 2026']); assert.equal(await page.inputValue('#pxSlide'), '0'); await page.fill('.pxFields [data-i="2"]', 'June 2026');
  const save = async () => { const [d] = await Promise.all([page.waitForEvent('download'), page.click('.pxDlg .pri')]); assert.equal(d.suggestedFilename(), 'Example deck figures.pptx'); await page.waitForSelector('.pxDlg', { state: 'detached' }); return page.evaluate(async b => {
    const z = await JSZip.loadAsync(b, { base64: true }), out = { files: Object.keys(z.files).filter(f => !f.endsWith('/')).sort(), slides: [] }, doc = async f => new DOMParser().parseFromString(await z.file(f).async('string'), 'application/xml'), rel = await doc('ppt/_rels/presentation.xml.rels'); out.master = (await z.file('ppt/slideMasters/slideMaster1.xml').async('string')).match(/<a:t[^>]*>[^<]*/g).map(t => t.replace(/<[^>]*>/, ''));
    for (const s of (await doc('ppt/presentation.xml')).getElementsByTagName('p:sldId')) { const f = 'ppt/' + [...rel.getElementsByTagName('Relationship')].find(r => r.getAttribute('Id') === s.getAttribute('r:id')).getAttribute('Target'), d = await doc(f), t = d.getElementsByTagName('p:spTree')[0], ids = [...d.getElementsByTagName('p:cNvPr')].map(e => e.getAttribute('id')), p = [...t.children].find(e => e.localName === 'pic'), e = p.getElementsByTagName('a:ext')[0], r = await doc(f.replace('slides/', 'slides/_rels/') + '.rels'), blip = p.getElementsByTagName('a:blip')[0].getAttribute('r:embed'), img = [...r.getElementsByTagName('Relationship')].find(x => x.getAttribute('Id') === blip).getAttribute('Target');
      out.slides.push({ own: [...t.children].filter(e => e.localName === 'sp').map(e => e.textContent.trim()), all: t.textContent, twice: ids.length - new Set(ids).size, wide: +e.getAttribute('cx') / 914400, high: +e.getAttribute('cy') / 914400, crop: !!p.getElementsByTagName('a:srcRect').length, img: img.startsWith('../media/figure') && !!z.file('ppt/media/' + img.split('/').pop()) }); }
    return out; }, readFileSync(await d.path()).toString('base64')); };
  const a = await save(); assert.equal(a.slides.length, 2, 'Only the figures'); assert.deepEqual(a.slides.map(s => s.own), [['WHOLE SLOPE & TOE', '1', 'SITE PLAN'], ['MAP', '2', 'SITE PLAN']]); assert.ok(a.slides.every(s => !s.twice && !s.crop && s.img)); assert.ok(a.master.includes('June 2026') && a.master.includes('Second line') && !a.master.includes('May 2026'));
  assert.ok(!a.files.some(f => /slides\/slide[12]\.xml|image\d\.png/.test(f)), 'The examples are gone');
  // The slide with four pictures, after the slides of the template
  await ask(); await page.click('.pxMode [data-m=custom]'); await page.waitForSelector('#pxSlide'); await page.selectOption('#pxSlide', '1'); await page.check('.pxKeep input'); const b = await save(); assert.equal(b.slides.length, 4); assert.deepEqual(b.slides.slice(2).map(s => s.own), [['Figure a. Whole slope & toe'], ['Figure b. Map']]); assert.ok(b.files.includes('ppt/slides/slide1.xml')); assert.ok(b.slides[3].high > 5.7, 'It takes the room of all four');
});

await check('Figure: a profile becomes a section to scale with the holes near it, the map shows it and the photos, and photo numbers follow the list', {}, async ({ page }) => {
  await app.openFiles(page); await app.lidarMap(page); await page.evaluate(([e, n]) => { delete window.showSaveFilePicker; const w = window.__slopeWalk; w.map.setView(w.ll(e + 500, n + 500), 16, { animate: false }); }, [AREA.x0, AREA.y0]);
  const ll = await page.evaluate(([e, n]) => [[480, 505], [520, 700], [500, 400], [500, 600]].map(([x, y]) => window.__slopeWalk.ll(e + x, n + y)), [AREA.x0, AREA.y0]);
  await page.setInputFiles('#kmzIn', [{ name: 'holes.csv', mimeType: 'text/csv', buffer: Buffer.from(`Name,Latitude,Longitude,Depth (m)\nBH26-01,${ll[0]},20\nBH26-02,${ll[1]},30\n`) }, { name: 'line.kml', mimeType: 'text/xml', buffer: Buffer.from(`<kml><Document><Placemark><name>Example line</name><LineString><coordinates>${ll[2][1]},${ll[2][0]},0 ${ll[3][1]},${ll[3][0]},0</coordinates></LineString></Placemark></Document></kml>`) }]); await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  const fig = f => page.evaluate(async ([src]) => { const { FIG } = await import('/src/figure-core.js?v=10'); return new Function('F', 'return ' + src)(FIG); }, [f]);
  await page.evaluate(([e, n]) => { const w = window.__slopeWalk; w.PROF2D.toggle(true); for (const [x, y] of [[300, 500], [700, 500]]) { const [a, b] = w.ll(e + x, n + y); w.PROF2D.onMapClick(L.latLng(a, b)); } }, [AREA.x0, AREA.y0]); await page.waitForFunction(() => window.__slopeWalk.PROF2D.points.length > 20); await page.waitForTimeout(800);
  // Section skips intermediate framing page and opens straight in Preview with live section controls
  await page.click('#profFig'); await page.waitForSelector('#figPreview .fpSecPanel [data-sec=S]', { timeout: 60000 });
  await page.selectOption('#figPreview [data-sec=S]', '2500'); await page.waitForFunction(() => /ready/.test(document.querySelector('#figPreview .muHint')?.textContent || ''));
  await page.selectOption('#figPreview [data-sec=vex]', '2'); await page.waitForFunction(() => /ready/.test(document.querySelector('#figPreview .muHint')?.textContent || ''));
  const one = await fig('({ at: F.list[0].at, X: F.list[0].shot.X, pic: F.list[0].pic, strip: !!F.list[0].sec.strip, letter: F.list[0].sec.letter })'); assert.deepEqual([one.at.S, one.at.vex, one.letter, one.strip], [2500, 2, 'A', true]);
  assert.ok(Math.abs((one.X.x[1] - one.X.x[0]) * one.pic[0] / 72 * .0254 * 2500 - 400) < .1, 'To scale along the line');
  assert.ok(Math.abs((one.X.y[1] - one.X.y[0]) * one.pic[1] / 72 * .0254 * 1250 - (one.X.z[0] - one.X.z[1])) < .1, 'and twice as high');
  await page.click('#figPreview [data-x=back]');
  // Two photos of the list, on the map with the section
  await page.evaluate(async ([a, b]) => { const { FIG } = await import('/src/figure-core.js?v=10'), c = document.createElement('canvas'); c.width = 80; c.height = 60; c.getContext('2d').fillRect(0, 0, 80, 60); const file = await new Promise(r => c.toBlob(r, 'image/jpeg')); for (const [k, p, dir] of [['a', a, 90], ['b', b, null]]) await FIG.addPhoto({ key: k, file, marks: [], title: 'Photo ' + k, facts: [], at: { lat: p[0], lon: p[1], dir }, page: { paper: 'letter-l', m: 24 } }); }, [ll[2], ll[3]]);
  await page.click('#tFigure'); await page.waitForSelector('#fgPho'); assert.equal(await page.inputValue('#fgPho'), 'list'); await page.selectOption('#fgScale', '3000'); await page.click('#figBar [data-x=freeze]'); await page.waitForSelector('#figPreview .fpCard.active .fpPageCv[data-n]', { timeout: 60000 });
  const pho = await fig("F.list[3].marks.filter(m => m.t === 'pho')"); assert.deepEqual(pho.map(m => m.text), ['2', '3']); assert.ok(pho[0].pts[1][0] > pho[0].pts[0][0] + .01 && Math.abs(pho[0].pts[1][1] - pho[0].pts[0][1]) < .01, 'It looks east'); assert.deepEqual(pho[1].pts[0], pho[1].pts[1], 'No arrow without a direction'); assert.ok((await fig('F.list[3].at.legend')).some(r => r[2] === 'Section'));
  await page.reload(); await page.waitForFunction(() => window.__slopeWalk?.FIGURE); await page.evaluate(() => window.__slopeWalk.FIGURE.preview()); await page.waitForSelector('#figPreview .fpCard .fpPageCv[data-n]'); assert.equal(await fig('F.list[0].kind'), 'sec');
});

await check('Figure: a pipe profile follows a bent centreline, holds the cover survey against it, and is frozen, changed and kept', {}, async ({ page }) => {
  await app.openFiles(page); await app.lidarMap(page); const ground = await page.evaluate(([e, n]) => { delete window.showSaveFilePicker; const w = window.__slopeWalk; w.map.setView(w.ll(e + 500, n + 500), 16, { animate: false }); return Array.from({ length: 401 }, (_, i) => { const x = e + 300 + Math.min(i, 200), y = n + 400 + Math.max(0, i - 200); return [x, y, w.LMAP.sampleAt(x, y).z, ...w.ll(x, y)]; }); }, [AREA.x0, AREA.y0]);
  const line = `X,Y,ELEVATION\n${ground.map(g => `${g[0]},${g[1]},${(g[2] - 2).toFixed(3)}`).join('\n')}`, cover = `Latitude,Longitude,DOC_Meters,Line,Elevation__Meters,ELEVATION\n${ground.filter((_, i) => i % 40 === 20).map(g => `${g[3]},${g[4]},2,7,${(g[2] - 2).toFixed(2)},${g[2].toFixed(2)}`).join('\n')}`, file = (name, t) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(t) });
  const fig = f => page.evaluate(async ([src]) => { const { FIG } = await import('/src/figure-core.js?v=10'); return new Function('F', 'return ' + src)(FIG); }, [f]);
  await page.click('#tFigure'); await page.click('#figBar [data-x=pipe]'); await page.waitForSelector('#ppFile'); assert.equal(await page.isDisabled('#packDlg .pri'), true); await page.setInputFiles('#ppFile', [file('notes.csv', 'Name,Note\na,b')]); await page.waitForSelector('#packDlg .stat.bad');
  await page.setInputFiles('#ppFile', [file('Example line.csv', line), file('Example cover.csv', cover)]); await page.waitForSelector('#ppHigh'); assert.deepEqual(await page.locator('#ppHigh option').allTextContents(), ['ELEVATION', 'Elevation__Meters']); await page.selectOption('#ppHigh', '1'); await page.click('#packDlg .pri');
  // Pipe profile goes straight into Preview with live controls
  await page.waitForSelector('#figPreview .fpSecPanel [data-sec=dia]', { timeout: 60000 });
  const notes = () => page.locator('.fpSecNotes li').allTextContents(); assert.equal(await page.inputValue('#figPreview [data-sec=base]') === 'survey', false); assert.ok((await notes()).some(t => /match the pipe, not the ground/.test(t)), (await notes()).join()); assert.ok((await notes()).some(t => /Least cover under the LiDAR ground: (1\.[89]|2\.[01]) m/.test(t)), (await notes()).join());
  await page.fill('#figPreview [data-sec=dia]', '610'); await page.press('#figPreview [data-sec=dia]', 'Tab'); await page.waitForTimeout(400);
  await page.selectOption('#figPreview [data-sec=low]', '1.5'); await page.waitForTimeout(400);
  await page.selectOption('#figPreview [data-sec=ref]', 'top'); await page.waitForTimeout(400);
  const s = await fig('({ kind: F.list[0].kind, len: F.list[0].sec.len, pts: F.list[0].sec.p.length, dia: F.list[0].sec.pipe.dia, low: F.list[0].sec.low, ref: F.list[0].sec.pipe.ref, n: F.list[0].sec.cover.pts.length, strip: !!F.list[0].sec.strip })');
  assert.deepEqual(s, { kind: 'sec', len: 400, pts: 3, dia: .61, low: 1.5, ref: 'top', n: 10, strip: true });
  await page.reload(); await page.waitForFunction(() => window.__slopeWalk?.FIGURE); await page.evaluate(() => window.__slopeWalk.FIGURE.preview()); await page.waitForSelector('#figPreview .fpCard .fpPageCv[data-n]');
  assert.deepEqual(await fig('[F.list[0].sec.pipe.ref, F.list[0].sec.p.length]'), ['top', 3]);
});

await check('Figure: double clicks, Esc, app shortcuts and lost pictures leave no stuck or doubled window', {}, async ({ page }) => {
  await app.openFiles(page); await app.lidarMap(page); await page.evaluate(([e, n]) => { delete window.showSaveFilePicker; const w = window.__slopeWalk; w.map.setView(w.ll(e + 500, n + 500), 16, { animate: false }); }, [AREA.x0, AREA.y0]);
  const fig = f => page.evaluate(async ([src]) => { const { FIG } = await import('/src/figure-core.js?v=10'); return new Function('F', 'return ' + src)(FIG); }, [f]);
  await page.dblclick('#tFigure'); await page.waitForSelector('#figBar [data-x=freeze]'); assert.equal(await fig('F.stage'), 'move'); await page.keyboard.press('Tab'); await page.keyboard.press('m'); await page.keyboard.press('o'); assert.equal(await page.evaluate(() => document.body.classList.contains('bigmap') && !document.body.classList.contains('open3dMode')), true, 'Shortcuts of the app do not change what is behind the frame');
  await page.evaluate(() => document.querySelector('#figBar [data-x=freeze]').click()); await page.keyboard.press('Escape'); await page.waitForSelector('#figPreview .fpCard.active .fpPageCv[data-n]', { timeout: 60000 });
  assert.equal(await page.locator('#figPreview').count(), 1);
  const at = async (x, y) => { const b = await page.locator('#figPreview .fpCard.active .fpInk').boundingBox(); return [b.x + b.width * x, b.y + b.height * y]; };
  await page.click('#figPreview .fpRail [data-t=text]'); await page.mouse.click(...await at(.5, .4)); await page.keyboard.type('Toe'); await page.keyboard.press('Enter');
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#figPreview [data-x=png]')]); assert.match(d.suggestedFilename(), /\.png$/);
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); assert.equal(await page.locator('#figPreview').count(), 0);
});

await check('Figure: a photo page keeps its number, title and paper with the list, and typing never loses a click', {}, async ({ page }) => {
  await app.openFiles(page); await page.evaluate(async () => {
    delete window.showSaveFilePicker; const { setSlide } = await import('/src/figure-geom.js?v=6'); setSlide([700, 400]); localStorage.setItem('sw.figPaper', JSON.stringify({ paper: 'slide', m: 24 }));
    const d = new DataTransfer(); for (const n of ['a.jpg', 'b.jpg']) { const c = document.createElement('canvas'); c.width = 900; c.height = 600; c.getContext('2d').fillRect(0, 0, 450, 600); d.items.add(new File([await new Promise(r => { c.toBlob(r, 'image/jpeg'); })], n, { type: 'image/jpeg', lastModified: 7000 })); } dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true }));
  }); await page.waitForFunction(() => window.__slopeWalk.PHOTOS.list.length === 2);
  const start = async i => { await page.evaluate(k => { const { PHOTOS } = window.__slopeWalk; PHOTOS.markUp(PHOTOS.list[k]); }, i); await page.waitForSelector('#markUp .muInk'); }, sheet = async () => { await page.click('#markUp button:has-text("PDF page")'); await page.waitForSelector('#figPage [type=submit]:not(:disabled)'); }, keep = async n => { await page.click('#figPage [data-x=add]'); await page.waitForFunction(v => document.querySelector('#figPage [data-x=add]').textContent === `Kept as figure ${v}`, n); }, list = () => page.evaluate(async () => (await import('/src/figure-core.js?v=10')).FIG.list.map(f => [f.title, f.page.paper, f.marks.length]));
  await start(0); await page.click('#markUp [data-t=text]'); await page.mouse.click(700, 350); await page.keyboard.type('Toe'); await page.click('#markUp [data-k=c][data-v="#e5484d"]'); assert.equal(await page.isVisible('#markUp .muSay'), true, 'Still typing'); await page.keyboard.press('Enter'); assert.deepEqual(await page.evaluate(() => window.__slopeWalk.PHOTOS.list[0].marks.map(m => [m.text, m.c])), [['Toe', '#e5484d']], 'A colour pressed while a label is typed is used');
  await sheet(); await keep(1); await page.fill('#fpTitle', 'Crest\nof slope'); assert.equal(await page.textContent('#figPage [data-x=add]'), 'Update figure 1'); assert.equal(await page.isDisabled('#figPage [data-x=add]'), false); await page.selectOption('#fpPaper', 'tabloid-l'); await keep(1); assert.deepEqual(await list(), [['Crest of slope', 'tabloid-l', 1]]);
  let saved = 0; page.on('download', () => saved++); await page.fill('#fp_drawn', 'AB'); await page.press('#fp_drawn', 'Enter'); await page.waitForTimeout(700); assert.equal(saved, 0, 'Enter in a field does not save'); assert.equal(await page.locator('#figPage').count(), 1); await page.keyboard.press('Escape'); await page.click('#markUp [data-x=done]');
  await start(1); await sheet(); await keep(2); assert.equal(await page.inputValue('#fp_fig'), '2'); await page.keyboard.press('Escape'); await page.click('#markUp [data-x=done]'); assert.equal((await list())[1][1], 'tabloid-l');
  await page.evaluate(() => { localStorage.setItem('sw.figPaper', JSON.stringify({ paper: 'slide', m: 24 })); }); await start(0); await sheet(); assert.equal(await page.inputValue('#fpTitle'), 'Crest of slope'); assert.equal(await page.inputValue('#fpPaper'), 'tabloid-l'); assert.equal(await page.textContent('#figPage [data-x=add]'), 'Update figure 1');
});

await check('Figure: an ASCII grid that is on the 2D map is also on its page', {}, async ({ page }) => {
  const n = 80, asc = `ncols ${n}\nnrows ${n}\nxllcorner 500000\nyllcorner 5600000\ncellsize 5\nNODATA_value -9999\n${Array.from({ length: n }, (_, j) => Array.from({ length: n }, (_, i) => (300 + 20 * Math.sin(i / 6) + j / 2).toFixed(2)).join(' ')).join('\n')}`;
  await page.setInputFiles('#fileIn', [{ name: 'grid.asc', mimeType: 'text/plain', buffer: Buffer.from(asc) }, { name: 'grid.prj', mimeType: 'text/plain', buffer: Buffer.from('PROJCS["NAD83 / UTM zone 12N",AUTHORITY["EPSG","26912"]]') }]); await page.waitForFunction(() => window.__slopeWalk.INDEX);
  await page.evaluate(() => { const w = window.__slopeWalk; if (!document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); w.LMAP.setOn(true, true); w.map.setView(w.ll(500200, 5600200), 17, { animate: false }); }); await page.waitForTimeout(2500);
  await page.click('#tFigure'); await page.waitForSelector('#figBar [data-x=freeze]'); await page.selectOption('#fgScale', '1000'); await page.click('#figBar [data-x=freeze]'); await page.waitForSelector('#figPreview .fpCard.active .fpPageCv[data-n]');
  const shades = await page.evaluate(async () => { const { FIG } = await import('/src/figure-core.js?v=10'), { MAKER } = await import('/src/mapmaker-core.js?v=3'), { F: [x0, y1, w, h], epsg } = FIG.list[0].shot, a = FIG.list[0].at, { H } = await MAKER.ground({ epsg, f: proj4('EPSG:4326', 'EPSG:' + epsg), x0, y1, x1: x0 + w, y0: y1 - h, lat: a.lat, lon: a.lon }, 186, 119, 'hill', { stop: false, waits: new Set() }); return H.filter(v => v === v).length / H.length; });
  assert.ok(shades > .6, `The page has heights on ${Math.round(shades * 100)} % of its dots`);
});

await check('Layers panel: right-click exports one folder, Delete and Undo, rename, Outside, and change once there is a second set', {}, async ({ page }) => {
  await app.openFiles(page); await app.loadArea(page);
  const kml = await page.evaluate(([e, n]) => { const p = (x, y, t) => { const [la, lo] = window.__slopeWalk.ll(e + x, n + y); return `<Placemark><name>${t}</name><Point><coordinates>${lo},${la},0</coordinates></Point></Placemark>`; };
    return `<kml><Document><Folder><name>North</name>${p(450, 550, 'Alpha')}${p(520, 560, 'Bravo')}</Folder><Folder><name>South</name>${p(500, 450, 'Charlie')}</Folder></Document></kml>`; }, [AREA.x0, AREA.y0]);
  await page.setInputFiles('#kmzIn', { name: 'sites.kml', mimeType: 'text/xml', buffer: Buffer.from(kml) });
  const count = n => page.waitForFunction(v => window.__slopeWalk.SITES.length === v, n), key = k => page.locator(`#layers [data-k="${k}"]`), W = 'window.__slopeWalk';
  await count(3);
  assert.equal(await page.locator('#expSiteCsv').isVisible(), false, 'Exports live in the Layers panel');
  await page.evaluate(() => { if (document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); });
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await key('o:k:a1').click();
  // Right-click, Export, CSV: only the folder's own sites
  await key('n:f:a1/North').click({ button: 'right' });
  await page.locator('.lyCtx button', { hasText: 'Export' }).click();
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('.lyCtx').nth(1).locator('button', { hasText: 'CSV' }).click()]);
  const text = readFileSync(await d.path(), 'utf8');
  assert.match(text, /Alpha/); assert.match(text, /Bravo/); assert.doesNotMatch(text, /Charlie/);
  // Delete and Undo, and a hidden folder comes back hidden
  await key('e:f:a1/South').click(); await key('n:k:a1').click(); await page.keyboard.press('Delete'); await count(0);
  await page.click('#lyUndo button'); await count(3);
  assert.equal(await key('e:f:a1/South').getAttribute('aria-pressed'), 'false');
  await page.locator('#view canvas').first().dispatchEvent('pointerdown'); await page.keyboard.press('Delete'); await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__slopeWalk.SITES.length), 3, 'Delete belongs to the panel only while it is in use');
  await key('n:f:a1/North').click(); await page.keyboard.press('F2'); await page.keyboard.type('Creek'); await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.__slopeWalk.SITES.filter(s => s.folder === 'Creek').length), 2);
  // Outside, and Change without a second set
  await key('e:outside').click(); assert.equal(await page.evaluate(() => document.getElementById('lidBg').value), 'none');
  await key('e:outside').click(); assert.equal(await page.evaluate(() => document.getElementById('lidBg').value), 'hrdem');
  await key('n:ground').click(); await page.selectOption('#lyCol', 'chg');
  await page.waitForFunction(() => /Drop a second LiDAR folder/.test(document.getElementById('toast').textContent));
  assert.equal(await page.locator('#cmpFolder, #cmpFiles, #cmpAdd').count(), 0, 'LiDAR is dropped in, there is no button for it');
  assert.equal(await page.locator('#legend').isVisible(), false);
  assert.equal(await page.evaluate(() => document.getElementById('colour').value), 'hill');
  // Two LiDAR sets: removing the main one keeps the other, and Undo gives both their roles back
  await page.locator('#layers [data-k="n:ep_1"]').click();      // already picked when the second set comes: its settings must follow
  await page.evaluate(files => { const dt = new DataTransfer(); for (const [n, b] of files) dt.items.add(new File([Uint8Array.from(atob(b), c => c.charCodeAt(0))], n)); document.getElementById('layers').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); }, syntheticFiles().map(f => [f.name, f.buffer.toString('base64')]));
  const roles = (a, b) => page.waitForFunction(([x, y]) => window.__slopeWalk.EPOCHS.primaryId === x && window.__slopeWalk.EPOCHS.compareId === y, [a, b], { timeout: 20000 });
  await roles(1, 2);
  await page.waitForFunction(() => !window.__slopeWalk.isBusy?.() && document.querySelector('#layers [data-k="n:change"]'));
  assert.equal(await page.locator('#lySel #cmpToggle').count(), 0, 'Individual LiDAR row does not duplicate Change Detection');
  assert.equal(await page.locator('#layers', { hasText: 'standby' }).count(), 0, 'No standby badge on secondary LiDAR');
  await page.locator('#layers [data-k="n:change"]').click();
  await page.locator('#lySel #cmpToggle').waitFor();
  // 2D LiDAR Change button turns Change ON and opens inline popover; Escape closes it
  await page.evaluate(() => { if (!document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); });
  await page.locator('.mswitch button[data-k="lidar"]').click();
  await page.waitForFunction(() => !document.querySelector('#lidTools .lseg button[data-c="chg"]').disabled);
  await page.locator('#lidTools .lseg button[data-c="chg"]').click();
  await page.locator('#lidChgPop').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.getElementById('colour').value), 'chg');
  // Picking the other set in Newer auto-swaps Newer/Older without error
  const sBefore = await page.evaluate(() => ({ sign: window.__slopeWalk.CHG.sign, older: document.getElementById('lcOlder').value }));
  await page.selectOption('#lcNewer', sBefore.older);
  assert.equal(await page.evaluate(() => window.__slopeWalk.CHG.sign), -sBefore.sign, 'Selecting the other set in Newer auto-swaps');
  await page.keyboard.press('Escape');
  await page.locator('#lidChgPop').waitFor({ state: 'hidden' });
  await page.locator('#layers [data-k="n:ep_1"]').click(); await page.keyboard.press('Delete'); await roles(2, null);
  await page.waitForFunction(() => window.__slopeWalk.EPOCHS.list[0].entries.length > 0);
  await page.click('#lyUndo button'); await roles(1, 2);
});

await check('The Layers panel starts hidden, lists every layer, and shows and hides them', {}, async ({ page }) => {
  await app.openFiles(page);
  await app.loadArea(page);
  const visible = () => page.locator('#layers').isVisible(), W = 'window.__slopeWalk';
  await page.waitForFunction(() => document.body.classList.contains('lyOpen'));
  assert.equal(await visible(), true);
  await page.setInputFiles('#kmzIn', { name: 'sites.kml', mimeType: 'text/xml', buffer: Buffer.from(await page.evaluate(([e, n]) => {
    const at = (x, y) => { const [la, lo] = window.__slopeWalk.ll(e + x, n + y); return `<Point><coordinates>${lo},${la},0</coordinates></Point>`; };
    return `<kml><Document><Folder><name>North</name><Placemark><name>Alpha</name>${at(450, 550)}</Placemark><Placemark><name>Bravo</name>${at(520, 560)}</Placemark></Folder>
      <Folder><name>South</name><Placemark><name>Charlie</name>${at(500, 450)}</Placemark></Folder></Document></kml>`;
  }, [AREA.x0, AREA.y0])) });
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  await page.evaluate(() => { if (document.body.classList.contains('bigmap')) document.getElementById('bigBtn').click(); window.__slopeWalk.setMode('orbit'); });
  const labels = () => page.evaluate(() => window.__slopeWalk.scene.children.flatMap(o => o.children).filter(o => o.isCSS2DObject && /Alpha|Bravo|Charlie/.test(o.element.textContent)).length);
  const key = k => page.locator(`#layers [data-k="${k}"]`);
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await page.locator('#layers').waitFor();
  assert.equal(await labels(), 3);
  await key('o:k:a1').click(); await key('e:f:a1/North').click();
  assert.equal(await labels(), 1);
  await key('e:f:a1/North').click();
  assert.equal(await labels(), 3);
  // Contours: on with the eye, then a new interval from the settings under the list
  await key('e:contours').click();
  await page.waitForFunction(() => document.getElementById('contours').value === '2');
  await key('n:contours').click(); await page.selectOption('#lyCont', '5');
  assert.equal(await page.evaluate(() => document.getElementById('contours').value), '5');
  await key('n:ground').click(); await page.selectOption('#lyCol', 'slope');
  assert.equal(await page.evaluate(() => document.getElementById('colour').value), 'slope');
  // See-through stays on when the sites are drawn again
  await key('n:k:a1').click();
  await page.evaluate(() => { const f = document.getElementById('lyFade'); f.value = '50'; f.dispatchEvent(new Event('input', { bubbles: true })); });
  await key('e:f:a1/South').click(); await page.waitForTimeout(500);
  const faded = await page.evaluate(() => window.__slopeWalk.scene.children.flatMap(o => o.children).filter(o => o.isCSS2DObject && /Alpha|Bravo/.test(o.element.textContent)).map(o => +o.element.style.opacity));
  assert.deepEqual(faded, [.5, .5]);
  // Search finds a site, and typing does not drive
  await page.fill('#lyQ', 'char');
  assert.equal(await page.locator('#lyList .lyRow').count(), 1);
  await page.fill('#lyQ', '');
  // Keys: Tab walks through the panel without opening the top-down map; Space presses a button without making you jump
  await page.focus('#lyFile'); await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'shOpen'); await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.closest('#lyList') !== null), true);
  assert.equal(await page.evaluate(() => window.__slopeWalk.MAP2D?.on ?? false), false);
  await page.evaluate(() => { window.__sp = 0; addEventListener('keydown', e => { if (e.code === 'Space') window.__sp++; }); });
  await key('e:k:a1').focus(); await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => window.__sp), 0);
  assert.equal(await key('e:k:a1').getAttribute('aria-pressed'), 'false');
  await key('e:k:a1').press('Space');
  // Pipelines and change detection keep their own settings here
  await key('e:pipes').click(); await key('n:pipes').click();
  await page.locator('#lySel #abSt').waitFor();
  await page.locator('#layers .lyName[data-k^="n:ep_"]').first().click();
  await page.locator('#lySel [data-a=export]').waitFor();
  // Adding a site keeps hidden folders hidden; a search result brings its site back into view
  await key('e:f:a1/North').click();
  await page.evaluate(() => document.getElementById('appendSiteBtn').click());
  await page.setInputFiles('#kmzIn', { name: 'more.csv', mimeType: 'text/csv', buffer: Buffer.from('name,lat,lon\nDelta,' + await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n).join(','), [AREA.x0 + 480, AREA.y0 + 480])) });
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 4);
  assert.equal(await key('e:f:a1/North').getAttribute('aria-pressed'), 'false');
  await page.fill('#lyQ', 'alpha'); await page.locator('#lyList [data-k^="s:"]').click(); await page.fill('#lyQ', '');
  assert.equal(await key('e:f:a1/North').getAttribute('aria-pressed'), 'true');
  // Fit leaves room for the panel, and Esc closes the File menu but not the map
  await page.evaluate(() => { if (!document.body.classList.contains('bigmap')) document.getElementById('tMap').click(); });
  await page.click('#mapFit'); await page.waitForTimeout(1200);
  const [left, edge] = await page.evaluate(([e, n]) => [window.__testMap.latLngToContainerPoint(window.__slopeWalk.ll(e, n)).x, document.getElementById('layers').getBoundingClientRect().right], [AREA.x0, AREA.y0]);
  assert.ok(left >= edge, `Fit put the LiDAR at ${left}, under the panel that ends at ${edge}`);
  await page.click('#lyFile'); assert.ok(await page.locator('#mkOpen').isVisible() && await page.locator('#shOpen').isVisible()); await page.keyboard.press('Escape');
  assert.equal(await page.locator('#lyMenu').isVisible(), false);
  assert.equal(await page.evaluate(() => document.body.classList.contains('bigmap')), true);
  await page.click('#tLidar');
  assert.equal(await visible(), false);
});

await check('The 2D LiDAR map draws contours and elevation colour, defaults to Pan/Select with an Open 3D tool, shows site labels, and drops empty CSV Folder columns', {}, async ({ page }) => {
  await app.openFiles(page);
  const at = await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 500, AREA.y0 + 500]);
  const csv = `name,Type,lat,lon\nAlpha,Creek,${at[0]},${at[1]}\nBravo,Slope,${at[0] + 0.002},${at[1] + 0.002}\nCharlie,Creek,${at[0] - 0.002},${at[1] + 0.002}\n`;
  await page.setInputFiles('#kmzIn', { name: 'sites.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.waitForFunction(() => window.__slopeWalk.SITES.length === 3);
  // Switch to 2D LiDAR mode without loading a 3D area first
  await page.locator('.mswitch button[data-k="lidar"]').first().click();
  await page.waitForFunction(() => window.__slopeWalk.LMAP.on && window.__slopeWalk.LMAP.n > 0, null, { timeout: 25000 });
  // 1) 2D Contours draw directly on #lmapCt via Layers -> Contours even without a loaded 3D area
  if (!await page.locator('#layers').isVisible()) await page.click('#tLidar');
  await page.locator('#layers').waitFor({ state: 'visible' });
  await page.click('#lyList [data-k="n:contours"]');
  await page.selectOption('#lyCont', '2');
  await page.waitForFunction(() => {
    const c = document.getElementById('lmapCt');
    if (!c || !c.width || !c.height || parseFloat(getComputedStyle(c).opacity) <= 0) return false;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 64) if (d[i] > 20) return true;
    return false;
  }, null, { timeout: 15000 });
  // Sub-group drag reordering inside Layers (right-click Group by Type -> drag Slope above Creek)
  await page.locator('#lyList .lyName:has-text("sites")').click({ button: 'right' });
  await page.locator('.lyCtx button', { hasText: 'Group by' }).click();
  await page.locator('.lyCtx').nth(1).locator('button', { hasText: 'Type' }).click();
  await page.locator('#lyList .lyRow:has(.lyName:has-text("Slope"))').waitFor();
  const subOrder = () => page.evaluate(() => [...document.querySelectorAll('#lyList .lyRow.kid1 .nm')].map(e => e.textContent.trim()));
  assert.deepEqual(await subOrder(), ['Creek', 'Slope']);
  const sb = await page.locator('#lyList .lyRow:has(.lyName:has-text("Slope")) .lyGrip').boundingBox();
  const cb = await page.locator('#lyList .lyRow:has(.lyName:has-text("Creek"))').boundingBox();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.mouse.down();
  await page.mouse.move(cb.x + cb.width / 2, cb.y + 3, { steps: 10 });
  await page.mouse.up();
  assert.deepEqual(await subOrder(), ['Slope', 'Creek'], 'Sub-groups should reorder by dragging');
  await page.click('#tLidar');
  // 2) 2D Elevation colouring button works & displays Elevation legend
  await page.click('#lidTools .lseg button[data-c="elev"]');
  await page.waitForFunction(() => document.getElementById('colour').value === 'elev' && /Elevation/.test(document.getElementById('legend').textContent));
  // 3) Default Pan/Select tool: clicking a site selects it and opens #mapAct without leaving 2D map
  assert.equal(await page.getAttribute('#mapPan', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('#map3d', 'aria-pressed'), 'false');
  const spx = await page.evaluate(() => {
    const w = window.__slopeWalk, s = w.SITES[0], p = w.map.latLngToContainerPoint(w.ll(s.E, s.N)), r = w.map.getContainer().getBoundingClientRect();
    return [p.x + r.x, p.y + r.y];
  });
  await page.mouse.click(spx[0], spx[1]);
  await page.waitForFunction(() => document.getElementById('mapAct')?.textContent.includes('Alpha') && document.getElementById('mapAct')?.textContent.includes('Open in 3D'));
  assert.equal(await page.evaluate(() => document.body.classList.contains('bigmap')), true, 'Selecting site in Pan mode must stay on 2D map');
  // Right-click empty map opens context menu with Open here in 3D
  await page.mouse.click(spx[0] + 110, spx[1] + 80, { button: 'right' });
  await page.locator('.lyCtx button', { hasText: 'Open here in 3D' }).waitFor();
  await page.keyboard.press('Escape');
  // 4) 1-click Labels toggles place names; always-on 2D site labels work via Layers selector
  const lblBefore = await page.evaluate(() => !!window.__slopeWalk.PUB_LIDAR.labels);
  await page.click('#lidLbl');
  assert.equal(await page.evaluate(() => !!window.__slopeWalk.PUB_LIDAR.labels), !lblBefore);
  await page.evaluate(() => window.__slopeWalk.setSiteLabelsOn(true));
  assert.equal(await page.evaluate(() => window.__slopeWalk.siteLabelsActive()), true);
  // 5) CSV export omits empty Folder column when no site has a folder
  const csvHeader = await page.evaluate(() => window.__slopeWalk.SITES_UI.exporter.job('csv').rows[0]);
  assert.ok(!csvHeader.includes('Folder'), 'Empty Folder column should be omitted from CSV export: ' + csvHeader.join(','));
  // 6) Swipe compares LiDAR sets only: prompts with 1 set, opens & drags cleanly with 2 sets
  await page.click('#lidSwipe');
  await page.waitForFunction(() => /second LiDAR/i.test(document.getElementById('toast').textContent));
  assert.equal(await page.locator('#swipeUI').isVisible(), false);
  await page.evaluate(files => {
    const dt = new DataTransfer();
    for (const [n, b] of files) dt.items.add(new File([Uint8Array.from(atob(b), c => c.charCodeAt(0))], n));
    document.getElementById('layers').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, syntheticFiles().map(f => ['epoch2_' + f.name, f.buffer.toString('base64')]));
  await page.waitForFunction(() => (window.__slopeWalk?.CHG?.files?.length || 0) > 0, null, { timeout: 20000 });
  await page.click('#lidSwipe');
  await page.locator('#swipeUI .swKnob').waitFor({ state: 'visible' });
  const swOpts = await page.evaluate(() => [...document.querySelectorAll('#swSideA option')].map(o => o.value));
  assert.deepEqual(swOpts, ['older', 'newer'], 'Swipe dropdowns must only list LiDAR sets');
  const kb = await page.locator('#swipeUI .swKnob').boundingBox();
  await page.mouse.move(kb.x + kb.width / 2, kb.y + kb.height / 2);
  await page.mouse.down();
  await page.mouse.move(kb.x + kb.width / 2 + 120, kb.y + kb.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(120);
  await page.click('#lidSwipe');
  await page.locator('#swipeUI').waitFor({ state: 'hidden' });
});

await app.stop();
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
note(`${results.filter(Boolean).length} of ${results.length} checks passed`);
process.exit(results.length && results.every(Boolean) ? 0 : 1);
