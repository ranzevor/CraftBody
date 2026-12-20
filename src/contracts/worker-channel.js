import { snapshotBoundedJson } from './bounded-json.js';

export const workerChannelLimits = Object.freeze({ messageBytes: 262144, pending: 32, retained: 1024, retainedBytes: 8388608, applications: 512, bufferedBytes: 1048576 });
export const workerMethods = Object.freeze(['player.open', 'player.call', 'player.cancel', 'player.close', 'events.open', 'events.next', 'events.close', 'management.open', 'management.call', 'management.close', 'viewer.open', 'viewer.next', 'viewer.close', 'bot.inspect', 'bot.connect', 'bot.disconnect', 'request.inspect', 'shutdown']);
/** @param {unknown} value */
export function workerJson(value) { return /** @type {any} */ (snapshotBoundedJson(value)); }
/** @param {any} value @param {readonly string[]} fields */
export function workerFields(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key))) throw new TypeError('工作进程消息字段无效。');
}
/** @param {unknown} value */
export function workerRef(value) { return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value); }
/** @param {unknown} value */
export function workerRequestId(value) { return typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value)); }
/** @param {any} state */
export function workerGeneration(state) {
  const session = state?.session;
  if (!session || !workerRef(session.sessionRef) || ![session.epoch, session.dimensionEpoch, session.executionGeneration].every(value => Number.isSafeInteger(value) && value >= 0)) throw new TypeError('工作进程会话身份无效。');
  return [session.sessionRef, session.epoch, session.dimensionEpoch, session.executionGeneration].join(':');
}
/** 服务路由只在新请求和新订阅开始时解析一次。已发请求继续使用当时取得的物理进程。
 * @typedef {WorkerBotClient|Readonly<{name:string,username:string,current:()=>WorkerBotClient}>} WorkerRoute */
/** @param {WorkerRoute} route @returns {WorkerBotClient} */
export function currentWorker(route){
  if(!('current' in route))return route;
  const worker=route.current();
  if(worker.name!==route.name||worker.username!==route.username)throw new WorkerChannelError('workerIdentity');
  return worker;
}

export class WorkerChannelError extends Error {
  /** @param {string} code @param {boolean} [uncertain] @param {string|null} [requestRef] @param {string} [message] */
  constructor(code, uncertain = false, requestRef = null, message = '角色执行通道当前不可用，请查询角色与操作状态。') { super(message); this.name = 'WorkerChannelError'; this.code = code; this.uncertain = uncertain; this.requestRef = requestRef; }
}

/** @typedef {Readonly<{name:string,username:string,workerRef:string,done:Promise<unknown>,invoke:(method:string,args:unknown,options?:{signal?:AbortSignal,timeoutMs?:number,grantRef?:string,deadlineNanos?:bigint})=>Promise<any>,inspect:()=>Readonly<{exited:boolean,stopping:boolean,state:any}>,dispose:(deadlineMonoMs?:number)=>Promise<Readonly<{status:string,exited:boolean,pendingRequests:number}>>}>} WorkerBotClient */
