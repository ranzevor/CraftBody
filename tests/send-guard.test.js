import test from 'node:test';
import assert from 'node:assert/strict';
import { createContextFactory } from '../src/application/actionContext.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createSendGuard } from '../src/sessions/sendGuard.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @import { ActionContext, ContextValidationResult, SessionSnapshot } from '../src/contracts/kernel.js' */
/** @import { ControlLease, ControlResource } from '../src/scheduler/controlArbiter.js' */
/** @import { ConstructionClaim, EffectIntent, EffectKind, EffectSpec } from '../src/sessions/sendGuard.js' */
/** @typedef {{writer?:(intent:EffectIntent)=>unknown,onUncertainEffect?:(intent:EffectIntent,context:ActionContext)=>void,onValidateLease?:(call:number)=>void}} FixtureOptions */

/** @param {FixtureOptions} [options] */
function fixture(options = {}) {
  const clock = new FakeClock();
  /** @type {SessionSnapshot} */
  let snapshot = { sessionRef: 'same-session', epoch: 1, dimensionEpoch: 1, executionGeneration: 1, state: 'ready', gameVersion: '1.21.1', dimensionRef: 'observed', isolated: false };
  const permissions = ['motion', 'view', 'dig', 'place', 'equipment', 'itemUse', 'window', 'interact'];
  const factory = createContextFactory({
    sessionRef: snapshot.sessionRef, botRef: 'bot', clock, getSnapshot: () => snapshot,
    permissions, cleanupTimeoutMs: 100, settleExecution: async () => true,
    advanceExecution: () => { snapshot = { ...snapshot, executionGeneration: snapshot.executionGeneration + 1 }; },
    isolate: () => { snapshot = { ...snapshot, isolated: true }; },
  });
  const arbiter = createControlArbiter({
    clock, getSnapshot: () => snapshot, validateContext: factory.validate, writeFrame: () => {},
    settleOwner: async () => ({ settled: true }), isolate: () => { snapshot = { ...snapshot, isolated: true }; },
    maxInputDurationMs: 1000, cleanupTimeoutMs: 100,
  });
  const state = { known: true, targetRef: 'target:1', revision: 1, planGeneration: 1, claimAllowed: true, movementReason: /** @type {string|null} */ (null) };
  /** @type {string[]} */
  const calls = [];
  let leaseChecks = 0;
  /** @type {EffectIntent[]} */
  const writes = [];
  /** @type {{intent:EffectIntent,context:ActionContext}[]} */
  const uncertain = [];
  /** @param {EffectIntent} intent @returns {ContextValidationResult} */
  function validateEffect(intent) {
    calls.push('effect');
    if (!state.known) return { valid: false, reason: 'uninitialized' };
    if (intent.targetRef !== null && intent.targetRef !== state.targetRef) return { valid: false, reason: 'changedTarget' };
    if (intent.expectedRevision !== null && intent.expectedRevision !== state.revision) return { valid: false, reason: 'changedObservation' };
    return { valid: true };
  }
  const guard = createSendGuard({
    clock, sessionRef: snapshot.sessionRef,
    validateContext: context => { calls.push('context'); return factory.validate(context); },
    validateLease: (lease, context, resources) => {
      calls.push('lease');
      options.onValidateLease?.(++leaseChecks);
      return arbiter.controlPort.validateLease(/** @type {ControlLease} */ (lease), context, /** @type {readonly ControlResource[]} */ (resources));
    },
    validateEffect,
    checkMovement: () => { calls.push('movement'); return state.movementReason === null ? { valid: true } : { valid: false, reason: state.movementReason }; },
    validateClaim: claim => {
      calls.push('claim');
      if (!state.claimAllowed || claim.planGeneration !== state.planGeneration) return { valid: false, reason: 'changedClaimConditions' };
      if (claim.targetRef !== state.targetRef || claim.expectedRevision !== state.revision) return { valid: false, reason: 'changedClaimTarget' };
      return { valid: true };
    },
    writer: intent => { calls.push('writer'); writes.push(intent); return options.writer?.(intent); },
    onUncertainEffect: (intent, context) => { uncertain.push({ intent, context }); return options.onUncertainEffect?.(intent, context); },
  });
  /** @param {readonly string[]} [scope] @param {number} [budget] */
  function context(scope = permissions, budget = 1000) { return factory.beginOperation({ botRef: 'bot', permissions: scope }, budget); }
  /** @param {ActionContext} context @param {readonly ControlResource[]} resources */
  function lease(context, resources) {
    const result = arbiter.controlPort.acquire(resources, context);
    assert.equal(result.status, 'granted');
    if (result.status !== 'granted') throw new Error('夹具未获得租约。');
    return result.lease;
  }
  /** @param {'dig'|'place'} kind @param {ActionContext} context @param {number} [deadlineMonoMs] */
  function claim(kind, context, deadlineMonoMs = 500) {
    return guard.issuerPort.claimConstruction({
      kind, targetRef: state.targetRef, expectedRevision: state.revision,
      planGeneration: state.planGeneration, nodeRef: 'node:1', deadlineMonoMs,
    }, context);
  }
  /** @param {EffectKind} [kind] */
  function request(kind = 'place') {
    const ctx = context();
    /** @type {readonly ControlResource[]} */
    const resources = kind === 'dig' || kind === 'place' ? ['hand', 'terrain', 'equipment'] : kind === 'motion' ? ['motion'] : kind === 'view' ? ['view'] : kind === 'equipment' ? ['equipment', 'hand'] : kind === 'itemUse' ? ['itemUse', 'hand'] : kind === 'window' ? ['window', 'hand'] : ['hand'];
    const control = lease(ctx, resources);
    const construction = kind === 'dig' || kind === 'place' ? claim(kind, ctx) : undefined;
    const intent = guard.issuerPort.issueIntent({
      kind, targetRef: kind === 'motion' || kind === 'view' ? null : state.targetRef,
      expectedRevision: kind === 'motion' || kind === 'view' ? null : state.revision,
    }, ctx);
    return { context: ctx, lease: control, claim: construction, intent };
  }
  function dispose() { arbiter.dispose(); factory.dispose(); assert.equal(clock.pendingCount, 0); }
  return {
    clock, factory, arbiter, guard, state, calls, writes, uncertain, context, lease, claim, request, dispose,
    change: /** @param {Partial<SessionSnapshot>} changes */ (changes) => { snapshot = { ...snapshot, ...changes }; },
  };
}

