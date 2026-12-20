import { eatingStopReason } from './eating.js';
import { inventoryMaxStackSize, inventoryStackState, sameInventoryStackState } from './inventoryItem.js';
import { pickupInventoryReady, playerSource } from './pickup.js';
import { projectedPlayerSlot, sameHotbarSelection } from './playerInventory.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('./eating.js').FoodPorts} FoodPorts */
/** @typedef {'main'|'off'} Hand */
/** @typedef {Readonly<{before:Snapshot,selection:Selection,slot:number,from:number,hand:Hand,stack:null,spare:number|null}>} EmptyChoice */
/** @typedef {{ok:false,reason:string,unknown:boolean,handStatus?:'changed'|'unknown'}|
 * {ok:true,needsRestore:boolean,restore:(consumed:number,verifiedRemaining?:Stack)=>Promise<string|null>}} Preparation */
/** @typedef {{current:(state:Snapshot)=>boolean,live:(state:Snapshot)=>boolean,conflict:boolean}} Active */

const hotbar=Array.from({length:9},(_,i)=>36+i);
const bag=Array.from({length:27},(_,i)=>9+i);
/** @type {WeakSet<EmptyChoice>} */const issued=new WeakSet();
/** @type {WeakMap<EmptyChoice,Active>} */const prepared=new WeakMap();
/** @param {Snapshot} state @param {number} slot */
const at=(state,slot)=>inventoryStackState(state.slots[slot]);

/** 初始索引只是本地占位值，主动选中相同索引也不能证明原主手。
 * @param {Selection} selection */
function originalMain(selection){
  return (selection.source==='server'||selection.source==='sent')&&selection.selected!==null?36+selection.selected:null;
}

/** 关窗后仍可沿用投影到该玩家格的原始来源。
 * @param {Snapshot} state @param {number} index */
function sourced(state,index){
  const cell=state.slots[index];
  return playerSource(state,index)||!!cell&&cell.source.sequence<=state.lastSequence&&
    cell.source.sequence>(state.lastFullSequence??0)&&projectedPlayerSlot(cell,state.scope,index);
}

/** @param {{hand?:Hand,currentHand?:boolean}} input @param {Snapshot} before @param {Selection} selection
 * @returns {{ok:true,choice:EmptyChoice}|{ok:false,reason:string}} */
export function chooseEmptyHand(input,before,selection){
  if(before.windowId!==0||before.windowRef!=null||before.layout.kind!=='player')return {ok:false,reason:'externalWindowActive'};
  if(before.lastFullSequence===null||before.stateId===null||before.slots.length!==46)return {ok:false,reason:'inventoryUnavailable'};
  if(before.cursor?.kind==='resolved')return {ok:false,reason:'cursorOccupied'};
  if(!pickupInventoryReady(before))return {ok:false,reason:'itemStackUnavailable'};
  if(selection.scope!==before.scope||selection.source==='uncertain'||selection.selected===null||
    !Number.isInteger(selection.selected)||selection.selected<0||selection.selected>8)return {ok:false,reason:'selectionUnknown'};
  const main=originalMain(selection);
  const current=main===null||input.hand==='off'?[]:[main];
  if(input.hand!=='main')current.push(45);
  /** @param {number} slot @param {number|null} [spare] */
  function select(slot,spare=null){
    const hand=/** @type {Hand} */(slot===45?'off':'main');
    const choice=Object.freeze({before,selection,slot,from:slot,hand,stack:null,spare});
    issued.add(choice);
    return {ok:/** @type {const} */(true),choice};
  }
  const vacant=(/** @type {number} */ index)=>sourced(before,index)&&!at(before,index).stack;
  const held=current.find(vacant);
  if(held!==undefined)return select(held);
  if(input.currentHand)return {ok:false,reason:main===null&&input.hand!=='off'?'selectionUnknown':'emptyHandRequired'};
  const alternatives=input.hand==='off'?[]:hotbar.filter(i=>i!==main);
  const free=alternatives.find(vacant);
  if(free!==undefined)return select(free);
  // 主手从快捷栏装回会切槽，因此主手物品仅能暂存到普通背包。副手也可使用空快捷栏。
  let reason='unsupportedItem';
  for(const slot of [...current,...alternatives]){
    const stack=at(before,slot).stack;
    if(!stack||!sourced(before,slot)||stack.id==='minecraft:bundle')continue;
    try{if(stack.count>Math.min(99,inventoryMaxStackSize(stack)))continue;}catch{continue;}
    const spare=bag.find(vacant)??(slot===45?hotbar.find(vacant):undefined);
    if(spare!==undefined)return select(slot,spare);
    reason='noEquipmentStorage';
  }
  return {ok:false,reason};
}

/** 每次临时移出与装回均核对原手和暂存格的独立回包，不向部分堆叠中寄存。
 * @param {EmptyChoice} choice @param {FoodPorts} ports @param {Context} context @param {()=>boolean} [canEquip]
 * @returns {Promise<Preparation>} */
