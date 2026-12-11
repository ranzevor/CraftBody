import test from 'node:test';
import assert from 'node:assert/strict';
import { createBotSession } from '../src/sessions/botSession.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createObservationStore } from '../src/world/observationStore.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createSendGuard } from '../src/sessions/sendGuard.js';
import { createWorkActivity } from '../src/safety/workActivity.js';
import { createMovementWatchdog } from '../src/safety/movementWatchdog.js';
import { createOperationScope } from '../src/application/operationScope.js';
import { createEffectLedger } from '../src/sessions/effectLedger.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @import { ActionContext, ContextValidationResult, Position, PositionObservation } from '../src/contracts/kernel.js' */
/** @import { EffectIntent, EffectKind, ConstructionClaim } from '../src/sessions/sendGuard.js' */
/** @import { EffectRef, EffectChange } from '../src/sessions/effectLedger.js' */
/** @import { ControlLease, ControlResource } from '../src/scheduler/controlArbiter.js' */

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

/** @param {{hangClose?:boolean,rejectResult?:boolean}} [options] */
function body(options = {}) {
  const clock = new FakeClock();
  /** @type {string[]} */
  const trace = [];
  let connectionCloses = 0;
  let hostStops = 0;
  let cleanupResults = 0;
  /** @type {((event:import('../src/sessions/botSession.js').ReadyEvent)=>void)|null} */
  let publishReady = null;
  const session = createBotSession({
    sessionRef: 'same-local-session', clock, connectionKey: 'fixture-only', connectTimeoutMs: 100, cleanupTimeoutMs: 100,
    driver: { createConnection: options => {
      publishReady = options.onReady;
      return { start() { trace.push('connection-start'); }, close() {
        connectionCloses++; trace.push('connection-close');
        if (optionsForClose()) return new Promise(() => {});
      } };
    } },
    onHostStop: () => { hostStops++; },
  });
  function optionsForClose() { return options.hangClose === true; }
  const contexts = createContextFactory({
    sessionRef: 'same-local-session', botRef: 'same-bot', clock, getSnapshot: session.inspect,
    permissions: ['motion', 'view', 'dig', 'place', 'interact'], cleanupTimeoutMs: 100,
    advanceExecution: session.replaceExecution,
    settleExecution: async () => {
      work.writePort.invalidate('replan'); arbiter.safetyPort.invalidate(); trace.push('execution-settled'); return true;
    },
    isolate: session.isolate,
  });
  const store = createObservationStore({ sessionRef: 'same-local-session', clock, getScope: session.inspect, validateContext: contexts.validate });
  /** @type {WeakMap<object,{effectRef:EffectRef,change:EffectChange}>} */
  const confirmationEvidence = new WeakMap();
  const ledger = createEffectLedger({
    sessionRef: 'same-local-session',
    verifyEvidence: (effectRef, evidenceRef) => {
      const evidence = confirmationEvidence.get(evidenceRef);
      return evidence?.effectRef === effectRef ? evidence.change : null;
    },
  });
  const operations = createOperationScope({
    contexts, clock, settleEffects: ledger.readPort.settle, isolate: session.isolate,
    onResult: async () => { cleanupResults++; if (options.rejectResult) throw new Error('夹具结果接收失败。'); },
  });
  /** @type {WeakMap<EffectIntent,EffectRef>} */
  const effectRefs = new WeakMap();
  /** @type {EffectIntent[]} */
  const writes = [];
  /** @type {(import('../src/scheduler/controlArbiter.js').ControlFrame|null)[]} */
  const frames = [];
  const arbiter = createControlArbiter({
    clock, getSnapshot: session.inspect, validateContext: contexts.validate,
    writeFrame: frame => { frames.push(frame); }, settleOwner: async () => ({ settled: true }),
    isolate: session.isolate, maxInputDurationMs: 1000, cleanupTimeoutMs: 100,
  });
  /** @type {PositionObservation|null} */
  let positionCache = null;
  /** @type {ActionContext|null} */
  let currentContext = null;
  let finishable = false;
  const state = { writerThrows: false };
  /** @type {ReturnType<typeof createMovementWatchdog>} */
  let movement;
  /** @param {EffectIntent} intent @param {ActionContext} context @returns {ContextValidationResult} */
  function validateEffect(intent, context) {
    const dimension = store.readPort.readDimension(context);
    if (dimension.reason !== null) return { valid: false, reason: dimension.reason };
    if (intent.targetRef === null) return { valid: true };
    if (intent.targetRef !== 'block:0,0,0') return { valid: false, reason: 'unobservable' };
    const block = store.readPort.readBlock({ x: 0, y: 0, z: 0 }, context);
    if (block.reason !== null) return { valid: false, reason: block.reason };
    if (block.stateRevision !== intent.expectedRevision) return { valid: false, reason: 'changedObservation' };
    if (!block.value || typeof block.value !== 'object' || Reflect.get(block.value, 'name') === 'air') return { valid: false, reason: 'targetUnavailable' };
    return { valid: true };
  }
  /** @param {EffectIntent} intent @param {ActionContext} context @param {'accepted'|'uncertain'} submission */
  function registerEffect(intent, context, submission) {
    const previous = effectRefs.get(intent);
    if (previous) return previous;
    const effectRef = ledger.trustedPort.register(context.operationRef, { kind: intent.kind, targetRef: intent.targetRef }, submission);
    effectRefs.set(intent, effectRef);
    return effectRef;
  }
  const guard = createSendGuard({
    clock, sessionRef: 'same-local-session', validateContext: contexts.validate,
    validateLease: (lease, context, resources) => arbiter.controlPort.validateLease(/** @type {ControlLease} */ (lease), context, /** @type {readonly ControlResource[]} */ (resources)),
    validateEffect,
    validateClaim: (claim, context) => {
      if (claim.planGeneration !== context.executionGeneration || claim.nodeRef !== 'node:target') return { valid: false, reason: 'changedPlan' };
      return validateEffect({ kind: claim.kind, targetRef: claim.targetRef, expectedRevision: claim.expectedRevision, intentRef: claim.commandRef }, context);
    },
    checkMovement: () => movement.readPort.check(),
    writer: intent => { writes.push(intent); if (state.writerThrows) throw new Error('夹具写入后故障。'); },
    onSubmitted: (intent, context) => registerEffect(intent, context, 'accepted'),
    onUncertainEffect: (intent, context) => { registerEffect(intent, context, 'uncertain'); },
  });
  /** @type {WeakMap<object,object>} */
  const actualEvidence = new WeakMap();
  const actuallyWorking = new Set();
  const work = createWorkActivity({
    clock, ...guard.transactionPort,
    verifyActualEvidence: (txn, evidence) => actualEvidence.get(evidence) === txn && actuallyWorking.has(txn),
    getMovementRef: () => movement.readPort.getMovementRef(),
    checkMovement: ref => movement.readPort.getMovementRef() === ref ? movement.readPort.check() : { valid: false, reason: 'wrongMovement' },
    onChange: () => movement.writePort.refresh(),
  });
  movement = createMovementWatchdog({
    policy: { windowMs: 3000, minimumDisplacementBlocks: 2 },
    clock, getScope: session.inspect, validateContext: contexts.validate,
    currentPosition: () => { if (!positionCache) throw new Error('位置尚未读取。'); return positionCache; },
    workPort: work.readPort, canFinish: () => finishable,
    onFailure: reason => { trace.push('movement-failed:' + reason); arbiter.safetyPort.invalidate(); work.writePort.invalidate(reason); },
  });
  session.subscribeInvalidation((snapshot, reason) => {
    if (reason === 'executionReplaced') return;
    if (reason === 'positionCorrection') {
      store.writePort.invalidatePositionContinuity(snapshot); movement.writePort.invalidateContinuity();
    } else if (reason === 'dimensionChange' || reason === 'respawn') {
      movement.writePort.invalidateContinuity('staleMovementScope');
    }
    work.writePort.invalidate(reason); arbiter.safetyPort.invalidate(); contexts.invalidateAll(reason);
  });
  assert.equal(session.connect().status, 'accepted');
  /** @param {string} [dimensionRef] */
  function ready(dimensionRef = 'observed-world') {
    const snapshot = session.inspect();
    if (!publishReady) throw new Error('夹具连接尚未创建。');
    publishReady({ dimensionEpoch: snapshot.dimensionEpoch, executionGeneration: snapshot.executionGeneration, dimensionRef, synchronized: { rules: true, world: true, player: true, position: true, inventory: true } });
  }
  ready();
  session.registerConnectionResource(async () => {
    trace.push('operation-cleanup');
    await operations.dispose();
    trace.push('service-cleanup');
    work.writePort.dispose(); movement.writePort.dispose(); arbiter.dispose(); store.writePort.dispose(); contexts.dispose();
  }, Object.freeze({}));
  function seedWorld() {
    const stamp = session.inspect();
    store.writePort.setDimension({ dimensionRef: stamp.dimensionRef ?? 'observed-world', minY: 0, worldHeight: 128 }, stamp);
    store.writePort.setRule('blockStates', { stone: 1 }, stamp);
    store.writePort.setRule('blockCollisionShapes', { stone: [[0, 0, 0, 1, 1, 1]] }, stamp);
    store.writePort.putBlock({ x: 0, y: 0, z: 0 }, { name: 'stone' }, stamp);
  }
  seedWorld();
  /** @param {ActionContext} context @param {Position} position @param {number} until */
  function physicalSample(context, position, until) {
    const receipt = store.writePort.putPosition({
      position, validFromMonoMs: clock.nowMonoMs(), validUntilMonoMs: until,
      continuityRef: store.writePort.getPositionContinuityRef(),
    }, session.inspect());
    assert.equal(receipt.accepted, true);
    const observed = store.readPort.sample(context);
    assert.equal(observed.reason, null);
    assert.ok(observed.value);
    assert.ok(observed.coverage);
    positionCache = observed;
    currentContext = context;
    return observed;
  }
  /** @param {{budgetMs?:number,coverageUntil?:number}} [options] */
  function beginRoot({ budgetMs = 10000, coverageUntil = 1000 } = {}) {
    const root = operations.begin({ botRef: 'same-bot', permissions: ['motion', 'view', 'dig', 'place', 'interact'] }, budgetMs);
    physicalSample(root, { x: 0, y: 0, z: 0 }, coverageUntil);
    operations.register(root, () => {
      trace.push('root-cleanup'); work.writePort.invalidate('cleanup'); arbiter.safetyPort.invalidate();
      const ref = movement.readPort.getMovementRef(); finishable = true;
      if (ref) assert.equal(movement.writePort.finish(ref), true);
      finishable = false;
    });
    return root;
  }
  /** @param {ActionContext} context @param {readonly ControlResource[]} resources */
  function acquire(context, resources) {
    const result = arbiter.controlPort.acquire(resources, context);
    assert.equal(result.status, 'granted');
    if (result.status !== 'granted') throw new Error('组合夹具租约未授予。');
    return result.lease;
  }
  /** @param {ActionContext} context */
  function startMovement(context) {
    acquire(context, ['motion']);
    const started = movement.writePort.start(context);
    assert.equal(started.valid, true);
    return movement.readPort.getMovementRef();
  }
  /** @param {number} time @param {Position} position @param {number} until @param {()=>void} [beforeCheck] */
  function tick(time, position, until, beforeCheck = () => {}) {
    clock.advanceTo(time, { deferCallbacks: true });
    if (!currentContext) throw new Error('物理采样缺少当前上下文。');
    const observed = physicalSample(currentContext, position, until);
    beforeCheck();
    const checked = movement.writePort.recordPosition(observed);
    clock.flush();
    return checked;
  }
  /** @param {ActionContext} context @param {EffectKind} kind @param {number} [deadlineMonoMs] */
  function prepare(context, kind, deadlineMonoMs = context.deadlineMonoMs) {
    const construction = kind === 'dig' || kind === 'place';
    const lease = acquire(context, construction ? ['hand', 'terrain', 'equipment'] : ['motion']);
    const observation = store.readPort.readBlock({ x: 0, y: 0, z: 0 }, context);
    const intent = guard.issuerPort.issueIntent({ kind, targetRef: construction ? 'block:0,0,0' : null, expectedRevision: construction ? observation.stateRevision : null }, context);
    const claim = construction ? guard.issuerPort.claimConstruction({
      kind: /** @type {'dig'|'place'} */ (kind), targetRef: 'block:0,0,0', expectedRevision: observation.stateRevision,
      nodeRef: 'node:target', planGeneration: context.executionGeneration, deadlineMonoMs,
    }, context) : undefined;
    return { context, intent, claim, lease };
  }
  /** @param {ReturnType<typeof prepare>} request */
  function commit(request) { return guard.sendPort.commit(request.intent, request.context, request.lease, request.claim); }
  /** @param {object} txn */
  function actualWork(txn) {
    assert.ok(guard.transactionPort.describeTransaction(txn));
    const evidence = Object.freeze({}); actualEvidence.set(evidence, txn); actuallyWorking.add(txn);
    return { evidence, result: work.writePort.beginActualWork(txn, evidence) };
  }
  /** @param {object} txn */
  function endWork(txn) { actuallyWorking.delete(txn); return work.writePort.endActualWork(txn); }
  /** @param {EffectRef} effectRef @param {ActionContext} context */
  function confirmObservedChange(effectRef, context) {
    const observed = store.readPort.readBlock({ x: 0, y: 0, z: 0 }, context);
    assert.equal(observed.reason, null);
    const evidence = Object.freeze({});
    confirmationEvidence.set(evidence, { effectRef, change: { objectRef: 'block:0,0,0', stateRevision: observed.stateRevision } });
    return ledger.trustedPort.confirm(effectRef, evidence);
  }
  async function dispose() {
    const result = await session.dispose(); await flush();
    assert.equal(clock.pendingCount, 0);
    return result;
  }
  return {
    clock, session, contexts, store, ledger, operations, arbiter, guard, work, movement, state,
    trace, writes, frames, effectRefs, seedWorld, ready, beginRoot, acquire, startMovement, tick, prepare, commit, actualWork, endWork, confirmObservedChange, dispose,
    useContext: /** @param {ActionContext} context */ context => { currentContext = context; },
    get connectionCloses() { return connectionCloses; }, get hostStops() { return hostStops; }, get cleanupResults() { return cleanupResults; },
  };
}

