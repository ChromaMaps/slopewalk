// Runs an export job in a worker, or on the page where that is not possible, and saves files.
const PROJ = 'https://cdn.jsdelivr.net/npm/proj4@2.12.1/dist/proj4.js';
let worker = null, broken = false, n = 0;
const jobs = new Map();
function ask(job) {
  if (!worker) {
    worker = new Worker(new URL('./export-worker.js?v=3', import.meta.url));
    worker.onmessage = ({ data }) => { const j = jobs.get(data.id); jobs.delete(data.id); if (j) data.retry ? j.done(null) : data.error ? j.fail(new Error(data.error)) : j.done(data.out); };
    worker.onerror = () => { broken = true; worker = null; for (const j of jobs.values()) j.done(null); jobs.clear(); };
  }
  return new Promise((done, fail) => { jobs.set(++n, { done, fail }); worker.postMessage({ id: n, job, lib: PROJ }); });
}
export async function runExport(job, { proj4, JSZip, defineEPSG }) {
  const defs = {};
  for (const c of [job.epsg, job.grid?.epsg, 4326]) if (c) {
    if (!proj4.defs('EPSG:' + c) && !defineEPSG(c)) throw new Error(`unknown coordinate system EPSG:${c}`);
    defs['EPSG:' + c] = JSON.parse(JSON.stringify(proj4.defs('EPSG:' + c)));
  }
  job = { ...job, defs };
  let out = null;
  if (!broken && typeof CompressionStream !== 'undefined') try { out = await ask(job); } catch (err) { if (err.name === 'DataCloneError' || err.name === 'SecurityError') broken = true; else throw err; }
  if (!out) { broken = true; const { runJob } = await import('./export-core.js?v=5'); out = await runJob(job, { proj4, JSZip }); }
  return out;
}
export function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 120000);      // the browser may first ask where to save it
}
