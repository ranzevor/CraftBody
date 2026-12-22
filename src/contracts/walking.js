/** @typedef {Readonly<import('./kernel.js').Position>} Point */
/** @typedef {'water'|'water_only'|'wade'} WadingMode */
/** @typedef {'walk'|'rail'|'boat'|'horse'|'camel'|WadingMode} RouteMode */
/** @typedef {Readonly<{drag:number,acceleration:number,dryTicks:number,waterTicks:number,transitionTicks:number}>} WadingProfile */
/** @typedef {Readonly<{reason:WalkingReason|null,contact:boolean,upstreamYaw?:number}>} WadingStep */
const modes=Object.freeze(/** @type {const} */(['walk','water','water_only','wade','rail','boat','horse','camel']));
export const routeMode=Object.freeze({type:'string',minLength:4,maxLength:10,enum:modes});
/** @typedef {Readonly<Point & {distance?:number,mode?:RouteMode}>} WalkingTarget */
export const defaultWalkingDistance=0.2;

/** 矿车到站同时要求停在目标轨道格。水平容差不能将相邻的停车点认作本车站。
 * @param {Point} p @param {WalkingTarget} goal */
export function atRailStop(p,goal){
  return Math.floor(p.x)===Math.floor(goal.x)&&Math.floor(p.z)===Math.floor(goal.z)&&
    Math.floor(p.y)===goal.y&&Math.hypot(p.x-goal.x,p.z-goal.z)<=(goal.distance??defaultWalkingDistance);
}
/** 水面目标的高度取水源格层，水平距离从船底中心量起。
 * @param {Point} p @param {WalkingTarget} goal */
export function atBoatStop(p,goal){
  return Math.floor(p.y)===goal.y&&Math.hypot(p.x-goal.x,p.z-goal.z)<=(goal.distance??defaultWalkingDistance);
}
export const walkingStops=Object.freeze({
  gap:'连续位置采样中断，请站稳后重新查看路线。',
  noInput:'移动输入未生效，请检查角色的移动和视角控制。',
  noWrite:'这一步未能完整发往服务器，请先核对角色位置。',
  noSample:'新的脚位未通过移动采样，请先核对角色位置。',
  correction:'服务器已校正角色位置，请从新脚位重新查看路线。',
  pushed:'角色受到外力，请站稳后重新查看路线。',
  noGround:'脚下或附近地形未就绪，请等待区块加载后重试。',
  blocked:'下一步已不可通行，请重新查看路线。',
  stalled:'步行未持续前进，请检查周围障碍。'
});

/** 组合动作只接纳有明确游戏含义的步行结果。
 * @param {unknown} message */
export function walkingStop(message){
  for(const key of /** @type {(keyof typeof walkingStops)[]} */(Object.keys(walkingStops)))
    if(walkingStops[key]===message)return key;
  return null;
}
export const walkingReasons=Object.freeze(/** @type {const} */([
  'not_synced','expired','out_of_bounds','not_loaded','unsupported','unsafe_ground','obstructed','budget_exhausted'
]));
/** @typedef {typeof walkingReasons[number]} WalkingReason */
/** @typedef {Readonly<{axis:'x'|'z',sign:number,edge:number,radius:number,surface?:number}>} Upstream */
/** @typedef {Readonly<{yaw:number,bank:boolean,landed:boolean}>} StreamRetreat */
/** @typedef {Readonly<{yaw:number,forward:boolean,jump:boolean,returning:boolean,landed:boolean}>} BendStep */
/** @typedef {Readonly<{target:WalkingTarget&{mode:'water'|'water_only'},route:readonly Point[],surface?:number}>} WaterStage */
/** @typedef {Readonly<{route:readonly Point[],reason:null,surface?:number,upstream?:Upstream,bend?:true,stages?:readonly WaterStage[]}|{route:null,reason:WalkingReason,waterIssue?:'lowAir'|'breathingTime'}>} WalkingPlan */
/** @typedef {Readonly<({route:readonly Point[],reason:null}|{route:null,reason:WalkingReason}) &
 * {target:Point,distance:number,mode:RouteMode,terrainChanges:false,materials:readonly never[]}>} WalkingPreview */
