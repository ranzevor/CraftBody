import { ActionQueueError } from '../contracts/player-queue.js';
import { prepareHand } from '../inventory/eating.js';
import { equipmentIndex } from '../inventory/equipment.js';
import { countMatchingInventory, inventoryMaxStackSize, inventoryStackState, sameInventoryItem, sameInventoryStackState } from '../inventory/inventoryItem.js';
import { chooseTreatmentItem, treatmentCost } from '../inventory/treatmentItem.js';

/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').HandPreparationPorts} Preparation */
/** @typedef {'main'|'off'} Hand */
/** @typedef {Readonly<{operation:import('../contracts/treatment.js').Treatment|'dig'|'place',hand?:Hand,item?:string,from?:number,keep?:Stack}>} TreatmentHandInput */
/** @typedef {Readonly<{hand:Hand,from:number,slot:number,stack:Stack,current:()=>boolean}>} PreparedTreatmentHand */
/** @typedef {Preparation & {available:()=>boolean,credited?:(index:number,state:Snapshot)=>boolean,execute:(held:PreparedTreatmentHand)=>Promise<Action>}} TreatmentHandPorts */
/** @typedef {'not_ready'|'item_unavailable'|'equipment_changed'|'equipment_unknown'|'unconfirmed'|'stopped'|null} Reason */
/** @typedef {Readonly<{action:Action|null,reason:Reason,handStatus:'unchanged'|'restored'|'changed'|'unknown',
 * hand:Hand|null,item:string|null,from:number|null}>} TreatmentHandResult */

const hotbar=Array.from({length:9},(_,i)=>36+i),bag=Array.from({length:27},(_,i)=>9+i);

/** 装备服务会把同组件的装备请求视为已满足。精确来源与原手相同时先找其他快捷栏或暂存原手。
 * @param {TreatmentHandInput} input @param {Snapshot} before @param {number} main */
function plan(input,before,main){
  const original=Array.from({length:37},(_,i)=>inventoryStackState(before.slots[9+i]));
  /** @param {number} index */
  const at=index=>original[index-9];
  const preferred=input.hand==='off'?[45,main]:input.hand==='main'?[main]:[main,45];
  const order=input.from===undefined?[...new Set([...preferred,...hotbar,...bag,45])]:[input.from];
  if(order.some(index=>!Number.isInteger(index)||index<9||index>45))return null;
  const index=chooseTreatmentItem(input.operation,order.map(i=>at(i).stack),input.item);
  if(index===null)return null;
  const from=order[index],stack=at(from).stack;
  if(!stack)return null;
  /** @param {number[]} slots */
  function staging(slots){
    return slots.find(i=>!at(i).stack)??slots.find(i=>{
      const other=at(i).stack;
      return other&&other.id!=='minecraft:bundle'&&!sameInventoryItem(other,stack)&&(!input.keep||!sameInventoryItem(other,input.keep))&&
        other.count<=Math.min(99,inventoryMaxStackSize(other));
    });
  }
  /** @type {Hand[]} */
  const hands=input.hand?[input.hand]:from===45?['off']:['main','off'];
  for(const hand of hands){
    let slot=hand==='off'?45:hotbar.includes(from)?from:main;
    const held=at(slot).stack;
    if(slot!==from&&hand==='main'&&(held?.id==='minecraft:bundle'||sameInventoryItem(held,stack)||input.keep&&sameInventoryItem(held,input.keep)))
      slot=staging(hotbar)??slot;
    const target=at(slot).stack;
    if(target?.id==='minecraft:bundle'||input.keep&&sameInventoryItem(target,input.keep))continue;
    let spare=null;
    if(slot!==from&&sameInventoryItem(target,stack)){
      spare=staging(hand==='main'?bag:[...bag,...hotbar])??null;
      if(spare===null)continue;
    }
    return {from,slot,hand,stack,spare,at};
  }
  return 'blocked';
}

/** 在同一父动作内最多使用一次。只在实际同手变化及其余临时槽位均可核实时归还。
 * @param {TreatmentHandInput} input @param {Context} context @param {TreatmentHandPorts} ports
 * @returns {Promise<TreatmentHandResult>} */
