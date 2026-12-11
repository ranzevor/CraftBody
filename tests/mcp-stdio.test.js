import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { playerFailure } from '../src/contracts/player-results.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };
/** @param {Record<string,any>} [options] @param {Partial<import('../src/contracts/player-application.js').PlayerApplicationPort>} [application] @param {boolean} [unknownEffects] */
function fixture(options = {}, application = {}, unknownEffects = false) {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock, unknownEffects }), input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(chunk, encoding, callback) { messages.push(JSON.parse(chunk.toString('utf8'))); callback(); } });
  const server = createMcpStdioServer({ application: { ...f.application, ...application }, input, output, clock, onClose: f.close, ...options });
  /** @param {any} value */ const send = value => input.write(Buffer.from(JSON.stringify(value) + '\n'));
  async function initialize() {
    send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await flush();
  }
  async function listTools() {
    /** @type {any[]} */ const tools = [];
    /** @type {string|undefined} */ let cursor;
    for (let index = 0; index < 24; index++) {
      const id = 'catalog-list-' + index;
      send({ jsonrpc: '2.0', id, method: 'tools/list', params: cursor === undefined ? {} : { cursor } }); await flush();
      const response = messages.find(value => value.id === id); assert.equal(response?.error, undefined);
      assert.ok(response?.result?.tools?.length > 0); tools.push(...response.result.tools); cursor = response.result.nextCursor;
      if (cursor === undefined) return tools;
    }
    throw Error('工具目录未终结');
  }
  async function close() { await server.dispose(); input.destroy(); output.destroy(); }
  return { f, clock, input, output, messages, server, send, initialize, listTools, close };
}

test('MCP生命周期与固定24工具真实分发，应用错误和协议错误分离', async t => {
  const f = fixture(); t.after(f.close);
  f.send({ jsonrpc: '2.0', id: 0, method: 'tools/list' }); await flush();
  assert.equal(f.messages[0].error.code, -32002);
  await f.initialize();
  assert.equal(f.messages[1].result.protocolVersion, '2025-06-18');
  assert.deepEqual(f.messages[1].result.capabilities, { tools: {}, resources: {} });
  const catalog = await f.listTools();
  f.send({ jsonrpc: '2.0', id: 'survival', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'survival' } } });
  f.send({ jsonrpc: '2.0', id: 'missing', method: 'tools/call', params: { name: 'query_rules', arguments: { intent: 'recipes' } } });
  f.send({ jsonrpc: '2.0', id: 'invalid', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'survival', permission: 'all' } } });
  f.send({ jsonrpc: '2.0', id: 'unknown', method: 'management/configuration' }); await flush();
  assert.equal(catalog.length, 24); assert.equal(new Set(catalog.map(tool => tool.name)).size, 24);
  const actual = f.messages.find(value => value.id === 'survival').result;
  assert.equal(actual.structuredContent.data.survival.health, 17); assert.equal(actual.isError, false);
  assert.deepEqual(JSON.parse(actual.content[0].text), actual.structuredContent);
  assert.equal(f.messages.find(value => value.id === 'missing').result.structuredContent.error.code, 'UNSUPPORTED_CAPABILITY');
  assert.equal(f.messages.find(value => value.id === 'missing').result.isError, true);
  assert.equal(f.messages.find(value => value.id === 'invalid').error.code, -32602);
  assert.equal(f.messages.find(value => value.id === 'unknown').error.code, -32601);
});

test('分片UTF8、CRLF、批量拒绝、未知响应与损坏JSON；每行一条响应', async t => {
  const f = fixture(); t.after(f.close); await f.initialize();
  const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: '方块', method: 'ping' }) + '\r\n');
  for (const byte of bytes) f.input.write(Buffer.from([byte]));
  f.input.write(Buffer.from('[]\n{\n'));
  f.input.write(Buffer.from([0xff, 10]));
  f.send({ jsonrpc: '2.0', id: 'unexpected', result: {} });
  f.send({ jsonrpc: '2.0', method: 'unknown/notification' }); await flush();
  assert.equal(f.messages.filter(value => value.id === '方块').length, 1);
  assert.deepEqual(f.messages.slice(-3).map(value => value.error.code), [-32600, -32700, -32700]);
  assert.equal(f.server.inspect().phase, 'ready');
});

