import { OrderedPacketSenderError, readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { bow, crossbow, trident } from '../inventory/rangedHand.js';
import { sameHotbarSelection } from '../inventory/playerInventory.js';
import { sameEatingEntity } from '../inventory/eating.js';
import { ownProjectile } from '../world/launcherFlight.js';
import { createDamageObservation, observedHealth } from './meleeImpact.js';
import { launcherAim } from './launcherAim.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/ranged.js').RangedRequest} Request */
/** @typedef {import('../contracts/combat.js').CombatData} Data */
/** @typedef {import('../contracts/combat.js').DamageEvent} Damage */
/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {import('../contracts/mount.js').MountObservations} Observations */
/** @typedef {import('../world/launcherFlight.js').Shot} Shot */
/** @typedef {import('../inventory/rangedHand.js').Equipment} Equipment */
/** @typedef {Extract<ReturnType<typeof import('../inventory/rangedHand.js').createLauncherHand>,{ok:true}>} Hand */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('./eatingTransport.js').Ports & Pick<import('../inventory/eating.js').FoodPorts,'snapshot'|'selection'|'selectHotbar'> &
 * {selectDrawingSlot:(index:number,context:Context,lease:Lease,check:()=>boolean)=>Promise<import('../contracts/player-inventory.js').HotbarResult>} &
 * Pick<import('./treatmentControl.js').Ports,'viewReady'|'orient'> & {ground:()=>import('../contracts/player-application.js').DangerGround|null}} Ports */
/** @typedef {{kind:'start'|'load'|'shoot',intent:Intent,sequence:number|null,yaw:number,pitch:number,
 * baseline:number,sent:boolean,attempted:boolean,effect:object|null,confirmed:boolean}} Phase */
/** @typedef {{domain:Domain,issuer:Game['issuerPort'],equipment:Equipment,hand:Hand,selection:Selection,
 * began:number|null,ticks:number|null,activated:number,ready:boolean,ended:boolean}} Draw */
/** @typedef {{draw:Draw,input:Request,context:Context,game:Game,lease:Lease,token:object,data:Data,shot:Shot|null,
 * target:Target|null,origin:import('../contracts/kernel.js').Position,observations:Observations,step:Phase|null,impact:ReturnType<typeof createDamageObservation>|null,
 * projectile:{id:number,incarnation:number,sequence:number,ended:boolean}|null,reason:string|null,closing:boolean,
 * switchIntent:Intent|null,switchBaseline:number|null,entered:boolean,cleanup:Cleanup|null,keep:boolean,heldUntil:number}} Work */

const delay=new Map([[bow,20],[trident,10],[crossbow,25]]);
/** 世界年龄还需要另行确认，先排除连本机最短蓄力时间都不够的候选。
 * @param {string} item @param {number} remainingMs */
export function hasDrawTime(item,remainingMs){
  const ticks=delay.get(item);
  return ticks!==undefined&&remainingMs>(ticks+1)*50;
}
/** @param {Draw} draw */
const weapon=draw=>draw.equipment.choice.stack.id;
/** @param {Draw} draw */
const swapIndex=draw=>(draw.equipment.choice.slot-36+1)%9;
/** @param {Work} w */
const currentTarget=w=>w.target?w.draw.domain.entityPort.readSnapshot(w.context).value?.entities.find(row=>
  row.entityId===w.target?.id&&row.incarnation===w.target.incarnation&&row.type.name===w.target.species)??null:null;
/** @param {Work} w @param {string} reason */
function fail(w,reason){w.reason??=reason;}

