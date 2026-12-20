import { atBoatStop } from '../contracts/walking.js';
import { chestBoatSeat, readDrivenVehicle, vehiclePositionReady, unobstructed } from './vehicleNavigation.js';
import { boatPath, boatSurface, boatFootprintCurrent, boatPathCurrent, boatBorderCurrent } from '../world/boatPath.js';
import { stepBoat } from '../physics/boatTravel.js';
import { boatBearing, turnBoat, turnHorizon } from '../physics/boatTurning.js';
import { boatDetours } from '../physics/boatDetour.js';
import { sweptAlong } from '../world/vehicleSweep.js';
import { steerBoat } from '../physics/boatSteering.js';
import { ridingFrameMs, ridingStopTicks } from './ridingControl.js';

/** @typedef {import('./walkingPreview.js').WalkingDomain} Domain */
/** @typedef {import('../contracts/entity-client.js').Ride} Ride */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Read */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Goal */
/** @typedef {import('../physics/boatTravel.js').BoatMath} Trig */
/** @typedef {import('../physics/boatSteering.js').BoatSteering} Steering */
/** @typedef {NonNullable<ReturnType<typeof readBoat>>} BoatObservation */
/** @typedef {NonNullable<ReturnType<typeof chartBoat>>} Passage */

/** 首乘木船使用服务器的船底坐标。失去控制后，仍在原船上也不能沿用先前的驾驶权。
 * @param {Domain} domain @param {Ride} ride @param {Read} context */
export function readBoat(domain,ride,context){
  return readDrivenVehicle(domain,ride,context,'boat');
}

/** 预览和执行按同一模型核对实际航向、剩余滑行和目标水格。整段水道与预测停点均需有足够空间。
 * @param {Domain} domain @param {Read} context @param {BoatObservation} read @param {Goal} target @param {Trig} trig */
export function chartBoat(domain,context,read,target,trig){
  const course=passage(domain,context,read,target,trig,false),yaw=read.heading?.yaw;
  if(course||yaw==null||boatBearing(read.position,yaw,target)!==-180||atBoatStop(read.position,target))return course;
  if(context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)return null;
  // 同一组原船事实、同一父期限。另一侧也要逐刻重演并核对整段净空。
  return passage(domain,context,read,target,trig,true);
}

/** @param {Domain} domain @param {Read} context @param {BoatObservation} read @param {Goal} target @param {Trig} trig
 * @param {boolean} alternate */
function passage(domain,context,read,target,trig,alternate){
  const {raw,position:start,heading}=read;
  const surface=boatSurface(target.y);
  const yaw=heading?.yaw,pitch=heading?.pitch;
  if(yaw==null||pitch==null||Math.abs(pitch)>90||!raw.velocity||raw.velocity.x!==0||raw.velocity.z!==0||
    Math.abs(raw.velocity.y)>0.01)return null;
  let state={...start,yaw,pitch,vx:0,vy:raw.velocity.y,vz:0,deltaRotation:0,inWater:true};
  /** @type {Steering[]} */const frames=[];
  const live=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
  // 第一次发送骑手方向之前，船体尚未收到本行程的划桨输入。
  if(!atBoatStop(start,target)){
    const first=stepBoat(state,{},surface,trig);
    if(!first?.state.inWater)return null;
    frames.push(Object.freeze({step:first,forward:0,settled:false}));
    state=first.state;
  }
  for(let i=0;i<turnHorizon;i++){
    if(!live())return null;
    const next=steerBoat(state,target,surface,trig);
    if(!next){
      if(i!==0||atBoatStop(start,target))return null;
      const curve=turnBoat(state,target,surface,trig,live,alternate);
      if(!curve||curve.length>turnHorizon)return null;
      frames.push(...curve);
      state=curve[curve.length-1].step.state;
      break;
    }
    if(atBoatStop(start,target)){
      if(!next.settled)return null;
      break;
    }
    frames.push(next);
    state=next.step.state;
    if(next.settled)break;
  }
  if(frames.length&&!frames.at(-1)?.settled)return null;
  const width=raw.type.width;
  /** @type {{box:import('../world/boatPath.js').Barrier,half:number}[]} */const barriers=[];
  const straight=frames.length>=2&&!frames.some(f=>f.turn);
  const direct=verifyCourse(domain,context,read,target,trig,frames,
    straight?(box,half=width/2)=>barriers.push({box,half}):undefined);
  if(direct||!barriers.length||!live())return direct;
  // 直航受已知整块或实体挡住时才试算两侧。实体位移不意味着原位置已经腾空。
  /** @param {Point} a @param {Point} b */
  const clear=(a,b)=>!barriers.some(({box,half})=>sweptAlong(a,b,half,box));
  if(!clear(start,start))return null;
  const curves=boatDetours(frames[0].step.state,target,surface,trig,width,clear,live);
  for(const curve of curves){
    const plan=verifyCourse(domain,context,read,target,trig,[frames[0],...curve]);
    if(plan)return plan;
  }
  return null;
}