test('M1 子步骤到期只撤销其控制，移动周期仍遵守根预算和原滑动窗口', async () => {
  const f = body();
  const root = f.beginRoot({ coverageUntil: 3000 });
  const child = f.contexts.child(root, 1000, { botRef: 'same-bot', permissions: ['motion'] });
  assert.equal(child.deadlineMonoMs, 1000);
  assert.equal(child.operationDeadlineMonoMs, 10000);
  const request = f.prepare(child, 'motion');
  const started = f.movement.writePort.start(child);
  assert.equal(started.valid, true);
  const movementRef = f.movement.readPort.getMovementRef();
  assert.equal(f.commit(request).status, 'accepted');
  f.clock.advanceTo(1000);
  assert.deepEqual(f.contexts.validate(child), { valid: false, reason: 'expired' });
  assert.equal(f.arbiter.controlPort.validateLease(request.lease, child, ['motion']).valid, false);
  assert.equal(f.commit(request).status, 'rejected');
  assert.equal(f.writes.length, 1);
  assert.equal(f.movement.readPort.check().valid, true);
  assert.equal(f.movement.readPort.getMovementRef(), movementRef);
  f.useContext(root);
  assert.equal(f.tick(3000, { x: 2, y: 0, z: 0 }, 6000).valid, true);
  assert.equal(f.tick(6000, { x: 4, y: 0, z: 0 }, 9000).valid, true);
  assert.equal(f.tick(9000, { x: 6, y: 0, z: 0 }, 10000).valid, true);
  f.clock.advanceTo(10000, { deferCallbacks: true });
  assert.deepEqual(f.movement.readPort.check(), { valid: false, reason: 'movementExpired' });
  assert.equal(f.contexts.validate(root).valid, false);
  f.clock.flush();
  await f.dispose();
});

