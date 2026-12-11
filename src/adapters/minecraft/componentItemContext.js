import { requireComponentDomainOps } from './componentDomainOps.js';

/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */
/** @typedef {import('../../contracts/item-rules.js').BuiltinItemDefaultsPort} Defaults */
/** @type {WeakMap<object,{values:Values,defaults:Defaults}>} */
const contexts=new WeakMap();

/** 同步根解码期间，衍生JSON/NBT源沿用原预算的注册引用与默认物品目录。
 * @template T @param {Values} values @param {Defaults} defaults @param {()=>T} decode @returns {T} */
export function withComponentItemContext(values,defaults,decode) {
  const {budget}=requireComponentDomainOps(values.ops),previous=contexts.get(budget);
  budget.step();budget.reserve(3,14);
  contexts.set(budget,{values,defaults});
  try {return decode();}
  finally {if(previous)contexts.set(budget,previous);else contexts.delete(budget);}
}

/** @param {unknown} domainOps */
export function readComponentItemContext(domainOps) {
  const ops=requireComponentDomainOps(domainOps),context=contexts.get(ops.budget);
  ops.budget.step();if(context)ops.budget.reserve(3,14);
  return context?{values:context.values.rebind(ops),defaults:context.defaults}:null;
}