/** @typedef {import('./kernel.js').WorldReadContext} ReadContext */
/** @typedef {Readonly<{route:readonly Point[],onGround?:boolean}>} SwimAscent */
/** 在同一父动作内选择脚位。within 约束整条路线，accept 只判断终点。
 * @typedef {Readonly<{range:number,accept:(point:Point)=>boolean,current:()=>boolean,within?:(point:Point)=>boolean}>} WalkingStance */
/** @typedef {Readonly<{
 * plan:(target:WalkingTarget,context:ReadContext,stance?:WalkingStance)=>WalkingPlan,
 * check:(next:Point,context:ReadContext)=>WalkingReason|null,
 * wadingStep?:(next:Point,context:ReadContext,mode:WadingMode,terminal?:boolean)=>WadingStep,
 * swimStep?:(next:Point,context:ReadContext,mode:WadingMode,level:number,terminal?:boolean,ascent?:SwimAscent)=>WalkingReason|null,
 * swimExit?:(context:ReadContext,route:readonly Point[])=>WalkingPlan,
 * swimBypass?:(context:ReadContext,route:readonly Point[],index:number,sent:Point)=>WalkingPlan,
 * bendStep?:(context:ReadContext,route:readonly Point[],sent:Point,returning:boolean)=>BendStep|null,
 * streamRetreat?:(context:ReadContext,route:readonly Point[],sent:Point)=>StreamRetreat|null,
 * advanceWaterStage?:(context:ReadContext,previous:WaterStage,next:WaterStage,position:Point)=>boolean,
 * arrived:(target:WalkingTarget,context:ReadContext,sent?:Point,level?:number)=>boolean
 * }>} WalkingPlanner */
export const walkingHeightTolerance=0.0001;
export const walkingStepLimit=1.75;
export const swimDepthLimit=6;
export const railMaxWidth=2;
export const horseTravel=Object.freeze({friction:Math.fround(0.6),range:12,ticks:120,descentTicks:5,landingDepth:2,width:1.396484375});

const horizontal=Object.freeze({type:'number',minimum:-30000000,maximum:30000000});
const vertical=Object.freeze({type:'number',minimum:-2048,maximum:2047.5,multipleOf:0.5});
const distance=Object.freeze({type:'number',minimum:0.1,maximum:8});
export const walkingParameters=Object.freeze({x:horizontal,y:vertical,z:horizontal,distance});

/** @param {unknown} value @returns {value is WalkingTarget} */
export function isWalkingTarget(value){
  if(value===null||typeof value!=='object'||Array.isArray(value))return false;
  if(Object.hasOwn(value,'mode')&&!modes.includes(Object.getOwnPropertyDescriptor(value,'mode')?.value))return false;
  for(const key of /** @type {const} */(['x','y','z','distance'])){
    if(key==='distance'&&!Object.hasOwn(value,key))continue;
    const n=Object.getOwnPropertyDescriptor(value,key)?.value;
    const {minimum,maximum}=walkingParameters[key];
    if(!Number.isFinite(n)||n<minimum||n>maximum||key==='y'&&!Number.isInteger(n*2))return false;
  }
  return true;
}

/** 按行进方向把一段起伏直道投影到递增的单轴。下落省略了空中帧，可能有多条候选台沿。
 * @param {readonly Point[]} route @param {'x'|'z'} axis @param {number} fromCenter @param {number} toCenter
 * @param {number} track */
