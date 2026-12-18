// Minimal ZIP reader/writer (enough for .docx). Uses Node's built-in zlib, so no dependencies.
import zlib from "node:zlib";

const MAX_ENTRIES = 5000, MAX_TOTAL = 300 * 1024 * 1024;

/** Returns a Map of entry name -> Buffer (decompressed). Entry order is preserved. */
export function readZip(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);   // the database hands back plain byte arrays
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("That file isn’t a valid Word document (it isn’t a ZIP archive).");
  const count = buf.readUInt16LE(eocd + 10), cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) throw new Error("ZIP64 files aren’t supported.");
  if (count > MAX_ENTRIES) throw new Error("That archive has too many files.");
  const out = new Map(); let p = cdOff, total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("The Word document looks damaged (bad directory).");
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (name.endsWith("/")) continue;
    if (name.includes("..") || name.startsWith("/")) throw new Error("The Word document contains an unsafe file path.");
    if (buf.readUInt32LE(lho) !== 0x04034b50) throw new Error("The Word document looks damaged (bad entry).");
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(start, start + csize);
    total += size; if (total > MAX_TOTAL) throw new Error("That document is too large to open.");
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: MAX_TOTAL }) : null;
    if (!data) throw new Error(`Unsupported compression in the Word document (method ${method}).`);
    if (data.length !== size || zlib.crc32(data) !== crc) throw new Error("The Word document looks damaged (checksum mismatch).");
    out.set(name, data);
  }
  return out;
}

const dosTime = (d) => [((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff, (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff];

/** entries: Map or array of [name, Buffer]. [Content_Types].xml is written first, as Word expects. */
export function writeZip(entries) {
  const list = [...entries].sort((a, b) => (a[0] === "[Content_Types].xml" ? -1 : b[0] === "[Content_Types].xml" ? 1 : 0));
  const [t, d] = dosTime(new Date()), parts = [], central = []; let offset = 0;
  for (const [name, data] of list) {
    const nameBuf = Buffer.from(name, "utf8"), already = /\.(jpe?g|png|gif)$/i.test(name);   // images are already compressed
    const comp = already ? data : zlib.deflateRawSync(data, { level: 6 }), method = already ? 0 : 8, crc = zlib.crc32(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(t, 10); local.writeUInt16LE(d, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, comp);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
    c.writeUInt16LE(t, 12); c.writeUInt16LE(d, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(list.length, 8); end.writeUInt16LE(list.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}
