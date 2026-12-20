import { isGroundBlock, isPassablePlant } from '../contracts/block-work.js';
import { walkingHeightTolerance, walkingStepLimit } from '../contracts/walking.js';
import { walkingLimits } from './walkingPath.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingReason} Reason */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Context */
/** @typedef {Readonly<{boxes:readonly Box[],support:number|null,room:boolean,unsafe:boolean,factor:number,water?:{stateId:number,height:number}}>} Cell */
/** @typedef {Cell|Reason|Readonly<{local:Reason}>} CellRead */
/** @typedef {{context:Context,readBlock:import('../contracts/world-state.js').ChunkWorldReadPort['readBlock'],
 * rules:import('../contracts/block-rules.js').BlockRulesPort,motion:import('../contracts/block-motion.js').BlockMotionData,
 * bounds:import('../contracts/world-border.js').BorderRectangle,entityBoxes:readonly Box[],revision:number,
 * portal?:Readonly<{x:number,y:number,z:number,stateId:number}>,
 * wading?:Readonly<{mode:import('../contracts/walking.js').WadingMode,profile:import('../contracts/walking.js').WadingProfile,
 *   readFluid:(point:Point,context:Context)=>import('../contracts/block-motion.js').FluidCellResult,
 *   checkStream?:(cell:import('../contracts/block-motion.js').FluidCell)=>boolean}>,
 * minY:number,maxY:number,width:number,height:number,speed:number,stepHeight:number,check:()=>void}} SurfaceOptions */

export class WalkingStopped extends Error {
  /** @param {Reason} reason */
  constructor(reason){super(reason);this.reason=reason;}
}

const epsilon=1e-7;
const dangerous=new Set(['minecraft:fire','minecraft:soul_fire','minecraft:lava','minecraft:magma_block','minecraft:cactus',
  'minecraft:powder_snow','minecraft:campfire','minecraft:soul_campfire','minecraft:sweet_berry_bush','minecraft:pointed_dripstone']);

/** @param {Box} a @param {Box} b */
function overlaps(a,b){
  return a.minX<b.maxX&&a.maxX>b.minX&&a.minY<b.maxY&&a.maxY>b.minY&&a.minZ<b.maxZ&&a.maxZ>b.minZ;
}

/** 脚底在单轴上覆盖该格的路段参数区间。
 * @param {number} from @param {number} to @param {number} cell @param {number} radius */
function footprint(from,to,cell,radius){
  if(from===to)return from+radius>cell&&from-radius<cell+1?[0,1]:[1,0];
  const a=(cell-radius-from)/(to-from),b=(cell+1+radius-from)/(to-from);
  return a<b?[a,b]:[b,a];
}

/** 一个图只使用同一修订的方块、实体碰撞和移动能力。缓存只保留通行所需的几何与地表信息。
 * @param {SurfaceOptions} options */
