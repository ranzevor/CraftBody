import { createHash } from 'node:crypto';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';
import { copyAcceptedOperation } from '../contracts/player-results.js';

export class RequestJournalError extends Error {
  /** @param {'closed'|'capacity'|'conflict'|'invalidRequest'|'released'|'unconfirmed'|'historyCapacity'} code */
  constructor(code) { super('请求标识不可用。'); this.name = 'RequestJournalError'; this.code = code; }
}
/** @param {any} value @returns {any} */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
/** @param {string} method @param {string} target @param {unknown} args */
export function webRequestFingerprint(method, target, args) {
  return createHash('sha256').update(JSON.stringify([method, target, canonical(snapshotBoundedJson(args))])).digest('hex');
}
/** @typedef {Readonly<{status:number,body:Readonly<Record<string,unknown>>}>} Response */
/** @typedef {{maxEntries:number,maxBytes:number,entries:number,bytes:number}} Budget */
/** @typedef {{key:string,fingerprint:string,readOnly:boolean,controller:AbortController,terminal:boolean,value:Response|null,done:Promise<Response>,resolve:(value:Response)=>void,bytes:number,cancelled:boolean,budget:Budget}} Entry */
/** 会话内有界请求日志。不淘汰未知结果；相同标识只能返回原结果，不再次执行。
 * @param {{cancel:(requestKey:string)=>unknown,getAcceptedOperation?:(requestKey:string)=>import('../contracts/player-application.js').PlayerOperation|null,maxEntries?:number,maxBytes?:number,maxResponseBytes?:number,controlEntries?:number,controlBytes?:number}} options */
