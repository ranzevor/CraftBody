import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { minecraftBlockRules } from '../adapters/minecraft/blockRulesData.js';
import { anchorCharges, bedState } from '../contracts/bed.js';
import { formatBlockState } from '../contracts/block-work.js';
import { restResult } from '../contracts/rest.js';
import { restState } from '../contracts/wake.js';
import { countMatchingInventory, inventoryStackState, sameInventoryItem, sameInventoryStackState } from '../inventory/inventoryItem.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('./blockInteractionTransport.js').Game} Game */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/rest.js').RestData} Data */
/** @typedef {import('../world/blockInteractionRay.js').Hit} Hit */
/** @typedef {Extract<import('./restApproach.js').RestApproachResult,{ok:true}>} Selection */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {ReturnType<Domain['readRestTime']>['time']} Time */
/** @typedef {{context:Context,lease:Lease,domain:Domain,game:Game,selected:Selection,
 * scope:import('../contracts/player-entity.js').EntityScope,window:number,data:Data,ref:string,hands:ReturnType<typeof readHands>,
 * hit:Hit|null,entered:boolean,floor:number,sequence:number,ack:boolean,changed:boolean,effect:object|null,
 * confirmed:boolean,enteredTime:Time,wakeTime?:Time,bedSequence:number,poseSequence:number,charged:boolean,
 * sleepTransition:number,spawnBound:boolean}} Work */

const resources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['hand','view','window']));
/** @param {Position} a @param {Position} b */
const same=(a,b)=>a.x===b.x&&a.y===b.y&&a.z===b.z;
/** @param {Time} time */
const day=time=>!!time&&time.dayTick>=0&&time.dayTick<12000;

/** 设点只在已知白天使用床，避免入睡。锚只由对应维度的充能或设点意图使用。
 * @param {Work} w */
function timeAllowed(w){
  const plan=w.selected.plan;
  if(plan.kind!=='bed')return true;
  const {time,weather}=w.domain.readRestTime();
  if(!time)return false;
  if(plan.action==='set')return day(time)&&weather.raining!==true&&!(weather.thunderLevel&&weather.thunderLevel>0);
  return time.dayTick>=12542&&time.dayTick<23460;
}

/** @param {Domain} domain @param {boolean} charge */
function readHands(domain,charge){
  const hands=domain.inventoryPort.equipment().slots;
  if(!hands?.main)throw new Error('角色装备尚未就绪。');
  const main=inventoryStackState(hands.main.item),off=inventoryStackState(hands.off.item);
  const primary=main.stack?.id==='minecraft:glowstone',secondary=off.stack?.id==='minecraft:glowstone';
  const useOff=charge&&!primary&&secondary,slot=useOff?45:hands.main.slot,held=useOff?off:main;
  const count=charge&&held.stack?countMatchingInventory(domain.inventoryPort.snapshot(),held.stack):0;
  return {main,off,selected:hands.main.slot,slot,held,useOff,fuel:primary||secondary,count};
}

/** @param {Work} w */
function handValid(w){
  const player=w.domain.playerPort.snapshot(),win=w.domain.inventoryPort.window();
  if(!win||win.window!==null||win.generation!==w.window||player.scope!==w.scope||player.deathObserved||
    player.abilities.gamemode!==0||player.metadataFlags.living.usingItemRequested||restState(player)?.sleeping!==false)return false;
  const held=readHands(w.domain,w.data.goal==='charge'),before=w.hands;
  return held.selected===before.selected&&held.count===before.count&&
    sameInventoryStackState(held.main,before.main)&&sameInventoryStackState(held.off,before.off);
}

/** 每份燃料要求原槽和全部同组件库存各少一件。缺任一侧的实测值时保留未知。
 * @param {Work} w */
