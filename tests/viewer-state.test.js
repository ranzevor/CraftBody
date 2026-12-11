import test from 'node:test';
import assert from 'node:assert/strict';
import { createViewerState, ViewerStateError } from '../src/viewer/viewerState.js';

const scope = { sessionRef: 'session-A', epoch: 1, dimensionEpoch: 1, dimensionRef: 'minecraft:overworld', minY: -64, height: 384 };
const camera = { x: 0.5, y: 64, z: 0.5, yaw: 0, pitch: 0, eyeHeight: 1.62 };
/** @param {string} type @param {number} sequence @param {Record<string,unknown>} [data] */
const frame = (type, sequence, data = {}) => JSON.stringify({ schemaVersion: 1, streamRef: 'stream-A', sequence, type, ...data });
/** @param {number} [sequence] @param {Record<string,unknown>} [data] */
const start = (sequence = 1, data = {}) => frame('snapshotStart', sequence, { snapshotRef: 'snapshot-A', resourceRevision: 'resources-A', scope, camera, inventory: null, ...data });
/** @param {string} ref */ const entity = ref => ({ ref, type: 'fixture:marker', x: 1, y: 65, z: 2, yaw: 0, pitch: 0 });
const section = () => ({ x: 0, y: 4, z: 0, revision: 1, blockStates: Array(4096).fill(0), skyLight: Array(2048).fill(255), blockLight: null });
/** @param {string} expected */
const code = expected => /** @param {unknown} error */ error => error instanceof ViewerStateError && error.code === expected;

test('最大合法scale玩家眼高可进入快照，越界眼高拒绝', () => {
  const maximum = Math.fround(Math.fround(1.62) * 16), state = createViewerState();
  state.accept(start(1, { camera: { ...camera, eyeHeight: maximum } }));
  state.accept(frame('snapshotEnd', 2, { snapshotRef: 'snapshot-A' }));
  assert.equal(state.snapshot()?.camera?.eyeHeight, maximum);
  assert.throws(() => state.accept(frame('update', 3, { scope, camera: { ...camera, eyeHeight: maximum + 0.01 } })), code('invalidCamera'));
});

test('分批快照在结束帧一次发布，含真实高度、区段和实体', () => {
  const state = createViewerState(); state.accept(start());
  state.accept(frame('snapshotSection', 2, { snapshotRef: 'snapshot-A', section: section() }));
  state.accept(frame('snapshotEntities', 3, { snapshotRef: 'snapshot-A', entities: [entity('one')] }));
  assert.equal(state.snapshot(), null);
  const committed = state.accept(frame('snapshotEnd', 4, { snapshotRef: 'snapshot-A' }));
  assert.equal(committed.status, 'snapshot'); assert.equal(committed.state?.sections.size, 1);
  assert.equal(committed.state?.entities.size, 1); assert.equal(committed.state?.scope.minY, -64);
  assert.ok(committed.state?.sections.get('0,4,0')?.blockStates instanceof Uint32Array);
});

test('重同步的分批状态保持原快照，缺口和错误结束引用不会提交', () => {
  const state = createViewerState(); state.accept(start()); state.accept(frame('snapshotEnd', 2, { snapshotRef: 'snapshot-A' }));
  const previous = state.snapshot(); state.accept(start(3, { snapshotRef: 'next', camera: { ...camera, x: 10 } }));
  assert.equal(state.snapshot(), previous);
  assert.throws(() => state.accept(frame('snapshotEnd', 5, { snapshotRef: 'next' })), code('sequenceGap'));
  assert.throws(() => state.accept(frame('snapshotEnd', 4, { snapshotRef: 'wrong' })), code('snapshotMismatch'));
  state.accept(frame('snapshotEnd', 4, { snapshotRef: 'next' })); assert.equal(state.snapshot()?.camera?.x, 10);
});

test('换维度立即失效旧画面，旧scope与旧执行流不能改写新状态', () => {
  const state = createViewerState(); state.accept(start()); state.accept(frame('snapshotEnd', 2, { snapshotRef: 'snapshot-A' }));
  const nextScope = { ...scope, dimensionEpoch: 2, dimensionRef: 'minecraft:the_nether', minY: 0, height: 256 };
  state.accept(start(3, { scope: nextScope })); assert.equal(state.snapshot(), null);
  state.accept(frame('snapshotEnd', 4, { snapshotRef: 'snapshot-A' })); const current = state.snapshot();
  assert.throws(() => state.accept(frame('update', 5, { scope, camera: { ...camera, x: 50 } })), code('staleScope'));
  assert.throws(() => state.accept(start(5)), code('staleScope')); assert.equal(state.snapshot(), current);
});

