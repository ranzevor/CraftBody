import test from 'node:test';
import assert from 'node:assert/strict';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createPlayerApplication, PlayerToolError } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
const signal = new AbortController().signal;
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };

test('实际接受回执不允许追加达成结论，同工具的其他读取分支不能冒充目标分支', async t => {
  const f = playerApplicationFixture(); t.after(f.close);
  const accepted = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, { requestKey: 'wait', signal }));
  assert.throws(() => validatePlayerResult('wait_for', { ...accepted, outcome: 'achieved' }, 'duration'), TypeError);
  const roles = await f.application.call('get_game_context', { intent: 'roles' }, { requestKey: 'roles', signal });
  assert.throws(() => validatePlayerResult('get_game_context', roles, 'survival'), TypeError);
});

for (const scenario of ['active-achieved', 'completed-without-data', 'cancelled-achieved']) test('真实操作投影的语义反例：' + scenario, async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const accepted = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, { requestKey: 'wait', signal }));
  await flush(); let queryRef = accepted.operation.ref;
  if (scenario === 'completed-without-data') { clock.advanceTo(50); await flush(); }
  else if (scenario === 'cancelled-achieved') {
    const queued = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, { requestKey: 'queued', signal }));
    await f.application.call('control_operations', { intent: 'cancel', operationRef: queued.operation.ref }, { requestKey: 'cancel', signal });
    queryRef = queued.operation.ref;
  }
  const actual = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: queryRef }, { requestKey: 'status', signal }));
  assert.deepEqual(validatePlayerResult('inspect_operations', actual, 'status'), actual);
  const invalid = JSON.parse(JSON.stringify(actual));
  if (scenario === 'completed-without-data') { assert.equal(invalid.data.operation.state, 'completed'); delete invalid.data.operation.data; }
  else { assert.equal(invalid.data.operation.state, scenario === 'active-achieved' ? 'running' : 'cancelled'); invalid.data.operation.outcome = 'achieved'; }
  assert.throws(() => validatePlayerResult('inspect_operations', invalid, 'status'), TypeError);
});

test('生产结果入口拒绝越界观察端口字段，不透传开发诊断或创建动作', async t => {
  const f = playerApplicationFixture(); t.after(f.close);
  const bot = f.bots[0], application = createPlayerApplication({ bots: [{ ...bot, observations: { ...bot.observations,
    survival: () => ({ ...bot.observations.survival(), diagnostics: { endpoint: 'private-observation-endpoint' } })
  } }], allowedBotNames: ['A'], defaultBotName: 'A' });
  await assert.rejects(application.call('get_game_context', { intent: 'survival' }, { requestKey: 'fault', signal }),
    error => error instanceof PlayerToolError && error.code === 'invalidResult' && !error.uncertain && !error.message.includes('private-observation-endpoint'));
  assert.equal(bot.queue.inspect().retained, 0);
});

test('目录之外的工具与意图即使携带合法错误包装也不能通过结果校验或写入缓存', () => {
  const rejected = { kind: 'rejected', error: { code: 'INVALID_ARGUMENT', message: '参数无效', retry: 'never' } };
  assert.throws(() => validatePlayerResult('nonexistent_tool', rejected, 'nonexistent_intent'), TypeError);
  assert.throws(() => validatePlayerResult('get_game_context', rejected, 'nonexistent_intent'), TypeError);
  assert.throws(() => validatePlayerResult('get_game_context', rejected, /** @type {any} */ (null)), TypeError);
  assert.deepEqual(validatePlayerResult('get_game_context', rejected, 'roles'), rejected);
});
