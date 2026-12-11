import test from 'node:test';
import assert from 'node:assert/strict';
import { createObservationStore } from '../src/world/observationStore.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @import { ActionContext, ContextValidationResult, Position, SessionScope } from '../src/contracts/kernel.js' */
/** @param {{sessionRef?:string,maxPositionSamples?:number,requiredBlockRules?:readonly string[]}} [options] */
function fixture({ sessionRef = 'same-local-ref', maxPositionSamples, requiredBlockRules } = {}) {
  const clock = new FakeClock();
  /** @type {SessionScope} */
  let scope = { sessionRef, epoch: 1, dimensionEpoch: 1, executionGeneration: 1 };
  const issued = new WeakSet();
  const store = createObservationStore({
    sessionRef, clock, getScope: () => ({ ...scope }), maxPositionSamples, requiredBlockRules,
    validateContext: /** @returns {ContextValidationResult} */ (context) =>
      issued.has(context) ? { valid: true } : { valid: false, reason: 'forgedContext' },
  });
  /** @param {Partial<ActionContext>} [overrides] */
  function issue(overrides = {}) {
    const controller = new AbortController();
    const context = Object.freeze({
      ...scope, contextRef: 'same-context-ref', operationRef: 'same-operation-ref',
      parentContextRef: null, authorizationScope: Object.freeze({ botRef: 'bot', permissions: Object.freeze(['read']) }),
      signal: controller.signal, clock, deadlineMonoMs: 100000, operationDeadlineMonoMs: 100000, ...overrides,
    });
    issued.add(context);
    return { context, controller };
  }
  function seedWorld() {
    store.writePort.setDimension({ dimensionRef: 'observed-dimension', minY: -16, worldHeight: 64 }, { ...scope });
    store.writePort.setRule('blockStates', { stone: { state: 1 } }, { ...scope });
    store.writePort.setRule('blockCollisionShapes', { stone: [[0, 0, 0, 1, 1, 1]] }, { ...scope });
  }
  /** @param {number} start @param {number} [end] @param {Position} [position] */
  function putPosition(start, end = start, position = { x: start, y: 0, z: 0 }) {
    return store.writePort.putPosition({
      position, validFromMonoMs: start, validUntilMonoMs: end,
      continuityRef: store.writePort.getPositionContinuityRef(),
    }, { ...scope });
  }
  return {
    ...store, clock, issue, seedWorld, putPosition, stamp: () => ({ ...scope }),
    setScope: /** @param {Partial<SessionScope>} change */ (change) => { scope = { ...scope, ...change }; },
  };
}

test('K06 观察初始值明确未知，不默认空气、高度或 ready', () => {
  const f = fixture();
  const { context } = f.issue();
  assert.deepEqual(f.readPort.readRule('blockStates', context).value, null);
  assert.equal(f.readPort.readDimension(context).reason, 'uninitialized');
  assert.equal(f.readPort.readBlock({ x: 0, y: 0, z: 0 }, context).reason, 'uninitialized');
  assert.equal(f.readPort.sample(context).reason, 'uninitialized');
  const snapshot = f.readPort.snapshot(context);
  assert.deepEqual(snapshot.coverage, { storedOnly: true, dimensionKnown: false, rulesComplete: false, positionKnown: false });
  assert.equal(snapshot.value?.dimension, null);
  assert.deepEqual(snapshot.value?.blocks, []);
  assert.equal(snapshot.value && 'ready' in snapshot.value, false);
  assert.equal('putBlock' in f.readPort, false);
  assert.equal('readBlock' in f.writePort, false);
  assert.ok(Object.isFrozen(f.readPort));
  assert.ok(Object.isFrozen(f.writePort));
});

