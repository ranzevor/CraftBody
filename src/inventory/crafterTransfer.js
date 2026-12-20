import { inventoryStackState, sameInventoryStackState } from './inventoryItem.js';
import { crafterSettings } from './crafter.js';
import { planCrafterGrid } from './crafterGrid.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} View */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickPrediction} Prediction */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickResult} Click */
/** @typedef {import('../contracts/inventory-transaction.js').CraftClickAccess} Access */
/** @typedef {import('../contracts/crafter.js').Reason} Reason */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {{grid:readonly import('../contracts/crafter.js').GridCell[],before:View}} Request */
/** @typedef {{current:()=>boolean,confirm:(click:Click)=>void}} Ports */
/** @typedef {{snapshot:()=>View,observe:(watch:(armed:number|null)=>void)=>void,
 * predict:(view:View,slot:number,button:0|1)=>Prediction,
 * click:(slot:number,button:0|1,view:View,access:Access)=>Promise<Click>}} Steps */
/** @typedef {{reason:Reason|null,unknown:boolean,sentToServer:boolean|null,changedSlots:readonly number[],
 * matchedSlots:number|null,remainingSlots:readonly number[]|null}} Result */

/** @param {Reason} reason @returns {Result} */
export function gridFailure(reason){
  return {reason,unknown:false,sentToServer:false,changedSlots:[],matchedSlots:null,remainingSlots:null};
}

/** 布料过程不取预览。允许本击槽位、光标回包先后到达，其他槽位或开关变化立即锁存。
 * @param {Request} request @param {Context} context @param {Ports} ports @param {Steps} steps
 * @returns {Promise<Result>} */
export async function runCrafterGrid({grid,before},context,ports,steps){
  const settings=crafterSettings(before);
  if(!settings||settings.powered||grid.some((cell,i)=>cell&&!settings.enabled[i]))return gridFailure('invalidLayout');
  const plan=planCrafterGrid(grid,before);
  if(!plan.ok)return gridFailure(plan.reason);
  const {clicks,targets}=plan;
  /** @type {boolean|null} */let sent=false;
  let base=before,conflict=false;
  const changed=new Set();
  /** @type {{slot:number,armed:boolean,prediction:Prediction,arrived:Set<number>}|null} */
  let pending=null;
  /** @param {Reason|null} reason @param {boolean} [unknown] @returns {Result} */
  function result(reason,unknown=false){
    const remaining=unknown||conflict?null:targets.slice(0,9).flatMap((goal,i)=>
      sameInventoryStackState(goal,inventoryStackState(base.slots[i]))?[]:[i]);
    return {reason,unknown,sentToServer:sent,matchedSlots:remaining?9-remaining.length:null,remainingSlots:remaining,
      changedSlots:[...changed].filter(i=>i!==pending?.slot).sort((a,b)=>a-b)};
  }
  /** @param {View} now @param {number|null} armed */
  function matches(now,armed){
    if(pending&&armed===pending.slot)pending.armed=true;
    const current=crafterSettings(now);
    if(!current||current.powered||current.enabled.some((value,i)=>value!==settings?.enabled[i])||
      before.scope!==now.scope||before.generation!==now.generation||before.windowRef!==now.windowRef||
      before.windowId!==now.windowId||before.lastFullSequence!==now.lastFullSequence)return false;
    for(let i=-1;i<45;i++){
      const entry=i<0?now.cursor:now.slots[i],previous=i<0?base.cursor:base.slots[i];
      if(entry===previous){
        if(pending?.arrived.has(i))return false;
        continue;
      }
      if(!pending?.armed||i!==-1&&i!==pending.slot||!entry||entry.source.sequence<=base.lastSequence||
         !sameInventoryStackState(inventoryStackState(entry),i<0?pending.prediction.cursor:pending.prediction.slot))return false;
      pending.arrived.add(i);
    }
    return true;
  }
  /** @param {View} now @param {number|null} [armed] */
  function check(now,armed=null){
    try{conflict||=!matches(now,armed);}catch{conflict=true;}
    return !conflict;
  }
  steps.observe(slot=>{try{check(steps.snapshot(),slot);}catch{conflict=true;}});
  /** @returns {Reason} */
  const stopped=()=>context.clock.nowMonoMs()>=context.deadlineMonoMs?'expired':
    context.signal.aborted?'cancelled':conflict?'inventoryChanged':'transferFailed';
  const valid=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs&&ports.current();
  try{
    for(const {slot,button} of clicks){
      const now=steps.snapshot();
      if(!check(now)||!valid())return result(stopped());
      base=now;
      const prediction=steps.predict(now,slot,button);
      pending={slot,armed:false,prediction,arrived:new Set()};
      const click=await steps.click(slot,button,now,{current:view=>valid()&&check(view)});
      if(click.status==='notSent'){pending=null;return result(stopped());}
      sent=click.submission==='sent'||sent?true:null;
      if(click.status!=='confirmed'||!click.matchesPrediction||!click.after||!click.effectRef)
        return result(conflict?'inventoryChanged':'unconfirmed',true);
      ports.confirm(click);
      if(!check(click.after,slot)||!check(steps.snapshot()))return result('inventoryChanged',true);
      base=click.after;pending=null;sent=true;
      if(slot<9){
        if(sameInventoryStackState(inventoryStackState(before.slots[slot]),inventoryStackState(base.slots[slot])))changed.delete(slot);
        else changed.add(slot);
      }
    }
    if(!check(steps.snapshot())||!valid())return result(stopped());
    if(base.cursor?.kind!=='empty'||targets.some((goal,i)=>!sameInventoryStackState(goal,inventoryStackState(base.slots[i]))))
      return result('inventoryChanged',true);
    return result(null);
  }catch{
    if(pending){sent=sent||null;return result('unconfirmed',true);}
    return result(stopped());
  }
}
