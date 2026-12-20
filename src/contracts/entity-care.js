import { matchesBreeding } from './breeding.js';
import { createActionResult } from './action-result.js';

/** @typedef {'care'|'equipment'|'display'|'interact'|'tame'|'breed'} Kind */
/** @typedef {import('./sustain.js').Hand} Hand */
/** @typedef {Readonly<{intent:Kind,entityRef?:string,nearest?:string,radius:number,fixedPosition:boolean,
 * item:string|null,mateRef?:string,operation?:'sit'|'stand',hand?:Hand,from?:number,currentHand?:boolean}>} EntityRequest */
/** @typedef {{entityRef:string|null,item:string|null,hand:Hand|null,sentToServer:boolean|null,changed:boolean|null,
 * confirmedCount:number,consumedCount:number|null,durabilityUsed:number|null,approach:import('./rest.js').Approach|null,
 * handStatus:import('./sustain.js').SustainData['handStatus'],reason:string|null,message:string|null}} EntityData */

export const frameItems=Object.freeze(['apple','stone','dirt','bread','torch','poppy','wheat','carrot']);
export const entitySpecies=Object.freeze({care:['sheep'],equipment:['pig'],display:['item_frame','glow_item_frame'],
  interact:['wolf','cat','parrot'],tame:['wolf','parrot'],breed:['cow','sheep']});
export const tamingItems=Object.freeze(['minecraft:bone','minecraft:wheat_seeds']);
const poseMessages=Object.freeze({sit:'目标已坐下。',stand:'目标已站起。'});
const fixedItems={care:'minecraft:shears',equipment:'minecraft:saddle',breed:'minecraft:wheat'};
const messages=Object.freeze({
  emptyHandRequired:'请留出空手再与宠物互动。',notOwner:'请指定由当前角色驯服的宠物。',tamed:'目标已有主人，不再尝试驯服。',
  untamed:'本次已消耗一件物品，尚未驯服目标。',unavailable:'实体状态尚未同步，请等候后再观察。',changed:'实体或角色已变化，请重新观察。',
  windowChanged:'窗口已变化，请先确认背包。',notFound:'没有找到指定范围内的可见目标。',
  incomplete:'无法确认候选范围，请缩小范围或指定可见的实体。',ambiguous:'最近目标不唯一，请指定实体。',
  unsupported:'目标不适用，请核对物种、姿态和年龄。',occupied:'目标正在骑乘或已有乘客，请选择其他目标。',
  outOfReach:'实体在交互距离外，请靠近后再试。',occluded:'无法确认视线中的第一目标，请调整站位。',
  approachFailed:'未能到达可交互的位置，请检查路径和实体位置。',busy:'请先停止潜行或其他手部动作。',
  sheared:'这只羊已经剪过毛，请等待羊毛重新长出。',saddled:'这只猪已有鞍。',filled:'展示框已有物品，请另选空框。',
  selectionUnknown:'请先确认快捷栏选槽。',itemNotFound:'指定范围内没有所需物品，请检查手持物品及来源。',
  originalSelectionUnknown:'原快捷栏选槽未同步，已保留本次选槽。请核对当前主手。',
  unsupportedItem:'请使用不带额外行为的普通物品。',itemStackUnavailable:'无法核对物品组件，请重新查看背包。',
  inventoryUnavailable:'请等候背包同步。',externalWindowActive:'请先关闭容器。',cursorOccupied:'请收回光标上的物品。',
  equipmentChanged:'装备已变化，请重新查看背包。',equipmentFailed:'换装未完成，请检查当前装备。',
  restoreFailed:'未确认恢复原手持装备，请重新查看背包。',noEquipmentStorage:'请在背包留出换装位置。',
  stopped:'操作已停止，请查看目标和背包。',notSent:'尚未发送实体交互，请重新确认目标。',
  unconfirmed:'实体或物品变化尚未确认，请核对原操作、实体和背包。',cleanup:'收尾尚未确认，请核对原操作与背包。'
});

/** @param {Record<string,any>} args @returns {EntityRequest} */
export function entityRequest(args){
  const {intent,entityRef,nearest,radius=8,fixedPosition=false,hand,from,currentHand}=args;
  const item=intent==='interact'?null:intent==='tame'?args.item??(nearest==='wolf'?tamingItems[0]:nearest==='parrot'?tamingItems[1]:null):
    intent==='display'?args.item:fixedItems[/** @type {'care'|'equipment'|'breed'} */(intent)];
  return Object.freeze({intent,entityRef,nearest,radius,fixedPosition,item,hand,from,currentHand,
    ...(intent==='interact'?{operation:args.operation}:intent==='breed'?{mateRef:args.mateRef}:{})});
}

/** @param {EntityRequest} request @returns {EntityData} */
export function initialEntity(request){
  return {entityRef:request.entityRef??null,item:request.item,hand:request.hand??null,changed:false,sentToServer:false,confirmedCount:0,
    consumedCount:0,durabilityUsed:0,approach:null,handStatus:'unchanged',reason:null,message:null};
}

