import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPlayerApplication, PlayerToolError } from '../src/application/playerTools.js';
import { createWorkerPlayerApplication } from '../src/application/workerPlayer.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { until } from './helpers/httpApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
import { ActionQueueError } from '../src/scheduler/actionQueue.js';
import { WorkerChannelError } from '../src/contracts/worker-channel.js';

/** 应用端口级反例：使用真实玩家application、队列和上下文；不提供子进程、网络或游戏就绪证据。
 * @param {ReturnType<typeof playerApplicationFixture>} game */
function workersFor(game) {
  return game.bots.map(bot => {
    /** @type {Map<string,{application:ReturnType<typeof createPlayerApplication>,roleRef:string}>} */ const applications = new Map();
    /** @type {string[]} */ const cancellations = [];
    return {
      name: bot.name, username: bot.username, workerRef: randomUUID(), done: Promise.resolve(),
      inspect: () => ({ exited: false, stopping: false, state: { session: bot.session.inspect() } }),
      /** @param {string} method @param {any} args @param {{grantRef?:string}} [options] */
      async invoke(method, args, { grantRef = '' } = {}) {
        if (method === 'bot.inspect') return { session: bot.session.inspect() };
        if (method === 'player.open') {
          const application = createPlayerApplication({ bots: [bot], allowedBotNames: [bot.name], defaultBotName: bot.name, maxTimeoutMs: 1000 });
          const roles = /** @type {any} */ (await application.call('get_game_context', { intent: 'roles' }, { requestKey: 'open', signal: new AbortController().signal }));
          applications.set(args.applicationRef, { application, roleRef: roles.data.roles[0].roleRef }); return { opened: true };
        }
        if (method === 'player.close') {
          const owned = applications.get(args.applicationRef); applications.delete(args.applicationRef);
          if (owned) await /** @type {any} */ (owned.application).dispose?.(); return { closed: Boolean(owned) };
        }
        const owned = applications.get(grantRef); if (!owned) throw new Error('应用端口归属无效。');
        if (method === 'player.call') return owned.application.call(args.name, { ...args.arguments, roleRef: owned.roleRef }, { requestKey: args.requestKey, signal: new AbortController().signal });
        if (method === 'player.cancel') { cancellations.push(args.requestKey); return { accepted: owned.application.cancelRequest(args.requestKey) }; }
        throw new Error('应用测试端口未实现此方法。');
      },
      dispose: async () => ({ status: 'closed', exited: true, pendingRequests: 0 }), cancellations
    };
  });
}
async function fixture() {
  const clock = new FakeClock(), game = playerApplicationFixture({ defaultBot: null, clock }), workers = workersFor(game);
  const application = createWorkerPlayerApplication({ workers, allowedBotNames: ['A', 'B'], defaultBotName: null, maxTimeoutMs: 1000 });
  const roles = /** @type {any} */ (await application.call('get_game_context', { intent: 'roles' }, { requestKey: 'roles', signal: new AbortController().signal }));
  return { game, clock, workers, application, roles: roles.data.roles,
    close: async () => { await application.dispose(); await game.close(); } };
}

test('应用端口级：同一动作请求并发指定不同Bot，只能由原Bot接纳', async t => {
  const f = await fixture(); t.after(f.close);
  const calls = f.roles.map((/** @type {any} */ role) => f.application.call('wait_for', { intent: 'duration', durationMs: 500, timeoutMs: 1000, roleRef: role.roleRef },
    { requestKey: 'same-action', signal: new AbortController().signal }));
  const results = await Promise.allSettled(calls);
  assert.equal(results[0].status, 'fulfilled'); assert.equal(results[1].status, 'rejected');
  if (results[1].status === 'rejected') assert.equal(results[1].reason.code, 'requestConflict');
  assert.equal(f.game.bots[0].queue.list().length, 1); assert.equal(f.game.bots[1].queue.list().length, 0);
});

