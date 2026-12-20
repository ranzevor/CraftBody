import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { inventoryStackState, sameInventoryItem } from '../inventory/inventoryItem.js';
import { sameHotbarSelection } from '../inventory/playerInventory.js';
import { eatingStopReason, sameEatingEntity, verifiedDamage } from '../inventory/eating.js';
import { createFishingCatch } from '../inventory/fishingCatch.js';
import { planCast, overWater } from './fishingSafety.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Read */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/kernel.js').Position} Point */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkSnapshot} World */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../inventory/sustainedItem.js').SustainedChoice} Choice */
/** @typedef {import('../contracts/pickup.js').PickupEvent} Event */
/** @typedef {Extract<Awaited<ReturnType<typeof import('../inventory/eating.js').prepareHand>>,{ok:true}>} Prepared */
/** @typedef {import('../inventory/eating.js').FoodPorts & import('./eatingTransport.js').Ports & {
 * ground:()=>import('../contracts/player-application.js').DangerGround|null,viewReady:(yaw:number,pitch:number)=>boolean,
 * withControls:(context:Context,run:(lease:Lease)=>Promise<void>)=>Promise<void>,
 * orient:(yaw:number,pitch:number,context:Context,lease:Lease)=>Promise<boolean>}} Ports */
/** @typedef {{domain:Domain,issuer:Game['issuerPort'],selection:Choice['selection'],choice:Choice,point:Point,prepared:Prepared,
 * id:number,incarnation:number,owner:number,spawn:number,landed:boolean,invalid:boolean,reeling:boolean}} Line */
/** @typedef {{kind:'cast'|'reel',intent:Intent,sequence:number,yaw:number,pitch:number,before:number,attempted:boolean,sent:boolean,
 * effect:object|null,confirmed:boolean}} Phase */
/** @typedef {{context:Context,lease:Lease,game:Game,line:Line,fish:boolean,cast:Phase|null,reel:Phase|null,
 * token:object|null,bite:boolean,manual:boolean,removed:number|null,reason:string|null,startedAt:number|null,
 * catch:ReturnType<typeof createFishingCatch>|null,worn:Choice['stack']|null,broken:boolean,
 * wake:()=>void,closing:boolean,cleanup:Cleanup|null,read:Read|null}} Trip */

/** @param {Entity} row @param {number} owner */
function belongs(row,owner){return row.type.name==='minecraft:fishing_bobber'&&row.spawnData===owner;}
/** @param {World} world @param {Line} line */
function original(world,line){
  return world.entities.find(e=>e.entityId===line.id&&e.incarnation===line.incarnation&&belongs(e,line.owner));
}
/** @param {Entity} row */
function hooked(row){
  const target=row.metadata.find(m=>m.key===8);
  return !!target&&target.value!==0;
}
/** @param {Entity} row @param {Line} line */
function biting(row,line){
  const bite=row.metadata.find(m=>m.key===9);
  return !!bite&&bite.sequence>line.spawn&&bite.value===true;
}