export async function prepareEmptyHand(choice,ports,context,canEquip=()=>true){
  if(!issued.delete(choice))return {ok:false,reason:'equipmentChanged',unknown:false};
  const {before,selection,slot,spare,hand}=choice;
  const original=at(before,slot),main=originalMain(selection);
  const watched=new Set([slot,45]);
  if(main!==null)watched.add(main);
  if(spare!==null)watched.add(spare);
  let active=selection,switched=false,parked=false,closed=false;
  /** @param {Snapshot} state */
  function matches(state){
    if(!pickupInventoryReady(state,before)||state.scope.sessionRef!==context.sessionRef||
       state.scope.epoch!==context.epoch||state.scope.dimensionEpoch!==context.dimensionEpoch||
       !sameHotbarSelection(active,ports.selection()))return false;
    for(const index of watched){
      const origin=parked&&spare!==null?(index===slot?spare:index===spare?slot:index):index;
      if(!sourced(state,index)||!sameInventoryStackState(at(before,origin),at(state,index)))return false;
    }
    return true;
  }
  /** @type {Active} */
  const guard={conflict:false,current:state=>!guard.conflict&&!eatingStopReason(context)&&canEquip()&&matches(state),
    live:state=>{
      const latest=ports.snapshot();
      return pickupInventoryReady(latest,state)&&latest.cursor===state.cursor&&
        [...watched].every(index=>latest.slots[index]===state.slots[index]);
    }};
  const current=()=>guard.current(ports.snapshot());
  /** @param {number} index */
  async function select(index){
    const result=await ports.selectHotbar(index,context,current);
    if(result.status!=='selected')return result.status==='unknown'?'unknown':current()?'selectionUnknown':'equipmentChanged';
    active=ports.selection();
    if(active.scope!==selection.scope||originalMain(active)!==36+index)return 'unknown';
    switched=36+index!==main;
    return null;
  }
  /** @param {boolean} puttingAway */
  async function exchange(puttingAway){
    const start=ports.snapshot();
    if(spare===null||!original.stack||!guard.current(start))return 'equipmentChanged';
    const input={equipmentSlot:hand,item:original.stack.id,...(puttingAway?{to:spare}:{from:spare})};
    const result=await ports.changeEquipment(puttingAway?'unequip':'equip',input,context);
    if(result.outcome!=='achieved')return result.outcome==='unmet'?'equipmentFailed':'unknown';
    parked=puttingAway;
    const after=ports.snapshot();
    return matches(after)&&[slot,spare].every(i=>playerSource(after,i)&&
      (after.slots[i]?.source.sequence??0)>start.lastSequence)?null:'unknown';
  }
  /** @param {number} consumed @param {Stack} [remaining] @returns {Promise<string|null>} */
  async function restore(consumed,remaining){
    if(closed||consumed!==0||remaining!==undefined)return 'restoreFailed';
    closed=true;prepared.delete(choice);
    try{
      if(!current()||parked&&await exchange(false))return 'restoreFailed';
      if(switched){
        if(!current())return 'restoreFailed';
        if(main===null)return 'selectionUnknown';
        if(await select(main-36))return 'restoreFailed';
      }
      return current()?null:'restoreFailed';
    }catch{return 'restoreFailed';}
  }
  /** @param {string} reason @param {boolean} [unknown] @returns {Promise<Preparation>} */
  async function failed(reason,unknown=false){
    const stopped=eatingStopReason(context);
    const recovery=stopped||unknown||!switched&&!parked?null:await restore(0);
    /** @type {'changed'|'unknown'|undefined} */let handStatus;
    if(recovery||unknown)handStatus='unknown';
    else if(stopped&&(switched||parked)){
      try{handStatus=(!switched||main!==null)&&matches(ports.snapshot())?'changed':'unknown';}
      catch{handStatus='unknown';}
    }
    const cause=stopped??(recovery==='selectionUnknown'?'originalSelectionUnknown':recovery)??eatingStopReason(context)??reason;
    return {ok:false,reason:cause,unknown,...(handStatus?{handStatus}:{})};
  }
  try{
    if(!current())return failed('equipmentChanged');
    if(hand==='main'&&slot!==main){
      const error=await select(slot-36);if(error)return failed(error==='unknown'?'selectionUnknown':error,error==='unknown');
    }
    if(spare!==null){
      const error=await exchange(true);if(error)return failed(error==='unknown'?'equipmentFailed':error,error==='unknown');
    }
    if(!current())return failed('equipmentChanged');
    prepared.set(choice,guard);
    return {ok:true,needsRestore:parked||switched,restore};
  }catch{return failed('equipmentFailed',true);}
}

/** 空手本身无消耗；交互是否生效由目标实体的独立回执确认。
 * @param {EmptyChoice} choice @param {Snapshot} before */
export function createEmptyHand(choice,before){
  const guard=prepared.get(choice);
  let latest=before,invalid=false;
  /** @param {Snapshot} state @param {boolean} writing */
  function check(state,writing){
    if(invalid)return false;
    try{
      const {slot,spare}=choice;
      if(guard&&prepared.get(choice)===guard&&guard.current(state)&&guard.live(state)&&pickupInventoryReady(state,latest)&&
        state.slots[slot]?.kind==='empty'&&(!writing||state.cursor===before.cursor&&state.slots[slot]===before.slots[slot]&&
          (spare===null||state.slots[spare]===before.slots[spare]))){
        latest=state;return true;
      }
    }catch{}
    invalid=true;if(guard)guard.conflict=true;
    return false;
  }
  check(before,true);
  /** @returns {import('./entityHand.js').HandFacts} */
  const status=()=>Object.freeze({confirmed:!invalid,invalid,worn:null,consumed:invalid?null:0,broken:false});
  return Object.freeze({valid:(/** @type {Snapshot} */ state)=>check(state,true),
    observe:(/** @type {Snapshot} */ state)=>{check(state,false);},status});
}
