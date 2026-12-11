import { validateViewerBiomes } from './biomeColor.js';

/** @typedef {import('../contracts/viewer.js').ViewerSection} Section */
/** @typedef {import('../contracts/viewer.js').ViewerMessage} Message */

const biomeEntryBytes = 33;
const biomeModifiers = /** @type {const} */ (['none', 'dark_forest', 'swamp']);

/** @param {readonly import('../contracts/viewer.js').ViewerBiome[]} palette */
function encodeBiomes(palette) {
  const biomes = validateViewerBiomes(palette) ?? [];
  const bytes = Buffer.alloc(biomes.length * biomeEntryBytes);
  for (const [index, biome] of biomes.entries()) {
    const offset = index * biomeEntryBytes;
    bytes.writeUInt32LE(biome.id, offset);
    bytes.writeDoubleLE(biome.temperature, offset + 4); bytes.writeDoubleLE(biome.downfall, offset + 12);
    bytes.writeInt32LE(biome.grassColor ?? -1, offset + 20); bytes.writeInt32LE(biome.foliageColor ?? -1, offset + 24);
    bytes.writeUInt32LE(biome.waterColor, offset + 28); bytes[offset + 32] = biomeModifiers.indexOf(biome.grassColorModifier);
  }
  return bytes.toString('base64');
}

/** @param {string} encoded */
function decodeBiomes(encoded) {
  if (encoded.length > 45056 || encoded.length % 4) throw new TypeError('生物群系目录编码长度无效。');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length % biomeEntryBytes || bytes.toString('base64') !== encoded) throw new TypeError('生物群系目录编码无效。');
  const biomes = Array.from({ length: bytes.length / biomeEntryBytes }, (_, index) => {
    const offset = index * biomeEntryBytes, grass = bytes.readInt32LE(offset + 20), foliage = bytes.readInt32LE(offset + 24);
    return { id: bytes.readUInt32LE(offset), temperature: bytes.readDoubleLE(offset + 4), downfall: bytes.readDoubleLE(offset + 12),
      grassColor: grass === -1 ? null : grass, foliageColor: foliage === -1 ? null : foliage,
      waterColor: bytes.readUInt32LE(offset + 28), grassColorModifier: biomeModifiers[bytes[offset + 32]] };
  });
  return validateViewerBiomes(biomes);
}

/** IPC使用固定长度小端字节，避免单个区段超过通用JSON节点预算。
 * @param {Section} section */
function encodeSection(section) {
  if (section.blockStates.length !== 4096) throw new TypeError('区段方块数量无效。');
  const blockStates = Buffer.alloc(16384);
  section.blockStates.forEach((state, index) => blockStates.writeUInt32LE(state, index * 4));
  /** @param {readonly number[]|null} values */
  const light = values => {
    if (values === null) return null;
    if (values.length !== 2048) throw new TypeError('区段光照数量无效。');
    return Buffer.from(values).toString('base64');
  };
  return { ...section, blockStates: blockStates.toString('base64'), skyLight: light(section.skyLight), blockLight: light(section.blockLight) };
}

/** @param {unknown} value @param {number} length */
function bytes(value, length) {
  if (typeof value !== 'string' || value.length !== 4 * Math.ceil(length / 3)) throw new TypeError('区段编码长度无效。');
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length !== length || decoded.toString('base64') !== value) throw new TypeError('区段编码无效。');
  return decoded;
}

/** @param {import('../contracts/viewer.js').ViewerBiomeSection} section */
function encodeBiomeSection(section) {
  if (!Array.isArray(section.biomeIds) || section.biomeIds.length !== 64) throw new TypeError('邻区生物群系数量无效。');
  const bytes = Buffer.alloc(256);
  section.biomeIds.forEach((id, index) => {
    if (!Number.isSafeInteger(id) || id < 0 || id > 2147483647) throw new TypeError('邻区生物群系编号无效。');
    bytes.writeUInt32LE(id, index * 4);
  });
  return { ...section, biomeIds: bytes.toString('base64') };
}

