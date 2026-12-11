/** @typedef {{nowMonoMs:()=>number,scheduleAt:(deadlineMonoMs:number,callback:()=>void)=>()=>void}} ScopeClock */
/** @typedef {{deadlineMonoMs:number,signal?:AbortSignal}} CleanupOptions */
/** @typedef {{code:'releaseFailed'|'deadlineExpired'|'aborted'|'scopeStopped'|'cleanupClockFailed'|'cleanupTimerFailed',resource?:object}} ScopeIssue */
/** @typedef {{status:'settled'|'timeout'|'failed',issues:readonly Readonly<ScopeIssue>[],released:readonly object[],pending:readonly object[]}} ScopeResult */
/** @typedef {{records:ResourceRecord[],operation:CleanupOperation|null}} OwnerState */
/** @typedef {{ownerState:OwnerState,resourceRef:object,identity:object,disposer:(resource:object)=>unknown,state:'registered'|'running'|'released'|'failed',outcome:Promise<void>|null,completedMonoMs:number|null,error:unknown}} ResourceRecord */
/** @typedef {{records:ResourceRecord[],deadlineMonoMs:number,finished:boolean,promise:Promise<ScopeResult>,resolve:(result:ScopeResult)=>void,stopped:Promise<void>,stop:()=>void,cancelTimer:()=>void,removeAbort:()=>void}} CleanupOperation */

/**
 * 资源引用是签发的 opaque 对象；真实资源仅供判重及关闭，不进入结果。
 * @param {{clock:ScopeClock,onIssue?:(issue:Readonly<ScopeIssue>,error?:unknown)=>unknown}} options
 */
