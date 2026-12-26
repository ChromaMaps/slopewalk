// Writes exports away from the page, so that a large one does not freeze it.
// A classic worker, because the proj4 build is a plain script and not a module.
let core = null;
onmessage = async ({ data: { id, job, lib } }) => {
  try {
    if (!core) { importScripts(lib); core = await import('./export-core.js?v=6'); }
  } catch (err) { return postMessage({ id, retry: true }); }          // the page does the job itself
  try { postMessage({ id, out: await core.runJob(job, { proj4: self.proj4 }) }); }
  catch (err) { postMessage({ id, error: err.message || String(err) }); }
};
