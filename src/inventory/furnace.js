import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} StackState */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickPrediction} Prediction */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickResult} Click */
/** @typedef {import('../contracts/inventory-transaction.js').FurnaceLoadRequest} Load */
/** @typedef {import('../contracts/inventory-transaction.js').FurnaceCollectRequest} Collect */
/** @typedef {import('../contracts/inventory-transaction.js').FurnaceClickAccess} Access */
/** @typedef {import('../contracts/inventory-transaction.js').FurnaceTransferResult} Result */
/** @typedef {import('../contracts/inventory-transaction.js').FurnacePorts} Ports */
/** @typedef {{snapshot:()=>Snapshot,transferPlan:(from:number,to:number,count:number,amount:number,capacity:number,exact:boolean)=>{slot:number,button:0|1}[],click:(slot:number,button:0|1,before:Snapshot,access:Access)=>Promise<Click>}} Steps */
const storage=Object.freeze(Array.from({length:36},(_,i)=>i+3));
const empty=Object.freeze({stack:null,count:0});
class FurnaceStop extends Error {}

/** @param {string|undefined} type */
export function isFurnaceType(type){
  return type==='minecraft:furnace'||type==='minecraft:blast_furnace'||type==='minecraft:smoker';
}
/** @param {Snapshot} state */
export function furnaceWindow(state){
  return state.windowId>0 && isFurnaceType(state.layout.type) && state.layout.kind==='menu' &&
    state.layout.containerSlots===3 && state.layout.playerSlotOffset===3 && state.slots.length===39 &&
    state.stateId!==null && state.lastFullSequence!==null;
}
/** @param {Load|Collect} request @param {string} reason @returns {Result} */
export function unavailableFurnace(request,reason){
  return {status:'notSent',reason,requestedCount:request.count??0,movedCount:0,storedCount:0,clicks:[]};
}
/** @param {Snapshot} state @param {number} slot */
const at=(state,slot)=>inventoryStackState(slot<0?state.cursor:state.slots[slot]);
/** @param {Snapshot} state @param {number} slot */
function known(state,slot){
  const row=state.slots[slot];
  return row && row.kind!=='unresolved' ? inventoryStackState(row) : null;
}
/** @param {Stack} stack @param {number} count @returns {StackState} */
const counted=(stack,count)=>count===0?empty:{stack,count};
/** @param {Stack} stack */
const maximum=stack=>Math.min(99,inventoryMaxStackSize(stack));
/** @param {StackState} cell @param {Stack} item */
const space=(cell,item)=>cell.stack&&!sameInventoryItem(item,cell.stack)?0:Math.max(0,maximum(item)-cell.count);
/** 原版炉燃料格只允许一只空桶，背包中的空桶仍使用普通堆叠上限。
 * @param {number} slot @param {StackState} cell @param {Stack} item */
const furnaceSpace=(slot,cell,item)=>slot===1 && item.id==='minecraft:bucket' ?
  Math.min(space(cell,item),Math.max(0,1-cell.count)):space(cell,item);
/** @param {Snapshot} state @param {Stack} item */
function bagSpace(state,item){
  let free=0;
  for(const slot of storage){const cell=known(state,slot);if(cell)free+=space(cell,item);}
  return free;
}
/** @param {Snapshot} state @param {Stack} item */
function destination(state,item){
  let firstEmpty=null;
  for(const slot of storage){
    const cell=known(state,slot);
    if(!cell)continue;
    if(cell.stack && space(cell,item)>0)return slot;
    if(!cell.stack && firstEmpty===null)firstEmpty=slot;
  }
  return firstEmpty;
}
/** 同一个炉槽一次只能接收组件相同的物品。先从全部可见材料中找到足量的一组。
 * @param {Snapshot} state @param {Load} request @param {StackState} target */
function material(state,request,target){
  /** @type {{stack:Stack,count:number}[]} */const groups=[];
  let sufficient=false;
  for(const slot of storage){
    const cell=known(state,slot), stack=cell?.stack;
    if(!stack || stack.id!==request.item || cell.count>maximum(stack) ||
      request.sourceStack&&!sameInventoryItem(request.sourceStack,stack) || target.stack&&!sameInventoryItem(target.stack,stack))continue;
    let group=groups.find(g=>sameInventoryItem(g.stack,stack));
    if(!group){group={stack,count:0};groups.push(group);}
    group.count+=cell.count;
    if(group.count>=request.count){
      sufficient=true;
      if(furnaceSpace(request.slot==='input'?0:1,target,stack)>=request.count)return {stack:group.stack,reason:null};
    }
  }
  return {stack:null,reason:sufficient?'targetCapacityInsufficient':'materialUnavailable'};
}
/** 原版炉成品格不可回填。空光标可取整堆，或取剩余数量向上取半。
 * @param {number} available @param {number} requested @returns {{button:0|1,count:number}[]|null} */
