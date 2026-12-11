import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };
test('真实24工具目录在允许的16384字节报文限制内可完整分页读取，游标不消费或重复注册', async t => {
  const clock = new FakeClock(), game = playerApplicationFixture({ clock }), input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  /** @type {number[]} */ const sizes = [];
  const output = new Writable({ write(bytes, _encoding, done) { sizes.push(bytes.length); messages.push(JSON.parse(bytes.toString('utf8'))); done(); } });
  const server = createMcpStdioServer({ application: game.application, clock, input, output, maxMessageBytes: 16384, onClose: game.close });
  t.after(async () => { await server.dispose(); input.destroy(); output.destroy(); });
  /** @param {any} value */ function send(value) { input.write(Buffer.from(JSON.stringify(value) + '\n')); }
  /** @param {any} value */ async function request(value) {
    send(value); for (let i = 0; i < 30; i++) { await flush(); const row = messages.find(row => row.id === value.id); if (row) return row; }
    throw Error('MCP response absent');
  }
  await request({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'catalog-pages', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await flush();
  /** @type {string[]} */ const names = [];
  /** @type {string|undefined} */ let cursor;
  let pages = 0;
  for (let i = 0; i < 24; i++) {
    const params = cursor === undefined ? {} : { cursor };
    const page = await request({ jsonrpc: '2.0', id: 'page-' + i, method: 'tools/list', params });
    assert.equal(page.error, undefined, 'valid configured limit must still expose the actual tool catalog');
    assert.ok(Array.isArray(page.result.tools)); assert.ok(page.result.tools.length > 0);
    const repeated = await request({ jsonrpc: '2.0', id: 'repeat-' + i, method: 'tools/list', params });
    assert.deepEqual(repeated.result, page.result);
    names.push(...page.result.tools.map((/** @type {any} */ tool) => tool.name)); pages++;
    cursor = page.result.nextCursor;
    if (cursor === undefined) break;
    assert.equal(typeof cursor, 'string'); assert.ok(cursor.length <= 200);
  }
  assert.deepEqual(names, game.application.listTools().map(tool => tool.name));
  assert.equal(new Set(names).size, 24); assert.ok(pages > 1);
  assert.ok(sizes.every(size => size <= 16384)); assert.equal(game.bots[0].queue.inspect().retained, 0);
  const invalid = await request({ jsonrpc: '2.0', id: 'invalid-cursor', method: 'tools/list', params: { cursor: 'unknown' } });
  assert.equal(invalid.error.code, -32602);
});
