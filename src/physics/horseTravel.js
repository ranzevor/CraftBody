import { defaultWalkingDistance, isWalkingTarget, horseTravel } from '../contracts/walking.js';
import { playerMovementInput, relativePlayerInput } from './playerTravel.js';

/** @typedef {import('../contracts/walking.js').WalkingTarget} Goal */
/** @typedef {Readonly<{x:number,y:number,z:number,yaw:number,pitch:number}>} HorsePose */
/** @typedef {HorsePose & Readonly<{riderYaw:number,riderPitch:number}>} HorseStart */
/** @typedef {-1|0|1} Key */
/** state 是马执行上一刻骑手输入后的脚位和朝向。yaw、pitch 是本刻骑手视角（度），forward 是本刻前进、倒退或松键。
 * jumpPower 只出现在一次起跳帧，使用服务端同步的坐骑属性签发协议动作。
 * @typedef {Readonly<{state:HorsePose,yaw:number,pitch:number,forward:Key,jumpPower?:number}>} HorseFrame */
/** @typedef {{x:number,z:number,vx:number,vz:number,fall:number}} Motion */
/** @typedef {Readonly<{axis:'x'|'z',edge:number,sign:number,half:number}>} Drop */
/** @typedef {Readonly<{x:number,z:number}>} Vector */
/** @typedef {{ground:Vector,air:Vector}} Force */

const f=Math.fround,{ticks:limit,range,friction}=horseTravel,drag=f(friction*f(0.91));
const stride=playerMovementInput({forward:true,back:false,left:false,right:false,jump:false,sprint:false,sneak:false},
  {movingSlowly:false,sneakingSpeed:0.3,usingItem:false,passenger:true}).z;
const zero=Object.freeze({x:0,z:0}),idle={ground:zero,air:zero};
const fallTicks=horseTravel.descentTicks;

/** 本地控制的马不插值，LivingEntity.aiStep 在各轴置零前先衰减旧速度。
 * @param {number} value */
function carried(value){
  const v=value*0.98;
  return Math.abs(v)<0.003?0:v;
}

/** Y 轴先结算碰撞。后缘完全离开上层支撑的下一刻才下落，落地刻仍沿用空中阻尼。
 * @param {Motion} from @param {Force} force @param {Drop|null} drop @returns {Motion} */
function step(from,force,drop){
  const flying=from.fall>0&&from.fall<fallTicks;
  const impulse=flying?force.air:force.ground,resistance=flying?f(0.91):drag;
  const x=carried(from.vx)+impulse.x,z=carried(from.vz)+impulse.z;
  const falling=drop&&(from.fall>0||(from[drop.axis]-drop.edge)*drop.sign+drop.half<=1e-7);
  const fall=falling?Math.min(fallTicks,from.fall+1):0;
  return {x:from.x+x,z:from.z+z,vx:x*resistance,vz:z*resistance,fall};
}

/** @param {number} level */
function dropHeights(level){
  const heights=[level];
  let y=level,velocity=-0.08*f(0.98);
  for(let i=0;i<fallTicks;i++){
    const dy=carried(velocity);
    y=Math.max(level-1,y+dy);heights.push(y);
    velocity=(dy-0.08)*f(0.98);
  }
  return heights;
}

/** 沿单轴下一级，台沿法线指向上层。实际台面、空中净空和下层支撑由世界路径逐格核对。
 * @param {HorseStart} start @param {Goal} goal @param {number} speed @param {()=>boolean} live
 * @param {Drop} drop @param {Goal} [center] */
export function planHorseDescent(start,goal,speed,live,drop,center=goal){
  const {axis,edge,sign,half}=drop,side=axis==='x'?'z':'x';
  if(goal.y!==start.y-1||!Number.isInteger(edge)||Math.abs(sign)!==1||!(half>0&&half<1)||
     goal[side]!==start[side]||(start[axis]-edge)*sign<half||(edge-goal[axis])*sign<half)return null;
  return straight(start,{...goal,y:start.y},speed,live,true,drop,center);
}

/** 只预演有服务器同步跳力的成年马科坐骑直线腾越。动力与逐刻落点仍由原服务端状态复核。
 * @param {HorseStart} start @param {Goal} goal @param {number} speed @param {number} jumpStrength
 * @param {()=>boolean} live @param {number} launchFrame @param {number} [jumpPower]
 * @returns {readonly HorseFrame[]|null} */