function exactOutputPlan(available,requested){
  const plan=[];
  while(requested>0){
    const button=/** @type {0|1} */(available===requested?0:1);
    const count=button===0?available:Math.ceil(available/2);
    if(count<=0 || count>requested)return null;
    plan.push({button,count});available-=count;requested-=count;
  }
  return plan;
}
/** 只有全部玩家槽已知且仅指定数量能够入包时，快移才能精确取回一个不可回填的成品格。
 * @param {Snapshot} state @param {Stack} item @param {number} amount */
function cappedDestinations(state,item,amount){
  let room=0;
  /** @type {Map<number,StackState>} */const expected=new Map();
  for(const slot of storage){
    const cell=known(state,slot);
    if(!cell?.stack)return null;
    const add=space(cell,item);
    if(add){room+=add;expected.set(slot,counted(item,cell.count+add));}
  }
  return room===amount?expected:null;
}
/** 确认炉格减少、所有目标背包格按预期增加，原版快移不改变光标。
 * @param {Snapshot} before @param {Stack} item @param {number} amount @param {Map<number,StackState>} destinations */
function quickReceipt(before,item,amount,destinations){
  const source=at(before,2),expected=counted(item,source.count-amount);
  /** @param {Snapshot} state @param {number} seq */
  return (state,seq)=>{
    if((state.slots[2]?.source.sequence??0)<=seq)return null;
    let matches=at(state,-1).count===0 && sameInventoryStackState(at(state,2),expected);
    for(const slot of storage){
      const target=destinations.get(slot);
      if(target && (state.slots[slot]?.source.sequence??0)<=seq)return null;
      if(!sameInventoryStackState(at(state,slot),target??at(before,slot)))matches=false;
    }
    return matches;
  };
}
/** 针对不符合预测的服务器快移回执，仍需双方实际数量一致才计入已取回总量。
 * @param {Snapshot} before @param {Snapshot} after @param {Stack} item */
function quickObserved(before,after,item){
  const left=at(after,2);
  if(at(after,-1).count || left.stack&&!sameInventoryItem(item,left.stack))return 0;
  let stored=0;
  for(const slot of storage){
    const a=at(before,slot),b=at(after,slot);
    if(sameInventoryStackState(a,b))continue;
    if(!b.stack||!sameInventoryItem(b.stack,item)||a.stack&&!sameInventoryItem(a.stack,item)||b.count<a.count)return 0;
    stored+=b.count-a.count;
  }
  return stored===at(before,2).count-left.count ? stored : 0;
}
/** @param {Snapshot} state @param {number} id */
const property=(state,id)=>state.properties?.find(entry=>entry.property===id)?.value;
/** 若本次放入的最后一份原料或燃料已被炉消耗，核对新产出或重新点火及余桶。
 * @param {Load} request @param {number} target @param {()=>Snapshot} atWrite @param {Prediction} prediction */
function depositReceipt(request,target,atWrite,prediction){
  const inserted=prediction.slot.stack;
  /** @param {Snapshot} state @param {number} sequence */
  return (state,sequence)=>{
    const before=atWrite(),cell=at(state,target),cursor=at(state,-1);
    const fresh=(state.slots[target]?.source.sequence??0)>sequence;
    if(!sameInventoryStackState(cursor,prediction.cursor))return fresh?false:null;
    if(fresh&&sameInventoryStackState(cell,prediction.slot))return true;
    if(!inserted)return false;
    const consumed=prediction.slot.count-1;
    const expected=consumed===0 && target===1 && request.fuelRemainder ?
      cell.count===1 && cell.stack?.id===request.fuelRemainder && cell.stack.patch?.length===0 : sameInventoryStackState(cell,counted(inserted,consumed));
    if(!expected)return fresh?false:null;
    if(target===1){
      const oldBurn=property(before,0),burn=property(state,0);
      return oldBurn!==undefined && burn!==undefined && burn>0 && burn>oldBurn ? true : null;
    }
    const output=at(state,2),previous=at(before,2);
    return request.output && output.stack?.id===request.output && output.count>previous.count &&
      (request.outputStack?sameInventoryItem(request.outputStack,output.stack):output.stack.patch?.length===0) &&
      (!previous.stack || sameInventoryItem(previous.stack,output.stack)) && (state.slots[2]?.source.sequence??0)>sequence ? true : null;
  };
}

