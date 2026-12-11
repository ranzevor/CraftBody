import { readDataRecord } from '../contracts/data-record.js';

/** @typedef {Readonly<{windowMs:number,minimumDisplacementBlocks:number}>} MovementPolicy */
/** @typedef {{x:number,y:number,z:number}} Position */

/** 调用方根据运动阶段选择进度窗口和最小净位移。
 * @param {unknown} input @returns {MovementPolicy} */
export function createMovementPolicy(input) {
  const fields = readDataRecord(input, ['windowMs', 'minimumDisplacementBlocks']);
  const windowMs = fields.windowMs;
  const minimumDisplacementBlocks = fields.minimumDisplacementBlocks;
  if (typeof windowMs !== 'number' || !Number.isSafeInteger(windowMs) || windowMs < 1 ||
      typeof minimumDisplacementBlocks !== 'number' || !Number.isFinite(minimumDisplacementBlocks) || minimumDisplacementBlocks <= 0) {
    throw new TypeError('运动进度策略需要正整数窗口和有限正位移。');
  }
  return Object.freeze({ windowMs, minimumDisplacementBlocks });
}

/** @param {Position} position */
function requireFinitePosition(position) {
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) {
    throw new TypeError('位置必须包含有限的三维坐标。');
  }
}

/** 只用于预期产生净位移的运动阶段，抵达与路径有效性由动作层判断。
 * @param {Position} start @param {Position} end @param {MovementPolicy} policy */
export function hasMovementProgress(start, end, policy) {
  requireFinitePosition(start);
  requireFinitePosition(end);
  return Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z)
    >= policy.minimumDisplacementBlocks;
}
