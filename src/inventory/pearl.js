import { inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';
import { chooseOrdinaryItem } from './sustainedItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('./sustainedItem.js').SustainedChoice} Choice */
/** @typedef {'waiting'|'consumed'|'changed'} Consumption */

/** @param {{from?:number,hand?:'main'|'off'}} request @param {Snapshot} before @param {Selection} selection
 * @returns {{ok:true,choice:Choice}|{ok:false,reason:string}} */
export function choosePearl({from,hand},before,selection){
  return chooseOrdinaryItem({item:'minecraft:ender_pearl',from,hand},before,selection,16);
}

/** @param {Snapshot} state @param {number} slot */
function playerSource(state,slot){
  const source=state.slots[slot]?.source;
  return !!source&&source.slot===slot&&Number.isSafeInteger(source.sequence)&&source.sequence>0&&
    source.sequence<=state.lastSequence&&state.lastFullSequence!==null&&source.sequence>=state.lastFullSequence&&
    (source.kind==='windowItems'&&source.windowId===0&&source.sequence===state.lastFullSequence||
     source.kind==='setSlot'&&(source.windowId===0||source.windowId===-2));
}

/** 换装后的整份库存是本次投掷的基线。各同组件栈逐格不变且原手少一颗，才确认净消耗。
 * @param {Choice} choice @param {Snapshot} equipped
 * @returns {Readonly<{observe:(snapshot:Snapshot)=>Consumption,canUse:(snapshot:Snapshot)=>boolean}>} */
export function createPearlConsumption(choice,equipped){
  const {before,selection,stack,from,slot,spare,hand}=choice;
  /** @type {Consumption} */let status='waiting';
  let latest=equipped;
  /** @param {Snapshot} state */
  function current(state){
    return state.scope===before.scope&&state.generation===before.generation&&state.windowId===0&&state.windowRef==null&&
      state.layout.kind==='player'&&state.slots.length===46&&state.cursor?.kind==='empty'&&state.stateId!==null&&
      state.lastFullSequence!==null&&Number.isSafeInteger(state.lastSequence)&&playerSource(state,slot);
  }
  /** @param {Snapshot} state @param {number} i */
  function matching(state,i){
    const value=inventoryStackState(state.slots[i]);
    return sameInventoryItem(stack,value.stack)?value.count:0;
  }
  function prepared(){
    if(!current(equipped)||equipped.lastSequence<before.lastSequence||
       (equipped.lastFullSequence??0)<(before.lastFullSequence??0))return false;
    const selected=choosePearl({from,hand},before,selection);
    if(!selected.ok||selected.choice.stack!==stack||selected.choice.slot!==slot||selected.choice.spare!==spare)return false;
    for(let i=9;i<=45;i++){
      // 同组件手持物有暂存格时，原来源格现在放的是原暂存物。
      const origin=i===slot?from:i===from?spare??slot:i===spare?slot:i;
      if(i===slot||i===from||i===spare){
        if(i!==origin&&(!playerSource(equipped,i)||(equipped.slots[i]?.source.sequence??0)<=before.lastSequence))return false;
        if(!sameInventoryStackState(inventoryStackState(before.slots[origin]),inventoryStackState(equipped.slots[i])))return false;
      }else if(matching(before,i)!==matching(equipped,i))return false;
    }
    return true;
  }
  try{if(!prepared())status='changed';}catch{status='changed';}

  /** @param {Snapshot} state @param {boolean} writing @returns {Consumption} */
  function inspect(state,writing){
    if(!current(state)||state.lastSequence<latest.lastSequence||
       (state.lastFullSequence??0)<(latest.lastFullSequence??0))return 'changed';
    const held=state.slots[slot];
    if(!held||writing&&(held!==equipped.slots[slot]||state.cursor!==equipped.cursor)||
       held!==latest.slots[slot]&&held.source.sequence<=latest.lastSequence)return 'changed';
    const actual=inventoryStackState(held),delta=stack.count-actual.count;
    if(actual.stack&&!sameInventoryItem(actual.stack,stack)||delta!==0&&(writing||delta!==1))return 'changed';
    for(let i=9;i<=45;i++){
      if(i===slot||state.slots[i]===equipped.slots[i])continue;
      if(i===from||i===spare){
        if(!sameInventoryStackState(inventoryStackState(equipped.slots[i]),inventoryStackState(state.slots[i])))return 'changed';
      }else if(matching(equipped,i)!==matching(state,i))return 'changed';
    }
    latest=state;
    return delta===1?'consumed':'waiting';
  }

  /** 写前来源改变不能伪装成使用；已确认的消耗也不再由后续归还覆盖。
   * @param {Snapshot} state @param {boolean} writing */
  function check(state,writing){
    if(status==='waiting'){
      try{status=inspect(state,writing);}catch{status='changed';}
    }
    return status;
  }
  return Object.freeze({observe:(/** @type {Snapshot} */ state)=>check(state,false),
    canUse:(/** @type {Snapshot} */ state)=>check(state,true)==='waiting'});
}
