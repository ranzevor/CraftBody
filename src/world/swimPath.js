import { playerRestSpeed } from '../contracts/player-physics.js';
import { isPlainFullBlock } from '../contracts/block-work.js';
import { defaultWalkingDistance, walkingRouteLimit, walkingStepLimit, walkingHeightTolerance, swimDepthLimit } from '../contracts/walking.js';
import { atWalkingGoal, findWalkingPath, walkingLimits } from './walkingPath.js';
import { WalkingStopped } from './walkingSurface.js';
import { shorePath } from './shorePath.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../contracts/walking.js').WalkingReason} Reason */
/** @typedef {import('../contracts/walking.js').WalkingPlan} Plan */
/** @typedef {import('./walkingSurface.js').SurfaceOptions} Surface */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
export { swimDepthLimit };
export const swimBreathingReserve=100;
export const swimFrameMs=50;
export const swimSettleTicks=2;
const swimDescentTicksPerBlock=41;
const ascentTicksPerBlock=10;

/** @param {Player} actor */
function gravityOf(actor){
  return actor.attributes.attributes.find(row=>row.key==='generic.gravity')?.value??0.08;
}

/** 上浮途中按当前向上惯性提前松键。深槽撤回时只留一次水中升力的高度，给退水留出余量。
 * @param {number} y @param {number} velocity @param {number} level @param {boolean} [retreat] */
export function swimLift(y,velocity,level,retreat=false){
  return y+Math.max(0,velocity)*3<level+(retreat?Math.fround(0.04):0.16);
}

/** 既有换气余量按每格 10 刻计算。核对从水底碰撞后的静止脚位起游，能否按原输入在此时限内上浮一格。
 * 非冲刺上浮先加升力并移动，再施加水中竖直阻尼和重力。缓降不降低向上运动时的重力。
 * @param {Player} actor */
export function canEstimateAscent(actor){
  const gravity=gravityOf(actor);
  // 触底时先消掉竖直位移，再由水中重力修正。缓降只参与这次非上升帧。
  const down=(actor.effects.effects.some(row=>row.effect==='minecraft:slow_falling')?Math.min(gravity,0.01):gravity)/16;
  let velocity=down!==0&&Math.abs(down)<0.003?-0.003:-down,y=0;
  for(let i=0;i<ascentTicksPerBlock;i++){
    const lift=swimLift(y,velocity,1)?Math.fround(0.04):0;
    const dy=(Math.abs(velocity)<0.003?0:velocity)+lift;
    if(dy<=0)return false;
    y+=dy;
    if(y>=1)return true;
    velocity=dy*Math.fround(0.8)-gravity/16;
  }
  return false;
}

/** @param {Player} actor */
export function canFloat(actor){return gravityOf(actor)>0&&canEstimateAscent(actor);}

/** 自然下沉依赖普通重力下的水中阻尼。缓降和改过的重力不能沿用每格 41 刻的预算。
 * 已经靠岸、向上脱离或留在水面不需要这一段。
 * @param {Player} actor @param {number} level @param {number} bottom */
export function canEstimateDive(actor,level,bottom){
  if(bottom>=level)return true;
  return gravityOf(actor)===0.08&&!actor.effects.effects.some(row=>row.effect==='minecraft:slow_falling');
}

/** 松开升力后，水中竖直阻尼每刻为 0.8。向上的余速还会增加需要回落的距离。
 * @param {number} vy */
function upwardDrift(vy){return vy<playerRestSpeed?0:vy/(1-Math.fround(0.8));}

/** 浮到水面后才横移。已经对准的末段从当前高度开始计算剩余下潜距离。
 * @param {Point} start @param {readonly Point[]} route @param {number} index @param {number} level
 * @param {number} waterTicks @param {boolean} descending @param {number} vy */
export function swimTicks(start,route,index,level,waterTicks,descending,vy){
  const bottom=route[route.length-1].y,rise=upwardDrift(vy);
  if(descending)return Math.ceil(Math.max(0,start.y+rise-bottom)*swimDescentTicksPerBlock);
  const extra=bottom<level?Math.max(0,rise-Math.max(0,level-start.y)):0;
  let ticks=Math.max(0,level-start.y)*ascentTicksPerBlock+(level-bottom+extra)*swimDescentTicksPerBlock;
  for(let i=index;i<route.length;i++){
    const from=i===index?start:route[i-1];
    ticks+=Math.hypot(route[i].x-from.x,route[i].z-from.z)*waterTicks;
  }
  return Math.ceil(ticks);
}