test('应用端口级：受理后的传输取消只发往原worker授权，不广播到其他Bot', async t => {
  const f = await fixture(); t.after(f.close);
  for (const role of f.roles) await f.application.call('wait_for', { intent: 'duration', durationMs: 500, timeoutMs: 1000, roleRef: role.roleRef },
    { requestKey: role.name + '-action', signal: new AbortController().signal });
  await until(() => f.game.bots.every(bot => bot.queue.list()[0]?.status === 'running'));
  assert.equal(f.application.cancelRequest('A-action'), true);
  await until(() => f.game.bots[0].queue.list()[0]?.status === 'cancelled');
  assert.deepEqual(f.workers[0].cancellations, ['A-action']); assert.deepEqual(f.workers[1].cancellations, []);
  assert.equal(f.game.bots[1].queue.list()[0].status, 'running');
});

test('实际玩家application关闭仅收敛自己受理的动作，同Bot其他应用继续执行', async t => {
  const game = playerApplicationFixture({ defaultBot: null }); t.after(game.close);
  const first = createPlayerApplication({ bots: [game.bots[0]], allowedBotNames: ['A'], defaultBotName: 'A', maxTimeoutMs: 1000 });
  const other = createPlayerApplication({ bots: [game.bots[0]], allowedBotNames: ['A'], defaultBotName: 'A', maxTimeoutMs: 1000 });
  const invoke = (/** @type {typeof first} */ app) => app.call('wait_for', { intent: 'duration', durationMs: 500, timeoutMs: 1000 }, { requestKey: 'same-local-key', signal: new AbortController().signal });
  const before = await invoke(first), retained = await invoke(other); assert.equal(before.kind, 'accepted'); assert.equal(retained.kind, 'accepted');
  const owned = /** @type {any} */ (first); assert.equal(typeof owned.dispose, 'function');
  const pending = owned.dispose(); assert.equal(owned.dispose(), pending); assert.equal((await pending).status, 'closed');
  await until(() => game.bots[0].queue.list()[1]?.status === 'running');
  assert.equal(game.bots[0].queue.list()[0].status, 'cancelled'); assert.equal(game.bots[0].queue.list()[1].status, 'running');
  await assert.rejects(invoke(first), error => error instanceof PlayerToolError && error.code === 'invalidRequest');
  const observed = await other.call('inspect_operations', { intent: 'list' }, { requestKey: 'other-read', signal: new AbortController().signal });
  assert.equal(observed.kind, 'result');
});

test('应用关闭在真实队列接纳计时器装配时重入，迟到句柄也须释放', async t => {
  const clock = new FakeClock(), schedule = clock.scheduleAt.bind(clock);
  /** @type {(()=>void)|null} */ let hook = null;
  clock.scheduleAt = (deadline, callback) => { const cancel = schedule(deadline, callback); const current = hook; hook = null; current?.(); return cancel; };
  const game = playerApplicationFixture({ clock }); t.after(game.close);
  /** @type {Promise<Readonly<{status:string}>>|null} */ let closing = null;
  hook = () => { closing = /** @type {any} */ (game.application).dispose(); };
  const outcome = game.application.call('wait_for', { intent: 'duration', durationMs: 500, timeoutMs: 1000 }, { requestKey: 'close-during-admission', signal: new AbortController().signal }).catch(error => error);
  assert.ok(closing); assert.equal((await /** @type {Promise<Readonly<{status:string}>>} */ (/** @type {unknown} */ (closing))).status, 'closed'); await outcome;
  assert.equal(game.bots[0].queue.list()[0].status, 'cancelled'); assert.equal(clock.pendingCount, 0);
});

test('接纳前读时钟重入只读查询，未进入queue的请求预登记仍须保留', async t => {
  const clock = new FakeClock(), read = clock.nowMonoMs.bind(clock), game = playerApplicationFixture({ clock }); t.after(game.close);
  /** @type {(()=>void)|null} */ let hook = null;
  clock.nowMonoMs = () => { const current = hook; hook = null; current?.(); return read(); };
  hook = () => { void game.application.call('get_game_context', { intent: 'roles' }, { requestKey: 'reentrant-read', signal: new AbortController().signal }).catch(() => {}); };
  const result = await game.application.call('wait_for', { intent: 'duration', durationMs: 500 }, { requestKey: 'admitting', signal: new AbortController().signal });
  assert.equal(result.kind, 'accepted'); assert.deepEqual(game.application.getAcceptedOperation('admitting'), result.operation);
  assert.equal(game.application.cancelRequest('admitting'), true);
  assert.equal((await game.application.dispose()).status, 'closed');
  assert.equal(game.bots[0].queue.list().length, 1); assert.equal(clock.pendingCount, 0);
});

