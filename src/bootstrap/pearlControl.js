import { createItemCooldown } from './itemCooldown.js';
import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { pearlStopped, pearlArrival, pearlError } from '../contracts/pearl-navigation.js';
import { choosePearl, createPearlConsumption } from '../inventory/pearl.js';
import { prepareHand, eatingStopReason, sameEatingEntity } from '../inventory/eating.js';
import { sameInventoryItem } from '../inventory/inventoryItem.js';
import { sameHotbarSelection } from '../inventory/playerInventory.js';
import { matchesPearlPosition } from '../world/pearlFlight.js';
import { planPearl } from './pearlSafety.js';

/** @typedef {import('../contracts/pearl-navigation.js').PearlRequest} Request */
/** @typedef {import('../contracts/pearl-navigation.js').ReceivePearl} Receive */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../inventory/sustainedItem.js').SustainedChoice} Choice */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../inventory/eating.js').FoodPorts & Pick<import('./eatingTransport.js').Ports,
 * 'getDomain'|'getGame'|'register'|'confirm'|'nextSequence'|'validate'|'clock'> & {
 * ground:()=>import('../contracts/player-application.js').DangerGround|null,
 * session:()=>import('../contracts/kernel.js').SessionSnapshot,viewReady:(yaw:number,pitch:number)=>boolean,
 * withControls:(context:Context,run:(lease:Lease)=>Promise<void>)=>Promise<void>,
 * orient:(yaw:number,pitch:number,context:Context,lease:Lease)=>Promise<boolean>}} Ports */
/** @typedef {{context:Context,request:Request,domain:Domain,game:Game,choice:Choice,lease:Lease,sequence:number,
 * yaw:number,pitch:number,selection:Choice['selection'],intent:Intent,receive:Receive,
 * consumption:ReturnType<typeof createPearlConsumption>,sent:boolean,attempted:boolean,effect:object|null,confirmed:boolean,
 * before:number,spawn:number|null,spawnSequence:number,removed:number|null,used:boolean,reason:string|null,handed:boolean,restored:boolean,
 * origin:import('../contracts/kernel.js').Position,velocity:import('../contracts/kernel.js').Position|null,
 * wake:()=>void,notify:()=>void}} Flight */

