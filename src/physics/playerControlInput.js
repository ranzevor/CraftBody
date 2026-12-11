import { types } from 'node:util';
import { readDataRecord } from '../contracts/data-record.js';

/** @typedef {import('../contracts/kernel.js').ControlContributor} Contributor */
/** @typedef {import('../contracts/kernel.js').ControlResource} Resource */
/** @typedef {import('../contracts/player-control.js').PlayerControlFrame} Frame */
/** @typedef {Readonly<{frame:Frame,contributors:readonly Contributor[]}>} Input */
const keyNames = Object.freeze(['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']);

/** 物理节拍只读取仲裁后仍有效的输入，停止输入保留实体已有惯性。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,maxInputDurationMs:number,
 * validateLease:(lease:import('../contracts/kernel.js').ControlLease,context:import('../contracts/kernel.js').ActionContext,resources:readonly Resource[])=>import('../contracts/kernel.js').ContextValidationResult}} options
 * @returns {import('../contracts/player-control.js').PlayerControlInputPort} */
export function createPlayerControlInput({ clock, maxInputDurationMs, validateLease }) {
  if (!clock || typeof clock.nowMonoMs !== 'function' || typeof validateLease !== 'function' ||
      !Number.isSafeInteger(maxInputDurationMs) || maxInputDurationMs < 1) throw new TypeError('玩家输入需要时钟、租约核验与正整数输入预算。');
  /** @type {Input|null} */let current = null;
  /** @type {WeakMap<Frame,readonly Contributor[]>} */const contributorsByFrame = new WeakMap();
  let disposed = false, writing = false, reading = false, revision = 0, change = 0;

  /** @param {Input} input */
  function valid(input) {
    const before = clock.nowMonoMs(), frame = input.frame;
    if (disposed || !Number.isFinite(before) || before < 0 || before >= frame.validUntilMonoMs) return false;
    const needsMotion = keyNames.some(key => Reflect.get(frame.keys, key));
    let motionOwners = 0, viewOwners = 0;
    for (const contributor of input.contributors) {
      /** @type {Resource[]} */const resources = [];
      if (needsMotion && contributor.resources.includes('motion')) { resources.push('motion'); motionOwners++; }
      if (frame.view && contributor.resources.includes('view')) { resources.push('view'); viewOwners++; }
      if (!resources.length) continue;
      if (frame.validUntilMonoMs > Math.min(contributor.context.deadlineMonoMs, contributor.lease.expiresAtMonoMs)) return false;
      const accepted = /** @type {unknown} */(validateLease(contributor.lease, contributor.context, resources));
      if (accepted && (typeof accepted === 'object' || typeof accepted === 'function') && typeof Reflect.get(accepted, 'then') === 'function') {
        void Promise.resolve(accepted).catch(() => {}); return false;
      }
      if (!accepted || typeof accepted !== 'object' || Reflect.get(accepted, 'valid') !== true) return false;
    }
    const after = clock.nowMonoMs();
    return !disposed && Number.isFinite(after) && after >= before && after < frame.validUntilMonoMs &&
      motionOwners === Number(needsMotion) && viewOwners === Number(frame.view !== null);
  }

  function invalidate() { current = null; change++; }

  /** @param {import('../contracts/kernel.js').ControlFrame|null} frame @param {readonly Contributor[]} contributors */
  function write(frame, contributors) {
    if (frame === null) { invalidate(); return; }
    if (disposed || writing) throw new Error('玩家输入已经关闭或正在写入。');
    writing = true;
    const before = change;
    try {
      if (types.isProxy(frame)) throw new TypeError('玩家输入需要普通数据帧。');
      const names = ['keys', 'frameRevision', 'validUntilMonoMs'];
      if (Object.hasOwn(frame, 'view')) names.push('view');
      const fields = readDataRecord(frame, names), keys = readDataRecord(fields.keys, keyNames);
      const view = fields.view == null ? null : readDataRecord(fields.view, ['yaw', 'pitch']);
      const now = clock.nowMonoMs();
      if (Object.values(keys).some(value => typeof value !== 'boolean') ||
          view && Object.values(view).some(value => typeof value !== 'number' || !Number.isFinite(value)) ||
          !Number.isSafeInteger(fields.frameRevision) || /** @type {number} */(fields.frameRevision) <= revision ||
          typeof fields.validUntilMonoMs !== 'number' || !Number.isFinite(fields.validUntilMonoMs) ||
          !Number.isFinite(now) || now < 0 || fields.validUntilMonoMs <= now || fields.validUntilMonoMs > now + maxInputDurationMs ||
          !Array.isArray(contributors) || contributors.length < 1 || contributors.length > 7) throw new TypeError('玩家输入字段、修订或期限无效。');
      const snapshot = Object.freeze({ keys: Object.freeze(/** @type {import('../contracts/kernel.js').ControlKeys} */(keys)),
        view: view ? Object.freeze(/** @type {import('../contracts/kernel.js').ControlView} */(view)) : null,
        frameRevision: /** @type {number} */(fields.frameRevision), validUntilMonoMs: fields.validUntilMonoMs });
      const input = Object.freeze({ frame: snapshot, contributors: Object.freeze(contributors.map(contributor =>
        Object.freeze({ context: contributor.context, lease: contributor.lease, resources: Object.freeze([...contributor.resources]) }))) });
      if (!valid(input) || change !== before || disposed) throw new Error('玩家输入贡献者或租约已失效。');
      revision = snapshot.frameRevision;
      current = input;
      contributorsByFrame.set(snapshot, input.contributors);
      change++;
    } finally { writing = false; }
  }

  function read() {
    const input = current, before = change;
    if (!input || disposed || reading) return null;
    reading = true;
    try {
      if (!valid(input) || current !== input || change !== before) {
        if (current === input) invalidate();
        return null;
      }
      return input.frame;
    } finally { reading = false; }
  }
  /** 已消费帧的归属可以在释放后查询，实际写入须重新读取有效帧。
   * @param {Frame|null} frame @param {Contributor['lease']} lease @param {'motion'|'view'} resource */
  function contributed(frame, lease, resource) {
    const contributors = frame && contributorsByFrame.get(frame);
    if (!contributors || !(resource === 'motion' ? Object.values(frame.keys).some(Boolean) : frame.view)) return false;
    return contributors.some(part => part.lease === lease && part.resources.includes(resource));
  }
  function dispose() { if (disposed) return; disposed = true; invalidate(); }
  return Object.freeze({ write, read, contributed, invalidate, dispose });
}
