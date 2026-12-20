import { dropItemId } from '../contracts/drop.js';
import { countMatchingInventory, inventoryStackState, sameInventoryItem } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/drop.js').DropInput} DropInput */
/** @typedef {Readonly<{item:string,from:number,requestedCount:number,confirmedCount:number,
 * before:Snapshot,stack:Stack,total:number}>} DropPlan */
/** @typedef {Readonly<{dropped:number,events:number,sequence:number}>} DropStats */
/** @typedef {Readonly<{inventoryConfirmed:boolean,statsConfirmed:boolean,confirmed:boolean,
 * reason:string|null,next:DropPlan|null}>} DropFacts */

const maximum=2147483647;
/** @type {WeakMap<DropPlan,DropStats|null>} */
const issued=new WeakMap();
/** @param {DropPlan} plan @param {DropStats|null} prior */
function issue(plan,prior){
  issued.set(plan,prior);
  return Object.freeze(plan);
}

/** @param {Snapshot} state @param {Snapshot} [bound] */
function scopeError(state,bound){
  if(bound&&state.scope!==bound.scope)return 'stale';
  if(bound&&state.generation!==bound.generation)return 'windowChanged';
  if(state.windowId!==0||state.layout.kind!=='player'||state.windowRef!=null)return 'externalWindowActive';
  if(state.stateId===null||state.lastFullSequence===null||state.slots.length!==46)return 'inventoryUnavailable';
  if(inventoryStackState(state.cursor).count)return 'cursorOccupied';
  return null;
}

/** @param {Snapshot} state @param {number} from */
function playerSlotSource(state,from){
  const source=state.slots[from]?.source;
  return !!source&&source.slot===from&&Number.isSafeInteger(source.sequence)&&source.sequence>0&&source.sequence<=state.lastSequence&&
    (source.kind==='windowItems'?source.windowId===0&&source.sequence===state.lastFullSequence:
      source.kind==='setSlot'&&(source.windowId===0||source.windowId===-2));
}

/** all 只指受理时该槽里的这一栈。其他槽与副手参与净减核对，不扩大允许丢弃的范围。
 * @param {DropInput} input @param {Snapshot} before
 * @returns {{ok:true,plan:DropPlan}|{ok:false,reason:string}} */
export function captureDrop(input,before){
  const {from,count,amountMode}=input;
  if(!Number.isInteger(from)||from<9||from>44)return {ok:false,reason:'invalidSlot'};
  if(count===undefined?amountMode!=='all':amountMode!==undefined||!Number.isInteger(count)||count<1||count>99)
    return {ok:false,reason:'invalidQuantity'};
  if(typeof input.item!=='string')return {ok:false,reason:'itemNotFound'};
  const item=dropItemId(input.item);
  try{
    const reason=scopeError(before);
    if(reason)return {ok:false,reason};
    if(!playerSlotSource(before,from))return {ok:false,reason:'inventoryUnavailable'};
    const {stack}=inventoryStackState(before.slots[from]);
    if(!stack||stack.id!==item)return {ok:false,reason:'itemNotFound'};
    const requestedCount=count??stack.count;
    if(requestedCount>99)return {ok:false,reason:'invalidQuantity'};
    if(requestedCount>stack.count)return {ok:false,reason:'insufficientItems'};
    const total=countMatchingInventory(before,stack);
    return {ok:true,plan:issue({item,from,requestedCount,confirmedCount:0,before,stack,total},null)};
  }catch{return {ok:false,reason:'itemStackUnavailable'};}
}

/** 全量同步会重签全部槽位，核对每个同组件栈，不能只看总数。
 * @param {DropPlan} plan @param {Snapshot} state @param {number} delta */
function quantitiesMatch(plan,state,delta){
  if(countMatchingInventory(state,plan.stack)!==plan.total-delta)return false;
  for(let i=9;i<=45;i++){
    if(i===plan.from||state.slots[i]===plan.before.slots[i])continue;
    const prior=inventoryStackState(plan.before.slots[i]),now=inventoryStackState(state.slots[i]);
    const held=sameInventoryItem(prior.stack,plan.stack),holds=sameInventoryItem(now.stack,plan.stack);
    if(held!==holds||holds&&prior.count!==now.count)return false;
  }
  return true;
}

/** 写前仍须持有原槽和空光标的原始来源，重签相同数量不能覆盖排队中的变更。
 * @param {DropPlan} plan @param {Snapshot} state @returns {string|null} */
export function checkDrop(plan,state){
  if(!issued.has(plan))return 'stale';
  try{
    const reason=scopeError(state,plan.before);
    if(reason)return reason;
    const slot=state.slots[plan.from];
    inventoryStackState(slot);
    if(!slot||slot!==plan.before.slots[plan.from]||state.cursor!==plan.before.cursor||
      state.lastSequence<plan.before.lastSequence||slot.source.sequence>state.lastSequence||
      !quantitiesMatch(plan,state,0))return 'inventoryChanged';
    return null;
  }catch{return 'itemStackUnavailable';}
}

