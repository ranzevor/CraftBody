import {requireComponentDecodeBudget} from './componentDecodeBudget.js';
import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { ComponentCodecDataError } from './componentCodecControl.js';
import { readItemStackItemId,readItemStackCount } from './itemStackEnvelope.js';
import { decodeRawItemDataComponentPatchTask,requireRawItemDataComponentPatch } from './itemRawDataComponentPatch.js';
import { requireDecodedItemStackPatchEntry } from './itemComponentDispatch.js';
import { ItemDefaultProjectionPortError } from './itemMaxStackProjection.js';
/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** @typedef {'full'|'single'|'strict'|'simple'} Variant */
/** @typedef {Readonly<{type:string,value:unknown}>} EffectiveEntry */
/** @typedef {import('./itemComponentDispatch.js').DecodedItemStackPatchEntry} PatchEntry */
/** @typedef {Readonly<{id:string,count:number,components:readonly EffectiveEntry[],patch:readonly PatchEntry[]}>} BoundedItemStack */
/** @type {WeakMap<object,{ops:Ops,input:unknown,id:string,variant:Variant}>} */const issued=new WeakMap();
/** @type {WeakSet<object>} */const completed=new WeakSet();
const missing=Symbol('missing patch');
const defaults=Object.freeze({'minecraft:stone':64,'minecraft:ender_pearl':16,'minecraft:minecart':1});
/** @param {Budget} budget @param {number} length */
function arrayCharge(budget,length){let bytes=0;for(let i=0;i<length;i++){budget.step();bytes++;for(let n=i;n>=10;n=Math.floor(n/10)){budget.step();bytes++;}}budget.reserve(1+length,bytes);}
/** @param {Budget} budget @param {string} type @param {unknown} value @param {boolean} [newType] @returns {EffectiveEntry} */
function entry(budget,type,value,newType=false){budget.step();budget.reserve(3,9+(newType?Buffer.byteLength(type,'utf8'):0));return Object.freeze({type,value});}
/** 真实六默认仅在本次预算内物化，不缓存失败或跨物品复用来源。
 * @param {Budget} budget @param {string} id @returns {Map<string,EffectiveEntry>} */
