import { createActionResult } from './action-result.js';

/** @typedef {'items'|'stacks'|'orbs'|'points'|'levels'} PickupUnit */
/** @typedef {Readonly<{unit:PickupUnit,count:number,radius:number,item?:string,likeSlot?:number,
 * entityRef?:string,fixedPosition?:boolean,strictQuantity?:boolean}>} PickupRequest */
/** @typedef {Readonly<{list:import('./entity-observation.js').EntityObservationPort['list'],
 * read:import('./entity-observation.js').EntityObservationPort['read'],
 * resolve:import('./mount.js').MountObservations['resolve']}>} PickupObservations */
/** @typedef {Readonly<{confirmedCount:number,storedCount:number|null,levelBefore:number|null,levelAfter:number|null,
 * xpBefore:number|null,xpAfter:number|null,repairedCount:number|null}>} PickupFacts */
/** @typedef {Readonly<PickupFacts & {unit:PickupUnit,item:string|null,requestedCount:number,
 * consumedCount:number|null,craftedCount:number|null,foodBefore:number|null,foodAfter:number|null,extraCount:number|null,remainingCount:number|null,finalCount:number|null,
 * sentToServer:boolean,message:string|null}>} PickupData */
/** @typedef {keyof typeof messages} PickupReason */
/** @typedef {Readonly<{sequence:number,entityId:number,count:number}>} PickupEvent */

const messages=Object.freeze({
  unavailable:'角色、背包或实体还未同步，请稍后重新查看。',
  busy:'请先关闭窗口并清空光标，站稳后再拾取。',
  changed:'角色、窗口或已选目标发生变化，请重新查看。',
  strict:'接近后会自动拾取，无法保证精确数量。可改用至少获得的数量。',
  components:'指定槽位没有匹配的物品，请重新选择组件样本。',
  missing:'范围内没有符合条件的可见掉落物。',
  noOrbs:'范围内没有可见的经验球。',
  incomplete:'无法核实范围内的目标，请缩小范围或指定可见的实体。',
  unreachable:'未能接近掉落目标，请检查路径和允许的移动范围。',
  space:'背包没有可用空间，请先整理。',
  waiting:'尚未收到本人的拾取确认，请检查距离和拾取延迟。',
  exhausted:'可见目标已经耗尽，未达到请求数量。',
  stopped:'收集已停止，请查看已确认的所得。',
  unconfirmed:'无法核实本次拾取的全部变化，请先查看背包或经验。',
  motion:'无法确认接近时的移动结果，请先查看位置和已有所得。',
  cleanup:'收集收尾未确认，请先核对角色状态。'
});
/** @type {ReadonlySet<string>} */const known=new Set(Object.values(messages));
export const noProcessing=Object.freeze({consumedCount:null,craftedCount:null,foodBefore:null,foodAfter:null});
export const noPickup=Object.freeze({confirmedCount:0,storedCount:0,levelBefore:null,levelAfter:null,xpBefore:null,xpAfter:null,repairedCount:null});

/** @param {PickupUnit} unit */
export const itemUnit=unit=>unit==='items'||unit==='stacks';

/** @param {PickupUnit} unit @param {PickupFacts} facts */
export function pickupAmount(unit,facts){
  if(unit==='orbs'||unit==='stacks')return facts.confirmedCount;
  if(unit==='levels')return facts.levelBefore===null||facts.levelAfter===null?null:facts.levelAfter-facts.levelBefore;
  return facts.storedCount;
}

/** @param {PickupRequest} input @param {PickupReason|null} reason @param {PickupFacts} [facts]
 * @param {boolean} [sentToServer] @param {boolean} [uncertain] @returns {import('./action-result.js').ActionResult} */
export function pickupResult(input,reason,facts=noPickup,sentToServer=false,uncertain=false){
  const {unit,count:requestedCount}=input,amount=pickupAmount(unit,facts);
  const done=!reason&&!uncertain&&amount!==null&&amount>=requestedCount;
  const data={...facts,...noProcessing,unit,item:input.item??null,requestedCount,sentToServer,finalCount:null,remainingCount:amount===null?null:Math.max(0,requestedCount-amount),
    extraCount:amount===null?null:Math.max(0,amount-requestedCount),
    message:done?null:messages[reason??'unconfirmed']};
  const outcome=done?'achieved':uncertain||!reason?'unknown':sentToServer||facts.confirmedCount?'partial':'unmet';
  const receipt=createActionResult(outcome,data,cleanup=>{
    if(cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)return receipt;
    return createActionResult('unknown',{...data,message:messages.cleanup});
  });
  return receipt;
}

/** 只有当前候选已经确认耗尽时，组合动作才能改用请求明确允许的另一来源。
 * @param {PickupData} data */
export function pickupExhausted(data){
  return data.storedCount!==null&&(data.message===messages.missing||data.message===messages.exhausted);
}

/** @param {PickupData} data @param {string} outcome @param {PickupRequest} [request] */
export function matchesPickup(data,outcome,request){
  if(!data)return false;
  const {unit,requestedCount,confirmedCount,storedCount,levelBefore,levelAfter,xpBefore,xpAfter,repairedCount,extraCount,sentToServer,message}=data;
  if(data.foodBefore!==null||data.foodAfter!==null||data.consumedCount!==null||data.craftedCount!==null||
    !itemUnit(unit)&&data.item!==null)return false;
  if(request&&(data.item!==(request.item??null)||unit!==request.unit||requestedCount!==request.count||request.fixedPosition&&sentToServer||
     request.strictQuantity&&(outcome!=='unmet'||message!==messages.strict||sentToServer||confirmedCount)))return false;
  if(requestedCount<1||itemUnit(unit)&&(levelBefore!==null||xpBefore!==null||repairedCount!==null)||
    (levelBefore===null)!==(levelAfter===null)||(xpBefore===null)!==(xpAfter===null)||
    levelBefore===null&&xpBefore!==null||levelBefore!==null&&levelAfter!==null&&levelAfter<levelBefore)return false;
  if(!confirmedCount&&(storedCount||levelBefore!==null||repairedCount!==null))return false;
  if(itemUnit(unit)&&confirmedCount&&storedCount!==null&&storedCount<confirmedCount)return false;
  const amount=pickupAmount(unit,data);
  if(data.finalCount!==null||data.remainingCount!==(amount===null?null:Math.max(0,requestedCount-amount)))return false;
  if(extraCount!==(amount===null?null:Math.max(0,amount-requestedCount)))return false;
  if(outcome==='achieved')return message===null&&confirmedCount>0&&amount!==null&&amount>=requestedCount&&
    (!itemUnit(unit)||storedCount!==null);
  if(!message||!known.has(message))return false;
  return outcome==='unknown'||outcome===(confirmedCount||sentToServer?'partial':'unmet')&&(amount===null||amount<requestedCount);
}
