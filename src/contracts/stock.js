import { arrangementMessage } from './arrangement.js';

/** @typedef {import('./arrangement.js').ArrangeReason} Reason */
/** @typedef {Readonly<{item:string,count:number,likeSlot?:number}>} StockRule */
/** @typedef {Readonly<{kind:'organize'|'restock',stock:readonly StockRule[],windowRef?:string,
 * container?:import('./kernel.js').Position,fixedPosition?:boolean,
 * playerSlots?:readonly number[],containerSlots?:readonly number[]}>} StockRequest */
/** @typedef {Readonly<{index:number,item:string,requestedCount:number,plannedCount:number|null,movedCount:number|null,
 * missingCount:number|null,remainingCount:number|null}>} StockProgress */
/** @typedef {Readonly<Pick<import('./arrangement.js').ArrangeData,'sentToServer'|'reason'|'message'|'access'|'approach'>&
 * {items:readonly StockProgress[]}>} StockData */

const slot={type:'integer',minimum:0,maximum:89};
const item={type:'string',minLength:1,maxLength:200,pattern:'^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$'};
const pattern=new RegExp(item.pattern,'u');
export const playerSlots={type:'array',minItems:1,maxItems:36,uniqueItems:true,items:slot};
export const containerSlots={...playerSlots,maxItems:54};
export const stockList={type:'array',minItems:1,maxItems:36,uniqueItems:true,
  items:{type:'object',properties:{item,count:{type:'integer',minimum:0,maximum:3564},likeSlot:slot},
    required:['item','count'],additionalProperties:false}};
export const refillList={...stockList,items:{...stockList.items,properties:{
  ...stockList.items.properties,count:{...stockList.items.properties.count,minimum:1}
}}};

/** @param {unknown} input @param {number} max @returns {input is number[]|undefined} */
function slots(input,max){
  return input===undefined||Array.isArray(input)&&input.length>=1&&input.length<=max&&
    input.every(i=>Number.isInteger(i)&&i>=0&&i<90)&&new Set(input).size===input.length;
}

/** @param {string} item */
export function stockId(item){return item.includes(':')?item:'minecraft:'+item;}

/** @param {unknown} input @returns {input is StockRequest} */
export function validateStock(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return false;
  const {kind,stock,playerSlots:player,containerSlots:box,container,windowRef,fixedPosition}=/** @type {StockRequest} */(input);
  if((kind!=='organize'&&kind!=='restock')||!Array.isArray(stock)||stock.length<1||stock.length>36)return false;
  if(!slots(player,36)||!slots(box,54)||player?.some(i=>box?.includes(i)))return false;
  if(container!==undefined){
    if(!container||windowRef!==undefined||fixedPosition!==undefined&&typeof fixedPosition!=='boolean'||
      ![container.x,container.y,container.z].every(Number.isInteger)||
      container.x< -30000000||container.x>=30000000||container.z< -30000000||container.z>=30000000||
      container.y< -2048||container.y>2047)return false;
  }else if(typeof windowRef!=='string'||!windowRef.length||[...windowRef].length>200||fixedPosition!==undefined)return false;
  const names=new Set();
  for(const row of stock){
    if(!row||typeof row!=='object'||Array.isArray(row)||!Object.hasOwn(row,'item')||!Object.hasOwn(row,'count')||
      Object.keys(row).some(key=>!['item','count','likeSlot'].includes(key))||
      typeof row.item!=='string'||!pattern.test(row.item)||row.item.length>200||
      !Number.isInteger(row.count)||row.count<(kind==='organize'?0:1)||row.count>3564)return false;
    const {likeSlot}=row;
    if(Object.hasOwn(row,'likeSlot')&&(!Number.isInteger(likeSlot)||likeSlot<0||likeSlot>=90||
      player&&box&&!player.includes(likeSlot)&&!box.includes(likeSlot)))return false;
    const name=stockId(row.item);
    if(names.has(name))return false;
    names.add(name);
  }
  return true;
}

/** @param {Reason|null} reason */
export function stockMessage(reason){
  if(reason==='invalidLayout')return '请核对物品清单、目标数量和所选储物槽。';
  if(reason==='quantityMismatch')return '物品数量不足，请查看各项缺货件数。';
  if(reason==='capacityExceeded')return '可用槽位空间不足，部分物品未能转移。';
  if(reason==='invalidSlots')return '请选择当前容器的储物槽和同一窗口内的背包槽。';
  if(reason==='modeUnsupported')return '请在生存模式且手部空闲时整理或补货。';
  if(reason==='inventoryChanged')return '参与存取的物品已改变，请重新查看容器和背包。';
  if(reason==='expired')return '存取期限已到，请查看原操作的转移进度。';
  if(reason==='cancelled')return '存取已中断，请查看各项已转移件数。';
  return arrangementMessage(reason);
}

/** @param {StockRequest} input @param {Reason} reason @returns {StockData} */
export function unavailableStock(input,reason){
  return {items:input.stock.map(({item,count},index)=>({index,item:stockId(item),requestedCount:count,plannedCount:null,
    movedCount:0,missingCount:null,remainingCount:null})),sentToServer:false,reason,message:stockMessage(reason)};
}

/** @param {StockData} data
 * @param {StockRequest} input @param {string} outcome */
export function matchesStock(data,input,outcome){
  if(!Array.isArray(data.items)||data.items.length!==input.stock.length)return false;
  let missing=false,pending=false,moved=false,uncertain=false;
  let beforeSlots=0,afterSlots=0,boxSlots=0;
  const restock=input.kind==='restock';
  const playerCount=input.playerSlots?.length??36;
  // 每种物品至少单独占用相应格数。投影层不假定容器类型或玩家未提交的组件。
  /** @param {number} value */const needed=value=>Math.ceil(value/99);
  for(const [index,rule] of input.stock.entries()){
    const row=data.items[index];
    if(!row||row.index!==index||row.item!==stockId(rule.item)||row.requestedCount!==rule.count)return false;
    const {requestedCount:goal,plannedCount:plan,movedCount:done,missingCount:lack,remainingCount:left}=row;
    if(plan===null){
      if(done!==0||lack!==null||left!==null||data.sentToServer!==false||outcome==='achieved')return false;
      continue;
    }
    if(lack===null||lack>goal)return false;
    missing||=lack>0;
    if(input.kind==='restock'?plan+lack>goal:plan+goal>3564||lack>0&&plan>0)return false;
    if(done===null||left===null){
      if(uncertain||outcome!=='unknown'||data.sentToServer===false||done!==null||left!==null||!plan)return false;
      uncertain=true;
      boxSlots+=needed(plan);
      if(restock)afterSlots+=needed(plan);
      else beforeSlots+=needed(goal+plan);
      continue;
    }
    if(done>plan||left<lack||left+done<plan+lack)return false;
    if(input.kind==='restock'?left+done>goal:lack?left!==lack:left+done+goal>3564)return false;
    const initial=restock?goal-left-done:lack?goal-lack:goal+left+done;
    beforeSlots+=needed(initial);
    afterSlots+=needed(initial+(restock?plan:-plan));
    boxSlots+=needed(restock?left+done-lack:plan);
    pending||=left>0;moved||=done>0;
  }
  if(beforeSlots>playerCount||afterSlots>playerCount||boxSlots>(input.containerSlots?.length??54))return false;
  return !(moved&&data.sentToServer!==true||data.reason==='quantityMismatch'&&!missing||
    outcome==='achieved'&&(pending||data.reason!==null||data.sentToServer===null));
}