export function createWalkingSurface(options){
  const {readBlock,context,rules,motion,bounds,entityBoxes,revision,minY,maxY,width,height,speed,stepHeight,check}=options;
  const radius=width/2-epsilon,{wading}=options;
  const wetRadius=width/2-0.001;
  /** @type {Map<string,CellRead>} */const cells=new Map();
  /** @type {WeakSet<Cell>} */const checkedWater=new WeakSet();
  /** @param {number} x @param {number} y @param {number} z @returns {CellRead} */
  function load(x,y,z){
    const position={x,y,z},input=readBlock(position,context);
    if(input.stateRevision!==revision||input.reason==='stale'||input.epoch!==context.epoch||
      input.dimensionEpoch!==context.dimensionEpoch)throw new WalkingStopped('expired');
    if(!input.value)return input.reason==='unloaded'?'not_loaded':input.reason==='outOfBounds'?'out_of_bounds':'not_synced';
    const {stateId,rule}=input.value;
    if(!rule||rule.stateId!==stateId)return 'not_synced';
    const travel=motion.stateById(stateId);
    const shape=rules.collisionAt(stateId,position,rule.collisionFamily==='liquid'?
      {entityBottom:null,descending:null,fallDistance:null,canWalkOnPowderSnow:null,canStandOnWater:false,canStandOnLava:false}:null);
    if(wading&&rule.name==='minecraft:water'&&travel.fluid?.kind==='water'&&(travel.fluid.source||wading.checkStream)&&
      !travel.fluid.falling&&shape.boxes?.length===0)
      return {support:null,boxes:[],unsafe:false,room:true,factor:1,water:{stateId,height:travel.fluid.ownHeight}};
    const unsafe=!!rule.fluid||!!travel.fluid||travel.ice||dangerous.has(rule.name);
    if(!shape.boxes){
      const reason=unsafe?'unsafe_ground':'unsupported';
      // 这两种动态形状的所有轮廓均在本格内。方块实体等可能伸出本格，仍须拒绝未知形状。
      if(shape.reason==='contextUnavailable'&&(rule.collisionFamily==='powderSnow'||rule.collisionFamily==='scaffolding'))
        return {local:reason};
      return reason;
    }
    const boxes=shape.boxes.map(b=>({minX:x+b.minX,maxX:x+b.maxX,minY:y+b.minY,maxY:y+b.maxY,minZ:z+b.minZ,maxZ:z+b.maxZ}));
    const top=shape.boxes.length===1?shape.boxes[0]:null;
    const support=!unsafe&&rule.collisionFamily==='static'&&(isGroundBlock(rule.name)||rule.slabType)&&
      travel.speedFactor>0&&travel.speedFactor<=1&&top&&top.minX===0&&top.maxX===1&&top.minZ===0&&top.maxZ===1&&
      (top.maxY===0.5||top.maxY===1)?y+top.maxY:null;
    const gate=options.portal;
    const entering=gate&&rule.name==='minecraft:nether_portal'&&stateId===gate.stateId&&x===gate.x&&z===gate.z&&
      (gate.y===y||gate.y+1===y);
    const openGate=wading&&rule.name.endsWith('_fence_gate');
    return {support,boxes,unsafe,factor:travel.speedFactor,
      room:!unsafe&&!boxes.length&&(rule.isAir||isPassablePlant(rule.name)||!!entering||!!openGate)};
  }
  /** @param {number} x @param {number} y @param {number} z */
  function cell(x,y,z){
    const key=x+','+y+','+z;
    const cached=cells.get(key);
    if(cached!==undefined)return cached;
    if(cells.size>=walkingLimits.cells)throw new WalkingStopped('budget_exhausted');
    const value=load(x,y,z);
    cells.set(key,value);
    return value;
  }
  /** @param {number} x @param {number} z @param {number} base */
  function support(x,z,base){
    let water=false;
    for(let y=Math.floor(base+0.5-epsilon);y>=Math.floor(base-0.5-epsilon);y--){
      if(y<minY||y>=maxY)return /** @type {const} */('unsafe_ground');
      const block=cell(x,y,z);
      if(typeof block==='string')return block;
      if('local' in block)return block.local;
      if(block.water){
        if(!wading||y!==base)return /** @type {const} */('unsafe_ground');
        // 仅实际脚下的水格需要读取流向。外圈的水不会接触角色，仅参与碰撞查询。
        if(!checkedWater.has(block)){
          const observed=wading.readFluid({x,y,z},context),current=observed.cell;
          if(!current)return /** @type {Reason} */(observed.reason==='unloaded'?'not_loaded':observed.reason==='stale'?'expired':'not_synced');
          if(observed.status!=='calculated'||observed.stateRevision!==revision||current.stateId!==block.water.stateId||
            observed.binding?.sessionRef!==context.sessionRef||observed.binding?.epoch!==context.epoch||
            observed.binding?.dimensionEpoch!==context.dimensionEpoch||
            current.position.x!==x||current.position.y!==y||current.position.z!==z||!observed.isCurrent())
            throw new WalkingStopped('expired');
          if(!(current.height===block.water.height&&current.height>0&&current.height<1)||
            (wading.checkStream?!wading.checkStream(current):
              current.flow.x!==0||current.flow.y!==0||current.flow.z!==0))return /** @type {const} */('unsafe_ground');
          checkedWater.add(block);
        }
        water=true;
      }
      if(block.room)continue;
      if(block.unsafe)return /** @type {const} */('unsafe_ground');
      if(block.support===null)return /** @type {const} */('unsupported');
      if(block.support>base+0.5)return /** @type {const} */('obstructed');
      if(block.support<base-0.5)return /** @type {const} */('unsafe_ground');
      if(wading&&(block.support!==base||wading.mode==='water_only'&&!water))return /** @type {const} */('unsafe_ground');
      return {top:block.support,factor:block.factor,water};
    }
    return /** @type {const} */('unsafe_ground');
  }

  /** 到达半径不替代落脚条件，脚底横跨水岸时还没有完成入水或出水。
   * @param {Point} point */
  function permitsEnd(point){
    if(!wading)return true;
    if(!Number.isInteger(point.y))return false;
    for(let x=Math.floor(point.x-radius);x<=Math.floor(point.x+radius);x++)
      for(let z=Math.floor(point.z-radius);z<=Math.floor(point.z+radius);z++){
        const block=cell(x,point.y,z);
        if(typeof block==='string'||'local' in block||!!block.water!==(wading.mode!=='wade'))return false;
      }
    return true;
  }

  /** 在整段身体扫掠区核对连续支撑，保留当前半阶下落时的实际头顶高度。
   * @param {Point} from @param {number} x @param {number} z @param {number} [descendingTo]
   * @returns {import('./walkingPath.js').Edge|Reason} */
  function step(from,x,z,descendingTo){
    check();
    if(Math.hypot(x-from.x,z-from.z)>walkingStepLimit)return 'obstructed';
    const base=descendingTo??Math.round(from.y*2)/2;
    const left=Math.min(x,from.x)-radius,right=Math.max(x,from.x)+radius;
    const near=Math.min(z,from.z)-radius,far=Math.max(z,from.z)+radius;
    if(left<bounds.minX||right>bounds.maxX||near<bounds.minZ||far>bounds.maxZ)return 'out_of_bounds';
    const x0=Math.floor(left),x1=Math.floor(right),z0=Math.floor(near),z1=Math.floor(far);
    let start=-Infinity,end=-Infinity,low=Infinity,high=-Infinity,factor=1;
    let wet=false,dry=false,contact=false;
    const columns=[];
    for(let i=x0;i<=x1;i++)for(let j=z0;j<=z1;j++){
      const ground=support(i,j,base);
      if(typeof ground==='string')return ground;
      const {top}=ground;
      if(ground.water){
        wet=true;
        if(i<from.x+wetRadius&&i+1>from.x-wetRadius&&j<from.z+wetRadius&&j+1>from.z-wetRadius)contact=true;
      }else dry=true;
      if(stepHeight<0.5)columns.push({i,j,top});
      low=Math.min(low,top);high=Math.max(high,top);factor=Math.min(factor,ground.factor);
      if(i<from.x+radius&&i+1>from.x-radius&&j<from.z+radius&&j+1>from.z-radius)start=Math.max(start,top);
      if(i<x+radius&&i+1>x-radius&&j<z+radius&&j+1>z-radius)end=Math.max(end,top);
    }
    if(wading&&(!Number.isInteger(base)||descendingTo!==undefined))return 'unsafe_ground';
    if(high-low>0.5||high>Math.max(start,end))return 'unsafe_ground';
    if(Math.abs(start-from.y)>walkingHeightTolerance&&
      !(descendingTo===start&&start===end&&from.y>=start&&from.y<=start+0.5))return 'unsafe_ground';
    if(end-start>stepHeight)return 'obstructed';
    // 允许下阶时，高层支撑可以在途中结束。若其后再次出现，就必须能从低层迈回高层。
    if(high-low>stepHeight){
      const spans=[];
      for(const column of columns){
        if(column.top!==high)continue;
        const [a,b]=footprint(from.x,x,column.i,radius),[c,d]=footprint(from.z,z,column.j,radius);
        const enter=Math.max(0,a,c),leave=Math.min(1,b,d);
        if(enter<leave)spans.push({enter,leave});
      }
      let covered=0;
      for(const {enter,leave} of spans.sort((a,b)=>a.enter-b.enter)){
        if(enter>covered)return 'obstructed';
        covered=Math.max(covered,leave);
      }
    }
    const top=Math.max(high,from.y)+height;
    if(top>maxY)return 'out_of_bounds';
    const swept={minX:left,maxX:right,minZ:near,maxZ:far,minY:low,maxY:top};
    if(entityBoxes.some(box=>overlaps(swept,box)))return 'obstructed';
    // 向四周多读一格，围墙、偏移形状等即使超出本格也不能穿过。
    for(let i=x0-1;i<=x1+1;i++)for(let j=z0-1;j<=z1+1;j++){
      for(let y=Math.max(minY,Math.floor(low)-1);y<=Math.min(maxY-1,Math.floor(top)+1);y++){
        const block=cell(i,y,j);
        if(typeof block==='string')return block;
        const inside=i>=x0&&i<=x1&&j>=z0&&j<=z1&&y<top&&y+1>low;
        if('local' in block){
          if(inside)return block.local;
          continue;
        }
        if(block.water&&inside&&y!==base)return 'unsafe_ground';
        if(block.room)continue;
        if(inside){
          if(block.unsafe)return 'unsafe_ground';
          if(block.support===null||block.support>high)return 'obstructed';
        }
        for(const box of block.boxes)if(box.maxY>high&&overlaps(swept,box))return 'obstructed';
      }
    }
    const length=Math.hypot(x-from.x,end-start,z-from.z);
    if(wading){
      const {waterTicks,dryTicks,transitionTicks}=wading.profile;
      const ticks=wet&&dry?Math.max(waterTicks,dryTicks):wet?waterTicks:dryTicks;
      return {point:{x,y:end,z},cost:length*ticks/factor+(wet&&dry?transitionTicks:0),contact};
    }
    return {point:{x,y:end,z},cost:length/(speed*factor)};
  }

  /** 只在终点附近按脚底跨格、实体与世界边界分割可选位置，整段仍由 step 复核。
   * @param {Point} from @param {Point} target @param {number} distance */
  function finish(from,target,distance){
    const search={
      minX:Math.min(from.x-radius,Math.max(bounds.minX,from.x-walkingStepLimit-radius,target.x-distance-radius)),
      maxX:Math.max(from.x+radius,Math.min(bounds.maxX,from.x+walkingStepLimit+radius,target.x+distance+radius)),
      minZ:Math.min(from.z-radius,Math.max(bounds.minZ,from.z-walkingStepLimit-radius,target.z-distance-radius)),
      maxZ:Math.max(from.z+radius,Math.min(bounds.maxZ,from.z+walkingStepLimit+radius,target.z+distance+radius)),
      minY:Math.min(from.y,target.y),maxY:Math.max(from.y,target.y)+height
    };
    const nearby=entityBoxes.filter(box=>overlaps(box,search));
    /** @param {'x'|'z'} axis */
    function intervals(axis){
      const min=axis==='x'?'minX':'minZ',max=axis==='x'?'maxX':'maxZ';
      const low=Math.max(bounds[min]+radius,from[axis]-walkingStepLimit,target[axis]-distance);
      const high=Math.min(bounds[max]-radius,from[axis]+walkingStepLimit,target[axis]+distance);
      if(low>high)return [];
      const cuts=new Set([low,high]);
      /** @param {number} n */
      function insert(n){if(n>low&&n<high)cuts.add(n);}
      for(let i=Math.floor(low);i<=Math.ceil(high);i++){insert(i-radius);insert(i+radius);}
      for(const box of nearby){
        insert(box[min]-radius);insert(box[max]+radius);
      }
      const ordered=[...cuts].sort((a,b)=>a-b);
      if(ordered.length===1)ordered.push(low);
      return ordered.slice(1).map((b,i)=>{
        const a=ordered[i],nearest=Math.max(a,Math.min(b,target[axis]));
        return {nearest,inset:nearest===a||nearest===b?(a+b)/2-nearest:0};
      });
    }
    const xs=intervals('x'),zs=intervals('z');
    if(xs.length*zs.length>walkingLimits.nodes)throw new WalkingStopped('budget_exhausted');
    const candidates=[];
    for(const a of xs)for(const b of zs){
      const gap=Math.hypot(a.nearest-target.x,b.nearest-target.z);
      const move=Math.hypot(a.nearest-from.x,b.nearest-from.z);
      const slack=Math.min(distance-gap,walkingStepLimit-move);
      if(slack<0)continue;
      // 给允许半径和碰撞边缘各留出余量，不改变任一轴的原有碰撞资格。
      const offset=Math.hypot(a.inset,b.inset),ratio=offset?Math.min(1,slack/(2*offset)):0;
      const x=a.nearest+ratio*a.inset,z=b.nearest+ratio*b.inset;
      candidates.push({x,z,gap:Math.hypot(x-target.x,z-target.z)});
    }
    for(const candidate of candidates.sort((a,b)=>a.gap-b.gap)){
      if(candidate.gap>distance)continue;
      const edge=step(from,candidate.x,candidate.z);
      if(typeof edge!=='string'&&edge.point.y===target.y&&permitsEnd(edge.point))return edge;
    }
    return null;
  }
  return Object.freeze({step,finish,permitsEnd});
}