test('K04 同编号会话的观察、连续性及关闭互相隔离', () => {
  const a = fixture();
  const b = fixture();
  a.seedWorld(); b.seedWorld();
  const ca = a.issue().context;
  const cb = b.issue().context;
  const aToken = a.writePort.getPositionContinuityRef();
  assert.notEqual(aToken, b.writePort.getPositionContinuityRef());
  assert.equal(b.writePort.putPosition({
    position: { x: 100, y: 0, z: 0 }, validFromMonoMs: 0, validUntilMonoMs: 0, continuityRef: aToken,
  }, b.stamp()).accepted, false);
  const point = { x: 0, y: 0, z: 0 };
  a.writePort.putBlock(point, { name: 'stone' }, a.stamp());
  b.writePort.putBlock(point, { name: 'dirt' }, b.stamp());
  assert.deepEqual(a.readPort.readBlock(point, ca).value, { name: 'stone' });
  assert.deepEqual(b.readPort.readBlock(point, cb).value, { name: 'dirt' });
  assert.equal(b.readPort.readBlock(point, ca).reason, 'stale');
  a.putPosition(0);
  b.putPosition(0);
  a.writePort.invalidatePositionContinuity(a.stamp());
  assert.equal(a.readPort.sample(ca).value, null);
  assert.notEqual(b.readPort.sample(cb).value, null);
  a.writePort.dispose();
  assert.deepEqual(b.readPort.readBlock(point, cb).value, { name: 'dirt' });
});

test('K06 必要规则未齐时方块仍未知，已知范围内未加载不成为空气', () => {
  const f = fixture();
  const context = f.issue().context;
  const point = { x: 0, y: 0, z: 0 };
  f.writePort.setDimension({ dimensionRef: 'custom', minY: -16, worldHeight: 64 }, f.stamp());
  f.writePort.putBlock(point, { name: 'stone' }, f.stamp());
  f.writePort.setRule('blockStates', { stone: 1 }, f.stamp());
  assert.equal(f.readPort.readBlock(point, context).reason, 'uninitialized');
  f.writePort.setRule('blockCollisionShapes', { stone: [[0, 0, 0, 1, 1, 1]] }, f.stamp());
  assert.equal(f.readPort.readBlock(point, context).reason, null);
  assert.deepEqual(f.readPort.readBlock(point, context).value, { name: 'stone' });
  const missing = f.readPort.readBlock({ x: 1, y: 0, z: 0 }, context);
  assert.equal(missing.reason, 'unloaded');
  assert.equal(missing.value, null);
});

test('K06 采用已观察的维度高度和边界，区间上界排除', () => {
  const f = fixture();
  f.seedWorld();
  const context = f.issue().context;
  for (const y of [-17, 48]) assert.equal(f.readPort.readBlock({ x: 0, y, z: 0 }, context).reason, 'outOfBounds');
  for (const y of [-16, 47]) assert.equal(f.readPort.readBlock({ x: 0, y, z: 0 }, context).reason, 'unloaded');
  assert.equal(f.readPort.readDimension(context).coverage?.borderKnown, false);
  assert.equal(f.writePort.putBlock({ x: 0, y: 48, z: 0 }, { name: 'stone' }, f.stamp()).accepted, false);
  f.writePort.setDimension({
    dimensionRef: 'custom', minY: 100, worldHeight: 8,
    border: { minX: -2, maxX: 3, minZ: -4, maxZ: 5 },
  }, f.stamp());
  for (const point of [{ x: -3, y: 100, z: 0 }, { x: 3, y: 100, z: 0 }, { x: 0, y: 100, z: -5 }, { x: 0, y: 100, z: 5 }]) {
    assert.equal(f.readPort.readBlock(point, context).reason, 'outOfBounds');
  }
  assert.equal(f.readPort.readBlock({ x: -2, y: 107, z: -4 }, context).reason, 'unloaded');
  assert.equal(f.readPort.readBlock({ x: 0, y: 0, z: 0 }, context).reason, 'outOfBounds');
  assert.equal(f.readPort.readDimension(context).coverage?.borderKnown, true);
});

test('数据写入复制调用方输入，全部嵌套读取与快照不可修改', () => {
  const f = fixture();
  f.seedWorld();
  const context = f.issue().context;
  const point = { x: 0, y: 0, z: 0 };
  const value = { name: 'stone', shape: [[0, 1, 2]], properties: { solid: true } };
  const before = f.writePort.putBlock(point, value, f.stamp());
  value.name = 'air';
  value.shape[0][0] = 9;
  value.properties.solid = false;
  point.x = 2;
  assert.equal(Object.isFrozen(value), false);
  const observed = f.readPort.readBlock({ x: 0, y: 0, z: 0 }, context);
  assert.deepEqual(observed.value, { name: 'stone', shape: [[0, 1, 2]], properties: { solid: true } });
  assert.equal(observed.stateRevision, before.stateRevision);
  assert.ok(Object.isFrozen(observed));
  assert.ok(Object.isFrozen(observed.coverage));
  assert.equal(Reflect.set(/** @type {object} */ (observed.value), 'name', 'air'), false);
});

