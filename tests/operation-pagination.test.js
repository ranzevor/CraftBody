import test from 'node:test';
import assert from 'node:assert/strict';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const signal = new AbortController().signal;
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
test('700 个真实受理并完成的操作可有界分页；每页保持同一快照且不消费终态', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock, maxRetained: 1024 }); t.after(f.close);
  for (let i = 0; i < 700; i++) {
    /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 1 }, { requestKey: 'many-' + i, signal }));
    await flush(); clock.advanceTo(i + 1); await flush();
  }
  assert.equal(f.bots[0].queue.inspect().retained, 700);
  const first = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list' }, { requestKey: 'first-page', signal }));
  assert.equal(/** @type {any[]} */ (first.data.operations).length, 50);
  assert.equal(first.data.complete, false); assert.equal(typeof first.data.nextCursor, 'string');
  /** @type {string[]} */ const seen = [];
  let page = first;
  for (let i = 0; i < 20; i++) {
    for (const item of /** @type {any[]} */ (page.data.operations)) {
      assert.equal(item.state, 'completed'); assert.equal(Object.hasOwn(item, 'data'), false);
      seen.push(item.ref);
    }
    if (page.data.complete) break;
    const cursor = page.data.nextCursor;
    page = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', cursor }, { requestKey: 'page-' + i, signal }));
    const same = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', cursor }, { requestKey: 'repeat-' + i, signal }));
    assert.deepEqual(same, page);
  }
  assert.equal(page.data.complete, true); assert.equal(page.data.nextCursor, null);
  assert.equal(seen.length, 700); assert.equal(new Set(seen).size, 700);
  assert.equal(f.bots[0].queue.inspect().retained, 700);
  const status = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: seen[0] }, { requestKey: 'status', signal }));
  assert.deepEqual(status.data.operation.data, { waitedMs: 1 });
});

