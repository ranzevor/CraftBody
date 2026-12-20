import { resourceLocation } from './resource-location.js';

/** 下标对应 query_rules.recipes 返回的 ingredients，包含有形配方的空位。
 * @typedef {Readonly<Record<string,Readonly<{item?:string,likeSlot?:number}>>>} CraftMaterials */
/** @typedef {Readonly<Partial<Record<number,string>>>} CraftSampleItems */

const item={type:'string',minLength:1,maxLength:200,pattern:'^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$'};
export const craftMaterialsSchema={
  type:'object',minProperties:1,maxProperties:9,propertyNames:{pattern:'^[0-8]$'},
  additionalProperties:{type:'object',minProperties:1,additionalProperties:false,
    properties:{item,likeSlot:{type:'integer',minimum:9,maximum:44}}}
};

const itemName=new RegExp(item.pattern,'u');
/** @param {unknown} input @returns {input is CraftMaterials} */
export function validCraftMaterials(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return false;
  const entries=Object.entries(input);
  if(!entries.length||entries.length>9)return false;
  for(const [index,row] of entries){
    if(!/^[0-8]$/.test(index)||!row||typeof row!=='object'||Array.isArray(row))return false;
    const keys=Object.keys(row);
    if(!keys.length||keys.some(key=>key!=='item'&&key!=='likeSlot'))return false;
    if(Object.hasOwn(row,'item')&&(typeof row.item!=='string'||row.item.length>item.maxLength||!itemName.test(row.item)))return false;
    if(Object.hasOwn(row,'likeSlot')&&(!Number.isInteger(row.likeSlot)||row.likeSlot<9||row.likeSlot>44))return false;
  }
  return true;
}

/** 每一批须实际消耗每个受限位置的材料。仅指定样本时也按受理时的物品计数。
 * @param {CraftMaterials} materials @param {number} batches @param {readonly Readonly<{item:string,count:number}>[]} consumed
 * @param {CraftSampleItems|null} [sampleItems] */
export function matchesCraftMaterials(materials,batches,consumed,sampleItems=null){
  if(batches===0)return consumed.length===0;
  /** @type {Map<string,number>} */const quantities=new Map();
  for(const {item,likeSlot} of Object.values(materials)){
    const sample=likeSlot===undefined?undefined:sampleItems?.[likeSlot];
    const id=item===undefined?sample:resourceLocation(item);
    if(!id||likeSlot!==undefined&&id!==sample)return false;
    quantities.set(id,(quantities.get(id)??0)+batches);
  }
  for(const [id,n] of quantities){
    if(n>0&&(consumed.find(row=>row.item===id)?.count??0)<n)return false;
  }
  return true;
}
