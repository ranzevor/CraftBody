import { possibleReach } from './container-contents.js';

/** @typedef {Readonly<{item:string,count:number,likeSlot?:number}>|null} GridCell */
/** @typedef {Readonly<{x:number,y:number,z:number,slots:Readonly<Record<string,boolean>>,grid?:readonly GridCell[],fixedPosition?:boolean,workstation?:'crafter'}>} CrafterRequest */
/** @typedef {import('./arrangement.js').ArrangeData} Data */
/** @typedef {keyof typeof reasons} Reason */

export const crafterSlotsSchema={type:'object',minProperties:1,maxProperties:9,
  propertyNames:{pattern:'^[0-8]$'},additionalProperties:{type:'boolean'}};

const item={type:'string',minLength:1,maxLength:200,pattern:'^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$'};
export const crafterGridSchema={type:'array',minItems:9,maxItems:9,items:{
  type:['object','null'],properties:{item,count:{type:'integer',minimum:1,maximum:99},
    likeSlot:{type:'integer',minimum:0,maximum:44}},required:['item','count'],additionalProperties:false
}};
export const disabledSlotsSchema={type:'array',items:{type:'integer',minimum:0,maximum:8},uniqueItems:true,maxItems:9};
export const crafterModes=[
  {properties:{slots:true,grid:false,disabledSlots:false},required:['slots']},
  {properties:{slots:false},anyOf:[{properties:{grid:true},required:['grid']},{properties:{disabledSlots:true},required:['disabledSlots']}]}
];

/** @param {Record<string,any>} input */
export function validCrafterMode({slots,grid,disabledSlots}){
  if(slots!==undefined)return grid===undefined&&disabledSlots===undefined&&validCrafterSlots(slots);
  if(disabledSlots!==undefined&&(!Array.isArray(disabledSlots)||disabledSlots.length>9||
    new Set(disabledSlots).size!==disabledSlots.length||disabledSlots.some(i=>!Number.isInteger(i)||i<0||i>8)))return false;
  if(grid===undefined)return disabledSlots!==undefined;
  if(!Array.isArray(grid)||grid.length!==9)return false;
  for(const [i,cell] of grid.entries()){
    if(cell===null)continue;
    if(disabledSlots?.includes(i)||typeof cell!=='object'||Array.isArray(cell)||
      Object.keys(cell).some(key=>!['item','count','likeSlot'].includes(key))||
      typeof cell.item!=='string'||cell.item.length>item.maxLength||!new RegExp(item.pattern,'u').test(cell.item)||
      !Number.isInteger(cell.count)||cell.count<1||cell.count>99||
      cell.likeSlot!==undefined&&(!Number.isInteger(cell.likeSlot)||cell.likeSlot<0||cell.likeSlot>44))return false;
  }
  return true;
}

/** 开关补丁只锁定显式格。给出完整停用清单时，其他格均启用。只给布局时自动启用需放料的格。
 * @param {Record<string,any>} args @returns {CrafterRequest} */
export function crafterRequest(args){
  const {x,y,z,grid,disabledSlots}=args;
  const slots=args.slots??Object.freeze(Object.fromEntries(Array.from({length:9},(_,i)=>i)
    .filter(i=>disabledSlots!==undefined||grid[i]!==null).map(i=>[i,!disabledSlots?.includes(i)])));
  return Object.freeze({x,y,z,slots,...(grid?{grid}:{}),fixedPosition:args.fixedPosition===true});
}

/** 格号按菜单从左上到右下排列，true 表示允许放入物品。 @param {unknown} slots */
export function validCrafterSlots(slots){
  if(!slots||typeof slots!=='object'||Array.isArray(slots))return false;
  const entries=Object.entries(slots);
  return entries.length>0&&entries.length<=9&&entries.every(([index,value])=>/^[0-8]$/.test(index)&&typeof value==='boolean');
}