/** @param {Player} actor */
export function breathingTicks(actor){
  // 两个效果同时消耗剩余时间。只使用当前连续覆盖最长的一项，不预支下一次潮涌刷新。
  let available=0;
  for(const {effect,durationTicks} of actor.effects.effects){
    if(effect!=='minecraft:water_breathing'&&effect!=='minecraft:conduit_power')continue;
    if(durationTicks===-1)return Infinity;
    if(Number.isSafeInteger(durationTicks)&&durationTicks>available)available=durationTicks;
  }
  return available;
}

/** @param {Player} actor */
export function swimAir(actor){
  const air=actor.metadata.entries.find(row=>row.key===1&&row.name==='airSupply'&&row.type==='int'&&row.source.kind==='serverMetadata')?.value;
  return typeof air==='number'&&Number.isInteger(air)?air:null;
}

/** 有服务器实数时，保留原地浮出水面和换气的余量。
 * @param {number|null} air @param {number} y @param {number} level */
export function lowSwimAir(air,y,level){
  return air!==null&&air<=40+Math.ceil(Math.max(0,level-y)*ascentTicksPerBlock);
}

/** @param {Surface} options */
export function swimReader({context,readBlock,revision,minY,maxY,check}){
  /** @type {Map<string,NonNullable<ReturnType<typeof readBlock>['value']>>} */
  const cells=new Map();
  /** @param {number} x @param {number} y @param {number} z */
  function block(x,y,z){
    const key=x+','+y+','+z;
    const hit=cells.get(key);if(hit)return hit;
    if(y<minY||y>=maxY)throw new WalkingStopped('out_of_bounds');
    if(cells.size>=walkingLimits.cells)throw new WalkingStopped('budget_exhausted');
    check();
    const row=readBlock({x,y,z},context),value=row.value;
    if(row.stateRevision!==revision||row.epoch!==context.epoch||row.dimensionEpoch!==context.dimensionEpoch||
      row.reason==='stale')throw new WalkingStopped('expired');
    if(!value||!value.rule||value.rule.stateId!==value.stateId||value.position.x!==x||value.position.y!==y||value.position.z!==z)
      throw new WalkingStopped(row.reason==='unloaded'?'not_loaded':'not_synced');
    cells.set(key,value);return value;
  }
  return block;
}

/** @param {Surface} options @param {Point} start @param {number} level @param {number} landing
 * @param {NonNullable<Surface['wading']>&{exposed?:Point}} water @param {ReturnType<typeof swimReader>} [block] */
