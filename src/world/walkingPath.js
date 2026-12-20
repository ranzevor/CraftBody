import { defaultWalkingDistance, walkingHeightTolerance, walkingRouteLimit, walkingStepLimit } from '../contracts/walking.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../contracts/walking.js').WalkingReason} Reason */
/** @typedef {import('../contracts/walking.js').WalkingPlan} Plan */
/** @typedef {{point:Point,cost:number,contact?:boolean}} Edge */
/** @typedef {{point:Point,cost:number,estimate:number,previous:Node|null,length:number}} Node */
/** @typedef {{start:Point,costPerBlock:number,stance?:import('../contracts/walking.js').WalkingStance,step:(from:Point,x:number,z:number)=>Edge|Edge[]|Reason,
 * variant?:(point:Point)=>string,
 * permitsEnd?:(point:Point)=>boolean,finish?:(from:Point,target:Target,distance:number)=>Edge|null,check:()=>void}} Graph */

export const walkingLimits=Object.freeze({nodes:128,cells:1024,range:64});
const diagonalExtra=Math.SQRT2-1,octileRatio=Math.hypot(1,diagonalExtra);
/** @param {Point} point */
function centered(point){return point.x-Math.floor(point.x)===0.5&&point.z-Math.floor(point.z)===0.5;}

/** 八邻格距离为完整格心路径的下界。首尾非格心直线与允许距离单独扣除，避免高估。
 * @param {Point} point @param {Target} target @param {number} distance */
function lowerBound(point,target,distance){
  const x=Math.abs(point.x-target.x),z=Math.abs(point.z-target.z);
  const octile=Math.max(x,z)+diagonalExtra*Math.min(x,z);
  const initial=centered(point)?0:(octileRatio-1)*walkingStepLimit;
  const final=octileRatio*distance+(octileRatio-1)*walkingStepLimit;
  return Math.hypot(Math.max(0,octile-initial-final,Math.hypot(x,z)-distance),target.y-point.y);
}

/** @param {Point} p @param {Target} target */
export function atWalkingGoal(p,target){
  return Math.abs(p.y-target.y)<=walkingHeightTolerance&&Math.hypot(p.x-target.x,p.z-target.z)<=(target.distance??defaultWalkingDistance);
}

/** @param {Node} a @param {Node} b */
function precedes(a,b){
  return a.estimate<b.estimate||a.estimate===b.estimate&&a.cost>b.cost;
}

/** @param {Node[]} queue @param {Node} item */
function push(queue,item){
  let index=queue.length;
  while(index){
    const parent=(index-1)>>1;
    if(!precedes(item,queue[parent]))break;
    queue[index]=queue[parent];index=parent;
  }
  queue[index]=item;
}

/** @param {Node[]} queue */
function take(queue){
  const first=queue[0],last=queue.pop();
  if(last&&queue.length){
    let index=0;
    while(index*2+1<queue.length){
      let child=index*2+1;
      if(child+1<queue.length&&precedes(queue[child+1],queue[child]))child++;
      if(!precedes(queue[child],last))break;
      queue[index]=queue[child];index=child;
    }
    queue[index]=last;
  }
  return first;
}

/** @param {Point} p */
function key(p){return p.x+','+p.y+','+p.z;}

/** 路径只含逐段确认的连通脚位。失败不发布搜索过的地形、隐蔽实体或未完成的前缀。
 * @param {Graph} graph @param {Target} target @returns {Plan} */
export function findWalkingPath(graph,target){
  const result=searchWalkingPath(graph,target);
  if(!result.route)return result;
  return Object.freeze({route:Object.freeze(result.route.map(point=>Object.freeze({...point}))),reason:null});
}

/** 多种运动方式共用一个队列和展开预算。保留选中的节点身份，供调用方还原运动方式。
 * @param {Graph} graph @param {Target} target
 * @returns {{route:Point[],cost:number,reason:null}|{route:null,reason:Reason}} */