/** @param {Ports} ports */
export function createPearlControl(ports){
  /** @type {Flight|null} */let active=null;
  // 正数和清零包由服务端按游戏刻发送，暂停或降速期间不能用本地时长推定已经冷却。
  const cooling=createItemCooldown();
  const now=()=>ports.clock.nowMonoMs();
  /** @param {Flight} w @param {string} reason */
  function fail(w,reason){w.reason??=reason;w.wake();w.notify();}
  /** @param {Flight} w */
  function original(w){
    return w.domain===ports.getDomain()&&w.game.issuerPort===ports.getGame()?.issuerPort&&
      sameEatingEntity(w.domain.playerPort.snapshot().scope,w.choice.before.scope);
  }
  /** @param {Intent} intent */
  function owns(intent){return active?.intent===intent;}
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const w=active;
    if(!w||w.context!==context||w.intent!==intent||w.attempted||w.reason||w.handed||
      context.signal.aborted||now()>=Math.min(context.deadlineMonoMs,w.lease.expiresAtMonoMs))return false;
    try{
      if(!original(w)||!ports.validate(context,w.lease)||!ports.viewReady(w.yaw,w.pitch)||
        cooling.has(w.domain)||!w.consumption.canUse(ports.snapshot())||
        w.choice.hand==='main'&&(!sameHotbarSelection(w.selection,ports.selection())||
          w.selection.selected!==w.choice.slot-36||w.selection.source==='initial'||w.selection.source==='uncertain'))return false;
      const checked=planPearl(w.domain,w.request,context,ports.ground());
      if(!checked.ok){fail(w,checked.reason);return false;}
      return checked.flight.pitch===w.pitch&&checked.flight.yaw===w.yaw&&!eatingStopReason(context);
    }catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const w=active;
    if(!w||!valid(intent,context))throw new Error('末影珍珠的使用条件已经变化。');
    return {name:'use_item',params:{hand:w.choice.hand==='main'?0:1,sequence:w.sequence,rotation:{x:w.yaw,y:w.pitch}}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const w=active;
    if(!w||!valid(intent,w.context))throw new Error('末影珍珠的原手、落点或物品已经变化。');
    w.before=w.domain.worldPort.receiveSequence();
    try{
      const receipt=writer(intent);
      w.sent=w.attempted=readOrderedWriteAttempt(receipt)===true;
      if(!w.sent)throw new Error('末影珍珠没有写入收据。');
      return receipt;
    }catch(error){w.attempted=readOrderedWriteAttempt(error)??true;throw error;}
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const w=active;
    if(!w||intent!==w.intent||context!==w.context||!w.attempted)return;
    w.effect??=ports.register(intent,context,uncertain);observe(w.domain);
  }
  /** @param {Domain|null} domain */
  function observe(domain){
    const w=active;
    if(!w||domain!==w.domain||w.handed||w.reason||w.confirmed)return;
    try{
      if(!original(w)){fail(w,'stale');return;}
      if(!w.attempted){
        if(!w.consumption.canUse(ports.snapshot()))fail(w,'equipment');
        return;
      }
      const status=w.consumption.observe(ports.snapshot());
      if(status==='changed'){fail(w,'equipment');return;}
      if(status==='consumed')w.used=true;
      if(w.used&&w.effect&&w.sent&&w.spawn!==null&&w.spawnSequence>w.before){
        w.confirmed=ports.confirm(w.effect,/** @type {string} */(w.intent.targetRef),domain.worldPort.receiveSequence());
        if(!w.confirmed)fail(w,'pending');
        w.wake();
      }
    }catch{fail(w,'stale');}
  }
  /** @param {Domain|null} domain @param {number} id @param {number} sequence */
  function spawn(domain,id,sequence){
    const w=active;
    if(!w||w.domain!==domain||!w.attempted||sequence<=w.before)return;
    if(w.spawn===id){fail(w,'pending');return;}
    if(w.handed)return;
    try{
      const player=domain.playerPort.snapshot();
      const entity=domain.entityPort.readSnapshot(w.context).value?.entities.find(e=>e.entityId===id);
      if(!entity||entity.type.name!=='minecraft:ender_pearl'||entity.spawnData!==player.identity.entityId)return;
      if(w.spawn!==null||!entity.velocity||entity.lastSequence!==sequence||pearlError(w.origin,entity.targetPosition)>0.5){
        fail(w,'pending');return;
      }
      w.spawn=id;w.spawnSequence=sequence;w.origin=entity.targetPosition;w.velocity=entity.velocity;
      observe(domain);
    }catch{fail(w,'stale');}
  }
  /** @param {Domain|null} domain @param {readonly number[]} ids @param {number} sequence */
  function remove(domain,ids,sequence){
    const w=active;
    if(w&&w.domain===domain&&w.spawn!==null&&ids.includes(w.spawn)&&sequence>w.spawnSequence){
      w.removed??=sequence;
      if(!w.handed)fail(w,'pending');
      else w.notify();
    }
  }
  const cooldown=cooling.update;
  /** @param {Flight} w @param {()=>boolean} ready */
  async function wait(w,ready){
    const {context}=w;
    if(ready()||w.reason||context.signal.aborted)return;
    await new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{
      let cancel=()=>{};
      function finish(){cancel();context.signal.removeEventListener('abort',finish);w.wake=()=>{};resolve();}
      w.wake=finish;
      context.signal.addEventListener('abort',finish,{once:true});
      cancel=context.clock.scheduleAt(context.deadlineMonoMs,()=>fail(w,'expired'));
      if(ready()||w.reason||context.signal.aborted)finish();
    });
  }
  /** 传送只保留已确认那颗珍珠的观察资格。旧操作的控制和发送权限由队列撤销。
   * @returns {import('../scheduler/actionQueue.js').PositionObservation|null} */
  function positionObservation(){
    const w=active;
    if(!w||!w.confirmed||!w.effect||w.reason||w.removed!==null||!w.velocity||w.handed||!original(w)||w.context.signal.aborted||
      now()>=w.context.deadlineMonoMs)return null;
    const input=w.domain.applyingPositionCorrection(),initial=ports.session();
    if(!input||input.flags&7||input.sequence<=w.spawnSequence||initial.epoch!==w.context.epoch||
      initial.dimensionEpoch!==w.context.dimensionEpoch||initial.executionGeneration!==w.context.executionGeneration+1||
      initial.state!=='ready'||initial.isolated)return null;
    const {x,y,z,sequence,teleportId}=input;
    if(typeof x!=='number'||typeof y!=='number'||typeof z!=='number'||![x,y,z].every(Number.isFinite))return null;
    /** @type {Result|null} */let seen=null;
    const point=Object.freeze({x,y,z});
    if(!matchesPearlPosition(w.origin,w.velocity,point))return null;
    function current(){
      const session=ports.session();
      return w!==null&&active===w&&original(w)&&w.handed&&!w.reason&&now()<w.context.deadlineMonoMs&&
        session.executionGeneration===initial.executionGeneration&&session.dimensionEpoch===initial.dimensionEpoch&&
        session.epoch===initial.epoch&&session.state==='ready'&&!session.isolated;
    }
    return {context:w.context,effect:w.effect,
      pearl:{targetRef:/** @type {string} */(w.intent.targetRef),close:()=>{if(active===w)active=null;},
        listen:notify=>{w.notify=notify;return ()=>{if(w.notify===notify)w.notify=()=>{};};},
        commit:result=>result===seen&&current()&&w.receive(point,w.restored)},
      onHandoff:()=>{w.handed=true;w.wake();},
      poll(){
        if(!current())throw new Error('珍珠传送所属角色已变更。');
        const actor=w.domain.playerPort.snapshot(),actual=actor.position.lastCorrection;
        if(actor.deathObserved||actor.abilities.gamemode!==0||actual?.sequence!==sequence||actual.teleportId!==teleportId||
           actual.x!==x||actual.y!==y||actual.z!==z)throw new Error('原传送位置未确认。');
        if(!actor.position.replyCompleted||!actor.coverage.player||w.removed===null||w.removed<=sequence)return null;
        seen=pearlArrival(w.request,point,w.restored);return seen;
      }};
  }

  /** @param {Request} request @param {Receive} receive */
  function prepare(request,receive){
    /** @type {ReturnType<Ports['snapshot']>|null} */let before=null;
    /** @type {ReturnType<typeof choosePearl>|null} */let pinned=null;
    try{
      before=ports.snapshot();
      if(request.from!==undefined)pinned=choosePearl(request,before,ports.selection());
    }catch{before=null;}
    /** @param {Context} context */
    return context=>run(request,context,receive,before,pinned);
  }
  /** @param {Request} request @param {Context} context @param {Receive} receive
   * @param {ReturnType<Ports['snapshot']>|null} before @param {ReturnType<typeof choosePearl>|null} pinned */
  async function run(request,context,receive,before,pinned){
    const domain=ports.getDomain(),game=ports.getGame();
    if(!before||active||!domain||!game)return pearlStopped('stale');
    const player=domain.playerPort.snapshot(),state=ports.snapshot();
    if(before.scope!==state.scope||!sameEatingEntity(state.scope,player.scope)||before.generation!==state.generation||
       before.windowId!==0||player.scope.epoch!==context.epoch||player.scope.dimensionEpoch!==context.dimensionEpoch||
       player.scope.sessionRef!==context.sessionRef)return pearlStopped('stale');
    if(cooling.has(domain))return pearlStopped('cooling');
    if(pinned&&!pinned.ok)return pearlStopped(pinned.reason);
    const available=choosePearl(request,state,ports.selection());
    if(!available.ok)return pearlStopped(available.reason);
    const choice=available.choice;
    if(pinned&&!sameInventoryItem(choice.stack,pinned.choice.stack))return pearlStopped('equipment');
    const plan=planPearl(domain,request,context,ports.ground());
    if(!plan.ok)return pearlStopped(plan.reason);
    const safe=()=>domain===ports.getDomain()&&game.issuerPort===ports.getGame()?.issuerPort&&
      !domain.playerPort.snapshot().metadataFlags.living.usingItemRequested&&!domain.playerPort.snapshot().deathObserved&&
      domain.playerPort.snapshot().abilities.gamemode===0;
    const prepared=await prepareHand(choice,ports,context,safe);
    if(!prepared.ok)return pearlStopped(eatingStopReason(context)??'equipment',false,0,prepared.unknown);
    const {yaw,pitch,path}=plan.flight;
    /** @type {{visit:Flight|null}} */const holder={visit:null};
    let reason='busy';
    try{
      await ports.withControls(context,async lease=>{
        if(!safe()||!ports.validate(context,lease)||!await ports.orient(yaw,pitch,context,lease))return;
        const sequence=ports.nextSequence(game.issuerPort);
        if(sequence===null){reason='notSent';return;}
        const intent=game.issuerPort.issueIntent({kind:'itemUse',targetRef:'pearl:'+choice.hand+':'+sequence,expectedRevision:null},context);
        /** @type {Flight} */
        const w={request,context,domain,game,choice,lease,sequence,selection:ports.selection(),intent,receive,
          yaw,pitch,consumption:createPearlConsumption(choice,ports.snapshot()),origin:path[0],before:-1,attempted:false,
          sent:false,confirmed:false,effect:null,used:false,spawn:null,spawnSequence:0,removed:null,velocity:null,handed:false,notify:()=>{},
          reason:null,restored:!prepared.needsRestore,wake:()=>{}};
        active=w;holder.visit=w;
        if(!valid(intent,context)){fail(w,'equipment');return;}
        try{
          const receipt=await game.send(intent,context,lease);
          if(!w.sent||(/** @type {import('../contracts/effects.js').SendReceipt} */(receipt.commitResult))?.status!=='accepted'){
            fail(w,w.attempted?'pending':'notSent');return;
          }
        }catch(error){
          if(w.before>=0&&readOrderedWriteAttempt(error)===true)w.attempted=true;
          if(w.attempted&&!w.effect)submitted(intent,context,true);
          fail(w,w.attempted?'pending':'notSent');return;
        }
        observe(domain);
        await wait(w,()=>w.confirmed||w.handed);
      });
    }catch{reason='notSent';}
    const w=holder.visit;
    try{
      if(!w?.attempted){
        const restore=await prepared.restore(0);
        return pearlStopped(eatingStopReason(context)??(restore?'restore':w?.reason??reason),false,0,!!restore);
      }
      if(!w.confirmed)return pearlStopped(eatingStopReason(context)??w.reason??'pending',w.sent,w.used?1:null,true);
      if(prepared.needsRestore&&!w.handed&&!context.signal.aborted){
        w.restored=await prepared.restore(1)===null;
      }
      await wait(w,()=>w.handed);
      return pearlStopped(w.handed?'pending':eatingStopReason(context)??w.reason??'pending',true,1,true);
    }finally{if(w&&!w.handed&&active===w)active=null;}
  }
  return Object.freeze({prepare,owns,valid,write,submitted,encode,observe,spawn,remove,cooldown,positionObservation});
}
