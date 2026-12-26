// Writes a zip with the browser's own compressor, off the page's thread. JSZip compresses in thousands of short turns
// that wait behind the 3D view, so a large export took minutes. JSZip is still used where the browser has no compressor.
let table = null;
function crcTable() {
  if (!table) {
    table = Array.from({ length: 4 }, () => new Uint32Array(256));
    for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[0][i] = c; }
    for (let i = 0; i < 256; i++) for (let k = 1; k < 4; k++) table[k][i] = (table[k - 1][i] >>> 8) ^ table[0][table[k - 1][i] & 255];
  }
  return table;
}
export function crc32Update(c, b) {
  const [a, d, e, f] = crcTable(); let i = 0;
  for (; i + 4 <= b.length; i += 4) { c ^= b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24; c = f[c & 255] ^ e[c >>> 8 & 255] ^ d[c >>> 16 & 255] ^ a[c >>> 24]; }
  for (; i < b.length; i++) c = a[(c ^ b[i]) & 255] ^ (c >>> 8);
  return c;
}
export function crc32(b) { return (crc32Update(-1, b) ^ -1) >>> 0; }
export function crc32Parts(chunks) { let c = -1; for (const ch of chunks) c = crc32Update(c, ch); return (c ^ -1) >>> 0; }
export class Zip {
  constructor(JSZip) { this.JSZip = JSZip; this.files = []; }
  file(name, data) { this.files.push([name, data]); }
  async blob(type, compress = true) {
    let raw = null;
    try { raw = () => new CompressionStream('deflate-raw'); raw(); } catch (e) { raw = null; }
    if (!raw) {
      const z = new this.JSZip(); for (const f of this.files) z.file(...f);
      return z.generateAsync({ type: 'blob', mimeType: type, compression: compress ? 'DEFLATE' : 'STORE' });
    }
    const enc = new TextEncoder();
    const now = new Date(), time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1, date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
    const prepared = await Promise.all(this.files.map(async ([name, data]) => {
      const src = data instanceof Uint8Array ? data : typeof data === 'string' ? enc.encode(data) : new Uint8Array(await new Blob([data]).arrayBuffer());
      const crc = crc32(src), id = enc.encode(name);
      const body = compress && src.length ? new Uint8Array(await new Response(new Blob([src]).stream().pipeThrough(raw())).arrayBuffer()) : src;
      return { src, crc, id, body };
    }));
    const parts = [], central = []; let at = 0;
    for (const { src, crc, id, body } of prepared) {
      if (at + body.length > 0xfffffff0 || src.length > 0xfffffff0) throw new Error('The export is over 4 GB. Export fewer sites at once.');
      const head = (sig, extra) => {
        const v = new DataView(new ArrayBuffer(extra ? 46 : 30)), o = extra ? 2 : 0;
        v.setUint32(0, sig, true); if (extra) v.setUint16(4, 20, true);
        v.setUint16(4 + o, 20, true); v.setUint16(6 + o, 0x800, true); v.setUint16(8 + o, body === src ? 0 : 8, true); v.setUint16(10 + o, time, true); v.setUint16(12 + o, date, true);
        v.setUint32(14 + o, crc, true); v.setUint32(18 + o, body.length, true); v.setUint32(22 + o, src.length, true); v.setUint16(26 + o, id.length, true);
        if (extra) v.setUint32(42, at, true);
        return v;
      };
      parts.push(head(0x04034b50), id, body); central.push(head(0x02014b50, true), id);
      at += 30 + id.length + body.length;
    }
    const size = central.reduce((a, c) => a + c.byteLength, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, this.files.length, true); end.setUint16(10, this.files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
    return new Blob([...parts, ...central, end], { type });
  }
}
