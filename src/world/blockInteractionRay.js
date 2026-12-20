import { anchorCharges, bedOutline, bedState } from '../contracts/bed.js';
import { chestBounds } from '../contracts/container-contents.js';
import { cropForBlock } from '../contracts/crops.js';
import { isPlainFullBlock, isReferenceBlock } from '../contracts/block-work.js';
import { hasTreatmentOutline } from '../contracts/treatment.js';
import { redstoneMechanism } from '../contracts/redstone.js';
import { entersAxisAtOrigin } from './entityPickRay.js';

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
const rails=new Set(['minecraft:rail','minecraft:powered_rail','minecraft:detector_rail','minecraft:activator_rail']);
const otherFullOutlines=new Set(['minecraft:grass_block','minecraft:sand','minecraft:gravel',
  'minecraft:rooted_dirt','minecraft:mycelium','minecraft:podzol',
  'minecraft:beacon','minecraft:crafter','minecraft:furnace','minecraft:blast_furnace','minecraft:smoker']);
/** @type {Box} */const full=Object.freeze([0,0,0,1,1,1]);
/** @type {Box} */const lowerSlab=Object.freeze([0,0,0,1,0.5,1]);
/** @type {Box} */const upperSlab=Object.freeze([0,0.5,0,1,1,1]);
/** @type {Box} */const torch=Object.freeze([6/16,0,6/16,10/16,10/16,10/16]);
/** @type {Readonly<Record<string,Box>>} */const wallTorch=Object.freeze({
  north:[5.5/16,3/16,11/16,10.5/16,13/16,1],south:[5.5/16,3/16,0,10.5/16,13/16,5/16],
  west:[11/16,3/16,5.5/16,1,13/16,10.5/16],east:[0,3/16,5.5/16,5/16,13/16,10.5/16]});
const horizontal=['north','east','south','west'];

/** 机关的选取轮廓和碰撞箱不同。尺寸用原版模型的十六分之一格表示。
 * @param {Rule} rule @returns {readonly Box[]|null} */
function mechanismOutline(rule) {
  const kind=redstoneMechanism(rule.name);
  if(kind==='repeater'||kind==='comparator')return [[0,0,0,1,2/16,1]];
  const {facing,face,powered,open,hinge,half,in_wall}=rule.properties;
  const index=horizontal.indexOf(facing);
  if(index<0)return null;
  const alongX=index%2===1;
  /** @param {number} side @param {number} width @param {number} low @param {number} high @param {number} depth
   * @returns {Box} */
  function attached(side,width,low,high,depth){
    const start=(side===0||side===3)?16-depth:0;
    const end=start+depth;
    return side%2===1?[start/16,low/16,(8-width)/16,end/16,high/16,(8+width)/16]:
      [(8-width)/16,low/16,start/16,(8+width)/16,high/16,end/16];
  }
  if(kind==='lever'||kind==='button'){
    const lever=kind==='lever',depth=lever?6:powered==='true'?1:2;
    if(face==='wall')return [attached(index,3,lever?4:6,lever?12:10,depth)];
    if(face!=='floor'&&face!=='ceiling')return null;
    const dx=lever?(alongX?4:3):(alongX?2:3),dz=lever?(alongX?3:4):(alongX?3:2);
    const y=face==='floor'?0:16-depth;
    return [[(8-dx)/16,y/16,(8-dz)/16,(8+dx)/16,(y+depth)/16,(8+dz)/16]];
  }
  if(kind==='gate'){
    const height=in_wall==='true'?13/16:1;
    return [alongX?[6/16,0,0,10/16,height,1]:[0,0,6/16,1,height,10/16]];
  }
  if(kind==='door'||rule.name==='minecraft:iron_door'){
    const side=open==='true'?(index+(hinge==='right'?3:1))%4:index;
    return [attached(side,8,0,16,3)];
  }
  if(kind==='trapdoor'||rule.name==='minecraft:iron_trapdoor'){
    if(open==='true')return [attached(index,8,0,16,3)];
    return [half==='top'?[0,13/16,0,1,1,1]:[0,0,0,1,3/16,1]];
  }
  return null;
}

/** 1.21.1 ChestBlock#getShape 与 getConnectedDirection，液体使用 ClipContext.Fluid.NONE。
 * @param {Rule} rule @returns {readonly Box[]|null} */
