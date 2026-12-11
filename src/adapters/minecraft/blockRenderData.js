import data from './data/block-render-1.21.1.json' with { type: 'json' };
import { minecraftBlockMotion } from './blockMotionData.js';

if (data.gameVersion !== '1.21.1' || data.protocolVersion !== 767 || data.dataVersion !== 3955 || data.states.length !== 26684) throw new TypeError('方块渲染数据与固定版本不匹配。');
const rules = Object.freeze(data.rules.map(raw => {
  if (typeof raw.waterOverlay !== 'boolean' || !Array.isArray(raw.occlusion) || raw.occlusion.length > 32 ||
      raw.occlusion.some(box => box.length !== 6 || box.some(value => !Number.isFinite(value)) || box.slice(0,3).some((value,index) => value >= box[index+3]))) throw new TypeError('方块遮挡数据无效。');
  return Object.freeze({ waterOverlay: raw.waterOverlay, occlusion: Object.freeze(raw.occlusion.map(box => Object.freeze([...box]))) });
}));
if (data.states.some(index => !Number.isSafeInteger(index) || index < 0 || index >= rules.length)) throw new TypeError('方块渲染状态目录无效。');

/** @param {number} stateId @returns {import('../../contracts/viewer.js').ViewerBlockRender} */
export function minecraftBlockRender(stateId) {
  const motion = minecraftBlockMotion.stateById(stateId), rule = rules[data.states[stateId]];
  const solid = Object.hasOwn(data.solidOverrides, stateId) ? /** @type {Record<string,boolean>} */(data.solidOverrides)[stateId] : motion.blocksMotion;
  return Object.freeze({ ...rule, solid, blocksMotion: motion.blocksMotion });
}
