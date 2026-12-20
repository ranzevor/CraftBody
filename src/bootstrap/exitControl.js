import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {Readonly<{playerPort:Readonly<{snapshot:()=>Player}>,worldPort:Readonly<{receiveSequence:()=>number}>}>} Domain */
/** @typedef {Pick<import('./blockInteractionTransport.js').Game,'issuerPort'|'send'>} Game */
/** @typedef {Pick<ReturnType<typeof import('../application/actionContext.js').createContextFactory>,
 * 'beginOperation'|'cancel'|'retire'|'validate'>} Contexts */
/** @typedef {Pick<ReturnType<typeof import('../scheduler/controlArbiter.js').createControlArbiter>['controlPort'],
 * 'acquire'|'validateLease'|'release'>} Controls */
/** @template {Domain} D
 * @typedef {{botRef:string,getGame:()=>Game|null,getDomain:()=>D|null,ready:()=>boolean,contexts:Contexts,controls:Controls}} Ports */
/** @typedef {'already'|'busy'|'unavailable'|'cancelled'|'expired'|'notSent'|'unconfirmed'|'writeUnconfirmed'|null} Reason */
/** @template {object} T
 * @typedef {{scope:Player['scope'],entityId:number,source:T}} Binding */
/** @template {Domain} D
 * @template {object} T
 * @typedef {{binding:Binding<T>,context:Context,lease:Lease,domain:D,game:Game,entered:boolean,
 * before:number,attempted:boolean,submitted:boolean}} Write */

/** 离床和下车使用各自的直接控制权，只允许向原角色的同一次睡眠或乘坐写入一次。
 * read 返回 false 表示本来就已离开，null 表示尚无可用观测。
 * @template {Domain} D
 * @template {object} T
 * @template {object} Result
 * @param {Ports<D>} ports
 * @param {{kind:'wake'|'dismount',read:(domain:D,player:Player)=>T|false|null,same:(a:T,b:T,phase:'submit'|'pending')=>boolean,
 * packet:(entityId:number)=>{name:string,params:Record<string,unknown>},result:(reason:Reason)=>Result,
 * observe:(domain:D,player:Player,source:T,floor:number)=>'waiting'|'confirmed'|'changed'}} action */
export function createExitControl(ports,action){
  const {contexts,controls}=ports,{kind,result}=action;
  /** @type {WeakMap<Intent,Write<D,T>>} */const writes=new WeakMap();
  /** @type {Binding<T>|null} */let pending=null;
  let active=false;

  /** @param {Write<D,T>} row */
  function connected(row){
    return ports.ready()&&ports.getDomain()===row.domain&&ports.getGame()?.issuerPort===row.game.issuerPort;
  }
  /** @param {Binding<T>} binding @param {Player} player */
  function own(binding,player){
    return binding.scope===player.scope&&binding.entityId===player.identity.entityId&&!player.deathObserved;
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const row=writes.get(intent);
    if(!row||row.entered||intent.kind!==kind||row.context!==context||!connected(row)||
      !context.authorizationScope.permissions.includes(kind)||!contexts.validate(context).valid||
      !controls.validateLease(row.lease,context,[kind]).valid)return false;
    const player=row.domain.playerPort.snapshot(),source=action.read(row.domain,player);
    return !!source&&own(row.binding,player)&&action.same(row.binding.source,source,'submit');
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const row=writes.get(intent);
    if(!row||!valid(intent,context))throw new Error('当前角色状态与本次控制不符。');
    return action.packet(row.binding.entityId);
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const row=writes.get(intent);
    if(!row||!valid(intent,row.context))throw new Error('写入与当前角色或原状态不符。');
    row.before=row.domain.worldPort.receiveSequence();
    if(!valid(intent,row.context)||row.before!==row.domain.worldPort.receiveSequence())throw new Error('提交前角色状态已改变。');
    row.entered=true;
    let receipt;
    try{receipt=writer(intent);}
    catch(error){row.attempted=readOrderedWriteAttempt(error)!==false;throw error;}
    const attempted=readOrderedWriteAttempt(receipt);
    row.attempted=attempted!==false;
    if(attempted!==true)throw new Error('没有确认控制写入。');
    return receipt;
  }
  /** @param {Intent} intent @param {Context} context */
  function submitted(intent,context){
    const row=writes.get(intent);
    if(!row||row.context!==context||!row.attempted||row.submitted)throw new Error('控制提交缺少本次写入凭据。');
    row.submitted=true;
  }
  /** @param {number} timeoutMs @param {AbortSignal} signal @returns {Promise<Result>} */
  async function run(timeoutMs,signal){
    if(signal.aborted)return result('cancelled');
    if(active)return result('busy');
    const game=ports.getGame(),domain=ports.getDomain();
    if(!game||!domain||!ports.ready())return result('unavailable');
    const player=domain.playerPort.snapshot(),source=action.read(domain,player);
    if(source===null||player.deathObserved)return result('unavailable');
    if(!source){pending=null;return result('already');}
    if(pending&&own(pending,player)&&action.same(pending.source,source,'pending'))return result('busy');
    const binding={scope:player.scope,entityId:player.identity.entityId,source};
    const context=contexts.beginOperation({botRef:ports.botRef,permissions:[kind]},timeoutMs);
    /** @type {Write<D,T>|null} */let row=null;
    /** @type {Intent|null} */let intent=null;
    const abort=()=>contexts.cancel(context.operationRef,'cancelled');
    function failed(){
      if(row?.attempted){pending=binding;return result(row.submitted?'unconfirmed':'writeUnconfirmed');}
      if(context.clock.nowMonoMs()>=context.deadlineMonoMs)return result('expired');
      return result(signal.aborted?'cancelled':'notSent');
    }
    active=true;
    try{
      signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted||!contexts.validate(context).valid)return failed();
      const held=controls.acquire([kind],context);
      if(held.status!=='granted')return result('busy');
      row={binding,domain,game,context,lease:held.lease,entered:false,before:0,attempted:false,submitted:false};
      intent=game.issuerPort.issueIntent({kind,targetRef:'player:'+binding.entityId,expectedRevision:null},context);
      writes.set(intent,row);
      const receipt=await game.send(intent,context,held.lease);
      if(!row.submitted||/** @type {import('../contracts/effects.js').SendReceipt} */(receipt.commitResult)?.status!=='accepted')return failed();
      // 离开有时伴随位置校正。旧租约撤销后只核实原角色的后续状态，不再使用它写包。
      const observing=()=>!signal.aborted&&(!context.signal.aborted||context.signal.reason==='positionCorrection')&&
        context.clock.nowMonoMs()<context.deadlineMonoMs;
      while(observing()&&connected(row)){
        const after=domain.playerPort.snapshot();
        if(!own(binding,after))break;
        const state=action.observe(domain,after,source,row.before);
        if(state==='changed'||!observing()||!connected(row))break;
        if(state==='confirmed'){pending=null;return result(null);}
        await context.clock.waitUntil(Math.min(context.deadlineMonoMs,context.clock.nowMonoMs()+25),signal);
      }
      return failed();
    }catch{return failed();}
    finally{
      active=false;
      if(intent)writes.delete(intent);
      signal.removeEventListener('abort',abort);
      if(row)controls.release(row.lease,context);
      contexts.retire(context.operationRef);
    }
  }
  return Object.freeze({run,valid,encode,write,submitted});
}
