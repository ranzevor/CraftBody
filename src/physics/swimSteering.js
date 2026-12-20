import { coastPosition, horizontallyStill, reachedWaypoint, walkDirection, walkingSteering, wadingProfile } from './walkingSteering.js';
import { defaultWalkingDistance } from '../contracts/walking.js';
import { breathingTicks, canFloat, canEstimateDive, lowSwimAir, swimAir, swimBreathingReserve, swimFrameMs, swimLift, swimSettleTicks, swimTicks } from '../world/swimPath.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */

/** 本步加速和阻尼按当前是否着底计算。上浮或滑出浅台后，余速按离底后的水中效率衰减。
 * @param {number} first @param {number} afloat */
function waterCoast(first,afloat){
  return first===afloat?1/(1-first):1+first/(1-afloat);
}

/** 上浮只有竖直输入。已有横向速度仍会滑行，复核范围必须覆盖自然停止处。
 * @param {Player} actor @param {Point} start @param {number} level @param {boolean} [onGround] @param {number|null} [speed] */
export function ascentPoint(actor,start,level,onGround,speed){
  const flat={x:start.x,y:level,z:start.z};
  if(onGround===undefined)return flat;
  const {x,y,z}=actor.position.velocity;
  const profile=wadingProfile(actor,true,onGround,speed);
  if(!profile||x===null||y===null||z===null)return null;
  const {drag,acceleration}=profile;
  const afloat=onGround?wadingProfile(actor,true,false,speed):profile;
  if(!afloat)return null;
  const keys={forward:false,back:false,left:false,right:false,jump:true,sprint:false,sneak:false};
  return coastPosition(flat,{x,y,z},flat,keys,0,actor.attributes,onGround,waterCoast(drag,afloat.drag),acceleration);
}

/** @param {Player} actor @param {Point} p @param {Point} velocity @param {boolean} onGround
 * @param {readonly Point[]} route @param {number} index @param {Target} target @param {number} level
 * @param {boolean} rescuing @param {(point:Point)=>boolean} canLand @param {number|null} [speed] */
export function swimFrame(actor,p,velocity,onGround,route,index,target,level,rescuing,canLand,speed){
  // 本帧仍可能踩在浅台上，剩余航段的横移则在离底后进行。
  const afloat=wadingProfile(actor,true,false,speed);
  const current=onGround?wadingProfile(actor,true,true,speed):afloat;
  if(!afloat||!current||!route.length||actor.body.pose!==0)return null;
  const {drag,acceleration}=current;
  const air=swimAir(actor);
  const eye=actor.body.dimensions.eyeHeight;
  const breathing=breathingTicks(actor);
  const under=p.y+eye<=level+Math.fround(8/9);
  const low=lowSwimAir(air,p.y,level);
  const atDepth=target.y+eye<=level+Math.fround(8/9);
  const flat={x:p.x,y:level,z:p.z};
  while(index<route.length-1&&reachedWaypoint(flat,route[index]))index++;
  const final=index===route.length-1;
  const waypoint=route[index],next={...waypoint,y:level};
  const limit=target.distance??defaultWalkingDistance;
  // 目标点下方可能是深水，当前脚盒却仍搭在浅台边。松开方向键和升力都要核对实际支撑高度。
  /** @param {Point} at */
  const supported=at=>canLand({x:at.x,y:waypoint.y,z:at.z});
  const canTravel=canFloat(actor)&&canEstimateDive(actor,level,target.y);
  const aligned=canTravel&&!rescuing&&!low&&final&&Math.hypot(p.x-target.x,p.z-target.z)<=limit&&
    Math.hypot(p.x-next.x,p.z-next.z)<=walkingSteering.wadingDistance&&horizontallyStill(velocity)&&supported(p);
  const ticks=canTravel?swimTicks(p,route,index,level,afloat.waterTicks,aligned,velocity.y):null;
  const diveMs=target.y<level&&ticks!==null?(ticks+swimSettleTicks)*swimFrameMs:0;
  const mustExit=low||ticks===null||atDepth&&breathing<swimBreathingReserve+ticks;
  const rescue=rescuing||mustExit;
  const landing=aligned&&!rescue;
  const rise=rescue||!landing&&p.y<level+0.04;
  const coastFactor=1/(1-drag);
  const facing=rise||landing?null:walkDirection(flat,velocity,next,{...target,y:level},final,false,true,coastFactor,supported);
  // 用向上惯性提前停止上浮。末段松开升力，在已复核的水柱内自然下潜。
  const jump=(!landing||rescue)&&swimLift(p.y,velocity.y,level);
  const keys={forward:!!facing,back:false,left:false,right:false,jump,sprint:false,sneak:false};
  const view={yaw:facing?.yaw??actor.position.position.yaw??0,pitch:actor.position.position.pitch??0};
  const coast=coastPosition(flat,velocity,next,keys,view.yaw,actor.attributes,onGround,coastFactor,acceleration);
  if(!coast)return null;
  // 当前阻尼用于瞄向停点。起浮或越出台沿的扫掠上界另按余下帧离底计算。
  const afterLift=waterCoast(drag,afloat.drag);
  const sweep=afterLift>coastFactor?coastPosition(flat,velocity,next,keys,view.yaw,actor.attributes,onGround,afterLift,acceleration):null;
  return {view,keys,index,final,waypoint,coast,sweep,rescue,mustExit,surfaced:!under&&p.y>=level&&!low,landing,diveMs};
}