function prototype(budget,id){
  budget.step();if(!Object.hasOwn(defaults,id))throw new ItemDefaultProjectionPortError();
  budget.reserve(1,0);const map=new Map();
  const add=(/** @type {string} */type,/** @type {unknown} */value)=>{budget.reserve(1,0);map.set(type,entry(budget,type,value,true));};
  add('minecraft:max_stack_size',defaults[/** @type {keyof typeof defaults} */(id)]);
  arrayCharge(budget,0);const lines=Object.freeze(/** @type {never[]} */([]));arrayCharge(budget,0);const styledLines=Object.freeze(/** @type {never[]} */([]));
  budget.reserve(3,16);add('minecraft:lore',Object.freeze({lines,styledLines}));
  arrayCharge(budget,0);const levels=Object.freeze(/** @type {never[]} */([]));budget.reserve(3,19);add('minecraft:enchantments',Object.freeze({levels,showInTooltip:true}));
  add('minecraft:repair_cost',0);
  arrayCharge(budget,0);const modifiers=Object.freeze(/** @type {never[]} */([]));budget.reserve(3,22);add('minecraft:attribute_modifiers',Object.freeze({modifiers,showInTooltip:true}));
  budget.reserve(1,6);add('minecraft:rarity','common');return map;
}
/** @param {Ops} ops @param {unknown} input @param {Variant} variant @param {string} id @param {number} count @param {unknown} rawPatch @returns {BoundedItemStack} */
function construct(ops,input,variant,id,count,rawPatch){
  const base=prototype(ops.budget,id);
  ops.budget.reserve(1,0);/** @type {Map<string,EffectiveEntry>} */const effective=new Map();
  for(const value of base.values()){ops.budget.step();ops.budget.reserve(1,0);effective.set(value.type,value);}
  ops.budget.reserve(1,0);/** @type {Map<string,PatchEntry>} */const normalized=new Map();
  if(rawPatch!==missing){for(const raw of requireRawItemDataComponentPatch(rawPatch,ops).entries){
    const item=requireDecodedItemStackPatchEntry(raw,ops);ops.budget.step(3);
    if(item.removed){effective.delete(item.type);if(base.has(item.type)){ops.budget.reserve(1,0);normalized.set(item.type,item);}}
    else {
      ops.budget.reserve(1,0);effective.set(item.type,entry(ops.budget,item.type,item.value));
      const defaultEntry=base.get(item.type);
      if(defaultEntry){if((item.type!=='minecraft:max_stack_size'&&item.type!=='minecraft:repair_cost')||typeof item.value!=='number')throw new TypeError('默认值等价比较端口尚未接入。');if(item.value===defaultEntry.value)continue;}
      ops.budget.reserve(1,0);normalized.set(item.type,item);
    }
  }}
  arrayCharge(ops.budget,effective.size);const components=Object.freeze([...effective.values()]);
  arrayCharge(ops.budget,normalized.size);const patch=Object.freeze([...normalized.values()]);
  // 根五节点字段名22，私有来源五节点字段名17，variant新值按实际长度。
  ops.budget.step(10);ops.budget.reserve(10,39+variant.length);
  const value=Object.freeze({id,count,components,patch});issued.set(value,{ops,input,id,variant});return value;
}
/** @param {Ops} ops @param {BoundedItemStack} value */
function validateStrict(ops,value){
  let max=1;
  for(const e of value.components){ops.budget.step();
    // 三原型真实默认均缺失，当前 addition 硬拒，不能将未来未知模型当空。
    if(e.type==='minecraft:max_damage'||e.type==='minecraft:container')throw new TypeError('受限STRICT的新增组件验证端口尚未接入。');
    if(e.type==='minecraft:max_stack_size'){if(typeof e.value!=='number')throw new TypeError('最大堆叠值必须为真实数值。');max=e.value;}
  }
  if(value.count>max){const message='物品数量超过有效最大堆叠数量。';ops.budget.reserve(1,Buffer.byteLength(message,'utf8'));throw new ComponentCodecDataError(message);}
  return value;
}
/** 三原型可达域的实际 FULL/SINGLE/STRICT/SIMPLE，未实现类型仍硬拒。
 * @param {unknown} domainOps @param {unknown} input @param {Variant} [variant] @returns {Readonly<object>} */
export function decodeBoundedItemStackTask(domainOps,input,variant='full'){
  const ops=requireComponentDomainOps(domainOps),p=ops.control.program();
  if(!['full','single','strict','simple'].includes(variant))throw new TypeError('受限物品任务需要合法variant。');
  if(variant==='simple')return p.nested(()=>construct(ops,input,variant,readItemStackItemId(ops,input),1,missing));
  if(variant==='single')return p.nested(()=>{
    ops.readMap(input);
    return p.record([
      ()=>p.required(ops.readField(input,'id'),value=>readItemStackItemId(ops,value)),
      ()=>p.map(()=>p.strictOptional(ops.readField(input,'components'),value=>decodeRawItemDataComponentPatchTask(ops,value)),token=>ops.control.unwrapOptional(token)??missing),
    ],(id,patch)=>construct(ops,input,variant,id,1,patch));
  });
  const full=()=>p.nested(()=>{
    ops.readMap(input);
    return p.record([
      ()=>p.required(ops.readField(input,'id'),value=>readItemStackItemId(ops,value)),
      ()=>readItemStackCount(ops,ops.readField(input,'count')),
      ()=>p.map(()=>p.strictOptional(ops.readField(input,'components'),value=>decodeRawItemDataComponentPatchTask(ops,value)),token=>ops.control.unwrapOptional(token)??missing),
    ],(id,count,patch)=>construct(ops,input,variant,id,count,patch));
  });
  return variant==='strict'?p.flatMap(full,value=>validateStrict(ops,value)):full();
}
/** @param {unknown} value @param {unknown} domainOps @param {unknown} input @param {Variant} [variant] @returns {BoundedItemStack} */
export function requireBoundedItemStack(value,domainOps,input,variant='full'){
  const ops=requireComponentDomainOps(domainOps);ops.budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('受限物品需要真实同源值。');
  const origin=issued.get(value);if(!origin||origin.ops!==ops||origin.input!==input||origin.variant!==variant||origin.id!==/** @type {BoundedItemStack} */(value).id)throw new TypeError('受限物品来源或variant不匹配。');return /** @type {BoundedItemStack} */(value);
}
/** @param {unknown} domainOps @param {unknown} input @param {Variant} [variant] */
export function decodeBoundedItemStack(domainOps,input,variant='full'){
  const ops=requireComponentDomainOps(domainOps),value=requireBoundedItemStack(ops.control.program().run(decodeBoundedItemStackTask(ops,input,variant)),ops,input,variant);ops.budget.step();completed.add(value);return value;
}
/** 仅此限定variant根成功，不授全物品/库存或其他variant资格。
 * @param {unknown} value @param {unknown} domainOps @param {unknown} input @param {Variant} [variant] */
