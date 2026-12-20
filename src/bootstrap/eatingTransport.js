import { countMatchingInventory } from '../inventory/inventoryItem.js';
import { createEatingSettlement, servingConfirmed } from '../inventory/eatingSettlement.js';
import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../inventory/eating.js').FoodChoice} Choice */
/** @typedef {ReturnType<typeof createEatingSettlement>} Settlement */
/** @typedef {{context:Context,lease:Lease,domain:Domain,game:Game,choice:Choice,targetFood:number|undefined,reached:number|null,sequence:number,intent:Intent,token:object,
 * yaw:number,pitch:number,settlement:Settlement|null,effect:object|null,proof:number|null,attempted:boolean,sent:boolean,confirmed:boolean,
 * reason:string|null,wake:()=>void,releaseEntered:boolean,released:boolean,handState:'pending'|'using'|'ended',foreignUse:boolean,modeChanged:boolean}} Serving */
/** @typedef {Readonly<{sent:boolean,attempted:boolean,confirmed:boolean,reached:number|null,reason:string|null,facts:ReturnType<Settlement['snapshot']>|null}>} ServingResult */
/** @typedef {{clock:import('../contracts/kernel.js').ClockPort,getDomain:()=>Domain|null,getGame:()=>Game|null,
 * nextSequence:(issuer:object)=>number|null,validate:(context:Context,lease:Lease)=>boolean,
 * register:(intent:Intent,context:Context,uncertain:boolean)=>object,confirm:(effect:object,ref:string,sequence:number)=>boolean,
 * reserve:(context:Context,lease:Lease)=>object,release:(token:object,settled:boolean)=>unknown,
 * validateRecovery:(token:object,cleanup:Cleanup)=>boolean,sendRelease:(ref:string,token:object,cleanup:Cleanup)=>Promise<void>}} Ports */

/** 位置校正可能在出队前再次轮换凭据。只有原写入还未开始且换到新的有效凭据时才继续，
 * 已进入写入的动作即使没有收据也不得再次释放。
 * @param {()=>object} current @param {()=>boolean} valid @param {()=>boolean} entered
 * @param {(token:object)=>Promise<void>} send */
export async function releaseOriginalItem(current,valid,entered,send){
  while(valid()){
    const token=current();
    try{
      await send(token);
      if(entered())return;
    }catch(error){
      if(entered()||token===current()&&valid())throw error;
    }
    if(token===current()){
      if(valid())throw new Error('停止使用未进入写入。');
      return;
    }
  }
}

/** @param {Domain} domain */
function sample(domain){
  const player=domain.playerPort.snapshot();
  return {inventory:domain.inventoryPort.snapshot(),windows:domain.inventoryPort.window(),
    health:player.vitals.lastHealthInput,effects:player.effects,sequence:domain.worldPort.receiveSequence()};
}