/** @param {string} reason */
function known(reason){return Object.hasOwn(messages,reason)?/** @type {keyof typeof messages} */(reason):'unconfirmed';}

/** @param {EntityData} data */
function outcomeFor(data){
  if(data.changed===null||data.sentToServer===null||data.consumedCount===null||data.durabilityUsed===null||
    data.handStatus==='unknown'||data.reason==='cleanup'||data.reason==='unconfirmed')return 'unknown';
  if(!data.reason)return 'achieved';
  return data.sentToServer||data.approach?.sentToServer||data.handStatus==='changed'?'partial':'unmet';
}

/** @param {EntityData} facts @param {string|null} cause @param {EntityRequest['operation']} [operation] */
export function entityResult(facts,cause,operation){
  const reason=cause?known(cause):null;
  const data={...facts,reason,message:reason?messages[reason]:operation?poseMessages[operation]:null};
  const result=createActionResult(outcomeFor(data),data,cleanup=>{
    if(cleanup.status==='settled'&&!cleanup.unknownEffects?.length)return result;
    return createActionResult('unknown',{...data,reason:'cleanup',message:messages.cleanup});
  });
  return result;
}

/** @param {EntityData} data @param {string} outcome @param {EntityRequest} [request] */
export function matchesEntity(data,outcome,request){
  if(data&&(request?.intent==='breed'||data.message?.startsWith('已确认投喂 ')))return matchesBreeding(data,outcome,request);
  if(!data||outcome!==outcomeFor(data))return false;
  const {entityRef,item,hand,handStatus,changed,confirmedCount,consumedCount,durabilityUsed,sentToServer,approach,reason,message}=data;
  const shear=item===fixedItems.care,pose=item===null,tame=!!item&&tamingItems.includes(item);
  if(reason===null){
    if(pose){
      if(!entityRef||request&&request.intent!=='interact'||!(message===poseMessages.sit||message===poseMessages.stand)||
        request?.operation&&message!==poseMessages[request.operation])return false;
    }else if(message!==null)return false;
  }else if(!Object.hasOwn(messages,reason)||message!==messages[known(reason)])return false;
  if(reason==='originalSelectionUnknown'&&(!entityRef||!pose||hand!=='main'||handStatus!=='unknown'||request?.currentHand||
    request&&request.intent!=='interact'||sentToServer===null||changed!==sentToServer||consumedCount!==0))return false;
  if(!pose&&!shear&&!tame&&item!==fixedItems.equipment&&!frameItems.some(key=>item==='minecraft:'+key))return false;
  if(sentToServer!==false&&['sheared','saddled','filled','notOwner','emptyHandRequired','tamed'].includes(reason??''))return false;
  if(reason==='sheared'&&!shear||reason==='saddled'&&item!==fixedItems.equipment||
    reason==='filled'&&(shear||item===fixedItems.equipment||pose||tame)||reason==='tamed'&&!tame||
    (reason==='emptyHandRequired'||reason==='notOwner')&&!pose||
    reason==='untamed'&&(!tame||sentToServer!==true||changed!==false||consumedCount!==1))return false;
  if(request){
    if(request.entityRef&&entityRef!==request.entityRef||request.hand&&hand!==request.hand||request.fixedPosition&&approach)return false;
    if(request.intent==='tame'&&request.item===null){
      if(!tame&&(!pose||sentToServer!==false||!reason))return false;
    }else if(item!==request.item)return false;
  }
  if(entityRef!==null&&(!entityRef||[...entityRef].length>64)||!entityRef&&(approach||sentToServer!==false)||
    approach&&(approach.arrived&&(!approach.position||!approach.sentToServer)||!approach.arrived&&sentToServer!==false))return false;
  if(sentToServer===false){
    if(changed!==false||confirmedCount||consumedCount!==0||durabilityUsed!==0)return false;
  }else{
    if(!hand||changed===false&&!(tame&&['untamed','cleanup','unconfirmed','restoreFailed'].includes(reason??''))||
      consumedCount!==null&&(pose?consumedCount!==0:consumedCount!==1&&(!shear||consumedCount!==0))||
      durabilityUsed!==null&&durabilityUsed!==(shear?1:0)||(consumedCount===null)!==(durabilityUsed===null))return false;
    const complete=sentToServer===true&&changed===true&&consumedCount!==null;
    if(confirmedCount!==Number(complete)&&!(outcome==='unknown'&&complete&&confirmedCount===0&&
      (reason==='unconfirmed'||reason==='cleanup')))return false;
  }
  if(outcome!=='achieved')return reason!==null;
  if(pose&&sentToServer===false)return handStatus==='unchanged'&&approach===null;
  if(confirmedCount!==1||reason!==null||handStatus==='changed'||request?.currentHand&&handStatus!=='unchanged')return false;
  if(request?.from!==undefined){
    if(hand==='off'&&handStatus!==(request.from===45?'unchanged':'restored'))return false;
    if(hand==='main'&&(request.from<36||request.from===45)&&handStatus!=='restored')return false;
  }
  return true;
}
