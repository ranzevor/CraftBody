import { readDataRecord } from '../contracts/data-record.js';

/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {import('../contracts/physics-context.js').PhysicsReadContext} Context */
/** @typedef {import('../contracts/player-motion.js').MotionPosition} Position */
/** @typedef {import('../contracts/player-motion.js').MotionPacket} MotionPacket */
/** @typedef {import('../contracts/player-motion.js').MotionEntityActionPacket} ActionPacket */
/** @typedef {import('../contracts/player-motion.js').MotionStateInput} StateInput */
/** @typedef {import('../contracts/player-motion.js').MotionSubmission} Submission */
/** @typedef {{kind:'sprint'|'sneak',value:boolean,packet:ActionPacket}|{kind:'motion',packet:MotionPacket}} Step */
/** @typedef {{token:object,submission:Submission,controller:AbortController,binding:Player['scope'],executionGeneration:number,positionRevision:number,correction:Player['position']['lastCorrection'],position:Position,moved:boolean,turned:boolean,inputCurrent:()=>boolean,steps:readonly Step[],nextIndex:number}} Sample */

/** @param {Player['scope']} first @param {Player['scope']} second */
function sameEntity(first, second) {
  return first.sessionRef === second.sessionRef && first.epoch === second.epoch && first.configurationEpoch === second.configurationEpoch &&
    first.dimensionEpoch === second.dimensionEpoch && first.entityRevision === second.entityRevision;
}
/** @param {Player} player @param {boolean} onGround @returns {Position|null} */
function positionOf(player, onGround) {
  const position = player.position.position;
  if (Object.values(position).some(value => typeof value !== 'number' || !Number.isFinite(value)) ||
      Math.abs(position.x ?? Infinity) > 30000000 || Math.abs(position.z ?? Infinity) > 30000000 || Math.abs(position.y ?? Infinity) > 20000000) return null;
  return Object.freeze({ x: /** @type {number} */(position.x), y: /** @type {number} */(position.y), z: /** @type {number} */(position.z),
    yaw: /** @type {number} */(position.yaw), pitch: /** @type {number} */(position.pitch), onGround });
}

/** 只为当前实体的物理预测签发移动包，发送收据与服务器校正分别持有。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,getSession:()=>Session,getPlayer:()=>Player|null,
 * validateRead:(context:unknown)=>import('../contracts/kernel.js').ContextValidationResult}} options */