function matchesGradeSpan(route,axis,fromCenter,toCenter,track){
  const start=route[0],end=route[route.length-1],side=axis==='x'?'z':'x';
  const sign=Math.sign(toCenter-fromCenter),half=horseTravel.width/2;
  if(!(Math.abs(toCenter-fromCenter)>=horseTravel.width))return false;
  const first=Math.ceil(Math.max(start[axis]*sign,fromCenter*sign)+half);
  const last=Math.floor(Math.min(end[axis]*sign,toCenter*sign)-half);
  if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||last-first>horseTravel.range)return false;
  /** @type {number[]} */let edges=[];
  /** @type {number[]} */const stops=[];
  let length=0;
  for(const [i,p] of route.entries()){
    if(!p||!Number.isInteger(p.y)||Math.abs(p[side]-track)>walkingHeightTolerance)return false;
    const before=route[i-1];if(!before)continue;
    const s=p[axis]*sign,from=before[axis]*sign,along=s-from,change=p.y-before.y;
    length+=Math.hypot(p.x-before.x,p.z-before.z);
    if(!(along>=0&&length<=horseTravel.range+walkingHeightTolerance))return false;
    if(change){
      if(Math.abs(change)!==1||!(along>0&&along<=(change>0?1:1+horseTravel.descentTicks)))return false;
      // 上行时前缘刚越过台沿。下行时从最后仍受支撑的蹄位滑出，再落到下层。
      const leading=change>0?Math.ceil(from+half-1e-7):Math.floor(from-half+1e-7)+1;
      const candidates=[];
      for(let edge=Math.max(first,leading);edge<=last;edge++){
        if(change>0?s+half<=edge+1e-7:s-half<edge-1e-7)break;
        // 虽然省略空中帧，最后的支撑点仍须在一刻内让马身后缘越过台沿。
        if(change<0&&edge+half-from>1+1e-7)break;
        if(!edges.length||edges.some(previous=>edge-previous>=horseTravel.landingDepth&&
          stops.some(at=>at>=previous+half&&at<=edge-half&&Math.abs(at-(previous+edge)/2)<=defaultWalkingDistance)))
          candidates.push(edge);
      }
      if(!candidates.length)return false;
      edges=candidates;stops.length=0;
    }
    stops.push(s);
  }
  return edges.length>0;
}

/** 转向或升降方向改变的路线保留起点和各段停点。按转轴拆分，各段至少有一条台沿。
 * @param {WalkingTarget} goal @param {readonly Point[]} route */
function matchesMarkedHorseRoute(goal,route){
  const start=route[0],end=route.at(-1),distance=goal.distance??defaultWalkingDistance;
  if(!start||!end||end.y!==goal.y||start.y===goal.y&&Math.hypot(start.x-goal.x,start.z-goal.z)<=distance)return false;
  /** @type {{axis:'x'|'z',index:number}[]} */const legs=[];
  let length=0;
  for(let i=1;i<route.length;i++){
    const p=route[i],before=route[i-1];
    if(!p||!Number.isInteger(p.y))return false;
    const dx=Math.abs(p.x-before.x),dz=Math.abs(p.z-before.z);
    length+=Math.hypot(dx,dz);
    if(!(length<=horseTravel.range+walkingHeightTolerance)||Math.min(dx,dz)>walkingHeightTolerance)return false;
    if(!dx&&!dz){
      if(p.y!==before.y)return false;
      continue;
    }
    const axis=dx>dz?'x':'z';
    if(legs.at(-1)?.axis!==axis){
      if(legs.length===3)return false;
      legs.push({axis,index:i-1});
    }
  }
  const tolerance=Math.min(distance,defaultWalkingDistance)+walkingHeightTolerance;
  let center=start,planned=0;
  for(const [i,{axis,index}] of legs.entries()){
    const side=axis==='x'?'z':'x',last=legs[i+1]?.index??route.length-1;
    const stop=route[last];
    // 双转角共用的横坐标或纵坐标由半格候选确定，其余各轴以请求圆心为准。
    const to=legs.length===3&&!i?Math.round(stop[axis]*2)/2:goal[axis];
    if(i<legs.length-1&&Math.abs(stop[axis]-to)>tolerance)return false;
    planned+=Math.abs(to-center[axis]);
    const track=legs.length===1?goal[side]:route[index][side];
    if(planned>horseTravel.range||!matchesGradeSpan(route.slice(index,last+1),axis,center[axis],to,track))return false;
    center={...center,[axis]:to};
  }
  return legs.length>0;
}

/** 单向升降的直线预览可以省略起点。转向或途中改变升降方向时使用完整的台沿校验。
 * @param {WalkingTarget} goal @param {readonly Point[]} route */
