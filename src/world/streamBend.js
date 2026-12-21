import { isPlainFullBlock } from '../contracts/block-work.js';
import { walkingHeightTolerance, walkingRouteLimit } from '../contracts/walking.js';
import { walkingLimits } from './walkingPath.js';
import { swimSurface } from './swimPath.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../contracts/walking.js').WalkingReason} Reason */
/** @typedef {import('./walkingSurface.js').SurfaceOptions} Surface */
/** @typedef {Readonly<{i:number,id:number,bed:number,height:number,x:number,z:number}>} BendCell */
/** @typedef {'x'|'z'} Axis */
/** @typedef {{remaining:number,active:Set<string>,blocked:boolean,returning:boolean}} InletTraversal */
/** @typedef {Readonly<{axis:Axis,side:Axis,along:number,origin:Point,goal:Point,
 * turns:readonly number[],forks:ReadonlyMap<number,number>,back:Point,wall:Point,mode:'water'|'water_only',radius:number,
 * route:readonly Point[],cells:ReadonlyMap<string,BendCell>}>} StreamBend */
const minHeight=Math.fround(5/9);
const epsilon=1e-7;

/** @param {number} x @param {number} z */
const key=(x,z)=>x+','+z;

/** 合流处也要核对未选择的邻格。干燥边界、已知水流和未知读数分别处理。
 * @param {Surface} options @param {Point} at */
function sideWater({wading,context,check,readBlock,revision},at){
  if(!wading)return null;
  check();
  const block=readBlock(at,context),v=block.value;
  if(!v?.rule||block.reason||block.stateRevision!==revision||block.epoch!==context.epoch||
    block.dimensionEpoch!==context.dimensionEpoch||v.rule.stateId!==v.stateId||
    v.position.x!==at.x||v.position.y!==at.y||v.position.z!==at.z)return null;
  if(!v.rule.fluid)return 'dry';
  const row=wading.readFluid(at,context),c=row.cell;
  if(!c||row.status!=='calculated'||row.stateRevision!==revision||!row.isCurrent()||
    c.stateId!==v.stateId||c.position.x!==at.x||c.position.y!==at.y||c.position.z!==at.z||
    v.rule.name!=='minecraft:water'||c.rule.fluid?.kind!=='water'||c.rule.fluid.falling||
    c.flow.y!==0||c.height!==c.rule.fluid.ownHeight)return null;
  return c;
}

/** 一侧与交点水位相同，单凭交点的合力无法判断这一侧是否仍在供水。
 * 从两侧分别沿直线追到水源，弱侧的第一个水格与交点等高，随后每格升一级。
 * 仅核对来水，不把未选支流加入行进或撤回范围。
 * @param {Surface} options @param {import('../contracts/block-motion.js').FluidCell} junction
 * @param {Axis} axis @param {number} weak @param {number} leaving @param {InletTraversal} traversal */
function fedInlets(options,junction,axis,weak,leaving,traversal){
  const {wading}=options,at=junction.position,side=axis==='x'?'z':'x';
  const amount=junction.rule.fluid?.amount;
  if(!wading||!amount||amount>=8)return false;
  for(const direction of [-1,1]){
    let n=amount+Number(direction!==weak),nested=false;
    const columns=swimSurface(options,at,at.y,at.y,{...wading,checkStream:cell=>{
      if(cell.rule.fluid?.amount!==n||cell.rule.fluid.source!==(n===8)||cell.flow.y!==0)return false;
      const straight=cell.flow[axis]===0&&cell.flow[side]===-direction;
      if(cell.flow[side]*direction<0){
        const branch=pairedInlets(options,cell,side,direction,0,traversal);
        if(traversal.blocked)return false;
        if(branch!==null){nested=true;return true;}
      }
      return straight;
    }});
    // 撤回时只保留远端来水核验，实际返程和余滑净空由 checkBend 检查。
    const inspect=(traversal.returning||direction===leaving)?columns.waterColumn:columns.floor;
    for(let distance=1;n<=8;n++,distance++){
      const p={...at,[side]:at[side]+direction*distance};
      if(inspect(p.x,p.z)===null)return false;
      // 连续的汇流处可由嵌套 T 形来水供给。验证该汇流和两侧水柱后，在这里结束直线追源。
      if(nested)break;
    }
  }
  return true;
}