test('M1/K04 两个同编号 Bot 的控制、观察、证据和退出交错隔离', async () => {
  const a = body(); const b = body();
  const rootA = a.beginRoot(); const rootB = b.beginRoot();
  const movementA = a.startMovement(rootA); const movementB = b.startMovement(rootB);
  assert.ok(movementA); assert.ok(movementB); assert.notEqual(movementA, movementB);
  const reqA = a.prepare(rootA, 'dig'); const reqB = b.prepare(rootB, 'place');
  assert.equal(b.guard.sendPort.commit(reqA.intent, rootA, reqA.lease, reqA.claim).status, 'rejected');
  assert.equal(a.store.readPort.sample(rootB).reason, 'stale');
  const submittedA = a.commit(reqA); const submittedB = b.commit(reqB);
  assert.ok(submittedA.transactionRef); assert.ok(submittedB.transactionRef);
  const proofA = a.actualWork(submittedA.transactionRef);
  assert.equal(proofA.result.accepted, true);
  assert.equal(b.work.writePort.beginActualWork(submittedA.transactionRef, proofA.evidence).accepted, false);
  assert.equal(b.work.readPort.currentActivity(movementB).active, false);
  const forward = { keys: { forward: true, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }, frameRevision: 1, validUntilMonoMs: 100 };
  const backward = { ...forward, keys: { ...forward.keys, forward: false, back: true } };
  assert.equal(a.arbiter.controlPort.apply(reqA.lease, forward, rootA).status, 'accepted');
  assert.equal(b.arbiter.controlPort.apply(reqB.lease, backward, rootB).status, 'accepted');
  assert.equal(b.arbiter.controlPort.apply(reqA.lease, forward, rootA).status, 'rejected');
  assert.equal(a.frames.at(-1)?.keys.forward, true);
  assert.equal(b.frames.at(-1)?.keys.back, true);
  const refA = a.effectRefs.get(reqA.intent); const refB = b.effectRefs.get(reqB.intent);
  assert.ok(refA); assert.ok(refB); assert.notEqual(refA, refB);
  assert.equal(b.ledger.trustedPort.confirm(refA, Object.freeze({})).status, 'rejected');
  await a.dispose();
  assert.equal(a.connectionCloses, 1); assert.equal(b.connectionCloses, 0);
  assert.equal(b.session.inspect().state, 'ready');
  assert.equal(a.frames.at(-1), null);
  assert.equal(b.frames.at(-1)?.keys.back, true);
  assert.equal(b.guard.transactionPort.validateTransaction(submittedB.transactionRef).valid, true);
  await b.dispose();
  assert.equal(b.connectionCloses, 1);
});

