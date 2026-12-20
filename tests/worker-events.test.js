import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createWorkerSupervisor } from '../src/workers/supervisor.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { normalizeConfigurationContract, createWorkerConfigurationContract, createWorkerEnvironment } from '../src/bootstrap/configuration.js';

test('真实父子进程事件订阅绑定既有玩家grant，idle快照不伪造游戏ready', { timeout: 20000 }, async t => {
  const clock = createMonotonicClock(), supervisor = createWorkerSupervisor({ clock, environment: process.env, maxBots: 2, startupTimeoutMs: 15000, shutdownTimeoutMs: 5000 });
  t.after(async () => { await supervisor.dispose(); clock.dispose(); });
  const config = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'EventOnly' }] }, process.cwd());
  const worker = await supervisor.start(createWorkerConfigurationContract(config, 'A')), grantRef = randomUUID(), subscriptionRef = randomUUID();
  await worker.invoke('player.open', { applicationRef: grantRef });
  const value = await worker.invoke('events.open', { subscriptionRef, cursor: null }, { grantRef });
  assert.equal(value.status, 'snapshot'); assert.equal(value.snapshot.roles[0].ready, false); assert.equal(value.snapshot.roles[0].state, 'idle');
  assert.equal((await worker.invoke('bot.inspect', {})).connections, 0);
  assert.deepEqual(await worker.invoke('events.close', { subscriptionRef }, { grantRef }), { closed: true });
});

import { createWorkerPlayerApplication } from '../src/application/workerPlayer.js';
import { createWebAuthorization } from '../src/management/webAuthorization.js';
import { createAuthorizedPlayerEvents } from '../src/management/playerEvents.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createServer } from 'node:net';
import { fork } from 'node:child_process';
import { workerGeneration } from '../src/contracts/worker-channel.js';

/** @param {import('node:test').TestContext} t @param {any} [minecraft] */
async function firstWorker(t, minecraft) {
  const clock = createMonotonicClock(), supervisor = createWorkerSupervisor({ clock, environment: process.env, maxBots: 2, startupTimeoutMs: 15000, shutdownTimeoutMs: 5000 });
  t.after(async () => { await supervisor.dispose(); clock.dispose(); });
  const config = normalizeConfigurationContract({ schemaVersion: 1, ...(minecraft ? { minecraft } : {}), bots: [{ name: 'A', username: 'EventOnlyA' }, { name: 'B', username: 'EventOnlyB' }] }, process.cwd());
  const a = await supervisor.start(createWorkerConfigurationContract(config, 'A'));
  return { a, config, supervisor };
}
/** @param {import('node:test').TestContext} t @param {any} [minecraft] */
async function fixture(t,minecraft) {
  const first=await firstWorker(t,minecraft);
  const b=await first.supervisor.start(createWorkerConfigurationContract(first.config,'B'));
  return {...first,b};
}
/** @param {()=>Promise<boolean>} predicate */
async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!(await predicate())) { if (Date.now() > deadline) throw Error('worker cleanup not reached'); await new Promise(resolve => setTimeout(resolve, 5)); }
}

test('私有订阅拒绝跨grant/Bot、未知字段、重复打开和并发读；取消/超时释放真实订阅', { timeout: 20000 }, async t => {
  const { a, b } = await fixture(t), grantRef = randomUUID(), other = randomUUID(), subscriptionRef = randomUUID();
  await a.invoke('player.open', { applicationRef: grantRef }); await a.invoke('player.open', { applicationRef: other });
  await a.invoke('events.open', { subscriptionRef, cursor: null }, { grantRef });
  await assert.rejects(a.invoke('events.open', { subscriptionRef, cursor: null }, { grantRef }), { code: 'conflict' });
  await assert.rejects(a.invoke('events.next', { subscriptionRef }, { grantRef: other }), { code: 'forbidden' });
  await assert.rejects(b.invoke('events.next', { subscriptionRef }, { grantRef }), { code: 'workerRequestRejected' });
  await assert.rejects(a.invoke('events.next', { subscriptionRef, botName: 'B' }, { grantRef }), { code: 'workerRequestRejected' });
  const abort = new AbortController(), pending = a.invoke('events.next', { subscriptionRef }, { grantRef, signal: abort.signal }); const cancelled = assert.rejects(pending, { code: 'cancelled' });
  await until(async () => (await a.invoke('bot.inspect', {})).channel.pendingReads === 1);
  await assert.rejects(a.invoke('events.next', { subscriptionRef }, { grantRef }), { code: 'concurrentRead' });
  abort.abort(); await cancelled;
  await until(async () => (await a.invoke('bot.inspect', {})).channel.subscriptions === 0);
  await a.invoke('events.open', { subscriptionRef, cursor: null }, { grantRef });
  await assert.rejects(a.invoke('events.next', { subscriptionRef }, { grantRef, timeoutMs: 30 }), { code: 'workerRequestTimeout' });
  await until(async () => (await a.invoke('bot.inspect', {})).channel.subscriptions === 0);
  assert.equal((await a.invoke('bot.inspect', {})).channel.pendingReads, 0);
  assert.equal((await a.invoke('bot.inspect', {})).connections, 0);
});

