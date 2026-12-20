/** @typedef {Readonly<{slot:number,count:number,item?:string,likeSlot?:number}>} ArrangementTarget */
/** @typedef {Readonly<{layout:readonly ArrangementTarget[],windowRef?:string,container?:import('./kernel.js').Position,fixedPosition?:boolean}>} ArrangeRequest */
export const containerAccess=Object.freeze(/** @type {const} */(['not_sent','occluded','out_of_reach','unconfirmed','open','closed','changed']));
/** @typedef {typeof containerAccess[number]} ContainerAccess */
/** @typedef {keyof typeof messages} ArrangeReason */
/** @typedef {Readonly<{requestedSlots:number,matchedSlots:number|null,remainingSlots:readonly number[]|null,
 * changedSlots:readonly number[]|null,sentToServer:boolean|null,reason:ArrangeReason|null,message:string|null,
 * access?:ContainerAccess,approach?:Readonly<{arrived:boolean,position:import('./kernel.js').Position|null,sentToServer:boolean,message:string|null}>}>} ArrangeData */

const slot={type:'integer',minimum:0,maximum:32766};
const item={type:'string',minLength:1,maxLength:200,pattern:'^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$'};
export const arrangementLayoutSchema={
  type:'array',minItems:1,maxItems:90,uniqueItems:true,
  items:{oneOf:[
    {type:'object',properties:{slot,count:{const:0}},required:['slot','count'],additionalProperties:false},
    {type:'object',properties:{slot,item,count:{type:'integer',minimum:1,maximum:99},likeSlot:slot},
      required:['slot','count','item'],additionalProperties:false}
  ]}
};

/** 目标集合同时限定可动用的物品。样本指向排列前的物品，不能借此扩大槽位范围。
 * @param {unknown} value @returns {value is readonly ArrangementTarget[]} */
export function validateArrangementLayout(value){
  if(!Array.isArray(value)||value.length<1||value.length>90)return false;
  const slots=new Set();
  for(const target of value){
    if(!target||typeof target!=='object'||Array.isArray(target)||!Object.hasOwn(target,'slot')||!Object.hasOwn(target,'count')||
      !Number.isInteger(target.slot)||target.slot<0||target.slot>32766||slots.has(target.slot)||
      !Number.isInteger(target.count)||target.count<0||target.count>99)return false;
    slots.add(target.slot);
    if(target.count===0){
      if(Object.keys(target).length!==2)return false;
    }else if(!Object.hasOwn(target,'item')||typeof target.item!=='string'||target.item.length>item.maxLength||
      !itemPattern.test(target.item)||Object.keys(target).some(k=>!['slot','count','item','likeSlot'].includes(k)))return false;
  }
  return value.every(target=>!Object.hasOwn(target,'likeSlot')||slots.has(target.likeSlot));
}
const itemPattern=new RegExp(item.pattern);

const messages=Object.freeze({
  invalidLayout:'请给出每个目标槽的物品和数量，空槽填零。',
  windowChanged:'窗口已变化，请重新查看背包或当前容器。',
  inventoryUnavailable:'库存尚未同步，请先查询当前背包或窗口。',
  cursorOccupied:'光标持有物品，请先放回库存。',
  invalidSlots:'请选择背包或当前存储窗口内可排列的槽位。',
  itemStackUnavailable:'所选槽位的物品组件尚未完整同步。',
  unsupportedItem:'该物品不能按普通存储槽规则移动，请调整目标布局。',
  ambiguousItem:'同名物品有不同组件，请用 likeSlot 指明对应样本槽。',
  itemMismatch:'目标物品与样本槽不匹配，请核对物品和组件。',
  quantityMismatch:'所选槽位的物品总量与目标数量不符，请核对每种物品的数量。',
  capacityExceeded:'目标数量超过物品的堆叠上限，请分到多个槽位。',
  inventoryChanged:'排列期间库存已变化，请重新核对所选槽位。',
  controlUnavailable:'当前未能取得手部和窗口控制，请检查角色状态。',
  modeUnsupported:'请在生存模式且手部空闲时排列物品。',
  expired:'排列已到期限，请查看原操作和当前库存。',
  cancelled:'排列已中断，请查看已完成的槽位。',
  unconfirmed:'库存变化尚未确认，请查询原操作和当前库存。',
  transferFailed:'物品未按目标转移，请核对所选槽位。'
});
export const arrangementReasons=Object.freeze(Object.keys(messages));

/** @param {ArrangeReason|null} reason */
export function arrangementMessage(reason){return reason===null?null:messages[reason];}
