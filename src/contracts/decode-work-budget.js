import { types } from 'node:util';

/** @typedef {ReturnType<typeof createDecodeWorkBudget>} DecodeWorkBudget */
export const decodeWorkStepLimit=4194304;
const budgets=new WeakSet();

export class DecodeWorkBudgetError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message) {super(message);this.name='DecodeWorkBudgetError';this.code=code;}
}
/** @param {string} code @param {string} message @returns {never} */
function reject(code,message) {throw new DecodeWorkBudgetError(code,message);}
/** @param {number} value */
function validateCount(value) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0) {
    reject('invalidDecodeWorkCharge','解码工作量需要非负安全整数。');
  }
}

/** 签发不可重置的累计工作量；预检不计费，实际操作前逐项消费。
 * @param {number} [maxSteps] */
export function createDecodeWorkBudget(maxSteps=decodeWorkStepLimit) {
  if(typeof maxSteps!=='number'||!Number.isSafeInteger(maxSteps)||maxSteps<0||maxSteps>decodeWorkStepLimit)reject('invalidDecodeWorkLimit','解码工作量上限超过固定边界。');
  let steps=0;
  /** @param {number} requiredSteps */
  function requireRemaining(requiredSteps) {
    validateCount(requiredSteps);
    if(requiredSteps>maxSteps-steps)reject('decodeStepLimit','解码工作量超过预算。');
  }
  /** @param {number} [addedSteps] */
  function step(addedSteps=1) {requireRemaining(addedSteps);steps+=addedSteps;}
  const budget=Object.freeze({maxSteps,step,requireRemaining,usage:()=>steps,remaining:()=>maxSteps-steps});
  budgets.add(budget);return budget;
}

/** 不读取外来端口或代理的属性。 @param {unknown} value @returns {DecodeWorkBudget} */
export function requireDecodeWorkBudget(value) {
  if(!value||typeof value!=='object'||types.isProxy(value)||!budgets.has(value)) {
    reject('invalidDecodeWorkBudget','解码需要已签发的工作量预算。');
  }
  return /** @type {DecodeWorkBudget} */(value);
}