function spent(w){
  const {slot,held,count}=w.hands,stack=held.stack,inventory=w.domain.inventoryPort.snapshot();
  if(!stack||inventory.lastSequence<=w.floor)return false;
  const after=inventoryStackState(inventory.slots[slot]);
  return after.count===held.count-1&&(!after.stack||sameInventoryItem(stack,after.stack))&&
    countMatchingInventory(inventory,stack)===count-1;
}

/** @param {Hit} hit */
function cursor(hit){
  return {cursorX:Math.fround(hit.point.x-hit.position.x),cursorY:Math.fround(hit.point.y-hit.position.y),
    cursorZ:Math.fround(hit.point.z-hit.position.z)};
}

/** 床位引发位置失效后，姿态可以在下一份元数据中到达。两项读取都须晚于实际写入。
 * @param {Pick<Work,'data'|'floor'|'poseSequence'|'bedSequence'>} w @param {Position} head
 * @param {ReturnType<typeof restState>} state */
export function observeSleeping(w,head,state){
  if(!state?.sleeping||!state.position||state.poseSequence<=w.floor||state.bedSequence<=w.floor||
    state.bedSequence!==w.bedSequence||!same(state.position,head))return false;
  w.data.slept=true;w.data.awake=false;w.poseSequence=state.poseSequence;
  return true;
}

/** 两个元数据字段可先后更新。等待中只把已取得的变化交给队列，取消后不再取样。
 * @param {Pick<Work,'data'|'enteredTime'|'wakeTime'|'bedSequence'|'poseSequence'>} w
 * @param {ReturnType<typeof restState>} state @param {Time} time */
export function observeMorning(w,state,time){
  const {data}=w,awake=data.awake,daylight=data.daylight;
  if(time&&time!==w.enteredTime)data.daylight=day(time);
  if(!state)data.awake=null;
  else if(!state.sleeping&&state.bedSequence>w.bedSequence&&state.poseSequence>w.poseSequence){
    data.awake=true;
    if(data.daylight)return restResult(data,null);
    if(w.wakeTime===undefined)w.wakeTime=time;
    else if(time&&time!==w.wakeTime)return restResult(data,'woke_early');
  }
  return data.awake!==awake||data.daylight!==daylight?{pending:restResult(data,'day_pending')}:null;
}

/** 核对入床元数据之后，原实体、原床头和当前睡姿共同指向的绝对坐标。
 * @param {ReturnType<Domain['applyingPositionCorrection']>} input @param {ReturnType<typeof restState>} state
 * @param {Position} head @param {number} sequence */
export function sleepingCorrection(input,state,head,sequence){
  return !!input&&input.sequence>sequence&&(input.flags&7)===0&&state?.sleeping===true&&
    state.bedSequence===sequence&&!!state.position&&same(state.position,head)&&
    input.x===head.x+0.5&&input.y===head.y+0.6875&&input.z===head.z+0.5;
}

/** @param {import('./blockInteractionTransport.js').BlockInteractionPorts} ports
 * @param {typeof import('./blockInteractionTransport.js').pickBlockTarget} pick
 * @param {(issuer:object)=>number|null} nextSequence @param {()=>boolean} busy */
