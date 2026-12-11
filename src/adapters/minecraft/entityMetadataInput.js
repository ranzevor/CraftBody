import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { readDataRecord } from '../../contracts/data-record.js';
import { snapshotNbtData } from '../../contracts/nbt-data.js';
import { createComponentDecodeBudget,componentDecodeWorkBudget } from './componentDecodeBudget.js';
import { createComponentDomainOps } from './componentDomainOps.js';
import { decodeComponentDomain, requireCompleteComponentDomain } from './componentDomain.js';
import { decodeNetworkItemStack, requireNetworkItemStack } from './networkItemStack.js';
import { decodeNetworkParticleOptions } from './networkParticleOptions.js';

/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** @typedef {import('../../contracts/player-metadata.js').PlayerMetadataUsage} Usage */
/** @typedef {{scope:import('../../contracts/player-inventory.js').InventoryScope,isCurrent:(scope:import('../../contracts/player-inventory.js').InventoryScope)=>boolean,sequence:number}} ItemSource */
export class EntityMetadataInputError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='EntityMetadataInputError';this.code=code;}
}
/** @param {string} code @param {string} message @returns {never} */
function reject(code,message){throw new EntityMetadataInputError(code,message);}
/** @param {unknown} value @param {Budget} budget */
function entries(value,budget) {
  if(types.isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length>262144)
    reject('invalidEntityMetadata','metadata需要有界连续数组。');
  budget.step(value.length+1);
  const keys=Reflect.ownKeys(value);
  if(keys.length!==value.length+1||keys.some((key,index)=>key!==(index<value.length?String(index):'length')))
    reject('invalidEntityMetadata','metadata数组存在空缺或额外字段。');
  /** @type {unknown[]} */const result=[];
  for(let index=0;index<value.length;index++){
    const descriptor=Object.getOwnPropertyDescriptor(value,String(index));
    if(!descriptor||!Object.hasOwn(descriptor,'value'))reject('invalidEntityMetadata','metadata数组不能包含访问器。');
    result.push(descriptor.value);
  }
  budget.reserve(result.length+1,0);return result;
}
/** 实际冻结领域图的持有量；与解码工作共用预算，重复对象只遍历一次。
 * @param {unknown} value @param {Budget} budget @returns {Usage} */
function heldUsage(value,budget) {
  let nodes=0,textBytes=0;
  const seen=new Set();
  /** @type {unknown[]} */const pending=[value];
  while(pending.length) {
    const item=pending.pop();budget.step();
    if(typeof item==='string'){budget.step(item.length+1);const bytes=Buffer.byteLength(item,'utf8');budget.reserve(0,bytes);textBytes+=bytes;continue;}
    if(item===null||typeof item!=='object')continue;
    if(types.isProxy(item)||!Object.isFrozen(item))throw new TypeError('metadata持有量需要完整冻结的领域数据。');
    if(seen.has(item))continue;seen.add(item);budget.reserve(1,0);nodes++;
    for(const key of Reflect.ownKeys(item)){
      budget.step();
      if(typeof key!=='string')throw new TypeError('metadata领域数据包含非数据字段。');
      const descriptor=Object.getOwnPropertyDescriptor(item,key);
      if(!descriptor||!Object.hasOwn(descriptor,'value'))throw new TypeError('metadata领域数据包含访问器。');
      if(!descriptor.enumerable)continue;
      budget.step(key.length+1);const bytes=Buffer.byteLength(key,'utf8');budget.reserve(2,bytes);nodes+=2;textBytes+=bytes;
      pending.push(descriptor.value);
    }
  }
  return Object.freeze({nodes,textBytes});
}

/** 每连接拥有复杂值来源；先完整解码一包，再由对应实体逐项应用。
 * @param {{wireSources?:ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>,itemDefaults?:import('../../contracts/item-rules.js').BuiltinItemDefaultsPort,registryEntries?:import('./networkItemStack.js').RegistryEntries}} [options] */