test('快照与位置输入深层隔离，不能通过读取修改存储', () => {
  const f = fixture();
  f.seedWorld();
  const context = f.issue().context;
  const point = { x: 0, y: 0, z: 0 };
  f.writePort.putBlock(point, { name: 'stone', nested: { solid: true } }, f.stamp());
  const snapshot = f.readPort.snapshot(context);
  assert.ok(Object.isFrozen(snapshot.value?.rules));
  assert.ok(Object.isFrozen(snapshot.value?.blocks));
  assert.throws(() => { snapshot.value?.blocks.push({ position: point, value: null }); }, TypeError);
  assert.ok(Object.isFrozen(snapshot.value?.blocks[0].value));
  const position = { x: 1, y: 2, z: 3 };
  f.putPosition(0, 10, position);
  position.x = 99;
  const sample = f.readPort.sample(context);
  assert.deepEqual(sample.value, { x: 1, y: 2, z: 3 });
  assert.ok(Object.isFrozen(sample.value));
  assert.ok(Object.isFrozen(sample.coverage));
  assert.equal(Reflect.set(/** @type {object} */ (sample.value), 'x', 100), false);
});

test('普通观察数据拒绝非有限值、循环、库对象与访问器，输入不触发 getter', () => {
  const f = fixture();
  let getters = 0;
  const accessor = Object.defineProperty({}, 'secret', { enumerable: true, get() { getters++; return 1; } });
  /** @type {unknown[]} */
  const arrayAccessor = Object.defineProperty([], '0', { enumerable: true, get() { getters++; return 1; } });
  /** @type {Record<string,unknown>} */
  const cycle = {};
  cycle.self = cycle;
  const extraArray = Object.assign([1], { additional: true });
  for (const value of [undefined, NaN, Infinity, new Map(), new Date(), cycle, accessor, arrayAccessor, [, 1], extraArray, { [Symbol('field')]: 1 }]) {
    assert.throws(() => f.writePort.setRule('invalid', value, f.stamp()), TypeError);
  }
  assert.equal(getters, 0);
  assert.equal(f.readPort.readRule('invalid', f.issue().context).reason, 'uninitialized');
  const digits = Array.from({ length: 12 }, (_, i) => i);
  assert.equal(f.writePort.setRule('digits', digits, f.stamp()).accepted, true);
  assert.deepEqual(f.readPort.readRule('digits', f.issue().context).value, digits);
});

test('规则和维度重复同步幂等，变更解释规则清除旧方块', () => {
  const f = fixture();
  f.seedWorld();
  const context = f.issue().context;
  const point = { x: 0, y: 0, z: 0 };
  f.writePort.putBlock(point, { name: 'stone' }, f.stamp());
  const before = f.readPort.snapshot(context).stateRevision;
  assert.equal(f.writePort.setRule('blockStates', { stone: { state: 1 } }, f.stamp()).stateRevision, before);
  assert.equal(f.writePort.setDimension({ dimensionRef: 'observed-dimension', minY: -16, worldHeight: 64 }, f.stamp()).stateRevision, before);
  assert.equal(f.readPort.readBlock(point, context).reason, null);
  f.writePort.setRule('blockStates', { stone: { state: 2 } }, f.stamp());
  assert.equal(f.readPort.readBlock(point, context).reason, 'unloaded');
  f.writePort.putBlock(point, { name: 'stone' }, f.stamp());
  f.writePort.setRule('blockCollisionShapes', null, f.stamp());
  assert.equal(f.readPort.readBlock(point, context).reason, 'uninitialized');
  f.writePort.setRule('blockCollisionShapes', { stone: [] }, f.stamp());
  assert.equal(f.readPort.readBlock(point, context).reason, 'unloaded');
});

test('方块卸载、全量清空和未知维度撤回保留未知含义', () => {
  const f = fixture();
  f.seedWorld();
  const context = f.issue().context;
  const point = { x: 0, y: 0, z: 0 };
  f.writePort.putBlock(point, { name: 'stone' }, f.stamp());
  f.writePort.unloadBlock(point, f.stamp());
  assert.equal(f.readPort.readBlock(point, context).reason, 'unloaded');
  f.writePort.putBlock(point, { name: 'stone' }, f.stamp());
  f.writePort.clearBlocks(f.stamp());
  assert.equal(f.readPort.readBlock(point, context).reason, 'unloaded');
  f.writePort.putBlock(point, { name: 'stone' }, f.stamp());
  f.writePort.setDimension(null, f.stamp());
  assert.equal(f.readPort.readBlock(point, context).reason, 'uninitialized');
  f.writePort.setDimension({ dimensionRef: 'new', minY: 0, worldHeight: 16 }, f.stamp());
  assert.equal(f.readPort.readBlock(point, context).reason, 'unloaded');
});