const reasons=Object.freeze({
  windowChanged:'自动合成器或窗口已改变，请重新查看。',
  inventoryUnavailable:'未取得完整的自动合成器菜单或槽位状态。',
  cursorOccupied:'请先归还光标上的物品。',
  invalidSlots:'要停用的槽位内已有物品，请先移出。',
  itemStackUnavailable:'部分原料槽尚未完整同步。',
  inventoryChanged:'原料、开关或供电状态已改变，请重新查看。',
  quantityMismatch:'现有背包和合成器内的原料不足，请核对九格的总用量。',
  capacityExceeded:'目标堆叠或回收空间不足，请调整数量并留出背包空间。',
  ambiguousItem:'同名原料存在不同组件，请用 likeSlot 指定本次窗口的样本格。',
  itemMismatch:'样本槽和目标物品不符，请核对合成器或背包里的原料。',
  unsupportedItem:'该物品不能用普通拾取方式布料。',
  transferFailed:'原料未能按布局转移，请重新读取九格和背包。',
  invalidLayout:'自动合成器正被供电或正在合成，请等它恢复空闲。',
  modeUnsupported:'请在生存模式下配置自动合成器。',
  controlUnavailable:'暂时无法操作自动合成器，请检查站位和手部状态。',
  expired:'配置已到期，请查看原操作和当前槽位。',
  cancelled:'配置已中断，请查看已经调整的槽位。',
  unconfirmed:'合成器原料或开关变化尚未确认，请先查询原操作。'
});

/** @param {Data} data @param {CrafterRequest} request @param {string} outcome */
export function validCrafterResult(data,request,outcome){
  const keys=request.grid?Array.from({length:9},(_,i)=>i):Object.keys(request.slots).map(Number);
  const {requestedSlots,matchedSlots,changedSlots,remainingSlots,reason,sentToServer,access}=data;
  if(data.approach?.arrived&&(!data.approach.position||!possibleReach(data.approach.position,request)))return false;
  if(!access||requestedSlots!==keys.length||reason!==null&&!Object.hasOwn(reasons,reason)||
     !Array.isArray(changedSlots)||changedSlots.some(slot=>!keys.includes(slot))||
     changedSlots.length>0&&sentToServer===false||remainingSlots?.some(slot=>!keys.includes(slot)||!request.grid&&changedSlots.includes(slot))||
     (matchedSlots===null)!==(remainingSlots===null)||matchedSlots!==null&&remainingSlots!==null&&
       (matchedSlots+remainingSlots.length!==requestedSlots||!request.grid&&matchedSlots<changedSlots.length))return false;
  if((access==='not_sent'||access==='occluded'||access==='out_of_reach')&&(matchedSlots!==null||sentToServer!==false))return false;
  if((sentToServer===null||access==='unconfirmed'||reason==='unconfirmed')&&outcome!=='unknown')return false;
  if(reason===null&&(matchedSlots!==requestedSlots||!['closed','open','changed','unconfirmed'].includes(access)))return false;
  if(outcome==='achieved')return matchedSlots===requestedSlots&&reason===null&&access==='closed'&&
    sentToServer===(changedSlots.length>0);
  return (reason!==null||access!=='closed')&&(outcome!=='unmet'||sentToServer===false);
}

/** @param {Data} data @param {CrafterRequest} request */
export function crafterMessage(data,request){
  if(data.reason!==null)return reasons[/** @type {Reason} */(data.reason)];
  if(data.access!=='closed'||data.requestedSlots!==data.matchedSlots)return '自动合成器访问已改变，请重新查看。';
  if(request.grid)return '自动合成器的九格原料和指定开关已确认。';
  const slots=Object.keys(request.slots);
  const enabled=slots.filter(id=>request.slots[id]),disabled=slots.filter(id=>!request.slots[id]);
  return '自动合成器已确认'+[enabled.length?'启用 '+enabled.join('、'):'',disabled.length?'停用 '+disabled.join('、'):''].filter(Boolean).join('，')+'。';
}
