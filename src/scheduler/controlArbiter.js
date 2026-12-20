/** @typedef {import('../contracts/kernel.js').ClockPort} ClockPort */
/** @typedef {import('../contracts/kernel.js').SessionScope} SessionScope */
/** @typedef {import('../contracts/kernel.js').SessionSnapshot} SessionSnapshot */
/** @typedef {import('../contracts/kernel.js').ActionContext} ActionContext */
/** @typedef {import('../contracts/kernel.js').ContextValidationResult} ContextValidationResult */
/** @typedef {import('../contracts/kernel.js').ControlResource} ControlResource */
/** @typedef {import('../contracts/kernel.js').ControlKey} ControlKey */
/** @typedef {import('../contracts/kernel.js').ControlKeys} ControlKeys */
/** @typedef {import('../contracts/kernel.js').ControlView} ControlView */
/** @typedef {import('../contracts/kernel.js').ControlFrame} ControlFrame */
/** @typedef {import('../contracts/kernel.js').LeaseState} LeaseState */
/** @typedef {import('../contracts/kernel.js').ControlLease} ControlLease */
/** @typedef {import('../contracts/kernel.js').ControlContributor} ControlContributor */
/** @typedef {import('../contracts/kernel.js').SafetyHold} SafetyHold */
/** @typedef {import('../contracts/kernel.js').ControlResult} ControlResult */
/** @typedef {Omit<ControlFrame,'validUntilMonoMs'>} FrameInput */
/** @typedef {{status:'accepted',validUntilMonoMs:number}|{status:'expired'|'rejected',reason:string}} FrameApplication */
/** @typedef {{lease:ControlLease,context:ActionContext,resources:readonly ControlResource[],cell:{state:LeaseState},cancelExpiry:()=>void,removeAbort:()=>void,cancelFrame:()=>void,frame:ControlFrame|null,frameContext:ActionContext|null,lastFrameRevision:number}} LeaseRecord */
/** @typedef {{token:object,lease:ControlLease,context:ActionContext,corrected?:SessionScope,active:boolean,closed:boolean,deadline:number,cancel:()=>void}} RecoveryReservation */
/** @typedef {{clock:ClockPort,getSnapshot:()=>SessionSnapshot,validateContext:(context:ActionContext)=>ContextValidationResult,writeFrame:(frame:ControlFrame|null,contributors:readonly ControlContributor[])=>void,settleOwner:(ownerOperationRef:string,cleanupDeadlineMonoMs:number)=>Promise<{settled:boolean}>,isolate:(reason:string)=>void,maxInputDurationMs:number,cleanupTimeoutMs:number}} ArbiterOptions */

export const CONTROL_RESOURCES = Object.freeze(/** @type {ControlResource[]} */ (['motion', 'view', 'hand', 'equipment', 'itemUse', 'window', 'terrain', 'chat', 'wake', 'dismount']));
export const CONTROL_KEYS = Object.freeze(/** @type {ControlKey[]} */ (['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']));

/** @returns {ControlKeys} */
function zeroKeys() {
  return Object.freeze({ forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false });
}

/** @param {unknown} value */
function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof (/** @type {{then?:unknown}} */ (value)).then === 'function';
}