test('K05 旧连接、维度与执行写入均不能覆盖新代次观察', () => {
  for (const field of ['epoch', 'dimensionEpoch', 'executionGeneration']) {
    const f = fixture();
    f.seedWorld();
    const oldStamp = f.stamp();
    const oldContext = f.issue().context;
    f.setScope({ [field]: 2 });
    f.seedWorld();
    const point = { x: 0, y: 0, z: 0 };
    f.writePort.putBlock(point, { name: 'new' }, f.stamp());
    assert.equal(f.writePort.putBlock(point, { name: 'old' }, oldStamp).accepted, false);
    assert.equal(f.writePort.setRule('blockStates', { stale: true }, oldStamp).accepted, false);
    assert.equal(f.writePort.setDimension(null, oldStamp).accepted, false);
    assert.equal(f.writePort.clearBlocks(oldStamp).accepted, false);
    assert.equal(f.readPort.readBlock(point, oldContext).reason, 'stale');
    assert.deepEqual(f.readPort.readBlock(point, f.issue().context).value, { name: 'new' });
  }
});

test('K17 重连或换维度清空旧坐标、方块与规则，不从旧数据标就绪', () => {
  for (const field of ['epoch', 'dimensionEpoch']) {
    const f = fixture();
    f.seedWorld();
    f.putPosition(0, 100);
    f.writePort.putBlock({ x: 0, y: 0, z: 0 }, { name: 'stone' }, f.stamp());
    const oldStamp = f.stamp();
    const oldContinuity = f.writePort.getPositionContinuityRef();
    f.clock.advanceTo(10);
    f.setScope({ [field]: 2 });
    const context = f.issue().context;
    assert.equal(f.readPort.readDimension(context).reason, 'uninitialized');
    assert.equal(f.readPort.readRule('blockStates', context).reason, 'uninitialized');
    assert.equal(f.readPort.sample(context).value, null);
    assert.notEqual(f.writePort.getPositionContinuityRef(), oldContinuity);
    assert.equal(f.writePort.putPosition({
      position: { x: 100, y: 0, z: 0 }, validFromMonoMs: 10, validUntilMonoMs: 10, continuityRef: oldContinuity,
    }, oldStamp).accepted, false);
    assert.equal(f.readPort.snapshot(context).coverage?.dimensionKnown, false);
  }
});

test('K13 执行替换保留可信位置历史，旧执行上下文和迟到写入失效', () => {
  const f = fixture();
  f.seedWorld();
  f.putPosition(0, 100, { x: 1, y: 2, z: 3 });
  const oldStamp = f.stamp();
  const oldContext = f.issue().context;
  const continuity = f.writePort.getPositionContinuityRef();
  f.clock.advanceTo(50);
  f.setScope({ executionGeneration: 2 });
  assert.equal(f.readPort.positionAt(0, oldContext).reason, 'stale');
  const current = f.issue().context;
  assert.deepEqual(f.readPort.positionAt(0, current).value, { x: 1, y: 2, z: 3 });
  assert.deepEqual(f.readPort.sample(current).value, { x: 1, y: 2, z: 3 });
  assert.equal(f.writePort.getPositionContinuityRef(), continuity);
  assert.equal(f.writePort.putPosition({
    position: { x: 100, y: 0, z: 0 }, validFromMonoMs: 50, validUntilMonoMs: 50, continuityRef: continuity,
  }, oldStamp).accepted, false);
});

test('K16 位置覆盖为半开区间，精确单点可读，缺口不插值或延长', () => {
  const f = fixture();
  const context = f.issue().context;
  f.putPosition(0, 10, { x: 0, y: 0, z: 0 });
  f.clock.advanceTo(20);
  f.putPosition(20, 20, { x: 2, y: 0, z: 0 });
  assert.deepEqual(f.readPort.positionAt(0, context).value, { x: 0, y: 0, z: 0 });
  assert.deepEqual(f.readPort.positionAt(9, context).value, { x: 0, y: 0, z: 0 });
  for (const time of [10, 15, 19]) {
    assert.equal(f.readPort.positionAt(time, context).reason, 'stale');
    assert.equal(f.readPort.positionAt(time, context).value, null);
  }
  assert.deepEqual(f.readPort.positionAt(20, context).value, { x: 2, y: 0, z: 0 });
  assert.equal(f.readPort.positionAt(21, context).reason, 'unobservable');
  f.clock.advanceTo(21);
  assert.equal(f.readPort.sample(context).reason, 'stale');
});

