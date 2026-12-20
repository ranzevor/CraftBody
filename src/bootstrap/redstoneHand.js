import { createActionResult, settleActionResult } from '../contracts/action-result.js';
import { inventoryStackState, sameInventoryStackState } from '../inventory/inventoryItem.js';

/** @typedef {import('../contracts/redstone.js').RedstoneRequest} Request */
/** @typedef {import('../contracts/redstone.js').RedstoneData} Data */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../contracts/inventory-transaction.js').HandPreparationPorts & {
 * need:(input:Request,context:Context)=>number|null,available:()=>boolean,execute:()=>Promise<Action>}} Ports */

/** 只在可见、确实需要触发的机关前腾空主手。优先切换空快捷栏，再考虑空背包格。
 * @param {Request} input @param {Context} context @param {Ports} ports */
export async function withRedstoneHand(input,context,ports){
  const {x,y,z,operation}=input;
  /** @param {string} reason @param {'unmet'|'partial'|'unknown'} [outcome] */
  function blocked(reason,outcome='unmet'){
    /** @type {Data} */const data={position:{x,y,z},block:null,operation,hand:null,face:null,before:null,after:null,
      sentToServer:reason==='unconfirmed'?null:false,confirmedInteractions:0,completedPulses:0,restored:null,
      handStatus:outcome==='unknown'?'unknown':'unchanged',reason};
    return createActionResult(outcome,data);
  }
  if(stopped()||!ports.available())return blocked(stopped()??'notReady');
  const originalId=ports.need(input,context);
  if(originalId===null)return ports.execute();
  const before=ports.snapshot(),initial=ports.selection();
  if(before.windowId!==0||before.stateId===null||before.lastFullSequence===null||
    initial.scope!==before.scope||initial.selected===null||initial.source==='uncertain'||before.cursor?.kind!=='empty')return blocked('notReady');
  const held=36+initial.selected;
  if(before.slots[held]?.kind==='empty')return ports.execute();
  if(before.slots[held]?.kind!=='resolved')return blocked('handOccupied');
  const old=inventoryStackState(before.slots[held]);
  const spare=before.slots.findIndex((entry,index)=>index>=36&&index<=44&&entry?.kind==='empty');
  const slot=spare>=0?spare:before.slots.findIndex((entry,index)=>index>=9&&index<36&&entry?.kind==='empty');
  if(slot<0||!old.stack)return blocked('handOccupied');
  const item=old.stack.id;
  let selection=initial;
  function stopped(){
    if(context.signal.aborted)return context.signal.reason==='deadline'?'expired':'cancelled';
    return context.clock.nowMonoMs()>=context.deadlineMonoMs?'expired':null;
  }
  /** @param {boolean} parked */
  function current(parked){
    if(stopped()||!ports.available()||ports.selection()!==selection)return false;
    const state=ports.snapshot();
    if(state.scope!==before.scope||state.windowId!==0||state.generation!==before.generation||
      state.cursor?.kind!=='empty'||state.stateId===null||state.lastFullSequence===null)return false;
    const moved=parked&&spare<0;
    return state.slots[moved?held:slot]?.kind==='empty'&&
      sameInventoryStackState(inventoryStackState(state.slots[moved?slot:held]),old);
  }
  /** @param {boolean} restoring @returns {Promise<'achieved'|'unknown'|'unmet'>} */
  async function switchHand(restoring){
    const allowed=()=>current(restoring)&&(restoring||ports.need(input,context)===originalId);
    if(!allowed())return 'unmet';
    if(spare>=0){
      const index=restoring?held-36:spare-36;
      const selected=await ports.selectHotbar(index,context,allowed);
      if(selected.status!=='selected')return selected.status==='unknown'?'unknown':'unmet';
      selection=ports.selection();
      if(selection.selected!==index||selection.source==='uncertain')return 'unknown';
    }else{
      const action=restoring?await ports.changeEquipment('equip',{equipmentSlot:'main',item,from:slot},context):
        await ports.changeEquipment('unequip',{equipmentSlot:'main',item,to:slot},context);
      if(action.outcome!=='achieved')return action.outcome==='unmet'?'unmet':'unknown';
      const after=ports.selection();
      if(after.selected!==initial.selected||after.source==='uncertain')return 'unknown';
      selection=after;
    }
    return current(!restoring)?'achieved':'unknown';
  }

  let prepared;
  try{prepared=await switchHand(false);}
  catch{return blocked(stopped()??'handChanged','unknown');}
  if(prepared!=='achieved')return blocked(stopped()??'handChanged',prepared);
  /** @type {Action} */let action;
  let attempted=false;
  try{
    if(current(true)&&ports.need(input,context)===originalId){
      attempted=true;
      action=await ports.execute();
    }else action=blocked(stopped()??'targetChanged');
  }catch{
    return blocked(attempted?'unconfirmed':stopped()??'handChanged','unknown');
  }
  // 复位拉杆与归还装备分别结算。失去使用资格或效果未确认时，不再换手或补发点击。
  /** @type {Data['handStatus']} */let handStatus='unknown';
  if(!stopped()&&action.outcome!=='unknown'){
    try{
      const restored=await switchHand(true);
      if(restored==='achieved')handStatus='restored';
      else if(restored==='unmet'&&current(true))handStatus='changed';
    }catch{handStatus='unknown';}
  }
  const interruption=stopped();
  /** @param {Action} result */
  function withHand(result){
    const data=/** @type {Data} */(result.data);
    const missing=handStatus!=='restored';
    const outcome=missing&&result.outcome!=='unknown'?
      handStatus==='unknown'&&!interruption?'unknown':'partial':result.outcome;
    return createActionResult(outcome,{...data,handStatus,reason:data.reason??(missing?interruption??'handChanged':null)});
  }
  const draft=withHand(action);
  return createActionResult(draft.outcome,draft.data,cleanup=>withHand(settleActionResult(action,cleanup)));
}