export function createResourceScope({ clock, onIssue }) {
  if (!clock || typeof clock.nowMonoMs !== 'function' || typeof clock.scheduleAt !== 'function') {
    throw new TypeError('资源作用域需要注入单调时钟。');
  }
  if (onIssue !== undefined && typeof onIssue !== 'function') throw new TypeError('问题接收器必须是函数。');
  /** @type {WeakMap<object,OwnerState>} */
  const owners = new WeakMap();
  /** @type {WeakSet<object>} */
  const identities = new WeakSet();
  /** @type {Set<ResourceRecord>} */
  const activeRecords = new Set();
  /** @type {Set<CleanupOperation>} */
  const activeOperations = new Set();
  /** @type {Set<()=>void>} */
  const changes = new Set();
  /** @type {CleanupOperation|null} */
  let disposal = null;
  let clockFailed=false,lastNow=-Infinity;
  function now() {
    if(clockFailed)throw new Error('清理时钟已失效。');
    const value=clock.nowMonoMs();
    if(!Number.isFinite(value)||value<0||value<lastNow)throw new RangeError('清理时钟无效或倒退。');
    lastNow=value;return value;
  }
  /** @param {unknown} error */
  function failClock(error) {
    clockFailed=true;
    for(const operation of [...activeOperations])finish(operation,'failed',{code:'cleanupClockFailed'});
    report(Object.freeze({code:'cleanupClockFailed'}),error);
  }

  /** @param {Readonly<ScopeIssue>} issue @param {unknown} [error] */
  function report(issue, error) {
    if (!onIssue) return;
    try {
      // 生命周期接收器的异常不能阻断资源释放或形成未消费的拒绝。
      Promise.resolve(onIssue(issue, error)).catch(() => {});
    } catch {}
  }

  function notifyChanges() {
    for (const notify of [...changes]) notify();
  }

  /** @param {CleanupOperation} operation @param {'settled'|'timeout'|'failed'} status @param {ScopeIssue} [reason] */
  function finish(operation, status, reason) {
    if (operation.finished) return;
    operation.finished = true;
    /** @type {ScopeIssue[]} */const releaseIssues=[];
    try{operation.cancelTimer();}catch{releaseIssues.push({code:'cleanupTimerFailed'});}
    try{operation.removeAbort();}catch{releaseIssues.push({code:'cleanupTimerFailed'});}
    if(releaseIssues.length)status='failed';
    activeOperations.delete(operation);
    const released = operation.records.filter(record => record.state === 'released' &&
      record.completedMonoMs !== null && record.completedMonoMs < operation.deadlineMonoMs);
    const releasedSet = new Set(released);
    /** @type {Readonly<ScopeIssue>[]} */
    const issues = operation.records.filter(record => record.state === 'failed' &&
      record.completedMonoMs !== null && record.completedMonoMs < operation.deadlineMonoMs)
      .map(record => Object.freeze({ code: /** @type {const} */ ('releaseFailed'), resource: record.resourceRef }));
    issues.push(...releaseIssues.map(issue=>Object.freeze(issue)));
    if (reason) issues.push(Object.freeze(reason));
    const result = Object.freeze({
      status,
      issues: Object.freeze(issues),
      released: Object.freeze(released.map(record => record.resourceRef)),
      pending: Object.freeze(operation.records.filter(record => !releasedSet.has(record)).map(record => record.resourceRef)),
    });
    operation.stop();
    operation.resolve(result);
    if (reason) report(issues[issues.length - 1]);
    notifyChanges();
  }

  /** @param {CleanupOperation} operation */
  function expired(operation) {
    if (operation.finished) return true;
    let checked;try{checked=now();}catch(error){failClock(error);return true;}
    if (checked >= operation.deadlineMonoMs) {
      finish(operation, 'timeout', { code: 'deadlineExpired' });
      return true;
    }
    return false;
  }

  /** @param {ResourceRecord[]} records @param {CleanupOptions} options */
  function createOperation(records, { deadlineMonoMs, signal }) {
    if (!Number.isFinite(deadlineMonoMs) || deadlineMonoMs < 0) throw new RangeError('清理需要有限的绝对单调期限。');
    /** @type {(result:ScopeResult)=>void} */
    let resolve = () => {};
    /** @type {()=>void} */
    let stop = () => {};
    const promise = new Promise(/** @param {(result:ScopeResult)=>void} done */ done => { resolve = done; });
    const stopped = new Promise(/** @param {(value?:void)=>void} done */ done => { stop = done; });
    /** @type {CleanupOperation} */
    const operation = { records, deadlineMonoMs, finished: false, promise, resolve, stopped, stop,
      cancelTimer: () => {}, removeAbort: () => {} };
    return operation;
  }

  /** @param {CleanupOperation} operation @param {AbortSignal} [signal] */
  function activate(operation, signal) {
    activeOperations.add(operation);
    if (expired(operation)) return;
    if (signal?.aborted) {
      finish(operation, 'timeout', { code: 'aborted' });
      return;
    }
    try{
      const cancel=clock.scheduleAt(operation.deadlineMonoMs,()=>{expired(operation);});
      if(typeof cancel!=='function')throw new TypeError('清理计时器缺少取消端口。');
      operation.cancelTimer=cancel;
      if(operation.finished){try{cancel();}catch(error){report(Object.freeze({code:'cleanupTimerFailed'}),error);}return;}
    }catch(error){finish(operation,'failed',{code:'cleanupTimerFailed'});return;}
    if (signal) {
      const abort = () => finish(operation, 'timeout', { code: 'aborted' });
      operation.removeAbort = () => signal.removeEventListener('abort', abort);
      signal.addEventListener('abort', abort, { once: true });
    }
  }

  /** @param {ResourceRecord} record */
  function start(record) {
    if (record.outcome) return record.outcome;
    /** @type {()=>void} */
    let complete = () => {};
    record.outcome = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { complete = resolve; });
    record.state = 'running';
    /** @param {boolean} succeeded @param {unknown} [error] */
    const finishRecord = (succeeded, error) => {
      try{record.completedMonoMs=now();}
      catch(clockError){record.state='failed';record.completedMonoMs=null;record.error=clockError;complete();failClock(clockError);notifyChanges();return;}
      record.state = succeeded ? 'released' : 'failed';
      record.error = error;
      if (succeeded) activeRecords.delete(record);
      else if ([...activeOperations].some(operation => operation.records.includes(record))) {
        report(Object.freeze({ code: 'releaseFailed', resource: record.resourceRef }), error);
      }
      complete();
      notifyChanges();
    };
    try {
      Promise.resolve(record.disposer(record.identity)).then(
        () => finishRecord(true), error => finishRecord(false, error));
    } catch (error) {
      finishRecord(false, error);
    }
    return record.outcome;
  }

  /** @param {CleanupOperation} operation */
  async function waitForChange(operation) {
    /** @type {()=>void} */
    let notify = () => {};
    const changed = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { notify = resolve; });
    changes.add(notify);
    try { await Promise.race([changed, operation.stopped]); }
    finally { changes.delete(notify); }
  }

  /** @param {CleanupOperation} operation */
  async function drainOwner(operation) {
    while (!expired(operation)) {
      const record = operation.records.find(item => item.state === 'registered' || item.state === 'running');
      if (!record) { finish(operation, 'settled'); return; }
      if (disposal) {
        if (disposal.finished) { finish(operation, 'timeout', { code: 'scopeStopped' }); return; }
        await waitForChange(operation);
      } else {
        await Promise.race([start(record), operation.stopped]);
      }
    }
  }

  /** @param {CleanupOperation} operation */
  async function drainScope(operation) {
    for (const record of operation.records) {
      if (expired(operation)) return;
      if (record.state === 'released' || record.state === 'failed') continue;
      const ownerOperation = record.ownerState.operation;
      if (ownerOperation?.finished) {
        finish(operation, 'timeout', { code: 'scopeStopped' });
        return;
      }
      await Promise.race([start(record), operation.stopped, ...(ownerOperation ? [ownerOperation.stopped] : [])]);
      if (expired(operation)) return;
      if (record.state === 'registered' || record.state === 'running') {
        finish(operation, 'timeout', { code: 'scopeStopped' });
        return;
      }
    }
    if (!expired(operation)) finish(operation, 'settled');
  }

  /**
   * 相同函数可关闭不同资源；只拒绝明确的资源对象 identity 重复登记。
   * @param {object} owner
   * @param {(resource:object)=>unknown} disposer
   * @param {object} [resourceIdentity]
   * @returns {object} 结果使用的资源引用。
   */
  function register(owner, disposer, resourceIdentity) {
    assertObject(owner, '资源所有者');
    if (typeof disposer !== 'function') throw new TypeError('资源关闭器必须是函数。');
    if (disposal) throw new Error('资源作用域已经开始关闭。');
    let ownerState = owners.get(owner);
    if (ownerState?.operation) throw new Error('资源所有者已经开始清理。');
    const resourceRef = Object.freeze({});
    const identity = resourceIdentity === undefined ? resourceRef : resourceIdentity;
    assertObject(identity, '资源 identity');
    if (identities.has(identity)) throw new Error('同一资源不能重复登记。');
    identities.add(identity);
    if (!ownerState) {
      ownerState = { records: [], operation: null };
      owners.set(owner, ownerState);
    }
    /** @type {ResourceRecord} */
    const record = { ownerState, resourceRef, identity, disposer, state: 'registered', outcome: null,
      completedMonoMs: null, error: undefined };
    ownerState.records.unshift(record);
    activeRecords.add(record);
    return resourceRef;
  }

  /** @param {object} owner @param {CleanupOptions} [options] @returns {Promise<ScopeResult>} */
  function settle(owner, options) {
    assertObject(owner, '资源所有者');
    const ownerState = owners.get(owner);
    if (!ownerState) throw new Error('资源所有者未登记。');
    if (ownerState.operation) return ownerState.operation.promise;
    if (!options) throw new TypeError('首次清理需要明确期限。');
    const operation = createOperation([...ownerState.records], options);
    ownerState.operation = operation;
    activate(operation, options.signal);
    if (!operation.finished) void drainOwner(operation).catch(error=>{failClock(error);});
    return operation.promise;
  }

  /** @param {CleanupOptions} [options] @returns {Promise<ScopeResult>} */
  function dispose(options) {
    if (disposal) return disposal.promise;
    if (!options) throw new TypeError('首次关闭需要明确期限。');
    const records = [...activeRecords].reverse();
    // 全域收尾不能把已开始的所有者清理延长为第二轮。
    const deadlineMonoMs = records.reduce((deadline, record) => Math.min(deadline,
      record.ownerState.operation?.deadlineMonoMs ?? deadline), options.deadlineMonoMs);
    const operation = createOperation(records, { ...options, deadlineMonoMs });
    disposal = operation;
    if (records.length === 0) {
      finish(operation, 'settled');
      return operation.promise;
    }
    activate(operation, options.signal);
    notifyChanges();
    if (!operation.finished) void drainScope(operation).catch(error=>{failClock(error);});
    return operation.promise;
  }

  return Object.freeze({ register, settle, dispose });
}

/** @param {unknown} value @param {string} label @returns {asserts value is object} */
function assertObject(value, label) {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) {
    throw new TypeError(`${label}必须使用对象 identity。`);
  }
}
