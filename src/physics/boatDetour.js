import { defaultWalkingDistance } from '../contracts/walking.js';
import { boatCoast, stepBoat } from './boatTravel.js';
import { boatBearing, boatSettled, turnHorizon } from './boatTurning.js';

/** @typedef {import('./boatTravel.js').BoatState} State */
/** @typedef {import('./boatTravel.js').BoatMath} Trig */
/** @typedef {import('./boatSteering.js').BoatSteering} Steering */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Goal */
/** @typedef {{turn:-1|1,out:number,wait:number,drive:number,backTurn:number,coast:number,ahead:number,brake:number,
 * ticks:number,error:number}} Program */

const drag=Math.fround(0.9),glide=drag/(1-drag),pulse=Math.fround(0.04)/(1-drag);
const degreesPerStroke=1/(1-drag);

/** 船首朝向目标时从两侧试航。先单桨离开直线，借余速经过障碍，再换桨转回目标。
 * 筛选只用来减少候选。仍须从原船逐刻重演并由调用方检查完整水道和乘客空间。
 * @param {State} start @param {Goal} goal @param {number} surface @param {Trig} trig @param {number} width
 * @param {(a:State,b:State)=>boolean} clear @param {()=>boolean} live @param {number} [used]
 * @returns {Generator<readonly Steering[]>} */
export function* boatDetours(start,goal,surface,trig,width,clear,live,used=0){
  const distance=Math.hypot(goal.x-start.x,goal.z-start.z),radius=goal.distance??defaultWalkingDistance;
  const horizon=turnHorizon-used;
  // 续航从已经提交的前进键决定的下一步出发，保留原速度和已用刻数。
  if(!Number.isSafeInteger(used)||used<0||horizon<=0||!start.inWater||start.deltaRotation!==0||
     !used&&(start.vx!==0||start.vz!==0)||distance<=radius||distance>12)return;
  // 按半程和两倍船宽估计离开直线的转角。再多划一至三桨，补偿加速期间船头的迟滞。
  const angle=Math.atan2(2*width,distance/2)*180/Math.PI;
  const base=Math.round(angle/degreesPerStroke),half=Math.round(distance/(2*pulse));
  /** @type {Program[]} */const choices=[];
  /** @param {State} state @param {number} turn @param {number} forward */
  function advance(state,turn,forward){
    const step=stepBoat(state,{left:turn<0,right:turn>0,forward:forward>0,back:forward<0},surface,trig);
    return step?.state.inWater&&clear(state,step.state)?step.state:null;
  }
  /** @param {State} state @param {number} turn @param {number} forward @param {number} ticks @returns {State|null} */
  function run(state,turn,forward,ticks){
    for(let i=0;i<ticks;i++){
      const next=advance(state,turn,forward);
      if(!next)return null;
      state=next;
    }
    return state;
  }
  /** 按松桨后的预测停点筛选。每次反桨抵消约八分之一桨的前进量。
   * @param {State} bent @param {Omit<Program,'coast'|'ahead'|'brake'|'ticks'|'error'>} path */
  function approaches(bent,path){
    const originX=bent.x+glide*bent.vx,originZ=bent.z+glide*bent.vz;
    const count=Math.max(1,Math.floor(Math.hypot(goal.x-originX,goal.z-originZ)/pulse));
    const usedTicks=path.out+path.wait+path.drive+path.backTurn;
    const last=Math.min(horizon-usedTicks-1,count+2+4+8);
    if(count>last)return;
    const {x,z,vx,vz,spin}=boatCoast(bent,last,trig);
    for(const coast of [0,2,4])for(let ahead=count;ahead<=count+2;ahead++){
      const stop=coast+ahead;
      if(stop>last)break;
      const ax=originX+x[stop]-x[coast],az=originZ+z[stop]-z[coast];
      for(let brake=0;brake<=8&&stop+brake<=last;brake++){
        const i=stop+brake;
        const dx=ax-(x[i]-x[stop])/8-goal.x,dz=az-(z[i]-z[stop])/8-goal.z;
        if(Math.abs(dx)>radius||Math.abs(dz)>radius)continue;
        const error=Math.hypot(dx,dz);
        if(!(error<=radius-0.008))continue;
        // 原速度全程衰减；扣去松桨阶段的推力，制动时把后几桨替换为反桨。
        const drift=drag**i,skip=drag**(i-coast),slow=drag**brake;
        const sx=bent.vx*drift-vx[coast]*skip+vx[stop]*slow-(vx[i]-vx[stop]*slow)/8;
        const sz=bent.vz*drift-vz[coast]*skip+vz[stop]*slow-(vz[i]-vz[stop]*slow)/8;
        const left=Math.max(1,Math.hypot(sx,sz)/0.0005,Math.abs(spin[i])/0.01);
        const ticks=usedTicks+i+Math.max(1,Math.ceil(Math.log(1/left)/Math.log(drag)));
        if(ticks<=horizon)choices.push({...path,coast,ahead,brake,ticks,error});
      }
    }
  }
  for(const turn of /** @type {const} */([-1,1]))for(let out=base+1;out<=base+3;out++){
    if(!live())return;
    const curved=run(start,turn,0,out);
    if(!curved)continue;
    for(const wait of [0,2]){
      const ready=run(curved,0,0,wait);
      if(!ready)continue;
      for(let drive=Math.max(1,half-2);drive<=half+2;drive++){
        if(!live())return;
        const outward=run(ready,0,1,drive);
        if(!outward)break;
        const rest={x:outward.x+glide*outward.vx,z:outward.z+glide*outward.vz};
        const correction=turn*boatBearing(rest,start.yaw,goal);
        if(!(correction<0))continue;
        const first=out+Math.round(-correction/degreesPerStroke);
        let bent=run(outward,-turn,0,first);
        for(let backTurn=first;bent&&backTurn<=first+4;backTurn++){
          if(!live())return;
          approaches(bent,{turn,out,wait,drive,backTurn});
          bent=advance(bent,-turn,0);
        }
      }
    }
  }

  choices.sort((a,b)=>a.ticks-b.ticks||a.error-b.error);
  const tried=new Set(),counts=[0,0];
  for(const candidate of choices){
    if(!live())return;
    const {turn,out,wait,drive,backTurn,coast,ahead,brake}=candidate;
    const index=turn<0?0:1,key=[turn,out,wait,drive,backTurn].join(',');
    if(counts[index]>=12||tried.has(key))continue;
    const push=out+wait,bend=push+drive,straight=bend+backTurn,second=straight+coast,slow=second+ahead,stop=slow+brake;
    /** @type {Steering[]} */const frames=[];
    let state=start;
    for(let i=0;i<horizon;i++){
      if(!live())return;
      const side=i<out?turn:i>=bend&&i<straight?turn===1?-1:1:0;
      const forward=i>=push&&i<bend||i>=second&&i<slow?1:i>=slow&&i<stop?-1:0;
      const step=stepBoat(state,{left:side<0,right:side>0,forward:forward===1,back:forward===-1},surface,trig);
      if(!step?.state.inWater||!clear(state,step.state))break;
      // 同一弧线换一种松桨或制动时刻仍可能避开障碍。只有实际完成制动的路线才占用候选名额。
      if(i+1===stop){tried.add(key);counts[index]++;}
      state=step.state;
      const settled=i>=stop&&boatSettled(state,goal,surface);
      frames.push(Object.freeze({step,forward,turn:side,settled}));
      if(settled){yield Object.freeze(frames);break;}
    }
  }
}
