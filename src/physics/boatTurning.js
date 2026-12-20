import { atBoatStop, defaultWalkingDistance, walkingParameters } from '../contracts/walking.js';
import { boatCoast, stepBoat } from './boatTravel.js';

/** @typedef {import('./boatTravel.js').BoatState} State */
/** @typedef {import('./boatTravel.js').BoatMath} Trig */
/** @typedef {import('./boatSteering.js').BoatSteering} Steering */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Goal */
/** @typedef {{turns:number,coast:number,ahead:number,back:number,ticks:number,error:number}} Program */

const drag=Math.fround(0.9);
const glide=drag/(1-drag),quiet=0.0005;
// 驾驶的第一刻用于提交骑手输入，还剩 119 刻可转向、推进和滑停。
export const turnHorizon=119;

/** @param {State} state @param {Goal} goal @param {number} surface */
export function boatSettled(state,goal,surface){
  return Math.hypot(state.vx,state.vz)<=quiet&&Math.abs(state.vy)<=quiet&&
    Math.abs(state.deltaRotation)<=0.01&&Math.abs(state.y-(Math.fround(surface)-0.5625*0.65))<=0.001&&
    atBoatStop(state,goal)&&Math.hypot(goal.x-state.x-glide*state.vx,goal.z-state.z-glide*state.vz)<=
      (goal.distance??defaultWalkingDistance);
}

/** @param {number} a @param {number} b */
export function headingDifference(a,b){
  const n=(a-b)%360;
  return n>180?n-360:n< -180?n+360:n;
}

/** @param {{x:number,z:number}} start @param {number} yaw @param {Goal} goal */
export function boatBearing(start,yaw,goal){
  const direction=Math.atan2(start.x-goal.x,goal.z-start.z)*180/Math.PI;
  const delta=headingDifference(direction,yaw);
  // 正后方两侧等距，等价的绝对角度始终先检查左转。
  return delta===180?-180:delta;
}

/** 使用实际的转向、阻尼和正弦表。转向阶段只划单桨，收桨后船头仍会随角速度继续偏转。
 * 同一刻的前进和反桨对最终停点的贡献相差八倍，与之前的平移速度无关。
 * @param {State} start @param {Goal} goal @param {number} surface @param {Trig} trig
 * @param {()=>boolean} live @param {boolean} [alternate] @returns {Steering[]|null} */
export function turnBoat(start,goal,surface,trig,live,alternate=false){
  const dx=goal.x-start.x,dz=goal.z-start.z,distance=Math.hypot(dx,dz);
  const radius=goal.distance??defaultWalkingDistance;
  const angle=boatBearing(start,start.yaw,goal);
  if(alternate&&angle!==-180)return null;
  if(!start.inWater||start.vx!==0||start.vz!==0||start.deltaRotation!==0||Math.abs(start.vy)>0.01||
    !Number.isInteger(goal.y)||Math.floor(surface)!==goal.y||!(distance>radius&&distance<=12)||
    !(radius>=walkingParameters.distance.minimum&&radius<=walkingParameters.distance.maximum)||
    !Number.isFinite(angle)||angle===0)return null;
  const turn=alternate||angle>0?1:-1,stroke={left:turn===-1,right:turn===1};
  /** @type {Program[]} */const selections=[];
  // 每次单桨最终改变航向约 10 度。多试几桨，补偿转弯期间已经产生的前进距离。
  const first=Math.max(1,Math.floor(Math.abs(angle)/10));
  // 折返时船尾先向目标的反方向移动。多转几桨再推进，给漂移修正保留最多 8 桨。
  const last=Math.abs(angle)<=90?Math.min(10,Math.ceil(Math.abs(angle)/10)+3):
    Math.min(26,Math.ceil(Math.abs(angle)/10)+8);
  const count=Math.floor(distance/0.4);
  for(let turns=first;turns<=last;turns++){
    if(!live())return null;
    let state=start;
    for(let i=0;i<turns;i++){
      const action=stepBoat(state,stroke,surface,trig);
      if(!action?.state.inWater)return null;
      state=action.state;
    }
    const restX=state.x+state.vx*glide,restZ=state.z+state.vz*glide;
    const {x,z}=boatCoast(state,turnHorizon-turns,trig);
    for(let coast=0;coast<=45;coast++){
      if(!live())return null;
      for(let ahead=Math.max(1,count-2);ahead<=count+3;ahead++){
        const stop=coast+ahead;
        const ax=restX+x[stop]-x[coast],az=restZ+z[stop]-z[coast];
        for(let back=0;back<=Math.min(ahead*3,9);back++){
          const i=stop+back;
          const error=Math.hypot(ax-(x[i]-x[stop])/8-goal.x,az-(z[i]-z[stop])/8-goal.z);
          if(error>radius-0.01)continue;
          // 先按预测停稳所需时间比较，候选仍须逐刻重演到静止。
          const speed=Math.max(quiet,(0.4*(1-drag**ahead)+0.05)*drag**back-0.05);
          const ticks=Math.max(turns+i+Math.ceil(Math.log(quiet/speed)/Math.log(drag)),turns+60);
          if(ticks<=turnHorizon)selections.push({turns,coast,ahead,back,ticks,error});
        }
      }
    }
  }
  selections.sort((a,b)=>a.ticks-b.ticks||a.error-b.error);
  for(const program of selections.slice(0,12)){
    /** @type {Steering[]} */const frames=[];
    let state=start;
    const firstDrive=program.turns+program.coast,brake=firstDrive+program.ahead,release=brake+program.back;
    for(let tick=0;tick<turnHorizon;tick++){
      if(!live())return null;
      const turning=tick<program.turns;
      const forward=tick<firstDrive||tick>=release?0:tick<brake?1:-1;
      const step=stepBoat(state,turning?stroke:{forward:forward===1,back:forward===-1},surface,trig);
      if(!step?.state.inWater)break;
      state=step.state;
      const settled=tick>=release&&boatSettled(state,goal,surface);
      frames.push(Object.freeze({step,forward,turn:turning?turn:0,settled}));
      if(settled)return frames;
    }
  }
  return null;
}
