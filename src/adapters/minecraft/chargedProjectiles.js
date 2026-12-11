import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { decodeBoundedItemStackTask, requireBoundedItemStack } from './itemStackDomain.js';

/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {import('./itemStackDomain.js').BoundedItemStack} ItemStack */
/** @typedef {Readonly<{items:readonly ItemStack[]}>} ChargedProjectiles */
/** @type {WeakMap<object,Ops>} */const issued=new WeakMap();

/** @param {Ops} ops @param {readonly ItemStack[]} items @returns {ChargedProjectiles} */
function projectiles(ops,items) {
  ops.budget.step(2);ops.budget.reserve(2,5);
  const value=Object.freeze({items});issued.set(value,ops);return value;
}
/** 子物品使用FULL，同一显式程序保留ListCodec的失败余项与partial。
 * @param {unknown} domainOps @param {unknown} input @returns {Readonly<object>} */
export function decodeChargedProjectilesTask(domainOps,input) {
  const ops=requireComponentDomainOps(domainOps),program=ops.control.program();
  return program.nested(()=>program.map(()=>program.list(()=>ops.readList(input),raw=>
    program.map(()=>decodeBoundedItemStackTask(ops,raw,'full'),decoded=>{
      const value=requireBoundedItemStack(decoded,ops,raw,'full');
      ops.budget.step(2);ops.budget.reserve(2,5);return Object.freeze({value});
    }),failed=>ops.createList(failed)),pair=>projectiles(ops,pair.values)));
}
/** @param {unknown} domainOps @param {unknown} input @returns {ChargedProjectiles} */
export function decodeChargedProjectiles(domainOps,input) {
  const ops=requireComponentDomainOps(domainOps);
  return requireChargedProjectiles(ops.control.program().run(decodeChargedProjectilesTask(ops,input)),ops);
}
/** 来源身份不区分完整返回与失败partial，也不提升子物品的独立根资格。
 * @param {unknown} value @param {unknown} domainOps @returns {ChargedProjectiles} */
export function requireChargedProjectiles(value,domainOps) {
  const ops=requireComponentDomainOps(domainOps);ops.budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||issued.get(value)!==ops)
    throw new TypeError('装填弹射物需要同一领域源签发的值。');
  return /** @type {ChargedProjectiles} */(value);
}
