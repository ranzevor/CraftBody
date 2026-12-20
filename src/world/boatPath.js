import { isPlainFullBlock } from '../contracts/block-work.js';
import { extendsSweep, sweptAlong } from './vehicleSweep.js';
import { atBoatStop, defaultWalkingDistance, walkingParameters } from '../contracts/walking.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Goal */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../contracts/world-state.js').WorldBinding} Binding */
/** @typedef {{worldPort:Pick<import('../contracts/world-state.js').ChunkWorldReadPort,'readBlock'|'readDimension'|'readBorder'>&
 * {readFluid?:import('../contracts/block-motion.js').FluidEnvironmentPort['query']}}} Domain */
/** @typedef {Readonly<{route:readonly Point[],level:number,surfaceY:number}>} BoatPath */
/** @typedef {{minX:number,maxX:number,minZ:number,maxZ:number}} Barrier */

const radius=1.375/2,height=0.5625,sourceHeight=Math.fround(8/9),limit=12;
/** @type {WeakMap<BoatPath,{world:Domain['worldPort'],binding:Binding,generation:number,from:Point,to:Point,trace:readonly Point[]}>} */
const origins=new WeakMap();

/** @param {Binding} a @param {Binding} b */
function sameWorld(a,b){
  return a.sessionRef===b.sessionRef&&a.epoch===b.epoch&&a.dimensionEpoch===b.dimensionEpoch&&
    a.configurationEpoch===b.configurationEpoch&&a.worldRevision===b.worldRevision;
}

/** @param {number} level */
export const boatSurface=level=>Math.fround(level+sourceHeight);

/** @param {Domain} domain @param {Context} context @param {Point} from @param {Point} to @param {number} level
 * @param {readonly Point[]} [waypoints] @param {(box:Barrier)=>void} [blocked] @param {Binding} [expected] @param {number} [confirmed] @returns {Binding|null} */
function inspect({worldPort:world},context,from,to,level,waypoints=[],blocked,expected,confirmed=0){
  const live=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
  if(!world.readFluid||!live()||!Number.isSafeInteger(level)||
    ![from.x,from.y,from.z,to.x,to.y,to.z].every(Number.isFinite)||
    Math.hypot(to.x-from.x,to.z-from.z)>limit)return null;
  const waterY=boatSurface(level),course=[from,...waypoints,to];
  if(!Number.isSafeInteger(confirmed)||confirmed<0||confirmed>waypoints.length)return null;
  if(course.some(p=>![p.x,p.y,p.z].every(Number.isFinite)||p.y>=waterY||p.y+height+0.001<waterY||
    Math.hypot(p.x-from.x,p.z-from.z)>limit))return null;
  // 开航点仍约束全程距离。已确认离开的水域不再约束当前及后续船体和乘客的净空。
  const points=confirmed?course.slice(confirmed):course;
  const dim=world.readDimension(context),border=world.readBorder(context),bounds=border.value?.bounds;
  const revision=dim.stateRevision;
  /** @param {import('../contracts/kernel.js').Observation<unknown,unknown>} row */
  const valid=row=>row.reason===null&&row.stateRevision===revision&&row.epoch===context.epoch&&
    row.dimensionEpoch===context.dimensionEpoch&&live();
  if(!dim.value||!bounds||!valid(dim)||!valid(border)||level<dim.value.minY||
    level+2>=dim.value.minY+dim.value.worldHeight)return null;
  const xs=points.map(p=>p.x),zs=points.map(p=>p.z);
  const left=Math.min(...xs)-radius,right=Math.max(...xs)+radius;
  const near=Math.min(...zs)-radius,far=Math.max(...zs)+radius;
  if(!(left>=bounds.minX&&right<=bounds.maxX&&near>=bounds.minZ&&far<=bounds.maxZ)||
    left<walkingParameters.x.minimum||right>walkingParameters.x.maximum||
    near<walkingParameters.z.minimum||far>walkingParameters.z.maximum)return null;

  /** @param {number} x @param {number} y @param {number} z */
  function block(x,y,z){
    if(!live())return null;
    const row=world.readBlock({x,y,z},context),v=row.value;
    if(!v?.rule||!valid(row)||v.rule.stateId!==v.stateId||v.position.x!==x||v.position.y!==y||v.position.z!==z)return null;
    return v.rule;
  }
  /** @type {Binding|null} */let binding=null;
  /** @type {Barrier[]} */const barriers=[];
  for(let x=Math.floor(left);x<Math.ceil(right);x++)for(let z=Math.floor(near);z<Math.ceil(far);z++){
    const square={minX:x,maxX:x+1,minZ:z,maxZ:z+1};
    if(!points.some((p,i)=>i>0&&sweptAlong(points[i-1],p,radius,square)))continue;
    const rule=block(x,level,z);
    if(rule?.name!=='minecraft:water'||rule.fluid?.kind!=='water'||!rule.fluid.source||rule.fluid.falling){
      if(!blocked||rule?.collisionFamily!=='static'||rule.fluid||!isPlainFullBlock(rule.name))return null;
      barriers.push(square);
      continue;
    }
    let obstructed=false;
    for(let y=level+1;y<=level+2;y++){
      const above=block(x,y,z);
      if(!above?.isAir||above.fluid||above.name==='minecraft:void_air'){
        if(!blocked||above?.collisionFamily!=='static'||above.fluid||!isPlainFullBlock(above.name))return null;
        obstructed=true;
        break;
      }
    }
    if(obstructed){barriers.push(square);continue;}
    const result=world.readFluid({x,y:level,z},context),cell=result.cell,scope=result.binding;
    if(!cell||!scope||result.status!=='calculated'||result.reason!==null||result.stateRevision!==revision||
      scope.sessionRef!==context.sessionRef||scope.epoch!==context.epoch||scope.dimensionEpoch!==context.dimensionEpoch||
      scope.configurationEpoch!==dim.value.configurationEpoch||binding&&!sameWorld(binding,scope)||
      cell.stateId!==rule.stateId||cell.position.x!==x||cell.position.y!==level||cell.position.z!==z||
      cell.rule.fluid?.kind!=='water'||!cell.rule.fluid.source||cell.rule.fluid.falling||
      cell.rule.fluid.ownHeight!==sourceHeight||cell.height!==sourceHeight||
      cell.flow.x!==0||cell.flow.y!==0||cell.flow.z!==0||!result.isCurrent()||!live())return null;
    binding=scope;
  }
  const end=world.readDimension(context);
  if(!end.value||!valid(end)||expected&&(!binding||!sameWorld(binding,expected)))return null;
  // 一条墙可能同时占据船身左右两侧。收齐本次直航扫到的障碍后再选择转向，避免由扫描顺序决定航向。
  if(barriers.length){
    for(const square of barriers)blocked?.(square);
    return null;
  }
  return binding;
}

