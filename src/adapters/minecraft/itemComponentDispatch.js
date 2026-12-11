import {decodeFlatComponentTask} from './componentFlat.js';
import {requireComponentDomain} from './componentDomain.js';
import { Buffer } from 'node:buffer';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { parseResourceLocation, ResourceLocationError } from '../../contracts/resource-location.js';
import { ComponentCodecDataError } from './componentCodecControl.js';
import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { requireItemStackEnvelope } from './itemStackEnvelope.js';
import { decodeWritableBookContentTask, requireWritableBookContent } from './writableBookContent.js';
import { decodeChargedProjectilesTask, requireChargedProjectiles } from './chargedProjectiles.js';

/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {import('./writableBookContent.js').WritableBookContent} WritableBook */
/** @typedef {Readonly<{type:string,removed:true,value:null}>|Readonly<{type:'minecraft:writable_book_content',removed:false,value:WritableBook}>|Readonly<{type:'minecraft:custom_name',removed:false,value:import('./componentDomain.js').ComponentDomain}>|Readonly<{type:'minecraft:max_stack_size',removed:false,value:number}>|Readonly<{type:'minecraft:charged_projectiles',removed:false,value:import('./chargedProjectiles.js').ChargedProjectiles}>|Readonly<{type:'minecraft:repair_cost',removed:false,value:number}>} DecodedItemStackPatchEntry */
/** @type {WeakMap<object,Ops>} */const issued=new WeakMap();
const componentTypes=new Set(minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:data_component_type')??[]);
const transientTypes=new Set(['minecraft:creative_slot_lock','minecraft:map_post_processing']);

export class ItemDataComponentPortError extends Error {
  /** @param {string} componentType */
  constructor(componentType) {
    super('物品数据组件的持久化 CODEC 尚未装配。');
    this.name='ItemDataComponentPortError';this.code='itemDataComponentCodecMissing';this.componentType=componentType;
  }
}
/** @param {Ops} ops @param {string} type @returns {DecodedItemStackPatchEntry} */
function removal(ops,type) {
  ops.budget.step(4);ops.budget.reserve(4,16);
  const result=Object.freeze({type,removed:/** @type {const} */(true),value:null});issued.set(result,ops);return result;
}
/** @param {Ops} ops @param {unknown} value @returns {DecodedItemStackPatchEntry} */
function writableBook(ops,value) {
  const book=requireWritableBookContent(value,ops);
  ops.budget.step(4);ops.budget.reserve(4,16);
  const result=Object.freeze({type:/** @type {const} */('minecraft:writable_book_content'),removed:/** @type {const} */(false),value:book});
  issued.set(result,ops);return result;
}
/** @param {Ops} ops @param {unknown} value @returns {DecodedItemStackPatchEntry} */
function chargedProjectiles(ops,value) {
  const projectiles=requireChargedProjectiles(value,ops);
  ops.budget.step(4);ops.budget.reserve(4,16);
  const result=Object.freeze({type:/** @type {const} */('minecraft:charged_projectiles'),removed:/** @type {const} */(false),value:projectiles});
  issued.set(result,ops);return result;
}
/** 真实FLAT结果按预算验来源，Entry额外绑定外Ops；不提供外部构造口。
 * @param {Ops} ops @param {unknown} value @returns {DecodedItemStackPatchEntry} */
function customName(ops,value){
 const component=requireComponentDomain(value,ops.budget);ops.budget.step(4);ops.budget.reserve(4,16);
 const result=Object.freeze({type:/** @type {const} */('minecraft:custom_name'),removed:/** @type {const} */(false),value:component});issued.set(result,ops);return result;
}
/** 数值叶不另建默认/有效堆叠模型；工厂约束为硬不变量。
 * @param {Ops} ops @param {number} value @returns {DecodedItemStackPatchEntry} */
function maxStackSize(ops,value){
 if(!Number.isInteger(value)||value<1||value>99)throw new TypeError('最大堆叠显式值需要已校验的1至99整数。');
 ops.budget.step(4);ops.budget.reserve(4,16);
 const result=Object.freeze({type:/** @type {const} */('minecraft:max_stack_size'),removed:/** @type {const} */(false),value});issued.set(result,ops);return result;
}
/** repair_cost 在 Java Number.intValue 转换后使用官方 NON_NEGATIVE_INT 范围。
 * @param {Ops} ops @param {number} value @returns {DecodedItemStackPatchEntry} */
function repairCost(ops,value){
 if(!Number.isInteger(value)||value<0||value>2147483647)throw new TypeError('修复费用需要已校验的非负32位整数。');
 ops.budget.step(4);ops.budget.reserve(4,14);
 const result=Object.freeze({type:/** @type {const} */('minecraft:repair_cost'),removed:/** @type {const} */(false),value});issued.set(result,ops);return result;
}
/** 单项分派仅接收原Ops签发的envelope；类型及移除载荷已由结构入口校验。
 * 不提供外部解码器注入、不生成完整Patch或ItemStack，也不赋予库存complete资格。
 * @param {unknown} domainOps @param {unknown} envelope @param {number} index @returns {Readonly<object>} */
export function decodeItemStackPatchEntryTask(domainOps,envelope,index) {
  const ops=requireComponentDomainOps(domainOps),program=ops.control.program();
  return program.nested(()=>{
    const source=requireItemStackEnvelope(envelope,ops);ops.budget.step();
    if(!Number.isSafeInteger(index)||index<0||index>=source.patch.entries.length)throw new TypeError('物品差量索引需要在原结构条目范围内。');
    const entry=source.patch.entries[index];ops.budget.step();
    return decodeCanonicalTask(ops,entry.type,entry.removed,entry.payload);
  });
}
/** @param {unknown} domainOps @param {unknown} envelope @param {number} index @returns {DecodedItemStackPatchEntry} */
export function decodeItemStackPatchEntry(domainOps,envelope,index) {
  const ops=requireComponentDomainOps(domainOps);
  return requireDecodedItemStackPatchEntry(ops.control.program().run(decodeItemStackPatchEntryTask(ops,envelope,index)),ops);
}
/** 只核验同Ops签发；partial也有来源身份，完整成功须以解码程序正常返回为准。
 * @param {unknown} value @param {unknown} domainOps @returns {DecodedItemStackPatchEntry} */
export function requireDecodedItemStackPatchEntry(value,domainOps) {
  const ops=requireComponentDomainOps(domainOps);ops.budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||issued.get(value)!==ops)
    throw new TypeError('已解码物品差量项需要同一领域源签发的值。');
  return /** @type {DecodedItemStackPatchEntry} */(value);
}

