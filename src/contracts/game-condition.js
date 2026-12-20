import { blockStatePattern, parseBlockState, matchesBlockState } from './block-work.js';

const kinds=/** @type {const} */(['block_state','inventory_count','entity_visible','health','food','experience_level','day_time','rain']);
const comparisons=/** @type {const} */(['at_least','at_most','equal']);
/** @typedef {typeof kinds[number]} ConditionName */
/** @typedef {typeof comparisons[number]} Comparison */
/** @typedef {Readonly<({condition:'block_state',x:number,y:number,z:number,expectedState:string}|
 * {condition:'inventory_count',item:string,threshold:number,comparison?:Comparison}|
 * {condition:'entity_visible',entityRef:string}|
 * {condition:'health'|'food'|'experience_level',threshold:number,comparison?:Comparison}|
 * {condition:'day_time',fromTick:number,toTick:number}|{condition:'rain',raining:boolean})>} GameCondition */
/** @typedef {string|number|boolean|null} Reading */

const horizontal={type:'integer',minimum:-30000000,maximum:29999999};
const dayTick={type:'integer',minimum:0,maximum:23999};
const item={type:'string',minLength:1,maxLength:200,pattern:'^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$(?![\\s\\S])'};
const properties={
  condition:{type:'string',enum:kinds,minLength:4,maxLength:16},
  x:horizontal,y:{type:'integer',minimum:-2048,maximum:2047},z:horizontal,
  expectedState:{type:'string',minLength:1,maxLength:200,pattern:blockStatePattern},
  item,entityRef:{type:'string',minLength:1,maxLength:64},
  comparison:{type:'string',enum:comparisons,minLength:5,maxLength:8},
  threshold:{type:'number',minimum:0,maximum:2147483647},
  fromTick:dayTick,toTick:dayTick,raining:{type:'boolean'},timeoutMs:{type:'integer',minimum:2,maximum:120000}
};
export const conditionParameters={properties,required:['condition']};
const quantity={type:'integer',minimum:0,maximum:2147483647};
// 背包、快捷栏和副手合计 37 格。阈值和单格件数沿用有符号整数上限，读数按所有槽位求和。
const inventoryTotal={...quantity,maximum:37*quantity.maximum};
const fields={
  block_state:{x:true,y:true,z:true,expectedState:true},inventory_count:{item:true,threshold:quantity},
  entity_visible:{entityRef:true},health:{threshold:true},food:{threshold:{...quantity,maximum:20}},
  experience_level:{threshold:quantity},day_time:{fromTick:true,toTick:true},rain:{raining:true}
};
// 目录表单和执行入口共用各条件的必填字段。比较方式只用于数值阈值。
export const conditionBranches=kinds.map(condition=>{
  const required=fields[condition];
  return {properties:{intent:true,roleRef:true,condition:{const:condition},timeoutMs:true,...required,
    ...('threshold' in required?{comparison:true}:{})},required:Object.keys(required),additionalProperties:false};
});

/** 已核实通用字段类型后，排除不属于目标条件的参数和越界的阈值。
 * @param {Record<string,any>} input @returns {boolean} */
export function validCondition(input){
  const entry=conditionBranches.find(branch=>branch.properties.condition.const===input.condition);
  if(!entry||entry.required.some(key=>!Object.hasOwn(input,key))||
    Object.keys(input).some(key=>!Object.hasOwn(entry.properties,key)))return false;
  if(input.condition==='block_state')return !!parseBlockState(input.expectedState);
  if(input.condition==='food'&&input.threshold>20)return false;
  return input.threshold===undefined||input.condition==='health'||Number.isInteger(input.threshold);
}

/** @param {GameCondition} input @param {Reading} value */
export function conditionMet(input,value){
  if(value===null)return false;
  switch(input.condition){
    case 'rain':return input.raining===value;
    case 'entity_visible':return value===true;
    case 'block_state':{
      const filter=parseBlockState(input.expectedState),block=parseBlockState(value);
      return !!filter&&!!block&&matchesBlockState(filter,block);
    }
    case 'day_time':
      if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>=24000)return false;
      return input.fromTick<=input.toTick?value>=input.fromTick&&value<=input.toTick:
        value>=input.fromTick||value<=input.toTick;
    default:
      if(typeof value!=='number'||!Number.isFinite(value)||value<0||
        input.condition!=='health'&&!Number.isInteger(value)||input.condition==='food'&&value>20||
        input.condition==='inventory_count'&&value>inventoryTotal.maximum||
        input.condition==='experience_level'&&value>quantity.maximum)return false;
      return input.comparison==='equal'?value===input.threshold:
        input.comparison==='at_most'?value<=input.threshold:value>=input.threshold;
  }
}

// 直接等待、操作详情和控制回执使用同一份条件读数契约。
export const conditionDetailsSchema={
  type:'object',additionalProperties:false,minProperties:4,
  properties:{condition:{enum:kinds},waitedMs:{type:'integer',minimum:0,maximum:120000},
    conditionStatus:{enum:['met','expired','session_changed','interrupted','timed_out']},observed:{}},
  if:{properties:{conditionStatus:{const:'met'}}},
  then:{oneOf:[
    {properties:{condition:{const:'block_state'},observed:{type:'string',maxLength:properties.expectedState.maxLength,pattern:blockStatePattern}}},
    {properties:{condition:{const:'inventory_count'},observed:inventoryTotal}},
    {properties:{condition:{const:'experience_level'},observed:quantity}},
    {properties:{condition:{const:'food'},observed:fields.food.threshold}},
    {properties:{condition:{const:'health'},observed:{type:'number',minimum:0}}},
    {properties:{condition:{const:'day_time'},observed:dayTick}},
    {properties:{condition:{const:'entity_visible'},observed:{const:true}}},
    {properties:{condition:{const:'rain'},observed:{type:'boolean'}}}
  ]},
  else:{properties:{observed:{const:null}},if:{properties:{conditionStatus:{const:'expired'}}},
    then:{properties:{condition:{const:'entity_visible'}}}}
};
