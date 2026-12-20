import { solveArc } from './projectileFlight.js';

/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Point */
/** @typedef {Readonly<{path:readonly Point[],yaw:number,pitch:number}>} PearlFlight */

/** 只匹配原版珍珠在碰撞前最后一刻的实际坐标。生成包每轴速度以 1/8000 格为单位截断。
 * @param {Point} start @param {Point} velocity @param {Point} point */
export function matchesPearlPosition(start,velocity,point){
  const {x,y,z}=point;
  let px=start.x,py=start.y,pz=start.z,vx=velocity.x,vy=velocity.y,vz=velocity.z;
  if(![px,py,pz,vx,vy,vz,x,y,z].every(Number.isFinite)||Math.hypot(vx,vy,vz)===0)return false;
  for(let tick=1;tick<=64;tick++){
    px+=vx;py+=vy;pz+=vz;
    const error=tick/8000+0.0001;
    if(Math.abs(px-x)<=error&&Math.abs(py-y)<=error&&Math.abs(pz-z)<=error)return true;
    vx*=0.99;vy=vy*0.99-0.03;vz*=0.99;
  }
  return false;
}

/** 在每刻的无碰撞段求第一次可到达目标的时间。末段只取到接触面，
 * 轨迹用于验证净空，实际落点仍取服务器的角色位置校正。
 * @param {Point} eye @param {Point} target @returns {PearlFlight|null} */
export function pearlFlight(eye,target){
  const start={x:eye.x,y:eye.y-0.1,z:eye.z};
  if(!Number.isInteger(target.y))return null;
  const arc=solveArc(start,target,1.5,0.03,0.99);
  return !arc||arc.contactY>=0?null:{yaw:arc.yaw,pitch:arc.pitch,path:arc.path};
}