test('M1/K05 await 后维度、校正或取消使旧提交为零，并使旧连续性失效', async () => {
  for (const change of ['dimension', 'correction', 'cancel']) {
    const f = body();
    const root = f.beginRoot(); f.startMovement(root);
    const request = f.prepare(root, 'dig');
    const oldToken = f.store.writePort.getPositionContinuityRef();
    let resolve = () => {};
    const preparation = new Promise(/** @param {(value?:void)=>void} ready */ ready => { resolve = ready; });
    const pending = preparation.then(() => f.commit(request));
    if (change === 'dimension') f.session.changeDimension('other-world', 'dimensionChange');
    else if (change === 'correction') f.session.correctPosition();
    else f.contexts.cancel(root.operationRef, 'requested');
    resolve();
    assert.equal((await pending).status, 'rejected');
    assert.equal(f.writes.length, 0);
    if (change !== 'cancel') assert.notEqual(f.store.writePort.getPositionContinuityRef(), oldToken);
    assert.equal((await f.operations.settle(root)).status, 'settled');
    assert.equal(f.work.readPort.currentActivity(Object.freeze({})).active, false);
    await f.dispose();
    assert.equal(f.connectionCloses, 1);
  }
});

test('M1/K14-K15 已发送与等待确认不产生豁免，实际证据只扣真实1000毫秒', async () => {
  const f = body();
  const root = f.beginRoot(); const movementRef = f.startMovement(root); assert.ok(movementRef);
  assert.equal(f.tick(1000, { x: 0, y: 0, z: 0 }, 2000).valid, true);
  const request = f.prepare(root, 'dig', 2200);
  const submitted = f.commit(request); assert.ok(submitted.transactionRef);
  const transactionRef = submitted.transactionRef;
  assert.deepEqual(f.work.readPort.activeIntervals(movementRef), []);
  assert.equal(f.work.readPort.currentActivity(movementRef).active, false);
  assert.equal(f.work.writePort.beginActualWork(submitted.transactionRef, Object.freeze({})).accepted, false);
  f.clock.advanceTo(1200);
  assert.deepEqual(f.work.readPort.activeIntervals(movementRef), []);
  assert.equal(f.work.readPort.currentActivity(movementRef).active, false);
  assert.equal(f.actualWork(submitted.transactionRef).result.accepted, true);
  f.clock.advanceTo(1500);
  assert.deepEqual(f.work.readPort.activeIntervals(movementRef), [{ startMonoMs: 1200, endMonoMs: 1500 }]);
  assert.equal(f.tick(2000, { x: 1.5, y: 0, z: 0 }, 2200).valid, true);
  assert.equal(f.tick(2200, { x: 1.5, y: 0, z: 0 }, 4000, () => { f.endWork(transactionRef); }).valid, true);
  assert.deepEqual(f.work.readPort.activeIntervals(movementRef), [{ startMonoMs: 1200, endMonoMs: 2200 }]);
  f.clock.advanceTo(3999); assert.equal(f.movement.readPort.check().valid, true);
  assert.equal(f.tick(4000, { x: 1.5, y: 0, z: 0 }, 5000).valid, false);
  assert.ok(f.trace.includes('movement-failed:insufficientDisplacement'));
  assert.equal(f.commit(request).status, 'rejected');
  assert.equal(f.writes.length, 1);
  await f.dispose();
});