export function planHorseJumpTravel(start,goal,speed,jumpStrength,live,launchFrame,jumpPower=100){
  const {x,y,z,riderYaw,riderPitch}=start,dx=goal.x-x,dz=goal.z-z,distance=Math.hypot(dx,dz),radius=goal.distance??defaultWalkingDistance;
  if(!live()||!Number.isInteger(y)||y!==goal.y||!isWalkingTarget(start)||
    !isWalkingTarget({x:goal.x,y:goal.y,z:goal.z,distance:radius})||distance>range||
    (dx===0)===(dz===0)||!Number.isInteger(launchFrame)||launchFrame<0||launchFrame>=limit-2||
    !Number.isInteger(jumpPower)||jumpPower<1||jumpPower>100||!Number.isFinite(jumpStrength)||
    jumpStrength<0.4||jumpStrength>1||!Number.isFinite(speed)||f(speed)<=0||speed>1024||
    ![start.yaw,start.pitch,riderYaw,riderPitch].every(a=>Number.isFinite(a)&&Number.isFinite(f(a)))||
    Math.abs(start.pitch)>90||Math.abs(riderPitch)>90)return null;
  if(distance<=radius)return Object.freeze([]);
  const yaw=f(Math.atan2(-dx,dz)*180/Math.PI)||0,pitch=f(riderPitch),horsePitch=f(pitch*0.5);
  const acceleration=f(f(f(speed)*f(0.21600002))/f(f(friction*friction)*friction));
  /** @param {number} value */
  function force(value){
    const input={x:0,y:0,z:value};
    return {ground:relativePlayerInput(input,acceleration,yaw),air:relativePlayerInput(input,f(f(speed)*f(0.1)),yaw)};
  }
  const push=force(stride),brake=force(f(-stride*0.25));
  /** @type {{x:number,z:number,vx:number,vz:number,y:number,vy:number,airborne:boolean}} */const origin={x,z,vx:0,vz:0,y,vy:0,airborne:false};
  /** @type {readonly HorseFrame[]|null} */let best=null,bestGap=Infinity;
  for(let held=launchFrame+1;held<limit-1;held++)for(let pairs=0;pairs<=3;pairs++){
    if(!live())return null;
    const keys=Array(held).fill(1);
    for(let pair=0;pair<pairs;pair++)keys.push(1,-1);
    /** @type {HorseFrame[]} */const frames=[];
    let state={...origin},travelled=0,previous={x,z};
    for(let index=0;index<limit;index++){
      if(!live())return null;
      if(Math.hypot(state.x-x,state.z-z)>range)break;
      const forward=/** @type {Key} */(keys[index]??0),jump=index===launchFrame?jumpPower:undefined;
      const pose=Object.freeze({x:state.x,y:state.y,z:state.z,yaw:index?yaw:f(riderYaw)%360,pitch:horsePitch});
      frames.push(Object.freeze({state:pose,yaw,pitch,forward,...(jump===undefined?{}:{jumpPower:jump})}));
      if(index>keys.length&&!state.vx&&!state.vz&&!state.airborne){
        const gap=Math.hypot(state.x-goal.x,state.z-goal.z);
        if(gap<=radius&&gap<bestGap&&state.y===y){best=Object.freeze(frames);bestGap=gap;}
        break;
      }
      const horizontal=state.airborne?push.air:push.ground;
      const impulse=forward===1?horizontal:forward===-1?(state.airborne?brake.air:brake.ground):state.airborne?zero:zero;
      const resistance=state.airborne?f(0.91):drag;
      const mx=carried(state.vx)+impulse.x,mz=carried(state.vz)+impulse.z;
      let nextY=state.y,nextVy=state.vy,airborne=state.airborne;
      if(index===launchFrame){nextVy=jumpStrength*jumpPower/100;airborne=true;}
      if(airborne){
        const dy=carried(nextVy);
        nextY=state.y+dy;
        if(nextY<=y&&dy<0){nextY=y;nextVy=0;airborne=false;}
        else nextVy=(dy-0.08)*f(0.98);
      }
      travelled+=Math.hypot(state.x+mx-previous.x,state.z+mz-previous.z);
      if(travelled>range)break;
      previous={x:state.x+mx,z:state.z+mz};
      state={x:state.x+mx,z:state.z+mz,vx:mx*resistance,vz:mz*resistance,y:nextY,vy:nextVy,airborne};
    }
  }
  return live()?best:null;
}

/** 每次转弯先滑行到两轴速度归零。下一段沿用刚写出的骑手视角，共用总帧数和路程预算。
 * @param {HorseStart} start @param {Goal} goal @param {number} speed @param {()=>boolean} live
 * @param {readonly import('../contracts/walking.js').Point[]} [bends] @param {boolean} [climbing]
 * @param {Goal} [center] @returns {readonly HorseFrame[]|null} */
export function planHorseTravel(start,goal,speed,live,bends=[],climbing=false,center=goal){
  if(climbing&&bends.length)return null;
  if(!bends.length||Math.hypot(goal.x-start.x,goal.z-start.z)<=(goal.distance??defaultWalkingDistance))
    return straight(start,goal,speed,live,climbing,null,center);
  if(bends.length>2||Math.hypot(goal.x-start.x,goal.z-start.z)>range)return null;
  /** @type {HorseFrame[]} */const route=[];
  let current=start,distance=0;
  for(const point of [...bends,goal]){
    const segment=straight(current,point,speed,live);
    if(!segment||route.length+segment.length>limit)return null;
    for(const frame of segment){
      const p=route.at(-1)?.state??start;
      distance+=Math.hypot(frame.state.x-p.x,frame.state.z-p.z);
      if(distance>range)return null;
      route.push(frame);
    }
    const last=route.at(-1);
    if(last)current={...last.state,riderYaw:last.yaw,riderPitch:last.pitch};
  }
  return live()?Object.freeze(route):null;
}

