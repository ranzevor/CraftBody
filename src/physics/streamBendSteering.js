import { relativePlayerInput, playerMovementInput } from './playerTravel.js';
import { horizontallyStill, walkingSteering } from './walkingSteering.js';
import { swimLift } from '../world/swimPath.js';
import { walkingStepLimit } from '../contracts/walking.js';

/** @typedef {import('../world/streamBend.js').StreamBend} Bend */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WadingProfile} Profile */
const zero=Object.freeze({x:0,y:0,z:0});
const advance=playerMovementInput({forward:true,back:false,left:false,right:false,jump:false,sprint:false,sneak:false},
  {movingSlowly:false,sneakingSpeed:0.3,usingItem:false,passenger:false});
const drag=Math.fround(0.8),acceleration=Math.fround(0.02),flowFactor=0.014;
const speed=walkingSteering.wadingDistance/2;

/** 转角计算使用普通水中效率。离底前后加速相同，运动属性变化不允许临时换用另一套惯性。
 * @param {Profile} profile */
export function bendProfile(profile){
  return profile.drag===drag&&profile.acceleration===acceleration;
}

/** 与水流接触归约按相同的 X、Z 顺序统计脚盒里的流向，包括转角两侧同时接触的格子。
 * @param {Bend} path @param {Point} p @param {Point} velocity */
function contact(path,p,velocity){
  const radius=path.radius-0.001;
  let count=0,x=0,z=0,depth=0,bank=true,still=true;
  for(let i=Math.floor(p.x-radius);i<Math.ceil(p.x+radius);i++)
    for(let j=Math.floor(p.z-radius);j<Math.ceil(p.z+radius);j++){
      const row=path.cells.get(i+','+j);
      if(!row)return null;
      const surface=Math.fround(Math.fround(path.origin.y)+row.height);
      if(surface<p.y+0.001)return null;
      depth=Math.max(depth,surface-(p.y+0.001));
      const weight=depth<0.4?depth:1;
      x+=row.x*weight;z+=row.z*weight;count++;
      bank&&=row.i===0;
      still&&=row.x===0&&row.z===0;
    }
  if(!count)return null;
  x=x/count*flowFactor;z=z/count*flowFactor;
  const length=Math.hypot(x,z);
  if(horizontallyStill(velocity)&&length>=1e-4&&length<0.0045000000000000005){
    x=x/length*0.0045000000000000005;z=z/length*0.0045000000000000005;
  }
  return {x,z,bank,still};
}

/** @param {number} value */
const moving=value=>Math.abs(value)<walkingSteering.restSpeed?0:value;
/** @param {number} difference */
const desired=difference=>Math.min(speed,Math.max(-speed,difference*(1-drag)));

/** 以脚位所在的原水道格定位最近一个尚未通过的转角。往返都须先靠近转角中线，
 * 同轴折返或相邻的两个弯不能只用一个世界坐标判断进度。
 * @param {Bend} path @param {Point} p @param {boolean} returning */
function nextTurn(path,p,returning){
  const {route,turns,origin,goal,back}=path;
  const current=path.cells.get(Math.floor(p.x)+','+Math.floor(p.z));
  if(!current)return null;
  const margin=(0.5-path.radius)/2;
  for(let j=0;j<turns.length;j++){
    const i=turns[returning?turns.length-j-1:j],pivot=route[i-1];
    if(current.i===i){
      const near=returning?route[i]:i===1?origin:route[i-2];
      if((p.x-pivot.x)*(near.x-pivot.x)+(p.z-pivot.z)*(near.z-pivot.z)>margin)return pivot;
    }else if(returning?current.i>i:current.i<i)return pivot;
  }
  return returning?back:goal;
}

/** 先抵消水推力和当前惯性，再把按键指向转角或目标。退回时使用同一批格子和相反的行程顺序。
 * @param {Bend} path @param {Point} p @param {Point} velocity @param {boolean} returning */
export function bendFrame(path,p,velocity,returning){
  const flow=contact(path,p,velocity);
  if(!flow)return null;
  const {axis,side,along,origin,goal,back}=path;
  const vx=moving(velocity.x+flow.x),vz=moving(velocity.z+flow.z);
  const waypoint=nextTurn(path,p,returning);
  if(!waypoint)return null;
  const dx=desired(waypoint.x-p.x)-vx,dz=desired(waypoint.z-p.z)-vz;
  const yaw=Math.fround(Math.atan2(-dx,dz)*180/Math.PI);
  const factor=1/(1-drag);
  const lateral=p[side]-back[side]+(side==='x'?vx:vz)*factor;
  const landing=returning?flow.bank&&velocity[axis]*along<=0&&Math.abs(lateral)<=walkingSteering.wadingDistance:
    flow.still&&Math.hypot(p.x+vx*factor-goal.x,p.z+vz*factor-goal.z)<=walkingSteering.wadingDistance;
  const impulse=landing?zero:relativePlayerInput(advance,acceleration,yaw);
  const step={x:vx+impulse.x,y:0,z:vz+impulse.z};
  const coast={x:p.x+step.x*factor,y:origin.y,z:p.z+step.z*factor};
  // 下游的整块挡墙是唯一可用来截断自然滑行的边界。
  if(waypoint===back&&(coast[axis]-back[axis])*along<0)coast[axis]=back[axis];
  const jump=!landing&&swimLift(p.y,velocity.y,origin.y);
  return {forward:!landing,jump,yaw,landing,coast,step,returning};
}

/** 用与水柱检查相同的扫掠范围试算余滑，不能把前后都在原水道内的切角当成可通行。
 * @param {Bend} path @param {Point} p @param {Point} coast */
function withinChannel(path,p,coast){
  const half=path.radius-1e-7;
  if(!(Math.hypot(coast.x-p.x,coast.z-p.z)<=walkingStepLimit))return false;
  for(let x=Math.floor(Math.min(p.x,coast.x)-half);x<Math.ceil(Math.max(p.x,coast.x)+half);x++)
    for(let z=Math.floor(Math.min(p.z,coast.z)-half);z<Math.ceil(Math.max(p.z,coast.z)+half);z++)
      if(!path.cells.has(x+','+z))return false;
  return true;
}

/** 从角色当前速度试算，保留抵消流速、转角修正和松键后的滑行。
 * @param {Bend} path @param {Point} start @param {Point} velocity */
export function bendTicks(path,start,velocity){
  if(![velocity.x,velocity.y,velocity.z].every(Number.isFinite))return null;
  const p={...start};
  const limit=Math.ceil((path.route.length+1)/(advance.z*acceleration-flowFactor));
  for(let i=1;i<=limit;i++){
    const frame=bendFrame(path,p,velocity,false);
    if(!frame||!withinChannel(path,p,frame.coast))return null;
    if(frame.landing&&horizontallyStill(velocity))return i;
    p.x+=frame.step.x;p.z+=frame.step.z;
    velocity={x:frame.step.x*drag,y:0,z:frame.step.z*drag};
  }
  return null;
}