test('同ID同参数复用原受理结果，改参数拒绝；数字与字符串ID各自隔离', async t => {
  const f = fixture(); t.after(f.close); await f.initialize();
  const call = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'wait_for', arguments: { intent: 'duration', durationMs: 50 } } };
  f.send(call); f.send(call); await flush();
  assert.equal(f.messages.filter(value => value.id === 7).length, 1);
  const original = f.messages.find(value => value.id === 7);
  f.send({ ...call, params: { arguments: { durationMs: 50, intent: 'duration' }, name: 'wait_for' } }); await flush();
  assert.deepEqual(f.messages.at(-1), original); assert.equal(f.f.bots[0].queue.inspect().retained, 1);
  f.send({ ...call, params: { name: 'wait_for', arguments: { intent: 'duration', durationMs: 60 } } });
  f.send({ jsonrpc: '2.0', id: '7', method: 'ping' }); await flush();
  assert.equal(f.messages.at(-2).error.code, -32600); assert.deepEqual(f.messages.at(-1), { jsonrpc: '2.0', id: '7', result: {} });
  f.clock.advanceTo(50); await flush();
  f.send(call); await flush(); assert.deepEqual(f.messages.at(-1), original);
});

test('取消进行中请求不发结果，未知或完成后取消不重放操作，关闭幂等', async t => {
  let calls = 0, cancellations = 0, release = /** @type {(value:any)=>void} */ (() => {});
  const f = fixture({}, { call: async () => { calls++; return new Promise(resolve => { release = resolve; }); }, cancelRequest: () => { cancellations++; return true; } });
  t.after(f.close); await f.initialize();
  const call = { jsonrpc: '2.0', id: 'cancel', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'survival' } } };
  f.send(call); await flush();
  f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'cancel', reason: 'stop' } });
  f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'unknown' } });
  release({ secret: 'must-not-be-written' }); await flush(); f.send(call); await flush();
  assert.equal(calls, 1); assert.equal(cancellations, 1);
  assert.equal(f.messages.some(value => value.id === 'cancel'), false);
  const close = f.server.dispose(); assert.equal(close, f.server.dispose()); await close;
  assert.equal(f.server.inspect().active, 0); assert.equal(f.clock.pendingCount, 0);
});

test('请求期限、并发与输入限额封闭；不符合契约的结果明确未确认', async t => {
  const timed = fixture({ requestTimeoutMs: 10, maxInFlight: 1 }, { call: () => new Promise(() => {}) }); t.after(timed.close);
  await timed.initialize();
  timed.send({ jsonrpc: '2.0', id: 'slow', method: 'tools/call', params: { name: 'get_game_context' } });
  timed.send({ jsonrpc: '2.0', id: 'full', method: 'ping' }); await flush();
  assert.equal(timed.messages.at(-1).error.code, -32000);
  timed.clock.advanceTo(10); await flush();
  assert.equal(timed.messages.at(-1).result.structuredContent.error.code, 'BUDGET_EXCEEDED');
  const large = fixture({}, { call: async () => /** @type {any} */ ({ text: 'x'.repeat(180000) }) }); t.after(large.close); await large.initialize();
  large.send({ jsonrpc: '2.0', id: 'large', method: 'tools/call', params: { name: 'get_game_context' } }); await flush();
  assert.equal(large.messages.at(-1).result.structuredContent.error.code, 'INVALID_RESULT'); assert.equal(large.messages.at(-1).result.structuredContent.outcome, 'unknown'); assert.equal(large.server.inspect().closing, false);
  assert.equal(large.messages.at(-1).result.structuredContent.error.message, '本次结果读取失败，请先查询对应角色或操作。');
  assert.equal(large.messages.at(-1).result.structuredContent.error.retry, 'inspect_first');
  const input = fixture(); t.after(input.close); input.input.write(Buffer.alloc(262145, 120)); await flush();
  assert.equal((await input.server.done).reason, 'inputCapacity');
});

