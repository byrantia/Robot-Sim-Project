// Reads a ZIP archive held in memory (stored or deflated entries), for map uploads. It only reads: nothing in the
// archive is written to disk or run. Entry names are checked (no absolute paths, drive letters or ".." parts), and
// limits on entry count, sizes and compression ratio guard against zip bombs. Files are inflated only when read.
const zlib = require('node:zlib');

const LIMITS = { entries: 2000, entryBytes: 100 * 1024 * 1024, totalBytes: 300 * 1024 * 1024, ratio: 1000 };

class ZipError extends Error {}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

const isZip = (buf) => Buffer.isBuffer(buf) && buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;

// a safe relative path ("maps/L3.png"), or null
function safeName(name) {
  const n = name.replace(/\\/g, '/');
  if (!n || n.includes('\0') || n.startsWith('/') || /^[a-zA-Z]:/.test(n)) return null;
  const parts = n.split('/').filter((p) => p !== '' && p !== '.');
  if (!parts.length || parts.some((p) => p === '..')) return null;
  return parts.join('/');
}

// -> { files: [{ name, size }], read(name) -> Buffer }
function readZip(buf, limits = LIMITS) {
  if (!isZip(buf)) throw new ZipError('This is not a ZIP archive.');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ZipError('The ZIP archive is damaged (no central directory).');
  const count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) throw new ZipError('ZIP64 archives are not supported.');
  if (count > limits.entries) throw new ZipError(`The ZIP archive has ${count} entries (at most ${limits.entries}).`);
  if (cdOff + cdSize > buf.length) throw new ZipError('The ZIP archive is damaged (central directory out of range).');
  const entries = new Map();
  let total = 0;
  for (let i = 0, o = cdOff; i < count; i++) {
    if (o + 46 > buf.length || buf.readUInt32LE(o) !== 0x02014b50) throw new ZipError('The ZIP archive is damaged (bad central directory entry).');
    const flags = buf.readUInt16LE(o + 8), method = buf.readUInt16LE(o + 10), crc = buf.readUInt32LE(o + 16);
    const csize = buf.readUInt32LE(o + 20), usize = buf.readUInt32LE(o + 24);
    const nlen = buf.readUInt16LE(o + 28), elen = buf.readUInt16LE(o + 30), clen = buf.readUInt16LE(o + 32), local = buf.readUInt32LE(o + 42);
    const raw = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', o + 46, o + 46 + nlen);
    o += 46 + nlen + elen + clen;
    if (raw.endsWith('/') || raw.endsWith('\\')) continue;   // a folder
    const name = safeName(raw);
    if (!name) throw new ZipError(`The ZIP archive has an unsafe file name: "${raw}".`);
    if (/(^|\/)__MACOSX\//.test(name)) continue;
    if (flags & 1) throw new ZipError(`"${name}" in the ZIP archive is encrypted.`);
    if (method !== 0 && method !== 8) throw new ZipError(`"${name}" in the ZIP archive uses an unsupported compression method (${method}).`);
    if (usize > limits.entryBytes) throw new ZipError(`"${name}" is ${usize} bytes unpacked (at most ${limits.entryBytes}).`);
    if (csize > 0 && usize / csize > limits.ratio && usize > 1024 * 1024) throw new ZipError(`"${name}" is compressed suspiciously well (${Math.round(usize / csize)}:1).`);
    total += usize;
    if (total > limits.totalBytes) throw new ZipError(`The ZIP archive is over ${limits.totalBytes} bytes unpacked.`);
    if (entries.has(name)) throw new ZipError(`The ZIP archive has "${name}" twice.`);
    entries.set(name, { name, method, crc, csize, usize, local });
  }
  return {
    files: [...entries.values()].map((e) => ({ name: e.name, size: e.usize })),
    read(name) {
      const e = entries.get(name);
      if (!e) throw new ZipError(`"${name}" is not in the ZIP archive.`);
      const o = e.local;
      if (o + 30 > buf.length || buf.readUInt32LE(o) !== 0x04034b50) throw new ZipError(`"${name}": damaged entry.`);
      const start = o + 30 + buf.readUInt16LE(o + 26) + buf.readUInt16LE(o + 28);
      if (start + e.csize > buf.length) throw new ZipError(`"${name}": damaged entry (out of range).`);
      const data = buf.subarray(start, start + e.csize);
      let out;
      try { out = e.method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, e.usize) }); }
      catch (err) { throw new ZipError(`"${name}" cannot be unpacked: ${err.message}`); }
      if (out.length !== e.usize || crc32(out) !== e.crc) throw new ZipError(`"${name}" is damaged (size or checksum does not match).`);
      return out;
    },
  };
}

module.exports = { readZip, isZip, safeName, crc32, ZipError, LIMITS };