/** 起终点均为实际船底中心，level 是顶层水源的方块高度。
 * @param {Domain} domain @param {Context} context @param {Point} from @param {Point} to @param {number} level */
export function boatLaneClear(domain,context,from,to,level,waypoints=/** @type {readonly Point[]} */([])){
  return inspect(domain,context,from,to,level,waypoints)!==null;
}

/** 预览点给出水面所在格层，船底高度由船体物理维护。
 * @param {Domain} domain @param {Context} context @param {Point} from @param {Goal} goal
 * @param {readonly Point[]} [waypoints] @param {(box:Barrier)=>void} [blocked] @param {number} [confirmed] @returns {BoatPath|null} */
export function boatPath(domain,context,from,goal,waypoints=[],blocked,confirmed=0){
  const distance=goal.distance??defaultWalkingDistance,level=goal.y;
  if(!Number.isFinite(distance)||distance<walkingParameters.distance.minimum||distance>walkingParameters.distance.maximum)return null;
  const a=Object.freeze({x:from.x,y:from.y,z:from.z});
  const requested=Math.hypot(goal.x-a.x,goal.z-a.z);
  if(!(requested<=limit))return null;
  // 是否需要起步由原目标决定。驶入半径的实际路程可以短于半径，不能据此判成已经在原地达标。
  const trace=Object.freeze(waypoints.map(({x,y,z})=>Object.freeze({x,y,z})));
  const stop=requested<=distance?a:trace.at(-1)??Object.freeze({x:goal.x,y:from.y,z:goal.z});
  if(!atBoatStop(stop,goal)||requested<=distance&&trace.length)return null;
  const dx=stop.x-a.x,dz=stop.z-a.z,count=requested<=distance?0:Math.max(1,Math.ceil(Math.hypot(dx,dz)));
  const binding=inspect(domain,context,a,stop,level,trace,blocked,undefined,confirmed);
  if(!binding)return null;
  const route=Array.from({length:count},(_,i)=>Object.freeze(i+1===count?{x:stop.x,y:level,z:stop.z}:
    {x:a.x+dx*(i+1)/count,y:level,z:a.z+dz*(i+1)/count}));
  const path=Object.freeze({route:Object.freeze(route),level,surfaceY:boatSurface(level)});
  origins.set(path,{world:domain.worldPort,binding,generation:context.executionGeneration,from:a,to:stop,trace});
  return path;
}

/** 边界在缩圈过程中会随时间移动，两次读取即使修订相同也要重新量取船舷。
 * @param {Domain} domain @param {Context} context @param {BoatPath} path @param {Point} end @param {number} revision
 * @param {Point} observed @param {number} [confirmed] */
export function boatBorderCurrent(domain,context,path,end,revision,observed,confirmed=0){
  const source=origins.get(path);
  if(!source||source.world!==domain.worldPort||source.generation!==context.executionGeneration)return false;
  if(!Number.isSafeInteger(confirmed)||confirmed<0||confirmed>source.trace.length)return false;
  const row=domain.worldPort.readBorder(context),bounds=row.value?.bounds;
  return !!bounds&&row.reason===null&&row.stateRevision===revision&&row.epoch===context.epoch&&
    row.dimensionEpoch===context.dimensionEpoch&&!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs&&
    [observed,end,source.to,...(confirmed?source.trace.slice(confirmed-1):[source.from,...source.trace])].every(p=>p.x-radius>=bounds.minX&&p.x+radius<=bounds.maxX&&
      p.z-radius>=bounds.minZ&&p.z+radius<=bounds.maxZ);
}

/** 船位回包允许差量取整，但船舷触及新的一列时仍须检查那一列的水与净空。
 * @param {Domain} domain @param {Context} context @param {BoatPath} path
 * @param {Point} actual @param {Point} expected @param {Point} next */
export function boatFootprintCurrent(domain,context,path,actual,expected,next){
  if(actual.y>=path.surfaceY||actual.y+height+0.001<path.surfaceY)return false;
  return !extendsSweep(actual,expected,next,radius)||boatLaneClear(domain,context,actual,next,path.level);
}

/** 同一世界内从已确认船位重查剩余航道，保留尚未收到回包的行程。
 * @param {Domain} domain @param {Context} context @param {BoatPath} path @param {(box:Barrier)=>void} [blocked] @param {number} [confirmed] */
export function boatPathCurrent(domain,context,path,blocked,confirmed=0){
  const source=origins.get(path);
  if(!source||source.world!==domain.worldPort||source.generation!==context.executionGeneration)return false;
  return !!inspect(domain,context,source.from,source.to,path.level,source.trace,blocked,source.binding,confirmed);
}
