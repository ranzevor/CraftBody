/** @typedef {Readonly<{intent:'wake',timeoutMs:number}>} WakeRequest */
/** @typedef {keyof typeof messages} WakeReason */
/** @typedef {Readonly<{wasSleeping:boolean|null,awake:boolean|null,sentToServer:boolean|null,reason:WakeReason|null,message:string|null}>} WakeData */
/** @typedef {Readonly<{outcome:'achieved'|'unknown'|'unmet',data:WakeData}>} WakeResult */
/** @typedef {import('./player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {Readonly<import('./kernel.js').Position>} Point */

export const defaultWakeTimeoutMs=5000;
const messages=Object.freeze({
  alreadyAwake:'角色已经醒着。',
  wakeBusy:'角色正在起床，请稍后查看状态。',
  wakeUnavailable:'尚未确认当前角色的姿态和睡眠位置。',
  cancelled:'起床请求已取消，未发送起床动作。',
  expired:'起床请求已到期，未发送起床动作。',
  notSent:'起床前角色状态已改变，请重新查看。',
  wakeUnconfirmed:'已发送起床动作，尚未确认角色离床。',
  writeUnconfirmed:'无法确认起床动作是否发出，请先查看角色状态。'
});
export const wakeReasons=Object.freeze(Object.keys(messages));

/** 位置历史记录不会随离床清空。仅按当前实体的两个同步字段判断。
 * @param {Pick<Player,'metadata'|'coverage'|'deathObserved'>} player */
export function restState(player){
  if(!player.coverage.player||player.deathObserved)return null;
  const pose=player.metadata.entries[6],bed=player.metadata.entries[14];
  if(pose?.type!=='pose'||bed?.type!=='optional_block_pos'||typeof pose.value!=='number'||
    pose.lastInput&&pose.lastInput.value!==pose.value)return null;
  const position=/** @type {Point|null} */(bed.value);
  const poseSequence=pose.lastInput?.sequence??0,bedSequence=bed.lastInput?.sequence??0;
  if(pose.value===2){
    if(!position||![position.x,position.y,position.z].every(Number.isInteger)||!poseSequence||!bedSequence)return null;
    return {sleeping:true,position,poseSequence,bedSequence};
  }
  return position===null?{sleeping:false,position,poseSequence,bedSequence}:null;
}

/** @param {WakeReason|null} reason @returns {WakeResult} */
export function wakeResult(reason){
  const already=reason==='alreadyAwake',confirmed=reason===null;
  const uncertain=reason==='writeUnconfirmed'||reason==='wakeUnconfirmed';
  return Object.freeze({outcome:confirmed||already?'achieved':uncertain?'unknown':'unmet',
    data:Object.freeze({wasSleeping:already?false:confirmed||uncertain?true:null,awake:confirmed||already?true:null,
      sentToServer:reason==='writeUnconfirmed'?null:confirmed||reason==='wakeUnconfirmed',
      reason,message:reason?messages[reason]:null})});
}

/** @param {WakeResult} result */
export function matchesWake(result){
  const data=result?.data;
  if(!data||data.reason!==null&&!Object.hasOwn(messages,data.reason))return false;
  const expected=wakeResult(data.reason);
  return result.outcome===expected.outcome&&data.wasSleeping===expected.data.wasSleeping&&
    data.awake===expected.data.awake&&data.sentToServer===expected.data.sentToServer&&data.message===expected.data.message;
}
