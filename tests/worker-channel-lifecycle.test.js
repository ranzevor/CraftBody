import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createWorkerSupervisor } from '../src/workers/supervisor.js';
import { WorkerChannelError } from '../src/contracts/worker-channel.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';

function fixture() {
  const base = createMonotonicClock();
  let offset = 0, broken = false, lastDeadline = 0, loseHandle = false;
  /** @type {((deadline:number,callback:()=>void)=>void)|null} */ let injection = null;
  /** @type {(()=>void)|null} */ let readHook = null;
  /** @type {(()=>void)|null} */ let cancelHook = null;
  const clock = { ...base,
    nowMonoMs() { const hook = readHook; readHook = null; hook?.(); if (broken) throw new Error('synthetic clock unavailable'); return base.nowMonoMs() + offset; },
    /** @param {number} deadline @param {()=>void} callback */
    scheduleAt(deadline, callback) {
      lastDeadline = deadline; const cancel = base.scheduleAt(deadline - offset, callback);
      injection?.(deadline, callback);
      if (loseHandle) { loseHandle = false; return /** @type {()=>void} */ (/** @type {unknown} */ (undefined)); }
      return () => { cancel(); const hook = cancelHook; cancelHook = null; hook?.(); };
    }
  };
  const owner = createWorkerSupervisor({ clock, environment: process.env, maxBots: 1, startupTimeoutMs: 15000, shutdownTimeoutMs: 2000 });
  /** @param {any} [minecraft] */
  function projection(minecraft) {
    const configuration = normalizeConfigurationContract({ schemaVersion: 1, ...(minecraft ? { minecraft } : {}), bots: [{ name: 'A', username: 'CraftBody_A' }], scheduler: { cleanupTimeoutMs: 1000 } }, process.cwd());
    return createWorkerConfigurationContract(configuration, 'A');
  }
  return { owner, projection, shiftTo: (/** @type {number} */ value) => { offset = value - base.nowMonoMs(); },
    onRead: (/** @type {()=>void} */ hook) => { readHook = hook; }, onCancel: (/** @type {()=>void} */ hook) => { cancelHook = hook; },
    loseNextHandle: () => { loseHandle = true; },
    get lastDeadline() { return lastDeadline; }, failClock: () => { broken = true; },
    inject: (/** @type {typeof injection} */ callback) => { injection = callback; },
    close: async () => { broken = false; injection = null; await owner.dispose(); base.dispose(); } };
}
async function peer() {
  /** @type {Set<import('node:net').Socket>} */ const sockets = new Set();
  const server = createServer(socket => { sockets.add(socket); socket.on('data', () => {}); socket.once('close', () => sockets.delete(socket)); });
  await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  return { minecraft: { host: '127.0.0.1', port: address.port }, sockets,
    close: async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } };
}
/** @param {()=>boolean} predicate */
async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error('实际worker条件未到达。'); await new Promise(resolve => setTimeout(resolve, 5)); }
}

for (const fire of [false, true]) test('实际worker安装计时器跨过请求期限后不得发送，含同步到期回调 ' + fire, { timeout: 15000 }, async t => {
  const f = fixture(), server = await peer(); t.after(server.close); t.after(f.close);
  const worker = await f.owner.start(f.projection(server.minecraft));
  f.inject((deadline, callback) => { f.inject(null); f.shiftTo(deadline); if (fire) callback(); });
  const outcome = await worker.invoke('bot.connect', {}, { timeoutMs: 1000 }).then(value => ({ rejected: false, value }), error => ({ rejected: true, error }));
  const actual = await worker.invoke('bot.inspect', {});
  if (actual.connections > 0) await until(() => server.sockets.size > 0);
  assert.deepEqual({ rejected: outcome.rejected, connections: actual.connections, acceptedSockets: server.sockets.size }, { rejected: true, connections: 0, acceptedSockets: 0 });
});

