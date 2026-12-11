import { isPlainFullBlock } from '../contracts/block-work.js';

/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {Readonly<{stateId:number,rule:Rule|null}>} Cell */
/** @typedef {(position:Position)=>Cell|null} ReadBlock */
/** @typedef {readonly [number,number,number,number,number,number]} Box */
/** @typedef {'down'|'up'|'north'|'south'|'west'|'east'} Face */
/** @typedef {Readonly<{position:Position,block:string,stateId:number,face:Face,direction:number,point:Position,inside:boolean}>} Hit */
/** @typedef {{hit:Hit|null,reason:string|null}} Trace */
/** @typedef {Readonly<{sin:(angle:number)=>number,cos:(angle:number)=>number}>} Trig */

const f=Math.fround,epsilon=1e-7,radians=f(Math.PI/180);
/** @type {readonly Face[]} */const faces=Object.freeze(['down','up','north','south','west','east']);
const axes=/** @type {const} */(['x','y','z']);
const lowerFaces=[4,0,2],upperFaces=[5,1,3];
const otherFullOutlines=new Set(['minecraft:grass_block','minecraft:sand','minecraft:gravel',
  'minecraft:furnace','minecraft:blast_furnace','minecraft:smoker']);
/** @type {Box} */const full=Object.freeze([0,0,0,1,1,1]);
/** @type {Box} */const lowerSlab=Object.freeze([0,0,0,1,0.5,1]);
/** @type {Box} */const upperSlab=Object.freeze([0,0.5,0,1,1,1]);
/** @type {Box} */const torch=Object.freeze([6/16,0,6/16,10/16,10/16,10/16]);
/** @type {Readonly<Record<string,Box>>} */const wallTorch=Object.freeze({
  north:[5.5/16,3/16,11/16,10.5/16,13/16,1],south:[5.5/16,3/16,0,10.5/16,13/16,5/16],
  west:[11/16,3/16,5.5/16,1,13/16,10.5/16],east:[0,3/16,5.5/16,5/16,13/16,10.5/16]});
const horizontal=['north','east','south','west'];

/** 1.21.1 ChestBlock#getShape 与 getConnectedDirection，液体使用 ClipContext.Fluid.NONE。
 * @param {Rule} rule @returns {readonly Box[]|null} */
function outline(rule) {
  const id=rule.name;
  if(['minecraft:air','minecraft:cave_air','minecraft:void_air','minecraft:water','minecraft:lava'].includes(id))return [];
  switch (rule.slabType) {
    case 'bottom': return [lowerSlab];
    case 'top': return [upperSlab];
    case 'double': return [full];
  }
  if(isChest(id)){
    const {type,facing}=rule.properties;
    const index=horizontal.indexOf(facing);
    if(index<0||!['single','left','right'].includes(type))return null;
    const side=type==='single'?'':horizontal[(index+(type==='left'?1:3))%4];
    return [[side==='west'?0:1/16,0,side==='north'?0:1/16,side==='east'?1:15/16,14/16,side==='south'?1:15/16]];
  }
  if(id==='minecraft:torch'||id==='minecraft:soul_torch')return [torch];
  if(id==='minecraft:wall_torch'||id==='minecraft:soul_wall_torch'){
    const box=wallTorch[rule.properties.facing];return box?[box]:null;
  }
  return isPlainFullBlock(id)||otherFullOutlines.has(id)?[full]:null;
}
/** @param {Position} target @param {Position} eye @param {number} range */
export function withinBlockReach(target,eye,range){
  if(!Number.isFinite(range)||range<=0||range>64||!axes.every(k=>Number.isSafeInteger(target[k])&&Number.isFinite(eye[k])))return false;
  const d=axes.map(k=>Math.max(target[k]-eye[k],eye[k]-target[k]-1,0));
  return d[0]*d[0]+d[1]*d[1]+d[2]*d[2]<=range*range;
}
/** @param {string} name */
export function isChest(name){return name==='minecraft:chest'||name==='minecraft:trapped_chest';}
/** @param {Position} p @param {Position} q */
function sameCell(p,q){return p.x===q.x&&p.y===q.y&&p.z===q.z;}
/** @param {number} yaw @param {number} pitch @param {Trig} trig */
function viewVector(yaw,pitch,trig) {
  const turn=f(f(-yaw)*radians), tilt=f(f(pitch)*radians), c=trig.cos(tilt);
  return {x:f(trig.sin(turn)*c),y:-trig.sin(tilt),z:f(trig.cos(turn)*c)};
}
/** @param {Position} delta */
function insideFace(delta) {
  const products=[f(-delta.y),f(delta.y),f(-delta.z),f(delta.z),f(-delta.x),f(delta.x)];
  let best=0;
  for(let i=1;i<products.length;i++)if(products[i]>products[best])best=i;
  return best^1;
}
/** VoxelShape#clip 与 AABB#getDirection 依 x/y/z 检查进入面。
 * @param {Position} eye @param {Position} delta @param {Position} cell @param {readonly Box[]} boxes */
function intersect(eye,delta,cell,boxes) {
  const start=axes.map(axis=>eye[axis]-cell[axis]),step=axes.map(axis=>delta[axis]);
  const inset=start.map((v,i)=>v+step[i]*0.001);
  if(boxes.some(box=>inset.every((v,i)=>v>=box[i]&&v<box[i+3])))return {t:0.001,side:insideFace(delta),inside:true};
  let best=1,side=-1;
  for(const box of boxes)for(let i=0;i<3;i++){
    const d=step[i];if(Math.abs(d)<=epsilon)continue;
    const t=(box[d>0?i:i+3]-start[i])/d;
    if(t<=0||t>=best)continue;
    const j=(i+1)%3,k=(i+2)%3;
    const u=start[j]+step[j]*t,v=start[k]+step[k]*t;
    if(u>box[j]-epsilon&&u<box[j+3]+epsilon&&v>box[k]-epsilon&&v<box[k+3]+epsilon){
      best=t;side=d>0?lowerFaces[i]:upperFaces[i];
    }
  }
  return side<0?null:{t:best,side,inside:false};
}
/** BlockGetter.traverseBlocks 的边界延伸与原版同轴平局次序。
 * @param {Position} eye @param {number} yaw @param {number} pitch @param {number} range @param {ReadBlock} read @param {Trig} trig @returns {Trace} */