test('输出背压与未响应写入受限；关闭到期限明确记录未交付', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }), input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) {} });
  const server = createMcpStdioServer({ application: f.application, input, output, clock, maxMessageBytes: 4096, maxBufferedBytes: 4096, cleanupTimeoutMs: 20, onClose: f.close });
  t.after(() => { input.destroy(); output.destroy(); });
  for (let id = 0; id < 200; id++) input.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }) + '\n');
  await flush(); assert.equal(server.inspect().closing, true); assert.ok(server.inspect().bufferedBytes <= 4096);
  clock.advanceTo(20); const result = await server.done;
  assert.equal(result.reason, 'outputCapacity'); assert.equal(result.cleanup, 'timeout'); assert.equal(clock.pendingCount, 0);
});

test('真实子进程stdin/stdout只包含MCP协议，EOF释放实际队列和计时器', { timeout: 10000 }, async t => {
  const child = spawn(process.execPath, ['tests/fixtures/mcpStdioProbe.mjs'], { stdio: ['pipe', 'pipe', 'pipe'] });
  /** @type {string[]} */ const chunks = [];
  /** @type {string[]} */ const errors = [];
  let pending = '';
  const received = new Set();
  /** @type {string[]} */ const catalogNames = []; let catalogPage = 0;
  /** @type {()=>void} */ let markReady = () => {};
  /** @type {(error:Error)=>void} */ let failReady = () => {};
  const ready = new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { markReady = resolve; failReady = reject; });
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    chunks.push(chunk); pending += chunk;
    let newline;
    while ((newline = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
      try {
        const message = JSON.parse(line);
        if ([1, 3].includes(message.id)) received.add(message.id);
        if (message.id === 2 || typeof message.id === 'string' && message.id.startsWith('catalog-')) {
          if (message.error || !Array.isArray(message.result?.tools)) { failReady(Error('子进程目录响应无效')); return; }
          catalogNames.push(...message.result.tools.map((/** @type {any} */ tool) => tool.name));
          if (message.result.nextCursor === undefined) received.add(2);
          else if (++catalogPage < 24) send({ jsonrpc: '2.0', id: 'catalog-' + catalogPage, method: 'tools/list', params: { cursor: message.result.nextCursor } });
          else failReady(Error('子进程目录分页未终结'));
        }
        if (received.size === 3) markReady();
      } catch { failReady(new Error('子进程stdout含非协议内容。')); }
    }
  });
  child.stderr.on('data', chunk => errors.push(chunk));
  child.once('error', failReady);
  const closed = new Promise(resolve => child.once('close', (code, signal) => {
    if (received.size !== 3) failReady(new Error('子进程在完整响应前结束。'));
    resolve({ code, signal });
  }));
  const stopOwnedChild = () => { if (child.exitCode === null && child.signalCode === null) child.kill(); };
  t.signal.addEventListener('abort', stopOwnedChild, { once: true });
  t.after(async () => { t.signal.removeEventListener('abort', stopOwnedChild); stopOwnedChild(); await closed; });
  const send = (/** @type {unknown} */ message) => child.stdin.write(JSON.stringify(message) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'process-probe', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'survival' } } });
  await ready;
  child.stdin.end();
  assert.deepEqual(await closed, { code: 0, signal: null });
  assert.equal(errors.join(''), ''); assert.equal(pending, '');
  const rows = chunks.join('').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows[0].id, 1); assert.equal(catalogNames.length, 24); assert.equal(new Set(catalogNames).size, 24);
  assert.ok(rows.every(row => [1, 2, 3].includes(row.id) || String(row.id).startsWith('catalog-')));
  assert.equal(rows.find(row => row.id === 3).result.structuredContent.data.survival.health, 17);
});

test('未交付关闭后的晚写入回调不能扣成负数；错误响应所需最小帧受约束', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }), input = new PassThrough();
  let release = /** @type {(error?:Error|null)=>void} */ (() => {});
  const output = new Writable({ write(chunk, encoding, callback) { release = callback; } });
  const server = createMcpStdioServer({ application: f.application, input, output, clock, cleanupTimeoutMs: 20, onClose: f.close });
  t.after(() => { input.destroy(); output.destroy(); });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n');
  const closing = server.dispose(); await flush(); clock.advanceTo(20); await closing;
  assert.equal(server.inspect().bufferedBytes, 0);
  release(); await flush();
  assert.equal(server.inspect().bufferedBytes, 0);
  assert.throws(() => createMcpStdioServer({ application: f.application, input, output, clock, maxMessageBytes: 20 }), RangeError);
});


