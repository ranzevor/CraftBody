import { inflateRawSync } from 'node:zlib';

/** @param {Uint8Array} bytes */
export function viewerCrc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = value >>> 1 ^ (value & 1 ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}

/** 只读取普通ZIP中的受限资源，目录内容不会解压到路径。
 * @param {Buffer} bytes */
export function readViewerArchive(bytes) {
  if (bytes.length < 22 || bytes.length > 134217728) throw new Error('客户端JAR大小无效。');
  let end = -1;
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054b50 && offset + 22 + bytes.readUInt16LE(offset + 20) === bytes.length) { end = offset; break; }
  }
  if (end < 0 || bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6) || bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10)) throw new Error('客户端JAR目录无效。');
  const count = bytes.readUInt16LE(end + 10), length = bytes.readUInt32LE(end + 12), start = bytes.readUInt32LE(end + 16);
  if (!count || count === 65535 || start + length !== end) throw new Error('客户端JAR目录范围无效。');
  /** @type {Map<string,{offset:number,length:number,size:number,crc:number,method:number,flags:number,name:Buffer}>} */ const entries = new Map();
  let offset = start, total = 0;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('客户端JAR目录条目无效。');
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10), crc = bytes.readUInt32LE(offset + 16);
    const compressed = bytes.readUInt32LE(offset + 20), size = bytes.readUInt32LE(offset + 24), nameLength = bytes.readUInt16LE(offset + 28);
    const fieldLength = bytes.readUInt16LE(offset + 30), commentLength = bytes.readUInt16LE(offset + 32), local = bytes.readUInt32LE(offset + 42);
    const next = offset + 46 + nameLength + fieldLength + commentLength;
    if (!nameLength || nameLength > 512 || next > end || local >= start || flags & 1 || ![0, 8].includes(method) ||
        size === 0xffffffff || compressed === 0xffffffff || bytes.readUInt16LE(offset + 34)) throw new Error('客户端JAR条目格式不受支持。');
    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength), name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    if (name.startsWith('/') || name.includes('\\') || /[\u0000-\u001f\u007f]/.test(name) || name.split('/').some(part => part === '.' || part === '..') || entries.has(name)) throw new Error('客户端JAR条目名称无效或重复。');
    total += size;
    if (total > 1073741824) throw new Error('客户端JAR展开总量超过上限。');
    entries.set(name, { offset: local, length: compressed, size, crc, method, flags, name: nameBytes }); offset = next;
  }
  if (offset !== end) throw new Error('客户端JAR目录长度不一致。');
  /** @param {string} name @param {number} [maxBytes] */
  function read(name, maxBytes = 1048576) {
    const entry = entries.get(name);
    if (!entry) throw new Error('客户端缺少资源 ' + name);
    const at = entry.offset;
    if (entry.size > maxBytes || at + 30 > start || bytes.readUInt32LE(at) !== 0x04034b50 ||
        bytes.readUInt16LE(at + 6) !== entry.flags || bytes.readUInt16LE(at + 8) !== entry.method) throw new Error('客户端资源头或大小无效 ' + name);
    const nameLength = bytes.readUInt16LE(at + 26), fields = bytes.readUInt16LE(at + 28), body = at + 30 + nameLength + fields;
    if (body + entry.length > start || !bytes.subarray(at + 30, at + 30 + nameLength).equals(entry.name)) throw new Error('客户端资源范围无效 ' + name);
    const compressed = bytes.subarray(body, body + entry.length), output = entry.method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: maxBytes });
    if (output.length !== entry.size || viewerCrc32(output) !== entry.crc) throw new Error('客户端资源校验失败 ' + name);
    return output;
  }
  return Object.freeze({ names: Object.freeze([...entries.keys()]), read, has: (/** @type {string} */ name) => entries.has(name) });
}