test('M1/K13 root 重规划保留运动周期、采样历史和原期限，三秒原地失败', async () => {
  const f = body();
  const root = f.beginRoot({ coverageUntil: 3000 });
  const first = f.startMovement(root); assert.ok(first);
  f.clock.advanceTo(2500);
  const replacement = await f.contexts.replaceExecution(root.operationRef, 'new-plan');
  f.useContext(replacement);
  assert.equal(replacement.operationRef, root.operationRef);
  assert.equal(replacement.deadlineMonoMs, root.deadlineMonoMs);
  assert.notEqual(replacement.executionGeneration, root.executionGeneration);
  assert.equal(f.startMovement(replacement), first);
  const fresh = f.prepare(replacement, 'motion');
  assert.equal(f.tick(3000, { x: 0, y: 0, z: 0 }, 4000).valid, false);
  assert.equal(f.commit(fresh).status, 'rejected');
  assert.equal(f.writes.length, 0);
  assert.equal(f.movement.readPort.inspect()?.startMonoMs, 0);
  assert.equal(f.movement.readPort.inspect()?.failure, 'insufficientDisplacement');
  await f.dispose();
});

test('M1/K02-K16 动作到期与样本覆盖到期均阻断，不延伸旧位置或签发新作业', async () => {
  for (const expires of ['action', 'position']) {
    const f = body();
    const root = f.beginRoot({ budgetMs: expires === 'action' ? 100 : 10000, coverageUntil: expires === 'position' ? 100 : 200 });
    f.startMovement(root);
    const pending = f.prepare(root, 'dig', expires === 'action' ? 100 : 1000);
    f.clock.advanceTo(100);
    assert.equal(f.commit(pending).status, 'rejected');
    assert.equal(f.writes.length, 0);
    if (expires === 'position') assert.equal(f.movement.readPort.inspect()?.failure, 'positionCoverageMissing');
    await f.dispose();
    assert.equal(f.clock.pendingCount, 0);
  }
});

