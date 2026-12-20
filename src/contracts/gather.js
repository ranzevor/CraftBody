import { createActionResult } from './action-result.js';
import { isBlockScanRequest, scanName } from './block-scan.js';
import { noPickup,noProcessing } from './pickup.js';

/** @typedef {Readonly<{unit:'gain'|'stock',item:string,blocks:readonly string[],count:number,maxBlocks:number,
 * radius:number,center?:import('./kernel.js').Position,likeSlot?:number,tool?:string,toolSlot?:number,
 * fixedPosition:boolean,strictQuantity:boolean}>} GatherRequest */
/** @typedef {Readonly<{confirmedCount:number,storedCount:number|null,finalCount:number|null,sentToServer:boolean}>} GatherProgress */
/** @typedef {Readonly<GatherProgress & Omit<import('./pickup.js').PickupData,'unit'> & {unit:GatherRequest['unit']}>} GatherData */
/** @typedef {keyof typeof messages} GatherReason */

export const gatherLimit=32;
const messages=Object.freeze({
  unavailable:'角色或采集范围尚未同步，请查看角色和方块。',
  changed:'原目标、窗口或角色已变化，请重新观察采集区。',
  strict:'挖掘掉落和自然拾取可能超过指定数量，请改用至少取得的数量。',
  components:'物品样本不存在、已变化或与预期掉落不符，请查看指定槽位。',
  source:'这些方块没有已支持的目标掉落，请检查允许挖掘的方块和目标物品。',
  equipment:'请准备适合该方块的工具，或检查指定的工具和槽位。',
  restore:'工具或原主手状态尚未确认，请先核对装备和快捷栏。',
  space:'背包没有足够空间，请先整理物品。',
  exhausted:'范围内没有更多符合条件的可见方块，请观察目标区域。',
  protected:'只采集可安全移除的方块，请检查脚下、上方和相邻的地形。',
  unreachable:'未能接近采集目标，请检查距离、站位和路径。',
  limit:'已达到本批挖掘上限，请查看剩余数量。',
  missing:'方块已移除，尚未看到对应的可拾取掉落物。',
  uncollected:'方块已移除，未能拾取全部目标掉落，请查看现场和背包。',
  stopped:'采集已停止，请查看已确认的移除和所得。',
  unconfirmed:'无法核实全部挖掘或拾取结果，请先查看现场和背包。',
  cleanup:'采集收尾尚未确认，请先核对位置、装备和背包。'
});
const known=/** @type {ReadonlySet<string>} */(new Set(Object.values(messages)));

/** 通用参数类型和上下限由玩家入口核对。区域中心要么省略，要么三轴齐全。
 * @param {Record<string,any>} args */
export function validGather(args){
  if(args.count!==undefined&&args.targetCount!==undefined)return false;
  const {x,y,z}=args,center=[x,y,z].every(n=>n===undefined)?{x:0,y:0,z:0}:{x,y,z};
  return isBlockScanRequest({...center,shape:'sphere',radius:args.radius??0,names:args.blocks});
}

/** @param {Record<string,any>} args @returns {GatherRequest} */
export function gatherRequest(args){
  return Object.freeze({unit:args.targetCount===undefined?'gain':'stock',count:args.targetCount??args.count??1,
    item:scanName(args.item),blocks:Object.freeze(args.blocks.map(scanName)),maxBlocks:args.maxBlocks??gatherLimit,
    radius:args.radius??(args.x===undefined?4:0),
    ...(args.x===undefined?{}:{center:Object.freeze({x:args.x,y:args.y,z:args.z})}),
    ...(args.likeSlot===undefined?{}:{likeSlot:args.likeSlot}),...(args.tool===undefined?{}:{tool:scanName(args.tool)}),
    ...(args.toolSlot===undefined?{}:{toolSlot:args.toolSlot}),
    fixedPosition:args.fixedPosition===true,strictQuantity:args.strictQuantity===true});
}

/** 库存目标包括原有物品。只有本次实际新增的部分才可能是超额所得。
 * @param {GatherRequest['unit']} unit @param {number} count @param {GatherProgress} progress */
function quantities(unit,count,{storedCount,finalCount}){
  const amount=unit==='gain'?storedCount:finalCount;
  return {
    remainingCount:amount===null?null:Math.max(0,count-amount),
    extraCount:amount===null||storedCount===null?null:Math.min(storedCount,Math.max(0,amount-count))
  };
}

export const noGather=Object.freeze({confirmedCount:0,storedCount:0,finalCount:null,sentToServer:false});
/** @param {GatherRequest} input @param {GatherReason|null} reason @param {GatherProgress} [progress] @param {boolean} [uncertain] */
export function gatherResult(input,reason,progress=noGather,uncertain=false){
  const {unit,count:requestedCount}=input,counts=quantities(unit,requestedCount,progress);
  const done=!uncertain&&reason===null&&counts.remainingCount===0&&progress.storedCount!==null&&progress.finalCount!==null;
  const outcome=done?'achieved':uncertain||!reason?'unknown':progress.sentToServer||progress.confirmedCount?'partial':'unmet';
  const data={...noPickup,...noProcessing,item:input.item,...progress,...counts,unit,requestedCount,message:done?null:messages[reason??'unconfirmed']};
  const receipt=createActionResult(outcome,data,cleanup=>{
    if(cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)return receipt;
    return createActionResult('unknown',{...data,message:messages.cleanup});
  });
  return receipt;
}

/** @param {GatherData} data @param {string} outcome @param {GatherRequest} [request] */
export function matchesGather(data,outcome,request){
  if(!data)return false;
  const {unit,requestedCount,confirmedCount,storedCount,finalCount,remainingCount,extraCount,sentToServer,message}=data;
  if(typeof data.item!=='string'||request&&request.item!==data.item||data.foodBefore!==null||data.foodAfter!==null||
    data.consumedCount!==null||data.craftedCount!==null)return false;
  if((unit!=='gain'&&unit!=='stock')||requestedCount<1||confirmedCount>(request?.maxBlocks??gatherLimit)||
    request&&(unit!==request.unit||requestedCount!==request.count||request.strictQuantity&&
      (outcome!=='unmet'||message!==messages.strict||sentToServer||confirmedCount||storedCount!==0||finalCount!==null)))return false;
  if(data.levelBefore!==null||data.levelAfter!==null||data.xpBefore!==null||data.xpAfter!==null||data.repairedCount!==null||
    confirmedCount&&!sentToServer||storedCount!==null&&(storedCount>confirmedCount||finalCount!==null&&storedCount>finalCount))return false;
  const expected=quantities(unit,requestedCount,data);
  if(remainingCount!==expected.remainingCount||extraCount!==expected.extraCount)return false;
  if(outcome==='achieved')return message===null&&remainingCount===0&&storedCount!==null&&finalCount!==null&&
    (confirmedCount>0&&storedCount>0||unit==='stock'&&!confirmedCount&&!sentToServer);
  if(!message||!known.has(message))return false;
  if(outcome==='unknown')return true;
  return storedCount!==null&&remainingCount!==0&&outcome===(sentToServer?'partial':'unmet');
}
