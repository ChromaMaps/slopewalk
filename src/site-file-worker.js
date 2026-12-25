// Writes large Excel workbook updates off the main thread so two-way sync never freezes the page.
let mod = null;
onmessage = async ({ data: { id, doc, edits, lib } }) => {
  try {
    if (!mod) { importScripts(lib); mod = await import('./site-file.js?v=2'); }
  } catch (err) { return postMessage({ id, retry: true }); }
  try { postMessage({ id, out: await mod.writeTable(doc, edits, self.JSZip) }); }
  catch (err) { postMessage({ id, error: err.message || String(err) }); }
};
