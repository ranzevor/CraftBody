import { DataRecordError, readDataRecord } from '../contracts/data-record.js';
import { PlayerStateError } from '../contracts/player-state.js';

/** @param {string} code @param {string} message @returns {never} */
export function rejectPlayerState(code,message) {throw new PlayerStateError(code,message);}

/** @param {unknown} input @param {readonly string[]} names */
export function playerStateRecord(input,names) {
  try{return readDataRecord(input,names);}
  catch(error) {
    if(error instanceof DataRecordError)rejectPlayerState('invalidPlayerState',error.message);
    throw error;
  }
}

/** @param {unknown} value @param {number} latest */
export function playerStateSequence(value,latest) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<=latest) {
    rejectPlayerState('stalePlayerSequence','玩家状态输入线序必须严格递增。');
  }
  return value;
}

/** @param {unknown} value @param {string} label */
export function playerFloat32(value,label) {
  if(typeof value!=='number'||!Object.is(value,Math.fround(value))) {
    rejectPlayerState('invalidPlayerFloat',label+'需要完整f32数值。');
  }
  return value;
}

/** @param {unknown} value @param {string} label @param {number} minimum @param {number} maximum */
export function playerInteger(value,label,minimum,maximum) {
  if(typeof value!=='number'||!Number.isInteger(value)||value<minimum||value>maximum) {
    rejectPlayerState('invalidPlayerInteger',label+'超出字段整数范围。');
  }
  return value===0?0:value;
}

/** @param {unknown} value */
export function playerMaxHealth(value) {
  if(typeof value!=='number'||!Number.isFinite(value)||value<1||value>1024) {
    rejectPlayerState('invalidMaxHealth','最大健康值需要当前属性的有效数值。');
  }
  return Math.fround(value);
}

/** @param {unknown} value @returns {import('../contracts/player-state.js').PlayerGamemode} */
export function playerGamemode(value) {
  return /** @type {import('../contracts/player-state.js').PlayerGamemode} */(playerInteger(value,'已解释的游戏模式',0,3));
}
