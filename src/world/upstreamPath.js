import { isPlainFullBlock } from '../contracts/block-work.js';
import { playerRestSpeed } from '../contracts/player-physics.js';
import { walkingHeightTolerance, walkingRouteLimit } from '../contracts/walking.js';
import { createWalkingSurface, WalkingStopped } from './walkingSurface.js';
import { walkingLimits } from './walkingPath.js';
import { swimFrameMs, swimReader, swimSettleTicks, swimSurface } from './swimPath.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../contracts/walking.js').WalkingReason} Reason */
/** @typedef {import('./walkingSurface.js').SurfaceOptions} Surface */
/** @typedef {import('../contracts/block-motion.js').FluidCell} Fluid */
/** @typedef {Readonly<{id:number,height:number,running:boolean,bed?:number}>} StreamCell */
/** @typedef {Readonly<{axis:'x'|'z',side:'x'|'z',sign:number,origin:Point,goal:Point,mode:'water'|'water_only',
 * route:readonly Point[],cells:ReadonlyMap<number,StreamCell>,surface?:number}>} Stream */
/** @typedef {Stream & {upstream:import('../contracts/walking.js').Upstream}} Course */
/** @typedef {{reason:Reason|null,contact:boolean,upstreamYaw?:number,retreat?:import('../contracts/walking.js').StreamRetreat}} Step */

const minimumHeight=Math.fround(5/9);
const epsilon=1e-7;

/** 从下游挡块前的浅台出发，沿同一坐标轴到达上游静水浅台。离底时另行核对整根水柱。
 * @param {Surface} options @param {Point} start @param {Target} target
 * @param {import('../contracts/walking.js').WadingProfile|null} [afloat]
 * @returns {Course|null} */
export function upstreamPath(options,start,target,afloat){
  if(!options.wading||target.mode!=='water'&&target.mode!=='water_only'||start.y!==target.y||!Number.isInteger(start.y))return null;
  const axis=Math.abs(target.x-start.x)>Math.abs(target.z-start.z)?'x':'z',side=axis==='x'?'z':'x';
  const distance=Math.abs(target[axis]-start[axis]),sign=Math.sign(target[axis]-start[axis]);
  const count=Math.ceil(distance);
  if(!count||count>Math.min(walkingLimits.range,walkingRouteLimit)||Math.abs(target[side]-start[side])>walkingHeightTolerance)
    return null;
  const route=Array.from({length:count},(_,i)=>Object.freeze({
    x:start.x+(target.x-start.x)*(i+1)/count,y:start.y,z:start.z+(target.z-start.z)*(i+1)/count
  }));
  const {x,y,z}=target,goal=Object.freeze({x,y,z});
  route[count-1]=goal;
  /** @type {Map<number,StreamCell>} */const cells=new Map();
  /** @type {Stream} */
  let stream={axis,side,sign,origin:Object.freeze({...start}),goal,mode:target.mode,route:Object.freeze(route),cells};
  let result=checkUpstream(options,stream,start,start,false,cells);
  if(result.reason==='unsafe_ground'&&afloat){
    cells.clear();
    stream={...stream,surface:start.y};
    result=checkUpstream({...options,wading:{...options.wading,profile:afloat}},stream,start,start,false,cells);
  }
  if(result.reason||result.upstreamYaw===undefined)return null;
  // 同一航段没有岔路。全流速段扣除水推力，按身体首次完全进入静水的位置切换旅行代价。
  const {profile}=options.wading;
  const last=[...cells].filter(([,row])=>row.running).map(([index])=>index*sign);
  const edge=Math.max(...last)*sign+(sign>0?1:0);
  const upstream=Object.freeze({axis,sign,edge,radius:options.width/2,...(stream.surface===undefined?{}:{surface:stream.surface})});
  const wet=(edge-start[axis])*sign+upstream.radius;
  /** @param {typeof profile} active */
  const travel=active=>wet*(1-active.drag)/(Math.fround(0.98)*active.acceleration-0.014)+
    Math.max(0,distance-wet)*active.waterTicks;
  const ticks=stream.surface!==undefined&&afloat?Math.max(travel(profile),travel(afloat))+2*afloat.transitionTicks:travel(profile);
  const {context}=options;
  if(context.clock.nowMonoMs()+(Math.ceil(ticks)+swimSettleTicks)*swimFrameMs>=context.deadlineMonoMs)
    throw new WalkingStopped('budget_exhausted');
  return Object.freeze({...stream,upstream});
}

/** 每一帧复核原路径、下游挡块和静水停靠点。当前仍受水推力时保持正向输入，完全脱离流动格后再微调。
 * @param {Surface} options @param {Stream} stream @param {Point} start @param {Point} next
 * @param {boolean} terminal @param {Map<number,StreamCell>} [initial]
 * @param {{sent:Point,velocity:Point}} [retreat] @returns {Step} */
