import { blockObservationSchema } from './block-observation.js';
import { blockScanParameters, blockScanSchema } from './block-scan.js';

/** @typedef {import('./kernel.js').Position} Point */
/** @typedef {'full'|'topography'|'shelter_analysis'} Mode */
/** @typedef {Readonly<{x:number,z:number,groundY:number|null,blockLight:number|null,complete:boolean,
 * waterY?:number|null,roofY?:number|null,boundaryGap?:boolean|null,foundation?:readonly (boolean|null)[]}>} RegionColumn */
/** @typedef {Readonly<{x?:number,y?:number,z?:number,radius?:number,mode?:Mode,cursor?:string}>} RegionRequest */
/** @typedef {Readonly<{center:Point|null,dimension:string|null,radius:number,mode:Mode,
 * columns:readonly RegionColumn[],candidates:readonly Point[],
 * complete:boolean,reason:import('./block-observation.js').BlockObservationReason|null,nextCursor:string|null}>} RegionPage */
/** @typedef {Readonly<{read:(input:RegionRequest,signal:AbortSignal)=>Promise<RegionPage>,dispose:()=>void}>} RegionPort */

const {x,y,z,cursor}=blockScanParameters.properties;
const mode={type:'string',minLength:4,maxLength:16,enum:['full','topography','shelter_analysis']};
const radius={type:'integer',minimum:4,maximum:24};
export const regionFields={x,y,z,cursor,radius,mode};
export const regionCenter={x:['y','z'],y:['x'],z:['x']};

/** @param {RegionRequest} input */
export function validRegionCenter({x,y,z}){
  return (x===undefined)===(y===undefined)&&(x===undefined)===(z===undefined);
}

/** @type {Record<string,any>} */const page=blockScanSchema.properties;
/** @type {Record<string,any>} */const observed=blockObservationSchema.properties;
const height={...y,type:['integer','null']},optional={type:['boolean','null']},complete={type:'boolean'};
const column={type:'object',additionalProperties:false,minProperties:6,properties:{
  x:page.center.properties.x,z:page.center.properties.z,groundY:height,
  blockLight:{type:['integer','null'],minimum:0,maximum:15},complete,waterY:height,roofY:height,
  boundaryGap:optional,foundation:{type:'array',items:optional,minItems:6,maxItems:6}
}};
export const regionSchema={type:'object',additionalProperties:false,minProperties:9,properties:{
  center:{anyOf:[page.center,{const:null}]},dimension:page.dimension,radius,mode:{enum:mode.enum},complete,
  columns:{type:'array',maxItems:8,items:column},candidates:{type:'array',maxItems:16,items:page.center},
  nextCursor:page.nextCursor,reason:observed.reason
},if:{properties:{mode:{const:'full'}}},
then:{properties:{columns:{type:'array',items:{type:'object',minProperties:9}}}},
else:{if:{properties:{mode:{const:'topography'}}},
  then:{properties:{columns:{type:'array',items:{type:'object',properties:{roofY:false,foundation:false,boundaryGap:false}}}}},
  else:{properties:{columns:{type:'array',items:{type:'object',properties:{waterY:false},minProperties:8}},candidates:{const:[]}}}
}};

/** 校验每列在环形路线中的位置，不接受中途跳列或乱序拼页。
 * @param {number} dx @param {number} dz */
function ordinal(dx,dz){
  const r=Math.max(Math.abs(dx),Math.abs(dz));
  if(!r)return 0;
  const offset=dz===-r?dx+r:dx===r?3*r+dz:dz===r?5*r-dx:7*r-dz;
  return (2*r-1)**2+offset;
}

/** @param {RegionPage} page */
export function matchesRegion(page){
  const {center,mode,radius,columns,candidates,nextCursor,reason,complete}=page;
  if(!page.dimension)return !nextCursor&&!complete&&!columns.length&&!candidates.length&&
    (reason==='not_synced'||reason==='expired');
  if(!center||!columns.length||complete!==(nextCursor===null&&reason===null)||
    reason==='expired'||mode==='shelter_analysis'&&candidates.length)return false;
  const {x,y,z}=center;
  let index=-1;
  for(const row of columns){
    const dx=row.x-x,dz=row.z-z,r=Math.max(Math.abs(dx),Math.abs(dz)),i=ordinal(dx,dz);
    const {groundY,blockLight,waterY,roofY,boundaryGap,foundation}=row;
    if(!Number.isInteger(row.x)||!Number.isInteger(row.z)||r>radius||index>=0&&i!==index+1||index<0&&i%8!==0||!row.complete&&!reason||
      groundY===undefined||blockLight===undefined||row.complete===undefined||
      groundY===null&&blockLight!==null||groundY!==null&&(groundY<y-14||groundY>y+12||row.complete&&blockLight===null)||
      (waterY===undefined)!==(mode==='shelter_analysis')||waterY!=null&&(Math.abs(waterY-y)>14||
        groundY!==null&&waterY>=groundY&&waterY<=groundY+2||waterY===roofY))return false;
    index=i;
    if(mode==='topography'){
      if(roofY!==undefined||boundaryGap!==undefined||foundation!==undefined)return false;
    }else if(!foundation||roofY===undefined||boundaryGap===undefined||r<radius&&boundaryGap!==null||
      roofY!==null&&(groundY===null||roofY<groundY+3||roofY>y+14)||
      foundation.some((item,j)=>item!==null&&(groundY===null||groundY-j-1<y-14)))return false;
  }
  if(nextCursor!==null?columns.length!==8||index>=(radius*2+1)**2-1:index!==(radius*2+1)**2-1)return false;
  const sites=new Set();
  for(const position of candidates){
    const dx=position.x-x,dz=position.z-z;
    if(Math.max(Math.abs(dx),Math.abs(dz))>radius-2||Math.abs(position.y-y)>13)return false;
    let last=-1;
    for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++)last=Math.max(last,ordinal(dx+i,dz+j));
    if(last>index||last<=index-columns.length||columns.some(row=>
      Math.abs(position.x-row.x)<=2&&Math.abs(position.z-row.z)<=2&&
      (row.groundY===null||row.groundY+1!==position.y&&Math.abs(row.groundY+1-position.y)<3||
        Math.abs(row.groundY+1-y)>Math.abs(position.y-y)||
        Math.abs(row.groundY+1-y)===Math.abs(position.y-y)&&row.groundY+1>position.y||
        row.waterY!=null&&Math.abs(row.waterY-position.y)<=1)))return false;
    sites.add(dx+','+dz);
  }
  return sites.size===candidates.length;
}

/** @param {RegionPage} page @param {RegionRequest} request @param {string|null} dimension */
export function matchesRegionRequest(page,request,dimension){
  const {mode='full',radius=12,x,y,z,cursor}=request;
  return page.radius===radius&&page.mode===mode&&(!cursor||cursor!==page.nextCursor)&&
    (x===undefined||!!page.center&&page.center.x===x&&page.center.y===y&&page.center.z===z)&&
    (page.dimension===null||page.dimension===dimension&&!!page.center&&!!page.columns[0]&&
      (!!cursor!==(page.columns[0].x===page.center.x&&page.columns[0].z===page.center.z)));
}