test('实际worker回复晚于首期限时返回可读恢复引用，不能发布迟到成功', { timeout: 15000 }, async t => {
  const f = fixture(); t.after(f.close); const worker = await f.owner.start(f.projection());
  const pending = worker.invoke('bot.inspect', {}, { timeoutMs: 1000 }); f.shiftTo(f.lastDeadline);
  const result = await pending.then(value => ({ ok: true, value, error: null }), error => ({ ok: false, value: null, error }));
  assert.equal(result.ok, false); assert.ok(result.error instanceof WorkerChannelError); assert.equal(result.error.uncertain, true); assert.ok(result.error.requestRef !== null); assert.match(result.error.requestRef, /^[1-9][0-9]*$/);
  const recovered = await worker.invoke('request.inspect', { requestId: result.error.requestRef });
  assert.equal(recovered.status, 'done'); assert.equal(recovered.reply.data.session.state, 'idle');
});

test('实际worker晚ready不能越过启动首期限', { timeout: 20000 }, async t => {
  const f = fixture(); t.after(f.close);
  const pending = f.owner.start(f.projection()); f.shiftTo(f.lastDeadline);
  await assert.rejects(pending, error => error instanceof WorkerChannelError && error.code === 'workerStartupTimeout');
  assert.equal(f.owner.inspect().active, 0);
});

test('实际worker晚退出不能因定时器尚未回调被记为按期关闭', { timeout: 15000 }, async t => {
  const f = fixture(); t.after(f.close); const worker = await f.owner.start(f.projection());
  const pending = worker.dispose(); f.shiftTo(f.lastDeadline);
  const result = await pending; assert.equal(result.status, 'timeout'); assert.equal(result.exited, true); assert.equal(result.forced, false);
});

test('持续throw时钟在fork前拒绝，不能留下等待初始化的实际子进程', { timeout: 15000 }, async t => {
  const f = fixture(); t.after(f.close); f.failClock();
  await assert.rejects(f.owner.start(f.projection()));
  assert.equal(f.owner.inspect().active, 0);
});

test('实际worker重复dispose先返回原Promise，不再次读取故障时钟', { timeout: 15000 }, async t => {
  const f = fixture(); t.after(f.close); const worker = await f.owner.start(f.projection()), pending = worker.dispose();
  f.failClock(); let again;
  assert.doesNotThrow(() => { again = worker.dispose(); }); assert.equal(again, pending);
  await pending;
});

test('同一实际worker并发open/close不能重新开放已关闭应用', { timeout: 15000 }, async t => {
  const f = fixture(); t.after(f.close); const worker = await f.owner.start(f.projection());
  for (let i = 0; i < 8; i++) {
    const ref = randomUUID(), opened = worker.invoke('player.open', { applicationRef: ref }), closed = worker.invoke('player.close', { applicationRef: ref });
    const result = await Promise.allSettled([opened, closed]); assert.equal(result[1].status, 'fulfilled');
    await assert.rejects(worker.invoke('player.call', { name: 'get_game_context', arguments: { intent: 'roles' }, requestKey: 'closed-' + i }, { grantRef: ref }), error => error instanceof WorkerChannelError);
  }
});

test('实际worker相同应用并发open至多成功一次', { timeout: 15000 }, async t => {
  const f = fixture(); t.after(f.close); const worker = await f.owner.start(f.projection()), ref = randomUUID();
  const result = await Promise.allSettled(Array.from({ length: 16 }, () => worker.invoke('player.open', { applicationRef: ref })));
  assert.equal(result.filter(value => value.status === 'fulfilled').length, 1);
});

test('应用复开后不能读取原应用缓存，恢复按实例代次隔离', { timeout: 15000 }, async t => {
  const f = fixture(); t.after(f.close); const worker = await f.owner.start(f.projection()), ref = randomUUID();
  await worker.invoke('player.open', { applicationRef: ref });
  const previous = await worker.invoke('player.call', { name: 'get_game_context', arguments: { intent: 'roles' }, requestKey: 'old' }, { grantRef: ref });
  await worker.invoke('player.close', { applicationRef: ref }); await worker.invoke('player.open', { applicationRef: ref });
  const current = await worker.invoke('player.call', { name: 'get_game_context', arguments: { intent: 'roles' }, requestKey: 'new' }, { grantRef: ref });
  assert.notEqual(previous.data.roles[0].roleRef, current.data.roles[0].roleRef);
  // Private IPC sequence 2 is known in this controlled protocol scenario; this is an application-incarnation test.
  const recovered = await worker.invoke('request.inspect', { requestId: '2' }, { grantRef: ref });
  assert.equal(recovered.status, 'missing'); assert.equal(recovered.admission, 'unknown');
});

