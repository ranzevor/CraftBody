import { createItemCooldown } from './itemCooldown.js';
import { verifiedShieldWear } from '../inventory/eating.js';
import { sameHotbarSelection } from '../inventory/playerInventory.js';
import { createEatingTransport, releaseOriginalItem } from './eatingTransport.js';
import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { inventoryStackState, sameInventoryStackState } from '../inventory/inventoryItem.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../inventory/sustainedItem.js').SustainedChoice} Choice */
/** @typedef {import('./eatingTransport.js').Ports & Pick<import('../inventory/eating.js').FoodPorts,'snapshot'|'selection'>} Ports */
/** @typedef {{intent:Intent,attempted:boolean,sent:boolean,baseline:number,effect:object|null,confirmed:boolean}} Phase */
/** @typedef {{domain:Domain,issuer:Game['issuerPort'],context:Context,lease:Lease,choice:Choice,
 * held:Choice['stack'],selection:Choice['selection'],token:object,sequence:number,yaw:number,pitch:number,
 * start:Phase,stop:Phase|null,began:number|null,ended:number|null,manual:number|null,
 * invalid:boolean,reason:string|null,closing:boolean,cleanup:Cleanup|null,cleanupIntent:Intent|null,
 * cleanupEntered:boolean,wake:()=>void}} Hold */

/** @param {Intent} intent @returns {Phase} */
function phase(intent){return {intent,attempted:false,sent:false,baseline:-1,effect:null,confirmed:false};}
const releasePacket=()=>({name:'block_dig',params:{status:5,location:{x:0,y:0,z:0},face:0,sequence:0}});

/** 进食与持续使用共享守卫入口。只有这里签发且仍与原连接绑定的意图能开始和停止持续使用。
 * @param {Ports} ports */