export function requireCompleteBoundedItemStack(value,domainOps,input,variant='full'){
  const result=requireBoundedItemStack(value,domainOps,input,variant);if(!completed.has(result))throw new TypeError('受限物品需要独立根完整成功。');return result;
}

/** 网络结构不携带任何persistence PatchEntry来源资格。
 * @typedef {Readonly<{type:string,removed:true,value:null}>} NetworkPatchRemoval */
/** @typedef {NetworkPatchRemoval|Readonly<{type:'minecraft:max_stack_size',removed:false,value:number}>} NetworkPatch */
/** @typedef {Readonly<{id:string,count:number,components:readonly EffectiveEntry[],patch:readonly NetworkPatch[]}>} NetworkItem */
/** @type {WeakMap<object,{raw:object,budget:Budget}>} */const networkValues=new WeakMap();
/** 单独mode来源表；zero与removal入口不互相签发。 @type {WeakMap<object,{raw:object,budget:Budget}>} */const removalValues=new WeakMap();
/** @type {WeakMap<object,{raw:object,budget:Budget}>} */const maxNetworkValues=new WeakMap();
const slotFields=Object.freeze(['itemCount','itemId','addedComponentCount','removedComponentCount','components','removeComponents']);
const networkItems=Object.freeze({1:'minecraft:stone',993:'minecraft:ender_pearl',766:'minecraft:minecart'});
/** @param {unknown} value @returns {asserts value is Record<string,unknown>} */
function networkRecord(value){
  if(!value||typeof value!=='object'||types.isProxy(value)||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw new TypeError('网络Slot需要普通自有数据记录。');
}
/** @param {unknown} value @param {number} min */
function networkInt(value,min){if(typeof value!=='number'||!Number.isInteger(value)||value<min||value>2147483647)throw new TypeError('网络Slot整数范围无效。');return value;}
/** 只核数组外形及自有数据槽，不解码未知component payload。
 * @param {unknown} value @param {number} count @param {Budget} budget */
function networkArray(value,count,budget){
  if(!value||typeof value!=='object'||types.isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)throw new TypeError('网络Slot组件需要普通数组。');
  budget.reserve(1,6);const length=Object.getOwnPropertyDescriptor(value,'length');budget.step();
  if(!length||!Object.hasOwn(length,'value')||length.value!==count)throw new TypeError('网络Slot声明数量与数组长度不符。');
  // 先预占长度对应的key/descriptor视图，再枚举。大数组先受预算拒绝。
  if(2*count+2>budget.remaining().maxNodes)budget.reserve(2*count+2,0);
  arrayCharge(budget,count+1);budget.reserve(count,0);
  const keys=Reflect.ownKeys(value);if(keys.length!==count+1)throw new TypeError('网络Slot组件数组含额外字段或空洞。');
  for(let i=0;i<count;i++){budget.step();const field=Object.getOwnPropertyDescriptor(value,String(i));if(!field||!Object.hasOwn(field,'value'))throw new TypeError('网络Slot组件数组不能包含访问器或空洞。');}
}
/** 固定三ID、零差量网络值；私有身份只证明解码，服务器来源仍由packet/domain/scope线序保证。
 * @param {unknown} raw @param {unknown} sharedBudget @returns {NetworkItem|null} */
export function decodeZeroPatchNetworkItem(raw,sharedBudget){return decodeNetworkItem(raw,sharedBudget,0);}
/** 支持真实mapper短名称的max/custom_name删除；未知不提前跳过后继外形。
 * @param {unknown} input @param {number} count @param {Budget} budget @returns {boolean|null} */
function removals(input,count,budget){
  let max=false,unknown=false;
  for(let i=0;i<count;i++){
    budget.step();let digits=1;for(let n=i;n>=10;n=Math.floor(n/10)){budget.step();digits++;}budget.reserve(5,5+digits);
    const slot=Object.getOwnPropertyDescriptor(input,String(i));
    if(!slot||!Object.hasOwn(slot,'value'))throw new TypeError('网络removal需要自有数据槽。');
    const raw=slot.value;networkRecord(raw);
    const keys=Reflect.ownKeys(raw),field=Object.getOwnPropertyDescriptor(raw,'type');
    if(keys.length!==1||keys[0]!=='type'||!field||!Object.hasOwn(field,'value'))throw new TypeError('网络removal只能含自有type数据属性。');
    const type=field.value;
    if(typeof type==='string'){
      if(type.length===0)throw new TypeError('网络removal短名不能为空。');
      for(let j=0;j<type.length;j++){budget.step();const c=type.charCodeAt(j);if(!(c>=97&&c<=122||c>=48&&c<=57||c===95))throw new TypeError('网络removal短名需要ASCII词法。');}
      if(type==='max_stack_size')max=true;else if(type!=='custom_name')unknown=true;
    }else{networkInt(type,0);unknown=true;}
  }
  return unknown?null:max;
}
/** @param {unknown} raw @param {unknown} sharedBudget @returns {NetworkItem|null} */
export function decodeRemovalOnlyNetworkItem(raw,sharedBudget){return decodeNetworkItem(raw,sharedBudget,1);}
/** @param {unknown} input @param {number} count @param {Budget} budget @returns {number|null|undefined} */
function maxAdditions(input,count,budget){
  /** @type {number|undefined} */let last;
  let unknown=false;
  for(let i=0;i<count;i++){
    budget.step();let digits=1;for(let n=i;n>=10;n=Math.floor(n/10)){budget.step();digits++;}budget.reserve(7,10+digits);
    const slot=Object.getOwnPropertyDescriptor(input,String(i));if(!slot||!Object.hasOwn(slot,'value'))throw new TypeError('网络addition需要自有数据槽。');
    const raw=slot.value;networkRecord(raw);const keys=Reflect.ownKeys(raw),type=Object.getOwnPropertyDescriptor(raw,'type'),data=Object.getOwnPropertyDescriptor(raw,'data');
    if(keys.length!==2||!keys.includes('type')||!keys.includes('data')||!type||!data||!Object.hasOwn(type,'value')||!Object.hasOwn(data,'value'))throw new TypeError('网络addition需要精确type/data数据字段。');
    const name=type.value;
    if(typeof name==='string'){
      if(name.length===0)throw new TypeError('网络addition短名不能为空。');
      for(let j=0;j<name.length;j++){budget.step();const c=name.charCodeAt(j);if(!(c>=97&&c<=122||c>=48&&c<=57||c===95))throw new TypeError('网络addition短名需要ASCII词法。');}
      if(name==='max_stack_size'){budget.step();last=networkInt(data.value,-2147483648);}else unknown=true;
    }else{networkInt(name,0);unknown=true;}
  }
  return unknown?null:last;
}
/** 新mode包含零差量/两removal/唯一max addition，仍仅三原型。
 * @param {unknown} raw @param {unknown} sharedBudget @returns {NetworkItem|null} */
export function decodeMaxStackNetworkItem(raw,sharedBudget){return decodeNetworkItem(raw,sharedBudget,2);}
/** @param {unknown} raw @param {unknown} sharedBudget @param {0|1|2} mode @returns {NetworkItem|null} */
function decodeNetworkItem(raw,sharedBudget,mode){
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();networkRecord(raw);
  // 按合法六字段结构计费；ownKeys仍一次生成候选全部键，后置拒绝不限制该原生分配。
  budget.reserve(14,84);const keys=Reflect.ownKeys(raw);if(keys.length!==6||keys.some(k=>typeof k!=='string'||!slotFields.includes(k)))throw new TypeError('网络Slot字段集合不完整。');
  budget.reserve(7,84);const fields=Object.create(null);
  for(const name of slotFields){budget.step();const field=Object.getOwnPropertyDescriptor(raw,name);if(!field||!Object.hasOwn(field,'value'))throw new TypeError('网络Slot不能读取访问器。');fields[name]=field.value;}
  const count=networkInt(fields.itemCount,1),id=networkInt(fields.itemId,0),added=networkInt(fields.addedComponentCount,0),removed=networkInt(fields.removedComponentCount,0);
  networkArray(fields.components,added,budget);networkArray(fields.removeComponents,removed,budget);
  const addition=mode===2?maxAdditions(fields.components,added,budget):undefined;
  const removeMax=mode!==0?removals(fields.removeComponents,removed,budget):false;
  if((mode!==2&&added!==0)||(mode===0&&removed!==0)||addition===null||removeMax===null||!Object.hasOwn(networkItems,id))return null;
  const name=networkItems[/** @type {keyof typeof networkItems} */(id)];budget.reserve(1,Buffer.byteLength(name,'utf8'));
  const base=prototype(budget,name);
  /** @type {NetworkPatch|undefined} */let removal;
  if(removeMax){budget.step(2);const max=base.get('minecraft:max_stack_size');if(!max)throw new TypeError('网络默认max来源缺失。');budget.reserve(4,16);removal=Object.freeze({type:max.type,removed:true,value:null});base.delete(max.type);}
  else if(addition!==undefined){
    budget.step(2);const max=base.get('minecraft:max_stack_size');if(!max)throw new TypeError('网络默认max来源缺失。');
    if(addition!==max.value){const effective=entry(budget,max.type,addition);base.set(max.type,effective);budget.reserve(4,16);removal=Object.freeze({type:'minecraft:max_stack_size',removed:false,value:addition});}
  }
  arrayCharge(budget,base.size);const components=Object.freeze([...base.values()]);arrayCharge(budget,removal?1:0);const patch=Object.freeze(removal?[removal]:/** @type {NetworkPatchRemoval[]} */([]));
  budget.step(8);budget.reserve(8,31);const value=Object.freeze({id:name,count,components,patch});(mode===2?maxNetworkValues:mode===1?removalValues:networkValues).set(value,{raw,budget});return value;
}
/** 不接收调用方complete声明，且不授persistence任何variant资格。
 * @param {unknown} value @param {unknown} raw @param {unknown} sharedBudget @returns {NetworkItem} */
export function requireZeroPatchNetworkItem(value,raw,sharedBudget){
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('网络物品需要真实解码值。');
  const origin=networkValues.get(value);if(!origin||origin.raw!==raw||origin.budget!==budget)throw new TypeError('网络物品来源预算不匹配。');return /** @type {NetworkItem} */(value);
}

/** 只验removal入口精确来源，不接受zero入口或persistence签发。
 * @param {unknown} value @param {unknown} raw @param {unknown} sharedBudget @returns {NetworkItem} */
export function requireRemovalOnlyNetworkItem(value,raw,sharedBudget){
 const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
 if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('网络物品需要真实removal解码值。');
 const origin=removalValues.get(value);if(!origin||origin.raw!==raw||origin.budget!==budget)throw new TypeError('网络removal物品来源预算不匹配。');return /** @type {NetworkItem} */(value);
}

/** 只验max-network mode来源；结构完整不授堆叠/写入/STRICT资格。
 * @param {unknown} value @param {unknown} raw @param {unknown} sharedBudget @returns {NetworkItem} */
export function requireMaxStackNetworkItem(value,raw,sharedBudget){
 const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
 if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('网络物品需要真实max addition解码值。');
 const origin=maxNetworkValues.get(value);if(!origin||origin.raw!==raw||origin.budget!==budget)throw new TypeError('网络max addition来源预算不匹配。');return /** @type {NetworkItem} */(value);
}