/** 丁字口须有迎面挡块和两侧来水。返回较低支流的方向，等高为零。
 * @param {Surface} options @param {import('../contracts/block-motion.js').FluidCell} junction
 * @param {Axis} axis @param {number} sign @param {number} leaving @param {InletTraversal} traversal */
function pairedInlets(options,junction,axis,sign,leaving,traversal){
  const {context,revision}=options;
  if(junction.rule.fluid?.source||junction.flow[axis]*sign>=0)return null;
  const at=junction.position,side=axis==='x'?'z':'x';
  const key=at.x+','+at.y+','+at.z;
  // 递归汇流共享路径节点预算，循环与预算耗尽均不能回退为普通直流。
  if(traversal.remaining<=0||traversal.active.has(key)){traversal.blocked=true;return null;}
  traversal.remaining--;
  traversal.active.add(key);
  try{
    options.check();
    const wall=options.readBlock({...at,[axis]:at[axis]+sign},context),block=wall.value;
    if(!block?.rule||wall.reason||wall.stateRevision!==revision||wall.epoch!==context.epoch||
      wall.dimensionEpoch!==context.dimensionEpoch||block.position[axis]!==at[axis]+sign||
      block.position[side]!==at[side]||block.position.y!==at.y||block.stateId!==block.rule.stateId||
      block.rule.fluid||block.rule.collisionFamily!=='static'||!isPlainFullBlock(block.rule.name))return null;
    let weak=0,height=0;
    for(const direction of [-1,1]){
      const cell=sideWater(options,{...at,[side]:at[side]+direction});
      if(!cell||cell==='dry'||cell.flow[axis]!==0||cell.flow[side]!==-direction||cell.height<junction.height)return null;
      if(cell.height===junction.height){
        if(weak)return null;
        weak=direction;
      }else if(height&&height!==cell.height)return null;
      else height=cell.height;
    }
    if(!weak)return junction.flow[axis]===-sign&&junction.flow[side]===0?0:null;
    return Math.sign(junction.flow[side])===weak&&fedInlets(options,junction,axis,weak,leaving,traversal)?weak:null;
  }finally{
    traversal.active.delete(key);
  }
}

/** 对侧即使与交点等高，也可能有无法从交点流向辨认的另一条来水。
 * @param {Surface} options @param {Point} p @param {number} dx @param {number} dz */
function singleInlet(options,p,dx,dz){
  const c=sideWater(options,{x:Math.floor(p.x)-dx,y:p.y,z:Math.floor(p.z)-dz});
  return c==='dry'||!!c&&c.flow.x*dx+c.flow.z*dz<=0;
}

/** 从挡墙沿水流反向找上游。转角处一个分量指向来路，另一个分量的反向是出路。
 * 到达水源后只沿目标所在的直线进入静水，不能借流向不明的岔口穿过墙体。
 * @param {Surface} options @param {Point} origin @param {Point} goal @param {Axis} axis @param {number} sign */
