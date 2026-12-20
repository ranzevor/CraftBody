import test from 'node:test';
import assert from 'node:assert/strict';
import { createControlArbiter, CONTROL_KEYS, CONTROL_RESOURCES } from '../src/scheduler/controlArbiter.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createMonotonicClock } from '../src/sessions/clock.js';

/** @typedef {import('../src/contracts/kernel.js').ActionContext} ActionContext */
/** @typedef {import('../src/contracts/kernel.js').SessionSnapshot} SessionSnapshot */
/** @typedef {import('../src/contracts/kernel.js').ContextValidationResult} ContextValidationResult */
/** @typedef {import('../src/scheduler/controlArbiter.js').ControlResult} ControlResult */
/** @typedef {import('../src/scheduler/controlArbiter.js').ControlFrame} ControlFrame */
/** @typedef {import('../src/scheduler/controlArbiter.js').ControlLease} ControlLease */
/** @typedef {import('../src/scheduler/controlArbiter.js').ControlResource} ControlResource */
/** @typedef {import('../src/scheduler/controlArbiter.js').ControlContributor} ControlContributor */

/** @template {import('../src/contracts/kernel.js').ClockPort} [TClock=FakeClock]
 * @param {{cleanupTimeoutMs?:number,maxInputDurationMs?:number,settleOwner?:(owner:string,deadline:number)=>Promise<{settled:boolean}>,writeFrame?:(frame:ControlFrame|null,contributors:readonly ControlContributor[])=>void,isolate?:(reason:string)=>void}} [options] @param {TClock} [sourceClock] */
function fixture(options = {}, sourceClock) {
  const clock = sourceClock ?? new FakeClock();
  let snapshot = /** @type {SessionSnapshot} */ ({ sessionRef: 'session', epoch: 1, dimensionEpoch: 1, executionGeneration: 1, state: 'ready', gameVersion: '1.21.1', dimensionRef: 'overworld', isolated: false });
  /** @type {WeakSet<ActionContext>} */
  const signed = new WeakSet();
  /** @type {(ControlFrame|null)[]} */
  const writes = [];
  /** @type {(readonly ControlContributor[])[]} */
  const contributors = [];
  /** @type {string[]} */
  const isolations = [];
  let contextSerial = 0;
  const arbiter = createControlArbiter({
    clock, getSnapshot: () => Object.freeze({ ...snapshot }),
    /** @returns {ContextValidationResult} */
    validateContext: context => signed.has(context) ? { valid: true } : { valid: false, reason: 'unsignedContext' },
    writeFrame: (frame, qualifiers) => { writes.push(frame); contributors.push(qualifiers); return options.writeFrame?.(frame, qualifiers); },
    settleOwner: options.settleOwner ?? (async () => ({ settled: true })),
    isolate: reason => { isolations.push(reason); return options.isolate?.(reason); },
    maxInputDurationMs: options.maxInputDurationMs ?? 1000,
    cleanupTimeoutMs: options.cleanupTimeoutMs ?? 100,
  });
  /** @param {string} operationRef @param {number} [deadlineMonoMs] @param {number} [operationDeadlineMonoMs] @param {boolean} [itemUse] */
  function context(operationRef, deadlineMonoMs = 5000, operationDeadlineMonoMs = deadlineMonoMs,itemUse=false) {
    const controller = new AbortController();
    const value = Object.freeze(/** @type {ActionContext} */ ({ ...snapshot, contextRef: `context:${++contextSerial}`, operationRef, parentContextRef: null, authorizationScope: { botRef: 'bot', permissions: itemUse?['control','itemUse']:['control'] }, clock, signal: controller.signal, deadlineMonoMs, operationDeadlineMonoMs }));
    signed.add(value);
    return { value, controller };
  }
  /** @param {Partial<SessionSnapshot>} changes */
  const change = changes => { snapshot = { ...snapshot, ...changes }; };
  return { clock, writes, contributors, isolations, arbiter, context, change };
}

/** @param {ControlResult} result @returns {ControlLease} */
function leaseOf(result) {
  assert.equal(result.status, 'granted');
  if (result.status !== 'granted') throw new Error('夹具租约未获授予。');
  return result.lease;
}

/** @param {number} [frameRevision] @param {number} [validUntilMonoMs] @returns {ControlFrame} */
function movingFrame(frameRevision = 1, validUntilMonoMs = 1000) {
  return { keys: { forward: true, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }, frameRevision, validUntilMonoMs };
}

