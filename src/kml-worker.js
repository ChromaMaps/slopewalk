// Unzips a KMZ and reads its long coordinate lists away from the page, so a large file does not freeze it.
import { kmlFromKmz, splitKml } from './site-geom.js?v=2';

onmessage = async ({ data: { file, kmz } }) => {
  try {
    let text;
    if (kmz) {
      try { text = await kmlFromKmz(await file.arrayBuffer()); }
      catch (err) { if (/No \.kml/.test(err.message)) throw err; text = null; }
      if (text == null) return postMessage({ retry: true });
    } else text = await file.text();
    const r = splitKml(text);
    postMessage(r, r.big.flatMap(b => [b.flat.buffer, b.merc.buffer, b.rank.buffer]));
  } catch (err) { postMessage({ error: err.message || String(err) }); }
};