test('worker应用桥保持角色引用、游标续接和应用隔离；退出使等待消费者收敛', { timeout: 20000 }, async t => {
  const { a, b } = await fixture(t);
  const app = createWorkerPlayerApplication({ workers: [a, b], allowedBotNames: ['A'], defaultBotName: 'A' }); t.after(app.dispose);
  const roles = /** @type {any} */ (await app.call('get_game_context', { intent: 'roles' }, { requestKey: 'roles', signal: new AbortController().signal }));
  const opened = await app.asyncEvents.open({ botNames: ['A'] }); assert.equal(opened.snapshot.roles[0].roleRef, roles.data.roles[0].roleRef); assert.equal(opened.snapshot.roles[0].ready, false);
  const read = opened.subscription?.next(); const rejected = assert.rejects(read ?? Promise.resolve());
  await a.dispose(); await rejected;
  assert.equal(a.inspect().pendingRequests, 0); assert.equal(a.inspect().pendingTimers, 0);
  assert.equal((await app.dispose()).status, 'closed'); assert.equal(b.inspect().exited, false);
});

test('异步open交付复核撤权/到期/手动dispose均回收真实worker订阅，不靠包装集合掩盖', { timeout: 25000 }, async t => {
  const { a } = await firstWorker(t);
  for (const mode of ['revoke', 'expiry', 'dispose']) {
    const app = createWorkerPlayerApplication({ workers: [a], allowedBotNames: ['A'], defaultBotName: 'A' });
    const clock = new FakeClock(), authorization = createWebAuthorization({ clock, knownBotNames: ['A'], mode: 'bearer', localPrincipal: null,
      principals: [{ name: 'p', roles: ['player'], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:SYNTHETIC' } }], bearerCredentials: [{ principalName: 'p', secret: 'x'.repeat(32) }], sessionTtlMs: 120000, idleTimeoutMs: 60000 });
    const identity = authorization.exchangeBearer('x'.repeat(32)).identity;
    /** @type {()=>void} */ let hook = () => {};
    const wrapped = { ...app, asyncEvents: { async open(/** @type {any} */ options) { const result = await app.asyncEvents.open(options); hook(); return result; } } };
    const owner = createAuthorizedPlayerEvents({ application: wrapped, authorization, identity });
    hook = () => { if (mode === 'revoke') authorization.revokePrincipal('p'); else if (mode === 'expiry') clock.advanceTo(60000, { deferCallbacks: true }); else owner.dispose(); };
    await assert.rejects(owner.openAsync({ botNames: ['A'] }), error => ['unauthorized', 'closed'].includes(/** @type {any} */ (error).code));
    await until(async () => (await a.invoke('bot.inspect', {})).channel.subscriptions === 0);
    assert.equal((await a.invoke('bot.inspect', {})).channel.pendingReads, 0);
    owner.dispose(); await authorization.dispose(); assert.equal((await app.dispose()).status, 'closed');
    assert.equal((await a.invoke('bot.inspect', {})).channel.applications, 0);
  }
});

test('真实子进程生命周期事件经过同一application游标桥；仅合成本机TCP、不产生ready', { timeout: 20000 }, async t => {
  /** @type {Set<import('node:net').Socket>} */ const sockets = new Set();
  const peer = createServer(socket => { sockets.add(socket); socket.on('data', () => {}); socket.once('close', () => sockets.delete(socket)); });
  await new Promise(/** @param {(value?:void)=>void} resolve */ resolve => peer.listen(0, '127.0.0.1', resolve));
  const address = peer.address(); assert.ok(address && typeof address === 'object');
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => peer.close(resolve)); });
  const { a } = await firstWorker(t, { host: '127.0.0.1', port: address.port });
  const app = createWorkerPlayerApplication({ workers: [a], allowedBotNames: ['A'], defaultBotName: 'A' }); t.after(app.dispose);
  const opened = await app.asyncEvents.open({ botNames: ['A'] });
  const read = opened.subscription?.next(); await a.invoke('bot.connect', {}); const event = (await read)?.value;
  assert.equal(event.type, 'BOT_LIFECYCLE'); assert.equal(event.data.phase, 'connecting'); assert.equal(event.data.role.roleRef, opened.snapshot.roles[0].roleRef);
  opened.subscription?.close(); await a.invoke('bot.disconnect', {});
  const resumed = await app.asyncEvents.open({ botNames: ['A'], cursor: event.cursor }); assert.equal(resumed.status, 'resumed');
  const closing = (await resumed.subscription?.next())?.value; assert.equal(closing.data.phase, 'closing'); resumed.subscription?.close();
  await until(async () => (await a.invoke('bot.inspect', {})).connections === 0);
  assert.notEqual((await a.invoke('bot.inspect', {})).session.state, 'ready');
});

test('父IPC实际断连时关闭长轮询、订阅及Bot，子进程自行退出', { timeout: 20000 }, async t => {
  const configuration = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'ParentGone' }] }, process.cwd());
  const child = fork(new URL('../src/bootstrap/worker.js', import.meta.url), [], { execPath: process.execPath, execArgv: [], env: createWorkerEnvironment(process.env,process.platform), stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  /** @type {any[]} */ const received = []; child.on('message', value => received.push(value));
  const workerRef = randomUUID(), hostRef = randomUUID(), grantRef = randomUUID(), subscriptionRef = randomUUID();
  child.send({ kind: 'initialize', workerRef, hostRef, botName: 'A', configuration: createWorkerConfigurationContract(configuration, 'A') });
  await until(async () => received.some(value => value.kind === 'ready'));
  const state = received.find(value => value.kind === 'ready').state; assert.equal(state.session.state, 'idle'); assert.equal(state.connections, 0);
  let seq = 0;
  const invoke = async (/** @type {string} */ method, /** @type {any} */ args, grant = hostRef) => { const id = String(++seq); child.send({ kind: 'request', workerRef, botName: 'A', id, generation: workerGeneration(state), grantRef: grant, method, args, deadlineNanos: (process.hrtime.bigint() + 10000000000n).toString() }); await until(async () => received.some(value => value.id === id)); const reply = received.find(value => value.id === id); assert.equal(reply.ok, true); return reply.data; };
  await invoke('player.open', { applicationRef: grantRef }); await invoke('events.open', { subscriptionRef, cursor: null }, grantRef);
  const id = String(++seq); child.send({ kind: 'request', workerRef, botName: 'A', id, generation: workerGeneration(state), grantRef, method: 'events.next', args: { subscriptionRef }, deadlineNanos: (process.hrtime.bigint() + 10000000000n).toString() });
  await until(async () => (await invoke('bot.inspect', {})).channel.pendingReads === 1);
  child.disconnect(); const result = /** @type {any} */ (await exited); assert.equal(result.code, 0); assert.equal(result.signal, null);
});

