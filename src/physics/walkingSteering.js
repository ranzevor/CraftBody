import { playerRestSpeed as restSpeed } from '../contracts/player-physics.js';
import { defaultWalkingDistance, walkingHeightTolerance } from '../contracts/walking.js';
import { atWalkingGoal } from '../world/walkingPath.js';
import { playerMovementInput, relativePlayerInput, waterTravelFactors } from './playerTravel.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */

// 与玩家动力学的速度置零和浮点阻尼一致。
const airDrag=Math.fround(0.91),verticalDrag=Math.fround(0.98);
const ordinaryDrag=Math.fround(Math.fround(0.6)*airDrag);
const groundCoast=1/(1-ordinaryDrag);
export const walkingSteering=Object.freeze({restSpeed,waypointDistance:0.16,approachMargin:0.55,wadingDistance:0.08});

/** 空气耗尽时只允许复核正在上浮的轨迹。实际空气数值未知时不代填满值。
 * @param {Player} player @param {boolean} [ascending] @param {boolean} [onGround] @param {number|null} [speed]
 * @returns {import('../contracts/walking.js').WadingProfile|null} */
export function wadingProfile(player,ascending=false,onGround=true,
  speed=player.attributes.attributes.find(a=>a.key==='generic.movement_speed')?.value){
  const {body,metadata,attributes,effects,metadataFlags}=player;
  if(body.scale===null||!(body.dimensions.eyeHeight>1)||metadataFlags.shared.swimming||
    metadataFlags.living.clientUsingItem||metadataFlags.living.usingItemRequested||
    effects.effects.some(row=>row.effect==='minecraft:levitation'||row.effect==='minecraft:dolphins_grace'))return null;
  const air=metadata.entries.find(entry=>entry.key===1&&entry.name==='airSupply');
  if(air?.source.kind==='serverMetadata'&&
    (air.type!=='int'||typeof air.value!=='number'||!Number.isInteger(air.value)||air.value<=0&&!ascending))return null;
  const waterEfficiency=attributes.attributes.find(a=>a.key==='generic.water_movement_efficiency')?.value??0;
  if(!speed||speed<0||!Number.isFinite(speed)||!Number.isFinite(waterEfficiency)||waterEfficiency<0||waterEfficiency>1)return null;
  const water=waterTravelFactors({speed,waterEfficiency,onGround,sprinting:false,dolphinsGrace:false});
  // 常速下每格所需物理刻。入水或离水留出一次重采样的切换成本。
  const dryTicks=(1-ordinaryDrag)/(Math.fround(0.98)*speed);
  const waterTicks=(1-water.drag)/(Math.fround(0.98)*water.acceleration);
  return {...water,dryTicks,waterTicks,transitionTicks:1};
}

/** @param {Point} velocity */
export function horizontallyStill(velocity){
  return Math.abs(velocity.x)<restSpeed&&Math.abs(velocity.z)<restSpeed;
}
/** @param {Point} p @param {Point} next */
export function reachedWaypoint(p,next){
  return Math.abs(p.y-next.y)<=walkingHeightTolerance&&Math.hypot(p.x-next.x,p.z-next.z)<=walkingSteering.waypointDistance;
}
/** @param {Point} p @param {Target} goal */
export function approaching(p,goal){
  return Math.abs(p.y-goal.y)<=walkingHeightTolerance&&
    Math.hypot(p.x-goal.x,p.z-goal.z)<=(goal.distance??defaultWalkingDistance)+walkingSteering.approachMargin;
}
/** @param {number} speed */
function moving(speed){return Math.abs(speed)<restSpeed?0:speed;}

/** 从拟签发帧起，累计松键后水平位移相对该帧位移的倍数。
 * 离开支撑的首帧可能仍报告着地，按最早开始下落估算。落地帧也使用帧前的空中阻尼。
 * @param {Point} p @param {Point} velocity @param {Point} next @param {boolean} onGround
 * @param {Player['attributes']} attributes @param {Player['effects']} [effects] */
export function coastMultiplier(p,velocity,next,onGround,attributes,effects){
  if(onGround&&p.y-next.y<=walkingHeightTolerance)return groundCoast;
  let gravity=attributes.attributes.find(item=>item.key==='generic.gravity')?.value??0.08;
  if(effects?.effects.some(item=>item.effect==='minecraft:slow_falling'))gravity=Math.min(gravity,0.01);
  let weight=onGround?ordinaryDrag:airDrag;
  if(gravity<=0||velocity.y>0||effects?.effects.some(item=>item.effect==='minecraft:levitation'))
    return 1+weight/(1-airDrag);
  let dy=moving(onGround?Math.max(velocity.y,-gravity*verticalDrag):velocity.y);
  let remaining=p.y-next.y+dy,total=1;
  while(remaining>=-walkingHeightTolerance){
    dy=moving((dy-gravity)*verticalDrag);
    // 重力不足以越过速度置零阈值时，不假定何时落地。
    if(dy>=0)return total+weight/(1-airDrag);
    remaining+=dy;
    total+=weight;
    weight*=airDrag;
  }
  return total+weight*groundCoast;
}

