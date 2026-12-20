import { blockObservationSchema } from './block-observation.js';
import { parseBlockState } from './block-work.js';

const shapes=/** @type {const} */(['sphere','box','cylinder']);
/** @typedef {import('./block-observation.js').BlockObservation} Block */
/** @typedef {import('./block-observation.js').BlockObservationReason|'truncated'} ScanReason */
/** @typedef {Readonly<{x:number,y:number,z:number,shape:typeof shapes[number],radius:number,verticalRadius?:number,
 * names?:readonly string[],keyword?:string,limit?:number,cursor?:string}>} BlockScanRequest */
/** @typedef {Readonly<{position:Block['position'],block:string,face:Block['face']}>} ObservedBlock */
/** @typedef {Readonly<{center:Block['position'],shape:BlockScanRequest['shape'],radius:number,verticalRadius:number,
 * dimension:string|null,blocks:readonly ObservedBlock[],status:'found'|'not_found'|'inconclusive',nextCursor:string|null,
 * coverage:Readonly<{strategy:'direct_line_of_sight',complete:boolean,truncated:boolean,reasons:readonly ScanReason[]}>}>} BlockScanResult */
/** @typedef {Readonly<{read:(input:BlockScanRequest,signal:AbortSignal)=>BlockScanResult,dispose:()=>void}>} BlockScanPort */

export class BlockScanError extends Error {
  /** @param {'invalidCursor'|'cursorExpired'|'invalidParameters'|'cancelled'} code */
  constructor(code){
    super(code==='invalidCursor'?'请使用本角色和原查询条件对应的续查游标。':
      code==='cursorExpired'?'观察范围或视点已经变化，请从第一页重新查询。':
      code==='cancelled'?'方块查询已取消。':'请核对扫描形状、半径和方块筛选条件。');
    this.name='BlockScanError';this.code=code;
  }
}

const id=/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$(?![\s\S])/;
const fragment=/^[a-z0-9_./-]+$(?![\s\S])/;
const horizontal={type:'integer',minimum:-30000000,maximum:29999999};
const height={type:'integer',minimum:-2048,maximum:2047};
const shape={type:'string',minLength:3,maxLength:8,enum:shapes},radius={type:'integer',minimum:0,maximum:4};
const cursor={type:'string',minLength:1,maxLength:64};
const limit={type:'integer',minimum:1,maximum:16};
const names={type:'array',minItems:1,maxItems:16,uniqueItems:true,items:{type:'string',minLength:1,maxLength:200,pattern:id.source}};
const keyword={type:'string',minLength:1,maxLength:64,pattern:fragment.source};
export const blockScanParameters={
  properties:{x:horizontal,y:height,z:horizontal,shape,radius,verticalRadius:radius,names,keyword,limit,cursor},
  required:['x','y','z','shape','radius'],
  allOf:[
    {if:{properties:{shape:{const:'sphere'}}},then:{properties:{verticalRadius:false}},
      else:{properties:{verticalRadius:radius},required:['verticalRadius']}},
    {not:{properties:{names:{},keyword:{}},required:['names','keyword']}}
  ]
};

/** @param {string} value */
export function scanName(value){return value.includes(':')?value:'minecraft:'+value;}

/** @param {BlockScanRequest} input @param {Block['position']} position */
export function blockScanContains(input,position){
  const dx=position.x-input.x,dy=position.y-input.y,dz=position.z-input.z;
  if(![dx,dy,dz].every(Number.isInteger))return false;
  const r=input.radius;
  if(input.shape==='sphere')return dx*dx+dy*dy+dz*dz<=r*r;
  if(input.verticalRadius===undefined||Math.abs(dy)>input.verticalRadius)return false;
  return input.shape==='cylinder'?dx*dx+dz*dz<=r*r:input.shape==='box'&&Math.abs(dx)<=r&&Math.abs(dz)<=r;
}