/** 已静止的单人鞍马直行。先枚举整步，再按倒退仅有四分之一的力度试算制动及完整滑行。
 * @param {HorseStart} start @param {Goal} goal @param {number} speed 马的有效移动速度属性
 * @param {()=>boolean} live @param {boolean} [crossing] @param {Drop|null} [drop]
 * @param {Goal} [center] 实际停靠圆心，未投影到行进轴 @returns {readonly HorseFrame[]|null} */
function straight(start,goal,speed,live,crossing=false,drop=null,center=goal){
  const {x,y,z,riderYaw,riderPitch}=start,dx=goal.x-x,dz=goal.z-z;
  const distance=Math.hypot(dx,dz),radius=goal.distance??defaultWalkingDistance;
  if(!live()||!Number.isInteger(y)||y!==goal.y||!isWalkingTarget({x,y,z})||
    !isWalkingTarget({x:goal.x,y:goal.y,z:goal.z,distance:radius})||distance>range||
    ![start.yaw,start.pitch,riderYaw,riderPitch].every(a=>Number.isFinite(a)&&Number.isFinite(f(a)))||
    Math.abs(start.pitch)>90||Math.abs(riderPitch)>90||!Number.isFinite(speed)||f(speed)<=0||speed>1024)return null;
  // 上下整级时，水平容差不能代替实际跨过台沿。
  if(!crossing&&distance<=radius)return Object.freeze([]);
  const acceleration=f(f(speed)*f(f(0.21600002)/f(f(friction*friction)*friction)));
  const pitch=f(riderPitch),horsePitch=f(pitch*0.5);
  const origin={x,z,vx:0,vz:0,fall:0};
  const heights=drop?dropHeights(y):[y];
  // 整步会跨过近目标时，可让马背向目标，以倒退小步接近。
  for(const reverse of [false,true]){
    const yaw=f(Math.atan2(reverse?dx:-dx,reverse?-dz:dz)*180/Math.PI)||0;
    /** @param {number} value */
    function force(value){
      const input={x:0,y:0,z:value},ground=relativePlayerInput(input,acceleration,yaw);
      return {ground,air:drop?relativePlayerInput(input,f(f(speed)*f(0.1)),yaw):ground};
    }
    const push=force(stride),brake=force(f(-stride*0.25));
    const drive=reverse?brake:push;
    /** @type {{held:number,pairs:number,gap:number}|null} */let best=null;
    let run=origin;
    for(let held=0;held<limit-1;held++){
      if(!live())return null;
      if(Math.hypot(run.x-x,run.z-z)>Math.min(distance+radius,range))break;
      let end=run;
      // 每组前进、倒退净推进约 3/4 步。至多三组便覆盖整步之间的四分之一间隔。
      for(let pairs=0;pairs<=(reverse?0:3);pairs++){
        if(pairs)end=step(step(end,push,drop),brake,drop);
        const inputs=held+pairs*2;
        if(!inputs||inputs+1>=limit)continue;
        let rest=end,frames=inputs+1;
        do{rest=step(rest,idle,drop);frames++;}while((rest.vx||rest.vz||rest.fall>0&&rest.fall<fallTicks)&&frames<limit);
        if(rest.vx||rest.vz||drop&&(rest.fall!==fallTicks||(drop.edge-rest[drop.axis])*drop.sign<drop.half)||
          Math.hypot(rest.x-x,rest.z-z)>range)continue;
        // 转弯前的停步误差也占用到达半径。正向整步不合适时，仍可尝试背向目标的小步。
        const gap=Math.hypot(rest.x-center.x,rest.z-center.z);
        if(gap<=radius&&(!best||gap<best.gap))best={held,pairs,gap};
      }
      run=step(run,drive,drop);
    }
    if(!best)continue;
    /** @type {Key[]} */const keys=Array(best.held).fill(reverse?-1:1);
    for(let i=0;i<best.pairs;i++)keys.push(1,-1);
    /** @type {HorseFrame[]} */const route=[];
    let p=origin;
    for(let i=0;i<limit;i++){
      if(!live()||!isWalkingTarget({x:p.x,y,z:p.z})||Math.hypot(p.x-x,p.z-z)>range)return null;
      const forward=keys[i]??0;
      const state=Object.freeze({x:p.x,y:heights[p.fall],z:p.z,yaw:i?yaw:f(riderYaw)%360,pitch:horsePitch});
      route.push(Object.freeze({state,yaw,pitch,forward}));
      if(i>keys.length&&!p.vx&&!p.vz&&(!drop||p.fall===fallTicks))return live()?Object.freeze(route):null;
      p=step(p,forward===1?push:forward===-1?brake:idle,drop);
    }
  }
  return null;
}
