import { createWorkerPlayerEvents } from './workerEvents.js';
import { findPlayerIntent } from '../contracts/player-catalog.js';
import { requestAdmission } from '../contracts/request-admission.js';
import { randomUUID, createHash } from 'node:crypto';
import { createPlayerApplication, playerToolSpecs, validatePlayerParameters, PlayerToolError } from './playerTools.js';
import { validatePlayerResult } from './playerResults.js';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';
import { copyAcceptedOperation } from '../contracts/player-results.js';
import { WorkerChannelError } from '../contracts/worker-channel.js';

/** 主进程只路由已授权角色；游戏状态、原语、队列与操作归属仍由对应worker的玩家application持有。
 * @param {{workers:readonly import('../contracts/worker-channel.js').WorkerBotClient[],allowedBotNames:readonly string[],defaultBotName:string|null,maxTimeoutMs?:number,cleanupTimeoutMs?:number}} options */
export function createWorkerPlayerApplication({ workers, allowedBotNames, defaultBotName, maxTimeoutMs = 120000, cleanupTimeoutMs = 5000 }) {
  const names = new Map(workers.map(worker => [worker.name, worker]));
  if (names.size !== workers.length || new Set(allowedBotNames).size !== allowedBotNames.length || allowedBotNames.some(name => !names.has(name)) ||
      defaultBotName !== null && !allowedBotNames.includes(defaultBotName) || !Number.isSafeInteger(maxTimeoutMs) || maxTimeoutMs < 2 || maxTimeoutMs > 120000 || !Number.isSafeInteger(cleanupTimeoutMs) || cleanupTimeoutMs < 1 || cleanupTimeoutMs > 120000) throw new TypeError('worker角色配置或期限无效。');
  /** @type {Map<string,import('../contracts/worker-channel.js').WorkerBotClient>} */ const roles = new Map();
  /** @type {Map<string,string>} */ const byName = new Map();
  for (const name of allowedBotNames) { const ref = randomUUID(); roles.set(ref, /** @type {import('../contracts/worker-channel.js').WorkerBotClient} */ (names.get(name))); byName.set(name, ref); }
  const staticApplication = createPlayerApplication({ bots: [], allowedBotNames: [], defaultBotName: null, maxTimeoutMs });
  const lifetime = new AbortController();
  /** @typedef {{ref:string,opening:Promise<unknown>,recoveryRef:string|null,recovering:boolean,lastError:WorkerChannelError|null}} Binding */
  /** @type {Map<import('../contracts/worker-channel.js').WorkerBotClient,Binding>} */ const bindings = new Map();
  /** @type {Map<string,Set<{controller:AbortController,worker:import('../contracts/worker-channel.js').WorkerBotClient|null,ref:string|null}>>} */ const pending = new Map();
  /** @typedef {{worker:import('../contracts/worker-channel.js').WorkerBotClient,fingerprint:string,inFlight:number,accepted:boolean,uncertain:boolean,released:boolean,operationRef:string|null}} ActionOwner */
  /** @type {Map<string,ActionOwner>} */ const actionOwners = new Map();
  /** @type {Map<string,{operation:import('../contracts/player-application.js').PlayerOperation,worker:import('../contracts/worker-channel.js').WorkerBotClient,ref:string}>} */ const accepted = new Map();
  let disposed = false;
  /** @type {Promise<Readonly<{status:'closed'|'failed'}>>|null} */ let disposal = null;
  /** @param {Record<string,any>} args */
  function select(args) {
    const ref = args.roleRef ?? (defaultBotName === null ? null : byName.get(defaultBotName)), worker = roles.get(ref);
    if (!worker) throw new PlayerToolError('roleRequired', '请选择有权使用的角色。');
    return worker;
  }
  /** @param {import('../contracts/worker-channel.js').WorkerBotClient} worker @param {Binding} owned */
  async function recoverBinding(worker, owned) {
    const requestRef = owned.recoveryRef, original = owned.lastError;
    if (!requestRef || !original) throw new WorkerChannelError('workerRequestExpired', true);
    try {
      const recovered = /** @type {any} */ (await worker.invoke('request.inspect', { requestId: requestRef }, { signal: lifetime.signal }));
      if (recovered.status === 'done') {
        if (recovered.reply.ok) { owned.recoveryRef = null; owned.lastError = null; return recovered.reply.data; }
        const error = new WorkerChannelError(recovered.reply.error.code, recovered.reply.error.uncertain, null, recovered.reply.error.message);
        if (!error.uncertain && bindings.get(worker) === owned) bindings.delete(worker);
        else owned.lastError = error;
        throw error;
      }
      throw original;
    } catch (error) {
      // 原始 open 的接纳结果仍未知时，inspect 自身失败不能证明 application 未创建；
      // 保留同一 applicationRef 与 recoveryRef，后续继续查询，避免重复建立副作用。
      if (error instanceof WorkerChannelError) owned.lastError = error.uncertain ? error : original;
      throw error;
    }
  }
  /** @param {import('../contracts/worker-channel.js').WorkerBotClient} worker */
  function binding(worker) {
    let owned = bindings.get(worker);
    if (owned?.recoveryRef && !owned.recovering) {
      const current = owned;
      current.recovering = true;
      current.opening = recoverBinding(worker, current).finally(() => { current.recovering = false; });
      void current.opening.catch(() => {});
      return current;
    }
    if (!owned) {
      const ref = randomUUID();
      owned = { ref, opening: Promise.resolve(), recoveryRef: null, recovering: true, lastError: null };
      bindings.set(worker, owned);
      const current = owned;
      current.opening = Promise.resolve().then(() => worker.invoke('player.open', { applicationRef: ref }, { signal: lifetime.signal })).catch(async error => {
        if (error instanceof WorkerChannelError && error.uncertain && error.requestRef) {
          current.recoveryRef = error.requestRef; current.lastError = error;
          return recoverBinding(worker, current);
        }
        if (bindings.get(worker) === current) bindings.delete(worker);
        throw error;
      }).finally(() => { current.recovering = false; });
      void current.opening.catch(() => {}); owned = current;
    }
    return owned;
  }
  /** @param {import('../contracts/worker-channel.js').WorkerBotClient} worker */
  async function connection(worker, /** @type {import('../contracts/player-application.js').PlayerRequest} */ request) {
    const observed = worker.inspect();
    if (observed.exited) return { state: observed.state?.session?.state === 'disposed' ? 'disposed' : 'isolated', gameVersion: '1.21.1', dimension: null, ready: false };
    const value = /** @type {any} */ (await worker.invoke('bot.inspect', {}, { signal: request.signal, deadlineNanos: request.deadlineNanos }));
    const state = value.session;
    return { state: state.state, gameVersion: state.gameVersion, dimension: state.dimensionRef, ready: state.state === 'ready' && !state.isolated };
  }
  /** @param {unknown} error */
  function failure(error) {
    if (error instanceof PlayerToolError) return error;
    if (error instanceof WorkerChannelError) {
      if (error.code === 'workerRequestTimeout') return new PlayerToolError('requestTimeout', '调用接纳期限已过，请查询当前操作。', error.uncertain);
      if (error.code === 'cancelled') return new PlayerToolError('cancelled', '调用已经取消，请查询当前角色或操作。', error.uncertain);
      if (!error.code.startsWith('worker')) return new PlayerToolError(error.code, error.message, error.uncertain);
      return new PlayerToolError('sessionUnavailable', '角色执行连接当前不可用，请查询角色与操作状态。', error.uncertain);
    }
    return new PlayerToolError('observationUnavailable', '当前没有可用的对应游戏状态。');
  }
  /** @param {string} key @param {unknown} value @param {import('../contracts/worker-channel.js').WorkerBotClient} worker @param {string} ref */
  function remember(key, value, worker, ref) {
    const operation = copyAcceptedOperation(/** @type {any} */ (value)?.kind === 'accepted' ? /** @type {any} */ (value).operation : null);
    if (operation) {
      accepted.set(key, { operation, worker, ref });
      while (accepted.size > 4096) accepted.delete(/** @type {string} */ (accepted.keys().next().value));
    }
  }
  /** @param {string} name @param {unknown} input @param {import('../contracts/player-application.js').PlayerRequest} request */
  async function call(name, input, request) {
    const admission = requestAdmission(request, process.hrtime.bigint());
    if (disposed || admission) throw new PlayerToolError(admission ?? 'invalidRequest', admission === 'requestTimeout' ? '调用接纳期限已过，未开始新的操作。' : admission === 'cancelled' ? '调用已经取消。' : '调用上下文不可用。');
    if (!playerToolSpecs.some(tool => /** @type {any} */ (tool).name === name)) throw new PlayerToolError('unknownTool', '没有这个玩家工具。');
    const args = validatePlayerParameters(input, name), key = name + '.' + args.intent, controller = new AbortController();
    const entry = { controller, worker: /** @type {import('../contracts/worker-channel.js').WorkerBotClient|null} */ (null), ref: /** @type {string|null} */ (null) };
    const calls = pending.get(request.requestKey) ?? new Set(); calls.add(entry); pending.set(request.requestKey, calls);
    const abort = () => controller.abort(); request.signal.addEventListener('abort', abort, { once: true });
    const currentRequest = { ...request, signal: controller.signal };
    /** @type {ActionOwner|null} */ let actionOwner = null;
    let submitted = false;
    try {
      if (disposed || request.signal.aborted) controller.abort();
      if (key === 'get_game_context.roles') {
        const entries = args.roleRef === undefined ? [...roles] : [[args.roleRef, select(args)]];
        const items = await Promise.all(entries.map(async ([roleRef, worker]) => {
          const target = /** @type {import('../contracts/worker-channel.js').WorkerBotClient} */ (worker);
          return { roleRef, name: target.name, username: target.username, ...await connection(target, currentRequest) };
        }));
        if (disposed || controller.signal.aborted) throw new PlayerToolError('cancelled', '调用已经取消。');
        return /** @type {import('../contracts/player-application.js').PlayerResult} */ (validatePlayerResult(name, { kind: 'result', outcome: 'achieved', data: { roles: items } }, args.intent));
      }
      if (['get_game_context.capabilities', 'query_rules.items', 'query_rules.item'].includes(key) && args.roleRef === undefined) return await staticApplication.call(name, args, currentRequest);
      const worker = select(args), { roleRef: _roleRef, ...arguments_ } = args;
      if (key === 'wait_for.duration') {
        const budget = arguments_.timeoutMs ?? maxTimeoutMs;
        if (budget > maxTimeoutMs || arguments_.durationMs >= budget) throw new PlayerToolError('invalidParameters', '等待时长必须小于本次动作期限。');
        arguments_.timeoutMs = budget;
      }
      const execution = findPlayerIntent(name, args.intent)?.execution;
      if (execution === 'queuedAction' || execution === 'persistentAction') {
        const normalized = Object.fromEntries(Object.entries(arguments_).sort(([a], [b]) => a.localeCompare(b)));
        const fingerprint = createHash('sha256').update(JSON.stringify({ name, args: normalized })).digest('hex'), previous = actionOwners.get(request.requestKey);
        if (previous && (previous.worker !== worker || previous.fingerprint !== fingerprint)) throw new PlayerToolError('requestConflict', '此请求标识已用于其他角色或动作。');
        if (!previous && actionOwners.size >= 4096) throw new PlayerToolError('actionUnavailable', '保留的动作请求已满，请先查询已有操作。');
        actionOwner = previous ?? { worker, fingerprint, inFlight: 0, accepted: false, uncertain: false, released: false, operationRef: null };
        if (!previous) actionOwners.set(request.requestKey, actionOwner);
        actionOwner.inFlight++;
      }
      const owned = binding(worker); entry.worker = worker; entry.ref = owned.ref;
        await owned.opening;
        const currentAdmission = requestAdmission(request, process.hrtime.bigint());
        if (disposed || currentAdmission || controller.signal.aborted) throw new PlayerToolError(currentAdmission ?? 'cancelled', '调用已取消或超过接纳期限。');
        let result;
        try { submitted = true; result = await worker.invoke('player.call', { name, arguments: arguments_, requestKey: request.requestKey }, { grantRef: owned.ref, signal: controller.signal, deadlineNanos: request.deadlineNanos }); }
        catch (error) {
          if (!(error instanceof WorkerChannelError) || !error.uncertain || !error.requestRef || controller.signal.aborted || worker.inspect().exited || worker.inspect().stopping) throw error;
          const recovered = /** @type {any} */ (await worker.invoke('request.inspect', { requestId: error.requestRef }, { grantRef: owned.ref, signal: controller.signal }));
          if (recovered.status !== 'done') throw error;
          if (!recovered.reply.ok) throw new WorkerChannelError(recovered.reply.error.code, recovered.reply.error.uncertain, null, recovered.reply.error.message);
          result = recovered.reply.data;
        }
        const projected = validatePlayerResult(name, result, args.intent); remember(request.requestKey, projected, worker, owned.ref);
        if (actionOwner && /** @type {any} */ (projected).operation) { actionOwner.accepted = true; actionOwner.operationRef = /** @type {any} */ (projected).operation.ref; }
        if (key === 'inspect_operations.status' && arguments_.acknowledgeTerminal === true && /** @type {any} */ (projected).data?.acknowledged === true) {
          for (const [ownerKey, owner] of actionOwners) if (owner.worker === worker && owner.operationRef === arguments_.operationRef) {
            owner.released = true; if (owner.inFlight === 0) actionOwners.delete(ownerKey);
          }
          for (const [acceptedKey, entry] of accepted) if (entry.worker === worker && entry.operation.ref === arguments_.operationRef) accepted.delete(acceptedKey);
        }
        if (disposed || request.signal.aborted || controller.signal.aborted) throw new PlayerToolError('cancelled', '调用已经取消，请查询当前操作。', true);
        return /** @type {import('../contracts/player-application.js').PlayerResult} */ (projected);
    } catch (error) {
      if (actionOwner && submitted && /** @type {any} */ (error)?.uncertain !== false) actionOwner.uncertain = true;
      throw failure(error);
    }
    finally {
      if (actionOwner && --actionOwner.inFlight === 0 && (actionOwner.released || !actionOwner.accepted && !actionOwner.uncertain)) actionOwners.delete(request.requestKey);
      request.signal.removeEventListener('abort', abort); calls.delete(entry); if (!calls.size) pending.delete(request.requestKey); }
  }
  /** @param {string} requestKey */
  function cancelRequest(requestKey) {
    let known = false;
    for (const entry of pending.get(requestKey) ?? []) { known = true; entry.controller.abort(); }
    const owned = accepted.get(requestKey);
    if (owned && !owned.worker.inspect().exited && !owned.worker.inspect().stopping) {
      known = true; void owned.worker.invoke('player.cancel', { requestKey }, { grantRef: owned.ref }).catch(() => {});
    }
    return known;
  }
  const asyncEvents = createWorkerPlayerEvents({ workers: names, roleByName: byName, binding, signal: lifetime.signal, cleanupTimeoutMs });
  return Object.freeze({ asyncEvents, listTools: () => playerToolSpecs, call, cancelRequest, getAcceptedOperation: (/** @type {string} */ key) => accepted.get(key)?.operation ?? null,
    dispose() {
      if (disposal) return disposal; disposed = true;
      /** @type {(value:Readonly<{status:'closed'|'failed'}>)=>void} */ let resolve = () => {};
      disposal = new Promise(done => { resolve = done; });
      lifetime.abort();
      for (const calls of pending.values()) for (const entry of calls) entry.controller.abort();
      void Promise.allSettled([asyncEvents.dispose(), staticApplication.dispose(), ...[...bindings].map(async ([worker, owned]) => {
        if (!worker.inspect().exited) await worker.invoke('player.close', { applicationRef: owned.ref }, { timeoutMs: cleanupTimeoutMs });
      })]).then(results => { resolve(Object.freeze({ status: results.some(result => result.status === 'rejected' || result.value?.status === 'failed') ? 'failed' : 'closed' })); });
      return disposal;
    }
  });
}