test('从未发送的序号不能被恢复接口声称已经接纳', { timeout: 15000 }, async t => {
  const f = fixture(); t.after(f.close); const worker = await f.owner.start(f.projection());
  assert.throws(() => worker.invoke('bot.inspect', { oversized: 'x'.repeat(262145) }));
  assert.deepEqual(await worker.invoke('request.inspect', { requestId: '1' }), { status: 'missing', admission: 'unknown' });
});

test('真实connect与立即dispose并发时收尾不受游戏代次变化阻挡', { timeout: 15000 }, async t => {
  const f = fixture(), server = await peer(); t.after(server.close); t.after(f.close);
  const worker = await f.owner.start(f.projection(server.minecraft)), connecting = worker.invoke('bot.connect', {}), closing = worker.dispose();
  await Promise.allSettled([connecting]); assert.equal((await closing).status, 'closed');
  assert.equal(worker.inspect().exited, true); await until(() => server.sockets.size === 0);
});

test('真实connect与撤销应用并发时旧授权仍被撤销', { timeout: 15000 }, async t => {
  const f = fixture(), server = await peer(); t.after(server.close); t.after(f.close);
  const worker = await f.owner.start(f.projection(server.minecraft)), ref = randomUUID();
  await worker.invoke('player.open', { applicationRef: ref });
  const connecting = worker.invoke('bot.connect', {}), closing = worker.invoke('player.close', { applicationRef: ref });
  await Promise.allSettled([connecting]); assert.equal((await closing).closed, true);
  await assert.rejects(worker.invoke('player.call', { name: 'get_game_context', arguments: { intent: 'roles' }, requestKey: 'revoked' }, { grantRef: ref }));
});

for (const at of ['read', 'cancel']) test('实际worker首次dispose在' + at + '重入前撤销新调用资格', { timeout: 15000 }, async t => {
  const f = fixture(), server = await peer(); t.after(server.close); t.after(f.close);
  const worker = await f.owner.start(f.projection(server.minecraft));
  /** @type {Promise<unknown>|null} */ let reentered = null;
  const attempt = () => { reentered = worker.invoke('bot.connect', {}).catch(error => error); };
  /** @type {Promise<unknown>|null} */ let pending = null;
  if (at === 'read') f.onRead(attempt);
  else { pending = worker.invoke('bot.inspect', {}).catch(error => error); f.onCancel(attempt); }
  const closed = await worker.dispose(); if (pending) await pending;
  assert.ok(reentered); const actual = await /** @type {Promise<unknown>} */ (/** @type {unknown} */ (reentered)); assert.ok(actual instanceof WorkerChannelError); assert.equal(actual.uncertain, false);
  assert.equal(closed.status, 'closed'); assert.equal(worker.inspect().state.session.epoch, 0); assert.equal(closed.pendingRequests, 0); assert.equal(closed.pendingTimers, 0);
});

test('实际worker的ClockPort缺少取消句柄时必须失败并保留未释放计时器', { timeout: 15000 }, async t => {
  const f = fixture(); t.after(f.close); const worker = await f.owner.start(f.projection());
  f.loseNextHandle();
  const result = await worker.invoke('bot.inspect', {}).then(value => ({ ok: true, value }), error => ({ ok: false, error }));
  assert.equal(result.ok, false);
  const closed = await worker.dispose(); assert.notEqual(closed.status, 'closed'); assert.equal(closed.exited, true); assert.ok(closed.pendingTimers > 0);
});
