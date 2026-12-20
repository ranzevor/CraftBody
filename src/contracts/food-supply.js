import { createActionResult } from './action-result.js';
import { scanName } from './block-scan.js';
import { noPickup } from './pickup.js';

/** @typedef {'inventory'|'drops'|'craft'} FoodSource */
/** @typedef {Readonly<{unit:'food'|'reserve'|'hunger',count:number,item:string,sources:readonly FoodSource[],
 * radius:number,entityRef?:string,likeSlot?:number,maxBatches:number,station?:import('./kernel.js').Position,
 * fixedPosition:boolean,strictQuantity:boolean,hand?:import('./eating.js').EatingHand}>} FoodRequest */
/** @typedef {{confirmedCount:number,storedCount:number|null,finalCount:number|null,craftedCount:number|null,
 * consumedCount:number|null,foodBefore:number|null,foodAfter:number|null,sentToServer:boolean}} FoodProgress */
/** @typedef {Readonly<Omit<import('./pickup.js').PickupData,'unit'|'item'> & FoodProgress &
 * {unit:FoodRequest['unit'],item:string}>} FoodData */
/** @typedef {keyof typeof messages} FoodReason */

export const sourcesSchema=Object.freeze({type:'array',minItems:1,maxItems:3,uniqueItems:true,
  items:{enum:['inventory','drops','craft']}});
export const maxFoodBatches=32;
const needsFood={properties:{targetFood:true},required:['targetFood']};
export const foodSourceConditions=[
  ...[['count','targetCount'],['count','targetFood'],['targetCount','targetFood']].map(([a,b])=>
    ({not:{properties:{[a]:true,[b]:true},required:[a,b]}})),
  {if:{properties:{sources:{type:'array',contains:{const:'drops'}}}},
    else:{properties:{entityRef:false,radius:false}}},
  {if:{properties:{sources:{type:'array',contains:{const:'craft'}}},required:['sources']},
    then:{properties:{item:{enum:['bread','minecraft:bread']}}},else:{properties:{x:false,y:false,z:false,maxBatches:false}}},
  {if:{properties:{sources:{const:['inventory']}},required:['sources']},
    then:{anyOf:[needsFood,{properties:{targetCount:true},required:['targetCount']}]}}
];
const defaults=Object.freeze(/** @type {const} */(['inventory','drops']));
const messages=Object.freeze({
  unavailable:'角色、背包或饥饿值尚未同步，请重新查看。',
  changed:'原角色、物品或窗口已变化，请先核对库存。',
  unsupported:'请选择能确认营养值的普通食物。特殊进食可单独使用进食操作。',
  components:'指定样本不匹配，或原样本已变化，请重新查看槽位。',
  strict:'自然拾取可能超过目标。要求精确数量时请排除掉落物来源。',
  noFood:'允许的来源没有足够食物，请核对库存和附近掉落物。',
  pickup:'拾取没有完成，请核对目标、距离和背包空间。',
  recipe:'需要每批用三个小麦制作一个普通面包的已同步配方。',
  craft:'制作未完成，请查看工作台、原料和背包空间。',
  limit:'本次已用完允许的制作批数，请核对剩余目标。',
  eat:'进食未完成，请先核对饥饿值、食物和手持物。',
  stopped:'食物获取已停止，请查看已确认的库存和饥饿变化。',
  unknown:'部分获取或食用效果尚未确认，请先查询原操作和当前背包。',
  cleanup:'食物获取收尾尚未确认，请核对窗口、装备和库存。'
});
const known=/** @type {ReadonlySet<string>} */(new Set(Object.values(messages)));

/** @param {Record<string,any>} args */
export function validFoodSources(args){
  const sources=args.sources===undefined?defaults:args.sources;
  if(!Array.isArray(sources)||!sources.length||new Set(sources).size!==sources.length||
    sources.some(s=>!sourcesSchema.items.enum.includes(s)))return false;
  const coordinates=[args.x,args.y,args.z].filter(v=>v!==undefined).length;
  return (!coordinates||coordinates===3)&&[args.count,args.targetCount,args.targetFood].filter(v=>v!==undefined).length<=1&&
    (args.hand===undefined||args.targetFood!==undefined)&&
    (sources.includes('drops')||args.entityRef===undefined&&args.radius===undefined)&&
    (sources.includes('craft')?scanName(args.item)==='minecraft:bread':!coordinates&&args.maxBatches===undefined)&&
    (args.targetCount!==undefined||args.targetFood!==undefined||sources.includes('drops')||sources.includes('craft'));
}

/** @param {Record<string,any>} args @returns {FoodRequest} */
export function foodRequest(args){
  return Object.freeze({unit:args.targetFood!==undefined?'hunger':args.targetCount!==undefined?'reserve':'food',
    count:args.targetFood??args.targetCount??args.count??1,item:scanName(args.item),
    sources:args.sources?Object.freeze([...args.sources]):defaults,radius:args.radius??8,
    ...(args.entityRef===undefined?{}:{entityRef:args.entityRef}),...(args.likeSlot===undefined?{}:{likeSlot:args.likeSlot}),
    ...(args.x===undefined?{}:{station:Object.freeze({x:args.x,y:args.y,z:args.z})}),
    ...(args.hand?{hand:args.hand}:{}),fixedPosition:args.fixedPosition===true,strictQuantity:args.strictQuantity===true,
    maxBatches:args.maxBatches??maxFoodBatches});
}