export function swimSurface(options,start,level,landing,water,block=swimReader(options)){
  const {context,revision,width,height,entityBoxes,bounds,check}=options;
  const {profile,readFluid,checkStream}=water;
  const radius=width/2-(checkStream?1e-7:0);
  /** @type {Map<string,number|null>} */const floors=new Map();
  /** @param {number} x @param {number} z @returns {number|null} */
  function floor(x,z){
    const key=x+','+z;
    if(floors.has(key))return floors.get(key)??null;
    floors.set(key,null);
    for(let y=level+1;y<=Math.floor(level+height+0.85);y++)if(!block(x,y,z).rule?.isAir)return null;
    const bed=waterColumn(x,z);
    floors.set(key,bed);
    return bed;
  }
  /** 仅核对从表层到支撑面的水柱。身体通过时由 floor 另查上方净空。
   * @param {number} x @param {number} z @returns {number|null} */
  function waterColumn(x,z){
    let exposed=false;
    for(let depth=0;depth<=swimDepthLimit;depth++){
      const y=level-depth,{rule,stateId}=block(x,y,z);
      if(!rule)return null;
      if(rule.name!=='minecraft:water'){
        // 退水只可移去指定列的最上一层。下方若为水源，露出的表面按自身高度核对。
        if(!depth&&rule.isAir&&water.exposed&&Math.floor(water.exposed.x)===x&&Math.floor(water.exposed.z)===z){
          exposed=true;continue;
        }
        if(!depth||rule.collisionFamily!=='static'||rule.fluid||!isPlainFullBlock(rule.name))return null;
        return y+1;
      }
      const reading=readFluid({x,y,z},context),c=reading.cell;
      if(!c)throw new WalkingStopped(reading.reason==='stale'?'expired':reading.reason==='unloaded'?'not_loaded':'not_synced');
      if(reading.status!=='calculated'||reading.stateRevision!==revision||reading.binding?.sessionRef!==context.sessionRef||
         reading.binding.epoch!==context.epoch||reading.binding.dimensionEpoch!==context.dimensionEpoch||
         c.stateId!==stateId||c.position.x!==x||c.position.y!==y||c.position.z!==z||!reading.isCurrent())
        throw new WalkingStopped('expired');
      if(c.rule.fluid?.kind!=='water'||c.rule.fluid.falling||c.height!==(!depth||exposed&&depth===1?c.rule.fluid.ownHeight:1))return null;
      // 只允许沿已核准路线的表层水流。下方每一格仍须是静止水源。
      if(!depth&&checkStream?!checkStream(c):!c.rule.fluid.source||c.flow.x!==0||c.flow.y!==0||c.flow.z!==0)return null;
    }
    return null;
  }
  /** @param {Point} from @param {number} x @param {number} z @returns {import('./walkingPath.js').Edge|Reason} */
  function step(from,x,z){
    check();
    const length=Math.hypot(x-from.x,z-from.z);
    if(length>walkingStepLimit)return 'obstructed';
    const left=Math.min(x,from.x)-radius,right=Math.max(x,from.x)+radius;
    const near=Math.min(z,from.z)-radius,far=Math.max(z,from.z)+radius;
    if(left<bounds.minX||right>bounds.maxX||near<bounds.minZ||far>bounds.maxZ)return 'out_of_bounds';
    let low=level;
    for(let i=Math.floor(left);i<=Math.floor(right);i++)for(let j=Math.floor(near);j<=Math.floor(far);j++){
      const bed=floor(i,j);
      if(bed===null)return 'unsafe_ground';
      if(start.x+radius>i&&start.x-radius<i+1&&start.z+radius>j&&start.z-radius<j+1&&start.y<bed-walkingHeightTolerance)
        return 'unsafe_ground';
      low=Math.min(low,bed);
    }
    if(entityBoxes.some(b=>b.minX<right&&b.maxX>left&&b.minZ<far&&b.maxZ>near&&
      b.maxY>low&&b.minY<level+height+0.85))return 'obstructed';
    return {point:{x,y:level,z},cost:length*(profile.waterTicks+level-low)};
  }
  /** @param {Point} point */
  function permitsEnd(point){
    for(let i=Math.floor(point.x-radius);i<=Math.floor(point.x+radius);i++)
      for(let j=Math.floor(point.z-radius);j<=Math.floor(point.z+radius);j++)
        if(floor(i,j)!==landing)return false;
    return true;
  }
  return {step,permitsEnd,floor,waterColumn};
}

/** 水面段以顶层水源所在格为基准。水下起点先垂直上浮，末段只允许落在指定水底。
 * @param {Surface} options @param {Player} actor @param {Point} start @param {Target} target
 * @param {{level?:number,terminal?:boolean,sent?:Point,arriving?:boolean,exits?:readonly Target[],
 *   shore?:Parameters<typeof shorePath>[3],fromBank?:boolean,bypass?:boolean}} [probe]
 * @returns {Plan} */