test('最小帧下合法输入的转义ID不令fallback再次抛出，合法邻例照常响应', () => {
  const init = { jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'capacity-probe', version: '1' } } };
  const rows = [init, { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: '\u0000'.repeat(158), method: 'x' },
    { jsonrpc: '2.0', id: '\u0000'.repeat(85), method: 'x' },
    { jsonrpc: '2.0', id: '\u0000'.repeat(86), method: 'x' }];
  assert.ok(Buffer.byteLength(JSON.stringify(rows[2])) < 1024);
  const result = spawnSync(process.execPath, ['tests/fixtures/mcpStdioProbe.mjs', '1024'], {
    input: rows.map(row => JSON.stringify(row)).join('\n') + '\n', encoding: 'utf8', timeout: 5000
  });
  assert.equal(result.status, 0, result.stderr); assert.equal(result.error, undefined);
  const output = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(output.filter(row => row.id === null && row.error.code === -32600).length, 2);
  assert.equal(output.find(row => row.id === '\u0000'.repeat(85)).error.code, -32601);
});


test('实际队列的中断加未知效果经应用与MCP保留不可自动重试结果', async t => {
  const f = fixture({}, {}, true); t.after(f.close); await f.initialize();
  f.send({ jsonrpc: '2.0', id: 'wait', method: 'tools/call', params: { name: 'wait_for', arguments: { intent: 'duration', durationMs: 50 } } });
  await flush();
  const operationRef = f.messages.find(row => row.id === 'wait').result.structuredContent.operation.ref;
  f.send({ jsonrpc: '2.0', id: 'cancelWait', method: 'tools/call', params: { name: 'control_operations', arguments: { intent: 'cancel', operationRef } } });
  await flush();
  assert.equal(f.messages.find(row => row.id === 'cancelWait').result.structuredContent.error.code, 'OPERATION_ALREADY_RUNNING');
  f.send({ jsonrpc: '2.0', id: 'interruptWait', method: 'tools/call', params: { name: 'control_operations', arguments: { intent: 'interrupt', operationRef } } });
  await flush();
  assert.equal(f.messages.find(row => row.id === 'interruptWait').result.structuredContent.kind, 'accepted');
  f.send({ jsonrpc: '2.0', id: 'statusWait', method: 'tools/call', params: { name: 'inspect_operations', arguments: { intent: 'status', operationRef } } });
  await flush();
  const status = f.messages.find(row => row.id === 'statusWait').result.structuredContent;
  assert.equal(status.data.operation.state, 'interrupted'); assert.equal(status.data.operation.outcome, 'unknown');
  assert.match(status.data.operation.error.message, /不能自动重试/); assert.equal(status.data.operation.error.retry, 'inspect_first'); assert.equal(Object.hasOwn(status.data.operation, 'data'), false);
  const privateSnapshot = f.f.bots[0].queue.list()[0];
  assert.equal(privateSnapshot.cleanup?.unknownEffects?.length, 1);
  assert.equal(f.f.bots[0].queue.acknowledge(privateSnapshot.requestRef), false);
  assert.equal(JSON.stringify(status).includes('effectRef'), false);
});


test('安装计时器耗时跨期限且回调延迟，直接ping不得在过期后成功', async t => {
  const base = new FakeClock(), f = playerApplicationFixture({ clock: base }), input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(chunk, encoding, callback) { messages.push(JSON.parse(chunk.toString('utf8'))); callback(); } });
  const clock = { nowMonoMs: () => base.nowMonoMs(), waitUntil: base.waitUntil.bind(base),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => { const release = base.scheduleAt(deadline, callback); base.advanceTo(deadline, { deferCallbacks: true }); return release; } };
  const server = createMcpStdioServer({ application: f.application, input, output, clock, requestTimeoutMs: 10, onClose: f.close });
  t.after(async () => { await server.dispose(); input.destroy(); output.destroy(); });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 'late', method: 'ping' }) + '\n');
  await flush(); assert.equal(messages[0].error?.code, -32001);
  assert.equal(Object.hasOwn(messages[0], 'result'), false);
});

