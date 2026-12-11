import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerControlInput } from '../src/physics/playerControlInput.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { FakeClock } from './helpers/fakeClock.js';

function fixture() {
  const clock = new FakeClock();
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  let session = { sessionRef: 'controls', epoch: 1, dimensionEpoch: 1, executionGeneration: 1,
    state: 'ready', gameVersion: '1.21.1', dimensionRef: 'minecraft:overworld', isolated: false };
  const contexts = createContextFactory({ clock, sessionRef: 'controls', botRef: 'A', getSnapshot: () => session,
    permissions: ['control'], cleanupTimeoutMs: 100, advanceExecution: () => {}, settleExecution: async () => true, isolate: () => {} });
  /** @type {(()=>void)|null} */let onValidate = null;
  /** @type {ReturnType<typeof createControlArbiter>} */let controls;
  const input = createPlayerControlInput({ clock, maxInputDurationMs: 250, validateLease: (lease, context, resources) => {
    onValidate?.(); return controls.controlPort.validateLease(lease, context, resources);
  } });
  controls = createControlArbiter({ clock, getSnapshot: () => session, validateContext: contexts.validate,
    writeFrame: input.write, settleOwner: async () => ({ settled: true }), isolate: () => {}, maxInputDurationMs: 250, cleanupTimeoutMs: 100 });
  /** @param {readonly import('../src/contracts/kernel.js').ControlResource[]} resources @param {number} [timeoutMs] */
  function owner(resources, timeoutMs = 1000) {
    const context = contexts.beginOperation({ botRef: 'A', permissions: ['control'] }, timeoutMs);
    const acquired = controls.controlPort.acquire(resources, context);
    assert.equal(acquired.status, 'granted');
    if (acquired.status !== 'granted') throw new Error('夹具租约未授予。');
    return { context, lease: acquired.lease };
  }
  return { clock, input, contexts, controls, owner,
    /** @param {(()=>void)|null} hook */onValidate: hook => { onValidate = hook; },
    /** @param {Partial<typeof session>} value */change: value => { session = { ...session, ...value }; },
    close: () => { input.dispose(); controls.dispose(); contexts.dispose(); assert.equal(clock.pendingCount, 0); } };
}

