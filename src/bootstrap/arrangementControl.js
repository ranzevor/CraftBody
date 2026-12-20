import { createActionResult } from '../contracts/action-result.js';
import { arrangementMessage } from '../contracts/arrangement.js';
import { stockMessage, unavailableStock } from '../contracts/stock.js';
import { planArrangement } from '../inventory/arrangement.js';
import { planStock } from '../inventory/stock.js';
import { inventoryStackState, sameInventoryStackState } from '../inventory/inventoryItem.js';
import { sameWindow } from '../inventory/inventoryTransactions.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {import('../contracts/arrangement.js').ArrangeRequest|import('../contracts/stock.js').StockRequest} Request */
/** @typedef {import('../contracts/arrangement.js').ArrangeReason} Reason */
/** @typedef {import('../contracts/arrangement.js').ArrangeData} Data */
/** @typedef {import('../contracts/stock.js').StockProgress} StockProgress */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} State */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryRecoveryResult} Recovery */
/** @typedef {import('../inventory/arrangement.js').ArrangementStep & {index?:number}} Step */
/** @typedef {ReturnType<typeof import('../inventory/inventoryTransactions.js').createInventoryTransactions>} Transactions */
/** @typedef {{snapshot:()=>Snapshot,canAct:()=>boolean,transactions:Transactions,confirm:(clicks:Recovery['clicks'])=>void,
 * withControls:(context:Context,run:(lease:Lease)=>Promise<Result>)=>Promise<Result>}} Ports */
/** @typedef {{state:State,sequence:number}} Prediction */
/** @typedef {{context:Context,initial:Snapshot,expected:Map<number,State>,step:Step|null,conflict:Reason|null,
 * uncertain?:{first:number,last:number},
 * slots:Map<number,Prediction>,cursor:Prediction|null,returning?:Map<number,Prediction>,returnState?:Snapshot,captureReturn?:boolean}} Work */

/** @param {State} value @param {number} count */
function counted(value,count){return {stack:count?value.stack:null,count};}

/** 只推进本次确认的转移量，其他槽的同步不能算成本次动作的进度。
 * @param {Map<number,State>} expected @param {Step} step @param {Recovery} recovered @param {StockProgress[]|null} items */
function advance(expected,step,recovered,items){
  const progress=recovered.progress;
  const from=expected.get(step.from),to=expected.get(step.to);
  if(!from||!to||!progress||recovered.status!=='settled')return false;
  if(!items&&step.kind==='swap'&&progress.kind==='swap'){
    if(progress.swapped){expected.set(step.from,to);expected.set(step.to,from);}
  }else if(step.kind==='transfer'&&progress.kind==='transfer'&&progress.moved<=step.count){
    if(items){
      const row=step.index===undefined?null:items[step.index];
      if(!row||row.index!==step.index||row.movedCount===null||row.remainingCount===null||progress.moved>row.remainingCount)return false;
      items[row.index]={...row,movedCount:row.movedCount+progress.moved,remainingCount:row.remainingCount-progress.moved};
    }
    if(progress.moved){
      expected.set(step.from,counted(from,from.count-progress.moved));
      expected.set(step.to,counted(from,to.count+progress.moved));
    }
  }else return false;
  return true;
}

/** @param {Context} context @returns {Reason|null} */
function interruption(context){
  if(context.signal.aborted&&context.signal.reason!=='cleanup')return context.signal.reason==='deadline'?'expired':'cancelled';
  return context.clock.nowMonoMs()>=context.deadlineMonoMs?'expired':null;
}

/** @param {Snapshot} initial @param {Snapshot} current */
function bound(initial,current){
  return sameWindow(initial,current)&&initial.windowRef===current.windowRef&&initial.layout.type===current.layout.type&&
    current.stateId!==null&&current.lastFullSequence!==null;
}