test('K10 具名发送在同一调用中完成最终检查和 writer，不让微任务插入', async t => {
  const f = fixture(); t.after(f.dispose);
  const r = f.request('motion');
  f.calls.length = 0;
  const later = Promise.resolve().then(() => { f.calls.push('microtask'); f.change({ executionGeneration: 2 }); });
  const result = f.guard.sendPort.commit(r.intent, r.context, r.lease);
  assert.deepEqual(result, { status: 'accepted', reason: 'submitted' });
  assert.equal(result instanceof Promise, false);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0], r.intent);
  assert.equal(f.calls.at(-1), 'writer');
  assert.deepEqual(f.calls.slice(-3), ['context', 'lease', 'writer']);
  assert.equal(f.calls.includes('microtask'), false);
  await later;
  assert.equal(f.calls.at(-1), 'microtask');
  assert.equal(f.guard.sendPort.commit(r.intent, r.context, r.lease).status, 'rejected');
  assert.equal(f.writes.length, 1);
});

test('K05 签发身份按实例验证，复制 intent、ctx、lease、claim 均拒绝', t => {
  const f = fixture(); t.after(f.dispose);
  const other = fixture(); t.after(other.dispose);
  const r = f.request();
  assert.ok(r.claim);
  for (const [intent, context, lease, claim] of [
    [{ ...r.intent }, r.context, r.lease, r.claim],
    [r.intent, { ...r.context }, r.lease, r.claim],
    [r.intent, r.context, { ...r.lease }, r.claim],
    [r.intent, r.context, r.lease, { ...r.claim }],
  ]) {
    const result = f.guard.sendPort.commit(/** @type {EffectIntent} */ (intent), /** @type {ActionContext} */ (context), /** @type {object} */ (lease), /** @type {ConstructionClaim} */ (claim));
    assert.equal(result.status, 'rejected');
  }
  assert.equal(other.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim).status, 'rejected');
  assert.equal(f.writes.length, 0);
  assert.equal(other.writes.length, 0);
  assert.equal(f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim).status, 'accepted');
  assert.ok(Object.isFrozen(r.intent));
  assert.ok(Object.isFrozen(r.claim));
});