/** @param {ArbiterOptions} options */
export function createControlArbiter({ clock, getSnapshot, validateContext, writeFrame, settleOwner, isolate, maxInputDurationMs, cleanupTimeoutMs }) {
  if (!Number.isSafeInteger(maxInputDurationMs) || maxInputDurationMs < 1) throw new RangeError('输入期限上限必须为正安全整数毫秒。');
  if (!Number.isInteger(cleanupTimeoutMs) || cleanupTimeoutMs < 1) throw new RangeError('清理期限必须为正整数毫秒。');
  /** @type {Map<string,LeaseRecord>} */
  const owners = new Map();
  /** @type {Map<ControlResource,LeaseRecord>} */
  const resourceOwners = new Map();
  /** @type {WeakMap<ControlLease,LeaseRecord>} */
  const leases = new WeakMap();
  /** @type {Set<SafetyHold>} */
  const holds = new Set();
  /** @type {Set<RecoveryReservation>} */ const recoveries = new Set();
  /** @type {WeakMap<object,RecoveryReservation>} */ const recoveryTokens = new WeakMap();
  /** @type {WeakMap<ControlLease,RecoveryReservation>} */ const recoveryLeases = new WeakMap();
  /** @type {Map<ControlResource,RecoveryReservation>} */ const recoveryResources = new Map();
  let serial = 0;
  let holdSerial = 0;
  let outputRevision = 0;
  let lastMonoMs = -Infinity;
  let isolated = false;
  let disposed = false;
  let writeUncertain = false;
  let isolationReason = /** @type {string|null} */ (null);
  let isolationCallbackFailed = false;
  /** @type {ControlFrame|null} */
  let lastWritten = null;
  /** @type {readonly ControlContributor[]} */
  let lastContributors = Object.freeze([]);
  /** @type {{resources:Set<ControlResource>,deadline:number,expire:()=>void,cancel:()=>void}|null} */
  let emergency = null;
  let disposeResult = /** @type {ControlResult|null} */ (null);

  function now() {
    const time = clock.nowMonoMs();
    if (!Number.isFinite(time) || time < lastMonoMs) throw new RangeError('单调时钟无效或发生倒退。');
    lastMonoMs = time;
    return time;
  }

  /** @param {readonly ControlResource[]} resources */
  function validResources(resources) {
    return Array.isArray(resources) && resources.length > 0 && new Set(resources).size === resources.length && resources.every(resource => CONTROL_RESOURCES.includes(resource));
  }

  /** @param {SessionScope} scope @param {SessionScope} snapshot */
  function sameScope(scope, snapshot) {
    return scope.sessionRef === snapshot.sessionRef && scope.epoch === snapshot.epoch && scope.dimensionEpoch === snapshot.dimensionEpoch && scope.executionGeneration === snapshot.executionGeneration;
  }

  /** @param {ActionContext} context @returns {ContextValidationResult} */
  function checkContext(context) {
    if (disposed) return { valid: false, reason: 'disposed' };
    if (isolated) return { valid: false, reason: 'isolated' };
    const snapshot = getSnapshot();
    if (snapshot.isolated || snapshot.state !== 'ready') return { valid: false, reason: 'sessionNotReady' };
    if (!context || context.clock !== clock || !sameScope(context, snapshot)) return { valid: false, reason: 'staleContext' };
    if (!Number.isFinite(context.deadlineMonoMs) || now() >= context.deadlineMonoMs) return { valid: false, reason: 'expired' };
    if (!context.signal || typeof context.signal.aborted !== 'boolean' || typeof context.signal.addEventListener !== 'function' || typeof context.signal.removeEventListener !== 'function') return { valid: false, reason: 'invalidSignal' };
    if (context.signal.aborted) return { valid: false, reason: 'cancelled' };
    return validateContext(context);
  }

  /** @param {LeaseRecord} record */
  function dropFrame(record) {
    record.cancelFrame();
    record.cancelFrame = () => {};
    record.frame = null;
    record.frameContext = null;
  }

  /** @param {ControlLease} lease */
  function activateRecovery(lease) {
    const recovery = recoveryLeases.get(lease);
    if (recovery && !recovery.closed && !recovery.active) {
      recovery.active = true;
      recovery.deadline = now() + cleanupTimeoutMs;
      recovery.cancel = clock.scheduleAt(recovery.deadline, () => {
        if (!recovery.closed) releaseRecovery(recovery.token, false);
      });
    }
  }
  /** @param {LeaseRecord} record */
  function retire(record) {
    activateRecovery(record.lease);
    record.cell.state = 'released';
    record.cancelExpiry();
    record.removeAbort();
    dropFrame(record);
    if (owners.get(record.lease.ownerOperationRef) === record) owners.delete(record.lease.ownerOperationRef);
    for (const resource of record.resources) if (resourceOwners.get(resource) === record) resourceOwners.delete(resource);
  }

  /** @param {string} reason @param {boolean} [attemptClear] */
  function latchIsolation(reason, attemptClear = true) {
    if (isolated) return;
    isolated = true;
    isolationReason = reason;
    for (const record of [...owners.values()]) retire(record);
    if (attemptClear) publish();
    try {
      const result = /** @type {unknown} */ (isolate(reason));
      if (isThenable(result)) Promise.resolve(result).catch(() => { isolationCallbackFailed = true; });
    } catch { isolationCallbackFailed = true; }
  }

  /** @returns {boolean} */
  function publish() {
    const keys = { ...zeroKeys() };
    let view = /** @type {ControlView|null} */ (null);
    let deadline = Infinity;
    /** @type {ControlContributor[]} */
    const qualifications = [];
    for (const record of owners.values()) {
      const frame = record.frame;
      if (!frame || !record.frameContext || record.cell.state !== 'granted') continue;
      qualifications.push(Object.freeze({ context: record.frameContext, lease: record.lease, resources: Object.freeze([...record.resources]) }));
      if (record.resources.includes('motion')) for (const key of CONTROL_KEYS) keys[key] = frame.keys[key];
      if (record.resources.includes('view') && frame.view) view = frame.view;
      deadline = Math.min(deadline, frame.validUntilMonoMs);
    }
    const contributors = Object.freeze(qualifications);
    const sameContributors = contributors.length === lastContributors.length && contributors.every((entry, index) => entry.context === lastContributors[index].context && entry.lease === lastContributors[index].lease && entry.resources.length === lastContributors[index].resources.length && entry.resources.every((resource, position) => resource === lastContributors[index].resources[position]));
    const active = CONTROL_KEYS.some(key => keys[key]) || view !== null;
    if (active && lastWritten && sameContributors && lastWritten.validUntilMonoMs === deadline && CONTROL_KEYS.every(key => lastWritten?.keys[key] === keys[key]) && (lastWritten.view?.yaw ?? null) === (view?.yaw ?? null) && (lastWritten.view?.pitch ?? null) === (view?.pitch ?? null) && !writeUncertain) return true;
    const frame = active ? Object.freeze({ keys: Object.freeze(keys), view, frameRevision: ++outputRevision, validUntilMonoMs: deadline }) : null;
    if (frame === null && lastWritten === null && !writeUncertain) return true;
    try {
      // 物理端口按贡献者逐次最终核验；null 使用独立清理权限，不复用游戏提交资格。
      const result = /** @type {unknown} */ (writeFrame(frame, contributors));
      if (isThenable(result)) {
        Promise.resolve(result).catch(() => {});
        writeUncertain = true;
        latchIsolation('writeUncertain', false);
        return false;
      }
      lastWritten = frame;
      lastContributors = contributors;
      return true;
    } catch {
      writeUncertain = true;
      latchIsolation('writeUncertain', false);
      return false;
    }
  }

  function refresh() {
    const time = now();
    if (emergency && time >= emergency.deadline) emergency.expire();
    let changed = false;
    for (const record of [...owners.values()]) {
      if (record.cell.state !== 'granted') continue;
      if (time >= record.lease.expiresAtMonoMs || !checkContext(record.context).valid) { retire(record); changed = true; }
      else if (record.frame && time >= record.frame.validUntilMonoMs) { dropFrame(record); changed = true; }
    }
    if (changed) publish();
  }

  /** @param {LeaseRecord} record @param {ActionContext} context @param {readonly ControlResource[]} resources @param {number} deadline */
  function issueLease(record, context, resources, deadline) {
    record.cancelExpiry();
    record.removeAbort();
    record.cell.state = 'released';
    dropFrame(record);
    const cell = /** @type {{state:LeaseState}} */ ({ state: 'granted' });
    const lease = Object.freeze({
      sessionRef: context.sessionRef, epoch: context.epoch, dimensionEpoch: context.dimensionEpoch, executionGeneration: context.executionGeneration,
      leaseRef: `lease:${++serial}`, ownerOperationRef: context.operationRef,
      resources: Object.freeze([...resources]), leaseRevision: serial, expiresAtMonoMs: deadline,
      get state() { return cell.state; },
    });
    record.cell = cell;
    record.lease = lease;
    record.context = context;
    record.resources = lease.resources;
    leases.set(lease, record);
    owners.set(context.operationRef, record);
    for (const resource of resources) resourceOwners.set(resource, record);
    const abort = () => {
      if (record.lease === lease && record.cell.state === 'granted') { retire(record); publish(); }
    };
    context.signal.addEventListener('abort', abort, { once: true });
    record.removeAbort = () => context.signal.removeEventListener('abort', abort);
    record.cancelExpiry = clock.scheduleAt(deadline, () => {
      if (record.lease === lease && record.cell.state === 'granted' && now() >= deadline) { retire(record); publish(); }
    });
    return lease;
  }

  /** @param {readonly ControlResource[]} resources @param {ActionContext} context @returns {ControlResult} */
  function acquire(resources, context) {
    refresh();
    const checked = checkContext(context);
    if (!checked.valid) return { status: checked.reason === 'expired' ? 'expired' : 'rejected', reason: checked.reason };
    if (!validResources(resources)) return { status: 'rejected', reason: 'invalidResources' };
    if (resources.some(resource => {
      const recovery = recoveryResources.get(resource);
      return recovery && (recovery.active || recovery.context.operationRef !== context.operationRef);
    })) return { status: 'conflict', reason: 'inventoryRecoveryReserved' };
    if (resources.some(resource => emergency?.resources.has(resource))) return { status: 'conflict', reason: 'emergencyPending' };
    const own = owners.get(context.operationRef);
    if (own?.cell.state === 'revoking') return { status: 'conflict', reason: 'ownerRevoking' };
    if (resources.some(resource => { const owner = resourceOwners.get(resource); return owner && owner !== own; })) return { status: 'conflict', reason: 'resourceOwned' };
    if (own && own.context === context && resources.length === own.resources.length && resources.every(resource => own.resources.includes(resource))) return { status: 'granted', lease: own.lease };
    if (own && recoveryLeases.has(own.lease)) return { status: 'conflict', reason: 'inventoryRecoveryReserved' };
    const merged = Object.freeze([...new Set([...(own?.resources ?? []), ...resources])]);
    const deadline = Math.min(context.deadlineMonoMs, own?.lease.expiresAtMonoMs ?? Infinity);
    const record = own ?? /** @type {LeaseRecord} */ ({ lease: {}, context, resources: merged, cell: { state: 'released' }, cancelExpiry: () => {}, removeAbort: () => {}, cancelFrame: () => {}, frame: null, frameContext: null, lastFrameRevision: 0 });
    const lease = issueLease(record, context, merged, deadline);
    if (!publish()) return { status: 'rejected', reason: 'writeUncertain' };
    return { status: 'granted', lease };
  }

  /** @param {ControlLease} lease @param {ActionContext} context @param {readonly ControlResource[]} [requiredResources] @returns {ContextValidationResult} */
  function validateLease(lease, context, requiredResources = []) {
    refresh();
    const checked = checkContext(context);
    if (!checked.valid) return checked;
    const record = leases.get(lease);
    if (!record || record.lease !== lease || record.cell.state !== 'granted' || owners.get(context.operationRef) !== record) return { valid: false, reason: 'staleLease' };
    if (context.operationRef !== lease.ownerOperationRef || !sameScope(lease, context)) return { valid: false, reason: 'leaseOwnerMismatch' };
    if (now() >= lease.expiresAtMonoMs || lease.expiresAtMonoMs > context.deadlineMonoMs) return { valid: false, reason: 'expired' };
    if (requiredResources.some(resource => !CONTROL_RESOURCES.includes(resource) || !lease.resources.includes(resource))) return { valid: false, reason: 'missingResource' };
    if ([...holds].some(hold => hold.resources.some(resource => requiredResources.includes(resource)))) return { valid: false, reason: 'safetyHold' };
    return { valid: true };
  }

  /** @param {ControlLease} lease @param {FrameInput} frame @param {ActionContext} context @param {(time:number,maximum:number)=>number|null} deadline @returns {FrameApplication} */
  function applyFrame(lease, frame, context, deadline) {
    const checked = validateLease(lease, context);
    if (!checked.valid) return { status: checked.reason === 'expired' ? 'expired' : 'rejected', reason: checked.reason };
    const record = /** @type {LeaseRecord} */ (leases.get(lease));
    if (!frame || !frame.keys || Object.keys(frame.keys).length !== CONTROL_KEYS.length || !CONTROL_KEYS.every(key => Object.hasOwn(frame.keys, key) && typeof frame.keys[key] === 'boolean')) return { status: 'rejected', reason: 'invalidKeys' };
    if (frame.view != null && (typeof frame.view !== 'object' || !Number.isFinite(frame.view.yaw) || !Number.isFinite(frame.view.pitch))) return { status: 'rejected', reason: 'invalidView' };
    if (!Number.isSafeInteger(frame.frameRevision) || frame.frameRevision <= record.lastFrameRevision) return { status: 'rejected', reason: 'staleFrame' };
    const time = now();
    const validUntilMonoMs = deadline(time, Math.min(context.deadlineMonoMs, lease.expiresAtMonoMs, time + maxInputDurationMs));
    if (validUntilMonoMs === null) return { status: 'rejected', reason: 'invalidFrameDeadline' };
    if (!lease.resources.some(resource => resource === 'motion' || resource === 'view') || CONTROL_KEYS.some(key => frame.keys[key]) && !lease.resources.includes('motion') || frame.view && !lease.resources.includes('view')) return { status: 'rejected', reason: 'missingResource' };
    const held = new Set([...holds].flatMap(hold => [...hold.resources]));
    const keys = held.has('motion') ? zeroKeys() : Object.freeze({ ...frame.keys });
    const view = held.has('view') || !frame.view ? null : Object.freeze({ yaw: frame.view.yaw, pitch: frame.view.pitch });
    dropFrame(record);
    const submitted = Object.freeze({ keys, view, frameRevision: frame.frameRevision, validUntilMonoMs });
    record.frame = submitted;
    record.frameContext = context;
    record.lastFrameRevision = submitted.frameRevision;
    record.cancelFrame = clock.scheduleAt(validUntilMonoMs, () => {
      if (record.frame === submitted && now() >= validUntilMonoMs) { dropFrame(record); publish(); }
    });
    if (!publish()) return { status: 'rejected', reason: 'writeUncertain' };
    return { status: 'accepted', validUntilMonoMs };
  }

  /** @param {ControlLease} lease @param {ControlFrame} frame @param {ActionContext} context @returns {ControlResult} */
  function apply(lease, frame, context) {
    const result = applyFrame(lease, frame, context, (time, maximum) => {
      const until = frame.validUntilMonoMs;
      return Number.isFinite(until) && until - time >= 1 && until <= maximum ? until : null;
    });
    return result.status === 'accepted' ? { status: 'accepted' } : result;
  }

  /** @param {ControlLease} lease @param {FrameInput} frame @param {number} durationMs @param {ActionContext} context @returns {FrameApplication} */
  function applyFor(lease, frame, durationMs, context) {
    return applyFrame(lease, frame, context, (time, maximum) => {
      if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > maxInputDurationMs || maximum < time + 1) return null;
      const until = Math.min(time + durationMs, maximum);
      return Number.isFinite(until) && until > time ? until : null;
    });
  }

  /** @param {ControlLease} lease @param {ActionContext} context @returns {ControlResult} */
  function release(lease, context) {
    refresh();
    const record = leases.get(lease);
    if (!context || !record || record.lease !== lease || record.lease.ownerOperationRef !== context.operationRef || !sameScope(lease, context)) return { status: 'rejected', reason: 'staleLease' };
    if (record.cell.state === 'revoking') return { status: 'conflict', reason: 'ownerRevoking' };
    const checked = validateContext(context);
    if (!checked.valid && context !== record.context) return { status: 'rejected', reason: checked.reason };
    if (record.cell.state === 'released') return { status: 'released' };
    if (!checked.valid) return { status: 'rejected', reason: checked.reason };
    retire(record);
    return publish() ? { status: 'released' } : { status: 'rejected', reason: 'writeUncertain' };
  }

  /** @param {string} ownerRef @param {readonly ControlResource[]} resources */
  function hold(ownerRef, resources) {
    if (disposed || isolated) throw new Error('已关闭或隔离的仲裁实例不能签发保持。');
    if (typeof ownerRef !== 'string' || !ownerRef || !validResources(resources)) throw new TypeError('保持所有者或资源无效。');
    const token = Object.freeze({ holdRef: `hold:${++holdSerial}`, ownerRef, resources: Object.freeze([...resources]) });
    holds.add(token);
    for (const record of owners.values()) {
      if (!record.frame) continue;
      record.frame = Object.freeze({ ...record.frame, keys: resources.includes('motion') ? zeroKeys() : record.frame.keys, view: resources.includes('view') ? null : record.frame.view });
    }
    publish();
    return token;
  }

  /** @param {SafetyHold} token @returns {ControlResult} */
  function releaseHold(token) {
    if (!holds.delete(token)) return { status: 'rejected', reason: 'foreignHold' };
    return { status: 'released' };
  }

  /** 原租约只保留手部与窗口的归还资源，不授予普通控制能力。
   * @param {ControlLease} lease @param {ActionContext} context */
  function reserveRecovery(lease, context) {
    const validity = validateLease(lease, context, ['window', 'hand']);
    if (!validity.valid) throw new Error('库存恢复不能保留无效租约。');
    const existing = recoveryLeases.get(lease);
    if (existing && !existing.closed) return existing.token;
    if (recoveryResources.has('window') || recoveryResources.has('hand')) throw new Error('库存恢复资源已被保留。');
    const token = Object.freeze({});
    const record = { token, lease, context, active: false, closed: false, deadline: Infinity, cancel: () => {} };
    recoveries.add(record); recoveryTokens.set(token, record); recoveryLeases.set(lease, record);
    recoveryResources.set('window', record); recoveryResources.set('hand', record);
    return token;
  }
  /** @param {object} token @param {import('../contracts/kernel.js').CleanupContext} context @returns {ContextValidationResult} */
  function validateRecovery(token, context) {
    return checkRecovery(token,context,false);
  }
  /** @param {object} token @param {import('../contracts/kernel.js').CleanupContext} context */
  function validateItemRelease(token,context){return checkRecovery(token,context,true);}
  /** @param {object} token @param {import('../contracts/kernel.js').CleanupContext} context @param {boolean} item @returns {ContextValidationResult} */
  function checkRecovery(token,context,item){
    const record = recoveryTokens.get(token), snapshot = getSnapshot();
    if (!record || record.closed || disposed || isolated) return { valid: false, reason: 'invalidRecoveryReservation' };
    if(item&&(!record.lease.resources.includes('itemUse')||!record.context.authorizationScope.permissions.includes('itemUse')))
      return {valid:false,reason:'invalidRecoveryReservation'};
    if (!record.active || context.clock !== clock || context.operationRef !== record.context.operationRef ||
        context.sessionRef !== record.context.sessionRef || context.epoch !== record.context.epoch || context.dimensionEpoch !== record.context.dimensionEpoch ||
        record.corrected&&!item||!sameScope(record.corrected??record.context,snapshot)||snapshot.state!=='ready'||snapshot.isolated)
      return {valid:false,reason:'staleRecoveryReservation'};
    if (context.signal.aborted || now() >= Math.min(record.deadline, context.cleanupDeadlineMonoMs)) return { valid: false, reason: 'recoveryExpired' };
    return { valid: true };
  }
  /** @param {object} token @param {boolean} settled @returns {ControlResult} */
  function releaseRecovery(token, settled) {
    const record = recoveryTokens.get(token);
    if (!record) return { status: 'rejected', reason: 'invalidRecoveryReservation' };
    if (record.closed) return { status: 'released' };
    record.closed = true; record.cancel(); recoveries.delete(record); recoveryLeases.delete(record.lease);
    for (const resource of ['window', 'hand']) if (recoveryResources.get(/** @type {ControlResource} */ (resource)) === record) recoveryResources.delete(/** @type {ControlResource} */ (resource));
    if (!settled) latchIsolation('inventoryRecoveryFailed');
    return { status: 'released' };
  }

  /** @param {readonly ControlResource[]} resources @param {ActionContext} context @returns {Promise<ControlResult>} */
  async function requestEmergency(resources, context) {
    refresh();
    const checked = checkContext(context);
    if (!checked.valid) return { status: checked.reason === 'expired' ? 'expired' : 'rejected', reason: checked.reason };
    if (!validResources(resources)) return { status: 'rejected', reason: 'invalidResources' };
    if (emergency) return { status: 'conflict', reason: 'emergencyPending' };
    const previous = new Set(resources.map(resource => resourceOwners.get(resource)).filter(/** @returns {record is LeaseRecord} */ record => Boolean(record && record.lease.ownerOperationRef !== context.operationRef)));
    if (!previous.size) return acquire(resources, context);
    const deadline = now() + cleanupTimeoutMs;
    const blocked = new Set([...resources, ...[...previous].flatMap(record => [...record.resources])]);
    /** @type {(value:'timeout'|'disposed')=>void} */
    let interrupt = () => {};
    const interrupted = new Promise(/** @param {(value:'timeout'|'disposed')=>void} resolve */ resolve => { interrupt = resolve; });
    const expire = () => { if (now() >= deadline) { latchIsolation('cleanupTimeout'); interrupt('timeout'); } };
    const cancelTimeout = clock.scheduleAt(deadline, expire);
    const pending = { resources: blocked, deadline, expire, cancel: () => interrupt('disposed') };
    emergency = pending;
    for (const record of previous) {
      activateRecovery(record.lease);
      record.cell.state = 'revoking';
      record.cancelExpiry();
      record.removeAbort();
      dropFrame(record);
    }
    if (!publish()) { cancelTimeout(); emergency = null; return { status: 'rejected', reason: 'writeUncertain' }; }
    const settlement = Promise.all([...previous].map(async record => {
      try { return (await settleOwner(record.lease.ownerOperationRef, deadline)).settled === true ? 'settled' : 'unsettled'; }
      catch { return 'failed'; }
    }));
    const result = await Promise.race([settlement, interrupted]);
    cancelTimeout();
    if (emergency === pending) emergency = null;
    if (disposed || result === 'disposed') return { status: 'rejected', reason: 'disposed' };
    if (result === 'timeout' || now() >= deadline) { latchIsolation('cleanupTimeout'); return { status: 'timeout', reason: 'cleanupTimeout' }; }
    if (result.some(value => value !== 'settled')) { const reason = result.includes('failed') ? 'cleanupFailed' : 'cleanupUnsettled'; latchIsolation(reason); return { status: 'isolated', reason }; }
    for (const record of previous) retire(record);
    return acquire(resources, context);
  }

  /** 位置校正只允许原物品使用操作在相邻执行代次停手。原凭据和所有普通租约立即失效，
   * 新凭据仅供 itemUse 收尾，连续校正沿用第一次启动的清理期限。
   * @param {object} [itemToken] */
  function retireControls(itemToken){
    const request=itemToken?recoveryTokens.get(itemToken):null;
    for(const record of [...owners.values()])retire(record);
    for(const recovery of [...recoveries])if(recovery!==request)releaseRecovery(recovery.token,true);
    const valid=publish();
    if(!request||request.closed)return null;
    const before=request.corrected??request.context,current=getSnapshot();
    if(valid&&!disposed&&!isolated&&!writeUncertain&&!emergency&&request.active&&now()<request.deadline&&
       request.lease.resources.includes('itemUse')&&request.context.authorizationScope.permissions.includes('itemUse')&&
       current.state==='ready'&&!current.isolated&&current.sessionRef===before.sessionRef&&current.epoch===before.epoch&&
       current.dimensionEpoch===before.dimensionEpoch&&current.executionGeneration===before.executionGeneration+1){
      recoveryTokens.delete(request.token);
      request.corrected=current;
      request.token=Object.freeze({});
      recoveryTokens.set(request.token,request);
      return request.token;
    }
    releaseRecovery(request.token,true);
    return null;
  }
  function invalidate(){retireControls();}
  /** @param {object} itemToken */
  function correctItemUse(itemToken){return retireControls(itemToken);}

  function dispose() {
    if (disposeResult) return disposeResult;
    disposed = true;
    emergency?.cancel();
    emergency = null;
    holds.clear();
    invalidate();
    disposeResult = Object.freeze(/** @type {ControlResult} */ (writeUncertain ? { status: 'rejected', reason: 'writeUncertain' } : { status: 'released' }));
    return disposeResult;
  }

  function inspect() {
    refresh();
    return Object.freeze({ isolated, disposed, isolationReason, isolationCallbackFailed, writeUncertain, leases: Object.freeze([...owners.values()].map(record => record.lease)), holds: Object.freeze([...holds]), emergencyPending: emergency !== null, requestedFrame: lastWritten });
  }

  return Object.freeze({
    controlPort: Object.freeze({ acquire, apply, applyFor, release, validateLease }),
    safetyPort: Object.freeze({ hold, releaseHold, requestEmergency, invalidate, correctItemUse, refresh }),
    recoveryPort: Object.freeze({ reserve: reserveRecovery, validate: validateRecovery, validateItemRelease, release: releaseRecovery }),
    inspect,
    dispose,
  });
}