export function createItemUseTransport(ports){
  const disabledShields=createItemCooldown(),shieldCooldown=disabledShields.update;
  /** @param {Domain} domain @param {string} item */
  function cooling(domain,item){return item==='minecraft:shield'&&disabledShields.has(domain);}
  const eating=createEatingTransport(ports),now=()=>ports.clock.nowMonoMs();
  /** @type {Hold|null} */let active=null;
  /** @param {Hold} use @param {string} reason */
  function fail(use,reason){use.reason??=reason;use.wake();}
  /** @param {Hold} use */
  function original(use){
    const {domain,choice,selection}=use;
    if(active!==use||use.invalid||ports.getDomain()!==domain||ports.getGame()?.issuerPort!==use.issuer)return false;
    const player=domain.playerPort.snapshot(),view=ports.snapshot(),hand=player.metadataFlags.living.requestedHand;
    const selected=choice.hand!=='main'||selection.selected!==null&&36+selection.selected===choice.slot&&
      selection.source!=='uncertain'&&selection.source!=='initial'&&sameHotbarSelection(selection,ports.selection());
    if(player.deathObserved||player.abilities.gamemode!==0||hand&&hand!==choice.hand||!selected||
      view.scope!==choice.before.scope||view.generation!==choice.before.generation||view.windowId!==0||
      view.lastFullSequence===null||view.stateId===null||inventoryStackState(view.cursor).count!==0)return false;
    const current=inventoryStackState(view.slots[choice.slot]);
    if(sameInventoryStackState(current,{stack:use.held,count:1}))return true;
    if(!use.start.confirmed||use.ended!==null||!current.stack||!verifiedShieldWear(use.held,current.stack))return false;
    use.held=current.stack;
    return true;
  }
  /** @param {Hold} use */
  function permitted(use){
    const {lease,context}=use;
    return !use.reason&&!use.closing&&!context.signal.aborted&&lease.state==='granted'&&
      now()<Math.min(context.deadlineMonoMs,lease.expiresAtMonoMs)&&ports.validate(context,lease)&&original(use);
  }
  /** @param {Hold} use @param {Phase} entry */
  function ready(use,entry){
    if(entry.attempted||!permitted(use))return false;
    const player=use.domain.playerPort.snapshot(),living=player.metadataFlags.living;
    if(entry===use.stop)return use.start.confirmed&&use.ended===null&&living.usingItemRequested&&living.requestedHand===use.choice.hand;
    if(cooling(use.domain,use.choice.stack.id)){fail(use,'cooling');return false;}
    const rotation=player.position.position;
    return entry===use.start&&!use.stop&&!living.usingItemRequested&&rotation.yaw===use.yaw&&rotation.pitch===use.pitch;
  }
  /** @param {Intent} intent */
  function entryFor(intent){
    return active?.start.intent===intent?active.start:active?.stop?.intent===intent?active.stop:null;
  }
  /** @param {Hold} use */
  function check(use){
    try{
      if(!original(use)){use.invalid=true;fail(use,'equipmentChanged');return;}
      const player=use.domain.playerPort.snapshot(),state=player.metadataFlags.living;
      const sequence=use.domain.worldPort.receiveSequence(),start=use.start,stop=use.stop;
      if(!start.confirmed){
        if(!state.usingItemRequested||state.requestedHand!==use.choice.hand)return;
        if(start.baseline<0||sequence<=start.baseline){use.invalid=true;fail(use,'handBusy');return;}
        if(!start.effect||!start.sent)return;
        if(!ports.confirm(start.effect,/** @type {string} */(start.intent.targetRef),sequence)){fail(use,'unconfirmed');return;}
        start.confirmed=true;use.began=now();use.wake();
      }else if(!state.usingItemRequested){
        use.ended??=now();
        if(!stop||stop.baseline<0||sequence<=stop.baseline){fail(use,'ended');return;}
        if(!stop.sent||!stop.effect||stop.confirmed)return;
        if(!ports.confirm(stop.effect,/** @type {string} */(stop.intent.targetRef),sequence)){fail(use,'unconfirmed');return;}
        stop.confirmed=true;use.wake();
      }else if(use.ended!==null){use.invalid=true;fail(use,'equipmentChanged');}
    }catch{use.invalid=true;fail(use,'stale');}
  }
  /** @param {Domain|null} domain @param {number} [completedAt] */
  function observe(domain,completedAt){
    eating.observe(domain,completedAt);
    if(active&&active.domain===domain)check(active);
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const entry=entryFor(intent);
    if(!entry)return eating.valid(intent,context);
    try{return !!active&&active.context===context&&ready(active,entry);}catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const entry=entryFor(intent),use=active;
    if(!entry)return eating.encode(intent,context);
    if(!use||!valid(intent,context))throw new Error('持续使用的手或物品已变化。');
    return entry===use.stop?releasePacket():{name:'use_item',params:{hand:use.choice.hand==='main'?0:1,
      sequence:use.sequence,rotation:{x:use.yaw,y:use.pitch}}};
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const entry=entryFor(intent),use=active;
    if(!entry)return eating.submitted(intent,context,uncertain);
    if(!use||context!==use.context||!entry.attempted)return;
    entry.effect??=ports.register(intent,context,uncertain);check(use);
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const entry=entryFor(intent),use=active;
    if(use?.cleanupIntent===intent){
      if(!use.cleanup||!canClean(use,use.cleanup))throw new Error('原持续使用已结束。');
      use.cleanupEntered=true;
      const receipt=writer(intent);
      if(readOrderedWriteAttempt(receipt)!==true)throw new Error('停止使用缺少写入收据。');
      return receipt;
    }
    if(!entry)return eating.write(intent,writer);
    if(!use||!valid(intent,use.context))throw new Error('原持续使用已失效。');
    entry.baseline=use.domain.worldPort.receiveSequence();
    try{
      const receipt=writer(intent);
      entry.sent=entry.attempted=readOrderedWriteAttempt(receipt)===true;
      if(!entry.sent)throw new Error('持续使用缺少写入收据。');
      return receipt;
    }catch(error){entry.attempted=readOrderedWriteAttempt(error)??true;throw error;}
  }
  /** @param {Hold} use @param {Phase} entry @param {Game} game */
  async function send(use,entry,game){
    try{
      const receipt=await game.send(entry.intent,use.context,use.lease);
      if(entry.sent&&(/** @type {import('../contracts/effects.js').SendReceipt} */(receipt.commitResult))?.status==='accepted'){
        check(use);return true;
      }
    }catch(error){
      if(entry.baseline>=0&&readOrderedWriteAttempt(error)===true)entry.attempted=true;
    }
    if(entry.attempted&&!entry.effect)submitted(entry.intent,use.context,true);
    fail(use,entry.attempted?'unconfirmed':'notSent');
    return false;
  }
  /** @param {Hold} use @param {()=>boolean} complete @param {number} until */
  async function wait(use,complete,until){
    while(!complete()&&!use.reason&&now()<until){
      await new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{
        let cancel=()=>{};
        use.wake=()=>{cancel();resolve();};
        cancel=ports.clock.scheduleAt(until,use.wake);
        if(complete()||use.reason||now()>=until)use.wake();
      });
    }
    use.wake=()=>{};
  }
  /** @param {string} operationRef @param {Choice['hand']} [hand] */
  function releaseSustainedItem(operationRef,hand){
    const use=active;
    try{
      if(!use||use.context.operationRef!==operationRef||hand!==undefined&&use.choice.hand!==hand||
        !use.start.sent||use.manual!==null||use.stop||use.ended!==null||!permitted(use))return false;
      use.manual=now();use.wake();return true;
    }catch{return false;}
  }
  /** @param {Hold} use @param {number} [duration] */
  function result(use,duration){
    const {start,stop,began,ended}=use;
    const waitedMs=began===null?0:Math.min(120000,Math.max(0,Math.floor((use.manual??ended??now())-began)));
    const reason=use.reason??(!stop?.confirmed?'unconfirmed':duration!==undefined&&waitedMs<duration?'releasedEarly':null);
    return {sentToServer:start.sent?true:start.attempted?null:false,
      started:start.confirmed?true:start.attempted?null:false,
      released:stop?.confirmed||ended!==null&&!stop?.attempted?true:start.attempted?null:false,
      waitedMs,reason,...(use.held!==use.choice.stack?{worn:use.held}:{})};
  }
  /** @param {Choice} choice @param {Context} context @param {Lease} lease @param {number} [duration] */
  async function sustain(choice,context,lease,duration){
    /** @param {string} reason */
    const refused=reason=>({sentToServer:false,started:false,released:false,waitedMs:0,reason,worn:undefined});
    const domain=ports.getDomain(),game=ports.getGame();
    if(active||!domain||!game||!ports.validate(context,lease))return refused('stale');
    if(cooling(domain,choice.stack.id))return refused('cooling');
    const player=domain.playerPort.snapshot(),{yaw,pitch}=player.position.position;
    if(player.metadataFlags.living.usingItemRequested)return refused('handBusy');
    if(yaw===null||pitch===null)return refused('notSent');
    const issuer=game.issuerPort,sequence=ports.nextSequence(issuer);
    if(sequence===null)return refused('sequenceExhausted');
    const reference=choice.hand+':'+sequence;
    /** @param {string} stage */
    const issue=stage=>phase(issuer.issueIntent({kind:'itemUse',targetRef:stage+':'+reference,expectedRevision:null},context));
    /** @type {Hold} */
    const use={context,lease,domain,issuer,choice,held:choice.stack,selection:ports.selection(),start:issue('sustain'),stop:null,
      sequence,yaw,pitch,token:ports.reserve(context,lease),reason:null,began:null,ended:null,invalid:false,
      manual:null,closing:false,cleanup:null,cleanupIntent:null,cleanupEntered:false,wake:()=>{}};
    active=use;
    const until=Math.min(context.deadlineMonoMs,lease.expiresAtMonoMs);
    const abort=()=>fail(use,context.signal.reason==='deadline'?'expired':'cancelled');
    context.signal.addEventListener('abort',abort,{once:true});
    try{
      if(context.signal.aborted)abort();
      if(!ready(use,use.start))return refused(use.reason??'equipmentChanged');
      if(await send(use,use.start,game)){
        await wait(use,()=>use.start.confirmed,until);
        if(use.began!==null&&permitted(use)){
          const end=duration===undefined?until:Math.min(until,use.began+duration);
          await wait(use,()=>use.manual!==null,end);
          if(now()<until&&permitted(use)){
            use.stop=issue('release');
            if(await send(use,use.stop,game))await wait(use,()=>use.stop?.confirmed===true,until);
          }
        }
      }
      if(now()>=until)fail(use,'expired');
    }catch{fail(use,use.start.attempted?'unconfirmed':'notSent');}
    finally{
      context.signal.removeEventListener('abort',abort);
      if(use.start.attempted&&!use.stop?.attempted&&use.ended===null&&!use.invalid)use.closing=true;
      else{active=null;ports.release(use.token,true);}
    }
    return result(use,duration);
  }
  /** @param {Hold} use @param {Cleanup} cleanup */
  function canClean(use,cleanup){
    return use.closing&&use.cleanup===cleanup&&!use.cleanupEntered&&use.start.attempted&&!use.stop?.attempted&&
      use.ended===null&&cleanup.operationRef===use.context.operationRef&&ports.validateRecovery(use.token,cleanup)&&original(use);
  }
  /** @param {object} token @param {Cleanup} cleanup @param {string|null} [target] */
  function validRelease(token,cleanup,target){
    const use=active;
    if(use?.token!==token)return eating.validRelease(token,cleanup,target);
    try{return (target===undefined||target===use.start.intent.targetRef)&&canClean(use,cleanup);}catch{return false;}
  }
  /** @param {Intent} intent @param {object} token @param {Cleanup} cleanup */
  function bindRelease(intent,token,cleanup){
    const use=active;
    if(use?.token!==token)return eating.bindRelease(intent,token,cleanup);
    if(use.cleanupIntent||intent.kind!=='itemUse'||intent.targetRef!==use.start.intent.targetRef||!canClean(use,cleanup))
      throw new Error('停止使用缺少原手的恢复凭据。');
    use.cleanupIntent=intent;
  }
  /** @param {Intent} intent @param {Cleanup} cleanup */
  function encodeRelease(intent,cleanup){
    const use=active;
    if(use?.cleanupIntent!==intent)return eating.encodeRelease(intent,cleanup);
    if(!canClean(use,cleanup))throw new Error('原使用动作已结束。');
    return releasePacket();
  }
  /** @param {Context} context @param {Cleanup} cleanup */
  async function settle(context,cleanup){
    const use=active;
    if(!use||use.context!==context||!use.closing)return eating.cleanup(context,cleanup);
    if(use.cleanup)return;
    use.cleanup=cleanup;
    let settled=true;
    try{
      check(use);
      if(validRelease(use.token,cleanup)){
        settled=false;
        await releaseOriginalItem(()=>use.token,()=>validRelease(use.token,cleanup),()=>use.cleanupEntered,
          token=>ports.sendRelease(/** @type {string} */(use.start.intent.targetRef),token,cleanup));
        settled=use.cleanupEntered||use.ended!==null||!original(use);
      }
    }finally{active=null;ports.release(use.token,settled);}
  }
  /** @param {(token:object)=>object|null} correct */
  function correctPosition(correct){
    const use=active;
    if(!use)return eating.correctPosition(correct);
    try{
      if(!use.start.sent||use.stop?.attempted||use.cleanupEntered||use.ended!==null||!original(use))return false;
      const token=correct(use.token);
      if(!token)return false;
      use.token=token;use.cleanupIntent=null;
      fail(use,'stale');
      return true;
    }catch{return false;}
  }
  function invalidate(){
    eating.invalidate();
    if(active){active.invalid=true;fail(active,'stale');}
  }
  return Object.freeze({...eating,observe,valid,encode,write,submitted,validRelease,bindRelease,encodeRelease,
    cleanup:settle,correctPosition,invalidate,sustain,releaseSustainedItem,cooling,shieldCooldown});
}
