import { createWorkerEventSubscriptions } from '../application/workerEventSubscriptions.js';
import { EventStreamError } from '../application/eventStream.js';
import { ItemRulesError } from '../contracts/item-rules.js';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { createRuntimeBot } from './runtimeBot.js';
import { parseManagementOperation, projectManagementBot, projectManagementQueue, ManagementOperationError } from '../management/application.js';
import { createPlayerApplication, PlayerToolError } from '../application/playerTools.js';
import { findPlayerIntent } from '../contracts/player-catalog.js';
import { prepareOperationResults } from '../application/playerResults.js';
import { workerJson, workerFields, workerRef, workerRequestId, workerGeneration, workerMethods, workerChannelLimits } from '../contracts/worker-channel.js';
import { encodeViewerWorkerMessage } from '../viewer/workerWire.js';

/** 私有IPC启动入口：一个子进程仅装配一个真实Bot，不监听HTTP、WS或游戏外部命令。 */
if (!process.send || !process.connected || process.version !== 'v22.15.0') throw new Error('工作进程需要固定运行时及父进程私有IPC。');
/** @type {ReturnType<typeof createRuntimeBot>|null} */ let bot = null;
let workerId = '', hostRef = '', botName = '', closing = false, highestRequest = 0, retainedBytes = 0, bufferedBytes = 0, sending = false, startup = true, playerTimeoutMs = 120000;
/** @type {Map<string,{application:ReturnType<typeof createPlayerApplication>,roleRef:string,generation:string,opening:boolean,openingRequest:string}>} */ const applications = new Map();
const eventSubscriptions = createWorkerEventSubscriptions();
/** @type {Map<string,ReturnType<ReturnType<typeof createRuntimeBot>['viewer']['open']>>} */ const viewers = new Map();
/** @type {Map<string,{roles:readonly string[],principalRef:string,generation:string}>} */ const management = new Map();
function grantGeneration(/** @type {string} */ ref) { return ref === hostRef ? 'host' : applications.get(ref)?.generation ?? management.get(ref)?.generation ?? null; }
/** @type {Map<string,{fingerprint:string,grantRef:string,status:'pending'|'done',controller:AbortController,reply:any,bytes:number,requestKey:string|null,job:Promise<unknown>|null,applicationGeneration:string|null}>} */ const requests = new Map();
/** @type {{value:any,bytes:number,resolve:(value?:void)=>void,reject:(error:Error)=>void}[]} */ const outbox = [];
/** @type {Promise<unknown>|null} */ let disposal = null;
/** @type {Set<Promise<unknown>>} */ const running = new Set();
function state() {
  if (!bot) return null;
  const queue = bot.queue.list();
  /** @type {Record<string,number>} */ const counts = { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0, timedOut: 0, isolated: 0, uncertain: 0, settling: 0 };
  for (const entry of queue) if (Object.hasOwn(counts, entry.status)) counts[entry.status]++;
  return workerJson({ session: bot.session.inspect(), queue: { retained: queue.length, ...counts }, queueRevision: bot.queue.getRevision(), connections: bot.inspect().connections,
    runtime: { pid: process.pid, node: process.version, monotonicNanos: process.hrtime.bigint().toString(), environmentKeys: Object.keys(process.env).sort() },
    channel: { ...eventSubscriptions.inspect(), applications: applications.size, managementApplications: management.size, viewerSubscriptions: viewers.size,
      retainedRequests: requests.size, retainedBytes, pendingRequests: [...requests.values()].filter(entry => entry.status === 'pending').length } });
}
function pump() {
  if (sending || !outbox.length) return;
  const next = outbox.shift(); if (!next) return;
  sending = true;
  try {
    process.send?.(next.value, error => {
      sending = false; bufferedBytes -= next.bytes;
      if (error) { next.reject(error); void close(); return; }
      next.resolve(); pump();
    });
  } catch (error) { sending = false; bufferedBytes -= next.bytes; next.reject(/** @type {Error} */ (error)); void close(); }
}
/** @param {unknown} value */
function send(value) {
  const copy = workerJson(value), bytes = Buffer.byteLength(JSON.stringify(copy));
  if (!process.connected || bufferedBytes + bytes > workerChannelLimits.bufferedBytes) return Promise.reject(new Error('工作进程输出不可用。'));
  return new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { outbox.push({ value: copy, bytes, resolve, reject }); bufferedBytes += bytes; pump(); });
}
function close() {
  if (disposal) return disposal;
  closing = true;
  for (const entry of requests.values()) if (entry.status === 'pending') entry.controller.abort();
  eventSubscriptions.dispose();
  for (const viewer of viewers.values()) void viewer.close();
  viewers.clear();
  for (const owned of applications.values()) void owned.application.dispose();
  applications.clear(); management.clear();
  disposal = Promise.resolve(bot?.dispose()).finally(() => { if (process.connected) process.disconnect(); });
  return disposal;
}
/** @param {unknown} error */
function failure(error) {
  if (error instanceof EventStreamError) return { code: error.code, message: error.message, uncertain: false };
  if (error instanceof ItemRulesError && error.code === 'observationUnavailable') return { code:'itemRulesUnavailable', message:error.message, uncertain:false };
  return error instanceof PlayerToolError || error instanceof ManagementOperationError ? { code: error.code, message: error.message, uncertain: error.uncertain } : { code: 'workerRequestRejected', message: '角色请求归属或参数无效。', uncertain: false };
}
/** @param {number} required */
function reserve(required) {
  for (const [key, entry] of requests) {
    if (requests.size < workerChannelLimits.retained && retainedBytes + required <= workerChannelLimits.retainedBytes) break;
    if (entry.status === 'pending') continue;
    requests.delete(key); retainedBytes -= entry.bytes;
  }
  return requests.size < workerChannelLimits.retained && retainedBytes + required <= workerChannelLimits.retainedBytes;
}
/** @param {any} request @param {string} method @param {any} args */
async function execute(request, method, args) {
  const current = bot; if (!current) throw new Error('工作进程尚未启动。');
  const host = request.grantRef === hostRef;
  if (method === 'player.open') {
    workerFields(args, ['applicationRef']);
    if (!host || !workerRef(args.applicationRef) || (applications.has(args.applicationRef) || management.has(args.applicationRef) || args.applicationRef === hostRef) || applications.size + management.size >= workerChannelLimits.applications) throw new Error('玩家应用归属无效。');
    const application = createPlayerApplication({ bots: [current], allowedBotNames: [botName], defaultBotName: botName, maxTimeoutMs: playerTimeoutMs });
    const controller = requests.get(request.id)?.controller; if (!controller || controller.signal.aborted) throw new Error('应用请求已取消。');
    const reservation = { application, roleRef: '', generation: randomUUID(), opening: true, openingRequest: request.id };
    applications.set(args.applicationRef, reservation);
    try {
      const roles = await application.call('get_game_context', { intent: 'roles' }, { requestKey: request.id, signal: controller.signal });
      if (controller.signal.aborted || closing || applications.get(args.applicationRef) !== reservation) throw new Error('应用请求已撤销。');
      reservation.roleRef = /** @type {any} */ (roles).data.roles[0].roleRef; reservation.opening = false;
      return { opened: true };
    } catch (error) { if (applications.get(args.applicationRef) === reservation) applications.delete(args.applicationRef); throw error; }
  }
  if (['events.open', 'events.next', 'events.close'].includes(method)) {
    workerFields(args, method === 'events.open' ? ['subscriptionRef', 'cursor'] : ['subscriptionRef']);
    const owned = applications.get(request.grantRef), controller = requests.get(request.id)?.controller;
    if (!owned || owned.opening || requests.get(request.id)?.applicationGeneration !== owned.generation || !controller || !workerRef(args.subscriptionRef)) throw new Error('事件订阅归属无效。');
    if (method === 'events.close') return eventSubscriptions.close(owned, args.subscriptionRef);
    if (controller.signal.aborted) throw new EventStreamError('cancelled');
    if (method === 'events.next') return eventSubscriptions.next(owned, args.subscriptionRef, controller.signal);
    if (args.cursor !== null && (typeof args.cursor !== 'string' || args.cursor.length > 512)) throw new EventStreamError('invalidCursor');
    return eventSubscriptions.open(owned, owned.application.events, args.subscriptionRef, args.cursor);
  }
  if (method === 'player.call') {
    workerFields(args, ['name', 'arguments', 'requestKey']);
    const owned = applications.get(request.grantRef);
    if (!owned || owned.opening || requests.get(request.id)?.applicationGeneration !== owned.generation || typeof args.name !== 'string' || typeof args.requestKey !== 'string' || !args.arguments || typeof args.arguments !== 'object' || Array.isArray(args.arguments) || Object.hasOwn(args.arguments, 'roleRef')) throw new Error('玩家调用归属无效。');
    const entry=requests.get(request.id);
    if(!entry)throw new Error('调用已释放。');
    const {controller}=entry;
    const execution=findPlayerIntent(args.name,args.arguments.intent)?.execution;
    // 只读请求只取消本次 IPC 等待，不能通过同名键停止另一项已受理动作。
    if(execution==='queuedAction'||execution==='persistentAction'||
      args.name==='send_chat'&&args.arguments.intent==='send'||args.name==='operate_block'&&args.arguments.intent==='wake'||
      args.name==='interact_entity'&&args.arguments.intent==='dismount')
      entry.requestKey=args.requestKey;
    return owned.application.call(args.name, { ...args.arguments, roleRef: owned.roleRef }, { requestKey: args.requestKey, signal: controller.signal, deadlineNanos: BigInt(request.deadlineNanos) });
  }
  if (method === 'player.cancel') {
    workerFields(args, ['requestKey']); const owned = applications.get(request.grantRef);
    if (!owned || owned.opening || requests.get(request.id)?.applicationGeneration !== owned.generation || typeof args.requestKey !== 'string' || args.requestKey.length < 1 || args.requestKey.length > 200) throw new Error('取消请求归属无效。');
    return { accepted: owned.application.cancelRequest(args.requestKey) };
  }
  if (method === 'player.close') {
    workerFields(args, ['applicationRef']);
    if (!host || !workerRef(args.applicationRef)) throw new Error('玩家应用关闭归属无效。');
    const owned = applications.get(args.applicationRef);
    if (!owned) return { closed: false };
    eventSubscriptions.closeOwner(owned);
    applications.delete(args.applicationRef); requests.get(owned.openingRequest)?.controller.abort();
    for (const entry of requests.values()) if (entry.grantRef === args.applicationRef && entry.applicationGeneration === owned.generation && entry.status === 'pending') {
      entry.controller.abort(); if (entry.requestKey !== null) owned.application.cancelRequest(entry.requestKey);
    }
    const result = await owned.application.dispose();
    if (result.status !== 'closed') throw new PlayerToolError('actionUnavailable', '原玩家应用的动作收尾尚未确认。', true);
    return { closed: true };
  }
  if (method === 'management.open') {
    workerFields(args, ['applicationRef', 'principalRef', 'roles']);
    if (!host || !workerRef(args.applicationRef) || !workerRef(args.principalRef) || args.applicationRef === hostRef ||
        applications.has(args.applicationRef) || management.has(args.applicationRef) || applications.size + management.size >= workerChannelLimits.applications ||
        !Array.isArray(args.roles) || args.roles.length < 1 || args.roles.length > 2 || new Set(args.roles).size !== args.roles.length ||
        args.roles.some(/** @param {unknown} role */ role => role !== 'manager' && role !== 'developer')) throw new Error('管理授权无效。');
    management.set(args.applicationRef, { roles: args.roles, principalRef: args.principalRef, generation: randomUUID() });
    return { opened: true };
  }
  if (method === 'management.close') {
    workerFields(args, ['applicationRef']);
    if (!host || !workerRef(args.applicationRef)) throw new Error('管理撤销归属无效。');
    const owned = management.get(args.applicationRef);
    if (!owned) return { closed: false };
    management.delete(args.applicationRef);
    for (const entry of requests.values()) if (entry.grantRef === args.applicationRef && entry.applicationGeneration === owned.generation && entry.status === 'pending') entry.controller.abort();
    return { closed: true };
  }
  if (method === 'management.call') {
    workerFields(args, ['name', 'arguments']);
    const owned = management.get(request.grantRef);
    if (!owned || requests.get(request.id)?.applicationGeneration !== owned.generation) throw new Error('管理授权归属无效。');
    const operation = parseManagementOperation(args.name, args.arguments);
    if (operation.selected !== botName || !owned.roles.includes(operation.definition.role)) throw new ManagementOperationError('forbidden', '此主体无权管理该角色。');
    if (requests.get(request.id)?.controller.signal.aborted) throw new ManagementOperationError('cancelled', '请求已取消。', true);
    switch (args.name) {
      case 'bot.status': return projectManagementBot(current, current.session.inspect());
      case 'queue.status': return { name: botName, queue: projectManagementQueue(current.queue.list()) };
      case 'diagnostics.read': {
        const snapshot = current.session.inspect();
        return { name: botName, session: { state: snapshot.state, isolated: snapshot.isolated, epoch: snapshot.epoch,
          dimensionEpoch: snapshot.dimensionEpoch, executionGeneration: snapshot.executionGeneration },
          queue: projectManagementQueue(current.queue.list()), worker: { pid: process.pid, node: process.version },
          connectionFailure: current.inspect().failureDiagnostic };
      }
      case 'bot.connect': case 'bot.disconnect': {
        const receipt = current.session[args.name === 'bot.connect' ? 'connect' : 'disconnect']();
        return { accepted: receipt.status === 'accepted', bot: projectManagementBot(current, current.session.inspect()) };
      }
      default: throw new ManagementOperationError('unknownOperation', '该操作由主进程持有。');
    }
  }
  if (method === 'request.inspect') {
    workerFields(args, ['requestId']);
    if (!workerRequestId(args.requestId) || !host && !applications.has(request.grantRef) && !management.has(request.grantRef)) throw new Error('恢复请求引用无效。');
    const entry = requests.get(args.requestId);
    const generation = grantGeneration(request.grantRef);
    if (!entry || entry.grantRef !== request.grantRef || entry.applicationGeneration !== generation) return { status: 'missing', admission: 'unknown' };
    return entry.status === 'pending' ? { status: 'pending' } : { status: 'done', reply: entry.reply };
  }
  if (!host) throw new Error('管理请求必须来自宿主所有者。');
  if (method === 'viewer.open') {
    workerFields(args, ['subscriptionRef', 'resourceRevision']);
    if (!workerRef(args.subscriptionRef) || typeof args.resourceRevision !== 'string') throw new Error('观看订阅无效。');
    if (!viewers.has(args.subscriptionRef)) viewers.set(args.subscriptionRef, current.viewer.open(args.resourceRevision));
    return { opened: true };
  }
  if (method === 'viewer.next' || method === 'viewer.close') {
    workerFields(args, ['subscriptionRef']);
    if (!workerRef(args.subscriptionRef)) throw new Error('观看订阅无效。');
    const viewer = viewers.get(args.subscriptionRef);
    if (method === 'viewer.close') {
      viewers.delete(args.subscriptionRef); await viewer?.close(); return { closed: true };
    }
    if (!viewer) return { done: true, message: null };
    const result = await viewer.next();
    if (result.done) viewers.delete(args.subscriptionRef);
    return { done: result.done === true, message: result.value ? encodeViewerWorkerMessage(result.value) : null };
  }
  workerFields(args, []);
  if (method === 'bot.inspect') return state();
  if (method === 'bot.connect' || method === 'bot.disconnect') return current.session[method === 'bot.connect' ? 'connect' : 'disconnect']();
  if (method === 'shutdown') {
    closing = true;
    for (const [id, entry] of requests) if (id !== request.id && entry.status === 'pending') entry.controller.abort();
    eventSubscriptions.dispose();
    for (const viewer of viewers.values()) void viewer.close();
    viewers.clear();
  for (const owned of applications.values()) void owned.application.dispose();
  applications.clear(); management.clear();
    const result = await current.dispose();
    await Promise.allSettled([...running].filter(job => job !== requests.get(request.id)?.job));
    return result;
  }
  throw new Error('工作进程方法无效。');
}
/** @param {unknown} raw */
async function message(raw) {
  const value = workerJson(raw);
  if (!bot) {
    workerFields(value, ['kind', 'workerRef', 'hostRef', 'botName', 'configuration']);
    if (!startup || value.kind !== 'initialize' || !workerRef(value.workerRef) || !workerRef(value.hostRef) || value.configuration?.bot?.name !== value.botName) throw new Error('工作进程初始化无效。');
    startup = false; workerId = value.workerRef; hostRef = value.hostRef; botName = value.botName; playerTimeoutMs = Math.min(120000, value.configuration.scheduler.defaultTimeoutMs);
    prepareOperationResults();
    bot = createRuntimeBot({ configuration: value.configuration,
      onEvent: () => { if (bot && !closing) void send({ kind: 'state', workerRef: workerId, state: state() }).catch(() => close()); },
      onIssue: issue => { if (!closing) void send({ kind: 'issue', workerRef: workerId, code: issue.code }).catch(() => close()); }
    });
    await send({ kind: 'ready', workerRef: workerId, botName, state: state() }); return;
  }
  if (value.kind === 'cancel') {
    workerFields(value, ['kind', 'workerRef', 'id']);
    if (value.workerRef !== workerId || !workerRequestId(value.id)) throw new Error('取消消息无效。');
    const entry = requests.get(value.id);
    if (entry) {
      entry.controller.abort();
      const owned = applications.get(entry.grantRef);
      if (entry.requestKey !== null && owned?.generation === entry.applicationGeneration) owned.application.cancelRequest(entry.requestKey);
    }
    return;
  }
  workerFields(value, ['kind', 'workerRef', 'botName', 'id', 'generation', 'grantRef', 'method', 'args', 'deadlineNanos']);
  if (value.kind !== 'request' || value.workerRef !== workerId || value.botName !== botName || !workerRequestId(value.id) || !workerRef(value.grantRef) || !workerMethods.includes(value.method) || typeof value.deadlineNanos !== 'string' || !/^[0-9]{1,20}$/.test(value.deadlineNanos)) throw new Error('请求通道归属无效。');
  const fingerprint = JSON.stringify(value), previous = requests.get(value.id);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new Error('请求引用冲突。');
    const generation = grantGeneration(previous.grantRef);
    if (previous.applicationGeneration !== generation) {
      await send({ kind: 'reply', workerRef: workerId, id: value.id, ok: false, data: null, error: { code: 'workerRequestExpired', message: '原应用已关闭，不能复用其请求记录。', uncertain: true }, state: state() }); return;
    }
    if (previous.status === 'done') await send(previous.reply); return;
  }
  if (Number(value.id) <= highestRequest) {
    await send({ kind: 'reply', workerRef: workerId, id: value.id, ok: false, data: null, error: { code: 'workerRequestExpired', message: '请求记录已释放，请检查当前角色和操作。', uncertain: true }, state: state() }); return;
  }
  highestRequest = Number(value.id);
  const requestBytes = Buffer.byteLength(fingerprint);
  if (closing || [...requests.values()].filter(entry => entry.status === 'pending').length >= workerChannelLimits.pending || !reserve(requestBytes + 1200)) {
    await send({ kind: 'reply', workerRef: workerId, id: value.id, ok: false, data: null, error: { code: 'workerCapacity', message: '角色请求已达资源上限。', uncertain: false }, state: state() }); return;
  }
  const entry = { fingerprint, grantRef: value.grantRef, status: /** @type {'pending'|'done'} */ ('pending'), controller: new AbortController(), reply: /** @type {any} */ (null), bytes: requestBytes + 1200, requestKey: /** @type {string|null} */ (null), job: /** @type {Promise<unknown>|null} */ (null), applicationGeneration: grantGeneration(value.grantRef) };
  requests.set(value.id, entry); retainedBytes += entry.bytes;
  let data = null, error = null;
  try {
    if (process.hrtime.bigint() >= BigInt(value.deadlineNanos)) throw new PlayerToolError('requestTimeout', '请求已过期，没有开始新的操作。');
    const independent = ['shutdown', 'player.open', 'player.close', 'player.cancel', 'events.open', 'events.next', 'events.close', 'viewer.close', 'management.open', 'management.close', 'request.inspect', 'bot.inspect', 'bot.disconnect'].includes(value.method) ||
      value.method === 'management.call' && ['bot.status', 'queue.status', 'diagnostics.read', 'bot.disconnect'].includes(value.args?.name);
    if (!independent && value.generation !== workerGeneration(state())) throw new PlayerToolError('sessionChanged', '角色状态已改变，请重新查询。');
    data = await execute(value, value.method, value.args);
    if (entry.controller.signal.aborted && value.method !== 'viewer.close') throw new PlayerToolError('cancelled', '调用已取消，请查询当前操作。', true);
  } catch (caught) { error = failure(caught); }
  let reply;
  try { reply = workerJson({ kind: 'reply', workerRef: workerId, id: value.id, ok: error === null, data: error ? null : data, error, state: state() }); }
  catch { reply = workerJson({ kind: 'reply', workerRef: workerId, id: value.id, ok: false, data: null, error: { code: 'workerResponseCapacity', message: '结果超过传输上限，请检查当前操作。', uncertain: true }, state: state() }); }
  retainedBytes -= entry.bytes; entry.bytes = requestBytes + Buffer.byteLength(JSON.stringify(reply)); entry.reply = reply; entry.status = 'done'; retainedBytes += entry.bytes;
  reserve(0);
  await send(reply);
  if (value.method === 'shutdown') { if (process.connected) process.disconnect(); }
}
process.on('message', raw => {
  const job = message(raw); running.add(job);
  const id = /** @type {any} */ (raw)?.id, entry = typeof id === 'string' ? requests.get(id) : null;
  if (entry) entry.job = job;
  void job.catch(() => { if (!closing || process.connected) process.exitCode = 1; void close(); }).finally(() => running.delete(job));
});
process.once('disconnect', () => { void close(); });
