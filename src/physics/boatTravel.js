/** @typedef {Readonly<{x:number,y:number,z:number,yaw:number,pitch:number,vx:number,vy:number,vz:number,
 * deltaRotation:number,inWater:boolean}>} BoatState */
/** @typedef {Readonly<{left?:boolean,right?:boolean,forward?:boolean,back?:boolean}>} BoatInput */
/** @typedef {Readonly<{sin:(angle:number)=>number,cos:(angle:number)=>number}>} BoatMath */
/** @typedef {Readonly<{state:BoatState,leftPaddle:boolean,rightPaddle:boolean}>} BoatStep */

const f=Math.fround;
const height=0.5625,gravity=0.04,drag=f(0.9),radians=f(Math.PI/180);
const drive=f(0.04),slow=f(0.005);

/** 换桨完成后，船头只受原角速度和阻尼影响。按相同的单精度转角和正弦表，
 * 累加从第 1 到第 i 刻前进桨对速度及最终停点的贡献，反桨的贡献为其 -1/8。
 * 这里只供候选排序。船高、水面、实际速度和碰撞仍由选中的驾驶帧逐刻核实。
 * @param {BoatState} state @param {number} ticks @param {BoatMath} trig */
export function boatCoast(state,ticks,trig){
  const x=[0],z=[0],vx=[0],vz=[0],spin=[state.deltaRotation];
  let yaw=state.yaw;
  for(let i=0;i<ticks;i++){
    spin.push(f(spin[i]*drag));
    yaw=f(f(yaw)+spin[i+1]);
    const angle=f(yaw*radians);
    const ax=f(trig.sin(-angle)*drive),az=f(trig.cos(angle)*drive);
    x.push(x[i]+ax/(1-drag));z.push(z[i]+az/(1-drag));
    vx.push(drag*vx[i]+ax);vz.push(drag*vz[i]+az);
  }
  return {x,z,vx,vz,spin};
}

/** 平水源上方为空气。首次触水时，从船顶所在格向上检查至上刻船顶，取首个未满的流体格。
 * @param {number} top @param {number} vy @param {number} surface */
function entryHeight(top,vy,surface){
  const first=Math.floor(top),end=Math.ceil(top-vy);
  const level=first<end?Math.max(first,surface):end+1;
  return f(f(level)-height)+0.101;
}

/** 普通木船在静水航道上的一刻自由位移。调用方核对首乘、静水、无碰撞与校正。
 * y 为船底，surfaceY 为绝对水面高度。inWater 保留上次采样时的接触状态，false 表示空中。
 * 位置与速度为双精度，角度、转速、推进力和流体高度保留 1.21.1 的单精度舍入。
 * @param {BoatState} state @param {BoatInput} input @param {number} surfaceY @param {BoatMath} trig
 * @returns {BoatStep|null} */
export function stepBoat(state,input,surfaceY,trig){
  if(![state.x,state.y,state.z,state.vx,state.vy,state.vz,state.yaw,state.pitch,state.deltaRotation,surfaceY]
    .every(Number.isFinite)||typeof state.inWater!=='boolean'||
    [input.forward,input.back,input.left,input.right].some(key=>key!==undefined&&typeof key!=='boolean'))return null;
  const surface=f(surfaceY);
  if(!Number.isFinite(surface)||!Number.isFinite(f(state.pitch)))return null;
  const top=state.y+height;
  if(top+0.001<surface)return null;
  const inWater=state.y<surface;
  let {y,vx,vy,vz}=state;
  let turn=f(state.deltaRotation);
  if(inWater&&!state.inWater){
    y=entryHeight(top,vy,surface);
    vy=0;
  }else{
    vx*=drag;
    vz*=drag;
    turn=f(turn*drag);
    vy-=gravity;
    if(inWater){
      const immersed=(surface-y)/height;
      vy=(vy+gravity/0.65*immersed)*0.75;
    }
  }

  const {left=false,right=false,forward=false,back=false}=input;
  if(left)turn=f(turn-1);
  if(right)turn=f(turn+1);
  const yaw=f(f(state.yaw)+turn);
  let thrust=left!==right&&!forward&&!back?slow:0;
  if(forward)thrust=f(thrust+drive);
  if(back)thrust=f(thrust-slow);
  const angle=f(yaw*radians);
  vx+=f(trig.sin(-angle)*thrust);
  vz+=f(trig.cos(angle)*thrust);

  const next={x:state.x+vx,y:y+vy,z:state.z+vz,yaw,pitch:f(state.pitch),vx,vy,vz,deltaRotation:turn,inWater};
  if(![next.x,next.y,next.z,yaw,turn].every(Number.isFinite))return null;
  return Object.freeze({state:Object.freeze(next),leftPaddle:forward||right&&!left,rightPaddle:forward||left&&!right});
}