export function createWebRequestJournal({ cancel, getAcceptedOperation, maxEntries = 256, maxBytes = 8388608, maxResponseBytes = 262144, controlEntries = 0, controlBytes = 0 }) {
  if (typeof cancel !== 'function' || getAcceptedOperation !== undefined && typeof getAcceptedOperation !== 'function' || !Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 4096 ||
      !Number.isInteger(maxBytes) || maxBytes < maxEntries * 512 || maxBytes > 67108864 ||
      !Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > 1048576 ||
      !Number.isInteger(controlEntries) || controlEntries < 0 || controlEntries > 128 ||
      !Number.isInteger(controlBytes) || controlBytes < controlEntries * 512 || controlBytes > 1048576 ||
      controlEntries === 0 && controlBytes !== 0) throw new TypeError('Web请求日志限额无效。');
  /** @type {Map<string,Entry>} */ const entries = new Map();
  /** 已确认的响应释放后只保留有界请求ID，旧请求不能重新执行。 */
  /** @type {Set<string>} */ const released = new Set();
  const regular = { maxEntries, maxBytes, entries: 0, bytes: 0 };
  const controls = { maxEntries: controlEntries, maxBytes: controlBytes, entries: 0, bytes: 0 };
  let closed = false, failed = false;
  /** @param {Entry} entry @param {number} bytes */
  function fits(entry, bytes) {
    const budget = entry.budget;
    return bytes <= maxResponseBytes && budget.bytes - entry.bytes + bytes + (budget.maxEntries - budget.entries) * 512 <= budget.maxBytes;
  }
  /** @param {string} code @param {string} requestKey @returns {Response} */
  function unknown(code, requestKey) {
    const entry = entries.get(requestKey);
    const base = Object.freeze({ status: 503, body: Object.freeze({ ok: false, error: Object.freeze({
      code, message: entry?.readOnly ? '没有取得查询结果，请重新查询。' : '请求结果未确认，请查询原操作；不要重新提交。', outcomeUnconfirmed: true
    }) }) });
    if (!entry || entry.terminal || entry.readOnly) return base;
    let operation = null;
    try { operation = copyAcceptedOperation(getAcceptedOperation?.(requestKey)); } catch { failed = true; }
    if (!operation || entry.terminal || entries.get(requestKey) !== entry) return base;
    const value = Object.freeze({ status: 503, body: Object.freeze({ ok: false, error: Object.freeze({
      ...base.body.error, operation
    }) }) });
    const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    // 固定文本fallback小于预留的512字节；接受句柄只有仍满足全部限额时才附加。
    return fits(entry, bytes) ? value : base;
  }
  /** @param {Entry} entry @param {Response} response */
  function complete(entry, response) {
    if (entry.terminal) return false;
    let value, bytes;
    try {
      value = /** @type {Response} */ (snapshotBoundedJson(response));
      if (!Number.isInteger(value.status) || value.status < 200 || value.status > 599 || !value.body || typeof value.body !== 'object' || Array.isArray(value.body)) throw new TypeError();
      bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
      if (!fits(entry, bytes)) throw new RangeError();
    } catch {
      value = unknown('resultUnavailable', entry.key); bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    }
    if (entry.terminal || entries.get(entry.key) !== entry) return false;
    entry.terminal = true; entry.value = value; entry.budget.bytes += bytes - entry.bytes; entry.bytes = bytes;
    entry.resolve(value); return true;
  }
  /** @param {Entry} entry */
  function cancelOwned(entry) {
    if (entry.cancelled) return;
    entry.cancelled = true; entry.controller.abort();
    if (entry.readOnly) return;
    try { cancel(entry.key); } catch { failed = true; }
  }
  /** @param {string} key @param {string} fingerprint @param {{control?:boolean,readOnly?:boolean}} [options] */
  function begin(key, fingerprint, { control = false, readOnly = false } = {}) {
    if (closed) throw new RequestJournalError('closed');
    if (typeof key !== 'string' || key === '.' || key === '..' || !/^[A-Za-z0-9_.-]{1,128}$/.test(key) || typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint) || typeof control !== 'boolean' || typeof readOnly !== 'boolean') throw new RequestJournalError('invalidRequest');
    if (released.has(key)) throw new RequestJournalError('released');
    const existing = entries.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new RequestJournalError('conflict');
      return Object.freeze({ fresh: false, done: existing.done, signal: existing.controller.signal,
        complete: (/** @type {Response} */ value) => complete(existing, value), unknown: () => { const accepted = complete(existing, unknown('requestTimeout', existing.key)); if (accepted) cancelOwned(existing); return accepted; } });
    }
    const budget = control && controlEntries > 0 ? controls : regular;
    if (budget.entries >= budget.maxEntries || budget.bytes + (budget.maxEntries - budget.entries) * 512 > budget.maxBytes) throw new RequestJournalError('capacity');
    /** @type {(value:Response)=>void} */ let resolve = () => {};
    const done = new Promise(/** @param {(value:Response)=>void} finish */ finish => { resolve = finish; });
    /** @type {Entry} */ const entry = { key, fingerprint, readOnly, controller: new AbortController(), terminal: false, value: null, done, resolve, bytes: 512, cancelled: false, budget };
    entries.set(key, entry); budget.entries++; budget.bytes += 512;
    return Object.freeze({ fresh: true, done, signal: entry.controller.signal,
      complete: (/** @type {Response} */ value) => complete(entry, value), unknown: () => { const accepted = complete(entry, unknown('requestTimeout', entry.key)); if (accepted) cancelOwned(entry); return accepted; } });
  }
  /** 仅投影本会话日志，不创建执行、不续建条目、不暴露指纹。
   * @param {string} key */
  function lookup(key) {
    if (closed) throw new RequestJournalError('closed');
    if (typeof key !== 'string' || key === '.' || key === '..' || !/^[A-Za-z0-9_.-]{1,128}$/.test(key)) throw new RequestJournalError('invalidRequest');
    const entry = entries.get(key);
    return entry ? Object.freeze({ requestId: key, state: entry.terminal ? 'completed' : 'pending', response: entry.value }) : null;
  }
  /** @param {Response|null} response */
  function outcomeUnconfirmed(response) {
    const body = response?.body, result = body?.result, error = body?.error;
    return Boolean(result && typeof result === 'object' && !Array.isArray(result) &&
      /** @type {Record<string,unknown>} */ (result).kind === 'result' && /** @type {Record<string,unknown>} */ (result).outcome === 'unknown') ||
      Boolean(error && typeof error === 'object' && /** @type {Record<string,unknown>} */ (error).outcomeUnconfirmed);
  }
  /** 只释放已知响应，不取消或确认其游戏动作；释放过的ID在本会话内拒绝重放。
   * @param {string} key */
  function acknowledge(key) {
    const result = lookup(key);
    if (!result) return false;
    const entry = /** @type {Entry} */ (entries.get(key));
    if (!entry.terminal || outcomeUnconfirmed(entry.value)) throw new RequestJournalError('unconfirmed');
    if (released.size >= 4096) throw new RequestJournalError('historyCapacity');
    released.add(key); entries.delete(key); entry.budget.entries--; entry.budget.bytes -= entry.bytes;
    return true;
  }
  /** @param {{after?:string|null,limit?:number}} [options] */
  function list({ after = null, limit = 50 } = {}) {
    if (closed) throw new RequestJournalError('closed');
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || after !== null && !entries.has(after)) throw new RequestJournalError('invalidRequest');
    const values = [...entries.values()], start = after === null ? 0 : values.findIndex(entry => entry.key === after) + 1;
    const page = values.slice(start, start + limit);
    return Object.freeze({ requests: Object.freeze(page.map(entry => Object.freeze({
      requestId: entry.key, state: entry.terminal ? 'completed' : 'pending', status: entry.value?.status ?? null,
      outcomeUnconfirmed: outcomeUnconfirmed(entry.value), canAcknowledge: entry.terminal && !outcomeUnconfirmed(entry.value)
    }))), nextCursor: start + page.length < values.length ? page.at(-1)?.key ?? null : null });
  }
  /** @type {Promise<Readonly<{status:string,retained:number,pending:number}>>|null} */ let disposal = null;
  function dispose() {
    if (disposal) return disposal;
    /** @type {(value:Readonly<{status:string,retained:number,pending:number}>)=>void} */ let finish = () => {};
    disposal = new Promise(/** @param {(value:Readonly<{status:string,retained:number,pending:number}>)=>void} resolve */ resolve => { finish = resolve; });
    closed = true;
    for (const entry of [...entries.values()]) { complete(entry, unknown('sessionClosed', entry.key)); cancelOwned(entry); }
    finish(Object.freeze({ status: failed ? 'failed' : 'closed', retained: entries.size, pending: [...entries.values()].filter(entry => !entry.terminal).length }));
    return disposal;
  }
  return Object.freeze({ begin, lookup, list, acknowledge, dispose, inspect: () => Object.freeze({ closed, failed, retained: entries.size, retainedBytes: regular.bytes + controls.bytes,
    pending: [...entries.values()].filter(entry => !entry.terminal).length }) });
}