function matchesHorseRoute(goal,route){
  if(!route.length)return true;
  const first=route[0],level=first?.y;
  if(!Number.isInteger(level)||(Math.abs(level-goal.y)-1)*horseTravel.landingDepth>=horseTravel.range)return false;
  const direction=Math.sign(goal.y-level);
  if(route.some((p,i)=>i&&p?.y!==route[i-1]?.y&&Math.sign(p?.y-route[i-1]?.y)!==direction))
    return matchesMarkedHorseRoute(goal,route);
  /** @type {'x'|'z'|null} */let axis=null;
  let length=0,earliest=-Infinity,sign=0;
  for(const [i,p] of route.entries()){
    if(!p||!Number.isInteger(p.y))return false;
    const before=route[i-1];
    if(!before)continue;
    const dx=Math.abs(p.x-before.x),dz=Math.abs(p.z-before.z),step=Math.hypot(dx,dz);
    length+=step;
    if(!(length<=horseTravel.range+walkingHeightTolerance))return false;
    if(!direction||!step){
      if(p.y!==before.y)return false;
      continue;
    }
    if(Math.min(dx,dz)>walkingHeightTolerance)return false;
    const next=dx>dz?'x':'z';
    if(axis&&next!==axis)return matchesMarkedHorseRoute(goal,route);
    if(!axis){axis=next;sign=Math.sign(p[axis]-before[axis]);}
    const side=axis==='x'?'z':'x';
    if((p[axis]-before[axis])*sign<0||Math.abs(p[side]-first[side])>walkingHeightTolerance)return false;
    if(before.y===p.y)continue;
    earliest=Math.max(before[axis]*sign,earliest+horseTravel.landingDepth);
    if(p[axis]*sign+walkingHeightTolerance<earliest||
      p.y-before.y!==direction||step>(direction<0?1+horseTravel.descentTicks:1))return false;
  }
  if(!direction)return true;
  const side=axis==='x'?'z':'x';
  return route.every(p=>Math.abs(p[side]-goal[side])<=walkingHeightTolerance);
}

/** 路点之外还要核对发起查询时锁定的交通方式、目标坐标和容差。
 * @param {WalkingTarget} goal @param {WalkingPreview} preview */
export function matchesWalkingPreview(goal,preview){
  const mode=goal.mode??'walk',distance=goal.distance??defaultWalkingDistance;
  if(!preview?.target||preview.target.x!==goal.x||preview.target.y!==goal.y||preview.target.z!==goal.z||
    preview.distance!==distance||preview.mode!==mode)return false;
  const {route}=preview;
  if(route===null)return true;
  if(!Array.isArray(route)||mode!=='walk'&&!Number.isInteger(goal.y))return false;
  if((mode==='boat'||mode==='wade')&&route.some(point=>point?.y!==goal.y))return false;
  if((mode==='horse'||mode==='camel')&&!matchesHorseRoute(goal,route))return false;
  if(mode==='camel'&&route.some(point=>point?.y!==goal.y))return false;
  if((mode==='water'||mode==='water_only')&&route.length>1){
    const surface=route[0]?.y;
    if(!Number.isInteger(surface)||surface<goal.y||surface-goal.y>=swimDepthLimit||
      route.some((point,i)=>i<route.length-1&&point?.y!==surface))return false;
  }
  const last=route.at(-1);
  return !last||(mode!=='rail'||atRailStop(last,goal))&&Math.abs(last.y-goal.y)<=walkingHeightTolerance&&
    Math.hypot(last.x-goal.x,last.z-goal.z)<=distance;
}

export const walkingRouteLimit=64;
const point={type:'object',properties:{x:horizontal,y:vertical,z:horizontal},minProperties:3,additionalProperties:false};
export const walkingPreviewSchema={
  type:'object',minProperties:7,additionalProperties:false,
  properties:{target:point,distance,mode:{enum:modes},terrainChanges:{const:false},materials:{const:[]},
    route:{type:['array','null'],items:point,maxItems:walkingRouteLimit},reason:{enum:[...walkingReasons,null]}},
  if:{properties:{reason:{const:null}}},then:{properties:{route:{type:'array'}}},else:{properties:{route:{const:null}}}
};