test('K07 固定资源全集合原子授予，冲突不取得半套资源', () => {
  const f = fixture();
  const a = f.context('a').value;
  const b = f.context('b').value;
  const c = f.context('c').value;
  leaseOf(f.arbiter.controlPort.acquire(['hand'], a));
  assert.deepEqual(f.arbiter.controlPort.acquire(['motion', 'hand'], b), { status: 'conflict', reason: 'resourceOwned' });
  leaseOf(f.arbiter.controlPort.acquire(['motion'], c));
  assert.equal(f.arbiter.inspect().leases.length, 2);
  assert.deepEqual(CONTROL_RESOURCES, ['motion', 'view', 'hand', 'equipment', 'itemUse', 'window', 'terrain', 'chat', 'wake', 'dismount']);
  const chat=leaseOf(f.arbiter.controlPort.acquire(['chat'],b));
  assert.deepEqual(chat.resources,['chat']);
  assert.deepEqual(f.arbiter.controlPort.acquire(['chat','window'],f.context('reader').value),{status:'conflict',reason:'resourceOwned'});
  leaseOf(f.arbiter.controlPort.acquire(['window'],f.context('local').value));
  assert.equal(f.arbiter.inspect().leases.length,4);
  leaseOf(f.arbiter.controlPort.acquire(['dismount'],f.context('passenger').value));
  assert.deepEqual(f.arbiter.controlPort.acquire(['dismount','wake'],f.context('other').value),
    {status:'conflict',reason:'resourceOwned'});
  leaseOf(f.arbiter.controlPort.acquire(['wake'],f.context('sleep').value));
  assert.equal(f.arbiter.inspect().leases.length,6);
  assert.equal(f.writes.length, 0);
  f.arbiter.dispose();
  assert.equal(f.clock.pendingCount, 0);
});

test('同一父操作显式复用，扩展签发新版本并收窄期限，旧 release 不释放新租约', () => {
  const f = fixture();
  const root = f.context('a', 5000).value;
  const original = leaseOf(f.arbiter.controlPort.acquire(['motion'], root));
  assert.equal(leaseOf(f.arbiter.controlPort.acquire(['motion'], root)), original);
  f.arbiter.controlPort.apply(original, movingFrame(), root);
  const child = f.context('a', 3000, 5000).value;
  const expanded = leaseOf(f.arbiter.controlPort.acquire(['view'], child));
  assert.deepEqual(original.resources, ['motion']);
  assert.deepEqual(expanded.resources, ['motion', 'view']);
  assert.ok(expanded.leaseRevision > original.leaseRevision);
  assert.equal(original.state, 'released');
  assert.equal(expanded.expiresAtMonoMs, 3000);
  assert.equal(f.writes.at(-1), null);
  assert.equal(f.arbiter.controlPort.release(original, root).status, 'rejected');
  assert.equal(f.arbiter.controlPort.acquire(['motion'], f.context('b').value).status, 'conflict');
  const later = leaseOf(f.arbiter.controlPort.acquire(['motion', 'view'], f.context('a', 4900, 5000).value));
  assert.equal(later.expiresAtMonoMs, 3000);
  f.arbiter.dispose();
});

test('租约和上下文按实例身份、所有者与会话代次核验', () => {
  const f = fixture();
  const other = fixture();
  const a = f.context('a').value;
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion'], a));
  assert.equal(f.arbiter.controlPort.validateLease({ ...lease }, a).valid, false);
  assert.equal(other.arbiter.controlPort.validateLease(lease, other.context('a').value).valid, false);
  assert.equal(f.arbiter.controlPort.validateLease(lease, { ...a }).valid, false);
  assert.equal(f.arbiter.controlPort.validateLease(lease, f.context('b').value).valid, false);
  f.arbiter.controlPort.apply(lease, movingFrame(), a);
  f.change({ executionGeneration: 2 });
  assert.equal(f.arbiter.controlPort.validateLease(lease, a).valid, false);
  assert.equal(f.writes.at(-1), null);
  f.arbiter.dispose(); other.arbiter.dispose();
});

test('动作期限自主撤销，取消同步清零，旧 release 不删除后继所有者', () => {
  const f = fixture();
  const a = f.context('a', 200);
  const first = leaseOf(f.arbiter.controlPort.acquire(['motion'], a.value));
  assert.equal(f.arbiter.controlPort.apply(first, movingFrame(1, 200), a.value).status, 'accepted');
  f.clock.advanceTo(200);
  assert.equal(first.state, 'released');
  assert.equal(f.writes.at(-1), null);
  const b = f.context('b');
  const next = leaseOf(f.arbiter.controlPort.acquire(['motion'], b.value));
  assert.equal(f.arbiter.controlPort.release(first, a.value).status, 'released');
  assert.equal(f.arbiter.controlPort.validateLease(next, b.value).valid, true);
  f.arbiter.controlPort.apply(next, movingFrame(1, 500), b.value);
  b.controller.abort();
  assert.equal(next.state, 'released');
  assert.equal(f.writes.at(-1), null);
  assert.equal(f.clock.pendingCount, 0);
  f.arbiter.dispose();
});

