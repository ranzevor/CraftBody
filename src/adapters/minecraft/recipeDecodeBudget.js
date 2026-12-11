import { createComponentDecodeBudget, componentDecodeLimits, requireComponentDecodeBudget, ComponentDecodeBudgetError } from './componentDecodeBudget.js';
import { types } from 'node:util';

export const recipeDecodeLimits=Object.freeze({maxNodes:4194304,maxTextBytes:33554432,maxSteps:67108864});

/** 原包内所有配方累计计费，每项只能从剩余额度取得有界组件预算。
 * @param {unknown} initial @param {Partial<Record<keyof typeof recipeDecodeLimits,number>>} [limits] */
export function createRecipeDecodeBudget(initial,limits={}) {
  if(!limits||typeof limits!=='object'||Array.isArray(limits)||types.isProxy(limits)||![Object.prototype,null].includes(Object.getPrototypeOf(limits)))
    throw new TypeError('配方预算需要普通数据对象。');
  /** @type {Record<keyof typeof recipeDecodeLimits,number>} */const selected={...recipeDecodeLimits};
  for(const key of Reflect.ownKeys(limits)) {
    const field=Object.getOwnPropertyDescriptor(limits,key);
    if(typeof key!=='string'||!Object.hasOwn(recipeDecodeLimits,key)||!field||!Object.hasOwn(field,'value'))
      throw new TypeError('配方预算包含未知字段或访问器。');
    const name=/** @type {keyof typeof recipeDecodeLimits} */(key),value=field.value;
    if(!Number.isSafeInteger(value)||value<0||value>recipeDecodeLimits[name])
      throw new TypeError('配方预算需要固定总上限以内的非负整数。');
    selected[name]=value;
  }
  Object.freeze(selected);
  let current=requireComponentDecodeBudget(initial);
  const spent={nodes:0,textBytes:0,steps:0};
  function usage() {
    const used=current.usage();
    const nodes=spent.nodes+used.nodes,textBytes=spent.textBytes+used.textBytes,steps=spent.steps+used.steps;
    if(nodes>selected.maxNodes||textBytes>selected.maxTextBytes||steps>selected.maxSteps)
      throw new ComponentDecodeBudgetError('recipeBudgetLimit','配方包累计解码超过预算。');
    return Object.freeze({nodes,textBytes,steps,
      limits:Object.freeze(selected)});
  }
  function next() {
    const used=usage();
    spent.nodes=used.nodes;spent.textBytes=used.textBytes;spent.steps=used.steps;
    current=createComponentDecodeBudget({maxNodes:Math.min(componentDecodeLimits.maxNodes,Math.max(0,selected.maxNodes-spent.nodes)),
      maxTextBytes:Math.min(componentDecodeLimits.maxTextBytes,Math.max(0,selected.maxTextBytes-spent.textBytes)),
      maxSteps:Math.min(componentDecodeLimits.maxSteps,Math.max(0,selected.maxSteps-spent.steps))});
    return current;
  }
  return Object.freeze({next,usage});
}