test('K05 await 后取消、代次、会话状态、租约、目标与未知条件变化使写入为零', async t => {
  /** @type {((f:ReturnType<typeof fixture>,r:ReturnType<ReturnType<typeof fixture>['request']>)=>void)[]} */
  const mutations = [
    f => f.change({ epoch: 2 }),
    f => f.change({ dimensionEpoch: 2 }),
    f => f.change({ executionGeneration: 2 }),
    f => f.change({ state: 'closing' }),
    f => f.change({ isolated: true }),
    (f, r) => { f.factory.cancel(r.context.operationRef, 'cancel'); },
    f => f.clock.advanceTo(1000, { deferCallbacks: true }),
    (f, r) => { f.arbiter.controlPort.release(r.lease, r.context); },
    f => { f.state.targetRef = 'replacement-target'; },
    f => { f.state.revision++; },
    f => { f.state.known = false; },
    f => { f.state.claimAllowed = false; },
    f => { f.state.movementReason = 'movementInsufficient'; },
  ];
  for (const mutation of mutations) {
    const f = fixture(); t.after(f.dispose);
    const r = f.request();
    let resolve = () => {};
    const prepared = new Promise(/** @param {(value?:void)=>void} ready */ ready => { resolve = ready; });
    const pending = prepared.then(() => f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim));
    mutation(f, r);
    assert.equal(f.writes.length, 0);
    resolve();
    assert.equal((await pending).status, 'rejected');
    assert.equal(f.writes.length, 0);
    assert.equal(f.uncertain.length, 0);
  }
});

test('K02 领取和动作期限在等号时失效，延迟回调不增加宽限', t => {
  for (const at of [500, 501]) {
    const f = fixture(); t.after(f.dispose);
    const r = f.request();
    f.clock.advanceTo(at, { deferCallbacks: true });
    assert.deepEqual(f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim), { status: 'rejected', reason: 'claimExpired' });
    assert.equal(f.writes.length, 0);
  }
  const f = fixture(); t.after(f.dispose);
  const r = f.request('motion');
  f.clock.advanceTo(999, { deferCallbacks: true });
  assert.equal(f.guard.sendPort.commit(r.intent, r.context, r.lease).status, 'accepted');
  const fresh = f.guard.issuerPort.issueIntent({ kind: 'motion', targetRef: null, expectedRevision: null }, r.context);
  f.clock.advanceTo(1000, { deferCallbacks: true });
  assert.equal(f.guard.sendPort.commit(fresh, r.context, r.lease).status, 'rejected');
  assert.equal(f.writes.length, 1);
});

test('租约到期、资源缺失、保持及跨操作租约不能提交效果', t => {
  const f = fixture(); t.after(f.dispose);
  const root = f.context();
  const short = f.factory.child(root, 100);
  const expired = f.lease(short, ['motion']);
  const intent = f.guard.issuerPort.issueIntent({ kind: 'motion', targetRef: null, expectedRevision: null }, root);
  f.clock.advanceTo(100, { deferCallbacks: true });
  assert.equal(f.guard.sendPort.commit(intent, root, expired).status, 'rejected');
  const current = f.lease(root, ['motion']);
  const dig = f.guard.issuerPort.issueIntent({ kind: 'dig', targetRef: f.state.targetRef, expectedRevision: f.state.revision }, root);
  const claim = f.claim('dig', root);
  assert.equal(f.guard.sendPort.commit(dig, root, current, claim).reason, 'missingResource');
  const hold = f.arbiter.safetyPort.hold('stop', ['motion']);
  assert.equal(f.guard.sendPort.commit(intent, root, current).reason, 'safetyHold');
  f.arbiter.safetyPort.releaseHold(hold);
  const unrelated = f.context();
  const unrelatedIntent = f.guard.issuerPort.issueIntent({ kind: 'motion', targetRef: null, expectedRevision: null }, unrelated);
  assert.equal(f.guard.sendPort.commit(unrelatedIntent, unrelated, current).status, 'rejected');
  assert.equal(f.writes.length, 0);
});

