import { snapshotBoundedJson } from './bounded-json.js';
import { types } from 'node:util';

/** @typedef {'achieved'|'partial'|'unmet'|'unknown'} ActionOutcome */
/** @typedef {Readonly<{outcome:ActionOutcome,data:unknown}>} ActionResult */

/** @type {WeakMap<object,ActionResult>} */
const results = new WeakMap();
/** @type {WeakMap<object,(cleanup:import('./operation.js').OperationCleanupResult)=>ActionResult>} */
const finalizers = new WeakMap();
/** @type {WeakMap<object,ActionResult>} */
const settled = new WeakMap();
const failed = new WeakSet();

/** 明确签发目标结果，普通业务数据中的同名字段不参与队列状态判定。
 * @param {ActionOutcome} outcome @param {unknown} data @param {(cleanup:import('./operation.js').OperationCleanupResult)=>ActionResult} [afterCleanup] @returns {ActionResult} */
export function createActionResult(outcome, data, afterCleanup) {
  if (!['achieved', 'partial', 'unmet', 'unknown'].includes(outcome)) throw new TypeError('动作目标结果无效。');
  if (afterCleanup !== undefined && typeof afterCleanup !== 'function') throw new TypeError('动作收尾结果需要同步读取端口。');
  const result = Object.freeze({ outcome, data: snapshotBoundedJson(data) });
  results.set(result, result);
  if (afterCleanup) finalizers.set(result, afterCleanup);
  return result;
}

/** 保留已确认的方块和物品变化。收尾未确认时，整次交互仍须按未知结果查询。
 * @param {object} data @returns {ActionResult} */
export function confirmedInteraction(data) {
  const initial=createActionResult('achieved',{...data,reason:null},cleanup=>{
    if(cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)return initial;
    return createActionResult('unknown',{.../** @type {object} */(initial.data),reason:'unconfirmed'});
  });
  return initial;
}

/** @param {unknown} value @returns {ActionResult|null} */
export function readActionResult(value) {
  return value !== null && typeof value === 'object' ? results.get(value) ?? null : null;
}

/** 清理完成后只封存一次实际结果，恢复过程中发生的已确认变化计入同一终态。
 * @param {ActionResult} value @param {import('./operation.js').OperationCleanupResult} cleanup @returns {ActionResult} */
export function settleActionResult(value, cleanup) {
  if (!results.has(value)) throw new TypeError('动作结果未签发。');
  if (failed.has(value)) throw new TypeError('动作收尾结果读取失败。');
  const previous = settled.get(value);
  if (previous) return previous;
  const finalize = finalizers.get(value);
  if (!finalize) return value;
  finalizers.delete(value);
  failed.add(value);
  const current = finalize(cleanup);
  if (types.isPromise(current)) void current.catch(() => {});
  const result = readActionResult(current);
  if (!result || finalizers.has(result)) throw new TypeError('动作收尾必须同步返回已封存结果。');
  settled.set(value, result);
  failed.delete(value);
  return result;
}
