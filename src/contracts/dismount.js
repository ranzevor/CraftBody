/** @typedef {Readonly<{intent:'dismount',timeoutMs:number}>} DismountRequest */
/** @typedef {keyof typeof messages} DismountReason */
/** @typedef {Readonly<{wasRiding:boolean|null,dismounted:boolean|null,sentToServer:boolean|null,reason:DismountReason|null,message:string|null}>} DismountData */
/** @typedef {Readonly<{outcome:'achieved'|'unknown'|'unmet',data:DismountData}>} DismountResult */

export const defaultDismountTimeoutMs=5000;
const messages=Object.freeze({
  alreadyDismounted:'角色当前没有乘坐载具或坐骑。',
  dismountBusy:'已有下车请求，请先查看角色的乘坐状态。',
  ridingUnavailable:'尚未确认当前角色的乘坐状态。',
  cancelled:'下车请求已取消，未发送下车动作。',
  expired:'下车请求已到期，未发送下车动作。',
  notSent:'发送前角色或乘坐关系已改变，请重新查看。',
  dismountUnconfirmed:'已发送下车动作，尚未确认角色离开原载具或坐骑。',
  writeUnconfirmed:'无法确认下车动作是否发出，请先查看乘坐状态。'
});
export const dismountReasons=Object.freeze(Object.keys(messages));

/** @param {DismountReason|null} reason @returns {DismountResult} */
export function dismountResult(reason){
  const already=reason==='alreadyDismounted',done=reason===null;
  const uncertain=reason==='writeUnconfirmed'||reason==='dismountUnconfirmed';
  return Object.freeze({outcome:done||already?'achieved':uncertain?'unknown':'unmet',
    data:Object.freeze({wasRiding:already?false:done||uncertain?true:null,dismounted:done||already?true:null,
      sentToServer:reason==='writeUnconfirmed'?null:done||reason==='dismountUnconfirmed',
      reason,message:reason?messages[reason]:null})});
}

/** @param {DismountResult} result */
export function matchesDismount(result){
  const data=result?.data;
  if(!data||data.reason!==null&&!Object.hasOwn(messages,data.reason))return false;
  const expected=dismountResult(data.reason);
  return result.outcome===expected.outcome&&data.wasRiding===expected.data.wasRiding&&
    data.dismounted===expected.data.dismounted&&data.sentToServer===expected.data.sentToServer&&data.message===expected.data.message;
}
