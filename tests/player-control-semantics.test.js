import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { PlayerToolError } from '../src/application/playerTools.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const signal = new AbortController().signal;
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };
/** @param {string} code */ const error = code => /** @param {unknown} value */ value => value instanceof PlayerToolError && value.code === code;
test('公共cancel只取消排队项，运行操作保留并给出中断方式', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const request = (/** @type {string} */ requestKey) => ({ requestKey, signal });
  const running = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, request('running'))); await flush();
  const queued = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, request('queued')));
  await assert.rejects(f.application.call('control_operations', { intent: 'cancel', operationRef: running.operation.ref }, request('cancel-running')), error('operationAlreadyRunning'));
  const current = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: running.operation.ref }, request('status')));
  assert.equal(current.data.operation.state, 'running');
  const cancelled = /** @type {any} */ (await f.application.call('control_operations', { intent: 'cancel', operationRef: queued.operation.ref }, request('cancel-queued')));
  assert.equal(cancelled.data.changed, true); assert.equal(cancelled.data.targetOperation.state, 'cancelled');
  const repeated = /** @type {any} */ (await f.application.call('control_operations', { intent: 'cancel', operationRef: queued.operation.ref }, request('cancel-again')));
  assert.equal(repeated.data.changed, false); assert.equal(repeated.data.targetOperation.state, 'cancelled');
});
test('指定中断只接受本角色的运行操作；排队和跨Bot引用不被取消', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  const request = (/** @type {string} */ requestKey) => ({ requestKey, signal });
  const running = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, request('running'))); await flush();
  const queued = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50 }, request('queued')));
  await assert.rejects(f.application.call('control_operations', { intent: 'interrupt', operationRef: queued.operation.ref }, request('interrupt-queued')), error('operationNotRunning'));
  const roles = /** @type {any[]} */ ((/** @type {any} */ (await f.application.call('get_game_context', { intent: 'roles' }, request('roles')))).data.roles);
  await assert.rejects(f.application.call('control_operations', { intent: 'interrupt', operationRef: running.operation.ref, roleRef: roles[1].roleRef }, request('foreign')), error('operationNotFound'));
  const interrupted = /** @type {any} */ (await f.application.call('control_operations', { intent: 'interrupt', operationRef: running.operation.ref }, request('interrupt')));
  assert.equal(interrupted.kind, 'accepted'); assert.equal(/** @type {any} */ (interrupted.data.targetOperation).ref, running.operation.ref);
  await flush();
  assert.equal((/** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: running.operation.ref }, request('status')))).data.operation.state, 'interrupted');
});
/** 实际字节入口+真实application/queue；ready为离线前提，不代表Minecraft连接。 */
function wireFixture() {
  const clock = new FakeClock(), game = playerApplicationFixture({ clock }), input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(bytes, _encoding, done) { messages.push(JSON.parse(bytes.toString('utf8'))); done(); } });
  const server = createMcpStdioServer({ application: game.application, input, output, clock, onClose: game.close });
  /** @param {any} value */ function send(value) { input.write(Buffer.from(JSON.stringify(value) + '\n')); }
  async function initialize() {
    send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'control-probe', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await flush();
  }
  /** @param {string} id @param {string} name @param {any} args */
  async function call(id, name, args) {
    send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    for (let i = 0; i < 30; i++) { await flush(); const response = messages.find(value => value.id === id); if (response) return response; }
    throw Error('MCP response absent');
  }
  async function close() { await server.dispose(); input.destroy(); output.destroy(); }
  return { clock, game, initialize, call, close };
}
test('MCP实际字节入口保留cancel拒绝、指定interrupt与被取消操作的查询语义', async t => {
  const f = wireFixture(); t.after(f.close); await f.initialize();
  const accepted = await f.call('start', 'wait_for', { intent: 'duration', durationMs: 50 });
  const ref = accepted.result.structuredContent.operation.ref; await flush();
  const cancel = await f.call('cancel', 'control_operations', { intent: 'cancel', operationRef: ref });
  assert.equal(cancel.result.isError, true); assert.equal(cancel.result.structuredContent.error.code, 'OPERATION_ALREADY_RUNNING');
  const interrupted = await f.call('interrupt', 'control_operations', { intent: 'interrupt', operationRef: ref });
  assert.equal(interrupted.result.isError, false); assert.equal(interrupted.result.structuredContent.kind, 'accepted'); await flush();
  const status = await f.call('status', 'inspect_operations', { intent: 'status', operationRef: ref });
  assert.equal(status.result.isError, false); assert.equal(status.result.structuredContent.data.operation.state, 'interrupted');
  assert.deepEqual(JSON.parse(status.result.content[0].text), status.result.structuredContent);
});
test('MCP查询真实队列失败操作仍是成功查询，不伪造动作成功', async t => {
  const f = wireFixture(); t.after(f.close); await f.initialize();
  await f.call('blocker', 'wait_for', { intent: 'duration', durationMs: 60 });
  const queued = await f.call('queued', 'wait_for', { intent: 'duration', durationMs: 50, timeoutMs: 100 });
  f.clock.advanceTo(60); await flush();
  const status = await f.call('status', 'inspect_operations', { intent: 'status', operationRef: queued.result.structuredContent.operation.ref });
  assert.equal(status.result.isError, false); assert.equal(status.result.structuredContent.data.operation.state, 'failed');
  assert.equal(status.result.structuredContent.data.operation.outcome, 'unmet');
});
