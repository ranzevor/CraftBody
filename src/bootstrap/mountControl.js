import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { mountResult } from '../contracts/mount.js';
import { defaultWalkingDistance } from '../contracts/walking.js';
import { chooseEntityTarget } from './chooseEntityTarget.js';
import { chestBoatBounds, pickVehicle, vehicleStance } from './vehicleTarget.js';
import { camelPoseStable, horseBounds, ridingSpecies } from '../world/horseState.js';
import { sameEatingEntity } from '../inventory/eating.js';
import { projectedPlayerSlot, sameHotbarSelection } from '../inventory/playerInventory.js';
import { playerSource } from '../inventory/pickup.js';
import { playerWindowLayout } from '../inventory/windowLayout.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../contracts/mount.js').MountRequest} Request */
/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {import('../contracts/mount.js').MountReason} Reason */
/** @typedef {import('../contracts/mount.js').MountObservations} Observations */
/** @typedef {import('../contracts/rest.js').Approach} Approach */
/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {Pick<Parameters<typeof import('./treatmentControl.js').createTreatmentControl>[0],
 * 'getDomain'|'getGame'|'trig'|'viewReady'|'register'|'confirm'|'validate'|'canUseHand'|'valid'|'reach'|'withControls'|'orient'>} Ports */
/** @typedef {{domain:Domain,game:Game,context:Context,player:ReturnType<Domain['playerPort']['snapshot']>,
 * window:number,passenger:import('../contracts/entity-client.js').PassengerState,observations:Observations,target:Target,
 * lease:Lease|null,approach:Approach|null,entered:boolean,floor:number,sent:boolean|null,effect:object|null,
 * bounds:import('../contracts/block-rules.js').CollisionBox|null,boarding:{sequence:number,until:number,signal:AbortSignal}|null,
 * main:import('../contracts/player-inventory.js').HotbarSelection|null,confirmed:number|null,invalid:boolean}} Watch */

const resources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['view','hand','window']));
/** @param {Context} context */
const timely=context=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
/** @param {string} species */
const ordinary=species=>species==='minecraft:boat'||species==='minecraft:minecart';

/** 手持食物、马铠或其他可交互物品会改变右键含义。只使用已同步的原空主手。
 * @param {Watch} w @returns {Reason|null} */
function horseIssue(w){
  const {domain,context,target}=w;
  const body=domain.entityPort.readClientSnapshot(context).value?.entities.find(row=>row.entityId===target.id);
  const horse=body?.horse;
  if(!body||body.incarnation!==target.incarnation||body.type!==target.species||!horse)return 'changed';
  if(!horse.metadataValid)return 'unavailable';
  if(!horse.visible)return 'occluded';
  if(target.species==='minecraft:camel'){
    // Vanilla 1.21.1 omits empty SetPassengers updates. The spawn baseline is empty, while every received rider list remains authoritative.
    const raw=domain.entityPort.readSnapshot(context).value?.entities.find(row=>
      row.entityId===target.id&&row.incarnation===target.incarnation&&row.type.name===target.species);
    if(!raw)return 'unavailable';
    if(body.passengers.length!==0||raw.passengerInput?.length)return 'occupied';
    if(!camelPoseStable(horse,domain.readWorldAge()?.age??null))return 'horsePose';
  }
  if(!horse.adult)return 'horseYoung';
  if(!horse.healthy)return 'horseHealth';
  if(horse.requiresTame!==false&&!horse.tamed)return 'horseUntamed';
  if(!horse.saddled)return 'horseSaddle';
  if(horse.scale!==1)return 'horseScale';
  if(!horse.eligible)return 'horsePose';
  const state=domain.inventoryPort.snapshot(),selection=domain.inventoryPort.selection.read();
  // 初始索引 0 只用于建立库存镜像。上马必须已有服务端选槽或本人选槽的实际写出凭据。
  if(!sameEatingEntity(state.scope,w.player.scope)||state.scope!==selection.scope||
    state.lastFullSequence===null||state.stateId===null||state.cursor?.kind!=='empty'||
    selection.source!=='server'&&selection.source!=='sent'||
    selection.selected===null||!Number.isInteger(selection.selected)||selection.selected<0||selection.selected>8||
    selection.selected!==state.selected||state.lastSequence>domain.worldPort.receiveSequence())return 'unavailable';
  if(w.main&&!sameHotbarSelection(w.main,selection))return 'changed';
  const index=36+selection.selected,cell=state.slots[index];
  // 窗口当前已关闭。最后一个同步来源仍可能是容器窗口内的玩家区投影。
  const personal={...state,windowId:0,windowRef:null,layout:playerWindowLayout,generation:w.window};
  if(!cell||cell.kind==='unresolved'||!(playerSource(personal,index)||
    cell.source.sequence>state.lastFullSequence&&cell.source.sequence<=state.lastSequence&&
    projectedPlayerSlot(cell,state.scope,index)))return 'unavailable';
  if(cell.kind!=='empty')return 'horseHand';
  w.main??=selection;
  return null;
}