test('完整布尔按键、有限视角、帧版本和有界期限逐项核验', () => {
  const f = fixture();
  const a = f.context('a').value;
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion', 'view'], a));
  const frame = movingFrame();
  assert.equal(f.arbiter.controlPort.apply(lease, { ...frame, keys: /** @type {any} */ ({ forward: true }) }, a).status, 'rejected');
  assert.equal(f.arbiter.controlPort.apply(lease, { ...frame, keys: /** @type {any} */ ({ ...frame.keys, forward: 1 }) }, a).status, 'rejected');
  assert.equal(f.arbiter.controlPort.apply(lease, { ...frame, view: { yaw: NaN, pitch: 0 } }, a).status, 'rejected');
  assert.equal(f.arbiter.controlPort.apply(lease, { ...frame, validUntilMonoMs: 1001 }, a).status, 'rejected');
  assert.equal(f.arbiter.controlPort.apply(lease, { ...frame, view: { yaw: 1, pitch: 0.2 } }, a).status, 'accepted');
  const count = f.writes.length;
  assert.equal(f.arbiter.controlPort.apply(lease, frame, a).status, 'rejected');
  f.arbiter.inspect(); f.arbiter.controlPort.validateLease(lease, a);
  assert.equal(f.writes.length, count);
  f.clock.advanceTo(1000, { deferCallbacks: true });
  assert.equal(f.arbiter.controlPort.apply(lease, movingFrame(2, 1000), a).status, 'rejected');
  assert.equal(f.writes.at(-1), null);
  f.clock.flush(); f.arbiter.dispose();
  assert.equal(f.clock.pendingCount, 0);
});

test('视角与运动的独立所有者不会互相清空有效输入', () => {
  const f = fixture();
  const motion = f.context('motion').value;
  const view = f.context('view').value;
  const lm = leaseOf(f.arbiter.controlPort.acquire(['motion'], motion));
  const lv = leaseOf(f.arbiter.controlPort.acquire(['view'], view));
  f.arbiter.controlPort.apply(lm, movingFrame(), motion);
  const keys = { ...movingFrame().keys, forward: false };
  f.arbiter.controlPort.apply(lv, { keys, view: { yaw: 0.5, pitch: 0 }, frameRevision: 1, validUntilMonoMs: 500 }, view);
  assert.equal(f.writes.at(-1)?.keys.forward, true);
  assert.equal(f.writes.at(-1)?.view?.yaw, 0.5);
  f.clock.advanceTo(500);
  assert.equal(f.writes.at(-1)?.keys.forward, true);
  assert.equal(f.writes.at(-1)?.view, null);
  f.arbiter.dispose();
});

test('K09 多保持只收窄输入，实例身份校验，最后解除不恢复缓存帧', () => {
  const f = fixture();
  const a = f.context('a').value;
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion', 'view'], a));
  f.arbiter.controlPort.apply(lease, movingFrame(), a);
  const one = f.arbiter.safetyPort.hold('danger', ['motion']);
  const two = f.arbiter.safetyPort.hold('watchdog', ['motion']);
  assert.equal(f.writes.at(-1), null);
  assert.equal(f.arbiter.safetyPort.releaseHold({ ...one }).status, 'rejected');
  assert.equal(f.arbiter.safetyPort.releaseHold(one).status, 'released');
  assert.deepEqual(f.arbiter.controlPort.validateLease(lease, a, ['motion']), { valid: false, reason: 'safetyHold' });
  f.arbiter.controlPort.apply(lease, movingFrame(2), a);
  f.arbiter.safetyPort.releaseHold(two);
  assert.equal(f.arbiter.inspect().requestedFrame, null);
  assert.equal(f.arbiter.controlPort.apply(lease, movingFrame(3), a).status, 'accepted');
  assert.equal(f.writes.at(-1)?.keys.forward, true);
  assert.equal('hold' in f.arbiter.controlPort, false);
  f.arbiter.dispose();
});

test('保持 motion 不清除 view，解除 view 保持也不恢复旧视角请求', () => {
  const f = fixture();
  const a = f.context('a').value;
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion', 'view'], a));
  f.arbiter.controlPort.apply(lease, { ...movingFrame(), view: { yaw: 1, pitch: 0.1 } }, a);
  const motion = f.arbiter.safetyPort.hold('hazard', ['motion']);
  assert.equal(f.writes.at(-1)?.keys.forward, false);
  assert.equal(f.writes.at(-1)?.view?.yaw, 1);
  const view = f.arbiter.safetyPort.hold('view-lock', ['view']);
  assert.equal(f.writes.at(-1), null);
  f.arbiter.safetyPort.releaseHold(motion); f.arbiter.safetyPort.releaseHold(view);
  assert.equal(f.arbiter.inspect().requestedFrame, null);
  f.arbiter.dispose();
});