export function createPlayerMotionSamples({ clock, getSession, getPlayer, validateRead }) {
  if (!clock || typeof clock.nowMonoMs !== 'function' || [getSession, getPlayer, validateRead].some(port => typeof port !== 'function'))
    throw new TypeError('移动样本需要时钟、实体和物理资格来源。');
  /** @type {WeakMap<object,Sample>} */const issued = new WeakMap();
  /** @type {Sample|null} */let active = null;
  /** @type {Player['scope']|null} */let binding = null;
  /** @type {Player['position']['lastCorrection']} */let correction = null;
  /** @type {Position|null} */let lastSent = null;
  /** @type {Position|null} */let lastServerCorrection = null;
  /** @type {Position|null} */let prediction = null;
  let lastSentSprinting = false, lastSentSneaking = false;
  let disposed = false, capturing = false, committing = false, uncertain = false, reminder = 0, capturedRevision = -1, executionGeneration = -1;

  function invalidate() {
    const sample = active; active = null;
    if (sample) { issued.delete(sample.token); sample.controller.abort('motionInvalidated'); }
  }
  function current() {
    if (disposed) return null;
    const session = getSession(), player = getPlayer(), after = getSession(), now = clock.nowMonoMs();
    if (disposed || !player || session.state !== 'ready' || session.isolated || after.state !== 'ready' || after.isolated ||
        ['sessionRef', 'epoch', 'dimensionEpoch', 'executionGeneration'].some(key => Reflect.get(session, key) !== Reflect.get(after, key)) ||
        player.scope.sessionRef !== session.sessionRef || player.scope.epoch !== session.epoch || player.scope.dimensionEpoch !== session.dimensionEpoch ||
        !player.position.replyCompleted || !player.position.lastCorrection || !Number.isFinite(now) || now < 0) return null;
    return { session, player, now };
  }
  /** @param {unknown} context */
  function qualified(context) {
    const result = /** @type {unknown} */(validateRead(context));
    if (result && (typeof result === 'object' || typeof result === 'function') && typeof Reflect.get(result, 'then') === 'function') {
      void Promise.resolve(result).catch(() => {}); return false;
    }
    return result !== null && typeof result === 'object' && Reflect.get(result, 'valid') === true;
  }
  /** @param {Context} context */
  function readCurrent(context) {
    if (!qualified(context)) return null;
    const state = current();
    if (!state || !qualified(context) || context.sessionRef !== state.session.sessionRef || context.epoch !== state.session.epoch ||
        context.dimensionEpoch !== state.session.dimensionEpoch || context.executionGeneration !== state.session.executionGeneration ||
        context.configurationEpoch !== state.player.scope.configurationEpoch || context.entityRevision !== state.player.scope.entityRevision) return null;
    return state;
  }
  /** 校正回复已实际写出后，在本帧物理演进之前取得它的完整位置基准。 @param {Context} context */
  function observe(context) {
    const state = readCurrent(context);
    if (!state) return null;
    const entityChanged = !binding || !sameEntity(binding, state.player.scope);
    const replaced = entityChanged || correction !== state.player.position.lastCorrection;
    if (replaced) {
      if (state.player.position.source !== 'correction') return null;
      const position = positionOf(state.player, false);
      if (!position) return null;
      invalidate(); binding = state.player.scope; correction = state.player.position.lastCorrection;
      lastServerCorrection = position; lastSent = position; prediction = null;
      reminder = 0; capturedRevision = -1; uncertain = false;
      if (entityChanged) { lastSentSprinting = false; lastSentSneaking = false; }
    } else if (executionGeneration !== state.session.executionGeneration) invalidate();
    executionGeneration = state.session.executionGeneration;
    return lastSent && Object.freeze({ ...lastSent, sprinting: lastSentSprinting, sneaking: lastSentSneaking });
  }
  /** @param {Context} context @param {boolean|null} onGround @param {StateInput|undefined} stateInput
   * @param {()=>boolean} inputCurrent @param {boolean} [controlOnly] */
  function capture(context, onGround, stateInput, inputCurrent, controlOnly = false) {
    if (capturing || committing) throw new Error('移动样本签发不能重入。');
    if (typeof inputCurrent !== 'function') throw new TypeError('移动样本需要当前控制帧的资格来源。');
    if (onGround !== null && typeof onGround !== 'boolean') throw new TypeError('移动样本需要当前碰撞着地状态。');
    let nextSprinting = lastSentSprinting, nextSneaking = lastSentSneaking;
    if (stateInput !== undefined) {
      const fields = readDataRecord(stateInput, ['sprinting', 'sneaking']);
      if (typeof fields.sprinting !== 'boolean' || typeof fields.sneaking !== 'boolean') throw new TypeError('移动样本姿态输入需要明确的疾跑和潜行布尔值。');
      nextSprinting = fields.sprinting; nextSneaking = fields.sneaking;
    }
    capturing = true;
    try {
      const state = readCurrent(context);
      if (!state || uncertain || !binding || !lastSent || !sameEntity(binding, state.player.scope) ||
          correction !== state.player.position.lastCorrection || executionGeneration !== state.session.executionGeneration ||
          state.player.position.revision < capturedRevision || !controlOnly && (state.player.position.source !== 'physics' ||
            state.player.position.revision === capturedRevision)) return null;
      const position = positionOf(state.player, onGround ?? lastSent.onGround);
      if (!position || inputCurrent() !== true) return null;
      invalidate(); capturedRevision = state.player.position.revision;
      if (!controlOnly) { prediction = position; reminder++; }
      const entityId = state.player.identity.entityId;
      /** @type {ActionPacket[]} */ const actions = [];
      /** @type {Step[]} */ const steps = [];
      if (nextSprinting !== lastSentSprinting) {
        const packet = Object.freeze({ name: /** @type {const} */ ('entity_action'), params: Object.freeze({
          entityId, actionId: /** @type {'start_sprinting'|'stop_sprinting'} */ (nextSprinting ? 'start_sprinting' : 'stop_sprinting'), jumpBoost: /** @type {const} */ (0) }) });
        actions.push(packet); steps.push({ kind: 'sprint', value: nextSprinting, packet });
      }
      if (nextSneaking !== lastSentSneaking) {
        const packet = Object.freeze({ name: /** @type {const} */ ('entity_action'), params: Object.freeze({
          entityId, actionId: /** @type {'start_sneaking'|'stop_sneaking'} */ (nextSneaking ? 'start_sneaking' : 'stop_sneaking'), jumpBoost: /** @type {const} */ (0) }) });
        actions.push(packet); steps.push({ kind: 'sneak', value: nextSneaking, packet });
      }
      const dx = position.x - lastSent.x, dy = position.y - lastSent.y, dz = position.z - lastSent.z;
      const moved = !controlOnly && (dx * dx + dy * dy + dz * dz > 0.0002 ** 2 || reminder >= 20);
      const turned = position.yaw !== lastSent.yaw || position.pitch !== lastSent.pitch;
      /** @type {MotionPacket|null} */ let motionPacket = null;
      if (moved || turned || position.onGround !== lastSent.onGround) {
        const name = moved ? turned ? 'position_look' : 'position' : turned ? 'look' : 'flying';
        const params = Object.freeze({ ...(moved ? { x: position.x, y: position.y, z: position.z } : {}),
          ...(turned ? { yaw: position.yaw, pitch: position.pitch } : {}), onGround: position.onGround });
        motionPacket = Object.freeze({ name, params });
        steps.push({ kind: 'motion', packet: motionPacket });
      }
      if (!steps.length) return null;
      const frozenActions = Object.freeze(actions), packets = Object.freeze(steps.map(step => step.packet));
      const token = Object.freeze({}), controller = new AbortController();
      const submission = Object.freeze({ packet: motionPacket, actions: frozenActions, packets, signal: controller.signal,
        deadlineMonoMs: Math.min(context.deadlineMonoMs, state.now + 50) });
      const sample = { token, submission, controller, binding, correction, executionGeneration,
        positionRevision: state.player.position.revision, position, moved, turned, inputCurrent, steps: Object.freeze(steps), nextIndex: 0 };
      active = sample; issued.set(token, sample);
      if (!read(token)) { invalidate(); return null; }
      return token;
    } finally { capturing = false; }
  }
  /** 地形未就绪时，仅发送视角与已按下的按键释放。着地位沿用实际写入基准。
   * @param {Context} context @param {StateInput} release @param {()=>boolean} inputCurrent */
  function captureControls(context, release, inputCurrent) {
    return capture(context, null, { sprinting: lastSentSprinting && !release.sprinting,
      sneaking: lastSentSneaking && !release.sneaking }, inputCurrent, true);
  }
  /** @param {unknown} token @returns {Submission|null} */
  function read(token) {
    const sample = token && typeof token === 'object' ? issued.get(token) : null;
    if (!sample || active !== sample || sample.controller.signal.aborted || disposed || uncertain || sample.nextIndex >= sample.steps.length) return null;
    const state = current();
    if (!state || state.now >= sample.submission.deadlineMonoMs || !sameEntity(state.player.scope, sample.binding) ||
        state.session.executionGeneration !== sample.executionGeneration || state.player.position.revision !== sample.positionRevision ||
        state.player.position.lastCorrection !== sample.correction || sample.inputCurrent() !== true || clock.nowMonoMs() >= sample.submission.deadlineMonoMs ||
        active !== sample || sample.controller.signal.aborted || disposed) return null;
    return sample.submission;
  }
  /** @param {unknown} token @param {()=>import('../contracts/player-motion.js').MotionWriteAcceptance} writeNow */
  function commit(token, writeNow) {
    if (committing || typeof writeNow !== 'function') throw new Error('移动样本提交不能重入或缺少实际写端。');
    const submission = read(token);
    if (!submission) throw new Error('移动样本已经失效。');
    const sample = /** @type {Sample} */(active), step = sample.steps[sample.nextIndex];
    committing = true;
    try {
      const result = /** @type {unknown} */(writeNow());
      if (result && (typeof result === 'object' || typeof result === 'function') && typeof Reflect.get(result, 'then') === 'function') {
        void Promise.resolve(result).catch(() => {}); throw new Error('移动写入收据必须同步返回。');
      }
      if (!result || typeof result !== 'object' || Reflect.get(result, 'status') !== 'accepted' || typeof Reflect.get(result, 'backpressured') !== 'boolean')
        throw new Error('移动包未取得实际写入收据。');
      if (lastSent && binding === sample.binding && correction === sample.correction) {
        if (step.kind === 'sprint') lastSentSprinting = step.value;
        else if (step.kind === 'sneak') lastSentSneaking = step.value;
        else {
          lastSent = Object.freeze({ ...lastSent, ...(sample.moved ? { x: sample.position.x, y: sample.position.y, z: sample.position.z } : {}),
            ...(sample.turned ? { yaw: sample.position.yaw, pitch: sample.position.pitch } : {}), onGround: sample.position.onGround });
          if (sample.moved) reminder = 0;
        }
      }
      sample.nextIndex++;
      return /** @type {import('../contracts/player-motion.js').MotionWriteAcceptance} */(result);
    } catch (error) { uncertain = true; throw error; }
    finally {
      if (uncertain || sample.nextIndex >= sample.steps.length) {
        issued.delete(sample.token); if (active === sample) active = null;
      }
      committing = false;
    }
  }
  function dispose() { if (disposed) return; disposed = true; invalidate(); }
  return Object.freeze({ issuerPort: Object.freeze({ observe, capture, captureControls }), readPort: Object.freeze({ read, commit }), invalidate, dispose,
    inspect: () => Object.freeze({ prediction, lastSent, lastServerCorrection, lastSentSprinting, lastSentSneaking, positionReminder: reminder, pending: active !== null, uncertain, disposed }) });
}