export async function withTreatmentHand(input,context,ports){
  /** @type {Action|null} */let action=null;
  /** @type {Hand|null} */let hand=null;
  /** @type {number|null} */let from=null;
  /** @type {string|null} */let item=null;
  let preparing=false,executing=false,uncertain=false;
  const stopped=()=>context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs;
  const available=()=>!stopped()&&ports.available();
  /** @param {Reason} reason @param {TreatmentHandResult['handStatus']} [handStatus] @returns {TreatmentHandResult} */
  function finish(reason,handStatus='unchanged'){
    return Object.freeze({action,reason,handStatus,hand,item,from});
  }
  try{
    if(!available())return finish(stopped()?'stopped':'not_ready');
    const before=ports.snapshot(),selection=ports.selection(),main=equipmentIndex('main',selection.selected);
    const {scope,generation}=before;
    /** @param {Snapshot} state */
    function ready(state){
      return state.scope===scope&&state.generation===generation&&state.windowId===0&&state.layout.kind==='player'&&
        state.lastFullSequence!==null&&state.stateId!==null&&state.cursor?.kind==='empty';
    }
    if(!ready(before)||scope.sessionRef!==context.sessionRef||scope.epoch!==context.epoch||
      scope.dimensionEpoch!==context.dimensionEpoch||selection.scope!==scope||selection.source==='uncertain'||
      main===null||!hotbar.includes(main))return finish('not_ready');
    const choice=plan(input,before,main);
    if(!choice)return finish('item_unavailable');
    if(choice==='blocked')return finish('not_ready');
    const {slot,stack,spare,at,hand:selected,from:source}=choice;
    hand=selected;from=source;item=stack.id;
    const watched=new Set([main,45,slot,source]);
    if(spare!==null)watched.add(spare);
    const temporary=source!==slot||selected==='main'&&slot!==main;
    const total=countMatchingInventory(before,stack);
    /** 原手或副手并未参与换物时，本次采集确认的入包不会妨碍切回快捷栏。
     * @param {number} index @param {Snapshot} state */
    const credited=(index,state)=>input.operation==='dig'&&index!==slot&&index!==source&&index!==spare&&
      (index===main||index===45)&&ports.credited?.(index,state)===true;
    /** @param {boolean} equipped @param {Stack|null} remaining */
    function matches(equipped,remaining){
      const state=ports.snapshot(),now=ports.selection();
      if(!ready(state)||now.scope!==scope||now.selected===null||now.source==='uncertain')return null;
      if(now.selected!==(equipped&&selected==='main'?slot-36:selection.selected))return false;
      for(const index of watched){
        const origin=!equipped?index:index===slot?source:index===source?spare??slot:index===spare?slot:index;
        const expected=origin===source?{stack:remaining,count:remaining?.count??0}:at(origin);
        if(!sameInventoryStackState(inventoryStackState(state.slots[index]),expected)&&!credited(index,state))return false;
      }
      const changed=remaining&&!sameInventoryItem(stack,remaining);
      if(remaining&&changed&&countMatchingInventory(state,remaining)!==countMatchingInventory(before,remaining)+remaining.count)return false;
      return countMatchingInventory(state,stack)===total-stack.count+(changed?0:remaining?.count??0);
    }

    /** @type {Preparation} */
    const transfer={...ports,
      async selectHotbar(...args){
        uncertain=true;
        const reply=await ports.selectHotbar(...args);
        uncertain=reply.status==='unknown';
        return reply;
      },
      async changeEquipment(...args){
        uncertain=true;
        const reply=await ports.changeEquipment(...args);
        uncertain=reply.outcome==='unknown';
        return reply;
      }};
    preparing=true;
    const prepared=await prepareHand({before,selection,slot,stack,from:source,hand:selected,spare},transfer,context,available);
    if(!prepared.ok){
      const unchanged=matches(false,stack);
      if(prepared.unknown||uncertain||unchanged===null)return finish('equipment_unknown','unknown');
      return finish(stopped()?'stopped':'equipment_changed',unchanged?'unchanged':'changed');
    }
    const active=ports.selection();
    const current=()=>executing&&available()&&ports.selection()===active&&matches(true,stack)===true;
    /** @type {Stack|null} */let remaining=stack;
    let consumed=0;
    /** @type {Stack|undefined} */let worn;
    let refused=false;
    if(available()&&matches(true,stack)===true){
      executing=true;
      try{action=await ports.execute(Object.freeze({hand:selected,from:source,slot,stack,current}));}
      catch(error){
        if(!(error instanceof ActionQueueError)||error.code!=='handControlUnavailable'||error.admission!=='rejected')throw error;
        refused=true;
      }
      executing=false;
    }
    if(action){
      const data=/** @type {{sentToServer:boolean|null,hand?:Hand|null,consumedCount:number|null,durabilityUsed:number|null,broken:boolean|null}} */(action.data);
      if(action.outcome==='unknown'||typeof data.sentToServer!=='boolean')return finish('unconfirmed','unknown');
      const after=ports.snapshot();
      if(!ready(after))return finish('equipment_unknown','unknown');
      remaining=inventoryStackState(after.slots[slot]).stack;
      const cost=treatmentCost(stack,remaining,input.operation==='dig',input.operation==='place');
      if(cost.consumedCount===null||data.sentToServer&&(data.hand!=null&&data.hand!==selected||
        data.consumedCount!==cost.consumedCount||data.durabilityUsed!==cost.durabilityUsed||data.broken!==cost.broken)||
        !data.sentToServer&&(cost.consumedCount||cost.durabilityUsed||data.consumedCount||data.durabilityUsed||data.broken))
        return finish('equipment_unknown','unknown');
      consumed=cost.consumedCount;
      if(cost.durabilityUsed===1&&!cost.broken&&remaining)worn=remaining;
    }
    const reason=action?null:stopped()?'stopped':refused?'not_ready':'equipment_changed';
    const status=temporary?'restored':'unchanged';
    if(matches(false,remaining)===true)return finish(reason,status);
    const equipped=matches(true,remaining);
    if(equipped===null)return finish('equipment_unknown','unknown');
    if(!equipped||!available())return finish('equipment_changed','changed');
    const recovery=await prepared.restore(consumed,worn,credited),restored=matches(false,remaining);
    if(uncertain||restored===null||restored&&recovery!==null)return finish('equipment_unknown','unknown');
    return restored?finish(reason,status):finish('equipment_changed','changed');
  }catch{
    if(executing)return finish('unconfirmed','unknown');
    return preparing?finish('equipment_unknown','unknown'):finish('not_ready');
  }finally{executing=false;}
}
