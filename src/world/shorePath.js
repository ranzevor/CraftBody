import { walkingParameters } from '../contracts/walking.js';
import { searchWalkingPath } from './walkingPath.js';
import { WalkingStopped } from './walkingSurface.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../contracts/walking.js').WaterStage} Stage */
/** @typedef {import('./walkingPath.js').Edge} Edge */
/** @typedef {import('../contracts/walking.js').WalkingReason} Reason */
/** @typedef {ReturnType<typeof import('./walkingSurface.js').createWalkingSurface>} Shore */
/** @typedef {ReturnType<typeof import('./swimPath.js').swimSurface>} Swimming */

/** 此格的另一种通行方式可独立满足净空和支撑要求。世界已改变、超时或超出搜索预算时整次搜索都要停止。
 * @param {()=>Edge|Reason} read @returns {Edge|Reason} */
function edge(read){
  try{return read();}
  catch(error){
    if(error instanceof WalkingStopped&&['not_loaded','not_synced','out_of_bounds'].includes(error.reason))return error.reason;
    throw error;
  }
}

/** 在同一水平面上比较步行、涉水和游泳。切换点须同时满足前后两段的通行条件。
 * @param {Point} start @param {Target} target @param {number} level
 * @param {{graph:Shore,lowerBound:number}} shore @param {Swimming} water
 * @param {number} waterTicks @param {number} settleTicks @param {()=>void} check
 * @returns {{path:import('../contracts/walking.js').WalkingPlan,stages?:readonly Stage[],cost?:number,ground?:boolean}} */
export function shorePath(start,target,level,shore,water,waterTicks,settleTicks,check){
  const origin={...start,y:level},goal={...target,y:level};
  const {graph}=shore;
  /** @type {WeakSet<Point>} */const swimming=new WeakSet();
  /** @param {Point} from @param {Edge} step @param {boolean} swim */
  function mark(from,step,swim){
    if(swim)swimming.add(step.point);
    const changed=from!==origin&&swimming.has(from)!==swim;
    return changed?{...step,cost:step.cost+settleTicks}:step;
  }
  const result=searchWalkingPath({start:origin,check,costPerBlock:Math.min(shore.lowerBound,waterTicks),
    variant:p=>swimming.has(p)?'swim':'walk',
    permitsEnd:p=>swimming.has(p)||p===origin?water.permitsEnd(p):target.y===level&&graph.permitsEnd(p),
    step(from,x,z){
      // 水底起步先上浮，不能把在水面的投影当作已着地的脚位。
      const walk=from===origin&&start.y!==level?'unsafe_ground':edge(()=>graph.step(from,x,z));
      const afloat=edge(()=>water.step(from,x,z));
      if(typeof walk==='string')return typeof afloat==='string'?walk==='unsafe_ground'?afloat:walk:mark(from,afloat,true);
      if(typeof afloat==='string')return mark(from,walk,false);
      return [mark(from,walk,false),mark(from,afloat,true)];
    },
    finish(from,end,distance){
      if(target.y===level&&(from!==origin||start.y===level)){
        const walk=graph.finish(from,end,distance);
        if(walk)return mark(from,walk,false);
      }
      const gap=Math.hypot(from.x-end.x,from.z-end.z);
      if(gap<=distance)return null;
      const step=edge(()=>water.step(from,end.x+(from.x-end.x)*distance/gap,end.z+(from.z-end.z)*distance/gap));
      return typeof step==='string'?null:mark(from,step,true);
    }},goal);
  if(!result.route)return {path:result};
  /** @type {{swim:boolean,points:Point[]}[]} */const groups=[];
  for(const point of result.route){
    const swim=swimming.has(point);
    if(groups.at(-1)?.swim!==swim)groups.push({swim,points:[]});
    groups[groups.length-1].points.push(Object.freeze(point));
  }
  const path={route:Object.freeze(result.route),reason:null};
  if(groups.length<2)return {path,ground:groups[0]?.swim===false,cost:result.cost};
  /** @type {Stage[]} */const stages=[];
  for(const [index,group] of groups.entries()){
    const final=index===groups.length-1,segment=group.points;
    const last=segment[segment.length-1];
    if(final)segment[segment.length-1]=Object.freeze({...last,y:target.y});
    const mode=group.swim||target.mode==='water_only'?/** @type {const} */('water_only'):/** @type {const} */('water');
    const end=final?{...target,mode}:{...last,distance:walkingParameters.distance.minimum,mode};
    stages.push(Object.freeze({target:Object.freeze(end),route:Object.freeze(segment),...(group.swim?{surface:level}:{})}));
  }
  return {path,stages:Object.freeze(stages),cost:result.cost};
}
