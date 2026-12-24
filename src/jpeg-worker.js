// Packs a picture as JPEG away from the page. On the page itself the browser only does that when it has nothing else to do.
onmessage = async ({ data: { id, bitmap, quality } }) => {
  try {
    const c = new OffscreenCanvas(bitmap.width, bitmap.height); c.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close();
    const out = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality })).arrayBuffer()); postMessage({ id, out }, [out.buffer]);
  } catch (err) { postMessage({ id, error: err.message || String(err) }); }
};