test('K16 位置采样拒绝非有限坐标、倒置、未来、乱序与重叠覆盖', () => {
  const f = fixture();
  const token = f.writePort.getPositionContinuityRef();
  for (const position of [{ x: NaN, y: 0, z: 0 }, { x: 0, y: Infinity, z: 0 }, { x: 0, y: 0, z: -Infinity }]) {
    assert.throws(() => f.putPosition(0, 0, position), TypeError);
  }
  for (const [start, end] of [[-1, 0], [0, Infinity], [1, 0], [1, 1]]) {
    assert.throws(() => f.putPosition(start, end), TypeError);
  }
  assert.equal(f.readPort.sample(f.issue().context).value, null);
  f.clock.advanceTo(20);
  f.putPosition(10, 20);
  assert.equal(f.putPosition(9, 9).accepted, false);
  assert.equal(f.putPosition(15, 25).accepted, false);
  assert.equal(f.writePort.putPosition({
    position: { x: 20, y: 0, z: 0 }, validFromMonoMs: 20, validUntilMonoMs: 20, continuityRef: token + ':forged',
  }, f.stamp()).accepted, false);
  assert.equal(f.putPosition(20, 20).accepted, true);
});

test('K16 同一位置证据重复提交幂等，不能延长或改写旧覆盖', () => {
  const f = fixture();
  const first = f.putPosition(0, 10, { x: 1, y: 0, z: 0 });
  assert.deepEqual(f.putPosition(0, 10, { x: 1, y: 0, z: 0 }), first);
  assert.equal(f.putPosition(0, 11, { x: 1, y: 0, z: 0 }).accepted, false);
  assert.equal(f.putPosition(0, 10, { x: 2, y: 0, z: 0 }).accepted, false);
  f.clock.advanceTo(11);
  assert.equal(f.readPort.sample(f.issue().context).value, null);
});

test('K17 校正显式切断连续性，校正前样本不能恢复或制造位移', () => {
  const f = fixture();
  const oldToken = f.writePort.getPositionContinuityRef();
  f.putPosition(0, 100, { x: 0, y: 0, z: 0 });
  f.clock.advanceTo(50);
  f.setScope({ executionGeneration: 2 });
  const correction = f.writePort.invalidatePositionContinuity(f.stamp());
  assert.equal(correction.accepted, true);
  assert.notEqual(correction.continuityRef, oldToken);
  const context = f.issue().context;
  assert.equal(f.readPort.positionAt(0, context).value, null);
  assert.equal(f.readPort.sample(context).value, null);
  assert.equal(f.writePort.putPosition({
    position: { x: 100, y: 0, z: 0 }, validFromMonoMs: 50, validUntilMonoMs: 60, continuityRef: oldToken,
  }, f.stamp()).accepted, false);
  assert.equal(f.putPosition(49, 49).accepted, false);
  assert.equal(f.putPosition(50, 60, { x: 100, y: 0, z: 0 }).accepted, true);
  assert.equal(f.readPort.positionAt(49, context).value, null);
  assert.deepEqual(f.readPort.sample(context).value, { x: 100, y: 0, z: 0 });
});

test('K16 历史容量淘汰后查询为未知，不延伸留下的样本', () => {
  const f = fixture({ maxPositionSamples: 2 });
  const context = f.issue().context;
  f.putPosition(0);
  f.clock.advanceTo(1); f.putPosition(1);
  f.clock.advanceTo(2); f.putPosition(2);
  assert.equal(f.readPort.positionAt(0, context).reason, 'stale');
  assert.equal(f.readPort.positionAt(0, context).value, null);
  assert.notEqual(f.readPort.positionAt(1, context).value, null);
  assert.notEqual(f.readPort.positionAt(2, context).value, null);
  f.clock.advanceTo(3);
  assert.equal(f.readPort.sample(context).value, null);
});