/** @param {DropStats|null|undefined} value @returns {value is DropStats} */
function validStats(value){
  return !!value&&Number.isSafeInteger(value.sequence)&&value.sequence>0&&
    Number.isInteger(value.dropped)&&value.dropped>=0&&value.dropped<=maximum&&
    Number.isInteger(value.events)&&value.events>=0&&value.events<=maximum;
}

/** 每件独立结算，统计记录给出本人按物品累计的件数和累计丢弃次数。
 * @param {DropPlan} plan @param {Snapshot} before @param {DropStats|null} beforeStats @param {number} writeSequence */
export function createDropSettlement(plan,before,beforeStats,writeSequence){
  const prior=issued.get(plan);
  let reason=checkDrop(plan,before);
  const remaining=reason?0:plan.requestedCount-plan.confirmedCount;
  if(!Number.isSafeInteger(writeSequence)||writeSequence<before.lastSequence)reason??='stale';
  if(!validStats(beforeStats)||beforeStats.sequence>writeSequence)reason??='statisticsUnavailable';
  else if(prior&&(beforeStats.sequence<prior.sequence||beforeStats.events!==prior.events||beforeStats.dropped!==prior.dropped))
    reason??='statisticsChanged';
  else if(beforeStats.dropped>maximum-remaining||beforeStats.events>maximum-remaining)reason??='statisticsLimit';
  const ready=reason===null;
  const baseline=beforeStats&&Object.freeze({...beforeStats});
  let inventoryConfirmed=false,statsConfirmed=false,watchInventory=ready,watchStats=ready;
  let latest=before;
  /** @type {DropStats|null} */let receipt=null;
  /** @type {DropPlan|null} */let next=null;
  /** @returns {DropFacts} */
  function snapshot(){
    return Object.freeze({inventoryConfirmed,statsConfirmed,confirmed:reason===null&&inventoryConfirmed&&statsConfirmed,reason,next});
  }

  /** @param {Snapshot} state */
  function receiveSlot(state){
    if(state.lastSequence<latest.lastSequence)return 'stale';
    const slot=state.slots[plan.from],cursor=state.cursor;
    const held=inventoryStackState(slot);
    if(!slot||!cursor)return 'itemStackUnavailable';
    const source=slot.source;
    const full=source.kind==='windowItems'&&source.sequence===state.lastFullSequence&&source.windowId===0;
    if(cursor!==latest.cursor&&!(full&&cursor.source.kind==='windowItems'&&cursor.source.windowId===0&&
      cursor.source.sequence===source.sequence))return 'inventoryChanged';
    if(slot===latest.slots[plan.from])return quantitiesMatch(plan,state,inventoryConfirmed?1:0)?null:'inventoryChanged';
    if(source.sequence<=writeSequence||source.sequence<=latest.lastSequence||
      !playerSlotSource(state,plan.from))return 'inventoryChanged';
    // 扣料后服务器可补发相同的完整背包。该包只能复核这一件，不会累计第二件。
    if(inventoryConfirmed&&!full||held.count!==plan.stack.count-1||held.stack&&!sameInventoryItem(held.stack,plan.stack)||
      !quantitiesMatch(plan,state,1))return 'inventoryChanged';
    inventoryConfirmed=true;
    return null;
  }

  /** @param {Snapshot} state @param {DropStats|null} [afterStats] */
  function observe(state,afterStats){
    if(!ready||reason===null&&inventoryConfirmed&&statsConfirmed)return snapshot();
    try{
      const issue=scopeError(state,before);
      if(issue==='stale'||issue==='windowChanged'||issue==='externalWindowActive'){
        reason??=issue;watchInventory=watchStats=false;
        return snapshot();
      }
      if(watchInventory){
        const failure=issue??receiveSlot(state);
        if(failure){reason??=failure;watchInventory=inventoryConfirmed=false;}
        else latest=state;
      }
    }catch{reason??='itemStackUnavailable';watchInventory=inventoryConfirmed=false;}
    if(watchStats&&afterStats!==undefined&&baseline){
      if(!validStats(afterStats)){reason??='statisticsUnavailable';watchStats=statsConfirmed=false;}
      else if(afterStats.sequence<=writeSequence||afterStats.dropped!==baseline.dropped+1||afterStats.events!==baseline.events+1){
        reason??='statisticsChanged';watchStats=statsConfirmed=false;
      }else{
        receipt=Object.freeze({...afterStats});
        statsConfirmed=true;
      }
    }
    if(!reason&&inventoryConfirmed&&statsConfirmed&&remaining>1){
      const {stack}=inventoryStackState(state.slots[plan.from]);
      if(stack&&receipt)next=issue({...plan,before:state,stack,total:plan.total-1,confirmedCount:plan.confirmedCount+1},receipt);
      else reason='inventoryChanged';
    }
    return snapshot();
  }
  return Object.freeze({observe,snapshot});
}