function outline(rule) {
  const id=rule.name;
  if(id==='minecraft:respawn_anchor')return anchorCharges(rule)===null?null:[full];
  if(id==='minecraft:stonecutter'||hasTreatmentOutline(id))return rule.observationShape?observedOutline(rule):null;
  if(id.endsWith('_bed')){
    const bed=bedState(rule);
    return bed?bedOutline(bed):null;
  }
  if(['minecraft:air','minecraft:cave_air','minecraft:void_air','minecraft:water','minecraft:lava'].includes(id))return [];
  switch (rule.slabType) {
    case 'bottom': return [lowerSlab];
    case 'top': return [upperSlab];
    case 'double': return [full];
  }
  if(id==='minecraft:farmland'||id==='minecraft:dirt_path')return [[0,0,0,1,15/16,1]];
  if(rails.has(id)){
    const shape=rule.properties.shape;
    if(['ascending_north','ascending_south','ascending_west','ascending_east'].includes(shape))return [[0,0,0,1,0.5,1]];
    if(['north_south','east_west','north_east','north_west','south_east','south_west'].includes(shape))return [[0,0,0,1,0.125,1]];
    return null;
  }
  // 灵魂沙的碰撞高度比选取面低 2/16 格。
  if(id==='minecraft:soul_sand')return [full];
  const crop=cropForBlock(id);
  if(crop){
    const age=rule.properties.age,top=crop.heights[Number(age)],edge=crop.inset/16;
    if(!top||!/^\d$/.test(age))return null;
    return [[edge,0,edge,1-edge,top/16,1-edge]];
  }
  if(isChest(id)){
    const {type,facing}=rule.properties;
    const index=horizontal.indexOf(facing);
    if(index<0||!['single','left','right'].includes(type))return null;
    const side=type==='single'?'':horizontal[(index+(type==='left'?1:3))%4];
    return [chestBounds(side)];
  }
  if(id==='minecraft:torch'||id==='minecraft:soul_torch')return [torch];
  if(id==='minecraft:wall_torch'||id==='minecraft:soul_wall_torch'){
    const box=wallTorch[rule.properties.facing];return box?[box]:null;
  }
  return isPlainFullBlock(id)||isReferenceBlock(id)||otherFullOutlines.has(id)?[full]:mechanismOutline(rule);
}

/** 1.21.1 RedStoneWireBlock 的中心、水平连接和向上延伸部分。只用于观察。
 * @type {Readonly<Record<string,readonly [Box,Box]>>} */
const wireParts={
  north:[[3/16,0,0,13/16,1/16,13/16],[3/16,0,0,13/16,1,1/16]],
  south:[[3/16,0,3/16,13/16,1/16,1],[3/16,0,15/16,13/16,1,1]],
  east:[[3/16,0,3/16,1,1/16,13/16],[15/16,0,3/16,1,1,13/16]],
  west:[[0,0,3/16,13/16,1/16,13/16],[0,0,3/16,1/16,1,13/16]]
};

