import { createActionResult } from './action-result.js';
import { noPickup, noProcessing } from './pickup.js';

/** @typedef {'main'|'off'} Hand */
/** @typedef {Readonly<{intent:'cast'|'reel'|'fish',target:Readonly<import('./kernel.js').Position>|null,
 * hand?:Hand,from?:number,currentHand?:boolean,item?:string,count:number,maxCasts:number}>} FishingRequest */
/** @typedef {import('./sustain.js').SustainData} RodData */
/** @typedef {Omit<import('./pickup.js').PickupData,'unit'>&{unit:'fish'}} CatchData */
/** @typedef {{casts:number,bites:number,reels:number,stored:number|null,matched:number,loot:string|null,
 * sent:boolean,uncertain:boolean}} FishingProgress */
export const fishingRod='minecraft:fishing_rod';

const messages=Object.freeze({
  stale:'角色、手或窗口已变，请重新确认钓点和装备。',inventoryUnavailable:'请先确认背包已同步。',
  cursorOccupied:'请先收回光标上的物品。',externalWindowActive:'请先关闭当前容器。',
  selectionUnknown:'快捷栏选择尚未确认，请查看手持物品。',itemStackUnavailable:'请核对背包中鱼竿的组件。',
  itemNotFound:'指定范围内没有鱼竿，请检查手持物品和来源槽。',unsupportedItem:'请选择仍有耐久且没有附加行为的普通鱼竿。',
  invalidSlots:'请核对鱼竿来源及指定的手。',noEquipmentStorage:'请留出临时换装的背包槽。',equipmentChanged:'原鱼竿或手持物品已变化，请重新确认。',
  equipmentFailed:'换装未完成，请检查手持物品。',restoreFailed:'未确认恢复原装备，请检查手和背包。',
  stance:'请以生存模式站稳，结束其他使用动作后再钓鱼。',water:'需要附近无遮挡的静水水面。',
  unloaded:'钓点附近尚未载入，请等候后重新选点。',border:'抛竿路径超出世界边界，请靠近水面。',
  invalid:'请选择水平距离三至八格的水面方块。',entity:'抛竿路径有实体，请换一个方向。',
  blocked:'抛竿路径有遮挡，请换一个钓点。',deviated:'浮漂未到达所选水面，请检查落点。',
  active:'已有浮漂，请先收竿。',noLine:'没有可确认的本人浮漂，请先抛竿。',lost:'原浮漂已消失，请重新查看现场。',
  hooked:'鱼钩接触其他实体，已停止自动收竿。',noRoom:'请先留出背包空间存放鱼获。',
  notSent:'未发出鱼竿操作，请检查角色状态。',unconfirmed:'鱼竿操作尚未确认，请查看原操作和现场。',
  missed:'收竿后未确认本次鱼获入包，请核对背包。',limit:'已到达抛竿次数上限，请核对已有鱼获。',
  broken:'鱼竿耐久已耗尽，请另备鱼竿。',released:'已按要求提前收竿。',expired:'已到本次期限，请查看浮漂和背包。',
  cancelled:'本次钓鱼已中断，请查看浮漂和背包。'
});

/** @param {Record<string,any>} args @returns {FishingRequest} */
export function fishingRequest(args){
  const {intent,x,y,z,hand,from,currentHand,item,count=1,maxCasts=count}=args;
  return Object.freeze({intent,target:x===undefined?null:Object.freeze({x,y,z}),hand,from,currentHand,item,count,maxCasts});
}

/** @param {string} reason */
function known(reason){return Object.hasOwn(messages,reason)?/** @type {keyof typeof messages} */(reason):'unconfirmed';}

/** @param {FishingRequest} request @returns {RodData} */
export function rodFacts(request){
  return {item:fishingRod,hand:request.hand??null,handStatus:'unchanged',sentToServer:false,started:false,
    released:false,waitedMs:0,message:null,reason:null};
}

/** @param {RodData} data */
function rodOutcome(data){
  if(data.started===null||data.released===null||data.sentToServer===null||data.handStatus==='unknown')return 'unknown';
  if(!data.reason)return 'achieved';
  return data.sentToServer||data.handStatus==='changed'?'partial':'unmet';
}

/** @param {RodData} facts @param {string|null} cause */
export function rodResult(facts,cause){
  const reason=cause&&known(cause);
  const data={...facts,reason,message:reason?messages[reason]:null};
  const result=createActionResult(rodOutcome(data),data,cleanup=>{
    if(cleanup.status==='settled'&&!cleanup.unknownEffects?.length)return result;
    return createActionResult('unknown',{...data,handStatus:'unknown',reason:'unconfirmed',message:messages.unconfirmed});
  });
  return result;
}