export function swimPath(options,actor,start,target,probe={}){
  const {context,wading,check}=options;
  /** @param {Reason} reason @returns {Plan} */
  const fail=reason=>({route:null,reason});
  if(!wading||wading.mode==='wade'||!Number.isInteger(target.y)||actor.body.pose!==0)return fail('unsupported');
  const block=swimReader(options),{profile}=wading;
  let level=probe.level??target.y;
  const goalX=Math.floor(target.x),goalZ=Math.floor(target.z);
  if(probe.level===undefined&&!probe.fromBank){
    if(block(goalX,level,goalZ).rule?.name!=='minecraft:water')return fail('unsafe_ground');
    while(block(goalX,level+1,goalZ).rule?.name==='minecraft:water'){
      if(++level-target.y>=swimDepthLimit)return fail('unsupported');
    }
  }
  if(!Number.isInteger(level)||start.y>level+0.85||level-start.y>=swimDepthLimit)return fail('unsafe_ground');
  if(probe.level===undefined&&lowSwimAir(swimAir(actor),start.y,level))
    return {route:null,reason:'unsafe_ground',waterIssue:'lowAir'};
  const water=swimSurface(options,start,level,target.y,wading,block);
  const {step,permitsEnd}=water;
  const shore=probe.level===undefined?probe.shore:null;
  const origin={...start,y:level};
  const stand=probe.fromBank?null:step(origin,start.x,start.z);
  if(typeof stand==='string'&&(!shore||start.y!==level||typeof shore.graph.step(origin,start.x,start.z)==='string'))
    return fail(stand);
  if(probe.exits){
    if(probe.level===undefined||start.y<level||target.y!==level||lowSwimAir(swimAir(actor),start.y,level))
      return fail('unsafe_ground');
    // 松开升力后仍有向上惯性。按水中竖直阻尼折算回落高度，给落脚和停稳留下时间。
    const rise=upwardDrift(actor.position.velocity.y??0);
    const landing=Math.ceil((start.y-level+rise)*swimDescentTicksPerBlock)+swimSettleTicks;
    /** @param {number} cost */
    const fits=cost=>context.clock.nowMonoMs()+(Math.ceil(cost)+landing)*swimFrameMs<context.deadlineMonoMs;
    return findExit(origin,probe.exits,step,permitsEnd,profile.waterTicks,check,fits);
  }
  const submerged=target.y+actor.body.dimensions.eyeHeight<=level+Math.fround(8/9);
  if(probe.level!==undefined&&!probe.bypass){
    const edge=step(origin,target.x,target.z);
    if(typeof edge==='string')return fail(edge);
    if(probe.terminal&&(!permitsEnd(target)||!probe.arriving&&!canEstimateDive(actor,level,target.y)))return fail('unsafe_ground');
    if(probe.arriving){
      if(!atWalkingGoal(start,target)||!permitsEnd(start)||lowSwimAir(swimAir(actor),start.y,level)||
        submerged&&breathingTicks(actor)<swimBreathingReserve)return fail('unsafe_ground');
      const sent=probe.sent;
      if(!sent||!atWalkingGoal(sent,target)||typeof step(origin,sent.x,sent.z)==='string'||!permitsEnd(sent))
        return fail('unsafe_ground');
    }
    return {route:[],reason:null,surface:level};
  }
  if(atWalkingGoal(start,target)&&permitsEnd(start)&&(!submerged||breathingTicks(actor)>=swimBreathingReserve))
    return {route:[],reason:null,surface:level};
  // 到浅台也要从水面上方回落到支撑面。没有向下的重力时只保留原动作的上浮自救。
  if(!canFloat(actor)||!canEstimateDive(actor,level,target.y))return fail('unsupported');
  const goal={...target,y:level,distance:target.distance??defaultWalkingDistance};
  const mixed=shore?shorePath(start,target,level,shore,water,profile.waterTicks,swimSettleTicks,check):null;
  if(mixed?.ground)return mixed.path;
  const path=mixed?.path??findWalkingPath({start:origin,step,check,costPerBlock:profile.waterTicks,permitsEnd},goal);
  if(!path.route)return path;
  const points=[...path.route];
  if(!points.length)points.push(origin);
  const last=points[points.length-1];
  points[points.length-1]=Object.freeze({x:last.x,y:target.y,z:last.z});
  const vy=actor.position.velocity.y??0;
  const ticks=mixed?.stages&&mixed.cost!==undefined?
    Math.ceil(mixed.cost)+swimTicks(start,points,0,level,0,false,vy):
    swimTicks(start,points,0,level,profile.waterTicks,origin.x===last.x&&origin.z===last.z&&permitsEnd(start),vy);
  if(submerged&&breathingTicks(actor)<ticks+swimBreathingReserve)
    return {route:null,reason:'unsafe_ground',waterIssue:'breathingTime'};
  if((target.y<level||mixed?.stages||probe.bypass)&&context.clock.nowMonoMs()+(ticks+swimSettleTicks)*swimFrameMs>=context.deadlineMonoMs)
    return fail('budget_exhausted');
  return mixed?.stages?{route:Object.freeze(points),reason:null,stages:mixed.stages}:
    {route:Object.freeze(points),reason:null,surface:level};
}

