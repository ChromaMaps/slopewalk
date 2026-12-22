// Speed measurements with fixed synthetic inputs. Prints medians only, as one line of JSON.
// Compare two checkouts in the same session: node tests/browser/measure.mjs --root <checkout>
import { start, AREA } from './harness.mjs';

const RUNS = 5, app = await start(), got = {};
const add = (name, v) => (got[name] ||= []).push(v);
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];
const heapMB = async (page, context) => {
  const cdp = await context.newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  return (await cdp.send('Runtime.getHeapUsage')).usedSize / 2 ** 20;
};

for (let i = 0; i < RUNS; i++) {
  {
    const { page, context, hits } = await app.open();
    let t = performance.now();
    await app.openFiles(page);
    add('firstTerrainMs', performance.now() - t);
    await app.loadArea(page);
    t = performance.now();
    await app.lidarMap(page);
    add('lidarMapMs', performance.now() - t);
    await page.waitForTimeout(1500);
    add('requestsFixed', hits.total);
    add('heapFixedMB', await heapMB(page, context));
    // Zoomed in on one tile in slope view with all 16 cached: main-thread shading after a sun change.
    await app.colour(page, 'slope');
    add('slopeSunShadeMs', await page.evaluate(async ([x, y, s]) => {
      const w = window.__slopeWalk, ll = (e, n) => proj4('EPSG:26912', 'EPSG:4326', [e, n]).reverse(), wait = ms => new Promise(r => setTimeout(r, ms));
      window.__testMap.fitBounds([ll(x, y), ll(x + s, y + s)], { animate: false });
      for (let k = 0; k < 200 && (w.LMAP.n < 16 || w.LMAP.busy); k++) await wait(100);
      window.__testMap.setView(ll(x + 60, y + 60), 19, { animate: false });
      await wait(1500);
      let ms = 0; const real = w.MAP2D.ovSlope;
      w.MAP2D.ovSlope = r => { const t0 = performance.now(); try { return real(r); } finally { ms += performance.now() - t0; } };
      const el = document.getElementById('sunAz'); el.value = '120'; el.dispatchEvent(new Event('input'));
      await wait(1500);
      return ms;
    }, [AREA.x0, AREA.y0, AREA.size]));
    await context.close();
  }
  {
    const { page, context } = await app.open({ stream: true });
    await app.openFiles(page);
    // The nine nearest chunks all come from the folder. Public chunks further out wait for retries
    // against the blocked MRDEM host in this setup, so timing them would say nothing about the app.
    const t = performance.now();
    await app.loadArea(page);
    await page.waitForFunction(() => window.__slopeWalk.STREAM.stats.ready >= 9, null, { timeout: 120000 });
    add('streamNearMs', performance.now() - t);
    add('heapStreamMB', await heapMB(page, context));
    await context.close();
  }
}
await app.stop();
console.log(JSON.stringify(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, +median(v).toFixed(1)]))));
process.exit(0);