export function createEntityMetadataInput({wireSources,itemDefaults,registryEntries}={}) {
  /** @type {WeakMap<object,Usage>} */const components=new WeakMap();
  /** @type {WeakMap<object,Usage>} */const particles=new WeakMap();
  /** @param {unknown} value @param {Budget} budget */
  function component(value,budget) {
    const ops=createComponentDomainOps('nbt',value,budget),result=decodeComponentDomain(ops,ops.root);
    components.set(result,heldUsage(result,budget));return result;
  }
  /** @param {unknown} value @param {Budget} budget @param {object|null} token */
  function item(value,budget,token) {
    if(!wireSources||!itemDefaults||!token)reject('itemStackNotBound','metadata物品需要当前接收包来源与固定物品规则。');
    const raw=/** @type {Readonly<Record<string,unknown>>} */(value);
    wireSources.requireRecord(token,raw,budget);
    if(raw.itemCount===0)return null;
    const result=decodeNetworkItemStack(raw,budget,wireSources,token,itemDefaults,registryEntries);
    if(result===null)reject('itemStackIncomplete','metadata物品包含尚未解析的组件或注册引用。');
    requireNetworkItemStack(result,raw,budget,wireSources,token,itemDefaults,registryEntries);
    heldUsage(result,budget);return result;
  }
  /** @param {unknown} value @param {Budget} budget @param {object|null} token */
  function particle(value,budget,token) {
    const result=decodeNetworkParticleOptions(value,budget,raw=>item(raw,budget,token));
    particles.set(result,heldUsage(result,budget));return result;
  }
  /** @param {unknown} params @param {ItemSource} [source] */
  function decode(params,source) {
    const input=readDataRecord(params,['entityId','metadata']),budget=createComponentDecodeBudget();
    let token=null;
    try {
      if(source&&wireSources)token=wireSources.beginUpdate({sequence:source.sequence,...input},source.scope,source.isCurrent,budget);
      return decodeEntries(input,budget,token);
    } finally {if(token&&wireSources)wireSources.endUpdate(token);}
  }
  /** @param {Record<string,any>} input @param {Budget} budget @param {object|null} token */
  function decodeEntries(input,budget,token) {
    const values=entries(input.metadata,budget),result=[];
    for(const raw of values){
      budget.step(4);budget.reserve(4,0);
      const entry=readDataRecord(raw,['key','type','value']);
      let value=entry.value;
      if(entry.type==='component')value=component(value,budget);
      else if(entry.type==='optional_component')value=value===undefined?null:component(value,budget);
      else if(entry.type==='optional_block_pos'&&value===undefined)value=null;
      else if(entry.type==='compound_tag') {
        const remaining=budget.remaining(),snapshot=snapshotNbtData(value,{maxNodes:remaining.maxNodes,maxTextBytes:remaining.maxTextBytes},componentDecodeWorkBudget(budget));
        budget.reserve(snapshot.usage.nodes,snapshot.usage.textBytes);value=snapshot.value;
      }
      else if(entry.type==='particles') {
        const decoded=Object.freeze(entries(value,budget).map(raw=>particle(raw,budget,token)));
        particles.set(decoded,heldUsage(decoded,budget));value=decoded;
      }else if(entry.type==='particle')value=particle(value,budget,token);
      else if(entry.type==='item_stack')value=item(value,budget,token);
      result.push(Object.freeze({key:entry.key,type:entry.type,value}));
    }
    return Object.freeze({entityId:input.entityId,metadata:Object.freeze(result)});
  }
  /** @param {unknown} value */
  function validateComponent(value) {
    try{return requireCompleteComponentDomain(value)===value&&components.has(/** @type {object} */(value));}
    catch{return false;}
  }
  /** @param {unknown} value @returns {Usage} */
  function usage(value) {
    if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('metadata复杂值需要当前连接的数据来源。');
    const result=components.get(value)??particles.get(value);
    if(!result)throw new TypeError('metadata复杂值不属于当前连接的完整组件来源。');
    return result;
  }
  return Object.freeze({decode,complex:Object.freeze({validateComponent,
    validateParticles:/** @param {unknown} value */value=>Boolean(value&&typeof value==='object'&&!types.isProxy(value)&&particles.has(value)),usage})});
}