/** @param {Ports} ports */
export function createMountControl(ports){
  /** @type {Watch|null} */let active=null;
  /** @type {WeakMap<Intent,Watch>} */const writes=new WeakMap();

  /** @param {Watch} w @param {boolean} [approaching] @returns {Reason|null} */
  function status(w,approaching=false){
    const {domain,game,context,lease}=w;
    if(active!==w||w.invalid||domain!==ports.getDomain()||game.issuerPort!==ports.getGame()?.issuerPort)return 'changed';
    const {boarding}=w;
    if(boarding){
      if(!context.signal.aborted||context.signal.reason!=='positionCorrection'||boarding.signal.aborted||
         context.clock.nowMonoMs()>=boarding.until)return 'stopped';
    }else if(!timely(context)||!ports.valid(context)||lease&&!ports.validate(context,lease,resources))return 'stopped';
    const player=domain.playerPort.snapshot(),window=domain.inventoryPort.window();
    if(!window||window.generation!==w.window||window.window!==null)return 'windowChanged';
    if(player.scope!==w.player.scope||player.identity.entityId!==w.player.identity.entityId||
      !player.coverage.player||player.deathObserved||player.abilities.gamemode!==0||
      (boarding?player.position.lastCorrection?.sequence!==boarding.sequence:
        !player.position.replyCompleted||player.position.lastCorrection!==w.player.position.lastCorrection))return 'changed';
    if(!w.entered){
      if(domain.entityPort.passenger()!==w.passenger)return 'changed';
      // 行走末段可能短暂潜行。选取前和站稳后仍复核实际姿态，禁止潜行交互。
      if(player.metadataFlags.living.usingItemRequested||!approaching&&
        (player.metadataFlags.shared.crouching||!ports.canUseHand?.()))return 'busy';
      if(ridingSpecies(w.target.species)){
        const issue=horseIssue(w);
        if(issue)return issue;
      }
    }
    if(boarding)return !boarding.signal.aborted&&context.clock.nowMonoMs()<boarding.until?null:'stopped';
    return timely(context)?null:'stopped';
  }
  /** @param {Watch} w */
  function visible(w){
    const {target,context}=w;
    const current=w.observations.resolve(target.entityRef,context.signal);
    return current?.entityRef===target.entityRef&&current.id===target.id&&
      current.incarnation===target.incarnation&&current.species===target.species;
  }
  /** @param {Watch} w */
  function aimed(w){
    if(!w.lease||w.entered||status(w)||!visible(w))return false;
    const {yaw,pitch}=w.domain.playerPort.snapshot().position.position;
    return yaw!==null&&pitch!==null&&ports.viewReady(yaw,pitch)&&
      pickVehicle(w.domain,w.target,w.context,ports.trig,{yaw,pitch}).ok&&status(w)===null;
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const w=writes.get(intent);
    try{return !!w&&w.context===context&&intent.kind==='interact'&&aimed(w);}
    catch{return false;}
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const w=writes.get(intent);
    if(!w||!valid(intent,context))throw new Error('乘坐目标或交互视角已改变。');
    return {name:'use_entity',params:{target:w.target.id,mouse:0,hand:0,sneaking:false}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const w=writes.get(intent);
    if(!w)throw new Error('缺少本次乘坐凭据。');
    const floor=w.domain.worldPort.receiveSequence();
    const vehicle=w.domain.entityPort.readClientSnapshot(w.context).value?.entities.find(
      row=>row.entityId===w.target.id&&row.incarnation===w.target.incarnation&&row.type===w.target.species);
    const horse=ridingSpecies(w.target.species),cargo=w.target.species==='minecraft:chest_boat';
    const raw=horse||cargo?w.domain.entityPort.readSnapshot(w.context).value?.entities.find(row=>
      row.entityId===w.target.id&&row.incarnation===w.target.incarnation&&row.type.name===w.target.species):null;
    const bounds=horse?(raw&&vehicle?horseBounds(raw,vehicle):null):cargo?(raw&&vehicle?chestBoatBounds(raw):null):vehicle?.bounds;
    if(!bounds||!Number.isSafeInteger(floor)||floor<w.passenger.sequence||!valid(intent,w.context)||
      floor!==w.domain.worldPort.receiveSequence()||!timely(w.context)||
      horse&&(!w.main||!sameHotbarSelection(w.main,w.domain.inventoryPort.selection.read())))
      throw new Error('写出前乘坐条件已改变。');
    w.bounds=bounds;w.entered=true;w.floor=floor;
    let receipt;
    try{
      receipt=writer(intent);
      if(readOrderedWriteAttempt(receipt)!==true)throw new Error('缺少乘坐写入收据。');
      w.sent=true;
      return receipt;
    }catch(error){
      w.sent=(readOrderedWriteAttempt(receipt)??readOrderedWriteAttempt(error))===false?false:null;
      throw error;
    }
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const w=writes.get(intent);
    if(w&&w.context===context&&!w.effect&&w.sent!==false)w.effect=ports.register(intent,context,uncertain);
  }

  /** 原版可先将本人移至载具，再广播乘客。只在本次写入的车体范围内等候后续关系包。
   * 旧动作的控制权照常撤销。观察限于父期限及半秒，给最短一秒的清理期留出收尾时间。
   * @returns {import('../scheduler/actionQueue.js').PositionObservation|null} */
  function positionObservation(){
    const w=active;
    if(!w||w.sent!==true||!w.effect||!w.bounds||w.invalid||w.boarding||!timely(w.context)||
       w.lease?.state!=='granted'||w.lease.ownerOperationRef!==w.context.operationRef||
       w.context.clock.nowMonoMs()>=w.lease.expiresAtMonoMs)return null;
    try{
      const {domain,game,context,bounds}=w,correction=domain.applyingPositionCorrection();
      if(!correction||correction.flags!==0||correction.sequence<=w.floor||domain!==ports.getDomain()||
        game.issuerPort!==ports.getGame()?.issuerPort)return null;
      const actor=domain.playerPort.snapshot(),win=domain.inventoryPort.window(),state=domain.entityPort.passenger();
      if(actor.scope!==w.player.scope||actor.identity.entityId!==w.player.identity.entityId||!actor.coverage.player||
        actor.abilities.gamemode!==0||actor.deathObserved||actor.position.lastCorrection!==w.player.position.lastCorrection||
        !win||win.window!==null||win.generation!==w.window||
        (w.confirmed===null?state!==w.passenger:state?.ride?.sequence!==w.confirmed))return null;
      const {x,y,z,sequence}=correction;
      if(typeof x!=='number'||typeof y!=='number'||typeof z!=='number'||
        !(x>=bounds.minX&&x<=bounds.maxX&&z>=bounds.minZ&&z<=bounds.maxZ&&
          y+actor.body.dimensions.height>bounds.minY&&y<bounds.maxY))return null;
      const until=Math.min(context.deadlineMonoMs,context.clock.nowMonoMs()+500);
      return {context,effect:w.effect,onHandoff:signal=>{w.boarding={sequence,until,signal};},poll:initial=>initial};
    }catch{return null;}
  }

  /** 乘坐后玩家可能接管船只，本地不再有可选取的船体。只读本人乘客关系，不再用视线判断成功。
   * @param {Domain|null} domain */
  function observe(domain){
    const w=active;
    if(!w||!domain||w.domain!==domain||!w.entered||w.invalid||w.confirmed!==null)return;
    try{
      const {context,target}=w;
      if(status(w)){w.invalid=true;return;}
      const state=domain.entityPort.passenger(),ride=state?.ride;
      if(!state){w.invalid=true;return;}
      if(!ride){
        if(state!==w.passenger||!w.boarding&&!domain.entityPort.readClientSnapshot(context).value?.entities.some(
          row=>row.entityId===target.id&&row.incarnation===target.incarnation&&row.type===target.species))w.invalid=true;
        return;
      }
      const pilot=ridingSpecies(target.species)?domain.entityPort.horseControl():
        target.species==='minecraft:chest_boat'?domain.entityPort.boatControl():ride;
      if(!pilot||pilot.entityId!==ride.entityId||pilot.incarnation!==ride.incarnation||pilot.sequence!==ride.sequence||
        ride.entityId!==target.id||ride.incarnation!==target.incarnation||!Number.isSafeInteger(ride.sequence)||ride.sequence<=(w.boarding?.sequence??w.floor)||
        ride.sequence!==state.sequence||ride.sequence>domain.worldPort.receiveSequence()||
        status(w)){
        w.invalid=true;return;
      }
      if(w.sent===true&&w.effect){
        if(ports.confirm(w.effect,target.entityRef,ride.sequence))w.confirmed=ride.sequence;
        else w.invalid=true;
      }
    }catch{w.invalid=true;}
  }

  /** @param {Watch} w @param {Reason|null} reason @param {boolean} [uncertain] */
  function result(w,reason,uncertain=false){
    return mountResult(w.target.entityRef,reason,w.approach,w.sent,uncertain);
  }

  /** @param {Watch} w @param {Lease} lease */
  async function interact(w,lease){
    w.lease=lease;
    const {context,domain,game,target}=w;
    const initial=status(w);
    if(initial||!visible(w))return result(w,initial??'changed');
    const aim=pickVehicle(domain,target,context,ports.trig);
    if(!aim.ok)return result(w,aim.reason);
    if(!await ports.orient(aim.yaw,aim.pitch,context,lease)||!aimed(w))return result(w,status(w)??'changed');
    const intent=game.issuerPort.issueIntent({kind:'interact',targetRef:target.entityRef,expectedRevision:null},context);
    writes.set(intent,w);
    try{
      try{await game.send(intent,context,lease);}
      catch{submitted(intent,context,true);}
      if(w.sent===false)return result(w,status(w)??'notSent');
      if(w.sent===null)return result(w,'writeUnconfirmed',true);
      while(w.effect&&!w.invalid&&w.confirmed===null){
        observe(domain);
        if(w.invalid||w.confirmed!==null)break;
        const wait=w.boarding;
        try{await context.clock.waitUntil(Math.min(wait?.until??context.deadlineMonoMs,context.clock.nowMonoMs()+25),wait?.signal??context.signal);}
        catch{if(wait||!w.boarding)break;}
      }
      return w.confirmed!==null&&!w.invalid?result(w,null):result(w,'unconfirmed',true);
    }finally{writes.delete(intent);}
  }

  /** @param {Request} input @param {Context} context @param {Observations} observations @returns {Promise<Action>} */
  async function mount(input,context,observations){
    const ref=input.entityRef??null;
    if(active)return mountResult(ref,'busy');
    if(!timely(context)||!ports.valid(context))return mountResult(ref,'stopped');
    const game=ports.getGame(),domain=ports.getDomain();
    if(!game||!domain||!['interact','view','window'].every(p=>context.authorizationScope.permissions.includes(p)))
      return mountResult(ref,'unavailable');
    const player=domain.playerPort.snapshot(),window=domain.inventoryPort.window(),passenger=domain.entityPort.passenger();
    if(!passenger||player.scope.sessionRef!==context.sessionRef||player.scope.epoch!==context.epoch||
      player.scope.dimensionEpoch!==context.dimensionEpoch||player.deathObserved||!player.coverage.player||!player.position.replyCompleted||
      player.abilities.gamemode!==0)return mountResult(ref,'unavailable');
    if(passenger.ride)return mountResult(ref,'already');
    if(!window||window.window!==null)return mountResult(ref,'windowChanged');
    if(player.metadataFlags.shared.crouching||player.metadataFlags.living.usingItemRequested||!ports.canUseHand?.())
      return mountResult(ref,'busy');
    let choice;
    try{
      const horse=!!input.nearest&&ridingSpecies('minecraft:'+input.nearest);
      const storage=input.nearest==='chest_boat'||!!input.entityRef;
      choice=chooseEntityTarget(input,context,observations,horse?'mob':'vehicle',
        species=>ordinary(species)||storage&&species==='minecraft:chest_boat'||(horse||!!input.entityRef)&&ridingSpecies(species));
    }
    catch{return mountResult(ref,!timely(context)?'stopped':input.entityRef?'changed':'incomplete');}
    if('reason' in choice){
      if(choice.reason==='notFound'&&input.nearest==='chest_boat')return mountResult(ref,'chestNotFound');
      return mountResult(ref,choice.reason==='notFound'&&input.nearest&&ridingSpecies('minecraft:'+input.nearest)?'horseNotFound':choice.reason);
    }
    const {target}=choice;
    /** @type {Watch} */
    const w={domain,game,context,player,window:window.generation,passenger,observations,target,approach:null,
      lease:null,entered:false,floor:0,sent:false,effect:null,bounds:null,boarding:null,main:null,confirmed:null,invalid:false};
    active=w;
    let walking=false;
    try{
      const initial=status(w);
      if(initial)return result(w,initial);
      const aim=pickVehicle(domain,target,context,ports.trig);
      if(!aim.ok){
        if(target.species==='minecraft:chest_boat'&&aim.reason==='unavailable')return result(w,'chestUnavailable');
        if(aim.reason!=='outOfReach'||input.fixedPosition||!context.authorizationScope.permissions.includes('motion'))
          return result(w,aim.reason);
        const {position,range}=aim,eye=player.body.eyePosition,y=player.position.position.y;
        if(!position||!range||!eye||y===null)return result(w,'unavailable');
        const accepts=vehicleStance(domain,target,context,ports.trig,defaultWalkingDistance);
        if(!accepts)return result(w,'unavailable');
        const height=eye.y-y;
        const current=()=>{
          if(status(w,true))return false;
          const body=domain.entityPort.readClientSnapshot(context).value?.entities.find(row=>row.entityId===target.id);
          const p=body?.position;
          return !!body&&body.incarnation===target.incarnation&&body.type===target.species&&!!p&&
            body.passengers.length<(target.species==='minecraft:boat'?2:1)&&
            p.x===position.x&&p.y===position.y&&p.z===position.z;
        };
        walking=true;
        const move=await ports.reach({...position,y:Math.round(position.y*2)/2},context,{
          range:range+1,current,accept:p=>accepts({x:p.x,y:p.y+height,z:p.z})
        });
        walking=false;
        w.approach=/** @type {Approach} */(move.data);
        if(move.outcome!=='achieved'||!w.approach.arrived)return result(w,'approachFailed',move.outcome==='unknown');
        const stopped=status(w);
        if(stopped||!current())return result(w,stopped??'changed');
      }
      return await ports.withControls(context,lease=>interact(w,lease));
    }catch{
      if(w.sent!==false)return result(w,w.sent===null?'writeUnconfirmed':'unconfirmed',true);
      return result(w,walking?'approachFailed':!timely(context)?'stopped':w.lease?'notSent':'busy',walking);
    }finally{active=null;}
  }

  return Object.freeze({mount,owns:(/** @type {Intent} */ intent)=>writes.has(intent),valid,encode,write,submitted,observe,positionObservation});
}
