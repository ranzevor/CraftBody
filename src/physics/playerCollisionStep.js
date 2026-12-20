import { readDataRecord } from '../contracts/data-record.js';
import { types } from 'node:util';
import { horizontalAxisBlocked } from '../contracts/movement-collision.js';
import { PlayerStateError } from '../contracts/player-state.js';

/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {import('../contracts/player-collision-step.js').PhysicalProposal} Proposal */
/** @typedef {import('../contracts/player-collision-step.js').PhysicalStepReason} Reason */
/** @typedef {import('../contracts/kernel.js').Position} Vector */

/** @param {unknown} raw @returns {Vector} */
function vector(raw){
  const data=readDataRecord(raw,['x','y','z']);
  if(Object.values(data).some(value=>typeof value!=='number'||!Number.isFinite(value)))throw new TypeError('物理位移需要有限三维向量。');
  return Object.freeze({x:/** @type {number} */(data.x),y:/** @type {number} */(data.y),z:/** @type {number} */(data.z)});
}
/** @param {Readonly<Player['scope']>} a @param {Readonly<Player['scope']>} b */
function sameScope(a,b){return a.sessionRef===b.sessionRef&&a.epoch===b.epoch&&a.configurationEpoch===b.configurationEpoch&&a.dimensionEpoch===b.dimensionEpoch&&a.entityRevision===b.entityRevision;}

/** 20 TPS 每次只发布一次当前碰撞限制后的客户端物理点；加速度、流体、输入控制由独立动力学端口提供。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,player:Pick<import('../contracts/player-entity.js').PlayerEntityPort,'snapshot'|'physicalPort'>,
 * movement:import('../contracts/world-movement.js').WorldMovementPort,readSchedule?:()=>number|undefined,
 * readDynamics:(player:Player,context:import('../contracts/kernel.js').WorldReadContext,state:import('../contracts/player-collision-step.js').PhysicalStepState)=>Proposal,
 * finishDynamics?:(player:Player,context:import('../contracts/kernel.js').WorldReadContext,velocity:Vector,result:import('../contracts/world-movement.js').WorldMovementResult)=>Vector,
 * validateControl:(context:import('../contracts/kernel.js').WorldReadContext)=>boolean}} options
 * @returns {import('../contracts/player-collision-step.js').PlayerPhysicalStepPort} */
