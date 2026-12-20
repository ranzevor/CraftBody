import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../contracts/operation.js').OperationCleanupResult} Settlement */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryClickResult} Click */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryRecoveryPorts} Recovery */
/** @typedef {import('./inventoryTransactions.js').PendingClick} Pending */
/** @typedef {Pick<Pending,'before'|'slot'|'armed'|'prediction'>} Step */
/** @typedef {{windowRef:string,effects:Set<object|null>,recovered:boolean}} Proof */
/** @typedef {{claim:object,pickup:object,context:Context,lease:Lease,origin:Pending,proof:Proof,targets:number[],watched:number[],last:Snapshot,
 * pending:Pending|null,step:Step|null,advanced:Set<number>,conflict:boolean,cleaning:boolean}} Record */
/** @typedef {<T>(record:Pick<Record,'claim'|'context'>,cleanup:Cleanup,read:()=>T|null,requireScope?:boolean)=>Promise<T>} Wait */
/** @typedef {{windowRef:string,storedCount:number,takenCount:number,batch?:ReturnType<NonNullable<Pending['batch']>>,
 * deposited?:{slot:'input'|'fuel',count:number},confirmedGridClick?:number}} Progress */

/** @type {WeakMap<object,Pending>} */ const pickups=new WeakMap();
/** @type {WeakMap<object,{origin:Pending,cleanup:Cleanup,step:Step}>} */ const returns=new WeakMap();

/** 发送桥只接受由原事务在拾取前签发的凭据。
 * @param {object} token @param {Context} context @param {Lease} lease @param {Snapshot} before */
export function workstationSource(token,context,lease,before){
  const entry=pickups.get(token);
  if(!entry||entry.context!==context||entry.lease!==lease||entry.armed||!currentWindow(entry.before,before)||
    entry.before.stateId!==before.stateId||entry.before.cursor!==before.cursor||entry.before.slots[entry.slot]!==before.slots[entry.slot])return null;
  return entry.slot;
}

/** 每个清理点击只对应一个原拾取、一次收尾和一个背包格。不能用复制的栅栏改写槽号。
 * @param {object} token @param {object} fence @param {Cleanup} cleanup @param {Snapshot} before */
export function takeWorkstationReturn(token,fence,cleanup,before){
  const grant=returns.get(fence),origin=pickups.get(token);
  if(!grant||!origin||grant.origin!==origin||grant.cleanup!==cleanup)return null;
  returns.delete(fence);
  const {step}=grant,{slot}=step,offset=before.layout.playerSlotOffset;
  if(step.armed||offset===null||slot<offset||slot>=offset+36||!currentWindow(origin.before,before)||
    step.before.stateId!==before.stateId||step.before.cursor!==before.cursor||step.before.slots[slot]!==before.slots[slot])return null;
  return slot;
}

/** @param {Snapshot} a @param {Snapshot} b */
function currentWindow(a,b){
  return !!a.windowRef&&a.windowRef===b.windowRef&&a.windowId===b.windowId&&a.generation===b.generation&&
    a.layout.type===b.layout.type&&a.layout.playerSlotOffset===b.layout.playerSlotOffset&&
    a.scope.sessionRef===b.scope.sessionRef&&a.scope.epoch===b.scope.epoch&&a.scope.configurationEpoch===b.scope.configurationEpoch&&
    a.scope.dimensionEpoch===b.scope.dimensionEpoch&&a.scope.entityRevision===b.scope.entityRevision;
}

/** 背包材料只回原格。炉产物、工作台产物或输入只向拾取前已经核实的背包容量归还。
 * @param {Pending} entry */
function destinations(entry){
  const {before,slot}=entry,offset=before.layout.playerSlotOffset;
  const {stack,count}=entry.prediction.cursor;
  const preview=before.layout.type==='minecraft:crafter_3x3'?1:0;
  if(!stack||!count||offset===null||slot>=offset+36||before.slots.length!==offset+36+preview)throw new Error('工作站背包尚未同步。');
  const original=inventoryStackState(before.slots[slot]);
  if(!sameInventoryItem(stack,original.stack)||count>original.count)throw new Error('拾取物品与原槽不一致。');
  const max=Math.min(99,inventoryMaxStackSize(stack));
  // 从背包提取腾出的空间就在原格内，不能按拾取前的剩余容量扣第二次。
  if(slot>=offset)return original.count<=max?[slot]:null;
  let remaining=count;
  const targets=[];
  for(const empty of [false,true])for(let i=offset;i<offset+36&&remaining>0;i++){
    const cell=before.slots[i];
    if(!cell||cell.kind==='unresolved'||(cell.kind==='empty')!==empty)continue;
    const dest=inventoryStackState(cell);
    if(dest.stack&&(stack.id==='minecraft:bundle'||!sameInventoryItem(stack,dest.stack)))continue;
    const free=max-dest.count;
    if(free>0){targets.push(i);remaining-=free;}
  }
  return remaining>0?null:targets;
}