/** @param {Domain} domain @param {Read} context @param {BoatObservation} read @param {Goal} target
 * @param {Trig} trig @param {Steering[]} frames @param {(box:import('../world/boatPath.js').Barrier,half?:number)=>void} [blocked]
 * @param {{start:Point,written:number}} [continuation] */
function verifyCourse(domain,context,read,target,trig,frames,blocked,continuation){
  const start=continuation?.start??read.position,state=frames.at(-1)?.step.state??start;
  const end=Object.freeze({x:state.x,y:state.y,z:state.z});
  const levels=[start.y,...frames.map(f=>f.step.state.y)];
  const trace=Object.freeze(frames.map(f=>f.step.state)),turning=frames.some(frame=>frame.turn);
  const yaw=read.heading?.yaw;
  const seat=read.raw.type.name==='minecraft:chest_boat'&&yaw!=null&&!turning&&trace.every(p=>p.yaw===yaw)?
    {yaw,...chestBoatSeat(yaw,trig)}:undefined;
  const range={low:Math.min(...levels),high:Math.max(...levels),trace,...(seat?{seat}:{})};
  // 直航也可能只驶到目标半径内。逐刻核对船体经过的区域和预计停点。
  const checkedFrom=continuation?.written??0;
  const path=boatPath(domain,context,start,target,trace,blocked,checkedFrom);
  if(!path||!atBoatStop(end,target)||!unobstructed(domain,context,read,end,range,continuation?.written??0,blocked))return null;
  const revision=domain.worldPort.readDimension(context).stateRevision;
  return {path,frames:Object.freeze(frames),start,end,revision,range,turning,checkedFrom};
}

/** @param {Domain} domain @param {Read} context @param {BoatObservation} read @param {Passage} plan @param {number} [confirmed]
 * @param {(box:import('../world/boatPath.js').Barrier,half?:number)=>void} [blocked] */
export function boatPassageCurrent(domain,context,read,plan,confirmed=0,blocked){
  const current=domain.worldPort.readDimension(context);
  if(!current.value||current.reason||current.epoch!==context.epoch||current.dimensionEpoch!==context.dimensionEpoch)return false;
  if(current.stateRevision!==plan.revision||confirmed<plan.checkedFrom){
    if(!boatPathCurrent(domain,context,plan.path,blocked,confirmed))return false;
    plan.revision=current.stateRevision;plan.checkedFrom=confirmed;
  }
  const expected=confirmed?plan.frames[confirmed-1].step.state:plan.start;
  return boatFootprintCurrent(domain,context,plan.path,read.position,expected,plan.range.trace[confirmed]??plan.end)&&
    unobstructed(domain,context,read,plan.end,plan.range,confirmed,blocked)&&
    boatBorderCurrent(domain,context,plan.path,plan.end,plan.revision,read.position,confirmed);
}

/** 直航途中首次遇到已确认的实体或整块障碍时，保留发过的输入以及由它决定的下一步。
 * 从该步试算两侧，已占用的停点不能改选；已转向的行程也不能再次改道。
 * @param {Domain} domain @param {Read} context @param {BoatObservation} read @param {Passage} plan
 * @param {Goal} goal @param {Trig} trig @param {number} written @param {number} deadline */
