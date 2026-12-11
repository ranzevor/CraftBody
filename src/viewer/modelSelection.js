/** Minecraft Java 1.21.1的位置种子包含int32乘法溢出和int64有符号溢出。
 * @param {number} x @param {number} y @param {number} z */
export function viewerPositionSeed(x, y, z) {
  if (![x, y, z].every(value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647)) throw new TypeError('模型位置需要int32坐标。');
  const value = BigInt(Math.imul(x, 3129871)) ^ BigInt.asIntN(64, BigInt(z) * 116129781n) ^ BigInt(y);
  return BigInt.asIntN(64, value * value * 42317861n + value * 11n) >> 16n;
}
/** @param {readonly number[]} weights @param {bigint} seed */
export function viewerWeightedIndex(weights, seed) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!weights.length || weights.length > 64 || weights.some(weight => !Number.isSafeInteger(weight) || weight < 1) || total > 2147483647) throw new RangeError('模型权重无效。');
  const integer = Number(BigInt.asIntN(32, createViewerRandom(seed).nextLong()));
  let remaining = (integer === -2147483648 ? integer : Math.abs(integer)) % total;
  for (let index = 0; index < weights.length; index++) {
    remaining = (remaining - weights[index]) | 0;
    if (remaining < 0) return index;
  }
  return -1;
}
/** @param {import('../contracts/viewer.js').ViewerBlockModel} model @param {number} x @param {number} y @param {number} z */
export function selectViewerModelParts(model, x, y, z) {
  const selected = [model];
  if (!model.parts?.length) return selected;
  const positionSeed = viewerPositionSeed(x, y, z);
  for (const part of model.parts) {
    const seed = part.random === 'multipart' ? createViewerRandom(positionSeed).nextLong() : positionSeed;
    const index = viewerWeightedIndex(part.variants.map(variant => variant.weight), seed);
    if (index >= 0) selected.push(part.variants[index].model);
  }
  return selected;
}
import { createViewerRandom } from './legacyRandom.js';

