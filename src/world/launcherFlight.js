import { crosses, solveArc } from './projectileFlight.js';
import { isGroundBlock } from '../contracts/block-work.js';

/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Point */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {import('../contracts/block-work.js').Face} Face */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} State */
/** @typedef {import('../contracts/world-border.js').BorderRectangle} Border */
/** @typedef {NonNullable<ReturnType<typeof solveArc>>} Arc */
/** @typedef {Readonly<{weapon:string,start:Point,arc:Arc,speed:number}>} Shot */

const faces=Object.freeze({down:[0,-1,0],up:[0,1,0],north:[0,0,-1],south:[0,0,1],west:[-1,0,0],east:[1,0,0]});
const axes=/** @type {const} */(['x','y','z']);
// 原版普通弓、弩和三叉戟均在每轴叠加三角分布的偏差。另计浮点视角、速度量化及站定时的微小位置差。
const deviation=0.0172275,slack=0.005;

/** @param {string} weapon @param {Point} eye @param {Point} target @param {Face} [face] @returns {Shot|null} */
export function planShot(weapon,eye,target,face){
  const speed=weapon==='minecraft:crossbow'?Math.fround(3.15):weapon==='minecraft:bow'?3:weapon==='minecraft:trident'?2.5:0;
  const start={x:eye.x,y:eye.y-0.1,z:eye.z};
  let end=target;
  if(face){
    const [x,y,z]=faces[face];
    if(!axes.every(k=>Number.isInteger(target[k])))return null;
    end={x:target.x+0.5+x/2,y:target.y+0.5+y/2,z:target.z+0.5+z/2};
    if((start.x-end.x)*x+(start.y-end.y)*y+(start.z-end.z)*z<=0)return null;
  }
  if(!speed||Math.hypot(start.x-end.x,start.y-end.y,start.z-end.z)>16)return null;
  const arc=solveArc(start,end,speed,0.05,Math.fround(0.99));
  if(!arc)return null;
  if(face){
    const [x,y,z]=faces[face],prior=arc.path.at(-2);
    if(!prior||(prior.x-end.x)*x+(prior.y-end.y)*y+(prior.z-end.z)*z<=0)return null;
  }
  return {weapon,start,speed,arc};
}

/** @param {Shot} shot @param {(point:Point)=>State|null} read @param {Border} border
 * @param {readonly Box[]} others @param {Point} [solid] */
export function clearShot(shot,read,border,others,solid){
  const {path,ticks}=shot.arc;
  if(solid){
    const rule=read(solid);
    if(!rule||rule.fluid||rule.collisionFamily!=='static'||!isGroundBlock(rule.name)&&rule.name!=='minecraft:target')return false;
  }
  const checked=new Set();
  for(let i=1;i<path.length;i++){
    const a=path[i-1],b=path[i],margin=(deviation*shot.speed+slack)*Math.min(i,ticks)+0.003;
    const minX=Math.min(a.x,b.x)-margin,maxX=Math.max(a.x,b.x)+margin;
    const minY=Math.min(a.y,b.y)-margin,maxY=Math.max(a.y,b.y)+margin;
    const minZ=Math.min(a.z,b.z)-margin,maxZ=Math.max(a.z,b.z)+margin;
    if(minX<border.minX||maxX>border.maxX||minZ<border.minZ||maxZ>border.maxZ)return false;
    const extra=margin+Math.fround(0.3);
    if(others.some(box=>crosses(a,b,box,extra,extra,extra)))return false;
    for(let x=Math.floor(minX);x<=Math.floor(maxX);x++)
      for(let y=Math.floor(minY);y<=Math.floor(maxY);y++)
        for(let z=Math.floor(minZ);z<=Math.floor(maxZ);z++){
          if(solid&&x===solid.x&&y===solid.y&&z===solid.z)continue;
          const key=x+','+y+','+z;
          if(checked.has(key)||!crosses(a,b,{minX:x,minY:y,minZ:z,maxX:x+1,maxY:y+1,maxZ:z+1},margin,margin,margin))continue;
          const state=read({x,y,z});
          if(!state?.isAir||state.fluid||state.name==='minecraft:void_air')return false;
          checked.add(key);
        }
  }
  return true;
}

/** @param {Shot} shot @param {import('../contracts/entity-network.js').EntityNetworkRecord} row @param {number} playerId */
export function ownProjectile(shot,row,playerId){
  const type=shot.weapon==='minecraft:trident'?'minecraft:trident':'minecraft:arrow';
  const {velocity,targetPosition}=row;
  return row.type.name===type&&row.spawnData===playerId&&!!velocity&&axes.every(k=>
    Math.abs(shot.start[k]-targetPosition[k])<=0.005&&
    Math.abs(shot.arc.velocity[k]-velocity[k])<=deviation*shot.speed+slack+1/8000);
}