/** 同一时间只有当前使用者可以写出、结算和释放一份食物。 @param {Ports} ports */
export function createEatingTransport(ports){
  /** @type {Serving|null} */let active=null;
  /** @type {WeakMap<Context,Serving>} */const closing=new WeakMap();
  /** @type {WeakMap<object,Serving>} */const reservations=new WeakMap();
  /** @type {WeakMap<Intent,{use:Serving,cleanup:Cleanup}>} */const releases=new WeakMap();

  /** @param {Serving} use */
  function current(use){
    return ports.getDomain()===use.domain&&ports.getGame()?.issuerPort===use.game.issuerPort;
  }
  /** @param {Serving} use @param {string} reason */
  function stop(use,reason){use.reason??=reason;use.wake();}
  /** @param {Serving} use */
  function ready(use){
    const {context,lease,domain,choice}=use;
    if(active!==use||use.reason||use.settlement||!current(use)||!ports.validate(context,lease)||
      context.signal.aborted||lease.state!=='granted'||ports.clock.nowMonoMs()>=Math.min(context.deadlineMonoMs,lease.expiresAtMonoMs))return false;
    const player=domain.playerPort.snapshot(),rotation=player.position.position;
    if(player.abilities.gamemode!==0||player.deathObserved||player.metadataFlags.living.usingItemRequested||
      rotation.yaw!==use.yaw||rotation.pitch!==use.pitch)return false;
    const window=domain.inventoryPort.window();
    return domain.inventoryPort.snapshot().scope===choice.before.scope&&window?.generation===choice.before.generation&&window.window===null;
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    try{return active?.intent===intent&&active.context===context&&ready(active);}catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const use=active;
    if(!use||!valid(intent,context))throw new Error('食用请求缺少当前手持物品资格。');
    return {name:'use_item',params:{hand:use.choice.hand==='main'?0:1,sequence:use.sequence,rotation:{x:use.yaw,y:use.pitch}}};
  }

  /** @param {Serving} use @param {number} [completedAt] */
  function check(use,completedAt){
    if(!use.attempted||!use.settlement||!use.effect)return;
    try{
      if(!current(use)){stop(use,'stale');return;}
      const view=sample(use.domain),player=use.domain.playerPort.snapshot();
      const hand=player.metadataFlags.living.requestedHand;
      if(use.proof!==null){
        const conflict=use.settlement.review(view);
        if(conflict){stop(use,conflict);return;}
      }
      // 使用位清除后仍可能收到本份的库存和健康包。再次举手已是另一轮使用。
      if(hand&&(hand!==use.choice.hand||use.handState==='ended')){use.foreignUse=true;stop(use,'handChanged');return;}
      if(hand)use.handState='using';
      else if(use.handState==='using')use.handState='ended';
      if(use.foreignUse||player.deathObserved){stop(use,'stale');return;}
      if(player.abilities.gamemode!==0)use.modeChanged=true;
      if(use.modeChanged){use.settlement.canRelease(view);stop(use,'survivalRequired');return;}
      if(use.proof!==null){
        if(!hand)use.wake();
        return;
      }
      // 完成包只给出实体，须与本次实际写出后观察到的原手使用位一起核对。
      const completion=completedAt===view.sequence;
      const unbound=!use.sent||use.handState!=='using';
      if(completion&&!hand)use.handState='ended';
      const observed=use.settlement.observe(completion?
        {...view,completedUseSequence:completedAt,completionUnbound:unbound}:view);
      if(observed.reason){stop(use,observed.reason);return;}
      // 仅标记首次证据齐全的线序。同批可能仍有移入其他槽的回包，原手结束后才交给执行端确认。
      if(servingConfirmed(observed)){
        use.proof=view.sequence;
        if(!hand)use.wake();
      }
    }catch{stop(use,'stale');}
  }
  /** @param {Domain|null} domain @param {number} [completedAt] */
  function observe(domain,completedAt){
    const use=active;
    if(!use||use.domain!==domain||!domain)return;
    if(!use.settlement&&domain.playerPort.snapshot().abilities.gamemode!==0)stop(use,'survivalRequired');
    else check(use,completedAt);
  }
  /** @param {Domain|null} domain @param {number} sequence */
  function acknowledge(domain,sequence){
    if(active?.domain===domain&&active.attempted&&active.sequence===sequence)check(active);
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const use=active;
    if(!use||use.intent!==intent||use.context!==context||!use.attempted)return;
    use.effect??=ports.register(intent,context,uncertain);
    check(use);
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const release=releases.get(intent);
    if(release){
      const {use,cleanup}=release;
      if(!canRelease(use,cleanup))throw new Error('原手或清理资格已变化。');
      use.releaseEntered=true;
      const receipt=writer(intent);
      use.released=readOrderedWriteAttempt(receipt)===true;
      if(!use.released)throw new Error('未取得停止食用的写入收据。');
      return receipt;
    }
    const use=active;
    if(!use||!valid(intent,use.context))throw new Error('食用动作已过期。');
    const view=sample(use.domain),settlement=createEatingSettlement(view,use.choice);
    const {reason,foodBefore}=settlement.snapshot();
    if(use.targetFood!==undefined&&foodBefore!==null&&foodBefore>=use.targetFood){
      use.reached=foodBefore;
      throw new Error('当前已达到饥饿目标。');
    }
    if(use.choice.expectedCount!==undefined&&countMatchingInventory(view.inventory,use.choice.stack)!==use.choice.expectedCount){
      stop(use,'inventoryChanged');throw new Error('食用前的允许存量已经变化。');
    }
    if(reason||!ready(use)||view.sequence!==use.domain.worldPort.receiveSequence()){
      stop(use,reason??'stale');throw new Error('食用前的物品或饥饿值已变化。');
    }
    use.settlement=settlement;
    try{
      const receipt=writer(intent);
      use.attempted=use.sent=readOrderedWriteAttempt(receipt)===true;
      if(!use.sent)throw new Error('食用缺少实际写入收据。');
      return receipt;
    }catch(error){use.attempted=readOrderedWriteAttempt(error)??true;throw error;}
  }

  /** 当前批次结束时按原证据线序提交。清理期间也可能补齐本份的最后一个回包。
   * @param {Serving} use */
  function commit(use){
    if(use.confirmed||use.proof===null||!use.effect||!use.settlement)return;
    try{
      if(current(use)){
        const conflict=use.settlement.review(sample(use.domain));
        if(conflict){stop(use,conflict);return;}
      }
      if(!servingConfirmed(use.settlement.snapshot()))return;
      use.confirmed=ports.confirm(use.effect,/** @type {string} */(use.intent.targetRef),use.proof);
      if(!use.confirmed)stop(use,'unconfirmed');
    }catch{stop(use,'stale');}
  }

  /** @param {Serving|null} use @param {string} reason @returns {ServingResult} */
  function result(use,reason){
    // 中断可以先于原手结束位到达。保留这份使用至清理，继续核对迟到的库存反证。
    if(use&&active===use&&use.handState!=='using')commit(use);
    return {sent:!!use?.sent,attempted:!!use?.attempted,confirmed:!!use?.confirmed,reached:use?.reached??null,
      facts:use?.attempted&&use.settlement?use.settlement.snapshot():null,reason:use?.confirmed?null:use?.reason??reason};
  }
  /** @param {Choice} choice @param {Context} context @param {Lease} lease @param {number} [targetFood] */
  async function execute(choice,context,lease,targetFood){
    const domain=ports.getDomain(),game=ports.getGame();
    if(!domain||!game||active||!ports.validate(context,lease))return result(null,'stale');
    const player=domain.playerPort.snapshot(),{yaw,pitch}=player.position.position;
    if(player.metadataFlags.living.usingItemRequested)return result(null,'handBusy');
    if(player.abilities.gamemode!==0)return result(null,'survivalRequired');
    if(yaw===null||pitch===null)return result(null,'notSent');
    const sequence=ports.nextSequence(game.issuerPort);
    if(sequence===null)return result(null,'sequenceExhausted');
    const intent=game.issuerPort.issueIntent({kind:'itemUse',targetRef:'eat:'+choice.hand+':'+sequence,expectedRevision:null},context);
    let wake=()=>{},cancel=()=>{};
    const done=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{wake=resolve;});
    /** @type {Serving} */const use={context,lease,domain,game,choice,sequence,intent,targetFood,reached:null,token:ports.reserve(context,lease),
      yaw,pitch,settlement:null,effect:null,proof:null,attempted:false,sent:false,confirmed:false,reason:null,wake,
      releaseEntered:false,released:false,handState:'pending',foreignUse:false,modeChanged:false};
    active=use;
    const abort=()=>stop(use,context.signal.reason==='deadline'?'expired':'cancelled');
    try{
      cancel=ports.clock.scheduleAt(Math.min(context.deadlineMonoMs,lease.expiresAtMonoMs),()=>stop(use,'expired'));
      context.signal.addEventListener('abort',abort,{once:true});
      if(context.signal.aborted)abort();
      if(!ready(use))return result(use,'stale');
      const sent=await game.send(intent,context,lease);
      if(!use.sent||(/** @type {import('../contracts/effects.js').SendReceipt} */(sent.commitResult))?.status!=='accepted')return result(use,use.attempted?'unconfirmed':'notSent');
      check(use);
      await done;
      return result(use,'unconfirmed');
    }catch(error){
      if(use.settlement&&readOrderedWriteAttempt(error)===true)use.attempted=true;
      if(use.attempted&&!use.effect)submitted(intent,context,true);
      return result(use,use.attempted?'unconfirmed':'notSent');
    }finally{
      cancel();context.signal.removeEventListener('abort',abort);
      if(use.attempted&&!use.confirmed){
        closing.set(context,use);reservations.set(use.token,use);
      }else{active=null;ports.release(use.token,true);}
    }
  }

  /** @param {Serving} use */
  function originalUse(use){
    if(!current(use)||!use.attempted||use.confirmed||use.foreignUse||use.handState==='ended')return false;
    const player=use.domain.playerPort.snapshot(),hand=player.metadataFlags.living.requestedHand;
    return !player.deathObserved&&(!hand||hand===use.choice.hand)&&use.settlement?.canRelease(sample(use.domain))===true;
  }
  /** 定向停止只匹配正在使用的这份食物，实际释放仍由原操作的清理凭据授权。
   * @param {string} operationRef @param {import('../contracts/eating.js').EatingHand} [hand] */
  function canReleaseItem(operationRef,hand){
    const use=active;
    if(!use||use.context.operationRef!==operationRef||hand!==undefined&&hand!==use.choice.hand||
      use.context.signal.aborted||use.reason||use.releaseEntered||closing.has(use.context)||
      use.lease.state!=='granted'||!ports.validate(use.context,use.lease)||
      ports.clock.nowMonoMs()>=Math.min(use.context.deadlineMonoMs,use.lease.expiresAtMonoMs))return false;
    return originalUse(use)&&active===use;
  }
  /** @param {Serving} use @param {Cleanup} cleanup */
  function canRelease(use,cleanup){
    return active===use&&closing.get(use.context)===use&&!use.releaseEntered&&cleanup.operationRef===use.context.operationRef&&
      ports.validateRecovery(use.token,cleanup)&&originalUse(use);
  }
  /** @param {object} token @param {Cleanup} cleanup @param {string|null} [target] */
  function validRelease(token,cleanup,target){
    try{
      const use=reservations.get(token);
      return !!use&&(target===undefined||target===use.intent.targetRef)&&canRelease(use,cleanup);
    }catch{return false;}
  }
  /** @param {Intent} intent @param {object} token @param {Cleanup} cleanup */
  function bindRelease(intent,token,cleanup){
    const use=reservations.get(token);
    if(!use||intent.kind!=='itemUse'||!validRelease(token,cleanup,intent.targetRef))throw new Error('停止食用缺少原操作凭据。');
    releases.set(intent,{use,cleanup});
  }
  /** @param {Intent} intent @param {Cleanup} cleanup */
  function encodeRelease(intent,cleanup){
    const binding=releases.get(intent);
    if(!binding||binding.cleanup!==cleanup||!canRelease(binding.use,cleanup))throw new Error('原食用清理已失效。');
    return {name:'block_dig',params:{status:5,location:{x:0,y:0,z:0},face:0,sequence:0}};
  }
  /** @param {Context} context @param {Cleanup} cleanup */
  async function cleanup(context,cleanup){
    const use=closing.get(context);if(!use)return;
    let settled=true;
    try{
      check(use);
      if(validRelease(use.token,cleanup)){
        settled=false;
        await releaseOriginalItem(()=>use.token,()=>validRelease(use.token,cleanup),()=>use.releaseEntered,
          token=>ports.sendRelease(/** @type {string} */(use.intent.targetRef),token,cleanup));
        settled=use.releaseEntered?use.released:!originalUse(use);
      }
    }finally{
      commit(use);
      if(active===use)active=null;
      closing.delete(context);reservations.delete(use.token);ports.release(use.token,settled);
    }
  }
  /** @param {Context} context */
  function pendingResult(context){
    const use=closing.get(context);
    return use?()=>result(use,'unconfirmed'):null;
  }
  /** @param {(token:object)=>object|null} correct */
  function correctPosition(correct){
    const use=active;
    try{
      if(!use||!use.sent||use.releaseEntered||!originalUse(use))return false;
      const token=correct(use.token);
      if(!token)return false;
      if(reservations.delete(use.token))reservations.set(token,use);
      use.token=token;stop(use,'stale');
      return true;
    }catch{return false;}
  }
  function invalidate(){if(active)stop(active,'stale');}
  return Object.freeze({execute,pendingResult,observe,acknowledge,valid,encode,write,submitted,canReleaseItem,validRelease,bindRelease,encodeRelease,cleanup,correctPosition,invalidate});
}
