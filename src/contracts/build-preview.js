import { blockObservationSchema } from './block-observation.js';
import { blockScanParameters, blockScanSchema } from './block-scan.js';
import { isPlainFullBlock, isReferenceBlock, parseBlockState, placementCandidates } from './block-work.js';

/** @typedef {Readonly<import('./kernel.js').Position>} Point */
/** @typedef {Readonly<{radius?:number,maxVerticalDiff?:number,faceFilter?:'any'|'up'|'down'|'horizontal',
 * reachDistance?:number,requireReach?:boolean,requireVisibleReference?:boolean,avoidHazards?:boolean,
 * avoidEntities?:boolean,requireSafeSupport?:boolean,maxResults?:number,cursor?:string}>} BuildPreviewRequest */
/** @typedef {Readonly<{position:Point,reference:import('./block-scan.js').ObservedBlock,distance:number,score:number}>} Placement */
/** @typedef {Readonly<{center:Point|null,dimension:string|null,candidates:readonly Placement[],
 * nextCursor:string|null,complete:boolean,reason:import('./block-observation.js').BlockObservationReason|null}>} PlacementPage */
/** @typedef {Readonly<{read:(input:BuildPreviewRequest,signal:AbortSignal)=>PlacementPage,dispose:()=>void}>} PlacementPort */

const flag={type:'boolean'};
export const buildFields={
  radius:{type:'integer',minimum:0,maximum:128},maxVerticalDiff:{type:'integer',minimum:0,maximum:16},
  faceFilter:{type:'string',minLength:2,maxLength:10,enum:['any','up','down','horizontal']},
  reachDistance:{type:'number',minimum:0.5,maximum:32},requireReach:flag,requireVisibleReference:flag,
  avoidHazards:flag,avoidEntities:flag,requireSafeSupport:flag,
  maxResults:{type:'integer',minimum:1,maximum:100},cursor:blockScanParameters.properties.cursor
};

/** @type {Record<string,any>} */const page=blockScanSchema.properties;
/** @type {Record<string,any>} */const observed=blockObservationSchema.properties;
const candidate={type:'object',minProperties:4,additionalProperties:false,properties:{
  position:page.center,reference:page.blocks.items,distance:{type:'number',minimum:0},
  score:{type:'number',minimum:0,maximum:1}
}};
export const placementSchema={type:'object',additionalProperties:false,minProperties:6,properties:{
  center:{anyOf:[page.center,{const:null}]},dimension:page.dimension,complete:flag,
  reason:observed.reason,nextCursor:page.nextCursor,candidates:{type:'array',maxItems:8,items:candidate}
}};

const supports=new Set(['minecraft:grass_block','minecraft:sand','minecraft:gravel']);
/** 预览只把已知可作参考面的种类列为候选。容器、设施和未知几何不作自动支撑。
 * @param {import('./block-work.js').BlockStateFilter} state */
export function previewSupport({name,properties}){
  if(isReferenceBlock(name))return name==='minecraft:magma_block'?'unsafe':'solid';
  if(!name.startsWith('minecraft:'))return null;
  if(isPlainFullBlock(name)||supports.has(name)||name.endsWith('_slab')&&['top','bottom','double'].includes(properties.type))
    return name==='minecraft:crafting_table'?null:'solid';
  return null;
}

/** @param {PlacementPage} value */
export function matchesPlacementPage(value){
  const {dimension,center,reason,nextCursor,complete,candidates}=value;
  if(dimension===null)return center===null&&!complete&&nextCursor===null&&!candidates.length&&
    (reason==='not_synced'||reason==='expired');
  if(!center||reason==='expired'||complete&&(reason!==null||nextCursor!==null))return false;
  const seen=new Set();
  let previous=-1;
  for(const {position,reference,distance,score} of candidates){
    const {block,face,position:p}=reference,state=parseBlockState(block);
    if(!face||!state||!previewSupport(state)||distance<previous||distance>64+Math.sqrt(0.75)||score!==1/(1+distance))return false;
    const support=placementCandidates(position,face,false)[0]?.position;
    if(!support||support.x!==p.x||support.y!==p.y||support.z!==p.z)return false;
    const dx=position.x-center.x,dz=position.z-center.z;
    const minimum=Math.hypot(Math.max(0,Math.abs(dx)-0.5),Math.max(0,Math.abs(dz)-0.5));
    if(distance+1e-10<minimum||dx*dx+dz*dz>128*128||Math.abs(position.y-center.y)>16)return false;
    seen.add(position.x+','+position.y+','+position.z);
    previous=distance;
  }
  return seen.size===candidates.length;
}

/** @param {PlacementPage} value @param {BuildPreviewRequest} input @param {string|null} dimension */
export function matchesPlacementRequest(value,input,dimension){
  const {radius=8,maxVerticalDiff=8,maxResults=20,faceFilter='any',requireReach=true,
    reachDistance=4.5,requireSafeSupport=true,avoidEntities=true,cursor}=input;
  if(value.dimension===null)return !cursor;
  const center=value.center;
  if(dimension!==value.dimension||!center||value.candidates.length>maxResults||
    value.nextCursor&&(value.nextCursor===cursor||value.candidates.length>=maxResults))return false;
  if(!value.nextCursor&&!value.complete&&value.reason===null&&!cursor&&value.candidates.length<maxResults)return false;
  for(const {position,reference,distance} of value.candidates){
    const {face,block}=reference;
    const dx=position.x-center.x,dz=position.z-center.z;
    if(avoidEntities&&dx===0&&dz===0&&position.y===center.y||
      dx*dx+dz*dz>radius*radius||Math.abs(position.y-center.y)>maxVerticalDiff||
      requireReach&&distance>reachDistance||!face||faceFilter!=='any'&&
      (faceFilter==='horizontal'?face==='down'||face==='up':face!==faceFilter))return false;
    const state=parseBlockState(block);
    if(!state||requireSafeSupport&&previewSupport(state)!=='solid')return false;
  }
  return true;
}