test('权限不足、缺少领取、错误目标/种类与非施工附带领取均拒绝', t => {
  const f = fixture(); t.after(f.dispose);
  const onlyMotion = f.context(['motion']);
  const lease = f.lease(onlyMotion, ['hand', 'terrain', 'equipment']);
  const dig = f.guard.issuerPort.issueIntent({ kind: 'dig', targetRef: f.state.targetRef, expectedRevision: 1 }, onlyMotion);
  assert.equal(f.guard.sendPort.commit(dig, onlyMotion, lease).reason, 'unauthorizedEffect');
  f.arbiter.controlPort.release(lease, onlyMotion);
  const r = f.request();
  assert.ok(r.claim);
  assert.equal(f.guard.sendPort.commit(r.intent, r.context, r.lease).reason, 'unissuedOrConsumedClaim');
  const wrongKind = f.claim('dig', r.context);
  assert.equal(f.guard.sendPort.commit(r.intent, r.context, r.lease, wrongKind).reason, 'unissuedOrConsumedClaim');
  const motion = f.guard.issuerPort.issueIntent({ kind: 'interact', targetRef: f.state.targetRef, expectedRevision: 1 }, r.context);
  assert.equal(f.guard.sendPort.commit(motion, r.context, r.lease, r.claim).reason, 'unexpectedClaim');
  assert.equal(f.writes.length, 0);
});

test('K10 有效施工领取只消费一次，不能由新 intent 重放', t => {
  for (const kind of /** @type {const} */ (['dig', 'place'])) {
    const f = fixture(); t.after(f.dispose);
    const r = f.request(kind);
    const result = f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim);
    assert.equal(result.status, 'accepted');
    assert.ok(result.transactionRef);
    assert.equal(f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim).reason, 'unissuedOrConsumedIntent');
    const another = f.guard.issuerPort.issueIntent({ kind, targetRef: f.state.targetRef, expectedRevision: 1 }, r.context);
    assert.equal(f.guard.sendPort.commit(another, r.context, r.lease, r.claim).reason, 'unissuedOrConsumedClaim');
    assert.equal(f.writes.length, 1);
    assert.equal(f.uncertain.length, 0);
  }
});

test('K10 writer 抛错按潜在已发记录 uncertain，意图和领取不自动重放', t => {
  const f = fixture({
    writer: () => { throw new Error('夹具提交后故障。'); },
    onUncertainEffect: () => { throw new Error('夹具记录接收失败。'); },
  });
  t.after(f.dispose);
  const r = f.request();
  const failed = f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim);
  assert.deepEqual(failed, { status: 'rejected', reason: 'effectUncertain' });
  assert.equal(f.uncertain.length, 1);
  assert.equal(f.uncertain[0].intent, r.intent);
  assert.equal(f.uncertain[0].context, r.context);
  assert.equal(f.writes.length, 1);
  assert.equal(f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim).reason, 'unissuedOrConsumedIntent');
  const next = f.guard.issuerPort.issueIntent({ kind: 'place', targetRef: f.state.targetRef, expectedRevision: 1 }, r.context);
  assert.equal(f.guard.sendPort.commit(next, r.context, r.lease, r.claim).reason, 'unissuedOrConsumedClaim');
  assert.equal(f.writes.length, 1);
  assert.equal(failed.transactionRef, undefined);
});

test('K15 现有运动失败先于新施工事务，不消费领取或开始豁免', t => {
  const f = fixture(); t.after(f.dispose);
  const r = f.request();
  f.calls.length = 0;
  f.state.movementReason = 'movementInsufficient';
  assert.deepEqual(f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim), { status: 'rejected', reason: 'movementInsufficient' });
  assert.equal(f.writes.length, 0);
  assert.equal(f.calls.includes('claim'), false);
  assert.equal(f.calls.at(-1), 'movement');
  assert.equal(f.guard.transactionPort.describeTransaction({}), null);
});