test('异步工具结果投影后跨期限，最终发送守卫仍须拒绝过期成功', async t => {
  const base = new FakeClock(), f = playerApplicationFixture({ clock: base }), input = new PassThrough();
  let afterApp = false, readAfterApp = false;
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(chunk, encoding, callback) { messages.push(JSON.parse(chunk.toString('utf8'))); callback(); } });
  const clock = { nowMonoMs: () => { if (afterApp && readAfterApp) base.advanceTo(10, { deferCallbacks: true }); if (afterApp) readAfterApp = true; return base.nowMonoMs(); },
    scheduleAt: base.scheduleAt.bind(base), waitUntil: base.waitUntil.bind(base) };
  const application = { ...f.application, call: async () => { afterApp = true; return /** @type {any} */ ({ text: 'x'.repeat(1000) }); } };
  const server = createMcpStdioServer({ application, input, output, clock, requestTimeoutMs: 10, onClose: f.close });
  t.after(async () => { await server.dispose(); input.destroy(); output.destroy(); });
  const send = (/** @type {unknown} */ row) => input.write(JSON.stringify(row) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'deadline', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_game_context' } });
  await flush();
  assert.equal(messages.find(row => row.id === 2).result.structuredContent.error.code, 'BUDGET_EXCEEDED');
});


test('关闭已跨绝对期限，即使timer回调延迟也不得把onClose完成标成settled', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }), input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) { callback(); } });
  let finish = /** @type {()=>void} */ (() => {});
  const work = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { finish = resolve; });
  const server = createMcpStdioServer({ application: f.application, input, output, clock, cleanupTimeoutMs: 10, onClose: async () => { await work; await f.close(); } });
  t.after(() => { input.destroy(); output.destroy(); });
  const done = server.dispose(); clock.advanceTo(10, { deferCallbacks: true }); finish(); await flush();
  assert.equal((await done).cleanup, 'timeout'); assert.equal(clock.pendingCount, 0);
});

test('关闭计时释放抛错必须报告failed，不能伪装成完整收敛', async t => {
  const base = new FakeClock(), f = playerApplicationFixture({ clock: base }), input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) { callback(); } });
  const clock = { nowMonoMs: () => base.nowMonoMs(), waitUntil: base.waitUntil.bind(base),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => { base.scheduleAt(deadline, callback); return () => { throw new Error('release failed'); }; } };
  const server = createMcpStdioServer({ application: f.application, input, output, clock, cleanupTimeoutMs: 10, onClose: f.close });
  t.after(() => { base.advanceTo(10); input.destroy(); output.destroy(); });
  assert.equal((await server.dispose()).cleanup, 'failed'); assert.equal(base.pendingCount, 1);
});


test('取消请求的计时释放异常持续保留，关闭不能清成settled', async t => {
  const base = new FakeClock(), f = playerApplicationFixture({ clock: base }), input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) { callback(); } });
  let timerCount = 0;
  const clock = { nowMonoMs: () => base.nowMonoMs(), waitUntil: base.waitUntil.bind(base),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => {
      const release = base.scheduleAt(deadline, callback);
      return ++timerCount === 2 ? () => { throw new Error('request timer not released'); } : release;
    } };
  const application = { ...f.application, call: () => new Promise(/** @param {(value:import('../src/contracts/player-application.js').PlayerResult)=>void} resolve */ (resolve) => {}) };
  const server = createMcpStdioServer({ application, input, output, clock, requestTimeoutMs: 10, onClose: f.close });
  t.after(() => { base.advanceTo(5000); input.destroy(); output.destroy(); });
  const send = (/** @type {unknown} */ row) => input.write(JSON.stringify(row) + '\n');
  send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'release', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 'hang', method: 'tools/call', params: { name: 'get_game_context' } });
  send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'hang' } }); await flush();
  const result = await server.dispose();
  assert.equal(base.pendingCount, 1); assert.equal(result.cleanup, 'failed');
});