test('真实queue接纳读时钟重入关闭后，不得插入dispose快照以外的新job', async t => {
  const clock = new FakeClock(), read = clock.nowMonoMs.bind(clock), game = playerApplicationFixture({ clock }), queue = game.bots[0].queue;
  t.after(async () => { queue.invalidate('testCleanup'); await game.close(); });
  let armed = true;
  clock.nowMonoMs = () => { if (armed) { armed = false; void queue.dispose(); } return read(); };
  assert.throws(() => queue.enqueue({ requestRef: 'after-close', fingerprint: 'a'.repeat(64), scope: game.bots[0].actionAuthorization, budgetMs: 1000, execute: () => null }),
    error => error instanceof ActionQueueError && error.code === 'disposed');
  assert.equal(queue.inspect().retained, 0); assert.equal(clock.pendingCount, 0);
});

test('真实queue接纳读时钟重入并占满容量，外层不能超额插入', async t => {
  const clock = new FakeClock(), read = clock.nowMonoMs.bind(clock), game = playerApplicationFixture({ clock }), queue = game.bots[0].queue; t.after(game.close);
  let armed = true;
  const submit = (/** @type {string} */ requestRef) => queue.enqueue({ requestRef, fingerprint: 'a'.repeat(64), scope: game.bots[0].actionAuthorization, budgetMs: 1000, execute: () => null });
  clock.nowMonoMs = () => { if (armed) { armed = false; for (let i = 0; i < 3; i++) submit('inside-' + i); } return read(); };
  assert.throws(() => submit('outside'), error => error instanceof ActionQueueError && error.code === 'queueCapacity');
  assert.equal(queue.inspect().pending.length, 3); assert.equal(queue.inspect().retained, 3);
});

for (const kind of ['throw', 'thenable']) test('应用接纳期间关闭，迟到取消器' + kind + '不能丢掉未释放证据或报closed', async t => {
  const clock = new FakeClock(), schedule = clock.scheduleAt.bind(clock);
  /** @type {(()=>void)[]} */ const cleanup = [];
  /** @type {(()=>void)|null} */ let hook = null;
  clock.scheduleAt = (deadline, callback) => {
    const release = schedule(deadline, callback); cleanup.push(release); const current = hook; hook = null;
    if (!current) return release;
    current();
    return () => {
      if (kind === 'throw') throw new Error('synthetic late cancellation failure');
      return /** @type {void} */ (/** @type {unknown} */ (Promise.resolve()));
    };
  };
  const game = playerApplicationFixture({ clock });
  t.after(async () => { await game.close(); for (const release of cleanup) release(); });
  /** @type {Promise<Readonly<{status:string}>>|null} */ let closing = null;
  hook = () => { closing = game.application.dispose(); };
  const outcome = game.application.call('wait_for', { intent: 'duration', durationMs: 500 }, { requestKey: 'late-' + kind, signal: new AbortController().signal }).catch(error => error);
  assert.ok(closing); const result = await /** @type {Promise<Readonly<{status:string}>>} */ (/** @type {unknown} */ (closing)); await outcome;
  assert.equal(result.status, 'failed'); assert.equal(game.bots[0].queue.inspect().blocked, true);
  assert.equal(game.bots[0].queue.list().length, 1); assert.equal(game.bots[0].queue.list()[0].status, 'isolated'); assert.ok(clock.pendingCount > 0);
});

test('尚未执行的真实queued job取消句柄失败，应用关闭仍须保留failed', async t => {
  const clock = new FakeClock(), schedule = clock.scheduleAt.bind(clock);
  /** @type {(()=>void)[]} */ const cleanup = []; let armed = true;
  clock.scheduleAt = (deadline, callback) => {
    const release = schedule(deadline, callback); cleanup.push(release);
    if (!armed) return release; armed = false;
    return () => { throw new Error('synthetic queued cancellation failure'); };
  };
  const game = playerApplicationFixture({ clock });
  t.after(async () => { await game.close(); for (const release of cleanup) release(); });
  const call = game.application.call('wait_for', { intent: 'duration', durationMs: 500 }, { requestKey: 'queued-release', signal: new AbortController().signal }).catch(error => error);
  const closed = await game.application.dispose(); await call;
  assert.equal(closed.status, 'failed'); assert.equal(game.bots[0].queue.inspect().blocked, true);
  assert.equal(game.bots[0].queue.list()[0].status, 'isolated'); assert.ok(clock.pendingCount > 0);
});