/** @returns {FoodProgress} */
export function foodProgress(){
  return {confirmedCount:0,storedCount:0,finalCount:null,craftedCount:0,consumedCount:0,foodBefore:null,foodAfter:null,sentToServer:false};
}

/** @param {FoodRequest['unit']} unit @param {number} count @param {FoodProgress} progress */
function totals(unit,count,progress){
  const {storedCount,finalCount,foodAfter,foodBefore}=progress;
  const amount=unit==='hunger'?foodAfter:unit==='reserve'?finalCount:storedCount;
  const extra=amount===null?null:Math.max(0,amount-count);
  const extraCount=extra===null?null:unit==='hunger'?foodBefore===null?null:Math.min(extra,Math.max(0,(foodAfter??0)-foodBefore)):
    storedCount===null?null:Math.min(extra,storedCount);
  return {extraCount,remainingCount:amount===null?null:Math.max(0,count-amount)};
}

/** @param {FoodRequest} input @param {FoodReason|null} reason @param {FoodProgress} [progress] @param {boolean} [unknown] */
export function foodResult(input,reason,progress=foodProgress(),unknown=false){
  const {unit,count:requestedCount,item}=input,counts=totals(unit,requestedCount,progress);
  const done=!unknown&&reason===null&&counts.remainingCount===0&&progress.finalCount!==null;
  const partial=progress.sentToServer||progress.storedCount||progress.craftedCount||progress.consumedCount;
  const outcome=done?'achieved':unknown||!reason?'unknown':partial?'partial':'unmet';
  return createActionResult(outcome,{...noPickup,...progress,...counts,unit,item,requestedCount,
    message:done?null:messages[reason??'unknown']});
}

/** @param {FoodData} data @param {string} outcome @param {FoodRequest} [request] */
export function matchesFood(data,outcome,request){
  if(!data)return false;
  const {unit,item,requestedCount,confirmedCount,storedCount,finalCount,consumedCount,craftedCount,
    extraCount,remainingCount,foodBefore,foodAfter,sentToServer,message}=data;
  if(!['food','reserve','hunger'].includes(unit)||typeof item!=='string'||!/^[a-z0-9_.-]+:[a-z0-9/._-]+$/.test(item)||requestedCount<1||
    data.levelBefore!==null||data.levelAfter!==null||data.xpBefore!==null||data.xpAfter!==null||data.repairedCount!==null)return false;
  if(request&&(unit!==request.unit||requestedCount!==request.count||request.item!==item||
    !request.sources.includes('craft')&&craftedCount!==0||
    !request.sources.includes('drops')&&storedCount!==null&&craftedCount!==null&&storedCount>craftedCount||
    !request.sources.includes('inventory')&&consumedCount!==null&&storedCount!==null&&consumedCount>storedCount||
    request.strictQuantity&&request.sources.includes('drops')&&storedCount!==0||
    request.fixedPosition&&!request.sources.includes('craft')&&unit!=='hunger'&&sentToServer))return false;
  if(craftedCount!==null&&(craftedCount>(request?.maxBatches??maxFoodBatches)||craftedCount>0&&item!=='minecraft:bread')||
    !sentToServer&&(confirmedCount||consumedCount||craftedCount)||consumedCount!==null&&
    (confirmedCount>consumedCount||consumedCount>confirmedCount+1))return false;
  if(unit==='hunger'){
    if(requestedCount>20||confirmedCount>20||confirmedCount&&foodBefore===null||
      consumedCount===null&&finalCount!==null||foodBefore!==null&&foodBefore>=requestedCount&&
        (confirmedCount||storedCount||sentToServer))return false;
  }else if(foodBefore!==null||foodAfter!==null||confirmedCount||consumedCount!==0)return false;
  if(storedCount!==null&&finalCount!==null&&consumedCount!==null&&storedCount>finalCount+consumedCount)return false;
  const expected=totals(unit,requestedCount,data);
  if(extraCount!==expected.extraCount||remainingCount!==expected.remainingCount)return false;
  if(unit==='reserve'&&finalCount!==null&&storedCount&&finalCount-storedCount>=requestedCount)return false;
  if(outcome==='achieved')return message===null&&remainingCount===0&&finalCount!==null&&
    consumedCount===confirmedCount&&storedCount!==null&&craftedCount!==null&&craftedCount<=storedCount&&
    (unit!=='hunger'||foodBefore!==null&&(foodBefore>=requestedCount||confirmedCount>0));
  if(!message||!known.has(message))return false;
  if(outcome==='unknown')return true;
  if(storedCount===null||craftedCount===null||consumedCount!==confirmedCount)return false;
  return outcome===(sentToServer||storedCount||craftedCount||consumedCount?'partial':'unmet');
}
