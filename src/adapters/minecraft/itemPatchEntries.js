import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { requireItemStackEnvelope } from './itemStackEnvelope.js';
import { decodeItemStackPatchEntryTask, requireDecodedItemStackPatchEntry } from './itemComponentDispatch.js';

/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {import('./itemComponentDispatch.js').DecodedItemStackPatchEntry} Entry */
/** @typedef {Readonly<{entries:readonly Entry[]}>} DecodedItemStackPatchEntries */
/** @type {WeakMap<object,Ops>} */const issued=new WeakMap();
/** @type {WeakSet<object>} */const completed=new WeakSet();

/** 来源操作列表不是按Java Map迭代次序合并后的DataComponentPatch。
 * @param {Ops} ops @param {readonly Entry[]} entries @returns {DecodedItemStackPatchEntries} */
function aggregate(ops,entries) {
  ops.budget.step(entries.length+1);
  for(const entry of entries)requireDecodedItemStackPatchEntry(entry,ops);
  if(!Object.isFrozen(entries))throw new TypeError('物品差量聚合需要已冻结的条目列表。');
  ops.budget.reserve(2,7);const value=Object.freeze({entries});issued.set(value,ops);return value;
}
/** 逐项完整验证，数据失败继续消费后继条目，硬错误立即传播；不折叠add/remove。
 * @param {unknown} domainOps @param {unknown} envelope @returns {Readonly<object>} */
export function decodeItemStackPatchEntriesTask(domainOps,envelope) {
  const ops=requireComponentDomainOps(domainOps),program=ops.control.program();
  return program.nested(()=>{
    const source=requireItemStackEnvelope(envelope,ops);
    return program.map(()=>program.list(()=>source.patch.entries,(_entry,index)=>
      program.map(()=>decodeItemStackPatchEntryTask(ops,source,index),value=>{
        const entry=requireDecodedItemStackPatchEntry(value,ops);
        ops.budget.step(2);ops.budget.reserve(2,5);return Object.freeze({value:entry});
      }),failed=>failed),pair=>aggregate(ops,pair.values));
  });
}
/** 独立根正常返回才签发全条目完成资格；partial映射不能调用此签发步骤。
 * @param {unknown} domainOps @param {unknown} envelope @returns {DecodedItemStackPatchEntries} */
export function decodeItemStackPatchEntries(domainOps,envelope) {
  const ops=requireComponentDomainOps(domainOps);
  const value=requireDecodedItemStackPatchEntries(ops.control.program().run(decodeItemStackPatchEntriesTask(ops,envelope)),ops);
  ops.budget.step();completed.add(value);return value;
}
/** 仅证明同Ops来源，含失败时生成的partial。
 * @param {unknown} value @param {unknown} domainOps @returns {DecodedItemStackPatchEntries} */
export function requireDecodedItemStackPatchEntries(value,domainOps) {
  const ops=requireComponentDomainOps(domainOps);ops.budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||issued.get(value)!==ops)
    throw new TypeError('物品差量条目聚合需要同一领域源签发的值。');
  return /** @type {DecodedItemStackPatchEntries} */(value);
}
/** 全条目完成不等于最终Patch、默认组件或完整ItemStack／库存资格。
 * @param {unknown} value @param {unknown} domainOps @returns {DecodedItemStackPatchEntries} */
export function requireCompleteItemStackPatchEntries(value,domainOps) {
  const result=requireDecodedItemStackPatchEntries(value,domainOps);
  if(!completed.has(result))throw new TypeError('物品差量全条目资格需要独立根完整成功。');
  return result;
}
