/** @typedef {import('../contracts/kernel.js').WorkTransaction} WorkTransaction */
/** @typedef {import('../contracts/kernel.js').ActionContext} ActionContext */
/** @typedef {import('../contracts/kernel.js').ContextValidationResult} Validity */
/** @typedef {Readonly<{startMonoMs:number,endMonoMs:number}>} WorkInterval */
/** @typedef {{transaction:WorkTransaction,evidenceRef:object,evidenceHistory:WeakSet<object>,movementRef:object,startMonoMs:number,endMonoMs:number|null,hardDeadlineMonoMs:number,cancelTimer:()=>void,removeAbort:()=>void}} Activity */
/** @typedef {{history:WorkInterval[],active:Set<Activity>}} MovementActivity */

/**
 * 写端只交给可信交互适配器；运动服务仅取得时间区间和当前实际作业。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,describeTransaction:(txnRef:object)=>WorkTransaction|null,validateTransaction:(txnRef:object)=>Validity,verifyActualEvidence:(txnRef:object,evidenceRef:object)=>boolean,getMovementRef:(context:ActionContext)=>object|null,checkMovement:(movementRef:object)=>Validity,onChange?:()=>unknown}} options
 */
export function createWorkActivity({ clock, describeTransaction, validateTransaction, verifyActualEvidence,
  getMovementRef, checkMovement, onChange }) {
  if (!clock || typeof clock.nowMonoMs !== 'function' || typeof clock.scheduleAt !== 'function' ||
      [describeTransaction, validateTransaction, verifyActualEvidence, getMovementRef, checkMovement]
        .some(callback => typeof callback !== 'function') || (onChange !== undefined && typeof onChange !== 'function')) {
    throw new TypeError('实际作业服务的装配端口无效。');
  }
  /** @type {WeakMap<object,Activity>} */
  const transactions = new WeakMap();
  /** @type {WeakSet<object>} */
  const starting = new WeakSet();
  /** @type {WeakSet<Activity>} */let paused = new WeakSet();
  /** @type {WeakMap<object,MovementActivity>} */
  const movements = new WeakMap();
  /** @type {Set<Activity>} */
  const active = new Set();
  let disposed = false;

  function notify() {
    if (!onChange) return;
    try { Promise.resolve(onChange()).catch(() => {}); } catch {}
  }

  /** @param {Activity} activity @param {number} endedMonoMs */
  function stop(activity, endedMonoMs) {
    if (activity.endMonoMs !== null) return false;
    const endMonoMs = Math.max(activity.startMonoMs, Math.min(endedMonoMs, activity.hardDeadlineMonoMs));
    activity.endMonoMs = endMonoMs;
    active.delete(activity);
    activity.cancelTimer();
    activity.removeAbort();
    const movement = movements.get(activity.movementRef);
    if (movement) {
      movement.active.delete(activity);
      if (endMonoMs > activity.startMonoMs) {
        movement.history = mergeIntervals([...movement.history,
          { startMonoMs: activity.startMonoMs, endMonoMs }]);
      }
    }
    return true;
  }

  /** @param {WorkTransaction} transaction @param {object} txnRef @param {number} now */
  function usableTransaction(transaction, txnRef, now) {
    return transaction.txnRef === txnRef && ['dig', 'place'].includes(transaction.kind) &&
      isObject(transaction.lease) && typeof transaction.targetRef === 'string' && transaction.targetRef.length > 0 &&
      Number.isSafeInteger(transaction.targetRevision) && transaction.targetRevision >= 0 &&
      Number.isFinite(transaction.acceptedMonoMs) && transaction.acceptedMonoMs >= 0 && transaction.acceptedMonoMs <= now &&
      Number.isFinite(transaction.hardDeadlineMonoMs) && transaction.hardDeadlineMonoMs > now &&
      transaction.context?.clock === clock && Number.isFinite(transaction.context.deadlineMonoMs) &&
      transaction.context.deadlineMonoMs > now && transaction.context.signal?.aborted === false;
  }

  /** @param {WorkTransaction} a @param {WorkTransaction} b */
  function sameTransaction(a, b) {
    return a.txnRef === b.txnRef && a.kind === b.kind && a.context === b.context && a.lease === b.lease &&
      a.targetRef === b.targetRef && a.targetRevision === b.targetRevision &&
      a.acceptedMonoMs === b.acceptedMonoMs && a.hardDeadlineMonoMs === b.hardDeadlineMonoMs;
  }

  /** @param {Activity} activity @param {number} now */
  function stillValid(activity, now) {
    if (activity.transaction.context.signal.aborted || now >= activity.hardDeadlineMonoMs) return false;
    try {
      const description = describeTransaction(activity.transaction.txnRef);
      return description !== null && sameTransaction(activity.transaction, description) &&
        usableTransaction(description, description.txnRef, now) &&
        validateTransaction(description.txnRef).valid === true &&
        verifyActualEvidence(description.txnRef, activity.evidenceRef) === true &&
        getMovementRef(description.context) === activity.movementRef &&
        !description.context.signal.aborted && clock.nowMonoMs() < activity.hardDeadlineMonoMs;
    } catch { return false; }
  }

  /** @param {boolean} emitChange */
  function reconcile(emitChange) {
    let changed = false;
    for (const activity of [...active]) {
      if (!stillValid(activity, clock.nowMonoMs())) changed = stop(activity, clock.nowMonoMs()) || changed;
    }
    if (changed && emitChange) notify();
    return changed;
  }

  /** @param {object} txnRef @param {object} evidenceRef @param {Activity|null} previous */
  function openInterval(txnRef, evidenceRef, previous) {
    if (disposed) return Object.freeze({ accepted: false, reason: 'disposed' });
    if (!isObject(txnRef)) return Object.freeze({ accepted: false, reason: 'unissuedTransaction' });
    if (!isObject(evidenceRef)) return Object.freeze({ accepted: false, reason: 'unverifiedEvidence' });
    if ((previous ? transactions.get(txnRef)!==previous || !paused.has(previous) || previous.evidenceHistory.has(evidenceRef) : transactions.has(txnRef)) || starting.has(txnRef)) return Object.freeze({ accepted: false, reason: 'duplicateTransaction' });
    starting.add(txnRef);
    /** @type {Activity|null} */
    let opening = null;
    try {
      reconcile(true);
      const now = clock.nowMonoMs();
      const description = describeTransaction(txnRef);
      if (!description || !usableTransaction(description, txnRef, now) || previous && !sameTransaction(previous.transaction,description)) {
        return Object.freeze({ accepted: false, reason: 'invalidTransaction' });
      }
      const transactionValidity = validateTransaction(txnRef);
      if (!transactionValidity.valid) return Object.freeze({ accepted: false, reason: transactionValidity.reason });
      if (verifyActualEvidence(txnRef, evidenceRef) !== true) return Object.freeze({ accepted: false, reason: 'unverifiedEvidence' });
      const movementRef = getMovementRef(description.context);
      if (!isObject(movementRef) || previous && movementRef!==previous.movementRef) return Object.freeze({ accepted: false, reason: 'noMovement' });
      const movementValidity = checkMovement(movementRef);
      if (!movementValidity.valid) return Object.freeze({ accepted: false, reason: movementValidity.reason });
      const finalDescription = describeTransaction(txnRef);
      const finalValidity = validateTransaction(txnRef);
      const finalMovementRef = finalDescription ? getMovementRef(finalDescription.context) : null;
      const startMonoMs = clock.nowMonoMs();
      if (!finalDescription || !sameTransaction(description, finalDescription) ||
          !usableTransaction(finalDescription, txnRef, startMonoMs) ||
          finalMovementRef !== movementRef || !finalValidity.valid || previous && !paused.has(previous)) {
        return Object.freeze({ accepted: false, reason: finalValidity.valid ? 'invalidTransaction' : finalValidity.reason });
      }
      const transaction = Object.freeze({ ...finalDescription });
      const evidenceHistory = previous?.evidenceHistory ?? new WeakSet();
      evidenceHistory.add(evidenceRef);
      /** @type {Activity} */
      const activity = { transaction, evidenceRef, evidenceHistory, movementRef, startMonoMs, endMonoMs: null,
        hardDeadlineMonoMs: Math.min(transaction.hardDeadlineMonoMs, transaction.context.deadlineMonoMs),
        cancelTimer: () => {}, removeAbort: () => {} };
      opening = activity;
      let movement = movements.get(movementRef);
      if (!movement) { movement = { history: [], active: new Set() }; movements.set(movementRef, movement); }
      if(previous)paused.delete(previous);
      transactions.set(txnRef, activity);
      movement.active.add(activity);
      active.add(activity);
      activity.cancelTimer = clock.scheduleAt(activity.hardDeadlineMonoMs, () => {
        if (stop(activity, clock.nowMonoMs())) notify();
      });
      const abort = () => { if (stop(activity, clock.nowMonoMs())) notify(); };
      activity.removeAbort = () => transaction.context.signal.removeEventListener('abort', abort);
      transaction.context.signal.addEventListener('abort', abort, { once: true });
      if (transaction.context.signal.aborted) stop(activity, clock.nowMonoMs());
      notify();
      return Object.freeze({ accepted: true });
    } catch {
      if (opening && stop(opening, clock.nowMonoMs())) notify();
      return Object.freeze({ accepted: false, reason: 'workCheckFailed' });
    } finally {
      starting.delete(txnRef);
    }
  }

  /** @param {object} txnRef @param {object} evidenceRef */
  function beginActualWork(txnRef,evidenceRef){return openInterval(txnRef,evidenceRef,null);}

  /** 暂缺作业观察时截止原区间；新的可信观察只能续记同一原事务。
   * @param {object} txnRef */
  function pauseActualWork(txnRef){
    const previous=transactions.get(txnRef);
    if(!previous||!stop(previous,clock.nowMonoMs()))return false;
    paused.add(previous);notify();return true;
  }
  /** @param {object} txnRef @param {object} evidenceRef */
  function resumeActualWork(txnRef,evidenceRef){
    const previous=transactions.get(txnRef);
    if(!previous||!paused.has(previous))return Object.freeze({accepted:false,reason:'notPaused'});
    return openInterval(txnRef,evidenceRef,previous);
  }
  /** @param {object} txnRef @param {string} [reason] */
  function endActualWork(txnRef, reason = 'ended') {
    const activity = isObject(txnRef) ? transactions.get(txnRef) : undefined;
    if (!activity || !paused.delete(activity) && !stop(activity, clock.nowMonoMs())) return Object.freeze({ ended: false, reason: 'notActive' });
    notify();
    return Object.freeze({ ended: true, reason });
  }

  function refresh() { return reconcile(true); }

  /** @param {string} [reason] */
  function invalidate(reason = 'invalidated') {
    paused=new WeakSet();
    const now = clock.nowMonoMs();
    let changed = false;
    for (const activity of [...active]) changed = stop(activity, now) || changed;
    if (changed) notify();
    return Object.freeze({ changed, reason });
  }

  /** 资格仍按实时时钟核验。核验中结束的作业也只能计到调用方本次采样时刻。
   * @param {object} movementRef @param {number} [sampledMonoMs] @returns {readonly WorkInterval[]} */
  function activeIntervals(movementRef, sampledMonoMs) {
    if (sampledMonoMs !== undefined && (!Number.isFinite(sampledMonoMs) || sampledMonoMs < 0)) {
      throw new RangeError('作业区间的采样时刻无效。');
    }
    reconcile(false);
    const movement = isObject(movementRef) ? movements.get(movementRef) : undefined;
    if (!movement) return Object.freeze([]);
    const until = Math.min(clock.nowMonoMs(), sampledMonoMs ?? Infinity);
    return Object.freeze(mergeIntervals([...movement.history, ...[...movement.active].map(activity => ({
      startMonoMs: activity.startMonoMs,
      endMonoMs: activity.hardDeadlineMonoMs,
    }))], until));
  }

  /** @param {object} movementRef */
  function currentActivity(movementRef) {
    reconcile(false);
    const movement = isObject(movementRef) ? movements.get(movementRef) : undefined;
    const current = movement ? [...movement.active] : [];
    return Object.freeze({ active: current.length > 0,
      hardDeadlineMonoMs: current.length ? current.reduce((deadline, activity) => Math.min(deadline, activity.hardDeadlineMonoMs), Infinity) : null });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    invalidate('disposed');
  }

  return Object.freeze({
    readPort: Object.freeze({ activeIntervals, currentActivity }),
    writePort: Object.freeze({ beginActualWork, pauseActualWork, resumeActualWork, endActualWork, refresh, invalidate, dispose }),
  });
}

/** @param {{startMonoMs:number,endMonoMs:number}[]} intervals @param {number} [until] @returns {WorkInterval[]} */
function mergeIntervals(intervals, until = Infinity) {
  const sorted = intervals.filter(interval => interval.endMonoMs > interval.startMonoMs && interval.startMonoMs < until)
    .sort((a, b) => a.startMonoMs - b.startMonoMs || a.endMonoMs - b.endMonoMs);
  /** @type {{startMonoMs:number,endMonoMs:number}[]} */
  const union = [];
  for (const interval of sorted) {
    const previous = union[union.length - 1];
    const endMonoMs = Math.min(interval.endMonoMs, until);
    if (previous && interval.startMonoMs <= previous.endMonoMs) previous.endMonoMs = Math.max(previous.endMonoMs, endMonoMs);
    else union.push({ startMonoMs: interval.startMonoMs, endMonoMs });
  }
  return union.map(interval => Object.freeze(interval));
}

/** @param {unknown} value @returns {value is object} */
function isObject(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}