function traceStream(options,origin,goal,axis,sign){
  const {wading,context}=options;
  if(!wading)return null;
  const limit=Math.min(walkingLimits.range,walkingRouteLimit);
  /** @type {Point[]} */const route=[];
  /** @type {number[]} */const turns=[];
  /** @type {Map<number,number>} */const forks=new Map();
  const visited=new Set([key(origin.x,origin.z)]);
  let p=origin;
  for(let i=0;i<limit;i++){
    options.check();
    const reading=wading.readFluid({x:Math.floor(p.x),y:p.y,z:Math.floor(p.z)},context),cell=reading.cell;
    if(!cell||reading.status!=='calculated'||reading.stateRevision!==options.revision||!reading.isCurrent()||
      cell.rule.fluid?.kind!=='water'||cell.rule.fluid.falling||cell.height<minHeight||cell.flow.y!==0||
      cell.flow[axis]*sign>=0)return null;
    const side=axis==='x'?'z':'x';
    if(cell.rule.fluid.source){
      if(cell.flow[side]!==0)return null;
      const turn=p[axis]===goal[axis],next=turn?side:axis;
      const delta=goal[next]-p[next],n=Math.abs(delta);
      if(!n||!i||n+i>limit||!turn&&(p[side]!==goal[side]||delta*sign<=0))return null;
      if(turn)turns.push(i);
      if(!turns.length)return null;
      for(let j=1;j<=n;j++){
        const q=Object.freeze({...p,[next]:p[next]+Math.sign(delta)*j});
        if(visited.has(key(q.x,q.z)))return null;
        route.push(q);
      }
      return {route:Object.freeze(route),turns:Object.freeze(turns),forks};
    }
    // 以终点在交点的哪一侧选择来水。终点也可能在支流水源转弯后的静水浅台上。
    /** @type {number|null} */let fork=null;
    if(i&&goal[side]!==p[side]){
      const traversal={remaining:walkingLimits.nodes,active:new Set(),blocked:false,returning:false};
      fork=pairedInlets(options,cell,axis,sign,0,traversal);
      if(traversal.blocked)return null;
    }
    if(fork!==null){
      forks.set(i,fork);
      sign=Math.sign(goal[side]-p[side]);axis=side;turns.push(i);
    }else if(cell.flow[side]!==0){
      if(!i)return null;
      sign=-Math.sign(cell.flow[side]);axis=side;turns.push(i);
    }
    p=Object.freeze({...p,[axis]:p[axis]+sign});
    const at=key(p.x,p.z);
    if(visited.has(at))return null;
    visited.add(at);route.push(p);
  }
  return null;
}

/** 只接纳有下游挡墙和静水终点的同层水道。校验整条路径后才可作为同一行程使用。
 * @param {Surface} options @param {Point} start @param {Target} target @returns {StreamBend|null} */
export function streamBend(options,start,target){
  const {wading,width}=options;
  if(!wading||target.mode!=='water'&&target.mode!=='water_only'||start.y!==target.y||!Number.isInteger(start.y)||
    Math.floor(target.x)+0.5!==target.x||Math.floor(target.z)+0.5!==target.z||
    width>=1||width<=0)return null;
  const y=start.y;
  const origin=Object.freeze({x:Math.floor(start.x)+0.5,y,z:Math.floor(start.z)+0.5});
  const goal=Object.freeze({x:target.x,y,z:target.z});
  const distance=Math.abs(goal.x-origin.x)+Math.abs(goal.z-origin.z);
  if(distance>Math.min(walkingLimits.range,walkingRouteLimit))return null;
  for(const axis of /** @type {const} */(['x','z'])){
    const side=axis==='x'?'z':'x',radius=width/2;
    const along=Math.sign(origin[axis]-start[axis]);
    if(!along)continue;
    const back=Object.freeze({...origin,[axis]:origin[axis]-along*(0.5-radius)});
    if(Math.abs(start[side]-origin[side])>walkingHeightTolerance||Math.abs(start[axis]-back[axis])>walkingHeightTolerance)continue;
    const wall=Object.freeze({x:Math.floor(origin.x),y,z:Math.floor(origin.z),[axis]:Math.floor(origin[axis])-along});
    const trace=traceStream(options,origin,goal,axis,along);
    if(!trace)continue;
    /** @type {Map<string,BendCell>} */const cells=new Map();
    /** @type {StreamBend} */
    const path=Object.freeze({axis,side,along,origin,goal,back,wall,mode:target.mode,radius,...trace,cells});
    if(checkBend(options,path,start,start,start,false,cells)===null)return path;
  }
  return null;
}

/** 每帧检查全部上溯区，撤回时仅保留原下游到当前惯性外沿。不能沿新增水流改道。
 * @param {Surface} options @param {StreamBend} path @param {Point} start @param {Point} sent
 * @param {Point} coast @param {boolean} returning @param {Map<string,BendCell>} [initial] @returns {Reason|null} */