test('合法业务结果在1024容量拒绝后，普通客户端仍按原ID读接受记录且不重排队',async t=>{
 /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let actual=null;
 const f=fixture({maxMessageBytes:1024},{call:async(name,args,request)=>{
  assert.ok(actual);await actual(name,args,request);
  // 已真实入队后模拟合法但太长的错误结果，检验传输容量故障，不是游戏效果验收。
  return playerFailure('actionUnavailable','x'.repeat(950),true);
 }});actual=f.f.application.call;t.after(f.close);await f.initialize();
 const request={jsonrpc:'2.0',id:'capacity-known',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}};
 f.send(request);await flush();const failed=f.messages.find(row=>row.id===request.id);
 assert.equal(failed.error.code,-32603);assert.equal(f.f.bots[0].queue.inspect().retained,1);
 const uri='craftbody://request/'+encodeURIComponent(JSON.stringify(request.id));
 f.send({jsonrpc:'2.0',id:'recover-capacity',method:'resources/read',params:{uri}});await flush();
 const response=f.messages.find(row=>row.id==='recover-capacity');assert.equal(response.error,undefined);
 const record=JSON.parse(response.result.contents[0].text);assert.equal(record.delivery,'completed');assert.equal(record.acceptance.status,'recorded');
 assert.ok(record.acceptance.operation.ref);
 f.send(request);await flush();assert.equal(f.f.bots[0].queue.inspect().retained,1);
 const copies=f.messages.filter(row=>row.id===request.id);assert.equal(copies.length,2);assert.deepEqual(copies[0],copies[1]);
 f.send({jsonrpc:'2.0',id:'still-live',method:'ping'});await flush();assert.deepEqual(f.messages.find(row=>row.id==='still-live').result,{});
});