test('K08 紧急独占先清零并保留资源，收尾确认后才授予', async () => {
  /** @type {(value:{settled:boolean})=>void} */
  let settle = () => {};
  const deferred = new Promise(/** @param {(value:{settled:boolean})=>void} resolve */ resolve => { settle = resolve; });
  /** @type {{owner:string,deadline:number}[]} */
  const calls = [];
  const f = fixture({ settleOwner: (owner, deadline) => { calls.push({ owner, deadline }); return deferred; } });
  const old = f.context('old').value;
  const previous = leaseOf(f.arbiter.controlPort.acquire(['motion', 'hand'], old));
  f.arbiter.controlPort.apply(previous, movingFrame(), old);
  const urgent = f.context('urgent').value;
  const pending = f.arbiter.safetyPort.requestEmergency(['motion'], urgent);
  assert.equal(previous.state, 'revoking');
  assert.equal(f.writes.at(-1), null);
  assert.deepEqual(calls, [{ owner: 'old', deadline: 100 }]);
  assert.equal(f.arbiter.controlPort.acquire(['hand'], f.context('third').value).status, 'conflict');
  assert.equal(f.arbiter.controlPort.release(previous, old).status, 'conflict');
  assert.equal((await f.arbiter.safetyPort.requestEmergency(['motion'], urgent)).status, 'conflict');
  settle({ settled: true });
  const next = leaseOf(await pending);
  assert.equal(previous.state, 'released');
  assert.equal(f.arbiter.controlPort.release(previous, old).status, 'released');
  assert.equal(f.arbiter.controlPort.validateLease(next, urgent).valid, true);
  f.arbiter.controlPort.apply(next, movingFrame(), urgent);
  f.arbiter.controlPort.release(next, urgent);
  assert.equal(f.writes.at(-1), null);
  f.arbiter.dispose();
  assert.equal(f.clock.pendingCount, 0);
});

test('紧急收尾 false 或抛错均隔离，旧 release 和迟到确认不能重新授予', async () => {
  for (const fails of [false, true]) {
    const f = fixture({ settleOwner: async () => { if (fails) throw new Error('夹具收尾失败。'); return { settled: false }; } });
    const old = f.context('old').value;
    const previous = leaseOf(f.arbiter.controlPort.acquire(['hand'], old));
    assert.equal((await f.arbiter.safetyPort.requestEmergency(['hand'], f.context('urgent').value)).status, 'isolated');
    assert.equal(f.arbiter.inspect().isolated, true);
    assert.equal(f.isolations.length, 1);
    f.arbiter.controlPort.release(previous, old);
    assert.equal(f.arbiter.controlPort.acquire(['hand'], f.context('later').value).status, 'rejected');
    f.arbiter.dispose();
    assert.equal(f.clock.pendingCount, 0);
  }
});

test('紧急收尾固定期限的等号与迟到回调均超时，隔离后禁止授予', async () => {
  /** @type {(value:{settled:boolean})=>void} */
  let settle = () => {};
  const deferred = new Promise(/** @param {(value:{settled:boolean})=>void} resolve */ resolve => { settle = resolve; });
  const f = fixture({ settleOwner: () => deferred });
  leaseOf(f.arbiter.controlPort.acquire(['motion'], f.context('old').value));
  const urgent = f.context('urgent').value;
  const pending = f.arbiter.safetyPort.requestEmergency(['motion'], urgent);
  f.clock.advanceTo(100, { deferCallbacks: true });
  assert.equal(f.arbiter.controlPort.acquire(['view'], f.context('unrelated').value).status, 'rejected');
  assert.equal(f.arbiter.inspect().isolated, true);
  settle({ settled: true });
  assert.deepEqual(await pending, { status: 'timeout', reason: 'cleanupTimeout' });
  assert.equal(f.arbiter.inspect().isolated, true);
  assert.equal(f.arbiter.controlPort.acquire(['motion'], urgent).status, 'rejected');
  f.arbiter.dispose();
  assert.equal(f.clock.pendingCount, 0);
});

test('紧急等待期间取消或代次变化不授予新所有者', async () => {
  for (const cancel of [true, false]) {
    /** @type {(value:{settled:boolean})=>void} */
    let settle = () => {};
    const deferred = new Promise(/** @param {(value:{settled:boolean})=>void} resolve */ resolve => { settle = resolve; });
    const f = fixture({ settleOwner: () => deferred });
    leaseOf(f.arbiter.controlPort.acquire(['window'], f.context('old').value));
    const urgent = f.context('urgent');
    const pending = f.arbiter.safetyPort.requestEmergency(['window'], urgent.value);
    if (cancel) urgent.controller.abort(); else f.change({ dimensionEpoch: 2 });
    settle({ settled: true });
    assert.equal((await pending).status, 'rejected');
    assert.equal(f.arbiter.inspect().leases.length, 0);
    f.arbiter.dispose();
  }
});

