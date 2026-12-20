import { blockScanContains, blockScanMatches, blockScanParameters, blockScanSchema, isBlockScanRequest } from './block-scan.js';
import { entityMatches, validEntity, entitiesParameters, entitiesSchema, observedEntitySchema, isEntitiesRequest } from './entity-observation.js';
import { blockObservationSchema } from './block-observation.js';

const blocks=blockScanParameters.properties,entities=entitiesParameters.properties;
export const resolutionFields=Object.freeze({
  x:blocks.x,y:blocks.y,z:blocks.z,block:blocks.names.items,species:entities.species,name:entities.name,
  radius:{type:'integer',minimum:0,maximum:entities.radius.maximum},nearest:{type:'boolean'}
});
export const resolutionSelector=[
  {properties:{block:true,species:false,name:false,x:true,y:true,z:true,radius:blocks.radius},required:['block','x','y','z']},
  {properties:{block:false,x:false,y:false,z:false,species:true,radius:entities.radius},required:['species']}
];

/** @typedef {import('./block-scan.js').BlockScanRequest|import('./entity-observation.js').EntitiesRequest} Scope */
/** @param {Record<string,any>} input @returns {Scope|null} */
export function resolutionScope(input){
  const {x,y,z,species,name,block,radius,nearest}=input;
  const limit=nearest?1:2;
  if(block!==undefined){
    if(species!==undefined||name!==undefined)return null;
    const scan={shape:'sphere',x,y,z,radius:radius??0,names:[block],limit};
    return isBlockScanRequest(scan)?scan:null;
  }
  if(x!==undefined||y!==undefined||z!==undefined||species===undefined)return null;
  const scan={shape:'sphere',species,radius:radius??8,...(name!==undefined?{name}:{}),limit};
  return isEntitiesRequest(scan)?scan:null;
}

/** @type {Record<string,any>} */const page=blockScanSchema.properties;
export const resolutionSchema={
  type:'object',additionalProperties:false,minProperties:6,properties:{
    resolution:{enum:['resolved','ambiguous','not_found','inconclusive']},
    dimension:page.dimension,center:entitiesSchema.properties.center,radius:resolutionFields.radius,
    reason:blockObservationSchema.properties.reason,
    candidates:{type:'array',maxItems:2,anyOf:[{items:page.blocks.items},{items:observedEntitySchema}]}
  }
};

/** @param {any} value */
export function matchesResolution(value){
  const {resolution,reason,candidates,dimension,center,radius}=value;
  if(candidates.length&&(!center||!dimension))return false;
  let previous=-1;
  for(const row of candidates){
    const {x,y,z}=row.position;
    const distance=(x-center.x)**2+(y-center.y)**2+(z-center.z)**2;
    if(distance>radius*radius||distance<previous)return false;
    if('entityRef' in row){
      if(radius===0||!validEntity(row))return false;
    }else if(radius>blocks.radius.maximum||![center.x,center.y,center.z].every(Number.isInteger))return false;
    previous=distance;
  }
  if(resolution==='inconclusive')return reason!==null&&candidates.length<=1;
  if(!center||!dimension||reason!==null)return false;
  if(resolution==='not_found')return candidates.length===0;
  if(resolution==='resolved')return candidates.length===1;
  if(resolution!=='ambiguous'||candidates.length!==2)return false;
  const [a,b]=candidates;
  if('entityRef' in a||'entityRef' in b)return !!a.entityRef&&!!b.entityRef&&a.entityRef!==b.entityRef;
  return a.position.x!==b.position.x||a.position.y!==b.position.y||a.position.z!==b.position.z;
}

/** 对应请求再次核验 Worker 返回的目标集合，不能借另一种筛选或发往其他角色的结果代答。
 * @param {any} value @param {Record<string,any>} args @param {string|null} dimension */
export function matchesResolutionRequest(value,args,dimension){
  const scope=resolutionScope(args);
  if(!scope||value.radius!==scope.radius||value.dimension!==null&&value.dimension!==dimension||
    args.nearest===true&&value.resolution==='ambiguous')return false;
  const {center}=value;
  if('x' in scope&&center&&(scope.x!==center.x||scope.y!==center.y||scope.z!==center.z))return false;
  for(const row of value.candidates){
    if('x' in scope){
      if(!('block' in row)||!blockScanContains(scope,row.position)||!blockScanMatches(scope,row.block))return false;
    }else if(!('entityRef' in row)||!entityMatches(scope,row))return false;
  }
  return true;
}