/** @param {RodData} data @param {string} outcome @param {FishingRequest} [request] */
export function matchesRod(data,outcome,request){
  if(!data||data.item!==fishingRod||request?.hand&&data.hand!==request.hand||outcome!==rodOutcome(data)||
    (data.reason===null?data.message!==null:!Object.hasOwn(messages,data.reason)||data.message!==messages[known(data.reason)]))return false;
  if(request?.intent==='cast'&&data.sentToServer===false&&data.started!==false)return false;
  if(data.sentToServer!==false&&data.hand===null||data.released===true&&data.started!==true||
    data.sentToServer===false&&(data.released!==false||data.started===null||data.waitedMs!==0))return false;
  if(outcome!=='achieved')return data.reason!==null;
  if(data.sentToServer!==true||data.started!==true||data.released===null||data.handStatus==='unknown')return false;
  if(data.released)return request?.intent!=='cast'&&data.handStatus!=='changed';
  if(request?.from!==undefined){
    const {from}=request;
    if(data.hand==='off'&&data.handStatus!==(from===45?'unchanged':'changed'))return false;
    if(data.hand==='main'&&(from<36||from===45)&&data.handStatus!=='changed')return false;
  }
  return request?.intent!=='reel'&&data.handStatus!=='restored'&&(!request?.currentHand||data.handStatus==='unchanged');
}

/** @returns {FishingProgress} */
export function fishingProgress(){
  return {casts:0,bites:0,reels:0,stored:0,matched:0,loot:null,sent:false,uncertain:false};
}

/** @param {number} casts @param {number} bites @param {number} reels */
const stages=(casts,bites,reels)=>'已确认抛竿 '+casts+' 次、咬钩 '+bites+' 次、收竿 '+reels+' 次。';

/** @param {FishingRequest} request @param {string|null} cause @param {FishingProgress} progress */
export function fishingResult(request,cause,progress=fishingProgress()){
  const {matched,stored,sent,casts,bites,reels,uncertain}=progress;
  const summary=stages(casts,bites,reels);
  const reason=cause?known(cause):uncertain?'unconfirmed':null;
  const data={...noPickup,...noProcessing,unit:'fish',requestedCount:request.count,item:request.item??progress.loot,
    sentToServer:sent,confirmedCount:matched,storedCount:stored,finalCount:null,
    extraCount:Math.max(0,matched-request.count),remainingCount:Math.max(0,request.count-matched),
    message:summary+(reason?messages[reason]:'')};
  const result=createActionResult(uncertain?'unknown':!reason?'achieved':sent?'partial':'unmet',data,cleanup=>{
    if(cleanup.status==='settled'&&!cleanup.unknownEffects?.length)return result;
    return createActionResult('unknown',{...data,message:summary+messages.unconfirmed});
  });
  return result;
}

/** @param {CatchData} data @param {string} outcome @param {FishingRequest} [request] */
export function matchesFishing(data,outcome,request){
  if(!data||data.unit!=='fish'||!data.message||data.levelBefore!==null||data.levelAfter!==null||
    data.xpBefore!==null||data.xpAfter!==null||data.repairedCount!==null||data.foodBefore!==null||
    data.foodAfter!==null||data.craftedCount!==null||data.consumedCount!==null||data.finalCount!==null)return false;
  const {message,requestedCount,confirmedCount,storedCount,sentToServer,item}=data;
  const parts=/^已确认抛竿 (\d+) 次、咬钩 (\d+) 次、收竿 (\d+) 次。/.exec(message);
  if(!parts||item!==null&&!/^[a-z0-9_.-]+:[a-z0-9/._-]+$/.test(item))return false;
  const casts=Number(parts[1]),bites=Number(parts[2]),reels=Number(parts[3]);
  const detail=message.slice(parts[0].length);
  if(stages(casts,bites,reels)!==parts[0]||casts>64||reels>casts||bites>casts||casts-reels>1||
    !sentToServer&&casts>0||!reels&&(confirmedCount||storedCount)||confirmedCount>99*bites||
    storedCount!==null&&(confirmedCount>storedCount||storedCount>99*Math.min(reels,bites))||
    data.remainingCount!==Math.max(0,requestedCount-confirmedCount)||data.extraCount!==Math.max(0,confirmedCount-requestedCount))return false;
  if(request&&(request.count!==requestedCount||casts>request.maxCasts||request.item!==undefined&&request.item!==item||
      request.item===undefined&&storedCount!==null&&storedCount!==confirmedCount))return false;
  // 每次收竿只归因一个掉落实例。一次不能把同一堆拆成目标和非目标两种物品。
  if(storedCount!==null&&reels===1&&confirmedCount!==0&&storedCount!==confirmedCount)return false;
  if(outcome==='achieved')return !detail&&!!reels&&bites===casts&&casts===reels&&confirmedCount>=requestedCount&&
    storedCount!==null&&storedCount>=reels;
  if(!Object.values(messages).some(value=>value===detail))return false;
  return outcome==='unknown'||outcome===(sentToServer?'partial':'unmet')&&storedCount!==null;
}