/** @param {Load|Collect} request @param {import('../contracts/kernel.js').ActionContext} context @param {Ports} ports @param {Steps} steps @returns {Promise<Result>} */
export async function runFurnaceTransfer(request,context,ports,steps){
  /** @type {Click[]} */const clicks=[];
  let requestedCount=request.count??0,movedCount=0,storedCount=0,unknown=false;
  /** @type {Snapshot} */let initial;
  /** @type {Snapshot|undefined} */let firstInputDeposit;
  /** @param {string} reason @returns {never} */
  const stop=reason=>{throw new FurnaceStop(reason);};
  /** @param {Snapshot} state */
  function current(state){
    const mine=initial.scope,s=state.scope;
    return !context.signal.aborted && context.clock.nowMonoMs()<context.deadlineMonoMs && ports.current() &&
      furnaceWindow(state) && state.windowRef===request.windowRef && state.layout.type===initial.layout.type &&
      state.windowId===initial.windowId && state.generation===initial.generation &&
      s.sessionRef===mine.sessionRef && s.epoch===mine.epoch && s.configurationEpoch===mine.configurationEpoch &&
      s.dimensionEpoch===mine.dimensionEpoch && s.entityRevision===mine.entityRevision;
  }
  function read(){
    const state=steps.snapshot();
    if(!current(state))stop('furnaceScopeChanged');
    return state;
  }
  /** @param {Snapshot} before @param {number} slot @param {0|1} button
   * @param {Access} access @param {number} [moved] @param {number} [stored] */
  async function click(before,slot,button,access,moved=0,stored=0){
    /** @type {Snapshot|undefined} */let atWrite;
    const next=await steps.click(slot,button,before,{...access,current:state=>current(state)&&access.current(state),
      onWriting:state=>{atWrite=state;access.onWriting?.(state);}});
    clicks.push(next);
    if(next.status!=='confirmed'||!next.matchesPrediction){
      unknown=next.status!=='notSent';
      if(next.status==='confirmed' && slot===2 && next.after && next.before && next.after.windowRef===request.windowRef){
        const held=at(next.after,-1),left=at(next.after,2),original=at(before,2);
        if(access.quickMove&&original.stack){
          const observed=quickObserved(before,next.after,original.stack);
          movedCount+=observed;storedCount+=observed;
        }else if(!at(before,-1).stack && held.stack && sameInventoryItem(held.stack,original.stack) &&
          (!left.stack||sameInventoryItem(left.stack,held.stack)) &&
          (button===0?left.count===0:held.count===Math.ceil((held.count+left.count)/2)))movedCount+=held.count;
      }
      stop(next.reason??'furnaceClickUnconfirmed');
    }
    movedCount+=moved;storedCount+=stored;
    if('slot' in request && request.slot==='input' && slot===0 && moved>0)firstInputDeposit??=atWrite;
    if(next.effectRef)ports.confirm?.(next);
  }
  /** @param {Load} load */
  async function loadMaterial(load){
    const slot=load.slot==='input'?0:1;
    const target=at(initial,slot);
    if(target.stack && target.stack.id!==load.item)stop('incompatibleTarget');
    const selected=material(initial,load,target);
    if(!selected.stack)stop(selected.reason??'materialUnavailable');
    const stack=/** @type {Stack} */(selected.stack);
    let remaining=load.count;
    for(const from of storage){
      if(!remaining)break;
      const start=read(),source=known(start,from);
      if(!source?.stack || !sameInventoryItem(stack,source.stack))continue;
      const limit=furnaceSpace(slot,at(start,slot),stack),amount=Math.min(source.count,remaining);
      if(limit<amount)stop('targetCapacityInsufficient');
      let sourceState=source;
      /** @type {StackState} */let cursor=empty;
      const segmentEnd=movedCount+amount;
      for(const action of steps.transferPlan(from,slot,source.count,amount,limit,true)){
        const before=read();
        if(!sameInventoryStackState(at(before,from),sourceState)||!sameInventoryStackState(at(before,-1),cursor))stop('inventoryChanged');
        const destination=at(before,slot),room=furnaceSpace(slot,destination,stack);
        const ready=(/** @type {Snapshot} */ state)=>state.slots[from]===before.slots[from] && state.slots[slot]===before.slots[slot];
        if(action.slot===from){
          if(!cursor.stack && sourceState.count===0)stop('sourceEmpty');
          const n=!cursor.stack?(action.button===0?sourceState.count:Math.ceil(sourceState.count/2)):
            -Math.min(space(sourceState,stack),action.button===0?cursor.count:1);
          if(n===0)stop('inventoryChanged');
          await click(before,from,action.button,{current:ready});
          sourceState=counted(stack,sourceState.count-n);cursor=counted(stack,cursor.count+n);
        }else{
          if(!cursor.stack || !sameInventoryItem(stack,cursor.stack))stop('inventoryChanged');
          const n=Math.min(room,action.button===0?cursor.count:1);
          if(n<=0 || n>segmentEnd-movedCount)stop('targetCapacityChanged');
          const prediction={slot:counted(stack,destination.count+n),cursor:counted(stack,cursor.count-n)};
          let writeState=before;
          await click(before,slot,action.button,{current:ready,onWriting:state=>{writeState=state;},predict:()=>prediction,
            receive:depositReceipt(load,slot,()=>writeState,prediction)},n);
          cursor=prediction.cursor;
        }
      }
      if(cursor.count!==0 || movedCount!==segmentEnd)stop('furnaceLoadIncomplete');
      remaining-=amount;
    }
    if(remaining)stop('materialUnavailable');
  }
  /** @param {Collect} collect */
  async function collectOutput(collect){
    const first=at(initial,2);
    if(!first.stack || first.stack.id!==collect.item)stop('outputUnavailable');
    const item=/** @type {Stack} */(first.stack);
    requestedCount=collect.count??first.count;
    if(requestedCount>first.count)stop('outputInsufficient');
    if(first.count>maximum(item))stop('sourceStackTooLarge');
    const plan=exactOutputPlan(first.count,requestedCount);
    if(!plan){
      const destinations=cappedDestinations(initial,item,requestedCount);
      if(!destinations)stop('exactOutputUnavailable');
      const expected=/** @type {Map<number,StackState>} */(destinations);
      const roomUnchanged=(/** @type {Snapshot} */ state)=>state.slots[2]===initial.slots[2] && state.cursor===initial.cursor &&
        storage.every(slot=>state.slots[slot]===initial.slots[slot]);
      await click(initial,2,0,{quickMove:true,current:roomUnchanged,
        predict:()=>({slot:counted(item,first.count-requestedCount),cursor:empty}),
        receive:quickReceipt(initial,item,requestedCount,expected)},requestedCount,requestedCount);
      return;
    }
    if(bagSpace(initial,item)<requestedCount)stop('noOutputSpace');
    let available=first.count;
    for(const part of /** @type {NonNullable<typeof plan>} */(plan)){
      const before=read(),source=at(before,2);
      if(at(before,-1).count || !sameInventoryStackState(source,counted(item,available)))stop('furnaceOutputChanged');
      const remainder=requestedCount-movedCount;
      if(bagSpace(before,item)<remainder)stop('noOutputSpace');
      await click(before,2,part.button,{current:state=>state.slots[2]===before.slots[2] && bagSpace(state,item)>=remainder,
        predict:()=>({slot:counted(item,available-part.count),cursor:counted(item,part.count)})},part.count);
      available-=part.count;
      let held=part.count;
      while(held>0){
        const state=read(),actual=at(state,-1);
        if(!sameInventoryStackState(actual,counted(item,held)))stop('inventoryChanged');
        const to=destination(state,item);
        if(to===null)stop('noOutputSpace');
        const index=/** @type {number} */(to),put=Math.min(held,space(at(state,index),item));
        await click(state,index,0,{current:latest=>latest.slots[index]===state.slots[index]},0,put);
        held-=put;
      }
    }
  }
  try{
    initial=steps.snapshot();
    if(!request.windowRef || initial.scope.sessionRef!==context.sessionRef || initial.scope.epoch!==context.epoch ||
      initial.scope.dimensionEpoch!==context.dimensionEpoch || !current(initial))stop('furnaceScopeChanged');
    if(!request.item || request.count!==undefined && (!Number.isInteger(request.count)||request.count<1||request.count>99))stop('invalidQuantity');
    if(at(initial,-1).count)stop('cursorOccupied');
    if('slot' in request){
      if((request.slot!=='input'&&request.slot!=='fuel') || request.count===undefined)stop('invalidFurnaceSlot');
      await loadMaterial(request);
    }else await collectOutput(request);
    return {status:'completed',reason:null,requestedCount,movedCount,storedCount,...(firstInputDeposit?{firstInputDeposit}:{}),clicks:Object.freeze(clicks)};
  }catch(error){
    const status=unknown?'unknown':clicks.some(result=>result.status==='confirmed')?'partial':'notSent';
    return {status,reason:error instanceof FurnaceStop?error.message:'furnaceInventoryUnavailable',requestedCount,movedCount,storedCount,...(firstInputDeposit?{firstInputDeposit}:{}),clicks:Object.freeze(clicks)};
  }
}

