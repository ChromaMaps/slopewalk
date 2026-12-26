// Makes the LiDAR tiles of a package away from the page. One message per tile.
importScripts('https://cdn.jsdelivr.net/npm/geotiff@2.1.3/dist-browser/geotiff.js', './tiff-raster.js?v=2');
const core = import('./package-core.js?v=3');
onmessage = async ({ data: { id, job } }) => {
  try { postMessage({ id, out: { tile: await (await core).makeTile(job, { GeoTIFF, rasterOf }) } }); }
  catch (err) { postMessage({ id, error: err.message || String(err) }); }
};