export function checkBend(options,path,start,sent,coast,returning,initial){
  const {wading,context,width}=options;
  const {axis,along,origin,back,wall,turns,route,cells}=path;
  const level=origin.y,radius=width/2-epsilon;
  if(!wading||wading.mode!==path.mode||Math.abs(path.radius-width/2)>epsilon||
    Math.abs(start.y-sent.y)>0.001)return 'unsupported';
  let last=returning?0:route.length;
  for(const p of [start,sent,coast]){
    if(![p.x,p.y,p.z].every(Number.isFinite)||p.y<level-walkingHeightTolerance||p.y>=level+minHeight-0.001)
      return 'unsafe_ground';
    if(initial)continue;
    for(let x=Math.floor(p.x-radius);x<=Math.floor(p.x+radius);x++)
      for(let z=Math.floor(p.z-radius);z<=Math.floor(p.z+radius);z++){
        const saved=cells.get(key(x,z));
        if(!saved)return 'unsafe_ground';
        last=Math.max(last,saved.i);
      }
  }
  options.check();
  const row=options.readBlock(wall,context),value=row.value;
  if(row.stateRevision!==options.revision||row.epoch!==context.epoch||row.dimensionEpoch!==context.dimensionEpoch||
    row.reason==='stale')return 'expired';
  if(!value?.rule||value.position.x!==wall.x||value.position.y!==level||value.position.z!==wall.z||
    value.rule.stateId!==value.stateId||value.rule.fluid||value.rule.collisionFamily!=='static'||
    !isPlainFullBlock(value.rule.name))return 'unsafe_ground';
  /** @type {Map<string,import('../contracts/block-motion.js').FluidCell>} */const readings=new Map();
  const columns=swimSurface(options,start,level,level,{...wading,checkStream:cell=>{
    const at=key(cell.position.x,cell.position.z);
    if(!initial&&!cells.has(at)||cell.position.y!==level||cell.flow.y!==0||cell.height<minHeight)return false;
    readings.set(at,cell);
    return true;
  }});
  let previous=back,height=0,still=false;
  for(let i=0;i<=last;i++){
    const p=i?route[i-1]:origin,step=columns.step(previous,p.x,p.z);
    if(typeof step==='string')return step;
    const x=Math.floor(p.x),z=Math.floor(p.z),at=key(x,z);
    const cell=readings.get(at),bed=columns.floor(x,z);
    if(!cell||bed===null||cell.height<height||!i&&bed!==level)return 'unsafe_ground';
    const flow=cell.flow;
    if(flow.x===0&&flow.z===0){
      if(i<=turns[turns.length-1]||!cell.rule.fluid?.source||bed!==level)return 'unsafe_ground';
      still=true;
    }else{
      const dx=i?p.x-previous.x:axis==='x'?along:0,dz=i?p.z-previous.z:axis==='z'?along:0;
      const incoming=-flow.x*dx-flow.z*dz;
      if(still||incoming<=0||Math.abs(Math.hypot(flow.x,flow.z)-1)>1e-9)return 'unsafe_ground';
      if(turns.includes(i)&&!cell.rule.fluid?.source){
        const next=route[i];
        const upstream=flow.x*(next.x-p.x)+flow.z*(next.z-p.z);
        const fork=path.forks.get(i);
        if(fork!==undefined){
          const leaving=returning?(next.x-p.x||next.z-p.z):0;
          const traversal={remaining:walkingLimits.nodes,active:new Set(),blocked:false,returning};
          if(pairedInlets(options,cell,dx?'x':'z',dx||dz,leaving,traversal)!==fork||traversal.blocked)return 'unsafe_ground';
        }else if(upstream>=0||!singleInlet(options,p,next.x-p.x,next.z-p.z))return 'unsafe_ground';
      }else if(flow.x*dz!==flow.z*dx||Math.abs(incoming-1)>1e-9)return 'unsafe_ground';
    }
    const saved=cells.get(at);
    if(initial)initial.set(at,{i,id:cell.stateId,bed,height:cell.height,x:flow.x,z:flow.z});
    else if(!saved||saved.id!==cell.stateId||saved.x!==flow.x||saved.z!==flow.z||saved.height!==cell.height||saved.bed!==bed)
      return 'unsafe_ground';
    height=cell.height;previous=p;
  }
  if(!returning&&!still)return 'unsafe_ground';
  for(const p of [sent,coast]){
    const edge=columns.step(start,p.x,p.z);
    if(typeof edge==='string')return edge;
  }
  return null;
}