/** @param {Snapshot} state @param {number} slot */
const at=(state,slot)=>inventoryStackState(slot===-1?state.cursor:state.slots[slot]);

/** 只追踪空光标到再次清空之间的点击，确认后立即释放本段保留，不影响下一批。
 * @param {{snapshot:()=>Snapshot,recovery?:Recovery,wait:Wait,returning:Set<Snapshot>,
 * predict:typeof import('./inventoryTransactions.js').predictInventoryPickup,
 * prove:(entry:Pending,current:Snapshot)=>Click|null}} ports */
export function createWorkstationRecovery({snapshot,recovery,wait,returning,predict,prove}){
  /** @type {Record|null} */let active=null;
  /** @type {WeakMap<Context,Progress>} */const progress=new WeakMap();
  /** @type {WeakMap<Context,Proof>} */const proofs=new WeakMap();

  /** @param {Record} record @param {boolean} settled */
  function release(record,settled){
    if(active!==record)return;
    active=null;
    pickups.delete(record.pickup);
    recovery?.release(record.claim,settled);
  }

  /** 目标和光标允许按两种顺序到达。同一击里已经到达预测值的格子不能退回旧值。
   * @param {Record} record @param {Snapshot} state */
  function matches(record,state){
    if(record.conflict||!currentWindow(record.origin.before,state))return false;
    const step=record.step?.armed?record.step:null;
    if(step&&record.pending?.transition&&!record.pending.transition(state))return false;
    // 炉输出和本击写入的其他普通格也要锁存中途冲突。可即时消耗的炉料和制作预览由专用回执核验。
    const watched=step&&!record.pending?.take&&!record.watched.includes(step.slot)?[...record.watched,step.slot]:record.watched;
    // 成品已上光标后，入包不能改变付款格或预览。取货本身的变化由报价事务按线序核对。
    if(record.origin.before.layout.type==='minecraft:merchant'&&record.origin.slot===2&&record.pending!==record.origin){
      for(const slot of [0,1,2])if(!sameInventoryStackState(at(state,slot),at(record.last,slot)))return false;
    }
    for(const i of watched){
      const actual=at(state,i);
      if(step&&(i===-1||i===step.slot)&&sameInventoryStackState(actual,i===-1?step.prediction.cursor:step.prediction.slot)){
        record.advanced.add(i);
      }else if(record.advanced.has(i)||!sameInventoryStackState(actual,at(step&&i===step.slot?step.before:record.last,i)))return false;
    }
    return true;
  }
  /** 窗口回包也可能使其他归还格变为未解析。不能因此中断本次点击的收敛。
   * @param {Record} record @param {Snapshot} state */
  function verify(record,state){
    try{if(matches(record,state))return true;}catch{}
    record.conflict=true;
    return false;
  }
  function observe(){
    const record=active;
    if(!record)return;
    try{verify(record,snapshot());}
    catch{record.conflict=true;}
  }
  /** @param {Pending} entry @param {Snapshot} state */
  function current(entry,state){return !active||active.pending===entry&&verify(active,state);}
  /** @param {Pending} entry @param {boolean} workstation */
  function begin(entry,workstation){
    const {context,lease,before}=entry;
    if(!active){
      if(!workstation||entry.quickMove||before.cursor?.kind!=='empty'||!entry.prediction.cursor.count)return true;
      const targets=destinations(entry);
      if(!targets)return false;
      if(!recovery)return true;
      if(!before.windowRef||!recovery.prepareWorkstation)return false;
      const watched=[-1,...targets];
      if(before.layout.type==='minecraft:crafting'&&entry.slot>0&&entry.slot<10||
         before.layout.type==='minecraft:stonecutter'&&entry.slot===0||
         before.layout.type==='minecraft:merchant'&&entry.slot<2||
         before.layout.type==='minecraft:crafter_3x3'&&entry.slot<9)watched.push(entry.slot);
      const token=Object.freeze({});
      pickups.set(token,entry);
      const claim=recovery.prepareWorkstation(token,context,lease);
      let proof=proofs.get(context);
      if(!proof||proof.windowRef!==before.windowRef){
        proof={windowRef:before.windowRef,effects:new Set(),recovered:false};
        proofs.set(context,proof);
      }
      active={context,lease,claim,pickup:token,proof,targets,watched,origin:entry,pending:null,step:null,advanced:new Set(),last:before,conflict:false,cleaning:false};
    }
    if(active.context!==context||active.lease!==lease||active.cleaning||active.pending||!verify(active,before))return false;
    active.pending=active.step=entry;
    return true;
  }
  /** @param {Record} record @param {Snapshot} state @param {object|null} effect */
  function accept(record,state,effect){
    if(!verify(record,state))return false;
    record.proof.effects.add(effect);
    record.last=state;
    record.pending=record.step=null;
    record.advanced.clear();
    return true;
  }
  /** @param {Pending} entry @param {Click} result */
  function finish(entry,result){
    const record=active;
    if(!record||record.pending!==entry||result.status==='unknown')return true;
    if(result.status==='notSent'){
      if(entry===record.origin)release(record,true);
      else{record.pending=record.step=null;record.advanced.clear();}
      return true;
    }
    if(!result.matchesPrediction||!result.after){record.conflict=true;return true;}
    if(!accept(record,result.after,result.effectRef))return false;
    if(result.after.cursor?.kind==='empty')release(record,true);
    return true;
  }
  /** @param {Context} context @param {Lease} lease */
  function has(context,lease){return active?.context===context&&active.lease===lease;}
  /** @param {Context} context @param {string|null} ref */
  function read(context,ref){
    const facts=progress.get(context);
    return facts?.windowRef===ref?Object.freeze({...facts}):null;
  }
  /** 只有收尾归还和该窗口的原点击都进入本操作的已确认账本，才能把取回目标判为达成。
   * @param {Context} context @param {string} ref @param {Settlement} cleanup */
  function confirmed(context,ref,cleanup){
    const proof=proofs.get(context);
    if(!proof?.recovered||proof.windowRef!==ref||!proof.effects.size||cleanup.status!=='settled'||
      cleanup.issues.length||cleanup.unknownEffects?.length!==0||!cleanup.confirmedChanges)return false;
    const verified=new Set(cleanup.confirmedChanges.filter(entry=>entry.description.kind==='window'&&
      entry.change.objectRef==='inventory').map(entry=>entry.effectRef));
    return [...proof.effects].every(effect=>effect!==null&&verified.has(effect));
  }
  /** @param {Context} context @param {Lease} lease @param {Cleanup} cleanup @param {(clicks:readonly Click[])=>void} confirm */
  async function cleanupWorkstation(context,lease,cleanup,confirm){
    const record=active;
    if(!record||!has(context,lease)||!recovery)return 0;
    if(record.cleaning||cleanup.operationRef!==context.operationRef||cleanup.sessionRef!==context.sessionRef||
      cleanup.epoch!==context.epoch||cleanup.dimensionEpoch!==context.dimensionEpoch||cleanup.clock!==context.clock||
      !context.signal.aborted)throw new Error('收尾不属于原工作站操作。');
    let valid;
    try{valid=recovery.validate(record.claim,cleanup);}
    catch(error){release(record,false);throw error;}
    if(!valid.valid&&valid.reason==='unissuedCleanup')throw new Error('工作站收尾上下文未签发。');
    record.cleaning=true;
    let settled=false,returned=0;
    const origin=record.origin,offset=origin.before.layout.playerSlotOffset;
    const outputSlot=origin.before.layout.type==='minecraft:crafting'?0:origin.before.layout.type==='minecraft:stonecutter'?1:2;
    const output=origin.before.layout.type!=='minecraft:crafter_3x3'&&origin.slot===outputSlot;
    /** @type {Progress} */const facts={windowRef:/** @type {string} */(origin.before.windowRef),storedCount:0,takenCount:0};
    if(output)progress.set(context,facts);
    try{
      if(!valid.valid)throw new Error('原工作站窗口或归还租约已失效。');
      const last=record.pending;
      if(last){
        const receipt=last.sendReceipt??await wait(record,cleanup,()=>last.sendReceipt);
        if(receipt.status==='notSent'){
          if(last===origin){settled=true;return 0;}
          record.step=record.pending=null;record.advanced.clear();
        }else{
          const click=last.confirmed??await wait(record,cleanup,()=>{
            const state=snapshot();
            if(!verify(record,state))throw new Error('工作站光标或归还格已经改变。');
            return prove(last,state);
          });
          if(!click.matchesPrediction||!click.after||!accept(record,click.after,click.effectRef))throw new Error('工作站点击结果未确认。');
          confirm([click]);
          if(origin.before.layout.type==='minecraft:crafter_3x3'){
            facts.confirmedGridClick=last.slot;
            progress.set(context,facts);
          }
          if(last===origin){
            facts.takenCount=last.prediction.cursor.count;
            if(last.batch)facts.batch=last.batch(click.after);
          }else if(last.instantFurnace&&last.slot<2){
            facts.deposited={slot:last.slot===0?'input':'fuel',count:at(last.before,-1).count-at(click.after,-1).count};
            progress.set(context,facts);
          }else if(!last.take&&!last.quickMove&&offset!==null&&last.slot>=offset&&last.slot<offset+36){
            // 正常入包可合并到拾取后腾出的格子。预留格只限制收尾新发的归还点击。
            const held=at(last.before,-1),stored=at(click.after,last.slot);
            returned=held.count-at(click.after,-1).count;
            if(returned<=0||stored.count-at(last.before,last.slot).count!==returned||
              !sameInventoryItem(held.stack,origin.prediction.cursor.stack)||!sameInventoryItem(stored.stack,held.stack))
              throw new Error('工作站光标与背包增量不符。');
            facts.storedCount+=returned;
          }
        }
      }
      for(const slot of record.targets){
        const before=snapshot();
        if(!verify(record,before)||!recovery.validate(record.claim,cleanup).valid)throw new Error('工作站归还资格已改变。');
        const held=at(before,-1);
        if(!held.count)break;
        const cell=at(before,slot);
        if(cell.stack&&!sameInventoryItem(cell.stack,held.stack))throw new Error('归还格组件已改变。');
        const prediction=predict(before,slot,0),placed=held.count-prediction.cursor.count;
        if(!placed)continue;
        if(placed<0||prediction.slot.count!==cell.count+placed||!sameInventoryItem(prediction.slot.stack,held.stack))
          throw new Error('工作站光标与背包增量不符。');
        const step={before,slot,prediction,armed:false};
        record.step=step;
        let sequence=before.lastSequence;
        const fence=Object.freeze({beforeSend:()=>{
          const now=snapshot();
          if(step.armed||active!==record||record.step!==step||!verify(record,now)||now.stateId!==before.stateId||
            now.cursor!==before.cursor||now.slots[slot]!==before.slots[slot])return false;
          sequence=now.lastSequence;step.armed=true;return true;
        }});
        returns.set(fence,{origin,cleanup,step});
        returning.add(before);
        try{
          const receipt=await recovery.send(record.claim,cleanup,fence);
          if(!step.armed||receipt.status==='notSent')throw new Error('工作站光标未能归还。');
          const after=await wait(record,cleanup,()=>{
            const now=snapshot();
            if(!verify(record,now))throw new Error('工作站归还结果不符。');
            if((now.cursor?.source.sequence??0)<=sequence||(now.slots[slot]?.source.sequence??0)<=sequence)return null;
            if(!sameInventoryStackState(at(now,slot),prediction.slot)||!sameInventoryStackState(at(now,-1),prediction.cursor))
              throw new Error('工作站归还数量不符。');
            return now;
          });
          if(!accept(record,after,receipt.effectRef??null))throw new Error('工作站归还期间目标已改变。');
          confirm([{status:'confirmed',submission:receipt.status,reason:null,matchesPrediction:true,prediction,before,after,
            issues:[],effectRef:receipt.effectRef??null}]);
          returned+=placed;facts.storedCount+=placed;
        }finally{returns.delete(fence);returning.delete(before);}
      }
      const final=snapshot();
      if(!verify(record,final)||final.cursor?.kind!=='empty')throw new Error('工作站光标归还未完成。');
      record.proof.recovered=true;
      settled=true;
      return returned;
    }finally{release(record,settled);}
  }
  return Object.freeze({begin,finish,observe,current,has,read,confirmed,cleanupWorkstation});
}
