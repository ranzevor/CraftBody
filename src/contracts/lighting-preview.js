import { blockScanParameters, blockScanSchema } from './block-scan.js';
import { blockObservationSchema } from './block-observation.js';

/** @typedef {import('./kernel.js').Position} Point */
/** @typedef {Readonly<{radius?:number,minDistanceBetweenTorches?:number,cursor?:string}>} LightingRequest */
/** @typedef {Readonly<{y:number,blockLight:number|null,canPlace:boolean|null,selected:boolean}>} LightingSurface */
/** @typedef {Readonly<{x:number,z:number,complete:boolean,surfaces:readonly LightingSurface[]}>} LightingColumn */
/** @typedef {Readonly<{center:Point|null,dimension:string|null,radius:number,complete:boolean,
 * reason:import('./block-observation.js').BlockObservationReason|null,nextCursor:string|null,
 * columns:readonly LightingColumn[],estimatedTorches:number}>} LightingPage */
/** @typedef {Readonly<{read:(input:LightingRequest,signal:AbortSignal)=>Promise<LightingPage>,dispose:()=>void}>} LightingPort */

const radius={type:'integer',minimum:3,maximum:24};
export const lightingFields={radius,minDistanceBetweenTorches:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},
  cursor:blockScanParameters.properties.cursor};
/** @type {Record<string,any>} */const page=blockScanSchema.properties;
/** @type {Record<string,any>} */const observed=blockObservationSchema.properties;
const complete={type:'boolean'},point=page.center.properties;
/** @param {Record<string,any>} properties */
const record=properties=>({type:'object',additionalProperties:false,minProperties:Object.keys(properties).length,properties});
const surface=record({y:point.y,blockLight:{type:['integer','null'],minimum:0,maximum:15},
  canPlace:{type:['boolean','null']},selected:complete});
const column=record({x:point.x,z:point.z,complete,surfaces:{type:'array',items:surface,maxItems:5}});
export const lightingSchema=record({center:{anyOf:[page.center,{const:null}]},dimension:page.dimension,radius,complete,
  reason:observed.reason,nextCursor:page.nextCursor,columns:{type:'array',items:column,maxItems:8},
  estimatedTorches:{type:'integer',minimum:0,maximum:8965}});

/** 按水平距离由近及远，同距按 Z、X 排列。圆外的格子不参与读取。
 * @param {Point} center @param {number} radius */
export function lightingColumns(center,radius){
  const points=[];
  for(let dz=-radius;dz<=radius;dz++)for(let dx=-radius;dx<=radius;dx++){
    const distance=dx*dx+dz*dz;
    if(distance<=radius*radius)points.push({x:center.x+dx,z:center.z+dz,distance});
  }
  return points.sort((a,b)=>a.distance-b.distance);
}

/** 一列按脚位高度差排序，同距先低后高。每个表面要有一格支撑及两格净空。
 * @param {LightingPage} result */
export function matchesLighting(result){
  const {center,dimension,radius,complete,columns,estimatedTorches,nextCursor,reason}=result;
  if(!dimension)return !nextCursor&&!complete&&!columns.length&&estimatedTorches===0&&
    (reason==='not_synced'||reason==='expired');
  if(!center||!columns.length||complete!==(nextCursor===null&&reason===null)||
    reason==='expired'||nextCursor&&columns.length!==8)return false;
  const {y}=center,route=lightingColumns(center,radius);
  let index=route.findIndex(p=>p.x===columns[0].x&&p.z===columns[0].z),count=0;
  if(index<0||index%8!==0||columns.length!==Math.min(8,route.length-index)||
    (nextCursor===null)!==(index+columns.length===route.length))return false;
  for(const column of columns){
    const current=route[index++];
    if(current.x!==column.x||current.z!==column.z||!column.complete&&!reason)return false;
    /** @type {number[]} */const levels=[];
    let order=-1;
    for(const {y:feet,blockLight,canPlace,selected} of column.surfaces){
      const offset=feet-y,index=Math.abs(offset)*2-(offset<0?1:0);
      if(canPlace===true&&column.x===center.x&&column.z===center.z&&offset===0||
        Math.abs(offset)>6||index<=order||levels.some(other=>Math.abs(other-feet)<3)||
        (blockLight===null||canPlace===null)&&column.complete||selected&&(blockLight!==0||!canPlace))return false;
      levels.push(feet);order=index;
      if(selected)count++;
    }
  }
  return count<=estimatedTorches&&estimatedTorches<=count+5*(index-columns.length);
}

/** @param {LightingPage} page @param {LightingRequest} request @param {string|null} dimension */
export function matchesLightingRequest(page,request,dimension){
  const {cursor,radius=8,minDistanceBetweenTorches:spacing=5}=request;
  if(radius!==page.radius||cursor&&page.nextCursor===cursor)return false;
  if(page.dimension===null)return !cursor;
  if(!page.center||page.dimension!==dimension||!page.columns.length)return false;
  const start=page.columns[0];
  if(!!cursor===(start.x===page.center.x&&start.z===page.center.z))return false;
  /** @type {Point[]} */const placements=[];
  for(const {x,z,surfaces} of page.columns)for(const {y,selected,blockLight,canPlace} of surfaces){
    const close=placements.some(other=>(x-other.x)**2+(y-other.y)**2+(z-other.z)**2<spacing**2);
    if(selected){
      if(close)return false;
      placements.push({x,y,z});
    }else if(blockLight===0&&canPlace===true&&!close&&(!cursor||spacing===1))return false;
  }
  return cursor?placements.length<=page.estimatedTorches:placements.length===page.estimatedTorches;
}