/** @param {any} section @returns {import('../contracts/viewer.js').ViewerBiomeSection} */
function decodeBiomeSection(section) {
  if (!section || Object.keys(section).length !== 5 || !['x','y','z','revision','biomeIds'].every(key => Object.hasOwn(section, key))) throw new TypeError('邻区生物群系字段无效。');
  const data = bytes(section.biomeIds, 256);
  const biomeIds = Array.from({ length: 64 }, (_, index) => data.readUInt32LE(index * 4));
  if (biomeIds.some(id => id > 2147483647)) throw new TypeError('邻区生物群系编号无效。');
  return Object.freeze({ x: section.x, y: section.y, z: section.z, revision: section.revision, biomeIds: Object.freeze(biomeIds) });
}

/** @param {any} section @returns {Section} */
function decodeSection(section) {
  if (!section || typeof section !== 'object' || Object.keys(section).some(key => !['x','y','z','revision','blockStates','skyLight','blockLight','biomeIds'].includes(key))) throw new TypeError('区段字段无效。');
  const raw = bytes(section.blockStates, 16384);
  const blockStates = Array.from({ length: 4096 }, (_, index) => raw.readUInt32LE(index * 4));
  /** @param {unknown} value */
  const light = value => value === null ? null : Object.freeze(Array.from(bytes(value, 2048)));
  if (section.biomeIds !== undefined && section.biomeIds !== null && (!Array.isArray(section.biomeIds) || section.biomeIds.length !== 64 ||
      section.biomeIds.some((/** @type {unknown} */ value) => typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 2147483647))) throw new TypeError('区段生物群系无效。');
  return Object.freeze({ x: section.x, y: section.y, z: section.z, revision: section.revision,
    blockStates: Object.freeze(blockStates), skyLight: light(section.skyLight), blockLight: light(section.blockLight),
    ...(section.biomeIds === undefined ? {} : { biomeIds: section.biomeIds === null ? null : Object.freeze([...section.biomeIds]) }) });
}

/** @param {Message} message */
export function encodeViewerWorkerMessage(message) {
  if (message.type === 'snapshotStart' && message.biomePalette) return { ...message,
    biomePalette: encodeBiomes(message.biomePalette) };
  if (message.type === 'snapshotSection') return { ...message, section: encodeSection(message.section) };
  if (message.type === 'snapshotBiomes') return { ...message, biomes: message.biomes.map(encodeBiomeSection) };
  if (message.type === 'update') return { ...message, ...(message.sections ? { sections: message.sections.map(encodeSection) } : {}),
    ...(message.biomes ? { biomes: message.biomes.map(encodeBiomeSection) } : {}) };
  return message;
}

/** @param {any} message @returns {Message} */
export function decodeViewerWorkerMessage(message) {
  if (!message || typeof message !== 'object') throw new TypeError('观看帧无效。');
  if (message.type === 'snapshotStart' && typeof message.biomePalette === 'string') {
    return Object.freeze({ ...message, biomePalette: decodeBiomes(message.biomePalette) });
  }
  if (message.type === 'snapshotSection') return Object.freeze({ ...message, section: decodeSection(message.section) });
  if (message.type === 'snapshotBiomes') {
    if (!Array.isArray(message.biomes) || message.biomes.length > 64) throw new TypeError('邻区生物群系分页无效。');
    return Object.freeze({ ...message, biomes: Object.freeze(message.biomes.map(decodeBiomeSection)) });
  }
  if (message.type === 'update') {
    if (message.sections !== undefined && (!Array.isArray(message.sections) || message.sections.length > 4)) throw new TypeError('观看增量区段数量无效。');
    if (message.biomes !== undefined && (!Array.isArray(message.biomes) || message.biomes.length > 64)) throw new TypeError('邻区生物群系分页无效。');
    return Object.freeze({ ...message, ...(message.sections ? { sections: Object.freeze(message.sections.map(decodeSection)) } : {}),
      ...(message.biomes ? { biomes: Object.freeze(message.biomes.map(decodeBiomeSection)) } : {}) });
  }
  return message;
}
