import { types } from 'node:util';

/** 内部调用上下文不经玩家JSON传入；接纳期限仅限制新调用，不替代已受理动作预算。
 * @param {unknown} input @param {bigint} instantNanos @returns {'invalidRequest'|'cancelled'|'requestTimeout'|null} */
export function requestAdmission(input, instantNanos) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || types.isProxy(input)) return 'invalidRequest';
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) return 'invalidRequest';
  const fields = Reflect.ownKeys(input);
  if (fields.length < 2 || fields.length > 3 || fields.some(key => typeof key !== 'string' || !['requestKey', 'signal', 'deadlineNanos'].includes(key))) return 'invalidRequest';
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (fields.some(key => !descriptors[/** @type {string} */ (key)]?.enumerable || !Object.hasOwn(descriptors[/** @type {string} */ (key)], 'value'))) return 'invalidRequest';
  const request = /** @type {import('./player-application.js').PlayerRequest} */ (input);
  if (typeof request.requestKey !== 'string' || request.requestKey.length < 1 || request.requestKey.length > 200 || !(request.signal instanceof AbortSignal) ||
      request.deadlineNanos !== undefined && (typeof request.deadlineNanos !== 'bigint' || request.deadlineNanos <= 0n)) return 'invalidRequest';
  if (request.signal.aborted) return 'cancelled';
  if (request.deadlineNanos !== undefined && instantNanos >= request.deadlineNanos) return 'requestTimeout';
  return null;
}
