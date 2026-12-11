import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { requireItemStackEnvelope } from './itemStackEnvelope.js';
import { decodeItemStackPatchEntriesTask, requireDecodedItemStackPatchEntries } from './itemPatchEntries.js';

/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {import('./itemComponentDispatch.js').DecodedItemStackPatchEntry} Entry */
/** @typedef {Readonly<{entries:readonly Entry[]}>} RestrictedItemDataComponentPatch */
/** @type {WeakMap<object,Ops>} */const issued=new WeakMap();
/** @type {WeakSet<object>} */const completed=new WeakSet();

/** 能力阻断，不是官方CODEC的数据错误。 */
export class ItemDataComponentPatchOrderError extends Error {
  constructor() {
    super('非空NBT差量尚未装配官方源遍历次序。');
    this.name='ItemDataComponentPatchOrderError';this.code='itemDataComponentPatchOrderMissing';
  }
}
/** 只做第二层type覆盖；第一层规范PatchKey首次有值保留不在此受限入口实现。
 * @param {Ops} ops @param {unknown} input @returns {RestrictedItemDataComponentPatch} */
function aggregate(ops,input) {
  const source=requireDecodedItemStackPatchEntries(input,ops);
  ops.budget.reserve(1,0);
  /** @type {Map<string,Entry>} */const byType=new Map();
  for(const entry of source.entries) {
    ops.budget.step(2);ops.budget.reserve(1,0);byType.set(entry.type,entry);
  }
  let indexBytes=0;
  for(let index=0;index<byType.size;index++) {
    ops.budget.step();let digits=1;
    for(let rest=index;rest>=10;rest=Math.floor(rest/10)){ops.budget.step();digits++;}
    indexBytes+=digits;
  }
  ops.budget.step(byType.size+2);ops.budget.reserve(byType.size+3,7+indexBytes);
  const value=Object.freeze({entries:Object.freeze([...byType.values()])});issued.set(value,ops);return value;
}
/** 内部受限入口：仅既有envelope接纳的JSON域和空NBT；不替换全条目能力。
 * entries只承诺最终map语义，不承诺Java迭代序；数据失败仍传播并可携带partial。
 * @param {unknown} domainOps @param {unknown} envelope @returns {Readonly<object>} */
export function decodeRestrictedItemDataComponentPatchTask(domainOps,envelope) {
  const ops=requireComponentDomainOps(domainOps),program=ops.control.program();
  return program.nested(()=>{
    const source=requireItemStackEnvelope(envelope,ops);ops.budget.step();
    if(ops.kind==='nbt'&&source.patch.entries.length!==0)throw new ItemDataComponentPatchOrderError();
    return program.map(()=>decodeItemStackPatchEntriesTask(ops,source),value=>aggregate(ops,value));
  });
}
/** 正常独立根执行只证明此受限入口完成，不证明完整CODEC、ItemStack或库存。
 * @param {unknown} domainOps @param {unknown} envelope @returns {RestrictedItemDataComponentPatch} */
export function decodeRestrictedItemDataComponentPatch(domainOps,envelope) {
  const ops=requireComponentDomainOps(domainOps);
  const value=requireDecodedRestrictedItemDataComponentPatch(ops.control.program().run(decodeRestrictedItemDataComponentPatchTask(ops,envelope)),ops);
  ops.budget.step();completed.add(value);return value;
}
/** 来源验证包含partial，不是成功证明。
 * @param {unknown} value @param {unknown} domainOps @returns {RestrictedItemDataComponentPatch} */
export function requireDecodedRestrictedItemDataComponentPatch(value,domainOps) {
  const ops=requireComponentDomainOps(domainOps);ops.budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||issued.get(value)!==ops)
    throw new TypeError('受限最终差量需要同一领域源签发的值。');
  return /** @type {RestrictedItemDataComponentPatch} */(value);
}
/** @param {unknown} value @param {unknown} domainOps @returns {RestrictedItemDataComponentPatch} */
export function requireCompleteRestrictedItemDataComponentPatch(value,domainOps) {
  const result=requireDecodedRestrictedItemDataComponentPatch(value,domainOps);
  if(!completed.has(result))throw new TypeError('受限最终差量资格需要独立根完整成功。');
  return result;
}