test('M1/K18 部分确认与潜在已发效果保留，终态冻结并保留opaque引用身份', async () => {
  const f = body({ rejectResult: true });
  const root = f.beginRoot({ coverageUntil: 10000 });
  const dig = f.prepare(root, 'dig'); assert.equal(f.commit(dig).status, 'accepted');
  const confirmedRef = f.effectRefs.get(dig.intent); assert.ok(confirmedRef);
  f.store.writePort.putBlock({ x: 0, y: 0, z: 0 }, { name: 'changed-stone' }, f.session.inspect());
  assert.equal(f.confirmObservedChange(confirmedRef, root).status, 'confirmed');
  const place = f.prepare(root, 'place'); f.state.writerThrows = true;
  assert.equal(f.commit(place).reason, 'effectUncertain');
  const unknownRef = f.effectRefs.get(place.intent); assert.ok(unknownRef);
  f.contexts.cancel(root.operationRef, 'cancel');
  const result = await f.operations.settle(root);
  assert.equal(result.status, 'settled');
  assert.ok(result.confirmedChanges); assert.ok(result.unknownEffects);
  assert.equal(result.confirmedChanges.length, 1); assert.equal(result.unknownEffects.length, 1);
  assert.equal(result.confirmedChanges[0].effectRef, confirmedRef);
  assert.equal(result.unknownEffects[0].effectRef, unknownRef);
  assert.equal(result.unknownEffects[0].submission, 'uncertain');
  assert.ok(Object.isFrozen(result)); assert.ok(Object.isFrozen(result.confirmedChanges));
  assert.ok(Object.isFrozen(result.confirmedChanges[0].change)); assert.ok(Object.isFrozen(result.unknownEffects[0].description));
  assert.equal(await f.operations.settle(root), result);
  assert.equal(f.cleanupResults, 1);
  await flush();
  await f.dispose();
  assert.equal(f.cleanupResults, 1);
});