export function createRestTransport(ports,pick,nextSequence,busy){
  /** @type {Work|null} */let active=null;
  /** @type {WeakMap<Intent,Work>} */const writes=new WeakMap();
  // 设点通知没有坐标。上一次可能设点的交互仍在等待服务器确认时，后一次不能认领这段时间的通知。
  /** @type {WeakMap<Domain,number>} */const pendingSpawn=new WeakMap();
  /** @param {Work} w */
  const bound=w=>ports.getDomain()===w.domain&&ports.getGame()?.issuerPort===w.game.issuerPort&&
    w.domain.playerPort.snapshot().scope===w.scope;
  /** @param {Work} w @param {boolean} aim */
  function ray(w,aim){
    return pick(w.domain,w.selected.target,w.context,aim,ports.trig,{requireVisible:true,canUseHand:ports.canUseHand});
  }
  /** @param {Work} w */
  function ready(w){
    return active===w&&!w.entered&&!w.changed&&bound(w)&&ports.validate(w.context,w.lease,resources)&&
      w.selected.current()&&handValid(w)&&timeAllowed(w);
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const w=writes.get(intent);
    try{
      if(!w||w.context!==context||!w.hit||!ready(w))return false;
      const {hit,yaw,pitch,mode}=ray(w,false);
      return !!hit&&!hit.inside&&mode===0&&ports.viewReady(yaw,pitch)&&hit.stateId===w.hit.stateId&&
        hit.direction===w.hit.direction&&same(cursorPoint(hit),cursorPoint(w.hit))&&ready(w);
    }catch{return false;}
  }
  /** @param {Hit} hit */
  function cursorPoint(hit){
    const {cursorX:x,cursorY:y,cursorZ:z}=cursor(hit);
    return {x,y,z};
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const w=writes.get(intent);
    if(!w?.hit||!valid(intent,context))throw new Error('床或重生锚的命中条件已改变。');
    return {name:'block_place',params:{hand:w.hands.useOff?1:0,location:w.selected.target,direction:w.hit.direction,
      ...cursor(w.hit),insideBlock:false,sequence:w.sequence}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const w=writes.get(intent);
    if(!w||!w.hit)throw new Error('缺少设施交互凭据。');
    const floor=w.domain.worldPort.receiveSequence();
    if(!valid(intent,w.context)||w.domain.worldPort.receiveSequence()!==floor)throw new Error('设施已变化。');
    w.floor=floor;w.entered=true;
    w.spawnBound=!pendingSpawn.has(w.domain);
    try{
      const receipt=writer(intent);
      if(readOrderedWriteAttempt(receipt)!==true)throw new Error('缺少设施交互写入收据。');
      w.data.sentToServer=true;
      return receipt;
    }catch(error){
      w.data.sentToServer=readOrderedWriteAttempt(error)===false?false:null;
      throw error;
    }finally{
      if(w.data.sentToServer!==false){
        w.data.hand=w.hands.useOff?'off':'main';
        w.data.face=w.hit.face;w.data.hitPoint=w.hit.point;
        if(w.data.goal==='charge')w.data.consumedCount=null;
        else pendingSpawn.set(w.domain,w.sequence);
      }
    }
  }
  /** @param {Intent} intent @param {Context} context @param {boolean} uncertain */
  function submitted(intent,context,uncertain){
    const w=writes.get(intent);
    if(w&&w.context===context&&!w.effect&&w.data.sentToServer!==false)w.effect=ports.register(intent,context,uncertain);
  }

  /** 只有床头位置本身触发的校正允许队列继续只读观察，不能借用其他位置校正。
   * @param {Work} w */
  function live(w){
    const {context}=w;
    try{
      if(w.changed||active!==w||context.clock.nowMonoMs()>=context.deadlineMonoMs||!bound(w)||
        w.domain.playerPort.snapshot().deathObserved)return false;
      if(context.signal.aborted)return context.signal.reason==='positionCorrection'&&w.sleepTransition>w.floor;
      if(ports.validate(context,w.lease,resources))return true;
    }catch{}
    w.changed=true;
    return false;
  }

  /** @param {Work} w */
  function observe(w){
    if(!w.effect||w.confirmed||w.data.sentToServer!==true||!live(w))return;
    const {domain,data,selected:{plan}}=w,player=domain.playerPort.snapshot();
    if(player.deathObserved)return;
    const sequence=domain.worldPort.receiveSequence();
    if(sequence<=w.floor)return;
    let confirmed=false;
    if(plan.action!=='charge'&&w.spawnBound){
      const notification=domain.lastSpawnSetSequence();
      if(notification!==null&&notification>w.floor&&(!w.sleepTransition||notification<=w.sleepTransition)&&live(w))
        data.spawnSet=true;
    }
    if(plan.kind==='anchor'&&plan.action==='charge'){
      // 原槽减少后，其他槽的同组件数量仍可能在确认包前反向变化。
      const previous=data.consumedCount;
      let consumed;
      try{consumed=spent(w);}catch{data.consumedCount=null;w.changed=true;return;}
      if(!live(w))return;
      data.consumedCount=consumed?1:null;
      if(previous===1&&!consumed){w.changed=true;return;}
      confirmed=w.ack&&w.charged&&consumed;
    }else if(plan.action==='set'){
      confirmed=w.ack&&data.spawnSet===true;
      if(confirmed&&plan.kind==='anchor')data.chargesAfter=plan.charges;
    }else if(plan.kind==='bed'){
      const entry=player.metadata.entries[14],move=player.position.lastSleepingMove;
      // 已提交的床头位置变化本身是一项服务端事实。入睡目标另需同一次睡眠的新姿态。
      if(move&&move.sequence>w.floor&&(!w.sleepTransition||move.sequence===w.sleepTransition)&&
        move.sequence===entry?.lastInput?.sequence&&
        move.entryOrdinal===entry.lastInput.entryOrdinal&&entry.value&&same(move.blockPosition,plan.head)&&
        same(/** @type {Position} */(entry.value),plan.head)){
        w.bedSequence=move.sequence;
        w.enteredTime=domain.readRestTime().time;
        observeSleeping(w,plan.head,restState(player));
        confirmed=true;
      }
    }
    if(confirmed&&live(w))w.confirmed=ports.confirm(w.effect,w.ref,sequence);
  }
  /** @param {Domain|null} domain @param {number} sequence */
  function acknowledge(domain,sequence){
    if(domain&&sequence>=(pendingSpawn.get(domain)??Infinity))pendingSpawn.delete(domain);
    const w=active;
    if(!w||w.domain!==domain||!w.entered||w.sequence!==sequence||w.confirmed)return;
    try{
      if(!live(w)||domain.worldPort.receiveSequence()<=w.floor)return;
      w.ack=true;observe(w);
    }catch{w.changed=true;}
  }
  /** @param {Domain|null} domain @param {readonly import('../contracts/world-state.js').WorldBlockChange[]} changes @param {number} sequence */
  function observeBlocks(domain,changes,sequence){
    const w=active;
    if(!w||w.domain!==domain||w.confirmed||!live(w))return;
    const {plan}=w.selected;
    for(const {position,stateId} of changes){
      if(plan.kind==='anchor'?!same(position,plan.target):!same(position,plan.head)&&!same(position,plan.foot))continue;
      const rule=minecraftBlockRules.stateById(stateId);
      const sent=w.entered&&sequence>w.floor;
      if(plan.kind==='anchor'){
        const level=anchorCharges(rule);
        if(sent&&w.data.sentToServer===true&&plan.action==='charge'&&level===plan.charges+1){
          w.charged=true;w.data.chargesAfter=level;
        }
        else if(w.charged||level!==plan.charges)w.changed=true;
      }else{
        const bed=bedState(rule);
        if(!bed||bed.name!==plan.name||bed.facing!==plan.facing||same(position,plan.head)!==(bed.part==='head')||
          bed.occupied&&(!sent||plan.action!=='sleep'))w.changed=true;
      }
    }
  }
  /** @param {Domain|null} domain @param {number} x @param {number} z */
  function observeColumn(domain,x,z){
    const w=active;
    if(!w||w.domain!==domain||w.confirmed||!live(w))return;
    const {plan}=w.selected;
    const locations=plan.kind==='bed'?[plan.head,plan.foot]:[plan.target];
    if(locations.some(p=>Math.floor(p.x/16)===x&&Math.floor(p.z/16)===z))w.changed=true;
  }
  /** @param {Domain|null} domain */
  function observeWindow(domain){
    const w=active;
    if(!w||w.domain!==domain||w.confirmed)return;
    try{
      if(!live(w))return;
      const win=w.domain.inventoryPort.window();
      if(!win||win.window||win.generation!==w.window||!w.entered&&!handValid(w))w.changed=true;
      if(w.entered)observe(w);
    }catch{w.changed=true;}
  }

  /** 只接受当前角色正在归约的入床坐标。元数据写完后仍须确认姿态、床头和线序，方可继续观察。
   * @returns {import('../scheduler/actionQueue.js').PositionObservation|null} */
  function positionObservation(){
    const w=active;
    if(!w||!w.effect||w.changed||w.data.sentToServer!==true||!w.domain.applyingSleepPosition()||
      w.context.signal.aborted||w.context.clock.nowMonoMs()>=w.context.deadlineMonoMs||!bound(w))return null;
    const {plan}=w.selected,entry=w.domain.playerPort.snapshot().metadata.entries[14];
    if(plan.kind!=='bed'||plan.action!=='sleep'||!entry?.value||!entry.lastInput||entry.lastInput.sequence<=w.floor||
      !same(/** @type {Position} */(entry.value),plan.head))return null;
    w.sleepTransition=entry.lastInput.sequence;
    const sameBed=()=>{
      if(!w.confirmed||w.data.goal!=='day'||!bound(w))return false;
      const player=w.domain.playerPort.snapshot(),state=restState(player);
      // 睡姿和床头可分包。即使队列还没轮询，坐标回显也必须按此刻的原床和两个新字段判断。
      return !player.deathObserved&&player.position.lastSleepingMove?.sequence===w.bedSequence&&
        sleepingCorrection(w.domain.applyingPositionCorrection(),state,plan.head,w.bedSequence)&&
        observeSleeping(w,plan.head,state);
    };
    // 原版离床会下发床旁的位置校正，可能早于姿态清空和 update_time。
    // 只保留同一床边这一次校正后的读取资格，不能用坐标替代实际离床证据。
    const leavingBed=()=>{
      if(!w.confirmed||w.data.goal!=='day'||!bound(w))return false;
      const input=w.domain.applyingPositionCorrection(),actor=w.domain.playerPort.snapshot();
      if(!input||input.sequence<=w.bedSequence||actor.position.lastSleepingMove?.sequence!==w.bedSequence||
        actor.deathObserved||(input.flags&7)!==0)return false;
      const {x,y,z}=input;
      if(typeof x!=='number'||typeof y!=='number'||typeof z!=='number'||Math.abs(y-plan.head.y)>1||
        x-Math.floor(x)!==0.5||z-Math.floor(z)!==0.5)return false;
      if(x===plan.head.x+0.5&&y===plan.head.y+0.6875&&z===plan.head.z+0.5)return false;
      return [plan.head,plan.foot].some(p=>Math.abs(Math.floor(x)-p.x)<=1&&Math.abs(Math.floor(z)-p.z)<=1);
    };
    return {context:w.context,effect:w.effect,sameBed,leavingBed,poll:initial=>{
      if(!w.confirmed||w.data.slept&&w.data.goal==='sleep')return initial;
      if(!bound(w))return restResult(w.data,'changed',!w.data.slept);
      const player=w.domain.playerPort.snapshot(),state=restState(player);
      if(player.deathObserved||player.position.lastSleepingMove?.sequence!==w.bedSequence)
        return restResult(w.data,'changed',!w.data.slept);
      if(!w.data.slept){
        if(!observeSleeping(w,plan.head,state)){
          if(state&&!state.sleeping&&state.bedSequence>w.bedSequence)return restResult(w.data,'unconfirmed',true);
          return null;
        }
        if(w.data.goal==='sleep')return restResult(w.data,null);
        return {pending:restResult(w.data,'day_pending')};
      }
      const morning=observeMorning(w,state,w.domain.readRestTime().time);
      // 同床回显也能在两次轮询之间首次确认睡姿。即使时刻未变也要更新队列持有的终态快照。
      if(!morning&&/** @type {Data} */(initial.data)?.slept!==true)
        return {pending:restResult(w.data,'day_pending')};
      return morning;
    }};
  }

  /** @param {Data} data @param {Selection} selected @param {Context} context @param {Lease} lease
   * @param {(yaw:number,pitch:number)=>Promise<boolean>} orient @returns {Promise<Result>} */
  async function interact(data,selected,context,lease,orient){
    const {target,plan}=selected,domain=ports.getDomain(),game=ports.getGame(),charge=data.goal==='charge';
    if(active||busy()||!domain||!game||!selected.current())return restResult(data,'changed');
    const player=domain.playerPort.snapshot(),window=domain.inventoryPort.window();
    if(!window||window.window||!ports.validate(context,lease,resources))return restResult(data,'window_changed');
    if(restState(player)?.sleeping!==false)return restResult(data,'already_sleeping');
    const hands=readHands(domain,charge);
    if(charge&&!hands.fuel)return restResult(data,'glowstone_required');
    if(plan.kind==='anchor'&&plan.action==='set'&&hands.fuel)return restResult(data,'glowstone_held');
    /** @type {Work} */
    const w={context,lease,domain,game,selected,scope:player.scope,window:window.generation,data,
      ref:'block:'+target.x+','+target.y+','+target.z,hands,hit:null,entered:false,floor:0,sequence:0,ack:false,changed:false,
      effect:null,confirmed:false,enteredTime:null,bedSequence:0,poseSequence:0,charged:false,
      sleepTransition:0,spawnBound:false};
    active=w;
    /** @type {Intent|null} */let intent=null;
    try{
      if(!timeAllowed(w))return restResult(data,'invalid_time');
      if(!ready(w))return restResult(data,'changed');
      const aim=ray(w,true);
      if(!aim.hit||aim.hit.inside||aim.mode!==0)return restResult(data,'out_of_reach');
      if(!await orient(aim.yaw,aim.pitch)||!ready(w))return restResult(data,'changed');
      const {hit,yaw,pitch,mode}=ray(w,false);
      if(!hit||hit.inside||mode!==0||!ports.viewReady(yaw,pitch)||hit.stateId!==aim.hit.stateId)return restResult(data,'changed');
      const sequence=nextSequence(game.issuerPort);
      if(sequence===null)return restResult(data,'not_sent');
      w.sequence=sequence;w.hit=hit;
      data.block=formatBlockState(minecraftBlockRules.stateById(hit.stateId));
      intent=game.issuerPort.issueIntent({kind:'interact',targetRef:w.ref,expectedRevision:null},context);
      writes.set(intent,w);
      try{await game.send(intent,context,lease);}
      catch{submitted(intent,context,true);}
      if(data.sentToServer===false)return restResult(data,'not_sent');
      if(data.sentToServer===null)return restResult(data,'unconfirmed',true);
      while(!context.signal.aborted&&!w.confirmed&&live(w)){
        observe(w);
        if(w.confirmed)break;
        try{await context.clock.waitUntil(Math.min(context.deadlineMonoMs,context.clock.nowMonoMs()+25),context.signal);}
        catch{break;}
      }
      observe(w);
      if(!w.confirmed)return restResult(data,w.changed?'changed':charge?'charge_unconfirmed':
        plan.action==='set'?'spawn_unconfirmed':'unconfirmed',true);
      if(plan.action==='sleep'&&!data.slept)return restResult(data,'unconfirmed',true);
      return restResult(data,data.goal==='day'?'day_pending':null);
    }catch{return restResult(data,w.entered?'unconfirmed':'not_ready',w.entered);}
    finally{if(intent)writes.delete(intent);active=null;}
  }
  return Object.freeze({interact,busy:()=>active!==null,owns:(/** @type {Intent} */intent)=>writes.has(intent),
    valid,encode,write,submitted,acknowledge,observeWindow,observeBlocks,observeColumn,positionObservation});
}