test('写入器抛错报告可能已发并隔离；不宣称提交没有发生', () => {
  const f = fixture({ writeFrame: () => { throw new Error('夹具写入后故障。'); } });
  const a = f.context('a').value;
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion'], a));
  assert.deepEqual(f.arbiter.controlPort.apply(lease, movingFrame(), a), { status: 'rejected', reason: 'writeUncertain' });
  assert.equal(f.writes.length, 1);
  assert.equal(f.arbiter.inspect().writeUncertain, true);
  assert.equal(f.arbiter.inspect().isolated, true);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.isolations, ['writeUncertain']);
  const disposed = f.arbiter.dispose();
  assert.deepEqual(disposed, { status: 'rejected', reason: 'writeUncertain' });
  assert.equal(f.arbiter.dispose(), disposed);
  assert.equal(f.clock.pendingCount, 0);
});

test('伪造的缺失信号上下文拒绝，不触发控制写入', () => {
  const f = fixture();
  const a = f.context('a').value;
  const fake = /** @type {ActionContext} */ (/** @type {unknown} */ ({ ...a, signal: undefined }));
  assert.deepEqual(f.arbiter.controlPort.acquire(['motion'], fake), { status: 'rejected', reason: 'invalidSignal' });
  assert.equal(f.writes.length, 0);
  f.arbiter.dispose();
});

test('dispose 中断挂起抢占，重复关闭同一结果并清理所有时钟任务', async () => {
  const f = fixture({ settleOwner: () => new Promise(() => {}) });
  leaseOf(f.arbiter.controlPort.acquire(['terrain'], f.context('old').value));
  const pending = f.arbiter.safetyPort.requestEmergency(['terrain'], f.context('urgent').value);
  const result = f.arbiter.dispose();
  assert.equal(f.arbiter.dispose(), result);
  assert.deepEqual(await pending, { status: 'rejected', reason: 'disposed' });
  assert.equal(f.clock.pendingCount, 0);
  assert.equal(f.arbiter.controlPort.acquire(['terrain'], f.context('later').value).status, 'rejected');
});

test('输入期限配置与资源名称校验', () => {
  for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => fixture({ maxInputDurationMs: value }), /正安全整数/);
  for (const value of [0, -1, Infinity]) assert.throws(() => fixture({ cleanupTimeoutMs: value }), /正整数/);
  const f = fixture({ maxInputDurationMs: 1 });
  const a = f.context('a').value;
  assert.equal(f.arbiter.controlPort.acquire(/** @type {ControlResource[]} */ ([]), a).status, 'rejected');
  assert.equal(f.arbiter.controlPort.acquire(['motion', 'motion'], a).status, 'rejected');
  assert.equal(f.arbiter.controlPort.acquire(/** @type {any} */ (['unknown']), a).status, 'rejected');
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion'], a));
  assert.equal(f.arbiter.controlPort.apply(lease, movingFrame(1, 2), a).status, 'rejected');
  assert.equal(f.arbiter.controlPort.apply(lease, movingFrame(1, 1), a).status, 'accepted');
  f.clock.advanceTo(1);
  assert.equal(f.writes.at(-1), null);
  assert.equal(CONTROL_KEYS.length, 7);
  f.arbiter.dispose();
});

test('较长输入预算仍受租约和父上下文的绝对期限限制', () => {
  const f = fixture({ maxInputDurationMs: 2000 });
  const owner = f.context('owner', 1500).value;
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion'], owner));
  assert.equal(f.arbiter.controlPort.apply(lease, movingFrame(1, 1501), owner).status, 'rejected');
  assert.equal(f.arbiter.controlPort.apply(lease, movingFrame(1, 1500), owner).status, 'accepted');
  f.clock.advanceTo(1500);
  assert.equal(f.writes.at(-1), null);
  f.arbiter.dispose();
});

test('自主紧急超时在时钟回调当刻隔离，不等待 Promise 恢复', async () => {
  const f = fixture({ settleOwner: () => new Promise(() => {}) });
  leaseOf(f.arbiter.controlPort.acquire(['hand'], f.context('old').value));
  const pending = f.arbiter.safetyPort.requestEmergency(['hand'], f.context('urgent').value);
  f.clock.advanceTo(100);
  assert.equal(f.isolations.length, 1);
  assert.equal(f.arbiter.controlPort.acquire(['view'], f.context('unrelated').value).status, 'rejected');
  assert.deepEqual(await pending, { status: 'timeout', reason: 'cleanupTimeout' });
  f.arbiter.dispose();
  assert.equal(f.clock.pendingCount, 0);
});

