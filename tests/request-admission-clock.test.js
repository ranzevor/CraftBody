import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { createPlayerApplication } from '../src/application/playerTools.js';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';

/** @param {()=>boolean} predicate */
async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error('实际MCP回复未到达。'); await new Promise(resolve => setTimeout(resolve, 2)); }
}
test('自定义单调时钟未前进时，真实MCP不能被另一原生时钟提前判过期', { timeout: 10000 }, async t => {
  const clock = createMonotonicClock({ readMonoMs: () => 0 }), application = createPlayerApplication({ bots: [], allowedBotNames: [], defaultBotName: null });
  const input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(chunk, encoding, callback) { messages.push(JSON.parse(chunk.toString('utf8'))); callback(); } });
  /** @param {string} name @param {unknown} args @param {Parameters<typeof application.call>[2]} request */
  async function delayed(name, args, request) { await new Promise(resolve => setTimeout(resolve, 20)); return application.call(name, args, request); }
  const server = createMcpStdioServer({ application: { ...application, call: delayed }, input, output, clock, requestTimeoutMs: 1 });
  t.after(async () => { await server.dispose(); clock.dispose(); input.destroy(); output.destroy(); });
  /** @param {unknown} value */ const send = value => input.write(JSON.stringify(value) + '\n');
  send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'logical-clock-client', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await until(() => messages.some(row => row.id === 'init'));
  send({ jsonrpc: '2.0', id: 'roles', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'roles' } } });
  await until(() => messages.some(row => row.id === 'roles'));
  const result = messages.find(row => row.id === 'roles').result;
  assert.equal(result.isError, false); assert.deepEqual(result.structuredContent.data.roles, []);
  assert.equal(clock.nowMonoMs(), 0);
});
