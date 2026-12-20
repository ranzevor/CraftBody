import { createActionResult } from '../contracts/action-result.js';
import { dropItemId, dropMessage } from '../contracts/drop.js';
import { captureDrop, checkDrop, createDropSettlement } from '../inventory/drop.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/drop.js').DropInput} Input */
/** @typedef {import('../contracts/drop.js').DropData} Data */
/** @typedef {import('../inventory/drop.js').DropPlan} Plan */
/** @typedef {import('../inventory/drop.js').DropStats} Stats */
/** @typedef {import('../inventory/drop.js').DropFacts} Facts */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {ReturnType<typeof import('../inventory/inventoryTransactions.js').createInventoryTransactions>} Transactions */
/** @typedef {ReturnType<typeof createDropSettlement>} Settlement */
/** @typedef {{domain:Domain,game:Game,context:Context,lease:Lease,plan:Plan,part:Settlement|null,reason:string|null}} Active */
/** @typedef {{active:Active,reader:NonNullable<ReturnType<Domain['reserveDropStatistics']>>,entered:boolean}} Sample */
/** @typedef {Pick<import('./blockInteractionTransport.js').BlockInteractionPorts,'getDomain'|'getGame'|'confirm'>&{
 * snapshot:()=>Snapshot,ready:()=>boolean,dropOne:Transactions['dropOne'],validate:(context:Context,lease:Lease)=>boolean,
 * withControls:(context:Context,run:(lease:Lease)=>Promise<Action>)=>Promise<Action>}} Ports */

