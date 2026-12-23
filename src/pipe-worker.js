import { pipeTiles } from './pipe-tiles.js?v=3';

let tiles = null;
onmessage = async ({ data: { id, manifest, call, args } }) => {
  try {
    tiles ||= pipeTiles(manifest);
    const out = await tiles[call](...args);
    postMessage({ id, out }, out.flat ? [out.flat.buffer, out.merc.buffer, out.rank.buffer] : []);
  } catch (err) { postMessage({ id, error: err.message || String(err) }); }
};
