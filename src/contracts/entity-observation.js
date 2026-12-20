import { resourceLocation } from './resource-location.js';
import { isMinecartType } from './entity-client.js';

const shapes=/** @type {const} */(['sphere','box','cylinder']);
const categories=/** @type {const} */(['player','mob','vehicle','decoration','item','experience']);
const reasons=/** @type {const} */(['not_loaded','not_synced','unsupported','out_of_bounds','truncated','expired']);
/** @typedef {import('./kernel.js').Position} Position */
/** @typedef {typeof categories[number]} EntityCategory */
/** @typedef {typeof reasons[number]} EntityScanReason */
/** @typedef {Readonly<{shape:typeof shapes[number],radius:number,verticalRadius?:number,category?:EntityCategory,
 * species?:string,name?:string,limit?:number,cursor?:string}>} EntitiesRequest */
/** @typedef {Readonly<{entityRef:string,category:EntityCategory,species:string,name:string|null,item:string|null,position:Position}>} ObservedEntity */
/** @typedef {Readonly<{dimension:string|null,status:'observed'|'expired'|'not_visible'|'inconclusive',entity:ObservedEntity|null}>} EntityResult */
/** @typedef {Readonly<{center:Position|null,dimension:string|null,shape:EntitiesRequest['shape'],radius:number,
 * verticalRadius:number,status:'found'|'not_found'|'inconclusive',entities:readonly ObservedEntity[],nextCursor:string|null,
 * coverage:Readonly<{strategy:'direct_line_of_sight',complete:boolean,truncated:boolean,reasons:readonly EntityScanReason[]}>}>} EntitiesResult */
/** @typedef {Readonly<{list:(request:EntitiesRequest,signal:AbortSignal,origin?:'eye'|'feet')=>EntitiesResult,
 * read:(entityRef:string,signal:AbortSignal)=>EntityResult,
 * resolveVisible?:(entityRef:string,signal:AbortSignal)=>import('./mount.js').MountTarget|null,
 * dispose:()=>void}>} EntityObservationPort */

export class EntityObservationError extends Error {
  /** @param {'invalidCursor'|'cursorExpired'|'invalidParameters'|'cancelled'} code */
  constructor(code){
    super(code==='invalidCursor'?'请使用本角色、原范围和原筛选条件对应的实体游标。':
      code==='cursorExpired'?'实体观察范围或可见状态已改变，请重新查询。':
      code==='cancelled'?'实体查询已取消。':'请核对实体范围、筛选条件或实体引用。');
    this.name='EntityObservationError';this.code=code;
  }
}

const reference={type:'string',minLength:1,maxLength:64};
const shape={type:'string',minLength:3,maxLength:8,enum:shapes};
const radius={type:'integer',minimum:1,maximum:32},verticalRadius={...radius,minimum:0};
const category={type:'string',minLength:3,maxLength:10,enum:categories};
const speciesId=/^(minecraft:)?[a-z0-9_./-]+$(?![\s\S])/;
const nameText=/^[^\x00-\x1f\x7f-\x9f§]+$(?![\s\S])/u;
const name={...reference,pattern:nameText.source},species={...reference,pattern:speciesId.source};
const limit={type:'integer',minimum:1,maximum:16};
export const entityParameters={properties:{entityRef:reference},required:['entityRef']};
export const entitiesParameters={
  properties:{shape,radius,verticalRadius,category,species,name,limit,cursor:reference},required:['shape','radius'],
  allOf:[{if:{properties:{shape:{const:'sphere'}}},then:{properties:{verticalRadius:false}},
    else:{properties:{verticalRadius},required:['verticalRadius']}}]
};

/** @param {unknown} input @returns {input is EntitiesRequest} */
export function isEntitiesRequest(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return false;
  const prototype=Object.getPrototypeOf(input);
  if(prototype!==Object.prototype&&prototype!==null)return false;
  for(const key of Reflect.ownKeys(input)){
    if(typeof key!=='string'||!Object.hasOwn(entitiesParameters.properties,key))return false;
    const field=Object.getOwnPropertyDescriptor(input,key);
    if(!field?.enumerable||!Object.hasOwn(field,'value'))return false;
    const rule=/** @type {Record<string,any>} */(entitiesParameters.properties)[key],value=field.value;
    if(rule.type==='integer'){
      if(!Number.isInteger(value)||value<rule.minimum||value>rule.maximum)return false;
    }else if(typeof value!=='string'||value.length>rule.maxLength*2||[...value].length<rule.minLength||
      [...value].length>rule.maxLength||rule.enum&&!rule.enum.includes(value)||rule.pattern&&!new RegExp(rule.pattern,'u').test(value))return false;
  }
  return Object.hasOwn(input,'shape')&&Object.hasOwn(input,'radius')&&
    (Reflect.get(input,'shape')==='sphere')!==Object.hasOwn(input,'verticalRadius');
}