test('长轮询空响应也复核身份到期：即使到期回调延迟，不能无限保留旧授权', { timeout: 20000 }, async t => {
  const { a } = await firstWorker(t), app = createWorkerPlayerApplication({ workers: [a], allowedBotNames: ['A'], defaultBotName: 'A' }); t.after(app.dispose);
  const clock = new FakeClock(), authorization = createWebAuthorization({ clock, knownBotNames: ['A'], mode: 'bearer', localPrincipal: null,
    principals: [{ name: 'p', roles: ['player'], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:SYNTHETIC' } }], bearerCredentials: [{ principalName: 'p', secret: 'p'.repeat(32) }], sessionTtlMs: 120000, idleTimeoutMs: 60000 }); t.after(authorization.dispose);
  const owner = createAuthorizedPlayerEvents({ application: app, authorization, identity: authorization.exchangeBearer('p'.repeat(32)).identity }); t.after(owner.dispose);
  const opened = await owner.openAsync({ botNames: ['A'] }), next = opened.subscription?.next(); const rejected = assert.rejects(next ?? Promise.resolve(), { code: 'unauthorized' });
  await until(async () => (await a.invoke('bot.inspect', {})).channel.pendingReads === 1);
  clock.advanceTo(60000, { deferCallbacks: true }); await rejected;
  await until(async () => (await a.invoke('bot.inspect', {})).channel.subscriptions === 0);
  assert.equal((await a.invoke('bot.inspect', {})).channel.pendingReads, 0); assert.equal((await a.invoke('bot.inspect', {})).connections, 0);
});