export function searchWalkingPath(graph,target){
  /** @param {Point} p */
  const identity=p=>graph.variant?key(p)+','+graph.variant(p):key(p);
  const distance=target.distance??defaultWalkingDistance,within=graph.stance?.within;
  /** @param {Point} point */
  const reached=point=>atWalkingGoal(point,target)&&(!graph.permitsEnd||graph.permitsEnd(point));
  if(within&&!within(graph.start))return {route:null,reason:'out_of_bounds'};
  /** @type {Node[]} */const queue=[];
  /** @type {Map<string,number>} */const best=new Map();
  /** @param {Point} point @param {number} cost @param {Node|null} previous */
  function add(point,cost,previous){
    const id=identity(point);
    if((best.get(id)??Infinity)<=cost)return;
    // 交互目标的落脚高度由路径决定。水平距离扣除整个可选范围后才是剩余路程的下界。
    const remaining=graph.stance?Math.max(0,Math.hypot(point.x-target.x,point.z-target.z)-graph.stance.range):
      lowerBound(point,target,distance);
    best.set(id,cost);
    push(queue,{point,cost,estimate:cost+remaining*graph.costPerBlock,previous,length:previous?previous.length+1:0});
  }
  add(graph.start,0,null);
  /** @type {Set<Reason>} */const blocked=new Set();
  let expanded=0;
  while(queue.length){
    graph.check();
    const node=take(queue),from=node.point;
    if(node.cost!==best.get(identity(from)))continue;
    if(graph.stance?graph.stance.accept(from):reached(from)){
      const route=[];
      let current=node;
      while(current.previous){route.push(current.point);current=current.previous;}
      return {route:route.reverse(),cost:node.cost,reason:null};
    }
    if(++expanded>walkingLimits.nodes)return {route:null,reason:'budget_exhausted'};
    if(node.length>=walkingRouteLimit){blocked.add('budget_exhausted');continue;}
    let reaches=false;
    /** @param {number} x @param {number} z @param {boolean} [terminal] */
    function visit(x,z,terminal=false){
      if(x===from.x&&z===from.z)return;
      const choices=graph.step(from,x,z);
      if(typeof choices==='string'){blocked.add(choices);return;}
      for(const step of Array.isArray(choices)?choices:[choices]){
        if(within&&!within(step.point)){blocked.add('out_of_bounds');continue;}
        if(!graph.stance&&reached(step.point))reaches=true;
        else if(terminal)continue;
        add(step.point,node.cost+step.cost,node);
      }
    }
    const x=Math.floor(from.x)+0.5,z=Math.floor(from.z)+0.5;
    const gap=Math.hypot(from.x-target.x,from.z-target.z),level=Math.abs(from.y-target.y)<=0.5;
    if(!graph.stance&&level&&gap<=Math.SQRT2&&!centered(target))visit(target.x,target.z,true);
    if(node.length===0)visit(x,z);
    visit(x+1,z);visit(x-1,z);visit(x,z+1);visit(x,z-1);
    visit(x+1,z+1);visit(x+1,z-1);visit(x-1,z+1);visit(x-1,z-1);
    if(!graph.stance&&!reaches&&level&&gap<=walkingStepLimit+distance){
      if(graph.finish){
        const end=graph.finish(from,target,distance);
        if(end&&reached(end.point))add(end.point,node.cost+end.cost,node);
      }else if(gap>distance){
        const ratio=distance/gap;
        visit(target.x+(from.x-target.x)*ratio,target.z+(from.z-target.z)*ratio,true);
      }
    }
  }
  for(const reason of /** @type {const} */(['budget_exhausted','not_loaded','not_synced','unsupported','obstructed','unsafe_ground','out_of_bounds'])){
    if(blocked.has(reason))return {route:null,reason};
  }
  return {route:null,reason:'obstructed'};
}
