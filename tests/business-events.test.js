import test from 'node:test';
import assert from 'node:assert/strict';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createBotSession } from '../src/sessions/botSession.js';
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const signal = new AbortController().signal;

test('玩家消费者主动收到一次开始和终态，不靠查询轮询，也不透传内部数据', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const events = /** @type {any} */ (f.application).events;
  assert.ok(events, '玩家应用必须拥有事件续接端口');
  const opened = events.open();
  assert.equal(opened.status, 'snapshot');
  assert.equal(opened.snapshot.roles.length, 2);
  const receipt = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 10 }, { requestKey: 'event-wait', signal }));
  await flush();
  const started = (await opened.subscription.next())?.value;
  assert.equal(started.type, 'ACTION_STARTED'); assert.equal(started.data.operation.ref, receipt.operation.ref);
  clock.advanceTo(10); await flush();
  const settled = (await opened.subscription.next())?.value;
  assert.equal(settled.type, 'ACTION_SETTLED'); assert.equal(settled.data.operation.state, 'completed');
  assert.deepEqual(settled.data.operation.data, { waitedMs: 10 });
  const text = JSON.stringify([started, settled]);
  for (const field of ['private-A','sessionRef','sequence','epoch','fingerprint','cleanup','requestRef']) assert.equal(text.includes(field), false, field);
  const resumed = events.open({ cursor: started.cursor });
  assert.equal(resumed.status, 'resumed'); assert.deepEqual((await resumed.subscription.next())?.value.data, settled.data);
  resumed.subscription.close(); opened.subscription.close();
});

test('真实生命周期发布接纳和断开一次，重复或迟到回调不重发终态', async () => {
  const clock = new FakeClock();
  /** @type {any[]} */ const calls = [];
  /** @type {any[]} */ const records = [];
  const session = createBotSession({ sessionRef: 'synthetic', clock, connectionKey: 'synthetic', connectTimeoutMs: 100, cleanupTimeoutMs: 20,
    driver: { createConnection(options) { calls.push(options); return { start() {}, close() {} }; } } });
  const subscribe = /** @type {any} */ (session).subscribeEvents;
  assert.equal(typeof subscribe, 'function', '生命周期需要可释放订阅端口');
  const release = subscribe((/** @type {any} */ event) => records.push(event));
  session.connect(); session.disconnect(); session.disconnect(); await session.whenClosed(); await flush(); calls[0].onDisconnect();
  assert.deepEqual(records.map(event => event.type), ['connecting', 'closing', 'disconnected']);
  assert.deepEqual(records.map(event => event.sequence), [1, 2, 3]);
  assert.equal(records.filter(event => event.type === 'ready').length, 0);
  release(); await session.dispose(); assert.equal(records.length, 3); assert.equal(clock.pendingCount, 0);
});

test('开始消费者同步中断或抛错，不跳过清理或重复终态；取消等待项没有虚假开始', async t => {
  const f = playerApplicationFixture(); t.after(f.close);
  /** @type {import('../src/contracts/player-queue.js').PlayerQueueEvent[]} */ const records = [];
  const bot = f.bots[0];
  const release1 = bot.queue.subscribeEvents(event => { if (event.type === 'ACTION_STARTED') { bot.queue.cancel(event.snapshot.requestRef); throw new Error('consumer failed'); } });
  const release2 = bot.queue.subscribeEvents(event => records.push(event));
  const one = await f.application.call('wait_for', { intent: 'duration', durationMs: 20 }, { requestKey: 'cancel-start', signal });
  assert.equal(one.kind, 'accepted'); await flush();
  assert.deepEqual(records.map(value => value.type), ['ACTION_STARTED', 'ACTION_SETTLED']);
  assert.equal(records[1].snapshot.status, 'cancelled'); assert.equal(bot.queue.inspect().blocked, false);
  release1(); release2();
  const opened = f.application.events.open({ botNames: ['A'] });
  const active = await f.application.call('wait_for', { intent: 'duration', durationMs: 20 }, { requestKey: 'active', signal }); await flush();
  const queued = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 20 }, { requestKey: 'queued', signal }));
  await f.application.call('control_operations', { intent: 'cancel', operationRef: queued.operation.ref }, { requestKey: 'cancel', signal });
  const started = (await opened.subscription?.next())?.value, cancelled = (await opened.subscription?.next())?.value;
  assert.equal(started.type, 'ACTION_STARTED'); assert.equal(cancelled.type, 'ACTION_SETTLED'); assert.equal(cancelled.data.operation.state, 'cancelled');
  assert.equal(cancelled.data.operation.ref, queued.operation.ref);
  f.bots[0].session.disconnect(); await flush();
  const rest = [(await opened.subscription?.next())?.value, (await opened.subscription?.next())?.value];
  assert.equal(rest.filter(event => event.type === 'BOT_LIFECYCLE').length, 1);
  assert.equal(rest.filter(event => event.type === 'ACTION_SETTLED' && event.data.operation.ref === /** @type {any} */ (active).operation.ref).length, 1);
  opened.subscription?.close();
});