import { PlayerToolError, createPlayerApplication } from '../src/application/playerTools.js';
/** @param {string} code */
const error = code => /** @param {unknown} value */ value => value instanceof PlayerToolError && value.code === code;
/** @param {ReturnType<typeof playerApplicationFixture>} f @param {FakeClock} clock @param {number} count */
async function populate(f, clock, count) {
  for (let i = 0; i < count; i++) {
    /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 1 }, { requestKey: 'populate-' + i, signal }));
    await flush(); clock.advanceTo(i + 1); await flush();
  }
}
test('分页过滤/大小严格校验；游标绑定角色、应用、筛选与队列版本', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close); await populate(f, clock, 3);
  const request = (/** @type {string} */ requestKey) => ({ requestKey, signal });
  const first = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', limit: 1 }, request('first')));
  assert.equal(/** @type {any[]} */ (first.data.operations).length, 1);
  const next = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', cursor: first.data.nextCursor }, request('next')));
  assert.equal(/** @type {any[]} */ (next.data.operations).length, 1);
  for (const args of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { includeFinished: 'false' }, { cursor: null }]) {
    await assert.rejects(f.application.call('inspect_operations', { intent: 'list', ...args }, request('bad')), error('invalidParameters'));
  }
  const roles = /** @type {any[]} */ ((/** @type {any} */ (await f.application.call('get_game_context', { intent: 'roles' }, request('roles')))).data.roles);
  await assert.rejects(f.application.call('inspect_operations', { intent: 'list', cursor: first.data.nextCursor, roleRef: roles[1].roleRef }, request('foreign')), error('invalidCursor'));
  await assert.rejects(f.application.call('inspect_operations', { intent: 'list', cursor: first.data.nextCursor, limit: 2 }, request('filter')), error('invalidCursor'));
  await assert.rejects(f.application.call('inspect_operations', { intent: 'list', cursor: first.data.nextCursor, includeFinished: false }, request('filter2')), error('invalidCursor'));
  const other = createPlayerApplication({ bots: f.bots, allowedBotNames: ['A'], defaultBotName: 'A' });
  await assert.rejects(other.call('inspect_operations', { intent: 'list', cursor: first.data.nextCursor }, request('other')), error('invalidCursor'));
  const empty = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', includeFinished: false }, request('active-only')));
  assert.deepEqual(empty, { kind: 'result', outcome: 'achieved', data: { operations: [], nextCursor: null, complete: true } });
  /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 1 }, request('changed')));
  await assert.rejects(f.application.call('inspect_operations', { intent: 'list', cursor: first.data.nextCursor }, request('stale')), error('cursorExpired'));
  await assert.rejects(f.application.call('inspect_operations', { intent: 'list', cursor: first.data.nextCursor }, request('stale-again')), error('cursorExpired'));
});
test('确认释放的真实终态区别于未知引用；角色范围和旧分页均受约束', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close); await populate(f, clock, 3);
  const request = (/** @type {string} */ requestKey) => ({ requestKey, signal });
  const first = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', limit: 1 }, request('first')));
  const ref = /** @type {any[]} */ (first.data.operations)[0].ref;
  assert.equal(f.bots[0].queue.acknowledge(f.bots[0].queue.list()[2].requestRef), true);
  await assert.rejects(f.application.call('inspect_operations', { intent: 'status', operationRef: ref }, request('expired')), error('operationExpired'));
  await assert.rejects(f.application.call('inspect_operations', { intent: 'status', operationRef: 'unknown' }, request('unknown')), error('operationNotFound'));
  const roles = /** @type {any[]} */ ((/** @type {any} */ (await f.application.call('get_game_context', { intent: 'roles' }, request('roles')))).data.roles);
  await assert.rejects(f.application.call('inspect_operations', { intent: 'status', operationRef: ref, roleRef: roles[1].roleRef }, request('foreign')), error('operationNotFound'));
  await assert.rejects(f.application.call('inspect_operations', { intent: 'list', cursor: first.data.nextCursor }, request('stale')), error('cursorExpired'));
});
test('真实运行/终结变化使分页过期；断线状态不能延用旧页', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const request = (/** @type {string} */ requestKey) => ({ requestKey, signal });
  for (let i = 0; i < 3; i++) /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, request('run-' + i)));
  await flush();
  const first = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', limit: 1, includeFinished: false }, request('first')));
  clock.advanceTo(50); await flush();
  await assert.rejects(f.application.call('inspect_operations', { intent: 'list', cursor: first.data.nextCursor }, request('changed')), error('cursorExpired'));
  const current = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', limit: 1 }, request('current')));
  f.bots[0].session.disconnect(); await flush();
  await assert.rejects(f.application.call('inspect_operations', { intent: 'list', cursor: current.data.nextCursor }, request('disconnected')), error('cursorExpired'));
});
test('游标保留有界；顺序续页可走完，早期页过期不会消费操作', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock, maxRetained: 256 }); t.after(f.close); await populate(f, clock, 150);
  const first = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', limit: 1 }, { requestKey: 'first', signal }));
  let page = first, seen = 0;
  for (let i = 0; i < 160; i++) {
    seen += /** @type {any[]} */ (page.data.operations).length;
    if (page.data.complete) break;
    page = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', cursor: page.data.nextCursor }, { requestKey: 'page-' + i, signal }));
  }
  assert.equal(seen, 150); assert.equal(page.data.complete, true);
  await assert.rejects(f.application.call('inspect_operations', { intent: 'list', cursor: first.data.nextCursor }, { requestKey: 'old', signal }), error('cursorExpired'));
  assert.equal(f.bots[0].queue.inspect().retained, 150);
});

test('历史超过首页时运行操作仍居首，排队与已结束操作各按最近提交排序', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock, maxRetained: 64 }); t.after(f.close);
  await populate(f, clock, 50);
  const previous = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', limit: 1 }, { requestKey: 'recent', signal }));
  const active = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, { requestKey: 'active', signal }));
  await flush();
  const queued = [];
  for (let index = 0; index < 2; index++) queued.push(/** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, { requestKey: 'queued-' + index, signal })));
  const first = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list' }, { requestKey: 'first', signal }));
  assert.equal(first.data.operations.length, 50);
  assert.equal(first.data.operations[0].ref, active.operation.ref);
  assert.equal(first.data.operations[0].state, 'running');
  assert.deepEqual(first.data.operations.slice(1, 3).map((/** @type {any} */ item) => item.ref), [queued[1].operation.ref, queued[0].operation.ref]);
  assert.equal(first.data.operations[3].ref, previous.data.operations[0].ref);
  const onlyActive = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'list', includeFinished: false }, { requestKey: 'active-only', signal }));
  assert.deepEqual(onlyActive.data.operations.map((/** @type {any} */ item) => item.state), ['running', 'queued', 'queued']);
});