export function createPlayerCollisionStep({clock,player,movement,readDynamics,finishDynamics,validateControl,readSchedule}) {
  if(!clock||typeof clock.nowMonoMs!=='function'||!player||typeof player.snapshot!=='function'
    ||typeof player.physicalPort?.update!=='function'||!movement||typeof movement.query!=='function'
    ||typeof readDynamics!=='function'||finishDynamics!==undefined&&typeof finishDynamics!=='function'||typeof validateControl!=='function')throw new TypeError('物理步进需要当前玩家、世界、动力学和控制来源。');
  let disposed=false,busy=false;
  /** @type {number|null} */let lastMonoMs=null;
  /** @type {number|undefined} */let lastSchedule;
  /** @type {number|null} */let lastRevision=null;
  /** @type {boolean|null} */let onGround=null;
  /** @type {Player['scope']|null} */let boundScope=null;
  /** @type {Player['position']['position']|null} */let lastPosition=null;
  /** @type {Player['position']['lastCorrection']} */let lastCorrection=null;
  /** @type {Player['position']['lastSleepingMove']} */let lastSleepingMove=null;
  /** @param {import('../contracts/kernel.js').WorldReadContext} context */
  function controlCurrent(context){
    const accepted=/** @type {unknown} */(validateControl(context));
    if(accepted&&(typeof accepted==='object'||typeof accepted==='function')&&typeof /** @type {any} */(accepted).then==='function'){
      void Promise.resolve(accepted).catch(()=>{});return false;
    }
    return accepted===true;
  }
  /** @returns {Player|null} */
  function readPlayer(){
    try{return player.snapshot();}
    catch(error){if(error instanceof PlayerStateError&&error.code==='stalePlayerEntity')return null;throw error;}
  }
  /** @param {Reason} reason @returns {import('../contracts/player-collision-step.js').PhysicalStepResult} */
  function unknown(reason){return Object.freeze({status:/** @type {const} */('unknown'),reason,movement:null,position:null,velocity:null,onGround:null,stepped:false,worldRevision:null});}
  /** @param {import('../contracts/kernel.js').WorldReadContext} context @param {Player} state */
  function eligible(context,state){
    const now=clock.nowMonoMs();
    return !disposed&&context?.clock===clock&&context.signal instanceof AbortSignal&&!context.signal.aborted
      &&now<context.deadlineMonoMs&&context.sessionRef===state.scope.sessionRef&&context.epoch===state.scope.epoch
      &&context.dimensionEpoch===state.scope.dimensionEpoch;
  }
  /** @param {import('../contracts/kernel.js').WorldReadContext} context @param {import('../contracts/block-rules.js').BlockCollisionContext|null} collisionContext */
  function step(context,collisionContext) {
    if(busy)throw new TypeError('同一玩家物理步进不能重入。');
    busy=true;
    try {
      if(disposed)return unknown('stale');
      const state=readPlayer();
      if(!state||!eligible(context,state))return unknown('stale');
      if(!controlCurrent(context))return unknown('controlUnavailable');
      try{player.physicalPort.prepareBody();}
      catch(error){if(error instanceof PlayerStateError&&['stalePlayerEntity','stalePlayerBody'].includes(error.code))return unknown('stale');throw error;}
      const prepared=readPlayer();
      if(!prepared||!eligible(context,prepared)||!sameScope(state.scope,prepared.scope))return unknown('stale');
      const pos=prepared.position.position,body=prepared.body;
      if(!prepared.coverage.player||!prepared.position.replyCompleted||!body.boundingBox
        ||[pos.x,pos.y,pos.z,pos.yaw,pos.pitch].some(value=>typeof value!=='number'||!Number.isFinite(value)))return unknown('positionUnavailable');
      const sameLocation=lastPosition!==null&&lastCorrection===prepared.position.lastCorrection&&lastSleepingMove===prepared.position.lastSleepingMove
        &&/** @type {const} */(['x','y','z']).every(key=>lastPosition?.[key]===pos[key]);
      const scopeChanged=!boundScope||!sameScope(boundScope,prepared.scope);
      if(scopeChanged)lastSchedule=undefined;
      if(scopeChanged||lastRevision!==prepared.position.revision&&!sameLocation){
        boundScope=prepared.scope;lastRevision=prepared.position.revision;onGround=null;lastMonoMs=null;
      }
      const sampled=clock.nowMonoMs(),scheduled=readSchedule?.();
      // 同一调度器按目标节拍去重；独立调用保留实际时钟节流。
      const tooSoon=scheduled!==undefined&&lastSchedule!==undefined ? scheduled<lastSchedule+50 : lastMonoMs!==null&&sampled<lastMonoMs+50;
      if(tooSoon)return unknown('notDue');
      const raw=readDynamics(prepared,context,Object.freeze({onGround}));
      if(types.isProxy(raw))throw new TypeError('物理方案需要普通数据对象。');
      const names=['movement','nextVelocity'];if(Object.hasOwn(raw,'view'))names.push('view');
      const proposal=readDataRecord(raw,names);
      const requested=vector(proposal.movement),nextVelocity=vector(proposal.nextVelocity);
      const view=proposal.view==null?null:readDataRecord(proposal.view,['yaw','pitch']);
      if(view&&Object.values(view).some(value=>typeof value!=='number'||!Number.isFinite(value)||!Number.isFinite(Math.fround(value))))return unknown('invalidMotion');
      const before=readPlayer();
      if(!before||!eligible(context,before)||!sameScope(before.scope,prepared.scope)||before.position.revision!==prepared.position.revision
        ||before.body.revision!==prepared.body.revision||before.attributes.lastSequence!==prepared.attributes.lastSequence)return unknown('positionChanged');
      const stepHeight=prepared.attributes.attributes.find(entry=>entry.key==='generic.step_height')?.value;
      if(typeof stepHeight!=='number'||!Number.isFinite(stepHeight)||stepHeight<0||stepHeight>10)return unknown('invalidMotion');
      const result=movement.query({bounds:body.boundingBox,position:{x:/** @type {number} */(pos.x),y:/** @type {number} */(pos.y),z:/** @type {number} */(pos.z)},
        movement:requested,stepHeight,onGround:onGround===true},context,collisionContext);
      if(result.status!=='calculated'||!result.movement)return unknown('worldUnknown');
      const clipped=Object.freeze({x:horizontalAxisBlocked(requested.x,result.movement.x)?0:nextVelocity.x,
        y:requested.y===result.movement.y?nextVelocity.y:0,
        z:horizontalAxisBlocked(requested.z,result.movement.z)?0:nextVelocity.z});
      const velocity=finishDynamics?vector(finishDynamics(prepared,context,clipped,result)):clipped;
      const last=readPlayer();
      if(!last||!eligible(context,last)||!sameScope(last.scope,prepared.scope)||last.position.revision!==prepared.position.revision
        ||last.body.revision!==prepared.body.revision||last.attributes.lastSequence!==prepared.attributes.lastSequence)return unknown('positionChanged');
      if(!controlCurrent(context))return unknown('controlUnavailable');
      const committedScope=readPlayer();
      if(!committedScope||!eligible(context,committedScope)||!sameScope(committedScope.scope,prepared.scope)
        ||committedScope.position.revision!==prepared.position.revision||committedScope.body.revision!==prepared.body.revision)return unknown('positionChanged');
      const moved=result.movement;
      const nextPosition={x:/** @type {number} */(pos.x)+moved.x,y:/** @type {number} */(pos.y)+moved.y,z:/** @type {number} */(pos.z)+moved.z,
        yaw:Math.fround(/** @type {number} */(view?.yaw??pos.yaw)),pitch:Math.fround(/** @type {number} */(view?.pitch??pos.pitch))};
      if(Object.values(nextPosition).some(value=>!Number.isFinite(value)))return unknown('invalidMotion');
      const applied=player.physicalPort.update({position:nextPosition,velocity});
      const after=readPlayer();
      if(!after||!eligible(context,after)||!sameScope(after.scope,prepared.scope))return unknown('stale');
      if(applied.revision!==after.position.revision||applied.source!=='physics')return unknown('positionChanged');
      lastRevision=applied.revision;lastMonoMs=sampled;lastSchedule=scheduled;
      lastPosition=after.position.position;lastCorrection=after.position.lastCorrection;lastSleepingMove=after.position.lastSleepingMove;
      onGround=result.onGround===true||result.stepped&&onGround===true?true:requested.y!==0?false:onGround;
      return Object.freeze({status:/** @type {const} */('applied'),reason:null,movement:moved,
        position:Object.freeze(nextPosition),velocity,onGround,stepped:result.stepped,worldRevision:result.stateRevision});
    }finally{busy=false;}
  }
  function dispose(){if(disposed)return false;disposed=true;boundScope=null;lastRevision=null;onGround=null;return true;}
  return Object.freeze({step,dispose});
}
