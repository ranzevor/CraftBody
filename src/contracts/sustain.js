/** @typedef {'main'|'off'} Hand */
export const defaultDefendMs=1000;
/** @typedef {Readonly<{item:'minecraft:spyglass'|'minecraft:shield',hand?:Hand,from?:number,currentHand?:boolean,durationMs?:number}>} SustainRequest */
/** @typedef {{item:string|null,hand:Hand|null,sentToServer:boolean|null,started:boolean|null,released:boolean|null,
 * handStatus:'unchanged'|'restored'|'changed'|'unknown',reason:string|null,message:string|null,waitedMs:number}} SustainData */

const messages=Object.freeze({
  cooling:'盾牌仍在冷却，请等服务端解除冷却。',externalWindowActive:'请先关闭容器再使用手持物品。',inventoryUnavailable:'背包尚未同步，请重新查看背包。',
  selectionUnknown:'快捷栏选择尚未确认，请先查看手持物品。',cursorOccupied:'请先收回光标上的物品。',
  itemStackUnavailable:'无法核对物品组件，请重新查看背包。',itemNotFound:'指定范围内没有所需物品，请检查手持物品和来源槽。',
  unsupportedItem:'请使用不带额外行为的普通望远镜或盾牌。',invalidSlots:'请核对手和来源槽的限制。',
  noEquipmentStorage:'请先在背包留出临时换装位置。',handBusy:'手上已有其他使用动作，请先结束原动作。',
  equipmentChanged:'装备已变化，请重新查看手持物品。',equipmentFailed:'换装未完成，请检查背包和手持物品。',
  restoreFailed:'未能确认原手持装备已恢复，请检查背包和快捷栏。',survivalRequired:'持续使用需要生存模式。',
  stale:'角色或窗口已变化，请重新确认当前状态。',sequenceExhausted:'本次连接无法继续使用物品，请重新连接。',
  notSent:'使用请求未发出，请检查角色状态。',unconfirmed:'尚未确认使用状态，请查询原操作和手持物品。',
  releasedEarly:'已提前结束使用，未达到指定时长。',ended:'服务器已提前结束使用，请检查当前手持物品。',
  expired:'持续使用已到期，请检查手持状态。',cancelled:'持续使用已中断，请检查手持状态。'
});

/** @param {SustainRequest} request @returns {SustainData} */
export function initialSustain(request){
  return {item:request.item,hand:request.hand??null,sentToServer:false,started:false,released:false,
    handStatus:'unchanged',reason:null,message:null,waitedMs:0};
}

/** @param {string|null} reason */
export function sustainMessage(reason){
  return reason===null?null:Object.hasOwn(messages,reason)?messages[/** @type {keyof typeof messages} */(reason)]:messages.unconfirmed;
}

/** @param {SustainData} data @param {string} outcome @param {SustainRequest} [request] */
export function matchesSustain(data,outcome,request){
  if(!data||data.item!=='minecraft:spyglass'&&data.item!=='minecraft:shield'||
    request&&request.item!==data.item||request?.hand&&data.hand!==request.hand||
    data.reason!==null&&!Object.hasOwn(messages,data.reason)||data.message!==sustainMessage(data.reason))return false;
  if(data.sentToServer===false&&(data.started!==false||data.released!==false)||
     data.sentToServer!==false&&(data.hand===null||data.started===false||data.released===false)||
     data.started!==true&&data.waitedMs!==0||
     data.started===true&&data.sentToServer!==true||data.released===true&&data.started!==true)return false;
  if(outcome==='achieved'){
    if(request?.currentHand&&data.handStatus!=='unchanged')return false;
    if(request?.from!==undefined){
      const from=request.from;
      if(data.hand==='off'&&data.handStatus!==(from===45?'unchanged':'restored'))return false;
      if(data.hand==='main'&&(from<36||from===45)&&data.handStatus!=='restored')return false;
    }
    return data.sentToServer===true&&data.started===true&&data.released===true&&
      (data.handStatus==='restored'||data.handStatus==='unchanged')&&data.reason===null&&
      data.waitedMs>=(request?.durationMs??0);
  }
  if(data.reason===null)return false;
  if(outcome==='unknown')return data.sentToServer===null||data.started===null||data.released===null||data.handStatus==='unknown';
  if(data.sentToServer===null||data.started===null||data.released===null||data.handStatus==='unknown')return false;
  return outcome==='partial'?data.started||data.handStatus==='changed':outcome==='unmet'&&!data.started&&data.handStatus!=='changed';
}
