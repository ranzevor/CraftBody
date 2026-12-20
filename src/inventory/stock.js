import { stockId, validateStock } from '../contracts/stock.js';
import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem } from './inventoryItem.js';
import { isStorageLayout, ordinarySlot } from './inventoryTransactions.js';

/** @typedef {import('../contracts/stock.js').StockRequest} Request */
/** @typedef {import('../contracts/stock.js').StockProgress} Progress */
/** @typedef {import('../contracts/arrangement.js').ArrangeReason} Reason */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} State */
/** @typedef {import('./arrangement.js').ArrangementStep & Readonly<{index:number,kind:'transfer'}>} StockStep */
/** @typedef {{ok:false,reason:Reason}|{ok:true,targets:ReadonlyMap<number,State>,steps:readonly StockStep[],items:readonly Progress[]}} StockPlan */
/** @typedef {{slot:number,stack:Stack|null,count:number}} Cell */

/** 使用窗口实际槽号。马匹的前两个装备槽不在默认储物范围内。
 * @param {Pick<Request,'playerSlots'|'containerSlots'>} input @param {number} offset @param {number} [start] */
export function stockSlots(input,offset,start=0){
  const playerSlots=input.playerSlots??Array.from({length:36},(_,i)=>offset+i);
  const containerSlots=input.containerSlots??Array.from({length:offset-start},(_,i)=>start+i);
  return {playerSlots,containerSlots};
}

/** @param {Stack} stack */
const capacity=stack=>Math.min(99,inventoryMaxStackSize(stack));
/** @param {Cell[]} cells */
const total=cells=>cells.reduce((sum,cell)=>sum+cell.count,0);

/** 先补相同组件的非满格，再占空格。每步都能用一次有明确件数的普通转移执行。
 * @param {Cell[]} sources @param {Cell[]} targets @param {Stack} item @param {number} amount
 * @param {number} index @param {StockStep[]} steps */
function transfer(sources,targets,item,amount,index,steps){
  const limit=capacity(item);
  let next=0,left=amount;
  for(const to of targets){
    while(left&&to.count<limit&&next<sources.length){
      const from=sources[next],count=Math.min(from.count,limit-to.count,left);
      steps.push(Object.freeze({kind:'transfer',from:from.slot,to:to.slot,count,index}));
      to.stack??=from.stack;
      to.count+=count;left-=count;from.count-=count;
      if(!from.count){from.stack=null;next++;}
    }
    if(!left||next===sources.length)break;
  }
  return amount-left;
}

/** 保留量和补给量都按参与的玩家槽统计。计划只能分配双方实际持有的物品和真实容量。
 * @param {Request} input @param {Snapshot} before @returns {StockPlan} */
export function planStock(input,before){
  if(!validateStock(input))return {ok:false,reason:'invalidLayout'};
  const {layout,windowRef}=before;
  if(!windowRef||windowRef!==input.windowRef||before.windowId===0||layout.kind==='player')return {ok:false,reason:'windowChanged'};
  const offset=layout.playerSlotOffset,start=layout.kind==='horse'?2:0;
  if(!isStorageLayout(layout)||offset===null||offset<=start||offset>54||offset!==layout.containerSlots||
    layout.slotCount!==offset+36||before.slots.length!==layout.slotCount)return {ok:false,reason:'invalidSlots'};
  const {playerSlots,containerSlots}=stockSlots(input,offset,start);
  if(playerSlots.some(i=>i<offset||!ordinarySlot(before,i))||containerSlots.some(i=>i>=offset||!ordinarySlot(before,i)))
    return {ok:false,reason:'invalidSlots'};
  if(before.lastFullSequence===null||before.stateId===null)return {ok:false,reason:'inventoryUnavailable'};
  if(!before.cursor||before.cursor.kind==='unresolved')return {ok:false,reason:'itemStackUnavailable'};
  if(before.cursor.kind!=='empty')return {ok:false,reason:'cursorOccupied'};

  const organize=input.kind==='organize',box=layout.type==='minecraft:shulker_box';
  /** @type {Map<number,Cell>} */const cells=new Map();
  /** @type {StockStep[]} */const steps=[];
  /** @type {Progress[]} */const items=[];
  try{
    for(const slot of [...playerSlots,...containerSlots]){
      const {stack,count}=inventoryStackState(before.slots[slot]);
      if(stack&&count>capacity(stack))return {ok:false,reason:'capacityExceeded'};
      if(box&&slot<offset&&stack?.id.endsWith('shulker_box'))return {ok:false,reason:'unsupportedItem'};
      cells.set(slot,{slot,stack,count});
    }
    for(const [index,row] of input.stock.entries()){
      const item=stockId(row.item),requestedCount=row.count;
      /** @type {Stack|null} */let sample=null;
      if(row.likeSlot!==undefined){
        if(!cells.has(row.likeSlot))return {ok:false,reason:'invalidSlots'};
        sample=inventoryStackState(before.slots[row.likeSlot]).stack;
        if(sample?.id!==item)return {ok:false,reason:'itemMismatch'};
      }
      /** @type {Cell[]} */const player=[];
      /** @type {Cell[]} */const container=[];
      /** @type {Cell[]} */const empty=[];
      for(const cell of cells.values()){
        const inBag=cell.slot>=offset;
        if(!cell.stack){if(inBag!==organize)empty.push(cell);continue;}
        if(cell.stack.id!==item)continue;
        sample??=cell.stack;
        if(!sameInventoryItem(sample,cell.stack)){
          if(row.likeSlot===undefined)return {ok:false,reason:'ambiguousItem'};
          continue;
        }
        (inBag?player:container).push(cell);
      }
      const carried=total(player),stored=total(container);
      const remainingCount=organize?Math.abs(carried-requestedCount):Math.max(0,requestedCount-carried);
      const missingCount=Math.max(0,requestedCount-carried-(organize?0:stored));
      const amount=remainingCount-missingCount;
      if(amount&&(item==='minecraft:bundle'||organize&&box&&item.endsWith('shulker_box')))return {ok:false,reason:'unsupportedItem'};
      const plannedCount=amount&&sample?transfer(organize?player:container,[...(organize?container:player),...empty],sample,amount,index,steps):0;
      items.push(Object.freeze({index,item,requestedCount,plannedCount,movedCount:0,missingCount,remainingCount}));
    }
  }catch{return {ok:false,reason:'itemStackUnavailable'};}
  /** @type {Map<number,State>} */const targets=new Map();
  for(const {slot,stack,count} of cells.values()){
    const value=stack&&stack.count!==count?Object.freeze({...stack,count}):stack;
    targets.set(slot,Object.freeze({stack:value,count}));
  }
  return {ok:true,targets,steps:Object.freeze(steps),items:Object.freeze(items)};
}