/** 范围以角色眼位为中心，使用实体位置，不把放大后的选取包围盒当作实体位置。
 * @param {EntitiesRequest} request @param {Position} center @param {Position} position */
export function entityInRange(request,center,position){
  const dx=position.x-center.x,dy=position.y-center.y,dz=position.z-center.z,r=request.radius;
  if(![dx,dy,dz].every(Number.isFinite))return false;
  if(request.shape==='sphere')return dx*dx+dy*dy+dz*dz<=r*r;
  if(request.verticalRadius===undefined||Math.abs(dy)>request.verticalRadius)return false;
  return request.shape==='box'?Math.max(Math.abs(dx),Math.abs(dz))<=r:request.shape==='cylinder'&&dx*dx+dz*dz<=r*r;
}

/** @param {EntitiesRequest} request @param {Omit<ObservedEntity,'entityRef'>} row */
export function entityMatches(request,row){
  return (request.category===undefined||request.category===row.category)&&
    (request.species===undefined||resourceLocation(request.species)===row.species)&&
    (request.name===undefined||request.name===row.name);
}

/** 观察类别与可上车的种类分别判断。
 * @param {string} species */
export function isObservedVehicle(species){
  return species==='minecraft:boat'||species==='minecraft:chest_boat'||isMinecartType(species);
}

/** @param {ObservedEntity} row */
export function validEntity(row){
  if(!row?.position||typeof row.species!=='string'||!row.entityRef)return false;
  if(row.category==='item')return row.species==='minecraft:item'&&typeof row.item==='string'&&row.item!=='minecraft:air';
  return row.item===null&&row.species!=='minecraft:item'&&
    (row.category==='player')===(row.species==='minecraft:player')&&
    (row.category==='experience')===(row.species==='minecraft:experience_orb')&&
    (row.category==='decoration')===['minecraft:armor_stand','minecraft:item_frame','minecraft:glow_item_frame'].includes(row.species)&&
    (row.category==='vehicle')===isObservedVehicle(row.species);
}

/** @param {Record<string,unknown>} properties */
const record=properties=>({type:'object',properties,minProperties:Object.keys(properties).length,additionalProperties:false});
const coordinate={type:'number'},position=record({x:coordinate,y:coordinate,z:coordinate});
const dimension={type:['string','null'],minLength:1,maxLength:200};
const id={type:'string',minLength:1,maxLength:64,pattern:'^minecraft:[a-z0-9_./-]+$'};
export const observedEntitySchema=record({entityRef:reference,category:{enum:categories},species:id,
  name:{...name,type:['string','null']},item:{...id,type:['string','null']},position});
const absent={const:null};
export const entitySchema={
  ...record({dimension,status:{enum:['observed','expired','not_visible','inconclusive']},entity:{anyOf:[observedEntitySchema,absent]}}),
  if:{properties:{status:{const:'observed'}}},then:{properties:{entity:{type:'object'},dimension:{type:'string'}}},
  else:{properties:{entity:absent}}
};
export const entitiesSchema={
  ...record({center:{anyOf:[position,absent]},dimension,shape:{enum:shapes},radius,verticalRadius,
    status:{enum:['found','not_found','inconclusive']},entities:{type:'array',items:observedEntitySchema,maxItems:limit.maximum},
    nextCursor:{...reference,type:['string','null']},coverage:record({
      strategy:{const:'direct_line_of_sight'},complete:{type:'boolean'},truncated:{type:'boolean'},
      reasons:{type:'array',uniqueItems:true,items:{enum:reasons},maxItems:reasons.length}
    })}),
  allOf:[
    {if:{properties:{status:{const:'found'}}},then:{properties:{center:{type:'object'},dimension:{type:'string'}}},
      else:{properties:{entities:{type:'array',maxItems:0}}}},
    {if:{properties:{status:{const:'not_found'}}},then:{properties:{coverage:{type:'object',properties:{complete:{const:true}}}}}},
    {if:{properties:{nextCursor:{type:'string'}}},then:{properties:{coverage:{type:'object',properties:{complete:{const:false},truncated:{const:true}}}}},
      else:{properties:{coverage:{type:'object',properties:{truncated:{const:false}}}}}}
  ]
};