/** @param {Ports} ports */
export function createDropControl(ports){
  /** @type {Active|null} */let current=null;
  /** @type {WeakMap<Intent,Sample>} */const samples=new WeakMap();

  /** @param {Context} context @param {Lease} lease */
  function stopped(context,lease){
    if(context.clock.nowMonoMs()>=Math.min(context.deadlineMonoMs,lease.expiresAtMonoMs)||context.signal.reason==='deadline')return 'expired';
    return context.signal.aborted?'cancelled':null;
  }
  /** @param {Active} work */
  function invalid(work){
    const {domain,game,context,lease}=work;
    const stop=stopped(context,lease);
    if(stop)return stop;
    if(current!==work||ports.getDomain()!==domain||ports.getGame()?.issuerPort!==game.issuerPort||
      lease.state!=='granted'||!ports.validate(context,lease))return 'stale';
    return ports.ready()?null:'survivalRequired';
  }
  /** 每次库存同步都先检查同一连接的这一件，不能只在最终统计到达时查看最新值。
   * @param {Domain|null} domain */
  function observe(domain){
    const work=current;
    if(!work||domain!==work.domain)return;
    try{
      work.reason??=invalid(work);
      const state=ports.snapshot();
      const issue=work.part?work.part.observe(state).reason:checkDrop(work.plan,state);
      work.reason??=issue;
    }catch{work.reason??='inventoryUnavailable';}
  }
  /** @param {Intent} intent */
  function owns(intent){return samples.has(intent);}
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const pending=samples.get(intent);
    if(!pending||pending.entered||pending.active.context!==context||intent.kind!=='window')return false;
    const work=pending.active;
    try{
      const issue=invalid(work);
      if(issue)return false;
      if(!work.part)work.reason??=checkDrop(work.plan,ports.snapshot());
      return !!work.part||work.reason===null;
    }catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    if(!valid(intent,context))throw new Error('本次丢弃统计请求已失效。');
    return {name:'client_command',params:{actionId:'request_stats'}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const sample=samples.get(intent);
    if(!sample||!valid(intent,sample.active.context))throw new Error('丢弃统计缺少原操作资格。');
    sample.entered=true;
    let receipt;
    try{receipt=writer(intent);}
    catch(error){sample.reader.written(error);sample.reader.cancel();throw error;}
    if(!sample.reader.written(receipt))throw new Error('没有取得统计请求的写入收据。');
    return receipt;
  }

  /** 统计请求复用丢弃事务的窗口和手部租约，只查询本人数据。它不代表物品已移动。
   * @param {Active} work @returns {Promise<Stats|null>} */
  async function statistics(work){
    if(invalid(work))return null;
    const {plan,context,lease,game,domain}=work;
    const reader=domain.reserveDropStatistics(plan.item);
    if(!reader)return null;
    const cancel=reader.cancel;
    let release=()=>{};
    try{
      context.signal.addEventListener('abort',cancel,{once:true});
      release=context.clock.scheduleAt(Math.min(lease.expiresAtMonoMs,context.deadlineMonoMs),cancel);
      if(invalid(work))return null;
      const intent=game.issuerPort.issueIntent({kind:'window',targetRef:'inventory:drop:statistics',expectedRevision:null},context);
      samples.set(intent,{active:work,reader,entered:false});
      const result=await game.send(intent,context,lease);
      const receipt=/** @type {import('../contracts/effects.js').SendReceipt} */(result.commitResult);
      if(receipt?.status!=='accepted')return null;
      const stats=await reader.result;
      return invalid(work)?null:stats;
    }catch{return null;}
    finally{cancel();context.signal.removeEventListener('abort',cancel);release();}
  }

  /** @param {Input} input */
  function prepareDrop(input){
    const domain=ports.getDomain();
    let captured;
    try{captured=captureDrop(input,ports.snapshot());}
    catch{captured=/** @type {const} */({ok:false,reason:'inventoryUnavailable'});}
    const source=captured;
    /** @param {Context} context */
    return async context=>{
      let confirmed=0;
      /** @type {boolean|null} */let sent=false;
      /** @type {Facts|null} */let last=null;
      /** @param {string|null} reason @param {boolean} [unknown] */
      function finish(reason,unknown=false){
        /** @type {Data} */const data={
          item:dropItemId(input.item),fromSlot:input.from,requestedCount:source.ok?source.plan.requestedCount:input.count??null,
          confirmedCount:confirmed,droppedCount:unknown?null:confirmed,sentToServer:sent,
          inventoryConfirmed:last?.inventoryConfirmed??false,statsConfirmed:last?.statsConfirmed??false,
          reason:reason===null||dropMessage(reason)?reason:unknown?'unconfirmed':'notSent'
        };
        return createActionResult(unknown?'unknown':!reason?'achieved':confirmed?'partial':'unmet',data);
      }
      if(!source.ok)return finish(source.reason);
      const {scope}=source.plan.before,game=ports.getGame();
      if(!domain||!game||domain!==ports.getDomain()||scope.sessionRef!==context.sessionRef||
         scope.epoch!==context.epoch||scope.dimensionEpoch!==context.dimensionEpoch)return finish('stale');
      if(current)return finish('inventoryBusy');
      return ports.withControls(context,async lease=>{
        /** @type {Active} */const work={domain,game,context,lease,plan:source.plan,part:null,reason:null};
        if(current)return finish('inventoryBusy');
        current=work;
        let inFlight=false,submitted=false;
        try{
          const initial=invalid(work)??checkDrop(work.plan,ports.snapshot());
          if(initial)return finish(initial);
          let baseline=await statistics(work);
          if(!baseline)return finish(stopped(context,lease)??work.reason??'statisticsUnavailable');
          while(confirmed<source.plan.requestedCount){
            const issue=work.reason??invalid(work)??checkDrop(work.plan,ports.snapshot());
            if(issue)return finish(issue);
            /** @type {{part:Settlement|null}} */const serving={part:null};
            const click=await ports.dropOne({plan:work.plan,onWriting:state=>{
              const error=work.reason??invalid(work);
              if(error)return error;
              const part=createDropSettlement(work.plan,state,baseline,domain.worldPort.receiveSequence());
              const {reason}=part.snapshot();
              if(reason)return reason;
              serving.part=work.part=part;
              inFlight=true;submitted=false;
              return null;
            }},context,lease);
            if(click.status==='notSent'){
              inFlight=false;
              return finish(stopped(context,lease)??work.reason??click.reason??'notSent');
            }
            submitted=click.submission==='sent';
            sent=submitted?true:null;
            const part=serving.part;
            if(!part)return finish('unconfirmed',true);
            const after=await statistics(work);
            last=part.observe(ports.snapshot(),after);
            const failure=work.reason??invalid(work)??last.reason;
            if(click.submission!=='sent'||failure||!last.confirmed||!after||click.status!=='confirmed'||!click.matchesPrediction||!click.effectRef||
              !ports.confirm(click.effectRef,'inventory',after.sequence))return finish(failure??'unconfirmed',true);
            inFlight=false;confirmed++;
            if(confirmed===source.plan.requestedCount)return finish(null);
            if(!last.next)return finish('inventoryChanged');
            work.plan=last.next;work.part=null;baseline=after;
          }
          return finish(null);
        }catch{
          if(inFlight){
            if(!submitted)sent=null;
            last=work.part?.snapshot()??null;
          }
          return finish(stopped(context,lease)??(inFlight?'unconfirmed':'inventoryUnavailable'),inFlight);
        }finally{if(current===work)current=null;}
      });
    };
  }
  return Object.freeze({prepareDrop,observe,owns,valid,encode,write});
}