test('MCP可重入接受端口触发超时后不改写首次缓存快照',async t=>{
 /** @type {import('../src/contracts/player-application.js').PlayerOperation|null} */let alternate=null;
 /** @type {((key:string)=>import('../src/contracts/player-application.js').PlayerOperation|null)|null} */let lookup=null;
 let calls=0,advance=()=>{};
 const f=fixture({requestTimeoutMs:100},{getAcceptedOperation:key=>{
  calls++;if(calls===1){advance();return alternate;}assert.ok(lookup);return lookup(key);
 }});t.after(f.close);lookup=f.f.application.getAcceptedOperation;advance=()=>f.clock.advanceTo(100);await f.initialize();
 const other=/** @type {any} */(await f.f.application.call('wait_for',{intent:'duration',durationMs:50},{requestKey:'alternate',signal:new AbortController().signal}));
 assert.equal(other.kind,'accepted');alternate=other.operation;
 f.send({jsonrpc:'2.0',id:'reentrant-original',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}});await flush();
 const response=f.messages.find(row=>row.id==='reentrant-original');assert.equal(response.result.structuredContent.outcome,'unknown');
 assert.ok(response.result.structuredContent.operation);
 f.send({jsonrpc:'2.0',id:'read-reentrant',method:'resources/read',params:{uri:'craftbody://request/'+encodeURIComponent(JSON.stringify('reentrant-original'))}});await flush();
 const resource=f.messages.find(row=>row.id==='read-reentrant');assert.equal(resource.error,undefined);
 assert.deepEqual(JSON.parse(resource.result.contents[0].text).acceptance.operation,response.result.structuredContent.operation);
});
test('MCP最后保留槽的容量失败仍可持续恢复并查询当前终态',async t=>{
 /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let actual=null;
 const f=fixture({maxMessageBytes:1024,maxInFlight:1,maxRetained:2},{call:async(name,args,request)=>{
  assert.ok(actual);const result=await actual(name,args,request);return name==='wait_for'?playerFailure('actionUnavailable','x'.repeat(950),true):result;
 }});actual=f.f.application.call;t.after(f.close);await f.initialize();
 const request={jsonrpc:'2.0',id:'last-admission',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}};
 f.send(request);await flush();const failed=f.messages.find(row=>row.id===request.id);assert.equal(failed.error.code,-32603);
 /** @type {any} */let operation;
 for(let i=0;i<4;i++){
  const id='recovery-'+i;f.send({jsonrpc:'2.0',id,method:'resources/read',params:{uri:'craftbody://request/'+encodeURIComponent(JSON.stringify(request.id))}});await flush();
  const response=f.messages.find(row=>row.id===id);assert.equal(response.error,undefined);
  operation=JSON.parse(response.result.contents[0].text).acceptance.operation;assert.ok(operation);
  f.send({jsonrpc:'2.0',id:'status-'+i,method:'tools/call',params:{name:'inspect_operations',arguments:{intent:'status',operationRef:operation.ref}}});await flush();
  const status=f.messages.find(row=>row.id==='status-'+i);assert.equal(status.error,undefined);assert.equal(status.result.structuredContent.data.operation.ref,operation.ref);
 }
 f.clock.advanceTo(50);await flush();
 f.send({jsonrpc:'2.0',id:'final-status',method:'tools/call',params:{name:'inspect_operations',arguments:{intent:'status',operationRef:operation.ref}}});await flush();
 const terminal=f.messages.find(row=>row.id==='final-status');assert.equal(terminal.error,undefined);assert.equal(terminal.result.structuredContent.data.operation.state,'completed');
 f.send({jsonrpc:'2.0',id:'context-after-full',method:'tools/call',params:{name:'get_game_context',arguments:{intent:'connection'}}});await flush();
 assert.equal(f.messages.find(row=>row.id==='context-after-full').result.structuredContent.data.state,'ready');
 f.send({jsonrpc:'2.0',id:'ping-after-full',method:'ping'});await flush();assert.deepEqual(f.messages.find(row=>row.id==='ping-after-full').result,{});
 f.send({jsonrpc:'2.0',id:'catalog-after-full',method:'tools/list'});await flush();
 assert.equal(f.messages.find(row=>row.id==='catalog-after-full').error.code,-32603);
 assert.equal(f.server.inspect().retained,2);assert.equal(f.server.inspect().active,0);assert.equal(f.server.inspect().recovering,0);assert.equal(f.f.bots[0].queue.inspect().retained,1);
 f.send({...request,id:'no-more-actions'});await flush();assert.equal(f.messages.find(row=>row.id==='no-more-actions').error.code,-32000);
 f.send(request);await flush();assert.deepEqual(f.messages.filter(row=>row.id===request.id)[1],failed);
 f.send({...request,params:{...request.params,arguments:{intent:'duration',durationMs:51}}});await flush();
 assert.equal(f.messages.filter(row=>row.id===request.id).at(-1).error.code,-32600);
});


test('MCP满表临时只读查询在取消、超时和关闭后释放，不能取消原动作',async t=>{
 /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let actual=null;
 /** @type {((key:string)=>boolean)|null} */let actualCancel=null;let cancellations=0;
 const f=fixture({maxInFlight:1,maxRetained:2,requestTimeoutMs:100},{call:async(name,args,context)=>{
  assert.ok(actual);const result=await actual(name,args,context);return name==='inspect_operations'?new Promise(()=>{}):result;
 },cancelRequest:key=>{cancellations++;assert.ok(actualCancel);return actualCancel(key);}});
 actual=f.f.application.call;actualCancel=f.f.application.cancelRequest;t.after(f.close);await f.initialize();
 f.send({jsonrpc:'2.0',id:'original-action',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}});await flush();
 const operation=f.messages.find(row=>row.id==='original-action').result.structuredContent.operation;
 /** @param {string} id */const read=id=>f.send({jsonrpc:'2.0',id,method:'tools/call',params:{name:'inspect_operations',arguments:{intent:'status',operationRef:operation.ref}}});
 read('cancel-read');await flush();assert.equal(f.server.inspect().recovering,1);
 f.send({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'cancel-read'}});await flush();
 assert.equal(f.server.inspect().recovering,0);assert.equal(f.server.inspect().active,0);assert.equal(cancellations,0);
 assert.equal(f.f.bots[0].queue.list()[0].stopRequested,false);
 read('timeout-read');await flush();f.clock.advanceTo(100);await flush();
 assert.equal(f.messages.find(row=>row.id==='timeout-read').result.structuredContent.error.code,'BUDGET_EXCEEDED');
 assert.equal(f.server.inspect().recovering,0);assert.equal(f.server.inspect().active,0);assert.equal(cancellations,0);
 assert.equal(f.f.bots[0].queue.list()[0].status,'succeeded');
 read('close-read');await flush();assert.equal(f.server.inspect().recovering,1);await f.server.dispose('read-close');
 assert.equal(f.server.inspect().recovering,0);assert.equal(f.server.inspect().active,0);assert.equal(cancellations,0);
});


