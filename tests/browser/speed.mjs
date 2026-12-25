// Did the last change make SlopeWalk slower? Times the same few actions in this checkout and in older ones, in turns on the same
// machine, so that a slow machine is slow for both. A slowdown counts when it is large and is still there in a second round.
//   node tests/browser/speed.mjs "last push=../before" "two weeks ago=../old"
import { appendFileSync } from 'node:fs';
import { start, rootFromArgs, AREA } from './harness.mjs';

const RUNS = +process.env.SW_RUNS || 5, TIMES = 1.4, MS = 250, median = a => [...a].sort((x, y) => x - y)[a.length >> 1];
const SITES = 20000, list = ll => ['Site ID,Name,Type,Latitude,Longitude', ...Array.from({ length: SITES }, (_, i) => `S${i},Site ${i},${['Creek', 'Slope', 'Road'][i % 3]},${(ll[0] + (i % 200) * 1e-5).toFixed(6)},${(ll[1] + (i / 200 | 0) * 1e-5).toFixed(6)}`)].join('\n');
const ACTIONS = {                                              // name → [what is timed, on a page where the ones before it have run]
  'Open a LiDAR folder': (app, page) => app.openFiles(page),
  'Load an area in 3D': (app, page) => app.loadArea(page),
  'Draw the 2D LiDAR map': (app, page) => app.lidarMap(page),
  'Load 20,000 sites': async (app, page) => { await page.setInputFiles('#kmzIn', { name: 'made-up.csv', mimeType: 'text/csv', buffer: Buffer.from(list(await page.evaluate(([e, n]) => window.__slopeWalk.ll(e, n), [AREA.x0 + 400, AREA.y0 + 400]))) }); await page.waitForFunction(n => window.__slopeWalk.SITES.length === n, SITES); },
  'Open the table of 20,000 sites': async (app, page) => { if (!await page.locator('#layers').isVisible()) await page.click('#tLidar'); await page.locator('#layers [data-k^="n:k:"]').first().click(); await page.click('#lySel [data-a=table]'); await page.locator('#attr .atL').first().waitFor(); },
  'Make a PDF page': async (app, page) => {
    await page.click('#attr .atX'); await page.click('#lyFile'); await page.click('#mkOpen'); await page.click('#maker [data-a=draw]'); await page.click('[data-p=all]');
    await page.waitForFunction(() => document.getElementById('mkCanvas').dataset.n && !document.getElementById('maker').classList.contains('busy'));
  },
};
async function round(app, got) {
  const { page, context } = await app.open(); page.setDefaultTimeout(45000);
  for (const [name, act] of Object.entries(ACTIONS)) {
    if (got.why?.[name]) break;
    const t = performance.now(); try { await act(app, page); } catch (e) { (got.why ||= {})[name] = String(e.message).split('\n')[0]; break; }      // an older version may lack it
    (got[name] ||= []).push(performance.now() - t); await page.waitForTimeout(400);
  }
  await context.close();
}
const roots = [['now', rootFromArgs()], ...process.argv.slice(2).filter(a => a.includes('=')).map(a => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)])], sides = [];
for (const [name, root] of roots) sides.push({ name, app: await start(root) });
async function measure() { const all = sides.map(() => ({})); for (let i = 0; i < RUNS; i++) for (const k of i % 2 ? [...sides.keys()].reverse() : sides.keys()) await round(sides[k].app, all[k]); return all; }
const slower = all => Object.keys(ACTIONS).flatMap(a => all.slice(1).flatMap((o, i) => { const n = all[0][a], b = o[a]; if (!n || !b) return []; const x = median(n), y = median(b); return x > y * TIMES && x - y > MS ? [`${a}|${sides[i + 1].name}`] : []; }));
let all = await measure(), bad = slower(all); if (bad.length) { console.log('Slower, measuring again: ' + bad.join(', ')); all = await measure(); const again = slower(all); bad = bad.filter(b => again.includes(b)); }
const ms = v => v ? Math.round(median(v)).toLocaleString('en-CA') + ' ms' : 'not measured';
const table = [`| Action | ${sides.map(s => s.name).join(' | ')} |`, `| --- |${' ---: |'.repeat(sides.length)}`, ...Object.keys(ACTIONS).map(a => `| ${a} | ${all.map((o, i) => ms(o[a]) + (!i && bad.some(b => b.startsWith(a + '|')) ? ' **slower**' : '')).join(' | ')} |`)].join('\n');
console.log(table); const lost = Object.entries(all[0].why || {}); for (const [a, w] of lost) console.log(`${a} did not work: ${w}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Speed\n\n${table}\n\nMedians without a graphics card. Compare the columns with each other, not with your own computer.\n`);
for (const b of bad) { const [a, than] = b.split('|'), o = all[sides.findIndex(s => s.name === than)]; console.log(`::error title=Slower than the ${than}::${a}: ${ms(all[0][a])}, was ${ms(o[a])}`); }
for (const s of sides) await s.app.stop(); process.exit(bad.length || lost.length ? 1 : 0);
