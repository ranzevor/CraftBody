import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { PassThrough, Writable } from 'node:stream';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { createWorkerSupervisor } from '../src/workers/supervisor.js';
import { createWorkerPlayerApplication } from '../src/application/workerPlayer.js';
import { WorkerChannelError } from '../src/contracts/worker-channel.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';

function fixture() {
  const clock = createMonotonicClock(), supervisor = createWorkerSupervisor({ clock, environment: process.env, maxBots: 2, startupTimeoutMs: 15000, shutdownTimeoutMs: 5000 });
  /** @param {string} name @param {any} [minecraft] */
  function projection(name, minecraft) {
    const config = normalizeConfigurationContract({ schemaVersion: 1, ...(minecraft ? { minecraft } : {}), bots: [{ name, username: 'CraftBody_' + name }], scheduler: { cleanupTimeoutMs: 1000 } }, process.cwd());
    return createWorkerConfigurationContract(config, name);
  }
  return { clock, supervisor, projection, close: async () => { await supervisor.dispose(); clock.dispose(); } };
}
test('实际worker玩家路由在一个子进程退出后仍列出健康角色和合规失效状态', { timeout: 20000 }, async t => {
  const f = fixture(); t.after(f.close);
  const a = await f.supervisor.start(f.projection('A')), b = await f.supervisor.start(f.projection('B'));
  const application = createWorkerPlayerApplication({ workers: [a, b], allowedBotNames: ['A', 'B'], defaultBotName: null }); t.after(application.dispose);
  const first = /** @type {any} */ (await application.call('get_game_context', { intent: 'roles' }, { requestKey: 'before', signal: new AbortController().signal }));
  assert.equal(first.data.roles.length, 2); const pid = a.inspect().pid; assert.ok(pid && pid !== process.pid); process.kill(pid, 'SIGKILL'); await a.done;
  const current = /** @type {any} */ (await application.call('get_game_context', { intent: 'roles' }, { requestKey: 'after', signal: new AbortController().signal }));
  assert.equal(current.data.roles.find(/** @param {any} row */ row => row.name === 'A').ready, false);
  assert.equal(current.data.roles.find(/** @param {any} row */ row => row.name === 'B').state, 'idle');
});

test('实际worker自身未知错误也携可恢复引用，不能只支持host超时', { timeout: 20000 }, async t => {
  const f = fixture(); t.after(f.close); const worker = await f.supervisor.start(f.projection('A'));
  await worker.invoke('bot.inspect', {});
  /** @type {WorkerChannelError|null} */ let unknown = null;
  for (let id = 2; id <= 32; id++) {
    try { await worker.invoke('request.inspect', { requestId: String(id - 1) }); }
    catch (error) { assert.ok(error instanceof WorkerChannelError); unknown = error; break; }
  }
  assert.ok(unknown); assert.equal(unknown.code, 'workerResponseCapacity'); assert.equal(unknown.uncertain, true); assert.ok(unknown.requestRef);
  const recovered = await worker.invoke('request.inspect', { requestId: unknown.requestRef });
  assert.equal(recovered.status, 'done'); assert.equal(recovered.reply.ok, false); assert.equal(recovered.reply.error.code, 'workerResponseCapacity');
});

test('实际父/子进程单调纳秒位于同一观测区间，IPC期限不依赖墙钟', { timeout: 15000 }, async t => {
  const f = fixture(); t.after(f.close); const worker = await f.supervisor.start(f.projection('A'));
  const before = process.hrtime.bigint(), observed = await worker.invoke('bot.inspect', {}), after = process.hrtime.bigint();
  const instant = BigInt(observed.runtime.monotonicNanos); assert.ok(instant >= before && instant <= after);
});

async function connectionPeer() {
  /** @type {Set<import('node:net').Socket>} */ const sockets = new Set();
  let accepted = 0;
  const server = createServer(socket => { accepted++; sockets.add(socket); socket.on('data', () => {}); socket.once('close', () => sockets.delete(socket)); });
  await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  return { minecraft: { host: '127.0.0.1', port: address.port }, get accepted() { return accepted; },
    close: async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } };
}
/** @param {()=>boolean} predicate */
async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error('实际MCP/Socket条件未到达。'); await new Promise(resolve => setTimeout(resolve, 5)); }
}

for (const phase of ['expired', 'opening']) test('实际worker路由保留调用方接纳期限 ' + phase, { timeout: 20000 }, async t => {
  const f = fixture(), server = await connectionPeer();
  /** @type {ReturnType<typeof createWorkerPlayerApplication>|undefined} */ let application;
  // 子进程创建失败时，已监听的回环端口也必须随本次用例关闭。
  t.after(async () => {
    try { await application?.dispose(); }
    finally { try { await f.close(); } finally { await server.close(); } }
  });
  const worker = await f.supervisor.start(f.projection('A', server.minecraft));
  application = createWorkerPlayerApplication({ workers: [worker], allowedBotNames: ['A'], defaultBotName: 'A' });
  const request = { requestKey: 'deadline', signal: new AbortController().signal, deadlineNanos: process.hrtime.bigint() + (phase === 'expired' ? -1n : 5000000n) };
  const pending = application.call('control_session', { intent: 'connect' }, request);
  if (phase === 'opening') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  const outcome = await pending.then(value => ({ rejected: false, value }), error => ({ rejected: true, error }));
  const observed = await worker.invoke('bot.inspect', {});
  if (observed.connections > 0) await until(() => server.accepted > 0);
  assert.deepEqual({ rejected: outcome.rejected, connections: observed.connections, acceptedSockets: server.accepted }, { rejected: true, connections: 0, acceptedSockets: 0 });
});

test('实际MCP往返传递私有接纳期限，工具结果仍由真实worker生成', { timeout: 20000 }, async t => {
  const f = fixture();
  /** @type {(()=>Promise<void>)|undefined} */let closeClient;
  t.after(async()=>{try{await closeClient?.();}finally{await f.close();}});
  const worker = await f.supervisor.start(f.projection('A'));
  const application = createWorkerPlayerApplication({ workers: [worker], allowedBotNames: ['A'], defaultBotName: 'A' });
  /** @type {any} */ let captured = null;
  const input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(chunk, encoding, callback) { messages.push(JSON.parse(chunk.toString('utf8'))); callback(); } });
  /** @param {string} name @param {unknown} args @param {Parameters<typeof application.call>[2]} request */
  function observe(name, args, request) { captured = request; return application.call(name, args, request); }
  const server = createMcpStdioServer({ application: { ...application, call: observe }, input, output, clock: f.clock, requestTimeoutMs: 5000,
    onClose: async () => { assert.equal((await application.dispose()).status, 'closed'); } });
  closeClient=async()=>{
    try{await server.dispose();await application.dispose();}
    finally{input.destroy();output.destroy();}
  };
  /** @param {unknown} value */ const send = value => input.write(JSON.stringify(value) + '\n');
  send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'worker-deadline-client', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await until(() => messages.some(row => row.id === 'init'));
  send({ jsonrpc: '2.0', id: 'read', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'player' } } });
  await until(() => messages.some(row => row.id === 'read'));
  assert.equal(messages.find(row => row.id === 'read').result.structuredContent.data.player, null);
  assert.equal(typeof captured.deadlineNanos, 'bigint'); assert.ok(captured.deadlineNanos > 0n);
  input.end(); assert.equal((await server.done).cleanup, 'settled');
});