test('MCP并发pending永久请求各自保留最小错误空间，最终fallback不突破保留上限',async t=>{
 /** @type {((value:any)=>void)[]} */const pending=[];
 /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let actual=null;
 const f=fixture({maxRetained:5,maxInFlight:4,maxMessageBytes:4096,maxRetainedBytes:10096},{call:async(name,args,context)=>{
  assert.ok(actual);await actual(name,args,context);return new Promise(resolve=>pending.push(resolve));
 }});actual=f.f.application.call;t.after(f.close);await f.initialize();
 for(let index=1;index<=4;index++)f.send({jsonrpc:'2.0',id:'r'+index,method:'tools/call',params:{name:'get_game_context',arguments:{intent:'survival'}}});
 await flush();assert.equal(pending.length,4);
 for(const [index,message]of [
  '汉'.repeat(434)+'x'.repeat(566),'汉'.repeat(434)+'x'.repeat(566),'x'.repeat(690),'x'
 ].entries()){
  assert.ok(message.length<=1000);pending[index](playerFailure('actionUnavailable',message,true));await flush();
  assert.ok(f.messages.find(row=>row.id==='r'+(index+1)));
 }
 const ids=new Set(['init','r1','r2','r3','r4']);
 const observed=f.messages.filter(row=>ids.has(row.id)).reduce((total,row)=>total+Buffer.byteLength(JSON.stringify(row)+'\n','utf8'),0);
 assert.equal(f.server.inspect().retainedBytes,observed);assert.ok(observed<=10096,'retained='+observed);
 assert.equal(f.server.inspect().active,0);assert.equal(f.server.inspect().retained,5);assert.equal(f.server.inspect().pendingRetained,0);
 f.send({jsonrpc:'2.0',id:'bounded-recovery',method:'resources/read',params:{uri:'craftbody://request/'+encodeURIComponent(JSON.stringify('r1'))}});await flush();
 assert.equal(f.messages.find(row=>row.id==='bounded-recovery').error,undefined);
 assert.equal(f.server.inspect().retainedBytes,observed);assert.equal(f.server.inspect().recovering,0);
});


for(const releaseThrows of [false,true])test('MCP计时器装配重入关闭后迟到句柄释放结果必须保留 '+releaseThrows,async t=>{
 const base=new FakeClock(),f=playerApplicationFixture({clock:base}),input=new PassThrough();
 const output=new Writable({write(chunk,encoding,callback){callback();}});
 /** @type {ReturnType<typeof createMcpStdioServer>|null} */let server=null;
 let count=0;
 const clock={nowMonoMs:()=>base.nowMonoMs(),waitUntil:base.waitUntil.bind(base),
  scheduleAt:(/** @type {number} */deadline,/** @type {()=>void} */callback)=>{
   const release=base.scheduleAt(deadline,callback);
   if(++count===1){assert.ok(server);void server.dispose('during-install');
    return releaseThrows?()=>{throw new Error('late timer release failed');}:release;}
   return release;
  }};
 server=createMcpStdioServer({application:f.application,input,output,clock,requestTimeoutMs:10,onClose:f.close});
 t.after(()=>{base.advanceTo(5000);input.destroy();output.destroy();});
 input.write(JSON.stringify({jsonrpc:'2.0',id:'init',method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'late-release',version:'1'}}})+'\n');
 const result=await server.done;
 assert.equal(result.reason,'during-install');assert.equal(result.cleanup,releaseThrows?'failed':'settled');
 assert.equal(base.pendingCount,releaseThrows?1:0);
 assert.equal(server.inspect().active,0);assert.equal(server.inspect().pendingRetained,0);
});
