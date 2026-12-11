import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { readItemStackItemId } from './itemStackEnvelope.js';
import { decodeRawItemDataComponentPatchTask,requireRawItemDataComponentPatch } from './itemRawDataComponentPatch.js';
import { requireDecodedItemStackPatchEntry } from './itemComponentDispatch.js';
/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {Readonly<{id:string,defaultPresent:true,defaultValue:number,present:boolean,value:number|null,maxStackSize:number,patchState:'unchanged'|'override'|'remove'}>} ItemMaxStackProjection */
// Java 1.21.1 官方 Item.components / kr.fromPatch 的三原型投影，非完整默认 Map。
const defaults=Object.freeze({'minecraft:stone':64,'minecraft:ender_pearl':16,'minecraft:minecart':1});
const missing=Symbol('missing components');
/** @type {WeakMap<object,{ops:Ops,input:unknown,id:string}>} */const issued=new WeakMap();
/** @type {WeakSet<object>} */const completed=new WeakSet();
export class ItemDefaultProjectionPortError extends Error {
  constructor(){super('该物品的真实默认 max-stack 投影尚未接入。');this.name='ItemDefaultProjectionPortError';this.code='itemDefaultProjectionMissing';}
}
/** @param {Ops} ops @param {unknown} input */
function components(ops,input){
  const map=ops.readMap(input);
  if(ops.kind==='json'){
    for(const pair of /** @type {readonly {key:string,value:unknown}[]} */(/** @type {unknown} */(map))){ops.budget.step();if(pair.key==='components')return pair.value;}
    return missing;
  }
  ops.budget.step();return Object.hasOwn(map,'components')?/** @type {Readonly<Record<string,unknown>>} */(map).components:missing;
}
/** @param {Ops} ops @param {unknown} input @param {string} id @param {unknown} patch @returns {ItemMaxStackProjection} */
function project(ops,input,id,patch){
  ops.budget.step();
  if(!Object.hasOwn(defaults,id))throw new ItemDefaultProjectionPortError();
  const defaultValue=defaults[/** @type {keyof typeof defaults} */(id)];
  let present=true,value=/** @type {number|null} */(defaultValue),patchState=/** @type {'unchanged'|'override'|'remove'} */('unchanged');
  if(patch!==missing){
    for(const raw of requireRawItemDataComponentPatch(patch,ops).entries){
      const entry=requireDecodedItemStackPatchEntry(raw,ops);ops.budget.step();
      if(entry.type!=='minecraft:max_stack_size')continue;
      if(entry.removed){present=false;value=null;patchState='remove';}
      else {if(typeof entry.value!=='number')throw new TypeError('最大堆叠投影需要真实数值条目。');value=entry.value;patchState=value===defaultValue?'unchanged':'override';}
    }
  }
  // 输出对象+七字段=8，私有来源对象+三字段=4；原 id/数值叶引用不重复正文。
  // 字段名 62+10 字节，patchState 新值最多 9 字节，按实际固定值计。
  ops.budget.step(12);ops.budget.reserve(12,72+patchState.length);
  const result=Object.freeze({id,defaultPresent:/** @type {const} */(true),defaultValue,present,value,maxStackSize:present?/** @type {number} */(value):1,patchState});
  issued.set(result,{ops,input,id});return result;
}
/** 仅同源 max-stack 投影，不验证 count 或完整 ItemStack。任务/partial 不签独立根。
 * @param {unknown} domainOps @param {unknown} input @returns {Readonly<object>} */
export function decodeItemMaxStackProjectionTask(domainOps,input){
  const ops=requireComponentDomainOps(domainOps),p=ops.control.program();
  return p.nested(()=>{
    ops.readMap(input);
    return p.record([
      ()=>p.required(ops.readField(input,'id'),value=>readItemStackItemId(ops,value)),
      ()=>{const field=components(ops,input);return field===missing?missing:decodeRawItemDataComponentPatchTask(ops,field);},
    ],(id,patch)=>project(ops,input,id,patch));
  });
}
/** @param {unknown} domainOps @param {unknown} input */
export function decodeItemMaxStackProjection(domainOps,input){
  const ops=requireComponentDomainOps(domainOps),value=requireItemMaxStackProjection(ops.control.program().run(decodeItemMaxStackProjectionTask(ops,input)),ops,input);
  ops.budget.step();completed.add(value);return value;
}
/** 只证明精确 Ops/input/id 来源，真实 partial 也可能签发。
 * @param {unknown} value @param {unknown} domainOps @param {unknown} input @returns {ItemMaxStackProjection} */
export function requireItemMaxStackProjection(value,domainOps,input){
  const ops=requireComponentDomainOps(domainOps);ops.budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('最大堆叠投影需要真实同源值。');
  const origin=issued.get(value);
  if(!origin||origin.ops!==ops||origin.input!==input||origin.id!==/** @type {ItemMaxStackProjection} */(value).id)throw new TypeError('最大堆叠投影需要精确物品输入来源。');
  return /** @type {ItemMaxStackProjection} */(value);
}
/** 仅此受限投影一次完整根执行资格。
 * @param {unknown} value @param {unknown} domainOps @param {unknown} input */
export function requireCompleteItemMaxStackProjection(value,domainOps,input){
  const result=requireItemMaxStackProjection(value,domainOps,input);if(!completed.has(result))throw new TypeError('最大堆叠投影需要独立根完整成功。');return result;
}
