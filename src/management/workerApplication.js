import { randomUUID } from 'node:crypto';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';
import { currentWorker,WorkerChannelError } from '../contracts/worker-channel.js';
import { ManagementOperationError, managementOperationSpecs, parseManagementOperation, projectManagementConfiguration, projectManagementBot } from './application.js';

/** @typedef {import('../contracts/worker-channel.js').WorkerBotClient} Worker */
/** @typedef {{ref:string,opening:Promise<unknown>,recoveryRef:string|null,recovering:boolean,lastError:WorkerChannelError|null}} Binding */
/** @typedef {{identity:object,principalRef:string,lifetime:AbortController,bindings:Map<Worker,Binding>,release:()=>void,closing:Promise<Readonly<{status:'closed'|'failed'}>>|null}} Scope */

/** 管理身份只在主进程核证；子进程另核私有授权、角色和Bot归属，不接收登录凭据。
 * @param {{workers:readonly import('../contracts/worker-channel.js').WorkerRoute[],authorization:ReturnType<typeof import('./webAuthorization.js').createWebAuthorization>,configuration:any,cleanupTimeoutMs?:number}} options */
export function createWorkerManagementApplication({ workers, authorization, configuration, cleanupTimeoutMs = 5000 }) {
  const known = new Map(workers.map(worker => [worker.name, worker])), stable = projectManagementConfiguration(configuration);
  if (known.size !== workers.length || !Number.isSafeInteger(cleanupTimeoutMs) || cleanupTimeoutMs < 1 || cleanupTimeoutMs > 120000) throw new TypeError('管理worker配置或关闭期限无效。');
  /** @type {WeakMap<object,Scope>} */ const scopes = new WeakMap();
  /** @type {Set<Scope>} */ const active = new Set();
  /** @type {Set<Promise<Readonly<{status:'closed'|'failed'}>>>} */ const closingScopes = new Set();
  let stopped = false, cleanupFailed = false;
  /** @type {Promise<Readonly<{status:'closed'|'failed'}>>|null} */ let disposal = null;

  /** @param {Scope} scope */
  function closeScope(scope) {
    if (scope.closing) return scope.closing;
    /** @type {(result:Readonly<{status:'closed'|'failed'}>)=>void} */ let resolve = () => {};
    scope.closing = new Promise(done => { resolve = done; }); closingScopes.add(scope.closing);
    scope.lifetime.abort(); scope.release();
    void Promise.allSettled([...scope.bindings].map(async ([worker, owned]) => {
      if (!worker.inspect().exited) await worker.invoke('management.close', { applicationRef: owned.ref }, { timeoutMs: cleanupTimeoutMs });
    })).then(results => {
      const failed = results.some(result => result.status === 'rejected'); cleanupFailed ||= failed;
      active.delete(scope); closingScopes.delete(/** @type {Promise<Readonly<{status:'closed'|'failed'}>>} */ (scope.closing));
      resolve(Object.freeze({ status: failed ? 'failed' : 'closed' }));
    });
    return scope.closing;
  }
  /** @param {object} identity */
  function scopeFor(identity) {
    authorization.describe(identity);
    const old = scopes.get(identity); if (old) return old;
    if (stopped) throw new ManagementOperationError('serviceUnavailable', '管理服务已经关闭。');
    /** @type {Scope} */ const scope = { identity, principalRef: randomUUID(), lifetime: new AbortController(), bindings: new Map(), release: () => {}, closing: null };
    scopes.set(identity, scope); active.add(scope);
    try {
      scope.release = authorization.subscribe(identity, () => closeScope(scope));
      authorization.describe(identity); return scope;
    } catch (error) { void closeScope(scope); throw error; }
  }
  /** @param {Scope} scope @param {Worker} worker @param {Binding} owned */
  async function recoverBinding(scope, worker, owned) {
    const requestRef = owned.recoveryRef, original = owned.lastError;
    if (!requestRef || !original) throw new WorkerChannelError('workerRequestExpired', true);
    try {
      const recovered = /** @type {any} */ (await worker.invoke('request.inspect', { requestId: requestRef }, { signal: scope.lifetime.signal }));
      if (recovered.status === 'done') {
        if (recovered.reply.ok) { owned.recoveryRef = null; owned.lastError = null; return recovered.reply.data; }
        const error = new WorkerChannelError(recovered.reply.error.code, recovered.reply.error.uncertain, null, recovered.reply.error.message);
        if (!error.uncertain && scope.bindings.get(worker) === owned) scope.bindings.delete(worker);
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
  /** @param {Scope} scope @param {Worker} worker */
  function binding(scope, worker) {
    let owned = scope.bindings.get(worker);
    if (owned?.recoveryRef && !owned.recovering) {
      const current = owned;
      current.recovering = true;
      current.opening = recoverBinding(scope, worker, current).finally(() => { current.recovering = false; });
      void current.opening.catch(() => {}); return current;
    }
    if (owned) return owned;
    const roles = authorization.describe(scope.identity).roles.filter(role => role === 'manager' || role === 'developer');
    if (scope.closing || stopped || !roles.length) throw new ManagementOperationError('forbidden', '当前身份无权管理角色。');
    const ref = randomUUID();
    owned = { ref, opening: Promise.resolve(), recoveryRef: null, recovering: true, lastError: null };
    scope.bindings.set(worker, owned); const current = owned;
    current.opening = Promise.resolve().then(() => worker.invoke('management.open', { applicationRef: ref, principalRef: scope.principalRef, roles }, { signal: scope.lifetime.signal })).catch(async error => {
      if (error instanceof WorkerChannelError && error.uncertain && error.requestRef) {
        current.recoveryRef = error.requestRef; current.lastError = error;
        return recoverBinding(scope, worker, current);
      }
      if (scope.bindings.get(worker) === current) scope.bindings.delete(worker);
      throw error;
    }).finally(() => { current.recovering = false; });
    void current.opening.catch(() => {}); return current;
  }
  /** @param {unknown} error */
  function failure(error) {
    if (!(error instanceof WorkerChannelError)) return error;
    if (error.code === 'itemRulesUnavailable') return new ManagementOperationError(error.code, error.message, false);
    const code = error.code === 'workerRequestTimeout' ? 'requestTimeout' : error.code === 'cancelled' ? 'cancelled' :
      error.code.startsWith('worker') ? 'botUnavailable' : error.code;
    return new ManagementOperationError(code, code === 'requestTimeout' ? '请求已到期，请查询角色状态。' : code === 'cancelled' ? '请求已取消，请查询角色状态。' : '角色管理通道当前不可用。', error.uncertain);
  }
  /** @param {object} identity */
  function listSpecs(identity) {
    const roles = authorization.describe(identity).roles;
    return managementOperationSpecs.filter(spec => roles.includes(spec.role));
  }
  /** @param {object} identity @param {string} name @param {unknown} input @param {import('../contracts/management-application.js').ManagementRequest} [request] */
  async function call(identity, name, input, request = {}) {
    const { definition, selected } = parseManagementOperation(name, input);
    authorization.requireRole(identity, definition.role, selected);
    if (stopped || request.signal !== undefined && !(request.signal instanceof AbortSignal) ||
        request.deadlineNanos !== undefined && (typeof request.deadlineNanos !== 'bigint' || request.deadlineNanos <= 0n)) throw new ManagementOperationError('invalidRequest', '管理请求上下文不可用。');
    const scope = scopeFor(identity), controller = new AbortController();
    let submitted = false;
    const abort = () => controller.abort();
    scope.lifetime.signal.addEventListener('abort', abort, { once: true }); request.signal?.addEventListener('abort', abort, { once: true });
    function current() {
      authorization.requireRole(identity, definition.role, selected);
      if (scope.closing || stopped || scope.lifetime.signal.aborted || request.signal?.aborted || controller.signal.aborted) throw new ManagementOperationError('cancelled', '管理请求已经取消。', submitted);
      if (request.deadlineNanos !== undefined && process.hrtime.bigint() >= request.deadlineNanos) throw new ManagementOperationError('requestTimeout', submitted ? '调用已到期，请查询角色状态。' : '调用接纳期限已过，未开始新的管理操作。', submitted);
    }
    /** @param {import('../contracts/worker-channel.js').WorkerRoute} route @param {string} operation */
    async function invoke(route, operation) {
      current();
      const worker=currentWorker(route);
      if (worker.inspect().exited && operation === 'bot.status') {
        const state = worker.inspect().state?.session;
        if (!state) throw new ManagementOperationError('botUnavailable', '没有可用的角色状态。');
        return projectManagementBot(worker, { ...state, state: state.state === 'disposed' ? 'disposed' : 'isolated', isolated: true });
      }
      const owned = binding(scope, worker); await owned.opening; current();
      submitted ||= operation === 'bot.connect' || operation === 'bot.disconnect';
      const value = await worker.invoke('management.call', { name: operation, arguments: { botName: worker.name } },
        { grantRef: owned.ref, signal: controller.signal, deadlineNanos: request.deadlineNanos });
      current(); return value;
    }
    try {
      current(); const permitted = authorization.describe(identity).botNames;
      let result;
      if (name === 'configuration.read') result = { configuration: stable,
        bots: permitted.map(botName => known.get(botName)).filter(worker=>worker!==undefined).map(worker => ({ name: worker.name, username: worker.username })) };
      else if (name === 'bots.list') {
        const bots = [];
        for (const botName of permitted) { const worker = known.get(botName); if (worker) bots.push(await invoke(worker, 'bot.status')); }
        result = { bots };
      } else {
        const worker = selected === null ? null : known.get(selected);
        if (!worker) throw new ManagementOperationError('botUnavailable', '指定Bot当前不可用。');
        result = await invoke(worker, name);
      }
      current(); return snapshotBoundedJson(result);
    } catch (error) { throw failure(error); }
    finally {
      scope.lifetime.signal.removeEventListener('abort', abort); request.signal?.removeEventListener('abort', abort);
    }
  }
  return Object.freeze({ listSpecs, call,
    dispose() {
      if (disposal) return disposal; stopped = true;
      /** @type {(result:Readonly<{status:'closed'|'failed'}>)=>void} */ let resolve = () => {};
      disposal = new Promise(done => { resolve = done; });
      for (const scope of [...active]) void closeScope(scope);
      void Promise.all([...closingScopes]).then(() => { resolve(Object.freeze({ status: cleanupFailed ? 'failed' : 'closed' })); });
      return disposal;
    }
  });
}