/** @param {Rule} rule @returns {readonly Box[]|null} */
function observedOutline(rule){
  const {name,properties}=rule;
  if(rule.observationShape)return rule.observationShape.map(box=>[box.minX,box.minY,box.minZ,box.maxX,box.maxY,box.maxZ]);
  if(name==='minecraft:redstone_lamp')return [full];
  if(name==='minecraft:redstone_torch')return [torch];
  if(name==='minecraft:redstone_wall_torch'){
    const box=wallTorch[properties.facing];
    return box?[box]:null;
  }
  if(name==='minecraft:redstone_wire'){
    /** @type {Box[]} */const boxes=[[3/16,0,3/16,13/16,1/16,13/16]];
    for(const side of horizontal){
      const value=properties[side];
      if(value==='none')continue;
      if(value!=='side'&&value!=='up')return null;
      boxes.push(wireParts[side][0]);
      if(value==='up')boxes.push(wireParts[side][1]);
    }
    return boxes;
  }
  if(name.endsWith('_pressure_plate')){
    const pressed=properties.powered==='true'||Number(properties.power)>0;
    return [[1/16,0,1/16,15/16,pressed?0.5/16:1/16,15/16]];
  }
  return outline(rule);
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
 * @param {Position} eye @param {Position} delta @param {Position} cell @param {readonly Box[]} boxes @param {number} [insetRatio] @param {boolean} [segment] */
function intersect(eye,delta,cell,boxes,insetRatio=0.001,segment=false) {
  const start=axes.map(axis=>eye[axis]-cell[axis]),step=axes.map(axis=>delta[axis]);
  if(insetRatio===0){
    for(const box of boxes){
      if(!start.every((v,i)=>entersAxisAtOrigin(v,step[i],box[i],box[i+3])))continue;
      const axis=start.findIndex((v,i)=>v===box[i]||v===box[i+3]);
      const side=axis<0?insideFace(delta):step[axis]>0?lowerFaces[axis]:upperFaces[axis];
      return {t:0,side,inside:axis<0};
    }
  }else{
    const inset=start.map((v,i)=>v+step[i]*insetRatio);
    if(boxes.some(box=>inset.every((v,i)=>v>=box[i]&&v<box[i+3])))return {t:insetRatio,side:insideFace(delta),inside:true};
  }
  let best=1,side=-1;
  for(const box of boxes)for(let i=0;i<3;i++){
    const d=step[i];if(segment?d===0:Math.abs(d)<=epsilon)continue;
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
  return trace(eye,yaw,pitch,range,read,trig);
}

/** 按实际 Float 视角裁到目标身体的第一个交点。方块占据同一交点时先选方块。
 * @param {Position} eye @param {number} yaw @param {number} pitch @param {number} range
 * @param {import('../contracts/block-rules.js').CollisionBox} box @param {ReadBlock} read @param {Trig} trig */
export function traceEntityView(eye,yaw,pitch,range,box,read,trig){
  if(![eye.x,eye.y,eye.z,f(yaw),pitch,range].every(Number.isFinite)||Math.abs(pitch)>90||range<=0||range>64)
    return {point:null,reason:'rangeUnavailable'};
  const view=viewVector(yaw,pitch,trig);
  const delta={x:view.x*range,y:view.y*range,z:view.z*range};
  const hit=intersect(eye,delta,{x:0,y:0,z:0},[[box.minX,box.minY,box.minZ,box.maxX,box.maxY,box.maxZ]],0);
  if(!hit)return {point:null,reason:'miss'};
  const point={x:eye.x+delta.x*hit.t,y:eye.y+delta.y*hit.t,z:eye.z+delta.z*hit.t};
  const distance=Math.hypot(point.x-eye.x,point.y-eye.y,point.z-eye.z);
  if(distance>=range)return {point:null,reason:'outOfReach'};
  // AABB.clip 不含远端点，仅延长到能识别同距遮挡，避免查询载具后方的方块。
  const end=Math.min(1,hit.t+epsilon);
  const obstruction=traceSegment(eye,{x:delta.x*end,y:delta.y*end,z:delta.z*end},read);
  if(obstruction.hit){
    const p=obstruction.hit.point;
    if(Math.hypot(p.x-eye.x,p.y-eye.y,p.z-eye.z)<=distance)return {point:null,reason:'occluded'};
  }else if(obstruction.reason!=='outOfReach')return {point:null,reason:obstruction.reason};
  const reason=distance?traceEntitySight(eye,point,read):null;
  return reason?{point:null,reason}:{point,reason:null,direction:view};
}

/** @typedef {Readonly<{target?:Position,targetShape?:readonly Box[],probe:import('./entityPickRay.js').EntityTest|null}>} ObservationRay */
/** @param {Position} eye @param {number} yaw @param {number} pitch @param {number} range
 * @param {ReadBlock} read @param {Trig} trig @param {ObservationRay} [observation] @returns {Trace} */
function trace(eye,yaw,pitch,range,read,trig,observation) {
  if(![eye.x,eye.y,eye.z,yaw,pitch,range].every(Number.isFinite)||range<=0||range>64)return {hit:null,reason:'rangeUnavailable'};
  const view=viewVector(yaw,pitch,trig),delta={x:view.x*range,y:view.y*range,z:view.z*range};
  if(delta.x**2+delta.y**2+delta.z**2<epsilon)return {hit:null,reason:'outOfReach'};
  return traceSegment(eye,delta,read,observation);
}

/** 实体观察从眼位直接检查到实体身上的采样点，不延长射线，不把视线转为方块交互资格。
 * @param {Position} eye @param {Position} point @param {ReadBlock} read */
export function traceEntitySight(eye,point,read){
  const delta={x:point.x-eye.x,y:point.y-eye.y,z:point.z-eye.z};
  const length=Math.hypot(delta.x,delta.y,delta.z);
  if(!Number.isFinite(length)||length>64||length===0)return 'rangeUnavailable';
  const trace=traceSegment(eye,delta,read,{probe:null});
  if(trace.hit)return 'occluded';
  return trace.reason==='outOfReach'?null:trace.reason;
}

/** @param {Position} eye @param {Position} delta @param {ReadBlock} read @param {ObservationRay} [observation] @returns {Trace} */
function traceSegment(eye,delta,read,observation){
  const segment=!!observation&&!observation.target,extension=segment?0:epsilon;
  const start=axes.map(axis=>eye[axis]-extension*delta[axis]),end=axes.map(axis=>eye[axis]+delta[axis]+extension*delta[axis]);
  const sign=end.map((v,i)=>Math.sign(v-start[i]));
  const cell=start.map((v,i)=>segment&&sign[i]<0&&Number.isInteger(v)?v-1:Math.floor(v));
  const spacing=end.map((v,i)=>sign[i]===0?Infinity:sign[i]/(v-start[i]));
  const next=start.map((v,i)=>sign[i]===0?Infinity:spacing[i]*(sign[i]>0?1-(v-cell[i]):v-cell[i]));
  for(;;){
    const position={x:cell[0],y:cell[1],z:cell[2]};
    const target=observation?.target&&sameCell(position,observation.target);
    const probe=target?observation.probe:null;
    let value=probe?null:read(position);
    if(!probe&&!value?.rule)return {hit:null,reason:'unavailableBlock'};
    if(observation&&!target&&value?.rule?.name==='minecraft:lava')return {hit:null,reason:'occluded'};
    const boxes=probe?[full]:target&&observation?.targetShape?observation.targetShape:value?.rule&&(observation?observedOutline(value.rule):outline(value.rule));
    if(!boxes)return {hit:null,reason:'unsupportedOutline'};
    // 交互沿用原版的起点内移。观察必须从眼位本身核验，以免起点越过紧邻的遮挡体。
    const crossing=boxes.length?intersect(eye,delta,position,boxes,observation?0:undefined,segment):null;
    if(crossing){
      const t=crossing.t,point={x:eye.x+delta.x*t,y:eye.y+delta.y*t,z:eye.z+delta.z*t};
      // 先用格边界检查眼位与入口之间的实体，再读取入口后的真实方块。
      if(probe){
        const obstruction=probe(eye,point);
        if(obstruction)return {hit:null,reason:obstruction};
        value=read(position);
      }
      if(!value?.rule)return {hit:null,reason:'unavailableBlock'};
      return {hit:{position,block:value.rule.name,stateId:value.stateId,face:faces[crossing.side],direction:crossing.side,point,inside:crossing.inside},reason:null};
    }
    if(target)return {hit:null,reason:'occluded'};
    const axis=next[0]<next[1]?(next[0]<next[2]?0:2):(next[1]<next[2]?1:2);
    if(next[axis]>1||segment&&next[axis]===1)return {hit:null,reason:'outOfReach'};
    cell[axis]+=sign[axis];next[axis]+=spacing[axis];
  }
}

/** 给定目标方块，尝试可见表面的瞄准点；每个候选均以实际 Float 视角重新做首命中检测。
 * @param {Position} target @param {Position} eye @param {number} range @param {ReadBlock} read @param {Trig} trig @param {import('./entityPickRay.js').EntityTest} [entityTest] @param {Face} [face] @param {(hit:Hit)=>string|null} [acceptHit] */
export function aimAtBlock(target,eye,range,read,trig,entityTest,face,acceptHit) {
  if(!withinBlockReach(target,eye,range))return {hit:null,yaw:0,pitch:0,reason:'outOfReach'};
  const value=read(target),boxes=value?.rule&&outline(value.rule);
  if(!value?.rule||!boxes?.length)return {hit:null,yaw:0,pitch:0,reason:!value?.rule?'unavailableBlock':boxes?'noOutline':'unsupportedOutline'};
  return aim(target,eye,range,read,trig,boxes,entityTest,face,acceptHit);
}

/** @param {Position} target @param {Position} eye @param {number} range @param {ReadBlock} read @param {Trig} trig
 * @param {readonly Box[]} boxes @param {import('./entityPickRay.js').EntityTest} [entityTest] @param {Face} [face]
 * @param {(hit:Hit)=>string|null} [acceptHit] @param {ObservationRay} [observation] */
function aim(target,eye,range,read,trig,boxes,entityTest,face,acceptHit,observation) {
  let reason='outOfReach';
  /** @type {string|null} */let hitRefusal=null;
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
      const ray=trace(eye,yaw,pitch,range,read,trig,observation);
      if(ray.hit&&sameCell(ray.hit.position,target)){
        if(face&&ray.hit.face!==face){if(reason==='outOfReach')reason='faceUnavailable';continue;}
        const obstruction=entityTest?.(eye,ray.hit.point);
        if(!obstruction){
          const refusal=acceptHit?.(ray.hit);
          if(!refusal)return {...ray,yaw,pitch};
          hitRefusal=refusal;continue;
        }
        if(reason!=='entityCoverageUnavailable')reason=obstruction;
      }else if(ray.reason==='entityCoverageUnavailable'||ray.reason==='entityOccluded'){
        if(reason!=='entityCoverageUnavailable')reason=ray.reason;
      }else if(reason!=='entityCoverageUnavailable'&&reason!=='entityOccluded'){
        if(ray.hit||ray.reason==='occluded')reason='occluded';else if(ray.reason==='unsupportedOutline'||ray.reason==='unavailableBlock')reason=ray.reason;
      }
    }
  }
  // 已实际命中指定面时，稍后候选射线的落空不应覆盖该面的业务拒绝原因。
  return {hit:null,yaw:0,pitch:0,reason:hitRefusal??reason};
}

