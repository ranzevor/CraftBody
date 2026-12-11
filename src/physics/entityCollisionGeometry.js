import { readDataRecord } from '../contracts/data-record.js';
import { EntityNetworkError } from '../contracts/entity-network.js';
import { javaFloor } from '../contracts/java-numbers.js';
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {import('../contracts/movement-collision.js').CollisionShape} Shape */
const f=Math.fround,epsilon=1e-7;
const directions=Object.freeze([[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]]);
/** @param {Position} position */
export function snapShulkerPosition(position){return Object.freeze({x:javaFloor(position.x)+0.5,y:javaFloor(position.y+0.5),z:javaFloor(position.z)+0.5});}
/** @param {number} current @param {number} raw */
export function nextShulkerPeek(current,raw){
  const target=f(raw*f(0.01));
  if(current===target)return Object.freeze({current,changed:false});
  const clamp=/** @param {number} value @param {number} low @param {number} high */(value,low,high)=>value<low?low:Math.min(value,high);
  return Object.freeze({current:current>target?clamp(f(current-f(0.05)),target,1):clamp(f(current+f(0.05)),0,target),changed:true});
}
/** @param {number} current @param {{sin:(value:number)=>number}} math */
export function shulkerPhysicalPeek(current,math){return f(0.5-f(math.sin(f(f(0.5+current)*f(Math.PI)))*0.5));}
/** @param {Position} position @param {number} scale @param {number} attachFace @param {number} peek @param {{sin:(value:number)=>number}} math @param {number} [dimensionWidth] @returns {Box} */
export function shulkerBounds(position,scale,attachFace,peek,math,dimensionWidth=scale){
  if(!Number.isInteger(attachFace)||attachFace<0||attachFace>5)throw new EntityNetworkError('invalidShulkerDirection','潜影贝附着面不属于原生方向。');
  const size=Math.min(f(scale),3),physical=shulkerPhysicalPeek(peek,math),direction=directions[attachFace^1],half=f(dimensionWidth/2);
  const minima=[0,0,0],maxima=[size,size,size],offset=[position.x-half,position.y,position.z-half];
  for(let axis=0;axis<3;axis++){
    const extension=direction[axis]*Math.max(-1,physical)*size,contraction=-direction[axis]*(1+Math.min(-1,physical))*size;
    if(extension<0)minima[axis]+=extension;else maxima[axis]+=extension;
    if(contraction<0)minima[axis]-=contraction;else maxima[axis]-=contraction;
    minima[axis]+=offset[axis];maxima[axis]+=offset[axis];
  }
  return Object.freeze({minX:minima[0],minY:minima[1],minZ:minima[2],maxX:maxima[0],maxY:maxima[1],maxZ:maxima[2]});
}
/** @param {Position} position @param {Readonly<{yaw:number,pitch:number}>} rotation @param {Position} target @param {Readonly<{yaw:number,pitch:number}>} targetRotation @param {number} steps */
export function interpolateEntityStep(position,rotation,target,targetRotation,steps){
  if(!Number.isInteger(steps)||steps<1||steps>10)throw new EntityNetworkError('invalidEntityInterpolation','插值剩余步数超出范围。');
  let difference=(targetRotation.yaw-rotation.yaw)%360;if(difference>=180)difference-=360;if(difference< -180)difference+=360;
  const ratio=1/steps;
  return Object.freeze({position:Object.freeze({x:position.x+ratio*(target.x-position.x),y:position.y+ratio*(target.y-position.y),z:position.z+ratio*(target.z-position.z)}),
    rotation:Object.freeze({yaw:f(f(rotation.yaw+ratio*difference)%360),pitch:f(f(rotation.pitch+ratio*(targetRotation.pitch-rotation.pitch))%360)})});
}
/** Shapes.create(AABB)的网格与近端点量化。 @param {Box} raw @returns {Shape} */
export function boxCollisionShape(raw){
  const input=readDataRecord(raw,['minX','minY','minZ','maxX','maxY','maxZ']),b=/** @type {Box} */(/** @type {unknown} */(input));
  if(Object.values(b).some(value=>typeof value!=='number'||!Number.isFinite(value))||b.minX>b.maxX||b.minY>b.maxY||b.minZ>b.maxZ)
    throw new EntityNetworkError('invalidEntityBounds','实体身体需要有限有序边界。');
  if(b.maxX-b.minX<epsilon||b.maxY-b.minY<epsilon||b.maxZ-b.minZ<epsilon)
    return Object.freeze({coordinates:Object.freeze({x:Object.freeze([0]),y:Object.freeze([0]),z:Object.freeze([0])}),boxes:Object.freeze([])});
  const pairs=[[b.minX,b.maxX],[b.minY,b.maxY],[b.minZ,b.maxZ]];
  const bits=pairs.map(([min,max])=>{
    if(min< -epsilon||max>1+epsilon)return -1;
    for(let i=0;i<=3;i++){const n=2**i;if(Math.abs(min*n-Math.round(min*n))<epsilon*n&&Math.abs(max*n-Math.round(max*n))<epsilon*n)return i;}
    return -1;
  });
  if(bits.some(value=>value<0))return Object.freeze({coordinates:Object.freeze({x:Object.freeze([b.minX,b.maxX]),y:Object.freeze([b.minY,b.maxY]),z:Object.freeze([b.minZ,b.maxZ])}),boxes:Object.freeze([Object.freeze({...b})])});
  if(bits.every(value=>value===0))return Object.freeze({coordinates:Object.freeze({x:Object.freeze([0,1]),y:Object.freeze([0,1]),z:Object.freeze([0,1])}),boxes:Object.freeze([Object.freeze({minX:0,minY:0,minZ:0,maxX:1,maxY:1,maxZ:1})])});
  const axes=bits.map(value=>Object.freeze(Array.from({length:2**value+1},(_,i)=>i/2**value)));
  const selected=pairs.map(([min,max],i)=>[(Math.round(min*2**bits[i])||0)/2**bits[i],(Math.round(max*2**bits[i])||0)/2**bits[i]]);
  const box=Object.freeze({minX:selected[0][0],minY:selected[1][0],minZ:selected[2][0],maxX:selected[0][1],maxY:selected[1][1],maxZ:selected[2][1]});
  return Object.freeze({coordinates:Object.freeze({x:axes[0],y:axes[1],z:axes[2]}),boxes:Object.freeze(selected.some(([min,max])=>min===max)?[]:[box])});
}
