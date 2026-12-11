import { createViewerRandom } from './legacyRandom.js';

/** @typedef {NonNullable<import('../contracts/viewer.js').ViewerMeshSection['biomeContext']>} BiomeContext */

/** @param {unknown} input @returns {readonly import('../contracts/viewer.js').ViewerBiome[]|null} */
export function validateViewerBiomes(input) {
  if (input === null || input === undefined) return null;
  if (!Array.isArray(input) || input.length > 1024 || Object.keys(input).length !== input.length) throw new TypeError('观看生物群系目录无效。');
  const seen = new Set();
  return Object.freeze(input.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 7 ||
        !Number.isSafeInteger(entry.id) || entry.id < 0 || entry.id > 2147483647 || seen.has(entry.id) ||
        !['temperature', 'downfall'].every(key => typeof entry[key] === 'number' && Number.isFinite(entry[key])) ||
        !['grassColor', 'foliageColor', 'waterColor'].every(key => entry[key] === null && key !== 'waterColor' ||
          Number.isInteger(entry[key]) && entry[key] >= 0 && entry[key] <= 16777215) ||
        !['none', 'dark_forest', 'swamp'].includes(entry.grassColorModifier)) throw new TypeError('观看生物群系属性无效。');
    seen.add(entry.id);
    return Object.freeze({ id: entry.id, temperature: entry.temperature, downfall: entry.downfall,
      grassColor: entry.grassColor, foliageColor: entry.foliageColor, waterColor: entry.waterColor, grassColorModifier: entry.grassColorModifier });
  }));
}

/** @param {number} temperature @param {number} downfall */
export function viewerClimateColorIndex(temperature, downfall) {
  const heat = Math.min(1, Math.max(0, Math.fround(temperature)));
  const rain = Math.min(1, Math.max(0, Math.fround(downfall))) * heat;
  return Math.trunc((1 - rain) * 255) << 8 | Math.trunc((1 - heat) * 255);
}

/** @param {readonly import('../contracts/viewer.js').ViewerBiome[]|null} palette
 * @param {{grass?:Uint32Array|null,foliage?:Uint32Array|null}} maps */
export function compileViewerBiomes(palette, maps) {
  for (const map of [maps.grass, maps.foliage]) {
    if (map && (Object.getPrototypeOf(map) !== Uint32Array.prototype || map.length !== 65536)) throw new TypeError('生物群系色表需要256×256像素。');
  }
  return Object.freeze((validateViewerBiomes(palette) ?? []).map(biome => {
    const index = viewerClimateColorIndex(biome.temperature, biome.downfall);
    return Object.freeze({ id: biome.id, grass: biome.grassColor ?? maps.grass?.[index] ?? null,
      foliage: biome.foliageColor ?? maps.foliage?.[index] ?? null, water: biome.waterColor, modifier: biome.grassColorModifier });
  }));
}

/** @param {bigint} seed @param {number|bigint} value */
const mixSeed = (seed, value) => BigInt.asIntN(64, seed * (seed * 6364136223846793005n + 1442695040888963407n) + BigInt(value));
/** @param {bigint} seed */
const fiddle = seed => (Number(BigInt.asUintN(10, seed >> 24n)) / 1024 - 0.5) * 0.9;

/** 按1.21.1 BiomeManager选择带偏移的四分之一方块坐标。
 * @param {string} seed @param {number} x @param {number} y @param {number} z */
export function viewerBiomeCoordinates(seed, x, y, z) {
  if (typeof seed !== 'string' || !/^[0-9a-f]{16}$/.test(seed) ||
      ![x, y, z].every(value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647)) throw new TypeError('生物群系采样种子或坐标无效。');
  const start = BigInt.asIntN(64, BigInt('0x' + seed));
  const coordinates = [x - 2 | 0, y - 2 | 0, z - 2 | 0];
  const base = coordinates.map(value => Math.floor(value / 4));
  const fraction = coordinates.map((value, index) => (value - base[index] * 4) / 4);
  let closest = Infinity, selected = base;
  for (let index = 0; index < 8; index++) {
    const offset = [index >> 2 & 1, index >> 1 & 1, index & 1];
    const candidate = base.map((value, axis) => value + offset[axis]);
    let mixed = start;
    for (let pass = 0; pass < 2; pass++) for (const value of candidate) mixed = mixSeed(mixed, value);
    const dx = fraction[0] - offset[0] + fiddle(mixed);
    mixed = mixSeed(mixed, start);
    const dy = fraction[1] - offset[1] + fiddle(mixed);
    mixed = mixSeed(mixed, start);
    const dz = fraction[2] - offset[2] + fiddle(mixed);
    const distance = dz * dz + dy * dy + dx * dx;
    if (distance < closest) { closest = distance; selected = candidate; }
  }
  return Object.freeze({ x: selected[0], y: selected[1], z: selected[2] });
}