test('已释放租约仍拒绝伪造上下文，重复原上下文释放稳定', () => {
  const f = fixture();
  const a = f.context('a').value;
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion'], a));
  assert.equal(f.arbiter.controlPort.release(lease, a).status, 'released');
  assert.equal(f.arbiter.controlPort.release(lease, { ...a }).status, 'rejected');
  assert.equal(f.arbiter.controlPort.release(lease, a).status, 'released');
  f.arbiter.dispose();
});

test('单调时钟每次取样前进 0.01 毫秒时，相对 1 毫秒输入按签发期限生效并自动释放', {timeout:5000}, async t => {
  let hundredths = 25;
  const clock = createMonotonicClock({readMonoMs: () => ++hundredths / 100});
  let writtenUntil = 0;
  let cleared = () => {};
  const released = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { cleared = resolve; });
  const f = fixture({maxInputDurationMs:1, writeFrame:frame => {
    if (frame) writtenUntil = frame.validUntilMonoMs;
    else cleared();
  }}, clock);
  t.after(() => { f.arbiter.dispose(); clock.dispose(); });
  const owner = f.context('timed').value;
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion'], owner));
  const callerDeadline = clock.nowMonoMs() + 1;
  assert.deepEqual(f.arbiter.controlPort.apply(lease, movingFrame(1, callerDeadline), owner),
    {status:'rejected', reason:'invalidFrameDeadline'});
  const applied = f.arbiter.controlPort.applyFor(lease, {keys:movingFrame().keys, frameRevision:1}, 1, owner);
  assert.equal(applied.status, 'accepted');
  assert.equal(applied.validUntilMonoMs, writtenUntil);
  assert.ok(writtenUntil > callerDeadline && writtenUntil > clock.nowMonoMs());
  hundredths = Math.ceil(writtenUntil * 100);
  await released;
  assert.ok(clock.nowMonoMs() >= writtenUntil);
});

test('相对帧拒绝超额及非正整数时长，签发期限受租约和父期限限制', () => {
  const f = fixture({maxInputDurationMs:5}), owner = f.context('timed',4.5).value;
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion'], owner));
  const frame = {keys:movingFrame().keys, frameRevision:1};
  for (const duration of [0, -1, 1.5, 6, NaN, Infinity]) {
    assert.deepEqual(f.arbiter.controlPort.applyFor(lease, frame, duration, owner),
      {status:'rejected', reason:'invalidFrameDeadline'});
  }
  f.clock.advanceTo(3);
  assert.deepEqual(f.arbiter.controlPort.applyFor(lease, frame, 5, owner), {status:'accepted', validUntilMonoMs:4.5});
  f.clock.advanceTo(3.75);
  assert.deepEqual(f.arbiter.controlPort.applyFor(lease, {...frame,frameRevision:2}, 1, owner),
    {status:'rejected', reason:'invalidFrameDeadline'});
  f.clock.advanceTo(4.5);
  assert.equal(f.writes.at(-1), null);
  f.arbiter.dispose();
});

test('实际输入剩余期限不足 1 毫秒拒绝，1 毫秒边界接受', () => {
  const f = fixture();
  const a = f.context('a').value;
  const lease = leaseOf(f.arbiter.controlPort.acquire(['motion'], a));
  assert.equal(f.arbiter.controlPort.apply(lease, movingFrame(1, 0.01), a).status, 'rejected');
  assert.equal(f.arbiter.controlPort.apply(lease, movingFrame(1, 0.999), a).status, 'rejected');
  f.clock.advanceTo(0.25);
  assert.equal(f.arbiter.controlPort.apply(lease, movingFrame(1, 1), a).status, 'rejected');
  assert.equal(f.arbiter.controlPort.apply(lease, movingFrame(1, 1.25), a).status, 'accepted');
  f.clock.advanceTo(1.25);
  assert.equal(f.writes.at(-1), null);
  f.arbiter.dispose();
});

