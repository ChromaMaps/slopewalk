// Splits big lakes and rivers into triangles off the page's main thread. A large river can take seconds.
import { ShapeUtils } from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';

onmessage = ({ data: { id, xy, sizes } }) => {
  try {
    let k = 0;
    const [outer, ...holes] = sizes.map(n => Array.from({ length: n }, () => ({ x: xy[k++], y: xy[k++] })));
    const faces = Uint32Array.from(ShapeUtils.triangulateShape(outer, holes).flat());
    postMessage({ id, faces }, [faces.buffer]);
  } catch (err) { postMessage({ id, error: err.message || String(err) }); }
};