test('M1/K19 正常退出先清理操作与实际作业，再关闭连接且全部计时器归零', async () => {
  const f = body();
  const root = f.beginRoot(); const ref = f.startMovement(root); assert.ok(ref);
  const dig = f.prepare(root, 'dig'); const sent = f.commit(dig); assert.ok(sent.transactionRef);
  assert.equal(f.actualWork(sent.transactionRef).result.accepted, true);
  const disposing = f.session.dispose();
  assert.equal(f.session.dispose(), disposing);
  assert.equal((await disposing).status, 'settled');
  await flush();
  assert.equal(f.connectionCloses, 1);
  assert.equal(f.work.readPort.currentActivity(ref).active, false);
  assert.equal(f.guard.transactionPort.validateTransaction(sent.transactionRef).valid, false);
  assert.equal(f.trace.filter(item => item === 'root-cleanup').length, 1);
  assert.ok(f.trace.indexOf('root-cleanup') < f.trace.indexOf('connection-close'));
  assert.ok(f.trace.indexOf('service-cleanup') < f.trace.indexOf('connection-close'));
  assert.equal(f.clock.pendingCount, 0);
  assert.equal(f.session.inspect().state, 'disposed');
  assert.equal(f.session.connect().status, 'rejected');
});

test('M1/K18-K19 操作或连接清理挂起达到首次期限后隔离，迟到ready不能复活', async () => {
  for (const kind of ['operation', 'connection']) {
    const f = body({ hangClose: kind === 'connection' });
    const root = f.beginRoot(); f.startMovement(root);
    const prepared = f.prepare(root, 'dig');
    if (kind === 'operation') f.operations.register(root, () => new Promise(() => {}));
    const disposing = f.session.dispose();
    await flush();
    f.clock.advanceTo(50); assert.equal(f.session.dispose(), disposing);
    f.clock.advanceTo(100);
    assert.equal((await disposing).status, 'timeout');
    await flush();
    assert.equal(f.session.inspect().isolated, true);
    assert.equal(f.hostStops, 1);
    assert.equal(f.commit(prepared).status, 'rejected');
    assert.equal(f.writes.length, 0);
    f.ready();
    assert.equal(f.session.inspect().state, 'disposed');
    assert.equal(f.clock.pendingCount, 0);
    if (kind === 'connection') assert.equal(f.connectionCloses, 1);
    else assert.equal((await f.operations.settle(root)).status, 'timeout');
  }
});