export function checkUpstream(options,stream,start,next,terminal,initial,retreat){
  const {wading,width,bounds}=options;
  const {origin,axis,side,sign,route,goal}=stream;
  /** @param {Reason} reason @returns {Step} */
  const stop=reason=>({reason,contact:false});
  const swimming=stream.surface!==undefined;
  if(!wading||wading.mode!==stream.mode||next.y!==origin.y||
     (swimming?start.y<origin.y-walkingHeightTolerance||start.y>=origin.y+minimumHeight-0.001:start.y!==origin.y)||
     !(Math.fround(0.98)*wading.profile.acceleration>0.014))return stop('unsupported');
  const radius=width/2-epsilon,lane=Math.floor(origin[side]),first=Math.floor(origin[axis]);
  const wall=first-sign;
  const back=first+(sign>0?width/2:1-width/2);
  const edge=first+(sign>0?0:1);
  if(edge<(axis==='x'?bounds.minX:bounds.minZ)||edge>(axis==='x'?bounds.maxX:bounds.maxZ))return stop('out_of_bounds');
  for(const p of [origin,start,next,goal]){
    if(Math.floor(p[side]-radius)!==lane||Math.floor(p[side]+radius)!==lane||
      (p[axis]-back)*sign< -epsilon)return stop('unsafe_ground');
  }
  const block=swimReader(options);
  /** @param {number} i */
  const atSurface=i=>block(axis==='x'?i:lane,origin.y,axis==='x'?lane:i);
  const {rule:barrier}=atSurface(wall);
  if(!barrier||!isPlainFullBlock(barrier.name)||barrier.fluid||barrier.collisionFamily!=='static')return stop('unsafe_ground');
  /** @type {Map<number,StreamCell>} */const seen=initial??new Map();
  /** @type {Map<number,Fluid>} */const retreatCells=new Map();
  /** @param {Fluid} cell */
  function checkStream(cell){
    const {flow,position,rule,height}=cell;
    if(position[side]!==lane||position.y!==origin.y||rule.fluid?.kind!=='water'||rule.fluid.falling||
      !(height>0)||!retreat&&height<minimumHeight||height!==rule.fluid.ownHeight||flow.y!==0||flow[side]!==0)return false;
    const running=flow[axis]!==0;
    const key=position[axis],saved=stream.cells.get(key);
    // 返回时上游的流量可能已改变。只复用原通道，仍要逐格重读深度和流向。
    if(retreat){
      if(!saved||flow[axis]!==0&&!(Math.abs(Math.abs(flow[axis])-1)<=1e-9))return false;
      retreatCells.set(key,cell);
      return true;
    }
    if(running?Math.abs(flow[axis]+sign)>1e-9:!rule.fluid.source)return false;
    if(!initial&&(!saved||saved.id!==cell.stateId||saved.running!==running||saved.height!==height))return false;
    seen.set(key,{id:cell.stateId,height,running});
    return true;
  }
  // 完全回到浅台后可等待薄水退尽。跨边时仅相邻深槽可以露出下一层水源，
  // 两个脚盒都须搭在原浅台上，扣除最大反向水推力后仍向挡墙移动。浸水另按实际液面复核。
  const supported=stream.cells.get(first)?.bed===origin.y;
  const overBank=!!retreat&&supported&&retreat.velocity[axis]*sign<playerRestSpeed&&
    [start,retreat.sent].every(p=>Math.floor(p[axis]+sign*radius)===first);
  const lip=first+sign;
  const across=!!retreat&&supported&&!overBank&&retreat.velocity[axis]*sign+0.014<=-playerRestSpeed&&
    (stream.cells.get(lip)?.bed??origin.y)<origin.y&&
    [start,retreat.sent].every(p=>(p[axis]-edge)*sign<1+width/2-0.001);
  const exposed=overBank?origin:across?{...origin,[axis]:lip}:undefined;
  const water={...wading,mode:/** @type {const} */('water_only'),checkStream,exposed};
  const columns=swimming?swimSurface(options,start,origin.y,origin.y,water,block):null;
  const surface=columns??createWalkingSurface({...options,wading:water});
  let from={...origin,[axis]:back};
  if(retreat){
    if(!columns||initial||terminal)return stop('unsupported');
    const {sent,velocity}=retreat;
    if(![sent.x,sent.y,sent.z,velocity.x,velocity.y,velocity.z].every(Number.isFinite)||
      Math.abs(velocity[side])>=playerRestSpeed||Math.floor(sent[side]-radius)!==lane||Math.floor(sent[side]+radius)!==lane||
      (sent[axis]-back)*sign< -epsilon||Math.abs(sent.y-start.y)>0.001)return stop('unsafe_ground');
    // 与流体接触查询使用相同的脚盒内缩和单精度液面。只剩薄水时不能把离水脚位当作可施加升力。
    const checked=columns;
    /** @param {Point} p */
    function immersion(p){
      const firstCell=Math.floor(p[axis]-width/2+0.001),until=Math.ceil(p[axis]+width/2-0.001);
      let wet=false,reverse=false;
      for(let i=firstCell;i<until;i++){
        if(checked.floor(axis==='x'?i:lane,axis==='x'?lane:i)===null)return null;
        const cell=retreatCells.get(i);
        if(!cell||Math.fround(Math.fround(origin.y)+cell.height)<p.y+0.001)continue;
        wet=true;
        if(cell.flow[axis]*sign>0)reverse=true;
      }
      return {wet,reverse};
    }
    const here=immersion(start),reported=immersion(sent);
    if(!here||!reported)return stop('unsafe_ground');
    // 反向水推力先于减速输入。限住本刻滑行范围，仍会被推离浅台时不能松键认定停稳。
    const reverse=here.reverse||reported.reverse;
    const glide=Math.max(0,velocity[axis]*sign+(reverse?0.014:0))/(1-Math.fround(0.8));
    const span=Math.max((start[axis]-back)*sign+glide,(sent[axis]-back)*sign);
    if(span>walkingLimits.range+1)return stop('out_of_bounds');
    const segments=Math.max(1,Math.ceil(span));
    for(let i=1;i<=segments;i++){
      const to={...start,[axis]:back+sign*span*i/segments};
      const segment=columns.step(from,to.x,to.z);
      if(typeof segment==='string')return stop(segment);
      from=to;
    }
    const far=Math.floor(from[axis]+sign*radius);
    for(let i=first;(far-i)*sign>=0;i+=sign){
      const bed=columns.floor(axis==='x'?i:lane,axis==='x'?lane:i);
      if(bed===null||bed!==stream.cells.get(i)?.bed||i===first&&bed!==origin.y)return stop('unsafe_ground');
    }
    const bank=far===first&&!reverse;
    const contact=here.wet&&reported.wet;
    if(!contact&&(!overBank||!bank))return stop('unsafe_ground');
    // 断流后薄水可能先推向挡墙，下一次更新又流向深槽。沿原水道核实来水，或等浅台退干。
    function settledWater(){
      if(!retreatCells.has(first))return true;
      let minimum=1;
      for(let i=first;stream.cells.has(i);i+=sign){
        const {rule,stateId}=atSurface(i);
        if(rule?.name!=='minecraft:water')return false;
        const fluid=options.motion.stateById(stateId).fluid;
        if(fluid?.kind!=='water'||fluid.falling||fluid.amount<minimum)return false;
        if(fluid.source)return true;
        // 台沿两侧等高时没有反推。再往上每格须能补足相邻下游，防止等高残水先断开。
        minimum=fluid.amount+(i===first?0:1);
      }
      return false;
    }
    const landed=bank&&Math.abs(start.y-origin.y)<=walkingHeightTolerance&&
      Math.abs(sent.y-origin.y)<=walkingHeightTolerance&&settledWater();
    return {reason:null,contact,retreat:{yaw:axis==='x'?90*sign:sign>0?180:0,bank,landed}};
  }
  for(const p of [origin,...route]){
    const segment=surface.step(from,p.x,p.z);
    if(typeof segment==='string')return stop(segment);
    from=p;
  }
  const step=surface.step(start,next.x,next.z);
  if(typeof step==='string')return stop(step);
  const last=Math.floor(goal[axis]+sign*radius);
  let height=0,still=false,deep=false;
  for(let i=first;(last-i)*sign>=0;i+=sign){
    const water=seen.get(i);
    if(!water||water.height<height||water.running&&still)return stop('unsafe_ground');
    if(columns){
      const bed=columns.floor(axis==='x'?i:lane,axis==='x'?lane:i);
      if(bed===null||(i===first||!water.running)&&bed!==origin.y||
        !initial&&stream.cells.get(i)?.bed!==bed)return stop('unsafe_ground');
      if(initial)initial.set(i,{...water,bed});
      deep||=bed<origin.y;
    }
    height=water.height;still=!water.running;
  }
  /** @param {Point} p */
  function moving(p){
    for(let i=Math.floor(p[axis]-radius);i<=Math.floor(p[axis]+radius);i++)
      if(seen.get(i)?.running!==false)return true;
    return false;
  }
  if(swimming&&!deep||!still||moving(goal)||terminal&&moving(next))return stop('unsafe_ground');
  const yaw=axis==='x'?-90*sign:sign>0?0:180;
  return moving(start)?{reason:null,contact:true,upstreamYaw:yaw}:{reason:null,contact:true};
}