/** @param {Ports} ports */
export function createFishingTransport(ports){
  /** @type {Line|null} */let current=null;
  /** @type {Trip|null} */let active=null;
  const now=()=>ports.clock.nowMonoMs();
  /** @param {Trip} w @param {string} reason */
  function stop(w,reason){w.reason??=reason;w.wake();}
  /** @param {Line} line */
  function connected(line){
    const {domain,choice}=line;
    if(line.invalid||domain!==ports.getDomain()||line.issuer!==ports.getGame()?.issuerPort)return false;
    const player=domain.playerPort.snapshot(),state=ports.snapshot();
    return player.identity.entityId===line.owner&&sameEatingEntity(player.scope,choice.before.scope)&&
      player.abilities.gamemode===0&&!player.deathObserved&&!player.metadataFlags.living.usingItemRequested&&
      state.scope===choice.before.scope&&state.generation===choice.before.generation&&state.windowId===0&&
      state.lastFullSequence!==null&&state.stateId!==null&&!inventoryStackState(state.cursor).count&&
      (choice.hand==='off'||line.selection.selected===choice.slot-36&&line.selection.source!=='initial'&&
        line.selection.source!=='uncertain'&&sameHotbarSelection(line.selection,ports.selection()));
  }
  /** @param {Line} line */
  function held(line){
    if(!connected(line))return false;
    const item=inventoryStackState(ports.snapshot().slots[line.choice.slot]).stack;
    return item?.count===1&&sameInventoryItem(item,line.choice.stack);
  }
  /** @param {Line} line @param {Read} context */
  function canReel(line,context){
    if(current!==line||line.reeling||!held(line))return false;
    const world=line.domain.entityPort.readSnapshot(context).value;
    const row=world&&original(world,line);
    return !!row&&!hooked(row);
  }
  /** @param {Intent} intent */
  function owns(intent){return !!active&&(active.cast?.intent===intent||active.reel?.intent===intent);}
  /** @param {Trip} w @param {Intent} intent */
  function phase(w,intent){return w.reel?.intent===intent?w.reel:w.cast?.intent===intent?w.cast:null;}

  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const w=active;
    if(!w||w.context!==context||w.reason||w.closing||eatingStopReason(context)||now()>=w.lease.expiresAtMonoMs)return false;
    const p=phase(w,intent),line=w.line;
    try{
      if(!p||p.attempted||!ports.validate(context,w.lease)||!held(line))return false;
      if(p.kind==='reel'){
        if(!canReel(line,context))return false;
        if(w.fish&&!w.manual){
          const world=line.domain.entityPort.readSnapshot(context).value,row=world&&original(world,line);
          // 水面目标限定抛竿落点。入水后浮漂会继续漂移，咬钩仍以同一实体的新状态为准。
          if(!row||!line.landed||!biting(row,line))return false;
        }
        return true;
      }
      if(current||!ports.viewReady(p.yaw,p.pitch))return false;
      const world=line.domain.entityPort.readSnapshot(context).value;
      if(!world||world.entities.some(e=>belongs(e,line.owner))){stop(w,'active');return false;}
      const plan=planCast(line.domain,context,ports.ground(),line.point);
      if(!plan.ok){stop(w,plan.reason);return false;}
      return p.yaw===plan.yaw&&p.pitch===plan.pitch&&!eatingStopReason(context);
    }catch{return false;}
  }
  /** @param {Trip} w @param {Phase} p */
  function packet(w,p){
    return {name:'use_item',params:{hand:w.line.choice.hand==='main'?0:1,sequence:p.sequence,rotation:{x:p.yaw,y:p.pitch}}};
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const w=active,p=w&&phase(w,intent);
    if(!w||!p||!valid(intent,context))throw new Error('鱼竿操作已失效。');
    return packet(w,p);
  }
  /** 收竿在实际写端重新核实原漂，避免原漂消失时误发另一轮抛竿。
   * @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const w=active,p=w&&phase(w,intent);
    if(!w||!p||!(w.cleanup?w.token&&validRelease(w.token,w.cleanup,intent.targetRef):valid(intent,w.context)))
      throw new Error('原浮漂、手持或钓点已变化。');
    const {line}=w;
    p.before=line.domain.worldPort.receiveSequence();
    if(p.kind==='reel'&&w.bite&&!w.cleanup){
      const world=line.domain.entityPort.readSnapshot(w.context).value,row=world&&original(world,line);
      if(!row||!world)throw new Error('未找到原浮漂。');
      w.catch=createFishingCatch(ports.snapshot(),p.before,world,row.targetPosition,line.choice.slot);
    }
    w.startedAt??=now();
    try{
      const receipt=writer(intent);
      p.sent=p.attempted=readOrderedWriteAttempt(receipt)===true;
      if(!p.sent)throw new Error('鱼竿操作缺少写入收据。');
      return receipt;
    }catch(error){p.attempted=readOrderedWriteAttempt(error)??true;throw error;}
    finally{if(p.kind==='reel'&&p.attempted)line.reeling=true;}
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const w=active,p=w&&phase(w,intent);
    if(!w||!p?.attempted||context!==w.context||w.cleanup)return;
    p.effect??=ports.register(intent,context,uncertain);
    observe(w.line.domain);
  }

  /** @param {Trip} w @param {Phase|null} p @param {number|null} sequence */
  function confirm(w,p,sequence){
    if(!p||p.confirmed||!p.sent||!p.effect||sequence===null||sequence<=p.before)return;
    p.confirmed=ports.confirm(p.effect,/** @type {string} */(p.intent.targetRef),sequence);
    if(!p.confirmed)stop(w,'unconfirmed');
    w.wake();
  }

  /** @param {Trip} w */
  function rod(w){
    if(!connected(w.line))return false;
    if(!w.reel?.attempted)return held(w.line);
    const {stack,slot}=w.line.choice,nowHeld=inventoryStackState(ports.snapshot().slots[slot]).stack;
    if(w.broken)return true;
    if(nowHeld?.count===1&&sameInventoryItem(w.worn??stack,nowHeld))return true;
    if(w.worn)return false;
    if(nowHeld&&verifiedDamage(stack,nowHeld)){w.worn=nowHeld;return true;}
    if(!nowHeld&&stack.components.some(c=>c.type==='minecraft:damage'&&c.value===63)){
      w.broken=true;return true;
    }
    return false;
  }

  /** @param {Domain|null} domain @param {Event} [event] */
  function observe(domain,event){
    const w=active;
    if(!domain)return;
    if(!w){
      const line=current;
      if(line&&line.domain===domain){
        try{if(!held(line))line.invalid=true;}catch{line.invalid=true;}
      }
      return;
    }
    const {line}=w;
    if(line.domain!==domain||w.closing||w.context.signal.aborted)return;
    try{
      if(!rod(w)){line.invalid=true;stop(w,'equipmentChanged');return;}
      const world=domain.entityPort.readSnapshot(w.context).value;
      if(!world){stop(w,'stale');return;}
      if(w.catch){
        w.catch.observe(ports.snapshot(),world,event);
        const status=w.catch.status();
        if(status.invalid)stop(w,'missed');
        if(status.storedCount)w.wake();
      }
      confirm(w,w.cast,line.spawn);
      confirm(w,w.reel,w.removed);
      if(line.id<0||w.removed!==null||line.reeling)return;
      const row=original(world,line);
      if(!row){line.invalid=true;stop(w,'lost');return;}
      if(hooked(row)){line.invalid=true;stop(w,'hooked');return;}
      if(!line.landed&&row.lastSequence>line.spawn&&overWater(domain,w.context,line.point,row.targetPosition)){
        line.landed=true;w.wake();
      }
      if(w.fish&&line.landed&&biting(row,line)&&!w.bite){
        w.bite=true;w.wake();
      }
    }catch{stop(w,'stale');}
  }

  /** @param {Domain|null} domain @param {number} id @param {number} sequence */
  function spawn(domain,id,sequence){
    if(current?.domain===domain&&current.id===id){current.invalid=true;current=null;}
    const w=active;
    if(!w||!domain||w.line.domain!==domain||w.closing||w.context.signal.aborted)return;
    try{
      const {line,cast}=w;
      if(w.catch){
        w.catch.spawn(id,sequence,domain.entityPort.readSnapshot(w.context).value);
        observe(domain);return;
      }
      if(!cast?.attempted||sequence<=cast.before)return;
      const world=domain.entityPort.readSnapshot(w.context).value,row=world?.entities.find(e=>e.entityId===id);
      if(!row||!belongs(row,line.owner))return;
      if(line.id>=0||row.lastSequence!==sequence){line.invalid=true;stop(w,'unconfirmed');return;}
      line.id=id;line.incarnation=row.incarnation;line.spawn=sequence;
      current=line;observe(domain);
    }catch{stop(w,'stale');}
  }
  /** @param {Domain|null} domain @param {number} id */
  function metadata(domain,id){
    const w=active;
    if(w&&w.line.domain===domain&&(w.line.id===id||w.catch?.status().source?.id===id))observe(domain);
  }
  /** @param {Domain|null} domain @param {readonly number[]} ids @param {number} sequence */
  function remove(domain,ids,sequence){
    const w=active;
    if(current?.domain===domain&&ids.includes(current.id)&&sequence>current.spawn)current=null;
    if(!w||domain!==w.line.domain)return;
    const {line,reel}=w;
    if(line.id>=0&&ids.includes(line.id)&&sequence>line.spawn){
      if(!reel?.attempted||sequence<=reel.before){line.invalid=true;stop(w,'lost');return;}
      w.removed??=sequence;
      if(!w.closing)confirm(w,reel,w.removed);
      w.wake();
    }
    if(w.catch)observe(domain);
  }
  /** @param {Trip} w @param {'cast'|'reel'} kind @param {number} yaw @param {number} pitch */
  async function send(w,kind,yaw,pitch){
    const sequence=ports.nextSequence(w.game.issuerPort);
    if(sequence===null){stop(w,'notSent');return;}
    const targetRef='fishing:'+kind+':'+w.line.choice.hand+':'+sequence;
    const intent=w.game.issuerPort.issueIntent({kind:'itemUse',targetRef,expectedRevision:null},w.context);
    /** @type {Phase} */const p={kind,intent,sequence,yaw,pitch,before:-1,attempted:false,sent:false,effect:null,confirmed:false};
    w[kind]=p;
    try{
      if(!valid(intent,w.context)){stop(w,'notSent');return;}
      const receipt=await w.game.send(intent,w.context,w.lease);
      if(!p.sent||(/** @type {import('../contracts/effects.js').SendReceipt} */(receipt.commitResult))?.status!=='accepted')
        stop(w,p.attempted?'unconfirmed':'notSent');
    }catch(error){
      if(p.before>=0&&readOrderedWriteAttempt(error)===true)p.attempted=true;
      if(p.attempted&&!p.effect)submitted(intent,w.context,true);
      stop(w,p.attempted?'unconfirmed':'notSent');
    }
    observe(w.line.domain);
  }
  /** @param {Trip} w @param {()=>boolean} ready @param {number} [limit] */
  async function wait(w,ready,limit=Infinity){
    const {context}=w,until=Math.min(limit,context.deadlineMonoMs,w.lease.expiresAtMonoMs);
    while(!w.reason&&!ready()&&!context.signal.aborted&&now()<until){
      await new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{
        let cancel=()=>{};
        function wake(){cancel();context.signal.removeEventListener('abort',wake);w.wake=()=>{};resolve();}
        w.wake=wake;
        cancel=ports.clock.scheduleAt(Math.min(until,now()+50),wake);
        context.signal.addEventListener('abort',wake,{once:true});
        if(w.reason||ready()||context.signal.aborted||now()>=until)wake();
      });
      if(!context.signal.aborted&&!w.reason)observe(w.line.domain);
    }
    const interrupted=eatingStopReason(context);
    if(interrupted)stop(w,interrupted);
    else if(!ready()&&until!==limit)stop(w,'expired');
  }

  /** @param {string} operationRef @param {Choice['hand']} [hand] */
  function releaseFishing(operationRef,hand){
    const w=active;
    try{
      if(!w?.fish||!w.cast?.confirmed||!w.line.landed||w.reel||w.reason||w.manual||w.closing||
        w.context.operationRef!==operationRef||hand!==undefined&&hand!==w.line.choice.hand||
        !ports.validate(w.context,w.lease)||!canReel(w.line,w.context))return false;
      w.manual=true;w.wake();return true;
    }catch{return false;}
  }
  /** @param {Read} read */
  function validReleaseRead(read){
    const w=active;
    return !!w?.closing&&!!w.cleanup&&!!w.token&&w.read===read&&w.context.operationRef===w.cleanup.operationRef&&
      w.context.sessionRef===w.cleanup.sessionRef&&w.context.epoch===w.cleanup.epoch&&
      w.context.dimensionEpoch===w.cleanup.dimensionEpoch&&ports.validateRecovery(w.token,w.cleanup);
  }
  /** @param {object} token @param {Cleanup} cleanup @param {string|null} [target] */
  function validRelease(token,cleanup,target){
    const w=active;
    try{
      return !!w?.read&&w.token===token&&w.cleanup===cleanup&&!!w.cast?.confirmed&&!w.reel?.attempted&&
        (target===undefined||target===w.cast.intent.targetRef)&&validReleaseRead(w.read)&&canReel(w.line,w.read);
    }catch{return false;}
  }
  /** @param {Intent} intent @param {object} token @param {Cleanup} cleanup */
  function bindRelease(intent,token,cleanup){
    const w=active;
    if(!w||w.reel||intent.kind!=='itemUse'||!validRelease(token,cleanup,intent.targetRef))throw new Error('原浮漂已失效。');
    const {yaw,pitch}=w.line.domain.playerPort.snapshot().position.position,sequence=ports.nextSequence(w.game.issuerPort);
    if(yaw===null||pitch===null||sequence===null)throw new Error('无法确认原鱼竿朝向和序号。');
    w.reel={kind:'reel',intent,sequence,yaw,pitch,before:-1,attempted:false,sent:false,effect:null,confirmed:false};
  }
  /** @param {Intent} intent @param {Cleanup} cleanup */
  function encodeRelease(intent,cleanup){
    const w=active;
    if(!w?.token||w.reel?.intent!==intent||!validRelease(w.token,cleanup,intent.targetRef))throw new Error('原鱼竿收尾凭据已失效。');
    return packet(w,w.reel);
  }
  /** @param {Context} context @param {Cleanup} cleanup */
  async function settle(context,cleanup){
    const w=active;
    if(!w?.closing||w.cleanup||!w.token||w.context!==context||!w.cast?.confirmed)return;
    const {token}=w;
    w.cleanup=cleanup;
    w.read=Object.freeze({sessionRef:context.sessionRef,epoch:context.epoch,dimensionEpoch:context.dimensionEpoch,
      executionGeneration:context.executionGeneration,clock:cleanup.clock,signal:cleanup.signal,deadlineMonoMs:cleanup.cleanupDeadlineMonoMs});
    try{
      if(validRelease(token,cleanup))await ports.sendRelease(/** @type {string} */(w.cast.intent.targetRef),token,cleanup);
    }finally{
      if(active===w)active=null;
      ports.release(token,!w.reel?.attempted||w.reel.sent);
    }
  }
  /** @param {Domain} domain @param {Game} game @param {Choice} choice @param {Point} point @param {Prepared} prepared
   * @returns {Line} */
  function castLine(domain,game,choice,point,prepared){
    return {domain,issuer:game.issuerPort,choice,selection:ports.selection(),prepared,point,
      owner:domain.playerPort.snapshot().identity.entityId,id:-1,incarnation:-1,spawn:-1,landed:false,reeling:false,invalid:false};
  }
  /** @param {Context} context @param {Lease} lease @param {Game} game @param {Line} line @param {boolean} fish
   * @returns {Trip} */
  function trip(context,lease,game,line,fish){
    return {context,lease,game,line,fish,cast:null,reel:null,token:null,bite:false,manual:false,removed:null,reason:null,
      startedAt:null,catch:null,worn:null,broken:false,wake:()=>{},closing:false,cleanup:null,read:null};
  }
  /** @param {Trip} w @param {{yaw:number,pitch:number}|null} aim */
  async function run(w,aim){
    const {line,context,lease}=w;
    if(active||!ports.validate(context,lease)){stop(w,'stale');return;}
    active=w;
    try{
      if(aim){
        if(!held(line)||!await ports.orient(aim.yaw,aim.pitch,context,lease)){stop(w,'notSent');return;}
        w.token=ports.reserve(context,lease);
        await send(w,'cast',aim.yaw,aim.pitch);
        await wait(w,()=>!!w.cast?.confirmed&&line.landed,now()+3500);
        if(w.reason)return;
        if(!w.cast?.confirmed){stop(w,'unconfirmed');return;}
        if(!line.landed){stop(w,'deviated');return;}
        if(!w.fish)return;
        await wait(w,()=>w.manual||w.bite);
        if(w.reason)return;
      }
      if(!canReel(line,context)){stop(w,'lost');return;}
      const {yaw,pitch}=line.domain.playerPort.snapshot().position.position;
      if(yaw===null||pitch===null){stop(w,'notSent');return;}
      await send(w,'reel',yaw,pitch);
      await wait(w,()=>!!w.reel?.confirmed);
      if(!w.reel?.confirmed||w.reason)return;
      if(w.fish&&w.bite){
        const complete=()=>w.catch?.receipt(!!w.reel?.confirmed,w.broken||!!w.worn).complete===true;
        await wait(w,complete,now()+4000);
        if(!complete())stop(w,'missed');
      }
      if(w.manual)stop(w,'released');
    }catch{stop(w,eatingStopReason(context)??(w.cast?.attempted||w.reel?.attempted?'unconfirmed':'notSent'));}
    finally{
      if(w.token&&w.cast?.confirmed&&w.reason&&!line.invalid&&!w.reel?.attempted&&current===line){
        w.reel=null;w.closing=true;
      }else{
        active=null;
        if(w.token)ports.release(w.token,true);
      }
    }
  }
  function invalidate(){
    if(current)current.invalid=true;
    current=null;
    if(active){active.line.invalid=true;stop(active,'stale');}
  }
  return Object.freeze({current:()=>current,castLine,trip,run,owns,valid,write,submitted,encode,observe,spawn,remove,metadata,
    validReleaseRead,validRelease,bindRelease,encodeRelease,cleanup:settle,releaseFishing,invalidate});
}
