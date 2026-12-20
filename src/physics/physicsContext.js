/** @typedef {import('../contracts/physics-context.js').PhysicsReadContext} Context */
/** @typedef {{context:Context,controller:AbortController,cancel:()=>void,lastMonoMs:number,failure:string|null}} Frame */
const bindingFields = Object.freeze(['sessionRef', 'epoch', 'dimensionEpoch', 'configurationEpoch', 'entityRevision', 'executionGeneration']);

/** 每个物理节拍由当前实体签发读取资格，动作取消不授予或撤销后台物理权限。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,getSession:()=>import('../contracts/kernel.js').SessionSnapshot,getEntityScope:()=>import('../contracts/player-identity.js').PlayerEntityScope|null}} options
 * @returns {import('../contracts/physics-context.js').PhysicsContextPort} */
export function createPhysicsContexts({ clock, getSession, getEntityScope }) {
  if (!clock || typeof clock.nowMonoMs !== 'function' || typeof clock.scheduleAt !== 'function' ||
    typeof getSession !== 'function' || typeof getEntityScope !== 'function') throw new TypeError('物理读取需要时钟、会话与当前实体范围。');
  /** @type {WeakMap<object,Frame>} */const issued = new WeakMap();
  /** @type {Frame|null} */let active = null;
  let disposed = false, issuing = false;

  function binding() {
    const session = getSession(), entity = getEntityScope(), after = getSession();
    if (disposed || session.state !== 'ready' || session.isolated || !entity || entity.sessionRef !== session.sessionRef ||
      entity.epoch !== session.epoch || entity.dimensionEpoch !== session.dimensionEpoch || after.state !== session.state || after.isolated !== session.isolated ||
      ['sessionRef', 'epoch', 'dimensionEpoch', 'executionGeneration'].some(key => Reflect.get(session, key) !== Reflect.get(after, key))) return null;
    return { sessionRef: session.sessionRef, epoch: session.epoch, dimensionEpoch: session.dimensionEpoch,
      executionGeneration: session.executionGeneration, configurationEpoch: entity.configurationEpoch, entityRevision: entity.entityRevision };
  }
  /** @param {Context} context */
  function finishFrame(context) {
    const frame = issued.get(context);
    if (!frame) return false;
    issued.delete(context);
    if (active === frame) active = null;
    frame.controller.abort('frameClosed');
    frame.cancel();
    return true;
  }
  /** @param {unknown} context @returns {import('../contracts/kernel.js').ContextValidationResult} */
  function validate(context) {
    const frame = context !== null && typeof context === 'object' ? issued.get(context) : null;
    if (!frame || disposed || active !== frame) return { valid: false, reason: 'unissuedPhysicsContext' };
    if (frame.failure) return { valid: false, reason: frame.failure };
    const now = clock.nowMonoMs();
    if (active !== frame || frame.controller.signal.aborted) return { valid: false, reason: 'unissuedPhysicsContext' };
    if (!Number.isFinite(now) || now < frame.lastMonoMs) frame.failure = 'invalidPhysicsClock';
    if (frame.failure) return { valid: false, reason: frame.failure };
    frame.lastMonoMs = now;
    // 即使读时钟时已到期，也必须排除同一期间的撤销、换代和时钟异常。
    const current = binding();
    const checked = clock.nowMonoMs();
    if (disposed || active !== frame || issued.get(frame.context) !== frame || frame.controller.signal.aborted) return { valid: false, reason: 'unissuedPhysicsContext' };
    if (!Number.isFinite(checked) || checked < frame.lastMonoMs) frame.failure = 'invalidPhysicsClock';
    if (!current || bindingFields.some(key => Reflect.get(current, key) !== Reflect.get(frame.context, key))) frame.failure = 'stalePhysicsContext';
    if (frame.failure) return { valid: false, reason: frame.failure };
    frame.lastMonoMs = checked;
    if (checked >= frame.context.deadlineMonoMs) return { valid: false, reason: 'physicsFrameExpired' };
    return { valid: true };
  }
  /** 仅在签发复核期间用尽了本帧预算时返回空，其他签发失败均须上报。
   * @param {number} budgetMs @returns {Context|null} */
  function tryBeginFrame(budgetMs) {
    if (active || issuing) throw new Error('物理节拍不能重入。');
    if (!Number.isFinite(budgetMs) || budgetMs <= 0 || budgetMs > 50) throw new RangeError('物理读取期限须在单个50毫秒节拍内。');
    issuing = true;
    try {
      const current = binding(), now = clock.nowMonoMs(), deadlineMonoMs = now + budgetMs;
      if (!current || disposed || !Number.isFinite(now) || now < 0 || !Number.isFinite(deadlineMonoMs) || deadlineMonoMs <= now) throw new Error('当前实体不能签发物理读取资格。');
      const controller = new AbortController();
      const context = Object.freeze({ ...current, clock, signal: controller.signal, deadlineMonoMs });
      /** @type {Frame} */const frame = { context, controller, cancel: () => {}, lastMonoMs: now, failure: null };
      issued.set(context, frame); active = frame;
      try {
        const cancel = clock.scheduleAt(context.deadlineMonoMs, () => finishFrame(context));
        if (typeof cancel !== 'function') throw new TypeError('物理节拍缺少可释放的期限计时器。');
        frame.cancel = cancel;
        if (!issued.has(context)) frame.cancel();
        const validity = validate(context);
        if (!validity.valid) {
          if (validity.reason !== 'physicsFrameExpired') throw new Error('物理节拍签发期间范围已失效。');
          finishFrame(context);
          return null;
        }
      } catch (error) { finishFrame(context); throw error; }
      return context;
    } finally { issuing = false; }
  }
  /** @param {number} budgetMs @returns {Context} */
  function beginFrame(budgetMs) {
    const context = tryBeginFrame(budgetMs);
    if (!context) throw new Error('物理节拍签发期间范围已失效。');
    return context;
  }
  function invalidate() { if (active) finishFrame(active.context); }
  function dispose() { if (disposed) return; disposed = true; invalidate(); }
  return Object.freeze({ beginFrame, tryBeginFrame, validate, finishFrame, invalidate, dispose });
}