/** 同轴缓流中，每刻先按脚盒内的流动格占比施加推力，再按物理阈值置零。
 * 只有松键后能完全进入静水才返回停点。未来各刻不假定仍有方向输入。
 * @param {Point} p @param {Point} velocity @param {import('../contracts/walking.js').Upstream} stream
 * @param {import('../contracts/walking.js').WadingProfile} profile @param {number} [pulse] */
export function upstreamGlide(p,velocity,stream,profile,pulse=0){
  const {axis,sign,edge,radius}=stream,side=axis==='x'?'z':'x';
  if(moving(velocity[side])!==0||!(profile.drag>=0&&profile.drag<1))return null;
  let offset=(p[axis]-edge)*sign,speed=velocity[axis]*sign;
  const wet=radius-0.001;
  // 水中非冲刺阻尼最高为 0.8。只预测当前一次松键，未收敛仍交给下一帧重新决策。
  for(let i=0;i<40;i++){
    const push=offset<=-wet?0.014:offset<wet?0.007:0;
    const step=moving(speed-push)+(i===0?pulse:0);
    if(step<=0){
      if(step<0||offset<radius-1e-7)return null;
      return {x:p.x,y:p.y,z:p.z,[axis]:edge+sign*offset};
    }
    offset+=step;
    speed=step*profile.drag;
  }
  return null;
}

/** 首帧按当前着地状态加速，估计松键后最终脚位。
 * @param {Point} p @param {Point} velocity @param {Point} next
 * @param {import('../contracts/kernel.js').ControlKeys} keys @param {number} yaw
 * @param {Player['attributes']} attributes @param {boolean} [onGround] @param {number} [multiplier] @param {number} [waterAcceleration] */
export function coastPosition(p,velocity,next,keys,yaw,attributes,onGround=true,multiplier=coastMultiplier(p,velocity,next,onGround,attributes),waterAcceleration){
  const speed=waterAcceleration??(onGround?attributes.attributes.find(item=>item.key==='generic.movement_speed')?.value:0.02);
  if(speed===undefined)return null;
  const sneakingSpeed=attributes.attributes.find(item=>item.key==='player.sneaking_speed')?.value??0.3;
  const input=playerMovementInput(keys,{movingSlowly:keys.sneak,sneakingSpeed,usingItem:false,passenger:false});
  const impulse=relativePlayerInput(input,speed,yaw);
  const x=p.x+(moving(velocity.x)+impulse.x)*multiplier;
  const z=p.z+(moving(velocity.z)+impulse.z)*multiplier;
  return {x,y:next.y,z};
}
/** 用本帧的速度估计松键后的落点，每次决策都重新读取位置、速度和下一脚位。
 * @param {Point} p @param {Point} velocity @param {Point} next @param {Target} goal
 * @param {boolean} final @param {boolean} precision @param {boolean} onGround @param {number} [multiplier]
 * @param {(coast:Point)=>boolean} [canStop] */
export function walkDirection(p,velocity,next,goal,final,precision,onGround,multiplier=onGround?groundCoast:1,canStop){
  const level=Math.abs(p.y-next.y)<=walkingHeightTolerance;
  const factor=onGround&&!level?1:multiplier;
  const x=p.x+moving(velocity.x)*factor;
  const z=p.z+moving(velocity.z)*factor;
  const coast={x,y:onGround?p.y:next.y,z};
  const slow=precision&&onGround&&level;
  const nearEnd=!goal.mode||goal.mode==='walk'||Math.hypot(coast.x-next.x,coast.z-next.z)<=walkingSteering.wadingDistance;
  if(final&&nearEnd&&atWalkingGoal(coast,goal)&&(!canStop||canStop(coast)))return null;
  if(!final&&reachedWaypoint(coast,next)&&!horizontallyStill(velocity))return null;
  const dx=next.x-x,dz=next.z-z;
  if(Math.hypot(dx,dz)<1e-6)return null;
  return {yaw:Math.fround(Math.atan2(-dx,dz)*180/Math.PI),sneak:slow};
}
