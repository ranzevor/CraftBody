import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };
/** @param {import('node:test').TestContext} t @param {number} limit @param {(tools:readonly any[])=>unknown} [transform] */
function fixture(t, limit, transform = tools => tools) {
  const clock = new FakeClock(), game = playerApplicationFixture({ clock }), input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  /** @type {number[]} */ const sizes = [];
  const output = new Writable({ write(bytes, _encoding, done) { sizes.push(bytes.length); messages.push(JSON.parse(bytes.toString('utf8'))); done(); } });
  const server = createMcpStdioServer({ application: { ...game.application, listTools: options => /** @type {readonly unknown[]} */ (transform(game.application.listTools(options))) },
    clock, input, output, maxMessageBytes: limit, onClose: game.close });
  t.after(async () => { await server.dispose(); input.destroy(); output.destroy(); });
  /** @param {any} value */ const send = value => input.write(Buffer.from(JSON.stringify(value) + '\n'));
  /** @param {any} value */
  async function request(value) {
    send(value);
    for (let i = 0; i < 30; i++) { await flush(); const row = messages.find(row => row.id === value.id); if (row) return row; }
    throw Error('MCP response absent');
  }
  async function initialize() {
    await request({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'catalog-boundary', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await flush();
  }
  return { request, initialize, sizes, server, game };
}

test('真实目录页与最长512字节编码ID同帧仍在16384限额，跨MCP实例游标拒绝', async t => {
  const a = fixture(t, 16384), b = fixture(t, 16384); await a.initialize(); await b.initialize();
  const id = '\u0000'.repeat(85); assert.equal(Buffer.byteLength(JSON.stringify(id)), 512);
  const first = await a.request({ jsonrpc: '2.0', id, method: 'tools/list' });
  assert.equal(first.error, undefined); assert.equal(typeof first.result.nextCursor, 'string');
  const foreign = await b.request({ jsonrpc: '2.0', id: 'foreign', method: 'tools/list', params: { cursor: first.result.nextCursor } });
  assert.equal(foreign.error.code, -32602);
  const tools = [...first.result.tools];
  let cursor = first.result.nextCursor;
  for (let index = 1; cursor !== undefined && index < 24; index++) {
    const pageId = '\u0000'.repeat(84) + String(index).padStart(6, '0');
    assert.equal(Buffer.byteLength(JSON.stringify(pageId)), 512);
    const page = await a.request({ jsonrpc: '2.0', id: pageId, method: 'tools/list', params: { cursor } });
    assert.equal(page.error, undefined); tools.push(...page.result.tools); cursor = page.result.nextCursor;
  }
  assert.equal(cursor, undefined);
  assert.deepEqual(tools, a.game.application.listTools({maxBytes:16384-640}));
  const full=a.game.application.listTools();
  assert.deepEqual(tools.map(tool=>tool.name),full.map(tool=>tool.name));
  for(const [index,tool] of tools.entries()){
    const original=/** @type {any} */(full[index]);
    const size=(/** @type {any} */ entry)=>Buffer.byteLength(JSON.stringify({tools:[entry],...(index+1<full.length?{nextCursor:'0'.repeat(36)}:{})}));
    if(size(original)<=16384-640)assert.deepEqual(tool,full[index]);
    else{
      // 只有原单项连同游标确实超限的工具可以改写输入表示，其余字段逐一保持原样。
      assert.ok(size(tool)<=16384-640,tool.name);
      assert.deepEqual({...tool,inputSchema:original.inputSchema},full[index]);
      assert.notDeepEqual(tool.inputSchema,original.inputSchema);
      const ajv=new Ajv2020({strict:true});
      const compact=ajv.compile(tool.inputSchema),canonical=ajv.compile(original.inputSchema);
      for(const {properties} of original.inputSchema.oneOf){
        const intent=properties.intent.const;
        for(const extra of [{},{roleRef:'A'},{roleRef:''},{unsupported:true},{roleRef:'a'.repeat(201)}]){
          const params={intent,...extra};
          assert.equal(compact(params),canonical(params),tool.name+'.'+intent);
        }
      }
    }
  }
  assert.ok(a.sizes.every(size => size <= 16384));
});

test('完整帧逐项保留应用原目录，读取小帧目录不会修改原条目',async t=>{
  const a=fixture(t,131072);
  await a.initialize();
  const before=a.game.application.listTools();
  a.game.application.listTools({maxBytes:15744});
  const tools=[];
  let cursor;
  for(let index=0;index<24;index++){
    const page=await a.request({jsonrpc:'2.0',id:'full'+index,method:'tools/list',params:cursor?{cursor}:{}});
    assert.equal(page.error,undefined);
    tools.push(...page.result.tools);
    cursor=page.result.nextCursor;
    if(!cursor)break;
  }
  assert.equal(cursor,undefined);
  assert.deepEqual(tools,before);
  assert.deepEqual(tools, a.game.application.listTools());
  assert.ok(a.sizes.every(size=>size<=131072));
});

test('库存工具发布的联合Schema接受共用句柄及每类终态，拒绝错误状态和其他工具的结果', async t => {
  const f = fixture(t, 65536); await f.initialize();
  const ajv = new Ajv2020({ strict: true });
  const metadata = f.game.application.listTools().find(tool => tool.name === 'manage_inventory'); assert.ok(metadata);
  const validate = ajv.compile(metadata.outputSchema);
  const operation = { ref: 'inventory', state: 'completed' }, base = { kind: 'result', operation, outcome: 'achieved' };
  for (const state of ['queued', 'running']) assert.equal(validate({ kind: 'accepted', operation: { ref: 'inventory', state } }), true);
  for (const data of [
    { equipmentSlot: 'head', item: 'minecraft:iron_helmet', fromSlot: 9, toSlot: 5, displacedToSlot: null, movedCount: 1, changed: true, message: null },
    { requestedHotbarSlot: 1, selectedHotbarSlot: 1, sentToServer: true, serverCorrectionSlot: null, message: null },
    { fromSlot: 9, toSlot: 10, requestedCount: 3, movedCount: 3, remainingCount: 0, message: null },
    { fromSlot: 9, toSlot: 10, fromCount: 3, toCount: 1, swapped: true, message: null }
  ]) assert.equal(validate({ ...base, data }), true, JSON.stringify(validate.errors));
  assert.equal(validate({ kind: 'result', operation: { ref: 'inventory', state: 'cancelled' }, outcome: 'unmet' }), true);
  assert.equal(validate({ kind: 'accepted', operation }), false);
  assert.equal(validate(base), false);
  assert.equal(validate({ ...base, data: { waitedMs: 1 } }), false);
});

test('1024最小帧无法承载单工具时明确拒绝目录，后续真实ping和关闭仍有效', async t => {
  const f = fixture(t, 1024); await f.initialize();
  const list = await f.request({ jsonrpc: '2.0', id: 'catalog', method: 'tools/list' });
  assert.equal(list.error.code, -32603); assert.equal(list.error.message, 'Tool metadata exceeds message capacity');
  const ping = await f.request({ jsonrpc: '2.0', id: 'still-alive', method: 'ping' });
  assert.deepEqual(ping.result, {}); assert.equal(f.server.inspect().closing, false);
  assert.ok(f.sizes.every(size => size <= 1024)); assert.equal(f.game.bots[0].queue.inspect().retained, 0);
});

test('合成扩展元数据逐工具合法但聚合超过4096节点时，实际MCP逐页保持全部24项', async t => {
  const f = fixture(t, 262144, tools => tools.map(tool => ({ ...tool, _meta: { 'craftbody/boundaryProbe': Array.from({ length: 250 }, (_v, i) => i) } })));
  await f.initialize();
  /** @type {string[]} */ const names = [];
  /** @type {string|undefined} */ let cursor;
  let pages = 0;
  for (let index = 0; index < 24; index++) {
    const response = await f.request({ jsonrpc: '2.0', id: 'page-' + index, method: 'tools/list', params: cursor === undefined ? {} : { cursor } });
    assert.equal(response.error, undefined); names.push(...response.result.tools.map((/** @type {any} */ tool) => tool.name)); pages++;
    cursor = response.result.nextCursor; if (cursor === undefined) break;
  }
  assert.equal(cursor, undefined); assert.ok(pages > 1);
  assert.deepEqual(names, f.game.application.listTools().map((/** @type {any} */ tool) => tool.name));
  assert.equal(f.game.bots[0].queue.inspect().retained, 0);
});

test('合成元数据深度相邻边界经真实MCP目录返回，不能以元数据放宽协议JSON深度', async t => {
  /** @param {number} count */ function extend(count) {
    /** @type {any} */ let nested = 0;
    for (let i = 0; i < count; i++) nested = { next: nested };
    return (/** @type {readonly any[]} */ tools) => tools.map((tool, index) => index === 0 ? { ...tool, _meta: { value: nested } } : tool);
  }
  const legal = fixture(t, 262144, extend(26)), deep = fixture(t, 262144, extend(28));
  await legal.initialize(); await deep.initialize();
  assert.equal((await legal.request({ jsonrpc: '2.0', id: 'legal', method: 'tools/list' })).error, undefined);
  assert.equal((await deep.request({ jsonrpc: '2.0', id: 'deep', method: 'tools/list' })).error.code, -32603);
  assert.deepEqual((await deep.request({ jsonrpc: '2.0', id: 'ping', method: 'ping' })).result, {});
});

test('实际目录被getter或Proxy污染时在装配入口拒绝，不能执行访问器或代理陷阱', async t => {
  const clock = new FakeClock(), game = playerApplicationFixture({ clock }); t.after(game.close);
  const input = new PassThrough(), output = new Writable({ write(_bytes, _encoding, done) { done(); } });
  t.after(() => { input.destroy(); output.destroy(); });
  let invoked = 0;
  const source = game.application.listTools(), getter = [...source];
  Object.defineProperty(getter, '0', { enumerable: true, get() { invoked++; throw Error('getter executed'); } });
  const arrayProxy = new Proxy([...source], { ownKeys() { invoked++; throw Error('proxy trap'); } });
  const toolProxy = [...source]; toolProxy[0] = new Proxy(/** @type {object} */ (source[0]), { ownKeys() { invoked++; throw Error('tool proxy trap'); } });
  for (const candidate of [getter, arrayProxy, toolProxy]) {
    assert.throws(() => createMcpStdioServer({ application: { ...game.application, listTools: () => candidate }, clock, input, output }), TypeError);
    assert.equal(invoked, 0);
  }
  const legal = createMcpStdioServer({ application: game.application, clock, input, output, onClose: game.close });
  assert.equal(legal.inspect().closing, false); await legal.dispose();
});
