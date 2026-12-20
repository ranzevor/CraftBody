import { defaultWalkingDistance, walkingParameters } from '../contracts/walking.js';
import { stepBoat } from './boatTravel.js';

/** @typedef {import('./boatTravel.js').BoatState} BoatState */
/** @typedef {import('./boatTravel.js').BoatMath} BoatMath */
/** @typedef {import('./boatTravel.js').BoatStep} BoatStep */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Goal */
/** @typedef {Readonly<{step:BoatStep,forward:-1|0|1,turn?:-1|0|1,settled:boolean}>} BoatSteering */

const drag=Math.fround(0.9),glide=drag/(1-drag);
const quiet=0.0005;

/** 由当前速度开始，连续反桨后仍不倒退。pulse 是一次反桨对最终停点的影响。
 * @param {number} speed @param {number} pulse @param {number} count */
function canBrake(speed,pulse,count){
  return count<=0||(speed+pulse)*drag**count>=pulse;
}

/** 单刻直航。目标 y 是水源格层，船底 y 始终由浮力推进。只有当前和松桨后的停点都在半径内才可停稳。
 * @param {BoatState} state @param {Goal} goal @param {number} surfaceY @param {BoatMath} trig
 * @returns {BoatSteering|null} */
export function steerBoat(state,goal,surfaceY,trig){
  const radius=goal.distance??defaultWalkingDistance;
  const dx=goal.x-state.x,dz=goal.z-state.z,distance=Math.hypot(dx,dz);
  if(!state.inWater||state.deltaRotation!==0||!Number.isInteger(goal.y)||Math.floor(surfaceY)!==goal.y||
    !Number.isFinite(distance)||distance>12||!Number.isFinite(radius)||
    radius<walkingParameters.distance.minimum||radius>walkingParameters.distance.maximum)return null;
  const idle=stepBoat(state,{},surfaceY,trig);
  if(!idle?.state.inWater)return null;
  const inside=distance<=radius,coasting=Math.hypot(dx-glide*state.vx,dz-glide*state.vz)<=radius;
  if(inside&&coasting&&Math.hypot(state.vx,state.vz)<=quiet){
    const balance=Math.fround(surfaceY)-0.5625*0.65;
    const settled=[state,idle.state].every(s=>Math.abs(s.vy)<=quiet&&Math.abs(s.y-balance)<=0.001);
    return Object.freeze({step:idle,forward:0,settled});
  }

  // 用船体实际推进量确定航向。直接按目标的几何角度推算会丢失正弦表的量化偏差。
  const ahead=stepBoat(state,{forward:true},surfaceY,trig);
  if(!ahead)return null;
  const ax=ahead.state.vx-idle.state.vx,az=ahead.state.vz-idle.state.vz,force=Math.hypot(ax,az);
  if(!force)return null;
  const ux=ax/force,uz=az/force,along=dx*ux+dz*uz,side=dx*uz-dz*ux;
  const speed=state.vx*ux+state.vz*uz,drift=state.vx*uz-state.vz*ux;
  if(along<=0||Math.abs(side)>radius||speed<0||Math.abs(drift)>1e-9)return null;

  // 每次前进改变终点约 0.4 格，反桨为相反方向的八分之一。用整桨给横向误差和余滑留出空间。
  const pulse=force/(8*(1-drag)),remaining=along-glide*speed;
  const room=Math.sqrt(Math.max(0,radius*radius-side*side));
  const reserve=Math.max(0,Math.min(0.01,room-pulse-0.005));
  const brakes=Math.ceil((reserve-remaining)/pulse);
  if(remaining+brakes*pulse>room&&!coasting)return null;
  if(!inside&&canBrake(drag*speed+force,pulse,brakes+8))
    return Object.freeze({step:ahead,forward:1,settled:false});

  if(brakes>0&&canBrake(speed,pulse,brakes)){
    // 还能空滑一刻就留到下一刻制动，避免提前失速后为了最后一小段反复加速。
    if(!canBrake(drag*speed,pulse,brakes)){
      const step=stepBoat(state,{back:true},surfaceY,trig);
      return step&&Object.freeze({step,forward:-1,settled:false});
    }
  }else if(!coasting||remaining<0)return null;
  return Object.freeze({step:idle,forward:0,settled:false});
}