export function redirectBoat(domain,context,read,plan,goal,trig,written,deadline){
  if(plan.turning||written<2||plan.frames[written]?.forward!==1||
     Math.hypot(read.position.x-plan.start.x,read.position.z-plan.start.z)<=0.003)return null;
  const width=read.raw.type.width;
  /** @type {{box:import('../world/boatPath.js').Barrier,half:number}[]} */const barriers=[];
  if(boatPassageCurrent(domain,context,read,plan,written,(box,half=width/2)=>barriers.push({box,half}))||
     !barriers.length)return null;
  const live=()=>!context.signal.aborted&&context.clock.nowMonoMs()<deadline;
  /** @param {Point} a @param {Point} b */
  const clear=(a,b)=>!barriers.some(({box,half})=>sweptAlong(a,b,half,box));
  const base=plan.frames[written].step.state;
  if(!live()||!clear(plan.end,plan.end)||!clear(read.position,base))return null;
  const prefix=plan.frames.slice(0,written+1);
  for(const curve of boatDetours(base,goal,plan.path.surfaceY,trig,width,clear,live,written)){
    const needed=(1+curve.length+ridingStopTicks)*ridingFrameMs;
    if(!live()||context.clock.nowMonoMs()+needed>=deadline)continue;
    // 保留原路程预算，动态实体从当前原船实位核对到下一步，再沿新航段核对。
    const revised=verifyCourse(domain,context,read,goal,trig,[...prefix,...curve],undefined,{start:plan.start,written});
    if(revised?.turning&&live()&&context.clock.nowMonoMs()+needed<deadline)return revised;
  }
  return null;
}

/** 船速另行同步，不能用新位置包替代速度事实。每轴按 1/8000 格每刻量化。
 * @param {Passage} plan @param {Point} v @param {BoatObservation} baseline @param {number} written */
export function boatVelocityMatches(plan,v,baseline,written){
  const initial=baseline.raw.velocity;
  if(!initial)return false;
  const tolerance=1/8000+1e-9;
  if(v.x===0&&v.z===0&&(v.y===0||v.y===initial.y))return true;
  for(let i=0;i<written;i++){
    const s=plan.frames[i].step.state;
    if(Math.abs(v.x-s.vx)<=tolerance&&Math.abs(v.y-s.vy)<=tolerance&&Math.abs(v.z-s.vz)<=tolerance)return true;
  }
  return false;
}

/** @param {Passage} plan */
function coursePreview(plan){
  const {trace}=plan.range;
  if(!plan.turning)return plan.path.route;
  const route=[];
  let last=plan.start;
  for(const p of trace){
    if(Math.hypot(p.x-last.x,p.z-last.z)<0.5||Math.hypot(p.x-plan.end.x,p.z-plan.end.z)<0.25)continue;
    route.push(Object.freeze({x:p.x,y:plan.path.level,z:p.z}));
    last=p;
  }
  route.push(Object.freeze({x:plan.end.x,y:plan.path.level,z:plan.end.z}));
  return Object.freeze(route);
}

/** @param {Domain} domain @param {Goal} goal @param {Read} context @param {Trig|undefined} trig
 * @returns {import('../contracts/walking.js').WalkingPlan} */
export function previewBoat(domain,goal,context,trig){
  try{
    const ride=domain.entityPort.boatControl?.();
    if(!ride||!trig)return {route:null,reason:'unsupported'};
    const read=readBoat(domain,ride,context);
    if(!read||!vehiclePositionReady(read))return {route:null,reason:'not_synced'};
    const plan=chartBoat(domain,context,read,goal,trig);
    if(!plan)return {route:null,reason:'obstructed'};
    if(domain.entityPort.boatControl?.()!==ride||context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)
      return {route:null,reason:'expired'};
    return {route:coursePreview(plan),reason:null};
  }catch{return {route:null,reason:'not_synced'};}
}