/** 在同一次搜索内优先取原浅台或指定出口。原路不通时保留已逐段核准的浅台，不另开读预算。
 * @param {Point} start @param {readonly Target[]} preferred
 * @param {(from:Point,x:number,z:number)=>import('./walkingPath.js').Edge|Reason} step
 * @param {(p:Point)=>boolean} supported @param {number} costPerBlock @param {()=>void} check
 * @param {(cost:number)=>boolean} fits @returns {Plan} */
function findExit(start,preferred,step,supported,costPerBlock,check,fits){
  /** @typedef {{point:Point,cost:number,length:number,previous:Branch|null}} Branch */
  /** @type {WeakMap<Point,Branch>} */const branches=new WeakMap();
  branches.set(start,{point:start,cost:0,length:0,previous:null});
  /** @type {{rank:number,branch:Branch}[]} */const exits=[];
  /** @param {Point} from @param {number} x @param {number} z @returns {import('./walkingPath.js').Edge|Reason} */
  function visit(from,x,z){
    if(Math.hypot(x-start.x,z-start.z)>walkingLimits.range)return 'out_of_bounds';
    const previous=branches.get(from);
    if(!previous||previous.length>=walkingRouteLimit)return 'budget_exhausted';
    try{
      const edge=step(from,x,z);
      if(typeof edge!=='string')branches.set(edge.point,{point:edge.point,previous,
        length:previous.length+1,cost:previous.cost+edge.cost});
      return edge;
    }catch(error){
      if(error instanceof WalkingStopped&&['not_loaded','not_synced','out_of_bounds'].includes(error.reason))return error.reason;
      throw error;
    }
  }
  /** @param {Point} p */
  function accept(p){
    const branch=branches.get(p);
    if(!branch)return false;
    if(supported(p)&&fits(branch.cost)){
      const index=preferred.findIndex(goal=>atWalkingGoal(p,goal));
      exits.push({rank:index<0?preferred.length:index,branch});
      if(!preferred.length||index===0)return true;
    }
    // 原脚位未必是格心，临近时也要试走精确的最后一段。
    for(const [rank,goal] of preferred.entries()){
      if(Math.hypot(p.x-goal.x,p.z-goal.z)>walkingStepLimit)continue;
      const edge=visit(p,goal.x,goal.z);
      if(typeof edge==='string'||!supported(edge.point))continue;
      const last=branches.get(edge.point);
      if(!last||!fits(last.cost))continue;
      exits.push({rank,branch:last});
      if(rank===0)return true;
    }
    return false;
  }
  /** @type {Target} */const goal=preferred[0]??start;
  const stance={accept,current:()=>true,range:preferred.length?(goal.distance??defaultWalkingDistance):walkingLimits.range};
  /** @type {Plan} */let path;
  try{path=findWalkingPath({start,step:visit,stance,check,costPerBlock},goal);}
  catch(error){
    if(!(error instanceof WalkingStopped&&error.reason==='budget_exhausted'&&exits.length))throw error;
    path={route:null,reason:'budget_exhausted'};
  }
  check();
  if(!exits.length)return path;
  const best=exits.filter(exit=>fits(exit.branch.cost)).sort((a,b)=>a.rank-b.rank||a.branch.cost-b.branch.cost)[0];
  if(!best)return {route:null,reason:'budget_exhausted'};
  const route=[];
  /** @type {Branch|null} */let node=best.branch;
  while(node?.previous){route.push(Object.freeze(node.point));node=node.previous;}
  if(!route.length)route.push(Object.freeze({...start}));
  return {route:Object.freeze(route.reverse()),reason:null,surface:start.y};
}
