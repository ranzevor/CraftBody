import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createWorkerSupervisor } from '../src/workers/supervisor.js';
import { WorkerChannelError, workerChannelLimits } from '../src/contracts/worker-channel.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';

/** @param {string} name @param {any} [minecraft] */
function projection(name, minecraft) {
  const config = normalizeConfigurationContract({ schemaVersion: 1, ...(minecraft ? { minecraft } : {}),
    bots: [{ name, username: 'CraftBody_' + name }], scheduler: { cleanupTimeoutMs: 1000 }
  }, process.cwd());
  return createWorkerConfigurationContract(config, name);
}
/** @param {number} [maxBots] */
function supervisor(maxBots = 2) {
  const clock = createMonotonicClock();
  const supervisor = createWorkerSupervisor({ clock, environment: { ...process.env, NODE_OPTIONS: '--not-a-valid-node-option', CRAFTBODY_PARENT_SECRET: 'synthetic-parent-only' },
    maxBots, startupTimeoutMs: 15000, shutdownTimeoutMs: 5000 });
  return { ...supervisor, close: async () => { const results = await supervisor.dispose(); clock.dispose(); return results; } };
}
/** @param {()=>boolean} predicate */
async function until(predicate) {
  const deadline = Date.now() + 7000;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error('实际worker/Socket未在期限内到达条件。'); await new Promise(resolve => setTimeout(resolve, 5)); }
}
async function peer() {
  /** @type {Set<import('node:net').Socket>} */ const sockets = new Set();
  /** @type {Buffer[]} */ const inputs = [];
  const server = createServer(socket => {
    sockets.add(socket); const index = inputs.length; inputs.push(Buffer.alloc(0));
    socket.on('data', bytes => { inputs[index] = Buffer.concat([inputs[index], bytes]); assert.ok(inputs[index].length <= 4096); });
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  return { minecraft: { host: '127.0.0.1', port: address.port }, sockets, inputs,
    close: async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } };
}

test('真实worker分别持有Bot/应用，最小环境不继承NODE_OPTIONS与凭据，跨Bot授权拒绝', { timeout: 25000 }, async t => {
  const owner = supervisor(); t.after(owner.close);
  const a = await owner.start(projection('A')), b = await owner.start(projection('B'));
  assert.ok(a.inspect().pid && b.inspect().pid); assert.notEqual(a.inspect().pid, b.inspect().pid); assert.notEqual(a.inspect().pid, process.pid);
  const first = await a.invoke('bot.inspect', {});
  assert.equal(first.runtime.node, 'v22.15.0');
  assert.equal(first.runtime.environmentKeys.includes('NODE_OPTIONS'), false); assert.equal(first.runtime.environmentKeys.includes('CRAFTBODY_PARENT_SECRET'), false);
  assert.equal(first.connections, 0); assert.equal(first.session.state, 'idle');
  const grantA = randomUUID(), grantB = randomUUID();
  await a.invoke('player.open', { applicationRef: grantA }); await b.invoke('player.open', { applicationRef: grantB });
  const call = { name: 'get_game_context', arguments: { intent: 'roles' }, requestKey: 'roles' };
  const rolesA = await a.invoke('player.call', call, { grantRef: grantA }), rolesB = await b.invoke('player.call', call, { grantRef: grantB });
  assert.deepEqual(rolesA.data.roles.map(/** @param {any} role */ role => role.name), ['A']);
  assert.deepEqual(rolesB.data.roles.map(/** @param {any} role */ role => role.name), ['B']);
  await assert.rejects(b.invoke('player.call', call, { grantRef: grantA }), error => error instanceof WorkerChannelError && error.code === 'workerRequestRejected');
  await assert.rejects(a.invoke('bot.connect', {}, { grantRef: grantA }), error => error instanceof WorkerChannelError && error.code === 'workerRequestRejected');
  const context = await a.invoke('player.call', { name: 'get_game_context', arguments: { intent: 'player' }, requestKey: 'player' }, { grantRef: grantA });
  assert.equal(context.data.player, null);
  assert.equal((await a.invoke('bot.inspect', {})).connections, 0);
  await a.invoke('player.close', { applicationRef: grantA });
  await assert.rejects(a.invoke('player.call', call, { grantRef: grantA }), error => error instanceof WorkerChannelError);
  const closedA = a.dispose(); assert.equal(a.dispose(), closedA);
  assert.deepEqual(await closedA, { status: 'closed', exited: true, forced: false, exitCode: 0, signal: null, pendingRequests: 0, pendingTimers: 0 });
  assert.equal((await b.invoke('bot.inspect', {})).session.state, 'idle');
});

test('真实worker两条静默TCP连接分别握手，重复连接不增Socket，关闭一个不终止另一个', { timeout: 25000 }, async t => {
  const server = await peer(), owner = supervisor(); t.after(server.close); t.after(owner.close);
  const a = await owner.start(projection('A', server.minecraft)), b = await owner.start(projection('B', server.minecraft));
  assert.equal((await a.invoke('bot.connect', {})).status, 'accepted'); await until(() => server.inputs.length === 1 && server.inputs[0].includes(Buffer.from('CraftBody_A')));
  assert.equal((await a.invoke('bot.connect', {})).status, 'accepted');
  assert.equal((await b.invoke('bot.connect', {})).status, 'accepted'); await until(() => server.inputs.length === 2 && server.inputs[1].includes(Buffer.from('CraftBody_B')));
  assert.equal(server.sockets.size, 2); assert.equal(server.inputs.length, 2);
  for (const bytes of server.inputs) assert.equal(bytes.subarray(1, 4).toString('hex'), '00ff05');
  assert.equal((await a.dispose()).status, 'closed'); await until(() => server.sockets.size === 1);
  assert.equal((await b.invoke('bot.inspect', {})).connections, 1);
  assert.equal((await b.dispose()).status, 'closed'); await until(() => server.sockets.size === 0);
});

test('真实子进程崩溃按退出事实失败，另一Bot仍可读；新进程不能复用旧授权', { timeout: 25000 }, async t => {
  const owner = supervisor(); t.after(owner.close);
  const a = await owner.start(projection('A')), b = await owner.start(projection('B')), oldGrant = randomUUID();
  await a.invoke('player.open', { applicationRef: oldGrant });
  const pid = a.inspect().pid; assert.ok(pid && pid !== process.pid); process.kill(pid, 'SIGKILL');
  const died = await a.done; assert.equal(died.exited, true); assert.equal(died.status, 'failed'); assert.equal(died.forced, false);
  await assert.rejects(a.invoke('bot.inspect', {}), error => error instanceof WorkerChannelError);
  assert.equal((await b.invoke('bot.inspect', {})).session.state, 'idle');
  const next = await owner.start(projection('A')); assert.notEqual(next.workerRef, a.workerRef);
  await assert.rejects(next.invoke('player.call', { name: 'get_game_context', arguments: { intent: 'roles' }, requestKey: 'foreign' }, { grantRef: oldGrant }), error => error instanceof WorkerChannelError);
});

test('worker启动前取消、数量/重名上限和非法单Bot投影均不遗留进程', { timeout: 25000 }, async t => {
  const owner = supervisor(1); t.after(owner.close);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(owner.start(projection('A'), { signal: abort.signal }), error => error instanceof WorkerChannelError && error.code === 'cancelled');
  assert.equal(owner.inspect().active, 0);
  const a = await owner.start(projection('A'));
  await assert.rejects(owner.start(projection('A')), error => error instanceof WorkerChannelError && error.code === 'workerCapacity');
  await assert.rejects(owner.start(projection('B')), error => error instanceof WorkerChannelError && error.code === 'workerCapacity');
  assert.equal(owner.inspect().active, 1); await a.dispose();
  await assert.rejects(owner.start({ ...projection('A'), authorization: { principals: [] } }), error => error instanceof WorkerChannelError);
  assert.equal(owner.inspect().active, 0);
});

test('真实IPC保留预算计入请求体；记录淘汰只报告缺失与未知接纳，不暗示未执行', { timeout: 30000 }, async t => {
  const owner = supervisor(1); t.after(owner.close); const a = await owner.start(projection('A')), grant = randomUUID();
  await a.invoke('bot.inspect', {}); await a.invoke('player.open', { applicationRef: grant });
  for (let i = 0; i < 50; i++) await assert.rejects(a.invoke('player.call', {
    name: 'get_game_context', arguments: { intent: 'player', extra: 'x'.repeat(200000) }, requestKey: 'invalid-' + i
  }, { grantRef: grant }), error => error instanceof WorkerChannelError && error.code === 'invalidParameters');
  const actual = await a.invoke('bot.inspect', {});
  assert.ok(actual.channel.retainedBytes <= workerChannelLimits.retainedBytes);
  assert.ok(actual.channel.retainedRequests <= workerChannelLimits.retained);
  const recovery = await a.invoke('request.inspect', { requestId: '1' });
  assert.deepEqual(recovery, { status: 'missing', admission: 'unknown' });
  assert.equal(actual.connections, 0);
});

test('worker关闭首期限已过时不把kill当退出确认，迟到退出不改写原结果', { timeout: 15000 }, async t => {
  const owner = supervisor(1); t.after(owner.close); const a = await owner.start(projection('A'));
  const closing = a.dispose(0), result = await closing;
  assert.equal(a.dispose(), closing); assert.equal(result.status, 'timeout'); assert.equal(result.forced, true); assert.equal(result.exited, false);
  await until(() => a.inspect().exited);
  assert.equal(owner.inspect().active, 0); assert.equal((await a.done).exited, false);
});