/** @param {Ports} ports */
export function createArrangementControl(ports){
  const {transactions}=ports;
  /** @type {Work|null} */let active=null;
  /** @type {WeakMap<Context,{claim:object,step:Step,work:Work,recovered:Recovery|null}>} */const pending=new WeakMap();

  /** 其他参与格变化只阻止下一击。转移两端或光标在回执期间被改写时，恢复预测值也不能证明本步数量。
   * @param {Work} work @param {number} slot @param {number} sequence */
  function changed(work,slot,sequence){
    work.conflict??='inventoryChanged';
    const step=work.step;
    if(!work.cursor||step?.kind!=='transfer'||slot!==-1&&slot!==step.from&&slot!==step.to)return;
    const interval=work.uncertain??={first:sequence,last:sequence};
    interval.first=Math.min(interval.first,sequence);
    interval.last=Math.max(interval.last,sequence);
  }
  /** 只确认冲突前已收到的回执和冲突后另行发出的独立归还。
   * @param {Work} work @param {Recovery} recovery */
  function confirm(work,recovery){
    const interval=work.uncertain;
    ports.confirm(interval?recovery.clicks.filter(click=>click.after&&click.after.lastSequence<interval.first||
      click.before&&click.before.lastSequence>=interval.last):recovery.clicks);
  }

  /** 清理期间只允许原槽和光标各发生一次候选归还变化，最终由归还点击的发送基线及预测核验。
   * @param {Work} work @param {number} slot @param {Snapshot['cursor']} item @param {State} expected */
  function matches(work,slot,item,expected){
    if(!item||item.kind==='unresolved')return false;
    const returned=work.returning?.get(slot);
    let state;
    try{
      state=inventoryStackState(item);
      if(sameInventoryStackState(state,returned?.state??expected))return true;
    }catch{return false;}
    if(returned||!work.returning||slot!==-1&&slot!==work.step?.from)return false;
    work.returning.set(slot,{state,sequence:item.source.sequence});
    return true;
  }
  /** 每次写出只允许所点槽和光标按预测变化。尚未收到对应回包时保留上次状态。
   * @param {Work} work @param {Snapshot} current */
  function check(work,current){
    if(work.conflict&&!(work.conflict==='inventoryChanged'&&work.step?.kind==='transfer'))return false;
    if(!bound(work.initial,current))work.conflict='windowChanged';
    else if(!ports.canAct())work.conflict='modeUnsupported';
    else{
      for(const [slot,expected] of work.expected){
        const prediction=work.slots.get(slot),item=current.slots[slot];
        if(prediction&&item&&item.source.sequence<=prediction.sequence)continue;
        if(!matches(work,slot,item,prediction?.state??expected))changed(work,slot,current.lastSequence);
      }
      if(work.cursor&&(!current.cursor||current.cursor.source.sequence>work.cursor.sequence&&
        !matches(work,-1,current.cursor,work.cursor.state)))changed(work,-1,current.lastSequence);
    }
    return !work.conflict;
  }
  /** @param {Work} work */
  function observeWork(work){
    try{check(work,work.returnState??ports.snapshot());}catch{work.conflict='inventoryUnavailable';}
  }
  function observe(){if(active)observeWork(active);}
  /** @type {NonNullable<import('../contracts/inventory-transaction.js').InventoryTransactionPorts['validateLayout']>} */
  function validateLayout(context,current,slot,prediction){
    const work=active;if(!work)return true;
    if(work.context!==context||!work.step||slot!==work.step.from&&slot!==work.step.to)return false;
    try{
      if(!check(work,current))return false;
      work.slots.set(slot,{state:prediction.slot,sequence:current.lastSequence});
      work.cursor={state:prediction.cursor,sequence:current.lastSequence};
      return true;
    }catch{work.conflict='inventoryUnavailable';return false;}
  }
  /** @param {Context} context @param {Cleanup} cleanup */
  async function cleanup(context,cleanup){
    const unfinished=pending.get(context);
    if(!unfinished)return;
    pending.delete(context);
    const {work}=unfinished;
    work.returning=new Map();
    try{
      const recovery=await transactions.recover(unfinished.claim,cleanup);
      unfinished.recovered=recovery;
      const last=recovery.restored?recovery.clicks.at(-1):null;
      for(const [slot,change] of work.returning){
        if(!last?.before||!last.prediction||change.sequence<=last.before.lastSequence||
          !sameInventoryStackState(change.state,slot<0?last.prediction.cursor:last.prediction.slot))changed(work,slot,change.sequence);
      }
      confirm(work,recovery);
      if(recovery.status!=='settled')throw new Error('排列结束时未能确认光标归还。');
      if(work.captureReturn)work.returnState=ports.snapshot();
    }finally{
      delete work.returning;
      if(active===work)active=null;
    }
  }

  /** @param {Request} input @param {Lease} [held] */
  function prepareArrangement(input,held){
    const requestedSlots='layout' in input?input.layout.length:0;
    /** @param {Reason} reason @param {readonly number[]} [slots] */
    function rejected(reason,slots){
      if('stock' in input)return createActionResult('unmet',unavailableStock(input,reason));
      /** @type {Data} */const data={requestedSlots,matchedSlots:null,remainingSlots:slots?.length?slots:null,
        changedSlots:[],sentToServer:false,reason,message:arrangementMessage(reason)};
      return createActionResult('unmet',data);
    }
    /** @type {Snapshot|null} */let captured=null;
    try{captured=ports.snapshot();}catch{}
    /** @param {Context} context */
    return async context=>{
      if(!captured)return rejected('inventoryUnavailable');
      const initial=captured;
      if(initial.scope.sessionRef!==context.sessionRef||initial.scope.epoch!==context.epoch||
        initial.scope.dimensionEpoch!==context.dimensionEpoch)return rejected('windowChanged');
      let planned;
      /** @type {StockProgress[]|null} */let items=null;
      if('stock' in input){
        const stop=interruption(context);
        if(stop)return rejected(stop);
        planned=planStock(input,initial);
        if(!planned.ok)return rejected(planned.reason);
        items=[...planned.items];
      }else{
        planned=planArrangement(input,initial);
        if(!planned.ok)return rejected(planned.reason,planned.slots);
      }
      const {targets,steps}=planned;
      const indices=[...targets.keys()];
      const expected=new Map(indices.map(slot=>[slot,inventoryStackState(initial.slots[slot])]));
      /** @type {Work} */const work={context,initial,expected,step:null,conflict:null,slots:new Map(),cursor:null,captureReturn:!!held};
      function finishStep(){
        work.step=null;work.slots.clear();work.cursor=null;
        observeWork(work);
      }
      /** @type {boolean|null} */let sent=false;
      /** @param {Recovery['clicks']} clicks */
      function track(clicks){
        if(clicks.some(c=>c.submission==='sent'))sent=true;
        else if(!sent&&clicks.some(c=>c.submission==='unknown'))sent=null;
      }
      /** @param {Reason|null} reason @param {boolean} [unknown] */
      function result(reason,unknown=false){
        if(items&&reason&&sent===false&&!unknown)return rejected(reason);
        /** @type {number[]|null} */let remaining=null;
        const uncertain=unknown?work.step:null;
        try{
          const state=work.returnState??ports.snapshot();
          if(bound(initial,state)&&inventoryStackState(state.cursor).count===0&&!unknown){
            remaining=indices.filter(slot=>!sameInventoryStackState(inventoryStackState(state.slots[slot]),
              /** @type {State} */(targets.get(slot))));
            if(remaining.length)reason??='inventoryChanged';
          }else reason??='windowChanged';
        }catch{reason??='inventoryUnavailable';}
        if(unknown)reason='unconfirmed';
        const sentToServer=sent===true?true:unknown?null:sent;
        if(items){
          const rows=items.map(row=>row.index===uncertain?.index?{...row,movedCount:null,remainingCount:null}:row);
          if(rows.some(row=>row.remainingCount!==0))reason??=rows.some(row=>(row.missingCount??0)>0)?'quantityMismatch':'capacityExceeded';
          const moved=rows.some(row=>(row.movedCount??0)>0);
          /** @type {import('../contracts/stock.js').StockData} */
          const data={items:rows,sentToServer,reason,message:stockMessage(reason)};
          return createActionResult(unknown?'unknown':!reason?'achieved':moved?'partial':'unmet',data);
        }
        const changed=indices.filter(slot=>slot!==uncertain?.from&&slot!==uncertain?.to&&
          !sameInventoryStackState(inventoryStackState(initial.slots[slot]),/** @type {State} */(expected.get(slot))));
        /** @type {Data} */const data={requestedSlots,matchedSlots:remaining?requestedSlots-remaining.length:null,
          remainingSlots:remaining,changedSlots:unknown&&!changed.length?null:changed,sentToServer,
          reason,message:arrangementMessage(reason)};
        return createActionResult(unknown?'unknown':!reason?'achieved':changed.length?'partial':'unmet',data);
      }
      /** @param {Reason} reason */
      function interrupted(reason){
        const unfinished=pending.get(context);
        if(!unfinished)return result(reason);
        const draft=result(reason,true);
        return createActionResult(draft.outcome,draft.data,summary=>{
          const recovered=unfinished.recovered;
          if(recovered)track(recovered.clicks);
          if(!recovered||work.uncertain||summary.status!=='settled'||summary.unknownEffects?.length||
            !advance(expected,unfinished.step,recovered,items))return result('unconfirmed',true);
          finishStep();
          const complete=indices.every(slot=>sameInventoryStackState(/** @type {State} */(expected.get(slot)),
            /** @type {State} */(targets.get(slot))));
          return result(work.conflict??(complete?null:reason));
        });
      }
      /** @param {Lease} lease */
      async function run(lease){
        active=work;
        try{
          observe();
          if(work.conflict)return result(work.conflict);
          if(inventoryStackState(ports.snapshot().cursor).count)return result('cursorOccupied');
          for(const step of steps){
            const stop=interruption(context);
            if(stop||work.conflict)return result(stop??work.conflict);
            const {from,to,count}=step,swap=step.kind==='swap';
            const request=swap?{from,to}:{from,to,count};
            const prepared=swap?transactions.prepareSwapRecovery(request,context,lease):transactions.prepareRecovery(request,context,lease);
            if(prepared.status!=='prepared'){
              const reason=prepared.result.reason;
              return result(interruption(context)??(reason==='cursorOccupied'?'cursorOccupied':
                reason==='inventoryBusy'?'controlUnavailable':'transferFailed'));
            }
            work.step=step;
            pending.set(context,{claim:prepared.claim,step,work,recovered:null});
            const action=await (swap?transactions.swapStacks(request,context,lease):transactions.moveStack(request,context,lease));
            track(action.clicks);
            const finished=transactions.finishRecovery(prepared.claim,context);
            if(finished.status!=='settled')return interrupted(work.conflict??interruption(context)??'transferFailed');
            confirm(work,finished);
            pending.delete(context);
            if(work.uncertain||!advance(expected,step,finished,items))return result('unconfirmed',true);
            finishStep();
            if(work.conflict)return result(work.conflict);
            if(action.status!=='completed')return result(interruption(context)??'transferFailed');
          }
          return result(null);
        }catch{return interrupted(work.conflict??interruption(context)??'transferFailed');}
        // 未决点击的回包和光标归还仍属于本次排列，清理完成后再解除观察。
        finally{if(!pending.has(context))active=null;}
      }
      if(active)return rejected('controlUnavailable');
      try{return held?await run(held):await ports.withControls(context,run);}
      catch{return interrupted(interruption(context)??'controlUnavailable');}
    };
  }
  return Object.freeze({prepareArrangement,validateLayout,observe,cleanup});
}
