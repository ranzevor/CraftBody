import { createActionResult, settleActionResult } from '../contracts/action-result.js';
import { ActionQueueError } from '../contracts/player-queue.js';
import { restResult } from '../contracts/rest.js';
import { prepareHand } from '../inventory/eating.js';
import { equipmentIndex } from '../inventory/equipment.js';
import { inventoryStackState, sameInventoryStackState } from '../inventory/inventoryItem.js';

/** @typedef {import('../contracts/rest.js').RestData} Data */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../contracts/inventory-transaction.js').HandPreparationPorts &
 * {available:()=>boolean,execute:()=>Promise<Action>}} Ports */

const glowstone='minecraft:glowstone';
const hotbar=Array.from({length:9},(_,i)=>36+i),bag=Array.from({length:27},(_,i)=>9+i);

/** 保留已确认的锚变化、消耗和接近证据。手部状态与充能结果分别结算。
 * @param {Action} action @param {boolean} unknown */
function equipmentFailure(action,unknown){
  /** @param {Action} result */
  function project(result){
    const data=/** @type {Data} */(result.data);
    const lost=unknown||result.outcome==='unknown';
    return createActionResult(lost?'unknown':'partial',{...data,reason:lost?'equipment_unknown':'equipment_changed'});
  }
  const first=project(action);
  return createActionResult(first.outcome,first.data,cleanup=>project(settleActionResult(action,cleanup)));
}

/** @param {Data} initial @param {Context} context @param {Ports} ports @returns {Promise<Action>} */
export async function withAnchorHand(initial,context,ports){
  const stopped=()=>context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs;
  const available=()=>!stopped()&&ports.available();
  if(initial.goal!=='charge')return restResult(initial,'invalid');
  let preparing=false,executing=false;
  /** @type {Action|null} */let action=null;
  try{
    if(!available())return restResult(initial,stopped()?'stopped':'not_ready');
    const before=ports.snapshot(),selection=ports.selection();
    const main=equipmentIndex('main',selection.selected);
    if(before.scope.sessionRef!==context.sessionRef||before.scope.epoch!==context.epoch||
      before.scope.dimensionEpoch!==context.dimensionEpoch||before.windowId!==0||before.layout.kind!=='player'||before.cursor?.kind!=='empty'||
      before.lastFullSequence===null||before.stateId===null||selection.scope!==before.scope||
      selection.source==='uncertain'||main===null||!hotbar.includes(main))return restResult(initial,'not_ready');

    // 消耗确认依赖整个存储区的同组件总量，缺格时不能先换手。
    const original=Array.from({length:37},(_,i)=>inventoryStackState(before.slots[9+i]));
    /** @param {number} index */
    const at=index=>original[index-9];
    const from=[main,45,...hotbar,...bag].find(i=>at(i).stack?.id===glowstone)??-1;
    if(from<0)return restResult(initial,'glowstone_required');
    const stack=at(from).stack;
    if(!stack)return restResult(initial,'not_ready');
    const hand=from===45?'off':'main';
    let slot=from>=36?from:main;
    if(slot!==from&&at(slot).stack?.id==='minecraft:bundle'){
      const spare=hotbar.find(i=>!at(i).stack)??hotbar.find(i=>at(i).stack?.id!=='minecraft:bundle');
      if(spare===undefined)return restResult(initial,'hand_changed');
      slot=spare;
    }
    const watched=new Set([main,45,slot,from]);
    /** 核对原布局或暂换布局，只有原萤石允许按已确认的消耗减少。
     * @param {boolean} equipped @param {number} consumed */
    function matches(equipped,consumed){
      const state=ports.snapshot(),now=ports.selection();
      if(state.scope!==before.scope||state.generation!==before.generation||state.windowId!==0||
        state.layout.kind!=='player'||state.lastFullSequence===null||state.stateId===null||state.cursor?.kind!=='empty'||
        now.scope!==before.scope||now.source==='uncertain'||now.selected===null)return null;
      if(now.selected!==(equipped&&hand==='main'?slot-36:selection.selected))return false;
      for(const index of watched){
        const source=equipped&&index===slot?from:equipped&&index===from?slot:index;
        const expected=at(source),left=expected.count-(source===from?consumed:0);
        if(!sameInventoryStackState(inventoryStackState(state.slots[index]),{stack:left?expected.stack:null,count:left}))return false;
      }
      return true;
    }

    // 通用归还凭据只返回是否恢复。单独保存写入未知，避免把未知误判为已知的装备变化。
    let uncertain=false;
    /** @type {Ports} */
    const transfer={...ports,
      async selectHotbar(...args){
        uncertain=true;
        const result=await ports.selectHotbar(...args);
        uncertain=result.status==='unknown';
        return result;
      },
      async changeEquipment(...args){
        uncertain=true;
        const result=await ports.changeEquipment(...args);
        uncertain=result.outcome==='unknown';
        return result;
      }};
    preparing=true;
    const prepared=await prepareHand({before,selection,from,slot,hand,stack,spare:null},transfer,context,available);
    if(!prepared.ok){
      const unchanged=matches(false,0);
      if(prepared.unknown||uncertain||unchanged===null)return restResult(initial,'equipment_unknown',true);
      const blocked=restResult(initial,stopped()?'stopped':'equipment_changed');
      return unchanged?blocked:equipmentFailure(blocked,false);
    }
    if(!available()||matches(true,0)!==true){
      action=restResult(initial,stopped()?'stopped':'hand_changed');
    }else{
      executing=true;
      try{action=await ports.execute();}
      catch(error){
        if(!(error instanceof ActionQueueError)||error.code!=='handControlUnavailable'||error.admission!=='rejected')throw error;
        action=restResult(initial,'not_ready');
      }
      executing=false;
    }
    const data=/** @type {Data} */(action.data);
    if(action.outcome==='unknown')return action;
    if(data.sentToServer===null||data.sentToServer&&data.hand!==hand||
      data.consumedCount!==(data.sentToServer?1:0))return equipmentFailure(action,true);
    const consumed=data.consumedCount;
    if(matches(false,consumed)===true)return action;
    const recovery=available()&&matches(true,consumed)===true?await prepared.restore(consumed):null;
    const restored=matches(false,consumed);
    if(restored===true)return uncertain||recovery!==null?equipmentFailure(action,true):action;
    return equipmentFailure(action,uncertain||restored===null);
  }catch{
    if(action)return equipmentFailure(action,true);
    if(executing)return restResult(initial,'unconfirmed',true);
    return restResult(initial,preparing?'equipment_unknown':'not_ready',preparing);
  }
}