/** @param {Ports} ports */
export function createLauncherTransport(ports){
  /** @type {Work|null} */let active=null;
  /** @type {Draw|null} */let retracting=null;
  /** @type {WeakSet<Draw>} */const stoppedDraws=new WeakSet();
  const now=()=>ports.clock.nowMonoMs();
  /** @param {Intent} intent */
  function owns(intent){return active?.step?.intent===intent||active?.switchIntent===intent;}
  /** @param {Draw} draw */
  function original(draw,stopping=false){
    const {domain,issuer,selection,equipment}=draw;
    if(domain!==ports.getDomain()||issuer!==ports.getGame()?.issuerPort||
      !sameHotbarSelection(selection,ports.selection())||selection.selected!==equipment.choice.slot-36||
      selection.source==='initial'||selection.source==='uncertain')return false;
    const player=domain.playerPort.snapshot(),state=ports.snapshot();
    return !player.deathObserved&&player.abilities.gamemode===0&&sameEatingEntity(state.scope,player.scope)&&
      domain.inventoryPort.window()?.window===null&&(stopping?draw.hand.canStop(state):draw.hand.observe(state));
  }
  /** @param {Draw} draw */
  function using(draw){
    const flags=draw.domain.playerPort.snapshot().metadataFlags.living;
    const same=flags.usingItemRequested&&flags.requestedHand==='main'&&flags.source.kind==='serverMetadata'&&
      flags.source.sequence!==null&&flags.source.sequence>=draw.activated;
    // 同一主手的重复真值可以是其他标志同步。清零或换手后，下一次使用不再属于原蓄力。
    if(draw.activated&&!same){draw.ended=true;stopped(draw);}
    return !draw.ended&&same;
  }
  /** 只用原会话在启动之后同步的停用位。未收到启动确认时，须晚于本次实际切槽。
   * @param {Draw} draw @param {number|null} [after] */
  function stopped(draw,after=draw.activated||null){
    if(stoppedDraws.has(draw))return true;
    if(after===null||draw.domain!==ports.getDomain()||draw.issuer!==ports.getGame()?.issuerPort)return false;
    const player=draw.domain.playerPort.snapshot();
    if(!sameEatingEntity(draw.selection.scope,player.scope))return false;
    const flags=player.metadataFlags.living;
    if(flags.source.kind!=='serverMetadata'||flags.source.sequence===null||flags.source.sequence<=after||
       flags.usingItemRequested&&flags.requestedHand!=='off')return false;
    draw.ended=true;
    stoppedDraws.add(draw);
    return true;
  }
  /** 在收弓换槽后，原武器不再是当前主手。仍逐包锁存原物品与箭槽的变化。
   * @param {Draw} draw */
  function observeReturn(draw){
    if(draw.domain!==ports.getDomain())return;
    try{
      stopped(draw);
      draw.hand.observe(ports.snapshot());
    }catch{draw.ended=true;}
  }
  /** 普通收弓复用正在执行的装备租约；保留蓄力结束后使用独立收尾上下文。两条路径都要等原使用位清零。
   * @param {Draw} draw @param {Context} context @param {Lease} [lease] */
  async function retract(draw,context,lease){
    if(retracting)return 'unknown';
    retracting=draw;
    try{return await switchBack(draw,context,lease);}
    finally{retracting=null;}
  }
  /** @param {Draw} draw @param {Context} context @param {Lease} [lease] */
  async function switchBack(draw,context,lease){
    const {domain,selection}=draw;
    const live=()=>!context.signal.aborted&&now()<context.deadlineMonoMs&&(!lease||ports.validate(context,lease));
    /** @param {number} slot @param {()=>boolean} check */
    const select=(slot,check)=>lease?ports.selectDrawingSlot(slot,context,lease,check):ports.selectHotbar(slot,context,check);
    const held=()=>live()&&original(draw,true)&&using(draw);
    if(selection.selected===null||!held())return 'unknown';
    const index=swapIndex(draw);
    const switched=await select(index,held),afterSwitch=ports.selection();
    if(switched.status!=='selected'||afterSwitch.selected!==index)return 'unknown';
    const current=()=>live()&&ports.getDomain()===domain&&ports.getGame()?.issuerPort===draw.issuer&&
      sameHotbarSelection(afterSwitch,ports.selection())&&draw.hand.canStop(ports.snapshot());
    const flags=()=>domain.playerPort.snapshot().metadataFlags.living;
    try{
      while(live()&&domain===ports.getDomain()&&draw.issuer===ports.getGame()?.issuerPort&&!stopped(draw))
        await ports.clock.waitUntil(Math.min(context.deadlineMonoMs,now()+20),context.signal);
    }catch{if(!stopped(draw))return 'unknown';}
    if(!stopped(draw))return 'unknown';
    // 原手已停用而后继使用已开始，或箭槽被外部改动时，不切回原弓。
    if(!current()||flags().usingItemRequested||!draw.hand.observe(ports.snapshot()))return 'changed';
    const back=await select(selection.selected,()=>current()&&!flags().usingItemRequested&&draw.hand.observe(ports.snapshot()));
    return back.status==='selected'&&ports.selection().selected===selection.selected?'restored':'unknown';
  }
  /** @param {Work} w */
  function usable(w){
    if(w.reason||w.closing||active!==w)return false;
    if(w.context.signal.aborted||now()>=Math.min(w.context.deadlineMonoMs,w.lease.expiresAtMonoMs,w.heldUntil)){
      fail(w,'stopped');return false;
    }
    if(!ports.validate(w.context,w.lease)||!original(w.draw)){fail(w,'equipmentChanged');return false;}
    return true;
  }
  /** @param {Work} w */
  function aim(w){
    const {x,y,z}=w.draw.domain.playerPort.snapshot().position.position;
    const at=w.target?currentTarget(w)?.targetPosition:w.input.point;
    if(!at||x===null||y===null||z===null){fail(w,'target');return null;}
    const {origin}=w;
    if(Math.hypot(x-origin.x,y-origin.y,z-origin.z)>w.input.radius||
      Math.hypot(at.x-origin.x,at.y-origin.y,at.z-origin.z)>w.input.radius){fail(w,'outOfReach');return null;}
    if(w.target){
      const current=w.observations.resolve(w.target.entityRef,w.context.signal);
      if(!current||current.id!==w.target.id||current.incarnation!==w.target.incarnation||
        current.species!==w.target.species||current.entityRef!==w.target.entityRef){fail(w,'target');return null;}
    }
    const result=launcherAim(w.draw.domain,w.input,w.context,w.target,weapon(w.draw),ports.ground());
    if(!result.ok){fail(w,result.reason);return null;}
    return result.shot;
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const w=active,p=w?.step;
    if(!w||!p||p.intent!==intent||w.context!==context||p.attempted||p.baseline>=0)return false;
    try{
      if(!usable(w))return false;
      const {draw}=w,player=draw.domain.playerPort.snapshot(),pos=player.position.position;
      if(pos.yaw!==p.yaw||pos.pitch!==p.pitch||!ports.viewReady(p.yaw,p.pitch))return false;
      if(p.sequence!==null&&player.metadataFlags.living.usingItemRequested)return false;
      if(p.sequence===null&&(!draw.ready||!using(draw)))return false;
      if(p.kind==='shoot'){
        const checked=aim(w);
        if(!checked||checked.arc.yaw!==p.yaw||checked.arc.pitch!==p.pitch)return false;
        w.shot=checked;
      }
      return (p.kind==='start'||draw.hand.canBegin(p.kind,ports.snapshot()))&&usable(w);
    }catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const p=active?.step;
    if(!p||!valid(intent,context))throw new Error('原武器或目标已变化。');
    return p.sequence===null?{name:'block_dig',params:{status:5,location:{x:0,y:0,z:0},face:0,sequence:0}}:
      {name:'use_item',params:{hand:0,sequence:p.sequence,rotation:{x:p.yaw,y:p.pitch}}};
  }

  /** @param {Work} w @param {Damage} event */
  function matches(w,event){
    const projectile=w.projectile,player=w.draw.domain.playerPort.snapshot();
    if(!projectile||projectile.ended||event.sequence<=projectile.sequence)return false;
    const current=w.draw.domain.entityPort.readSnapshot(w.context).value?.entities.find(row=>row.entityId===projectile.id);
    return current?.incarnation===projectile.incarnation&&event.kind===(weapon(w.draw)===trident?'minecraft:trident':'minecraft:arrow')&&
      !event.atPosition&&event.cause===player.identity.entityId&&event.direct===projectile.id;
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const w=active,p=w?.step;
    if(w&&w.switchIntent===intent)return writeSwitch(w,intent,writer);
    if(!w||!p||!valid(intent,w.context))throw new Error('远程武器缺少本次出手资格。');
    const domain=w.draw.domain;
    p.baseline=domain.worldPort.receiveSequence();
    if(p.kind==='shoot'&&w.target){
      const row=currentTarget(w);
      if(!row||observedHealth(row)?.value===0)throw new Error('原目标不再可用。');
      w.impact=createDamageObservation(row,p.baseline,event=>matches(w,event));
    }
    if(p.kind!=='start'&&!w.draw.hand.begin(p.kind,ports.snapshot()))throw new Error('主手或箭槽已变化。');
    try{
      const value=writer(intent);
      p.sent=p.attempted=readOrderedWriteAttempt(value)===true;
      if(!p.sent)throw new Error('武器操作没有实际写入收据。');
      w.data.sentToServer=true;
      if(p.kind==='shoot')w.data.attackCount++;
      return value;
    }catch(error){
      p.attempted=readOrderedWriteAttempt(error)??true;
      if(p.attempted){if(w.data.sentToServer===false)w.data.sentToServer=null;}
      else if(p.kind!=='start')w.draw.hand.notWritten();
      throw error;
    }
  }

  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const w=active,p=w?.step;
    if(!w||!p?.attempted||p.intent!==intent||context!==w.context)return;
    p.effect??=ports.register(intent,context,uncertain);
    observe(w.draw.domain);
  }
  /** @param {Domain|null} domain @param {Draw|null} [returning] */
  function observe(domain,returning=null){
    const w=active;
    const retire=retracting??returning;
    if(retire?.domain===domain)observeReturn(retire);
    if(w?.closing&&domain===w.draw.domain)stopped(w.draw,w.switchBaseline??(w.draw.activated||null));
    if(!w||!domain||domain!==w.draw.domain||w.entered)return;
    try{
      const p=w.step,{draw}=w;
      if(draw.activated&&!using(draw)&&(!p?.attempted||p.kind==='start')){
        fail(w,'changed');return;
      }
      if(!original(draw)){fail(w,'equipmentChanged');return;}
      if(w.impact)w.impact.observe(currentTarget(w));
      if(!p||!p.sent||!p.effect)return;
      const flags=domain.playerPort.snapshot().metadataFlags.living;
      const sequence=flags.source.sequence;
      if(p.confirmed)return;
      let proof=0;
      if(p.kind==='start'){
        if(!using(draw)||sequence===null||sequence<=p.baseline)return;
        const ticks=domain.entityPort.readClientSnapshot(w.context).value?.ticks;
        if(ticks===undefined){fail(w,'unavailable');return;}
        draw.activated=sequence;draw.began=now();draw.ticks=ticks;
        w.data.started=true;proof=sequence;
      }else{
        const items=draw.hand.status();
        if(items.dirty||items.pending||items.revision<=p.baseline)return;
        if(p.sequence===null&&(flags.usingItemRequested||sequence===null||sequence<=p.baseline||
          flags.source.kind!=='serverMetadata'))return;
        if(p.kind==='load'&&items.loaded!==true||p.kind==='shoot'&&(!w.projectile||!items.issued))return;
        proof=Math.max(items.revision,w.projectile?.sequence??0,p.sequence===null?sequence??0:0);
      }
      p.confirmed=ports.confirm(p.effect,/** @type {string} */(p.intent.targetRef),proof);
      if(!p.confirmed)fail(w,'unconfirmed');
    }catch{fail(w,'changed');}
  }
  /** @param {Domain|null} domain @param {number} id @param {number} sequence */
  function spawn(domain,id,sequence){
    const w=active,p=w?.step;
    if(!w||!domain||w.draw.domain!==domain)return;
    if(id===w.target?.id){
      if(w.impact)w.impact.observe(null);else fail(w,'target');
      return;
    }
    if(!p||p.kind!=='shoot'||p.baseline<0||sequence<=p.baseline||!w.shot)return;
    if(w.projectile?.id===id){w.projectile.ended=true;return;}
    try{
      const row=domain.entityPort.readSnapshot(w.context).value?.entities.find(e=>e.entityId===id);
      if(!row||row.lastSequence!==sequence||!ownProjectile(w.shot,row,domain.playerPort.snapshot().identity.entityId))return;
      if(w.projectile){fail(w,'unconfirmed');return;}
      w.projectile={id,incarnation:row.incarnation,sequence,ended:false};observe(domain);
    }catch{fail(w,'unconfirmed');}
  }
  /** @param {Domain|null} domain @param {Damage} event */
  function damage(domain,event){
    const w=active;
    if(!w||!domain||w.draw.domain!==domain||w.target?.id!==event.entityId)return;
    observe(domain);
    if(w.impact)w.impact.damage(event);
    else fail(w,'changed');
  }
  /** @param {Domain|null} domain @param {number} id @param {number} status @param {number} sequence */
  function status(domain,id,status,sequence){
    const w=active;
    if(!w||!domain||w.draw.domain!==domain||w.target?.id!==id)return;
    observe(domain);
    if(w.impact)w.impact.status(status,sequence);
    else fail(w,'changed');
  }
  /** @param {Domain|null} domain @param {readonly number[]} ids */
  function removed(domain,ids){
    const w=active;
    if(!w||!domain||w.draw.domain!==domain)return;
    if(w.projectile&&ids.includes(w.projectile.id))w.projectile.ended=true;
    if(!w.target||!ids.includes(w.target.id))return;
    if(w.impact)w.impact.observe(null);
    else fail(w,'target');
  }
  /** @param {Work} w */
  async function tick(w){
    const {context}=w;
    try{await ports.clock.waitUntil(Math.min(now()+25,context.deadlineMonoMs,w.lease.expiresAtMonoMs,w.heldUntil),context.signal);}
    catch{fail(w,'stopped');}
  }
  /** @param {Work} w @param {Phase['kind']} kind */
  async function transmit(w,kind){
    if(!usable(w))return false;
    const {draw,context,game,lease}=w,issuer=game.issuerPort;
    let {yaw,pitch}=draw.domain.playerPort.snapshot().position.position;
    if(kind==='shoot'||kind==='start'&&w.input.intent==='projectile'){
      const shot=aim(w);
      if(!shot)return false;
      yaw=shot.arc.yaw;pitch=shot.arc.pitch;
    }
    if(yaw===null||pitch===null){fail(w,'stance');return false;}
    if(!ports.viewReady(yaw,pitch)&&!await ports.orient(yaw,pitch,context,lease)){fail(w,'notSent');return false;}
    if(!usable(w))return false;
    const use=kind==='start'||kind==='shoot'&&weapon(draw)===crossbow;
    const sequence=use?ports.nextSequence(issuer):null;
    if(use&&sequence===null){fail(w,'notSent');return false;}
    const intent=issuer.issueIntent({kind:'itemUse',targetRef:'launcher:'+kind+':'+draw.equipment.choice.slot,expectedRevision:null},context);
    /** @type {Phase} */
    const p={intent,kind,sequence,yaw,pitch,attempted:false,sent:false,confirmed:false,baseline:-1,effect:null};
    w.step=p;
    try{
      const receipt=await game.send(intent,context,lease);
      if(!p.sent||(/** @type {import('../contracts/effects.js').SendReceipt} */(receipt.commitResult))?.status!=='accepted')
        fail(w,p.attempted?'unconfirmed':'notSent');
    }catch{
      if(p.attempted&&!p.effect)submitted(intent,context,true);
      fail(w,p.attempted?'unconfirmed':'notSent');
    }
    while(!p.confirmed&&usable(w)){
      observe(draw.domain);
      if(!p.confirmed&&!w.reason)await tick(w);
    }
    if(p.attempted&&!p.confirmed)w.reason='unconfirmed';
    return p.confirmed&&!w.reason;
  }

  /** @param {Work} w */
  async function charge(w){
    const {draw}=w;
    const ticksNeeded=delay.get(weapon(draw));
    if(!ticksNeeded){fail(w,'unsupportedItem');return false;}
    const duration=ticksNeeded+1;
    if(!hasDrawTime(weapon(draw),Math.min(w.heldUntil,w.context.deadlineMonoMs,w.lease.expiresAtMonoMs)-now())){
      fail(w,'expired');return false;
    }
    if(!await transmit(w,'start'))return false;
    // 只用服务端确认启动之后的世界年龄差。昼夜可冻结，本机物理刻也可能快于低刻率专服。
    /** @type {bigint|null} */let firstAge=null;
    while(usable(w)){
      const ticks=draw.domain.entityPort.readClientSnapshot(w.context).value?.ticks;
      if(draw.began===null||draw.ticks===null||ticks===undefined||!using(draw)){fail(w,'changed');return false;}
      const sample=draw.domain.readWorldAge();
      if(sample&&sample.sequence>draw.activated){
        firstAge??=sample.age;
        if(sample.age<firstAge){fail(w,'changed');return false;}
      }
      if(sample&&firstAge!==null&&sample.age-firstAge>=BigInt(ticksNeeded)&&
        now()-draw.began>=duration*50&&ticks-draw.ticks>=duration){
        draw.ready=true;w.data.charged=true;return true;
      }
      await tick(w);
    }
    return false;
  }

  /** @param {Work} w */
  async function execute(w){
    const {input,draw}=w;
    if(weapon(draw)===crossbow){
      if(!draw.equipment.loaded){
        if(input.intent==='release'){fail(w,'notLoaded');return;}
        if(!await charge(w)||!await transmit(w,'load'))return;
        w.data.consumedCount=1;
        draw.ready=false;draw.activated=0;draw.ended=false;
      }else w.data.charged=true;
      if(input.intent==='load')return;
    }else{
      if(!draw.ready&&!await charge(w))return;
      // release 沿用原蓄力；本次是否启动使用只取自本次 start 的服务端回包。
      w.data.charged=true;
      if(input.intent==='charge'){w.keep=true;return;}
    }
    if(!await transmit(w,'shoot'))return;
    if(!w.target)return;
    const limit=input.goal==='launch'?now()+((w.shot?.arc.path.length??0)+2)*50:w.context.deadlineMonoMs;
    let hitAt=null;
    while(usable(w)){
      observe(draw.domain);
      const impact=w.impact?.facts();
      if(impact?.resolved){if(impact.other)fail(w,'competing');return;}
      if(impact?.hit&&!impact.other){
        // 吸收生命可以挡下全部生命损失。直接伤害事件已确认命中，给同刻后续的生命与姿态包留出两刻。
        hitAt??=now();
        if(impact.gone||now()-hitAt>=100||now()+25>=limit)return;
      }
      if(impact?.gone||impact?.other||now()>=limit)break;
      await tick(w);
    }
    if(input.goal==='hit')fail(w,w.impact?.facts().hit?'competing':'impact');
  }

  /** @param {Work} w */
  function collect(w){
    const {draw,data,step}=w,items=draw.hand.status();
    data.loaded=items.loaded;
    // 只有装填或出手写入才可能消耗弹药，单独启动和保持蓄力都不会产生磨损。
    const loading=step?.kind==='load'&&step.attempted,shooting=step?.kind==='shoot'&&step.attempted;
    if(loading||shooting)data.consumedCount=items.used;
    data.durabilityUsed=shooting?items.wear:0;
    if(step?.attempted&&!step.confirmed){
      if(step.kind==='start'&&data.started!==true)data.started=null;
      if(step.kind==='shoot')data.released=w.projectile&&step.sent?true:null;
      w.reason='unconfirmed';
    }
    if(step?.kind==='shoot'&&step.attempted){
      const impact=w.impact?.facts();
      data.released=w.projectile&&step.sent?true:null;
      if(data.released&&impact?.hit){
        data.hitCount=1;data.dead=impact.dead;data.defeated=impact.defeated;data.damage=impact.loss;
      }else data.damage=null;
      if(weapon(draw)===trident)data.durabilityUsed=null;
      if(weapon(draw)===crossbow&&!items.used)data.consumedCount=items.issued?1:null;
    }
    if(items.dirty&&step?.attempted)w.reason='unconfirmed';
  }
  /** @param {Work} w */
  function mustStop(w){
    if(w.keep)return false;
    if(w.step?.kind==='start'&&w.step.attempted)return true;
    return w.draw.ready&&!w.step?.attempted;
  }
  /** @param {Omit<Work,'token'|'step'|'impact'|'projectile'|'shot'|'reason'|'closing'|'cleanup'|'entered'|'switchIntent'|'switchBaseline'|'keep'>} job */
  async function run(job){
    if(active)throw new Error('主手已有武器操作。');
    const token=ports.reserve(job.context,job.lease);
    /** @type {Work} */
    const w={...job,token,step:null,impact:null,projectile:null,shot:null,reason:null,closing:false,
      switchIntent:null,switchBaseline:null,entered:false,cleanup:null,keep:false};
    active=w;
    try{await execute(w);}
    catch{fail(w,w.step?.attempted?'unconfirmed':'notSent');}
    finally{
      collect(w);
      let stop=mustStop(w);
      // 目标离开范围等正常拒绝发生在父期限内，先按原租约收弓，随后仍可归还临时换装。
      if(stop&&w.draw.activated&&!w.draw.ended&&w.reason!=='unconfirmed'&&active===w){
        try{
          const state=await retract(w.draw,w.context,w.lease);
          if(state==='restored')stop=false;
          if(state==='changed'){stop=false;w.data.handStatus='changed';}
        }catch{}
      }
      if(stop)w.closing=true;
      else{active=null;ports.release(w.token,true);}
    }
    return {reason:w.reason,keep:w.keep,closing:w.closing};
  }

  /** 取消只能切到另一个快捷栏格。对弓和三叉戟，常规停止使用包就是出手。
   * @param {object} token @param {Cleanup} cleanup @param {string|null} [target] */
  function validRelease(token,cleanup,target){
    const w=active;
    if(!w||!w.closing||w.cleanup!==cleanup||w.token!==token||w.entered||w.draw.ended||cleanup.operationRef!==w.context.operationRef||
      target!==undefined&&target!=='cancel-draw:'+w.draw.equipment.choice.slot)return false;
    try{
      const flags=w.draw.domain.playerPort.snapshot().metadataFlags.living;
      return ports.validateRecovery(token,cleanup)&&original(w.draw,true)&&
        (using(w.draw)||!flags.usingItemRequested&&w.draw.began===null&&w.step?.kind==='start'&&w.step.attempted);
    }catch{return false;}
  }
  /** @param {Intent} intent @param {object} token @param {Cleanup} cleanup */
  function bindRelease(intent,token,cleanup){
    if(!active||active.switchIntent||intent.kind!=='itemUse'||!validRelease(token,cleanup,intent.targetRef))
      throw new Error('主手取消缺少本次控制凭据。');
    active.switchIntent=intent;
  }
  /** @param {Intent} intent @param {Cleanup} cleanup */
  function encodeRelease(intent,cleanup){
    const w=active;
    if(!w||intent!==w.switchIntent||!validRelease(w.token,cleanup,intent.targetRef))
      throw new Error('原主手已不再可用。');
    return {name:'held_item_slot',params:{slotId:swapIndex(w.draw)}};
  }
  /** @param {Work} w @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function writeSwitch(w,intent,writer){
    if(!w.cleanup||!validRelease(w.token,w.cleanup,intent.targetRef))throw new Error('取消凭据已过期。');
    const {domain}=w.draw,port=domain.inventoryPort.selection,index=swapIndex(w.draw),before=port.read();
    w.entered=true;
    const baseline=domain.worldPort.receiveSequence();
    try{
      const receipt=writer(intent);
      if(readOrderedWriteAttempt(receipt)===true)w.switchBaseline=baseline;
      if(readOrderedWriteAttempt(receipt)!==true||!port.record(before,index,'sent'))throw new Error('快捷栏切换未确认。');
      return receipt;
    }catch(error){
      if(readOrderedWriteAttempt(error)!==false)port.record(before,index,'uncertain');
      throw error;
    }
  }
  /** @param {Context} context @param {Cleanup} cleanup */
  async function settle(context,cleanup){
    const w=active;
    if(!w||!w.closing||w.context!==context||w.cleanup)return;
    w.cleanup=cleanup;
    const finished=()=>w.draw.domain!==ports.getDomain()||stopped(w.draw,w.switchBaseline??(w.draw.activated||null));
    try{
      if(!finished()&&validRelease(w.token,cleanup)){
        try{await ports.sendRelease('cancel-draw:'+w.draw.equipment.choice.slot,w.token,cleanup);}
        catch(error){
          // 原手在取消包排队时已明确停用。只有发送器证明未进入写端且提交守卫拒绝时，才可沿用这份回执。
          if(!w.switchIntent||w.entered||!w.draw.activated||w.draw.domain!==ports.getDomain()||
             w.draw.issuer!==ports.getGame()?.issuerPort||!ports.validateRecovery(w.token,cleanup)||
             !(error instanceof OrderedPacketSenderError)||error.code!=='commitRejected'||
             !(error.cause instanceof OrderedPacketSenderError)||error.cause.code!=='cleanupCommitRejected'||
             readOrderedWriteAttempt(error)!==false||!stopped(w.draw))throw error;
        }
        while(w.switchBaseline!==null&&!cleanup.signal.aborted&&now()<cleanup.cleanupDeadlineMonoMs&&!finished())
          await ports.clock.waitUntil(Math.min(cleanup.cleanupDeadlineMonoMs,now()+20),cleanup.signal);
      }
    }finally{
      active=null;
      let settled=false;
      try{settled=finished();}finally{ports.release(w.token,settled);}
    }
  }
  /** @param {string} ref @param {string} [hand] */
  function canCancel(ref,hand){
    const w=active;
    return !!w&&(!hand||hand==='main')&&w.context.operationRef===ref&&!w.closing&&
      w.step?.kind==='start'&&w.step.sent&&!w.context.signal.aborted;
  }
  /** @param {(token:object)=>object|null} correct */
  function correctPosition(correct){
    const w=active;
    if(!w||!mustStop(w)||w.entered)return false;
    try{if(!original(w.draw,true))return false;}catch{return false;}
    const next=correct(w.token);
    if(!next)return false;
    w.token=next;w.switchIntent=null;fail(w,'changed');return true;
  }
  function invalidate(){if(active)fail(active,'changed');}
  return Object.freeze({run,owns,valid,encode,write,submitted,observe,spawn,damage,removed,status,
    validRelease,bindRelease,encodeRelease,cleanup:settle,canCancel,correctPosition,invalidate,using,original,retract,stopped});
}