/** 原envelope与raw入口共用实际组件CODEC，不接受外部解码器注入。
 * @param {Ops} ops @param {string} type @param {boolean} removed @param {unknown} payload */
function decodeCanonicalTask(ops,type,removed,payload) {
  const program=ops.control.program();
  if(removed)return removal(ops,type);
  switch(type) {
    case 'minecraft:repair_cost':return program.attempt(()=>{
      const value=ops.numberToInt(payload);ops.budget.step();
      if(value<0){const message='修复费用需要在0至2147483647范围内。';ops.budget.reserve(1,Buffer.byteLength(message,'utf8'));throw new ComponentCodecDataError(message);}
      return repairCost(ops,value);
    });
    case 'minecraft:max_stack_size':return program.attempt(()=>{
      const value=ops.numberToInt(payload);ops.budget.step();
      if(value<1||value>99){const message='最大堆叠数量需要在1至99范围内。';ops.budget.reserve(1,Buffer.byteLength(message,'utf8'));throw new ComponentCodecDataError(message);}
      return maxStackSize(ops,value);
    });
    case 'minecraft:custom_name':return program.map(()=>decodeFlatComponentTask(ops,payload),value=>customName(ops,value));
    case 'minecraft:writable_book_content':return program.map(()=>decodeWritableBookContentTask(ops,payload),value=>writableBook(ops,value));
    case 'minecraft:charged_projectiles':return program.map(()=>decodeChargedProjectilesTask(ops,payload),value=>chargedProjectiles(ops,value));
    default:throw new ItemDataComponentPortError(type);
  }
}
/** raw组件键准入；不提前拒绝规范alias，失败不携带partial。
 * @param {unknown} domainOps @param {unknown} input @returns {string} */
export function decodeItemPatchKey(domainOps,input) {
  const ops=requireComponentDomainOps(domainOps);
  if(typeof input!=='string')throw new TypeError('物品差量原始键需要字符串。');
  ops.budget.step(input.length*3+3);const removed=input.startsWith('!'),raw=removed?input.slice(1):input;
  /** @param {string} message @returns {never} */
  const fail=message=>{ops.budget.reserve(1,Buffer.byteLength(message,'utf8'));throw new ComponentCodecDataError(message);};
  let canonical;
  try{canonical=parseResourceLocation(raw);}catch(error){if(!(error instanceof ResourceLocationError))throw error;return fail('数据组件的资源名称无效。');}
  if(!componentTypes.has(canonical)||transientTypes.has(canonical))return fail('数据组件没有可持久化的注册入口。');
  ops.budget.reserve(1,Buffer.byteLength(canonical,'utf8')+(removed?1:0));return (removed?'!':'')+canonical;
}
/** raw入口仍逐次验证键与真实payload归属；同一私有Entry签发机制。
 * @param {unknown} domainOps @param {string} key @param {unknown} payload @returns {Readonly<object>} */
export function decodeRawItemComponentTask(domainOps,key,payload) {
  const ops=requireComponentDomainOps(domainOps),program=ops.control.program();
  return program.nested(()=>{
    const canonical=decodeItemPatchKey(ops,key),removed=canonical.startsWith('!');
    if(removed)ops.readMap(payload);
    return decodeCanonicalTask(ops,removed?canonical.slice(1):canonical,removed,payload);
  });
}