export function traceBlockView(eye,yaw,pitch,range,read,trig) {
  if(![eye.x,eye.y,eye.z,yaw,pitch,range].every(Number.isFinite)||range<=0||range>64)return {hit:null,reason:'rangeUnavailable'};
  const view=viewVector(yaw,pitch,trig),delta={x:view.x*range,y:view.y*range,z:view.z*range};
  if(delta.x**2+delta.y**2+delta.z**2<epsilon)return {hit:null,reason:'outOfReach'};
  const start=axes.map(axis=>eye[axis]-epsilon*delta[axis]),end=axes.map(axis=>eye[axis]+delta[axis]+epsilon*delta[axis]);
  const cell=start.map(Math.floor),sign=end.map((v,i)=>Math.sign(v-start[i]));
  const spacing=end.map((v,i)=>sign[i]===0?Infinity:sign[i]/(v-start[i]));
  const next=start.map((v,i)=>sign[i]===0?Infinity:spacing[i]*(sign[i]>0?1-(v-cell[i]):v-cell[i]));
  for(;;){
    const position={x:cell[0],y:cell[1],z:cell[2]},value=read(position);
    if(!value?.rule)return {hit:null,reason:'unavailableBlock'};
    const boxes=outline(value.rule);
    if(!boxes)return {hit:null,reason:'unsupportedOutline'};
    const crossing=boxes.length?intersect(eye,delta,position,boxes):null;
    if(crossing){
      const t=crossing.t,point={x:eye.x+delta.x*t,y:eye.y+delta.y*t,z:eye.z+delta.z*t};
      return {hit:{position,block:value.rule.name,stateId:value.stateId,face:faces[crossing.side],direction:crossing.side,point,inside:crossing.inside},reason:null};
    }
    const axis=next[0]<next[1]?(next[0]<next[2]?0:2):(next[1]<next[2]?1:2);
    if(next[axis]>1)return {hit:null,reason:'outOfReach'};
    cell[axis]+=sign[axis];next[axis]+=spacing[axis];
  }
}

/** 给定目标方块，尝试可见表面的瞄准点；每个候选均以实际 Float 视角重新做首命中检测。
 * @param {Position} target @param {Position} eye @param {number} range @param {ReadBlock} read @param {Trig} trig @param {import('./entityPickRay.js').EntityTest} [entityTest] @param {Face} [face] @param {(hit:Hit)=>string|null} [acceptHit] */
export function aimAtBlock(target,eye,range,read,trig,entityTest,face,acceptHit) {
  if(!withinBlockReach(target,eye,range))return {hit:null,yaw:0,pitch:0,reason:'outOfReach'};
  const value=read(target),boxes=value?.rule&&outline(value.rule);
  if(!value?.rule||!boxes?.length)return {hit:null,yaw:0,pitch:0,reason:!value?.rule?'unavailableBlock':boxes?'noOutline':'unsupportedOutline'};
  let reason='outOfReach';
  for(const box of boxes){
    const center=axes.map((axis,i)=>target[axis]+(box[i]+box[i+3])/2);
    const nearest=axes.map((axis,i)=>Math.max(target[axis]+box[i],Math.min(target[axis]+box[i+3],eye[axis])));
    const candidates=[center,nearest,nearest.map((v,i)=>v+(center[i]-v)*0.002)];
    for(let i=0;i<3;i++){
      const lo=target[axes[i]]+box[i],hi=target[axes[i]]+box[i+3],origin=eye[axes[i]];
      if(origin>lo&&origin<hi)continue;
      const j=(i+1)%3,k=(i+2)%3;
      for(const [u,v] of [[0.5,0.5],[0.05,0.05],[0.05,0.95],[0.95,0.05],[0.95,0.95]]){
        const point=[...center];point[i]=origin<=lo?lo:hi;
        point[j]=target[axes[j]]+box[j]+u*(box[j+3]-box[j]);point[k]=target[axes[k]]+box[k]+v*(box[k+3]-box[k]);candidates.push(point);
      }
    }
    for(const [x,y,z] of candidates){
      const dx=x-eye.x,dy=y-eye.y,dz=z-eye.z;
      const yaw=f(Math.atan2(-dx,dz)*180/Math.PI),pitch=f(Math.atan2(-dy,Math.hypot(dx,dz))*180/Math.PI);
      const ray=traceBlockView(eye,yaw,pitch,range,read,trig);
      if(ray.hit&&sameCell(ray.hit.position,target)){
        if(face&&ray.hit.face!==face){if(reason==='outOfReach')reason='faceUnavailable';continue;}
        const obstruction=entityTest?.(eye,ray.hit.point);
        if(!obstruction){
          const refusal=acceptHit?.(ray.hit);
          if(!refusal)return {...ray,yaw,pitch};
          reason=refusal;continue;
        }
        if(reason!=='entityCoverageUnavailable')reason=obstruction;
      }else if(reason!=='entityCoverageUnavailable'&&reason!=='entityOccluded'){
        if(ray.hit)reason='occluded';else if(ray.reason==='unsupportedOutline'||ray.reason==='unavailableBlock')reason=ray.reason;
      }
    }
  }
  return {hit:null,yaw:0,pitch:0,reason};
}
