import { inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';

/** @typedef {Pick<import('../contracts/inventory-window.js').WindowState,'layout'|'slots'|'windowId'|'stateId'|'lastFullSequence'>} View */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} State */

/** @param {View} view */
export function merchantWindow(view){
  return view.windowId>0&&view.layout.type==='minecraft:merchant'&&view.layout.kind==='menu'&&
    view.layout.containerSlots===3&&view.layout.playerSlotOffset===3&&view.layout.slotCount===39&&view.slots.length===39&&
    view.lastFullSequence!==null&&view.stateId!==null;
}

/** @param {View} view @param {number} index */
function fromWindow(view,index){
  const cell=view.slots[index],source=cell?.source;
  if(!merchantWindow(view)||view.lastFullSequence===null||!source||source.windowId!==view.windowId||source.slot!==index||
    !(source.kind==='windowItems'&&source.sequence===view.lastFullSequence||
      source.kind==='setSlot'&&source.sequence>view.lastFullSequence))return null;
  return cell;
}

/** @param {View} view @param {number} slot */
export function currentPayment(view,slot){
  return slot===0||slot===1?fromWindow(view,slot):null;
}

/** @param {Snapshot} before @param {Snapshot} now */
export function sameMerchantWindow(before,now){
  return merchantWindow(now)&&before.scope===now.scope&&!!before.windowRef&&before.windowRef===now.windowRef&&
    now.windowId===before.windowId&&now.generation===before.generation;
}

/** @param {Snapshot} view @param {number} index */
export function menuStack(view,index){
  return inventoryStackState(fromWindow(view,index));
}

/** @param {State} a @param {State} b */
export function sameGoods(a,b){
  return sameInventoryItem(a.stack,b.stack)&&!a.stack?.patch?.length&&!b.stack?.patch?.length;
}

/** 每个付款格只允许原值或本次扣款后的终值。连续购买时，成品预览可保持不变且不产生新包。
 * @param {Snapshot} before @param {readonly State[]} costs @param {State} output @param {number} remaining */
export function tradeTransition(before,costs,output,remaining){
  const initial=costs.map((_,i)=>menuStack(before,i));
  const expected=initial.map(({stack,count},i)=>count===costs[i].count?{stack:null,count:0}:{stack,count:count-costs[i].count});
  const preview=remaining>1&&expected.every((v,i)=>v.count>=costs[i].count)?output:{stack:null,count:0};
  const left=[...initial,output,{stack:null,count:0}],right=[...expected,preview,output];
  const advanced=new Set();
  let valid=true;
  /** @param {Snapshot} state */
  function check(state){
    if(!valid||!sameMerchantWindow(before,state))return valid=false;
    try{
      for(let i=3;i<39;i++){
        if(before.slots[i]!==state.slots[i]&&!sameInventoryStackState(inventoryStackState(before.slots[i]),
          inventoryStackState(state.slots[i])))return valid=false;
      }
      for(let i=0;i<=3;i++){
        const now=i===3?inventoryStackState(state.cursor):menuStack(state,i);
        if(sameInventoryStackState(now,right[i])&&sameGoods(now,right[i]))advanced.add(i);
        else if(advanced.has(i)||!sameInventoryStackState(now,left[i])||!sameGoods(now,left[i]))return valid=false;
      }
      return true;
    }catch{return valid=false;}
  }
  /** @param {Snapshot} now @param {number} floor */
  function take(now,floor){
    if(!check(now))return false;
    for(let i=0;i<2;i++)if(costs[i].count&&(currentPayment(now,i)?.source.sequence??0)<=floor)return null;
    if((now.cursor?.source.sequence??0)<=floor||advanced.size!==4)return null;
    return true;
  }
  return {check,take};
}
