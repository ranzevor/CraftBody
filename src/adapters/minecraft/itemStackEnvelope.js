import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { ComponentCodecDataError } from './componentCodecControl.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { parseResourceLocation, ResourceLocationError } from '../../contracts/resource-location.js';

/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {Readonly<{type:string,removed:boolean,payload:unknown}>} PatchEntry */
/** @typedef {Readonly<{entries:readonly PatchEntry[]}>} PatchEnvelope */
/** @typedef {Readonly<{id:string,count:number,patch:PatchEnvelope}>} ItemStackEnvelope */
/** @type {WeakMap<object,Ops>} */const issued=new WeakMap();
const items=new Set(minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')??[]);
const componentTypes=new Set(minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:data_component_type')??[]);
const transientTypes=new Set(['minecraft:creative_slot_lock','minecraft:map_post_processing']);
if(items.size!==1333||componentTypes.size!==57||!items.has('minecraft:air'))throw new TypeError('物品与组件类型目录未匹配 Java 1.21.1。');

/** @param {Ops} ops @param {string} message @returns {never} */
function fail(ops,message) {
  ops.budget.step(2);ops.budget.reserve(1,Buffer.byteLength(message,'utf8'));
  throw new ComponentCodecDataError(message);
}
/** @param {Ops} ops @param {string} name @param {boolean} component */
function registeredName(ops,name,component) {
  ops.budget.step(name.length*3+2);
  let canonical;
  try {canonical=parseResourceLocation(name);}catch(error) {
    if(!(error instanceof ResourceLocationError))throw error;
    fail(ops,'物品或组件的资源名称无效。');
  }
  if(component) {
    if(!componentTypes.has(canonical)||transientTypes.has(canonical))fail(ops,'数据组件没有可持久化的注册入口。');
  } else if(canonical==='minecraft:air'||!items.has(canonical))fail(ops,'物品名称不属于可保存的非空气物品。');
  ops.budget.reserve(1,Buffer.byteLength(canonical,'utf8'));
  return canonical;
}
/** @param {Ops} ops @param {unknown} input */
function itemName(ops,input) {return registeredName(ops,ops.readString(input),false);}
/** @param {Ops} ops */
function emptyPatch(ops) {
  ops.budget.step(3);ops.budget.reserve(2,7);
  return Object.freeze({entries:Object.freeze(/** @type {PatchEntry[]} */([]))});
}
/** Patch键的准入不等于具体组件的持久化CODEC已完成。 @param {Ops} ops @param {unknown} input @returns {PatchEnvelope} */
function readPatch(ops,input) {
  const mapping=ops.readMap(input);
  /** @type {{key:string,value:unknown}[]} */const pairs=[];
  if(ops.kind==='json') {
    for(const entry of /** @type {readonly {key:string,value:unknown}[]} */(/** @type {unknown} */(mapping))) {
      ops.budget.step();pairs.push({key:entry.key,value:entry.value});
    }
  } else {
    for(const [key,value] of Object.entries(mapping)) {
      ops.budget.step();pairs.push({key,value});
    }
  }
  ops.budget.step(pairs.length+2);
  /** @type {PatchEntry[]} */const entries=[];
  const seen=new Set();
  for(const pair of pairs) {
    const removed=pair.key.startsWith('!'),raw=removed?pair.key.slice(1):pair.key;
    const type=registeredName(ops,raw,true),key=(removed?'!':'')+type;
    if(seen.has(key))fail(ops,'数据组件差量包含重复的规范化键。');
    seen.add(key);
    if(removed)ops.readMap(pair.value);
    ops.budget.step(4);ops.budget.reserve(4,19+Buffer.byteLength(key,'utf8'));
    entries.push(Object.freeze({type,removed,payload:pair.value}));
  }
  ops.budget.step(entries.length+2);ops.budget.reserve(2,7);
  return Object.freeze({entries:Object.freeze(entries)});
}
/** @param {Ops} ops @param {number} count @param {string} id @param {PatchEnvelope} patch @returns {ItemStackEnvelope} */
function item(ops,count,id,patch) {
  ops.budget.step(4);ops.budget.reserve(4,12);
  const result=Object.freeze({id,count,patch});issued.set(result,ops);return result;
}
/**
 * FULL、SINGLE与SIMPLE的持久化结构入口；组件payload仍需独立CODEC与默认组件解码。
 * @param {unknown} domainOps @param {unknown} input @param {'full'|'single'|'simple'} [variant]
 * @returns {ItemStackEnvelope}
 */
export function readItemStackEnvelope(domainOps,input,variant='full') {
  const ops=requireComponentDomainOps(domainOps);
  return requireItemStackEnvelope(ops.control.program().run(readItemStackEnvelopeTask(ops,input,variant)),ops);
}
/**
 * 同预算显式任务，可由物品与Component组合程序继续消费；不将结构提升为完整ItemStack。
 * @param {unknown} domainOps @param {unknown} input @param {'full'|'single'|'simple'} [variant]
 * @returns {Readonly<object>}
 */
export function readItemStackEnvelopeTask(domainOps,input,variant='full') {
  const ops=requireComponentDomainOps(domainOps),control=ops.control.program();
  if(!['full','single','simple'].includes(variant))throw new TypeError('物品结构入口需要 FULL、SINGLE 或 SIMPLE。');
  if(variant==='simple')return control.nested(()=>item(ops,1,itemName(ops,input),emptyPatch(ops)));
  return control.nested(()=>{
    ops.readMap(input);
    return control.record([
      ()=>control.required(ops.readField(input,'id'),value=>itemName(ops,value)),
      ()=>variant==='single'?1:readItemStackCount(ops,ops.readField(input,'count')),
      ()=>control.map(()=>control.strictOptional(ops.readField(input,'components'),value=>readPatch(ops,value)),
        token=>ops.control.unwrapOptional(token)??emptyPatch(ops)),
    ],(id,count,patch)=>item(ops,count,id,patch));
  });
}
/** @param {unknown} value @param {unknown} domainOps @returns {ItemStackEnvelope} */
export function requireItemStackEnvelope(value,domainOps) {
  const ops=requireComponentDomainOps(domainOps);ops.budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||issued.get(value)!==ops)
    throw new TypeError('物品结构需要同一领域源签发的值。');
  return /** @type {ItemStackEnvelope} */(value);
}

/** 复用非空气注册物品名与原预算校验，不读取或去重 Patch。
 * @param {unknown} domainOps @param {unknown} input */
export function readItemStackItemId(domainOps,input){return itemName(requireComponentDomainOps(domainOps),input);}

/** FULL 的 intRange(1,99).orElse(1)，input 为已读取的 count 字段。
 * @param {unknown} domainOps @param {unknown} input */
export function readItemStackCount(domainOps,input){
  const ops=requireComponentDomainOps(domainOps);
  return ops.control.orElse(()=>ops.control.required(input,value=>{
    const count=ops.numberToInt(value);if(count<1||count>99)fail(ops,'物品持久化数量需要在1至99之间。');return count;
  }),1);
}