/** @param {number} [revision] @param {number} [deadline] @returns {import('../src/contracts/kernel.js').ControlFrame} */
function frame(revision = 1, deadline = 200) {
  return { keys: { forward: true, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
    view: null, frameRevision: revision, validUntilMonoMs: deadline };
}

test('仲裁输入按资源合并，物理端获得不可变快照', t => {
  const f = fixture(); t.after(f.close);
  const motion = f.owner(['motion']), view = f.owner(['view']);
  const request = frame();
  assert.equal(f.controls.controlPort.apply(motion.lease, request, motion.context).status, 'accepted');
  Object.assign(request.keys, { forward: false });
  assert.equal(f.input.read()?.keys.forward, true);
  assert.equal(f.controls.controlPort.apply(view.lease, { ...frame(), keys: request.keys, view: { yaw: 35, pitch: 12 } }, view.context).status, 'accepted');
  const snapshot = f.input.read();
  assert.equal(snapshot?.keys.forward, true); assert.deepEqual(snapshot?.view, { yaw: 35, pitch: 12 });
  assert.ok(Object.isFrozen(snapshot)); assert.ok(Object.isFrozen(snapshot?.keys)); assert.ok(Object.isFrozen(snapshot?.view));
  assert.equal(f.input.contributed(snapshot, motion.lease, 'motion'), true);
  assert.equal(f.input.contributed(snapshot, motion.lease, 'view'), false);
  assert.equal(f.input.contributed(snapshot, view.lease, 'view'), true);
  f.controls.controlPort.release(motion.lease, motion.context);
  const afterRelease = f.input.read();
  assert.equal(f.input.contributed(snapshot, motion.lease, 'motion'), true);
  assert.equal(f.input.contributed(afterRelease, motion.lease, 'motion'), false);
  assert.equal(f.input.contributed(afterRelease, view.lease, 'view'), true);
});

test('到期回调迟到时逐帧读取仍停止按键，后续新帧可继续', t => {
  const f = fixture(); t.after(f.close);
  const motion = f.owner(['motion']);
  f.controls.controlPort.apply(motion.lease, frame(), motion.context);
  f.clock.advanceTo(200, { deferCallbacks: true });
  assert.equal(f.input.read(), null);
  assert.equal(f.controls.controlPort.apply(motion.lease, frame(2, 400), motion.context).status, 'accepted');
  assert.equal(f.input.read()?.keys.forward, true);
});

test('动作取消、维度和执行代次变化清除输入', t => {
  for (const reason of ['cancel', 'dimension', 'execution']) {
    const f = fixture(); t.after(f.close);
    const motion = f.owner(['motion']);
    f.controls.controlPort.apply(motion.lease, frame(), motion.context);
    if (reason === 'cancel') f.contexts.cancel(motion.context.operationRef, 'cancelled');
    else if (reason === 'dimension') f.change({ dimensionEpoch: 2 });
    else f.change({ executionGeneration: 2 });
    assert.equal(f.input.read(), null);
  }
});

test('租约读取回调内清空与重入不能返回旧输入', t => {
  const f = fixture(); t.after(f.close);
  const motion = f.owner(['motion']);
  f.controls.controlPort.apply(motion.lease, frame(), motion.context);
  f.onValidate(() => { f.onValidate(null); assert.equal(f.input.read(), null); f.input.invalidate(); });
  assert.equal(f.input.read(), null);
});

test('安全保持清除对应资源，释放保持须由新帧恢复按键', t => {
  const f = fixture(); t.after(f.close);
  const owner = f.owner(['motion', 'view']);
  const moving = { ...frame(), view: { yaw: 5, pitch: 0 } };
  f.controls.controlPort.apply(owner.lease, moving, owner.context);
  const hold = f.controls.safetyPort.hold('menu', ['motion']);
  assert.equal(f.input.read()?.keys.forward, false); assert.equal(f.input.read()?.view?.yaw, 5);
  f.controls.safetyPort.releaseHold(hold);
  assert.equal(f.input.read()?.keys.forward, false);
  f.controls.controlPort.apply(owner.lease, { ...moving, frameRevision: 2 }, owner.context);
  assert.equal(f.input.read()?.keys.forward, true);
});

test('复制租约、重复所有者、超预算和父期限之外的直接写入拒绝', t => {
  const f = fixture(); t.after(f.close);
  const owner = f.owner(['motion']);
  const contributor = { ...owner, resources: ['motion'] };
  assert.throws(() => f.input.write(frame(), /** @type {any} */([{ ...contributor, lease: { ...owner.lease } }])), /失效/);
  assert.throws(() => f.input.write(frame(), /** @type {any} */([contributor, contributor])), /失效/);
  assert.throws(() => f.input.write(frame(1, 251), /** @type {any} */([contributor])), /期限/);
  assert.equal(f.input.read(), null);
  f.controls.controlPort.apply(owner.lease, frame(), owner.context);
  assert.throws(() => f.input.write(frame(), /** @type {any} */([contributor])), /修订/);
  const g = fixture(); t.after(g.close);
  const short = g.owner(['motion'], 100);
  assert.throws(() => g.input.write(frame(), [{ ...short, resources: ['motion'] }]), /失效/);
});

test('关闭后空输入可幂等清理，新输入拒绝', t => {
  const f = fixture(); t.after(f.close);
  const owner = f.owner(['motion']);
  f.controls.controlPort.apply(owner.lease, frame(), owner.context);
  f.input.dispose(); f.input.write(null, []); assert.equal(f.input.read(), null);
  assert.throws(() => f.input.write(frame(2), []), /关闭/);
});
