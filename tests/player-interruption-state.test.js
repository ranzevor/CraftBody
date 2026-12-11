import test from 'node:test';
import assert from 'node:assert/strict';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const signal = new AbortController().signal;
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
test('运行中断立即投影interrupting、终态interrupted；重复停止不更改期限', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const request = (/** @type {string} */ requestKey) => ({ requestKey, signal });
  const accepted = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, request('run'))); await flush();
  const deadline = f.bots[0].queue.list()[0].deadlineMonoMs;
  const first = f.application.call('control_operations', { intent: 'interrupt', operationRef: accepted.operation.ref }, request('first'));
  const timers = clock.pendingCount;
  const repeat = f.application.call('control_operations', { intent: 'interrupt', operationRef: accepted.operation.ref }, request('repeat'));
  assert.equal(clock.pendingCount, timers); assert.equal(f.bots[0].queue.list()[0].deadlineMonoMs, deadline);
  const receipt = /** @type {any} */ (await first), repeated = /** @type {any} */ (await repeat);
  assert.equal(receipt.kind, 'accepted'); assert.equal(/** @type {any} */ (receipt.data.targetOperation).state, 'interrupting');
  assert.equal(repeated.data.changed, false); assert.equal(/** @type {any} */ (repeated.data.targetOperation).state, 'interrupting');
  await flush();
  const status = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, request('status')));
  assert.equal(status.data.operation.state, 'interrupted');
  assert.equal(f.bots[0].queue.list()[0].status, 'cancelled');
  for (const field of ['startedMonoMs', 'deadlineMonoMs', 'stopRequested', 'private-A']) assert.equal(JSON.stringify(status).includes(field), false);
});
test('未运行取消保持cancelled；不会把排队取消伪装为中断', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const request = (/** @type {string} */ requestKey) => ({ requestKey, signal });
  /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, request('running'))); await flush();
  const queued = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, request('queued')));
  const cancelled = /** @type {any} */ (await f.application.call('control_operations', { intent: 'cancel', operationRef: queued.operation.ref }, request('cancel')));
  assert.equal(cancelled.data.changed, true); assert.equal(cancelled.data.targetOperation.state, 'cancelled');
});
test('自然完成的真实清理阶段仍待完成，不投影成中断', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const request = (/** @type {string} */ requestKey) => ({ requestKey, signal });
  const accepted = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, request('running'))); await flush();
  clock.advanceTo(50);
  let observed = false;
  for (let i = 0; i < 100; i++) {
    if (f.bots[0].queue.list()[0].status === 'settling') {
      observed = true;
      const status = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, request('settling')));
      assert.equal(status.data.operation.state, 'running'); break;
    }
    await Promise.resolve();
  }
  assert.equal(observed, true); await flush();
  assert.equal((/** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: accepted.operation.ref }, request('done')))).data.operation.state, 'completed');
});