test('生命周期重入仍按源序号顺序投递，不让观察者故障更改真实状态', async () => {
  const clock = new FakeClock();
  /** @type {number[]} */ const sequence = [];
  const session = createBotSession({ sessionRef: 'reentrant', clock, connectionKey: 'synthetic', connectTimeoutMs: 100, cleanupTimeoutMs: 20,
    driver: { createConnection() { return { start() {}, close() {} }; } },
    eventSink: event => { if (event.type === 'connecting') session.disconnect(); } });
  session.subscribeEvents(event => { sequence.push(event.sequence); throw new Error('observer failed'); });
  session.connect(); await session.whenClosed(); await flush();
  assert.deepEqual(sequence, [1, 2, 3]); assert.equal(session.inspect().state, 'idle');
  await session.dispose(); assert.equal(clock.pendingCount, 0);
});

test('真实runtime Bot消费事件配置并通知释放；全程保持未就绪且不连接游戏', async () => {
  const { normalizeConfigurationContract, createWorkerConfigurationContract } = await import('../src/bootstrap/configuration.js');
  const { createRuntimeBot } = await import('../src/bootstrap/runtimeBot.js');
  const { createPlayerApplication } = await import('../src/application/playerTools.js');
  const config = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'EventOnly' }], events: { maxRetained: 128, retentionMs: 60000 } }, process.cwd());
  const bot = createRuntimeBot({ configuration: createWorkerConfigurationContract(config, 'A') });
  const application = createPlayerApplication({ bots: [bot], allowedBotNames: ['A'], defaultBotName: 'A' });
  try {
    const opened = application.events.open();
    assert.equal(/** @type {any} */ (opened).snapshot.roles[0].ready, false);
    assert.throws(() => application.events.open({ maxBuffered: 129 }), /事件订阅/);
    await bot.dispose();
    const event = (await opened.subscription?.next())?.value;
    assert.equal(event.type, 'BOT_LIFECYCLE'); assert.equal(event.data.phase, 'disposed'); assert.equal(event.data.connection.ready, false);
    assert.equal(bot.inspect().connections, 0); opened.subscription?.close();
  } finally { await application.dispose(); await bot.dispose(); }
});

test('动作结果夹带内部字段时通知拒绝发布，不能透传或伪装成功', async t => {
  const { createPlayerApplication } = await import('../src/application/playerTools.js');
  const f = playerApplicationFixture(); t.after(f.close);
  const bot = f.bots[0], application = createPlayerApplication({ bots: [{ ...bot, queue: { ...bot.queue,
    enqueue: input => bot.queue.enqueue({ ...input, execute: () => ({ waitedMs: 1, internalSecret: 'never publish' }) })
  } }], allowedBotNames: ['A'], defaultBotName: 'A', maxTimeoutMs: 1000, eventOptions: { clock: f.clock } }); t.after(application.dispose);
  const opened = application.events.open();
  const started = opened.subscription?.next();
  await application.call('wait_for', { intent: 'duration', durationMs: 1 }, { requestKey: 'poisoned', signal });
  assert.equal((await started)?.value.type, 'ACTION_STARTED');
  await flush();
  await assert.rejects(opened.subscription?.next() ?? Promise.resolve(), (/** @type {any} */ value) => value.code === 'invalidProjection' && !JSON.stringify(value).includes('never publish'));
});

test('连接关闭与对象释放各有一次终态，重复dispose及迟到断线不重发', async () => {
  const clock = new FakeClock();
  /** @type {string[]} */ const types = [];
  /** @type {(()=>void)|null} */ let disconnect = null;
  const session = createBotSession({ sessionRef: 'dispose-once', clock, connectionKey: 'synthetic', connectTimeoutMs: 100, cleanupTimeoutMs: 20,
    driver: { createConnection(options) { disconnect = options.onDisconnect; return { start() {}, close() {} }; } } });
  session.subscribeEvents(event => types.push(event.type));
  session.connect(); const first = session.dispose(); assert.equal(session.dispose(), first); await first; await flush();
  if (disconnect) /** @type {()=>void} */ (disconnect)();
  assert.equal(types.filter(type => type === 'disconnected').length, 1); assert.equal(types.filter(type => type === 'disposed').length, 1);
  assert.equal(types.includes('ready'), false); assert.equal(clock.pendingCount, 0);
});