/** 观察目标格的入口，不读取被挡住的目标格。
 * @param {Position} target @param {Position} eye @param {number} range @param {ReadBlock} read
 * @param {Trig} trig @param {import('./entityPickRay.js').EntityTest} entityTest @returns {Trace} */
export function traceCellEntry(target,eye,range,read,trig,entityTest){
  if(!withinBlockReach(target,eye,range))return {hit:null,reason:'outOfReach'};
  return aim(target,eye,range,read,trig,[full],undefined,undefined,undefined,{target,probe:entityTest});
}

/** 仅用于完整可见面观察，继续使用方块观察的轮廓和缺失状态。
 * @param {Position} position @param {ReadBlock} read
 * @param {(box:import('../contracts/block-rules.js').CollisionBox)=>boolean} intersects */
export function surfaceObstruction(position,read,intersects){
  const rule=read(position)?.rule;
  if(!rule)return 'unavailableBlock';
  if(rule.name==='minecraft:lava')return 'occluded';
  const boxes=observedOutline(rule);
  if(!boxes)return 'unsupportedOutline';
  const {x,y,z}=position;
  return boxes.some(([a,b,c,d,e,f])=>intersects({minX:x+a,minY:y+b,minZ:z+c,maxX:x+d,maxY:y+e,maxZ:z+f}))?'occluded':null;
}

