// Decodes LiDAR tiles away from the page. One message per read or overview decode.
importScripts('https://cdn.jsdelivr.net/npm/geotiff@2.1.3/dist-browser/geotiff.js', './tiff-raster.js?v=2');

const open = new Map();                                   // the last few files, so a second read skips the header
function getTiff(file, path) {
  const key = `${path || file.name}|${file.size}|${file.lastModified}`;
  let tiff = open.get(key);
  if (!tiff) { open.set(key, tiff = GeoTIFF.fromBlob(file)); if (open.size > 24) open.delete(open.keys().next().value); }
  return tiff;
}
function image(file, level, path) { return getTiff(file, path).then(t => t.getImage(level)); }

async function decodeOverview(file, w, h, path) {
  const tiff = await getTiff(file, path), n = await tiff.getImageCount(), img = await tiff.getImage(n - 1);
  let nd = img.getGDALNoData();
  if (nd == null && n > 1) { try { nd = (await tiff.getImage(0)).getGDALNoData(); } catch (e) {} }
  const iw = img.getWidth(), ih = img.getHeight(), fd = img.fileDirectory || {};
  const rps = fd.RowsPerStrip || ih, isTiled = !!(img.isTiled || fd.TileWidth);
  const bigRaw = n === 1 && file.size > 12 * 2 ** 20 && iw * ih > 250000;
  const comp = fd.Compression ?? 1;
  const sparseRows = bigRaw && !isTiled && rps <= ih / 16 && comp !== 1 && comp !== 5;
  const S = sparseRows ? 48 : 112;
  const sw = Math.max(8, Math.round(S * Math.min(1, w / h)));
  const sh = Math.max(8, Math.round(S * Math.min(1, h / w)));
  let raw;
  if (sparseRows) {
    const out = new Float32Array(sw * sh);
    for (let r = 0; r < sh; r++) {
      const srcRow = Math.min(ih - 1, Math.floor((r + 0.5) * ih / sh));
      const [row] = await img.readRasters({ window: [0, srcRow, iw, srcRow + 1], width: sw, height: 1, resampleMethod: 'nearest', interleave: false });
      out.set(row, r * sw);
    }
    raw = out;
  } else {
    raw = await rasterOf(img, file, null, { width: sw, height: sh });
  }
  const d = raw instanceof Float32Array ? raw : Float32Array.from(raw);
  return { d, sw, sh, cx: w / sw, cy: h / sh, nd };
}

onmessage = async ({ data: { id, file, path, level, opts, overview, w, h } }) => {
  try {
    if (overview) {
      const out = await decodeOverview(file, w, h, path);
      postMessage({ id, out }, [out.d.buffer]);
      return;
    }
    const img = await image(file, level, path);
    const out = await rasterOf(img, file, opts?.window, opts?.width ? { width: opts.width, height: opts.height } : null);
    postMessage({ id, out }, [out.buffer]);
  } catch (err) { postMessage({ id, error: err.message || String(err) }); }
};