test('应用端口级：真实queue明确未接纳不占用动作身份，其他Bot可用原key重试', async t => {
  const f = await fixture(); t.after(f.close); const bot = f.game.bots[0];
  const submit = (/** @type {string} */ requestRef) => bot.queue.enqueue({ requestRef, fingerprint: 'b'.repeat(64), scope: bot.actionAuthorization,
    budgetMs: 1000, execute: context => f.game.clock.waitUntil(500, context.signal) });
  submit('capacity-active'); await until(() => bot.queue.inspect().active?.status === 'running');
  for (let i = 0; i < 3; i++) submit('capacity-pending-' + i);
  const first = await f.application.call('wait_for', { intent: 'duration', durationMs: 500, roleRef: f.roles[0].roleRef },
    { requestKey: 'not-admitted', signal: new AbortController().signal }).catch(error => error);
  const second = await f.application.call('wait_for', { intent: 'duration', durationMs: 500, roleRef: f.roles[1].roleRef },
    { requestKey: 'not-admitted', signal: new AbortController().signal }).catch(error => error);
  assert.deepEqual({ firstRejected: first instanceof PlayerToolError, firstUncertain: first.uncertain,
    secondAccepted: second.kind === 'accepted', aRetained: bot.queue.list().length, bRetained: f.game.bots[1].queue.list().length },
    { firstRejected: true, firstUncertain: false, secondAccepted: true, aRetained: 4, bRetained: 1 });
});

for (const fail of [false, true]) test('真实queue取消器重入ack不能删除未发布终态或复用原ref ' + fail, async t => {
  const clock = new FakeClock(), schedule = clock.scheduleAt.bind(clock);
  /** @type {(()=>void)[]} */ const cleanup = [];
  let armed = true; /** @type {()=>void} */ let cancelHook = () => {};
  clock.scheduleAt = (deadline, callback) => {
    const release = schedule(deadline, callback); cleanup.push(release);
    if (!armed) return release; armed = false;
    return () => { cancelHook(); if (fail) throw new Error('synthetic acknowledgement reentry release failure'); release(); };
  };
  const game = playerApplicationFixture({ clock }), queue = game.bots[0].queue;
  t.after(async () => { await game.close(); for (const release of cleanup) release(); });
  const options = { requestRef: 'original', fingerprint: 'a'.repeat(64), scope: game.bots[0].actionAuthorization, budgetMs: 1000, execute: () => null };
  const job = queue.enqueue(options);
  /** @type {any} */ let observed = null;
  cancelHook = () => {
    const state = queue.get('original')?.status, acknowledged = queue.acknowledge('original'), duplicate = queue.enqueue(options);
    observed = { state, acknowledged, sameDone: duplicate.done === job.done };
  };
  queue.cancel('original'); await job.done;
  assert.deepEqual(observed, { state: 'queued', acknowledged: false, sameDone: true });
  assert.equal(queue.get('original'), job.snapshot()); assert.equal(queue.list().length, 1);
  if (fail) { assert.equal(job.snapshot().status, 'isolated'); assert.equal(queue.acknowledge('original'), false); assert.ok(queue.inspect().pendingTimers > 0); }
  else { assert.equal(job.snapshot().status, 'cancelled'); assert.equal(queue.acknowledge('original'), true); assert.equal(clock.pendingCount, 0); }
});

test('真实queue已发布isolated且计时器释放未核实，不能ack删除证据', async t => {
  const clock = new FakeClock(), schedule = clock.scheduleAt.bind(clock);
  /** @type {(()=>void)[]} */ const cleanup = []; let armed = true;
  clock.scheduleAt = (deadline, callback) => {
    const release = schedule(deadline, callback); cleanup.push(release);
    if (!armed) return release; armed = false; return () => { throw new Error('synthetic unresolved timer'); };
  };
  const game = playerApplicationFixture({ clock }), queue = game.bots[0].queue; t.after(async () => { await game.close(); for (const release of cleanup) release(); });
  const job = queue.enqueue({ requestRef: 'unreleased', fingerprint: 'b'.repeat(64), scope: game.bots[0].actionAuthorization, budgetMs: 1000, execute: () => null });
  queue.cancel('unreleased'); assert.equal((await job.done).status, 'isolated'); assert.ok(queue.inspect().pendingTimers > 0);
  assert.equal(queue.acknowledge('unreleased'), false); assert.equal(queue.get('unreleased'), job.snapshot());
});