/** 先核对能否看进目标格，再检查该格的实际轮廓。格边界不是方块命中面，不能用于交互。
 * @param {Position} target @param {Position} eye @param {number} range @param {ReadBlock} read
 * @param {Trig} trig @param {import('./entityPickRay.js').EntityTest} entityTest
 * @param {boolean} [water] @returns {{rule:Rule|null,face:Face|null,reason:string|null}} */
export function traceBlockObservation(target,eye,range,read,trig,entityTest,water=false){
  const unseen={rule:null,face:null};
  const entry=traceCellEntry(target,eye,range,read,trig,entityTest);
  if(!entry.hit)return {...unseen,reason:entry.reason};
  const rule=read(target)?.rule;
  if(!rule)return {...unseen,reason:'unavailableBlock'};
  if(rule.isAir)return {rule,face:null,reason:null};
  // 水格只用于地表分析。仅核对该格自身可确认的水层，不把格子入口当作水面或可交互面。
  if(water&&rule.name==='minecraft:water'&&rule.fluid?.kind==='water'){
    /** @type {Box[]} */const targetShape=[[0,0,0,1,Math.fround(rule.fluid.amount/9),1]];
    const visible=aim(target,eye,range,read,trig,targetShape,entityTest,undefined,undefined,{target,targetShape,probe:null});
    return visible.hit?{rule,face:null,reason:null}:{...unseen,reason:visible.reason??'occluded'};
  }
  const boxes=observedOutline(rule);
  if(!boxes?.length)return {...unseen,reason:'unsupportedOutline'};
  const surface=boxes.length===1&&boxes[0]===full?entry:
    aim(target,eye,range,read,trig,boxes,entityTest,undefined,undefined,{target,probe:null});
  if(!surface.hit||surface.hit.inside)return {...unseen,reason:surface.reason??'occluded'};
  return {rule,face:surface.hit.face,reason:null};
}