test('合并输入保留每个实际提交上下文与租约，资格投影冻结且不包含无帧所有者', () => {
  const f = fixture();
  const motion = f.context('motion').value;
  const view = f.context('view').value;
  const hand = f.context('hand').value;
  const lm = leaseOf(f.arbiter.controlPort.acquire(['motion'], motion));
  const lv = leaseOf(f.arbiter.controlPort.acquire(['view'], view));
  leaseOf(f.arbiter.controlPort.acquire(['hand'], hand));
  f.arbiter.controlPort.apply(lm, movingFrame(), motion);
  const keys = { ...movingFrame().keys, forward: false };
  f.arbiter.controlPort.apply(lv, { keys, view: { yaw: 0.5, pitch: 0 }, frameRevision: 1, validUntilMonoMs: 500 }, view);
  const projected = /** @type {readonly ControlContributor[]} */ (f.contributors.at(-1));
  assert.equal(projected.length, 2);
  assert.equal(projected[0].context, motion);
  assert.equal(projected[0].lease, lm);
  assert.deepEqual(projected[0].resources, ['motion']);
  assert.equal(projected[1].context, view);
  assert.equal(projected[1].lease, lv);
  assert.ok(Object.isFrozen(projected));
  assert.ok(projected.every(entry => Object.isFrozen(entry) && Object.isFrozen(entry.resources)));
  assert.throws(() => { /** @type {any} */ (projected[0]).context = hand; }, TypeError);
  assert.throws(() => { /** @type {any} */ (projected[0].resources).push('hand'); }, TypeError);
  const child = f.context('motion').value;
  const count = f.writes.length;
  f.arbiter.controlPort.apply(lm, movingFrame(2), child);
  assert.equal(f.writes.length, count + 1);
  assert.equal(f.contributors.at(-1)?.[0].context, child);
  f.clock.advanceTo(500);
  assert.equal(f.contributors.at(-1)?.length, 1);
  assert.equal(f.contributors.at(-1)?.[0].context, child);
  f.arbiter.controlPort.release(lm, child);
  assert.equal(f.writes.at(-1), null);
  assert.deepEqual(f.contributors.at(-1), []);
  f.arbiter.dispose();
});

test('物理输入端口返回 thenable 为不确定写入，异步隔离拒绝被消费', async () => {
  /** @type {(() => unknown)[]} */
  const callbacks = [
    () => Promise.resolve(),
    () => Promise.reject(new Error('夹具异步写入失败。')),
    () => ({ then: /** @param {unknown} resolve @param {(reason:Error)=>void} reject */ (resolve, reject) => { reject(new Error('夹具 thenable 写入失败。')); } }),
  ];
  for (const callback of callbacks) {
    const f = fixture({ writeFrame: callback, isolate: () => Promise.reject(new Error('夹具异步隔离失败。')) });
    const a = f.context('a').value;
    const lease = leaseOf(f.arbiter.controlPort.acquire(['motion'], a));
    assert.deepEqual(f.arbiter.controlPort.apply(lease, movingFrame(), a), { status: 'rejected', reason: 'writeUncertain' });
    assert.equal(f.arbiter.inspect().isolated, true);
    assert.equal(f.arbiter.inspect().writeUncertain, true);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(f.arbiter.inspect().isolationCallbackFailed, true);
    assert.deepEqual(f.isolations, ['writeUncertain']);
    assert.equal(f.writes.length, 1);
    assert.equal(f.arbiter.controlPort.acquire(['view'], f.context('later').value).status, 'rejected');
    f.arbiter.dispose();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(f.clock.pendingCount, 0);
  }
});

test('同维度校正仅为使用中的原手换发停止凭据，不续普通控制或清理时限',()=>{
  const f=fixture(),original=f.context('use',1000,1000,true);
  const lease=leaseOf(f.arbiter.controlPort.acquire(['itemUse','window','hand'],original.value));
  const {recoveryPort:recovery,safetyPort:safety}=f.arbiter;
  const previous=recovery.reserve(lease,original.value);
  const cleanup={contextRef:'cleanup',sessionRef:'session',operationRef:'use',epoch:1,dimensionEpoch:1,
    signal:new AbortController().signal,clock:f.clock,cleanupDeadlineMonoMs:500};
  f.change({executionGeneration:2});
  const next=safety.correctItemUse(previous);assert.ok(next);assert.notEqual(next,previous);
  assert.equal(recovery.validateItemRelease(previous,cleanup).valid,false);
  assert.equal(recovery.validateItemRelease(next,cleanup).valid,true);
  assert.equal(recovery.validateItemRelease(next,{...cleanup,operationRef:'another'}).valid,false);
  assert.equal(recovery.validate(next,cleanup).valid,false);
  assert.equal(f.arbiter.controlPort.validateLease(lease,original.value,['hand']).valid,false);
  assert.equal(f.arbiter.controlPort.acquire(['hand'],f.context('later').value).status,'conflict');
  f.clock.advanceTo(80);f.change({executionGeneration:3});
  const last=safety.correctItemUse(next);assert.ok(last);
  assert.equal(recovery.validateItemRelease(next,cleanup).valid,false);
  assert.equal(recovery.validateItemRelease(last,cleanup).valid,true);
  f.clock.advanceTo(100);
  assert.equal(recovery.validateItemRelease(last,cleanup).valid,false);
  assert.deepEqual(f.isolations,['inventoryRecoveryFailed']);
  f.arbiter.dispose();assert.equal(f.clock.pendingCount,0);
});