test('增量删除实体及卸载区段，失败批次保持原状态', () => {
  const state = createViewerState(); state.accept(start());
  state.accept(frame('snapshotSection', 2, { snapshotRef: 'snapshot-A', section: section() }));
  state.accept(frame('snapshotEntities', 3, { snapshotRef: 'snapshot-A', entities: [entity('one'), entity('two')] }));
  state.accept(frame('snapshotEnd', 4, { snapshotRef: 'snapshot-A' }));
  const previous = state.snapshot();
  assert.throws(() => state.accept(frame('update', 5, { scope, removedEntities: ['one'], entities: [entity('one')] })), code('invalidUpdate'));
  assert.equal(state.snapshot(), previous);
  state.accept(frame('update', 5, { scope, removedEntities: ['one'], unloadedSections: [{ x: 0, y: 4, z: 0 }] }));
  const changed = state.snapshot(); assert.ok(changed);
  assert.deepEqual([...changed.entities.keys()], ['two']); assert.equal(changed.sections.size, 0);
  assert.equal(state.accept(frame('update', 5, { scope, removedEntities: ['two'] })).status, 'ignored');
  assert.equal(state.snapshot()?.entities.size, 1);
});

test('背包保留空槽与未知槽，非法数量及重复槽位不能进入快照', () => {
  const unknown = { slot: 36, status: 'unobserved', item: null, count: null, displayName: null, damage: null, maxDamage: null };
  const empty = { ...unknown, slot: 37, status: 'empty', count: 0 };
  const state = createViewerState(); state.accept(start(1, { inventory: { selectedSlot: 0, slots: [unknown, empty] } }));
  state.accept(frame('snapshotEnd', 2, { snapshotRef: 'snapshot-A' }));
  assert.equal(state.snapshot()?.inventory?.slots[0].count, null); assert.equal(state.snapshot()?.inventory?.slots[1].count, 0);
  assert.throws(() => state.accept(frame('update', 3, { scope, inventory: { selectedSlot: 0, slots: [unknown, unknown] } })), code('invalidInventory'));
  assert.throws(() => state.accept(frame('update', 3, { scope, inventory: { selectedSlot: 0, slots: [{ ...empty, status: 'resolved', item: 'minecraft:stone' }] } })), code('invalidInventory'));
});

test('瞬时事件不写入快照，过期事件丢弃，未知类型明确拒绝', () => {
  const state = createViewerState(); state.accept(start()); state.accept(frame('snapshotEnd', 2, { snapshotRef: 'snapshot-A' })); const previous = state.snapshot();
  const particle = { name: 'particle', x: 0, y: 64, z: 0, remainingMs: 500, data: { color: 16711680, size: 0.1, count: 2, velocity: [0, 1, 0] } };
  const result = state.accept(frame('effects', 3, { scope, effects: [particle, { ...particle, remainingMs: 0 }] }));
  assert.equal(result.effects.length, 1); assert.equal(state.snapshot(), previous);
  assert.throws(() => state.accept(frame('effects', 4, { scope, effects: [{ ...particle, name: 'arbitrary' }] })), code('unsupportedEffect'));
});

test('帧大小、实体容量和字段边界均受控，恢复时清除待完成快照', () => {
  const state = createViewerState();
  assert.throws(() => state.accept(' '.repeat(262145)), code('messageTooLarge'));
  assert.throws(() => state.accept(start(1, { camera: { ...camera, pitch: 91 } })), code('invalidCamera'));
  state.accept(start());
  for (let batch = 0; batch < 32; batch++) state.accept(frame('snapshotEntities', batch + 2, { snapshotRef: 'snapshot-A', entities: Array.from({ length: 128 }, (_, index) => entity(String(batch * 128 + index))) }));
  assert.throws(() => state.accept(frame('snapshotEntities', 34, { snapshotRef: 'snapshot-A', entities: [entity('overflow')] })), code('snapshotCapacity'));
  state.reset(true); assert.equal(state.snapshot(), null); assert.equal(state.resources(), null);
  assert.throws(() => state.accept(frame('snapshotEnd', 35, { snapshotRef: 'snapshot-A' })), code('sequenceGap'));
});
