import { types } from 'node:util';
import { nbtDataLimits } from '../../contracts/nbt-data.js';
import { createDecodeWorkBudget,decodeWorkStepLimit,DecodeWorkBudgetError } from '../../contracts/decode-work-budget.js';

/** @typedef {{maxNodes?:number,maxTextBytes?:number,maxDepth?:number,maxSteps?:number}} ComponentBudgetOptions */
/** @typedef {ReturnType<typeof createComponentDecodeBudget>} ComponentDecodeBudget */

export const componentDecodeLimits=Object.freeze({
  maxNodes:nbtDataLimits.maxNodes,
  maxTextBytes:nbtDataLimits.maxTextBytes,
  maxDepth:512,
  maxSteps:decodeWorkStepLimit,
});
/** @type {WeakMap<object,import('../../contracts/decode-work-budget.js').DecodeWorkBudget>} */
const budgets=new WeakMap();

/** @type {WeakSet<object>} */const budgetErrors=new WeakSet();
/** @param {unknown} value */
export function isComponentDecodeBudgetError(value){return Boolean(value&&typeof value==='object'&&!types.isProxy(value)&&budgetErrors.has(value));}
export class ComponentDecodeBudgetError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message) {super(message);this.name='ComponentDecodeBudgetError';this.code=code;budgetErrors.add(this);}
}

/** @param {string} code @param {string} message @returns {never} */
function reject(code,message) {throw new ComponentDecodeBudgetError(code,message);}

/** @param {ComponentBudgetOptions} options */
function readLimits(options) {
  if(!options||typeof options!=='object'||types.isProxy(options)||Array.isArray(options)
    ||![Object.prototype,null].includes(Object.getPrototypeOf(options))) {
    reject('invalidComponentBudget','组件解码预算需要普通数据对象。');
  }
  const keys=Reflect.ownKeys(options);
  if(keys.some(key=>typeof key!=='string'||!Object.hasOwn(componentDecodeLimits,key))) {
    reject('invalidComponentBudget','组件解码预算包含未知字段。');
  }
  /** @type {{maxNodes:number,maxTextBytes:number,maxDepth:number,maxSteps:number}} */
  const result={...componentDecodeLimits};
  for(const key of keys) {
    const name=/** @type {keyof typeof componentDecodeLimits} */(key);
    const descriptor=Object.getOwnPropertyDescriptor(options,name);
    if(!descriptor||!Object.hasOwn(descriptor,'value'))reject('invalidComponentBudget','组件解码预算不能包含访问器。');
    const value=descriptor.value;
    if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>componentDecodeLimits[name]) {
      reject('invalidComponentBudget','组件解码预算必须为固定上限以内的非负安全整数。');
    }
    result[name]=value;
  }
  return Object.freeze(result);
}

/** @param {number} value */
function count(value) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0) {
    reject('invalidComponentCharge','组件解码计费需要非负安全整数。');
  }
}

/** 同一次领域解码及递归表示转换共享预算；节点和文本预占同时成功才计费。
 * @param {ComponentBudgetOptions} [options] */
export function createComponentDecodeBudget(options={}) {
  const limits=readLimits(options);
  const work=createDecodeWorkBudget(limits.maxSteps);
  let nodes=0,textBytes=0,peakDepth=0;
  /** @type {object[]} */const scopes=[];
  /** @param {number} addedNodes @param {number} addedTextBytes */
  function reserve(addedNodes,addedTextBytes) {
    count(addedNodes);count(addedTextBytes);
    if(addedNodes>limits.maxNodes-nodes)reject('componentNodeLimit','组件解码累计节点超过预算。');
    if(addedTextBytes>limits.maxTextBytes-textBytes)reject('componentTextLimit','组件解码累计文本超过预算。');
    nodes+=addedNodes;textBytes+=addedTextBytes;
  }
  /** @param {number} [addedSteps] */
  function step(addedSteps=1) {
    try {work.step(addedSteps);} catch(error) {throw componentWorkError(error);}
  }
  function enter() {
    if(scopes.length>=limits.maxDepth)reject('componentDepthLimit','组件解码递归深度超过预算。');
    step();
    const token={};scopes.push(token);peakDepth=Math.max(peakDepth,scopes.length);
    let released=false;
    return ()=>{
      if(released)return;
      if(scopes[scopes.length-1]!==token)reject('componentDepthOrder','组件解码层级必须按进入的逆序退出。');
      scopes.pop();released=true;
    };
  }
  function usage() {return Object.freeze({nodes,textBytes,steps:work.usage(),depth:scopes.length,peakDepth});}
  function remaining() {return Object.freeze({maxNodes:limits.maxNodes-nodes,maxTextBytes:limits.maxTextBytes-textBytes,
    maxDepth:limits.maxDepth-scopes.length,maxSteps:work.remaining()});}
  const budget=Object.freeze({limits,reserve,step,enter,usage,remaining});
  budgets.set(budget,work);return budget;
}

/** 预算端口仅接受当前模块签发的实例，不读取外来对象的方法或属性。
 * @param {unknown} value @returns {ComponentDecodeBudget} */
export function requireComponentDecodeBudget(value) {
  if(!value||typeof value!=='object'||types.isProxy(value)||!budgets.has(value)) {
    reject('invalidComponentBudget','组件解码需要已签发的共享预算实例。');
  }
  return /** @type {ComponentDecodeBudget} */(value);
}

/** 仅通过组件实例的私有签发身份取得同一计数。 @param {unknown} value */
export function componentDecodeWorkBudget(value) {
  return /** @type {import('../../contracts/decode-work-budget.js').DecodeWorkBudget} */(budgets.get(requireComponentDecodeBudget(value)));
}

/** @param {unknown} error */
export function componentWorkError(error) {
  if(error instanceof DecodeWorkBudgetError) {
    return new ComponentDecodeBudgetError(error.code==='decodeStepLimit'?'componentStepLimit':'invalidComponentCharge',
      error.code==='decodeStepLimit'?'组件解码工作量超过预算。':'组件解码计费需要非负安全整数。');
  }
  return error;
}