const air=new Set(['minecraft:air','minecraft:cave_air','minecraft:void_air']);
/** @param {BlockScanRequest} input @param {string} name */
export function blockScanMatchesId(input,name){
  if(input.names)return input.names.some(id=>scanName(id)===name);
  if(input.keyword)return name.slice(name.indexOf(':')+1).includes(input.keyword);
  return !air.has(name);
}
/** @param {BlockScanRequest} input @param {string} block */
export function blockScanMatches(input,block){
  const value=parseBlockState(block);
  return !!value&&blockScanMatchesId(input,value.name);
}

/** @param {unknown} input @returns {input is BlockScanRequest} */
export function isBlockScanRequest(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return false;
  const prototype=Object.getPrototypeOf(input);
  if(prototype!==Object.prototype&&prototype!==null)return false;
  for(const field of Reflect.ownKeys(input)){
    const descriptor=Object.getOwnPropertyDescriptor(input,field);
    if(!Object.hasOwn(blockScanParameters.properties,field)||!descriptor?.enumerable||!Object.hasOwn(descriptor,'value'))return false;
  }
  const value=/** @type {BlockScanRequest} */(input);
  if(!shapes.includes(value.shape))return false;
  for(const key of /** @type {const} */(['x','y','z','radius','verticalRadius','limit'])){
    if(key==='verticalRadius'&&value.shape==='sphere'){
      if(Object.hasOwn(value,key))return false;
      continue;
    }
    if(key==='limit'&&!Object.hasOwn(value,key))continue;
    const bound=blockScanParameters.properties[key],n=value[key];
    if(typeof n!=='number'||!Number.isInteger(n)||n<bound.minimum||n>bound.maximum)return false;
  }
  if(Object.hasOwn(value,'names')){
    const a=value.names;
    if(!Array.isArray(a)||a.length<1||a.length>names.maxItems||Object.hasOwn(value,'keyword'))return false;
    const unique=new Set();
    for(const name of a){
      if(typeof name!=='string'||name.length>names.items.maxLength||!id.test(name))return false;
      unique.add(scanName(name));
    }
    if(unique.size!==a.length)return false;
  }
  if(Object.hasOwn(value,'keyword')&&(typeof value.keyword!=='string'||value.keyword.length>keyword.maxLength||!fragment.test(value.keyword)))return false;
  return !Object.hasOwn(value,'cursor')||typeof value.cursor==='string'&&value.cursor.length>=1&&value.cursor.length<=cursor.maxLength;
}

/** @param {Record<string,unknown>} properties */
const record=properties=>({type:'object',properties,minProperties:Object.keys(properties).length,additionalProperties:false});
const {position,dimension,block,face}=blockObservationSchema.properties;
export const blockScanSchema={
  ...record({
    center:position,dimension,shape,radius,verticalRadius:radius,
    blocks:{type:'array',maxItems:limit.maximum,items:record({position,block:{.../** @type {object} */(block),type:'string'},face})},
    status:{enum:['found','not_found','inconclusive']},nextCursor:{...cursor,type:['string','null']},
    coverage:record({strategy:{const:'direct_line_of_sight'},complete:{type:'boolean'},truncated:{type:'boolean'},
      reasons:{type:'array',uniqueItems:true,maxItems:8,items:{enum:['not_loaded','not_visible','not_synced','out_of_bounds','out_of_range','unsupported','expired','truncated']}}})
  }),
  allOf:[
    {if:{properties:{nextCursor:{type:'string'}}},then:{properties:{coverage:{type:'object',properties:{complete:{const:false},truncated:{const:true}}}}},
      else:{properties:{coverage:{type:'object',properties:{truncated:{const:false}}}}}},
    {if:{properties:{status:{const:'not_found'}}},then:{properties:{coverage:{type:'object',properties:{complete:{const:true}}}}}},
    {if:{properties:{status:{const:'found'}}},else:{properties:{blocks:{type:'array',maxItems:0}}}}
  ]
};