test('施工事务仅在接受提交后签发，描述与引用不可伪造', t => {
  const f = fixture(); t.after(f.dispose);
  const r = f.request();
  const unissued = Object.freeze({});
  assert.equal(f.guard.transactionPort.describeTransaction(unissued), null);
  assert.equal(f.guard.transactionPort.validateTransaction(unissued).valid, false);
  f.state.known = false;
  const denied = f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim);
  assert.equal(denied.transactionRef, undefined);
  f.state.known = true;
  const accepted = f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim);
  assert.equal(accepted.status, 'accepted');
  assert.ok(accepted.transactionRef);
  assert.ok(Object.isFrozen(accepted.transactionRef));
  const transaction = f.guard.transactionPort.describeTransaction(accepted.transactionRef);
  assert.ok(transaction);
  assert.ok(Object.isFrozen(transaction));
  assert.equal(transaction.context, r.context);
  assert.equal(transaction.lease, r.lease);
  assert.equal(transaction.targetRef, f.state.targetRef);
  assert.equal(transaction.targetRevision, 1);
  assert.equal(transaction.acceptedMonoMs, 0);
  assert.equal(transaction.hardDeadlineMonoMs, 500);
  assert.equal(f.guard.transactionPort.describeTransaction({ ...accepted.transactionRef }), null);
  assert.deepEqual(f.guard.transactionPort.validateTransaction(accepted.transactionRef), { valid: true });
});

test('已签发事务持续重验当前代次、租约、未知状态、目标修订与硬期限', t => {
  /** @type {((f:ReturnType<typeof fixture>,r:ReturnType<ReturnType<typeof fixture>['request']>)=>void)[]} */
  const mutations = [
    f => f.change({ epoch: 2 }),
    f => f.change({ dimensionEpoch: 2 }),
    f => f.change({ executionGeneration: 2 }),
    (f, r) => { f.factory.cancel(r.context.operationRef, 'cancel'); },
    (f, r) => { f.arbiter.controlPort.release(r.lease, r.context); },
    f => { f.state.known = false; },
    f => { f.state.targetRef = 'changed'; },
    f => { f.state.revision++; },
    f => f.clock.advanceTo(500, { deferCallbacks: true }),
  ];
  for (const mutate of mutations) {
    const f = fixture(); t.after(f.dispose);
    const r = f.request();
    const sent = f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim);
    assert.ok(sent.transactionRef);
    mutate(f, r);
    assert.equal(f.guard.transactionPort.validateTransaction(sent.transactionRef).valid, false);
    assert.equal(f.writes.length, 1);
  }
});

test('已签发施工事务还须重验原领取条件，计划撤回不能继续实际作业', t => {
  const f = fixture(); t.after(f.dispose);
  const r = f.request();
  const sent = f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim);
  assert.ok(sent.transactionRef);
  f.state.claimAllowed = false;
  assert.deepEqual(f.guard.transactionPort.validateTransaction(sent.transactionRef), { valid: false, reason: 'changedClaimConditions' });
  assert.equal(f.writes.length, 1);
});

test('具名效果拒绝未知字段、raw 包、Symbol 附加字段与访问器', t => {
  const f = fixture(); t.after(f.dispose);
  const ctx = f.context();
  const valid = { kind: 'motion', targetRef: null, expectedRevision: null };
  const unknown = { ...valid, rawPacket: { name: 'position', x: 999 } };
  const raw = { name: 'position', x: 999, y: 0, z: 0 };
  const symbolic = { ...valid, [Symbol('raw')]: { name: 'position', x: 999 } };
  let reads = 0;
  const accessor = Object.defineProperty({ ...valid }, 'targetRef', { enumerable: true, get() { reads++; return null; } });
  for (const spec of [unknown, raw, symbolic, accessor]) {
    assert.throws(() => f.guard.issuerPort.issueIntent(/** @type {EffectSpec} */ (spec), ctx), TypeError);
  }
  assert.equal(reads, 0);
  assert.equal(f.writes.length, 0);
});

