// Decodes LiDAR tiles away from the page. One message per read.
importScripts('https://cdn.jsdelivr.net/npm/geotiff@2.1.3/dist-browser/geotiff.js', './tiff-raster.js?v=1');

const open = new Map();                                   // the last few files, so a second read skips the header
function image(file, level) {
  const key = `${file.name}|${file.size}|${file.lastModified}`;
  let tiff = open.get(key);
  if (!tiff) { open.set(key, tiff = GeoTIFF.fromBlob(file)); if (open.size > 16) open.delete(open.keys().next().value); }
  return tiff.then(t => t.getImage(level));
}
onmessage = async ({ data: { id, file, level, opts } }) => {
  try {
    const img = await image(file, level);
    const out = opts.width ? (await img.readRasters(opts))[0] : await rasterOf(img, file, opts.window);
    postMessage({ id, out }, [out.buffer]);
  } catch (err) { postMessage({ id, error: err.message || String(err) }); }
};