test('普通库存、无使用授权、跳代、换连接或维度均不能取得校正后的停止凭据',()=>{
  for(const failure of ['inventory','permission','skipped','connection','dimension','isolated','foreign']){
    const f=fixture(),original=f.context('item',1000,1000,failure!=='permission');
    const lease=leaseOf(f.arbiter.controlPort.acquire(failure==='inventory'?['window','hand']:['window','hand','itemUse'],original.value));
    const token=f.arbiter.recoveryPort.reserve(lease,original.value);
    f.change({executionGeneration:failure==='skipped'?3:2,epoch:failure==='connection'?2:1,
      dimensionEpoch:failure==='dimension'?2:1,isolated:failure==='isolated'});
    assert.equal(f.arbiter.safetyPort.correctItemUse(failure==='foreign'?{}:token),null);
    assert.equal(lease.state,'released');
    f.arbiter.dispose();assert.equal(f.clock.pendingCount,0);
  }
});

test('库存恢复保留原租约资源，取消后仅清理可用且完成后释放排他权',()=>{
  const f=fixture(),original=f.context('inventory'),lease=leaseOf(f.arbiter.controlPort.acquire(['window','hand'],original.value));
  const reservation=f.arbiter.recoveryPort.reserve(lease,original.value);
  original.controller.abort();
  const cleanup={contextRef:'cleanup',sessionRef:original.value.sessionRef,operationRef:original.value.operationRef,
    epoch:original.value.epoch,dimensionEpoch:original.value.dimensionEpoch,clock:f.clock,signal:new AbortController().signal,cleanupDeadlineMonoMs:100};
  assert.equal(f.arbiter.controlPort.validateLease(lease,original.value,['window','hand']).valid,false);
  assert.equal(f.arbiter.recoveryPort.validate(reservation,cleanup).valid,true);
  assert.equal(f.arbiter.recoveryPort.validate(Object.freeze({}),cleanup).valid,false);
  assert.equal(f.arbiter.recoveryPort.validateItemRelease(reservation,cleanup).valid,false);
  const next=f.context('next').value;
  assert.equal(f.arbiter.controlPort.acquire(['hand'],next).status,'conflict');
  leaseOf(f.arbiter.controlPort.acquire(['motion'],next));
  assert.equal(f.arbiter.recoveryPort.release(reservation,true).status,'released');
  leaseOf(f.arbiter.controlPort.acquire(['window','hand'],next));
  f.arbiter.dispose();assert.equal(f.clock.pendingCount,0);
});

test('库存恢复拒绝旧执行代次，超过清理预算后隔离',()=>{
  for(const change of ['generation','deadline']){
    const f=fixture(),original=f.context('inventory'),lease=leaseOf(f.arbiter.controlPort.acquire(['window','hand'],original.value));
    const reservation=f.arbiter.recoveryPort.reserve(lease,original.value);original.controller.abort();
    const cleanup={contextRef:'cleanup',sessionRef:original.value.sessionRef,operationRef:original.value.operationRef,
      epoch:original.value.epoch,dimensionEpoch:original.value.dimensionEpoch,clock:f.clock,signal:new AbortController().signal,cleanupDeadlineMonoMs:100};
    if(change==='generation')f.change({executionGeneration:2});else f.clock.advanceTo(100);
    assert.equal(f.arbiter.recoveryPort.validate(reservation,cleanup).valid,false);
    if(change==='deadline')assert.equal(f.arbiter.inspect().isolated,true);
    f.arbiter.dispose();assert.equal(f.clock.pendingCount,0);
  }
});

test('紧急撤销先激活原库存恢复保留，再等待旧操作清理',async()=>{
  /** @type {ReturnType<typeof fixture<FakeClock>>} */let f;
  /** @type {object} */let reservation;
  /** @type {ReturnType<ReturnType<typeof fixture>['context']>} */let original;
  let checked=false;
  f=fixture({settleOwner:async()=>{
    const cleanup={contextRef:'cleanup',sessionRef:original.value.sessionRef,operationRef:original.value.operationRef,
      epoch:original.value.epoch,dimensionEpoch:original.value.dimensionEpoch,clock:f.clock,signal:new AbortController().signal,cleanupDeadlineMonoMs:100};
    original.controller.abort();
    assert.equal(f.arbiter.recoveryPort.validate(reservation,cleanup).valid,true);checked=true;
    f.arbiter.recoveryPort.release(reservation,true);return {settled:true};
  }});
  original=f.context('original');const lease=leaseOf(f.arbiter.controlPort.acquire(['window','hand'],original.value));
  reservation=f.arbiter.recoveryPort.reserve(lease,original.value);
  const result=await f.arbiter.safetyPort.requestEmergency(['window','hand'],f.context('next').value);
  assert.equal(checked,true);assert.equal(result.status,'granted');assert.equal(f.arbiter.inspect().isolated,false);
  f.arbiter.dispose();assert.equal(f.clock.pendingCount,0);
});