test('施工领取拒绝非字符串引用、额外字段、Symbol 与访问器', t => {
  const f = fixture(); t.after(f.dispose);
  const ctx = f.context();
  const valid = { kind: 'place', targetRef: f.state.targetRef, expectedRevision: 1, planGeneration: 1, nodeRef: 'node:1', deadlineMonoMs: 500 };
  const symbolic = { ...valid, [Symbol('raw')]: { name: 'block_place' } };
  let reads = 0;
  const accessor = Object.defineProperty({ ...valid }, 'nodeRef', { enumerable: true, get() { reads++; return 'node:1'; } });
  for (const spec of [{ ...valid, nodeRef: { internal: 'node' } }, { ...valid, targetRef: 1 }, { ...valid, rawPacket: {} }, symbolic, accessor]) {
    assert.throws(() => f.guard.issuerPort.claimConstruction(/** @type {Omit<ConstructionClaim,'commandRef'>} */ (/** @type {unknown} */ (spec)), ctx), TypeError);
  }
  assert.equal(reads, 0);
});

test('writer 返回 thenable 违反同步提交契约，不能签发已提交施工事务', t => {
  const f = fixture({ writer: () => Promise.resolve() }); t.after(f.dispose);
  const r = f.request();
  const result = f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim);
  assert.deepEqual(result, { status: 'rejected', reason: 'effectUncertain' });
  assert.equal(result.transactionRef, undefined);
  assert.equal(f.uncertain.length, 1);
  assert.equal(f.writes.length, 1);
  assert.equal(f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim).status, 'rejected');
  assert.equal(f.writes.length, 1);
});

test('效果及领取必须具有全部自有数据字段，原型继承字段不能签发', t => {
  const f = fixture(); t.after(f.dispose);
  const ctx = f.context();
  const inherited = Object.assign(Object.create({ kind: 'motion' }), { targetRef: null, expectedRevision: null });
  assert.throws(() => f.guard.issuerPort.issueIntent(inherited, ctx), TypeError);
  const hiddenExtra = Object.defineProperty({ kind: 'motion', targetRef: null, expectedRevision: null }, 'rawPacket', { value: {} });
  assert.throws(() => f.guard.issuerPort.issueIntent(/** @type {EffectSpec} */ (hiddenExtra), ctx), TypeError);
  const claimData = { kind: 'place', targetRef: f.state.targetRef, expectedRevision: 1, planGeneration: 1, nodeRef: 'node:1', deadlineMonoMs: 500 };
  const inheritedNode = Object.assign(Object.create({ nodeRef: 'node:1' }), { ...claimData });
  delete inheritedNode.nodeRef;
  assert.throws(() => f.guard.issuerPort.claimConstruction(inheritedNode, ctx), TypeError);
  assert.equal(f.writes.length, 0);
});

test('读取 spec 前拒绝字段 getter，动态拼接不能改变已审查的具名效果', t => {
  const f = fixture(); t.after(f.dispose);
  const ctx = f.context();
  let reads = 0;
  const getter = Object.defineProperty({ targetRef: null, expectedRevision: null }, 'kind', {
    enumerable: true, get() { reads++; return reads === 1 ? 'motion' : 'dig'; },
  });
  assert.throws(() => f.guard.issuerPort.issueIntent(/** @type {EffectSpec} */ (getter), ctx), TypeError);
  assert.equal(reads, 0);
  assert.equal(f.writes.length, 0);
});

test('异步 uncertain 记录接收失败被收敛，不触发重放或未处理拒绝', async t => {
  const f = fixture({
    writer: () => { throw new Error('夹具写入故障。'); },
    onUncertainEffect: async () => { throw new Error('夹具记录接收失败。'); },
  });
  t.after(f.dispose);
  const r = f.request();
  assert.equal(f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim).reason, 'effectUncertain');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(f.writes.length, 1);
  assert.equal(f.uncertain.length, 1);
  assert.equal(f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim).status, 'rejected');
});
test('最终租约核验跨过较短施工期限时，writer 前再次拒绝过期领取', t => {
  let advance = () => {};
  const f = fixture({ onValidateLease: call => { if (call === 2) advance(); } });
  t.after(f.dispose);
  const r = f.request();
  advance = () => f.clock.advanceTo(500, { deferCallbacks: true });
  assert.deepEqual(f.guard.sendPort.commit(r.intent, r.context, r.lease, r.claim), { status: 'rejected', reason: 'claimExpired' });
  assert.equal(f.writes.length, 0);
  assert.equal(f.uncertain.length, 0);
});