test('玩家worker绑定明确未接纳后原会话可重试，不缓存失败Promise', async t => {
  const game = playerApplicationFixture({ defaultBot: null });
  const base = workersFor(game)[0], original = base.invoke.bind(base); let opens = 0;
  const worker = { ...base,
    /** @param {string} method @param {any} args @param {{grantRef?:string}} [options] */
    async invoke(method, args, options) {
    if (method === 'player.open' && opens++ === 0) throw new WorkerChannelError('workerCapacity', false);
    return original(method, args, options);
  } };
  const application = createWorkerPlayerApplication({ workers: [worker], allowedBotNames: ['A'], defaultBotName: 'A', maxTimeoutMs: 1000 });
  t.after(async () => { await application.dispose(); await game.close(); });
  await assert.rejects(application.call('get_game_context', { intent: 'survival' }, { requestKey: 'first', signal: new AbortController().signal }),
    error => error instanceof PlayerToolError && error.code === 'sessionUnavailable' && !error.uncertain);
  const result = /** @type {any} */ (await application.call('get_game_context', { intent: 'survival' }, { requestKey: 'second', signal: new AbortController().signal }));
  assert.equal(result.kind, 'result'); assert.equal(opens, 2);
});

test('玩家worker绑定接纳结果未知时先恢复原请求，不重复创建application', async t => {
  const game = playerApplicationFixture({ defaultBot: null });
  const base = workersFor(game)[0], original = base.invoke.bind(base); let opens = 0, inspections = 0;
  /** @type {Record<string,any>|null} */ let openingArgs = null;
  const worker = { ...base,
    /** @param {string} method @param {any} args @param {{grantRef?:string}} [options] */
    async invoke(method, args, options) {
    if (method === 'player.open') {
      opens++; openingArgs = args;
      if (opens === 1) throw new WorkerChannelError('workerRequestTimeout', true, '77');
    }
    if (method === 'request.inspect' && args.requestId === '77') {
      inspections++; await original('player.open', openingArgs, options); return { status: 'done', reply: { ok: true, data: { opened: true } } };
    }
    return original(method, args, options);
  } };
  const application = createWorkerPlayerApplication({ workers: [worker], allowedBotNames: ['A'], defaultBotName: 'A', maxTimeoutMs: 1000 });
  t.after(async () => { await application.dispose(); await game.close(); });
  const result = /** @type {any} */ (await application.call('get_game_context', { intent: 'survival' }, { requestKey: 'recover', signal: new AbortController().signal }));
  assert.equal(result.kind, 'result'); assert.equal(opens, 1); assert.equal(inspections, 1);
});


test('worker玩家边界确认终态后同步释放主进程动作归属，同requestKey可安全复用', async t => {
  const f = await fixture(); t.after(f.close); const roleA = f.roles[0], roleB = f.roles[1];
  const first = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50, timeoutMs: 100, roleRef: roleA.roleRef },
    { requestKey: 'reusable-action-key', signal: new AbortController().signal }));
  for (let i = 0; i < 40; i++) await Promise.resolve();
  f.clock.advanceTo(50); for (let i = 0; i < 80; i++) await Promise.resolve();
  const acknowledged = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: first.operation.ref, acknowledgeTerminal: true, roleRef: roleA.roleRef },
    { requestKey: 'ack-worker-terminal', signal: new AbortController().signal }));
  assert.equal(acknowledged.data.acknowledged, true); assert.equal(acknowledged.data.operation.state, 'completed');
  const second = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 20, timeoutMs: 100, roleRef: roleB.roleRef },
    { requestKey: 'reusable-action-key', signal: new AbortController().signal }));
  assert.equal(second.kind, 'accepted'); assert.notEqual(second.operation.ref, first.operation.ref);
});
