import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { decodeItemPatchKey, decodeRawItemComponentTask, requireDecodedItemStackPatchEntry } from './itemComponentDispatch.js';

/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {import('./itemComponentDispatch.js').DecodedItemStackPatchEntry} Entry */
/** @typedef {Readonly<{entries:readonly Entry[]}>} RawItemDataComponentPatch */
/** @type {WeakMap<object,Ops>} */const issued=new WeakMap();
/** @type {WeakSet<object>} */const completed=new WeakSet();
/** @param {Ops} ops @param {readonly {key:string,value:unknown}[]} source */
function aggregate(ops,source) {
  ops.budget.reserve(1,0);/** @type {Map<string,Entry>} */const values=new Map();
  for(const pair of source) {const entry=requireDecodedItemStackPatchEntry(pair.value,ops);ops.budget.step(2);ops.budget.reserve(1,0);values.set(entry.type,entry);}
  let bytes=7;
  for(let index=0;index<values.size;index++){ops.budget.step();bytes++;for(let rest=index;rest>=10;rest=Math.floor(rest/10)){ops.budget.step();bytes++;}}
  ops.budget.step(values.size+2);ops.budget.reserve(values.size+3,bytes);
  const result=Object.freeze({entries:Object.freeze([...values.values()])});issued.set(result,ops);return result;
}
/** 直接消费真实Ops的raw Patch map，不经过提前拒alias的envelope。
 * 仅JSON及可信默认非树桶SNBT源；缺失组件/源序仍硬阻断，非完整ItemStack或库存入口。
 * @param {unknown} domainOps @param {unknown} input @returns {Readonly<object>} */
export function decodeRawItemDataComponentPatchTask(domainOps,input) {
  const ops=requireComponentDomainOps(domainOps),program=ops.control.program();
  return program.nested(()=>{
    const mapping=ops.readMapEntries(input);
    return program.map(()=>program.dispatchedMap(()=>mapping,key=>decodeItemPatchKey(ops,key),
      (key,value)=>decodeRawItemComponentTask(ops,key,value),()=> '数据组件差量包含重复的规范化键。'),pair=>aggregate(ops,pair.entries));
  });
}
/** @param {unknown} domainOps @param {unknown} input @returns {RawItemDataComponentPatch} */
export function decodeRawItemDataComponentPatch(domainOps,input) {
  const ops=requireComponentDomainOps(domainOps);
  const value=requireRawItemDataComponentPatch(ops.control.program().run(decodeRawItemDataComponentPatchTask(ops,input)),ops);
  ops.budget.step();completed.add(value);return value;
}
/** 只核同Ops来源，partial也可被签发。 @param {unknown} value @param {unknown} domainOps @returns {RawItemDataComponentPatch} */
export function requireRawItemDataComponentPatch(value,domainOps) {
  const ops=requireComponentDomainOps(domainOps);ops.budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||issued.get(value)!==ops)throw new TypeError('raw物品差量需要同一领域源签发。');
  return /** @type {RawItemDataComponentPatch} */(value);
}
/** 只证明已实现raw入口完整根执行，不证明全组件、NBT或库存完成。
 * @param {unknown} value @param {unknown} domainOps */
export function requireCompleteRawItemDataComponentPatch(value,domainOps) {
  const result=requireRawItemDataComponentPatch(value,domainOps);
  if(!completed.has(result))throw new TypeError('raw物品差量资格需要独立根完整成功。');return result;
}
