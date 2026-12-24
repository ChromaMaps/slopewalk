import { pipeTiles } from './pipe-tiles.js?v=4';

let tiles = null;
onmessage = async ({ data: { id, manifest, call, args } }) => {
  try {
    tiles ||= pipeTiles(manifest);
    const out = await tiles[call](...args);
    postMessage({ id, out }, [out.flat, out.merc, out.rank].filter(Boolean).map(a => a.buffer));
  } catch (err) { postMessage({ id, error: err.message || String(err) }); }
};