test('K02 读取拒绝到期、取消、异时钟、伪造身份及错误会话', () => {
  const f = fixture();
  f.seedWorld();
  f.putPosition(0, 100);
  const deadline = f.issue({ deadlineMonoMs: 10 });
  const cancelled = f.issue();
  const wrongClock = f.issue({ clock: new FakeClock() });
  const wrongSession = f.issue({ sessionRef: 'other' });
  cancelled.controller.abort();
  const valid = f.issue().context;
  const forged = { ...valid };
  for (const context of [cancelled.context, wrongClock.context, wrongSession.context, forged]) {
    assert.equal(f.readPort.readRule('blockStates', context).reason, 'stale');
    assert.equal(f.readPort.readDimension(context).reason, 'stale');
    assert.equal(f.readPort.readBlock({ x: 0, y: 0, z: 0 }, context).reason, 'stale');
    assert.equal(f.readPort.sample(context).reason, 'stale');
    assert.equal(f.readPort.snapshot(context).reason, 'stale');
  }
  f.clock.advanceTo(9);
  assert.equal(f.readPort.sample(deadline.context).reason, null);
  f.clock.advanceTo(10);
  assert.equal(f.readPort.sample(deadline.context).reason, 'stale');
  assert.equal(f.writePort.setRule('x', {}, { ...f.stamp(), sessionRef: 'other' }).accepted, false);
});

test('K19 dispose 稳定幂等，后续读写不复活观察', () => {
  const f = fixture();
  f.seedWorld();
  f.putPosition(0);
  const context = f.issue().context;
  const token = f.writePort.getPositionContinuityRef();
  const first = f.writePort.dispose();
  assert.equal(f.writePort.dispose(), first);
  assert.ok(Object.isFrozen(first));
  assert.equal(f.readPort.snapshot(context).reason, 'stale');
  assert.equal(f.readPort.readDimension(context).value, null);
  for (const result of [
    f.writePort.setRule('blockStates', {}, f.stamp()),
    f.writePort.setDimension({ dimensionRef: 'new', minY: 0, worldHeight: 16 }, f.stamp()),
    f.writePort.putBlock({ x: 0, y: 0, z: 0 }, { name: 'stone' }, f.stamp()),
    f.writePort.putPosition({ position: { x: 0, y: 0, z: 0 }, validFromMonoMs: 0, validUntilMonoMs: 0, continuityRef: token }, f.stamp()),
    f.writePort.invalidatePositionContinuity(f.stamp()),
  ]) assert.equal(result.accepted, false);
  f.setScope({ epoch: 2 });
  assert.equal(f.readPort.snapshot(f.issue().context).value, null);
  assert.equal(f.writePort.dispose(), first);
});

test('无效维度、规则依赖、时钟与会话代次拒绝且不污染现有观察', () => {
  const f = fixture();
  f.seedWorld();
  const context = f.issue().context;
  const before = f.readPort.readDimension(context).value;
  for (const value of [
    { dimensionRef: '', minY: 0, worldHeight: 16 },
    { dimensionRef: 'x', minY: 0.5, worldHeight: 16 },
    { dimensionRef: 'x', minY: 0, worldHeight: 0 },
    { dimensionRef: 'x', minY: 0, worldHeight: 16, border: { minX: 1, maxX: 1, minZ: 0, maxZ: 1 } },
  ]) assert.throws(() => f.writePort.setDimension(value, f.stamp()), TypeError);
  assert.equal(f.readPort.readDimension(context).value, before);
  assert.throws(() => fixture({ requiredBlockRules: [] }), TypeError);
  assert.throws(() => fixture({ requiredBlockRules: ['x', 'x'] }), TypeError);
  assert.throws(() => fixture({ requiredBlockRules: [' x'] }), TypeError);
  assert.throws(() => fixture({ maxPositionSamples: 0 }), TypeError);
  assert.throws(() => f.readPort.readBlock({ x: 0.5, y: 0, z: 0 }, context), TypeError);
  f.clock.advanceTo(20);
  f.writePort.setRule('same', { version: 1 }, f.stamp());
  f.clock.time = 19;
  assert.throws(() => f.writePort.setRule('same', { version: 2 }, f.stamp()), /倒退/);
  f.clock.time = 20;
  assert.deepEqual(f.readPort.readRule('same', context).value, { version: 1 });
  f.setScope({ dimensionEpoch: 0 });
  assert.throws(() => f.readPort.readDimension(context), /倒退/);
});