const gradients = [[1,1], [-1,1], [1,-1], [-1,-1], [1,0], [-1,0], [1,0], [-1,0], [0,1], [0,-1], [0,1], [0,-1]];
const permutation = (() => {
  const random = createViewerRandom(2345n);
  random.nextDouble(); random.nextDouble(); random.nextDouble();
  const values = Array.from({ length: 256 }, (_, index) => index);
  for (let index = 0; index < 256; index++) {
    const at = index + random.nextInt(256 - index), previous = values[index];
    values[index] = values[at]; values[at] = previous;
  }
  return values;
})();

/** @param {number} x @param {number} z */
export function viewerSwampNoise(x, z) {
  const px = x * 0.0225, pz = z * 0.0225;
  const skew = (Math.sqrt(3) - 1) / 2, unskew = (3 - Math.sqrt(3)) / 6;
  const stretch = (px + pz) * skew, i = Math.floor(px + stretch), j = Math.floor(pz + stretch);
  const relax = (i + j) * unskew, a = px - (i - relax), b = pz - (j - relax);
  const stepX = a > b ? 1 : 0, stepZ = a > b ? 0 : 1;
  /** @param {number} value */
  const perm = value => permutation[value & 255];
  const corners = [[a, b, perm(i + perm(j)) % 12],
    [a - stepX + unskew, b - stepZ + unskew, perm(i + stepX + perm(j + stepZ)) % 12],
    [a - 1 + 2 * unskew, b - 1 + 2 * unskew, perm(i + 1 + perm(j + 1)) % 12]];
  let sum = 0;
  for (const [u, v, gradient] of corners) {
    const strength = 0.5 - u * u - v * v;
    if (strength < 0) continue;
    const squared = strength * strength;
    sum += squared * squared * (gradients[gradient][0] * u + gradients[gradient][1] * v);
  }
  return 70 * sum;
}

/** @param {BiomeContext|undefined} context */
export function createViewerBiomeSampler(context) {
  const palette = new Map(context?.palette.map(biome => [biome.id, biome]) ?? []);
  /** @type {Map<string,BiomeContext['palette'][number]|null>} */ const selected = new Map();
  /** @type {Map<string,readonly number[]|null>} */ const colors = new Map();
  /** @param {number} x @param {number} y @param {number} z */
  function biome(x, y, z) {
    const key = x + ',' + y + ',' + z;
    if (selected.has(key)) return selected.get(key) ?? null;
    if (!context?.seed) { selected.set(key, null); return null; }
    const point = viewerBiomeCoordinates(context.seed, x, y, z);
    const qy = Math.max(context.minY / 4, Math.min((context.minY + context.height) / 4 - 1, point.y));
    const sx = Math.floor(point.x / 4), sy = Math.floor(qy / 4), sz = Math.floor(point.z / 4);
    const section = context.sections.get(sx + ',' + sy + ',' + sz);
    const id = section?.[(qy - sy * 4) * 16 + (point.z - sz * 4) * 4 + point.x - sx * 4];
    const value = id === undefined ? null : palette.get(id) ?? null;
    selected.set(key, value);
    return value;
  }
  /** @param {'grass'|'foliage'|'water'} kind @param {number} x @param {number} y @param {number} z */
  function sample(kind, x, y, z) {
    const key = kind + ':' + x + ',' + y + ',' + z;
    if (colors.has(key)) return colors.get(key) ?? null;
    let red = 0, green = 0, blue = 0;
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
      const value = biome(x + dx, y, z + dz);
      if (!value) { colors.set(key, null); return null; }
      let color = value[kind];
      if (kind === 'grass' && value.modifier === 'swamp') color = viewerSwampNoise(x + dx, z + dz) < -0.1 ? 5011004 : 6975545;
      else if (kind === 'grass' && value.modifier === 'dark_forest' && color !== null) color = ((color & 16711422) + 2634762) >> 1;
      if (color === null) { colors.set(key, null); return null; }
      red += color >> 16 & 255; green += color >> 8 & 255; blue += color & 255;
    }
    const result = Object.freeze([Math.floor(red / 25) / 255, Math.floor(green / 25) / 255, Math.floor(blue / 25) / 255]);
    colors.set(key, result);
    return result;
  }
  return sample;
}
