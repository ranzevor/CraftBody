import test from 'node:test';
import assert from 'node:assert/strict';
import { createMovementPolicy, hasMovementProgress } from '../src/safety/movement.js';

test('运动阶段显式选择进度策略，参数被复制且不产生全局默认值', () => {
  const input = { windowMs: 500, minimumDisplacementBlocks: 0.1 };
  const policy = createMovementPolicy(input);
  input.windowMs = 10000;
  assert.deepEqual(policy, { windowMs: 500, minimumDisplacementBlocks: 0.1 });
  assert.ok(Object.isFrozen(policy));
  for (const invalid of [undefined, {}, { ...input, extra: true },
    { windowMs: 0, minimumDisplacementBlocks: 1 }, { windowMs: 1.5, minimumDisplacementBlocks: 1 },
    { windowMs: 500, minimumDisplacementBlocks: 0 }, { windowMs: 500, minimumDisplacementBlocks: NaN }]) {
    assert.throws(() => createMovementPolicy(invalid), TypeError);
  }
});

test('净位移达到阶段阈值即有进展，慢速和竖直运动采用同一三维度量', () => {
  const origin = { x: 0, y: 0, z: 0 };
  const policy = createMovementPolicy({ windowMs: 500, minimumDisplacementBlocks: 0.1 });
  assert.equal(hasMovementProgress(origin, { x: 0.1, y: 0, z: 0 }, policy), true);
  assert.equal(hasMovementProgress(origin, { x: 0, y: 0.1, z: 0 }, policy), true);
  assert.equal(hasMovementProgress(origin, { x: 0.05, y: 0.05, z: 0.05 }, policy), false);
  assert.equal(hasMovementProgress(origin, origin, policy), false);
  assert.throws(() => hasMovementProgress(origin, { x: NaN, y: 0, z: 0 }, policy), TypeError);
  assert.throws(() => hasMovementProgress(origin, { x: 0, y: Infinity, z: 0 }, policy), TypeError);
});
